import { db, now } from './db.js';
import { hub } from './lib/hub.js';
import { newId } from './lib/ids.js';
import type { Chat, ChatKind, LiveState, Row, RowBody, RowKind, SearchHit } from './types.js';

/**
 * Chats and their timeline rows.
 *
 * A chat is the presentation of one Hermes session: Hermes's state.db keeps the
 * conversation the model sees, and these rows are the timeline the owner sees.
 * Message and tool rows are only ever written from Hermes run events (runs.ts),
 * and carry the run id, so the two cannot drift apart silently. Cards, events
 * and notices are Kanto-only presentation.
 */

db.exec(`CREATE TABLE IF NOT EXISTS chat_pins (
  chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
  position INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS unpin_archived_chat AFTER UPDATE OF archived ON chats
WHEN NEW.archived = 1 BEGIN DELETE FROM chat_pins WHERE chat_id = NEW.id; END;`);

// Move against the current order inside one transaction, including moves from other clients.
export function changeChatPin(id: string, action: 'pin' | 'unpin' | 'up' | 'down' | 'move', target?: string) {
  const changed = db.transaction(() => {
    const ids = (db.prepare('SELECT chat_id FROM chat_pins ORDER BY position').all() as {chat_id:string}[]).map(row => row.chat_id);
    const index = ids.indexOf(id);
    if (action === 'pin' && index < 0) ids.push(id);
    else if (action === 'unpin' && index >= 0) ids.splice(index, 1);
    else if (index >= 0 && ['up','down','move'].includes(action)) {
      const to = action === 'move' ? ids.indexOf(target ?? '') : index + (action === 'up' ? -1 : 1);
      if (to < 0 || to >= ids.length) return [];
      ids.splice(index, 1); ids.splice(to, 0, id);
    } else return [];
    db.prepare('DELETE FROM chat_pins').run();
    const insert = db.prepare('INSERT INTO chat_pins VALUES (?, ?)');
    ids.forEach((chatId, position) => insert.run(chatId, position));
    return new Set([...ids, id]);
  })();
  for (const chatId of changed) emitChat(chatId);
}

function previewOf(body: RowBody): string | null {
  switch (body.type) {
    case 'message': return body.text;
    case 'card':
      switch (body.card) {
        case 'approval': return body.status === 'pending' ? `Needs your approval: ${body.title}` : body.title;
        case 'email': return `Email draft: ${body.draft.subject || '(no subject)'}`;
        case 'weather': return `Weather for ${body.location}`;
        case 'document': return `Document: ${body.title}`;
        case 'connect': return `Connect ${body.toolkitName}`;
        case 'request': return body.summary;
        case 'experiment': return `Experiment: ${body.title}`;
        case 'setup': return body.title;
        case 'task': return 'Task updated';
      }
      return null;
    case 'event': return body.text;
    default: return null;
  }
}

function buildChat(r: any, pinPosition: number | null, last: { body: string; created_at: number } | undefined): Chat {
  const preview = last ? previewOf(JSON.parse(last.body) as RowBody) : null;
  return {
    pinPosition,
    id: r.id, agentId: r.agent_id, kind: r.kind, title: r.title, peerAgentId: r.peer_agent_id, memberIds: JSON.parse(r.member_ids || '[]'),
    hermesSessionId: r.hermes_session_id, archived: !!r.archived, unread: r.unread,
    lastPreview: preview ? preview.replace(/\s+/g, ' ').slice(0, 140) : null,
    lastActivityAt: last?.created_at ?? r.updated_at, createdAt: r.created_at,
    modelOverride: r.model_override ? JSON.parse(r.model_override) : null,
    isPrivate: !!r.is_private,
    projectId: r.project_id ?? null,
  };
}

export function toChat(r: any): Chat {
  const pin = (db.prepare('SELECT position FROM chat_pins WHERE chat_id=?').get(r.id) as { position: number } | undefined)?.position ?? null;
  const last = db.prepare("SELECT body, created_at FROM rows WHERE chat_id=? AND kind IN ('message','card','event') ORDER BY seq DESC LIMIT 1").get(r.id) as { body: string; created_at: number } | undefined;
  return buildChat(r, pin, last);
}

function batchToChats(rows: any[]): Chat[] {
  if (!rows.length) return [];
  const ids = JSON.stringify(rows.map((r) => r.id as string));
  const pins = new Map<string, number>();
  for (const p of db.prepare('SELECT chat_id, position FROM chat_pins WHERE chat_id IN (SELECT value FROM json_each(?))').all(ids) as { chat_id: string; position: number }[]) {
    pins.set(p.chat_id, p.position);
  }
  // Each chat's newest message, card or event, found by walking that chat's (chat_id, seq) index backwards.
  // Grouping over every row instead made each agent listing scan the whole timeline table.
  const latest = new Map<string, { body: string; created_at: number }>();
  for (const l of db.prepare(
    `SELECT r.chat_id, r.body, r.created_at FROM rows r
     WHERE r.rowid IN (
       SELECT (SELECT rowid FROM rows WHERE chat_id = c.value AND kind IN ('message','card','event') ORDER BY seq DESC LIMIT 1)
       FROM json_each(?) c
     )`,
  ).all(ids) as { chat_id: string; body: string; created_at: number }[]) {
    latest.set(l.chat_id, { body: l.body, created_at: l.created_at });
  }
  return rows.map((r) => buildChat(r, pins.get(r.id) ?? null, latest.get(r.id)));
}

export const getChatRow = (id: string) => db.prepare('SELECT * FROM chats WHERE id=?').get(id) as any;
export const getChat = (id: string): Chat | null => { const r = getChatRow(id); return r ? toChat(r) : null; };

/** Chats that belong to an agent, including team conversations it takes part in. Main first. */
export function listChats(agentId: string, includeArchived = false): Chat[] {
  const rows = db.prepare(
    `SELECT * FROM chats WHERE (agent_id=? OR peer_agent_id=? OR EXISTS (SELECT 1 FROM json_each(chats.member_ids) WHERE value=?)) ${includeArchived ? '' : 'AND archived=0'}
     ORDER BY (kind='main') DESC, updated_at DESC`,
  ).all(agentId, agentId, agentId) as any[];
  return batchToChats(rows);
}

/** Batch-load all non-archived chats grouped by every participating agent in O(1) queries. */
export function listAllChatsByAgent(agentIds: string[]): Map<string, Chat[]> {
  const byAgent = new Map<string, Chat[]>();
  for (const id of agentIds) byAgent.set(id, []);
  if (!agentIds.length) return byAgent;
  const rows = db.prepare("SELECT * FROM chats WHERE archived=0 ORDER BY (kind='main') DESC, updated_at DESC").all() as any[];
  const chats = batchToChats(rows);
  for (const c of chats) {
    const seen = new Set<string>();
    const add = (id: string | null | undefined) => {
      if (!id || seen.has(id)) return;
      seen.add(id);
      byAgent.get(id)?.push(c);
    };
    add(c.agentId);
    add(c.peerAgentId);
    for (const m of c.memberIds) add(m);
  }
  return byAgent;
}

export function createChat(agentId: string, kind: ChatKind, title: string, extra: { peerAgentId?: string; memberIds?: string[] } = {}): Chat {
  const id = newId('chat');
  db.prepare('INSERT INTO chats(id,agent_id,kind,title,peer_agent_id,member_ids,hermes_session_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(id, agentId, kind, title.trim().slice(0, 80) || 'New chat', extra.peerAgentId ?? null, JSON.stringify(extra.memberIds ?? []), `kano-${id}`, now(), now());
  hub.emit({ type: 'chats', agentId });
  if (extra.peerAgentId) hub.emit({ type: 'chats', agentId: extra.peerAgentId });
  for (const m of extra.memberIds ?? []) hub.emit({ type: 'chats', agentId: m });
  return getChat(id)!;
}

/** Every agent has exactly one permanent Main chat. */
export function ensureMainChat(agentId: string): Chat {
  const r = db.prepare("SELECT * FROM chats WHERE agent_id=? AND kind='main'").get(agentId) as any;
  return r ? toChat(r) : createChat(agentId, 'main', 'Main');
}

/** The single conversation between two agents, whichever of them started it. */
export function teamChat(a: string, b: string, names: { a: string; b: string }): Chat {
  const r = db.prepare("SELECT * FROM chats WHERE kind='team' AND ((agent_id=? AND peer_agent_id=?) OR (agent_id=? AND peer_agent_id=?))").get(a, b, b, a) as any;
  return r ? toChat(r) : createChat(a, 'team', `${names.a} and ${names.b}`, { peerAgentId: b });
}

/**
 * The Hermes session a given agent uses inside a chat. A chat with one agent has
 * one session; in team and group chats every participant keeps its own session
 * in its own profile.
 */
export function sessionIdFor(chat: Pick<Chat, 'id' | 'agentId' | 'kind' | 'hermesSessionId'>, agentId: string): string {
  if (chat.kind === 'team' || chat.kind === 'group') return `${chat.hermesSessionId}-${agentId}`;
  return chat.hermesSessionId;
}

/** Reverse of sessionIdFor, used when Hermes reports a tool call by session. */
export function chatForSession(sessionId: string): { chat: Chat; agentId: string } | null {
  const direct = db.prepare('SELECT * FROM chats WHERE hermes_session_id=?').get(sessionId) as any;
  if (direct) return { chat: toChat(direct), agentId: direct.agent_id };
  // A shared chat's session is its own id with the agent's after it. The chat's part changes with /clear, so it is looked up, not parsed.
  const r = db.prepare(
    "SELECT * FROM chats WHERE kind IN ('team','group') AND substr(?, 1, length(hermes_session_id) + 1) = hermes_session_id || '-' ORDER BY length(hermes_session_id) DESC LIMIT 1",
  ).get(sessionId) as any;
  return r ? { chat: toChat(r), agentId: sessionId.slice(r.hermes_session_id.length + 1) } : null;
}

export function updateChat(id: string, patch: { title?: string; archived?: boolean; modelOverride?: Chat['modelOverride'] }) {
  const r = getChatRow(id);
  if (!r) return null;
  if (patch.title !== undefined) db.prepare('UPDATE chats SET title=?, updated_at=? WHERE id=?').run(patch.title.trim().slice(0, 80) || r.title, now(), id);
  if (patch.archived !== undefined && r.kind !== 'main') db.prepare('UPDATE chats SET archived=?, updated_at=? WHERE id=?').run(patch.archived ? 1 : 0, now(), id);
  if (patch.modelOverride !== undefined) db.prepare('UPDATE chats SET model_override=? WHERE id=?').run(patch.modelOverride ? JSON.stringify(patch.modelOverride) : null, id);
  emitChat(id);
  hub.emit({ type: 'chats', agentId: r.agent_id });
  return getChat(id);
}

export function emitChat(id: string) {
  const c = getChat(id);
  if (c) hub.emit({ type: 'chat', chat: c });
}

// ---------- rows ----------
const toRow = (r: any): Row => ({ chatId: r.chat_id, seq: r.seq, updatedSeq: r.updated_seq, kind: r.kind, body: JSON.parse(r.body), createdAt: r.created_at });

function bumpRev(chatId: string): number {
  return (db.prepare('UPDATE chats SET rev = rev + 1, updated_at=? WHERE id=? RETURNING rev').get(now(), chatId) as any).rev;
}

function indexableText(body: RowBody): string | null {
  if (body.type === 'message') return body.streaming ? null : (body.text || null);
  if (body.type === 'card') {
    if (body.card === 'email') return `${body.draft.subject}\n${body.draft.body}`;
    if (body.card === 'document') return `${body.title}\n${body.excerpt}`;
  }
  return null;
}

/**
 * Keeps the search index in step with a row. The index can only be searched by its text, so taking an
 * entry out by chat and position reads the whole of it: that is done only when the text really changed.
 */
function indexRow(chatId: string, seq: number, body: RowBody, before: RowBody | null) {
  const text = indexableText(body);
  const indexed = before ? indexableText(before) : null;
  if (text === indexed) return;
  if (indexed) db.prepare('DELETE FROM rows_fts WHERE chat_id=? AND seq=?').run(chatId, seq);
  if (text) db.prepare('INSERT INTO rows_fts(text, chat_id, seq) VALUES (?,?,?)').run(text, chatId, seq);
}

export function appendRow(chatId: string, kind: RowKind, body: RowBody, opts: { unread?: boolean } = {}): Row {
  const tx = db.transaction(() => {
    const t = now();
    const c = db.prepare(
      opts.unread
        ? 'UPDATE chats SET next_seq = next_seq + 1, rev = rev + 1, updated_at=?, unread = unread + 1 WHERE id=? RETURNING next_seq, rev'
        : 'UPDATE chats SET next_seq = next_seq + 1, rev = rev + 1, updated_at=? WHERE id=? RETURNING next_seq, rev',
    ).get(t, chatId) as { next_seq: number; rev: number } | undefined;
    if (!c) throw new Error(`chat ${chatId} not found`);
    const seq = c.next_seq - 1;
    const rev = c.rev;
    db.prepare('INSERT INTO rows(chat_id,seq,updated_seq,kind,body,created_at) VALUES (?,?,?,?,?,?)').run(chatId, seq, rev, kind, JSON.stringify(body), t);
    indexRow(chatId, seq, body, null);
    return { chatId, seq, updatedSeq: rev, kind, body, createdAt: t } as Row;
  });
  const row = tx();
  hub.emit({ type: 'rows', chatId, rows: [row] });
  if (opts.unread) emitChat(chatId);
  return row;
}

/** Rewrite a row (streaming text, card status, reactions). `quiet` skips indexing while a message streams. */
export function updateRow(chatId: string, seq: number, body: RowBody, quiet = false): Row | null {
  const tx = db.transaction(() => {
    const existing = db.prepare('SELECT kind, body, created_at FROM rows WHERE chat_id=? AND seq=?').get(chatId, seq) as { kind: RowKind; body: string; created_at: number } | undefined;
    if (!existing) return null;
    const rev = bumpRev(chatId);
    db.prepare('UPDATE rows SET body=?, updated_seq=? WHERE chat_id=? AND seq=?').run(JSON.stringify(body), rev, chatId, seq);
    if (!quiet) indexRow(chatId, seq, body, JSON.parse(existing.body) as RowBody);
    return { chatId, seq, updatedSeq: rev, kind: existing.kind, body, createdAt: existing.created_at } as Row;
  });
  const row = tx();
  if (row) hub.emit({ type: 'rows', chatId, rows: [row] });
  return row;
}

export function getRow(chatId: string, seq: number): Row | null {
  const r = db.prepare('SELECT * FROM rows WHERE chat_id=? AND seq=?').get(chatId, seq);
  return r ? toRow(r) : null;
}

export function patchRow<T extends RowBody>(chatId: string, seq: number, fn: (body: T) => T): Row | null {
  const row = getRow(chatId, seq);
  return row ? updateRow(chatId, seq, fn(row.body as T)) : null;
}

export function listRows(chatId: string, opts: { beforeSeq?: number; limit?: number } = {}): Row[] {
  const limit = Math.min(opts.limit ?? 200, 500);
  const rows = (opts.beforeSeq
    ? db.prepare('SELECT * FROM rows WHERE chat_id=? AND seq<? ORDER BY seq DESC LIMIT ?').all(chatId, opts.beforeSeq, limit)
    : db.prepare('SELECT * FROM rows WHERE chat_id=? ORDER BY seq DESC LIMIT ?').all(chatId, limit)) as any[];
  return rows.reverse().map(toRow);
}

export function markRead(chatId: string) {
  const c = db.prepare('UPDATE chats SET unread=0 WHERE id=? AND unread<>0').run(chatId);
  if (c.changes > 0) emitChat(chatId);
  const n = db.prepare('UPDATE notifications SET read=1 WHERE chat_id=? AND read=0').run(chatId);
  if (n.changes > 0) hub.emit({ type: 'changed', what: 'notifications' });
}

export function searchRows(query: string, agentId?: string, limit = 40): SearchHit[] {
  const terms = query.trim().split(/\s+/).filter(Boolean).map((t) => `"${t.replace(/"/g, '""')}"*`);
  if (!terms.length) return [];
  const rows = db.prepare(
    `SELECT f.chat_id, f.seq, snippet(rows_fts, 0, '', '', ' … ', 18) AS text, r.created_at, r.body, c.title, c.agent_id
     FROM rows_fts f JOIN rows r ON r.chat_id=f.chat_id AND r.seq=f.seq JOIN chats c ON c.id=f.chat_id
     WHERE rows_fts MATCH ? ${agentId ? 'AND c.agent_id=?' : ''} ORDER BY r.created_at DESC LIMIT ?`,
  ).all(...(agentId ? [terms.join(' '), agentId, limit] : [terms.join(' '), limit])) as any[];
  return rows.map((r) => {
    const body = JSON.parse(r.body) as RowBody;
    return { chatId: r.chat_id, agentId: r.agent_id, seq: r.seq, text: r.text, createdAt: r.created_at, chatTitle: r.title, role: body.type === 'message' ? body.role : body.type };
  });
}

// ---------- live state (in memory; rebuilt from the runs table on restart) ----------
const live = new Map<string, LiveState>();
const liveKey = (chatId: string, agentId: string) => `${chatId}:${agentId}`;

export function getLive(chatId: string, agentId: string): LiveState {
  return live.get(liveKey(chatId, agentId)) ?? { chatId, agentId, runId: null, state: null, activity: null, queued: 0, startedAt: null };
}
export function setLive(chatId: string, agentId: string, patch: Partial<LiveState>) {
  const key = liveKey(chatId, agentId);
  const next = { ...getLive(chatId, agentId), ...patch, chatId, agentId };
  live.delete(key); // refresh insertion order for LRU pruning
  live.set(key, next);
  if (live.size > 400) {
    for (const [k, v] of live) {
      if (live.size <= 300) break;
      if (v.state !== 'running' && v.state !== 'queued' && v.queued === 0) live.delete(k);
    }
  }
  hub.emit({ type: 'live', state: next });
}
export const allLive = () => [...live.values()];
export function clearLiveForChat(chatId: string) {
  for (const key of live.keys()) if (key.startsWith(`${chatId}:`)) live.delete(key);
}
export function clearLiveForAgent(agentId: string) {
  for (const key of live.keys()) if (key.endsWith(`:${agentId}`)) live.delete(key);
}
