import fs from 'node:fs';
import path from 'node:path';
import { proxyHealth, readRuntimeConfig } from './proxy.js';
import { probeReasoning } from './probe.js';

/** Build the Host HTTP surface shared by the Settings page. No secret value ever crosses it. */
function isLoopbackHostname(hostname) {
  if (!hostname) return false;
  if (hostname === 'localhost') return true;
  const mapped = String(hostname).match(/^::ffff:(.+)$/i);
  if (mapped) return isLoopbackHostname(mapped[1]);
  if (hostname === '::1' || hostname === '0:0:0:0:0:0:0:1') return true;
  return /^127\.\d+\.\d+\.\d+$/.test(hostname);
}
function authorityHostname(host) {
  const s = String(host || '').trim().toLowerCase();
  if (!s) return '';
  if (s.startsWith('[')) { const end = s.indexOf(']'); return end > 0 ? s.slice(1, end) : ''; }
  const idx = s.lastIndexOf(':');
  if (idx >= 0 && s.indexOf(':') === idx) return s.slice(0, idx);
  return s;
}
/** Same-origin fence (used when route auth is anonymous; prevents cross-origin writes). */
export function allowSameOrigin(req, bindHost) {
  const headers = req.headers || {};
  const get = (k) => Array.isArray(headers[k]) ? String(headers[k][0] || '') : String(headers[k] || '');
  const host = get('host').trim();
  const hostname = authorityHostname(host);
  if (!host || !isLoopbackHostname(hostname)) return false;
  const site = get('sec-fetch-site').toLowerCase();
  if (site === 'cross-site') return false;
  const origin = get('origin').trim();
  if (origin === 'null') return false;
  if (!origin) return true;
  try { return new URL(origin).host.toLowerCase() === host.toLowerCase(); } catch { return false; }
}

export function createSettingsApi({ config, base, runtimeDir, stateDir, state, dir, startCapture, stopCapture, beginLogin, beginQrLogin, qrLoginView, ensureRunning, apiKey, checkOnce, bindHost, logout, syncModelsToDsh, modelSelectionView, setEnabledModels, llmCatalogView, archiveView, setSessionArchive, webSearchView, setWebSearch, pluginVersion, checkForUpdate, updateView, setUpdateSettings, dismissUpdateNotice, installUpdateNow, recordManualUpdateCheck }) {
  const maskAccount = (account) => {
    const s = String(account || '');
    if (!s) return '(未知)';
    if (s.length >= 7) return s.slice(0, 3) + '****' + s.slice(-4);
    return s[0] + '****';
  };
  const json = (res, code, obj) => {
    const body = JSON.stringify(obj);
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(body);
  };
  const readJson = (req) => new Promise((resolve, reject) => {
    const chunks = [];
    let n = 0;
    req.on('data', (c) => {
      n += c.length;
      if (n > 1024 * 1024) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(new Error('invalid JSON')); }
    });
    req.on('error', reject);
  });
  const publicConfig = () => ({
    runtimeDir: String(config.runtimeDir),
    host: String(config.host),
    port: Number(config.port),
    base,
    apiKeyEnv: String(config.apiKeyEnv),
    model: String(config.model),
    reasoningEffort: String(config.reasoningEffort),
    autoStart: config.autoStart !== false,
    autoCapture: config.autoCapture !== false,
    healthIntervalSec: Number(config.healthIntervalSec),
    refreshLeadDays: Number(config.refreshLeadDays),
    captureWaitSeconds: Number(config.captureWaitSeconds),
    captureUrl: String(config.captureUrl),
    dataDir: String(config.dataDir || ''),
    browserPath: String(config.browserPath || ''),
    browserMode: String(config.browserMode || 'profile'),
    browserUserDataDir: String(config.browserUserDataDir || ''),
    browserProfileDirectory: String(config.browserProfileDirectory || ''),
    nodePath: String(config.nodePath || ''),
    debugPort: Number(config.debugPort) || 0,
  });
  const healthView = async () => {
    const health = await proxyHealth(base);
    const cfg = readRuntimeConfig(stateDir || dir || runtimeDir);
    let upstream = null;
    const loggedIn = !!(health && health.authorizationConfigured && cfg.realToken);
    // Only ask upstream when there actually is a credential; when logged out /setup/test just fails.
    if (health && loggedIn) {
      try {
        const test = await fetch(base + '/setup/test', { signal: AbortSignal.timeout(15000) });
        const j = await test.json().catch(() => null);
        upstream = { ok: !!(test.ok && j && j.ok), count: (j && j.count) || 0, error: (j && j.error) || '' };
      } catch (e) { upstream = { ok: false, count: 0, error: e.message }; }
    }
    return {
      running: !!health,
      pid: health && health.pid,
      startedAt: health && health.startedAt,
      uptimeSec: health && health.uptimeSec,
      pkgVersion: health && health.pkgVersion,
      srcSha: health && health.srcSha,
      authorizationConfigured: !!(health && health.authorizationConfigured),
      apiKeyConfigured: !!(health && health.apiKeyConfigured),
      tokenExpiresAt: (health && health.tokenExpiresAt) || null,
      loggedIn,
      accountMasked: health && health.authorizationConfigured && cfg.realToken ? maskAccount(cfg.account) : '(未登录)',
      userIdConfigured: !!(health && health.userIdConfigured),
      authScope: health && health.authScope,
      upstream,
    };
  };
  const stateView = () => ({
    lastCheckAt: state.lastCheckAt || 0,
    lastCheckOk: state.lastCheckOk,
    lastError: state.lastError || '',
    capture: state.capture || null,
    captureRunning: !!state.captureRunning,
    providerSync: state.providerSync || null,
  });
  /** Idle wait for a running login so /action?wait=1 (used by the agent tool) can block for it. */
  const waitForLogin = async (timeoutMs = 360000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      const st = stateView();
      if (!st.captureRunning && state.capture) return state.capture;
      await new Promise((r) => setTimeout(r, 350));
    }
    return state.capture || { ok: false, message: '等待登录超时' };
  };

  return async function handler(req, res) {
    const u = new URL(req.url || '/', 'http://localhost');
    const p = u.pathname.replace(/^(?:\/api)?\/mcloud-proxy/, '').replace(/\/+$/, '') || '/';
    const method = String(req.method || 'GET').toUpperCase();
    try {
      if (!allowSameOrigin(req, bindHost)) return json(res, 403, { ok: false, error: 'forbidden origin' });
      // GET /api/mcloud-proxy/summary: one snapshot for the settings page, no secrets.
      if (method === 'GET' && p === '/summary') {
        const [health, s, llmCatalog, modelSelection] = await Promise.all([healthView(), Promise.resolve(stateView()), llmCatalogView ? llmCatalogView() : Promise.resolve(null), modelSelectionView ? modelSelectionView() : Promise.resolve(null)]);
        return json(res, 200, { ok: true, pluginVersion: String(pluginVersion || ''), config: publicConfig(), health, state: s, llmCatalog, modelSelection, archive: archiveView ? archiveView() : null, webSearch: webSearchView ? webSearchView() : null, qrLogin: qrLoginView ? qrLoginView() : null, update: updateView ? updateView() : null, credential: { apiKeyConfigured: !!(await apiKey()), apiKeyEnv: config.apiKeyEnv } });
      }
      // GET /mcloud-proxy/update-status: lightweight pending-update view for
      // the bottom-right popup (no health/upstream probing; safe to poll).
      if (method === 'GET' && p === '/update-status') {
        return json(res, 200, { ok: true, pluginVersion: String(pluginVersion || ''), update: updateView ? updateView() : null });
      }
      // GET /api/mcloud-proxy/health: fast health only.
      if (method === 'GET' && p === '/health') {
        return json(res, 200, { ok: true, health: await healthView(), state: stateView() });
      }
      // GET /api/mcloud-proxy/models: model ids from proxy /v1/models.
      if (method === 'GET' && p === '/models') {
        const key = await apiKey();
        try {
          const r = await fetch(base.replace(/\/+$/, '') + '/v1/models', { headers: key ? { authorization: 'Bearer ' + key } : {}, signal: AbortSignal.timeout(15000) });
          const j = await r.json().catch(() => null);
          const data = Array.isArray(j && j.data) ? j.data : [];
          return json(res, 200, { ok: r.ok, count: data.length, models: data.map((m) => ({ id: String(m.id || ''), name: String(m.display_name || m.id || ''), available: m.available !== false, reasoning: !!m.reasoning })).filter((m) => m.id) });
        } catch (e) { return json(res, 200, { ok: false, count: 0, models: [], error: e.message }); }
      }
      // POST /api/mcloud-proxy/action { action: 'start'|'stop'|'restart'|'check'|'capture'|'reasoning', ... }
      if (method === 'POST' && p === '/action') {
        const b = await readJson(req);
        const action = String(b.action || '');
        if (action === 'login') {
          if (!beginLogin) return json(res, 500, { ok: false, error: 'login 不可用' });
          // Non-blocking: open the default browser now; the settings page polls /summary until logged in.
          const r = beginLogin({ timeoutSec: Number(b.timeoutSec) || undefined, reason: 'manual' });
          if (b.wait) {
            const cap = await waitForLogin((Number(b.timeoutSec) || 360) * 1000 + 20000);
            return json(res, 200, { ok: !!cap.ok, message: cap.ok ? ('登录成功：账号 ' + (cap.accountMasked || '') + '，令牌到期 ' + (cap.expiresAt || '未知') + '。' + (cap.syncMessage ? ' ' + cap.syncMessage : '')) : ('登录未完成：' + (cap.message || '未知原因')), waiting: false, state: stateView() });
          }
          return json(res, 200, { ok: true, waiting: !!r.running, message: r.message, running: !!r.running, state: stateView() });
        }
        if (action === 'qrLogin') {
          if (!beginQrLogin) return json(res, 500, { ok: false, error: 'qrLogin 不可用' });
          const r = await beginQrLogin();
          return json(res, 200, { ok: !!r.ok, running: !!r.running, message: r.message, qrLogin: r.qrLogin || (qrLoginView ? qrLoginView() : null), state: stateView() });
        }
        if (action === 'start' || action === 'restart') {
          const h = await ensureRunning({ restart: action === 'restart' });
          const r = await checkOnce({ captureIfExpired: true });
          return json(res, 200, { ok: true, message: '代理运行中：pid ' + h.pid + '，上游校验：' + (r.upstreamOk ? '通过 (' + r.modelCount + ' 个模型)' : '失败 ' + (r.upstreamError || '')) });
        }
        if (action === 'stop') {
          const h = await proxyHealth(base);
          if (!h) return json(res, 200, { ok: true, message: '代理未在运行。' });
          try { process.kill(h.pid, 'SIGTERM'); } catch (e) { return json(res, 500, { ok: false, error: e.message }); }
          return json(res, 200, { ok: true, message: '已停止 pid ' + h.pid + '。' });
        }
        if (action === 'check') {
          const r = await checkOnce({ captureIfExpired: true });
          return json(res, 200, { ok: r.ok, message: r.ok ? '检查通过：上游凭据有效。' : (r.loggedIn ? '检查发现凭据异常：' + (r.upstreamError || '未知原因') : '尚未登录。'), state: stateView() });
        }
        if (action === 'capture') {
          const timeoutSec = Number(b.timeoutSec) || config.captureWaitSeconds || 300;
          const r = await startCapture({ timeoutSec, reason: 'manual' });
          return json(res, 200, {
            ok: !!r.ok,
            message: r.ok
              ? ('登录成功：账号 ' + (r.accountMasked || '') + '，令牌到期 ' + (r.expiresAt || '未知') + '。' + (r.syncMessage ? ' ' + r.syncMessage : ''))
              : ('登录未完成：' + (r.message || r.error || '未知原因')),
            state: stateView(),
          });
        }
        if (action === 'reasoning') {
          const effort = String(b.effort || config.reasoningEffort || 'high');
          const map = { off: 'off', low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' };
          const wire = map[effort] || effort;
          const model = String(b.model || config.model || 'deepseek-v4.1-flash');
          const key = await apiKey();
          if (!key) return json(res, 400, { ok: false, error: '缺少 ' + config.apiKeyEnv + '，无法自检' });
          const r = await probeReasoning(base, key, model, wire);
          return json(res, 200, {
            ok: r.ok,
            message: r.ok
              ? ('深度思考已生效：HTTP ' + r.httpStatus + '，用时 ' + r.elapsedMs + 'ms，尝试 ' + (r.attempts ? r.attempts.length : 1) + ' 次，单次最多思考 ' + r.reasoningChars + ' 字、正文 ' + r.contentChars + ' 字。')
              : ('未通过：' + (r.error || '未知原因')),
            result: { httpStatus: r.httpStatus, elapsedMs: r.elapsedMs, reasoningChars: r.reasoningChars, contentChars: r.contentChars, attempts: r.attempts ? r.attempts.length : 1 },
          });
        }
        if (action === 'stopCapture') {
          await stopCapture();
          return json(res, 200, { ok: true, message: '已关闭捕获窗口。' });
        }
        if (action === 'logout') {
          if (!logout) return json(res, 500, { ok: false, error: 'logout 不可用' });
          const r = await logout();
          return json(res, r.ok ? 200 : 500, { ...r, state: stateView() });
        }
        if (action === 'syncModels') {
          if (!syncModelsToDsh) return json(res, 500, { ok: false, error: 'syncModels 不可用' });
          const r = await syncModelsToDsh({ includeUnavailable: !!b.includeUnavailable });
          return json(res, r.ok ? 200 : 200, { ...r });
        }
        if (action === 'setModels') {
          if (!setEnabledModels) return json(res, 500, { ok: false, error: 'setModels 不可用' });
          const r = await setEnabledModels(b.models, b.contextWindows);
          return json(res, r.ok ? 200 : 400, { ...r, modelSelection: modelSelectionView ? await modelSelectionView() : null });
        }
        if (action === 'setArchive') {
          if (!setSessionArchive) return json(res, 500, { ok: false, error: 'setArchive 不可用' });
          if (typeof b.enabled !== 'boolean') return json(res, 400, { ok: false, error: 'enabled 必须是布尔值' });
          const r = await setSessionArchive(b.enabled);
          return json(res, r.ok ? 200 : 500, { ...r });
        }
        if (action === 'setWebSearch') {
          if (!setWebSearch) return json(res, 500, { ok: false, error: 'setWebSearch 不可用' });
          if (typeof b.enabled !== 'boolean') return json(res, 400, { ok: false, error: 'enabled 必须是布尔值' });
          const r = await setWebSearch(b.enabled);
          return json(res, r.ok ? 200 : 500, { ...r });
        }
        if (action === 'checkUpdate') {
          if (!checkForUpdate) return json(res, 500, { ok: false, error: 'checkUpdate 不可用' });
          const r = await checkForUpdate();
          if (recordManualUpdateCheck) { try { recordManualUpdateCheck(r); } catch {} }
          return json(res, 200, { ...r, update: updateView ? updateView() : null });
        }
        if (action === 'setUpdateSettings') {
          if (!setUpdateSettings) return json(res, 500, { ok: false, error: 'setUpdateSettings 不可用' });
          if (b.autoCheck !== undefined && typeof b.autoCheck !== 'boolean') return json(res, 400, { ok: false, error: 'autoCheck 必须是布尔值' });
          if (b.autoInstall !== undefined && typeof b.autoInstall !== 'boolean') return json(res, 400, { ok: false, error: 'autoInstall 必须是布尔值' });
          const r = setUpdateSettings({ autoCheck: b.autoCheck, autoInstall: b.autoInstall });
          return json(res, 200, { ...r });
        }
        if (action === 'dismissUpdate') {
          if (!dismissUpdateNotice) return json(res, 500, { ok: false, error: 'dismissUpdate 不可用' });
          const r = dismissUpdateNotice(b.version);
          return json(res, 200, { ...r });
        }
        if (action === 'installUpdate') {
          if (!installUpdateNow) return json(res, 500, { ok: false, error: 'installUpdate 不可用' });
          const r = await installUpdateNow();
          return json(res, 200, { ...r });
        }
        return json(res, 400, { ok: false, error: '未知操作: ' + action });
      }
      return json(res, 404, { ok: false, error: 'not found' });
    } catch (e) {
      return json(res, 500, { ok: false, error: e && e.message ? e.message : String(e) });
    }
  };
}
