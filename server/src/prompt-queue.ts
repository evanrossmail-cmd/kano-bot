import { getAttachment } from './attachments.js';
import { getChat } from './chats.js';
import { db, now } from './db.js';
import { sendMessage } from './groups.js';
import { hub } from './lib/hub.js';
import { newId } from './lib/ids.js';
import { log } from './lib/log.js';
import { pauseState } from './policy.js';
import type { Attachment, QueuedPrompt, RunRecord } from './types.js';

function parseAttachmentIds(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function hydrateAttachments(ids: string[]): Attachment[] {
  const out: Attachment[] = [];
  for (const id of ids) {
    const a = getAttachment(id);
    if (a) out.push({ id: a.id, name: a.name, mime: a.mime, size: a.size });
  }
  return out;
}

function toQueuedPrompt(r: any): QueuedPrompt {
  const attachmentIds = parseAttachmentIds(r.attachment_ids);
  return {
    id: r.id,
    chatId: r.chat_id,
    agentId: r.agent_id ?? null,
    text: r.text,
    attachmentIds,
    attachments: hydrateAttachments(attachmentIds),
    autoSend: Boolean(r.auto_send),
    originDevice: r.origin_device ?? null,
    createdAt: r.created_at,
  };
}

export function listQueuedPrompts(chatId: string): QueuedPrompt[] {
  return (db.prepare('SELECT * FROM prompt_queue WHERE chat_id=? ORDER BY created_at ASC, rowid ASC').all(chatId) as any[]).map(toQueuedPrompt);
}

export function emitQueue(chatId: string): QueuedPrompt[] {
  const items = listQueuedPrompts(chatId);
  hub.emit({ type: 'queue', chatId, items });
  return items;
}

export function hasActiveRunForChat(chatId: string): boolean {
  const row = db.prepare("SELECT 1 FROM runs WHERE chat_id=? AND status IN ('running','waiting','queued') LIMIT 1").get(chatId);
  return !!row;
}

export function enqueuePrompt(
  chatId: string,
  opts: {
    text: string;
    attachmentIds?: string[];
    agentId?: string | null;
    autoSend?: boolean;
    originDevice?: string | null;
  },
): QueuedPrompt {
  const chat = getChat(chatId);
  if (!chat) throw new Error('chat not found');
  const text = opts.text.trim();
  const attachmentIds = (opts.attachmentIds ?? []).filter((x): x is string => typeof x === 'string' && x.length > 0).slice(0, 8);
  if (!text && !attachmentIds.length) throw new Error('Nothing to queue.');
  const id = newId('pq');
  // If a run is active, default to autoSend = true so it drains right behind the active run.
  // If the chat is idle, default to autoSend = false so the queued prompt visibly stays staged in its dotted box until the user clicks Run or sends a message.
  const autoSend = opts.autoSend !== undefined ? opts.autoSend : hasActiveRunForChat(chatId);
  db.prepare(
    'INSERT INTO prompt_queue(id,chat_id,agent_id,text,attachment_ids,auto_send,origin_device,created_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run(id, chatId, opts.agentId ?? null, text || 'See the attached file.', JSON.stringify(attachmentIds), autoSend ? 1 : 0, opts.originDevice ?? null, now());
  const items = emitQueue(chatId);
  return items.find((i) => i.id === id)!;
}

export function updateQueuedPrompt(
  chatId: string,
  itemId: string,
  patch: { text?: string; autoSend?: boolean },
): QueuedPrompt | null {
  const row = db.prepare('SELECT * FROM prompt_queue WHERE id=? AND chat_id=?').get(itemId, chatId) as any;
  if (!row) return null;
  const nextText = patch.text !== undefined ? patch.text.trim() : row.text;
  if (!nextText && !parseAttachmentIds(row.attachment_ids).length) throw new Error('Queued prompt cannot be empty.');
  const nextAuto = patch.autoSend !== undefined ? (patch.autoSend ? 1 : 0) : row.auto_send;
  db.prepare('UPDATE prompt_queue SET text=?, auto_send=? WHERE id=? AND chat_id=?').run(nextText, nextAuto, itemId, chatId);
  const items = emitQueue(chatId);
  return items.find((i) => i.id === itemId) ?? null;
}

export function removeQueuedPrompt(chatId: string, itemId: string): boolean {
  const res = db.prepare('DELETE FROM prompt_queue WHERE id=? AND chat_id=?').run(itemId, chatId);
  if (res.changes > 0) emitQueue(chatId);
  return res.changes > 0;
}

export function clearQueuedPrompts(chatId: string): number {
  const res = db.prepare('DELETE FROM prompt_queue WHERE chat_id=?').run(chatId);
  if (res.changes > 0) emitQueue(chatId);
  return res.changes;
}

/** Arm all staged queued prompts in a chat to auto-drain behind active runs. */
export function armQueuedPrompts(chatId: string): void {
  const res = db.prepare('UPDATE prompt_queue SET auto_send=1 WHERE chat_id=? AND auto_send=0').run(chatId);
  if (res.changes > 0) emitQueue(chatId);
}

/** Dispatch a specific queued prompt (or the head of the queue) immediately as a real chat message. */
export function dispatchQueuedPrompt(chatId: string, itemId?: string, armRemaining = false): { dispatched: QueuedPrompt | null; runs: RunRecord[] } {
  const chat = getChat(chatId);
  if (!chat) throw new Error('chat not found');
  const row = itemId
    ? (db.prepare('SELECT * FROM prompt_queue WHERE id=? AND chat_id=?').get(itemId, chatId) as any)
    : (db.prepare('SELECT * FROM prompt_queue WHERE chat_id=? ORDER BY created_at ASC, rowid ASC LIMIT 1').get(chatId) as any);
  if (!row) return { dispatched: null, runs: [] };
  const item = toQueuedPrompt(row);
  db.prepare('DELETE FROM prompt_queue WHERE id=? AND chat_id=?').run(item.id, chatId);
  if (armRemaining) {
    db.prepare('UPDATE prompt_queue SET auto_send=1 WHERE chat_id=? AND auto_send=0').run(chatId);
  }
  emitQueue(chatId);
  const runs = sendMessage(chat, item.text, item.attachmentIds, {
    agentId: item.agentId ?? undefined,
    originDevice: item.originDevice ?? undefined,
  });
  return { dispatched: item, runs };
}

/**
 * Called after a run finishes. If the chat has no active/queued runs remaining
 * and the next prompt_queue entry is armed (auto_send = 1), dispatch it automatically.
 */
export function drainNextQueuedPrompt(chatId: string): boolean {
  if (pauseState().paused) return false;
  if (hasActiveRunForChat(chatId)) return false;
  const row = db.prepare('SELECT * FROM prompt_queue WHERE chat_id=? AND auto_send=1 ORDER BY created_at ASC, rowid ASC LIMIT 1').get(chatId) as any;
  if (!row) return false;
  try {
    const res = dispatchQueuedPrompt(chatId, row.id, false);
    return !!res.dispatched;
  } catch (e: any) {
    log.warn('queue', `failed to drain prompt queue for ${chatId}: ${e?.message ?? e}`);
    return false;
  }
}
