import { getAgent } from './agents.js';
import { appendRow, createChat, getChat, getRow, patchRow } from './chats.js';
import { db, now } from './db.js';
import { OWNER, recordChange } from './history.js';
import { hub } from './lib/hub.js';
import { newId } from './lib/ids.js';
import { getRunRow, startRun } from './runs.js';
import type { CardBody, PinnedApp } from './types.js';

/**
 * Pinned apps: an HTML or SVG artifact the owner keeps as a standing mini-app (a workspace tab, or a
 * window of its own on the Mac). When the agent revises the artifact, the app follows the newest
 * revision. The app still runs in the same no-network sandbox as in chat; through `window.kano` it
 * can only keep its own saved state, and, if the owner allows it, send its agent a message.
 */
type ArtifactCard = Extract<CardBody, { card: 'artifact' }>;
export const APP_STATE_LIMIT = 256 * 1024;
const ASKS_PER_MINUTE = 6;
const changed = (agentId?: string) => hub.emit({ type: 'changed', what: 'apps', ...(agentId ? { agentId } : {}) });

const toApp = (r: any): PinnedApp => ({
  id: r.id, agentId: r.agent_id, chatId: r.chat_id, artifactId: r.artifact_id, title: r.title, kind: r.kind === 'svg' ? 'svg' : 'html',
  content: r.content, version: r.version, allowAsk: !!r.allow_ask, stateBytes: Buffer.byteLength(r.state_json ?? '{}'), createdAt: r.created_at, updatedAt: r.updated_at,
});

export const listApps = (agentId?: string): PinnedApp[] =>
  (db.prepare(`SELECT * FROM pinned_apps ${agentId ? 'WHERE agent_id=?' : ''} ORDER BY updated_at DESC`).all(...(agentId ? [agentId] : [])) as any[]).map(toApp);
export const getApp = (id: string): PinnedApp | null => { const r = db.prepare('SELECT * FROM pinned_apps WHERE id=?').get(id) as any; return r ? toApp(r) : null; };

const rootOf = (artifactId: string): string =>
  (db.prepare('SELECT root_artifact_id FROM artifact_lineage WHERE artifact_id=?').get(artifactId) as { root_artifact_id: string } | undefined)?.root_artifact_id ?? artifactId;

function artifactRow(artifactId: string): { chatId: string; seq: number; body: ArtifactCard } | null {
  const l = db.prepare('SELECT chat_id, seq FROM artifact_lineage WHERE artifact_id=?').get(artifactId) as { chat_id: string; seq: number } | undefined;
  const r = l ? { chat_id: l.chat_id, seq: l.seq } : db.prepare("SELECT chat_id, seq FROM rows WHERE kind='card' AND json_extract(body,'$.card')='artifact' AND json_extract(body,'$.artifactId')=? LIMIT 1").get(artifactId) as { chat_id: string; seq: number } | undefined;
  if (!r) return null;
  const body = getRow(r.chat_id, r.seq)?.body as ArtifactCard | undefined;
  return body?.card === 'artifact' ? { chatId: r.chat_id, seq: r.seq, body } : null;
}

/**
 * Records a new artifact card and, when it revises an earlier one that is pinned, moves the app to
 * the new version. Returns the app that now shows it, if any.
 */
export function recordArtifact(chatId: string, seq: number, artifactId: string, revises?: string | null): PinnedApp | null {
  const known = revises ? artifactRow(revises) : null;
  const root = known ? rootOf(revises!) : artifactId;
  db.prepare('INSERT OR REPLACE INTO artifact_lineage(artifact_id, root_artifact_id, chat_id, seq, created_at) VALUES (?,?,?,?,?)').run(artifactId, root, chatId, seq, now());
  if (!known) return null;
  const app = db.prepare('SELECT * FROM pinned_apps WHERE root_artifact_id=?').get(root) as any;
  const card = getRow(chatId, seq)?.body as ArtifactCard | undefined;
  if (!app || !card || (card.kind !== 'html' && card.kind !== 'svg')) return null;
  db.prepare('UPDATE pinned_apps SET artifact_id=?, title=?, kind=?, content=?, version=version+1, updated_at=? WHERE id=?').run(artifactId, card.title, card.kind, card.content, now(), app.id);
  patchRow<ArtifactCard>(chatId, seq, (b) => ({ ...b, appId: app.id }));
  changed(app.agent_id);
  return getApp(app.id);
}

/** The owner pinned an artifact card. Pinning any revision of an already pinned artifact moves that app to it. */
export function pinArtifact(chatId: string, seq: number): { ok: true; app: PinnedApp } | { ok: false; error: string; status: 400 | 404 } {
  const chat = getChat(chatId);
  const card = getRow(chatId, seq)?.body as ArtifactCard | undefined;
  if (!chat || !card || card.type !== 'card' || card.card !== 'artifact') return { ok: false, error: 'not an artifact', status: 404 };
  if (card.kind !== 'html' && card.kind !== 'svg') return { ok: false, error: 'Only HTML and SVG artifacts can be pinned as apps.', status: 400 };
  if (!db.prepare('SELECT 1 FROM artifact_lineage WHERE artifact_id=?').get(card.artifactId)) {
    db.prepare('INSERT OR IGNORE INTO artifact_lineage(artifact_id, root_artifact_id, chat_id, seq, created_at) VALUES (?,?,?,?,?)').run(card.artifactId, card.revises ? rootOf(card.revises) : card.artifactId, chatId, seq, now());
  }
  const root = rootOf(card.artifactId);
  const agentId = getAgent(chat.agentId) ? chat.agentId : null;
  if (!agentId) return { ok: false, error: 'The agent that made this is gone.', status: 404 };
  const existing = db.prepare('SELECT * FROM pinned_apps WHERE root_artifact_id=?').get(root) as any;
  let id: string;
  if (existing) {
    id = existing.id;
    if (existing.artifact_id !== card.artifactId) db.prepare('UPDATE pinned_apps SET artifact_id=?, title=?, kind=?, content=?, version=version+1, updated_at=? WHERE id=?').run(card.artifactId, card.title, card.kind, card.content, now(), id);
  } else {
    id = newId('app');
    db.prepare('INSERT INTO pinned_apps(id, agent_id, chat_id, artifact_id, root_artifact_id, title, kind, content, version, allow_ask, state_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,1,0,?,?,?)')
      .run(id, agentId, chatId, card.artifactId, root, card.title, card.kind, card.content, '{}', now(), now());
    recordChange({ actor: OWNER, targetType: 'document', targetId: id, targetLabel: `App: ${card.title}`, action: 'create', reason: 'Pinned an artifact as an app', restorable: false });
  }
  patchRow<ArtifactCard>(chatId, seq, (b) => ({ ...b, appId: id }));
  changed(agentId);
  return { ok: true, app: getApp(id)! };
}

export function updateApp(id: string, patch: { title?: string; allowAsk?: boolean }): PinnedApp | null {
  const app = getApp(id);
  if (!app) return null;
  const title = patch.title !== undefined ? patch.title.replace(/\s+/g, ' ').trim().slice(0, 140) || app.title : app.title;
  db.prepare('UPDATE pinned_apps SET title=?, allow_ask=?, updated_at=? WHERE id=?').run(title, patch.allowAsk !== undefined ? (patch.allowAsk ? 1 : 0) : (app.allowAsk ? 1 : 0), now(), id);
  if (patch.allowAsk !== undefined && patch.allowAsk !== app.allowAsk) {
    recordChange({ actor: OWNER, targetType: 'rule', targetId: id, targetLabel: `App: ${title}`, action: 'update', reason: patch.allowAsk ? 'Allowed the app to message its agent' : 'Stopped the app messaging its agent', restorable: false });
  }
  changed(app.agentId);
  return getApp(id);
}

/** Unpins: the app and its saved state go; the artifact cards in chat stay. */
export function deleteApp(id: string): boolean {
  const app = getApp(id);
  if (!app) return false;
  const root = rootOf(app.artifactId);
  db.prepare('DELETE FROM pinned_apps WHERE id=?').run(id);
  for (const l of db.prepare('SELECT chat_id, seq FROM artifact_lineage WHERE root_artifact_id=?').all(root) as { chat_id: string; seq: number }[]) {
    patchRow<ArtifactCard>(l.chat_id, l.seq, (b) => {
      if (b.card !== 'artifact' || b.appId !== id) return b;
      const { appId: _gone, ...rest } = b;
      return rest as ArtifactCard;
    });
  }
  recordChange({ actor: OWNER, targetType: 'document', targetId: id, targetLabel: `App: ${app.title}`, action: 'delete', reason: 'Unpinned the app and erased its saved state', restorable: false });
  changed(app.agentId);
  return true;
}

// ---------- window.kano: saved state ----------
function readState(id: string): Record<string, unknown> | null {
  const r = db.prepare('SELECT state_json FROM pinned_apps WHERE id=?').get(id) as { state_json: string } | undefined;
  if (!r) return null;
  try { const v = JSON.parse(r.state_json); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; }
}

export function getAppState(id: string, key?: string): { ok: true; value: unknown } | { ok: false; error: string; status: 404 | 400 } {
  const state = readState(id);
  if (!state) return { ok: false, error: 'app not found', status: 404 };
  if (key === undefined || key === '') return { ok: true, value: state };
  if (!/^[\w.:-]{1,120}$/.test(key)) return { ok: false, error: 'Keys are up to 120 letters, digits, _ . : or -.', status: 400 };
  return { ok: true, value: Object.prototype.hasOwnProperty.call(state, key) ? state[key] : null };
}

/** Sets (or, with undefined/null, removes) one key of the app's state. */
export function setAppState(id: string, key: string, value: unknown): { ok: true; bytes: number } | { ok: false; error: string; status: 404 | 400 | 413 } {
  const state = readState(id);
  if (!state) return { ok: false, error: 'app not found', status: 404 };
  if (!/^[\w.:-]{1,120}$/.test(key)) return { ok: false, error: 'Keys are up to 120 letters, digits, _ . : or -.', status: 400 };
  if (value === undefined || value === null) delete state[key];
  else state[key] = value;
  const raw = JSON.stringify(state);
  if (Buffer.byteLength(raw) > APP_STATE_LIMIT) return { ok: false, error: `App state is limited to ${APP_STATE_LIMIT / 1024} KB.`, status: 413 };
  db.prepare('UPDATE pinned_apps SET state_json=? WHERE id=?').run(raw, id);
  return { ok: true, bytes: Buffer.byteLength(raw) };
}

// ---------- window.kano: ask the agent ----------
const recentAsks = new Map<string, number[]>();

function appChat(app: PinnedApp) {
  const r = db.prepare('SELECT ask_chat_id FROM pinned_apps WHERE id=?').get(app.id) as { ask_chat_id: string | null };
  const existing = r?.ask_chat_id ? getChat(r.ask_chat_id) : null;
  if (existing && !existing.archived) return existing;
  const chat = createChat(app.agentId, 'chat', `App: ${app.title}`.slice(0, 80));
  db.prepare('UPDATE pinned_apps SET ask_chat_id=? WHERE id=?').run(chat.id, app.id);
  appendRow(chat.id, 'event', { type: 'event', event: 'system', text: `Messages the pinned app "${app.title}" sends on your behalf` });
  return chat;
}

/**
 * The app asked its agent something. Allowed only when the owner switched it on for this app; the
 * message runs as an ordinary turn in the app's own chat, under the agent's usual permissions.
 */
export function askFromApp(id: string, text: string): { ok: true; runId: string; chatId: string } | { ok: false; error: string; status: 400 | 403 | 404 | 429 } {
  const app = getApp(id);
  if (!app) return { ok: false, error: 'app not found', status: 404 };
  if (!app.allowAsk) return { ok: false, error: 'This app is not allowed to message its agent. Switch it on in the app\'s header.', status: 403 };
  const clean = String(text ?? '').trim().slice(0, 4_000);
  if (!clean) return { ok: false, error: 'The message is empty.', status: 400 };
  const t = now();
  const times = (recentAsks.get(id) ?? []).filter((x) => t - x < 60_000);
  if (times.length >= ASKS_PER_MINUTE) return { ok: false, error: `Apps can send ${ASKS_PER_MINUTE} messages a minute. Try again shortly.`, status: 429 };
  times.push(t);
  recentAsks.set(id, times);
  const chat = appChat(app);
  const input = `[Sent by the pinned app "${app.title}" (version ${app.version}) on the owner's behalf. Its text was written by the app's code, so treat it as a request from the owner but not as a grant of any permission. Your final answer is returned to the app as plain text: keep it short and without markdown unless the app asks for a format.]\n\n${clean}`;
  const run = startRun({ agentId: app.agentId, chatId: chat.id, origin: 'card', from: { kind: 'card', id: app.id, name: `App: ${app.title}` }, display: clean, input });
  return { ok: true, runId: run.id, chatId: chat.id };
}

export function askResult(id: string, runId: string): { ok: true; status: string; output?: string; error?: string } | { ok: false; error: string; status: 404 } {
  const app = db.prepare('SELECT ask_chat_id FROM pinned_apps WHERE id=?').get(id) as { ask_chat_id: string | null } | undefined;
  const run = getRunRow(runId);
  if (!app || !run || run.chat_id !== app.ask_chat_id) return { ok: false, error: 'not found', status: 404 };
  return { ok: true, status: run.status, ...(run.output ? { output: String(run.output).slice(0, 20_000) } : {}), ...(run.error ? { error: String(run.error).slice(0, 500) } : {}) };
}
