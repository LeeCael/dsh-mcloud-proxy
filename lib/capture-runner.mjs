/**
 * One-shot login capture helper. Spawned by the Host plugin with ELECTRON_RUN_AS_NODE=1 so it can use
 * Node 22+ built-in WebSocket (Chrome DevTools Protocol). It opens the user's DAILY Chromium browser
 * profile (same Microsoft sign-in, favorites and extensions) on the MCloud login page, waits for a
 * fresh credential, saves+verifies it through the local proxy, closes only the tab it opened, and
 * exits. Writes only a credential-free summary to --out. (Tests may request browserMode:"isolated".)
 */
import fs from 'node:fs';
import { attachCapture, closeBrowser, launchBrowser, openNewTab } from './browser.js';
import { httpJson, maskAccount, readRuntimeConfig, sleep } from './proxy.js';

const args = process.env.MCLOUD_CAPTURE_ARGS
  ? JSON.parse(process.env.MCLOUD_CAPTURE_ARGS)
  : JSON.parse(fs.readFileSync(process.env.MCLOUD_CAPTURE_ARGS_FILE, 'utf8'));
const report = (msg) => { try { process.stderr.write('[capture] ' + msg + '\n'); } catch {} };

let finished = false;
let launchedDaily = false;
async function finish(result) {
  if (finished) return;
  finished = true;
  try { fs.writeFileSync(args.out, JSON.stringify(result), { mode: 0o600 }); } catch {}
  if (!args.attachedPort) {
    // Daily mode: never close the user's browser (attachCapture already closed only our own tab).
    try { if (port && !launchedDaily) await closeBrowser(port); } catch {}
    try { fs.unlinkSync(args.marker); } catch {}
  }
  process.exit(0);
}

let port = 0;
let accepted = null;
let lastError = '';
let busy = false;
let windowClosed = false;
const started = Date.now();
const deadline = started + Number(args.timeoutSec || 300) * 1000;

async function onCapture(obs) {
  if (finished || accepted || busy) return;
  busy = true;
  try {
    const cfg = readRuntimeConfig(args.stateDir || args.runtimeDir);
    const currentAuth = String(cfg.authorization || '').trim();
    let body = null;
    if (obs.kind === 'authorization') {
      const auth = String(obs.authorization || '').trim();
      if (!/^Basic\s+[A-Za-z0-9+/=]{16,}$/.test(auth)) return;
      if (auth === currentAuth) { lastError = '页面携带的仍是当前已保存的旧令牌，等待重新登录'; return; }
      body = { text: auth };
    } else if (obs.kind === 'token') {
      const tok = String(obs.token || '');
      if (tok.length < 17 || tok.length > 4096 || !tok.includes('|')) return;
      if (tok === String(cfg.realToken || '')) { lastError = '捕获到的是登录前已存在的令牌，等待新的登录响应'; return; }
      body = { text: JSON.stringify({ token: tok, account: String(obs.account || '') }), account: String(obs.account || '') };
    } else {
      return;
    }
    report('observation ' + obs.kind + ' via ' + (obs.source || 'json') + ', validating');
    const saved = await httpJson(args.base + '/setup', { method: 'POST', body, timeoutMs: 12000 });
    if (!saved.ok || !saved.data || !saved.data.ok) {
      lastError = '代理拒绝保存: ' + ((saved.data && (saved.data.error && (saved.data.error.message || saved.data.error))) || ('HTTP ' + saved.status));
      return;
    }
    const test = await httpJson(args.base + '/setup/test', { timeoutMs: 30000 });
    const valid = !!(test.ok && test.data && test.data.ok);
    if (!valid) {
      if (currentAuth) {
        await httpJson(args.base + '/setup', { method: 'POST', body: { text: currentAuth }, timeoutMs: 8000 }).catch(() => {});
      }
      lastError = '新令牌未通过上游校验: ' + ((test.data && test.data.error) || ('HTTP ' + test.status));
      return;
    }
    const acct = String(saved.data.account || '');
    accepted = {
      ok: true,
      accountMasked: maskAccount(acct),
      expiresAt: saved.data.expiresAt || null,
      userId: saved.data.userId || null,
      source: obs.kind + ':' + (obs.source || 'json'),
      modelCount: (test.data && test.data.count) || 0,
    };
    report('accepted credential for ' + accepted.accountMasked + ', expires ' + accepted.expiresAt);
  } catch (e) {
    lastError = '保存/校验异常: ' + (e.message || e);
    report(lastError);
  } finally {
    busy = false;
  }
}

(async () => {
  try {
    if (args.attachedPort) {
      port = Number(args.attachedPort);
      report('attached debugPort=' + port);
    } else {
      const launched = await launchBrowser(args);
      port = launched.port;
      launchedDaily = !!launched.daily;
      report('browser pid=' + launched.pid + ' debugPort=' + port + ' profile=' + launched.dir + ' daily=' + launchedDaily + ' reused=' + !!launched.reused);
    }
    // Daily browser: always work in our own NEW TAB (never a new window, never close the browser).
    let targetId = '';
    if (launchedDaily) {
      try { targetId = await openNewTab(port, 'about:blank'); report('new tab targetId=' + targetId + ' reusedInstance=' + (args.attachedPort ? 'n/a' : 'see above')); }
      catch (e) { report('openNewTab failed: ' + (e && e.message)); }
    }
    await attachCapture({
      port,
      url: args.captureUrl || 'https://yun.139.com/w/#/',
      onCapture,
      done: () => !!accepted,
      timeoutMs: Math.max(1000, deadline - Date.now()),
      onClosed: () => { windowClosed = true; },
      allowLocalTest: args.allowLocalTest === true,
      closeTargetOnDone: launchedDaily,
      onTarget: (t) => { if (t && t.id) report('targetId=' + t.id); },
      targetId,
    });
    if (globalThis.__mcloudCaptureTargetId) report('targetId=' + globalThis.__mcloudCaptureTargetId);
    for (let i = 0; i < 600 && busy && !accepted; i++) await sleep(100);
    if (accepted) return await finish({ ...accepted, elapsedMs: Date.now() - started });
    const reason = windowClosed && !lastError
      ? '登录窗口已关闭，未取得新的登录凭据'
      : (lastError || '在等待时间内没有捕获到新的登录凭据（可能尚未完成登录或页面未发出带凭据的请求）');
    return await finish({ ok: false, error: reason, elapsedMs: Date.now() - started });
  } catch (e) {
    return await finish({ ok: false, error: e.message || String(e), elapsedMs: Date.now() - started });
  }
})();
