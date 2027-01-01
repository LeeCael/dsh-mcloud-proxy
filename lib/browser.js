import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { Cdp } from './cdp.js';
import { BINDING_NAME, HOOK_SOURCE } from './hook.js';
import { defaultDataDir, freePort, httpJson, sleep } from './proxy.js';

const BROWSER_CANDIDATES = [
  process.env.MCLOUD_BROWSER,
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
].filter(Boolean);

/**
 * Resolve the user's DEFAULT browser when it is Chromium-based (Chrome/Edge/Brave),
 * falling back to the first installed Chromium browser.
 */
export function resolveBrowser(configured) {
  const exists = (p) => { try { return !!p && fs.statSync(p).isFile(); } catch { return false; } };
  if (exists(configured)) return configured;
  if (process.platform === 'win32') {
    try {
      const out = execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice', '/v', 'ProgId'], { encoding: 'utf8', timeout: 2500, windowsHide: true });
      const m = /ProgId\s+REG_SZ\s+([^\r\n]+)/i.exec(out);
      const progId = m ? m[1].trim() : '';
      if (progId) {
        const cmdOut = execFileSync('reg', ['query', 'HKCR\\' + progId + '\\shell\\open\\command', '/ve'], { encoding: 'utf8', timeout: 2500, windowsHide: true });
        const cm = /REG_(?:SZ|EXPAND_SZ)\s+(.+)/i.exec(cmdOut);
        if (cm) {
          const exe = cm[1].trim().replace(/^"([^"]+)".*$/, '$1');
          if (exists(exe) && /(chrome|msedge|brave|vivaldi|chromium)\.exe$/i.test(exe)) return exe;
        }
      }
    } catch { /* registry unavailable — fall through */ }
  }
  for (const p of BROWSER_CANDIDATES) if (exists(p)) return p;
  return '';
}

/** Isolated working profile (used only for tests or browserMode: 'isolated'). */
export function profileDir(config) {
  if (config.dataDir) return path.join(config.dataDir, 'browser-profile');
  return path.join(defaultDataDir(), 'browser-profile');
}

/**
 * The real profile directory of the user's daily browser.
 * Explicit config wins; otherwise derived from the resolved browser executable.
 * Returns '' when running in isolated mode (tests).
 */
export function resolveDailyUserDataDir(config = {}) {
  if (config.browserMode === 'isolated') return '';
  if (process.env.MCLOUD_BROWSER_MODE === 'isolated') return '';
  const existsDir = (p) => { try { return !!p && fs.statSync(p).isDirectory(); } catch { return false; } };
  const explicit = String(config.browserUserDataDir || process.env.MCLOUD_BROWSER_USER_DATA_DIR || '').trim();
  if (explicit && existsDir(explicit)) return explicit;
  if (explicit) return ''; // an explicit-but-missing daily dir must not silently fall back to a blank isolated profile
  const exe = resolveBrowser(config.browserPath).toLowerCase().replace(/\//g, '\\');
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const candidates = [];
  if (exe.includes('msedge')) candidates.push(path.join(local, 'Microsoft', 'Edge', 'User Data'));
  if (exe.includes('chrome')) candidates.push(path.join(local, 'Google', 'Chrome', 'User Data'));
  if (exe.includes('brave')) candidates.push(path.join(local, 'BraveSoftware', 'Brave-Browser', 'User Data'));
  if (exe.includes('vivaldi')) candidates.push(path.join(local, 'Vivaldi', 'User Data'));
  for (const p of candidates) if (existsDir(p)) return p;
  return '';
}

export function buildBrowserArgs({ port, dir, config = {} }) {
  const daily = config.browserMode !== 'isolated' && !!config.browserUserDataDir;
  const userDataDir = daily ? String(config.browserUserDataDir) : dir;
  const url = config.captureUrl || 'https://yun.139.com/w/#/';
  let args;
  if (daily) {
    // Launch the daily browser verbatim (same profile, same Microsoft sign-in, same favorites/extensions),
    // adding only the loopback-only debugging port. No --new-window and no URL here: after the browser
    // is up, callers open the login page as a new TAB via openNewTab().
    // Use the Windows extended-length (\\?\) prefix for --user-data-dir: Edge 159 otherwise splits
    // a quoted path containing spaces at the space (`...\Edge\User` + stray `Data`), opening a
    // blank "用户配置 1" profile instead of the real "个人" profile and refusing the debug port.
    // The PowerShell launcher passes this list as a raw command line with quotes around the value.
    args = [
      '--remote-debugging-port=' + port,
      '--remote-debugging-address=127.0.0.1',
      '--user-data-dir="' + extendedWindowsPath(userDataDir) + '"',
    ];
    if (config.browserProfileDirectory) args.push('--profile-directory="' + config.browserProfileDirectory + '"');
    // Bring the user's previous tabs back when this process opens the profile.
    args.push('--restore-last-session');
  } else {
    args = [
      '--remote-debugging-port=' + port,
      '--remote-debugging-address=127.0.0.1',
      '--user-data-dir=' + userDataDir,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-sync',
      '--disable-features=msEdgeFirstRunExperience',
      '--new-window',
      url,
    ];
  }
  if (process.env.MCLOUD_CAPTURE_HEADLESS === '1' || config.headless === true) args.unshift('--headless=new', '--disable-gpu');
  return args;
}

function extendedWindowsPath(p) {
  const s = String(p);
  if (process.platform !== 'win32' || s.startsWith('\\\\?\\')) return s;
  return '\\\\?\\' + s.replace(/\//g, '\\');
}

function dailyInstanceMarker(config) {
  const stateDir = config.dataDir || defaultDataDir();
  return path.join(stateDir, 'browser-instance.json');
}

/**
 * A Chromium process only opens a DevTools port when that flag was present at its launch. If the
 * plugin already started a debug-enabled instance on the daily profile, reuse it and open the login
 * page as a new TAB in that existing browser (never a new window, never restart the browser).
 *
 * We deliberately do NOT taskkill or restart the user's running Edge/Chrome: aside from being
 * disruptive, Edge leaves a `--no-startup-window` background process behind and a raced relaunch
 * loses its debugging port. Spawning with an explicit --user-data-dir + --remote-debugging-port on
 * the same real profile starts a debug-enabled browser process alongside any normal-mode instance.
 */
export async function discoverDailyDebugPort(dailyDir) {
  if (process.platform !== 'win32') return 0;
  try {
    const target = String(dailyDir).replace(/'/g, "''");
    const ps = [
      "$target = [IO.Path]::GetFullPath('" + target + "').TrimEnd('\\')",
      "Get-CimInstance Win32_Process -Filter \"Name='msedge.exe'\" | ForEach-Object {",
      "  $c = $_.CommandLine",
      "  if ($c -match '--remote-debugging-port=(\\d+)') {",
      "    $p = $Matches[1]",
      "    if ($c -match '--user-data-dir=(?:\"([^\"]+)\"|([^ ]+))') {",
      "      $ud = if ($Matches[1]) { $Matches[1] } else { $Matches[2] }",
      "      $ud = $ud -replace '^\\\\\\\\\\?\\\\', ''",
      "      try { if ([IO.Path]::GetFullPath($ud).TrimEnd('\\') -ieq $target) { $p } } catch {}",
      "    }",
      "  }",
      "}",
    ].join('; ');
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', timeout: 6000, windowsHide: true });
    const ports = [...new Set((out.match(/\d+/g) || []).map(Number))];
    for (const p of ports) {
      if (!(p > 0 && p < 65536)) continue;
      const alive = await httpJson('http://127.0.0.1:' + p + '/json/version', { timeoutMs: 1000 }).then((r) => r.ok).catch(() => false);
      if (alive) return p;
    }
  } catch { /* discovery is best-effort */ }
  return 0;
}

/**
 * Open a URL with the OS default browser association (ShellExecute / Explorer), with NO browser
 * flags and NO profile override. This never restarts the user's browser and never touches their
 * Microsoft account sign-in; if the browser is already running it simply opens a new TAB in it.
 */
export async function openDefaultBrowserTab(url) {
  const target = String(url || 'https://yun.139.com/w/#/');
  if (process.platform === 'win32') {
    // `cmd /c start "" <url>` resolves the registered default browser (ShellExecute) and hands the
    // URL to the already-running instance as a new TAB. No browser flags, no profile override, and
    // the helper process exits in ~0.3s (unlike rundll32 which can block on Edge startup checks).
    spawn('cmd.exe', ['/d', '/s', '/c', 'start', '""', target], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    return;
  }
  const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
  spawn(cmd, [target], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

/**
 * Chromium is single-instance per user-data-dir: a new process launched with the same profile only
 * hands its command line to the existing browser and exits. If the user's Edge/Chrome is already
 * running WITHOUT a debugging port (e.g. started from the desktop shortcut), no DevTools endpoint
 * can be attached until that browser has been restarted with the flag. Close it gracefully first
 * (equivalent to closing its windows; --restore-last-session brings the tabs back), then force-end
 * any leftover background/extension process (e.g. `--no-startup-window`) that still owns the profile.
 */
async function resetDailyBrowserToDebugMode(exe) {
  if (process.platform !== 'win32') return;
  const image = path.basename(exe);
  const running = () => {
    try {
      const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq ' + image, '/NH'], { encoding: 'utf8', timeout: 4000, windowsHide: true });
      return out.toLowerCase().includes(image.toLowerCase());
    } catch { return false; }
  };
  if (!running()) return;
  // 1) Ask the visible browser windows to close gracefully.
  try { execFileSync('taskkill', ['/IM', image], { timeout: 8000, windowsHide: true, stdio: 'ignore' }); } catch { /* some children refuse; handled below */ }
  for (let i = 0; i < 12; i++) { await sleep(300); if (!running()) return; }
  // 2) Leftover background process still holds the profile: end it (it has no user-facing window).
  try { execFileSync('taskkill', ['/F', '/IM', image], { timeout: 8000, windowsHide: true, stdio: 'ignore' }); } catch { /* already gone */ }
  for (let i = 0; i < 20; i++) { await sleep(300); if (!running()) return; }
}

/**
 * Edge 159 needs the Windows extended-length `\\?\` path for --user-data-dir when the real profile
 * path contains spaces, and needs the value quoted in the raw command line. Node's spawn() cannot
 * express that reliably on Windows, so the daily browser is launched via PowerShell Start-Process
 * with the exact command line built by buildBrowserArgs().
 */
async function spawnDailyViaPowerShell(exe, port, dailyDir, profileDirName) {
  if (process.platform !== 'win32') return false;
  try {
    const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
    const list = buildBrowserArgs({ port, dir: dailyDir, config: { browserMode: 'profile', browserUserDataDir: dailyDir, browserProfileDirectory: profileDirName } });
    const ps = '$ErrorActionPreference = "Stop"; Start-Process -FilePath ' + q(exe) + ' -ArgumentList @(' + list.map(q).join(',') + ') | Out-Null';
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 15000, windowsHide: true, stdio: 'ignore' });
    return true;
  } catch { return false; }
}

export async function launchBrowser(config) {
  const exe = resolveBrowser(config.browserPath);
  if (!exe) throw new Error('未找到 Chrome / Edge，可在插件配置里设置 browserPath');
  if (config.browserMode !== 'isolated' && config.browserUserDataDir) {
    try { if (!fs.statSync(String(config.browserUserDataDir)).isDirectory()) throw new Error('not a directory'); }
    catch { throw new Error('配置的日常浏览器数据目录不存在：' + config.browserUserDataDir); }
  }
  const dailyDir = resolveDailyUserDataDir(config);

  if (dailyDir) {
    // Reuse the debug-enabled daily browser instance we already launched, so repeated clicks do not
    // spawn a second Edge on the same profile.
    const markerPath = dailyInstanceMarker(config);
    try {
      const saved = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
      if (saved && saved.port && (!saved.dir || saved.dir.toLowerCase() === dailyDir.toLowerCase())) {
        const alive = await httpJson('http://127.0.0.1:' + saved.port + '/json/version', { timeoutMs: 1200 }).then((r) => r.ok).catch(() => false);
        if (alive) return { exe: saved.exe || exe, port: Number(saved.port), dir: dailyDir, pid: saved.pid, daily: true, reused: true };
      }
    } catch { /* no live instance recorded */ }
    // Adopt a debug-enabled daily browser the user started manually (not in our marker).
    const discovered = await discoverDailyDebugPort(dailyDir);
    if (discovered) {
      try { fs.mkdirSync(path.dirname(markerPath), { recursive: true }); fs.writeFileSync(markerPath, JSON.stringify({ port: discovered, pid: 0, exe, dir: dailyDir, at: Date.now() }), { mode: 0o600 }); } catch {}
      return { exe, port: discovered, dir: dailyDir, pid: 0, daily: true, reused: true };
    }
    try { fs.mkdirSync(path.dirname(markerPath), { recursive: true }); } catch {}
    const port = Number(config.debugPort) || await freePort();
    // No debug-enabled instance found: the daily browser may be running in normal mode. Ask it to
    // close gently (session restore brings the tabs back), then relaunch it on the same real profile
    // with the loopback debugging flag so we can attach and open just a new TAB inside it.
    await resetDailyBrowserToDebugMode(exe);
    const args = buildBrowserArgs({ port, dir: dailyDir, config: { ...config, browserMode: 'profile', browserUserDataDir: dailyDir } });
    let child = null;
    let stderrTail = '';
    let launched = false;
    if (process.platform === 'win32') launched = await spawnDailyViaPowerShell(exe, port, dailyDir, config.browserProfileDirectory || '');
    if (!launched) {
      // Non-Windows (or PowerShell unavailable): plain spawn works because Chromium accepts quoted args.
      child = spawn(exe, args, { detached: true, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: false });
      try { child.stderr.on('data', (d) => { stderrTail = (stderrTail + String(d)).slice(-400); }); } catch {}
      child.unref();
    }
    let ready = false;
    for (let i = 0; i < 60; i++) {
      await sleep(350);
      ready = await httpJson('http://127.0.0.1:' + port + '/json/version', { timeoutMs: 800 }).then((r) => r.ok).catch(() => false);
      if (ready) break;
    }
    if (!ready) throw new Error('已用日常浏览器配置启动，但调试端口未就绪（可能被安全软件/策略限制，或浏览器仍被同一配置目录的其它实例占用）' + (stderrTail ? '：' + stderrTail.trim().slice(0, 160) : ''));
    try { fs.writeFileSync(markerPath, JSON.stringify({ port, pid: child ? child.pid : 0, exe, dir: dailyDir, at: Date.now() }), { mode: 0o600 }); } catch {}
    return { exe, port, dir: dailyDir, pid: child ? child.pid : 0, daily: true, reused: false };
  }

  // Isolated profile (tests / explicit browserMode: 'isolated').
  const dir = profileDir(config);
  const port = Number(config.debugPort) || await freePort();
  fs.mkdirSync(dir, { recursive: true });
  try { fs.writeFileSync(path.join(dir, '.capture-in-progress'), new Date().toISOString()); } catch {}
  const args = buildBrowserArgs({ port, dir, config: { ...config, browserMode: 'isolated' } });
  const child = spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: false });
  child.unref();
  return { exe, port, dir, pid: child.pid, daily: false, reused: false };
}

/**
 * Open a new TAB (not a new window) in an already-running debug-enabled browser.
 * Starts on about:blank so the watcher can attach and install its hook before navigation.
 */
export async function openNewTab(port, url = 'about:blank') {
  const v = await httpJson('http://127.0.0.1:' + port + '/json/version', { timeoutMs: 2500 });
  const wsUrl = v && v.data && v.data.webSocketDebuggerUrl;
  if (!wsUrl) throw new Error('浏览器调试端口不可用，无法新建标签页');
  const cdp = new Cdp(wsUrl);
  await cdp.connect(6000);
  try {
    const r = await cdp.send('Target.createTarget', { url }, 8000);
    const id = r && r.targetId ? String(r.targetId) : '';
    if (!id) throw new Error('新建标签页未返回 targetId');
    return id;
  } finally {
    try { cdp.close(); } catch {}
  }
}

async function waitForTargetById(port, targetId, timeoutMs = 12000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const targets = await listTargets(port);
    const hit = targets.find((t) => t.id === targetId && t.webSocketDebuggerUrl);
    if (hit) return hit;
    await sleep(200);
  }
  return null;
}

async function listTargets(port) {
  try {
    const r = await httpJson('http://127.0.0.1:' + port + '/json/list', { timeoutMs: 2000 });
    return Array.isArray(r.data) ? r.data : [];
  } catch {
    return [];
  }
}

async function waitForPageTarget(port, timeoutMs = 20000, preferHost = '') {
  const started = Date.now();
  const deadline = started + timeoutMs;
  while (Date.now() < deadline) {
    const targets = await listTargets(port);
    const pages = targets.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (preferHost) {
      const wanted = pages.find((t) => {
        try { return /^https?:/.test(t.url || '') && new URL(t.url).hostname.endsWith(preferHost); } catch { return false; }
      });
      if (wanted) return wanted;
    }
    const httpPage = pages.find((t) => /^https?:\/\//.test(t.url || ''));
    if (httpPage) return httpPage;
    if (Date.now() - started > 4000) {
      if (pages[0]) return pages[0];
    }
    await sleep(250);
  }
  return null;
}

/** Ask the browser to close itself through its browser-level DevTools endpoint. */
export async function closeBrowser(port) {
  try {
    const v = await httpJson('http://127.0.0.1:' + port + '/json/version', { timeoutMs: 2000 });
    const wsUrl = v && v.data && v.data.webSocketDebuggerUrl;
    if (!wsUrl) return false;
    const cdp = new Cdp(wsUrl);
    await cdp.connect(5000);
    try { await cdp.send('Browser.close', {}, 3000); } catch { /* connection drops as the browser exits */ }
    return true;
  } catch {
    return false;
  }
}

/** Close ONE tab/target by id via the browser-level DevTools endpoint (never the whole browser). */
export async function closeTarget(port, targetId) {
  if (!targetId) return false;
  try {
    const v = await httpJson('http://127.0.0.1:' + port + '/json/version', { timeoutMs: 2000 });
    const wsUrl = v && v.data && v.data.webSocketDebuggerUrl;
    if (!wsUrl) return false;
    const cdp = new Cdp(wsUrl);
    await cdp.connect(5000);
    try { await cdp.send('Target.closeTarget', { targetId }, 3000); return true; } catch { return false; }
    finally { try { cdp.close(); } catch {} }
  } catch {
    return false;
  }
}

/** Delete only the plugin's own isolated profile dir. Never touches the user's daily browser data. */
export async function wipeBrowserProfile(config) {
  const dir = profileDir(config);
  if (!fs.existsSync(dir)) return { removed: false };
  let lastError = '';
  for (let i = 0; i < 10; i++) {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 250 }); return { removed: true }; }
    catch (e) { lastError = e.message; await sleep(400); }
  }
  const cleared = [];
  for (const rel of ['Default/Cookies', 'Default/Network/Cookies', 'Default/Local Storage/leveldb', 'Default/Session Storage', 'Default/IndexedDB']) {
    try { fs.rmSync(path.join(dir, rel), { recursive: true, force: true }); cleared.push(rel); } catch {}
  }
  return { removed: false, cleared, error: lastError };
}

/**
 * Connect to the browser opened for capture and attach a Binding in every document.
 * `onCapture(obj)` is called with the parsed observation; `done()` resolves the wait.
 */
export async function attachCapture({ port, url = 'https://yun.139.com/w/#/', onCapture, done, signal, timeoutMs = 300000, onClosed, allowLocalTest = false, closeTargetOnDone = false, onTarget = null, targetId = '' }) {
  const preferHost = /yun\.139\.com/i.test(url) ? 'yun.139.com' : '';
  const page = targetId ? await waitForTargetById(port, targetId, 15000) : await waitForPageTarget(port, 25000, preferHost);
  if (!page) throw new Error('浏览器已打开，但未能连上调试端口（可能被其他程序占用）');
  const cdp = new Cdp(page.webSocketDebuggerUrl);
  await cdp.connect(12000);
  try { if (typeof onTarget === 'function') onTarget({ id: page.id || '', url: page.url || '', title: page.title || '' }); } catch {}
  try {
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    const hookSource = allowLocalTest
      ? HOOK_SOURCE
        .replace(
          "function pageOriginOk() {\n    try { return location.protocol === 'https:' && (location.hostname === 'yun.139.com' || location.hostname.endsWith('.yun.139.com')); } catch (e) { return false; }\n  }",
          "function pageOriginOk() {\n    try { return location.protocol === 'http:' && location.hostname === '127.0.0.1'; } catch (e) { return false; }\n  }",
        )
        .replace(
          "function isYunUrl(u) {\n    try { const h = new URL(u, location.href).hostname; return h === 'yun.139.com' || h.endsWith('.yun.139.com'); } catch (e) { return false; }\n  }",
          "function isYunUrl(u) {\n    try { const h = new URL(u, location.href).hostname; return h === '127.0.0.1'; } catch (e) { return false; }\n  }",
        )
      : HOOK_SOURCE;
    if (allowLocalTest && (hookSource === HOOK_SOURCE || !hookSource.includes("h === '127.0.0.1'"))) throw new Error('test hook variant not applied');
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: hookSource });
    await cdp.send('Runtime.addBinding', { name: BINDING_NAME });
    cdp.on('Runtime.bindingCalled', (params) => {
      if (params.name !== BINDING_NAME) return;
      let data = null;
      try { data = JSON.parse(String(params.payload || '')); } catch { return; }
      if (!data || typeof data !== 'object') return;
      try { onCapture(data); } catch {}
    });
    let currentUrl = '';
    try { currentUrl = String(page.url || ''); } catch {}
    try {
      if (/^https:\/\/([a-z0-9-]+\.)*yun\.139\.com\//i.test(currentUrl)) {
        await cdp.send('Page.reload', { ignoreCache: false });
      } else {
        await cdp.send('Page.navigate', { url });
      }
    } catch { /* keep waiting; the document hook is installed for future navigations */ }
    let closedEarly = false;
    cdp.on('_closed', () => { closedEarly = true; });
    const deadline = Date.now() + timeoutMs;
    await new Promise((resolve) => {
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        clearInterval(poll);
        if (timer) clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', finish);
        resolve();
      };
      const poll = setInterval(() => {
        if (done() || closedEarly || Date.now() > deadline) finish();
      }, 300);
      const timer = timeoutMs > 0 ? setTimeout(finish, timeoutMs) : null;
      if (timer && timer.unref) timer.unref();
      if (signal) {
        if (signal.aborted) finish();
        else signal.addEventListener('abort', finish, { once: true });
      }
    });
    if (closedEarly && !done() && typeof onClosed === 'function') onClosed();
    // Daily-browser mode: on success only our own tab is closed; the user's browser and other tabs stay.
    if (closeTargetOnDone && done() && !closedEarly && page.id) {
      try { await closeTarget(port, page.id); } catch { /* best effort */ }
    }
    try { globalThis.__mcloudCaptureTargetId = page.id || ''; } catch {}
    return { targetId: page.id || '', closedEarly };
  } finally {
    cdp.close();
  }
}
