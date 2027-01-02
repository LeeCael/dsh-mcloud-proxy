import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { defaultDataDir, httpJson, maskAccount, proxyHealth as probeHealth, launchProxy, migrateLegacyStateFiles, migrateRuntimeState, readRuntimeConfig, sleep, sessionArchiveView, webSearchView } from './lib/proxy.js';
import { probeReasoning } from './lib/probe.js';
import { closeBrowser, closeTarget, resolveBrowser, wipeBrowserProfile } from './lib/browser.js';
import { createSettingsApi } from './lib/api.js';
import { checkForUpdate, localPluginVersion, shouldAutoCheck, shouldNotifyUpdate, pendingUpdateFrom } from './lib/update.js';
import {
  PROVIDER_ROW_ID, getService, toPiAiModels, syncApiKeyCredential, upsertProviderRow, removeProviderRow, fetchProxyModels,
  CONTEXT_WINDOW_CHOICES, defaultContextWindow,
} from './lib/provider-sync.js';
import { mergeSources, presentSearchCall, presentSearchResult, webSearchOutput } from './lib/web-search.js';
import { QrLoginSession, pcAuthorization } from './lib/qr-login.js';
import { qrSvg } from './lib/qr-svg.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUNNER = path.join(HERE, 'lib', 'capture-runner.mjs');

// No hard service dependencies: generations/profiles differ in which services exist
// (headless has no webServer, early hosts may lack credentials), and a hard inject
// would keep the whole plugin from mounting. Each service is picked up when present
// (directly, or via ctx.inject below) and every use is capability-checked.
export const inject = [];
export const name = 'mcloud-proxy';

const DEFAULTS = {
  runtimeDir: '',
  host: '127.0.0.1',
  port: 8787,
  autoStart: true,
  // A fresh install starts logged out. Never pop a browser on its own; only the user's click
  // on "登录" opens it. Set true explicitly to allow proactive renewal while already logged in.
  autoCapture: false,
  healthIntervalSec: 600,
  refreshLeadDays: 2,
  captureWaitSeconds: 300,
  captureUrl: 'https://yun.139.com/w/#/',
  nodePath: '',
  browserPath: '',
  // 'isolated' = dedicated throwaway profile with a loopback DevTools port: the login page is
  // watched from the first request, so the token is captured the moment the user signs in and
  // the window closes itself. Never touches the user's daily browser profile or its sign-ins.
  browserMode: 'isolated',
  debugPort: 0,
  dataDir: '',
  apiKeyEnv: 'MCLOULD_API_KEY',
  model: 'deepseek-v4.1-flash',
  reasoningEffort: 'high',
  // Context window (tokens) declared to DSH. 0 = auto: per-model defaults
  // (Qwen 262144, DeepSeek/GLM/Seed 131072, Jiutian 65536), each adjustable
  // per model in Settings. A positive integer here forces that value for
  // EVERY model and overrides the per-model choices.
  contextWindow: 0,
  // Long-conversation history archiving in the bundled proxy (SESSION_ARCHIVE):
  // on by default so long tasks keep their memory via an attachment in the
  // user's own cloud drive. The Settings toggle overrides this initial value
  // (persisted), and an explicit SESSION_ARCHIVE env var overrides both.
  sessionArchive: true,
  // Upstream web search (the runtime's WEB_SEARCH): on by default, also for
  // users upgrading from older versions (no persisted choice yet = on; an
  // explicit Settings off is persisted and respected). Each chat request
  // then triggers an extra upstream search, counted as one more search.
  // The Settings toggle overrides this initial value; an explicit
  // WEB_SEARCH env var overrides both.
  webSearch: true,
  // Update behaviour. autoCheckUpdate: shortly after startup, check GitHub
  // for a newer version (throttled to once per 24h) and pop a bottom-right
  // notice when one exists. autoInstallUpdate: when a newer version is
  // found, install it automatically via the host pluginManager (needs a
  // host with updateBundle, 0.2.2+; older hosts just show the notice).
  // Both have Settings toggles; the persisted toggle wins over these
  // initial values. Auto-install defaults OFF: replacing the running
  // plugin is the user's call to enable.
  autoCheckUpdate: true,
  autoInstallUpdate: false,
};

const nowIso = () => new Date().toISOString();
const text = (value) => [{ type: 'text', text: String(value ?? '') }];
const outSchema = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: { text: { type: 'string' } },
  },
  render: (_args, value) => text(value && value.text),
};

function stateDir(config) {
  return config.dataDir || defaultDataDir();
}

function resolveRuntimeDir(config) {
  const explicit = String(config.runtimeDir || process.env.MCLOUD_RUNTIME_DIR || '').trim();
  if (explicit) return explicit;
  // Bundled runtime (if present) or a sibling mc-loud-proxy-runtime next to the plugin/package.
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.join(HERE, 'runtime'),
    path.join(here, 'runtime'),
    path.join(path.dirname(here), 'mc-loud-proxy-runtime'),
  ];
  for (const p of candidates) {
    try { if (fs.statSync(path.join(p, 'server.mjs')).isFile()) return p; } catch {}
  }
  return path.join(HERE, 'runtime');
}

export function apply(ctx, rawConfig = {}) {
  const config = { ...DEFAULTS, ...(rawConfig || {}) };
  const base = 'http://' + (config.host || '127.0.0.1') + ':' + Number(config.port || 8787);
  const runtimeDir = resolveRuntimeDir(config);
  const dir = stateDir(config);
  fs.mkdirSync(dir, { recursive: true });
  // Login state lives in the state dir, never the package dir (updates
  // replace the package). Migrate pre-1.5 package/tmp state before any
  // config read so upgrading never logs the user out.
  try { migrateLegacyStateFiles(dir); } catch {}
  try { migrateRuntimeState(runtimeDir, dir); } catch {}
  const statePath = path.join(dir, 'state.json');
  const markerPath = path.join(dir, 'capture.pid.json');
  const modelsSelectionPath = path.join(dir, 'enabled-models.json');
  const contextWindowsPath = path.join(dir, 'context-windows.json');
  const sessionArchivePath = path.join(dir, 'session-archive.json');
  const webSearchPath = path.join(dir, 'web-search.json');
  const updateSettingsPath = path.join(dir, 'update-settings.json');
  const updateStatePath = path.join(dir, 'update-state.json');
  const log = (...a) => { try { (ctx.logger || console).info?.('[mcloud-proxy]', ...a); } catch {} };
  // Optional services, captured as they appear. Older Cordis generations only
  // hand a service to fibers that declared it, so ctx.get() on the root ctx can
  // come back empty there; ctx.inject([name]) is the cross-generation way to
  // pick each one up without making it a hard dependency of the whole plugin.
  const capturedServices = {};
  const serviceCtx = {
    get: (name) => capturedServices[name] || getService(ctx, name),
  };
  if (typeof ctx.inject === 'function') {
    for (const name of ['credentials', 'configEditor', 'settings', 'llm', 'pluginManager']) {
      try {
        ctx.inject([name], (host) => {
          const svc = getService(host, name);
          if (svc) capturedServices[name] = svc;
        });
      } catch { /* service absent on this host/profile */ }
    }
  }

  let state = {
    startedByPlugin: false,
    startedAt: 0,
    lastCheckAt: 0,
    lastCheckOk: null,
    lastFocusAt: 0,
    lastFocusNote: '',
    lastError: '',
    capture: null, // { ok, accountMasked, expiresAt, at, source, message }
    captureRunning: false,
    providerRowId: PROVIDER_ROW_ID,
  };
  try { Object.assign(state, JSON.parse(fs.readFileSync(statePath, 'utf8'))); } catch {}
  state.captureRunning = false;
  state.startedByPlugin = false;
  state.providerRowId = PROVIDER_ROW_ID;
  const save = () => { try { fs.writeFileSync(statePath, JSON.stringify(state, null, 2), { mode: 0o600 }); } catch {} };

  // Selected model ids to expose in DSH's model picker. null = all available models (default).
  let selectedModelIds = null;
  try {
    const raw = JSON.parse(fs.readFileSync(modelsSelectionPath, 'utf8'));
    if (Array.isArray(raw) && raw.length) selectedModelIds = raw.map(String);
  } catch {}
  const saveModelsSelection = () => {
    try {
      if (selectedModelIds && selectedModelIds.length) fs.writeFileSync(modelsSelectionPath, JSON.stringify(selectedModelIds, null, 2), { mode: 0o600 });
      else fs.unlinkSync(modelsSelectionPath);
    } catch {}
  };

  // Per-model context-window choices from Settings: { modelId: tokens }.
  // Only explicit choices are stored; absent = the per-model default.
  let contextWindowChoices = {};
  try {
    const raw = JSON.parse(fs.readFileSync(contextWindowsPath, 'utf8'));
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [id, v] of Object.entries(raw)) {
        if (CONTEXT_WINDOW_CHOICES.includes(Number(v))) contextWindowChoices[String(id)] = Number(v);
      }
    }
  } catch {}
  const saveContextWindowChoices = () => {
    try {
      if (Object.keys(contextWindowChoices).length) fs.writeFileSync(contextWindowsPath, JSON.stringify(contextWindowChoices, null, 2), { mode: 0o600 });
      else fs.unlinkSync(contextWindowsPath);
    } catch {}
  };

  // Long-conversation history archive toggle (Settings). Persisted choice wins
  // over the config default; an explicit SESSION_ARCHIVE env var wins over both
  // (see proxyEnv). Default on.
  let sessionArchiveEnabled = config.sessionArchive !== false;
  try {
    const raw = JSON.parse(fs.readFileSync(sessionArchivePath, 'utf8'));
    if (raw && typeof raw.enabled === 'boolean') sessionArchiveEnabled = raw.enabled;
  } catch {}
  const saveSessionArchive = () => {
    try { fs.writeFileSync(sessionArchivePath, JSON.stringify({ enabled: sessionArchiveEnabled }, null, 2), { mode: 0o600 }); } catch {}
  };
  // Archive state of the proxy process THIS plugin instance launched:
  // true/false when known, null when the running proxy was started elsewhere
  // (its environment cannot be read back; /health does not report it).
  let archiveActiveKnown = null;
  const archiveView = () => {
    const v = sessionArchiveView({ sessionArchive: sessionArchiveEnabled });
    return { ...v, active: archiveActiveKnown };
  };
  async function setSessionArchive(enabled) {
    sessionArchiveEnabled = !!enabled;
    saveSessionArchive();
    const view = archiveView();
    if (view.envOverride !== null) {
      return { ok: true, archive: view, message: '已保存，但环境变量 SESSION_ARCHIVE 已显式设置为' + (view.envOverride ? '开' : '关') + '，它优先于设置页开关，归档当前按环境变量' + (view.envOverride ? '开启' : '关闭') + '。' };
    }
    const { running } = await proxyState();
    if (!running) {
      return { ok: true, archive: view, message: '长对话历史归档已' + (sessionArchiveEnabled ? '开启' : '关闭') + '，代理下次启动时生效。' };
    }
    // The toggle only reaches the proxy through its launch environment, so
    // apply it now by restarting the proxy (same as the 重启代理 button).
    try {
      await ensureRunning({ restart: true });
      return { ok: true, archive: archiveView(), message: '长对话历史归档已' + (sessionArchiveEnabled ? '开启' : '关闭') + '，代理已重启生效。' };
    } catch (e) {
      return { ok: false, archive: archiveView(), message: '已保存开关，但重启代理失败（' + e.message + '）；手动点「重启代理」后生效。' };
    }
  }

  // Web search toggle (Settings). No persisted file (fresh install or
  // upgrade from an older version) = default on; a persisted explicit
  // choice wins over the config default; an explicit WEB_SEARCH env var
  // wins over both (see proxyEnv).
  let webSearchEnabled = config.webSearch !== false;
  try {
    const raw = JSON.parse(fs.readFileSync(webSearchPath, 'utf8'));
    if (raw && typeof raw.enabled === 'boolean') webSearchEnabled = raw.enabled;
  } catch {}
  const saveWebSearch = () => {
    try { fs.writeFileSync(webSearchPath, JSON.stringify({ enabled: webSearchEnabled }, null, 2), { mode: 0o600 }); } catch {}
  };
  let webSearchActiveKnown = null;
  const webSearchViewNow = () => {
    const v = webSearchView({ webSearch: webSearchEnabled });
    return { ...v, active: webSearchActiveKnown };
  };
  async function setWebSearch(enabled) {
    webSearchEnabled = !!enabled;
    saveWebSearch();
    const view = webSearchViewNow();
    if (view.envOverride !== null) {
      return { ok: true, webSearch: view, message: '已保存，但环境变量 WEB_SEARCH 已显式设置为' + (view.envOverride ? '开' : '关') + '，它优先于设置页开关，联网搜索当前按环境变量' + (view.envOverride ? '开启' : '关闭') + '。' };
    }
    const { running } = await proxyState();
    if (!running) {
      return { ok: true, webSearch: view, message: '联网搜索已' + (webSearchEnabled ? '开启' : '关闭') + '，代理下次启动时生效。' };
    }
    try {
      await ensureRunning({ restart: true });
      return { ok: true, webSearch: webSearchViewNow(), message: '联网搜索已' + (webSearchEnabled ? '开启' : '关闭') + '，代理已重启生效。' };
    } catch (e) {
      return { ok: false, webSearch: webSearchViewNow(), message: '已保存开关，但重启代理失败（' + e.message + '）；手动点「重启代理」后生效。' };
    }
  }

  // ---- update check / auto-update ---------------------------------------
  // Settings toggles (persisted choice wins over config initial values):
  // autoCheck = startup auto-detection + bottom-right notice (default on);
  // autoInstall = install a found update automatically (default off).
  let autoCheckUpdate = config.autoCheckUpdate !== false;
  let autoInstallUpdate = config.autoInstallUpdate === true;
  try {
    const raw = JSON.parse(fs.readFileSync(updateSettingsPath, 'utf8'));
    if (raw && typeof raw.autoCheck === 'boolean') autoCheckUpdate = raw.autoCheck;
    if (raw && typeof raw.autoInstall === 'boolean') autoInstallUpdate = raw.autoInstall;
  } catch {}
  const saveUpdateSettings = () => {
    try { fs.writeFileSync(updateSettingsPath, JSON.stringify({ autoCheck: autoCheckUpdate, autoInstall: autoInstallUpdate }, null, 2), { mode: 0o600 }); } catch {}
  };
  // Auto-check bookkeeping: last run time (24h throttle), the version the
  // user already dismissed the notice for, and the pending update the
  // bottom-right popup should show (survives restarts until dismissed,
  // installed, or superseded by a check that finds nothing newer).
  let updateState = { lastAutoCheckAt: 0, notifiedVersion: '', pending: null, lastAutoInstall: null };
  try {
    const raw = JSON.parse(fs.readFileSync(updateStatePath, 'utf8'));
    if (raw && typeof raw === 'object') {
      updateState.lastAutoCheckAt = Number(raw.lastAutoCheckAt) || 0;
      updateState.notifiedVersion = String(raw.notifiedVersion || '');
      updateState.pending = raw.pending && raw.pending.latest ? raw.pending : null;
      updateState.lastAutoInstall = raw.lastAutoInstall || null;
    }
  } catch {}
  const saveUpdateState = () => {
    try { fs.writeFileSync(updateStatePath, JSON.stringify(updateState, null, 2), { mode: 0o600 }); } catch {}
  };
  const pluginManagerSvc = () => {
    const pm = getService(serviceCtx, 'pluginManager');
    return pm && typeof pm.updateBundle === 'function' ? pm : null;
  };
  const updateView = () => ({
    autoCheck: autoCheckUpdate,
    autoInstall: autoInstallUpdate,
    canAutoInstall: !!pluginManagerSvc(),
    lastAutoCheckAt: updateState.lastAutoCheckAt || 0,
    // The popup shows only a pending update the user has not dismissed.
    pending: updateState.pending && shouldNotifyUpdate({ ok: true, updateAvailable: true, latest: updateState.pending.latest }, updateState.notifiedVersion)
      ? updateState.pending : null,
    lastAutoInstall: updateState.lastAutoInstall,
  });
  function setUpdateSettings({ autoCheck, autoInstall } = {}) {
    if (typeof autoCheck === 'boolean') autoCheckUpdate = autoCheck;
    if (typeof autoInstall === 'boolean') autoInstallUpdate = autoInstall;
    saveUpdateSettings();
    return {
      ok: true,
      update: updateView(),
      message: '自动检测更新已' + (autoCheckUpdate ? '开启（启动后自动检查，有新版右下角弹窗）' : '关闭（只在手动点「检查更新」时联网）')
        + '；自动更新已' + (autoInstallUpdate
          ? (pluginManagerSvc() ? '开启（发现新版会自动安装）' : '开启，但当前 DSH 版本不支持自动安装，发现新版只会弹窗提示')
          : '关闭（发现新版只弹窗，不自动安装）') + '。',
    };
  }
  function dismissUpdateNotice(version) {
    const v = String(version || (updateState.pending && updateState.pending.latest) || '');
    if (v) updateState.notifiedVersion = v;
    saveUpdateState();
    return { ok: true, update: updateView(), message: '已关闭更新提示' + (v ? '（' + v + ' 不再弹窗）' : '') + '。' };
  }
  /**
   * Install the pending (or freshly checked) update through the host
   * pluginManager. Git installs update only to a spec pinned to a full
   * commit of the same repository, which is exactly our installTarget.
   * Hosts without updateBundle (pre-0.2.2) cannot do this: report honestly
   * and leave the copyable target as the manual path.
   */
  async function installUpdateNow() {
    const pm = pluginManagerSvc();
    let pending = updateState.pending;
    if (!pending) {
      const r = await checkForUpdate();
      pending = pendingUpdateFrom(r);
      if (pending) { updateState.pending = pending; saveUpdateState(); }
      else return { ok: false, update: updateView(), message: r && r.ok ? '当前已是最新版本，无需更新。' : ('检查更新失败：' + ((r && r.error) || '未知原因')) };
    }
    if (!pm) {
      return { ok: false, update: updateView(), message: '当前 DSH 版本不支持自动安装（需要 0.2.2 及以上）。可复制更新安装目标手动更新：' + pending.installTarget };
    }
    if (!pending.commit) {
      return { ok: false, update: updateView(), message: '没拿到新版本的提交哈希，无法钉版自动安装。可手动更新：' + pending.installTarget };
    }
    try {
      const res = await pm.updateBundle('dsh-mcloud-proxy', pending.latest, { spec: pending.installTarget });
      const failed = res && res.result && (res.result.application === 'failed' || res.result.application === 'cancelled');
      const record = { version: pending.latest, at: Date.now(), ok: !failed, step: (res && res.step) || '', error: failed && res.result.error ? String(res.result.error.diagnostic || res.result.error.code || '') : '' };
      updateState.lastAutoInstall = record;
      if (!failed) {
        // Installed: no more popup for this version. The running code is
        // replaced on reload/restart by the host; say so plainly.
        updateState.notifiedVersion = pending.latest;
        updateState.pending = null;
      }
      saveUpdateState();
      return {
        ok: !failed,
        update: updateView(),
        message: failed
          ? '自动更新到 ' + pending.latest + ' 失败' + (record.error ? '：' + record.error : '') + '。可复制更新安装目标手动更新。'
          : '已自动更新到 ' + pending.latest + '。如界面没有自动刷新，重启 DSH 后生效。',
      };
    } catch (e) {
      updateState.lastAutoInstall = { version: pending.latest, at: Date.now(), ok: false, step: '', error: String((e && e.message) || e) };
      saveUpdateState();
      return { ok: false, update: updateView(), message: '自动更新失败：' + ((e && e.message) || e) + '。可复制更新安装目标手动更新。' };
    }
  }
  /**
   * One startup auto-check: throttled, silent unless a new version exists.
   * Never throws; a failed check just waits for the next startup (the
   * throttle timestamp is only stamped on a completed check, so a network
   * outage at boot retries next launch instead of waiting 24h).
   */
  async function autoCheckUpdateOnce() {
    if (disposed) return;
    if (!shouldAutoCheck({ enabled: autoCheckUpdate, lastAutoCheckAt: updateState.lastAutoCheckAt })) return;
    let r;
    try { r = await checkForUpdate(); } catch { return; }
    if (!r || !r.ok) return;
    updateState.lastAutoCheckAt = Date.now();
    const pending = pendingUpdateFrom(r, updateState.lastAutoCheckAt);
    updateState.pending = pending; // null when up to date: clears stale popup
    saveUpdateState();
    if (pending) {
      log('update available:', pending.current, '->', pending.latest);
      if (autoInstallUpdate) {
        const res = await installUpdateNow();
        log('auto-install:', res.message);
      }
    }
  }

  let disposed = false;
  let captureChild = null;
  let capturePort = 0;
  let captureTargetId = '';
  let captureDaily = false;
  let captureTimer = null;
  let loggedInNotice = '';
  let loginStarting = false;
  let loginPromise = null;
  let loginStartedAt = 0;
  const cleanups = [];

  async function apiKey() {
    try {
      const creds = getService(serviceCtx, 'credentials');
      if (creds && typeof creds.resolve === 'function') {
        const hit = await creds.resolve(config.apiKeyEnv);
        if (hit && hit.value) return String(hit.value);
        if (typeof hit === 'string' && hit) return hit;
      }
    } catch { /* fall through */ }
    const cfg = readRuntimeConfig(dir);
    return String(cfg.apiKey || '');
  }

  async function proxyState() {
    const health = await probeHealth(base);
    return { health, running: !!health };
  }

  async function ensureRunning({ restart = false } = {}) {
    let { health, running } = await proxyState();
    if (running && !restart) return health;
    if (running && restart) {
      // Restart only a process that is clearly our runtime.
      try { process.kill(health.pid, 'SIGTERM'); } catch {}
      for (let i = 0; i < 30; i++) {
        await sleep(200);
        if (!(await probeHealth(base))) break;
      }
    }
    const launched = launchProxy(runtimeDir, { ...config, stateDir: dir, sessionArchive: sessionArchiveEnabled, webSearch: webSearchEnabled });
    archiveActiveKnown = launched.sessionArchive;
    webSearchActiveKnown = launched.webSearch;
    state.startedByPlugin = true;
    state.startedAt = launched.pid;
    save();
    for (let i = 0; i < 40; i++) {
      await sleep(250);
      health = await probeHealth(base);
      if (health) return health;
    }
    throw new Error('代理进程已启动但健康检查未通过，请查看 ' + path.join(dir, 'server.log') + ' 与 server.log.err');
  }

  function writeCaptureResult(result) {
    state.capture = {
      ok: !!result.ok,
      accountMasked: result.accountMasked || '',
      expiresAt: result.expiresAt || null,
      at: Date.now(),
      source: result.source || '',
      message: result.ok ? '已捕获并校验新凭据' : (result.error || '捕获失败'),
      modelCount: result.modelCount || 0,
      syncMessage: result.syncMessage || '',
    };
    save();
  }

  /**
   * Open the dedicated capture window. Resolves when the credential is saved and verified,
   * the window is closed, or the wait budget ends. Never returns the credential itself.
   */
  async function startCapture({ timeoutSec = Number(config.captureWaitSeconds) || 300, reason = 'manual' } = {}) {
    if (captureChild) return { ok: false, running: true, message: '登录窗口已打开，请在弹出的浏览器中完成登录' };
    const health = await ensureRunning().catch((e) => { state.lastError = e.message; save(); return null; });
    if (!health) return { ok: false, message: state.lastError || '代理未运行' };
    const dailyMode = (config.browserMode || 'profile') !== 'isolated';
    const stamp = Date.now();
    const outPath = path.join(dir, 'capture-result-' + stamp + '.json');
    // Clean up a capture browser left by an earlier DSH process that died mid-capture.
    // Only an ISOLATED browser belongs to us entirely; the daily browser is never closed here.
    let orphanPort = 0;
    try {
      const prev = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
      if (prev && Date.now() - Number(prev.at || 0) < 7200000) orphanPort = Number(prev.port) || 0;
    } catch {}
    if (orphanPort) {
      if (!dailyMode) { try { await closeBrowser(orphanPort); await sleep(600); } catch {} }
      try { fs.unlinkSync(markerPath); } catch {}
    }
    const args = {
      runtimeDir, stateDir: dir, base,
      captureUrl: config.captureUrl || DEFAULTS.captureUrl,
      debugPort: Number(config.debugPort) || 0,
      browserPath: config.browserPath || '',
      browserMode: dailyMode ? 'profile' : 'isolated',
      browserUserDataDir: config.browserUserDataDir || '',
      browserProfileDirectory: config.browserProfileDirectory || '',
      dataDir: config.dataDir || '',
      timeoutSec: Math.max(20, Math.min(1800, Number(timeoutSec) || 300)),
      out: outPath, marker: markerPath, trigger: reason,
    };
    const env = { ...process.env, MCLOUD_CAPTURE_ARGS: JSON.stringify(args) };
    if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
    let child;
    try {
      child = spawn(process.execPath, [RUNNER], { cwd: HERE, env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    } catch (e) {
      state.capture = { ok: false, at: Date.now(), message: '无法启动捕获进程: ' + e.message };
      save();
      return state.capture;
    }
    captureChild = child;
    state.captureRunning = true;
    save();
    let stderrTail = '';
    child.stderr.on('data', (d) => {
      const s = String(d);
      stderrTail = (stderrTail + s).slice(-1500);
      for (const line of s.split(/\r?\n/)) {
        const m = /debugPort=(\d+)/.exec(line);
        if (m) { capturePort = Number(m[1]); args.port = capturePort; try { fs.writeFileSync(markerPath, JSON.stringify({ port: capturePort, pid: child.pid, at: stamp, reason }), { mode: 0o600 }); } catch {} }
        const tm = /targetId=(\S+)/.exec(line);
        if (tm) captureTargetId = tm[1];
        const dm = /daily=(true|false)/.exec(line);
        if (dm) captureDaily = dm[1] === 'true';
        const cm = /credential accepted .*?expires=(\S*)/.exec(line);
        if (cm) { state.capture = { ok: null, at: startedAt, message: '已捕获到凭据，正在校验…' }; save(); }
      }
    });
    const startedAt = Date.now();
    state.capture = { ok: null, at: startedAt, message: '已在独立浏览器窗口打开中国移动云盘，请在该窗口完成登录…' };
    save();
    log('capture started', reason, 'timeout', args.timeoutSec + 's');
    await new Promise((resolve) => {
      let settled = false;
      const settle = () => { if (!settled) { settled = true; resolve(); } };
      child.once('exit', settle);
      child.once('error', settle);
      // Hard ceiling: the runner has its own timeout; this only protects against a hung child.
      const guard = setTimeout(() => { try { child.kill(); } catch {} settle(); }, (args.timeoutSec + 45) * 1000);
      if (guard.unref) guard.unref();
      child.once('exit', () => clearTimeout(guard));
    });
    captureChild = null;
    state.captureRunning = false;
    try { fs.unlinkSync(markerPath); } catch {}
    let result = null;
    try { result = JSON.parse(fs.readFileSync(outPath, 'utf8')); } catch {}
    try { fs.unlinkSync(outPath); } catch {}
    if (!result) {
      const lastLine = stderrTail.trim().split(/\r?\n/).pop() || '';
      result = { ok: false, error: state.capture && state.capture.ok === false ? state.capture.message : ('捕获进程异常退出: ' + (lastLine || '无输出')) };
    }
    capturePort = 0;
    captureTargetId = '';
    captureDaily = dailyMode;
    if (disposed) return result;
    writeCaptureResult(result);
    log('capture finished', result.ok ? 'ok' : result.error);
    if (result.ok && config.autoSyncModels !== false) {
      try {
        const sync = await syncModelsToDsh();
        result.syncMessage = sync.message;
      } catch (e) {
        result.syncMessage = '模型自动同步失败：' + (e.message || e);
      }
      writeCaptureResult({ ...result, message: (result.ok ? '已捕获并校验新凭据' : result.message) + (result.syncMessage ? '；' + result.syncMessage : '') });
    }
    return result;
  }

  async function stopCapture() {
    // Daily browser: close ONLY the tab this plugin opened; never the user's browser.
    // Isolated (test/opt-in) browser: close the whole dedicated instance.
    if (capturePort) {
      if (captureDaily) { try { await closeTarget(capturePort, captureTargetId); } catch {} }
      else { try { await closeBrowser(capturePort); } catch {} }
    }
    if (captureChild) { try { captureChild.kill(); } catch {} }
    try { fs.unlinkSync(markerPath); } catch {}
    if (!captureDaily) {
      // Give an isolated browser time to release the profile before the next launch reuses it.
      for (let i = 0; i < 20; i++) {
        await sleep(200);
        if (!(await probePortAlive(config))) break;
      }
    }
  }

  /**
   * Fire-and-forget login flow used by the Settings panel and the mcloud_proxy_login tool.
   * Opens the user's default Chromium browser immediately; the returned promise settles when
   * the credential is captured and verified (or the window closes/times out).
   */
  async function beginLogin({ timeoutSec, reason = 'manual' } = {}) {
    if (loginStarting || captureChild) return { started: false, running: true, message: '登录窗口已打开，请在弹出的浏览器中完成登录' };
    loginStarting = true;
      state.captureRunning = true;
      state.capture = { ok: null, at: Date.now(), message: '正在打开浏览器…' };
      save();
      const daily = (config.browserMode || 'profile') !== 'isolated';
      // Isolated capture window: the plugin launches its own browser with a loopback DevTools port,
      // injects the credential hook before the first request, and captures the token the moment the
      // user signs in. The daily browser is never touched.
      const promise = startCapture({ timeoutSec: Number(timeoutSec) || Number(config.captureWaitSeconds) || 300, reason })
        .catch((e) => {
          const r = { ok: false, error: e && e.message ? e.message : String(e) };
          state.capture = { ok: false, at: Date.now(), message: r.error };
          save();
          return r;
        })
        .finally(() => { loginStarting = false; loginPromise = null; });
      loginPromise = promise;
      loginStartedAt = Date.now();
      promise.then((result) => {
        if (result && result.ok) loggedInNotice = result.accountMasked || '已登录';
      });
    return { started: true, running: true, message: '已打开独立浏览器窗口，请在该窗口登录中国移动云盘', promise };
  }

  // ---- QR sign-in (pure HTTP, no browser; works in Safari too) ------------
  // In-memory only: the QR content is a short-lived session secret, so it is
  // never persisted to state.json or logged. The Settings page receives the
  // rendered SVG over the same-origin API and polls /summary for status.
  let qrLoginState = null; // { status, message, expiresAt, qrSvg, accountMasked }
  let qrLoginPromise = null;
  const qrLoginView = () => (qrLoginState ? { ...qrLoginState } : null);

  async function acceptQrCredential(account, token) {
    const health = await ensureRunning().catch((e) => { state.lastError = e.message; save(); return null; });
    if (!health) return { ok: false, error: state.lastError || '代理未运行' };
    const previousAuth = String(readRuntimeConfig(dir).authorization || '').trim();
    const auth = pcAuthorization(account, token);
    const saved = await httpJson(base + '/setup', { method: 'POST', body: { text: auth }, timeoutMs: 12000 });
    if (!saved.ok || !saved.data || !saved.data.ok) {
      return { ok: false, error: '代理拒绝保存: ' + ((saved.data && (saved.data.error && (saved.data.error.message || saved.data.error))) || ('HTTP ' + saved.status)) };
    }
    const test = await httpJson(base + '/setup/test', { timeoutMs: 30000 });
    if (!(test.ok && test.data && test.data.ok)) {
      // Roll back so a rejected pc: ticket never replaces a working login.
      if (previousAuth && previousAuth !== auth) {
        await httpJson(base + '/setup', { method: 'POST', body: { text: previousAuth }, timeoutMs: 8000 }).catch(() => {});
      }
      return { ok: false, error: '扫码凭据未通过上游校验: ' + ((test.data && test.data.error) || ('HTTP ' + test.status)) };
    }
    const result = {
      ok: true,
      accountMasked: maskAccount(String(saved.data.account || account)),
      expiresAt: saved.data.expiresAt || null,
      source: 'qr-login',
      modelCount: (test.data && test.data.count) || 0,
    };
    writeCaptureResult(result);
    if (config.autoSyncModels !== false) {
      try {
        const sync = await syncModelsToDsh();
        result.syncMessage = sync.message;
      } catch (e) {
        result.syncMessage = '模型自动同步失败：' + (e.message || e);
      }
      writeCaptureResult(result);
    }
    return result;
  }

  /**
   * Start (or refresh) a QR sign-in session. Returns the rendered QR SVG and
   * expiry immediately; polling continues in the background and the Settings
   * page observes status via /summary. On phone confirmation the credential
   * goes through the same save+verify+sync chain as browser capture.
   */
  async function beginQrLogin() {
    if (qrLoginPromise && qrLoginState && (qrLoginState.status === 'waiting' || qrLoginState.status === 'scanned')) {
      return { ok: true, running: true, qrLogin: qrLoginView(), message: '二维码已生成，请用中国移动云盘 App 扫码' };
    }
    const session = new QrLoginSession();
    let started;
    try {
      started = await session.start();
    } catch (e) {
      qrLoginState = { status: 'failed', message: '生成二维码失败：' + (e.message || e), expiresAt: 0, qrSvg: '' };
      return { ok: false, qrLogin: qrLoginView(), message: qrLoginState.message };
    }
    qrLoginState = {
      status: 'waiting',
      message: '请用中国移动云盘 App 扫码登录',
      expiresAt: started.expiresAt,
      qrSvg: qrSvg(started.url),
      accountMasked: '',
    };
    log('qr login started');
    qrLoginPromise = (async () => {
      try {
        const result = await session.wait({
          onStatus: (status) => {
            if (!qrLoginState) return;
            qrLoginState.status = status;
            qrLoginState.message = status === 'scanned'
              ? '已扫码，请在手机上确认登录'
              : status === 'waiting' ? '请用中国移动云盘 App 扫码登录' : qrLoginState.message;
          },
        });
        if (result.status === 'confirmed') {
          qrLoginState = { ...qrLoginState, status: 'verifying', message: '已确认，正在校验凭据…', qrSvg: '' };
          const accepted = await acceptQrCredential(result.account, result.token);
          if (accepted.ok) {
            loggedInNotice = accepted.accountMasked || '已登录';
            qrLoginState = {
              status: 'success',
              message: '扫码登录成功：账号 ' + accepted.accountMasked + (accepted.syncMessage ? '；' + accepted.syncMessage : ''),
              expiresAt: 0, qrSvg: '', accountMasked: accepted.accountMasked,
            };
          } else {
            qrLoginState = { status: 'failed', message: accepted.error, expiresAt: 0, qrSvg: '' };
          }
        } else {
          qrLoginState = {
            status: result.status,
            message: result.message || '扫码登录未完成',
            expiresAt: 0, qrSvg: '',
          };
        }
      } catch (e) {
        qrLoginState = { status: 'failed', message: '扫码登录失败：' + (e.message || e), expiresAt: 0, qrSvg: '' };
      } finally {
        qrLoginPromise = null;
        log('qr login finished', qrLoginState && qrLoginState.status);
      }
      return qrLoginState;
    })();
    return { ok: true, running: true, qrLogin: qrLoginView(), message: '二维码已生成，请用中国移动云盘 App 扫码' };
  }

  async function probePortAlive() {
    if (!capturePort) return false;
    try {
      const r = await httpJson('http://127.0.0.1:' + capturePort + '/json/version', { timeoutMs: 600 });
      return r.ok;
    } catch { return false; }
  }

  /**
   * Sync proxy credentials + discovered models into DSH's native model catalog.
   * Returns a structured result (never contains secret values).
   */
  async function syncModelsToDsh({ includeUnavailable = false } = {}) {
    // Proxy's config.json apiKey is authoritative for authenticating TO the proxy;
    // MCLOULD_API_KEY is the credential ref DSH's pi-ai reads and must be aligned to it.
    let runtimeKey = String(readRuntimeConfig(dir).apiKey || '').trim();
    if (!runtimeKey) {
      // Fresh installs ship without a proxy apiKey. Generate one so DSH's pi-ai has a non-empty key
      // to send; the proxy hot-applies and persists it through its own setup endpoint.
      const generated = 'sk-' + crypto.randomBytes(24).toString('hex');
      try {
        const r = await httpJson(base + '/setup/config', { method: 'POST', body: { apiKey: generated }, timeoutMs: 8000 });
        if (!r.ok || !r.data || !r.data.ok) throw new Error((r.data && r.data.error && (r.data.error.message || r.data.error)) || ('HTTP ' + r.status));
        runtimeKey = String(readRuntimeConfig(dir).apiKey || generated).trim();
      } catch (e) {
        return { ok: false, message: '自动生成代理 apiKey 失败：' + (e.message || e) };
      }
    }
    const key = runtimeKey || (await apiKey());
    const keyRes = await syncApiKeyCredential(serviceCtx, key, config.apiKeyEnv || 'MCLOULD_API_KEY');
    if (!keyRes.synced) return { ok: false, message: 'API Key 未写入凭据存储：' + (keyRes.reason || '') };
    let list;
    try {
      list = await fetchProxyModels(base, key);
    } catch (e) {
      return { ok: false, message: '从本地代理拉取模型失败：' + e.message };
    }
    const models = toPiAiModels(list, { includeUnavailable, contextWindow: config.contextWindow, contextWindows: contextWindowChoices });
    if (!models.length) {
      // Retry once after /setup/test in case upstream models weren't refreshed yet.
      try {
        await httpJson(base + '/setup/test', { timeoutMs: 20000 });
        list = await fetchProxyModels(base, key);
      } catch {}
      const retryModels = toPiAiModels(list, { includeUnavailable, contextWindow: config.contextWindow, contextWindows: contextWindowChoices });
      if (!retryModels.length) return { ok: false, message: '本地代理返回的模型列表为空，请确认已登录且凭据有效' };
      list = retryModels;
    }
    let finalModels = models.length ? models : list;
    if (selectedModelIds && selectedModelIds.length) {
      const wanted = new Set(selectedModelIds);
      const filtered = finalModels.filter((m) => wanted.has(String(m.id)));
      if (filtered.length) finalModels = filtered;
    }
    const res = await upsertProviderRow(serviceCtx, {
      models: finalModels,
      baseUrl: base,
      apiKeyEnv: config.apiKeyEnv || 'MCLOULD_API_KEY',
      defaultEffort: config.reasoningEffort || 'high',
      displayName: config.providerDisplayName || '中国移动',
    });
    if (!res.ok) return { ok: false, message: '写入 DSH 模型路由失败：' + (res.error || '') };
    state.providerSync = { ok: true, at: Date.now(), modelCount: res.modelCount, route: 'mclould' };
    save();
    return {
      ok: true,
      modelCount: res.modelCount,
      message: '已将 ' + res.modelCount + ' 个中国移动模型写入 DSH 模型选择器（提供方：中国移动 / mclould），可在模型下拉里直接选用。' + (keyRes.changed ? ' 已同步 MCLOULD_API_KEY 到凭据存储。' : ''),
    };
  }

  /** Return the union of proxy-available models and currently selected ids, with `enabled` flags. */
  async function modelSelectionView() {
    const key = String(readRuntimeConfig(dir).apiKey || '').trim() || (await apiKey());
    let list = [];
    try { list = await fetchProxyModels(base, key); } catch {}
    const available = toPiAiModels(list, { includeUnavailable: false });
    const nominalById = new Map((Array.isArray(list) ? list : []).map((m) => [String(m && m.id || ''), Number(m && m.max_input_length) || 0]));
    const byId = new Map(available.map((m) => [String(m.id), m]));
    const enabledSet = selectedModelIds ? new Set(selectedModelIds) : new Set(available.map((m) => String(m.id)));
    const ids = new Set([...available.map((m) => String(m.id)), ...enabledSet]);
    const forced = Number.isInteger(Number(config.contextWindow)) && Number(config.contextWindow) > 0
      ? Number(config.contextWindow)
      : 0;
    return [...ids].map((id) => {
      const def = defaultContextWindow(id, nominalById.get(id) || 0);
      const choice = contextWindowChoices[id] || 0; // 0 = auto (per-model default)
      return {
        id,
        name: byId.get(id) && byId.get(id).name ? byId.get(id).name : id,
        enabled: enabledSet.has(id),
        contextWindow: forced || choice || def,
        defaultContextWindow: def,
        contextWindowChoice: choice,
        contextWindowForced: forced,
      };
    });
  }

  async function setEnabledModels(ids, contextWindows) {
    const key = String(readRuntimeConfig(dir).apiKey || '').trim() || (await apiKey());
    let list = [];
    try { list = await fetchProxyModels(base, key); } catch {}
    const available = toPiAiModels(list, { includeUnavailable: false });
    const valid = new Set(available.map((m) => String(m.id)));
    const cleaned = (Array.isArray(ids) ? ids : []).map(String).filter((id) => valid.has(id));
    if (!cleaned.length) return { ok: false, message: '至少保留一个可用模型' };
    selectedModelIds = [...new Set(cleaned)];
    saveModelsSelection();
    // Optional per-model context-window choices riding along with the save:
    // { modelId: tokens }, 0/absent = auto. Only known models and offered
    // tiers are accepted; anything else is ignored, never written through.
    if (contextWindows && typeof contextWindows === 'object' && !Array.isArray(contextWindows)) {
      const next = {};
      for (const [id, v] of Object.entries(contextWindows)) {
        if (valid.has(String(id)) && CONTEXT_WINDOW_CHOICES.includes(Number(v))) next[String(id)] = Number(v);
      }
      contextWindowChoices = next;
      saveContextWindowChoices();
    }
    return await syncModelsToDsh();
  }

  /** Read DSH's registered providers/models (via ctx.llm) so status shows real catalog state. */
  async function llmCatalogView() {
    const llm = getService(serviceCtx, 'llm');
    if (!llm || typeof llm.listConfigurableProviders !== 'function') return null;
    try {
      const providers = (await llm.listConfigurableProviders()) || [];
      const mine = providers.find((p) => p && (p.provider === 'mclould' || p.id === 'mclould' || p.route === 'mclould'));
      if (!mine) return { registered: false, models: [] };
      let models = [];
      if (typeof llm.listModels === 'function') {
        try {
          const list = await llm.listModels('mclould');
          models = (list || []).map((m) => ({ id: m.id || m.model || '', name: m.name || m.id || m.model || '' })).filter((m) => m.id);
        } catch (e) { return { registered: true, models: [], error: e.message }; }
      }
      let reasoningSample = null;
      if (typeof llm.resolveModelInfo === 'function') {
        try {
          const info = await llm.resolveModelInfo('mclould', 'deepseek-v4.1-flash');
          reasoningSample = info && info.reasoning ? { defaultEffort: info.reasoning.defaultEffort, efforts: (info.reasoning.efforts || []).map((e) => e.id || e) } : null;
        } catch {}
      }
      return { registered: true, displayName: mine.displayName || '', models, reasoningSample };
    } catch (e) {
      return { registered: false, models: [], error: e.message };
    }
  }

  /**
   * 退出登录：清掉代理 config.json 中的令牌（重启代理使内存中的旧令牌失效）、删除捕获浏览器配置
   * 目录，并从 DSH 模型选择器移除「中国移动」路由（不影响其它提供方），但不停止 8787 监听。
   */
  async function logout() {
    try {
      const wasRunning = !!(await probeHealth(base));
      if (captureChild) {
        // A login capture is still waiting for the user: close it cleanly first.
        // Daily browser: close only our tab. Isolated test browser: close the whole dedicated instance.
        if (capturePort) {
          if (captureDaily) { try { await closeTarget(capturePort, captureTargetId); } catch {} }
          else { try { await closeBrowser(capturePort); await sleep(500); } catch {} }
        }
        try { captureChild.kill(); } catch {}
        captureChild = null;
        capturePort = 0;
        try { fs.unlinkSync(markerPath); } catch {}
      }
      // 1) Wipe proxy config.json credentials in the state dir AND any
      // pre-1.5 package-dir residue (keep apiKey/adminToken/host/port/model).
      for (const wipeDir of [...new Set([dir, runtimeDir])]) {
        const cfgPath = path.join(wipeDir, 'config.json');
        if (!fs.existsSync(cfgPath) && wipeDir !== dir) continue;
        const cfg = readRuntimeConfig(wipeDir);
        const nextCfg = { ...cfg, authorization: '', realToken: '', account: '', userId: '' };
        delete nextCfg.sessions;
        const tmp = cfgPath + '.mcloud-tmp';
        try {
          fs.writeFileSync(tmp, JSON.stringify(nextCfg, null, 2), { mode: 0o600 });
          fs.renameSync(tmp, cfgPath);
        } catch { if (wipeDir === dir) throw new Error('清除登录凭据失败'); }
        try { fs.writeFileSync(path.join(wipeDir, 'sessions.json'), '{}', { mode: 0o600 }); } catch {}
      }
      // 2) Restart proxy if running so its in-memory CFG drops the old Basic header.
      if (wasRunning) {
        try { await ensureRunning({ restart: true }); } catch (e) { state.lastError = e.message; }
      }
      // 3) Browser login state: in daily-profile mode NEVER delete or touch the user's real browser
      //    data. Only remove our own isolated test profile if one exists.
      let browserWipeNote = '已清除插件自建隔离浏览器的登录数据（不影响日常浏览器）';
      if ((config.browserMode || 'profile') === 'isolated') {
        const wipe = await wipeBrowserProfile(config).catch((e) => ({ removed: false, error: e.message }));
        browserWipeNote = wipe.removed ? '已清除隔离测试浏览器的登录状态' : '隔离测试浏览器无残留登录状态';
      } else {
        try { await wipeBrowserProfile(config).catch(() => {}); } catch {}
      }
      // 4) Remove the mclould route from DSH model selector so users don't pick a logged-out provider.
      const rm = await removeProviderRow(serviceCtx);
      // 5) Clear plugin's local capture state.
      state.capture = null;
      state.providerSync = { ok: false, at: Date.now(), modelCount: 0, route: null, note: '已退出登录' };
      state.lastCheckAt = Date.now();
      state.lastCheckOk = false;
      loggedInNotice = '';
      save();
      const details = [];
      details.push('已清除本地代理中的账号与令牌');
      details.push(wasRunning ? '已重启代理使旧令牌失效' : '代理原本未在运行');
      details.push(browserWipeNote);
      details.push(rm.ok ? (rm.removed ? '已从 DSH 模型选择器移除「中国移动」' : 'DSH 模型选择器中原本没有「中国移动」') : ('移除模型路由未完成：' + (rm.error || '')));
      return { ok: true, message: '退出登录完成。' + details.join('；') + '。' };
    } catch (e) {
      return { ok: false, message: '退出登录失败：' + (e.message || String(e)) };
    }
  }

  async function checkOnce({ captureIfExpired = true, focus = false } = {}) {
    const at = Date.now();
    state.lastCheckAt = at;
    let health = await probeHealth(base);
    if (!health && config.autoStart) {
      try { health = await ensureRunning(); } catch (e) { state.lastError = e.message; state.lastCheckOk = false; save(); return { ok: false, error: e.message }; }
    }
    state.lastCheckOk = !!health;
    let probe = null;
    const exp = health && health.tokenExpiresAt ? Date.parse(health.tokenExpiresAt) : NaN;
    const cfg = readRuntimeConfig(dir);
    const hasCredential = !!(health && health.authorizationConfigured && cfg.realToken);
    // Live check of the upstream credential using the proxy's own self-test.
    if (health && hasCredential) {
      try {
        const t = await httpJson(base + '/setup/test', { timeoutMs: 30000 });
        probe = { ok: !!(t.ok && t.data && t.data.ok), count: (t.data && t.data.count) || 0, error: (t.data && t.data.error) || '' };
      } catch (e) { probe = { ok: false, count: 0, error: e.message }; }
    } else {
      probe = { ok: false, count: 0, error: '未登录' };
    }
    const expiresSoon = Number.isFinite(exp) && (exp - Date.now()) < Number(config.refreshLeadDays || 2) * 86400000;
    // Only auto-open the login window when the user is already logged in and the credential is
    // rejected/expiring. A logged-out install stays quiet until the user clicks "登录".
    const needsRefresh = hasCredential && (!probe || !probe.ok || expiresSoon);
    let autoCaptureResult = null;
    if (needsRefresh && captureIfExpired && config.autoCapture && !captureChild && !disposed) {
      autoCaptureResult = await startCapture({ timeoutSec: Number(config.captureWaitSeconds) || 300, reason: !probe || !probe.ok ? 'credential-invalid' : 'expiring-soon' });
    }
    if (focus && !captureChild) {
      // Best-effort: open the official models page so the UI card is on screen in the running DSH Web GUI.
      state.lastFocusAt = Date.now();
      state.lastFocusNote = '请在已打开的 DSH 页面进入 设置 → 模型，选择 中国移动 / DeepSeek V4.1 Flash；模型页地址由当前 DSH 版本决定，插件不猜测路由。';
    }
    save();
    return {
      ok: needsRefresh ? !!(autoCaptureResult && autoCaptureResult.ok) : hasCredential,
      running: !!health,
      loggedIn: hasCredential,
      pid: health && health.pid,
      version: health && health.pkgVersion,
      expiresAt: health && health.tokenExpiresAt,
      expiresSoon,
      upstreamOk: probe ? probe.ok : false,
      modelCount: probe ? probe.count : 0,
      upstreamError: probe ? probe.error : '',
      autoCaptureResult,
    };
  }

  function statusText() {
    const c = state.capture;
    const lines = [
      'mc-loud-proxy 运行时: ' + base,
      '启动目录: ' + runtimeDir,
      '最近检查: ' + (state.lastCheckAt ? new Date(state.lastCheckAt).toISOString() : '尚未') + (state.lastCheckOk === null ? '' : (state.lastCheckOk ? ' 通过' : ' 失败')),
      '最近错误: ' + (state.lastError || '无'),
      '凭据状态: ' + (c ? (c.ok === null ? c.message : (c.ok ? '有效 ' + c.accountMasked + '，到期 ' + (c.expiresAt || '未知') + '（' + c.source + '）' : '需要重新登录：' + c.message)) : '尚无捕获记录'),
      '捕获窗口: ' + (captureChild ? '打开中（请在弹出的独立浏览器窗口完成登录）' : '未打开'),
      '更新: 当前 ' + (localPluginVersion() || '未知') + '，启动自动检测' + (autoCheckUpdate ? '开' : '关') + '，自动更新' + (autoInstallUpdate ? '开' : '关') + (pluginManagerSvc() ? '' : '（当前 DSH 不支持自动安装）') + (updateState.pending ? '，有新版本 ' + updateState.pending.latest + ' 待更新' : ''),
      '长对话历史归档: ' + (() => { const v = archiveView(); return (v.enabled ? '开' : '关') + '（设置页）' + (v.envOverride !== null ? '，环境变量 SESSION_ARCHIVE 显式' + (v.envOverride ? '开，优先于开关' : '关，优先于开关') : '') + '，当前代理进程' + (v.active === null ? '是否生效未知（非本插件启动，重启代理后按开关生效）' : (v.active ? '已生效' : '未生效')); })(),
      '联网搜索: ' + (() => { const v = webSearchViewNow(); return (v.enabled ? '开' : '关') + '（设置页，默认开）' + (v.envOverride !== null ? '，环境变量 WEB_SEARCH 显式' + (v.envOverride ? '开，优先于开关' : '关，优先于开关') : '') + '，当前代理进程' + (v.active === null ? '是否生效未知（非本插件启动，重启代理后按开关生效）' : (v.active ? '已生效' : '未生效')); })(),
    ];
    return lines.join('\n');
  }

  function captureCard(result) {
    if (!result) return '未执行捕获。';
    if (result.running) return result.message || '已有捕获窗口在等待登录';
    if (result.ok) {
      return '凭据已捕获并写入代理：账号 ' + (result.accountMasked || '(未知)') + '，到期 ' + (result.expiresAt || '未知') + '，来源 ' + (result.source || '?') + '，上游校验通过 (' + (result.modelCount || 0) + ' 个模型可用)。';
    }
    return '未捕获到新凭据：' + (result.message || result.error || '未知原因');
  }

  // ---- tools -------------------------------------------------------------
  // Definitions are collected first, then registered whenever a tools service is
  // available (immediately on current hosts, via ctx.inject on hosts where it
  // appears later). Registration retries without the output schema for hosts
  // whose tool shape predates it, so one incompatible field cannot kill the plugin.
  const toolDefs = [];
  const register = (tool) => { toolDefs.push(tool); };
  let toolsRegistered = false;
  const registerTools = (host) => {
    const tools = host && getService(host, 'tools');
    if (!tools || typeof tools.register !== 'function' || toolsRegistered) return;
    let registered = 0;
    for (const tool of toolDefs) {
      try {
        const disposer = tools.register(tool);
        registered += 1;
        if (typeof disposer === 'function') cleanups.push(disposer);
      } catch (e) {
        try {
          // Hosts predating presentation: drop present* but keep output
          // (current hosts require output; dropping it loses the tool).
          const { presentCall, presentResult, ...stripped } = tool;
          const disposer = tools.register(stripped);
          registered += 1;
          if (typeof disposer === 'function') cleanups.push(disposer);
        } catch (e2) {
          try {
            const { output, presentCall, presentResult, ...bare } = tool;
            const disposer = tools.register(bare);
            registered += 1;
            if (typeof disposer === 'function') cleanups.push(disposer);
          } catch (e3) {
            log('tool registration failed:', tool.name, (e3 && e3.message) || e3);
          }
        }
      }
    }
    // Only latch when something actually registered, so a later ctx.inject
    // callback with a working tools service can still retry.
    if (registered > 0) toolsRegistered = true;
  };

  register({
    name: 'mcloud_proxy_status',
    description: '查看 DSH 托管的 mc-loud-proxy 运行时状态：是否监听、上游凭据是否仍有效、令牌到期时间、最近一次捕获结果。不返回任何密钥。',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: outSchema,
    async execute() {
      return { text: statusText() + (await llmSummaryLine()) };
    },
  });

  // Shared search execution for the web_search tool and the ctx.web
  // search provider. Returns the DSH-native shape { content, sources,
  // truncated } so the UI renders the source card/chips and trajectory
  // URL records exactly like the built-in web_search (dsh-tool-web).
  async function runWebSearch(query) {
    const v = webSearchViewNow();
    const on = v.envOverride !== null ? v.envOverride : v.enabled;
    if (!on) {
      return {
        content: '联网搜索已在设置页关闭，无法搜索。请如实告诉用户无法联网核实，或请用户在设置 → 中国移动云盘 → 联网搜索 里打开。',
        sources: [], truncated: false,
      };
    }
    const q = String(query || '').trim();
    if (!q) return { content: 'query 不能为空。', sources: [], truncated: false };
    try {
      await ensureRunning();
      const key = await apiKey();
      const r = await httpJson(base + '/v1/web-search', {
        method: 'POST', timeoutMs: 120000, body: { query: q },
        headers: key ? { authorization: 'Bearer ' + key } : {},
      });
      if (r.ok && r.data && (r.data.result || r.data.content)) {
        const content = String(r.data.content || r.data.result);
        return { content, sources: mergeSources(r.data.sources, content), truncated: !!r.data.truncated };
      }
      return {
        content: '联网搜索失败：' + ((r.data && (r.data.error && r.data.error.message || r.data.error)) || r.text || ('HTTP ' + r.status)),
        sources: [], truncated: false,
      };
    } catch (e) {
      return { content: '联网搜索失败：' + (e && e.message || e), sources: [], truncated: false };
    }
  }

  register({
    name: 'web_search',
    description: '联网搜索实时信息（今日热点、新闻、天气、股价、赛事、最新版本等）。只有问题需要实时/最新信息时才调用；不需要实时信息的普通问题不要调用。返回带来源引用的搜索结果。',
    // Argument shape matches the native web_search (queries: string[]):
    // the client's web-card derivation validates args.queries and falls
    // back to a generic OUT card for a { query } call, sources or not.
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        queries: {
          type: 'array', items: { type: 'string' },
          description: '1-3 个搜索查询；结果会合并。只需要实时信息时才调用。',
        },
        query: { type: 'string', description: '兼容旧调用的单个查询（与 queries 二选一）' },
      },
      required: ['queries'],
    },
    // Native presentation contract (same as dsh-tool-web): structured
    // output + presentationMeta + presentCall/presentResult returning
    // the { card: 'web', kind: 'search', sources } view, so chat shows
    // the source chips and the trajectory keeps the URL records.
    output: webSearchOutput,
    presentCall: presentSearchCall,
    presentResult: presentSearchResult,
    async execute(args = {}) {
      const queries = (Array.isArray(args.queries) ? args.queries : [args.query])
        .map((q) => String(q || '').trim()).filter(Boolean).slice(0, 3);
      if (!queries.length) return runWebSearch('');
      if (queries.length === 1) return runWebSearch(queries[0]);
      const results = [];
      for (const q of queries) results.push(await runWebSearch(q));
      const seen = new Set();
      const sources = [];
      for (const r of results) {
        for (const s of r.sources) {
          if (seen.has(s.url) || sources.length >= 10) continue;
          seen.add(s.url);
          sources.push(s);
        }
      }
      return {
        content: results.map((r, i) => `### ${queries[i]}\n\n${r.content}`).join('\n\n'),
        sources,
        truncated: results.some((r) => r.truncated),
      };
    },
  });

  async function llmSummaryLine() {
    const v = await llmCatalogView();
    if (!v) return '\nDSH 模型目录: 未检测到 llm 服务';
    if (!v.registered) return '\nDSH 模型目录: 尚未注册「中国移动」路由（请登录或点击「获取模型并同步到 DSH」）';
    const names = (v.models || []).map((m) => m.id);
    const sample = v.reasoningSample ? ('；默认档位 ' + v.reasoningSample.defaultEffort + '，可选 ' + v.reasoningSample.efforts.join('/')) : '';
    return '\nDSH 模型目录: 已注册「' + (v.displayName || '中国移动') + '」(mclould)，' + names.length + ' 个模型' + (names.length ? '：' + names.join(', ') : '') + sample;
  }

  register({
    name: 'mcloud_proxy_start',
    description: '启动（或重启）mc-loud-proxy，使其监听本机 8787，并立即检查上游登录凭据。已在运行时默认不重复启动。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { restart: { type: 'boolean', description: '为 true 时先停止当前代理再启动。' } },
    },
    output: outSchema,
    async execute(args = {}) {
      try {
        const health = await ensureRunning({ restart: !!args.restart });
        const r = await checkOnce({ captureIfExpired: true });
        return { text: '代理运行中：pid ' + health.pid + '，版本 ' + health.pkgVersion + '，cpu=' + health.srcSha + '，监听 ' + base + '。\n凭据到期: ' + (health.tokenExpiresAt || '未知') + '；上游校验: ' + (r.upstreamOk ? '通过 (' + r.modelCount + ' 个模型)' : '失败 ' + (r.upstreamError || '')) + (r.autoCaptureResult ? '\n自动捕获: ' + captureCard(r.autoCaptureResult) : '') };
      } catch (e) { return { text: '启动失败：' + e.message }; }
    },
  });

  register({
    name: 'mcloud_proxy_stop',
    description: '停止本插件托管的 mc-loud-proxy 进程（仅当健康检查确认该 pid 是本服务时）。',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: outSchema,
    async execute() {
      const health = await probeHealth(base);
      if (!health) return { text: '代理未在运行。' };
      try { process.kill(health.pid, 'SIGTERM'); } catch (e) { return { text: '停止失败：' + e.message }; }
      for (let i = 0; i < 30; i++) { await sleep(200); if (!(await probeHealth(base))) return { text: '已停止 pid ' + health.pid + '。' }; }
      return { text: '已发送停止信号但端口仍在响应，请检查 pid ' + health.pid + '。' };
    },
  });

  register({
    name: 'mcloud_proxy_login',
        description: '打开一个独立的隔离浏览器窗口（不碰用户日常浏览器）展示中国移动云盘登录页。用户在该窗口用手机号+验证码或扫码登录后，插件自动截获登录响应里的 token 或后续请求的 Authorization 头，写入本地代理并向上游校验，成功后自动把模型同步进 DSH 模型选择器并关闭窗口。返回只含账号掩码与到期时间，不含凭据。需要等待用户完成登录（默认最多 300 秒）。未登录时请优先用这个工具而不是其它运维操作。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { timeoutSec: { type: 'integer', minimum: 20, maximum: 1800, description: '最多等待登录的秒数，默认 300。' } },
    },
    output: outSchema,
    async execute(args = {}) {
      try {
        const timeoutSec = Math.max(20, Math.min(1800, Number(args.timeoutSec) || DEFAULTS.captureWaitSeconds));
        const started = beginLogin({ timeoutSec, reason: 'manual' });
        const r = started.promise ? await started.promise : await loginPromise;
        if (!r) return { text: '登录窗口已打开，请在弹出的浏览器中完成登录' };
        return { text: captureCard(r) + (r.syncMessage ? '\n' + r.syncMessage : '') };
      } catch (e) { return { text: '捕获失败：' + e.message }; }
    },
  });

  register({
    name: 'mcloud_proxy_logout',
    description: '退出中国移动云盘登录：关闭捕获窗口，清除代理 config.json 中的令牌与内存缓存（重启代理），清除捕获浏览器的登录态（Cookie/存储），并从 DSH 模型选择器移除「中国移动」路由。不停止本地 8787 服务本身。',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: outSchema,
    async execute() {
      const r = await logout();
      return { text: r.message || (r.ok ? '已退出登录' : '退出登录失败') };
    },
  });

  register({
    name: 'mcloud_proxy_sync_models',
    description: '把当前中国移动云盘账号可用的模型写入 DSH 原生模型选择器（提供方：中国移动 / mclould，含推理档位映射），并同步 MCLOULD_API_KEY 到凭据存储。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { includeUnavailable: { type: 'boolean', description: '是否也包含目录中标记为当前账号未开通的模型，默认 false。' } },
    },
    output: outSchema,
    async execute(args = {}) {
      const r = await syncModelsToDsh({ includeUnavailable: !!args.includeUnavailable });
      return { text: r.message || (r.ok ? '已同步模型' : '同步失败') };
    },
  });

  register({
    name: 'mcloud_proxy_reasoning_check',
    description: '向本机代理 OpenAI 兼容路由发一条真实对话（含 reasoning_effort），验证上游是否返回 reasoning_content（深度思考）。返回耗时、思考字数、正文字数，不含任何密钥。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        effort: { type: 'string', enum: ['off', 'low', 'medium', 'high', 'xhigh', 'max'], description: '要验证的界面档位；映射为发往 API 的值，默认 high。' },
        model: { type: 'string', description: '模型 id，默认 deepseek-v4.1-flash。' },
      },
    },
    output: outSchema,
    async execute(args = {}) {
      const effort = String(args.effort || config.reasoningEffort || 'high');
      const map = { off: 'off', low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' };
      const wire = map[effort] || effort;
      const model = String(args.model || config.model || 'deepseek-v4.1-flash');
      const key = await apiKey();
      if (!key) return { text: '自检失败：凭据中没有 ' + config.apiKeyEnv + '，代理 config.json 里也没有 apiKey。' };
      const r = await probeReasoning(base, key, model, wire);
      const lines = [
        '模型 ' + model + '（界面档位 ' + effort + ' → 发送 ' + wire + '）',
        'HTTP ' + (r.httpStatus || 0) + '，用时 ' + r.elapsedMs + 'ms，尝试 ' + (r.attempts ? r.attempts.length : 1) + ' 次，单次最多思考 ' + r.reasoningChars + ' 字、正文 ' + r.contentChars + ' 字',
        r.ok ? '深度思考已生效：上游返回了 reasoning_content。' : '未通过：' + (r.error || '未知原因'),
      ];
      return { text: lines.join('\n') };
    },
  });

  register({
    name: 'mcloud_proxy_check_update',
    description: '检查 dsh-mcloud-proxy 插件是否有新版本：联网读 GitHub 仓库 LeeCael/dsh-mcloud-proxy main 分支的 package.json version，与本地版本比较，并附最近几条提交作为更新日志。只报告结论与更新方式；是否自动安装由设置页「自动更新」开关决定（默认关）。',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: outSchema,
    async execute() {
      const r = await checkForUpdate();
      const lines = [r.message];
      if (Array.isArray(r.changelog) && r.changelog.length) {
        lines.push('最近更新：');
        for (const c of r.changelog) lines.push('- ' + (c.date ? c.date + ' · ' : '') + c.title);
      }
      return { text: lines.join('\n') };
    },
  });

  registerTools(ctx);
  if (!toolsRegistered && typeof ctx.inject === 'function') {
    try { ctx.inject(['tools'], registerTools); } catch { /* host without tools service */ }
  }

  // ---- ctx.web search provider ---------------------------------------------
  // Register as a DSH web capability search provider so it appears in the
  // Settings → Web search provider picker and the native web_search tool
  // can run through the mcloud upstream when the user selects it.
  // available() is gated to avoid dsh-web's WEB_PROVIDER_AMBIGUOUS: with
  // no configured pin, selection prefers the DeepSeek providers and
  // throws when several usable providers remain, so an always-available
  // mcloud provider would break the native tool for users without a
  // DeepSeek credential. It reports available only when the toggle is on
  // AND (the user pinned it via DSH_WEB_SEARCH_PROVIDER=mcloud, or no
  // other search provider is registered). The plugin's own web_search
  // tool above is the out-of-the-box path and renders the same native
  // source card.
  let webProviderRegistered = false;
  const registerWebProvider = (host) => {
    if (webProviderRegistered) return;
    const web = host && getService(host, 'web');
    if (!web || typeof web.registerSearchProvider !== 'function') return;
    try {
      const disposer = web.registerSearchProvider({
        id: 'mcloud',
        title: '中国移动云盘搜索',
        description: {
          en: 'Search via the China Mobile Cloud (MCloud) upstream. Each search counts as one extra upstream search. Requires MCloud login in this plugin.',
          zh: '通过中国移动云盘上游联网搜索，每次搜索按「再搜一次」计次。需要先在本插件登录中国移动云盘。',
        },
        available() {
          const v = webSearchViewNow();
          const on = v.envOverride !== null ? v.envOverride : v.enabled;
          if (!on) return false;
          if (String(process.env.DSH_WEB_SEARCH_PROVIDER || '') === 'mcloud') return true;
          try {
            const others = (web.listProviders().search || []).filter((p) => p.id !== 'mcloud');
            return others.length === 0;
          } catch { return false; }
        },
        async ready(llmProvider) {
          // Only offer native search on our own model route; other routes
          // keep their own provider behaviour.
          return llmProvider === undefined || llmProvider === 'mclould';
        },
        async search(request = {}) {
          const result = await runWebSearch(request.query);
          const max = Number(request.maxResults) > 0 ? Number(request.maxResults) : result.sources.length;
          return {
            ...(result.content ? { content: result.content } : {}),
            sources: result.sources.slice(0, max),
            truncated: result.truncated || result.sources.length > max,
          };
        },
      });
      webProviderRegistered = true;
      if (typeof disposer === 'function') cleanups.push(disposer);
    } catch (e) {
      log('web search provider registration failed:', (e && e.message) || e);
    }
  };
  registerWebProvider(ctx);
  if (!webProviderRegistered && typeof ctx.inject === 'function') {
    try { ctx.inject(['web'], registerWebProvider); } catch { /* host without web seam */ }
  }

  // ---- DSH Settings HTTP surface ------------------------------------------
  const settingsHandler = createSettingsApi({
    config, base, runtimeDir, stateDir: dir, state, dir,
    startCapture,
    stopCapture,
    beginLogin,
    beginQrLogin,
    qrLoginView,
    ensureRunning,
    apiKey,
    checkOnce,
    bindHost: config.host,
    logout,
    syncModelsToDsh,
    modelSelectionView,
    setEnabledModels,
    llmCatalogView,
    archiveView,
    setSessionArchive,
    webSearchView: webSearchViewNow,
    setWebSearch,
    pluginVersion: localPluginVersion(),
    checkForUpdate,
    updateView,
    setUpdateSettings,
    dismissUpdateNotice,
    installUpdateNow,
    recordManualUpdateCheck: (r) => {
      const pending = pendingUpdateFrom(r);
      updateState.pending = pending;
      saveUpdateState();
    },
  });
  let webRegistered = false;
  const setupWeb = (host) => {
    const webServer = host && (getService(host, 'webServer') || getService(host, 'httpServer'));
    if (!webServer || typeof webServer.register !== 'function' || webRegistered) return;
    const mount = () => {
      // Routes under a non-/api prefix are owned by us: we run same-origin + loopback Host
      // checks inside settingsHandler. Also mount an /api/mcloud-proxy alias (protected by
      // DSH's default `required` auth for callers that already hold a session cookie).
      // `auth` is a newer-host field: older hosts ignore it, and if a host rejects the
      // unknown field outright we retry without it (our own checks still apply).
      let off1 = null;
      try {
        off1 = webServer.register({ kind: 'prefix', path: '/mcloud-proxy', handler: settingsHandler, auth: 'anonymous' });
      } catch {
        off1 = webServer.register({ kind: 'prefix', path: '/mcloud-proxy', handler: settingsHandler });
      }
      let off2 = null;
      try { off2 = webServer.register({ kind: 'prefix', path: '/api/mcloud-proxy', handler: settingsHandler }); } catch { /* prefix collision */ }
      // Latch only after the primary route is actually mounted, so a failed
      // mount can still be retried when the service arrives via ctx.inject.
      webRegistered = true;
      return () => { try { off1 && off1(); } catch {} try { off2 && off2(); } catch {} };
    };
    if (host && typeof host.effect === 'function') {
      try { host.effect(mount, 'mcloud-proxy: settings api'); return; } catch { /* fall through */ }
    }
    try { cleanups.push(mount()); } catch (e) { log('settings route registration failed:', (e && e.message) || e); }
  };
  setupWeb(ctx);
  if (!webRegistered && typeof ctx.inject === 'function') {
    // 'httpServer' is the pre-0.0.1-rc.3 name of the same service.
    try { ctx.inject(['webServer'], setupWeb); } catch { /* minimal host */ }
    try { ctx.inject(['httpServer'], setupWeb); } catch { /* minimal host */ }
  }

  // ---- background health loop --------------------------------------------
  const intervalMs = Math.max(60, Number(config.healthIntervalSec) || 600) * 1000;
  let checking = false;
  const tick = async () => {
    if (disposed || checking || captureChild) return;
    checking = true;
    try { await checkOnce({ captureIfExpired: config.autoCapture !== false }); }
    catch (e) { state.lastError = e.message; save(); }
    finally { checking = false; }
  };
  const timer = setInterval(tick, intervalMs);
  if (timer.unref) timer.unref();
  cleanups.push(() => clearInterval(timer));
  const boot = setTimeout(tick, 2500);
  if (boot.unref) boot.unref();
  cleanups.push(() => clearTimeout(boot));
  // Startup auto update check: delayed so it never blocks plugin load or
  // the first paint; throttled to once per 24h inside autoCheckUpdateOnce;
  // silent unless a newer version exists (then the client popup shows it).
  const updateBoot = setTimeout(() => { autoCheckUpdateOnce().catch(() => {}); }, 8000);
  if (updateBoot.unref) updateBoot.unref();
  cleanups.push(() => clearTimeout(updateBoot));

  // On plugin dispose, close only the helper window; leave the proxy serving as the user deployed it.
  const dispose = () => {
    disposed = true;
    clearInterval(timer);
    clearTimeout(boot);
    clearTimeout(updateBoot);
    const child = captureChild;
    const port = capturePort;
    const daily = captureDaily;
    const targetId = captureTargetId;
    captureChild = null;
    capturePort = 0;
    captureTargetId = '';
    try { fs.unlinkSync(markerPath); } catch {}
    if (child) { try { child.kill(); } catch {} }
    if (port) {
      if (daily) closeTarget(port, targetId).catch(() => {});
      else closeBrowser(port).catch(() => {});
    }
  };
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => { dispose(); for (const fn of cleanups) { try { fn(); } catch {} } });
  }
  log('ready; runtime', runtimeDir, 'base', base);
}
