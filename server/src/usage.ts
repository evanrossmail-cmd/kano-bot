import { config } from './config.js';
import { db, getSetting, now, setSetting } from './db.js';
import type { HermesRuntime, HermesSession, HermesUsage } from './hermes/client.js';
import { hub } from './lib/hub.js';
import { newId } from './lib/ids.js';
import { notify } from './notifications.js';
import type { Agent, Budget, OrchestratorUsageBucket, OrchestratorUsageSummary, UsageBasis, UsageBreakdown, UsagePoint, UsageReport } from './types.js';

/**
 * Usage ledger. Every figure carries where it came from:
 *
 *   provider-reported  token counts returned by the model provider and recorded by Hermes;
 *                      a cost only when the provider itself reported one
 *   estimated          a cost Hermes (model pricing tables) or Kanto (a rate you entered) worked out
 *   measured           durations Kanto timed itself (voice calls, computer runtime)
 *   unavailable        no trustworthy number exists; shown as such, never as zero
 *
 * All money is stored in US dollars, the currency providers price in. It is
 * shown in pounds only when you have entered a conversion rate, and the rate
 * and its source are displayed next to the totals.
 */

// ---------- time zone helpers ----------
const tzFmtCache = new Map<string, Intl.DateTimeFormat>();
function tzFmt(tz: string): Intl.DateTimeFormat {
  let fmt = tzFmtCache.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
    tzFmtCache.set(tz, fmt);
  }
  return fmt;
}
function tzParts(ts: number, tz = config.timezone) {
  const p = Object.fromEntries(tzFmt(tz).formatToParts(new Date(ts)).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, min: +p.minute, s: +p.second };
}
/** UTC timestamp of local midnight on the given calendar day in the configured zone (handles BST/GMT changes). */
export function zonedMidnight(y: number, m: number, d: number, tz = config.timezone): number {
  let guess = Date.UTC(y, m - 1, d);
  for (let i = 0; i < 3; i++) {
    const p = tzParts(guess, tz);
    const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s);
    guess -= asUtc - Date.UTC(y, m - 1, d);
  }
  return guess;
}
export function periodStart(period: 'day' | 'month', ts = now()): number {
  const p = tzParts(ts);
  return zonedMidnight(p.y, p.m, period === 'month' ? 1 : p.d);
}
export const dayKey = (ts: number) => { const p = tzParts(ts); return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`; };

// ---------- recording ----------
interface UsageRow { kind: 'model' | 'voice' | 'computer' | 'service'; agentId?: string | null; chatId?: string | null; runId?: string | null; taskLabel?: string | null; provider?: string | null; model?: string | null; inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number; seconds?: number; costUsd?: number | null; costBasis: UsageBasis; meta?: unknown }

export function recordUsage(u: UsageRow) {
  db.prepare(
    `INSERT INTO usage_events(id,at,kind,agent_id,chat_id,run_id,task_label,provider,model,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,seconds,cost_usd,cost_basis,meta)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(newId('use'), now(), u.kind, u.agentId ?? null, u.chatId ?? null, u.runId ?? null, u.taskLabel ?? null, u.provider ?? null, u.model ?? null, u.inputTokens ?? 0, u.outputTokens ?? 0, u.cacheReadTokens ?? 0, u.cacheWriteTokens ?? 0, u.seconds ?? 0, u.costUsd ?? null, u.costBasis, u.meta ? JSON.stringify(u.meta) : null);
  hub.emit({ type: 'changed', what: 'usage' });
  checkBudgets(u.agentId ?? null);
}

const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/**
 * Books one run's model usage. Token counts are the difference between Hermes's
 * session totals before and after the run (what the provider reported), falling
 * back to the run's own usage event. Cost comes from Hermes: the provider's
 * figure when there is one, else Hermes's price-table estimate, else unavailable.
 */
export function recordModelUsage(a: {
  run: any;
  agent: Agent;
  before: HermesSession | null;
  after: HermesSession | null;
  eventUsage?: HermesUsage;
  runtime?: HermesRuntime;
  orchestrator?: { role: 'executor'; plannerProvider?: string | null; plannerModel?: string | null } | null;
}) {
  const d = (k: keyof HermesSession) => (a.after ? n(a.after[k]) - n(a.before?.[k]) : 0);
  let inputTokens = d('input_tokens'), outputTokens = d('output_tokens'), cacheRead = d('cache_read_tokens'), cacheWrite = d('cache_write_tokens');
  if (inputTokens + outputTokens <= 0 && a.eventUsage) {
    inputTokens = n(a.eventUsage.input_tokens); outputTokens = n(a.eventUsage.output_tokens);
    cacheRead = n(a.eventUsage.cache_read_tokens); cacheWrite = n(a.eventUsage.cache_write_tokens);
  }
  const provider = a.runtime?.provider || a.run.provider || a.agent.provider || null;
  const model = a.runtime?.model || a.run.model || a.after?.model || a.agent.model || null;
  let costUsd: number | null = null;
  let costBasis: UsageBasis = 'unavailable';
  if (a.after && typeof a.after.actual_cost_usd === 'number') {
    costUsd = Math.max(0, a.after.actual_cost_usd - n(a.before?.actual_cost_usd)); costBasis = 'provider-reported';
  } else if (a.after && typeof a.after.estimated_cost_usd === 'number' && a.after.cost_status !== 'unknown') {
    const delta = Math.max(0, a.after.estimated_cost_usd - n(a.before?.estimated_cost_usd));
    // Hermes reports 0 for models it has no price for; that is "unknown", not "free".
    if (delta > 0 || a.after.cost_status === 'included') { costUsd = delta; costBasis = 'estimated'; }
  }
  const task = a.run.task_id ? (db.prepare('SELECT title FROM tasks WHERE id=?').get(a.run.task_id) as any)?.title : null;
  const meta: Record<string, unknown> = { hermesCostStatus: a.after?.cost_status ?? null };
  if (a.orchestrator) {
    meta.orchestratorRole = a.orchestrator.role;
    if (a.orchestrator.plannerProvider) meta.plannerProvider = a.orchestrator.plannerProvider;
    if (a.orchestrator.plannerModel) meta.plannerModel = a.orchestrator.plannerModel;
  }
  if (inputTokens + outputTokens > 0 || costUsd) {
    recordUsage({ kind: 'model', agentId: a.agent.id, chatId: a.run.chat_id, runId: a.run.id, taskLabel: task ?? originLabel(a.run.origin), provider, model, inputTokens, outputTokens, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite, costUsd, costBasis, meta });
  }
  return { provider, model, inputTokens, outputTokens, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite };
}

/** Books one planning or reviewing pass for a hard task. */
export function recordOrchestratorTurnUsage(a: Omit<Parameters<typeof recordSideTurnUsage>[0], 'label' | 'meta'> & { role: 'planner' | 'reviewer' }) {
  recordSideTurnUsage({ ...a, label: a.role === 'planner' ? 'Planning hard tasks' : 'Reviewing failures', meta: { orchestratorRole: a.role } });
}

/** Books a one-off turn outside any chat session (a planner pass, a research thread, a side question): its session totals are its own. */
export function recordSideTurnUsage(a: {
  label: string;
  meta?: Record<string, unknown>;
  agentId: string;
  chatId?: string | null;
  runId?: string | null;
  provider?: string | null;
  model?: string | null;
  session?: HermesSession | null;
  eventUsage?: HermesUsage;
}) {
  let inputTokens = n(a.session?.input_tokens);
  let outputTokens = n(a.session?.output_tokens);
  let cacheRead = n(a.session?.cache_read_tokens);
  let cacheWrite = n(a.session?.cache_write_tokens);
  if (inputTokens + outputTokens <= 0 && a.eventUsage) {
    inputTokens = n(a.eventUsage.input_tokens);
    outputTokens = n(a.eventUsage.output_tokens);
    cacheRead = n(a.eventUsage.cache_read_tokens);
    cacheWrite = n(a.eventUsage.cache_write_tokens);
  }
  let costUsd: number | null = null;
  let costBasis: UsageBasis = 'unavailable';
  if (a.session && typeof a.session.actual_cost_usd === 'number') {
    costUsd = Math.max(0, a.session.actual_cost_usd);
    costBasis = 'provider-reported';
  } else if (a.session && typeof a.session.estimated_cost_usd === 'number' && a.session.cost_status !== 'unknown') {
    if (a.session.estimated_cost_usd > 0 || a.session.cost_status === 'included') {
      costUsd = Math.max(0, a.session.estimated_cost_usd);
      costBasis = 'estimated';
    }
  }
  if (inputTokens + outputTokens > 0 || costUsd) {
    recordUsage({
      kind: 'model',
      agentId: a.agentId,
      chatId: a.chatId ?? null,
      runId: a.runId ?? null,
      taskLabel: a.label,
      provider: a.provider ?? null,
      model: a.model ?? a.session?.model ?? null,
      inputTokens,
      outputTokens,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
      costUsd,
      costBasis,
      meta: { ...a.meta, hermesCostStatus: a.session?.cost_status ?? null },
    });
  }
}

const originLabel = (o: string) => ({ chat: 'Chat', voice: 'Voice requests', routine: 'Routines', agent: 'Agent requests', card: 'Card actions', experiment: 'Experiments', feed: 'Feed', system: 'System' } as Record<string, string>)[o] ?? o;

/** A finished voice call. Duration is measured; cost is an estimate from the per-minute rate you entered, if any. */
export function recordVoice(agentId: string, chatId: string | null, seconds: number, model: string, provider: 'xai' | 'openai' = 'xai') {
  const rate = getSetting<number | null>('usage.voiceUsdPerMinute', null);
  recordUsage({ kind: 'voice', agentId, chatId, provider, model, seconds, costUsd: rate == null ? null : (seconds / 60) * rate, costBasis: rate == null ? 'unavailable' : 'estimated', taskLabel: 'Voice calls' });
}

/** Computer runtime between two observed states. Only billed cloud computers incur cost. */
export function recordComputer(seconds: number, providerId: 'local' | 'orgo' = 'orgo') {
  if (seconds <= 0 || providerId !== 'orgo') return;
  const rate = getSetting<number | null>('usage.computerUsdPerHour', null);
  recordUsage({ kind: 'computer', provider: 'orgo', seconds, costUsd: rate == null ? null : (seconds / 3600) * rate, costBasis: rate == null ? 'unavailable' : 'estimated', taskLabel: 'Cloud computer' });
}

// ---------- budgets ----------
export function listBudgets(): Budget[] {
  const rows = db.prepare('SELECT * FROM budgets ORDER BY created_at').all() as any[];
  if (!rows.length) return [];
  const dayFrom = periodStart('day');
  const monthFrom = periodStart('month');
  const earliest = Math.min(dayFrom, monthFrom);
  const agg = db
    .prepare('SELECT agent_id, COALESCE(SUM(CASE WHEN at>=? THEN cost_usd ELSE 0 END), 0) AS day_sum, COALESCE(SUM(CASE WHEN at>=? THEN cost_usd ELSE 0 END), 0) AS month_sum FROM usage_events WHERE at>=? AND cost_usd IS NOT NULL GROUP BY agent_id')
    .all(dayFrom, monthFrom, earliest) as { agent_id: string | null; day_sum: number; month_sum: number }[];
  let allDay = 0;
  let allMonth = 0;
  const agentDay = new Map<string, number>();
  const agentMonth = new Map<string, number>();
  for (const r of agg) {
    allDay += r.day_sum;
    allMonth += r.month_sum;
    if (r.agent_id) {
      agentDay.set(r.agent_id, r.day_sum);
      agentMonth.set(r.agent_id, r.month_sum);
    }
  }
  return rows.map((b) => {
    const s = b.scope === 'agent' && b.agent_id
      ? (b.period === 'day' ? agentDay.get(b.agent_id) ?? 0 : agentMonth.get(b.agent_id) ?? 0)
      : (b.period === 'day' ? allDay : allMonth);
    return { id: b.id, scope: b.scope, agentId: b.agent_id, period: b.period, limitUsd: b.limit_usd, warnAt: b.warn_at, action: b.action, spentUsd: s, state: s >= b.limit_usd ? 'exceeded' : s >= b.limit_usd * b.warn_at ? 'warning' : 'ok' };
  });
}
export function saveBudget(b: { id?: string; scope: 'all' | 'agent'; agentId?: string | null; period: 'day' | 'month'; limitUsd: number; warnAt?: number; action: 'warn' | 'stop' }) {
  const id = b.id ?? newId('bud');
  // A new limit is worth a new warning, even in the same day or month.
  const warned = getSetting<Record<string, string>>('usage.budgetWarned', {});
  const old = db.prepare('SELECT limit_usd, warn_at, period FROM budgets WHERE id=?').get(id) as { limit_usd: number; warn_at: number; period: string } | undefined;
  if (warned[id] && old && (old.limit_usd !== b.limitUsd || old.period !== b.period || (b.warnAt !== undefined && old.warn_at !== b.warnAt))) {
    delete warned[id];
    setSetting('usage.budgetWarned', warned);
  }
  db.prepare('INSERT INTO budgets(id,scope,agent_id,period,limit_usd,warn_at,action,created_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET scope=excluded.scope, agent_id=excluded.agent_id, period=excluded.period, limit_usd=excluded.limit_usd, warn_at=excluded.warn_at, action=excluded.action')
    .run(id, b.scope, b.scope === 'agent' ? b.agentId ?? null : null, b.period, Math.max(0, b.limitUsd), Math.min(1, Math.max(0.1, b.warnAt ?? 0.8)), b.action, now());
  hub.emit({ type: 'changed', what: 'usage' });
  return id;
}
export function deleteBudget(id: string) { db.prepare('DELETE FROM budgets WHERE id=?').run(id); hub.emit({ type: 'changed', what: 'usage' }); }

function checkBudgets(agentId: string | null) {
  const warned = getSetting<Record<string, string>>('usage.budgetWarned', {}); // stored, so that a restart does not warn again
  for (const b of listBudgets()) {
    if (b.scope === 'agent' && b.agentId !== agentId) continue;
    if (b.state === 'ok') continue;
    const key = `${b.state}:${periodStart(b.period)}`;
    if (warned[b.id] === key) continue;
    warned[b.id] = key;
    setSetting('usage.budgetWarned', warned);
    const what = `${b.period === 'day' ? "today's" : "this month's"} ${b.scope === 'agent' ? 'agent ' : ''}budget of $${b.limitUsd.toFixed(2)}`;
    notify({ kind: 'budget', agentId: b.agentId, text: b.state === 'exceeded' ? `Recorded and estimated spend ($${b.spentUsd.toFixed(2)}) has passed ${what}.${b.action === 'stop' ? ' New runs are being held.' : ''}` : `Recorded and estimated spend ($${b.spentUsd.toFixed(2)}) is close to ${what}.` });
  }
}
/** A reason to refuse a new run, when a "stop" budget has been passed. Based on recorded and estimated spend, not a bill. */
export function budgetStop(agentId: string): string | null {
  for (const b of listBudgets()) {
    if (b.action !== 'stop' || b.state !== 'exceeded') continue;
    if (b.scope === 'agent' && b.agentId !== agentId) continue;
    return `Held by your ${b.period === 'day' ? 'daily' : 'monthly'} budget: recorded and estimated spend is $${b.spentUsd.toFixed(2)} against a limit of $${b.limitUsd.toFixed(2)}. Raise or remove the budget in Settings → Usage to continue.`;
  }
  return null;
}

// ---------- reporting ----------
export function usageReport(days: number, agentNames: Map<string, string>): UsageReport {
  const to = now();
  const today = tzParts(to);
  const from = zonedMidnight(today.y, today.m, today.d - (days - 1));
  const rows = db.prepare('SELECT * FROM usage_events WHERE at>=? ORDER BY at').all(from) as any[];
  const series = new Map<string, UsagePoint>();
  for (let i = 0; i < days; i++) {
    const k = dayKey(zonedMidnight(today.y, today.m, today.d - (days - 1) + i) + 12 * 3600_000);
    series.set(k, { bucket: k, inputTokens: 0, outputTokens: 0, costUsd: 0, voiceSeconds: 0, computerSeconds: 0, runs: 0 });
  }
  const groups = { agent: new Map<string, UsageBreakdown>(), model: new Map<string, UsageBreakdown>(), kind: new Map<string, UsageBreakdown>(), task: new Map<string, UsageBreakdown>() };
  const rank: Record<UsageBasis, number> = { 'provider-reported': 0, measured: 0, estimated: 1, unavailable: 2 };
  const add = (m: Map<string, UsageBreakdown>, key: string, label: string, r: any) => {
    const g = m.get(key) ?? { key, label, inputTokens: 0, outputTokens: 0, costUsd: null, costBasis: 'provider-reported' as UsageBasis, runs: 0, seconds: 0 };
    g.inputTokens += r.input_tokens; g.outputTokens += r.output_tokens; g.seconds += r.seconds; if (r.kind === 'model') g.runs++;
    if (r.cost_usd != null) g.costUsd = (g.costUsd ?? 0) + r.cost_usd;
    if (rank[r.cost_basis as UsageBasis] > rank[g.costBasis]) g.costBasis = r.cost_basis;
    m.set(key, g);
  };
  const totals = { inputTokens: 0, outputTokens: 0, costUsd: 0, costBasis: 'provider-reported' as UsageBasis, voiceSeconds: 0, computerSeconds: 0, runs: 0, unpricedRuns: 0 };
  const makeBucket = (): OrchestratorUsageBucket => ({ turns: 0, inputTokens: 0, outputTokens: 0, costUsd: null, costBasis: 'unavailable' });
  const orchPlanner = makeBucket();
  const orchExecutor = makeBucket();
  const modelRates = new Map<string, { cost: number; tokens: number }>();
  const execRows: { tokens: number; costUsd: number | null; plannerProvider: string; plannerModel: string }[] = [];
  const addRate = (key: string, cost: number, tokens: number) => {
    if (!key || !(tokens > 0) || !(cost >= 0)) return;
    const cur = modelRates.get(key) ?? { cost: 0, tokens: 0 };
    cur.cost += cost; cur.tokens += tokens;
    modelRates.set(key, cur);
  };
  const addBucket = (b: OrchestratorUsageBucket, r: any) => {
    b.turns++;
    b.inputTokens += r.input_tokens;
    b.outputTokens += r.output_tokens;
    if (r.cost_usd != null) {
      b.costUsd = (b.costUsd ?? 0) + r.cost_usd;
      if (b.costBasis === 'unavailable' || rank[r.cost_basis as UsageBasis] > rank[b.costBasis]) b.costBasis = r.cost_basis;
    }
  };
  for (const r of rows) {
    const p = series.get(dayKey(r.at));
    if (p) {
      p.inputTokens += r.input_tokens; p.outputTokens += r.output_tokens; p.costUsd += r.cost_usd ?? 0;
      if (r.kind === 'voice') p.voiceSeconds += r.seconds;
      if (r.kind === 'computer') p.computerSeconds += r.seconds;
      if (r.kind === 'model') p.runs++;
    }
    totals.inputTokens += r.input_tokens; totals.outputTokens += r.output_tokens; totals.costUsd += r.cost_usd ?? 0;
    if (r.kind === 'voice') totals.voiceSeconds += r.seconds;
    if (r.kind === 'computer') totals.computerSeconds += r.seconds;
    if (r.kind === 'model') {
      totals.runs++;
      if (r.cost_usd == null) totals.unpricedRuns++;
      else {
        const toks = r.input_tokens + r.output_tokens;
        if (r.provider && r.model) addRate(`${r.provider}/${r.model}`, r.cost_usd, toks);
        if (r.model) addRate(r.model, r.cost_usd, toks);
      }
      if (r.meta) {
        try {
          const meta = JSON.parse(r.meta);
          if (meta?.orchestratorRole === 'planner' || meta?.orchestratorRole === 'reviewer') {
            addBucket(orchPlanner, r);
          } else if (meta?.orchestratorRole === 'executor') {
            addBucket(orchExecutor, r);
            execRows.push({
              tokens: r.input_tokens + r.output_tokens,
              costUsd: r.cost_usd ?? null,
              plannerProvider: typeof meta.plannerProvider === 'string' ? meta.plannerProvider : '',
              plannerModel: typeof meta.plannerModel === 'string' ? meta.plannerModel : '',
            });
          }
        } catch { /* ignore malformed meta */ }
      }
    }
    if (r.cost_usd != null && rank[r.cost_basis as UsageBasis] > rank[totals.costBasis]) totals.costBasis = r.cost_basis;
    add(groups.agent, r.agent_id ?? '-', r.agent_id ? (agentNames.get(r.agent_id) ?? 'Deleted agent') : 'Shared', r);
    if (r.kind === 'model') add(groups.model, `${r.provider ?? '?'}/${r.model ?? '?'}`, `${r.model ?? 'unknown model'} · ${r.provider || 'provider not reported'}`, r);
    add(groups.kind, r.kind, ({ model: 'Model usage', voice: 'Voice', computer: 'Cloud computer', service: 'Other services' } as any)[r.kind] ?? r.kind, r);
    add(groups.task, r.task_label ?? 'Other', r.task_label ?? 'Other', r);
  }
  const plannerToks = orchPlanner.inputTokens + orchPlanner.outputTokens;
  const execToks = orchExecutor.inputTokens + orchExecutor.outputTokens;
  const totalOrchToks = plannerToks + execToks;
  const offloadPercent = totalOrchToks > 0 ? Math.round((execToks / totalOrchToks) * 100) : 0;
  const fallbackPlannerRate = orchPlanner.costUsd != null && plannerToks > 0 ? orchPlanner.costUsd / plannerToks : null;
  let baselineAcc = 0;
  let execPricedAcc = 0;
  let pricedPairs = 0;
  for (const er of execRows) {
    if (er.costUsd == null || !(er.tokens > 0)) continue;
    const keyed = (er.plannerProvider && er.plannerModel ? modelRates.get(`${er.plannerProvider}/${er.plannerModel}`) : undefined)
      ?? (er.plannerModel ? modelRates.get(er.plannerModel) : undefined);
    const ratePerTok = keyed && keyed.tokens > 0 ? keyed.cost / keyed.tokens : fallbackPlannerRate;
    if (ratePerTok != null && ratePerTok > 0) {
      baselineAcc += er.tokens * ratePerTok;
      execPricedAcc += er.costUsd;
      pricedPairs++;
    }
  }
  let estimatedBaselineUsd: number | null = null;
  let estimatedSavingsUsd: number | null = null;
  let estimatedSavingsPercent: number | null = null;
  if (pricedPairs > 0 && baselineAcc > 0) {
    estimatedBaselineUsd = baselineAcc;
    const actualTotal = execPricedAcc + (orchPlanner.costUsd ?? 0);
    estimatedSavingsUsd = Math.max(0, baselineAcc - actualTotal);
    estimatedSavingsPercent = Math.round((estimatedSavingsUsd / baselineAcc) * 100);
  }
  const orchestrator: OrchestratorUsageSummary = {
    runs: orchExecutor.turns,
    planner: orchPlanner,
    executor: orchExecutor,
    offloadPercent,
    estimatedBaselineUsd,
    estimatedSavingsUsd,
    estimatedSavingsPercent,
  };
  // With no priced entry at all there is no cost to report, and saying "$0.00, reported by the provider" would be untrue.
  if (rows.length && !rows.some((r) => r.cost_usd != null)) totals.costBasis = 'unavailable';
  const rate = getSetting<number | null>('usage.usdToGbp', null);
  const showGbp = config.currency === 'GBP' && typeof rate === 'number' && rate > 0;
  const notes: string[] = [];
  if (totals.unpricedRuns) notes.push(`${totals.unpricedRuns} run${totals.unpricedRuns === 1 ? '' : 's'} had no price available (local, test or unpriced models). Their tokens are counted; their cost is not included in the total.`);
  if (getSetting<number | null>('usage.voiceUsdPerMinute', null) == null && totals.voiceSeconds) notes.push('Voice time is measured, but no per-minute rate is set, so voice cost is not included.');
  if (getSetting<number | null>('usage.computerUsdPerHour', null) == null && totals.computerSeconds) notes.push('Computer runtime is measured, but no hourly rate is set, so computer cost is not included.');
  notes.push('Totals are what Kanto Bot recorded or estimated. They are not a bill: check each provider\'s own billing page for what you are charged.');
  if (config.currency === 'GBP' && !showGbp) notes.push('Shown in US dollars, the currency providers price in. Enter a conversion rate to see pounds.');
  const sort = (m: Map<string, UsageBreakdown>) => [...m.values()].sort((a, b) => (b.costUsd ?? 0) - (a.costUsd ?? 0) || b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens));
  return {
    from, to, timezone: config.timezone, series: [...series.values()],
    byAgent: sort(groups.agent), byModel: sort(groups.model), byKind: sort(groups.kind), byTask: sort(groups.task).slice(0, 12),
    totals,
    orchestrator,
    display: { currency: showGbp ? 'GBP' : 'USD', usdToDisplay: showGbp ? rate! : 1, rateBasis: showGbp ? getSetting('usage.rateBasis', 'rate entered by you') : 'no conversion' },
    budgets: listBudgets(), notes,
  };
}
