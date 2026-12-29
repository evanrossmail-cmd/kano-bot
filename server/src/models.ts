import { ANTIGRAVITY_NAME, ANTIGRAVITY_SLUG, antigravityModels, antigravityStatus, forgetAntigravityCache } from './antigravity.js';
import { CLAUDE_CODE_NAME, CLAUDE_CODE_SLUG, claudeCodeModels, claudeCodeStatus, forgetClaudeCodeCache } from './claude-code.js';
import { config } from './config.js';
import { getSetting } from './db.js';
import { hermesClient } from './hermes/client.js';
import { profileSettled } from './hermes/gateway.js';
import { LOCAL_MODEL_KEY } from './hermes/profiles.js';
import { keychain } from './lib/keychain.js';
import type { Agent, ProviderOption } from './types.js';

/**
 * Providers and models come from Hermes itself (GET /api/model/options): the
 * list reflects the providers this Hermes release supports and, for each, the
 * model ids it can currently discover. Kanto does not ship its own model list.
 *
 * How each route is accessed is stated plainly:
 *   api-key-billing     you add a provider API key; usage is billed to that key
 *   subscription-login  an official sign-in flow Hermes supports (device code or
 *                       the provider's own CLI login). A chat subscription does
 *                       not by itself include API access; only the providers
 *                       Hermes lists this way work.
 *   local               an OpenAI-compatible endpoint on your own machine or network
 *   test                the scripted test model (test mode only; not an AI model)
 */
const cache = new Map<string, { at: number; options: ProviderOption[] }>();

/** Providers used by signing in to a plan. Hermes names the kind of login only until it is connected, so a connected one is known by its slug. */
export const SIGN_IN_PROVIDERS = new Set([ANTIGRAVITY_SLUG, 'openai-codex', 'nous', 'xai-oauth', 'minimax-oauth', 'qwen-oauth', 'solstice']);

/** Direct sign-in / API key console pages for common providers. */
export const PROVIDER_DOCS_URL: Record<string, string> = {
  antigravity: 'https://antigravity.google',
  'claude-code': 'https://code.claude.com/docs/en/authentication',
  anthropic: 'https://console.anthropic.com/settings/keys',
  openai: 'https://platform.openai.com/api-keys',
  'openai-codex': 'https://chatgpt.com',
  google: 'https://aistudio.google.com/apikey',
  gemini: 'https://aistudio.google.com/apikey',
  openrouter: 'https://openrouter.ai/keys',
  xai: 'https://console.x.ai',
  'xai-oauth': 'https://x.ai',
  nous: 'https://portal.nousresearch.com',
  deepseek: 'https://platform.deepseek.com/api_keys',
  groq: 'https://console.groq.com/keys',
  mistral: 'https://console.mistral.ai/api-keys',
  together: 'https://api.together.xyz/settings/api-keys',
  fireworks: 'https://fireworks.ai/account/api-keys',
  perplexity: 'https://www.perplexity.ai/settings/api',
};

/** Probes an OpenAI-compatible model server's `/models` endpoint so local/custom endpoints populate dropdowns too. */
export async function probeCustomModels(baseUrl: string | null | undefined, apiKey?: string | null): Promise<string[]> {
  const trimmed = String(baseUrl ?? '').trim().replace(/\/+$/, '');
  if (!trimmed || !URL.canParse(trimmed)) return [];
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return [];
  try {
    const res = await fetch(`${trimmed}/models`, {
      headers: {
        Accept: 'application/json',
        ...(apiKey?.trim() ? { Authorization: `Bearer ${apiKey.trim()}` } : {}),
      },
      signal: AbortSignal.timeout(4_000),
    });
    if (!res.ok) return [];
    const json: any = await res.json();
    const raw: any[] = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : Array.isArray(json) ? json : [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw) {
      const id = typeof item === 'string' ? item.trim() : String(item?.id ?? item?.name ?? '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
      if (out.length >= 400) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function access(slug: string, authType: string): Pick<ProviderOption, 'authType' | 'access'> {
  if (SIGN_IN_PROVIDERS.has(slug)) return { authType: 'oauth', access: 'subscription-login' };
  if (authType === 'api_key') return { authType: 'api_key', access: 'api-key-billing' };
  if (/oauth|device|external/.test(authType)) return { authType: 'oauth', access: 'subscription-login' };
  if (authType === 'none' || authType === 'local') return { authType: 'none', access: 'local' };
  return { authType: 'other', access: 'api-key-billing' };
}

/** "$1.25" to 1.25, "free" to 0; null when it is not a price. */
const dollars = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  if (/^free$/i.test(v.trim())) return 0;
  const n = Number(v.replace(/[$,\s]/g, ''));
  return v.trim() && Number.isFinite(n) ? n : null;
};
const when = (v: unknown): number | null => {
  const t = typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : null;
};

/** What Hermes knows about a provider's prices and remaining allowance (it reports each only where it can). */
export function providerFacts(p: any): Pick<ProviderOption, 'pricing' | 'noReasoning' | 'featured' | 'windows' | 'limitedUntil'> {
  const pricing: NonNullable<ProviderOption['pricing']> = {};
  for (const [id, row] of Object.entries<any>(p.pricing ?? {})) {
    const input = row?.free ? 0 : dollars(row?.input);
    const output = row?.free ? 0 : dollars(row?.output);
    if (input != null && output != null) pricing[id] = { input, output };
  }
  const noReasoning = Object.entries<any>(p.capabilities ?? {}).filter(([, c]) => c?.reasoning === false).map(([id]) => id);
  const featured = (Array.isArray(p.featured_models) ? p.featured_models : []).map((m: any) => (typeof m === 'string' ? m : m?.id)).filter(Boolean);
  // With several logins for one provider Hermes moves to the next by itself, so the one with the most left counts.
  const worst = (ws: any[]) => Math.max(0, ...ws.filter((w) => w?.scope !== 'model').map((w) => Number(w?.used_percent) || 0));
  const accounts: any[] = Array.isArray(p.usage?.accounts) ? p.usage.accounts : [];
  const known = accounts.filter((a) => a?.state !== 'unavailable' && Array.isArray(a?.windows) && a.windows.length);
  const best = known.sort((a, b) => Number(a.state === 'limited') - Number(b.state === 'limited') || worst(a.windows) - worst(b.windows))[0];
  const raw: any[] = Array.isArray(p.usage?.windows) ? p.usage.windows : best?.windows ?? [];
  const windows = raw.filter((w) => Number.isFinite(Number(w?.used_percent)) && w?.used_percent !== null).map((w) => ({
    label: String(w.label ?? 'usage'), usedPercent: Math.min(100, Math.max(0, Number(w.used_percent))), resetsAt: when(w.resets_at),
    ...(w.scope === 'model' ? { models: String(w.label ?? '').toLowerCase().split(/[^a-z0-9]+/).filter((x) => x.length > 3 && !/^(week|weekly|daily|hour|hours|hourly|month|monthly|limit|usage|only|model|models|session)$/.test(x)) } : {}),
  }));
  const limitedUntil: Record<string, number> = {};
  if (p.limit?.scope === 'account') limitedUntil['*'] = when(p.limit.resets_at) ?? Date.now() + 15 * 60_000;
  else if (p.limit?.scope === 'models') for (const [id, at] of Object.entries(p.limit.models ?? {})) limitedUntil[id] = when(at) ?? Date.now() + 15 * 60_000;
  else if (accounts.length && accounts.every((a) => a?.state === 'limited')) {
    limitedUntil['*'] = Math.min(...accounts.map((a) => when(a.resets_at) ?? Date.now() + 15 * 60_000));
  }
  for (const id of Array.isArray(p.unavailable_models) ? p.unavailable_models : []) limitedUntil[String(id)] = Date.now() + 24 * 3600_000;
  return {
    ...(Object.keys(pricing).length ? { pricing } : {}), ...(noReasoning.length ? { noReasoning } : {}), ...(featured.length ? { featured } : {}),
    ...(windows.length ? { windows } : {}), ...(Object.keys(limitedUntil).length ? { limitedUntil } : {}),
  };
}

/** The last list read for this agent, however old, without asking Hermes. */
export const knownOptions = (profile: string): { at: number; options: ProviderOption[] } | null => cache.get(profile) ?? null;

export async function providerOptions(agent: Agent, refresh = false): Promise<ProviderOption[]> {
  const hit = cache.get(agent.profile);
  if (!refresh && hit && Date.now() - hit.at < 5 * 60_000) return hit.options;
  // After saving a key or completing OAuth, let Hermes finish its fast rescan before asking for models.
  if (refresh) {
    let settleTimer: NodeJS.Timeout | undefined;
    await Promise.race([
      profileSettled(agent.profile),
      new Promise<void>((r) => { settleTimer = setTimeout(r, 3_000); settleTimer.unref?.(); }),
    ]).finally(() => clearTimeout(settleTimer));
  }
  const customBaseUrl = getSetting<string | null>(`customBaseUrl:${agent.id}`, null);
  const customModelsP = customBaseUrl
    ? keychain.get(`env/${agent.profile}/${LOCAL_MODEL_KEY}`).catch(() => null).then((k) => probeCustomModels(customBaseUrl, k))
    : Promise.resolve([] as string[]);
  const [rawRes, agyStatus, agyModels, claudeStatus, claudeModels, customModels] = await Promise.all([
    hermesClient(agent.profile).modelOptions(refresh).catch((err) => ({ __err: err, providers: [] as any[] })),
    antigravityStatus(refresh),
    antigravityModels(refresh),
    claudeCodeStatus(refresh),
    claudeCodeModels(refresh),
    customModelsP,
  ]);
  const options: ProviderOption[] = [];
  if ('__err' in rawRes && !agyStatus.installed && !claudeStatus.authenticated) throw rawRes.__err;
  for (const p of rawRes.providers ?? []) {
    if (p.slug === 'custom' || p.is_user_defined) continue;
    const a = access(String(p.slug), String(p.auth_type ?? ''));
    const stored = p.key_env ? (await keychain.has(`env/shared/${p.key_env}`)) || (await keychain.has(`env/${agent.profile}/${p.key_env}`)) : false;
    options.push({
      slug: p.slug, name: p.name ?? p.slug, authenticated: !!p.authenticated, ...a, keyEnv: p.key_env || null,
      docsUrl: PROVIDER_DOCS_URL[p.slug] ?? null,
      setupHint: p.authenticated ? null
        : SIGN_IN_PROVIDERS.has(p.slug) && p.slug !== 'solstice' ? 'Sign in under Settings → Models & AI.'
        : a.access === 'subscription-login' ? `Sign in once in Terminal: scripts/kano-hermes -p ${agent.profile} auth add ${p.slug}`
        : p.key_env ? (stored ? `${p.key_env} is stored but Hermes has not accepted it yet. Check the key, then press Refresh.` : `Add ${p.key_env} below. It is stored in the Keychain.`)
        : (p.warning ?? null),
      models: (p.models ?? []).map((m: any) => (typeof m === 'string' ? m : m.id ?? m.name)).filter(Boolean).slice(0, 400),
      totalModels: p.total_models ?? (p.models ?? []).length, isCurrent: agent.provider === p.slug,
      ...providerFacts(p),
    });
  }
  options.push({
    slug: ANTIGRAVITY_SLUG,
    name: ANTIGRAVITY_NAME,
    authenticated: agyStatus.authenticated,
    authType: 'oauth',
    access: 'subscription-login',
    keyEnv: null,
    docsUrl: PROVIDER_DOCS_URL[ANTIGRAVITY_SLUG] ?? null,
    setupHint: agyStatus.authenticated
      ? (agyStatus.account ? `Signed in as ${agyStatus.account}` : null)
      : agyStatus.installed
        ? 'Sign in with Google Antigravity directly in Settings → Models & AI → Model Providers (or right here).'
        : 'Install the Antigravity CLI (agy) on the host Mac to sign in with Google Antigravity.',
    models: agyModels.map((m) => m.id),
    totalModels: agyModels.length,
    isCurrent: agent.provider === ANTIGRAVITY_SLUG,
  });
  options.push({
    slug: CLAUDE_CODE_SLUG, name: CLAUDE_CODE_NAME, authenticated: claudeStatus.authenticated, authType: 'oauth', access: 'subscription-login', keyEnv: null,
    docsUrl: PROVIDER_DOCS_URL[CLAUDE_CODE_SLUG],
    setupHint: claudeStatus.signedIn && !claudeStatus.authenticated ? `${claudeStatus.detail} Link it under Settings → Models & AI → Model Providers.` : claudeStatus.detail,
    models: claudeModels.map((m) => m.id), totalModels: claudeModels.length, isCurrent: agent.provider === CLAUDE_CODE_SLUG,
  });
  options.sort((x, y) => Number(y.authenticated) - Number(x.authenticated) || x.name.localeCompare(y.name));
  options.push({ slug: 'custom', name: 'Local or self-hosted endpoint (OpenAI-compatible)', authenticated: true, authType: 'none', access: 'local', keyEnv: null, docsUrl: null, setupHint: 'Enter the base URL of an OpenAI-compatible server (LM Studio, Ollama, vLLM) and choose or enter a model id.', models: customModels, totalModels: customModels.length, isCurrent: agent.provider === 'custom' && agent.model !== 'kano-scripted-test' });
  if (config.testMode) options.push({ slug: 'custom', name: 'Scripted test model (TEST MODE, not an AI model)', authenticated: true, authType: 'none', access: 'test', keyEnv: null, docsUrl: null, setupHint: 'Deterministic script used by the automated tests. It runs real Hermes tools but does no reasoning.', models: ['kano-scripted-test'], totalModels: 1, isCurrent: agent.model === 'kano-scripted-test' });
  cache.set(agent.profile, { at: Date.now(), options });
  return options;
}
/** Called when a provider was signed in or out, or a key changed. */
export const onModelCacheForgotten: (() => void)[] = [];
export const forgetModelCache = () => { cache.clear(); forgetAntigravityCache(); forgetClaudeCodeCache(); onModelCacheForgotten.forEach((fn) => fn()); };

/** Check a provider/model choice against what Hermes or Antigravity can see right now. */
export async function validateModel(agent: Agent, provider: string, model: string): Promise<{ ok: boolean; warning?: string; error?: string }> {
  if (!provider || !model) return { ok: false, error: 'Choose both a provider and a model.' };
  if (provider === 'custom') return { ok: true, warning: model === 'kano-scripted-test' ? 'This is the scripted test model, not an AI model.' : 'A local endpoint cannot be checked until the first message is sent.' };
  if (provider === ANTIGRAVITY_SLUG) {
    const st = await antigravityStatus(true);
    if (!st.installed) return { ok: true, warning: 'Antigravity CLI (agy) is not installed on the host Mac yet.' };
    if (!st.authenticated) return { ok: true, warning: 'Google Antigravity is not signed in yet. Sign in under Settings → Models & AI → Model Providers.' };
    const list = await antigravityModels(true);
    if (list.length && !list.some((m) => m.id === model)) {
      return { ok: true, warning: `"${model}" is not in the ${list.length} models Antigravity currently lists.` };
    }
    return { ok: true };
  }
  if (provider === CLAUDE_CODE_SLUG) {
    const st = await claudeCodeStatus(true);
    if (!st.authenticated) return { ok: true, warning: st.signedIn ? 'Claude Code is not linked to Kanto yet. Link it under Settings → Models & AI → Model Providers.' : st.detail };
    const list = await claudeCodeModels();
    return list.length && !list.some((m) => m.id === model) ? { ok: true, warning: `"${model}" is not in the ${list.length} models Claude Code currently lists.` } : { ok: true };
  }
  let options: ProviderOption[];
  try { options = await providerOptions(agent, true); } catch (e: any) { return { ok: true, warning: `Hermes could not be asked to verify this (${String(e?.message ?? e).slice(0, 120)}).` }; }
  const p = options.find((o) => o.slug === provider);
  if (!p) return { ok: false, error: `This Hermes release has no provider called "${provider}".` };
  if (!p.authenticated) return { ok: true, warning: `${p.name} is not signed in yet, so the first message will fail until it is. ${p.setupHint ?? ''}`.trim() };
  if (p.models.length && !p.models.includes(model)) return { ok: true, warning: `"${model}" is not in the ${p.totalModels} models ${p.name} currently lists. It may still work if it is new or private.` };
  return { ok: true };
}
