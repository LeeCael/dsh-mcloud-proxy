// Render test for client.js with a minimal React hook stub and fake fetch responses.
// Verifies: logged-out shows ONLY login + copy-link; clicking login sends action=login;
// logged-in shows status + all actions; feedback renders under the trigger;
// logout opens a confirmation DIALOG (not double-click) and returns to login-only view.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.resolve(HERE, '../client.js'), 'utf8');

let hookState = [];
let hookCursor = 0;
let pendingEffects = [];
function resetHooks() { hookCursor = 0; pendingEffects = []; }
const ReactStub = {
  createElement: (type, props, ...children) => ({ type, props: { ...(props || {}), children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false) } }),
  useState: (initial) => {
    const idx = hookCursor++;
    if (!(idx in hookState)) hookState[idx] = initial;
    const set = (next) => { hookState[idx] = typeof next === 'function' ? next(hookState[idx]) : next; };
    return [hookState[idx], set];
  },
  useCallback: (fn) => fn,
  useEffect: (fn) => { pendingEffects.push(() => fn()); },
};

const calls = [];
const copied = [];
const summaryPayload = {
  ok: true,
  pluginVersion: '1.2.0',
  config: {
    runtimeDir: '<runtimeDir>', host: '127.0.0.1', port: 8787,
    base: 'http://127.0.0.1:8787', apiKeyEnv: 'MCLOULD_API_KEY', model: 'deepseek-v4.1-flash',
    reasoningEffort: 'high', autoStart: true, autoCapture: false, healthIntervalSec: 600,
    refreshLeadDays: 2, captureWaitSeconds: 300, captureUrl: 'https://yun.139.com/w/#/',
    dataDir: '<dataDir>', browserPath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    browserMode: 'isolated', browserUserDataDir: '', browserProfileDirectory: '',
    nodePath: '', debugPort: 0,
  },
  health: {
    running: true, pid: 6444, startedAt: '2027-01-01T07:46:10.774Z', uptimeSec: 120,
    pkgVersion: '1.7.4', srcSha: '4bc1dee150d0', authorizationConfigured: false,
    loggedIn: false, apiKeyConfigured: true, tokenExpiresAt: null, accountMasked: '(未登录)',
    userIdConfigured: false, upstream: null,
  },
  state: { lastCheckAt: Date.now(), lastCheckOk: true, lastError: '', capture: null, captureRunning: false, providerSync: null },
  llmCatalog: { registered: false, models: [] },
  modelSelection: [],
  archive: { enabled: true, envOverride: null, effectiveOnLaunch: true, active: true },
  webSearch: { enabled: true, envOverride: null, effectiveOnLaunch: true, active: true },
  update: { autoCheck: true, autoInstall: false, canAutoInstall: true, lastAutoCheckAt: 0, pending: null, lastAutoInstall: null },
  credential: { apiKeyConfigured: true, apiKeyEnv: 'MCLOULD_API_KEY' },
  qrLogin: null,
};

function setLoggedIn(yes) {
  summaryPayload.health.loggedIn = yes;
  summaryPayload.health.authorizationConfigured = yes;
  summaryPayload.health.accountMasked = yes ? '189****5196' : '(未登录)';
  summaryPayload.health.tokenExpiresAt = yes ? '2027-01-31T03:23:55.458Z' : null;
  summaryPayload.health.upstream = yes ? { ok: true, count: 12, error: '' } : null;
  summaryPayload.state.providerSync = yes ? { ok: true, at: Date.now(), modelCount: 12, route: 'mclould' } : null;
  summaryPayload.llmCatalog = yes
    ? { registered: true, displayName: '中国移动', models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' }, { id: 'qwen3.8-max', name: 'Qwen3.8 Max' }], reasoningSample: { defaultEffort: 'high', efforts: ['off', 'low', 'medium', 'high', 'xhigh', 'max'] } }
    : { registered: false, models: [] };
  summaryPayload.modelSelection = yes ? [
    { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', enabled: true, contextWindow: 131072, defaultContextWindow: 131072, contextWindowChoice: 0, contextWindowForced: 0 },
    { id: 'qwen3.8-max', name: 'Qwen3.8 Max', enabled: true, contextWindow: 262144, defaultContextWindow: 262144, contextWindowChoice: 0, contextWindowForced: 0 },
  ] : [];
}

const realDoc = globalThis.document;
const realFetch = globalThis.fetch;
try { Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async (v) => { copied.push(String(v)); } } }, configurable: true }); } catch { globalThis.navigator = { clipboard: { writeText: async (v) => { copied.push(String(v)); } } }; }
globalThis.document = { documentElement: { lang: 'zh-CN' }, baseURI: 'http://127.0.0.1:57268/', createElement: () => ({ style: {}, setAttribute() {}, select() {} }), body: { appendChild() {}, removeChild() {} }, execCommand: () => false };
globalThis.fetch = async (url, opts = {}) => {
  const method = (opts.method || 'GET').toUpperCase();
  const b = opts.body ? JSON.parse(opts.body) : {};
  calls.push({ url, method, body: opts.body });
  if (url.endsWith('/summary')) return { ok: true, status: 200, text: async () => JSON.stringify(summaryPayload) };
  if (url.endsWith('/update-status')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, pluginVersion: '1.2.0', update: summaryPayload.update }) };
  if (url.endsWith('/action')) {
    if (b.action === 'login') return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, waiting: true, message: '已打开独立浏览器窗口，请在该窗口登录中国移动云盘' }) };
    if (b.action === 'qrLogin') { summaryPayload.qrLogin = { status: 'waiting', message: '请用中国移动云盘 App 扫码登录', expiresAt: Date.now() + 300000, qrSvg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>' }; return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, running: true, message: '二维码已生成', qrLogin: summaryPayload.qrLogin }) }; }
    if (b.action === 'reasoning') return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, message: '深度思考已生效：测试', result: { httpStatus: 200, elapsedMs: 1234, reasoningChars: 120, contentChars: 60, attempts: 1 } }) };
    if (b.action === 'logout') { setLoggedIn(false); return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, message: '退出登录完成。已清除令牌。' }) }; }
    if (b.action === 'checkUpdate') return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, current: '1.2.0', latest: '1.3.0', updateAvailable: true, commit: 'a'.repeat(40), installTarget: 'github:LeeCael/dsh-mcloud-proxy#' + 'a'.repeat(40), repoUrl: 'https://github.com/LeeCael/dsh-mcloud-proxy', message: '有新版本 1.3.0（当前 1.2.0）。', changelog: [{ sha: 'a'.repeat(40), title: 'fix: 上下文窗口加下限', date: '2027-01-02' }, { sha: 'b'.repeat(40), title: 'feat: 检查更新显示更新日志', date: '2027-01-01' }] }) };
    if (b.action === 'syncModels') return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, message: '已将 12 个中国移动模型写入 DSH 模型选择器' }) };
    if (b.action === 'setModels') return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, message: '已保存模型选择并同步到 DSH 模型选择器' }) };
    if (b.action === 'setArchive') { summaryPayload.archive = { enabled: !!b.enabled, envOverride: null, effectiveOnLaunch: !!b.enabled, active: !!b.enabled }; return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, message: '长对话历史归档已' + (b.enabled ? '开启' : '关闭') + '，代理已重启生效。', archive: summaryPayload.archive }) }; }
    if (b.action === 'setWebSearch') { summaryPayload.webSearch = { enabled: !!b.enabled, envOverride: null, effectiveOnLaunch: !!b.enabled, active: !!b.enabled }; return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, message: '联网搜索已' + (b.enabled ? '开启' : '关闭') + '，代理已重启生效。', webSearch: summaryPayload.webSearch }) }; }
    if (b.action === 'setUpdateSettings') {
      if (typeof b.autoCheck === 'boolean') summaryPayload.update.autoCheck = b.autoCheck;
      if (typeof b.autoInstall === 'boolean') summaryPayload.update.autoInstall = b.autoInstall;
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, message: '自动检测更新已' + (summaryPayload.update.autoCheck ? '开启' : '关闭') + '；自动更新已' + (summaryPayload.update.autoInstall ? '开启' : '关闭') + '。', update: summaryPayload.update }) };
    }
    if (b.action === 'dismissUpdate') { summaryPayload.update.pending = null; return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, message: '已关闭更新提示。', update: summaryPayload.update }) }; }
    if (b.action === 'installUpdate') { summaryPayload.update.pending = null; return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, message: '已自动更新到 1.3.0。如界面没有自动刷新，重启 DSH 后生效。', update: summaryPayload.update }) }; }
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, message: '操作成功: ' + b.action }) };
  }
  return { ok: false, status: 404, text: async () => '{}' };
};
globalThis.AbortController = globalThis.AbortController || class { constructor() { this.signal = {}; } abort() {} };

let loaded = null;
globalThis.window = { __ModuleLoader__: { load(entry) { loaded = entry; } } };
new Function('window', 'document', 'fetch', 'AbortController', 'setTimeout', 'clearTimeout', SRC)(globalThis.window, globalThis.document, globalThis.fetch, globalThis.AbortController, setTimeout, clearTimeout);
assert.ok(loaded && loaded.id === 'dsh-mcloud-proxy' && typeof loaded.factory === 'function');
const mod = loaded.factory((name) => { if (name === 'react') return ReactStub; throw new Error('unexpected require: ' + name); });
assert.deepEqual(mod.inject, ['slots']); // locale is opportunistic, not a hard dependency

const slots = [];
const dicts = {};
const ctx = {
  locale: { register: (ns, d) => { dicts[ns] = d; return () => {}; }, bind: (ns) => (k) => (dicts[ns] && dicts[ns].zh && dicts[ns].zh[k]) || k },
  effect: (fn) => fn(),
  slots: { register: (opts, comp) => { slots.push({ opts, comp }); return () => {}; }, inject: (slot, cb) => cb() },
};
mod.apply(ctx);
assert.equal(slots.length, 2, 'settings section + shell.overlay toast');
assert.equal(slots[0].opts.name, 'settings.section');
assert.equal(slots[0].opts.id, 'mcloud-proxy');
assert.equal(slots[0].opts.label(), '中国移动云盘');
assert.equal(slots[1].opts.name, 'shell.overlay');
assert.equal(slots[1].opts.id, 'mcloud-proxy-update');
const Comp = slots[0].comp;
const ToastComp = slots[1].comp;

function renderNode(node) {
  if (!node || typeof node !== 'object') return node;
  if (typeof node.type === 'function') return renderNode(node.type(node.props || {}));
  if (Array.isArray(node)) return node.map(renderNode);
  return { ...node, props: { ...node.props, children: ((node.props && node.props.children) || []).map(renderNode) } };
}
const findButtons = (node, out = []) => {
  if (!node || typeof node !== 'object') return out;
  if (node.type === 'button') out.push(node);
  for (const c of (node.props && node.props.children) || []) findButtons(c, out);
  return out;
};
const findCards = (node, out = []) => {
  if (!node || typeof node !== 'object') return out;
  if (node.props && String(node.props.className || '').split(/\s+/).includes('mcp_card')) out.push(node);
  for (const c of (node.props && node.props.children) || []) findCards(c, out);
  return out;
};
const findDialog = (node) => {
  if (!node || typeof node !== 'object') return null;
  if (node.props && node.props['data-dialog'] === 'logout-confirm') return node;
  for (const c of (node.props && node.props.children) || []) { const hit = findDialog(c); if (hit) return hit; }
  return null;
};
async function settle(ms = 40) { await new Promise((r) => setTimeout(r, ms)); }

// ---- 1. Logged-out initial render: login + copy-link only ----
setLoggedIn(false);
resetHooks();
let tree = renderNode(Comp({}));
assert.ok(JSON.stringify(tree).includes('正在读取…'));
for (const run of pendingEffects) run();
await settle(30);
resetHooks();
tree = renderNode(Comp({}));
const outTree = JSON.stringify(tree);
assert.ok(outTree.includes('登录中国移动云盘'), 'login card title shown');
assert.ok(outTree.includes('手机号验证码或扫码登录') || outTree.includes('登录页'), 'login explanation shown');
let buttons = findButtons(tree);
assert.equal(buttons.length, 4, 'logged-out should show 登录 + 扫码登录 + 复制登录链接 + 检查更新, got: ' + buttons.map((b) => JSON.stringify(b.props.children)).join(' | '));
const loginBtn = buttons.find((b) => String(b.props.className || '').includes('mcp_login_btn'));
assert.ok(loginBtn, 'login button exists');
const qrLoginBtn = buttons.find((b) => b.props['data-action'] === 'qr-login');
assert.ok(qrLoginBtn, 'qr login button exists');
assert.ok(JSON.stringify(qrLoginBtn.props.children).includes('扫码登录'));
const copyLinkBtn = buttons.find((b) => b.props['data-action'] === 'copy-login-link');
assert.ok(copyLinkBtn, 'copy login link button exists');
assert.ok(JSON.stringify(copyLinkBtn.props.children).includes('复制登录链接'));
for (const forbidden of ['退出登录', '深度思考自检', '启动代理', '停止代理', '捕获登录凭据', '获取模型并同步到 DSH', '检查凭据']) {
  assert.ok(!buttons.some((b) => JSON.stringify(b.props.children).includes(forbidden)), 'logged-out must not show button: ' + forbidden);
}
assert.equal(findCards(tree).length, 2, 'logged-out shows login card + update card');
assert.ok(JSON.stringify(findCards(tree)[0]).includes('登录中国移动云盘'), 'first card is the login card');
assert.ok(outTree.includes('插件版本与更新') && outTree.includes('1.2.0'), 'update card shows current plugin version when logged out');
assert.ok(buttons.some((b) => b.props['data-action'] === 'check-update'), 'check-update button exists when logged out');
assert.ok(!outTree.includes('189****5196'), 'no account info when logged out');

// ---- 1b. Copy login link copies the MCloud login URL to the clipboard ----
resetHooks();
await copyLinkBtn.props.onClick();
await settle(20);
resetHooks();
let afterCopy = JSON.stringify(renderNode(Comp({})));
assert.equal(copied[copied.length - 1], 'https://yun.139.com/w/#/', 'clipboard receives the login URL');
assert.ok(afterCopy.includes('已复制登录链接'), 'copy feedback shown');
assert.ok(afterCopy.includes('https://yun.139.com/w/#/'), 'link shown for manual paste');

// ---- 1c. Click 扫码登录 -> POST action=qrLogin, QR image renders ----
calls.length = 0;
resetHooks();
await qrLoginBtn.props.onClick();
await settle(50);
assert.ok(calls.some((c) => c.method === 'POST' && c.body && JSON.parse(c.body).action === 'qrLogin'), 'qrLogin action posted');
resetHooks();
tree = renderNode(Comp({}));
assert.ok(JSON.stringify(tree).includes('data:image/svg+xml'), 'qr image rendered');
assert.ok(JSON.stringify(tree).includes('请用中国移动云盘 App 扫码登录'), 'qr waiting hint shown');
summaryPayload.qrLogin = null;

// ---- 2. Click 登录 -> POST action=login ----
calls.length = 0;
resetHooks();
await loginBtn.props.onClick();
await settle(50);
assert.ok(calls.some((c) => c.method === 'POST' && c.url.endsWith('/mcloud-proxy/action') && c.body && JSON.parse(c.body).action === 'login'), 'login action posted');
resetHooks();
tree = renderNode(Comp({}));
assert.ok(JSON.stringify(tree).includes('已打开独立浏览器窗口，请在该窗口登录中国移动云盘'), 'login feedback shown next to login button');
assert.ok(!JSON.stringify(tree).includes('Edge'), 'no browser-name hardcoding in user-facing text');

// ---- 3. After backend reports logged in: full UI appears ----
setLoggedIn(true);
resetHooks();
renderNode(Comp({}));
for (const run of pendingEffects) run();
await settle(40);
resetHooks();
tree = renderNode(Comp({}));
const inTree = JSON.stringify(tree);
assert.ok(!inTree.includes('登录中国移动云盘'), 'login card hidden after sign-in');
assert.ok(inTree.includes('189****5196'), 'masked account shown');
assert.ok(inTree.includes('2027'), 'token expiry shown');
assert.ok(inTree.includes('runtimeDir'), 'config shown');
assert.ok(inTree.includes('部署配置'), 'config section shown');
assert.ok(!inTree.includes('sk-'), 'no api key text');
buttons = findButtons(tree);
const labels = buttons.map((b) => JSON.stringify(b.props.children));
for (const wanted of ['退出登录', '深度思考自检', '启动代理', '停止代理', '捕获登录凭据', '获取模型并同步到 DSH', '刷新', '检查更新']) {
  assert.ok(labels.some((l) => l.includes(wanted)), 'logged-in should show: ' + wanted + ' in ' + labels.join(' | '));
}

// ---- 3b. Check update: posts action=checkUpdate, shows new version + copy target ----
const checkUpdateBtn = buttons.find((b) => b.props['data-action'] === 'check-update');
assert.ok(checkUpdateBtn, 'check-update button present when signed in');
calls.length = 0;
await checkUpdateBtn.props.onClick();
await settle(50);
assert.ok(calls.some((c) => c.body && JSON.parse(c.body).action === 'checkUpdate'), 'checkUpdate action posted');
resetHooks();
tree = renderNode(Comp({}));
assert.ok(JSON.stringify(tree).includes('有新版本 1.3.0'), 'update result shown');
assert.ok(JSON.stringify(tree).includes('最近更新') && JSON.stringify(tree).includes('2027-01-02 · fix: 上下文窗口加下限') && JSON.stringify(tree).includes('feat: 检查更新显示更新日志'), 'changelog list shown with dates and titles');
const copyTargetBtn = findButtons(tree).find((b) => b.props['data-action'] === 'copy-install-target');
assert.ok(copyTargetBtn, 'copy install target button appears when update available');
await copyTargetBtn.props.onClick();
await settle(20);
assert.equal(copied[copied.length - 1], 'github:LeeCael/dsh-mcloud-proxy#' + 'a'.repeat(40), 'clipboard receives pinned install target');
resetHooks();
tree = renderNode(Comp({}));
buttons = findButtons(tree);

// ---- 3c. Per-model context window selectors: render, change, save ----
{
  const findSelects = (node, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (node.type === 'select' && node.props['data-context-window']) out.push(node);
    for (const c of (node.props && node.props.children) || []) findSelects(c, out);
    return out;
  };
  resetHooks();
  tree = renderNode(Comp({}));
  const selects = findSelects(tree);
  assert.equal(selects.length, 2, 'one context selector per model');
  const dsSel = selects.find((x) => x.props['data-context-window'] === 'deepseek-v4.1-flash');
  const qwSel = selects.find((x) => x.props['data-context-window'] === 'qwen3.8-max');
  assert.ok(dsSel && qwSel, 'selectors for both models');
  assert.ok(JSON.stringify(dsSel.props.children).includes('自动 (128k)'), 'DeepSeek auto shows its 128k default');
  assert.ok(JSON.stringify(qwSel.props.children).includes('自动 (256k)'), 'Qwen auto shows its 256k default');
  assert.ok(JSON.stringify(tree).includes('上下文大小'), 'context hint shown');
  // pick 64k for DeepSeek, then save: payload must carry the choice
  resetHooks();
  dsSel.props.onChange({ target: { value: '65536' } });
  resetHooks();
  tree = renderNode(Comp({}));
  const saveBtn = findButtons(tree).find((b) => JSON.stringify(b.props.children).includes('保存模型选择'));
  assert.ok(saveBtn, 'save model selection button present');
  calls.length = 0;
  await saveBtn.props.onClick();
  await settle(50);
  const setCall = calls.find((c) => c.body && JSON.parse(c.body).action === 'setModels');
  assert.ok(setCall, 'setModels action posted');
  const payload = JSON.parse(setCall.body);
  assert.deepEqual(payload.contextWindows, { 'deepseek-v4.1-flash': 65536 }, 'chosen context window rides along with save');
  assert.ok(payload.models.includes('deepseek-v4.1-flash') && payload.models.includes('qwen3.8-max'));
  resetHooks();
  tree = renderNode(Comp({}));
  buttons = findButtons(tree);
}

// ---- 3d. History archive toggle: renders on by default, toggling posts setArchive ----
{
  const findArchiveToggle = (node, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (node.type === 'input' && node.props['data-archive-toggle']) out.push(node);
    for (const c of (node.props && node.props.children) || []) findArchiveToggle(c, out);
    return out;
  };
  resetHooks();
  tree = renderNode(Comp({}));
  assert.ok(JSON.stringify(tree).includes('长对话历史归档'), 'archive card shown when signed in');
  assert.ok(JSON.stringify(tree).includes('当前代理进程：归档已生效'), 'archive active state shown');
  let toggles = findArchiveToggle(tree);
  assert.equal(toggles.length, 1, 'one archive toggle');
  assert.equal(toggles[0].props.checked, true, 'archive toggle on by default');
  calls.length = 0;
  resetHooks();
  await toggles[0].props.onChange({ target: { checked: false } });
  await settle(50);
  const archCall = calls.find((c) => c.body && JSON.parse(c.body).action === 'setArchive');
  assert.ok(archCall, 'setArchive action posted');
  assert.equal(JSON.parse(archCall.body).enabled, false, 'toggle off payload');
  resetHooks();
  tree = renderNode(Comp({}));
  toggles = findArchiveToggle(tree);
  assert.equal(toggles[0].props.checked, false, 'toggle reflects saved off state after reload');
  assert.ok(JSON.stringify(tree).includes('长对话历史归档已关闭'), 'archive feedback shown in its card');
  // restore on for later sections
  resetHooks();
  await toggles[0].props.onChange({ target: { checked: true } });
  await settle(50);
  resetHooks();
  tree = renderNode(Comp({}));
  buttons = findButtons(tree);
}

// ---- 3e. Auto-update toggles + bottom-right toast ----
{
  const findUpdateToggles = (node, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (node.type === 'input' && node.props['data-update-toggle']) out.push(node);
    for (const c of (node.props && node.props.children) || []) findUpdateToggles(c, out);
    return out;
  };
  resetHooks();
  tree = renderNode(Comp({}));
  const treeStr = JSON.stringify(tree);
  assert.ok(treeStr.includes('启动时自动检测更新（默认开）'), 'auto-check toggle label shown');
  assert.ok(treeStr.includes('自动更新（发现新版自动安装）'), 'auto-install toggle label shown');
  assert.ok(treeStr.includes('每天最多一次'), 'auto-check hint explains throttle + networking');
  let toggles = findUpdateToggles(tree);
  assert.equal(toggles.length, 2, 'two update toggles');
  const autoCheckToggle = toggles.find((x) => x.props['data-update-toggle'] === 'auto-check');
  const autoInstallToggle = toggles.find((x) => x.props['data-update-toggle'] === 'auto-install');
  assert.equal(autoCheckToggle.props.checked, true, 'auto-check on by default');
  assert.equal(autoInstallToggle.props.checked, false, 'auto-install off by default');
  // turn auto-install on
  calls.length = 0;
  resetHooks();
  await autoInstallToggle.props.onChange({ target: { checked: true } });
  await settle(50);
  const setCall = calls.find((c) => c.body && JSON.parse(c.body).action === 'setUpdateSettings');
  assert.ok(setCall, 'setUpdateSettings posted');
  assert.equal(JSON.parse(setCall.body).autoInstall, true);
  resetHooks();
  tree = renderNode(Comp({}));
  toggles = findUpdateToggles(tree);
  assert.equal(toggles.find((x) => x.props['data-update-toggle'] === 'auto-install').props.checked, true, 'auto-install toggle reflects saved state');
  // turn auto-check off and back on
  resetHooks();
  await toggles.find((x) => x.props['data-update-toggle'] === 'auto-check').props.onChange({ target: { checked: false } });
  await settle(50);
  resetHooks();
  tree = renderNode(Comp({}));
  assert.equal(findUpdateToggles(tree).find((x) => x.props['data-update-toggle'] === 'auto-check').props.checked, false, 'auto-check can be turned off');
  resetHooks();
  await findUpdateToggles(tree).find((x) => x.props['data-update-toggle'] === 'auto-check').props.onChange({ target: { checked: true } });
  await settle(50);

  // Toast: no pending -> renders nothing; pending -> bottom-right card with
  // version, changelog, install/copy/dismiss; theme via host CSS vars.
  summaryPayload.update.pending = null;
  hookState = []; resetHooks();
  let toastTree = renderNode(ToastComp({}));
  for (const run of pendingEffects) run();
  await settle(20);
  resetHooks();
  toastTree = renderNode(ToastComp({}));
  assert.equal(toastTree, null, 'toast hidden when no pending update');

  summaryPayload.update.pending = {
    current: '1.2.0', latest: '1.3.0', commit: 'a'.repeat(40),
    installTarget: 'github:LeeCael/dsh-mcloud-proxy#' + 'a'.repeat(40),
    changelog: [{ sha: 'a'.repeat(40), title: 'feat: 启动自动检测更新', date: '2027-01-02' }],
    repoUrl: 'https://github.com/LeeCael/dsh-mcloud-proxy', checkedAt: Date.now(),
  };
  hookState = []; resetHooks();
  toastTree = renderNode(ToastComp({}));
  for (const run of pendingEffects) run();
  await settle(3400); // first poll fires at 3s
  resetHooks();
  toastTree = renderNode(ToastComp({}));
  const toastStr = JSON.stringify(toastTree);
  assert.ok(toastStr.includes('插件有新版本 1.3.0'), 'toast shows new version');
  assert.ok(toastStr.includes('1.2.0 → 1.3.0'), 'toast shows version jump');
  assert.ok(toastStr.includes('feat: 启动自动检测更新'), 'toast shows changelog');
  assert.ok(toastStr.includes('mcp_toast'), 'toast card class present');
  const toastBtns = findButtons(toastTree);
  assert.ok(toastBtns.some((b) => b.props['data-toast-action'] === 'install'), 'toast install button');
  assert.ok(toastBtns.some((b) => b.props['data-toast-action'] === 'copy'), 'toast copy target button');
  const dismissBtn = toastBtns.find((b) => b.props['data-toast-action'] === 'dismiss');
  assert.ok(dismissBtn, 'toast dismiss button');
  assert.ok(SRC.includes('.mcp_toast{color-scheme:light dark;position:fixed;right:20px;bottom:20px'), 'toast fixed bottom-right');
  assert.ok(SRC.includes('var(--dsw-alias-bg-layer-1,light-dark(#ffffff,#1a1d24))'), 'toast bg uses host theme var with light-dark fallback');
  assert.ok(SRC.includes('var(--dsw-alias-label-primary,light-dark(#1f2328,#e5e7eb))'), 'toast fg uses host theme var with light-dark fallback');
  calls.length = 0;
  resetHooks();
  await dismissBtn.props.onClick();
  await settle(30);
  assert.ok(calls.some((c) => c.body && JSON.parse(c.body).action === 'dismissUpdate' && JSON.parse(c.body).version === '1.3.0'), 'dismiss posts version so it will not pop again');
  resetHooks();
  toastTree = renderNode(ToastComp({}));
  assert.equal(toastTree, null, 'toast gone after dismiss');
  summaryPayload.update.pending = null;
  hookState = []; resetHooks();
  tree = renderNode(Comp({}));
  for (const run of pendingEffects) run();
  await settle(40);
  resetHooks();
  tree = renderNode(Comp({}));
  buttons = findButtons(tree);
}

// ---- 3e2. Web search toggle: renders on by default, toggling posts setWebSearch ----
{
  const findWsToggle = (node, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (node.type === 'input' && node.props['data-web-search-toggle']) out.push(node);
    for (const c of (node.props && node.props.children) || []) findWsToggle(c, out);
    return out;
  };
  resetHooks();
  tree = renderNode(Comp({}));
  assert.ok(JSON.stringify(tree).includes('联网搜索'), 'web search card shown when signed in');
  assert.ok(JSON.stringify(tree).includes('当前代理进程：联网搜索已生效'), 'web search active state shown');
  assert.ok(JSON.stringify(tree).includes('再搜一次'), 'counting warning shown in hint');
  let toggles = findWsToggle(tree);
  assert.equal(toggles.length, 1, 'one web search toggle');
  assert.equal(toggles[0].props.checked, true, 'web search toggle on by default');
  calls.length = 0;
  resetHooks();
  await toggles[0].props.onChange({ target: { checked: false } });
  await settle(50);
  const wsCall = calls.find((c) => c.body && JSON.parse(c.body).action === 'setWebSearch');
  assert.ok(wsCall, 'setWebSearch action posted');
  assert.equal(JSON.parse(wsCall.body).enabled, false, 'toggle off payload');
  resetHooks();
  tree = renderNode(Comp({}));
  toggles = findWsToggle(tree);
  assert.equal(toggles[0].props.checked, false, 'toggle reflects saved off state after reload');
  assert.ok(JSON.stringify(tree).includes('联网搜索已关闭'), 'web search feedback shown in its card');
  // restore on for later sections
  resetHooks();
  await toggles[0].props.onChange({ target: { checked: true } });
  await settle(50);
  resetHooks();
  tree = renderNode(Comp({}));
  buttons = findButtons(tree);
}

// ---- 4. Reasoning result sits right under its button; no bottom-of-page feedback ----
const reasoningBtn = buttons.find((b) => JSON.stringify(b.props.children).includes('深度思考自检'));
await reasoningBtn.props.onClick();
await settle(50);
resetHooks();
tree = renderNode(Comp({}));
const cards = findCards(tree);
const reasoningCard = cards.find((c) => JSON.stringify(c).includes('mcp_select') && JSON.stringify(c).includes('深度思考自检'));
assert.ok(reasoningCard && JSON.stringify(reasoningCard).includes('reasoning 120 chars'), 'reasoning metrics attached inside reasoning card');
const rootKids = tree.props.children.filter(Boolean);
const lastRoot = rootKids[rootKids.length - 1];
assert.ok(!/mcp_msg/.test(String(lastRoot.props && lastRoot.props.className || '')), 'nothing rendered at page bottom as a feedback box');

// ---- 5. Logout: clicking opens a real confirmation DIALOG; only its confirm logs out ----
const logoutBtn = findButtons(tree).find((b) => JSON.stringify(b.props.children).includes('退出登录'));
assert.ok(logoutBtn, 'logout button present when signed in');
calls.length = 0;
resetHooks(); await logoutBtn.props.onClick(); resetHooks();
let armed = renderNode(Comp({}));
assert.ok(!calls.some((c) => c.body && JSON.parse(c.body).action === 'logout'), 'clicking 退出登录 alone must not logout');
const dialog = findDialog(armed);
assert.ok(dialog, 'a modal confirmation dialog must appear');
assert.equal(dialog.props.role, 'dialog');
assert.ok(JSON.stringify(dialog).includes('确定要退出登录吗'), 'dialog asks for confirmation');
assert.ok(JSON.stringify(dialog).includes('其它网站的登录状态不受影响'), 'dialog explains what is NOT touched');
assert.ok(JSON.stringify(dialog).includes('取消') && JSON.stringify(dialog).includes('确认退出登录'), 'dialog has cancel + confirm buttons');
// Cancel closes the dialog without any request.
const cancelBtn = findButtons(dialog).find((b) => JSON.stringify(b.props.children).includes('取消'));
calls.length = 0;
resetHooks(); await cancelBtn.props.onClick(); resetHooks();
let afterCancel = renderNode(Comp({}));
assert.equal(findDialog(afterCancel), null, 'cancel closes dialog');
assert.equal(calls.filter((c) => c.body && JSON.parse(c.body).action === 'logout').length, 0, 'cancel sends no logout');
// Reopen and confirm through the dialog's own confirm button.
resetHooks(); await logoutBtn.props.onClick(); resetHooks();
armed = renderNode(Comp({}));
const dialog2 = findDialog(armed);
const confirmBtn = findButtons(dialog2).find((b) => b.props['data-dialog-action'] === 'confirm');
assert.ok(confirmBtn, 'dialog confirm button exists');
calls.length = 0;
await confirmBtn.props.onClick();
await settle(60);
assert.ok(calls.some((c) => c.body && JSON.parse(c.body).action === 'logout'), 'dialog confirm posts logout');
resetHooks();
tree = renderNode(Comp({}));
// Flush mount effects (summary reload + login-busy reset) as the real React would after logout.
for (const run of pendingEffects) run();
await settle(40);
resetHooks();
tree = renderNode(Comp({}));
// after logout the backend summary reports logged out; only login + copy-link again
buttons = findButtons(tree);
assert.equal(buttons.length, 4, 'back to login view after logout (登录 + 扫码登录 + 复制登录链接 + 检查更新)');
assert.ok(JSON.stringify(buttons.map((b) => b.props.children)).includes('登录'), 'the login button is back');
assert.ok(JSON.stringify(tree).includes('登录中国移动云盘'));

globalThis.document = realDoc;
globalThis.fetch = realFetch;
console.log('client-render.test OK');
process.exit(0);
