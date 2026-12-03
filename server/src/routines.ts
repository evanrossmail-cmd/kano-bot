import fs from 'node:fs';
import path from 'node:path';
import { clip } from './activity.js';
import { getAgent, listAgents } from './agents.js';
import { appendRow, createChat, listChats } from './chats.js';
import { config } from './config.js';
import { db, now } from './db.js';
import { HermesError, hermesClient, profileDir } from './hermes/client.js';
import { OWNER, recordChange, type Actor } from './history.js';
import { hub } from './lib/hub.js';
import { log } from './lib/log.js';
import { notify } from './notifications.js';
import type { Agent, Chat, Routine, RoutineRun } from './types.js';

/**
 * Routines are Hermes cron jobs. Hermes owns the schedule, the timezone
 * arithmetic (the profile's `timezone` is Europe/London, so 09:00 stays 09:00
 * across the clock changes), locking, and what happens to runs missed while the
 * machine was off (one catch-up run, never a backlog). The jobs live in the
 * agent's profile, so they survive restarts of both Kano and Hermes.
 *
 * Kano lists and controls them through Hermes's jobs API and shows each
 * finished run once in the agent's "Routines" chat.
 */
const toRoutine = (agent: Agent, j: any): Routine => ({
  id: String(j.id), agentId: agent.id, name: String(j.name ?? 'Routine'), prompt: String(j.prompt ?? ''),
  schedule: typeof j.schedule === 'string' ? j.schedule : String(j.schedule?.expr ?? j.schedule?.display ?? j.schedule_display ?? ''),
  scheduleDisplay: String(j.schedule_display ?? j.schedule?.display ?? (typeof j.schedule === 'string' ? j.schedule : '')),
  timezone: String(j.timezone || config.timezone), enabled: j.enabled !== false && j.state !== 'paused', state: String(j.state ?? (j.enabled === false ? 'paused' : 'scheduled')),
  nextRunAt: j.next_run_at ? Date.parse(j.next_run_at) || null : null, lastRunAt: j.last_run_at ? Date.parse(j.last_run_at) || null : null,
  execution: j.live_execution ? { id:String(j.live_execution.id), status:String(j.live_execution.status), startedAt:Date.parse(j.live_execution.started_at || j.live_execution.claimed_at) || null, progressAt:Date.parse(j.live_execution.progress_at) || null } : null,
  lastStatus: j.last_status ?? null, lastError: j.last_error ?? null, catchUp: typeof j.catch_up === 'boolean' ? j.catch_up : null,
});

export async function listRoutines(agentId?: string): Promise<{ routines: Routine[]; errors: { agentId: string; error: string }[] }> {
  const routines: Routine[] = [];
  const errors: { agentId: string; error: string }[] = [];
  for (const agent of agentId ? [getAgent(agentId)].filter(Boolean) as Agent[] : listAgents()) {
    if (agent.status === 'error' || agent.status === 'provisioning') continue;
    try { for (const j of await hermesClient(agent.profile).jobs()) { const r=toRoutine(agent,j); routines.push(r); } surfaceLiveRoutines(agent,routines.filter(r=>r.agentId===agent.id)); }
    catch (e: any) { errors.push({ agentId: agent.id, error: e instanceof HermesError ? e.message : String(e?.message ?? e) }); }
  }
  return { routines, errors };
}

// Shared avatar state follows confirmed scheduler execution records, never a click.
const cronLive = new Map<string, string>();
function surfaceLiveRoutines(agent:Agent, routines:Routine[]) {
  const r=routines.find(x=>x.execution?.status==='running')??routines.find(x=>x.execution);
  const previous=cronLive.get(agent.id);
  if(!r&&!previous)return;
  const state = r?.execution?.status==='running'?'running':r?.execution?'queued':null;
  const signature=JSON.stringify([r?.execution?.id,state,r?.execution?.progressAt]);
  if(previous===signature)return;
  if(r)cronLive.set(agent.id,signature);else cronLive.delete(agent.id);
  hub.emit({type:'live',state:{agentId:agent.id,chatId:routinesChat(agent).id,runId:r?.execution?.id??null,state,activity:state?{kind:state==='running'?'working':'queued',text:`Routine: ${r!.name}`,since:r?.execution?.startedAt??now()}:null,queued:0,startedAt:r?.execution?.startedAt??null}});
}

const changed = (agentId: string) => hub.emit({ type: 'changed', what: 'routines', agentId });

export async function createRoutine(agent: Agent, r: { name: string; prompt: string; schedule: string; paused?: boolean }, actor: Actor = OWNER): Promise<Routine> {
  const job = await hermesClient(agent.profile).createJob({ name: r.name.trim().slice(0, 120), prompt: r.prompt.slice(0, 5000), schedule: r.schedule.trim(), deliver: 'local', ...(r.paused ? { paused: true } : {}) });
  const routine = toRoutine(agent, job);
  recordChange({ actor, targetType: 'routine', targetId: routine.id, targetLabel: routine.name, action: 'create', reason: `Scheduled: ${routine.scheduleDisplay || routine.schedule}`, after: JSON.stringify({ name: r.name, prompt: r.prompt, schedule: r.schedule }), restorable: false, restoreNote: 'Delete the routine from Tasks to remove it.' });
  changed(agent.id);
  return routine;
}
export async function updateRoutine(agent: Agent, id: string, p: { name?: string; prompt?: string; schedule?: string }): Promise<Routine> {
  const job = await hermesClient(agent.profile).updateJob(id, p);
  changed(agent.id);
  return toRoutine(agent, job);
}
export async function setRoutineEnabled(agent: Agent, id: string, enabled: boolean) {
  await (enabled ? hermesClient(agent.profile).resumeJob(id) : hermesClient(agent.profile).pauseJob(id));
  changed(agent.id);
}
export async function runRoutineNow(agent: Agent, id: string) {
  await hermesClient(agent.profile).runJob(id);
  changed(agent.id);
}
export async function deleteRoutine(agent: Agent, id: string) {
  await hermesClient(agent.profile).deleteJob(id);
  db.prepare('UPDATE feed_topics SET routine_id=NULL WHERE routine_id=?').run(id);
  changed(agent.id);
}

const outputDir = (agent: Agent, jobId: string) => path.join(profileDir(agent.profile), 'cron', 'output', jobId);

/** Run history, read from the output files Hermes writes for each run. */
export function routineRuns(agent: Agent, jobId: string, limit = 20): RoutineRun[] {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(jobId)) return [];
  let files: string[] = [];
  try { files = fs.readdirSync(outputDir(agent, jobId)).filter((f) => f.endsWith('.md')).sort().reverse().slice(0, limit); } catch { return []; }
  return files.map((f) => {
    const text = fs.readFileSync(path.join(outputDir(agent, jobId), f), 'utf8');
    const m = f.match(/^(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})/);
    const stat = fs.statSync(path.join(outputDir(agent, jobId), f));
    const parsedStart = m ? Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`) : NaN;
    const failed = /^#+\s*.*(failed|error)/im.test(text.slice(0, 400));
    return { id: f.replace(/\.md$/, ''), routineId: jobId, startedAt: Number.isFinite(parsedStart) ? parsedStart : stat.mtimeMs, finishedAt: stat.mtimeMs, status: failed ? 'failed' : 'ok', summary: clip(extractResponse(text), 1200) };
  });
}
/** Hermes writes a small report (prompt, then the response); show the response part. */
function extractResponse(text: string): string {
  const m = text.match(/##\s*Response\s*\n([\s\S]*)$/i);
  return (m ? m[1] : text).trim();
}

export function routinesChat(agent: Agent): Chat {
  return listChats(agent.id, true).find((c) => c.kind === 'routine' && c.agentId === agent.id) ?? createChat(agent.id, 'routine', 'Routines');
}

/** Show each finished routine run exactly once. Safe to call as often as we like, and after any restart. */
export async function surfaceRoutineRuns() {
  for (const agent of listAgents()) {
    if (agent.status === 'error' || agent.status === 'provisioning') continue;
    let jobs: any[] = [];
    try { jobs = await hermesClient(agent.profile).jobs(); } catch { continue; }
    surfaceLiveRoutines(agent, jobs.map((j) => toRoutine(agent, j)));
    if (!fs.existsSync(path.join(profileDir(agent.profile), 'cron', 'output'))) continue;
    for (const j of jobs) {
      for (const run of routineRuns(agent, String(j.id), 5).reverse()) {
        const seen = db.prepare('INSERT OR IGNORE INTO routine_runs_seen(agent_id,job_id,run_key,seen_at) VALUES (?,?,?,?)').run(agent.id, String(j.id), run.id, now());
        if (seen.changes !== 1) continue;
        const chat = routinesChat(agent);
        appendRow(chat.id, 'event', { type: 'event', event: 'routine', text: `Routine "${j.name}" ran`, ref: String(j.id) });
        appendRow(chat.id, 'message', { type: 'message', role: 'assistant', text: run.summary || '(no output)', from: { kind: 'routine', id: String(j.id), name: String(j.name) } }, { unread: true });
        if (run.status === 'failed') notify({ kind: 'failed', text: `Routine "${j.name}" (${agent.name}) reported a failure.`, agentId: agent.id, chatId: chat.id });
        changed(agent.id);
      }
    }
  }
}

let poll: NodeJS.Timeout | null = null;
export function startRoutineWatcher() {
  poll ??= setInterval(() => { surfaceRoutineRuns().catch((e) => log.warn('routines', `watcher: ${e?.message ?? e}`)); }, 20_000);
  poll.unref?.();
}
