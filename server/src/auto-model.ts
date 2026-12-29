import { ANTIGRAVITY_SLUG } from './antigravity.js';
import { CLAUDE_CODE_SLUG } from './claude-code.js';
import { config as env } from './config.js';
import { db, deleteSetting, getSetting, now, setSetting } from './db.js';
import { hub } from './lib/hub.js';
import { log } from './lib/log.js';
import { knownOptions, onModelCacheForgotten, providerOptions, SIGN_IN_PROVIDERS } from './models.js';
import type { Agent, AutoModelConfig, AutoModelPick, AutoModelProvider, AutoModelState, Chat, Effort, ModelGoal, ProviderOption, TaskLevel } from './types.js';
import { periodStart } from './usage.js';

/**
 * Auto: Kanto chooses the model for each message, so nobody has to.
 *
 *   1. judge the task: quick, normal or hard (judgeTask; a fast model is asked only when that is unclear)
 *   2. leave out providers that are signed out, out of allowance, failing, or unable to do the job
 *   3. take the cheapest model that is good enough, subscriptions before anything billed per use
 *   4. stay on it for the rest of the chat, because changing model throws away the provider's prompt cache
 *   5. when it fails, use the next best and leave that provider alone until its allowance resets
 *
 * The choice itself is plain rules, not a model: it costs nothing, takes no time and can say why.
 */

// ---------- settings ----------
export const DEFAULT_AUTO: AutoModelConfig = { enabled: true, goal: 'balanced', allowPaid: false, paidDailyUsd: 2, rescueFixed: true };
const GOALS: ModelGoal[] = ['save', 'balanced', 'best'];

export function getAutoConfig(): AutoModelConfig {
  const raw = getSetting<Partial<AutoModelConfig>>('auto.models', {});
  const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
  return {
    enabled: bool(raw.enabled, DEFAULT_AUTO.enabled),
    goal: GOALS.includes(raw.goal as ModelGoal) ? raw.goal as ModelGoal : DEFAULT_AUTO.goal,
    allowPaid: bool(raw.allowPaid, DEFAULT_AUTO.allowPaid),
    paidDailyUsd: typeof raw.paidDailyUsd === 'number' && Number.isFinite(raw.paidDailyUsd) ? Math.min(1000, Math.max(0, raw.paidDailyUsd)) : DEFAULT_AUTO.paidDailyUsd,
    // Whoever had switched the old fallback model off keeps it that way.
    rescueFixed: bool(raw.rescueFixed, getSetting<{ enabled?: boolean }>('models.fallback', {}).enabled !== false),
  };
}

/** Told after any change that can alter what Auto chooses. */
export const onAutoChanged: (() => void)[] = [];
const changed = () => {
  hub.emit({ type: 'changed', what: 'auto-models' });
  hub.emit({ type: 'roster' });
  onAutoChanged.forEach((fn) => fn());
};

export function setAutoConfig(patch: Partial<AutoModelConfig>): AutoModelConfig {
  setSetting('auto.models', { ...getAutoConfig(), ...Object.fromEntries(Object.entries(patch).filter(([k, v]) => k in DEFAULT_AUTO && v !== undefined)) });
  setSetting('auto.models', getAutoConfig()); // stored as it reads back, so a value of the wrong kind never sticks
  changed();
  return getAutoConfig();
}

/** An agent's own setting; null when it follows the default. */
export const getAgentAuto = (agentId: string): boolean | null => getSetting<boolean | null>(`auto.agent:${agentId}`, null);
export function setAgentAuto(agentId: string, on: boolean | null) {
  if (getAgentAuto(agentId) === on) return;
  if (on === null) deleteSetting(`auto.agent:${agentId}`); else setSetting(`auto.agent:${agentId}`, on);
  changed();
}

export const deleteAutoSettings = (agentId: string) => { deleteSetting(`auto.agent:${agentId}`); deleteSetting(`auto.route:${agentId}`); deleteSetting(`auto.wrote:${agentId}`); };

/**
 * Whether Kanto chooses this agent's model. An agent on a local model stays there unless Auto was switched on for
 * it by name: someone who runs a model at home may well not want those chats sent to a company.
 */
export function agentUsesAuto(a: { id: string; provider: string }): boolean {
  return getAgentAuto(a.id) ?? (getAutoConfig().enabled && a.provider !== 'custom');
}

/** The same for one chat, which can fix a model or switch Auto on or off for itself. */
export function chatUsesAuto(agent: { id: string; provider: string }, chat?: Pick<Chat, 'modelOverride'> | null): boolean {
  const o = chat?.modelOverride;
  if (o?.model) return false;
  if (o?.mode === 'auto' || o?.mode === 'orchestrator') return true;
  if (o?.mode === 'fixed') return false;
  return agentUsesAuto(agent);
}

// ---------- what a model is ----------
/** 1 fast and cheap, 2 everyday, 3 strong, 4 the most capable there is. */
export type Tier = 1 | 2 | 3 | 4;
const NOT_FOR_CHAT = new Set(['embedding', 'embeddings', 'embed', 'tts', 'whisper', 'image', 'images', 'imagine', 'imagen', 'banana', 'audio', 'realtime', 'transcribe', 'moderation', 'guard', 'rerank', 'video', 'veo', 'sora', 'dall', 'live', 'robotics', 'computer', 'search', 'research', 'lyria', 'aqa', 'ocr']);
const FAST = new Set(['luna', 'haiku', 'flash', 'lite', 'mini', 'nano', 'small', 'fast', 'instant', 'turbo', 'air', 'spark', '7b', '8b', '14b', '20b']);
const TOP = new Set(['astra', 'fable', 'mythos', 'ultra']);
const STRONG = new Set(['sol', 'opus', 'neon', 'pro', 'max', 'codex', 'reasoner']);
const EVERYDAY = new Set(['terra', 'sonnet', 'carbon', 'argon', 'hydrogen']);
const EFFORT_SUFFIX = /-(none|minimal|low|medium|high|xhigh)$/;
const bare = (id: string) => id.toLowerCase().split('/').pop()!.replace(/:.*$/, '');
const words = (id: string) => bare(id).replace(EFFORT_SUFFIX, '').split(/[-_.\s]+/);
const maker = (id: string) => (/^o\d/.test(bare(id)) ? 'gpt' : /gpt-oss/.test(bare(id)) ? 'gpt-oss' : bare(id).match(/^[a-z]+/)?.[0] ?? '');
export const canChat = (id: string) => !words(id).some((w) => NOT_FOR_CHAT.has(w));

/** How capable a model is, from its name; for a name Kanto does not know, its price is the best hint there is. */
export function tierOf(id: string, price?: { input: number; output: number }): Tier {
  const w = words(id);
  if (w.some((x) => FAST.has(x))) return 1;
  if (w.some((x) => TOP.has(x)) || (maker(id) === 'gpt' && w.includes('pro'))) return 4;
  if (w.some((x) => STRONG.has(x))) return 3;
  if (w.some((x) => EVERYDAY.has(x)) || !price || (!price.input && !price.output)) return 2;
  return price.output >= 25 ? 4 : price.output >= 12 ? 3 : price.output >= 2 ? 2 : 1;
}

/** "gpt-6.1-sol" is 6.01, "claude-opus-5-5" 5.05; 0 when the name has no version. Dates and sizes are not versions. */
export function versionOf(id: string): number {
  const m = bare(id).match(/(?<!\d)(\d{1,2})(?:[.-](\d{1,2}))?(?!\d|b\b)/);
  return m ? Number(m[1]) + Number(m[2] ?? 0) / 100 : 0;
}

const TIER_PRICE: Record<Tier, number> = { 1: 0.5, 2: 4, 3: 8, 4: 16 };

export interface Candidate {
  provider: string; providerName: string; model: string; tier: Tier;
  /** Provider models that carry their effort in the name (Antigravity), by effort. */
  efforts?: Partial<Record<Effort, string>>;
  billing: 'subscription' | 'paid' | 'free';
  /** Dollars per million tokens, mostly input as in a chat. Guessed from the tier when unknown. */
  price: number;
  /** 0 to 1: how much of the tightest allowance is used; null when the provider does not say. */
  used: number | null;
  reasons: boolean;
}

const billingOf = (p: ProviderOption, model: string): Candidate['billing'] => {
  if (p.access === 'subscription-login') return 'subscription';
  const price = p.pricing?.[model];
  return price && !price.input && !price.output ? 'free' : 'paid';
};

function usedShare(p: ProviderOption, model: string): number | null {
  const ws = (p.windows ?? []).filter((w) => (!w.models || w.models.some((x) => bare(model).includes(x))) && !(w.resetsAt && w.resetsAt < Date.now()));
  return ws.length ? Math.max(...ws.map((w) => w.usedPercent)) / 100 : null;
}

/** The models worth choosing between: for each provider and tier, only its newest. Claude Code is only used where the owner chose it. */
export function candidatesFrom(options: ProviderOption[]): Candidate[] {
  const out: Candidate[] = [];
  for (const p of options) {
    if (!p.authenticated || p.slug === CLAUDE_CODE_SLUG || p.slug === 'custom' || p.access === 'local' || p.access === 'test' || p.access === 'unsupported') continue;
    const listed = (p.featured?.length ? p.models.filter((m) => p.featured!.includes(m)) : p.models).filter(canChat);
    const newest = new Map<string, number>();
    for (const m of listed) newest.set(maker(m), Math.max(newest.get(maker(m)) ?? 0, Math.floor(versionOf(m))));
    const groups = new Map<string, string[]>();
    for (const m of listed) {
      if (Math.floor(versionOf(m)) < newest.get(maker(m))! - 1) continue; // superseded long ago; still listed for those who pin it
      const key = `${maker(m)}:${tierOf(m, p.pricing?.[m])}`;
      groups.set(key, [...(groups.get(key) ?? []), m]);
    }
    for (const [key, ids] of groups) {
      const rank = (m: string) => [-versionOf(m), /preview|exp|beta/.test(m) ? 1 : 0, p.pricing?.[m] ? 0 : 1, m.replace(EFFORT_SUFFIX, '').length];
      const best = ids.sort((a, b) => { const x = rank(a), y = rank(b); const i = x.findIndex((v, k) => v !== y[k]); return i < 0 ? 0 : x[i] - y[i]; })[0];
      const tier = Number(key.split(':')[1]) as Tier;
      const price = p.pricing?.[best];
      const stem = best.replace(EFFORT_SUFFIX, '');
      const variants = p.slug === ANTIGRAVITY_SLUG ? ids.filter((m) => m !== stem && m.replace(EFFORT_SUFFIX, '') === stem) : [];
      out.push({
        provider: p.slug, providerName: p.name, model: best, tier, billing: billingOf(p, best),
        price: price ? price.input * 0.75 + price.output * 0.25 : TIER_PRICE[tier], used: usedShare(p, best), reasons: !p.noReasoning?.includes(best),
        ...(variants.length ? { efforts: Object.fromEntries(variants.map((m) => [m.match(EFFORT_SUFFIX)![1], m])) } : {}),
      });
    }
  }
  return out;
}

// ---------- failures ----------
export function isQuotaOrRateLimitError(msg: string): boolean {
  return /\b429\b|RESOURCE_EXHAUSTED|quota\s+(?:reached|exceeded|exhausted|limit)|individual\s+quota|rate[\s-]*limit|too\s+many\s+requests|overloaded|capacity\s+exhausted|usage\s+limit/i.test(msg);
}
/** The provider is down or not answering (server errors, timeouts, empty replies) after Hermes's own retries. */
export function isProviderOutageError(msg: string): boolean {
  return /\b50[0234]\b|server\s+error|service\s+unavailable|bad\s+gateway|gateway\s+time-?out|didn't\s+respond\s+in\s+time|didn't\s+answer\s+after|timed?\s*out|empty\s+(?:or\s+broken\s+)?repl(?:y|ies)/i.test(msg);
}
/** A failure another provider could get past. */
export const shouldTryFallbackModel = (msg: string): boolean => isQuotaOrRateLimitError(msg) || isProviderOutageError(msg);

type FailureKind = 'quota' | 'credit' | 'model' | 'auth' | 'outage';
/** What went wrong with the provider; null when it is not the provider's fault and another model would fail too. */
export function failureKind(msg: string): FailureKind | null {
  if (/insufficient\s+(?:credit|balance|funds)|credit balance|payment required|\b402\b|billing/i.test(msg)) return 'credit';
  if (isQuotaOrRateLimitError(msg)) return 'quota';
  if (/model[^\n]{0,80}?(?:(?:not|isn't|aren't)\s+(?:found|supported|available|exist)|does(?:n't| not) exist|unsupported)|(?:unknown|invalid|unsupported)\s+model/i.test(msg)) return 'model';
  if (/\b401\b|unauthori[sz]ed|invalid[^.\n]{0,20}api[\s_-]*key|no\s+(?:\w+\s+)?credentials|not\s+(?:logged|signed)\s+in/i.test(msg)) return 'auth';
  return isProviderOutageError(msg) ? 'outage' : null;
}

/** When the provider said it would answer again, if it did. */
export function resetTimeIn(msg: string, at = Date.now()): number | null {
  const iso = msg.match(/\b20\d\d-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:?\d\d)?/);
  if (iso) { const t = Date.parse(iso[0]); if (t > at) return Math.min(t, at + 32 * 86400_000); }
  const m = msg.match(/(?:resets?|try again|retry|available)(?:\s+(?:again|after))?\s*(?:in|after)?\s*:?\s*((?:\d+(?:\.\d+)?\s*(?:d(?:ays?)?|h(?:ours?|rs?)?|m(?:in(?:ute)?s?)?|s(?:ec(?:ond)?s?)?)\b[\s,]*(?:and\s+)?)+|\d+h\d+m(?:\d+s)?|\d+m\d+(?:\.\d+)?s)/i);
  if (!m) return null;
  let ms = 0;
  for (const part of m[1].matchAll(/(\d+(?:\.\d+)?)\s*([dhms])/gi)) ms += Number(part[1]) * { d: 86400_000, h: 3600_000, m: 60_000, s: 1000 }[part[2].toLowerCase() as 'd' | 'h' | 'm' | 's'];
  return ms ? at + Math.min(ms, 32 * 86400_000) : null;
}

interface Rest { until: number; kind: FailureKind }
/** Providers ("slug") and single models ("slug/model") Auto leaves alone for now. Kept across restarts. */
const resting = (): Record<string, Rest> => Object.fromEntries(Object.entries(getSetting<Record<string, Rest>>('auto.resting', {})).filter(([, r]) => r.until > Date.now()));

/** Remember that a provider or model could not answer, so the next message does not run into the same wall. */
export function noteFailure(agent: Pick<Agent, 'profile'>, provider: string, model: string, msg: string): FailureKind | null {
  const kind = failureKind(msg);
  if (!kind || !provider || provider === 'custom') return kind;
  const option = knownOptions(agent.profile)?.options.find((o) => o.slug === provider);
  // A plan's allowance is shared by its models; a key's limits are usually per model.
  const wide = kind === 'auth' || kind === 'credit' || (kind === 'quota' && option?.access !== 'api-key-billing');
  const full = kind === 'quota' ? option?.windows?.filter((w) => w.usedPercent >= 95 && (w.resetsAt ?? 0) > Date.now()).map((w) => w.resetsAt!) ?? [] : [];
  const rest = { quota: 15, credit: 6 * 60, model: 24 * 60, auth: 30, outage: 5 }[kind] * 60_000;
  const until = Math.max((kind === 'quota' ? resetTimeIn(msg) ?? (full.length ? Math.max(...full) : 0) : 0) || Date.now() + rest, Date.now() + 30_000);
  const key = wide ? provider : `${provider}/${model}`;
  setSetting('auto.resting', { ...resting(), [key]: { until, kind } });
  log.info('auto-model', `leaving ${key} alone until ${new Date(until).toISOString()} (${kind})`);
  changed();
  return kind;
}
/** It answered: whatever kept it out is over. */
export function noteSuccess(provider: string, model: string) {
  const cur = resting();
  if (!cur[provider] && !cur[`${provider}/${model}`]) return;
  delete cur[provider]; delete cur[`${provider}/${model}`];
  setSetting('auto.resting', cur);
}
// A new sign-in or key may have fixed what was wrong with an account.
onModelCacheForgotten.push(() => {
  const cur = resting();
  const kept = Object.fromEntries(Object.entries(cur).filter(([, r]) => r.kind !== 'auth' && r.kind !== 'credit'));
  if (Object.keys(kept).length !== Object.keys(cur).length) setSetting('auto.resting', kept);
  onAutoChanged.forEach((fn) => fn());
});

let health: { at: number; bad: Map<string, number> } | null = null;
/** 0 to 1 per model: how often its runs here failed in the last two weeks for reasons that were its own. */
function failureRate(provider: string, model: string): number {
  if (!health || Date.now() - health.at > 10 * 60_000) {
    const rows = db.prepare("SELECT provider, model, status, error FROM runs WHERE ended_at>? AND provider IS NOT NULL AND status IN ('completed','failed') ORDER BY ended_at DESC LIMIT 3000").all(now() - 14 * 86400_000) as { provider: string; model: string; status: string; error: string | null }[];
    const n = new Map<string, { all: number; bad: number }>();
    for (const r of rows) {
      if (r.status === 'failed' && failureKind(r.error ?? '')) continue; // the account's or the provider's trouble, not the model's
      const k = `${r.provider}/${r.model}`;
      const c = n.get(k) ?? { all: 0, bad: 0 };
      c.all++; if (r.status === 'failed') c.bad++;
      n.set(k, c);
    }
    health = { at: Date.now(), bad: new Map([...n].filter(([, c]) => c.all >= 5).map(([k, c]) => [k, c.bad / c.all])) };
  }
  return health.bad.get(`${provider}/${model}`) ?? 0;
}

// ---------- judging the task ----------
const HARD = /\b(?:build|implement|refactor|debug|architect(?:ure)?|migrat\w+|prove|derive|optimi[sz]e|investigate|root[- ]cause|audit|in[- ]depth|deep dive|comprehensive|end[- ]to[- ]end|from scratch|research|strategy|trade-?offs?)\b/gi;
const WORK = /\b(?:analy[sz]e|compare|design|plan|review|write|draft|code|script|function|bug|fix|test|error|report|proposal|essay|contract|legal|tax|spreadsheet|calculate|summari[sz]e|explain why|step[- ]by[- ]step|create|set up|organi[sz]e|find)\b/gi;
const CARE = /\b(?:think (?:hard|carefully|deeply)|be (?:very )?thorough|take your time|very carefully)\b/i;
const CARRY_ON = /^(?:yes|yep|yeah|ok(?:ay)?|sure|continue|carry on|go(?: ahead| on)?|do (?:it|that|this|both)|please do|proceed|next|again|try again|retry|keep going|sounds good|perfect|great|both|all of them|the (?:first|second|last) one)\b[\s\S]{0,40}$/i;

/** How hard a message is, from its words. `sure` is false when a quick look by a fast model would settle it. */
export function judgeTask(text: string, o: { attachments?: boolean; previous?: TaskLevel | null } = {}): { level: TaskLevel; sure: boolean } {
  const t = text.trim();
  if (CARE.test(t)) return { level: 'hard', sure: true };
  if (t.length <= 80 && CARRY_ON.test(t)) return { level: o.previous ?? 'normal', sure: true }; // the work it refers to is the task
  const hard = new Set((t.match(HARD) ?? []).map((w) => w.toLowerCase())).size;
  const work = new Set((t.match(WORK) ?? []).map((w) => w.toLowerCase())).size;
  const steps = (t.match(/^\s*(?:[-*•]|\d+[.)])\s+\S/gm) ?? []).length;
  const score = hard * 2 + work + (steps >= 3 ? 2 : 0) + (/```/.test(t) ? 1 : 0) + (t.length > 700 ? 1 : 0) + (t.length > 2500 ? 1 : 0) + (o.attachments ? 1 : 0);
  if (score >= 5) return { level: 'hard', sure: true };
  if (score >= 3) return { level: 'normal', sure: t.length < 60 };
  // Words in other scripts are not in the lists above, so there the length says little.
  const readable = (t.match(/[a-z]/gi) ?? []).length >= t.replace(/[\s\d\p{P}\p{S}]/gu, '').length * 0.7;
  if (score === 0 && t.length <= (readable ? 100 : 25)) return { level: 'quick', sure: true };
  return { level: 'normal', sure: readable && t.length < 400 };
}

// ---------- choosing ----------
const NEED: Record<ModelGoal, Record<TaskLevel, Tier>> = {
  save: { quick: 1, normal: 1, hard: 2 },
  balanced: { quick: 1, normal: 2, hard: 3 },
  best: { quick: 2, normal: 3, hard: 4 },
};
const EFFORTS: Effort[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'];
/** Below this much left, an allowance is kept for hard work. */
const LOW = 0.8;
const GONE = 0.995;
/** How long a provider can be expected to keep a chat's prompt cached. */
export const KEEP_MODEL_MS = 60 * 60_000;

export interface PickInput {
  agent: Pick<Agent, 'id' | 'profile' | 'provider' | 'effort'>;
  options: ProviderOption[];
  level: TaskLevel;
  /** The model this chat's last reply came from, while its prompt cache is still likely to be warm. */
  last?: { provider: string; model: string } | null;
  /** "provider/model" that already failed for this message. */
  exclude?: string[];
  /** Only what Hermes itself can run: schedules, and messages with pictures. */
  hermesOnly?: boolean;
  /** A step above what the task needs, for planning a hard task. */
  extra?: number;
  /** At least this capable, whatever the goal. */
  atLeast?: Tier;
  config?: AutoModelConfig;
}

/** Also true for a plan whose login has lapsed: an agent still set to it means the owner has one, and keys must not quietly take over. */
const hasSubscription = (options: ProviderOption[]) => options.some((p) => p.authenticated && p.access === 'subscription-login' && p.slug !== CLAUDE_CODE_SLUG)
  || (db.prepare('SELECT DISTINCT provider FROM agents').all() as { provider: string }[]).some((r) => SIGN_IN_PROVIDERS.has(r.provider));

/** What was spent today through providers that bill per use, on any agent. */
export function paidToday(options: ProviderOption[]): number {
  const paid = new Map(options.filter((p) => p.access === 'api-key-billing').map((p) => [p.slug, p]));
  const rows = db.prepare("SELECT provider, model, input_tokens i, output_tokens o, cost_usd c FROM usage_events WHERE kind='model' AND at>=?").all(periodStart('day')) as { provider: string; model: string; i: number; o: number; c: number | null }[];
  return rows.reduce((sum, r) => {
    const p = paid.get(r.provider);
    if (!p) return sum;
    const price = p.pricing?.[r.model];
    return sum + (r.c ?? (price ? (r.i * price.input + r.o * price.output) / 1e6 : 0));
  }, 0);
}

/** Whether something other than a chat message may be billed to an API key now. The owner's choice for models holds for this too. */
export async function paidUseAllowed(agent: Agent): Promise<boolean> {
  const options = knownOptions(agent.profile)?.options ?? await providerOptions(agent).catch(() => [] as ProviderOption[]);
  const cfg = getAutoConfig();
  return (!hasSubscription(options) && agent.provider !== CLAUDE_CODE_SLUG) || (cfg.allowPaid && paidToday(options) < cfg.paidDailyUsd);
}

/** What stops a provider or one of its models from being used now. */
function blocked(p: ProviderOption, model: string | null, rests: Record<string, Rest>): { kind: FailureKind; until: number | null } | null {
  const r = rests[p.slug] ?? (model ? rests[`${p.slug}/${model}`] : undefined);
  if (r) return r;
  const limit = Math.max(p.limitedUntil?.['*'] ?? 0, model ? p.limitedUntil?.[model] ?? 0 : 0);
  if (limit > Date.now()) return { kind: 'quota', until: limit };
  if (model && (usedShare(p, model) ?? 0) >= GONE) return { kind: 'quota', until: Math.max(...(p.windows ?? []).filter((w) => w.usedPercent >= GONE * 100).map((w) => w.resetsAt ?? 0)) || null };
  const wide = (p.windows ?? []).filter((w) => !w.models && w.usedPercent >= GONE * 100 && !(w.resetsAt && w.resetsAt < Date.now()));
  return wide.length ? { kind: 'quota', until: Math.max(...wide.map((w) => w.resetsAt ?? 0)) || null } : null;
}

function effortFor(level: TaskLevel, own: Effort, goal: ModelGoal): Effort {
  const at = (e: Effort) => Math.max(0, EFFORTS.indexOf(e));
  if (level === 'quick') return EFFORTS[Math.min(at(own), at('low'))];
  if (level === 'hard') return EFFORTS[Math.max(at(own), at(goal === 'save' ? 'medium' : 'high'))];
  return own;
}

/** Usable models for this task, best first. */
export function rank(input: PickInput): (Candidate & { score: number; low: boolean })[] {
  const cfg = input.config ?? getAutoConfig();
  const rests = resting();
  const paidOk = !hasSubscription(input.options) || (cfg.allowPaid && paidToday(input.options) < cfg.paidDailyUsd);
  const bySlug = new Map(input.options.filter((p) => p.slug !== 'custom').map((p) => [p.slug, p]));
  const need = Math.min(4, Math.max(NEED[cfg.goal][input.level] + (input.extra ?? 0), input.atLeast ?? 1));
  return candidatesFrom(input.options)
    .filter((c) => (paidOk || c.billing !== 'paid')
      && !(input.hermesOnly && c.provider === ANTIGRAVITY_SLUG)
      && !input.exclude?.some((x) => x === `${c.provider}/${c.model}` || Object.values(c.efforts ?? {}).some((m) => x === `${c.provider}/${m}`))
      && !blocked(bySlug.get(c.provider)!, c.model, rests))
    .map((c) => {
      const low = (c.used ?? 0) >= LOW;
      // Below the need costs most, so a weaker model is used only when nothing better is left.
      const fit = c.tier < need ? (need - c.tier) * 100 : (c.tier - need) * 30;
      return {
        ...c, low,
        score: fit
          + (c.billing === 'paid' ? 1000 : 0) + (c.billing === 'free' ? 15 : 0) // free models are rate limited and often weaker than their size suggests
          + (low ? (input.level === 'hard' ? 20 : 60) : 0) + (c.used ?? 0.3) * 20
          + (input.exclude?.some((x) => x.startsWith(`${c.provider}/`)) ? 25 : 0) // what just failed there may well fail again
          + failureRate(c.provider, c.model) * 60
          + Math.min(c.price, 20) * (cfg.goal === 'save' ? 2 : cfg.goal === 'best' ? 0.2 : 1)
          - (c.provider === input.agent.provider ? 8 : 0)
          + (c.provider === ANTIGRAVITY_SLUG && input.agent.provider !== ANTIGRAVITY_SLUG ? 12 : 0), // works through its own CLI, with fewer of Kanto's tools
      };
    })
    .sort((a, b) => a.score - b.score || a.model.localeCompare(b.model));
}

const LEVEL_TEXT: Record<TaskLevel, string> = { quick: 'Quick question', normal: 'Everyday task', hard: 'Hard task' };
const BILLING_TEXT = { subscription: 'on your subscription', free: 'free', paid: 'billed per use' };

/** The model for a task, or null when nothing is signed in that could do it. */
export function pick(input: PickInput): AutoModelPick | null {
  const cfg = input.config ?? getAutoConfig();
  let ranked = rank(input);
  if (!ranked.length) return null;
  let chosen = ranked[0];
  const why = [LEVEL_TEXT[input.level]];
  const need = Math.min(4, Math.max(NEED[cfg.goal][input.level] + (input.extra ?? 0), input.atLeast ?? 1));
  const last = input.last && ranked.find((c) => c.provider === input.last!.provider && (c.model === input.last!.model || Object.values(c.efforts ?? {}).includes(input.last!.model)));
  if (last && last.tier >= Math.min(need, chosen.tier) && (!last.low || input.level === 'hard') && last.billing === chosen.billing) {
    if (last !== chosen) why.push('kept the model this chat was using');
    chosen = last;
  } else if (chosen.low && input.level === 'normal' && cfg.goal !== 'best' && need > 1 && !input.atLeast) {
    // Everything suitable is running low: a lighter model for this one, so there is something left for hard work.
    const lighter = rank({ ...input, level: 'quick' })[0];
    if (lighter && lighter.tier < chosen.tier) { why.push(`saving what is left of ${chosen.providerName}`); chosen = lighter; }
  }
  why.push(BILLING_TEXT[chosen.billing]);
  if (chosen.tier < need && need > 1 && !why.some((w) => w.startsWith('saving'))) why.push('the strongest available now');
  const effort = effortFor(input.level, input.agent.effort, cfg.goal);
  let model = chosen.model;
  if (chosen.efforts) {
    const have = Object.keys(chosen.efforts) as Effort[];
    const nearest = have.sort((a, b) => Math.abs(EFFORTS.indexOf(a) - EFFORTS.indexOf(effort)) - Math.abs(EFFORTS.indexOf(b) - EFFORTS.indexOf(effort)))[0];
    model = chosen.efforts[nearest] ?? model;
  }
  return { provider: chosen.provider, model, ...(chosen.reasons ? { effort } : {}), level: input.level, why: why.join(' · '), paid: chosen.billing === 'paid' };
}

// ---------- the provider list, without holding up a message ----------
const gaveUp = new Map<string, number>();
const refreshing = new Map<string, Promise<ProviderOption[]>>();
/** The last known list at once, refreshed behind the message's back; only the very first time is it waited for. */
export async function autoOptions(agent: Agent, waitMs = 8_000): Promise<ProviderOption[]> {
  const known = knownOptions(agent.profile);
  let p = refreshing.get(agent.profile);
  if (!p && (!known || Date.now() - known.at > 5 * 60_000)) {
    p = providerOptions(agent).finally(() => refreshing.delete(agent.profile));
    p.catch((e: any) => log.warn('auto-model', `model list for ${agent.name}: ${e?.message ?? e}`));
    refreshing.set(agent.profile, p);
  }
  if (known) return known.options;
  if ((gaveUp.get(agent.profile) ?? 0) > Date.now()) return []; // just waited in vain: later messages do not wait as well
  let t: NodeJS.Timeout | undefined;
  const found = await Promise.race([p!, new Promise<null>((res) => { t = setTimeout(() => res(null), waitMs); })]).catch(() => null).finally(() => clearTimeout(t));
  if (!found) gaveUp.set(agent.profile, Date.now() + 60_000);
  return found ?? [];
}

// ---------- schedules ----------
/**
 * Hermes runs schedules by itself, so what Auto chooses for them is written into the agent's Hermes profile: its
 * model, and Hermes's own chain of models to try after it.
 */
export interface AutoRoute { primary: { provider: string; model: string }; fallbacks: { provider: string; model: string }[]; basis: string }
export const getAutoRoute = (agentId: string): AutoRoute | null => getSetting<AutoRoute | null>(`auto.route:${agentId}`, null);

/** Works the route out again. True when it changed; it is left alone while it still holds, since each change makes Hermes re-read the profile. */
export function updateAutoRoute(agent: Agent, options: ProviderOption[]): boolean {
  const cur = getAutoRoute(agent.id);
  if (!agentUsesAuto(agent)) { if (cur) deleteSetting(`auto.route:${agent.id}`); return !!cur; }
  const ranked = rank({ agent, options, level: 'normal', hermesOnly: true });
  if (!ranked.length) return false; // nothing better is known, so what is there stays
  const cfg = getAutoConfig();
  const basis = JSON.stringify([cfg.goal, agent.provider, [...new Set(ranked.map((c) => c.provider + (c.low ? ' low' : '')))].sort()]);
  const id = (c: { provider: string; model: string }) => `${c.provider}/${c.model}`;
  const usable = new Set(ranked.map(id));
  if (cur && cur.basis === basis && usable.has(id(cur.primary))) return false;
  const [first, ...rest] = ranked;
  // Another provider first: when an allowance is gone, its other models are gone with it.
  const spare = [...rest.filter((c, i) => c.provider !== first.provider && rest.findIndex((x) => x.provider === c.provider) === i), ...rest.filter((c) => c.provider === first.provider)].slice(0, 3);
  const only = (c: Candidate) => ({ provider: c.provider, model: c.model });
  const next: AutoRoute = { primary: only(first), fallbacks: spare.map(only), basis };
  setSetting(`auto.route:${agent.id}`, next);
  return !cur || JSON.stringify([cur.primary, cur.fallbacks]) !== JSON.stringify([next.primary, next.fallbacks]);
}

/** Plain-English reason Auto could not switch to another provider after a failure, or null when the provider list is unknown. */
export function whyNoOtherProvider(options: ProviderOption[], failedProviders: string[], hermesOnly = false): string | null {
  if (!options.length) return null;
  const cfg = getAutoConfig();
  const rests = resting();
  const bySlug = new Map(options.filter((p) => p.slug !== 'custom').map((p) => [p.slug, p]));
  const failed = new Set(failedProviders);
  const others = candidatesFrom(options).filter((c) => !failed.has(c.provider));
  const usableOthers = others.filter((c) => !blocked(bySlug.get(c.provider)!, c.model, rests));
  const onlyPaid = !hasSubscription(options);
  if (!onlyPaid && usableOthers.some((c) => c.billing === 'paid' && !(hermesOnly && c.provider === ANTIGRAVITY_SLUG))) {
    return !cfg.allowPaid
      ? 'No other subscription is available; turn on "Pay per use when subscriptions run out" in Settings → Models & AI to use your API keys.'
      : `No other subscription is available, and today's pay-per-use limit ($${cfg.paidDailyUsd}) has been reached.`;
  }
  if (hermesOnly && usableOthers.some((c) => c.provider === ANTIGRAVITY_SLUG)) {
    return 'No other provider that can handle images is available right now.';
  }
  if (others.length) return 'Every other linked provider is also out of quota or unavailable right now.';
  return failed.size > 1 ? 'No other linked provider is available.' : 'No other provider is signed in to switch to.';
}

// ---------- for the settings page ----------
export function autoState(agents: Agent[], options: ProviderOption[], sample: Agent | null): AutoModelState {
  const config = getAutoConfig();
  const rests = resting();
  const onlyPaid = !hasSubscription(options);
  const paidTodayUsd = paidToday(options);
  const clock = (t: number) => (t - Date.now() < 20 * 3600_000 ? new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: env.timezone }) : new Date(t).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: env.timezone }));
  const all = candidatesFrom(options);
  const providers: AutoModelProvider[] = options.filter((p) => p.authenticated && all.some((c) => c.provider === p.slug)).map((p) => {
    const mine = all.filter((c) => c.provider === p.slug);
    const b = blocked(p, null, rests) ?? (mine.every((c) => blocked(p, c.model, rests)) ? blocked(p, mine[0].model, rests) : null);
    const billing = mine.some((c) => c.billing === 'subscription') ? 'subscription' as const : mine.some((c) => c.billing === 'paid') ? 'paid' as const : 'free' as const;
    const held = billing === 'paid' && !onlyPaid ? (!config.allowPaid ? 'Billed per use, which is switched off' : paidTodayUsd >= config.paidDailyUsd ? "Today's spending limit is reached" : null) : null;
    const wide = (p.windows ?? []).filter((w) => !w.models).sort((a, b) => b.usedPercent - a.usedPercent)[0];
    const text = b && { quota: 'Out of quota', credit: 'Out of credit', auth: 'Needs signing in again', model: 'Its models are not available to this account', outage: 'Not answering' }[b.kind];
    return {
      slug: p.slug, name: p.name, billing, usable: !b && !held,
      note: b ? `${text}${b.until ? `, tried again ${clock(b.until)}` : ''}` : held,
      usedPercent: wide ? Math.round(wide.usedPercent) : null, resetsAt: wide?.resetsAt ?? null,
    };
  });
  const example = (level: TaskLevel) => (sample ? pick({ agent: sample, options, level }) : null);
  return {
    config, providers, paidTodayUsd, onlyPaid,
    agents: Object.fromEntries(agents.map((a) => [a.id, { setting: getAgentAuto(a.id), active: agentUsesAuto(a) }])),
    examples: { quick: example('quick'), normal: example('normal'), hard: example('hard') },
  };
}
