// Unit tests for lib/update.js with a mocked fetch (no real network).
import assert from 'node:assert/strict';
import { parseSemver, compareSemver, checkForUpdate, localPluginVersion } from '../lib/update.js';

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
function mockFetch({ version = '1.2.0', sha = SHA, pkgStatus = 200, commitStatus = 200, throwOn = '' } = {}) {
  return async (url) => {
    if (throwOn && String(url).includes(throwOn)) throw new Error('network down');
    if (String(url).includes('raw.githubusercontent.com')) {
      return { ok: pkgStatus === 200, status: pkgStatus, text: async () => JSON.stringify({ name: 'dsh-mcloud-proxy', version }) };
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
}
// 已是最新
{
  const r = await checkForUpdate({ fetchImpl: mockFetch({ version: '1.2.0' }), currentVersion: '1.2.0' });
  assert.equal(r.ok, true);
  assert.equal(r.upToDate, true);
  assert.equal(r.updateAvailable, false);
  assert.match(r.message, /已是最新/);
}
// 本地高于远端（开发版）
{
  const r = await checkForUpdate({ fetchImpl: mockFetch({ version: '1.1.0' }), currentVersion: '1.2.0' });
  assert.equal(r.ok, true);
  assert.equal(r.upToDate, true);
  assert.match(r.message, /高于仓库/);
}
// 拿不到提交哈希时仍给出不带哈希的目标
{
  const r = await checkForUpdate({ fetchImpl: mockFetch({ version: '9.9.9', commitStatus: 403 }), currentVersion: '1.2.0' });
  assert.equal(r.updateAvailable, true);
  assert.equal(r.commit, '');
  assert.equal(r.installTarget, 'github:LeeCael/dsh-mcloud-proxy');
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

console.log('update.test OK');
