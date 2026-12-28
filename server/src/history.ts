import { db, now } from './db.js';
import { hub } from './lib/hub.js';
import { newId } from './lib/ids.js';
import type { Change, ChangeDetail } from './types.js';

/**
 * Change history: a plain timeline of what was changed, by whom, why, and from
 * which run. A change is only marked restorable when Kanto holds the previous
 * content and owns the thing that changed. External effects (a sent email, an
 * action in a connected app, a command on the cloud computer) are recorded so
 * you can see them, and are explicitly marked as not reversible.
 */
export interface Actor { kind: 'owner' | 'agent' | 'system'; id: string | null; name: string }
export const OWNER: Actor = { kind: 'owner', id: null, name: 'You' };
export const SYSTEM: Actor = { kind: 'system', id: null, name: 'Kanto Bot' };

export interface ChangeInput {
  actor: Actor; targetType: Change['targetType']; targetId: string; targetLabel: string; action: Change['action'];
  reason?: string; runId?: string | null; chatId?: string | null; before?: string | null; after?: string | null;
  revBefore?: number | null; revAfter?: number | null; restorable?: boolean; restoreNote?: string | null;
}

export function recordChange(c: ChangeInput): string {
  const id = newId('chg');
  db.prepare(
    `INSERT INTO changes(id,at,actor_kind,actor_id,actor_name,target_type,target_id,target_label,action,reason,run_id,chat_id,before,after,rev_before,rev_after,restorable,restore_note)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(id, now(), c.actor.kind, c.actor.id, c.actor.name, c.targetType, c.targetId, c.targetLabel.slice(0, 200), c.action, (c.reason ?? '').slice(0, 400), c.runId ?? null, c.chatId ?? null, c.before ?? null, c.after ?? null, c.revBefore ?? null, c.revAfter ?? null, c.restorable ? 1 : 0, c.restoreNote ?? null);
  hub.emit({ type: 'changed', what: 'history' });
  return id;
}

const toChange = (r: any): Change => ({
  id: r.id, at: r.at, actor: { kind: r.actor_kind, id: r.actor_id, name: r.actor_name }, targetType: r.target_type, targetId: r.target_id, targetLabel: r.target_label,
  action: r.action, reason: r.reason, runId: r.run_id, chatId: r.chat_id, restorable: !!r.restorable && !r.undone_at && restorers.has(r.target_type), restoreNote: r.restore_note, undoneAt: r.undone_at,
  hasDiff: r.before != null || r.after != null,
});

export function listChanges(f: { targetType?: string; targetId?: string; runId?: string; agentId?: string; before?: number; limit?: number } = {}): Change[] {
  const where: string[] = [];
  const args: any[] = [];
  if (f.targetType) { where.push('target_type=?'); args.push(f.targetType); }
  if (f.targetId) { where.push('target_id=?'); args.push(f.targetId); }
  if (f.runId) { where.push('run_id=?'); args.push(f.runId); }
  if (f.agentId) { where.push("actor_kind='agent' AND actor_id=?"); args.push(f.agentId); }
  if (f.before) { where.push('at<?'); args.push(f.before); }
  return (db.prepare(`SELECT * FROM changes ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY at DESC, rowid DESC LIMIT ?`).all(...args, Math.min(f.limit ?? 100, 500)) as any[]).map(toChange);
}
export function getChange(id: string): ChangeDetail | null {
  const r = db.prepare('SELECT * FROM changes WHERE id=?').get(id) as any;
  return r ? { ...toChange(r), before: r.before, after: r.after } : null;
}

/**
 * Restorers put a target back to the state before a change. They receive the
 * revision the change produced; if the target has moved on since, they report a
 * conflict instead of overwriting the later edit.
 */
export type RestoreResult = { ok: true; note?: string } | { ok: false; conflict: boolean; message: string };
type Restorer = (change: any, opts: { overwriteLater: boolean; actor: Actor }) => RestoreResult;
const restorers = new Map<string, Restorer>();
export const registerRestorer = (targetType: string, fn: Restorer) => restorers.set(targetType, fn);

type CurrentRev = (targetId: string) => number | null;
const currentRev = new Map<string, CurrentRev>();
export const registerCurrentRev = (targetType: string, fn: CurrentRev) => currentRev.set(targetType, fn);

/** For targets without a numeric revision (files): reports whether the target changed after this change. */
type ConflictCheck = (change: any) => boolean;
const conflictChecks = new Map<string, ConflictCheck>();
export const registerConflictCheck = (targetType: string, fn: ConflictCheck) => conflictChecks.set(targetType, fn);

export interface UndoPreviewItem { change: Change; canRestore: boolean; conflict: boolean; note: string }

/** What undoing these changes would do, without doing it. Newest first, so several changes to one thing unwind in order. */
export function previewUndo(ids: string[]): UndoPreviewItem[] {
  const rows = ids.map((id) => db.prepare('SELECT * FROM changes WHERE id=?').get(id) as any).filter(Boolean).sort((a, b) => b.at - a.at);
  const firstSeen = new Set<string>();
  return rows.map((r) => {
    const change = toChange(r);
    const key = `${r.target_type}:${r.target_id}`;
    if (r.undone_at) return { change, canRestore: false, conflict: false, note: 'Already undone.' };
    if (!r.restorable || !restorers.has(r.target_type)) return { change, canRestore: false, conflict: false, note: r.restore_note ?? 'This kind of change cannot be reversed from here.' };
    const cur = currentRev.get(r.target_type)?.(r.target_id) ?? null;
    // Within one preview, only the newest change to a target is compared with the live revision; older ones follow it.
    const custom = conflictChecks.get(r.target_type);
    const conflict = !firstSeen.has(key) && (custom ? custom(r) : r.rev_after != null && cur != null && cur !== r.rev_after);
    firstSeen.add(key);
    return { change, canRestore: true, conflict, note: conflict ? 'This was edited again after this change. Restoring would discard the later edit unless you choose to keep it.' : 'Will be put back to how it was before this change.' };
  });
}

/** Undo the listed changes, skipping exclusions. Conflicting items are skipped unless listed in overwriteLater. */
export function undoChanges(ids: string[], opts: { exclude?: string[]; overwriteLater?: string[]; actor: Actor }): { id: string; ok: boolean; message: string }[] {
  const exclude = new Set(opts.exclude ?? []);
  const force = new Set(opts.overwriteLater ?? []);
  const out: { id: string; ok: boolean; message: string }[] = [];
  for (const item of previewUndo(ids)) {
    const id = item.change.id;
    if (exclude.has(id)) { out.push({ id, ok: false, message: 'Kept (excluded).' }); continue; }
    if (!item.canRestore) { out.push({ id, ok: false, message: item.note }); continue; }
    const r = db.prepare('SELECT * FROM changes WHERE id=?').get(id) as any;
    const res = restorers.get(r.target_type)!(r, { overwriteLater: force.has(id), actor: opts.actor });
    if (res.ok) {
      db.prepare('UPDATE changes SET undone_at=? WHERE id=?').run(now(), id);
      out.push({ id, ok: true, message: res.note ?? 'Restored.' });
    } else out.push({ id, ok: false, message: res.message });
  }
  hub.emit({ type: 'changed', what: 'history' });
  return out;
}
