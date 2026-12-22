import { spawn, type ChildProcess } from 'node:child_process';
import { getAgent, listAgents, updateAgent } from './agents.js';
import {
  ANTIGRAVITY_NAME,
  ANTIGRAVITY_SLUG,
  antigravityModels,
  antigravityStatus,
  cancelAntigravityLogin,
  getAntigravityLoginFlow,
  logoutAntigravity,
  startAntigravityLogin,
  submitAntigravityLoginCode,
} from './antigravity.js';
import { db, getSetting, setSetting } from './db.js';
import { hermesBin, paths } from './config.js';
import { hermes, hermesEnv, hermesInstalled } from './hermes/cli.js';
import { profileChanged } from './hermes/gateway.js';
import { touchProfileEnv } from './hermes/profiles.js';
import { hub } from './lib/hub.js';
import { newId as makeId } from './lib/ids.js';
import { log } from './lib/log.js';
import { forgetModelCache, providerOptions } from './models.js';
import type { ModelProviderEntry, ModelProviderOAuthFlow, ModelProvidersOverview, ProviderOption } from './types.js';
import { deleteEnvKey, listEnvKeys, setEnvKey } from './vault.js';

interface ProviderMeta {
  rank: number;
  name: string;
  keyEnv?: string;
  docsUrl?: string;
  oauthDevice?: boolean;
  /** True when `hermes auth add` at root HERMES_HOME shares credentials across all profiles. */
  oauthRootShared?: boolean;
}

const PROVIDER_META: Record<string, ProviderMeta> = {
  antigravity: { rank: 0, name: ANTIGRAVITY_NAME, docsUrl: 'https://antigravity.google', oauthDevice: true, oauthRootShared: true },
  anthropic: { rank: 1, name: 'Anthropic', keyEnv: 'ANTHROPIC_API_KEY', docsUrl: 'https://console.anthropic.com/settings/keys' },
  openai: { rank: 2, name: 'OpenAI', keyEnv: 'OPENAI_API_KEY', docsUrl: 'https://platform.openai.com/api-keys' },
  'openai-codex': { rank: 3, name: 'OpenAI Codex (ChatGPT)', docsUrl: 'https://chatgpt.com', oauthDevice: true, oauthRootShared: true },
  google: { rank: 4, name: 'Google Gemini', keyEnv: 'GEMINI_API_KEY', docsUrl: 'https://aistudio.google.com/apikey' },
  gemini: { rank: 4, name: 'Google Gemini', keyEnv: 'GEMINI_API_KEY', docsUrl: 'https://aistudio.google.com/apikey' },
  openrouter: { rank: 5, name: 'OpenRouter', keyEnv: 'OPENROUTER_API_KEY', docsUrl: 'https://openrouter.ai/keys' },
  xai: { rank: 6, name: 'xAI (Grok API)', keyEnv: 'XAI_API_KEY', docsUrl: 'https://console.x.ai' },
  'xai-oauth': { rank: 7, name: 'xAI (Grok Sign-In)', docsUrl: 'https://x.ai', oauthDevice: true },
  nous: { rank: 8, name: 'Nous Portal', docsUrl: 'https://portal.nousresearch.com', oauthDevice: true, oauthRootShared: true },
  deepseek: { rank: 9, name: 'DeepSeek', keyEnv: 'DEEPSEEK_API_KEY', docsUrl: 'https://platform.deepseek.com/api_keys' },
  groq: { rank: 10, name: 'Groq', keyEnv: 'GROQ_API_KEY', docsUrl: 'https://console.groq.com/keys' },
  mistral: { rank: 11, name: 'Mistral', keyEnv: 'MISTRAL_API_KEY', docsUrl: 'https://console.mistral.ai/api-keys' },
  together: { rank: 12, name: 'Together AI', keyEnv: 'TOGETHER_API_KEY', docsUrl: 'https://api.together.xyz/settings/api-keys' },
  fireworks: { rank: 13, name: 'Fireworks AI', keyEnv: 'FIREWORKS_API_KEY', docsUrl: 'https://fireworks.ai/account/api-keys' },
  perplexity: { rank: 14, name: 'Perplexity', keyEnv: 'PERPLEXITY_API_KEY', docsUrl: 'https://www.perplexity.ai/settings/api' },
  'minimax-oauth': { rank: 15, name: 'MiniMax (Sign-In)', oauthDevice: true },
  'qwen-oauth': { rank: 16, name: 'Qwen (Sign-In)', oauthDevice: true },
};

/** Fallback provider cards shown if Hermes is temporarily offline so the owner can still manage API keys. */
const FALLBACK_SLUGS = ['antigravity', 'anthropic', 'openai', 'openai-codex', 'gemini', 'openrouter', 'xai', 'deepseek', 'groq'] as const;

export const OAUTH_DEVICE_PROVIDERS = new Set(['antigravity', 'openai-codex', 'nous', 'xai-oauth', 'minimax-oauth', 'qwen-oauth']);

const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '').replace(/\r/g, '\n');
}

/**
 * Extracts the verification URL and one-time device code printed by `hermes auth add <provider> --type oauth --no-browser`.
 * Pure helper so it can be thoroughly unit-tested across Codex, Nous, xAI, and MiniMax output formats.
 */
export function parseOAuthOutput(raw: string): { verificationUrl: string | null; userCode: string | null; errorLine: string | null } {
  const clean = stripAnsi(raw);
  const lines = clean.split('\n').map((l) => l.trim()).filter(Boolean);

  // Pick the first https URL that looks like a sign-in / verification URL (skip documentation links when a login URL exists).
  const urls: string[] = [];
  for (const m of clean.matchAll(/https:\/\/[^\s<>)"'`]+/gi)) {
    const u = m[0].replace(/[.,;:!?]+$/, '');
    if (!urls.includes(u)) urls.push(u);
  }
  const verificationUrl = urls.find((u) => !/\/docs\b|github\.com/i.test(u)) ?? urls[0] ?? null;

  let userCode: string | null = null;
  // 1. Explicit "enter code: XXXX-YYYY" or "code: XXXX-YYYY"
  const explicit = clean.match(/(?:enter\s+code|user\s+code|one-time\s+code|code)\s*[:=]\s*([A-Z0-9][A-Z0-9-]{3,16})\b/i);
  if (explicit && /[0-9-]/.test(explicit[1])) {
    userCode = explicit[1].toUpperCase();
  }
  // 2. Standalone indented code line (OpenAI Codex prints `\n     ABCD-12345\n` right after the prompt).
  if (!userCode) {
    for (const line of lines) {
      if (/^[A-Z0-9]{3,6}-[A-Z0-9]{3,6}$/.test(line)) {
        userCode = line;
        break;
      }
      if (/^[A-Z0-9]{6,12}$/.test(line) && /[A-Z]/.test(line) && /[0-9]/.test(line)) {
        userCode = line;
        break;
      }
    }
  }

  // Last meaningful error line if login failed.
  const errorLine = [...lines].reverse().find((l) => /login failed|error|expired|denied|cancelled|timed out|not implemented/i.test(l)) ?? null;
  return { verificationUrl, userCode, errorLine };
}

interface ActiveFlowRecord {
  flow: ModelProviderOAuthFlow;
  child: ChildProcess | null;
  timer: NodeJS.Timeout | null;
  output: string;
  waiters: Set<() => void>;
}

const activeFlows = new Map<string, ActiveFlowRecord>();
const FLOW_TIMEOUT_MS = 5 * 60_000;

function snapshotFlow(rec: ActiveFlowRecord | undefined): ModelProviderOAuthFlow | null {
  if (!rec) return null;
  return { ...rec.flow };
}

function notifyWaiters(rec: ActiveFlowRecord) {
  for (const fn of rec.waiters) fn();
  rec.waiters.clear();
}

function cleanupProcess(rec: ActiveFlowRecord) {
  if (rec.timer) { clearTimeout(rec.timer); rec.timer = null; }
  if (rec.child && !rec.child.killed) {
    try { rec.child.kill('SIGTERM'); } catch { /* already exited */ }
  }
  rec.child = null;
}

async function refreshAllProfilesAfterAuth() {
  forgetModelCache();
  for (const a of listAgents()) {
    try {
      touchProfileEnv(a.profile);
      void profileChanged(a.profile);
    } catch (e: any) {
      log.warn('model-providers', `reload ${a.profile}: ${e?.message ?? e}`);
    }
  }
  hub.emit({ type: 'changed', what: 'vault' });
}

/** Primary agent used to inspect Hermes's provider catalog (main agent first, else first available). */
function primaryAgent() {
  const agents = listAgents();
  return agents.find((a) => a.isMain) ?? agents[0] ?? null;
}

export async function listModelProviders(refresh = false): Promise<ModelProvidersOverview> {
  const agents = listAgents();
  const envKeys = await listEnvKeys();
  const envByName = new Map<string, { present: boolean; scopes: string[] }>();
  for (const k of envKeys) {
    const cur = envByName.get(k.name) ?? { present: false, scopes: [] };
    if (k.present) cur.present = true;
    if (!cur.scopes.includes(k.scope)) cur.scopes.push(k.scope);
    envByName.set(k.name, cur);
  }

  let hermesReachable = true;
  let hermesError: string | null = null;
  let rawOptions: ProviderOption[] = [];

  const anchor = primaryAgent();
  if (anchor) {
    try {
      rawOptions = (await providerOptions(anchor, refresh)).filter((p) => p.slug !== 'custom');
    } catch (e: any) {
      hermesReachable = false;
      hermesError = String(e?.message ?? e).slice(0, 240);
    }
  } else {
    hermesReachable = false;
    hermesError = 'Create an agent first so Hermes can discover models.';
  }

  const entries: ModelProviderEntry[] = [];
  const seen = new Set<string>();

  // providerOptions() above has just asked Antigravity afresh; ask again only if it could not.
  const agyRefresh = refresh && !rawOptions.length;
  const agyStatus = await antigravityStatus(agyRefresh);
  const agyModels = agyStatus.authenticated ? await antigravityModels(agyRefresh) : [];

  for (const opt of rawOptions) {
    seen.add(opt.slug);
    const meta = PROVIDER_META[opt.slug];
    const keyEnv = opt.keyEnv ?? meta?.keyEnv ?? null;
    const envInfo = keyEnv ? envByName.get(keyEnv) : undefined;
    const isAgy = opt.slug === ANTIGRAVITY_SLUG;
    const oauthSupported = isAgy ? agyStatus.installed : OAUTH_DEVICE_PROVIDERS.has(opt.slug);
    const agentsUsing = agents
      .filter((a) => a.provider === opt.slug)
      .map((a) => ({ id: a.id, name: a.name, model: a.model }));
    const rec = activeFlows.get(opt.slug);
    entries.push({
      slug: opt.slug,
      name: opt.name || meta?.name || opt.slug,
      authenticated: isAgy ? agyStatus.authenticated : opt.authenticated,
      authType: opt.authType,
      access: opt.access,
      keyEnv,
      keyStored: !!envInfo?.present,
      keyScopes: envInfo?.scopes ?? [],
      modelsCount: isAgy ? agyModels.length : (opt.totalModels || opt.models.length),
      models: isAgy ? agyModels.map((m) => m.id) : opt.models.slice(0, 80),
      setupHint: isAgy
        ? (agyStatus.authenticated
          ? (agyStatus.account ? `Signed in as ${agyStatus.account}` : 'Signed in via Google Antigravity')
          : agyStatus.detail)
        : opt.setupHint,
      docsUrl: meta?.docsUrl ?? null,
      oauthSupported,
      agentsUsing,
      oauthFlow: isAgy ? getAntigravityLoginFlow() : snapshotFlow(rec),
    });
  }

  // If Hermes was unreachable, still surface popular providers + any stored keys so keys can be added/removed.
  if (!entries.length) {
    for (const slug of FALLBACK_SLUGS) {
      if (seen.has(slug)) continue;
      seen.add(slug);
      const meta = PROVIDER_META[slug];
      const isAgy = slug === ANTIGRAVITY_SLUG;
      const keyEnv = meta.keyEnv ?? null;
      const envInfo = keyEnv ? envByName.get(keyEnv) : undefined;
      const oauthSupported = isAgy ? agyStatus.installed : !!meta.oauthDevice;
      const agentsUsing = agents
        .filter((a) => a.provider === slug)
        .map((a) => ({ id: a.id, name: a.name, model: a.model }));
      entries.push({
        slug,
        name: meta.name,
        authenticated: isAgy ? agyStatus.authenticated : !!envInfo?.present,
        authType: oauthSupported || isAgy ? 'oauth' : 'api_key',
        access: oauthSupported || isAgy ? 'subscription-login' : 'api-key-billing',
        keyEnv,
        keyStored: !!envInfo?.present,
        keyScopes: envInfo?.scopes ?? [],
        modelsCount: isAgy ? agyModels.length : 0,
        models: isAgy ? agyModels.map((m) => m.id) : [],
        setupHint: isAgy
          ? (agyStatus.authenticated ? (agyStatus.account ? `Signed in as ${agyStatus.account}` : 'Signed in') : agyStatus.detail)
          : (oauthSupported ? null : keyEnv ? `Add ${keyEnv} below. It is stored in your Keychain.` : null),
        docsUrl: meta.docsUrl ?? null,
        oauthSupported,
        agentsUsing,
        oauthFlow: isAgy ? getAntigravityLoginFlow() : snapshotFlow(activeFlows.get(slug)),
      });
    }
  }

  entries.sort((a, b) => {
    if (a.authenticated !== b.authenticated) return Number(b.authenticated) - Number(a.authenticated);
    const ra = PROVIDER_META[a.slug]?.rank ?? 99;
    const rb = PROVIDER_META[b.slug]?.rank ?? 99;
    if (ra !== rb) return ra - rb;
    return a.name.localeCompare(b.name);
  });

  return {
    hermesReachable,
    hermesError,
    providers: entries,
    agents: agents.map((a) => ({
      id: a.id,
      name: a.name,
      profile: a.profile,
      provider: a.provider,
      model: a.model,
      status: a.status,
    })),
    envKeys,
  };
}

async function resolveKeyEnv(slug: string, explicitEnvName?: string): Promise<string> {
  if (explicitEnvName && explicitEnvName.trim()) return explicitEnvName.trim().toUpperCase();
  const meta = PROVIDER_META[slug];
  if (meta?.keyEnv) return meta.keyEnv;
  const anchor = primaryAgent();
  if (anchor) {
    try {
      const opts = await providerOptions(anchor, false);
      const match = opts.find((p) => p.slug === slug);
      if (match?.keyEnv) return match.keyEnv;
    } catch { /* ignore */ }
  }
  throw new Error(`Provider "${slug}" does not use an API key environment variable.`);
}

export async function saveProviderKey(slug: string, keyValue: string, scope = 'shared', explicitEnvName?: string): Promise<ModelProvidersOverview> {
  const keyEnv = await resolveKeyEnv(slug, explicitEnvName);
  const trimmed = keyValue.trim();
  if (trimmed.length < 8) throw new Error('Enter a valid API key (at least 8 characters).');
  await setEnvKey(keyEnv, scope || 'shared', trimmed);
  forgetModelCache();
  return listModelProviders(true);
}

export async function removeProviderKey(slug: string, scope = 'shared', explicitEnvName?: string): Promise<ModelProvidersOverview> {
  const keyEnv = await resolveKeyEnv(slug, explicitEnvName);
  await deleteEnvKey(keyEnv, scope || 'shared');
  forgetModelCache();
  return listModelProviders(true);
}

export async function startProviderOAuth(slug: string, profile?: string): Promise<ModelProviderOAuthFlow> {
  if (!OAUTH_DEVICE_PROVIDERS.has(slug)) {
    throw new Error(`In-app OAuth sign-in is not available for "${slug}".`);
  }
  if (slug === ANTIGRAVITY_SLUG) {
    return startAntigravityLogin(async () => {
      forgetModelCache();
      hub.emit({ type: 'changed', what: 'vault' });
    });
  }
  if (!hermesInstalled()) {
    throw new Error('Hermes is not installed on this host yet.');
  }

  // Cancel any prior flow for this provider before starting fresh.
  const prev = activeFlows.get(slug);
  if (prev) {
    cleanupProcess(prev);
    activeFlows.delete(slug);
  }

  const meta = PROVIDER_META[slug];
  let targetProfile: string | undefined;
  if (!meta?.oauthRootShared) {
    const agents = listAgents();
    if (profile) {
      const found = agents.find((a) => a.profile === profile);
      if (!found) throw new Error('Unknown agent profile.');
      targetProfile = found.profile;
    } else {
      targetProfile = primaryAgent()?.profile;
    }
  }

  const args = [
    ...(targetProfile ? ['-p', targetProfile] : []),
    'auth', 'add', slug, '--type', 'oauth', '--no-browser',
  ];

  const rec: ActiveFlowRecord = {
    flow: {
      id: makeId('oauth'),
      slug,
      status: 'starting',
      verificationUrl: null,
      userCode: null,
      message: `Starting ${meta?.name ?? slug} sign-in…`,
      startedAt: Date.now(),
      finishedAt: null,
    },
    child: null,
    timer: null,
    output: '',
    waiters: new Set(),
  };
  activeFlows.set(slug, rec);

  const child = spawn(hermesBin, args, {
    env: hermesEnv({ PYTHONUNBUFFERED: '1' }),
    cwd: paths.home,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  rec.child = child;

  const onChunk = (chunk: string) => {
    rec.output = (rec.output + chunk).slice(-16_000);
    const parsed = parseOAuthOutput(rec.output);
    let updated = false;
    if (parsed.verificationUrl && !rec.flow.verificationUrl) {
      rec.flow.verificationUrl = parsed.verificationUrl;
      updated = true;
    }
    if (parsed.userCode && !rec.flow.userCode) {
      rec.flow.userCode = parsed.userCode;
      updated = true;
    }
    if ((rec.flow.verificationUrl || rec.flow.userCode) && rec.flow.status === 'starting') {
      rec.flow.status = 'waiting';
      rec.flow.message = rec.flow.userCode
        ? 'Open the link below and enter the code to finish signing in.'
        : 'Open the link below in your browser to finish signing in.';
      updated = true;
    }
    if (updated) notifyWaiters(rec);
  };

  child.stdout?.setEncoding('utf8').on('data', onChunk);
  child.stderr?.setEncoding('utf8').on('data', onChunk);

  child.on('error', (err) => {
    if (rec.flow.status === 'cancelled') return;
    rec.flow.status = 'failed';
    rec.flow.message = `Could not start Hermes sign-in: ${err.message}`;
    rec.flow.finishedAt = Date.now();
    cleanupProcess(rec);
    notifyWaiters(rec);
  });

  child.on('close', async (code) => {
    if (rec.timer) { clearTimeout(rec.timer); rec.timer = null; }
    rec.child = null;
    if (rec.flow.status === 'cancelled') {
      notifyWaiters(rec);
      return;
    }
    if (code === 0) {
      // Nous writes a shared token store at root; import it into each agent profile so all agents see it immediately.
      if (slug === 'nous') {
        for (const a of listAgents()) {
          await hermes(['auth', 'add', 'nous', '--type', 'oauth', '--no-browser'], { profile: a.profile, timeoutMs: 20_000 });
        }
      }
      await refreshAllProfilesAfterAuth();
      rec.flow.status = 'succeeded';
      rec.flow.message = `${meta?.name ?? slug} is connected and ready to use.`;
      rec.flow.finishedAt = Date.now();
    } else {
      const parsed = parseOAuthOutput(rec.output);
      rec.flow.status = 'failed';
      rec.flow.message = parsed.errorLine || `Sign-in exited with code ${code ?? 1}.`;
      rec.flow.finishedAt = Date.now();
    }
    notifyWaiters(rec);
  });

  rec.timer = setTimeout(() => {
    if (rec.flow.status === 'starting' || rec.flow.status === 'waiting') {
      rec.flow.status = 'failed';
      rec.flow.message = 'Sign-in timed out after 5 minutes. Start again to get a fresh code.';
      rec.flow.finishedAt = Date.now();
      cleanupProcess(rec);
      notifyWaiters(rec);
    }
  }, FLOW_TIMEOUT_MS);

  // Wait briefly (up to 6s) so the response already includes the verification URL and device code when ready.
  await new Promise<void>((resolve) => {
    if (rec.flow.verificationUrl || rec.flow.status === 'succeeded' || rec.flow.status === 'failed') {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(t);
      rec.waiters.delete(done);
      resolve();
    };
    const t = setTimeout(done, 6000);
    rec.waiters.add(done);
  });

  return snapshotFlow(rec)!;
}

export function getProviderOAuthStatus(slug: string): ModelProviderOAuthFlow | null {
  if (slug === ANTIGRAVITY_SLUG) return getAntigravityLoginFlow();
  return snapshotFlow(activeFlows.get(slug));
}

export async function submitProviderOAuthCode(slug: string, code: string): Promise<ModelProviderOAuthFlow> {
  if (slug === ANTIGRAVITY_SLUG) {
    const flow = await submitAntigravityLoginCode(code);
    if (flow.status === 'succeeded') {
      forgetModelCache();
      hub.emit({ type: 'changed', what: 'vault' });
    }
    return flow;
  }
  throw new Error(`Provider "${slug}" does not accept a pasted authorization code.`);
}

export function cancelProviderOAuth(slug: string): { ok: boolean } {
  if (slug === ANTIGRAVITY_SLUG) return cancelAntigravityLogin();
  const rec = activeFlows.get(slug);
  if (!rec) return { ok: true };
  rec.flow.status = 'cancelled';
  rec.flow.message = 'Sign-in cancelled.';
  rec.flow.finishedAt = Date.now();
  cleanupProcess(rec);
  activeFlows.delete(slug);
  return { ok: true };
}

export async function disconnectProviderOAuth(slug: string): Promise<ModelProvidersOverview> {
  if (!OAUTH_DEVICE_PROVIDERS.has(slug)) {
    throw new Error(`Provider "${slug}" is not an OAuth provider.`);
  }
  if (slug === ANTIGRAVITY_SLUG) {
    await logoutAntigravity();
    forgetModelCache();
    hub.emit({ type: 'changed', what: 'vault' });
    return listModelProviders(true);
  }
  cancelProviderOAuth(slug);
  if (hermesInstalled()) {
    await hermes(['auth', 'logout', slug], { timeoutMs: 20_000 });
    for (const a of listAgents()) {
      await hermes(['auth', 'logout', slug], { profile: a.profile, timeoutMs: 20_000 });
    }
  }
  await refreshAllProfilesAfterAuth();
  return listModelProviders(true);
}

export async function assignProviderModel(agentId: string, provider: string, model: string): Promise<ModelProvidersOverview> {
  if (!provider.trim() || !model.trim()) throw new Error('Choose both a provider and a model.');
  const targets = agentId === 'all' ? listAgents() : [getAgent(agentId)].filter((a): a is NonNullable<typeof a> => !!a);
  if (!targets.length) throw new Error('Agent not found.');
  for (const a of targets) {
    await updateAgent(a.id, { provider: provider.trim(), model: model.trim() });
  }
  forgetModelCache();
  return listModelProviders(false);
}

// ---------- Automatic Model Fallback on Quota / Rate-Limit ----------

export interface FallbackModelConfig {
  enabled: boolean;
  /** 'auto' picks the next healthy connected provider automatically; otherwise a specific provider slug. */
  provider: string;
  model: string;
  effort?: string;
}

const DEFAULT_FALLBACK: FallbackModelConfig = {
  enabled: true,
  provider: 'auto',
  model: '',
  effort: 'medium',
};

export function getFallbackModel(): FallbackModelConfig {
  const raw = getSetting<Partial<FallbackModelConfig>>('models.fallback', {});
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_FALLBACK.enabled,
    provider: typeof raw.provider === 'string' && raw.provider.trim() ? raw.provider.trim() : 'auto',
    model: typeof raw.model === 'string' ? raw.model.trim() : '',
    effort: typeof raw.effort === 'string' && raw.effort.trim() ? raw.effort.trim() : 'medium',
  };
}

export function setFallbackModel(patch: Partial<FallbackModelConfig>): FallbackModelConfig {
  const cur = getFallbackModel();
  const next: FallbackModelConfig = {
    enabled: typeof patch.enabled === 'boolean' ? patch.enabled : cur.enabled,
    provider: typeof patch.provider === 'string' && patch.provider.trim() ? patch.provider.trim() : cur.provider,
    model: typeof patch.model === 'string' ? patch.model.trim() : cur.model,
    effort: typeof patch.effort === 'string' && patch.effort.trim() ? patch.effort.trim() : cur.effort,
  };
  setSetting('models.fallback', next);
  hub.emit({ type: 'changed', what: 'vault' });
  return next;
}

export function isQuotaOrRateLimitError(msg: string): boolean {
  return /\b429\b|RESOURCE_EXHAUSTED|quota\s+(?:reached|exceeded|limit)|individual\s+quota|rate[\s-]*limit|too\s+many\s+requests|overloaded|capacity\s+exhausted|usage\s+limit/i.test(msg);
}

/** The provider is down or not answering (server errors, timeouts, empty replies) after Hermes's own retries. */
export function isProviderOutageError(msg: string): boolean {
  return /\b50[0234]\b|server\s+error|service\s+unavailable|bad\s+gateway|gateway\s+time-?out|didn't\s+respond\s+in\s+time|didn't\s+answer\s+after|timed?\s*out|empty\s+(?:or\s+broken\s+)?repl(?:y|ies)/i.test(msg);
}

/** A failure another provider could get past: worth retrying once on the fallback model. */
export function shouldTryFallbackModel(msg: string): boolean {
  return isQuotaOrRateLimitError(msg) || isProviderOutageError(msg);
}

/**
 * Picks a working fallback provider+model when the primary hits quota or rate limits.
 * Returns null if fallback is disabled or no alternate connected provider/model is available.
 */
export async function pickFallbackFor(currentProvider: string, currentModel: string): Promise<{ provider: string; model: string; effort?: string } | null> {
  const cfg = getFallbackModel();
  if (!cfg.enabled) return null;
  const curProv = currentProvider.trim().toLowerCase();
  const curMod = currentModel.trim().toLowerCase();

  if (cfg.provider !== 'auto' && cfg.model) {
    if (cfg.provider.toLowerCase() === curProv && cfg.model.toLowerCase() === curMod) return null;
    return { provider: cfg.provider, model: cfg.model, effort: cfg.effort };
  }

  // Auto mode: find the highest-ranked connected provider that differs from the failing one.
  const overview = await listModelProviders(false).catch(() => null);
  if (!overview) return null;
  for (const p of overview.providers) {
    if (!p.authenticated) continue;
    if (p.slug.toLowerCase() === curProv) continue;
    const candidate = p.models[0];
    if (candidate) return { provider: p.slug, model: candidate, effort: cfg.effort };
  }
  return null;
}
