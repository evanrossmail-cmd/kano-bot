import { db, getSetting, setSetting } from './db.js';
import { hermesClient, type HermesSession, type HermesUsage } from './hermes/client.js';
import { hub } from './lib/hub.js';
import { newId } from './lib/ids.js';
import { log } from './lib/log.js';
import type { Agent, Chat, Effort, OrchestratorConfig, OrchestratorState } from './types.js';
import { recordOrchestratorTurnUsage } from './usage.js';

const EFFORTS: Effort[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'];

export const DEFAULT_ORCHESTRATOR: OrchestratorConfig = {
  enabled: false,
  plannerProvider: '',
  plannerModel: '',
  plannerEffort: 'high',
  executorProvider: '',
  executorModel: '',
  executorEffort: 'low',
  verifyOnComplete: true,
  escalateOnError: true,
};

export function normalizeOrchestratorConfig(raw: unknown): OrchestratorConfig {
  const obj = raw && typeof raw === 'object' ? (raw as any) : {};
  return {
    enabled: Boolean(obj.enabled),
    plannerProvider: typeof obj.plannerProvider === 'string' ? obj.plannerProvider.trim().slice(0, 60) : '',
    plannerModel: typeof obj.plannerModel === 'string' ? obj.plannerModel.trim().slice(0, 120) : '',
    plannerEffort: EFFORTS.includes(obj.plannerEffort) ? obj.plannerEffort : 'high',
    executorProvider: typeof obj.executorProvider === 'string' ? obj.executorProvider.trim().slice(0, 60) : '',
    executorModel: typeof obj.executorModel === 'string' ? obj.executorModel.trim().slice(0, 120) : '',
    executorEffort: EFFORTS.includes(obj.executorEffort) ? obj.executorEffort : 'low',
    verifyOnComplete: obj.verifyOnComplete !== false,
    escalateOnError: obj.escalateOnError !== false,
  };
}

export function getDefaultOrchestrator(): OrchestratorConfig {
  return normalizeOrchestratorConfig(getSetting('orchestrator.default', DEFAULT_ORCHESTRATOR));
}

export function setDefaultOrchestrator(patch: Partial<OrchestratorConfig>): OrchestratorConfig {
  const cur = getDefaultOrchestrator();
  const next = normalizeOrchestratorConfig({ ...cur, ...patch });
  setSetting('orchestrator.default', next);
  hub.emit({ type: 'changed', what: 'orchestrator' });
  hub.emit({ type: 'roster' });
  return next;
}

export function getAgentOrchestrator(agentId: string): OrchestratorConfig | null {
  const raw = getSetting<OrchestratorConfig | null>(`orchestrator.agent:${agentId}`, null);
  return raw ? normalizeOrchestratorConfig(raw) : null;
}

export function setAgentOrchestrator(agentId: string, patch: Partial<OrchestratorConfig> | null): OrchestratorConfig | null {
  if (patch === null) {
    db.prepare('DELETE FROM settings WHERE key=?').run(`orchestrator.agent:${agentId}`);
  } else {
    const cur = getAgentOrchestrator(agentId) ?? getDefaultOrchestrator();
    const next = normalizeOrchestratorConfig({ ...cur, ...patch });
    setSetting(`orchestrator.agent:${agentId}`, next);
  }
  hub.emit({ type: 'changed', what: 'orchestrator', agentId });
  hub.emit({ type: 'roster' });
  return getAgentOrchestrator(agentId);
}

export function effectiveOrchestrator(agentId: string): OrchestratorConfig {
  const def = getDefaultOrchestrator();
  const ag = getAgentOrchestrator(agentId);
  if (!ag) return def;
  return {
    enabled: ag.enabled,
    plannerProvider: ag.plannerProvider || def.plannerProvider,
    plannerModel: ag.plannerModel || def.plannerModel,
    plannerEffort: ag.plannerEffort || def.plannerEffort,
    executorProvider: ag.executorProvider || def.executorProvider,
    executorModel: ag.executorModel || def.executorModel,
    executorEffort: ag.executorEffort || def.executorEffort,
    verifyOnComplete: ag.verifyOnComplete,
    escalateOnError: ag.escalateOnError,
  };
}

export function orchestratorState(agentIds: string[]): OrchestratorState {
  const def = getDefaultOrchestrator();
  const agents: Record<string, OrchestratorConfig | null> = {};
  const effective: Record<string, OrchestratorConfig> = {};
  for (const id of agentIds) {
    agents[id] = getAgentOrchestrator(id);
    effective[id] = effectiveOrchestrator(id);
  }
  return { default: def, agents, effective };
}

export interface ResolvedOrchestratorPlan {
  active: boolean;
  planner: { provider: string; model: string; effort: Effort };
  executor: { provider: string; model: string; effort: Effort };
  verifyOnComplete: boolean;
  escalateOnError: boolean;
}

/** Resolve whether Orchestrator mode applies to this run and which planner/executor models to use. */
export function resolveRunOrchestrator(agent: Agent, chat: Chat, runOrigin: string): ResolvedOrchestratorPlan {
  const cfg = effectiveOrchestrator(agent.id);
  const chatMode = chat.modelOverride?.mode;
  const active = chatMode === 'orchestrator' || (chatMode !== 'default' && cfg.enabled);
  const plannerProvider = cfg.plannerProvider || agent.provider;
  const plannerModel = cfg.plannerModel || agent.model;
  const executorProvider = cfg.executorProvider || chat.modelOverride?.provider || agent.provider;
  const executorModel = cfg.executorModel || chat.modelOverride?.model || agent.model;
  // Don't recurse on internal system/voice turns unless explicitly enabled on chat
  const eligible = active && !!plannerModel && !!executorModel && runOrigin !== 'voice' && runOrigin !== 'system';
  return {
    active: eligible,
    planner: { provider: plannerProvider, model: plannerModel, effort: cfg.plannerEffort },
    executor: { provider: executorProvider, model: executorModel, effort: cfg.executorEffort },
    verifyOnComplete: cfg.verifyOnComplete,
    escalateOnError: cfg.escalateOnError,
  };
}

/**
 * Run a lightweight, isolated single-turn prompt through Hermes on a specific model
 * (used for Orchestrator planner/reviewer passes and ephemeral /btw queries).
 * Cleans up its disposable Hermes session immediately after finishing.
 */
export async function runEphemeralHermesTurn(opts: {
  profile: string;
  input: string;
  instructions: string;
  provider?: string;
  model?: string;
  effort?: Effort;
  timeoutMs?: number;
  sessionPrefix?: string;
}): Promise<{ output: string; provider: string | null; model: string | null; usage?: HermesUsage; session?: HermesSession | null }> {
  const client = hermesClient(opts.profile);
  const sid = `${opts.sessionPrefix ?? 'eph'}_${newId('s')}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 60_000);
  timer.unref?.();
  try {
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
        break;
      } else if (ev.event === 'run.failed' || ev.event === 'run.cancelled' || ev.event === 'run.interrupted') {
        const msg = ev.event === 'run.failed' ? (ev.error ?? ev.message ?? ev.event) : ev.event;
        throw new Error(msg);
      }
    }
    let session: HermesSession | null = null;
    try { session = await client.session(sid); } catch { session = null; }
    return { output: text.trim(), provider, model, usage, session };
  } finally {
    clearTimeout(timer);
    try { await client.deleteSession(sid); } catch { /* best-effort ephemeral cleanup */ }
  }
}

/** Generate a crisp Planner execution plan before the Executor runs. */
export async function runPlannerPass(opts: {
  agent: Agent;
  chatId?: string | null;
  runId?: string | null;
  userInput: string;
  planner: { provider: string; model: string; effort: Effort };
}): Promise<string | null> {
  try {
    const res = await runEphemeralHermesTurn({
      profile: opts.agent.profile,
      input: `User request:\n${opts.userInput.slice(0, 6000)}\n\nProduce a concise, concrete execution plan (3-6 bullet steps + verification check) for the fast Executor model. Do NOT call any tools. Reply with ONLY the plan.`,
      instructions: 'You are the Orchestrator Planner model. Output a crisp, actionable step-by-step execution plan and verification checklist. Never execute tools yourself; keep output under 180 words.',
      provider: opts.planner.provider,
      model: opts.planner.model,
      effort: opts.planner.effort,
      timeoutMs: 35_000,
      sessionPrefix: 'orch_plan',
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

/** Review an executor failure or completed output using the Planner model. */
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
      ? `Original request:\n${opts.userInput.slice(0, 3000)}\n\nExecutor failed with error:\n${opts.error.slice(0, 1500)}\n\nPartial output:\n${opts.executorOutput.slice(0, 2000)}\n\nDiagnose the root cause in 2-4 crisp bullet points and provide exact recovery instructions for the Executor.`
      : `Original request:\n${opts.userInput.slice(0, 3000)}\n\nExecutor final output:\n${opts.executorOutput.slice(0, 3000)}\n\nVerify whether this fully satisfies the request. Start your reply with APPROVED if complete, or REVISE: followed by concise corrective instructions.`;
    const res = await runEphemeralHermesTurn({
      profile: opts.agent.profile,
      input: prompt,
      instructions: 'You are the Orchestrator Reviewer model. Be brief, rigorous, and concrete. Do NOT call tools.',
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
