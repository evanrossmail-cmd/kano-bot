import { getAgentCore, mainAgent } from '../agents.js';
import { appendRow, ensureMainChat, patchRow } from '../chats.js';
import { config } from '../config.js';
import { db, now } from '../db.js';
import { createDraft } from '../drafts.js';
import { OWNER, recordChange } from '../history.js';
import { hub } from '../lib/hub.js';
import { newId } from '../lib/ids.js';
import { noteFileName } from '../lib/slug.js';
import { macCalendarCreate, macFinderMove, macRemindersCreate } from '../macos-native.js';
import { addChatNote } from '../notes.js';
import { notify } from '../notifications.js';
import { unusedVaultPath, writeVaultNote } from '../vault-notes.js';
import { recordProactiveFeedback } from './attention.js';
import type { CardBody } from '../types.js';
import type { StagedActionKind, StagedActionRecord, StagedActionStatus } from './types.js';

type StagedActionCard = Extract<CardBody, { card: 'staged_action' }>;

const VALID_KINDS: StagedActionKind[] = [
  'calendar_event',
  'reminder_create',
  'finder_move',
  'vault_note',
  'draft_bundle',
];

function rowToStaged(r: any): StagedActionRecord {
  let payload: Record<string, unknown> = {};
  let details: { label: string; value: string }[] = [];
  try {
    const p = JSON.parse(r.payload_json || '{}');
    if (p && typeof p === 'object') payload = p;
  } catch { /* ignore */ }
  try {
    const d = JSON.parse(r.details_json || '[]');
    if (Array.isArray(d)) details = d;
  } catch { /* ignore */ }
  return {
    id: r.id,
    kind: r.kind as StagedActionKind,
    title: r.title,
    summary: r.summary ?? '',
    payload,
    details,
    status: r.status as StagedActionStatus,
    resultText: r.result_text ?? null,
    error: r.error ?? null,
    agentId: r.agent_id ?? null,
    chatId: r.chat_id ?? null,
    rowSeq: r.row_seq == null ? null : Number(r.row_seq),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    resolvedAt: r.resolved_at == null ? null : Number(r.resolved_at),
  };
}

function toCard(rec: StagedActionRecord): StagedActionCard {
  return {
    type: 'card',
    card: 'staged_action',
    actionId: rec.id,
    kind: rec.kind,
    title: rec.title,
    summary: rec.summary,
    details: rec.details,
    status: rec.status,
    ...(rec.resultText ? { resultText: rec.resultText } : {}),
    ...(rec.error ? { error: rec.error } : {}),
  };
}

function refreshCard(id: string): StagedActionRecord | null {
  const rec = getStagedAction(id);
  if (!rec) return null;
  if (rec.chatId && rec.rowSeq != null) {
    patchRow<StagedActionCard>(rec.chatId, rec.rowSeq, () => toCard(rec));
  }
  hub.emit({ type: 'changed', what: 'proactive' });
  return rec;
}

function buildDetails(kind: StagedActionKind, payload: Record<string, unknown>): { label: string; value: string }[] {
  const details: { label: string; value: string }[] = [];
  const push = (label: string, val: unknown) => {
    const s = String(val ?? '').trim();
    if (s) details.push({ label, value: s.slice(0, 180) });
  };
  if (kind === 'calendar_event') {
    push('Event', payload.title);
    push('Start', payload.startIso || payload.start_iso);
    push('End', payload.endIso || payload.end_iso);
    push('Calendar', payload.calendar);
    push('Location', payload.location);
  } else if (kind === 'reminder_create') {
    push('Reminder', payload.title);
    push('Due', payload.dueIso || payload.due_iso);
    push('List', payload.listName || payload.list_name);
    push('Notes', payload.notes);
  } else if (kind === 'finder_move') {
    push('From', payload.sourcePath || payload.source_path);
    push('To', payload.destinationPath || payload.destination_path);
  } else if (kind === 'vault_note') {
    push('Path', payload.path);
    push('Preview', String(payload.content ?? '').replace(/\s+/g, ' ').slice(0, 140));
  } else if (kind === 'draft_bundle') {
    const to = Array.isArray(payload.to) ? payload.to.join(', ') : payload.to;
    push('To', to);
    push('Subject', payload.subject);
    if (payload.reminderTitle) push('Reminder', payload.reminderTitle);
    if (payload.vaultPath) push('Vault note', payload.vaultPath);
  }
  return details.slice(0, 6);
}

export function getStagedAction(id: string): StagedActionRecord | null {
  const r = db.prepare('SELECT * FROM proactive_staged_actions WHERE id=?').get(id) as any;
  return r ? rowToStaged(r) : null;
}

export function listStagedActions(opts: { status?: StagedActionStatus | 'all'; limit?: number } = {}): StagedActionRecord[] {
  const limit = Math.max(1, Math.min(100, opts.limit ?? 25));
  if (opts.status && opts.status !== 'all') {
    return (db.prepare('SELECT * FROM proactive_staged_actions WHERE status=? ORDER BY created_at DESC LIMIT ?').all(opts.status, limit) as any[]).map(rowToStaged);
  }
  return (db.prepare('SELECT * FROM proactive_staged_actions ORDER BY created_at DESC LIMIT ?').all(limit) as any[]).map(rowToStaged);
}

export function createStagedAction(input: {
  kind: StagedActionKind;
  title: string;
  summary?: string;
  payload: Record<string, unknown>;
  details?: { label: string; value: string }[];
  agentId?: string | null;
  chatId?: string | null;
  notifyDesktop?: boolean;
}): StagedActionRecord {
  if (!VALID_KINDS.includes(input.kind)) {
    throw new Error(`Unsupported staged action kind: ${input.kind}`);
  }
  const ts = now();
  const id = newId('stg');
  const title = input.title.replace(/\s+/g, ' ').trim().slice(0, 160);
  if (!title) throw new Error('Staged action title is required.');
  const summary = (input.summary ?? '').trim().slice(0, 400);
  const details = input.details?.length ? input.details.slice(0, 6) : buildDetails(input.kind, input.payload);

  const agent = (input.agentId ? getAgentCore(input.agentId) : null) ?? mainAgent();
  const chatId = input.chatId ?? (agent ? ensureMainChat(agent.id).id : null);

  db.prepare(`
    INSERT INTO proactive_staged_actions(
      id, kind, title, summary, payload_json, details_json, status, agent_id, chat_id, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,'pending',?,?,?,?)
  `).run(
    id,
    input.kind,
    title,
    summary,
    JSON.stringify(input.payload ?? {}),
    JSON.stringify(details),
    agent?.id ?? null,
    chatId,
    ts,
    ts,
  );

  let rec = getStagedAction(id)!;
  if (chatId) {
    const row = appendRow(chatId, 'card', toCard(rec), { unread: true });
    db.prepare('UPDATE proactive_staged_actions SET row_seq=? WHERE id=?').run(row.seq, id);
    rec = getStagedAction(id)!;
  }

  if (input.notifyDesktop) {
    notify({
      kind: 'agent',
      title: `Ready to apply: ${title}`,
      text: summary || details.map((d) => `${d.label}: ${d.value}`).join(' · ').slice(0, 260),
      priority: 'normal',
      agentId: agent?.id ?? null,
      chatId,
      category: 'kano.staged',
      metadata: { stagedActionId: id, proactiveCategory: 'staged_action' },
    });
  }

  hub.emit({ type: 'changed', what: 'proactive' });
  return rec;
}

/** Atomically execute a staged action on 1-click owner approval (from inline card or notification banner). */
export async function applyStagedAction(
  id: string,
  opts?: { skipFeedback?: boolean },
): Promise<{ ok: true; action: StagedActionRecord } | { ok: false; status: number; error: string; action?: StagedActionRecord }> {
  const rec = getStagedAction(id);
  if (!rec) return { ok: false, status: 404, error: 'Staged action not found.' };
  if (rec.status === 'applied') return { ok: true, action: rec };
  if (!['pending', 'failed'].includes(rec.status)) {
    return { ok: false, status: 409, error: `Staged action is already ${rec.status}.`, action: rec };
  }

  const claimed = db.prepare("UPDATE proactive_staged_actions SET status='applying', error=NULL, updated_at=? WHERE id=? AND status IN ('pending','failed')").run(now(), id);
  if (claimed.changes !== 1) {
    return { ok: false, status: 409, error: 'Staged action is already being applied.', action: getStagedAction(id) ?? rec };
  }
  refreshCard(id);

  try {
    const p = rec.payload;
    let resultText = '';

    if (rec.kind === 'calendar_event') {
      const title = String(p.title || rec.title);
      const startIso = String(p.startIso || p.start_iso || '');
      const endIso = p.endIso || p.end_iso ? String(p.endIso || p.end_iso) : undefined;
      if (!startIso) throw new Error('start_iso is required for calendar_event.');
      if (config.testMode) {
        resultText = `Scheduled "${title}" for ${startIso} (test mode).`;
      } else {
        const res = await macCalendarCreate({
          title,
          startIso,
          endIso,
          calendar: p.calendar ? String(p.calendar) : undefined,
          location: p.location ? String(p.location) : undefined,
          notes: p.notes ? String(p.notes) : undefined,
        });
        resultText = `Added "${res.title}" to ${res.calendar}.`;
      }
    } else if (rec.kind === 'reminder_create') {
      const title = String(p.title || rec.title);
      const dueIso = p.dueIso || p.due_iso ? String(p.dueIso || p.due_iso) : undefined;
      if (config.testMode) {
        resultText = `Created reminder "${title}" (test mode).`;
      } else {
        const res = await macRemindersCreate({
          title,
          listName: p.listName || p.list_name ? String(p.listName || p.list_name) : undefined,
          dueIso,
          notes: p.notes ? String(p.notes) : undefined,
        });
        resultText = `Added reminder "${res.title}" to ${res.list}.`;
      }
    } else if (rec.kind === 'finder_move') {
      const src = String(p.sourcePath || p.source_path || '');
      const dst = String(p.destinationPath || p.destination_path || '');
      if (!src || !dst) throw new Error('source_path and destination_path are required for finder_move.');
      if (config.testMode) {
        resultText = `Moved ${src} → ${dst} (test mode).`;
      } else {
        const res = await macFinderMove(src, dst);
        resultText = `Moved ${res.from} → ${res.to}.`;
      }
    } else if (rec.kind === 'vault_note') {
      const rel = p.path ? String(p.path) : unusedVaultPath(`Notes/${noteFileName(rec.title, 'Note')}.md`);
      const content = String(p.content || rec.summary || '');
      writeVaultNote(rel, content, OWNER, { reason: `Applied staged action: ${rec.title}` });
      resultText = `Saved note to Vault at ${rel}.`;
    } else if (rec.kind === 'draft_bundle') {
      const chatId = rec.chatId ?? (mainAgent() ? ensureMainChat(mainAgent()!.id).id : null);
      const agentId = rec.agentId ?? mainAgent()?.id ?? '';
      // What is made is noted as it is made, so trying again after a failure does not make it twice.
      const made = (p.made ?? {}) as Record<string, string>;
      const createdParts: string[] = Object.values(made);
      const note = (part: string, text: string) => {
        made[part] = text;
        createdParts.push(text);
        db.prepare('UPDATE proactive_staged_actions SET payload_json=? WHERE id=?').run(JSON.stringify({ ...p, made }), id);
      };
      if (!made.draft && chatId && agentId && (p.to || p.subject || p.body)) {
        const draftCard = createDraft({ chatId, agentId, runId: null }, {
          to: Array.isArray(p.to) ? p.to.map(String) : typeof p.to === 'string' ? [p.to] : [],
          cc: Array.isArray(p.cc) ? p.cc.map(String) : [],
          subject: String(p.subject || rec.title),
          body: String(p.body || rec.summary || ''),
        });
        note('draft', `created email draft (${draftCard.draftId})`);
      }
      if (!made.vault && p.vaultPath && p.vaultContent) {
        writeVaultNote(String(p.vaultPath), String(p.vaultContent), OWNER, { reason: `Applied bundle: ${rec.title}` });
        note('vault', `saved ${String(p.vaultPath)}`);
      }
      if (!made.reminder && p.reminderTitle) {
        if (config.testMode) {
          note('reminder', `queued reminder "${String(p.reminderTitle)}"`);
        } else {
          await macRemindersCreate({ title: String(p.reminderTitle), dueIso: p.reminderDueIso ? String(p.reminderDueIso) : undefined });
          note('reminder', `added reminder "${String(p.reminderTitle)}"`);
        }
      }
      resultText = createdParts.length ? `Done: ${createdParts.join(', ')}.` : 'Applied bundle.';
    }

    const doneAt = now();
    db.prepare("UPDATE proactive_staged_actions SET status='applied', result_text=?, error=NULL, updated_at=?, resolved_at=? WHERE id=?").run(resultText, doneAt, doneAt, id);
    recordChange({
      actor: OWNER,
      targetType: 'external',
      targetId: id,
      targetLabel: `Staged action: ${rec.title}`,
      action: 'run',
      reason: resultText,
      chatId: rec.chatId,
      restorable: false,
      restoreNote: 'External macOS/Vault actions cannot be automatically undone.',
    });
    if (rec.chatId && rec.agentId) {
      addChatNote(rec.chatId, rec.agentId, `The owner applied the staged action "${rec.title}": ${resultText}`);
    }
    if (!opts?.skipFeedback) {
      recordProactiveFeedback('staged_action', 'approved');
    }
    const updated = refreshCard(id)!;
    return { ok: true, action: updated };
  } catch (e: any) {
    const errMsg = String(e?.message ?? e).slice(0, 400);
    db.prepare("UPDATE proactive_staged_actions SET status='failed', error=?, updated_at=? WHERE id=?").run(errMsg, now(), id);
    const updated = refreshCard(id) ?? rec;
    return { ok: false, status: 500, error: errMsg, action: updated };
  }
}

export function discardStagedAction(id: string, opts?: { skipFeedback?: boolean }): StagedActionRecord | null {
  const rec = getStagedAction(id);
  if (!rec || !['pending', 'failed'].includes(rec.status)) return null;
  const ts = now();
  db.prepare("UPDATE proactive_staged_actions SET status='discarded', error=NULL, updated_at=?, resolved_at=? WHERE id=?").run(ts, ts, id);
  if (rec.chatId && rec.agentId) {
    addChatNote(rec.chatId, rec.agentId, `The owner discarded the staged action "${rec.title}".`);
  }
  if (!opts?.skipFeedback) {
    recordProactiveFeedback('staged_action', 'dismissed');
  }
  return refreshCard(id);
}

/** Recover staged actions left mid-apply if the server restarted during an external macOS/Vault call. */
export function recoverStagedActions(): number {
  const stuck = db.prepare("SELECT id FROM proactive_staged_actions WHERE status='applying'").all() as Array<{ id: string }>;
  if (!stuck.length) return 0;
  const ts = now();
  const msg = 'Server restarted while applying this action — please retry or discard.';
  for (const row of stuck) {
    db.prepare("UPDATE proactive_staged_actions SET status='failed', error=?, updated_at=? WHERE id=? AND status='applying'").run(msg, ts, row.id);
    refreshCard(row.id);
  }
  return stuck.length;
}
