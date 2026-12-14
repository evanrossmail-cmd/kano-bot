import { ANTIGRAVITY_NAME, ANTIGRAVITY_SLUG, antigravityModels, antigravityStatus, forgetAntigravityCache } from './antigravity.js';
import { config } from './config.js';
import { hermesClient } from './hermes/client.js';
import { keychain } from './lib/keychain.js';
import type { Agent, ProviderOption } from './types.js';

/**
 * Providers and models come from Hermes itself (GET /api/model/options): the
 * list reflects the providers this Hermes release supports and, for each, the
 * model ids it can currently discover. Kano does not ship its own model list.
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

function access(authType: string): Pick<ProviderOption, 'authType' | 'access'> {
  if (authType === 'api_key') return { authType: 'api_key', access: 'api-key-billing' };
  if (/oauth|device|external/.test(authType)) return { authType: 'oauth', access: 'subscription-login' };
  if (authType === 'none') return { authType: 'none', access: 'local' };
  return { authType: 'other', access: 'api-key-billing' };
}

export async function providerOptions(agent: Agent, refresh = false): Promise<ProviderOption[]> {
  const hit = cache.get(agent.profile);
  if (!refresh && hit && Date.now() - hit.at < 5 * 60_000) return hit.options;
  const [rawRes, agyStatus, agyModels] = await Promise.all([
    hermesClient(agent.profile).modelOptions(refresh).catch((err) => ({ __err: err, providers: [] as any[] })),
    antigravityStatus(refresh),
    antigravityModels(refresh),
  ]);
  const options: ProviderOption[] = [];
  if ('__err' in rawRes && !agyStatus.installed) throw rawRes.__err;
  for (const p of rawRes.providers ?? []) {
    if (p.slug === 'custom' || p.is_user_defined) continue;
    const a = access(String(p.auth_type ?? ''));
    const stored = p.key_env ? (await keychain.has(`env/shared/${p.key_env}`)) || (await keychain.has(`env/${agent.profile}/${p.key_env}`)) : false;
    options.push({
      slug: p.slug, name: p.name ?? p.slug, authenticated: !!p.authenticated, ...a, keyEnv: p.key_env || null,
      setupHint: p.authenticated ? null
        : p.slug === 'openai-codex' ? 'Sign in once for all Kano agents on the host Mac: ~/Kano-live/scripts/kano-hermes auth add openai-codex --type oauth'
        : a.access === 'subscription-login' ? `Sign in once in Terminal: scripts/kano-hermes -p ${agent.profile} auth add ${p.slug}`
        : p.key_env ? (stored ? `${p.key_env} is stored but Hermes has not accepted it yet. Check the key, then press Refresh.` : `Add ${p.key_env} below. It is stored in the Keychain.`)
        : (p.warning ?? null),
      models: (p.models ?? []).map((m: any) => (typeof m === 'string' ? m : m.id ?? m.name)).filter(Boolean).slice(0, 400),
      totalModels: p.total_models ?? (p.models ?? []).length, isCurrent: agent.provider === p.slug,
    });
  }
  options.push({
    slug: ANTIGRAVITY_SLUG,
    name: ANTIGRAVITY_NAME,
    authenticated: agyStatus.authenticated,
    authType: 'oauth',
    access: 'subscription-login',
    keyEnv: null,
    setupHint: agyStatus.authenticated
      ? (agyStatus.account ? `Signed in as ${agyStatus.account}` : null)
      : agyStatus.installed
        ? 'Sign in with Google Antigravity directly in Settings → Models & AI → Model Providers (or right here).'
        : 'Install the Antigravity CLI (agy) on the host Mac to sign in with Google Antigravity.',
    models: agyModels.map((m) => m.id),
    totalModels: agyModels.length,
    isCurrent: agent.provider === ANTIGRAVITY_SLUG,
  });
  options.sort((x, y) => Number(y.authenticated) - Number(x.authenticated) || x.name.localeCompare(y.name));
  options.push({ slug: 'custom', name: 'Local or self-hosted endpoint (OpenAI-compatible)', authenticated: true, authType: 'none', access: 'local', keyEnv: null, setupHint: 'Enter the base URL of an OpenAI-compatible server (LM Studio, Ollama, vLLM) and the model id it serves.', models: [], totalModels: 0, isCurrent: agent.provider === 'custom' && agent.model !== 'kano-scripted-test' });
  if (config.testMode) options.push({ slug: 'custom', name: 'Scripted test model (TEST MODE, not an AI model)', authenticated: true, authType: 'none', access: 'test', keyEnv: null, setupHint: 'Deterministic script used by the automated tests. It runs real Hermes tools but does no reasoning.', models: ['kano-scripted-test'], totalModels: 1, isCurrent: agent.model === 'kano-scripted-test' });
  cache.set(agent.profile, { at: Date.now(), options });
  return options;
}
export const forgetModelCache = () => { cache.clear(); forgetAntigravityCache(); };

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
  let options: ProviderOption[];
  try { options = await providerOptions(agent, true); } catch (e: any) { return { ok: true, warning: `Hermes could not be asked to verify this (${String(e?.message ?? e).slice(0, 120)}).` }; }
  const p = options.find((o) => o.slug === provider);
  if (!p) return { ok: false, error: `This Hermes release has no provider called "${provider}".` };
  if (!p.authenticated) return { ok: true, warning: `${p.name} is not signed in yet, so the first message will fail until it is. ${p.setupHint ?? ''}`.trim() };
  if (p.models.length && !p.models.includes(model)) return { ok: true, warning: `"${model}" is not in the ${p.totalModels} models ${p.name} currently lists. It may still work if it is new or private.` };
  return { ok: true };
}
