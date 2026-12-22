import { getAgent } from './agents.js';
import { ensureMainChat } from './chats.js';
import { db, now } from './db.js';
import { hub } from './lib/hub.js';
import { newId, sha256 } from './lib/ids.js';
import { createRoutine, deleteRoutine, setRoutineEnabled } from './routines.js';
import { startRun } from './runs.js';
import type { FeedItem, FeedTopic } from './types.js';

/**
 * The feed: things agents found or summarised on topics you chose. Every item
 * keeps its source link and when it was fetched; topics have a frequency and
 * can be muted. A topic's schedule is an ordinary Hermes routine.
 */
const toTopic = (r: any): FeedTopic => ({ id: r.id, topic: r.topic, agentId: r.agent_id, frequency: r.frequency, muted: !!r.muted, lastRunAt: r.last_run_at, routineId: r.routine_id });
const toItem = (r: any): FeedItem => ({ id: r.id, topicId: r.topic_id, agentId: r.agent_id, kind: r.kind, title: r.title, summary: r.summary, url: r.url, source: r.source, publishedAt: r.published_at, fetchedAt: r.fetched_at, read: !!r.read, saved: !!r.saved });
const changed = () => hub.emit({ type: 'changed', what: 'feed' });

export const listTopics = (): FeedTopic[] => (db.prepare('SELECT * FROM feed_topics ORDER BY created_at').all() as any[]).map(toTopic);
export const listFeed = (f: { topicId?: string; unread?: boolean; saved?: boolean; limit?: number } = {}): FeedItem[] =>
  (db.prepare(`SELECT * FROM feed_items WHERE 1=1 ${f.topicId ? 'AND topic_id=@topicId' : ''} ${f.unread ? 'AND read=0' : ''} ${f.saved ? 'AND saved=1' : ''} ORDER BY fetched_at DESC LIMIT @limit`).all({ topicId: f.topicId, limit: Math.min(f.limit ?? 80, 300) } as any) as any[]).map(toItem);

const SCHEDULES: Record<string, string | null> = { hourly: 'every 1h', daily: '0 8 * * *', weekly: '0 8 * * 1', manual: null };
const promptFor = (topic: string) =>
  `Feed update for the topic "${topic}". Search for what is genuinely new or changed in the last few days. For each item worth the owner's attention (at most five), call feed_post with a specific title, a two-sentence summary, the source link, the publication name, the publication date if you can find it, and topic "${topic}". Skip anything you cannot source, and skip items already posted. If there is nothing new, post nothing and return [SILENT].`;

export async function createTopic(t: { topic: string; agentId: string; frequency: FeedTopic['frequency'] }): Promise<FeedTopic> {
  const agent = getAgent(t.agentId);
  if (!agent) throw new Error('agent not found');
  const id = newId('top');
  const topic = t.topic.trim().slice(0, 120);
  let routineId: string | null = null;
  const schedule = SCHEDULES[t.frequency];
  if (schedule) routineId = (await createRoutine(agent, { name: `Feed: ${topic}`, prompt: promptFor(topic), schedule })).id;
  db.prepare('INSERT INTO feed_topics(id,topic,agent_id,frequency,routine_id,created_at) VALUES (?,?,?,?,?,?)').run(id, topic, agent.id, t.frequency, routineId, now());
  changed();
  return toTopic(db.prepare('SELECT * FROM feed_topics WHERE id=?').get(id));
}

export async function updateTopic(id: string, p: { muted?: boolean; frequency?: FeedTopic['frequency'] }): Promise<FeedTopic | null> {
  const r = db.prepare('SELECT * FROM feed_topics WHERE id=?').get(id) as any;
  if (!r) return null;
  const agent = getAgent(r.agent_id);
  if (p.frequency && p.frequency !== r.frequency && agent) {
    const schedule = SCHEDULES[p.frequency];
    const routineId = schedule ? (await createRoutine(agent, { name: `Feed: ${r.topic}`, prompt: promptFor(r.topic), schedule, paused: !!r.muted })).id : null;
    db.prepare('UPDATE feed_topics SET frequency=?, routine_id=? WHERE id=?').run(p.frequency, routineId, id);
    // Last, so that a schedule which cannot be made leaves the old one working.
    if (r.routine_id) await deleteRoutine(agent, r.routine_id).catch(() => {});
  }
  if (p.muted !== undefined) {
    db.prepare('UPDATE feed_topics SET muted=? WHERE id=?').run(p.muted ? 1 : 0, id);
    const cur = db.prepare('SELECT routine_id FROM feed_topics WHERE id=?').get(id) as any;
    if (cur.routine_id && agent) await setRoutineEnabled(agent, cur.routine_id, !p.muted).catch(() => {});
  }
  changed();
  return toTopic(db.prepare('SELECT * FROM feed_topics WHERE id=?').get(id));
}

export async function deleteTopic(id: string) {
  const r = db.prepare('SELECT * FROM feed_topics WHERE id=?').get(id) as any;
  if (!r) return;
  const agent = getAgent(r.agent_id);
  if (r.routine_id && agent) await deleteRoutine(agent, r.routine_id).catch(() => {});
  db.prepare('DELETE FROM feed_topics WHERE id=?').run(id);
  changed();
}

/** Fetch updates for a topic now, as an ordinary run the owner can watch. */
export function refreshTopic(id: string) {
  const r = db.prepare('SELECT * FROM feed_topics WHERE id=?').get(id) as any;
  const agent = r ? getAgent(r.agent_id) : null;
  if (!r || !agent) return null;
  db.prepare('UPDATE feed_topics SET last_run_at=? WHERE id=?').run(now(), id);
  return startRun({ agentId: agent.id, chatId: ensureMainChat(agent.id).id, origin: 'feed', input: promptFor(r.topic), showInput: false, from: { kind: 'routine', id, name: `Feed: ${r.topic}` } });
}

function safeHttpUrl(raw: string | null): { url: string | null; host: string | null } {
  if (!raw) return { url: null, host: null };
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { url: null, host: null };
    return { url: u.href, host: u.hostname.replace(/^www\./, '') || null };
  } catch {
    return { url: null, host: null };
  }
}

export function postFeedItem(i: { agentId: string | null; title: string; summary: string; url: string | null; source: string | null; publishedAt: number | null; topic: string | null; kind: FeedItem['kind'] }): { muted?: boolean; duplicate?: boolean; item?: FeedItem } {
  const topic = i.topic ? (db.prepare('SELECT * FROM feed_topics WHERE lower(topic)=lower(?)').get(i.topic.trim()) as any) : null;
  if (topic?.muted) return { muted: true };
  const parsed = safeHttpUrl(i.url);
  const key = sha256(parsed.url ? parsed.url.replace(/[?#].*$/, '').replace(/\/$/, '').toLowerCase() : i.title.trim().toLowerCase());
  const id = newId('fd');
  const r = db.prepare('INSERT OR IGNORE INTO feed_items(id,topic_id,agent_id,kind,title,summary,url,source,published_at,fetched_at,dedupe_key) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, topic?.id ?? null, i.agentId, i.kind, i.title.trim().slice(0, 160), i.summary.trim().slice(0, 800), parsed.url, i.source ?? parsed.host, i.publishedAt, now(), key);
  if (r.changes !== 1) return { duplicate: true };
  if (topic) db.prepare('UPDATE feed_topics SET last_run_at=? WHERE id=?').run(now(), topic.id);
  changed();
  const item = toItem(db.prepare('SELECT * FROM feed_items WHERE id=?').get(id));
  void import('./event-routines.js').then(({ emitRoutineEvent }) => {
    emitRoutineEvent('feed_match', {
      summary: `Feed item: ${item.title}`,
      fields: { title: item.title, source: item.source ?? '', topic: i.topic ?? '', summary: item.summary },
      payload: item,
    });
  }).catch(() => {});
  return { item };
}

export function updateFeedItem(id: string, p: { read?: boolean; saved?: boolean }) {
  if (p.read !== undefined) db.prepare('UPDATE feed_items SET read=? WHERE id=?').run(p.read ? 1 : 0, id);
  if (p.saved !== undefined) db.prepare('UPDATE feed_items SET saved=? WHERE id=?').run(p.saved ? 1 : 0, id);
  changed();
}
export function markAllFeedRead() { db.prepare('UPDATE feed_items SET read=1').run(); changed(); }
export function deleteFeedItem(id: string) { db.prepare('DELETE FROM feed_items WHERE id=?').run(id); changed(); }
