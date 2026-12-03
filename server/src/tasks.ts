import { db, now } from './db.js';
import { recordChange, registerCurrentRev, registerRestorer, type Actor } from './history.js';
import { hub } from './lib/hub.js';
import { newId } from './lib/ids.js';
import type { Goal, Task } from './types.js';

/** One-off tasks an agent is tracking, and the owner's goals. Schedules live in Hermes cron (routines.ts). */
export const toTask = (r: any): Task => ({ id: r.id, agentId: r.agent_id, chatId: r.chat_id, goalId: r.goal_id, title: r.title, note: r.note, state: r.state, progress: r.progress, runId: r.run_id, createdAt: r.created_at, updatedAt: r.updated_at });
export const getTask = (id: string): Task | null => { const r = db.prepare('SELECT * FROM tasks WHERE id=?').get(id) as any; return r ? toTask(r) : null; };
export const listTasks = (f: { agentId?: string; goalId?: string } = {}): Task[] =>
  (db.prepare(`SELECT * FROM tasks WHERE 1=1 ${f.agentId ? 'AND agent_id=@agentId' : ''} ${f.goalId ? 'AND goal_id=@goalId' : ''} ORDER BY (state IN ('done','cancelled','failed')) ASC, updated_at DESC LIMIT 300`).all(f as any) as any[]).map(toTask);

const TASK_STATES = ['todo', 'working', 'needs_input', 'done', 'cancelled', 'failed'];
const snapshot = (t: Task) => JSON.stringify({ title: t.title, note: t.note, state: t.state, progress: t.progress, goalId: t.goalId });

export function createTask(t: { agentId: string; chatId?: string | null; goalId?: string | null; title: string; note?: string; state?: Task['state']; progress?: number | null; runId?: string | null }, actor: Actor): Task {
  const id = newId('tsk');
  db.prepare('INSERT INTO tasks(id,agent_id,chat_id,goal_id,title,note,state,progress,run_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, t.agentId, t.chatId ?? null, t.goalId ?? null, t.title.trim().slice(0, 160) || 'Task', (t.note ?? '').slice(0, 2000), TASK_STATES.includes(t.state ?? '') ? t.state : 'working', t.progress ?? null, t.runId ?? null, now(), now());
  const task = getTask(id)!;
  recordChange({ actor, targetType: 'task', targetId: id, targetLabel: task.title, action: 'create', reason: 'Task created', runId: t.runId, chatId: t.chatId, after: snapshot(task), revBefore: 0, revAfter: 1, restorable: true });
  hub.emit({ type: 'changed', what: 'tasks', agentId: t.agentId });
  return task;
}

export function updateTask(id: string, p: Partial<Pick<Task, 'title' | 'note' | 'state' | 'progress' | 'goalId'>>, actor: Actor, ctx: { runId?: string | null; reason?: string; expectedRev?: number } = {}): Task | null {
  const r = db.prepare('SELECT * FROM tasks WHERE id=?').get(id) as any;
  if (!r) return null;
  if (ctx.expectedRev != null && ctx.expectedRev !== r.rev) throw new Error('This task changed since you opened it. Reload and try again.');
  const before = toTask(r);
  const next = {
    title: p.title !== undefined ? p.title.trim().slice(0, 160) || r.title : r.title,
    note: p.note !== undefined ? p.note.slice(0, 2000) : r.note,
    state: p.state !== undefined && TASK_STATES.includes(p.state) ? p.state : r.state,
    progress: p.progress !== undefined ? (p.progress == null ? null : Math.min(1, Math.max(0, p.progress))) : r.progress,
    goalId: p.goalId !== undefined ? p.goalId : r.goal_id,
  };
  db.prepare('UPDATE tasks SET title=?, note=?, state=?, progress=?, goal_id=?, rev=rev+1, updated_at=? WHERE id=?').run(next.title, next.note, next.state, next.progress, next.goalId, now(), id);
  const after = getTask(id)!;
  if (snapshot(before) !== snapshot(after)) recordChange({ actor, targetType: 'task', targetId: id, targetLabel: after.title, action: 'update', reason: ctx.reason ?? (before.state !== after.state ? `Marked ${after.state.replace('_', ' ')}` : 'Updated'), runId: ctx.runId, chatId: r.chat_id, before: snapshot(before), after: snapshot(after), revBefore: r.rev, revAfter: r.rev + 1, restorable: true });
  hub.emit({ type: 'changed', what: 'tasks', agentId: r.agent_id });
  if (before.state !== after.state && (after.state === 'done' || after.state === 'failed')) {
    void import('./event-routines.js').then(({ emitRoutineEvent }) => {
      emitRoutineEvent('task_completed', {
        summary: `Task "${after.title}" marked ${after.state}`,
        fields: { agentId: after.agentId, state: after.state, title: after.title },
        payload: { taskId: after.id, title: after.title, state: after.state, note: after.note, agentId: after.agentId },
      });
    }).catch(() => {});
  }
  return after;
}

export function deleteTask(id: string, actor: Actor) {
  const r = db.prepare('SELECT * FROM tasks WHERE id=?').get(id) as any;
  if (!r) return;
  db.prepare('DELETE FROM tasks WHERE id=?').run(id);
  recordChange({ actor, targetType: 'task', targetId: id, targetLabel: r.title, action: 'delete', reason: 'Deleted', before: JSON.stringify(r), restorable: true });
  hub.emit({ type: 'changed', what: 'tasks', agentId: r.agent_id });
}

registerCurrentRev('task', (id) => (db.prepare('SELECT rev FROM tasks WHERE id=?').get(id) as any)?.rev ?? null);
registerRestorer('task', (c, opts) => {
  if (c.action === 'delete') {
    const r = JSON.parse(c.before);
    if (db.prepare('SELECT 1 FROM tasks WHERE id=?').get(r.id)) return { ok: false, conflict: false, message: 'The task already exists.' };
    if (!db.prepare('SELECT 1 FROM agents WHERE id=?').get(r.agent_id)) return { ok: false, conflict: false, message: 'The agent that owned this task was deleted.' };
    db.prepare('INSERT INTO tasks(id,agent_id,chat_id,goal_id,title,note,state,progress,run_id,rev,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(r.id, r.agent_id, r.chat_id, r.goal_id, r.title, r.note, r.state, r.progress, r.run_id, r.rev + 1, r.created_at, now());
    hub.emit({ type: 'changed', what: 'tasks', agentId: r.agent_id });
    return { ok: true, note: 'Task restored.' };
  }
  const r = db.prepare('SELECT * FROM tasks WHERE id=?').get(c.target_id) as any;
  if (!r) return { ok: false, conflict: false, message: 'The task no longer exists.' };
  if (r.rev !== c.rev_after && !opts.overwriteLater) return { ok: false, conflict: true, message: `"${r.title}" was changed again afterwards. Nothing was changed.` };
  if (c.action === 'create') { deleteTask(r.id, opts.actor); return { ok: true, note: 'Task removed.' }; }
  const b = JSON.parse(c.before);
  updateTask(r.id, { title: b.title, note: b.note, state: b.state, progress: b.progress, goalId: b.goalId }, opts.actor, { reason: 'Undid an earlier change' });
  return { ok: true };
});

// ---------- goals ----------
const toGoal = (r: any, taskIds?: string[]): Goal => ({
  id: r.id, title: r.title, detail: r.detail, kind: r.kind, status: r.status, agentId: r.agent_id, nextSteps: JSON.parse(r.next_steps || '[]'),
  taskIds: taskIds ?? (db.prepare('SELECT id FROM tasks WHERE goal_id=? ORDER BY updated_at DESC').all(r.id) as any[]).map((t) => t.id), createdAt: r.created_at, updatedAt: r.updated_at,
});
export const listGoals = (): Goal[] => {
  const rows = db.prepare("SELECT * FROM goals ORDER BY (status='done') ASC, updated_at DESC").all() as any[];
  if (!rows.length) return [];
  const tasksByGoal = new Map<string, string[]>();
  for (const t of db.prepare('SELECT id, goal_id FROM tasks WHERE goal_id IS NOT NULL ORDER BY updated_at DESC').all() as { id: string; goal_id: string }[]) {
    let list = tasksByGoal.get(t.goal_id);
    if (!list) { list = []; tasksByGoal.set(t.goal_id, list); }
    list.push(t.id);
  }
  return rows.map((r) => toGoal(r, tasksByGoal.get(r.id) ?? []));
};
export const getGoal = (id: string): Goal | null => { const r = db.prepare('SELECT * FROM goals WHERE id=?').get(id) as any; return r ? toGoal(r) : null; };
const goalSnap = (g: Goal) => JSON.stringify({ title: g.title, detail: g.detail, kind: g.kind, status: g.status, agentId: g.agentId, nextSteps: g.nextSteps });

export function createGoal(g: { title: string; detail?: string; kind?: Goal['kind']; agentId?: string | null }, actor: Actor): Goal {
  const id = newId('goal');
  db.prepare('INSERT INTO goals(id,title,detail,kind,agent_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').run(id, g.title.trim().slice(0, 160) || 'Goal', (g.detail ?? '').slice(0, 2000), g.kind === 'work' ? 'work' : 'personal', g.agentId ?? null, now(), now());
  const goal = getGoal(id)!;
  recordChange({ actor, targetType: 'goal', targetId: id, targetLabel: goal.title, action: 'create', reason: 'Goal created', after: goalSnap(goal), revBefore: 0, revAfter: 1, restorable: true });
  hub.emit({ type: 'changed', what: 'goals' });
  return goal;
}
export function updateGoal(id: string, p: Partial<Pick<Goal, 'title' | 'detail' | 'kind' | 'status' | 'agentId' | 'nextSteps'>>, actor: Actor, ctx: { runId?: string | null; reason?: string } = {}): Goal | null {
  const r = db.prepare('SELECT * FROM goals WHERE id=?').get(id) as any;
  if (!r) return null;
  const before = toGoal(r);
  db.prepare('UPDATE goals SET title=?, detail=?, kind=?, status=?, agent_id=?, next_steps=?, rev=rev+1, updated_at=? WHERE id=?').run(
    p.title !== undefined ? p.title.trim().slice(0, 160) || r.title : r.title, p.detail !== undefined ? p.detail.slice(0, 2000) : r.detail,
    p.kind ?? r.kind, p.status ?? r.status, p.agentId !== undefined ? p.agentId : r.agent_id, p.nextSteps !== undefined ? JSON.stringify(p.nextSteps.slice(0, 40)) : r.next_steps, now(), id);
  const after = getGoal(id)!;
  if (goalSnap(before) !== goalSnap(after)) recordChange({ actor, targetType: 'goal', targetId: id, targetLabel: after.title, action: 'update', reason: ctx.reason ?? 'Updated', runId: ctx.runId, before: goalSnap(before), after: goalSnap(after), revBefore: r.rev, revAfter: r.rev + 1, restorable: true });
  hub.emit({ type: 'changed', what: 'goals' });
  return after;
}
export function deleteGoal(id: string, actor: Actor) {
  const r = db.prepare('SELECT * FROM goals WHERE id=?').get(id) as any;
  if (!r) return;
  db.prepare('UPDATE tasks SET goal_id=NULL WHERE goal_id=?').run(id);
  db.prepare('DELETE FROM goals WHERE id=?').run(id);
  recordChange({ actor, targetType: 'goal', targetId: id, targetLabel: r.title, action: 'delete', reason: 'Deleted', before: JSON.stringify(r), restorable: true });
  hub.emit({ type: 'changed', what: 'goals' });
}
/** An agent may only SUGGEST a next step; it shows as a suggestion until the owner ticks or removes it. */
export function suggestStep(goalId: string, text: string, by: string, actor: Actor, runId?: string | null): Goal | null {
  const g = getGoal(goalId);
  if (!g) return null;
  return updateGoal(goalId, { nextSteps: [...g.nextSteps, { id: newId('stp'), text: text.trim().slice(0, 240), done: false, suggestedBy: by }] }, actor, { runId, reason: 'Suggested a next step' });
}

registerCurrentRev('goal', (id) => (db.prepare('SELECT rev FROM goals WHERE id=?').get(id) as any)?.rev ?? null);
registerRestorer('goal', (c, opts) => {
  if (c.action === 'delete') {
    const r = JSON.parse(c.before);
    if (db.prepare('SELECT 1 FROM goals WHERE id=?').get(r.id)) return { ok: false, conflict: false, message: 'The goal already exists.' };
    db.prepare('INSERT INTO goals(id,title,detail,kind,status,agent_id,next_steps,rev,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)').run(r.id, r.title, r.detail, r.kind, r.status, r.agent_id, r.next_steps, r.rev + 1, r.created_at, now());
    hub.emit({ type: 'changed', what: 'goals' });
    return { ok: true, note: 'Goal restored (links to its tasks are not restored).' };
  }
  const r = db.prepare('SELECT * FROM goals WHERE id=?').get(c.target_id) as any;
  if (!r) return { ok: false, conflict: false, message: 'The goal no longer exists.' };
  if (r.rev !== c.rev_after && !opts.overwriteLater) return { ok: false, conflict: true, message: `"${r.title}" was changed again afterwards. Nothing was changed.` };
  if (c.action === 'create') { deleteGoal(r.id, opts.actor); return { ok: true, note: 'Goal removed.' }; }
  updateGoal(r.id, JSON.parse(c.before), opts.actor, { reason: 'Undid an earlier change' });
  return { ok: true };
});
