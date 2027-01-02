/**
 * Sync MCloud proxy credentials and models into DSH's native model catalog.
 *
 * Two things are written through DSH's own services (never by editing cordis.patch.yml directly):
 *   1. credentials: proxy `apiKey` -> credential ref `MCLOULD_API_KEY` (pi-ai needs a non-empty key ref).
 *   2. the `mclould` ("中国移动") route in DSH's model catalog, written whichever way the host
 *      generation supports (capability-detected, never version-checked):
 *      - DSH 0.3+: a dedicated Loader row `llm-pi-ai-mcloud-provider` of
 *        `@deepseek-ai/dsh-llm-pi-ai/provider`. A dedicated row survives edits to the
 *        `llm-pi-ai.providers` dict on the Models settings page, which previously wiped the
 *        route from `cordis.patch.yml`.
 *      - Older hosts without the `/provider` row entry: merge `mclould` into the existing
 *        `llm-pi-ai` row's `config.providers` dict (merge, never replace the whole config,
 *        so other providers' routes survive). Logout and the 0.2->0.3 upgrade migration
 *        clean up whichever form is present, so the route is never registered twice.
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

/**
 * Per-model context windows declared to DSH, in tokens.
 *
 * The proxy's `/v1/models` reports the upstream *nominal* input limit as
 * `max_input_length` (Qwen family 800000, DeepSeek/GLM/Seed 40000, Jiutian
 * 9000 chars; see the bundled runtime's model table). That number is not a
 * usable DSH context window: the runtime itself documents it as untrustworthy
 * (the real upstream quota is account-level and dynamic, observed anywhere
 * from ~8k to ~400k chars), and DSH compaction reserves 32768 headroom
 * tokens (threshold = min(0.9 × window, window − 32768)), so declaring the
 * nominal 40000 compacts at ~7k tokens and long agent tasks die immediately.
 *
 * Declaring a huge window is just as wrong in the other direction: DSH then
 * never compacts, history piles up, and the proxy is forced to hard-truncate
 * every request (its per-request budget is min(nominal, CONTEXT_CHARS=256000,
 * SAFE_CHARS=250000) chars, chars ≈ tokens, with a ~45k-char prompt hard cap
 * on top). So each model gets a default sized to its tier:
 *   - Qwen family (nominal 800000, proxy budget 250000): 262144 — matches the
 *     proxy budget and older DSH generations' own defaultContextWindow;
 *     compaction threshold ≈229k, just under the proxy budget.
 *   - DeepSeek / GLM / Seed (nominal 40000, proxy budget 40000): 131072 —
 *     threshold ≈98k, far above the broken ~7k, while still letting DSH
 *     compact (with a proper summary) before history grows so long that the
 *     proxy has to truncate it blindly every turn.
 *   - Jiutian (nominal 9000, currently filtered out of /v1/models upstream):
 *     65536 — threshold ≈32k, the smallest window that stays usable given
 *     DSH's 32768 headroom.
 * Models not in the table fall back by nominal tier (≥200000 → 262144,
 * otherwise 131072) so a newly appearing upstream model still gets a sane,
 * conservative window instead of its raw nominal value.
 *
 * Users can pick a different size per model in Settings (persisted in
 * context-windows.json); the global `contextWindow` config, when set to a
 * positive integer, overrides everything. Priority:
 * global config > per-model user choice > per-model default table.
 */
export const DEFAULT_CONTEXT_WINDOW = 131072;
export const CONTEXT_WINDOW_CHOICES = Object.freeze([65536, 131072, 262144, 524288]);

export const MODEL_CONTEXT_WINDOWS = Object.freeze({
  // Qwen family — nominal 800000
  'qwen3.8-max': 262144,
  'qwen3.8-flash': 262144,
  'qwen3.7-plus': 262144,
  'qwen3.6-plus': 262144,
  'qwen3.5-plus': 262144,
  blian_qwen38_max: 262144,
  blian_qwen38_flash: 262144,
  blian_qwen37_plus: 262144,
  blian_qwen36_plus: 262144,
  blian_qwen35_plus: 262144,
  // DeepSeek / GLM / Seed — nominal 40000
  'deepseek-v4.1-flash': 131072,
  'deepseek-v4-pro': 131072,
  'deepseek-v4-flash': 131072,
  'glm-5.3': 131072,
  'glm-5.2': 131072,
  'doubao-seed-2.0-lite': 131072,
  huoshan_deepseek_v4_1_flash: 131072,
  blian_deepseek_v4_pro: 131072,
  blian_deepseek_v4_flash: 131072,
  huoshan_glm_5_3: 131072,
  moma_glm_5_2: 131072,
  vlm_huoshan_2_0_lite_thinking_vision: 131072,
  // Jiutian — nominal 9000
  jiutian: 65536,
});

/** Default context window for one model id, by table then nominal tier. */
export function defaultContextWindow(id, nominal = 0) {
  const known = MODEL_CONTEXT_WINDOWS[String(id || '').trim().toLowerCase()];
  if (known) return known;
  const n = Number(nominal);
  if (Number.isFinite(n) && n >= 200000) return 262144;
  return DEFAULT_CONTEXT_WINDOW;
}

function positiveInt(v) {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/** Map `/v1/models` entries from the proxy into pi-ai provider-row model entries. */
export function toPiAiModels(list, { includeUnavailable = false, allReasoning = true, contextWindow = 0, contextWindows = null } = {}) {
  const override = positiveInt(contextWindow);
  const perModel = contextWindows && typeof contextWindows === 'object' ? contextWindows : {};
  const out = [];
  const seen = new Set();
  for (const m of Array.isArray(list) ? list : []) {
    const id = String(m && m.id || '').trim();
    if (!id || seen.has(id)) continue;
    // `available === false` marks catalog entries this account cannot switch to yet.
    if (!includeUnavailable && m.available === false) continue;
    seen.add(id);
    const nominal = Number.isFinite(Number(m.max_input_length)) && Number(m.max_input_length) > 0
      ? Number(m.max_input_length)
      : 0;
    const entry = {
      id,
      name: String(m.display_name || m.name || id),
      // Global config override > per-model user choice > per-model default.
      contextWindow: override || positiveInt(perModel[id]) || defaultContextWindow(id, nominal),
      // Image input for every model: the proxy uploads the image to the
      // user's cloud drive and passes it upstream as an attachment, and the
      // upstream routes attachment turns to its vision model regardless of
      // the selected chat model (measured 2027-01-02: DeepSeek V4.1 Flash /
      // V4 Pro, Seed-2.0-Lite, GLM-5.3 and Qwen3.8 Max all read the same
      // test image correctly). Without this declaration DSH defaults the
      // route to text-only and refuses/strips images before they reach the
      // proxy. `input` is the pi-ai model-profile modality field present in
      // every supported DSH generation (0.0.1-rc.5 through 0.4.x).
      input: ['text', 'image'],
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

export const LEGACY_ROW_ID = 'llm-pi-ai';
export const LEGACY_ROW_NAME = '@deepseek-ai/dsh-llm-pi-ai';

/** Read a host service across generations: ctx.get(name) when present, else ctx[name]. */
export function getService(ctx, name) {
  if (!ctx) return undefined;
  try {
    if (typeof ctx.get === 'function') {
      const svc = ctx.get(name);
      if (svc) return svc;
    }
  } catch { /* fall through to direct property */ }
  try { return ctx[name]; } catch { return undefined; }
}

function entryId(entry) {
  if (!entry) return '';
  return String((entry.options && entry.options.id) || entry.id || '');
}

function entryConfig(entry) {
  if (!entry) return {};
  const cfg = (entry.options && entry.options.config) || entry.config || {};
  return cfg && typeof cfg === 'object' ? cfg : {};
}

function listEntries(editor) {
  try {
    const list = typeof editor.entries === 'function' ? editor.entries() : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function findEntry(editor, id) {
  return listEntries(editor).find((e) => entryId(e) === id) || null;
}

/**
 * Edit a row's config across configEditor generations: editRow(entry, change) on newer
 * hosts, edit(entry, change) on older ones. `change(current, inherited)` returns the
 * complete next config.
 */
async function editEntry(editor, entry, change) {
  if (typeof editor.editRow === 'function') return editor.editRow(entry, change);
  if (typeof editor.edit === 'function') return editor.edit(entry, change);
  throw new Error('当前 profile 的 configEditor 不支持 editRow/edit');
}

/**
 * Pre-configEditor hosts (<=0.1.6) keep provider routes in the `llm-pi-ai`
 * user-settings section instead of the profile patch. The settings service's
 * path-addressed mutate() sets/unsets exactly `providers.mclould` without
 * touching other providers. Only used when configEditor is absent.
 */
function settingsService(ctx) {
  const settings = getService(ctx, 'settings');
  return settings && typeof settings.mutate === 'function' ? settings : null;
}

async function upsertSettingsRoute(ctx, routeConfig) {
  const settings = settingsService(ctx);
  if (!settings) return null;
  const { provider, ...dictEntry } = routeConfig;
  await settings.mutate(LEGACY_ROW_ID, [
    { op: 'set', path: ['providers', PROVIDER_ROUTE], value: dictEntry },
  ]);
  return { mode: 'settings-section' };
}

async function removeSettingsRoute(ctx) {
  const settings = settingsService(ctx);
  if (!settings) return false;
  let present = true;
  try {
    const section = typeof settings.get === 'function' ? settings.get(LEGACY_ROW_ID) : null;
    present = !!(section && section.providers && PROVIDER_ROUTE in section.providers);
  } catch { present = true; }
  if (!present) return false;
  await settings.mutate(LEGACY_ROW_ID, [
    { op: 'unset', path: ['providers', PROVIDER_ROUTE] },
  ]);
  return true;
}

/** Ensure MCLOULD_API_KEY in DSH credential store equals the proxy's apiKey. */
export async function syncApiKeyCredential(ctx, runtimeApiKey, apiKeyEnv = API_KEY_ENV) {
  const key = String(runtimeApiKey || '').trim();
  if (!key) return { synced: false, reason: '代理未配置 apiKey' };
  const creds = getService(ctx, 'credentials');
  if (!creds || typeof creds.set !== 'function') return { synced: false, reason: '当前 profile 没有凭据服务' };
  let current = '';
  try {
    const hit = typeof creds.resolve === 'function' ? await creds.resolve(apiKeyEnv) : null;
    current = hit && hit.value ? String(hit.value) : (typeof hit === 'string' ? hit : '');
  } catch { /* ignore */ }
  if (current === key) return { synced: true, changed: false, apiKeyEnv };
  try {
    await creds.set(apiKeyEnv, key);
  } catch (e) {
    // Older hosts (<0.2.1-alpha.3) reject set() when an environment variable
    // shadows the reference; surface that instead of throwing through sync.
    return { synced: false, reason: e && e.message ? e.message : String(e) };
  }
  return { synced: true, changed: true, apiKeyEnv };
}

/**
 * Remove the legacy `providers.mclould` key from the `llm-pi-ai` row, if present.
 * Returns true when a key was actually removed. Other providers are preserved.
 */
async function removeLegacyRoute(editor) {
  const legacy = findEntry(editor, LEGACY_ROW_ID);
  if (!legacy) return false;
  const providers = entryConfig(legacy).providers;
  if (!providers || typeof providers !== 'object' || !(PROVIDER_ROUTE in providers)) return false;
  await editEntry(editor, legacy, (current) => {
    const next = { ...(current || {}) };
    const nextProviders = { ...(next.providers || {}) };
    delete nextProviders[PROVIDER_ROUTE];
    next.providers = nextProviders;
    return next;
  });
  return true;
}

/**
 * Remove the plugin-owned route from the profile patch (on logout or disable),
 * whichever form this host generation used: the dedicated provider row (0.3+)
 * and/or the legacy `llm-pi-ai.providers.mclould` key (older hosts, or leftovers
 * from before an upgrade). Both are cleaned so the route cannot linger or double up.
 */
export async function removeProviderRow(ctx) {
  const editor = getService(ctx, 'configEditor');
  if (!editor) {
    // Pre-configEditor host: the route lives in the settings section.
    try {
      const removed = await removeSettingsRoute(ctx);
      if (removed || settingsService(ctx)) {
        return { ok: true, removed, forms: removed ? ['settings-section'] : [] };
      }
    } catch (e) {
      return { ok: false, removed: false, error: e && e.message ? e.message : String(e) };
    }
    return { ok: false, error: '当前 profile 没有 configEditor 服务' };
  }
  let removed = false;
  const details = [];
  try {
    const existing = findEntry(editor, PROVIDER_ROW_ID);
    if (existing) {
      if (typeof editor.remove !== 'function') throw new Error('当前 profile 的 configEditor 不支持 remove');
      await editor.remove(existing);
      removed = true;
      details.push('provider-row');
    }
  } catch (e) {
    return { ok: false, removed, error: e && e.message ? e.message : String(e) };
  }
  try {
    if (await removeLegacyRoute(editor)) {
      removed = true;
      details.push('providers-dict');
    }
  } catch (e) {
    return { ok: false, removed, error: e && e.message ? e.message : String(e) };
  }
  // A settings-section route left by a pre-configEditor host must not linger
  // after an upgrade either (best effort: newer hosts may not expose mutate).
  try {
    if (await removeSettingsRoute(ctx)) {
      removed = true;
      details.push('settings-section');
    }
  } catch { /* settings section not writable on this host generation */ }
  return { ok: true, removed, forms: details };
}

/** Legacy write path: merge `mclould` into the `llm-pi-ai` row's providers dict. */
async function upsertLegacyRoute(editor, routeConfig) {
  const { provider, ...dictEntry } = routeConfig;
  const legacy = findEntry(editor, LEGACY_ROW_ID);
  if (!legacy) {
    if (typeof editor.insert !== 'function') throw new Error('当前 profile 的 configEditor 不支持 insert');
    await editor.insert({
      id: LEGACY_ROW_ID,
      name: LEGACY_ROW_NAME,
      config: { providers: { [PROVIDER_ROUTE]: dictEntry } },
    });
    return { created: true };
  }
  await editEntry(editor, legacy, (current) => {
    const next = { ...(current || {}) };
    next.providers = { ...(next.providers || {}), [PROVIDER_ROUTE]: dictEntry };
    return next;
  });
  return { created: false };
}

/**
 * Insert or update the `mclould` route via `configEditor`, capability-detected:
 * dedicated `@deepseek-ai/dsh-llm-pi-ai/provider` row when the host supports it
 * (0.3+), otherwise the legacy `llm-pi-ai.providers` dict merge. A successful
 * dedicated-row write also removes any legacy key left by an older host, so an
 * upgraded profile never registers the route twice.
 */
export async function upsertProviderRow(ctx, { models, baseUrl, apiKeyEnv = API_KEY_ENV, defaultEffort = 'high', displayName = DISPLAY_NAME }) {
  if (!Array.isArray(models) || models.length === 0) {
    return { ok: false, error: '模型列表为空，拒绝写入空模型目录' };
  }
  const nextConfig = buildProviderRowConfig(models, { baseUrl, apiKeyEnv, defaultEffort, displayName });
  const editor = getService(ctx, 'configEditor');
  if (!editor) {
    // Pre-configEditor host (<=0.1.6): write the settings section instead.
    try {
      const viaSettings = await upsertSettingsRoute(ctx, nextConfig);
      if (viaSettings) {
        return { ok: true, created: true, mode: viaSettings.mode, modelCount: nextConfig.models.length };
      }
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
    return { ok: false, error: '当前 profile 没有 configEditor 服务（请用 profile 模式运行）' };
  }
  // Snapshot any legacy dict route, then remove it BEFORE touching the dedicated
  // row: starting the dedicated row while `providers.mclould` is still registered
  // would double-register the route and the host may reject the insert. If every
  // write below fails, the snapshot is restored so a failed sync never loses a
  // previously working route.
  let legacySnapshot = null;
  {
    const legacy = findEntry(editor, LEGACY_ROW_ID);
    const providers = legacy ? entryConfig(legacy).providers : null;
    if (providers && typeof providers === 'object' && providers[PROVIDER_ROUTE]) {
      legacySnapshot = structuredClone(providers[PROVIDER_ROUTE]);
    }
  }
  let migrated = false;
  if (legacySnapshot) {
    try { migrated = await removeLegacyRoute(editor); } catch { migrated = false; }
  }
  const restoreLegacy = async () => {
    if (!legacySnapshot || !migrated) return;
    try { await upsertLegacyRoute(editor, { provider: PROVIDER_ROUTE, ...legacySnapshot }); } catch { /* best effort */ }
  };
  const existing = findEntry(editor, PROVIDER_ROW_ID);
  if (existing) {
    try {
      await editEntry(editor, existing, (current) => ({ ...(current || {}), ...nextConfig }));
    } catch (e) {
      await restoreLegacy();
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
    return { ok: true, created: false, mode: 'provider-row', migrated, modelCount: nextConfig.models.length };
  }
  let insertError;
  if (typeof editor.insert === 'function') {
    try {
      await editor.insert({ id: PROVIDER_ROW_ID, name: PROVIDER_ROW_NAME, config: nextConfig });
      return { ok: true, created: true, mode: 'provider-row', migrated, modelCount: nextConfig.models.length };
    } catch (e) {
      // Host without the /provider row entry (pre-0.3): clean up any half-written row,
      // then fall through to the legacy providers-dict merge.
      const half = findEntry(editor, PROVIDER_ROW_ID);
      if (half && typeof editor.remove === 'function') {
        try { await editor.remove(half); } catch { /* best effort */ }
      }
      insertError = e;
    }
  }
  try {
    const legacy = await upsertLegacyRoute(editor, nextConfig);
    return {
      ok: true,
      created: legacy.created,
      mode: 'providers-dict',
      modelCount: nextConfig.models.length,
      ...(insertError ? { fallbackReason: insertError && insertError.message ? insertError.message : String(insertError) } : {}),
    };
  } catch (e) {
    await restoreLegacy();
    const legacyError = e && e.message ? e.message : String(e);
    return {
      ok: false,
      error: insertError
        ? `provider 行写入失败（${insertError && insertError.message ? insertError.message : String(insertError)}）；providers 字典回退也失败（${legacyError}）`
        : legacyError,
    };
  }
}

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
