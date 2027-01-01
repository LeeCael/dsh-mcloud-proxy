// Local-only test fixtures: a fake MCloud web page (never talks to the internet) and a fake proxy.
import http from 'node:http';
import crypto from 'node:crypto';

export const VALID_ACCOUNT = '13800138000';
export const VALID_TOKEN = 'eyJ-test-login|1700000000000|signature-abc';
export const VALID_AUTH = 'Basic ' + Buffer.from('mobile:' + VALID_ACCOUNT + ':' + VALID_TOKEN, 'utf8').toString('base64');

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { resolve({}); }
    });
  });
}
const json = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };

export async function startMockProxy() {
  const state = { authorization: 'Basic ' + Buffer.from('mobile:' + VALID_ACCOUNT + ':old-expired-token-value', 'utf8').toString('base64'), rejectNew: false, setupCalls: 0 };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname.replace(/\/+$/, '') || '/';
    if (p === '/health') {
      return json(res, 200, { ok: true, service: 'mcloud-ai-proxy', version: 2, pid: process.pid, pkgVersion: '1.7.4-test', srcSha: 'test', authorizationConfigured: true, apiKeyConfigured: true, tokenExpiresAt: '2027-01-31T03:23:55.458Z', userIdConfigured: true });
    }
    if (p === '/setup' && req.method === 'POST') {
      state.setupCalls++;
      const b = await readBody(req);
      const raw = String(b.text || b.authorization || '');
      const hit = /Basic\s+[A-Za-z0-9+/=]+/i.exec(raw);
      let auth = '', account = '';
      if (hit) {
        auth = hit[0];
        const parts = Buffer.from(auth.replace(/^Basic\s+/i, ''), 'base64').toString('utf8').split(':');
        account = parts[1] || '';
      } else {
        const m = /"token"\s*:\s*"([^"]{16,})"/.exec(raw);
        account = String(b.account || '');
        if (m && account) auth = 'Basic ' + Buffer.from('mobile:' + account + ':' + m[1], 'utf8').toString('base64');
      }
      if (!auth) return json(res, 400, { ok: false, error: { message: 'invalid credential' } });
      state.authorization = auth;
      return json(res, 200, { ok: true, account, expiresAt: '2027-02-28T00:00:00.000Z', userId: '10001' });
    }
    if (p === '/setup/test') {
      const ok = state.authorization === VALID_AUTH && !state.rejectNew;
      return json(res, 200, ok ? { ok: true, ms: 12, count: 27, models: ['huoshan_deepseek_v4_1_flash'], tokenExpiresAt: '2027-02-28T00:00:00.000Z' } : { ok: false, ms: 9, error: 'token rejected by fake upstream' });
    }
    json(res, 404, { ok: false, error: 'not found' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, state, port: server.address().port, close: () => new Promise((r) => server.close(r)) };
}

export async function startMockSite({ mode = 'header' } = {}) {
  const nonce = crypto.randomBytes(6).toString('hex');
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/' || url.pathname === '/w/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(`<!doctype html><meta charset="utf-8"><title>mock yun</title>
<input id="acct" value="${VALID_ACCOUNT}">
<div id="s">waiting</div>
<script>
(async () => {
  const mode = ${JSON.stringify(mode)};
  await new Promise(r => setTimeout(r, 250));
  if (mode === 'header') {
    const r = await fetch('/api/drive/list?x=${nonce}', { headers: { Authorization: ${JSON.stringify(VALID_AUTH)} } });
    document.getElementById('s').textContent = 'sent header ' + (await r.text());
  } else {
    const r = await fetch('/api/login/json?x=${nonce}', { method: 'POST', body: '{}' });
    const j = await r.json();
    document.getElementById('s').textContent = 'login token len ' + (j.data.token || '').length;
  }
})();
</script>`);
    }
    if (url.pathname === '/api/drive/list') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, echo: Array.isArray(req.headers.authorization) }));
    }
    if (url.pathname === '/api/login/json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ code: 0, data: { token: VALID_TOKEN, userDomainId: '10001', nickname: 'mock' } }));
    }
    res.writeHead(404); res.end('no');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  return { server, port, base: 'http://127.0.0.1:' + port, close: () => new Promise((r) => server.close(r)) };
}
