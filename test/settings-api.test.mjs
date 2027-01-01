// Offline test for the Settings HTTP API using a stubbed Host ctx.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.MCLOUD_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mcloud-api-test-'));

// Minimal webServer stub so ctx.inject(['webServer'], cb) runs immediately.
const ctx = {
  logger: { info: () => {} },
  credentials: { resolve: async () => undefined },
  tools: { register: () => () => {} },
  effect: () => () => {},
  inject: (deps, cb) => {
    if (deps.includes('webServer')) cb({ webServer: { register: (route) => { if (route.path === '/mcloud-proxy') globalThis.__mcloudRoute = route; return () => {}; } }, effect: (fn) => { if (typeof fn === 'function') fn(); return () => {}; } });
  },
  webServer: { register: (route) => { globalThis.__mcloudRoute = route; return () => {}; } },
};
const { apply } = await import('../index.js');
apply(ctx, { runtimeDir: 'D:\\WorkProjects2\\mc-loud-proxy-runtime', autoCapture: false, healthIntervalSec: 3600 });
const route = globalThis.__mcloudRoute;
assert.ok(route && route.kind === 'prefix' && route.path === '/mcloud-proxy', 'settings route must be registered');
assert.equal(route.auth, 'anonymous');
const headers = { host: '127.0.0.1:57268' };

function call(method, p, body) {
  return new Promise((resolve, reject) => {
    const req = { method, url: p, headers, on: (t, fn) => { if (t === 'data' && body !== undefined) { fn(Buffer.from(JSON.stringify(body))); queueMicrotask(() => req.emitFn && req.emitFn()); } else if (t === 'end') { req.emitFn = fn; if (body === undefined) queueMicrotask(fn); } else if (t === 'error') { /* noop */ } } };
    const res = {
      status: 0, headers: {}, body: '',
      writeHead(code, headers) { this.status = code; this.headers = headers; },
      end(chunk) { this.body = chunk || ''; resolve({ status: this.status, data: JSON.parse(this.body || '{}') }); },
    };
    Promise.resolve(route.handler(req, res)).catch(reject);
  });
}

const sum = await call('GET', '/api/mcloud-proxy/summary');
assert.equal(sum.status, 200);
assert.equal(sum.data.ok, true);
assert.equal(sum.data.config.base, 'http://127.0.0.1:8787');
assert.equal(sum.data.config.apiKeyEnv, 'MCLOULD_API_KEY');
assert.equal(sum.data.config.runtimeDir, 'D:\\WorkProjects2\\mc-loud-proxy-runtime');
assert.equal(sum.data.health.running, true);
assert.equal(sum.data.health.upstream.ok, true);
assert.ok(sum.data.health.tokenExpiresAt);
assert.ok(!JSON.stringify(sum.data).includes('sk-'), 'summary must not expose apiKey');
assert.ok(!JSON.stringify(sum.data).includes('Basic '), 'summary must not expose authorization');

const h = await call('GET', '/api/mcloud-proxy/health');
assert.equal(h.status, 200);
assert.equal(h.data.health.running, true);

const m = await call('GET', '/api/mcloud-proxy/models');
assert.equal(m.status, 200);
assert.equal(m.data.ok, true);
assert.ok(m.data.count >= 27, 'models endpoint should list 27 catalog ids, got ' + m.data.count);

const r = await call('POST', '/api/mcloud-proxy/action', { action: 'reasoning', effort: 'xhigh' });
assert.equal(r.status, 200);
assert.equal(r.data.ok, true);
assert.match(r.data.message, /深度思考已生效/);
assert.ok(r.data.result.reasoningChars > 0);

const start = await call('POST', '/api/mcloud-proxy/action', { action: 'start' });
assert.equal(start.status, 200);
assert.equal(start.data.ok, true);
assert.match(start.data.message, /代理运行中：pid \d+/);

const bad = await call('POST', '/api/mcloud-proxy/action', { action: 'unknown' });
assert.equal(bad.status, 400);
assert.equal(bad.data.ok, false);

// cross-origin request to anonymous route must be rejected (CSRF / DNS rebinding guard)
{
  const req = { method: 'POST', url: '/mcloud-proxy/action', headers: { host: 'evil.example', origin: 'http://evil.example' }, on: (t, fn) => { if (t === 'end') queueMicrotask(fn); } };
  const res = { writeHead(code) { this.status = code; }, end(chunk) { this.body = chunk; } };
  await route.handler(req, res);
  assert.equal(res.status, 403);
}

// real HTTP round-trip against Node http.createServer on a loopback port with Origin + Host headers
import http from 'node:http';
const srv = http.createServer((req, res) => { route.handler(req, res); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;
const realRes = await fetch(`http://127.0.0.1:${port}/mcloud-proxy/summary`, { headers: { origin: `http://127.0.0.1:${port}` } });
const realJson = await realRes.json();
assert.equal(realRes.status, 200);
assert.equal(realJson.ok, true);
assert.equal(realJson.config.base, 'http://127.0.0.1:8787');
const forbidden = await fetch(`http://127.0.0.1:${port}/mcloud-proxy/summary`, { headers: { origin: 'https://evil.example' } });
assert.equal(forbidden.status, 403);
srv.close();
console.log('real HTTP loopback check OK');

console.log('settings-api.test OK');
process.exit(0);
