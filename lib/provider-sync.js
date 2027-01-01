/**
 * Sync MCloud proxy credentials and models into DSH's native model catalog.
 *
 * Two things are written through DSH's own services (never by editing cordis.patch.yml directly):
 *   1. credentials: proxy `apiKey` -> credential ref `MCLOULD_API_KEY` (pi-ai needs a non-empty key ref).
 *   2. a dedicated Loader row `llm-pi-ai-mcloud` of `@deepseek-ai/dsh-llm-pi-ai/provider` with
 *      route key `mclould` ("中国移动"). A dedicated row survives edits to the `llm-pi-ai.providers`
 *      dict on the Models settings page, which previously wiped the route from `cordis.patch.yml`.
 */

export const PROVIDER_ROUTE = 'mclould';
export const PROVIDER_ROW_ID = 'llm-pi-ai-mcloud-provider';
export const PROVIDER_ROW_NAME = '@deepseek-ai/dsh-llm-pi-ai/provider';
export const DISPLAY_NAME = '中国移动';
export const API_KEY_ENV = 'MCLOULD_API_KEY';

export const DEFAULT_EFFORTS = Object.freeze({
  off: 'off',
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'high',
  max: 'high',
});

/** Map `/v1/models` entries from the proxy into pi-ai provider-row model entries. */
export function toPiAiModels(list, { includeUnavailable = false, allReasoning = true } = {}) {
  const out = [];
  const seen = new Set();
  for (const m of Array.isArray(list) ? list : []) {
    const id = String(m && m.id || '').trim();
    if (!id || seen.has(id)) continue;
    // `available === false` marks catalog entries this account cannot switch to yet.
    if (!includeUnavailable && m.available === false) continue;
    seen.add(id);
    const entry = {
      id,
      name: String(m.display_name || m.name || id),
      contextWindow: Number.isFinite(Number(m.max_input_length)) && Number(m.max_input_length) > 0 ? Number(m.max_input_length) : 128000,
    };
    if (allReasoning && m.reasoning !== false) {
      entry.reasoningEfforts = { ...DEFAULT_EFFORTS };
    }
    out.push(entry);
  }
  return out;
}

export function openaiBaseUrl(baseUrl) {
  return String(baseUrl || 'http://127.0.0.1:8787/v1').trim().replace(/\/+$/, '').replace(/\/v1$/i, '') + '/v1';
}

export function buildProviderRowConfig(models, { baseUrl, apiKeyEnv = API_KEY_ENV, defaultEffort = 'high', displayName = DISPLAY_NAME } = {}) {
  return {
    provider: PROVIDER_ROUTE,
    displayName,
    apiKeyEnv,
    api: 'openai-completions',
    baseURL: openaiBaseUrl(baseUrl),
    reasoning: defaultEffort || 'high',
    models: Array.isArray(models) ? models : [],
  };
}

function findEntry(configEditor, id) {
  try {
    const list = configEditor.entries() || [];
    return list.find((e) => e && e.options && e.options.id === id) || null;
  } catch {
    return null;
  }
}

/** Ensure MCLOULD_API_KEY in DSH credential store equals the proxy's apiKey. */
export async function syncApiKeyCredential(ctx, runtimeApiKey, apiKeyEnv = API_KEY_ENV) {
  const key = String(runtimeApiKey || '').trim();
  if (!key) return { synced: false, reason: '代理未配置 apiKey' };
  const creds = ctx.get ? ctx.get('credentials') : ctx.credentials;
  if (!creds || typeof creds.set !== 'function') return { synced: false, reason: '当前 profile 没有凭据服务' };
  let current = '';
  try {
    const hit = await creds.resolve(apiKeyEnv);
    current = hit && hit.value ? String(hit.value) : '';
  } catch { /* ignore */ }
  if (current === key) return { synced: true, changed: false, apiKeyEnv };
  await creds.set(apiKeyEnv, key);
  return { synced: true, changed: true, apiKeyEnv };
}

/** Remove the plugin-owned provider row from profile patch (on logout or disable). */
export async function removeProviderRow(ctx) {
  const editor = ctx.get ? ctx.get('configEditor') : undefined;
  if (!editor) return { ok: false, error: '当前 profile 没有 configEditor 服务' };
  const existing = findEntry(editor, PROVIDER_ROW_ID);
  if (!existing) return { ok: true, removed: false };
  try {
    await editor.remove(existing);
    return { ok: true, removed: true };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}
/** Insert or update the `llm-pi-ai-mcloud-provider` row in the profile patch via `configEditor`. */
export async function upsertProviderRow(ctx, { models, baseUrl, apiKeyEnv = API_KEY_ENV, defaultEffort = 'high', displayName = DISPLAY_NAME }) {
  const editor = ctx.get ? ctx.get('configEditor') : undefined;
  if (!editor) return { ok: false, error: '当前 profile 没有 configEditor 服务（请用 profile 模式运行）' };
  if (!Array.isArray(models) || models.length === 0) {
    return { ok: false, error: '模型列表为空，拒绝写入空模型目录' };
  }
  const nextConfig = buildProviderRowConfig(models, { baseUrl, apiKeyEnv, defaultEffort, displayName });
  const existing = findEntry(editor, PROVIDER_ROW_ID);
  try {
    if (!existing) {
      await editor.insert({ id: PROVIDER_ROW_ID, name: PROVIDER_ROW_NAME, config: nextConfig });
      return { ok: true, created: true, modelCount: nextConfig.models.length };
    }
    await editor.editRow(existing, (current) => ({ ...current, ...nextConfig }));
    return { ok: true, created: false, modelCount: nextConfig.models.length };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}

/** Fetch models from local proxy `/v1/models` with its apiKey. */
/** Fetch models from local proxy `/v1/models` with its apiKey. */
export async function fetchProxyModels(base, apiKey) {
  const url = String(base).replace(/\/+$/, '') + '/v1/models';
  const r = await fetch(url, {
    headers: apiKey ? { authorization: 'Bearer ' + apiKey } : {},
    signal: AbortSignal.timeout(20000),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error('拉取模型失败 HTTP ' + r.status + (j && j.error ? ': ' + (j.error.message || j.error) : ''));
  return Array.isArray(j && j.data) ? j.data : [];
}
