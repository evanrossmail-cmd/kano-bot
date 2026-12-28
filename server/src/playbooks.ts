import { getAgent, listAgents } from './agents.js';
import { appendRow, ensureMainChat, getChat } from './chats.js';
import { db, now } from './db.js';
import { OWNER, recordChange, type Actor } from './history.js';
import { hub } from './lib/hub.js';
import { newId } from './lib/ids.js';
import { log } from './lib/log.js';
import { fileSlug } from './lib/slug.js';
import { notify } from './notifications.js';
import { routineOutcome } from './routine-output.js';
import { startRun, stopRun, whenFinished } from './runs.js';
import type { Playbook, PlaybookRun, PlaybookStep, PlaybookStepKind, PlaybookStepResult } from './types.js';
import { dayKey } from './usage.js';
import { writeVaultNote } from './vault-notes.js';

/**
 * Multi-Step Workflows / Playbooks.
 *
 * A playbook is a reusable pipeline of typed steps:
 *   - agent      : run an agent prompt with {{input}}, {{prev}}, {{steps.<id>.output}}
 *   - condition  : branch/short-circuit based on a prior step's output
 *   - approval   : pause and notify the owner until approved or cancelled
 *   - notify     : push a desktop & in-app notification
 *   - save_vault : save the interpolated output into the Knowledge Vault
 */

export interface PlaybookTemplate {
  id: string;
  name: string;
  description: string;
  steps: PlaybookStep[];
}

export const PLAYBOOK_TEMPLATES: PlaybookTemplate[] = [
  {
    id: 'morning-brief',
    name: 'Morning Executive Brief',
    description: 'Gather today\'s calendar, open reminders, and priorities, then push a morning notification.',
    steps: [
      {
        id: 'gather',
        title: 'Gather schedule & tasks',
        kind: 'agent',
        prompt: 'Check my Apple Calendar for the next 2 days, my open Apple Reminders, and my open Kanto tasks. Summarize the top priorities, time blocks, and anything urgent. Focus: {{input}}',
      },
      {
        id: 'save',
        title: 'Archive brief in Knowledge Vault',
        kind: 'save_vault',
        vaultPath: 'Inbox/Morning-Brief-{{date}}.md',
        content: '# Morning Brief ({{date}})\n\n{{steps.gather.output}}',
      },
      {
        id: 'alert',
        title: 'Notify owner',
        kind: 'notify',
        message: 'Morning brief ready: {{steps.gather.output}}',
        priority: 'normal',
      },
    ],
  },
  {
    id: 'research-to-vault',
    name: 'Deep Research → Vault Report',
    description: 'Research a topic, distill findings into a structured brief, save to Vault, and notify.',
    steps: [
      {
        id: 'research',
        title: 'Research topic',
        kind: 'agent',
        prompt: 'Research this topic thoroughly using web_search and web_extract (and connected MCP servers if relevant). Gather key facts, numbers, and source links:\n\nTopic: {{input}}',
      },
      {
        id: 'synthesize',
        title: 'Synthesize executive report',
        kind: 'agent',
        prompt: 'Turn the following research notes into a clean, structured Markdown report with an Executive Summary, Key Findings, Risks/Tradeoffs, and Next Steps. Also present any numeric comparison as an artifact table or chart using show_artifact if helpful.\n\n{{steps.research.output}}',
      },
      {
        id: 'save',
        title: 'Save report to Knowledge Vault',
        kind: 'save_vault',
        vaultPath: 'Research/Report-{{date}}.md',
        content: '# Research Report: {{input}}\n\n{{steps.synthesize.output}}',
      },
      {
        id: 'notify',
        title: 'Send completion alert',
        kind: 'notify',
        message: 'Research report saved for "{{input}}".',
        priority: 'normal',
      },
    ],
  },
  {
    id: 'gated-action',
    name: 'Draft → Approve → Execute',
    description: 'Draft a plan or outreach, pause for your approval, then carry out the final step.',
    steps: [
      {
        id: 'draft',
        title: 'Prepare proposal',
        kind: 'agent',
        prompt: 'Draft a clear, concrete action plan or message for the following request. Do NOT execute external side effects yet — only prepare the exact proposal for owner review:\n\n{{input}}',
      },
      {
        id: 'gate',
        title: 'Owner approval gate',
        kind: 'approval',
        message: 'Review proposal before proceeding:\n{{steps.draft.output}}',
      },
      {
        id: 'execute',
        title: 'Execute approved plan',
        kind: 'agent',
        prompt: 'The owner approved your proposal below. Carry out the approved steps and report the outcome concisely.\n\nApproved proposal:\n{{steps.draft.output}}',
      },
      {
        id: 'done',
        title: 'Notify completion',
        kind: 'notify',
        message: 'Playbook completed: {{steps.execute.output}}',
        priority: 'normal',
      },
    ],
  },
];

const changed = () => hub.emit({ type: 'changed', what: 'playbooks' });
const VALID_STEP_KINDS: PlaybookStepKind[] = ['agent', 'condition', 'approval', 'notify', 'save_vault'];

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

function toPlaybook(r: any): Playbook {
  return {
    id: r.id,
    name: r.name,
    description: r.description ?? '',
    agentId: r.agent_id,
    enabled: !!r.enabled,
    steps: parseJson<PlaybookStep[]>(r.steps_json, []),
    lastRunAt: r.last_run_at ?? null,
    lastStatus: r.last_status ?? null,
    runCount: Number(r.run_count ?? 0),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function toRun(r: any): PlaybookRun {
  return {
    id: r.id,
    playbookId: r.playbook_id,
    playbookName: r.playbook_name,
    agentId: r.agent_id,
    chatId: r.chat_id ?? null,
    status: r.status,
    input: r.input ?? '',
    currentStepIndex: Number(r.current_step_index ?? 0),
    stepResults: parseJson<PlaybookStepResult[]>(r.step_results_json, []),
    error: r.error ?? null,
    startedAt: r.started_at,
    endedAt: r.ended_at ?? null,
  };
}

function normalizeSteps(raw: unknown): PlaybookStep[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('A playbook needs at least one step.');
  const seen = new Set<string>();
  return raw.slice(0, 20).map((s: any, idx: number) => {
    const kind: PlaybookStepKind = VALID_STEP_KINDS.includes(s?.kind) ? s.kind : 'agent';
    let id = String(s?.id ?? `step_${idx + 1}`).trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || `step_${idx + 1}`;
    while (seen.has(id)) id = `${id}_${idx + 1}`;
    seen.add(id);
    const title = String(s?.title ?? `Step ${idx + 1}`).trim().slice(0, 120) || `Step ${idx + 1}`;
    return {
      id,
      title,
      kind,
      ...(s?.prompt !== undefined ? { prompt: String(s.prompt).slice(0, 8000) } : {}),
      ...(s?.agentId ? { agentId: String(s.agentId) } : {}),
      ...(s?.sourceStepId ? { sourceStepId: String(s.sourceStepId) } : {}),
      ...(s?.operator ? { operator: s.operator } : {}),
      ...(s?.matchValue !== undefined ? { matchValue: String(s.matchValue).slice(0, 400) } : {}),
      ...(s?.message !== undefined ? { message: String(s.message).slice(0, 2000) } : {}),
      ...(s?.priority ? { priority: s.priority } : {}),
      ...(s?.vaultPath !== undefined ? { vaultPath: String(s.vaultPath).slice(0, 240) } : {}),
      ...(s?.content !== undefined ? { content: String(s.content).slice(0, 24_000) } : {}),
    };
  });
}

// ---------- CRUD ----------
export function listPlaybooks(agentId?: string): Playbook[] {
  const rows = agentId
    ? (db.prepare('SELECT * FROM playbooks WHERE agent_id=? ORDER BY updated_at DESC').all(agentId) as any[])
    : (db.prepare('SELECT * FROM playbooks ORDER BY updated_at DESC').all() as any[]);
  return rows.map(toPlaybook);
}

export function getPlaybook(idOrName: string): Playbook | null {
  const key = idOrName.trim();
  if (!key) return null;
  const r = db.prepare('SELECT * FROM playbooks WHERE id=? OR lower(name)=lower(?)').get(key, key) as any;
  return r ? toPlaybook(r) : null;
}

export function createPlaybook(
  input: { name: string; description?: string; agentId?: string; enabled?: boolean; steps: PlaybookStep[] },
  actor: Actor = OWNER,
): Playbook {
  const name = input.name.trim().slice(0, 100);
  if (!name) throw new Error('Playbook name is required.');
  const agentId = input.agentId?.trim() || listAgents()[0]?.id;
  if (!agentId || !getAgent(agentId)) throw new Error('Valid agentId is required.');
  const steps = normalizeSteps(input.steps);
  const id = newId('pb');
  const ts = now();
  db.prepare(
    `INSERT INTO playbooks(id,name,description,agent_id,enabled,steps_json,run_count,created_at,updated_at)
     VALUES (?,?,?,?,?,?,0,?,?)`,
  ).run(id, name, (input.description ?? '').trim().slice(0, 400), agentId, input.enabled === false ? 0 : 1, JSON.stringify(steps), ts, ts);
  recordChange({
    actor,
    targetType: 'routine',
    targetId: id,
    targetLabel: `Playbook: ${name}`,
    action: 'create',
    reason: `${steps.length} step${steps.length === 1 ? '' : 's'}`,
    restorable: false,
  });
  changed();
  return getPlaybook(id)!;
}

export function updatePlaybook(
  id: string,
  patch: { name?: string; description?: string; agentId?: string; enabled?: boolean; steps?: PlaybookStep[] },
): Playbook | null {
  const cur = getPlaybook(id);
  if (!cur) return null;
  const name = patch.name !== undefined ? patch.name.trim().slice(0, 100) : cur.name;
  if (!name) throw new Error('Playbook name cannot be empty.');
  const agentId = patch.agentId !== undefined ? patch.agentId.trim() : cur.agentId;
  if (!getAgent(agentId)) throw new Error('Valid agentId is required.');
  const steps = patch.steps !== undefined ? normalizeSteps(patch.steps) : cur.steps;
  db.prepare('UPDATE playbooks SET name=?, description=?, agent_id=?, enabled=?, steps_json=?, updated_at=? WHERE id=?')
    .run(name, patch.description !== undefined ? patch.description.trim().slice(0, 400) : cur.description, agentId, patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : (cur.enabled ? 1 : 0), JSON.stringify(steps), now(), cur.id);
  changed();
  return getPlaybook(cur.id);
}

export function deletePlaybook(id: string) {
  const cur = getPlaybook(id);
  if (!cur) return;
  db.prepare('DELETE FROM playbooks WHERE id=?').run(cur.id);
  changed();
}

export function listPlaybookRuns(playbookId?: string, limit = 30): PlaybookRun[] {
  const cap = Math.max(1, Math.min(100, limit));
  const rows = playbookId
    ? (db.prepare('SELECT * FROM playbook_runs WHERE playbook_id=? ORDER BY started_at DESC LIMIT ?').all(playbookId, cap) as any[])
    : (db.prepare('SELECT * FROM playbook_runs ORDER BY started_at DESC LIMIT ?').all(cap) as any[]);
  return rows.map(toRun);
}

export function getPlaybookRun(runId: string): PlaybookRun | null {
  const r = db.prepare('SELECT * FROM playbook_runs WHERE id=?').get(runId) as any;
  return r ? toRun(r) : null;
}

// ---------- Template interpolation & condition evaluation ----------
export function interpolatePlaybookTemplate(
  template: string,
  ctx: { input: string; playbook: string; prev: string; outputs: Record<string, string>; date?: string },
): string {
  const dateStr = ctx.date ?? dayKey(now());
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_m, key: string) => {
    if (key === 'input') return ctx.input;
    if (key === 'prev') return ctx.prev;
    if (key === 'playbook') return ctx.playbook;
    if (key === 'date') return dateStr;
    const stepMatch = key.match(/^steps\.([a-zA-Z0-9_-]+)\.output$/);
    if (stepMatch) return ctx.outputs[stepMatch[1]] ?? '';
    return '';
  });
}

export function evaluateCondition(
  text: string,
  operator: PlaybookStep['operator'] = 'non_empty',
  matchValue = '',
): boolean {
  const s = String(text ?? '');
  if (operator === 'non_empty') return s.trim().length > 0;
  if (operator === 'contains') return s.toLowerCase().includes(matchValue.toLowerCase());
  if (operator === 'not_contains') return !s.toLowerCase().includes(matchValue.toLowerCase());
  if (operator === 'matches_regex') {
    try { return new RegExp(matchValue, 'i').test(s); } catch { return false; }
  }
  return false;
}

// ---------- Execution engine ----------
export type PlaybookAgentRunner = (opts: { playbookRunId: string; agentId: string; chatId: string; prompt: string; step: PlaybookStep }) => Promise<string>;

const customRunners = new Map<string, PlaybookAgentRunner>();
/** The agent turn each playbook run is waiting for, so that cancelling ends it too. */
const activeTurns = new Map<string, string>();

const defaultAgentRunner: PlaybookAgentRunner = async (opts) => {
  const run = startRun({
    agentId: opts.agentId,
    chatId: opts.chatId,
    origin: 'routine',
    input: opts.prompt,
    from: { kind: 'routine', id: `playbook:${opts.step.id}`, name: opts.step.title },
    showInput: false,
  });
  activeTurns.set(opts.playbookRunId, run.id);
  try {
    const done = await whenFinished(run.id);
    if (done?.status !== 'completed') {
      throw new Error(done?.error || `Agent step "${opts.step.title}" ended with status "${done?.status ?? 'unknown'}".`);
    }
    return String(done.output ?? '').trim();
  } finally { activeTurns.delete(opts.playbookRunId); }
};

function saveRunState(run: PlaybookRun) {
  db.prepare(
    `UPDATE playbook_runs
     SET status=?, current_step_index=?, step_results_json=?, error=?, ended_at=?
     WHERE id=?`,
  ).run(run.status, run.currentStepIndex, JSON.stringify(run.stepResults), run.error, run.endedAt, run.id);
  changed();
}

function finalizePlaybookStats(playbookId: string, status: string) {
  db.prepare('UPDATE playbooks SET last_run_at=?, last_status=?, run_count=run_count+1, updated_at=? WHERE id=?')
    .run(now(), status, now(), playbookId);
  changed();
}

export function startPlaybookRun(
  playbookIdOrName: string,
  opts: { input?: string; chatId?: string | null; agentRunner?: PlaybookAgentRunner; sync?: boolean } = {},
): PlaybookRun {
  const pb = getPlaybook(playbookIdOrName);
  if (!pb) throw new Error(`Playbook "${playbookIdOrName}" not found.`);
  if (!pb.enabled) throw new Error(`Playbook "${pb.name}" is disabled.`);
  const agent = getAgent(pb.agentId);
  if (!agent) throw new Error(`Agent for playbook "${pb.name}" no longer exists.`);

  const chat = opts.chatId ? getChat(opts.chatId) : ensureMainChat(agent.id);
  const chatId = chat?.id ?? ensureMainChat(agent.id).id;
  const runId = newId('pbr');
  const ts = now();
  const stepResults: PlaybookStepResult[] = pb.steps.map((s) => ({
    stepId: s.id,
    title: s.title,
    kind: s.kind,
    status: 'pending',
    output: '',
    error: null,
    startedAt: null,
    endedAt: null,
  }));

  db.prepare(
    `INSERT INTO playbook_runs(id,playbook_id,playbook_name,agent_id,chat_id,status,input,current_step_index,step_results_json,started_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
  ).run(runId, pb.id, pb.name, pb.agentId, chatId, 'running', (opts.input ?? '').slice(0, 8000), 0, JSON.stringify(stepResults), ts);

  if (opts.agentRunner) customRunners.set(runId, opts.agentRunner);

  changed();

  if (!opts.sync) {
    void drivePlaybookRun(runId);
  }
  return getPlaybookRun(runId)!;
}

export async function drivePlaybookRun(runId: string): Promise<PlaybookRun | null> {
  const run = getPlaybookRun(runId);
  if (!run || run.status !== 'running') return run;
  const pb = getPlaybook(run.playbookId);
  if (!pb) {
    run.status = 'failed';
    run.error = 'Playbook was deleted while running.';
    run.endedAt = now();
    saveRunState(run);
    customRunners.delete(runId);
    return run;
  }

  const cancelled = () => getPlaybookRun(runId)?.status !== 'running';
  const runner = customRunners.get(runId) ?? defaultAgentRunner;
  const outputs: Record<string, string> = {};
  let prev = '';
  for (const r of run.stepResults) {
    if (r.status === 'completed') {
      outputs[r.stepId] = r.output;
      prev = r.output;
    }
  }

  try {
    // It may have waited days for an approval, and its steps are found by their place in the list.
    if (pb.steps.length !== run.stepResults.length || pb.steps.some((s, i) => s.id !== run.stepResults[i].stepId)) {
      throw new Error('This playbook was changed while the run was waiting. Start it again.');
    }
    for (let i = run.currentStepIndex; i < pb.steps.length; i++) {
      // Re-check DB in case owner cancelled while previous step ran.
      const fresh = getPlaybookRun(runId);
      if (!fresh || fresh.status === 'cancelled') {
        customRunners.delete(runId);
        return fresh;
      }

      const step = pb.steps[i];
      const sr = run.stepResults[i];
      run.currentStepIndex = i;
      sr.status = 'running';
      sr.startedAt = now();
      sr.error = null;
      saveRunState(run);

      const tplCtx = { input: run.input, playbook: pb.name, prev, outputs };

      if (step.kind === 'agent') {
        const prompt = interpolatePlaybookTemplate(step.prompt || '{{input}}', tplCtx);
        const agent = (step.agentId && getAgent(step.agentId)) || getAgent(pb.agentId);
        if (!agent) throw new Error('The playbook agent is no longer available.');
        // Deliver results directly to the step's agent Main chat (routine runs isolate their Hermes session and suppress tool-call clutter).
        const chatId = ensureMainChat(agent.id).id;
        const out = routineOutcome(await runner({ playbookRunId: runId, agentId: agent.id, chatId, prompt, step }));
        if (cancelled()) { customRunners.delete(runId); return getPlaybookRun(runId); }
        sr.output = out;
        sr.status = 'completed';
        sr.endedAt = now();
        outputs[step.id] = out;
        prev = out;
        saveRunState(run);
      } else if (step.kind === 'condition') {
        const sourceText = step.sourceStepId ? (outputs[step.sourceStepId] ?? '') : prev;
        const passed = evaluateCondition(sourceText, step.operator ?? 'non_empty', step.matchValue ?? '');
        sr.output = passed ? 'Condition matched — continuing' : 'Condition not matched — stopping playbook';
        sr.status = 'completed';
        sr.endedAt = now();
        outputs[step.id] = sr.output;
        if (!passed) {
          for (let j = i + 1; j < run.stepResults.length; j++) {
            run.stepResults[j].status = 'skipped';
          }
          run.status = 'completed';
          run.endedAt = now();
          saveRunState(run);
          finalizePlaybookStats(pb.id, 'completed');
          customRunners.delete(runId);
          return run;
        }
        saveRunState(run);
      } else if (step.kind === 'approval') {
        const msg = interpolatePlaybookTemplate(step.message || `Approve step "${step.title}" to continue "${pb.name}"`, tplCtx);
        sr.status = 'awaiting_approval';
        sr.output = msg.slice(0, 1500);
        run.status = 'awaiting_approval';
        saveRunState(run);
        if (run.chatId) {
          appendRow(run.chatId, 'notice', {
            type: 'notice',
            tone: 'info',
            text: `Playbook "${pb.name}" is paused for your approval at "${step.title}". Approve or cancel it in Routines → Playbooks.`,
          });
        }
        notify({
          kind: 'playbook',
          title: `Playbook approval: ${pb.name}`,
          text: msg.slice(0, 260),
          priority: 'high',
          agentId: pb.agentId,
          chatId: run.chatId,
        });
        return run;
      } else if (step.kind === 'notify') {
        const msg = routineOutcome(interpolatePlaybookTemplate(step.message || `Playbook "${pb.name}" reached "${step.title}"`, tplCtx));
        if (msg) notify({
          kind: 'playbook',
          title: `${pb.name}: ${step.title}`,
          text: msg.slice(0, 400),
          priority: step.priority ?? 'normal',
          agentId: pb.agentId,
          chatId: run.chatId,
        });
        sr.output = msg.slice(0, 500);
        sr.status = 'completed';
        sr.endedAt = now();
        outputs[step.id] = sr.output;
        prev = sr.output;
        saveRunState(run);
      } else if (step.kind === 'save_vault') {
        const relPath = interpolatePlaybookTemplate(step.vaultPath || `Inbox/${fileSlug(pb.name) || 'playbook'}-{{date}}.md`, tplCtx);
        const content = interpolatePlaybookTemplate(step.content || '{{prev}}', tplCtx);
        const saved = writeVaultNote(relPath, content, OWNER, { reason: `Playbook "${pb.name}"`, chatId: run.chatId });
        sr.output = `Saved to Knowledge Vault: ${saved.path}`;
        sr.status = 'completed';
        sr.endedAt = now();
        outputs[step.id] = sr.output;
        prev = sr.output;
        saveRunState(run);
      }
    }

    run.status = 'completed';
    run.endedAt = now();
    saveRunState(run);
    finalizePlaybookStats(pb.id, 'completed');
    customRunners.delete(runId);

    // Individual steps deliver their own results or explicit notifications.
    // Completion itself is recorded in run history.
    return run;
  } catch (e: any) {
    if (cancelled()) { customRunners.delete(runId); return getPlaybookRun(runId); } // its turn was ended with it
    const err = String(e?.message ?? e).slice(0, 500);
    const sr = run.stepResults[run.currentStepIndex];
    if (sr && sr.status === 'running') {
      sr.status = 'failed';
      sr.error = err;
      sr.endedAt = now();
    }
    run.status = 'failed';
    run.error = err;
    run.endedAt = now();
    saveRunState(run);
    finalizePlaybookStats(pb.id, 'failed');
    customRunners.delete(runId);
    log.warn('playbooks', `playbook "${pb.name}" failed: ${err}`);
    notify({
      kind: 'playbook',
      title: `Playbook failed: ${pb.name}`,
      text: err,
      priority: 'high',
      agentId: pb.agentId,
      chatId: run.chatId,
    });
    return run;
  }
}

export async function approvePlaybookRun(runId: string, opts: { sync?: boolean } = {}): Promise<PlaybookRun | null> {
  const run = getPlaybookRun(runId);
  if (!run || run.status !== 'awaiting_approval') return run;
  const sr = run.stepResults[run.currentStepIndex];
  if (sr && sr.status === 'awaiting_approval') {
    sr.status = 'completed';
    sr.output = sr.output ? `${sr.output}\n[Approved by owner]` : '[Approved by owner]';
    sr.endedAt = now();
  }
  run.currentStepIndex += 1;
  run.status = 'running';
  saveRunState(run);
  if (opts.sync) return await drivePlaybookRun(runId);
  void drivePlaybookRun(runId);
  return getPlaybookRun(runId);
}

export function cancelPlaybookRun(runId: string): PlaybookRun | null {
  const run = getPlaybookRun(runId);
  if (!run || !['running', 'awaiting_approval'].includes(run.status)) return run;
  const sr = run.stepResults[run.currentStepIndex];
  if (sr && (sr.status === 'running' || sr.status === 'awaiting_approval')) {
    sr.status = 'skipped';
    sr.endedAt = now();
  }
  for (let j = run.currentStepIndex + 1; j < run.stepResults.length; j++) {
    if (run.stepResults[j].status === 'pending') run.stepResults[j].status = 'skipped';
  }
  run.status = 'cancelled';
  run.endedAt = now();
  saveRunState(run);
  customRunners.delete(runId);
  const turn = activeTurns.get(runId);
  if (turn) void stopRun(turn, 'playbook cancelled by owner').catch(() => { /* already done */ });
  finalizePlaybookStats(run.playbookId, 'cancelled');
  return getPlaybookRun(runId);
}

/** Nothing drives a run that was under way when Kanto last stopped. One waiting for approval can still go on. */
export function recoverPlaybookRuns() {
  for (const run of (db.prepare("SELECT * FROM playbook_runs WHERE status='running'").all() as any[]).map(toRun)) {
    const sr = run.stepResults[run.currentStepIndex];
    const error = 'Kanto restarted before this playbook had finished. Start it again.';
    if (sr?.status === 'running') Object.assign(sr, { status: 'failed', error, endedAt: now() });
    Object.assign(run, { status: 'failed', error, endedAt: now() });
    saveRunState(run);
    finalizePlaybookStats(run.playbookId, 'failed');
  }
}
