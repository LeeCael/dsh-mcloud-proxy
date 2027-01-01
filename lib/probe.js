import net from 'node:net';
import { httpJson, sleep } from './proxy.js';

/**
 * Raw HTTP POST that returns the response object immediately (for SSE streaming).
 * Uses node:http directly so we can read res.on('data') incrementally.
 */
import http from 'node:http';

export function openSse(url, headers, body, timeoutMs = 180000) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const payload = Buffer.from(JSON.stringify(body), 'utf8');
    const req = http.request({
      hostname: u.hostname,
      port: Number(u.port) || 80,
      path: u.pathname + u.search,
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': payload.length,
        accept: 'text/event-stream',
        ...headers,
      },
    }, (res) => resolve({ req, res }));
    req.setTimeout(timeoutMs, () => req.destroy(new Error('流式请求超时')));
    req.on('error', reject);
    req.end(payload);
  });
}

/**
 * 发一条极简的 OpenAI 兼容对话，统计是否真正返回了 reasoning 内容。
 * 返回 { ok, httpStatus, reasoningChars, contentChars, model, elapsedMs, error? }。
 */
const PROMPTS = [
  '请逐步推理：一个两位数等于它的两个数字之和的 7 倍，这样的两位数有哪些？最后一行只写数字，用逗号分隔。',
  '请逐步推理：甲、乙、丙三人中只有一人说真话。甲说“乙在说谎”，乙说“丙在说谎”，丙说“甲和乙都在说谎”。谁说真话？最后一行只写名字。',
  '请逐步推理：一个水池有甲乙两根进水管和一根排水管。单开甲 6 小时注满，单开乙 9 小时注满，单开排水管 12 小时排空。三管齐开，多少小时注满？最后一行只写数字。',
];

/**
 * 发一条 OpenAI 兼容对话，统计是否真正返回了 reasoning 内容。
 * 上游模型会自适应跳过简单题目的推理，所以默认最多重试 3 次、每次换一道需要推理的题；
 * 只要有一次返回了 reasoning_content 即视为深度思考已生效。
 * 返回 { ok, httpStatus, reasoningChars, contentChars, model, effort, attempts, elapsedMs, error? }。
 */
export async function probeReasoning(base, apiKey, model, effort = 'high', attempts = 3) {
  const started = Date.now();
  const summary = [];
  let last = null;
  const max = Math.max(1, Math.min(5, Number(attempts) || 1));
  for (let i = 0; i < max; i++) {
    const r = await probeOnce(base, apiKey, model, effort, PROMPTS[i % PROMPTS.length]);
    r.elapsedMs = r.elapsedMs;
    last = r;
    summary.push({ reasoningChars: r.reasoningChars, contentChars: r.contentChars, elapsedMs: r.elapsedMs, ok: r.ok });
    if (r.ok) break;
    if (!r.httpStatus || r.httpStatus >= 500 || r.httpStatus === 401 || r.httpStatus === 403 || r.httpStatus === 404) break;
    if (i + 1 < max) await sleep(1200);
  }
  const best = summary.slice().sort((a, b) => b.reasoningChars - a.reasoningChars)[0];
  const ok = summary.some((s) => s.ok);
  const out = {
    ok,
    httpStatus: last ? last.httpStatus : 0,
    reasoningChars: best ? best.reasoningChars : 0,
    contentChars: best ? best.contentChars : 0,
    model: (last && last.model) || model,
    effort,
    attempts: summary,
    elapsedMs: Date.now() - started,
    error: ok ? '' : ((last && last.error) || ''),
  };
  if (!ok && summary.length > 1 && out.error.includes('未返回 reasoning_content')) {
    out.error = '连续 ' + summary.length + ' 次均未返回 reasoning_content（上游可能未按该档位思考）';
  }
  return out;
}

async function probeOnce(base, apiKey, model, effort, prompt) {
  const started = Date.now();
  const out = { ok: false, httpStatus: 0, reasoningChars: 0, contentChars: 0, model, effort, elapsedMs: 0, error: '' };
  const headers = {};
  if (apiKey) headers.authorization = 'Bearer ' + apiKey;
  let reqObj;
  try {
    reqObj = await openSse(base.replace(/\/+$/, '') + '/v1/chat/completions', headers, {
      model,
      stream: true,
      reasoning_effort: effort,
      messages: [
        { role: 'system', content: '你是严谨的推理助手，先在思考中逐步推导，再给出简洁结论。' },
        { role: 'user', content: prompt },
      ],
    }, 180000);
  } catch (e) {
    out.error = '连接失败: ' + (e.message || e);
    out.elapsedMs = Date.now() - started;
    return out;
  }
  const { req, res } = reqObj;
  out.httpStatus = res.statusCode || 0;
  if (out.httpStatus !== 200) {
    let body = '';
    try {
      for await (const chunk of res) body += chunk.toString('utf8');
    } catch { /* ignore */ }
    try { const j = JSON.parse(body); out.error = (j.error && (j.error.message || j.error)) || body.slice(0, 300); }
    catch { out.error = body.slice(0, 300) || ('HTTP ' + out.httpStatus); }
    out.elapsedMs = Date.now() - started;
    return out;
  }
  let buf = '';
  let sawDone = false;
  try {
    for await (const chunk of res) {
      buf += chunk.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') { sawDone = true; continue; }
        let j;
        try { j = JSON.parse(data); } catch { continue; }
        if (j.error) {
          const em = typeof j.error === 'string' ? j.error : (j.error.message || JSON.stringify(j.error));
          if (!out.error) out.error = em;
          continue;
        }
        const choice = j.choices && j.choices[0];
        if (!choice) continue;
        if (j.model) out.model = j.model;
        const delta = choice.delta || choice.message || {};
        if (typeof delta.reasoning_content === 'string') out.reasoningChars += delta.reasoning_content.length;
        if (Array.isArray(delta.reasoning_details)) {
          for (const r of delta.reasoning_details) if (r && typeof r.text === 'string') out.reasoningChars += r.text.length;
        }
        if (typeof delta.content === 'string') out.contentChars += delta.content.length;
      }
    }
  } catch (e) {
    out.error = (out.error ? out.error + '; ' : '') + '读取流失败: ' + (e.message || e);
  }
  try { req.destroy(); } catch {}
  out.elapsedMs = Date.now() - started;
  out.sawDone = sawDone;
  out.ok = !out.error && out.contentChars > 0 && out.reasoningChars > 0;
  if (!out.error && out.contentChars === 0) out.error = '返回了空正文';
  if (!out.error && out.reasoningChars === 0 && effort !== 'off') out.error = '未返回 reasoning_content（深度思考未生效）';
  return out;
}

/** 第二次探针：off 档位，做的只是“记录是否打开了思考”，不替代 DSH 自身界面校验。 */
export async function probeEffort(base, apiKey, model, effort) {
  return await probeReasoning(base, apiKey, model, effort);
}
