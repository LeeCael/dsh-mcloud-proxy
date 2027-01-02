// Compatibility unit tests: mock host generations (configEditor shapes, credentials,
// tools, webServer, client services) and verify capability-detected fallbacks.
// No network, no real credentials, no browser.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  upsertProviderRow, removeProviderRow, syncApiKeyCredential, getService, toPiAiModels,
  PROVIDER_ROW_ID, LEGACY_ROW_ID,
} from '../lib/provider-sync.js';

// Models as sync builds them: per-model default windows (DeepSeek 131072,
// Qwen 262144; user choice 65536 for DeepSeek here) must survive all three
// host-generation write forms, each model keeping its own value.
const models = toPiAiModels([
  { id: 'deepseek-v4.1-flash', display_name: 'DeepSeek V4.1 Flash', max_input_length: 40000 },
  { id: 'qwen3.8-max', display_name: 'Qwen3.8 Max', max_input_length: 800000 },
], { contextWindows: { 'deepseek-v4.1-flash': 65536 } });
assert.equal(models[0].contextWindow, 65536, 'user-chosen window');
assert.equal(models[1].contextWindow, 262144, 'Qwen per-model default');
const args = { models, baseUrl: 'http://127.0.0.1:8787' };

// --- mock configEditor generations -------------------------------------------
// gen A (0.3+): entries/insert/editRow/remove, dedicated /provider row supported
function editorGenA(initial = []) {
  const entries = initial.map((r) => ({ options: { id: r.id, name: r.name, config: structuredClone(r.config || {}) } }));
  return {
    entries: () => entries,
    insert: async (row) => { entries.push({ options: { id: row.id, name: row.name, config: structuredClone(row.config) } }); },
    editRow: async (entry, change) => { entry.options.config = change(structuredClone(entry.options.config), {}); },
    remove: async (entry) => { const i = entries.indexOf(entry); if (i >= 0) entries.splice(i, 1); },
    _entries: entries,
  };
}
// gen B (pre-0.3): insert of /provider row throws (module missing); edit() not editRow()
function editorGenB(initial = []) {
  const entries = initial.map((r) => ({ options: { id: r.id, name: r.name, config: structuredClone(r.config || {}) } }));
  return {
    entries: () => entries,
    insert: async (row) => {
      if (String(row.name).endsWith('/provider')) throw new Error("Cannot find module '@deepseek-ai/dsh-llm-pi-ai/provider'");
      entries.push({ options: { id: row.id, name: row.name, config: structuredClone(row.config) } });
    },
    edit: async (entry, change) => { entry.options.config = change(structuredClone(entry.options.config), {}); },
    remove: async (entry) => { const i = entries.indexOf(entry); if (i >= 0) entries.splice(i, 1); },
    _entries: entries,
  };
}
const ctxWith = (editor) => ({ get: (n) => (n === 'configEditor' ? editor : undefined) });
const find = (editor, id) => editor._entries.find((e) => e.options.id === id);

// 1) gen A fresh: dedicated row created
{
  const ed = editorGenA();
  const r = await upsertProviderRow(ctxWith(ed), args);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.mode, 'provider-row');
  assert.equal(find(ed, PROVIDER_ROW_ID).options.config.provider, 'mclould');
  assert.equal(find(ed, PROVIDER_ROW_ID).options.config.baseURL, 'http://127.0.0.1:8787/v1');
  assert.equal(find(ed, PROVIDER_ROW_ID).options.config.models[0].contextWindow, 65536, 'provider-row form carries user-chosen contextWindow');
  assert.equal(find(ed, PROVIDER_ROW_ID).options.config.models[1].contextWindow, 262144, 'provider-row form carries Qwen default');
}
// 2) gen A existing dedicated row: edited in place, no duplicate
{
  const ed = editorGenA([{ id: PROVIDER_ROW_ID, name: '@deepseek-ai/dsh-llm-pi-ai/provider', config: { provider: 'mclould', models: [] } }]);
  const r = await upsertProviderRow(ctxWith(ed), args);
  assert.equal(r.ok, true);
  assert.equal(r.created, false);
  assert.equal(ed._entries.length, 1);
  assert.equal(find(ed, PROVIDER_ROW_ID).options.config.models.length, 2);
}
// 3) gen B with existing llm-pi-ai row + other providers: merge, preserve others
{
  const ed = editorGenB([{
    id: LEGACY_ROW_ID, name: '@deepseek-ai/dsh-llm-pi-ai',
    config: { providers: { deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY' }, openai: { apiKeyEnv: 'OPENAI_API_KEY' } }, retryPolicy: { maxRetries: 3 } },
  }]);
  const r = await upsertProviderRow(ctxWith(ed), args);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.mode, 'providers-dict');
  assert.match(r.fallbackReason, /Cannot find module/);
  const cfg = find(ed, LEGACY_ROW_ID).options.config;
  assert.equal(cfg.providers.mclould.displayName, '中国移动');
  assert.equal(cfg.providers.mclould.models[0].contextWindow, 65536, 'providers-dict form carries user-chosen contextWindow');
  assert.equal(cfg.providers.mclould.models[1].contextWindow, 262144, 'providers-dict form carries Qwen default');
  assert.equal(cfg.providers.mclould.apiKeyEnv, 'MCLOULD_API_KEY');
  assert.equal(cfg.providers.mclould.provider, undefined, 'dict entry must not carry provider key');
  assert.equal(cfg.providers.deepseek.apiKeyEnv, 'DEEPSEEK_API_KEY', 'other providers preserved');
  assert.equal(cfg.providers.openai.apiKeyEnv, 'OPENAI_API_KEY');
  assert.equal(cfg.retryPolicy.maxRetries, 3, 'sibling config preserved');
  assert.equal(find(ed, PROVIDER_ROW_ID), undefined, 'no half-written dedicated row');
}
// 4) gen B without llm-pi-ai row: row inserted with providers dict
{
  const ed = editorGenB();
  const r = await upsertProviderRow(ctxWith(ed), args);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.mode, 'providers-dict');
  assert.equal(r.created, true);
  assert.ok(find(ed, LEGACY_ROW_ID).options.config.providers.mclould);
}
// 5) upgrade migration: legacy key + gen A host -> dedicated row, legacy key removed, others kept
{
  const ed = editorGenA([{
    id: LEGACY_ROW_ID, name: '@deepseek-ai/dsh-llm-pi-ai',
    config: { providers: { mclould: { displayName: '中国移动', models: [] }, deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY' } } },
  }]);
  const r = await upsertProviderRow(ctxWith(ed), args);
  assert.equal(r.ok, true);
  assert.equal(r.mode, 'provider-row');
  assert.equal(r.migrated, true);
  assert.equal(find(ed, LEGACY_ROW_ID).options.config.providers.mclould, undefined, 'legacy route removed after upgrade');
  assert.equal(find(ed, LEGACY_ROW_ID).options.config.providers.deepseek.apiKeyEnv, 'DEEPSEEK_API_KEY');
  assert.ok(find(ed, PROVIDER_ROW_ID));
}
// 5b) migration order: legacy key is gone before the dedicated row insert starts
// (starting it while providers.mclould is registered would double-register)
{
  const ed = editorGenA([{
    id: LEGACY_ROW_ID, name: '@deepseek-ai/dsh-llm-pi-ai',
    config: { providers: { mclould: { displayName: '中国移动', models: [] } } },
  }]);
  const origInsert = ed.insert;
  let legacyAtInsert = 'not-called';
  ed.insert = async (row) => {
    legacyAtInsert = find(ed, LEGACY_ROW_ID).options.config.providers.mclould;
    return origInsert(row);
  };
  const r = await upsertProviderRow(ctxWith(ed), args);
  assert.equal(r.ok, true);
  assert.equal(legacyAtInsert, undefined, 'legacy route removed before dedicated insert');
}
// 5c) every write fails after legacy removal -> snapshot restored, route not lost
{
  const entries = [{
    options: {
      id: LEGACY_ROW_ID, name: '@deepseek-ai/dsh-llm-pi-ai',
      config: { providers: { mclould: { displayName: '中国移动', apiKeyEnv: 'MCLOULD_API_KEY', models: [{ id: 'old-model' }] }, deepseek: {} } },
    },
  }];
  let editCalls = 0;
  const ed = {
    entries: () => entries,
    insert: async () => { throw new Error("Cannot find module '@deepseek-ai/dsh-llm-pi-ai/provider'"); },
    editRow: async (entry, change) => {
      editCalls += 1;
      // 1st edit = legacy removal (succeeds); 2nd = legacy upsert (fails); 3rd = restore
      if (editCalls === 2) throw new Error('disk full');
      entry.options.config = change(structuredClone(entry.options.config), {});
    },
    remove: async () => {},
    _entries: entries,
  };
  const r = await upsertProviderRow(ctxWith(ed), args);
  assert.equal(r.ok, false);
  assert.match(r.error, /回退也失败/);
  const cfg = entries[0].options.config;
  assert.equal(cfg.providers.mclould.models[0].id, 'old-model', 'previous route restored after failed sync');
  assert.ok(cfg.providers.deepseek, 'other providers survive restore');
}
// 6) logout cleanup both forms at once
{
  const ed = editorGenA([
    { id: PROVIDER_ROW_ID, name: '@deepseek-ai/dsh-llm-pi-ai/provider', config: { provider: 'mclould' } },
    { id: LEGACY_ROW_ID, name: '@deepseek-ai/dsh-llm-pi-ai', config: { providers: { mclould: {}, deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY' } } } },
  ]);
  const r = await removeProviderRow(ctxWith(ed));
  assert.equal(r.ok, true);
  assert.equal(r.removed, true);
  assert.deepEqual(r.forms.sort(), ['provider-row', 'providers-dict']);
  assert.equal(find(ed, PROVIDER_ROW_ID), undefined);
  assert.equal(find(ed, LEGACY_ROW_ID).options.config.providers.mclould, undefined);
  assert.ok(find(ed, LEGACY_ROW_ID).options.config.providers.deepseek, 'other providers survive logout');
}
// 7) logout on gen B (legacy only, edit() shape)
{
  const ed = editorGenB([{ id: LEGACY_ROW_ID, name: '@deepseek-ai/dsh-llm-pi-ai', config: { providers: { mclould: {}, kimi: {} } } }]);
  const r = await removeProviderRow(ctxWith(ed));
  assert.equal(r.ok, true);
  assert.equal(r.removed, true);
  assert.ok(find(ed, LEGACY_ROW_ID).options.config.providers.kimi);
}
// 8) no configEditor at all: structured failure, no throw
{
  const r = await upsertProviderRow({ get: () => undefined }, args);
  assert.equal(r.ok, false);
  assert.match(r.error, /configEditor/);
  const r2 = await removeProviderRow({});
  assert.equal(r2.ok, false);
}
// 8b) pre-configEditor host: settings-section mutate path (set + unset, others kept)
{
  const doc = { 'llm-pi-ai': { providers: { deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY' } } } };
  const settings = {
    get: (ns) => structuredClone(doc[ns]),
    mutate: async (ns, ops) => {
      for (const op of ops) {
        let node = doc[ns];
        for (const key of op.path.slice(0, -1)) node = node[key] ??= {};
        if (op.op === 'set') node[op.path.at(-1)] = structuredClone(op.value);
        else delete node[op.path.at(-1)];
      }
    },
  };
  const ctx = { get: (n) => (n === 'settings' ? settings : undefined) };
  const r = await upsertProviderRow(ctx, args);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.mode, 'settings-section');
  assert.equal(doc['llm-pi-ai'].providers.mclould.displayName, '中国移动');
  assert.equal(doc['llm-pi-ai'].providers.mclould.models[0].contextWindow, 65536, 'settings-section form carries user-chosen contextWindow');
  assert.equal(doc['llm-pi-ai'].providers.mclould.models[1].contextWindow, 262144, 'settings-section form carries Qwen default');
  assert.equal(doc['llm-pi-ai'].providers.mclould.provider, undefined);
  assert.ok(doc['llm-pi-ai'].providers.deepseek, 'other providers preserved in settings section');
  const r2 = await removeProviderRow(ctx);
  assert.equal(r2.ok, true);
  assert.equal(r2.removed, true);
  assert.deepEqual(r2.forms, ['settings-section']);
  assert.equal(doc['llm-pi-ai'].providers.mclould, undefined);
  assert.ok(doc['llm-pi-ai'].providers.deepseek);
}
// 9) entry shape variant: flat {id, config} entries
{
  const entries = [{ id: LEGACY_ROW_ID, name: '@deepseek-ai/dsh-llm-pi-ai', config: { providers: { deepseek: {} } } }];
  const ed = {
    entries: () => entries,
    insert: async () => { throw new Error('no provider row'); },
    editRow: async (entry, change) => { entry.config = change(structuredClone(entry.config), {}); },
    remove: async () => {},
  };
  const r = await upsertProviderRow(ctxWith(ed), args);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(entries[0].config.providers.mclould);
  assert.ok(entries[0].config.providers.deepseek);
}
// 10) credentials generations: {value} hit, string hit, missing service, missing set
{
  const store = new Map();
  const credsA = { resolve: async (k) => (store.has(k) ? { value: store.get(k) } : undefined), set: async (k, v) => store.set(k, v) };
  let r = await syncApiKeyCredential({ get: () => credsA }, 'sk-unit');
  assert.equal(r.synced, true); assert.equal(r.changed, true);
  r = await syncApiKeyCredential({ credentials: credsA }, 'sk-unit');
  assert.equal(r.synced, true); assert.equal(r.changed, false);
  const credsB = { resolve: async () => 'sk-unit', set: async () => { throw new Error('must not set'); } };
  r = await syncApiKeyCredential({ get: () => credsB }, 'sk-unit');
  assert.equal(r.synced, true); assert.equal(r.changed, false);
  r = await syncApiKeyCredential({}, 'sk-unit');
  assert.equal(r.synced, false);
  r = await syncApiKeyCredential({ get: () => ({ resolve: async () => undefined }) }, 'sk-unit');
  assert.equal(r.synced, false, 'no set() -> not synced, no throw');
}
// 11) getService: ctx.get wins, direct property fallback, throwing get tolerated
{
  assert.equal(getService({ get: () => 'a', x: 'b' }, 'x'), 'a');
  assert.equal(getService({ get: () => undefined, x: 'b' }, 'x'), 'b');
  assert.equal(getService({ get: () => { throw new Error('nope'); }, x: 'b' }, 'x'), 'b');
  assert.equal(getService(null, 'x'), undefined);
}

// --- host apply() across service generations ---------------------------------
import os from 'node:os';
import path from 'node:path';
process.env.MCLOUD_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mcloud-compat-test-'));
const { apply } = await import('../index.js');
const applyCfg = { runtimeDir: '/nonexistent-runtime', autoStart: false, autoCapture: false, healthIntervalSec: 3600 };

// 12) minimal host: no services at all -> apply must not throw
{
  apply({}, applyCfg);
  apply({ logger: { info: () => {} } }, applyCfg);
}
// 13) tools service rejecting output schema -> stripped retry registers all tools
{
  const registered = [];
  const ctx = {
    logger: { info: () => {} },
    tools: {
      register: (tool) => {
        if (tool.output) throw new Error('unknown field: output');
        registered.push(tool.name);
        return () => {};
      },
    },
  };
  apply(ctx, applyCfg);
  assert.equal(registered.length, 9, registered.join(','));
}
// 14) tools arriving later via ctx.inject
{
  const registered = [];
  let injectCb = null;
  const ctx = {
    logger: { info: () => {} },
    inject: (deps, cb) => { if (deps.includes('tools')) injectCb = cb; },
  };
  apply(ctx, applyCfg);
  assert.equal(registered.length, 0);
  injectCb({ tools: { register: (t) => { registered.push(t.name); return () => {}; } } });
  assert.equal(registered.length, 9);
}
// 15) webServer rejecting auth field -> retry without auth; alias collision tolerated
{
  const routes = [];
  const ctx = {
    logger: { info: () => {} },
    tools: { register: () => () => {} },
    webServer: {
      register: (route) => {
        if ('auth' in route) throw new Error('unknown field: auth');
        if (routes.some((r) => r.path === route.path)) throw new Error('duplicate route');
        routes.push(route);
        return () => {};
      },
    },
  };
  apply(ctx, applyCfg);
  assert.ok(routes.some((r) => r.path === '/mcloud-proxy'), 'settings route mounted without auth field');
  assert.ok(routes.some((r) => r.path === '/api/mcloud-proxy'));
}
// 16) webServer arriving via ctx.inject with effect()
{
  const routes = [];
  let webCb = null;
  const ctx = {
    logger: { info: () => {} },
    tools: { register: () => () => {} },
    inject: (deps, cb) => { if (deps.includes('webServer')) webCb = cb; },
  };
  apply(ctx, applyCfg);
  webCb({
    webServer: { register: (route) => { routes.push(route); return () => {}; } },
    effect: (fn) => { fn(); return () => {}; },
  });
  assert.ok(routes.some((r) => r.path === '/mcloud-proxy' && r.auth === 'anonymous'));
}


// --- client apply() across service generations --------------------------------
{
  const src = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  const loadClient = () => {
    let captured = null;
    const windowStub = { __ModuleLoader__: { load: (def) => { captured = def; } } };
    const ReactStub = {
      createElement: (type, props, ...children) => ({ type, props, children }),
      useState: (v) => [v, () => {}],
      useEffect: () => {},
      useCallback: (fn) => fn,
    };
    new Function('window', src)(windowStub);
    return captured.factory((name) => {
      if (name === 'react') return ReactStub;
      throw new Error('unexpected require: ' + name);
    });
  };
  const mod = loadClient();
  // current host: slots.inject + locale bind/register
  {
    const slots = [];
    mod.apply({
      locale: { bind: () => (k) => 'L:' + k, register: () => () => {} },
      slots: { inject: (name, cb) => cb(), register: (opts, comp) => { slots.push(opts); return () => {}; } },
      effect: (fn) => fn(),
    });
    assert.equal(slots.length, 2);
    assert.equal(slots[0].name, 'settings.section');
    assert.equal(slots[1].name, 'shell.overlay');
    assert.equal(slots[0].label(), 'L:nav');
  }
  // older host: no locale service, slots without inject -> direct register, zh label
  {
    const slots = [];
    mod.apply({ slots: { register: (opts) => { slots.push(opts); return () => {}; } } });
    assert.equal(slots.length, 2);
    assert.equal(slots[0].label(), '中国移动云盘');
  }
  // services via ctx.get only
  {
    const slots = [];
    const svcs = { slots: { register: (opts) => { slots.push(opts); return () => {}; } } };
    mod.apply({ get: (n) => svcs[n] });
    assert.equal(slots.length, 2);
  }
  // no services at all: no throw
  mod.apply({});
  mod.apply({ get: () => { throw new Error('nope'); } });
}

console.log('compat.test OK');
process.exit(0);
