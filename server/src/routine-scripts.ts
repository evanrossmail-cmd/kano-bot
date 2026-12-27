import fs from 'node:fs';
import path from 'node:path';
import { db, now } from './db.js';
import { profileDir } from './hermes/client.js';
import { hub } from './lib/hub.js';
import { payloadHash } from './lib/ids.js';
import type { RoutineScript } from './types.js';

/**
 * Code Mode for scheduled routines: once a run has worked out a script that does the job, later runs reuse it and the
 * model only writes the update. A script belongs to the instructions it was written for; new instructions retire it.
 * No row means Code Mode is on and nothing has been saved yet.
 */
const rowOf = (agentId: string, routineId: string) => db.prepare('SELECT * FROM routine_scripts WHERE agent_id=? AND routine_id=?').get(agentId, routineId) as any;
const promptHash = (prompt: string) => payloadHash(prompt.trim());
const changed = (agentId: string) => hub.emit({ type: 'changed', what: 'routines', agentId });

export function routineCode(agentId: string, routineId: string, prompt: string): { codeMode: boolean; script: RoutineScript | null } {
  const r = rowOf(agentId, routineId);
  return {
    codeMode: !r || !!r.enabled,
    script: r?.code ? {
      code: r.code, savedAt: r.saved_at, outdated: r.prompt_hash !== promptHash(prompt), runs: r.runs,
      lastRunAt: r.last_run_at, lastOk: r.last_ok === null ? null : !!r.last_ok, lastError: r.last_error, lastCalls: r.last_calls,
    } : null,
  };
}

export function setCodeMode(agentId: string, routineId: string, enabled: boolean) {
  db.prepare('INSERT INTO routine_scripts(agent_id,routine_id,enabled) VALUES (?,?,?) ON CONFLICT(agent_id,routine_id) DO UPDATE SET enabled=excluded.enabled').run(agentId, routineId, enabled ? 1 : 0);
  changed(agentId);
}
export function saveRoutineScript(agentId: string, routineId: string, prompt: string, code: string) {
  db.prepare(`INSERT INTO routine_scripts(agent_id,routine_id,code,prompt_hash,saved_at) VALUES (?,?,?,?,?)
    ON CONFLICT(agent_id,routine_id) DO UPDATE SET code=excluded.code, prompt_hash=excluded.prompt_hash, saved_at=excluded.saved_at, runs=0, last_run_at=NULL, last_ok=NULL, last_error=NULL, last_calls=NULL`)
    .run(agentId, routineId, code, promptHash(prompt), now());
  changed(agentId);
}
/** Forget the script but keep the Code Mode switch as it is: the next run writes a new one. */
export function clearRoutineScript(agentId: string, routineId: string) {
  db.prepare('UPDATE routine_scripts SET code=NULL WHERE agent_id=? AND routine_id=?').run(agentId, routineId);
  changed(agentId);
}
export function forgetRoutineScripts(agentId: string, routineId?: string) {
  db.prepare(`DELETE FROM routine_scripts WHERE agent_id=?${routineId ? ' AND routine_id=?' : ''}`).run(...(routineId ? [agentId, routineId] : [agentId]));
}
export function noteScriptRun(agentId: string, routineId: string, out: { ok: boolean; error?: string; calls: unknown[] }) {
  db.prepare('UPDATE routine_scripts SET runs=runs+1, last_run_at=?, last_ok=?, last_error=?, last_calls=? WHERE agent_id=? AND routine_id=?')
    .run(now(), out.ok ? 1 : 0, out.ok ? null : (out.error ?? 'It failed.').slice(0, 400), out.calls.length, agentId, routineId);
  changed(agentId);
}

/** One job as Hermes has it on disk. Read there because the plugin asks while Hermes is starting the run. */
export function jobOnDisk(profile: string, routineId: string): { id: string; name: string; prompt: string; lastRunAt: string | null } | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(profileDir(profile), 'cron', 'jobs.json'), 'utf8'));
    const j = (Array.isArray(raw) ? raw : raw?.jobs ?? []).find((x: any) => String(x?.id) === routineId);
    return j ? { id: routineId, name: String(j.name ?? 'Routine'), prompt: String(j.prompt ?? ''), lastRunAt: j.last_run_at ?? null } : null;
  } catch { return null; }
}

const WRITE_ONE = 'If this job needs several tool calls, make them in one run_code script. Once it has worked, and if later runs would take the same steps, keep it with save_routine_script so they can reuse it. Work out dates from new Date() and input.last_run_at instead of writing today\'s in. Do not save one when each step needs your judgement.';

/** What a scheduled run is told about Code Mode, added to its message as it starts. '' for any other turn. */
export function routineCodeNote(agent: { id: string; profile: string }, routineId: string): string {
  const note = codeNote(agent, routineId);
  return note && `<kano_turn>\n[Code Mode] ${note}\n</kano_turn>`;
}
function codeNote(agent: { id: string; profile: string }, routineId: string): string {
  const job = routineId ? jobOnDisk(agent.profile, routineId) : null;
  if (!job) return '';
  const { codeMode, script } = routineCode(agent.id, job.id, job.prompt);
  if (!codeMode) return '';
  if (!script) return WRITE_ONE;
  if (script.outdated) return `The instructions have changed since this routine's script was saved, so it is no longer used. ${WRITE_ONE}`;
  return 'This routine has a saved script that makes its tool calls. Call run_routine_script first, then write the update from what it returns, following the instructions above. If it fails, or what it returns no longer answers them, look at which calls it already made so that nothing is sent or changed twice, finish the job with your tools, and save a corrected script.';
}
