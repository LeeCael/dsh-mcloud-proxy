// Offline tests for provider sync mapping, logout wiping logic, and client button feedback placement.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  toPiAiModels, buildProviderRowConfig, openaiBaseUrl, PROVIDER_ROUTE,
  defaultContextWindow, MODEL_CONTEXT_WINDOWS, CONTEXT_WINDOW_CHOICES,
} from '../lib/provider-sync.js';

// 1) model mapping filters unavailable catalog entries by default and maps context + efforts
const apiModels = [
  { id: 'deepseek-v4.1-flash', display_name: 'DeepSeek V4.1 Flash', available: true, max_input_length: 40000, reasoning: true },
  { id: 'qwen3.8-max', display_name: 'Qwen3.8 Max', max_input_length: 800000, reasoning: true },
  { id: 'kimi-k3', display_name: 'Kimi K3', available: false, paid: true },
];
const mapped = toPiAiModels(apiModels);
assert.equal(mapped.length, 2);
assert.equal(mapped[0].id, 'deepseek-v4.1-flash');
// Nominal upstream limit (40000) must NOT become the DSH window: DSH compaction
// reserves 32768 headroom, so 40000 would compact at ~7k tokens. Defaults are
// per model tier: Qwen (nominal 800000) 262144, DeepSeek/GLM/Seed (40000)
// 131072, Jiutian (9000) 65536. Per-model user choice beats the default;
// the global config override beats both.
assert.equal(mapped[0].contextWindow, 131072, 'DeepSeek default 128k');
assert.equal(mapped[1].contextWindow, 262144, 'Qwen default 256k, not raw nominal 800000');
assert.equal(toPiAiModels([{ id: 'glm-5.3', max_input_length: 40000 }])[0].contextWindow, 131072);
assert.equal(toPiAiModels([{ id: 'doubao-seed-2.0-lite', max_input_length: 40000 }])[0].contextWindow, 131072);
assert.equal(toPiAiModels([{ id: 'jiutian', max_input_length: 9000 }])[0].contextWindow, 65536);
assert.equal(toPiAiModels([{ id: 'x' }])[0].contextWindow, 131072, 'unknown model: conservative default');
assert.equal(toPiAiModels([{ id: 'future-big', max_input_length: 800000 }])[0].contextWindow, 262144, 'unknown big-nominal model tiers up');
assert.equal(toPiAiModels([{ id: 'future-small', max_input_length: 40000 }])[0].contextWindow, 131072);
// user picks a smaller window for one model; the other keeps its default
const picked = toPiAiModels(apiModels, { contextWindows: { 'deepseek-v4.1-flash': 65536 } });
assert.equal(picked[0].contextWindow, 65536, 'per-model user choice wins over default');
assert.equal(picked[1].contextWindow, 262144, 'unpicked model keeps default');
// global config override wins over per-model choice and default alike
assert.equal(toPiAiModels(apiModels, { contextWindow: 524288, contextWindows: { 'deepseek-v4.1-flash': 65536 } })[0].contextWindow, 524288);
assert.equal(toPiAiModels(apiModels, { contextWindow: 131072 })[1].contextWindow, 131072);
// garbage per-model values fall back to the default, never through
assert.equal(toPiAiModels(apiModels, { contextWindows: { 'deepseek-v4.1-flash': 'abc' } })[0].contextWindow, 131072);
assert.equal(defaultContextWindow('huoshan_deepseek_v4_1_flash', 40000), 131072, 'raw upstream id also tabled');
assert.ok(CONTEXT_WINDOW_CHOICES.includes(65536) && CONTEXT_WINDOW_CHOICES.includes(524288));
assert.equal(MODEL_CONTEXT_WINDOWS['qwen3.8-max'], 262144);
// every model declares image input: upstream routes attachment turns to its
// vision model regardless of the selected chat model (measured 2027-01-02)
assert.deepEqual(mapped[0].input, ['text', 'image']);
assert.deepEqual(mapped[1].input, ['text', 'image']);
assert.equal(mapped[0].reasoningEfforts.off, 'off');
assert.equal(mapped[0].reasoningEfforts.max, 'high');
assert.equal(mapped[0].reasoningEfforts.xhigh, 'high');
assert.equal(toPiAiModels(apiModels, { includeUnavailable: true }).length, 3);

// 2) base URL normalization: never double /v1
assert.equal(openaiBaseUrl('http://127.0.0.1:8787'), 'http://127.0.0.1:8787/v1');
assert.equal(openaiBaseUrl('http://127.0.0.1:8787/v1'), 'http://127.0.0.1:8787/v1');
assert.equal(openaiBaseUrl('http://127.0.0.1:8787/v1/'), 'http://127.0.0.1:8787/v1');
const cfg = buildProviderRowConfig(mapped, { baseUrl: 'http://127.0.0.1:8787/v1', defaultEffort: 'high' });
assert.equal(cfg.provider, 'mclould');
assert.equal(PROVIDER_ROUTE, 'mclould');
assert.equal(cfg.baseURL, 'http://127.0.0.1:8787/v1');
assert.equal(cfg.reasoning, 'high');
assert.equal(cfg.apiKeyEnv, 'MCLOULD_API_KEY');

// 3) end-to-end logout + syncModels with a real temp runtime dir and fake proxy HTTP server
import http from 'node:http';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mcloud-lo-test-'));
process.env.MCLOUD_STATE_DIR = work;
const runtime = path.join(work, 'runtime');
fs.mkdirSync(runtime, { recursive: true });
const origAuth = 'Basic ' + Buffer.from('mobile:13800138000:secret-token|1700000000000|sig').toString('base64');
fs.writeFileSync(path.join(runtime, 'config.json'), JSON.stringify({
  host: '127.0.0.1', port: 8787, apiKey: 'sk-test-local-key-for-unit-only-1234567890',
  authorization: origAuth, realToken: 'secret-token|1700000000000|sig', account: '13800138000', userId: '10001',
}));
fs.writeFileSync(path.join(runtime, 'sessions.json'), '{"abc":"123"}');
// dummy server.mjs so launchProxy check passes (never spawned when proxy already "running")
fs.writeFileSync(path.join(runtime, 'server.mjs'), 'setInterval(()=>{},1000);');

let healthUp = true;
let pidCounter = 8000;
const srv = http.createServer((req, res) => {
  const p = req.url.split('?')[0];
  const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (p === '/health') {
    if (!healthUp) { res.writeHead(503); res.end(); return; }
    return send(200, { ok: true, service: 'mcloud-ai-proxy', version: 2, pid: pidCounter, pkgVersion: '1.7.4', srcSha: 'test', authorizationConfigured: true, apiKeyConfigured: true, tokenExpiresAt: '2027-01-31T00:00:00.000Z', uptimeSec: 10 });
  }
  if (p === '/setup/test') return send(200, { ok: true, count: 2 });
  if (p === '/v1/models') return send(200, { data: apiModels });
  return send(404, {});
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;
// Patch ensureRunning restart: plugin calls process.kill on health.pid; use a real child process so kill works.
import { spawn } from 'node:child_process';
const sleeper = spawn(process.execPath, ['-e', 'setInterval(()=>{},5000)'], { stdio: 'ignore' });
const realPid = sleeper.pid;
const origKill = process.kill;
process.kill = (pid, sig) => {
  if (pid === realPid || pid === pidCounter) {
    healthUp = false;
    setTimeout(() => { healthUp = true; pidCounter = 8000; }, 250);
    return true;
  }
  return origKill(pid, sig);
};

const credStore = new Map([['MCLOULD_API_KEY', 'old-wrong-key']]);
const inserted = [];
const ctx = {
  logger: { info: () => {}, warn: () => {} },
  credentials: {
    resolve: async (ref) => credStore.has(ref) ? { value: credStore.get(ref), source: 'store' } : undefined,
    set: async (ref, val) => { credStore.set(ref, val); },
    deleteRecord: async () => {},
  },
  get: (name) => {
    if (name === 'credentials') return ctx.credentials;
    if (name === 'configEditor') return editor;
    return undefined;
  },
  tools: { register: (tool) => { toolsMap.set(tool.name, tool); return () => {}; } },
  effect: (fn) => { teardown = fn(); },
  inject: () => {},
};
const toolsMap = new Map();
let teardown = null;
const entries = [];
const editor = {
  entries: () => entries,
  insert: async (row) => { entries.push({ options: { id: row.id, name: row.name, config: row.config } }); inserted.push(['insert', row]); },
  editRow: async (entry, change) => { entry.options.config = change(entry.options.config); inserted.push(['edit', entry.options]); },
  remove: async (entry) => { const i = entries.indexOf(entry); if (i >= 0) entries.splice(i, 1); inserted.push(['remove', entry.options.id]); },
};

const { apply } = await import('../index.js');
apply(ctx, { runtimeDir: runtime, host: '127.0.0.1', port, baseUrl: 'http://127.0.0.1:' + port, autoStart: false, autoCapture: false, healthIntervalSec: 3600 });

// Sync models: must fix MCLOULD_API_KEY and insert the provider row with only available models.
const syncOut = await toolsMap.get('mcloud_proxy_sync_models').execute({});
assert.match(syncOut.text, /已将 2 个中国移动模型写入 DSH 模型选择器/, syncOut.text);
assert.equal(credStore.get('MCLOULD_API_KEY'), 'sk-test-local-key-for-unit-only-1234567890');
assert.equal(entries.length, 1);
assert.equal(entries[0].options.config.models.length, 2);
assert.equal(entries[0].options.config.baseURL, `http://127.0.0.1:${port}/v1`);
assert.ok(!JSON.stringify(entries[0].options.config).includes('sk-test'));

// Logout: must clear config.json authorization/account/realToken, clear sessions.json, and remove provider row.
const out = await toolsMap.get('mcloud_proxy_logout').execute({});
console.log('logout result:', out.text);
assert.match(out.text, /退出登录完成/);
const afterCfg = JSON.parse(fs.readFileSync(path.join(runtime, 'config.json'), 'utf8'));
assert.equal(afterCfg.authorization, '');
assert.equal(afterCfg.realToken, '');
assert.equal(afterCfg.account, '');
assert.equal(afterCfg.userId, '');
assert.equal(afterCfg.apiKey, 'sk-test-local-key-for-unit-only-1234567890', 'proxy apiKey must survive logout');
assert.equal(fs.readFileSync(path.join(runtime, 'sessions.json'), 'utf8'), '{}');
assert.equal(entries.length, 0, 'provider row removed from DSH model selector');
assert.ok(inserted.some((x) => x[0] === 'remove'));

srv.close();
sleeper.kill();
process.kill = origKill;
try { fs.rmSync(work, { recursive: true, force: true }); } catch {}
console.log('provider-logout.test OK');
process.exit(0);
