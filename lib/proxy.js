import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import os from 'node:os';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Where plugin + proxy state live when config.dataDir is empty.
 * Persistent (home dir), NOT the package directory and NOT tmp: plugin
 * updates replace the package, and tmp cleaners must not log the user out.
 */
export function defaultDataDir() {
  if (process.env.MCLOUD_STATE_DIR) return process.env.MCLOUD_STATE_DIR;
  return path.join(os.homedir(), '.dsh-mcloud-proxy');
}
/** Pre-1.5 default state location (tmp); only a migration source now. */
export function legacyTmpDataDir() {
  return path.join(os.tmpdir(), 'dsh-mcloud-proxy');
}

export function readRuntimeConfig(runtimeDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(runtimeDir, 'config.json'), 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return {};
  }
}

export function configHasCredentials(cfg) {
  return !!(cfg && (String(cfg.authorization || '').trim()
    || (String(cfg.account || '').trim() && String(cfg.realToken || '').trim())));
}
function copyFileAtomic(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = dest + '.mcloud-tmp-' + process.pid;
  fs.copyFileSync(src, tmp);
  try { fs.chmodSync(tmp, 0o600); } catch {}
  fs.renameSync(tmp, dest);
}
/**
 * Move proxy runtime state out of the package directory (pre-1.5 location,
 * wiped by plugin updates) into the state dir. Copies only; the package copy
 * is left untouched as a rollback source and is cleared on logout. A state
 * config that already has credentials is never overwritten by an older
 * package copy. Returns the list of migrated file names (no secret values).
 */
export function migrateRuntimeState(runtimeDir, stateDir) {
  const migrated = [];
  if (!runtimeDir || !stateDir) return migrated;
  try {
    if (path.resolve(runtimeDir) === path.resolve(stateDir)) return migrated;
  } catch { return migrated; }
  fs.mkdirSync(stateDir, { recursive: true });
  const srcCfgPath = path.join(runtimeDir, 'config.json');
  const destCfgPath = path.join(stateDir, 'config.json');
  const srcCfg = readRuntimeConfig(runtimeDir);
  const destCfg = readRuntimeConfig(stateDir);
  const destExists = fs.existsSync(destCfgPath);
  if (fs.existsSync(srcCfgPath) && (!destExists || (!configHasCredentials(destCfg) && configHasCredentials(srcCfg)))) {
    try {
      copyFileAtomic(srcCfgPath, destCfgPath);
      const check = readRuntimeConfig(stateDir);
      if (configHasCredentials(srcCfg) && !configHasCredentials(check)) throw new Error('migrated config lost credentials');
      migrated.push('config.json');
    } catch { /* keep running on whatever state exists; never block startup */ }
  }
  for (const name of ['sessions.json', 'identity.txt']) {
    const src = path.join(runtimeDir, name);
    const dest = path.join(stateDir, name);
    if (fs.existsSync(src) && !fs.existsSync(dest)) {
      try { copyFileAtomic(src, dest); migrated.push(name); } catch {}
    }
  }
  return migrated;
}
/** Copy pre-1.5 tmp-dir plugin state files into the persistent state dir. */
export function migrateLegacyStateFiles(stateDir) {
  const migrated = [];
  const legacy = legacyTmpDataDir();
  if (!stateDir) return migrated;
  try { if (path.resolve(legacy) === path.resolve(stateDir)) return migrated; } catch { return migrated; }
  for (const name of ['state.json', 'enabled-models.json', 'context-windows.json', 'session-archive.json', 'web-search.json', 'update-settings.json', 'update-state.json']) {
    const src = path.join(legacy, name);
    const dest = path.join(stateDir, name);
    if (fs.existsSync(src) && !fs.existsSync(dest)) {
      try { copyFileAtomic(src, dest); migrated.push(name); } catch {}
    }
  }
  return migrated;
}

/** Small JSON-over-HTTP helper with a hard timeout. Never logs headers or bodies. */
export async function httpJson(url, { method = 'GET', headers = {}, body, timeoutMs = 5000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method,
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* non-JSON error page */ }
    return { ok: response.ok, status: response.status, data, text };
  } finally {
    clearTimeout(timer);
  }
}

export async function proxyHealth(base, timeoutMs = 1500) {
  try {
    const r = await httpJson(base + '/health', { timeoutMs });
    if (r.ok && r.data && r.data.service === 'mcloud-ai-proxy') return r.data;
  } catch { /* not listening */ }
  return null;
}

export function maskAccount(account) {
  const s = String(account || '');
  if (!s) return '(未知)';
  if (s.length >= 7) return s.slice(0, 3) + '****' + s.slice(-4);
  return s[0] + '****';
}

function isFile(p) {
  try { return !!p && fs.statSync(p).isFile(); } catch { return false; }
}

/** Locate a real node.exe; Electron's own executable is only a last-resort fallback. */
export function resolveNode(configured) {
  const explicit = [configured, process.env.MCLOUD_NODE_PATH].filter(Boolean);
  for (const p of explicit) if (isFile(p)) return { exe: p, electron: false };
  const names = process.platform === 'win32' ? ['node.exe'] : ['node'];
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const p = path.join(dir.replace(/^"|"$/g, ''), name);
      if (isFile(p)) return { exe: p, electron: false };
    }
  }
  const known = [
    'D:\\Program Files\\nodejs\\node.exe',
    'C:\\Program Files\\nodejs\\node.exe',
    'C:\\Program Files (x86)\\nodejs\\node.exe',
  ];
  for (const p of known) if (isFile(p)) return { exe: p, electron: false };
  return { exe: process.execPath, electron: true };
}

/**
 * Environment for the proxy child process.
 *
 * Long-conversation history archiving (the runtime's SESSION_ARCHIVE) is ON
 * by default: past ~24k chars of history the runtime archives the older part
 * as an attachment in the user's own cloud drive (attachments don't count
 * against the upstream prompt budget) and keeps only a short inline tail, so
 * long tasks keep their memory. Precedence:
 *   1. An explicit SESSION_ARCHIVE in the parent environment always wins
 *      (someone who set SESSION_ARCHIVE=0 on purpose is never overridden).
 *   2. The Settings toggle (config.sessionArchive): false = do not inject,
 *      the runtime's own default (off) applies.
 *   3. Otherwise inject SESSION_ARCHIVE=1. Thresholds stay at the runtime's
 *      measured defaults (24000/24000/8000/240000).
 */
export function archiveEnvExplicit(baseEnv = process.env) {
  return Object.prototype.hasOwnProperty.call(baseEnv, 'SESSION_ARCHIVE')
    && String(baseEnv.SESSION_ARCHIVE ?? '').trim() !== '';
}
export function archiveEnvOn(value) {
  return ['1', 'true', 'on', 'yes'].includes(String(value ?? '').trim().toLowerCase());
}
/**
 * Upstream web search (the runtime's WEB_SEARCH): ON by default, including
 * for users upgrading from older versions (no web-search.json yet = on;
 * only an explicit Settings off is persisted and respected). When on, the
 * runtime sends enableForceNetworkSearch and upstream runs an extra search
 * request per chat request, counted as one more search （再搜一次计次）.
 * Precedence mirrors SESSION_ARCHIVE: explicit WEB_SEARCH env wins, then
 * the Settings toggle, then default on.
 */
export function webSearchEnvExplicit(baseEnv = process.env) {
  return Object.prototype.hasOwnProperty.call(baseEnv, 'WEB_SEARCH')
    && String(baseEnv.WEB_SEARCH ?? '').trim() !== '';
}
export const webSearchEnvOn = archiveEnvOn;
export function proxyEnv(config = {}, baseEnv = process.env) {
  const env = { ...baseEnv };
  if (!archiveEnvExplicit(baseEnv)) {
    if (config.sessionArchive === false) delete env.SESSION_ARCHIVE;
    else env.SESSION_ARCHIVE = '1';
  }
  if (!webSearchEnvExplicit(baseEnv)) {
    if (config.webSearch === false) delete env.WEB_SEARCH;
    else env.WEB_SEARCH = '1';
  }
  return env;
}
/** What a proxy launched right now would get for web search, and why. */
export function webSearchView(config = {}, baseEnv = process.env) {
  const explicit = webSearchEnvExplicit(baseEnv);
  const env = proxyEnv(config, baseEnv);
  return {
    enabled: config.webSearch !== false,
    envOverride: explicit ? webSearchEnvOn(baseEnv.WEB_SEARCH) : null,
    effectiveOnLaunch: webSearchEnvOn(env.WEB_SEARCH),
  };
}
export function sessionArchiveView(config = {}, baseEnv = process.env) {
  const explicit = archiveEnvExplicit(baseEnv);
  const env = proxyEnv(config, baseEnv);
  return {
    enabled: config.sessionArchive !== false,
    envOverride: explicit ? archiveEnvOn(baseEnv.SESSION_ARCHIVE) : null,
    effectiveOnLaunch: archiveEnvOn(env.SESSION_ARCHIVE),
  };
}

export function launchProxy(runtimeDir, config = {}) {
  const server = path.join(runtimeDir, 'server.mjs');
  if (!isFile(server)) throw new Error('找不到代理运行时: ' + server);
  const stateDir = config.stateDir || config.dataDir || defaultDataDir();
  fs.mkdirSync(stateDir, { recursive: true });
  const outPath = path.join(stateDir, 'server.log');
  const errPath = path.join(stateDir, 'server.log.err');
  const out = fs.openSync(outPath, 'a');
  const err = fs.openSync(errPath, 'a');
  const node = resolveNode(config.nodePath);
  const env = proxyEnv(config);
  env.MCLOUD_STATE_DIR = stateDir;
  if (node.electron) env.ELECTRON_RUN_AS_NODE = '1';
  let child;
  try {
    child = spawn(node.exe, [server], {
      cwd: runtimeDir,
      env,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', out, err],
    });
    child.unref();
  } finally {
    try { fs.closeSync(out); } catch {}
    try { fs.closeSync(err); } catch {}
  }
  if (!child.pid) throw new Error('无法启动代理进程');
  return { pid: child.pid, exe: node.exe, electron: node.electron, sessionArchive: archiveEnvOn(env.SESSION_ARCHIVE), webSearch: webSearchEnvOn(env.WEB_SEARCH) };
}

export function portIsOpen(host, port, timeoutMs = 700) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      try { socket.destroy(); } catch {}
      resolve(v);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

export async function freePort(host = '127.0.0.1') {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', reject);
    srv.listen(0, host, () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}
