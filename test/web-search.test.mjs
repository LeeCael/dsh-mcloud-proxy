// Web search (runtime WEB_SEARCH / upstream enableForceNetworkSearch):
//  1) plugin-side env injection: default ON — including upgrades from older
//     versions (no persisted choice, no config value = on); an explicit
//     Settings off injects nothing; an explicit WEB_SEARCH env var wins
//     both directions;
//  2) end-to-end capture: real runtime + mock upstream — WEB_SEARCH=1 sends
//     enableForceNetworkSearch:true and the ability question is answered
//     truthfully （能联网）; WEB_SEARCH unset sends no such field and the
//     ability answer keeps the old 不提供联网 line.
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { proxyEnv, webSearchView, webSearchEnvExplicit, webSearchEnvOn } from '../lib/proxy.js';
import {
  mergeSources, sourcesFromText, formatSearchText, searchPresentationMeta,
  presentSearchCall, presentSearchResult, webSearchOutput,
} from '../lib/web-search.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// ---- 1) env injection / default-on semantics ----
{
  // Default: no env, no config (fresh install AND old-version upgrade with
  // no web-search.json) -> injected on.
  assert.equal(proxyEnv({}, { PATH: '/usr/bin' }).WEB_SEARCH, '1', 'default injects WEB_SEARCH=1');
  assert.equal(proxyEnv({ webSearch: true }, {}).WEB_SEARCH, '1');
  // Settings toggle off -> nothing injected (runtime default off applies),
  // and a blank env var counts as unset and is dropped.
  const off = proxyEnv({ webSearch: false }, { PATH: '/usr/bin' });
  assert.ok(!('WEB_SEARCH' in off), 'toggle off injects nothing');
  assert.ok(!('WEB_SEARCH' in proxyEnv({ webSearch: false }, { WEB_SEARCH: '  ' })));
  // Explicit env wins both directions.
  assert.equal(proxyEnv({}, { WEB_SEARCH: '0' }).WEB_SEARCH, '0', 'explicit 0 not overridden by default-on');
  assert.equal(proxyEnv({ webSearch: true }, { WEB_SEARCH: '0' }).WEB_SEARCH, '0');
  assert.equal(proxyEnv({ webSearch: false }, { WEB_SEARCH: '1' }).WEB_SEARCH, '1', 'explicit 1 not overridden by toggle-off');
  // View reporting.
  assert.deepEqual(webSearchView({}, {}), { enabled: true, envOverride: null, effectiveOnLaunch: true });
  assert.deepEqual(webSearchView({ webSearch: false }, {}), { enabled: false, envOverride: null, effectiveOnLaunch: false });
  assert.deepEqual(webSearchView({}, { WEB_SEARCH: '0' }), { enabled: true, envOverride: false, effectiveOnLaunch: false });
  assert.deepEqual(webSearchView({ webSearch: false }, { WEB_SEARCH: 'on' }), { enabled: false, envOverride: true, effectiveOnLaunch: true });
  // Helpers agree with the runtime's parsing.
  for (const v of ['1', 'true', 'on', 'yes', 'ON']) assert.equal(webSearchEnvOn(v), true, v);
  for (const v of ['0', 'false', 'off', '', undefined, null]) assert.equal(webSearchEnvOn(v), false, String(v));
  assert.equal(webSearchEnvExplicit({ WEB_SEARCH: '0' }), true);
  assert.equal(webSearchEnvExplicit({ WEB_SEARCH: '' }), false);
  assert.equal(webSearchEnvExplicit({}), false);
}

// ---- 1b) structured sources + native presentation contract ----
{
  const text = '热点如下。\n\n来源：\n- [央视新闻](https://news.cctv.com/2027/01/02/a.shtml)\n- [新浪财经](https://finance.sina.com.cn/b)\n裸链接 https://example.com/c。';
  const fromText = sourcesFromText(text);
  assert.deepEqual(fromText.map((s) => s.url), [
    'https://news.cctv.com/2027/01/02/a.shtml',
    'https://finance.sina.com.cn/b',
    'https://example.com/c',
  ]);
  assert.equal(fromText[0].title, '央视新闻');
  // Structured (SSE-harvested) sources win on duplicate URLs.
  const merged = mergeSources(
    [{ url: 'https://news.cctv.com/2027/01/02/a.shtml', title: '结构化标题', snippet: '摘要' }, { url: 'javascript:alert(1)' }],
    text,
  );
  assert.equal(merged.length, 3);
  assert.equal(merged[0].title, '结构化标题');
  assert.equal(merged[0].snippet, '摘要');
  // Render text mirrors dsh-tool-web: answer + Sources list + cite line.
  const rendered = formatSearchText({ content: '答案', sources: merged, truncated: false });
  assert.ok(rendered.includes('Sources:\n- [结构化标题](https://news.cctv.com/2027/01/02/a.shtml) — 摘要'));
  assert.ok(rendered.includes('Cite the relevant URLs'));
  // presentationMeta + presentResult produce the native web card view.
  const value = { content: '答案', sources: merged, truncated: false };
  const meta = searchPresentationMeta(value);
  assert.equal(meta.sources.length, 3);
  assert.equal(meta.answer, '答案');
  assert.deepEqual(webSearchOutput.presentationMeta({}, value), meta);
  assert.deepEqual(presentSearchCall({ query: '今日热点' }),
    { card: 'generic', title: '今日热点', kind: 'search', rawInput: '今日热点' });
  const view = presentSearchResult({ query: '今日热点' }, { isError: false, meta });
  assert.equal(view.card, 'web');
  assert.equal(view.kind, 'search');
  assert.equal(view.title, '今日热点');
  assert.equal(view.sources.length, 3);
  assert.equal(view.sources[0].url, 'https://news.cctv.com/2027/01/02/a.shtml');
  // Raw registration needs plain JSON Schema: required must be string
  // arrays (DSL-style required:true is rejected by the host validator).
  assert.deepEqual(webSearchOutput.schema.required, ['sources', 'truncated']);
  assert.deepEqual(webSearchOutput.schema.properties.sources.items.required, ['url']);
  assert.equal(presentSearchResult({ query: 'x' }, { isError: true, meta }), undefined);
  assert.equal(presentSearchResult({ query: 'x' }, { isError: false, meta: { sources: 'no' } }), undefined);
}

// ---- 2) mock-upstream capture: payload field + ability answer, both states ----
const captured = [];
const upstream = http.createServer((req, res) => {
  let b = '';
  req.on('data', (c) => { b += c; });
  req.on('end', () => {
    let parsed = null;
    try { parsed = JSON.parse(b); captured.push({ url: req.url, body: parsed }); } catch { /* ignore */ }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (parsed && parsed.dialogueInput && parsed.dialogueInput.enableForceNetworkSearch) {
      // Search turn: answer text with a markdown source link plus a
      // structured reference field in the SSE frame.
      res.end('data: ' + JSON.stringify({
        code: '0',
        data: {
          content: '热点答案。\n\n来源：\n- [央视新闻](https://news.cctv.com/a)',
          sessionId: 's1',
          references: [{ title: '新浪财经', url: 'https://finance.sina.com.cn/b', snippet: '财经摘要' }],
        },
      }) + '\n\n');
    } else {
      res.end('data: {"code":"0","data":{"content":"ok","sessionId":"s1"}}\n\n');
    }
  });
});
await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
const upstreamPort = upstream.address().port;

async function askOnce(env, question) {
  captured.length = 0;
  const port = 21000 + Math.floor(Math.random() * 2000);
  const childEnv = {
    ...process.env, PORT: String(port),
    MCLOUD_AI_BASE: `http://127.0.0.1:${upstreamPort}`,
    MCLOUD_ACCOUNT: '13800000000', MCLOUD_REAL_TOKEN: 'faketoken', MCLOUD_USER_ID: '1',
    SESSION_ARCHIVE: '0', SESSION_BIND: '0', ...env,
  };
  if (!('WEB_SEARCH' in env)) delete childEnv.WEB_SEARCH;
  const child = spawn(process.execPath, ['runtime/server.mjs'], {
    cwd: ROOT, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    for (let i = 0; i < 60; i++) {
      try { const r = await fetch(`http://127.0.0.1:${port}/health`); if (r.ok) break; } catch { /* not up yet */ }
      await new Promise((r) => setTimeout(r, 200));
    }
    const r = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'deepseek-v4.1-flash', stream: false,
        messages: [{ role: 'user', content: question }],
      }),
    });
    const j = await r.json().catch(() => null);
    await new Promise((r2) => setTimeout(r2, 250));
    const chat = captured.filter((c) => c.url.includes('/chat/v2/add'));
    assert.equal(chat.length, 1, 'exactly one upstream chat call');
    // On-demand endpoint: only this call may force an upstream search.
    captured.length = 0;
    const sr = await fetch(`http://127.0.0.1:${port}/v1/web-search`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '今日热点' }),
    });
    const sj = await sr.json().catch(() => null);
    await new Promise((r2) => setTimeout(r2, 250));
    const schat = captured.filter((c) => c.url.includes('/chat/v2/add'));
    return {
      dialogueInput: chat[0].body.dialogueInput || {},
      content: (j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '',
      searchStatus: sr.status,
      searchInput: (schat[0] && schat[0].body.dialogueInput) || {},
      searchResult: (sj && sj.result) || '',
      searchSources: (sj && sj.sources) || null,
      searchContent: (sj && sj.content) || '',
    };
  } finally {
    child.kill('SIGKILL');
  }
}

{
  // ON (on-demand): ordinary chat never forces search; only the
  // web-search endpoint sends enableForceNetworkSearch.
  const { dialogueInput, content, searchStatus, searchInput, searchResult, searchSources, searchContent } = await askOnce({ WEB_SEARCH: '1' }, '你能联网搜索吗？');
  assert.ok(!('enableForceNetworkSearch' in dialogueInput), 'on: ordinary chat does not force search');
  assert.equal(searchStatus, 200, 'on: web-search endpoint ok');
  assert.equal(searchInput.enableForceNetworkSearch, true, 'on: endpoint forces upstream search');
  assert.ok(searchResult.length > 0, 'on: endpoint returns result text');
  assert.equal(searchContent, searchResult, 'on: endpoint returns content alias');
  // Structured sources: SSE reference field first, markdown link from text.
  assert.deepEqual((searchSources || []).map((s) => s.url),
    ['https://finance.sina.com.cn/b', 'https://news.cctv.com/a'], 'on: endpoint returns structured sources');
  assert.equal(searchSources[0].title, '新浪财经');
  assert.equal(searchSources[1].title, '央视新闻');
  assert.ok(content.includes('web_search'), 'on: ability answer mentions on-demand tool, got: ' + content);
  assert.ok(!content.includes('不提供联网') && !content.includes('不提供搜索'), 'on: no old denial line');
}
{
  // OFF (env unset = runtime standalone default): field absent, old line.
  const { dialogueInput, content, searchStatus } = await askOnce({}, '你能联网搜索吗？');
  assert.ok(!('enableForceNetworkSearch' in dialogueInput), 'off: field not sent at all');
  assert.equal(searchStatus, 403, 'off: web-search endpoint disabled');
  assert.ok(content.includes('不提供'), 'off: ability answer keeps old denial, got: ' + content);
}
{
  // Explicit 0 behaves like off.
  const { dialogueInput } = await askOnce({ WEB_SEARCH: '0' }, '今天广州天气怎么样？');
  assert.ok(!('enableForceNetworkSearch' in dialogueInput), 'explicit 0: field not sent');
}

upstream.close();
console.log('web-search.test OK');
