import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import os from 'node:os';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Where browser profile + capture state live when config.dataDir is empty. */
export function defaultDataDir() {
  if (process.env.MCLOUD_STATE_DIR) return process.env.MCLOUD_STATE_DIR;
  return path.join(os.tmpdir(), 'dsh-mcloud-proxy');
}

export function readRuntimeConfig(runtimeDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(runtimeDir, 'config.json'), 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return {};
  }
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

export function launchProxy(runtimeDir, config = {}) {
  const server = path.join(runtimeDir, 'server.mjs');
  if (!isFile(server)) throw new Error('找不到代理运行时: ' + server);
  const outPath = path.join(runtimeDir, 'server.log');
  const errPath = path.join(runtimeDir, 'server.log.err');
  const out = fs.openSync(outPath, 'a');
  const err = fs.openSync(errPath, 'a');
  const node = resolveNode(config.nodePath);
  const env = { ...process.env };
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
  return { pid: child.pid, exe: node.exe, electron: node.electron };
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
