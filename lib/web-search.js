// Structured web-search sources + DSH-native presentation.
//
// Default DSH renders search sources (the little source chips / web card in
// chat and the URL records in the trajectory) from structured data, not
// from prose: dsh-tool-web's web_search returns { content, sources[],
// truncated }, projects sources into the tool result's presentationMeta,
// and presentResult returns { card: 'web', kind: 'search', title, sources,
// truncated, answer } (see @deepseek-ai/dsh-tool-web search.ts and
// @deepseek-ai/dsh-tools presentation.ts WebSearchResultView). A tool that
// only returns { text } renders as a generic card with no sources — that
// was our bug.
//
// We mirror that exact contract on our own web_search tool instead of
// registering a ctx.web search provider as the primary path: provider
// selection in dsh-web prefers deepseek-search-api / deepseek-official and
// throws WEB_PROVIDER_AMBIGUOUS when several usable providers exist with
// no configured pin, so an always-available mcloud provider would break
// the native tool for users without a DeepSeek credential. The provider
// is still registered (see index.js) for the settings picker, gated so
// it never creates that ambiguity.

const MAX_SOURCES = 10;

function cleanUrl(raw) {
  const u = String(raw || '').trim().replace(/[),.;，。；、]+$/u, '');
  if (!/^https?:\/\//i.test(u)) return '';
  try {
    const parsed = new URL(u);
    if (!parsed.hostname) return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

function cleanText(raw, max = 300) {
  const s = String(raw || '').replace(/\s+/gu, ' ').trim();
  return s.length > max ? s.slice(0, max) + '…' : s;
}

/** Normalize one candidate source; returns null when it has no usable URL. */
export function normalizeSource(candidate) {
  if (!candidate || typeof candidate !== 'object') return null;
  const url = cleanUrl(candidate.url || candidate.link || candidate.href || candidate.sourceUrl || '');
  if (!url) return null;
  const title = cleanText(candidate.title || candidate.name || candidate.sourceName || candidate.siteName || '', 200);
  const snippet = cleanText(candidate.snippet || candidate.summary || candidate.description || candidate.desc || candidate.excerpt || '', 400);
  const publishedAt = cleanText(candidate.publishedAt || candidate.publishTime || candidate.date || candidate.time || '', 60);
  return {
    url,
    ...(title ? { title } : {}),
    ...(snippet ? { snippet } : {}),
    ...(publishedAt ? { publishedAt } : {}),
  };
}

/**
 * Extract citeable sources from search answer text: markdown links first
 * (they carry titles), then bare URLs. Deduped by URL, capped.
 */
export function sourcesFromText(text, max = MAX_SOURCES) {
  const body = String(text || '');
  const seen = new Set();
  const out = [];
  const push = (candidate) => {
    const s = normalizeSource(candidate);
    if (!s || seen.has(s.url) || out.length >= max) return;
    seen.add(s.url);
    out.push(s);
  };
  for (const m of body.matchAll(/\[([^\]\n]{1,200})\]\((https?:\/\/[^\s)]+)\)/gu)) {
    push({ title: m[1], url: m[2] });
  }
  for (const m of body.matchAll(/https?:\/\/[^\s<>"'）】]+/gu)) {
    push({ url: m[0] });
  }
  return out;
}

/**
 * Merge harvested structured sources (from upstream SSE fields) with
 * sources parsed out of the answer text. Structured entries win on
 * duplicate URLs because they carry real titles/snippets.
 */
export function mergeSources(structured, text, max = MAX_SOURCES) {
  const seen = new Set();
  const out = [];
  for (const candidate of [...(Array.isArray(structured) ? structured : []), ...sourcesFromText(text, max)]) {
    const s = normalizeSource(candidate);
    if (!s || seen.has(s.url)) continue;
    seen.add(s.url);
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Model-facing render text, mirroring dsh-tool-web's formatSearchOutput:
 * answer, then a markdown source list, then the cite instruction. The
 * structured sources ride along in presentationMeta for the UI card.
 */
export function formatSearchText({ content, sources, truncated }) {
  const parts = [];
  if (content) parts.push(String(content));
  if (Array.isArray(sources) && sources.length) {
    const lines = sources.map((s) => {
      let label = s.title;
      if (!label) {
        try { label = new URL(s.url).hostname; } catch { label = s.url; }
      }
      const meta = [s.snippet, s.publishedAt ? `(${s.publishedAt})` : ''].filter(Boolean).join(' ');
      return `- [${label}](${s.url})${meta ? ' — ' + meta : ''}`;
    });
    parts.push('Sources:\n' + lines.join('\n'));
  }
  if (truncated) parts.push(`(Showing the first ${sources.length} sources. Refine the query for more.)`);
  if (Array.isArray(sources) && sources.length) {
    parts.push('Cite the relevant URLs above as markdown links in your answer.');
  }
  return parts.join('\n\n');
}

/** presentationMeta payload: same shape dsh-tool-web persists. */
export function searchPresentationMeta(value) {
  return {
    sources: (value.sources || []).map((s) => ({
      url: s.url,
      ...(s.title ? { title: s.title } : {}),
      ...(s.snippet ? { snippet: s.snippet } : {}),
      ...(s.publishedAt ? { publishedAt: s.publishedAt } : {}),
    })),
    truncated: !!value.truncated,
    ...(value.content ? { answer: String(value.content) } : {}),
  };
}

function metaSources(meta) {
  if (!meta || typeof meta !== 'object' || !Array.isArray(meta.sources)) return null;
  const sources = [];
  for (const s of meta.sources) {
    const n = normalizeSource(s);
    if (!n) return null;
    sources.push(n);
  }
  return { sources, truncated: !!meta.truncated, answer: typeof meta.answer === 'string' ? meta.answer : undefined };
}

/** Pending-call view: search card titled by the query (native shape). */
export function presentSearchCall(args = {}) {
  const title = String((Array.isArray(args.queries) ? args.queries.join(', ') : '') || args.query || '');
  return { card: 'generic', title, kind: 'search', rawInput: title };
}

/** Completed-call view: the native web search card with source chips. */
export function presentSearchResult(args = {}, result = {}) {
  if (result.isError) return undefined;
  const meta = metaSources(result.meta);
  if (!meta) return undefined;
  const title = String((Array.isArray(args.queries) ? args.queries.join(', ') : '') || args.query || '');
  return {
    card: 'web',
    kind: 'search',
    title,
    sources: meta.sources,
    truncated: meta.truncated,
    ...(meta.answer ? { answer: meta.answer } : {}),
  };
}

/**
 * Output schema mirroring dsh-tool-web's web_search output value.
 * Plain JSON Schema (required = string arrays): we register the raw
 * definition, not via defineTool's DSL, and the host validates with
 * assertSupportedJsonSchema — DSL-style `required: true` is rejected
 * and the tool silently disappears.
 */
export const webSearchOutput = {
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['sources', 'truncated'],
    properties: {
      content: { type: 'string' },
      sources: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['url'],
          properties: {
            url: { type: 'string' },
            title: { type: 'string' },
            snippet: { type: 'string' },
            publishedAt: { type: 'string' },
          },
        },
      },
      truncated: { type: 'boolean' },
    },
  },
  render: (_args, value) => [{ type: 'text', text: formatSearchText(value || { sources: [] }) }],
  presentationMeta: (_args, value) => searchPresentationMeta(value || { sources: [] }),
};
