import fs from 'node:fs';
import path from 'node:path';
import { getAgentCore, listAgentsCore } from './agents.js';
import { ensureMainChat } from './chats.js';
import { config } from './config.js';
import { db, now } from './db.js';
import { HermesError, hermesClient, profileDir } from './hermes/client.js';
import { hermes, hermesInstalled } from './hermes/cli.js';
import { OWNER, recordChange, type Actor } from './history.js';
import { diagnosticText } from './lib/diagnostic-text.js';
import { hub } from './lib/hub.js';
import { payloadHash } from './lib/ids.js';
import { log } from './lib/log.js';
import { forgetRoutineScripts, routineCode } from './routine-scripts.js';
import { archivedFailure, archivedOutcome, deliverRoutine } from './routine-output.js';
import type { Agent, Chat, EventRoutine, Routine, RoutineRun } from './types.js';

const JOB_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** Detect whether a Hermes cron job has run-to-run continuity enabled (`context_from` includes `"self"`). */
export function hasContinuity(job: { id?: unknown; continuity?: unknown; context_from?: unknown } | null | undefined): boolean {
  if (!job) return false;
  if (job.continuity === true) return true;
  const raw = job.context_from;
  const refs = Array.isArray(raw) ? raw : typeof raw === 'string' && raw.trim() ? [raw] : [];
  const id = job.id != null ? String(job.id) : '';
  return refs.some((r) => {
    const s = String(r ?? '').trim();
    return s.toLowerCase() === 'self' || (id !== '' && s === id);
  });
}

/** Add or remove `"self"` in a job's `context_from` list while leaving other upstream job refs untouched. */
export function applyContinuityRefs(contextFrom: unknown, jobId: string | undefined, enabled: boolean): string[] | null {
  const raw = Array.isArray(contextFrom) ? contextFrom : typeof contextFrom === 'string' && contextFrom.trim() ? [contextFrom] : [];
  const refs = raw.map((r) => String(r ?? '').trim()).filter(Boolean);
  const isSelf = (r: string) => r.toLowerCase() === 'self' || (!!jobId && r === jobId);
  if (enabled) {
    if (!refs.some(isSelf)) refs.push('self');
    return refs;
  }
  const filtered = refs.filter((r) => !isSelf(r));
  return filtered.length ? filtered : null;
}

/**
 * Routines are Hermes cron jobs. Hermes owns the schedule, the timezone
 * arithmetic (the profile's `timezone` is Europe/London, so 09:00 stays 09:00
 * across the clock changes), locking, and what happens to runs missed while the
 * machine was off (one catch-up run, never a backlog). The jobs live in the
 * agent's profile, so they survive restarts of both Kano and Hermes.
 *
 * Kano lists and controls them through Hermes's jobs API and shows each
 * meaningful result once in the agent's Main chat.
 */
const toRoutine = (agent: Agent, j: any): Routine => ({
  id: String(j.id), agentId: agent.id, name: String(j.name ?? 'Routine'), prompt: String(j.prompt ?? ''),
  schedule: typeof j.schedule === 'string' ? j.schedule : String(j.schedule?.expr ?? j.schedule?.display ?? j.schedule_display ?? ''),
  scheduleDisplay: String(j.schedule_display ?? j.schedule?.display ?? (typeof j.schedule === 'string' ? j.schedule : '')),
  timezone: String(j.timezone || config.timezone), enabled: j.enabled !== false && j.state !== 'paused', state: String(j.state ?? (j.enabled === false ? 'paused' : 'scheduled')),
  nextRunAt: j.next_run_at ? Date.parse(j.next_run_at) || null : null, lastRunAt: j.last_run_at ? Date.parse(j.last_run_at) || null : null,
  execution: j.live_execution ? { id:String(j.live_execution.id), status:String(j.live_execution.status), startedAt:Date.parse(j.live_execution.started_at || j.live_execution.claimed_at) || null, progressAt:Date.parse(j.live_execution.progress_at) || null } : null,
  manualRunPending: !!j.manual_run_at && j.manual_run_at === j.next_run_at,
  modelOverride: j.model || null, providerOverride: j.provider || null, noAgent: j.no_agent === true,
  pausedReason: j.paused_reason || null,
  lastStatus: j.last_status ?? null, lastError: j.last_error || j.last_delivery_error || null, catchUp: typeof j.catch_up === 'boolean' ? j.catch_up : null,
  continuity: hasContinuity(j),
  ...routineCode(agent.id, String(j.id), String(j.prompt ?? '')),
});

/** Only configuration changes invalidate an inspection. A tick can change
 * progress, timestamps or firing counts while the owner reviews an edit. */
export function routineRevision(r: Routine | EventRoutine) {
  const fields = 'triggerType' in r
    ? [r.triggerType, r.webhookProvider, r.hasWebhookSecret, r.filter, r.cooldownSec]
    : [r.schedule, r.timezone, r.continuity, r.modelOverride, r.providerOverride, r.noAgent];
  return payloadHash([r.agentId, r.id, r.name, r.prompt, r.enabled, ...fields]).slice(0, 16);
}

/** Only the list endpoint includes live executions. Resolve by exact id in the caller's profile. */
export async function getRoutine(agent: Agent, id: string): Promise<Routine | null> {
  if (!JOB_ID_RE.test(id)) throw new Error('Invalid routine ID.');
  const job = (await hermesClient(agent.profile).jobs()).find((item) => item.id === id);
  return job ? toRoutine(agent, job) : null;
}

export async function listRoutines(agentId?: string): Promise<{ routines: Routine[]; errors: { agentId: string; error: string }[] }> {
  const routines: Routine[] = [];
  const errors: { agentId: string; error: string }[] = [];
  const agents = (agentId ? [getAgentCore(agentId)].filter(Boolean) as Agent[] : listAgentsCore())
    .filter((a) => a.status !== 'error' && a.status !== 'provisioning');
  await Promise.all(agents.map(async (agent) => {
    try {
      const jobs = await hermesClient(agent.profile).jobs();
      const agentRoutines = jobs.map((j) => toRoutine(agent, j));
      routines.push(...agentRoutines);
      surfaceLiveRoutines(agent, agentRoutines);
    } catch (e: any) {
      errors.push({ agentId: agent.id, error: e instanceof HermesError ? e.message : String(e?.message ?? e) });
    }
  }));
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
  hub.emit({type:'live',state:{agentId:agent.id,chatId:'cron:'+agent.id,runId:r?.execution?.id??null,state,activity:state?{kind:state==='running'?'working':'queued',text:`Routine: ${r!.name}`,since:r?.execution?.startedAt??now()}:null,queued:0,startedAt:r?.execution?.startedAt??null}});
}

const changed = (agentId: string) => hub.emit({ type: 'changed', what: 'routines', agentId });

/**
 * Fallback writer for environments without the Hermes CLI binary (e.g. isolated unit tests).
 * Updates `context_from` inside `<profileDir>/cron/jobs.json` atomically.
 */
export function writeContinuityToJobsFile(profile: string, id: string, enabled: boolean): boolean {
  if (!JOB_ID_RE.test(id)) throw new Error('Invalid routine ID.');
  const file = path.join(profileDir(profile), 'cron', 'jobs.json');
  if (!fs.existsSync(file)) throw new Error(`Routine ${id} not found.`);
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const list: any[] = Array.isArray(raw) ? raw : Array.isArray(raw?.jobs) ? raw.jobs : [];
  const job = list.find((j) => String(j?.id) === id);
  if (!job) throw new Error(`Routine ${id} not found.`);
  const nextRefs = applyContinuityRefs(job.context_from, id, enabled);
  if (nextRefs) job.context_from = nextRefs;
  else delete job.context_from;
  const tmp = `${file}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(raw, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  return enabled;
}

/**
 * Toggle Hermes's native run-to-run continuity (`context_from: ["self"]`).
 * Hermes's gateway HTTP `/api/jobs` PATCH whitelist does not expose `context_from`,
 * so we delegate to Hermes's own `hermes -p <profile> cron edit <id> --[no-]continuity`
 * CLI which acquires `.jobs.lock`, preserves other `context_from` refs, and notifies
 * the scheduler.
 */
export async function setRoutineContinuity(agent: Agent, id: string, enabled: boolean) {
  if (!JOB_ID_RE.test(id)) throw new Error('Invalid routine ID.');
  if (hermesInstalled()) {
    const res = await hermes(['cron', 'edit', id, enabled ? '--continuity' : '--no-continuity'], {
      profile: agent.profile,
      timeoutMs: 30_000,
    });
    if (res.code !== 0) {
      const detail = (res.stderr || res.stdout || '').trim();
      throw new Error(detail || `Failed to ${enabled ? 'enable' : 'disable'} continuity for routine ${id}.`);
    }
  } else {
    writeContinuityToJobsFile(agent.profile, id, enabled);
  }
  changed(agent.id);
}

/** Hermes reserves model pins for the owner. Only an applied settings card
 * calls this. Use one locked CLI edit, as the jobs HTTP API ignores both fields. */
export async function setRoutineModel(agent: Agent, id: string, pin: boolean) {
  if (!JOB_ID_RE.test(id)) throw new Error('Invalid routine ID.');
  if (!hermesInstalled()) throw new Error('Hermes is unavailable. Check Settings → Advanced → Runtime.');
  const args = pin ? [`--model=${agent.model}`, `--provider=${agent.provider}`] : ['--unpin'];
  const result = await hermes(['cron', 'edit', id, ...args], { profile: agent.profile, timeoutMs: 30_000 });
  if (result.code !== 0) throw new Error('Hermes could not update the routine model. Inspect the routine before retrying.');
  changed(agent.id);
  const updated = await getRoutine(agent, id);
  if (!updated || updated.modelOverride !== (pin ? agent.model : null) || updated.providerOverride !== (pin ? agent.provider : null)) {
    throw new Error('Could not verify the routine model. Inspect the routine before retrying.');
  }
}

export async function createRoutine(agent: Agent, r: { name: string; prompt: string; schedule: string; paused?: boolean; continuity?: boolean }, actor: Actor = OWNER): Promise<Routine> {
  let job = await hermesClient(agent.profile).createJob({ name: r.name.trim().slice(0, 120), prompt: r.prompt.slice(0, 5000), schedule: r.schedule.trim(), deliver: 'local', ...(r.paused ? { paused: true } : {}) });
  if (r.continuity) {
    await setRoutineContinuity(agent, String(job.id), true);
    try { job = await hermesClient(agent.profile).job(String(job.id)); } catch { job = { ...job, context_from: ['self'] }; }
  }
  const routine = toRoutine(agent, job);
  recordChange({ actor, targetType: 'routine', targetId: routine.id, targetLabel: routine.name, action: 'create', reason: `Scheduled: ${routine.scheduleDisplay || routine.schedule}${routine.continuity ? ' (continuity on)' : ''}`, after: JSON.stringify({ name: r.name, prompt: r.prompt, schedule: r.schedule, continuity: routine.continuity }), restorable: false, restoreNote: 'Delete the routine from Tasks to remove it.' });
  changed(agent.id);
  return routine;
}
export async function updateRoutine(agent: Agent, id: string, p: { name?: string; prompt?: string; schedule?: string; continuity?: boolean }): Promise<Routine> {
  const { continuity, ...apiPatch } = p;
  let job: any = null;
  if (Object.keys(apiPatch).length) {
    job = await hermesClient(agent.profile).updateJob(id, apiPatch);
  }
  if (typeof continuity === 'boolean') {
    await setRoutineContinuity(agent, id, continuity);
    job = await hermesClient(agent.profile).job(id);
  }
  changed(agent.id);
  return toRoutine(agent, job ?? await hermesClient(agent.profile).job(id));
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
  forgetRoutineScripts(agent.id, id);
  changed(agent.id);
}

const outputDir = (agent: Agent, jobId: string) => path.join(profileDir(agent.profile), 'cron', 'output', jobId);

function parseRoutineRunFile(dir: string, jobId: string, f: string): RoutineRun {
  const full = path.join(dir, f);
  const text = fs.readFileSync(full, 'utf8');
  const m = f.match(/^(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})/);
  const stat = fs.statSync(full);
  const parsedStart = m ? Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`) : NaN;
  const failure = archivedFailure(text);
  const outcome = failure ?? archivedOutcome(text);
  return {
    id: f.replace(/\.md$/, ''), routineId: jobId,
    startedAt: Number.isFinite(parsedStart) ? parsedStart : stat.mtimeMs, finishedAt: stat.mtimeMs,
    status: failure ? 'failed' : outcome === null ? 'incomplete' : 'ok',
    summary: diagnosticText(outcome ?? '', 1200),
  };
}

/** Run history, read from the output files Hermes writes for each run. */
export function routineRuns(agent: Agent, jobId: string, limit = 20): RoutineRun[] {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(jobId)) return [];
  const dir = outputDir(agent, jobId);
  let files: string[] = [];
  try {
    const root = fs.realpathSync(profileDir(agent.profile));
    if (fs.realpathSync(dir) !== path.join(root, 'cron', 'output', jobId)) return [];
    files = fs.readdirSync(dir, { withFileTypes: true }).filter((f) => f.isFile() && f.name.endsWith('.md'))
      .map((f) => f.name).sort().reverse().slice(0, limit);
  } catch { return []; }
  return files.flatMap((f) => {
    try { return [parseRoutineRunFile(dir, jobId, f)]; }
    catch { return []; } // A run archive can disappear during retention cleanup.
  });
}
// Routines deliver directly into the agent's Main chat rather than a separate chat.
export function routinesChat(agent: Agent): Chat {
  return ensureMainChat(agent.id);
}

let pollingRoutines = false;

/** Show each finished routine run exactly once. Safe to call as often as we like, and after any restart. */
export async function surfaceRoutineRuns() {
  if (pollingRoutines) return;
  pollingRoutines = true;
  try {
    for (const agent of listAgentsCore()) {
      if (agent.status === 'error' || agent.status === 'provisioning') continue;
      let jobs: any[] = [];
      try { jobs = await hermesClient(agent.profile).jobs(); } catch { continue; }
      surfaceLiveRoutines(agent, jobs.map((j) => toRoutine(agent, j)));
      const cronOutRoot = path.join(profileDir(agent.profile), 'cron', 'output');
      if (!fs.existsSync(cronOutRoot)) continue;
      for (const j of jobs) {
        const jobId = String(j.id);
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(jobId)) continue;
        const dir = path.join(cronOutRoot, jobId);
        let files: string[] = [];
        try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort().reverse().slice(0, 5).reverse(); } catch { continue; }
        for (const f of files) {
          const runKey = f.replace(/\.md$/, '');
          if (db.prepare('SELECT 1 FROM routine_runs_seen WHERE agent_id=? AND job_id=? AND run_key=?').get(agent.id, jobId, runKey)) continue;
          const response = archivedOutcome(fs.readFileSync(path.join(dir, f), 'utf8'));
          if (response !== null && deliverRoutine(agent.id, jobId, String(j.name ?? 'Routine'), runKey,
            j.silent === true || j.deliver === 'silent' ? '' : response)) changed(agent.id);
        }
      }
    }
  } finally {
    pollingRoutines = false;
  }
}

let poll: NodeJS.Timeout | null = null;
export function startRoutineWatcher() {
  poll ??= setInterval(() => { surfaceRoutineRuns().catch((e) => log.warn('routines', `watcher: ${e?.message ?? e}`)); }, 20_000);
  poll.unref?.();
}
export function stopRoutineWatcher() {
  if (poll) { clearInterval(poll); poll = null; }
}
