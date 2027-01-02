// Unit tests for lib/update.js with a mocked fetch (no real network).
import assert from 'node:assert/strict';
import { parseSemver, compareSemver, checkForUpdate, localPluginVersion, parseCommitsFeed, isFunctionalChange, filterChangelog, shouldAutoCheck, shouldNotifyUpdate, pendingUpdateFrom, AUTO_CHECK_INTERVAL_MS } from '../lib/update.js';

// semver parsing / comparison
assert.equal(parseSemver('1.2.0').minor, 2);
assert.equal(parseSemver('v1.2.3-rc.1').pre.join('.'), 'rc.1');
assert.equal(parseSemver('not-a-version'), null);
assert.equal(parseSemver('1.2'), null);
assert.equal(compareSemver('1.1.0', '1.2.0'), -1);
assert.equal(compareSemver('1.2.0', '1.2.0'), 0);
assert.equal(compareSemver('2.0.0', '1.9.9'), 1);
assert.equal(compareSemver('1.2.0-rc.1', '1.2.0'), -1);
assert.equal(compareSemver('1.2.0-rc.2', '1.2.0-rc.10'), -1);
assert.equal(compareSemver('1.2.0-alpha', '1.2.0-alpha.1'), -1);
assert.equal(compareSemver('1.2.0-alpha.1', '1.2.0-alpha.beta'), -1);
assert.equal(compareSemver('bad', '1.0.0'), null);

const SHA = 'a'.repeat(40);
const SHA2 = 'b'.repeat(40);
function atomFeed(entries) {
  return '<?xml version="1.0" encoding="UTF-8"?><feed><title>Recent Commits</title>' + entries.map((e) =>
    '<entry><id>tag:github.com,2008:Grit::Commit/' + e.sha + '</id>' +
    '<title>\n        ' + e.title + '\n    </title>' +
    '<updated>' + e.date + 'T03:34:05Z</updated></entry>').join('') + '</feed>';
}
const FEED = atomFeed([
  { sha: SHA, title: 'fix: 上下文窗口加下限，跑长任务不再被打断', date: '2027-01-02' },
  { sha: SHA2, title: 'feat: 检查更新显示更新日志\n\n详细说明第二行不应出现', date: '2027-01-01' },
]);
function mockFetch({ version = '1.2.0', sha = SHA, pkgStatus = 200, commitStatus = 200, feedStatus = 200, feed = FEED, throwOn = '' } = {}) {
  return async (url) => {
    if (throwOn && String(url).includes(throwOn)) throw new Error('network down');
    if (String(url).includes('raw.githubusercontent.com')) {
      return { ok: pkgStatus === 200, status: pkgStatus, text: async () => JSON.stringify({ name: 'dsh-mcloud-proxy', version }) };
    }
    if (String(url).includes('commits/main.atom')) {
      return { ok: feedStatus === 200, status: feedStatus, text: async () => feed };
    }
    if (String(url).includes('api.github.com')) {
      return { ok: commitStatus === 200, status: commitStatus, text: async () => JSON.stringify({ sha }) };
    }
    throw new Error('unexpected url ' + url);
  };
}

// 有新版本：结论 + 钉哈希的安装目标
{
  const r = await checkForUpdate({ fetchImpl: mockFetch({ version: '1.3.0' }), currentVersion: '1.2.0' });
  assert.equal(r.ok, true);
  assert.equal(r.updateAvailable, true);
  assert.equal(r.latest, '1.3.0');
  assert.equal(r.commit, SHA);
  assert.equal(r.installTarget, 'github:LeeCael/dsh-mcloud-proxy#' + SHA);
  assert.match(r.message, /有新版本 1\.3\.0/);
  assert.match(r.message, /install_bundle target=github:LeeCael\/dsh-mcloud-proxy#/);
  // 更新日志：最近提交标题+日期，多行 message 只取首行
  assert.equal(r.changelog.length, 2);
  assert.deepEqual(r.changelog[0], { sha: SHA, title: 'fix: 上下文窗口加下限，跑长任务不再被打断', date: '2027-01-02' });
  assert.equal(r.changelog[1].title, 'feat: 检查更新显示更新日志');
}
// 已是最新
{
  const r = await checkForUpdate({ fetchImpl: mockFetch({ version: '1.2.0' }), currentVersion: '1.2.0' });
  assert.equal(r.ok, true);
  assert.equal(r.upToDate, true);
  assert.equal(r.updateAvailable, false);
  assert.match(r.message, /已是最新/);
  assert.equal(r.changelog.length, 2, '无新版时也带最近更新');
}
// 本地高于远端（开发版）
{
  const r = await checkForUpdate({ fetchImpl: mockFetch({ version: '1.1.0' }), currentVersion: '1.2.0' });
  assert.equal(r.ok, true);
  assert.equal(r.upToDate, true);
  assert.match(r.message, /高于仓库/);
}
// feed 与 API 都拿不到哈希时仍给出不带哈希的目标，更新日志为空不影响结论
{
  const r = await checkForUpdate({ fetchImpl: mockFetch({ version: '9.9.9', feedStatus: 403, commitStatus: 403 }), currentVersion: '1.2.0' });
  assert.equal(r.updateAvailable, true);
  assert.equal(r.commit, '');
  assert.equal(r.installTarget, 'github:LeeCael/dsh-mcloud-proxy');
  assert.deepEqual(r.changelog, []);
}
// feed 失败但 API 可用：退回 API 拿哈希钉版，更新日志为空
{
  const r = await checkForUpdate({ fetchImpl: mockFetch({ version: '9.9.9', feedStatus: 500 }), currentVersion: '1.2.0' });
  assert.equal(r.commit, SHA);
  assert.deepEqual(r.changelog, []);
}
// feed 网络异常：优雅降级
{
  const r = await checkForUpdate({ fetchImpl: mockFetch({ version: '1.2.0', throwOn: 'commits/main.atom', commitStatus: 403 }), currentVersion: '1.2.0' });
  assert.equal(r.ok, true);
  assert.equal(r.upToDate, true);
  assert.deepEqual(r.changelog, []);
}
// parseCommitsFeed：实体解码、条数上限、垃圾输入
{
  const many = atomFeed(Array.from({ length: 8 }, (_, i) => ({ sha: String(i).repeat(40).slice(0, 40).padStart(40, '0'), title: 't' + i + ' &amp; &lt;x&gt;', date: '2027-01-0' + (i + 1) })));
  const parsed = parseCommitsFeed(many);
  assert.equal(parsed.length, 5);
  assert.equal(parsed[0].title, 't0 & <x>');
  assert.deepEqual(parseCommitsFeed('not xml'), []);
  assert.deepEqual(parseCommitsFeed(''), []);
}
// 更新日志只留功能更新：docs/chore/style/ci 等小提交和文档类标题被过滤，
// feat/fix/perf 与无前缀功能标题保留；钉版哈希仍用最新提交本身。
{
  assert.equal(isFunctionalChange('docs: README 改成简单易懂版'), false);
  assert.equal(isFunctionalChange('docs: 致谢如实说明'), false);
  assert.equal(isFunctionalChange('chore: 清理临时文件'), false);
  assert.equal(isFunctionalChange('style: 格式化'), false);
  assert.equal(isFunctionalChange('ci: 调整 workflow'), false);
  assert.equal(isFunctionalChange('更新 README'), false);
  assert.equal(isFunctionalChange('feat: 检查更新显示更新日志'), true);
  assert.equal(isFunctionalChange('fix: 上下文窗口按模型填'), true);
  assert.equal(isFunctionalChange('perf: 同步更快'), true);
  assert.equal(isFunctionalChange('上下文窗口按模型分别填，设置页可选择'), true, '无前缀功能标题保留');
  assert.equal(filterChangelog([{ title: 'docs: x' }, { title: 'fix: y' }]).length, 1);
  const mixed = atomFeed([
    { sha: SHA2, title: 'docs: 致谢如实说明内置运行时', date: '2027-01-02' },
    { sha: SHA, title: 'fix: 上下文窗口按模型填', date: '2027-01-02' },
    { sha: 'c'.repeat(40), title: 'docs: README 改成简单易懂版', date: '2027-01-02' },
    { sha: 'd'.repeat(40), title: 'feat: 检查更新显示更新日志', date: '2027-01-01' },
  ]);
  const r = await checkForUpdate({ fetchImpl: mockFetch({ version: '1.2.0', feed: mixed }), currentVersion: '1.2.0' });
  assert.equal(r.commit, SHA2, '钉版哈希是最新提交本身，哪怕它是 docs');
  assert.deepEqual(r.changelog.map((c) => c.title), ['fix: 上下文窗口按模型填', 'feat: 检查更新显示更新日志'], '日志只剩功能更新');
}
// 远端 HTTP 失败 / 网络失败 / 版本不可识别：结构化失败，不抛错
{
  const r = await checkForUpdate({ fetchImpl: mockFetch({ pkgStatus: 404 }), currentVersion: '1.2.0' });
  assert.equal(r.ok, false);
  assert.match(r.message, /检查更新失败.*HTTP 404/);
}
{
  const r = await checkForUpdate({ fetchImpl: mockFetch({ throwOn: 'raw.githubusercontent.com' }), currentVersion: '1.2.0' });
  assert.equal(r.ok, false);
  assert.match(r.message, /network down/);
}
{
  const r = await checkForUpdate({ fetchImpl: mockFetch({ version: 'oops' }), currentVersion: '1.2.0' });
  assert.equal(r.ok, false);
  assert.match(r.message, /没有可识别的 version/);
}
// 本地版本能从 package.json 读到且是合法 semver
assert.ok(parseSemver(localPluginVersion()), 'localPluginVersion should parse: ' + localPluginVersion());

// 启动自动检测节流：开关关不查；24h 内不重复；没查过/到期/时钟回拨查
{
  const now = 1799000000000;
  assert.equal(shouldAutoCheck({ enabled: false, lastAutoCheckAt: 0, now }), false, '开关关时不自动查');
  assert.equal(shouldAutoCheck({ enabled: true, lastAutoCheckAt: 0, now }), true, '从没查过要查');
  assert.equal(shouldAutoCheck({ enabled: true, lastAutoCheckAt: now - 3600000, now }), false, '1 小时前查过，节流内不查');
  assert.equal(shouldAutoCheck({ enabled: true, lastAutoCheckAt: now - AUTO_CHECK_INTERVAL_MS, now }), true, '满 24 小时再查');
  assert.equal(shouldAutoCheck({ enabled: true, lastAutoCheckAt: now + 3600000, now }), true, '时钟回拨时查');
}
// 弹窗提示：有新版且没提示过才弹；关闭后同版本不弹；更新版本再弹；失败/最新不弹
{
  const avail = { ok: true, updateAvailable: true, latest: '1.3.0', current: '1.2.0', commit: SHA, installTarget: 'github:LeeCael/dsh-mcloud-proxy#' + SHA, changelog: [{ sha: SHA, title: 'feat: x', date: '2027-01-02' }] };
  assert.equal(shouldNotifyUpdate(avail, ''), true);
  assert.equal(shouldNotifyUpdate(avail, '1.3.0'), false, '已提示/已关闭的版本不再弹');
  assert.equal(shouldNotifyUpdate({ ...avail, latest: '1.4.0' }, '1.3.0'), true, '更新的版本再弹');
  assert.equal(shouldNotifyUpdate({ ok: true, updateAvailable: false, latest: '1.2.0' }, ''), false, '已是最新不弹');
  assert.equal(shouldNotifyUpdate({ ok: false, updateAvailable: false }, ''), false, '检查失败不弹');
  const pending = pendingUpdateFrom(avail, 123);
  assert.equal(pending.latest, '1.3.0');
  assert.equal(pending.checkedAt, 123);
  assert.equal(pending.changelog.length, 1);
  assert.equal(pendingUpdateFrom({ ok: true, updateAvailable: false, latest: '1.2.0' }), null);
}

console.log('update.test OK');
