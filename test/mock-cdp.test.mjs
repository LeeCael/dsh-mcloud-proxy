// Unit test for the CDP attach/capture pipeline using a fake WebSocket that speaks just enough CDP.
// Run with a Node 22+ runtime (Electron in run-as-node mode is fine): node test\mock-cdp.test.mjs
import assert from 'node:assert/strict';
import { attachCapture, buildBrowserArgs, resolveBrowser } from '../lib/browser.js';
import { HOOK_SOURCE } from '../lib/hook.js';

const calls = [];
let bindingName = '';
let hookAdded = false;
let pages = [{ type: 'page', url: 'about:blank', webSocketDebuggerUrl: 'ws://fake/devtools/page/1' }];

class FakeWS {
  constructor(url) {
    this.url = url; this.readyState = 0; this.listeners = {};
    queueMicrotask(() => { this.readyState = 1; this.emit('open', {}); });
  }
  addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
  emit(t, e) { for (const fn of [...(this.listeners[t] || [])]) fn(e); }
  close() { if (this.readyState === 3) return; this.readyState = 3; this.emit('close', {}); }
  send(raw) {
    const msg = JSON.parse(raw);
    calls.push(msg.method);
    const reply = (result = {}) => queueMicrotask(() => this.emit('message', { data: JSON.stringify({ id: msg.id, result }) }));
    if (msg.method === 'Runtime.addBinding') { bindingName = msg.params.name; reply(); return; }
    if (msg.method === 'Page.addScriptToEvaluateOnNewDocument') { hookAdded = msg.params.source.includes('__mcloudReport'); reply({ identifier: '1' }); return; }
    if (msg.method === 'Page.navigate') {
      calls.push('navigate:' + msg.params.url);
      reply({ frameId: '1' });
      // Simulate the page loading and later a fetch carrying Basic auth.
      setTimeout(() => {
        const auth = 'Basic ' + Buffer.from('mobile:13800138000:eyJ-test-login|1700000000000|signature-abc').toString('base64');
        this.emit('message', { data: JSON.stringify({ method: 'Runtime.bindingCalled', params: { name: bindingName, payload: JSON.stringify({ kind: 'authorization', authorization: auth, source: 'fetch', pageUrl: 'https://yun.139.com/w/#/' }) } }) });
      }, 60);
      return;
    }
    if (msg.method === 'Page.reload') { reply({}); return; }
    reply({});
  }
}

// Patch the HTTP discovery call by stubbing global fetch for /json/list.
const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => {
  if (String(url).endsWith('/json/list')) return { ok: true, status: 200, text: async () => JSON.stringify(pages), data: pages };
  return realFetch(url);
};
globalThis.WebSocket = FakeWS;

// 1) resolveBrowser finds a real installed browser file
const found = resolveBrowser('');
assert.match(found, /chrome\.exe|msedge\.exe|google-chrome|chromium/i, 'should locate a browser: ' + found);

// 2) argument builder: dedicated profile, loopback debug port, capture URL
const args = buildBrowserArgs({ port: 9333, dir: 'C:\\tmp\\prof', config: { captureUrl: 'https://yun.139.com/w/#/' } });
assert.ok(args.includes('--remote-debugging-port=9333'));
assert.ok(args.includes('--user-data-dir=C:\\tmp\\prof'));
assert.ok(args.includes('--remote-debugging-address=127.0.0.1'));
assert.equal(args[args.length - 1], 'https://yun.139.com/w/#/');
assert.ok(!args.some((a) => /no-sandbox|disable-web-security/.test(a)));

// 3) attachCapture: adds the hook early, binds a name, navigates, receives the observation
const captured = [];
let done = false;
await attachCapture({
  port: 1, url: 'https://yun.139.com/w/#/', allowLocalTest: false, timeoutMs: 5000,
  onCapture: (obs) => { captured.push(obs); done = true; },
  done: () => done,
});
assert.equal(hookAdded, true, 'hook script must be installed before navigation');
assert.equal(bindingName, '__mcloudReport');
assert.ok(calls.includes('Page.addScriptToEvaluateOnNewDocument'));
assert.ok(calls.includes('Runtime.addBinding'));
assert.ok(calls.includes('navigate:https://yun.139.com/w/#/'));
assert.equal(captured.length, 1);
assert.equal(captured[0].kind, 'authorization');
assert.equal(captured[0].source, 'fetch');
assert.equal(captured[0].authorization, 'Basic ' + Buffer.from('mobile:13800138000:eyJ-test-login|1700000000000|signature-abc').toString('base64'));

// 4) timeout path resolves instead of hanging
let closedCalls = 0;
const t0 = Date.now();
await attachCapture({ port: 1, url: 'https://yun.139.com/w/#/', timeoutMs: 250, allowLocalTest: false, onCapture: () => {}, done: () => false, onClosed: () => { closedCalls++; } });
assert.ok(Date.now() - t0 >= 200, 'timeout path must wait the requested budget');

// 5) local-test hook variant is strictly different from the production hook
const localHook = HOOK_SOURCE.replace("location.protocol === 'https:' && (location.hostname === 'yun.139.com' || location.hostname.endsWith('.yun.139.com'))", "location.protocol === 'http:' && location.hostname === '127.0.0.1'");
assert.notEqual(localHook, HOOK_SOURCE);
assert.match(HOOK_SOURCE, /location\.protocol === 'https:'/);
assert.match(HOOK_SOURCE, /yun\.139\.com/);
console.log('mock-cdp.test OK; browser=' + found);
process.exit(0);
