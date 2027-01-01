// Unit test for the main-world page hook, run in a bare VM with minimal DOM/fetch/XHR shims.
// No third-party dependencies. Run: node test/hook.unit.mjs
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { HOOK_SOURCE, BINDING_NAME } from '../lib/hook.js';

const TOKEN = 'eyJ-test-login|1700000000000|signature-abc';
const ACCOUNT = '13800138000';
const AUTH = 'Basic ' + Buffer.from('mobile:' + ACCOUNT + ':' + TOKEN, 'utf8').toString('base64');

function makeEnv({ href = 'https://yun.139.com/w/#/', inputValue = ACCOUNT } = {}) {
  const u = new URL(href);
  const reports = [];
  const calls = { fetch: [], xhr: [] };
  class HeadersShim {
    constructor(init = {}) { this.map = {}; for (const k of Object.keys(init)) this.map[k.toLowerCase()] = init[k]; }
    get(name) { return this.map[String(name).toLowerCase()] ?? null; }
  }
  class XHRShim {
    constructor() { this.headers = {}; this.listeners = {}; this.responseType = ''; this.responseText = ''; }
    open(method, url) { this._method = method; this._url = url; }
    setRequestHeader(name, value) { this.headers[String(name).toLowerCase()] = value; }
    addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
    send(body) {
      calls.xhr.push({ url: this._url, headers: this.headers, body });
      // The page's own XHR would receive a JSON login response.
      this.responseText = JSON.stringify({ code: 0, data: { token: TOKEN, userDomainId: '10001' } });
      for (const fn of this.listeners.load || []) fn.call(this);
    }
  }
  const window = {
    __mcloudReport: (s) => reports.push(JSON.parse(s)),
    fetch: async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      calls.fetch.push({ url, headers: init && init.headers });
      if (url.includes('/login')) {
        return { ok: true, headers: new HeadersShim({ 'content-type': 'application/json' }), clone() { return { text: async () => JSON.stringify({ code: 0, data: { authToken: TOKEN } }) }; } };
      }
      return { ok: true, headers: new HeadersShim({ 'content-type': 'application/json' }), clone() { return { text: async () => '{"ok":true}' }; } };
    },
    XMLHttpRequest: XHRShim,
  };
  window.top = window;
  window.window = window;
  const document = { querySelectorAll: () => [{ value: inputValue }] };
  const localStorage = { getItem: () => null };
  const sandbox = {
    window, document, localStorage, URL, Headers: HeadersShim, XMLHttpRequest: XHRShim,
    location: { href: u.href, protocol: u.protocol, hostname: u.hostname, origin: u.origin },
    setTimeout, console,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(HOOK_SOURCE, sandbox, { filename: 'hook.js' });
  return { sandbox, window, reports, calls, HeadersShim, XHRShim };
}

// 1) fetch with plain object headers
{
  const env = makeEnv();
  await env.window.fetch('/api/outer/assistant/chat/v2/add', { method: 'POST', headers: { Authorization: AUTH } });
  await new Promise((r) => setTimeout(r, 30));
  const hit = env.reports.find((r) => r.kind === 'authorization');
  assert.ok(hit, 'fetch header must be reported');
  assert.equal(hit.authorization, AUTH);
  assert.equal(hit.source, 'fetch');
  assert.equal(hit.pageUrl, 'https://yun.139.com/w/#/');
}

// 2) fetch with a Headers instance + lowercase header name
{
  const env = makeEnv();
  await env.window.fetch('/api/x', { headers: new env.HeadersShim({ authorization: AUTH }) });
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(env.reports.some((r) => r.kind === 'authorization' && r.source === 'fetch'));
}

// 3) fetch response carrying authToken is scanned via clone().text()
{
  const env = makeEnv();
  await env.window.fetch('/api/login', { method: 'POST' });
  await new Promise((r) => setTimeout(r, 40));
  const hit = env.reports.find((r) => r.kind === 'token');
  assert.ok(hit, 'fetch login response token must be reported');
  assert.equal(hit.token, TOKEN);
  assert.equal(hit.account, ACCOUNT);
  // This fixture's fetch response has no sibling userDomainId, so it is reported empty;
  // the proxy resolves userId from the token itself.
  assert.equal(hit.userDomainId, '');
}

// 4) XHR: header capture + response scanning
{
  const env = makeEnv();
  const x = new env.window.XMLHttpRequest();
  x.open('POST', 'https://user-njs.yun.139.com/user/getUser');
  x.setRequestHeader('Authorization', AUTH);
  x.send('{}');
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(env.reports.some((r) => r.kind === 'authorization' && r.source === 'xhr'), 'xhr header must be reported');
  assert.ok(env.reports.some((r) => r.kind === 'token'), 'xhr JSON response token must be reported');
}

// 5) JSON.parse hook: login JSON parsed by page code
{
  const env = makeEnv();
  const parsed = vm.runInContext('JSON.parse(\'{"code":0,"data":{"token":"' + TOKEN + '","userDomainId":"42"}}\')', env.sandbox);
  assert.equal(parsed.code, 0, 'JSON.parse must keep returning the parsed object');
  await new Promise((r) => setTimeout(r, 10));
  const hit = env.reports.find((r) => r.kind === 'token');
  assert.ok(hit, 'JSON.parse token must be reported');
  assert.equal(hit.token, TOKEN);
  assert.equal(hit.userDomainId, '42');
}

// 6) unrelated JSON must not be reported, and non-token strings are ignored
{
  const env = makeEnv();
  vm.runInContext('JSON.parse(\'{"hello":"world","token":"short"}\')', env.sandbox);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(env.reports.length, 0, 'short/absent tokens must not be reported');
}

// 7) wrong page origin: nothing reported even with valid header
{
  const env = makeEnv({ href: 'https://evil.example/' });
  await env.window.fetch('/api/x', { headers: { Authorization: AUTH } });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(env.reports.length, 0, 'hook must be inert outside yun.139.com');
}

// 8) a different yun subdomain path is allowed for page; Basic header on non-yun URL is ignored when page is yun
{
  const env = makeEnv();
  await env.window.fetch('https://example.org/collect', { headers: { Authorization: AUTH } });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(env.reports.filter((r) => r.kind === 'authorization').length, 0, 'requests to unrelated hosts must not be reported');
}

// 9) double-install is a no-op
{
  const env = makeEnv();
  vm.runInContext(HOOK_SOURCE, env.sandbox, { filename: 'hook-again.js' });
  await env.window.fetch('/api/x', { headers: { Authorization: AUTH } });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(env.reports.filter((r) => r.kind === 'authorization').length, 1, 'duplicate hook install must not double-report');
}

assert.equal(BINDING_NAME, '__mcloudReport');
console.log('hook.unit OK (9 cases)');
