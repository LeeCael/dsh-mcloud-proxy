// Offline-ish harness test: loads the Host plugin with a stub ctx and exercises its tools against the live proxy.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.MCLOUD_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mcloud-stub-test-'));
import { apply } from '../index.js';

const tools = new Map();
let teardown = null;
const ctx = {
  logger: { info: (...a) => console.log('[plugin]', ...a) },
  credentials: { resolve: async () => undefined },
  tools: { register: (tool) => { tools.set(tool.name, tool); return () => tools.delete(tool.name); } },
  effect: (fn) => { teardown = fn(); },
};
apply(ctx, { runtimeDir: 'D:\\WorkProjects2\\mc-loud-proxy-runtime', autoStart: true, autoCapture: false, healthIntervalSec: 3600 });
assert.deepEqual([...tools.keys()].sort(), ['mcloud_proxy_login', 'mcloud_proxy_logout', 'mcloud_proxy_reasoning_check', 'mcloud_proxy_start', 'mcloud_proxy_status', 'mcloud_proxy_stop', 'mcloud_proxy_sync_models']);

const call = async (name, args = {}) => {
  const out = await tools.get(name).execute(args);
  // Validate the declared output render path too.
  const rendered = tools.get(name).output.render(args, out);
  assert.ok(Array.isArray(rendered) && rendered[0].type === 'text' && typeof rendered[0].text === 'string');
  return rendered[0].text;
};

const status = await call('mcloud_proxy_status');
console.log('--- status ---\n' + status);
assert.match(status, /mc-loud-proxy 运行时: http:\/\/127\.0\.0\.1:8787/);
assert.ok(!/Basic [A-Za-z0-9+/=]{16,}/.test(status), 'status must not leak credentials');

const started = await call('mcloud_proxy_start');
console.log('--- start ---\n' + started);
assert.match(started, /代理运行中：pid \d+/);
assert.match(started, /上游校验: 通过 \(\d+ 个模型\)/);

const check = await call('mcloud_proxy_reasoning_check', { effort: 'high' });
console.log('--- reasoning check ---\n' + check);
assert.match(check, /深度思考已生效/);
assert.match(check, /界面档位 high → 发送 high/);

const xhigh = await call('mcloud_proxy_reasoning_check', { effort: 'xhigh' });
assert.match(xhigh, /界面档位 xhigh → 发送 high/);
assert.match(xhigh, /深度思考已生效/);

console.log('stub.test OK');
try { teardown && teardown(); } catch {}
process.exit(0);
