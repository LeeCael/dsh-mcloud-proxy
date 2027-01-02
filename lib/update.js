/**
 * 检查更新：读 GitHub 仓库 main 分支的 package.json version 与本地版本做
 * semver 比较。触发方式有三种：用户点击（设置页按钮 / 工具）、插件启动后
 * 的自动检测（默认开，24 小时节流，设置页可关；发现新版右下角弹窗）。
 * 仓库没有 release/tag，以 main 的 version 为准；最近提交（标题+日期，作为
 * 「更新了什么」）与最新提交哈希从 GitHub 的 commits Atom feed 尽力获取
 * （不吃 api.github.com 未认证 60 次/小时的限流；feed 失败再退回 API 拿哈希，
 * 都失败也不影响版本结论），哈希用于钉版安装目标。
 * 检查本身绝不下载或执行代码；自动安装是另一个独立开关（默认关），
 * 开启后由宿主 pluginManager.updateBundle 完成，见 index.js。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const UPDATE_REPO = 'LeeCael/dsh-mcloud-proxy';
export const UPDATE_PACKAGE_URL = 'https://raw.githubusercontent.com/' + UPDATE_REPO + '/main/package.json';
export const UPDATE_COMMIT_URL = 'https://api.github.com/repos/' + UPDATE_REPO + '/commits/main';
export const UPDATE_COMMITS_FEED_URL = 'https://github.com/' + UPDATE_REPO + '/commits/main.atom';
export const CHANGELOG_LIMIT = 5;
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

async function fetchText(fetchImpl, url, timeoutMs, accept = 'application/json') {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const r = await fetchImpl(url, {
      headers: { 'user-agent': 'dsh-mcloud-proxy update-check', accept },
      redirect: 'follow',
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    const text = await r.text();
    return { ok: !!r.ok, status: r.status, text };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function decodeXmlEntities(s) {
  return String(s || '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&');
}

/**
 * 解析 GitHub commits Atom feed：每条 entry 取提交哈希、标题（message 首行）
 * 与日期（YYYY-MM-DD）。解析不出返回空数组，绝不抛错。
 */
const NON_FUNCTIONAL_PREFIX = /^(docs|chore|style|ci|test|build|refactor)(\([^)]*\))?!?:/i;
const DOC_LIKE_TITLE = /readme|文档|致谢|注释|错别字|typo/i;

/**
 * 这条提交算不算「功能更新」：feat/fix/perf 等和无前缀的功能性标题保留；
 * docs/chore/style/ci/test/build/refactor 前缀、以及明显是文档类的标题
 * （改 README、致谢、注释之类）不进更新日志，用户只关心功能变化。
 */
export function isFunctionalChange(title) {
  const t = String(title || '').trim();
  if (!t) return false;
  if (NON_FUNCTIONAL_PREFIX.test(t)) return false;
  if (/^(feat|fix|perf|revert|security)(\([^)]*\))?!?:/i.test(t)) return true;
  if (DOC_LIKE_TITLE.test(t)) return false;
  return true;
}

/** 更新日志只留功能更新，最多 CHANGELOG_LIMIT 条。 */
export function filterChangelog(entries, limit = CHANGELOG_LIMIT) {
  return (Array.isArray(entries) ? entries : []).filter((c) => c && isFunctionalChange(c.title)).slice(0, limit);
}

export function parseCommitsFeed(xml, limit = CHANGELOG_LIMIT) {
  const out = [];
  const entries = String(xml || '').split(/<entry>/).slice(1);
  for (const entry of entries) {
    if (out.length >= limit) break;
    const sha = /Grit::Commit\/([0-9a-f]{40})/i.exec(entry);
    const title = /<title>([\s\S]*?)<\/title>/.exec(entry);
    const updated = /<updated>([^<]+)<\/updated>/.exec(entry);
    const text = decodeXmlEntities(title ? title[1] : '').split('\n').map((s) => s.trim()).filter(Boolean)[0] || '';
    if (!text) continue;
    out.push({
      sha: sha ? sha[1] : '',
      title: text,
      date: updated ? String(updated[1]).slice(0, 10) : '',
    });
  }
  return out;
}

/**
 * 执行一次更新检查。fetchImpl 可注入（单测 mock）；默认全局 fetch，
 * 旧宿主 Node 无全局 fetch 时结构化报失败而不是抛错。
 * 返回 { ok, current, latest, updateAvailable, upToDate, commit, installTarget,
 *        changelog: [{ sha, title, date }], repoUrl, message, error? }
 * changelog 是 main 最近几条功能更新（已过滤 docs/chore 等小提交），拿不到时为空数组，不影响结论。
 */
export async function checkForUpdate({ fetchImpl, currentVersion, timeoutMs = 10000 } = {}) {
  const current = String(currentVersion || localPluginVersion() || '');
  const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  const base = { current, latest: '', updateAvailable: false, upToDate: false, commit: '', installTarget: '', changelog: [], repoUrl: UPDATE_REPO_URL };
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
  // 最近提交（更新日志）+ 最新哈希尽力而为：先走 Atom feed（不限流），
  // feed 拿不到再退回 GitHub API 只拿哈希；都失败就给不带哈希的目标。
  let commit = '';
  let changelog = [];
  try {
    // accept 必须是 atom：带 application/json 时 GitHub 会返回网页 JSON 而非 feed。
    // feed 默认给最近 20 条：多取一些，过滤掉 docs/chore 等非功能提交后
    // 仍能凑够 CHANGELOG_LIMIT 条功能更新。
    const r = await fetchText(doFetch, UPDATE_COMMITS_FEED_URL, timeoutMs, 'application/atom+xml');
    if (r.ok) {
      const entries = parseCommitsFeed(r.text, 20);
      // 钉版哈希用最新提交本身（哪怕它只是 docs），日志则只留功能更新。
      if (entries.length && entries[0].sha) commit = entries[0].sha;
      changelog = filterChangelog(entries);
    }
  } catch { /* 更新日志只是锦上添花 */ }
  if (!commit) {
    try {
      const r = await fetchText(doFetch, UPDATE_COMMIT_URL, timeoutMs);
      if (r.ok) {
        const j = JSON.parse(r.text);
        if (j && /^[0-9a-f]{40}$/i.test(String(j.sha || ''))) commit = String(j.sha);
      }
    } catch { /* 哈希只是锦上添花 */ }
  }
  const installTarget = 'github:' + UPDATE_REPO + (commit ? '#' + commit : '');
  const cmp = compareSemver(current, latest);
  if (cmp === null) {
    return { ...base, ok: false, latest, commit, installTarget, changelog, error: '本地版本号不可识别：' + (current || '(空)'), message: '检查更新失败：本地版本号不可识别（' + (current || '空') + '），远端最新为 ' + latest + '。' };
  }
  if (cmp < 0) {
    return {
      ...base, ok: true, latest, commit, installTarget, changelog, updateAvailable: true,
      message: '有新版本 ' + latest + '（当前 ' + current + '）。更新方式：在 DSH 插件页重新安装，或让智能体执行 plugin_manager install_bundle target=' + installTarget + '；仓库：' + UPDATE_REPO_URL,
    };
  }
  return {
    ...base, ok: true, latest, commit, installTarget, changelog, upToDate: true,
    message: cmp === 0
      ? '已是最新版本 ' + current + '。'
      : '当前版本 ' + current + ' 高于仓库 main 的 ' + latest + '（本地开发版），无需更新。',
  };
}

/** 启动自动检测的节流间隔：距上次自动检查不足 24 小时不重复联网。 */
export const AUTO_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * 现在该不该跑一次启动自动检测。开关关了不查；节流期内不查；
 * 从没查过（lastAutoCheckAt 为 0/缺失）或时钟回拨（last 在未来）时查。
 */
export function shouldAutoCheck({ enabled, lastAutoCheckAt, now = Date.now(), intervalMs = AUTO_CHECK_INTERVAL_MS } = {}) {
  if (!enabled) return false;
  const last = Number(lastAutoCheckAt) || 0;
  if (!last) return true;
  if (last > now) return true;
  return now - last >= intervalMs;
}

/**
 * 这次检查结果要不要弹窗提示：只有「有新版」且这个版本还没提示过才弹。
 * 用户点关闭后把该版本记为已提示，同一版本不再弹；更新的版本会再弹。
 * 检查失败/已是最新永远不弹，不骚扰。
 */
export function shouldNotifyUpdate(result, notifiedVersion) {
  if (!result || !result.ok || !result.updateAvailable || !result.latest) return false;
  return String(notifiedVersion || '') !== String(result.latest);
}

/** 从检查结果里抽出可持久化的待提示更新（不含 message 等易变文案）。 */
export function pendingUpdateFrom(result, checkedAt = Date.now()) {
  if (!result || !result.ok || !result.updateAvailable || !result.latest) return null;
  return {
    current: String(result.current || ''),
    latest: String(result.latest),
    commit: String(result.commit || ''),
    installTarget: String(result.installTarget || ''),
    changelog: Array.isArray(result.changelog) ? result.changelog.slice(0, CHANGELOG_LIMIT) : [],
    repoUrl: String(result.repoUrl || UPDATE_REPO_URL),
    checkedAt,
  };
}
