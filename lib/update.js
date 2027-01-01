/**
 * 检查更新：只在用户点击（设置页按钮 / mcloud_proxy_check_update 工具）时联网，
 * 读 GitHub 仓库 main 分支的 package.json version 与本地版本做 semver 比较。
 * 仓库没有 release/tag，以 main 的 version 为准；最新提交哈希经 GitHub API
 * 尽力获取（无鉴权、失败不影响结论），用于钉版安装目标。
 * 绝不自动下载或执行任何代码，只返回结论与可复制的更新方式。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const UPDATE_REPO = 'LeeCael/dsh-mcloud-proxy';
export const UPDATE_PACKAGE_URL = 'https://raw.githubusercontent.com/' + UPDATE_REPO + '/main/package.json';
export const UPDATE_COMMIT_URL = 'https://api.github.com/repos/' + UPDATE_REPO + '/commits/main';
export const UPDATE_REPO_URL = 'https://github.com/' + UPDATE_REPO;

/** 本地插件版本：读包根 package.json（与 index.js 同目录的上一级）。读不到返回 ''。 */
export function localPluginVersion() {
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const pkg = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8'));
    return String(pkg.version || '');
  } catch { return ''; }
}

/** 解析 semver（含 prerelease/build）。非法返回 null。 */
export function parseSemver(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(v || '').trim());
  if (!m) return null;
  return {
    major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]),
    pre: m[4] ? m[4].split('.') : [],
  };
}

/** semver 比较：a<b 返回 -1，相等 0，a>b 返回 1；任一非法返回 null。 */
export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;
  for (const k of ['major', 'minor', 'patch']) {
    if (pa[k] !== pb[k]) return pa[k] < pb[k] ? -1 : 1;
  }
  // 无 prerelease 的正式版高于同号 prerelease。
  if (!pa.pre.length && !pb.pre.length) return 0;
  if (!pa.pre.length) return 1;
  if (!pb.pre.length) return -1;
  const n = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < n; i++) {
    const x = pa.pre[i];
    const y = pb.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) {
      if (Number(x) !== Number(y)) return Number(x) < Number(y) ? -1 : 1;
    } else if (xn !== yn) {
      return xn ? -1 : 1; // 数字标识低于字母标识
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

async function fetchText(fetchImpl, url, timeoutMs) {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const r = await fetchImpl(url, {
      headers: { 'user-agent': 'dsh-mcloud-proxy update-check', accept: 'application/json' },
      redirect: 'follow',
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    const text = await r.text();
    return { ok: !!r.ok, status: r.status, text };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 执行一次更新检查。fetchImpl 可注入（单测 mock）；默认全局 fetch，
 * 旧宿主 Node 无全局 fetch 时结构化报失败而不是抛错。
 * 返回 { ok, current, latest, updateAvailable, upToDate, commit, installTarget, repoUrl, message, error? }
 */
export async function checkForUpdate({ fetchImpl, currentVersion, timeoutMs = 10000 } = {}) {
  const current = String(currentVersion || localPluginVersion() || '');
  const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  const base = { current, latest: '', updateAvailable: false, upToDate: false, commit: '', installTarget: '', repoUrl: UPDATE_REPO_URL };
  if (!doFetch) return { ...base, ok: false, error: '当前宿主 Node 没有全局 fetch，无法联网检查', message: '检查更新失败：当前宿主 Node 没有全局 fetch，无法联网检查。' };
  let latest = '';
  try {
    const r = await fetchText(doFetch, UPDATE_PACKAGE_URL, timeoutMs);
    if (!r.ok) throw new Error('GitHub 返回 HTTP ' + r.status);
    const pkg = JSON.parse(r.text);
    latest = String((pkg && pkg.version) || '');
    if (!parseSemver(latest)) throw new Error('远端 package.json 里没有可识别的 version');
  } catch (e) {
    const reason = e && e.name === 'AbortError' ? '请求超时' : (e && e.message ? e.message : String(e));
    return { ...base, ok: false, error: reason, message: '检查更新失败：' + reason + '。可手动查看 ' + UPDATE_REPO_URL };
  }
  // 最新提交哈希尽力而为：拿到就钉版，拿不到就给不带哈希的目标。
  let commit = '';
  try {
    const r = await fetchText(doFetch, UPDATE_COMMIT_URL, timeoutMs);
    if (r.ok) {
      const j = JSON.parse(r.text);
      if (j && /^[0-9a-f]{40}$/i.test(String(j.sha || ''))) commit = String(j.sha);
    }
  } catch { /* 哈希只是锦上添花 */ }
  const installTarget = 'github:' + UPDATE_REPO + (commit ? '#' + commit : '');
  const cmp = compareSemver(current, latest);
  if (cmp === null) {
    return { ...base, ok: false, latest, commit, installTarget, error: '本地版本号不可识别：' + (current || '(空)'), message: '检查更新失败：本地版本号不可识别（' + (current || '空') + '），远端最新为 ' + latest + '。' };
  }
  if (cmp < 0) {
    return {
      ...base, ok: true, latest, commit, installTarget, updateAvailable: true,
      message: '有新版本 ' + latest + '（当前 ' + current + '）。更新方式：在 DSH 插件页重新安装，或让智能体执行 plugin_manager install_bundle target=' + installTarget + '；仓库：' + UPDATE_REPO_URL,
    };
  }
  return {
    ...base, ok: true, latest, commit, installTarget, upToDate: true,
    message: cmp === 0
      ? '已是最新版本 ' + current + '。'
      : '当前版本 ' + current + ' 高于仓库 main 的 ' + latest + '（本地开发版），无需更新。',
  };
}
