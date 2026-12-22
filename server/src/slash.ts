import { getAgent, listAgents } from './agents.js';
import { appendRow, emitChat, getChat, listRows, sessionIdFor, updateChat } from './chats.js';
import { db, now } from './db.js';
import { hermesClient } from './hermes/client.js';
import { OWNER } from './history.js';
import { hub } from './lib/hub.js';
import { newId, token } from './lib/ids.js';
import { log } from './lib/log.js';
import { recallMemories, retainMemory } from './memory/orchestrator.js';
import { isChatPrivate, setChatPrivacy } from './memory/policies.js';
import { effectiveOrchestrator, runEphemeralHermesTurn, turnModel } from './orchestrator.js';
import { pauseState } from './policy.js';
import { getRunRow, startRun, stopRun, whenFinished } from './runs.js';
import { backupAgentSkills, getAgentCuratorSnapshot, runAgentCurator, setAgentCuratorPaused } from './curator.js';
import { listPlaybooks, startPlaybookRun } from './playbooks.js';
import { listResearchRuns, shutdownResearchRunners, startDeepResearch, stopResearchRun } from './research.js';
import { createGoal, updateGoal } from './tasks.js';
import type { BtwResponse, Chat, GoalRun, LoopRun, ResearchRun, RunRecord, SlashCommandDef, SwarmRun, SwarmWorker } from './types.js';
import { budgetStop } from './usage.js';
import { searchVaultNotes, writeVaultNote } from './vault-notes.js';

export { stopResearchRun };

export const SLASH_COMMANDS: SlashCommandDef[] = [
  { name: 'goal', usage: '/goal <desired outcome>', description: 'Work non-stop in execute-verify iterations until the desired outcome is verified complete', category: 'execution' },
  { name: 'research', usage: '/research <topic> [--pdf] [--deep]', description: 'Run multi-source deep research, synthesize a cited brief in Knowledge Vault, and optionally export PDF', category: 'execution' },
  { name: 'btw', usage: '/btw <question>', description: 'Ask a quick side question in a temporary floating pop-out using this chat\'s context', category: 'chat', insertsOnly: true },
  { name: 'orchestrator', usage: '/orchestrator [on|off|status|reset]', description: 'Toggle Two-Model Orchestrator mode (Planner + Executor) for this chat', category: 'chat' },
  { name: 'curator', usage: '/curator [status|dry-run|run|consolidate|pause|resume|backup]', description: 'Inspect or run Hermes Skill Curator maintenance for this agent', category: 'workflow' },
  { name: 'playbook', usage: '/playbook [list | <name> [input]]', description: 'Run a saved multi-step Playbook workflow or list available playbooks', category: 'workflow' },
  { name: 'grill-me', usage: '/grill-me [topic]', description: 'Interview you one sharp question at a time to clarify requirements before acting', category: 'workflow' },
  { name: 'loop', usage: '/loop [5m|30s|3x] <task>', description: 'Repeat a prompt on a schedule or fixed count until stopped', category: 'execution' },
  { name: 'swarm', usage: '/swarm <task>', description: 'Split a complex task across parallel worker agents + verifier and synthesize results', category: 'execution' },
  { name: 'plan', usage: '/plan <task>', description: 'Create a step-by-step plan and wait for your approval before making changes', category: 'workflow' },
  { name: 'remember', usage: '/remember <fact>', description: 'Save directly to Second Brain memory without a model round-trip', category: 'memory' },
  { name: 'recall', usage: '/recall <query>', description: 'Search Second Brain memories and Knowledge Vault notes inline', category: 'memory' },
  { name: 'vault', usage: '/vault [new Title | body] or <query>', description: 'Search Knowledge Vault notes or create a new note in Inbox/', category: 'memory' },
  { name: 'private', usage: '/private [on|off]', description: 'Toggle Private Chat mode (pauses automatic memory retention in this chat)', category: 'memory' },
  { name: 'model', usage: '/model [orchestrator|provider/model|reset]', description: 'Switch this chat\'s model override or toggle Two-Model Orchestrator mode', category: 'chat' },
  { name: 'summarize', usage: '/summarize', description: 'Summarize this conversation concisely', category: 'chat' },
  { name: 'clear', usage: '/clear', description: 'Start a fresh context window in this chat', category: 'chat' },
];

export interface ParsedSlash {
  command: string;
  args: string;
  raw: string;
}

export function parseSlashInput(text: string): ParsedSlash | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return null;
  const m = trimmed.match(/^\/([a-z][a-z0-9_-]*)(?:\s+([\s\S]*))?$/i);
  if (!m) return null;
  return { command: m[1].toLowerCase(), args: (m[2] ?? '').trim(), raw: trimmed };
}

// ---------- mappers ----------
const toGoalRun = (r: any): GoalRun => ({
  id: r.id, chatId: r.chat_id, agentId: r.agent_id, goalId: r.goal_id ?? null, objective: r.objective,
  status: r.status, iteration: r.iteration, maxIterations: r.max_iterations, lastRunId: r.last_run_id ?? null,
  summary: r.summary ?? '', createdAt: r.created_at, updatedAt: r.updated_at,
});
const toLoopRun = (r: any): LoopRun => ({
  id: r.id, chatId: r.chat_id, agentId: r.agent_id, prompt: r.prompt, intervalSec: r.interval_sec,
  maxIterations: r.max_iterations, iteration: r.iteration, status: r.status, lastRunId: r.last_run_id ?? null,
  nextRunAt: r.next_run_at ?? null, createdAt: r.created_at, updatedAt: r.updated_at,
});
const toSwarmRun = (r: any): SwarmRun => ({
  id: r.id, chatId: r.chat_id, coordinatorAgentId: r.coordinator_agent_id, objective: r.objective,
  status: r.status, workers: JSON.parse(r.workers_json || '[]'), synthesis: r.synthesis ?? '',
  createdAt: r.created_at, updatedAt: r.updated_at,
});

const emitSlash = (chatId: string, agentId?: string) => hub.emit({ type: 'changed', what: 'slash', chatId, agentId });

// ---------- in-process stop tokens & loop timers ----------
const activeGoalStops = new Set<string>();
/** Swarms still working: their parallel turns share one signal, and the final answer is an ordinary run. */
const activeSwarms = new Map<string, { abort: AbortController; synthRunId: string | null }>();
const loopTimers = new Map<string, NodeJS.Timeout>();

export function listChatAutomations(chatId: string): { goals: GoalRun[]; loops: LoopRun[]; swarms: SwarmRun[]; research: ResearchRun[] } {
  const goals = (db.prepare("SELECT * FROM goal_runs WHERE chat_id=? ORDER BY updated_at DESC LIMIT 10").all(chatId) as any[]).map(toGoalRun);
  const loops = (db.prepare("SELECT * FROM loop_runs WHERE chat_id=? ORDER BY updated_at DESC LIMIT 10").all(chatId) as any[]).map(toLoopRun);
  const swarms = (db.prepare("SELECT * FROM swarm_runs WHERE chat_id=? ORDER BY updated_at DESC LIMIT 10").all(chatId) as any[]).map(toSwarmRun);
  const research = listResearchRuns(chatId, 10);
  return { goals, loops, swarms, research };
}

export async function stopGoalRun(id: string): Promise<GoalRun | null> {
  const row = db.prepare('SELECT * FROM goal_runs WHERE id=?').get(id) as any;
  if (!row) return null;
  if (row.status !== 'running') return toGoalRun(row);
  activeGoalStops.add(id);
  db.prepare("UPDATE goal_runs SET status='stopped', updated_at=? WHERE id=? AND status='running'").run(now(), id);
  if (row.last_run_id) { try { await stopRun(row.last_run_id, 'goal stopped by owner'); } catch { /* already done */ } }
  appendRow(row.chat_id, 'event', { type: 'event', event: 'run', text: `Stopped /goal: "${row.objective.slice(0, 100)}"` });
  emitSlash(row.chat_id, row.agent_id);
  return toGoalRun(db.prepare('SELECT * FROM goal_runs WHERE id=?').get(id));
}

export async function stopLoopRun(id: string): Promise<LoopRun | null> {
  const row = db.prepare('SELECT * FROM loop_runs WHERE id=?').get(id) as any;
  if (!row) return null;
  if (row.status !== 'running') return toLoopRun(row);
  const t = loopTimers.get(id);
  if (t) { clearTimeout(t); loopTimers.delete(id); }
  db.prepare("UPDATE loop_runs SET status='stopped', next_run_at=NULL, updated_at=? WHERE id=? AND status='running'").run(now(), id);
  if (row.last_run_id) { try { await stopRun(row.last_run_id, 'loop stopped by owner'); } catch { /* already done */ } }
  appendRow(row.chat_id, 'event', { type: 'event', event: 'run', text: `Stopped /loop after ${row.iteration} iteration(s).` });
  emitSlash(row.chat_id, row.agent_id);
  return toLoopRun(db.prepare('SELECT * FROM loop_runs WHERE id=?').get(id));
}

export async function stopSwarmRun(id: string): Promise<SwarmRun | null> {
  const row = db.prepare('SELECT * FROM swarm_runs WHERE id=?').get(id) as any;
  if (!row) return null;
  if (!['planning', 'running', 'verifying'].includes(row.status)) return toSwarmRun(row);
  const workers: SwarmWorker[] = JSON.parse(row.workers_json || '[]');
  for (const w of workers) if (w.status === 'running' || w.status === 'queued') w.status = 'stopped';
  db.prepare("UPDATE swarm_runs SET status='stopped', workers_json=?, updated_at=? WHERE id=?").run(JSON.stringify(workers), now(), id);
  const swarm = activeSwarms.get(id);
  swarm?.abort.abort();
  if (swarm?.synthRunId) { try { await stopRun(swarm.synthRunId, 'swarm stopped by owner'); } catch { /* already done */ } }
  appendRow(row.chat_id, 'event', { type: 'event', event: 'run', text: `Stopped /swarm: "${row.objective.slice(0, 100)}"` });
  emitSlash(row.chat_id, row.coordinator_agent_id);
  return toSwarmRun(db.prepare('SELECT * FROM swarm_runs WHERE id=?').get(id));
}

export async function stopAllChatAutomations(chatId: string): Promise<void> {
  for (const r of db.prepare("SELECT id FROM goal_runs WHERE chat_id=? AND status='running'").all(chatId) as { id: string }[]) await stopGoalRun(r.id);
  for (const r of db.prepare("SELECT id FROM loop_runs WHERE chat_id=? AND status='running'").all(chatId) as { id: string }[]) await stopLoopRun(r.id);
  for (const r of db.prepare("SELECT id FROM swarm_runs WHERE chat_id=? AND status IN ('planning','running','verifying')").all(chatId) as { id: string }[]) await stopSwarmRun(r.id);
  for (const r of db.prepare("SELECT id FROM research_runs WHERE chat_id=? AND status='running'").all(chatId) as { id: string }[]) stopResearchRun(r.id);
}

export function shutdownSlashRunners() {
  for (const t of loopTimers.values()) clearTimeout(t);
  loopTimers.clear();
  db.prepare("UPDATE goal_runs SET status='stopped', updated_at=? WHERE status='running'").run(now());
  db.prepare("UPDATE loop_runs SET status='stopped', next_run_at=NULL, updated_at=? WHERE status='running'").run(now());
  db.prepare("UPDATE swarm_runs SET status='stopped', updated_at=? WHERE status IN ('planning','running','verifying')").run(now());
  shutdownResearchRunners();
}

// ---------- /goal non-stop autonomous execution loop ----------
export function startGoalLoop(chat: Chat, agentId: string, rawArgs: string): { goalRun: GoalRun; run: RunRecord } {
  let maxIterations = 10;
  let objective = rawArgs.trim();
  const maxMatch = objective.match(/(?:^|\s)--max=(\d{1,2})(?=\s|$)/i);
  if (maxMatch) {
    maxIterations = Math.max(1, Math.min(25, Number(maxMatch[1])));
    objective = objective.replace(maxMatch[0], ' ').trim();
  }
  if (!objective) throw new Error('Usage: /goal <desired outcome> (optional: --max=10)');

  const linkedGoal = createGoal({ title: objective.slice(0, 180), detail: `Autonomous /goal started in "${chat.title}"`, kind: 'work', agentId }, OWNER);
  const id = newId('glr');
  const ts = now();
  db.prepare('INSERT INTO goal_runs(id,chat_id,agent_id,goal_id,objective,status,iteration,max_iterations,summary,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, chat.id, agentId, linkedGoal.id, objective, 'running', 1, maxIterations, 'Starting milestone 1', ts, ts);

  appendRow(chat.id, 'event', { type: 'event', event: 'run', text: `Started autonomous /goal (up to ${maxIterations} iterations): ${objective}` });

  const initialInstructions = [
    '[AUTONOMOUS GOAL MODE ACTIVE]',
    `Desired outcome: ${objective}`,
    'Work autonomously without stopping prematurely:',
    '1. Break the desired outcome into concrete verifiable milestones.',
    '2. Execute each milestone using your tools, checking and testing your work.',
    '3. If anything fails or is incomplete, diagnose and fix it immediately.',
    '4. Only when the ENTIRE desired outcome has been verified complete, end your final message with the exact marker: [GOAL_COMPLETE]',
    '5. If you are genuinely blocked on missing credentials, external human action, or an impossible constraint, end with: [GOAL_BLOCKED: <reason>]',
    '6. Otherwise, end with a concise status update of what was completed and what remains next so the next autonomous iteration can seamlessly continue.',
  ].join('\n');

  const firstRun = startRun({
    agentId,
    chatId: chat.id,
    origin: 'chat',
    input: `/goal ${objective}`,
    display: `/goal ${objective}`,
    extraInstructions: initialInstructions,
  });
  db.prepare('UPDATE goal_runs SET last_run_id=?, updated_at=? WHERE id=?').run(firstRun.id, now(), id);
  emitSlash(chat.id, agentId);

  void driveGoalLoop(id, firstRun.id);
  return { goalRun: toGoalRun(db.prepare('SELECT * FROM goal_runs WHERE id=?').get(id)), run: firstRun };
}

async function driveGoalLoop(goalRunId: string, currentRunId: string) {
  let runId = currentRunId;
  let failures = 0;
  try {
    while (true) {
      const done = await whenFinished(runId);
      const gr = db.prepare('SELECT * FROM goal_runs WHERE id=?').get(goalRunId) as any;
      if (!gr || gr.status !== 'running' || activeGoalStops.has(goalRunId)) {
        activeGoalStops.delete(goalRunId);
        return;
      }
      if (pauseState().paused) {
        db.prepare("UPDATE goal_runs SET status='stopped', summary=?, updated_at=? WHERE id=?").run('Paused by owner', now(), goalRunId);
        emitSlash(gr.chat_id, gr.agent_id);
        return;
      }
      const output = String(done?.output ?? '');
      if (!done || done.status === 'cancelled' || done.status === 'interrupted') {
        db.prepare("UPDATE goal_runs SET status='stopped', summary=?, updated_at=? WHERE id=?").run(`Stopped (${done?.status ?? 'cancelled'})`, now(), goalRunId);
        emitSlash(gr.chat_id, gr.agent_id);
        return;
      }
      if (/\[GOAL_COMPLETE\]/i.test(output)) {
        db.prepare("UPDATE goal_runs SET status='completed', summary=?, updated_at=? WHERE id=?").run('Verified complete', now(), goalRunId);
        if (gr.goal_id) updateGoal(gr.goal_id, { status: 'done' }, OWNER);
        appendRow(gr.chat_id, 'event', { type: 'event', event: 'run', text: `Goal complete after ${gr.iteration} iteration(s): ${gr.objective.slice(0, 120)}` });
        emitSlash(gr.chat_id, gr.agent_id);
        return;
      }
      const blockedMatch = output.match(/\[GOAL_BLOCKED:\s*([^\]]+)\]/i);
      if (blockedMatch) {
        const reason = blockedMatch[1].trim();
        db.prepare("UPDATE goal_runs SET status='stopped', summary=?, updated_at=? WHERE id=?").run(`Blocked: ${reason}`, now(), goalRunId);
        appendRow(gr.chat_id, 'notice', { type: 'notice', tone: 'warn', text: `Goal paused (blocked): ${reason}` }, { unread: true });
        emitSlash(gr.chat_id, gr.agent_id);
        return;
      }
      failures = done.status === 'failed' ? failures + 1 : 0;
      if (failures >= 3) {
        const reason = String(done.error ?? 'error').slice(0, 160);
        db.prepare("UPDATE goal_runs SET status='failed', summary=?, updated_at=? WHERE id=?").run(`Failed ${failures} times in a row: ${reason}`, now(), goalRunId);
        appendRow(gr.chat_id, 'notice', { type: 'notice', tone: 'error', text: `Goal stopped after ${failures} failed attempts in a row: ${reason}` }, { unread: true });
        emitSlash(gr.chat_id, gr.agent_id);
        return;
      }
      if (gr.iteration >= gr.max_iterations) {
        db.prepare("UPDATE goal_runs SET status='stopped', summary=?, updated_at=? WHERE id=?").run(`Reached ${gr.max_iterations} iteration limit`, now(), goalRunId);
        appendRow(gr.chat_id, 'notice', { type: 'notice', tone: 'info', text: `Goal reached max iterations (${gr.max_iterations}). Send /goal again to continue further.` });
        emitSlash(gr.chat_id, gr.agent_id);
        return;
      }
      const nextIter = gr.iteration + 1;
      const summary = done.status === 'failed'
        ? `Iteration ${gr.iteration} failed (${String(done.error ?? 'error').slice(0, 80)}); retrying`
        : `Continuing to iteration ${nextIter}/${gr.max_iterations}`;
      db.prepare('UPDATE goal_runs SET iteration=?, summary=?, updated_at=? WHERE id=?').run(nextIter, summary, now(), goalRunId);
      const nextRun = startRun({
        agentId: gr.agent_id,
        chatId: gr.chat_id,
        origin: 'system',
        showInput: false,
        input: done.status === 'failed'
          ? `Autonomous goal iteration ${nextIter}/${gr.max_iterations}. The previous turn encountered an error (${done.error ?? 'failure'}). Diagnose, recover, continue toward "${gr.objective}", verify everything, and end with [GOAL_COMPLETE] only once fully verified.`
          : `Autonomous goal iteration ${nextIter}/${gr.max_iterations}. Continue working toward "${gr.objective}" without stopping. Complete the remaining milestones, verify the result, and end with [GOAL_COMPLETE] only once fully verified (or [GOAL_BLOCKED: <reason>] if blocked).`,
        extraInstructions: `[AUTONOMOUS GOAL MODE — ITERATION ${nextIter}/${gr.max_iterations}]\nObjective: ${gr.objective}\nKeep executing until verified complete, then emit [GOAL_COMPLETE].`,
      });
      db.prepare('UPDATE goal_runs SET last_run_id=?, updated_at=? WHERE id=?').run(nextRun.id, now(), goalRunId);
      emitSlash(gr.chat_id, gr.agent_id);
      runId = nextRun.id;
    }
  } catch (e: any) {
    log.warn('slash', `goal loop ${goalRunId} failed: ${e?.message ?? e}`);
    db.prepare("UPDATE goal_runs SET status='failed', summary=?, updated_at=? WHERE id=?").run(String(e?.message ?? e).slice(0, 200), now(), goalRunId);
    const gr = db.prepare('SELECT chat_id, agent_id FROM goal_runs WHERE id=?').get(goalRunId) as any;
    if (gr) emitSlash(gr.chat_id, gr.agent_id);
  }
}

// ---------- /loop repeating interval or count runner ----------
export function parseLoopArgs(raw: string): { intervalSec: number; maxIterations: number; prompt: string } {
  let s = raw.trim().replace(/^every\s+/i, '');
  let intervalSec = 300;
  let maxIterations = 0;

  // Support leading tokens like "30s", "5m", "2h", "5x", or both "3x 1m"
  for (let i = 0; i < 2; i++) {
    const dur = s.match(/^(\d+)\s*(s|sec|secs|m|min|mins|h|hr|hrs)\b\s*/i);
    if (dur) {
      const n = Number(dur[1]);
      const unit = dur[2].toLowerCase();
      const mult = unit.startsWith('h') ? 3600 : unit.startsWith('m') ? 60 : 1;
      intervalSec = Math.max(15, Math.min(86_400, n * mult));
      s = s.slice(dur[0].length);
      continue;
    }
    const cnt = s.match(/^(\d+)\s*x\b\s*/i);
    if (cnt) {
      maxIterations = Math.max(1, Math.min(50, Number(cnt[1])));
      if (i === 0) intervalSec = 15; // default fast cadence for fixed-count loops unless interval also given
      s = s.slice(cnt[0].length);
      continue;
    }
    break;
  }
  return { intervalSec, maxIterations, prompt: s.trim() };
}

export function startLoopJob(chat: Chat, agentId: string, rawArgs: string): { loopRun: LoopRun; run: RunRecord } {
  const { intervalSec, maxIterations, prompt } = parseLoopArgs(rawArgs);
  if (!prompt) throw new Error('Usage: /loop [30s|5m|3x] <task>');
  const id = newId('lpr');
  const ts = now();
  db.prepare('INSERT INTO loop_runs(id,chat_id,agent_id,prompt,interval_sec,max_iterations,iteration,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(id, chat.id, agentId, prompt, intervalSec, maxIterations, 1, 'running', ts, ts);

  const label = maxIterations > 0 ? `${maxIterations}x every ${intervalSec}s` : `every ${intervalSec}s`;
  appendRow(chat.id, 'event', { type: 'event', event: 'run', text: `Started /loop (${label}): ${prompt.slice(0, 120)}` });

  const firstRun = startRun({
    agentId,
    chatId: chat.id,
    origin: 'chat',
    input: prompt,
    display: `/loop (${label}) ${prompt}`,
    extraInstructions: `[LOOP ITERATION 1${maxIterations ? `/${maxIterations}` : ''}] Execute this check/task concisely and report the current status.`,
  });
  db.prepare('UPDATE loop_runs SET last_run_id=?, updated_at=? WHERE id=?').run(firstRun.id, now(), id);
  emitSlash(chat.id, agentId);
  void scheduleNextLoopTick(id, firstRun.id);
  return { loopRun: toLoopRun(db.prepare('SELECT * FROM loop_runs WHERE id=?').get(id)), run: firstRun };
}

async function scheduleNextLoopTick(loopId: string, lastRunId: string) {
  await whenFinished(lastRunId);
  const lr = db.prepare('SELECT * FROM loop_runs WHERE id=?').get(loopId) as any;
  if (!lr || lr.status !== 'running') return;
  if (pauseState().paused) {
    db.prepare("UPDATE loop_runs SET status='stopped', next_run_at=NULL, updated_at=? WHERE id=?").run(now(), loopId);
    emitSlash(lr.chat_id, lr.agent_id);
    return;
  }
  if (lr.max_iterations > 0 && lr.iteration >= lr.max_iterations) {
    db.prepare("UPDATE loop_runs SET status='completed', next_run_at=NULL, updated_at=? WHERE id=?").run(now(), loopId);
    appendRow(lr.chat_id, 'event', { type: 'event', event: 'run', text: `Completed /loop (${lr.iteration}/${lr.max_iterations} iterations).` });
    emitSlash(lr.chat_id, lr.agent_id);
    return;
  }
  const nextAt = now() + lr.interval_sec * 1000;
  db.prepare('UPDATE loop_runs SET next_run_at=?, updated_at=? WHERE id=?').run(nextAt, now(), loopId);
  emitSlash(lr.chat_id, lr.agent_id);

  const timer = setTimeout(() => {
    loopTimers.delete(loopId);
    const cur = db.prepare('SELECT * FROM loop_runs WHERE id=?').get(loopId) as any;
    if (!cur || cur.status !== 'running') return;
    const stop = (status: 'stopped' | 'failed') => {
      db.prepare('UPDATE loop_runs SET status=?, next_run_at=NULL, updated_at=? WHERE id=?').run(status, now(), loopId);
      emitSlash(cur.chat_id, cur.agent_id);
    };
    if (pauseState().paused) return stop('stopped');
    const nextIter = cur.iteration + 1;
    let run: RunRecord;
    try {
      run = startRun({
        agentId: cur.agent_id,
        chatId: cur.chat_id,
        origin: 'system',
        showInput: false,
        input: cur.prompt,
        extraInstructions: `[LOOP ITERATION ${nextIter}${cur.max_iterations ? `/${cur.max_iterations}` : ''}] Run this repeating check/task concisely and note what changed since the last iteration.`,
      });
    } catch (e: any) { // its agent is gone
      log.warn('slash', `loop ${loopId} could not continue: ${e?.message ?? e}`);
      return stop('failed');
    }
    db.prepare('UPDATE loop_runs SET iteration=?, last_run_id=?, next_run_at=NULL, updated_at=? WHERE id=?').run(nextIter, run.id, now(), loopId);
    emitSlash(cur.chat_id, cur.agent_id);
    void scheduleNextLoopTick(loopId, run.id);
  }, lr.interval_sec * 1000);
  timer.unref?.();
  loopTimers.set(loopId, timer);
}

// ---------- /swarm parallel coordinator + workers + verifier ----------
export function startSwarm(chat: Chat, coordinatorAgentId: string, rawObjective: string): SwarmRun {
  const objective = rawObjective.trim();
  if (!objective) throw new Error('Usage: /swarm <complex task>');
  const coordinator = getAgent(coordinatorAgentId);
  if (!coordinator) throw new Error('Agent not found');
  const held = budgetStop(coordinator.id);
  if (held) throw new Error(held);

  const id = newId('swm');
  const ts = now();
  const team = listAgents().filter((a) => a.status === 'ready');
  const pool = team.length ? team : [coordinator];
  const pickAgent = (idx: number) => pool[idx % pool.length];

  const defaultWorkers: SwarmWorker[] = [
    { id: newId('w'), agentId: pickAgent(0).id, agentName: pickAgent(0).name, role: 'Research & Context', subtask: `Analyze requirements, context, and constraints for: ${objective}`, status: 'queued', runId: null, summary: '' },
    { id: newId('w'), agentId: pickAgent(1).id, agentName: pickAgent(1).name, role: 'Implementation / Execution', subtask: `Design and produce the concrete solution or deliverables for: ${objective}`, status: 'queued', runId: null, summary: '' },
    { id: newId('w'), agentId: pickAgent(2).id, agentName: pickAgent(2).name, role: 'Verifier & Edge Cases', subtask: `Audit risks, edge cases, verification criteria, and quality checks for: ${objective}`, status: 'queued', runId: null, summary: '' },
  ];

  db.prepare('INSERT INTO swarm_runs(id,chat_id,coordinator_agent_id,objective,status,workers_json,synthesis,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(id, chat.id, coordinator.id, objective, 'planning', JSON.stringify(defaultWorkers), '', ts, ts);

  appendRow(chat.id, 'message', { type: 'message', role: 'user', text: `/swarm ${objective}` });
  appendRow(chat.id, 'event', { type: 'event', event: 'run', text: `Swarm started: dispatching ${defaultWorkers.length} parallel workers (${defaultWorkers.map((w) => `${w.agentName}: ${w.role}`).join(' · ')})` });
  emitSlash(chat.id, coordinator.id);

  void executeSwarm(id, chat, coordinator, objective, defaultWorkers);
  return toSwarmRun(db.prepare('SELECT * FROM swarm_runs WHERE id=?').get(id));
}

async function executeSwarm(swarmId: string, chat: Chat, coordinator: ReturnType<typeof getAgent> & object, objective: string, initialWorkers: SwarmWorker[]) {
  const workers = initialWorkers.map((w) => ({ ...w }));
  const swarm = { abort: new AbortController(), synthRunId: null as string | null };
  activeSwarms.set(swarmId, swarm);
  const stopped = () => swarm.abort.signal.aborted;
  const saveWorkers = (status: SwarmRun['status'], synthesis = '') => {
    if (stopped()) return; // stopSwarmRun recorded how it ended
    db.prepare('UPDATE swarm_runs SET status=?, workers_json=?, synthesis=?, updated_at=? WHERE id=?')
      .run(status, JSON.stringify(workers), synthesis, now(), swarmId);
    emitSlash(chat.id, coordinator.id);
  };

  try {
    saveWorkers('running');
    // Launch workers concurrently via isolated ephemeral Hermes turns so they execute in parallel without blocking the main chat session
    await Promise.all(workers.map(async (w) => {
      w.status = 'running';
      saveWorkers('running');
      const workerAgent = getAgent(w.agentId) ?? coordinator;
      try {
        const res = await runEphemeralHermesTurn({
          profile: workerAgent.profile,
          ...turnModel(workerAgent),
          usage: { label: 'Swarm workers', agentId: workerAgent.id, chatId: chat.id },
          input: `Swarm Objective: ${objective}\n\nYour Worker Role: ${w.role}\nYour Subtask: ${w.subtask}\n\nDeliver a thorough, concrete, self-contained report for the Swarm Coordinator.`,
          instructions: `You are ${workerAgent.name} acting as the "${w.role}" worker inside a Kano Bot /swarm run. Focus tightly on your subtask, be concrete and actionable, and keep your output clear and structured.`,
          timeoutMs: 120_000,
          sessionPrefix: `swarm_${swarmId.slice(-6)}`,
          signal: swarm.abort.signal,
        });
        w.status = 'done';
        w.summary = res.output || '(no output)';
      } catch (e: any) {
        w.status = 'failed';
        w.summary = `Error: ${String(e?.message ?? e).slice(0, 300)}`;
      }
      saveWorkers('running');
    }));

    if (stopped()) return;
    saveWorkers('verifying');
    const workerReports = workers.map((w, i) => `### Worker ${i + 1}: ${w.agentName} (${w.role}) [${w.status}]\n${w.summary}`).join('\n\n');
    const synthRun = startRun({
      agentId: coordinator.id,
      chatId: chat.id,
      origin: 'system',
      showInput: false,
      input: `Synthesize the following parallel /swarm worker results for the objective "${objective}" into one clear, verified final answer for the owner.\n\n${workerReports}`,
      extraInstructions: '[SWARM SYNTHESIS & VERIFICATION] Combine the parallel worker outputs, resolve any contradictions, highlight verified conclusions and next actions concisely.',
    });
    swarm.synthRunId = synthRun.id;
    const done = await whenFinished(synthRun.id);
    if (stopped()) return;
    const synthesis = String(done?.output ?? '').trim();
    const ok = done?.status === 'completed';
    saveWorkers(ok ? 'completed' : 'failed', synthesis);
    appendRow(chat.id, 'event', { type: 'event', event: 'run', text: `Swarm ${ok ? 'completed' : 'could not finish its final answer'} (${workers.filter((w) => w.status === 'done').length}/${workers.length} workers succeeded).` });
  } catch (e: any) {
    log.warn('slash', `swarm ${swarmId} failed: ${e?.message ?? e}`);
    saveWorkers('failed', String(e?.message ?? e));
  } finally {
    activeSwarms.delete(swarmId);
  }
}

// ---------- /btw temporary floating side chat ----------
export async function runBtwQuery(chat: Chat, question: string, history: { role: 'user' | 'assistant'; text: string }[] = []): Promise<BtwResponse> {
  const q = question.trim();
  if (!q) throw new Error('Ask a question for /btw.');
  const agent = getAgent(chat.agentId);
  if (!agent) throw new Error('Agent not found');
  if (!agent.model && !chat.modelOverride?.model) throw new Error(`${agent.name} needs a model configured before using /btw.`);
  const held = budgetStop(agent.id);
  if (held) throw new Error(held);

  // Read-only context snapshot from recent rows in this chat (never modifies main chat!)
  const recentRows = listRows(chat.id, { limit: 20 });
  const transcript = recentRows
    .filter((r) => r.body.type === 'message')
    .slice(-14)
    .map((r) => {
      const m = r.body as any;
      return `${m.role === 'user' ? 'Owner' : agent.name}: ${String(m.text ?? '').slice(0, 600)}`;
    })
    .join('\n');

  const priorSide = history
    .slice(-8)
    .map((h) => `${h.role === 'user' ? 'Owner (side)' : `${agent.name} (side)`}: ${h.text.slice(0, 600)}`)
    .join('\n');

  const input = [
    transcript ? `<current_chat_context title="${chat.title}">\n${transcript}\n</current_chat_context>` : '',
    priorSide ? `<side_thread>\n${priorSide}\n</side_thread>` : '',
    `Side question (/btw): ${q}`,
  ].filter(Boolean).join('\n\n');

  const o = chat.modelOverride;
  const res = await runEphemeralHermesTurn({
    profile: agent.profile,
    input,
    instructions: `You are ${agent.name} answering a quick, ephemeral /btw side question in Kano Bot. Use the read-only <current_chat_context> to answer directly and concisely. Do NOT modify files, run side-effect tools, or assume this exchange will be saved to the main conversation.`,
    provider: o?.provider || agent.provider || undefined,
    model: o?.model || agent.model || undefined,
    effort: o?.effort || 'low',
    timeoutMs: 60_000,
    sessionPrefix: 'btw',
    usage: { label: 'Side questions', agentId: agent.id, chatId: chat.id },
  });
  return { answer: res.output || '(no answer)', provider: res.provider, model: res.model };
}

export function promoteBtwToChat(chat: Chat, question: string, answer: string) {
  appendRow(chat.id, 'message', { type: 'message', role: 'user', text: `/btw ${question.trim()}` });
  appendRow(chat.id, 'message', { type: 'message', role: 'assistant', text: answer.trim() });
  emitChat(chat.id);
}

// ---------- main slash dispatcher ----------
export interface SlashResult {
  handled: boolean;
  command: string;
  notice?: string;
  runs?: RunRecord[];
  goalRun?: GoalRun;
  loopRun?: LoopRun;
  swarmRun?: SwarmRun;
  researchRun?: ResearchRun;
  btwQuestion?: string;
}

export async function executeSlashCommand(chat: Chat, text: string, opts: { agentId?: string } = {}): Promise<SlashResult | null> {
  const parsed = parseSlashInput(text);
  if (!parsed) return null;

  const agentId = opts.agentId && getAgent(opts.agentId) ? opts.agentId : chat.agentId;
  const agent = getAgent(agentId);
  if (!agent) throw new Error('Agent not found');

  switch (parsed.command) {
    case 'goal': {
      const { goalRun, run } = startGoalLoop(chat, agent.id, parsed.args);
      return { handled: true, command: 'goal', goalRun, runs: [run] };
    }
    case 'research': {
      const researchRun = startDeepResearch(chat, agent, parsed.args);
      return { handled: true, command: 'research', researchRun };
    }
    case 'loop': {
      const { loopRun, run } = startLoopJob(chat, agent.id, parsed.args);
      return { handled: true, command: 'loop', loopRun, runs: [run] };
    }
    case 'swarm': {
      const swarmRun = startSwarm(chat, agent.id, parsed.args);
      return { handled: true, command: 'swarm', swarmRun };
    }
    case 'btw': {
      // Handled interactively in floating side-chat pop-out, or can be invoked directly
      return { handled: true, command: 'btw', btwQuestion: parsed.args };
    }
    case 'grill-me': {
      const topic = parsed.args || 'the current task';
      const run = startRun({
        agentId: agent.id,
        chatId: chat.id,
        origin: 'chat',
        input: `Interview me about: ${topic}`,
        display: `/grill-me ${parsed.args}`.trim(),
        extraInstructions: [
          '[GRILL-ME MODE ACTIVE]',
          'The owner wants you to interview them thoroughly BEFORE executing any work or making edits.',
          'Rules:',
          '- Ask ONE sharp, high-value question at a time (never a wall of 10 questions at once).',
          '- Always propose your recommended default answer so the owner can accept or override quickly.',
          '- Probe edge cases, constraints, architecture choices, and desired outcomes.',
          '- Wait for the owner\'s answer after each question. Only summarize the final spec once key ambiguities are resolved.',
        ].join('\n'),
      });
      return { handled: true, command: 'grill-me', runs: [run] };
    }
    case 'plan': {
      const task = parsed.args || 'the current task';
      const run = startRun({
        agentId: agent.id,
        chatId: chat.id,
        origin: 'chat',
        input: `Create a concrete plan for: ${task}`,
        display: `/plan ${parsed.args}`.trim(),
        extraInstructions: '[PLAN MODE] Produce a crisp, numbered implementation plan with milestones, risks, and verification steps. Do NOT make edits or run destructive commands until the owner approves the plan.',
      });
      return { handled: true, command: 'plan', runs: [run] };
    }
    case 'remember': {
      if (!parsed.args) throw new Error('Usage: /remember <fact to store in Second Brain>');
      const rec = await retainMemory({
        content: parsed.args,
        scope: chat.projectId ? 'project' : 'global',
        projectId: chat.projectId ?? null,
        agentId: agent.id,
        chatId: chat.id,
        epistemicType: 'user_explicit',
        importance: 3,
        tags: ['slash-remember'],
      }, { kind: 'owner', label: 'You' });
      const msg = `Saved to Second Brain (${rec.scope}): "${rec.content}"`;
      appendRow(chat.id, 'event', { type: 'event', event: 'memory', text: msg });
      return { handled: true, command: 'remember', notice: msg };
    }
    case 'recall': {
      if (!parsed.args) throw new Error('Usage: /recall <query>');
      const [memRes, vaultHits] = await Promise.all([
        recallMemories({ query: parsed.args, actor: { kind: 'owner' }, agentId: agent.id, projectId: chat.projectId ?? null, limit: 6, includeVault: false }),
        Promise.resolve(searchVaultNotes(parsed.args, 4)),
      ]);
      const lines: string[] = [`Second Brain recall for "${parsed.args}":`];
      if (memRes.items.length) {
        lines.push('\nMemories:');
        for (const m of memRes.items) lines.push(`• [${m.scope}] ${m.content}`);
      }
      if (vaultHits.length) {
        lines.push('\nKnowledge Vault:');
        for (const v of vaultHits) lines.push(`• [[${v.path}]] — ${v.title}${v.summary ? `: ${v.summary}` : ''}`);
      }
      if (!memRes.items.length && !vaultHits.length) lines.push('No matching memories or vault notes found.');
      const textOut = lines.join('\n');
      appendRow(chat.id, 'notice', { type: 'notice', tone: 'info', text: textOut });
      return { handled: true, command: 'recall', notice: textOut };
    }
    case 'vault': {
      if (!parsed.args) throw new Error('Usage: /vault <search query> or /vault new <Title> | <content>');
      if (/^new\s+/i.test(parsed.args)) {
        const rest = parsed.args.replace(/^new\s+/i, '').trim();
        const [rawTitle, ...bodyParts] = rest.split('|');
        const title = (rawTitle ?? '').trim() || 'Quick Note';
        const slug = title.replace(/[^A-Za-z0-9 _-]/g, '').trim().slice(0, 80) || 'Quick Note';
        const content = bodyParts.length ? bodyParts.join('|').trim() : `# ${title}\n\n`;
        const note = writeVaultNote(`Inbox/${slug}.md`, content.startsWith('---') || content.startsWith('#') ? content : `# ${title}\n\n${content}`, OWNER, { reason: 'Created via /vault' });
        const msg = `Created Knowledge Vault note: ${note.path}`;
        appendRow(chat.id, 'event', { type: 'event', event: 'memory', text: msg });
        return { handled: true, command: 'vault', notice: msg };
      }
      const hits = searchVaultNotes(parsed.args, 8);
      const lines = hits.length
        ? [`Vault matches for "${parsed.args}":`, ...hits.map((h) => `• ${h.path} — ${h.title}${h.excerpt ? ` (${h.excerpt.slice(0, 100)})` : ''}`)]
        : [`No Knowledge Vault notes matched "${parsed.args}".`];
      const msg = lines.join('\n');
      appendRow(chat.id, 'notice', { type: 'notice', tone: 'info', text: msg });
      return { handled: true, command: 'vault', notice: msg };
    }
    case 'private': {
      const arg = parsed.args.toLowerCase();
      const current = isChatPrivate(chat.id);
      const next = arg === 'on' || arg === 'true' ? true : arg === 'off' || arg === 'false' ? false : !current;
      setChatPrivacy(chat.id, next);
      emitChat(chat.id);
      const msg = next ? 'Private mode ON — automatic memory retention is paused for this chat.' : 'Private mode OFF — Second Brain retention resumed for this chat.';
      appendRow(chat.id, 'event', { type: 'event', event: 'memory', text: msg });
      return { handled: true, command: 'private', notice: msg };
    }
    case 'orchestrator': {
      const arg = parsed.args.trim().toLowerCase();
      const cfg = effectiveOrchestrator(agent.id);
      const cur = chat.modelOverride ?? {};
      const isCurrentlyOn = cur.mode === 'orchestrator' || (cur.mode !== 'default' && cfg.enabled);

      if (arg === 'status') {
        const source = cur.mode ? 'chat override' : 'agent/global default';
        const msg = `Two-Model Orchestrator is currently ${isCurrentlyOn ? 'ON' : 'OFF'} for this chat (${source}). Use /orchestrator to toggle, or /orchestrator on|off|reset.`;
        appendRow(chat.id, 'notice', { type: 'notice', tone: 'info', text: msg });
        return { handled: true, command: 'orchestrator', notice: msg };
      }

      if (arg === 'reset' || arg === 'inherit' || arg === 'default') {
        const { mode: _ignored, ...rest } = cur;
        updateChat(chat.id, { modelOverride: Object.keys(rest).length ? rest : null });
        const msg = `Orchestrator reset to ${agent.name}'s default (${cfg.enabled ? 'ON' : 'OFF'}).`;
        appendRow(chat.id, 'event', { type: 'event', event: 'system', text: msg });
        return { handled: true, command: 'orchestrator', notice: msg };
      }

      let nextOn: boolean;
      if (!arg || arg === 'toggle') {
        nextOn = !isCurrentlyOn;
      } else if (arg === 'on' || arg === 'enable' || arg === 'true') {
        nextOn = true;
      } else if (arg === 'off' || arg === 'disable' || arg === 'false') {
        nextOn = false;
      } else {
        const msg = 'Usage: /orchestrator [on|off|status|reset]';
        appendRow(chat.id, 'notice', { type: 'notice', tone: 'info', text: msg });
        return { handled: true, command: 'orchestrator', notice: msg };
      }

      const nextMode = nextOn ? 'orchestrator' : 'default';
      updateChat(chat.id, { modelOverride: { ...cur, mode: nextMode } });
      const msg = nextOn
        ? 'Two-Model Orchestrator mode ENABLED for this chat (Planner + Executor).'
        : 'Two-Model Orchestrator mode DISABLED for this chat (standard single model).';
      appendRow(chat.id, 'event', { type: 'event', event: 'system', text: msg });
      return { handled: true, command: 'orchestrator', notice: msg };
    }
    case 'curator': {
      const sub = parsed.args.trim().toLowerCase();
      if (!sub || sub === 'status') {
        const snap = getAgentCuratorSnapshot(agent);
        const statusLabel = !snap.config.enabled ? 'DISABLED' : snap.state.paused ? 'PAUSED' : 'ENABLED';
        const lines = [
          `Curator for ${agent.name}: ${statusLabel} (runs: ${snap.state.runCount}, interval: ${snap.config.intervalHours}h, consolidation: ${snap.config.consolidate ? 'on' : 'off'})`,
          `Skills: ${snap.counts.managed} managed (${snap.counts.stale} stale), ${snap.counts.unmanaged} unmanaged, ${snap.counts.pinned} pinned, ${snap.counts.locked} locked, ${snap.counts.archived} archived · ${snap.backups.length} snapshot(s)`,
          snap.state.lastRunSummary ? `Last run: ${snap.state.lastRunSummary}` : 'No curator runs recorded yet.',
          'Use /curator dry-run | run | consolidate | pause | resume | backup, or open Settings → Curator.',
        ];
        const msg = lines.join('\n');
        appendRow(chat.id, 'notice', { type: 'notice', tone: 'info', text: msg });
        return { handled: true, command: 'curator', notice: msg };
      }
      if (sub === 'pause' || sub === 'resume') {
        const res = await setAgentCuratorPaused(agent, sub === 'pause');
        const msg = `Curator (${agent.name}): ${res.output}`;
        appendRow(chat.id, 'event', { type: 'event', event: 'system', text: msg });
        return { handled: true, command: 'curator', notice: msg };
      }
      if (sub === 'dry-run' || sub === 'dryrun' || sub === 'preview') {
        const res = await runAgentCurator(agent, { dryRun: true });
        const msg = `Curator dry-run (${agent.name}):\n${res.output}`;
        appendRow(chat.id, 'notice', { type: 'notice', tone: 'info', text: msg });
        return { handled: true, command: 'curator', notice: msg };
      }
      if (sub === 'run' || sub === 'consolidate') {
        const res = await runAgentCurator(agent, { dryRun: false, consolidate: sub === 'consolidate' });
        const msg = `Curator ${sub === 'consolidate' ? 'run + consolidate' : 'run'} (${agent.name}):\n${res.output}`;
        appendRow(chat.id, 'notice', { type: 'notice', tone: res.ok ? 'info' : 'error', text: msg });
        return { handled: true, command: 'curator', notice: msg };
      }
      if (sub === 'backup' || sub === 'snapshot') {
        const res = await backupAgentSkills(agent, 'slash-command');
        const msg = `Curator snapshot (${agent.name}): ${res.output}`;
        appendRow(chat.id, 'event', { type: 'event', event: 'system', text: msg });
        return { handled: true, command: 'curator', notice: msg };
      }
      const msg = 'Usage: /curator [status|dry-run|run|consolidate|pause|resume|backup]';
      appendRow(chat.id, 'notice', { type: 'notice', tone: 'info', text: msg });
      return { handled: true, command: 'curator', notice: msg };
    }
    case 'playbook': {
      const arg = parsed.args.trim();
      const all = listPlaybooks();
      if (!arg || /^list$/i.test(arg)) {
        const msg = all.length
          ? `Playbooks:\n${all.map((p) => `• ${p.name} (${p.steps.length} steps)${p.description ? ` — ${p.description}` : ''}`).join('\n')}\n\nRun one with: /playbook <name> [input]`
          : 'No playbooks yet. Create one in Routines → Playbooks or ask an agent to create one.';
        appendRow(chat.id, 'notice', { type: 'notice', tone: 'info', text: msg });
        return { handled: true, command: 'playbook', notice: msg };
      }
      // Match longest playbook name prefix so multi-word playbook names work cleanly with optional trailing input
      const lowerArg = arg.toLowerCase();
      const sorted = [...all].sort((a, b) => b.name.length - a.name.length);
      const matched = sorted.find((p) => lowerArg === p.name.toLowerCase() || lowerArg.startsWith(p.name.toLowerCase() + ' '))
        ?? sorted.find((p) => p.id === arg.split(/\s+/)[0]);
      if (!matched) {
        const msg = `No playbook matched "${arg}". Available: ${all.map((p) => p.name).join(', ') || 'none'}.`;
        appendRow(chat.id, 'notice', { type: 'notice', tone: 'warn', text: msg });
        return { handled: true, command: 'playbook', notice: msg };
      }
      const rest = lowerArg.startsWith(matched.name.toLowerCase())
        ? arg.slice(matched.name.length).trim()
        : arg.slice(matched.id.length).trim();
      const pbRun = startPlaybookRun(matched.id, { input: rest, chatId: chat.id });
      const msg = `Started playbook "${matched.name}" (${pbRun.stepResults.length} steps).`;
      return { handled: true, command: 'playbook', notice: msg };
    }
    case 'model': {
      const arg = parsed.args.trim();
      if (!arg) {
        const cur = chat.modelOverride;
        const cfg = effectiveOrchestrator(agent.id);
        const orchOn = cur?.mode === 'orchestrator' || (cur?.mode !== 'default' && cfg.enabled);
        const label = orchOn
          ? 'Orchestrator (Two-Model Planner + Executor)'
          : cur?.model ? `${cur.provider ? `${cur.provider}/` : ''}${cur.model}` : `${agent.provider}/${agent.model} (agent default)`;
        const msg = `Current chat model: ${label}. Use /orchestrator, /model <provider/model>, or /model reset.`;
        appendRow(chat.id, 'notice', { type: 'notice', tone: 'info', text: msg });
        return { handled: true, command: 'model', notice: msg };
      }
      if (/^(reset|default|clear)$/i.test(arg)) {
        updateChat(chat.id, { modelOverride: null });
        const msg = `Chat model reset to ${agent.name}'s default (${agent.provider}/${agent.model}).`;
        appendRow(chat.id, 'event', { type: 'event', event: 'system', text: msg });
        return { handled: true, command: 'model', notice: msg };
      }
      if (/^orchestrator$/i.test(arg)) {
        const cfg = effectiveOrchestrator(agent.id);
        const cur = chat.modelOverride ?? {};
        const isCurrentlyOn = cur.mode === 'orchestrator' || (cur.mode !== 'default' && cfg.enabled);
        const nextMode = isCurrentlyOn ? 'default' : 'orchestrator';
        updateChat(chat.id, { modelOverride: { ...cur, mode: nextMode } });
        const msg = nextMode === 'orchestrator'
          ? 'Two-Model Orchestrator mode ENABLED for this chat (Planner + Executor).'
          : 'Two-Model Orchestrator mode DISABLED for this chat (standard single model).';
        appendRow(chat.id, 'event', { type: 'event', event: 'system', text: msg });
        return { handled: true, command: 'model', notice: msg };
      }
      const slashIdx = arg.indexOf('/');
      const override = slashIdx > 0
        ? { provider: arg.slice(0, slashIdx).trim(), model: arg.slice(slashIdx + 1).trim(), mode: 'default' as const }
        : { model: arg, mode: 'default' as const };
      updateChat(chat.id, { modelOverride: override });
      const msg = `Chat model switched to ${override.provider ? `${override.provider}/` : ''}${override.model}.`;
      appendRow(chat.id, 'event', { type: 'event', event: 'system', text: msg });
      return { handled: true, command: 'model', notice: msg };
    }
    case 'summarize': {
      const run = startRun({
        agentId: agent.id,
        chatId: chat.id,
        origin: 'chat',
        input: 'Summarize this conversation concisely: key decisions, completed work, open questions, and concrete next steps.',
        display: '/summarize',
      });
      return { handled: true, command: 'summarize', runs: [run] };
    }
    case 'clear': {
      const newSession = `chat_${chat.id}_${token(6)}`;
      try { await hermesClient(agent.profile).deleteSession(sessionIdFor(chat, agent.id)); } catch { /* ignore */ }
      db.prepare('UPDATE chats SET hermes_session_id=?, updated_at=? WHERE id=?').run(newSession, now(), chat.id);
      emitChat(chat.id);
      const msg = 'Started a fresh context window for this chat.';
      appendRow(chat.id, 'event', { type: 'event', event: 'system', text: msg });
      return { handled: true, command: 'clear', notice: msg };
    }
    default:
      // Unknown slash command: fall through to normal message sending (so paths like "/Users/..." or custom prompts work normally!)
      return null;
  }
}
