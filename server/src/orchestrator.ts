import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ANTIGRAVITY_SLUG, runAntigravityTurn } from './antigravity.js';
import { CLAUDE_CODE_SLUG, runClaudeTurn } from './claude-code.js';
import { cliRuntime } from './cli-runtimes.js';
import { agentUsesAuto, autoOptions, chatUsesAuto, getAutoConfig, judgeTask, KEEP_MODEL_MS, pick, tierOf } from './auto-model.js';
import { db } from './db.js';
import { hermesClient, type HermesSession, type HermesUsage } from './hermes/client.js';
import { newId } from './lib/ids.js';
import { log } from './lib/log.js';
import type { Agent, Chat, Effort, ProviderOption, TaskLevel } from './types.js';
import { recordOrchestratorTurnUsage, recordSideTurnUsage } from './usage.js';

/** The model one run uses. Kept with the run, so a restart picks it up where it was. */
export interface Route {
  auto: boolean;
  provider: string;
  model: string;
  /** Absent: the agent's own, which Hermes reads from its profile. */
  effort?: Effort;
  level?: TaskLevel;
  why?: string;
  /** For hard tasks: a stronger model that plans the work first and looks into a failure afterwards. */
  planner?: { provider: string; model: string; effort: Effort };
}

/** The last reply in this session that Kanto chose a model for, or that anyone fixed. */
function lastRoute(run: { id: string; session_id: string }): { provider: string; model: string; level: TaskLevel | null; at: number } | null {
  const r = db.prepare("SELECT provider, model, route, ended_at FROM runs WHERE session_id=? AND id<>? AND status='completed' AND provider IS NOT NULL ORDER BY ended_at DESC LIMIT 1").get(run.session_id, run.id) as any;
  if (!r) return null;
  let level: TaskLevel | null = null;
  try { level = JSON.parse(r.route ?? 'null')?.level ?? null; } catch { /* an unreadable note only loses the hint */ }
  return { provider: r.provider, model: r.model, level, at: r.ended_at };
}

/** Three unanswered or late looks in a row, and Auto stops asking for an hour. */
let looks = { failed: 0, pausedUntil: 0 };
const LEVEL_WORDS = { QUICK: 'quick', NORMAL: 'normal', HARD: 'hard' } as const;

/** Asks a fast model how hard a message is. Late, down or unclear: a normal task. */
async function askLevel(agent: Agent, options: ProviderOption[], text: string, chatId: string, signal?: AbortSignal): Promise<TaskLevel> {
  const fast = pick({ agent, options, level: 'quick', hermesOnly: true });
  if (!fast || looks.pausedUntil > Date.now()) return 'normal';
  try {
    const res = await runEphemeralHermesTurn({
      profile: agent.profile, provider: fast.provider, model: fast.model, effort: 'minimal', timeoutMs: 5_000, sessionPrefix: 'auto_look', signal,
      instructions: 'You sort requests by how capable a model they need. Never answer the request, and call no tools. Reply with one word: QUICK (small talk, a simple fact, a one-line answer), NORMAL (everyday writing, lookups and small jobs) or HARD (several dependent steps, difficult code, careful analysis or research).',
      input: `<request>\n${text.slice(0, 1500)}\n</request>`,
      usage: { label: 'Choosing a model', agentId: agent.id, chatId },
    });
    const word = res.output.toUpperCase().match(/\b(QUICK|NORMAL|HARD)\b/)?.[1] as keyof typeof LEVEL_WORDS | undefined;
    looks.failed = 0;
    return word ? LEVEL_WORDS[word] : 'normal';
  } catch (e: any) {
    if (signal?.aborted) return 'normal';
    if (++looks.failed >= 3) looks = { failed: 0, pausedUntil: Date.now() + 3600_000 };
    log.info('auto-model', `no quick look at this message, so it counts as normal: ${e?.message ?? e}`);
    return 'normal';
  }
}

/** Choose the model for a run: the one fixed for this chat or agent, or whatever suits the task when Auto is on. */
export async function routeRun(o: { agent: Agent; chat: Chat; run: any; text: string; signal?: AbortSignal }): Promise<Route> {
  const { agent, chat, run } = o;
  const over = chat.modelOverride;
  const fixed: Route = { auto: false, provider: (over?.model && over.provider) || agent.provider, model: over?.model || agent.model, ...(over?.effort ? { effort: over.effort } : {}) };
  if (!chatUsesAuto(agent, chat)) return fixed;
  const options = await autoOptions(agent);
  const last = lastRoute(run);
  const warm = last && Date.now() - last.at < KEEP_MODEL_MS ? last : null;
  const base = { agent, options, last: warm, hermesOnly: hasPictures(run) };
  const judged = judgeTask(o.text, { attachments: !!run.input_parts, previous: last?.level });
  let level = judged.level;
  if (!judged.sure && run.origin !== 'voice') {
    // Only worth a look when the answer would change the model.
    const [easy, hard] = [pick({ ...base, level: 'normal' }), pick({ ...base, level: 'hard' })];
    if (easy && hard && (easy.model !== hard.model || easy.provider !== hard.provider)) level = await askLevel(agent, options, o.text, chat.id, o.signal);
  }
  if (run.origin === 'voice' && level === 'hard') level = 'normal'; // someone is waiting on the line
  if (isBackground(run.origin) && level === 'quick') level = 'normal'; // nobody is there to ask again
  const chosen = pick({ ...base, level });
  if (!chosen) return fixed.provider === 'custom' ? fixed : { ...fixed, auto: true };
  const route: Route = { auto: true, provider: chosen.provider, model: chosen.model, effort: over?.effort ?? chosen.effort, level, why: chosen.why };
  if (level === 'hard' && run.origin !== 'voice' && run.origin !== 'system' && !String(run.instructions ?? '').includes(NO_PLAN)) {
    const plan = pick({ agent, options, level, extra: 1 });
    // The same model planning for itself would only take longer.
    if (plan && (!plan.paid || chosen.paid) && (plan.provider !== chosen.provider || plan.model !== chosen.model) && isStronger(options, plan, chosen)) {
      route.planner = { provider: plan.provider, model: plan.model, effort: plan.effort ?? 'high' };
      route.why = `${chosen.why} · planned by ${plan.model}`;
    }
  }
  return route;
}

const NO_PLAN = '[ORCHESTRATOR_NO_RECURSE]';
/** Antigravity is handed text only. */
export const hasPictures = (run: any) => /"type"\s*:\s*"(?:input_image|image|image_url)"/.test(run.input_parts ?? '');
const isBackground = (origin: string) => origin === 'routine' || origin === 'feed';
const isStronger = (options: ProviderOption[], a: { provider: string; model: string }, b: { provider: string; model: string }) => {
  const tier = (x: { provider: string; model: string }) => tierOf(x.model, options.find((p) => p.slug === x.provider)?.pricing?.[x.model]);
  return tier(a) > tier(b);
};

/** The next model after some have failed for this message, or null when there is none to try. */
export async function rerouteRun(o: { agent: Agent; chat: Chat; run: any; from: Route; tried: string[] }): Promise<Route | null> {
  // A model at home is never swapped for a company's without being asked.
  if (o.from.provider === 'custom' || (!o.from.auto && !getAutoConfig().rescueFixed)) return null;
  const options = await autoOptions(o.agent);
  const next = pick({
    agent: o.agent, options, level: o.from.level ?? 'normal', exclude: o.tried, hermesOnly: hasPictures(o.run),
    // What someone chose is replaced by something as capable where possible.
    ...(o.from.auto ? {} : { atLeast: tierOf(o.from.model) }),
  });
  // Auto does not count a Claude plan as a subscription, but someone using one has not agreed to pay per use.
  if (next?.paid && o.from.provider === CLAUDE_CODE_SLUG && !getAutoConfig().allowPaid) return null;
  return next && { auto: o.from.auto, provider: next.provider, model: next.model, effort: next.effort, level: o.from.level, why: `${next.why} · ${o.tried[0].split('/').slice(1).join('/')} could not answer` };
}

/**
 * The model for a one-off turn beside a chat (a side question, a research thread). Hermes knows an agent's own from
 * its profile, but not one chosen for a chat, nor an agent that runs on Antigravity or Claude Code.
 */
export async function turnModel(agent: Agent, chat?: Chat | null, level: TaskLevel = 'normal'): Promise<{ provider?: string; model?: string; effort?: Effort }> {
  const o = chat?.modelOverride;
  if (o?.provider && o.model) return { provider: o.provider, model: o.model };
  if (chatUsesAuto(agent, chat)) {
    const p = pick({ agent, options: await autoOptions(agent), level });
    if (p) return { provider: p.provider, model: p.model, effort: p.effort };
  }
  // An Auto agent's profile holds the model for its schedules, which is not the agent's own.
  return agent.model && (cliRuntime(agent.provider) || agentUsesAuto(agent)) ? { provider: agent.provider, model: agent.model } : {};
}

/**
 * Run a lightweight, isolated single-turn prompt through Hermes on a specific model
 * (used to plan and review hard tasks, and for /btw questions).
 * Cleans up its disposable Hermes session immediately after finishing.
 */
export async function runEphemeralHermesTurn(opts: EphemeralTurn): Promise<EphemeralResult> {
  const res = cliRuntime(opts.provider) ? await runEphemeralCliTurn(opts) : await runHermesTurn(opts);
  if (opts.usage) recordSideTurnUsage({ ...opts.usage, provider: res.provider, model: res.model, session: res.session, eventUsage: res.usage });
  return res;
}

interface EphemeralResult { output: string; provider: string | null; model: string | null; usage?: HermesUsage; session?: HermesSession | null }
interface EphemeralTurn {
  profile: string;
  input: string;
  instructions: string;
  provider?: string;
  model?: string;
  effort?: Effort;
  timeoutMs?: number;
  sessionPrefix?: string;
  /** Ends the turn early, for example when the owner stops the run it was made for. */
  signal?: AbortSignal;
  /** What to book the turn as in the usage ledger. The planner and reviewer book their own. */
  usage?: { label: string; agentId: string; chatId?: string | null };
}

async function runHermesTurn(opts: EphemeralTurn): Promise<EphemeralResult> {
  const client = hermesClient(opts.profile);
  const sid = `${opts.sessionPrefix ?? 'eph'}_${newId('s')}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 60_000);
  timer.unref?.();
  const onAbort = () => ctrl.abort();
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  if (opts.signal?.aborted) ctrl.abort();
  let hermesRunId: string | null = null;
  try {
    if (ctrl.signal.aborted) throw new Error('Stopped.');
    const started = await client.startRun(
      {
        input: opts.input,
        session_id: sid,
        instructions: opts.instructions,
        ...(opts.provider ? { provider: opts.provider } : {}),
        ...(opts.model ? { model: opts.model } : {}),
        ...(opts.effort ? { model_options: { reasoning_effort: opts.effort } } : {}),
      },
      { idempotencyKey: sid, sessionKey: `kano:${opts.profile}:${sid}` },
    );
    hermesRunId = started.run_id;
    let text = '';
    let provider: string | null = opts.provider ?? null;
    let model: string | null = opts.model ?? null;
    let usage: HermesUsage | undefined;
    for await (const ev of client.events(started.run_id, -1, ctrl.signal)) {
      if (ev.event === 'message.delta') text += ev.delta;
      else if (ev.event === 'run.completed') {
        if (ev.output) text = ev.output;
        if (ev.runtime?.provider) provider = ev.runtime.provider;
        if (ev.runtime?.model) model = ev.runtime.model;
        if (ev.usage) usage = ev.usage;
        hermesRunId = null; // over; nothing left to stop
        break;
      } else if (ev.event === 'run.failed' || ev.event === 'run.cancelled' || ev.event === 'run.interrupted') {
        hermesRunId = null;
        const msg = ev.event === 'run.failed' ? (ev.error ?? ev.message ?? ev.event) : ev.event;
        throw new Error(msg);
      }
    }
    let session: HermesSession | null = null;
    try { session = await client.session(sid); } catch { session = null; }
    return { output: text.trim(), provider, model, usage, session };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
    // Out of time or no longer wanted: the model must not keep working, and billing, on an answer nobody will read.
    if (hermesRunId) { try { await client.stopRun(hermesRunId); } catch { /* it may just have ended */ } }
    try { await client.deleteSession(sid); } catch { /* best-effort ephemeral cleanup */ }
  }
}

/** The same one-off turn for agents that run on Antigravity or Claude Code, which Hermes cannot reach. */
async function runEphemeralCliTurn(opts: EphemeralTurn): Promise<EphemeralResult> {
  const claude = opts.provider === CLAUDE_CODE_SLUG;
  const name = claude ? 'Claude Code' : 'Antigravity';
  if (!opts.model) throw new Error(`Choose a model from ${name} for this first.`);
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? 60_000);
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'kano-cli-'));
  try {
    const res = await (claude ? runClaudeTurn : runAntigravityTurn)({
      ephemeral: true,
      model: opts.model,
      effort: opts.effort,
      prompt: `<kano_instructions>\n${opts.instructions}\n</kano_instructions>\n\n${opts.input}`,
      cwd,
      execTarget: 'none',
      signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
      onEvent: () => {},
    });
    if (res.cancelled) throw new Error(timeout.aborted ? `${name} took too long to answer.` : 'Stopped.');
    return { output: res.output.trim(), provider: opts.provider!, model: res.model, usage: res.usage, session: null };
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

/** Generate a crisp Planner execution plan before the chosen model starts. */
export async function runPlannerPass(opts: {
  agent: Agent;
  chatId?: string | null;
  runId?: string | null;
  userInput: string;
  planner: { provider: string; model: string; effort: Effort };
  signal?: AbortSignal;
}): Promise<string | null> {
  try {
    const res = await runEphemeralHermesTurn({
      profile: opts.agent.profile,
      input: `User request:\n${opts.userInput.slice(0, 6000)}\n\nProduce a concise, concrete execution plan (3-6 bullet steps + verification check) for the model that will do the work. Do NOT call any tools. Reply with ONLY the plan.`,
      instructions: 'You plan work that another model will carry out. Output a crisp, actionable step-by-step execution plan and verification checklist. Never execute tools yourself; keep output under 180 words.',
      provider: opts.planner.provider,
      model: opts.planner.model,
      effort: opts.planner.effort,
      timeoutMs: 35_000,
      sessionPrefix: 'orch_plan',
      signal: opts.signal,
    });
    recordOrchestratorTurnUsage({
      role: 'planner',
      agentId: opts.agent.id,
      chatId: opts.chatId ?? null,
      runId: opts.runId ?? null,
      provider: res.provider ?? opts.planner.provider,
      model: res.model ?? opts.planner.model,
      session: res.session,
      eventUsage: res.usage,
    });
    return res.output || null;
  } catch (e: any) {
    log.warn('orchestrator', `planner pass skipped: ${e?.message ?? e}`);
    return null;
  }
}

/** Look into a failure, or check finished work, with the planning model. */
export async function runReviewerPass(opts: {
  agent: Agent;
  chatId?: string | null;
  runId?: string | null;
  userInput: string;
  executorOutput: string;
  error?: string | null;
  planner: { provider: string; model: string; effort: Effort };
}): Promise<{ approved: boolean; feedback: string } | null> {
  try {
    const prompt = opts.error
      ? `Original request:\n${opts.userInput.slice(0, 3000)}\n\nThe work failed with error:\n${opts.error.slice(0, 1500)}\n\nPartial output:\n${opts.executorOutput.slice(0, 2000)}\n\nDiagnose the root cause in 2-4 crisp bullet points and provide exact instructions for recovering.`
      : `Original request:\n${opts.userInput.slice(0, 3000)}\n\nFinal output:\n${opts.executorOutput.slice(0, 3000)}\n\nVerify whether this fully satisfies the request. Start your reply with APPROVED if complete, or REVISE: followed by concise corrective instructions.`;
    const res = await runEphemeralHermesTurn({
      profile: opts.agent.profile,
      input: prompt,
      instructions: 'You review work done by another model. Be brief, rigorous, and concrete. Do NOT call tools.',
      provider: opts.planner.provider,
      model: opts.planner.model,
      effort: opts.planner.effort,
      timeoutMs: 30_000,
      sessionPrefix: 'orch_rev',
    });
    recordOrchestratorTurnUsage({
      role: 'reviewer',
      agentId: opts.agent.id,
      chatId: opts.chatId ?? null,
      runId: opts.runId ?? null,
      provider: res.provider ?? opts.planner.provider,
      model: res.model ?? opts.planner.model,
      session: res.session,
      eventUsage: res.usage,
    });
    if (!res.output) return null;
    const approved = !opts.error && /^APPROVED\b/i.test(res.output.trim());
    return { approved, feedback: res.output.trim() };
  } catch (e: any) {
    log.warn('orchestrator', `reviewer pass skipped: ${e?.message ?? e}`);
    return null;
  }
}
