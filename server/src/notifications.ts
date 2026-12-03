import { db, now } from './db.js';
import { hub } from './lib/hub.js';
import { newId } from './lib/ids.js';
import type { Notification } from './types.js';

/** In-app notifications: things that need the owner's attention while they are elsewhere. */
export function notify(n: { kind: Notification['kind']; text: string; agentId?: string | null; chatId?: string | null }) {
  db.prepare('INSERT INTO notifications(id,kind,text,agent_id,chat_id,created_at) VALUES (?,?,?,?,?,?)').run(newId('ntf'), n.kind, n.text.slice(0, 400), n.agentId ?? null, n.chatId ?? null, now());
  db.prepare('DELETE FROM notifications WHERE id NOT IN (SELECT id FROM notifications ORDER BY created_at DESC LIMIT 300)').run();
  hub.emit({ type: 'changed', what: 'notifications' });
}
export const listNotifications = (): Notification[] =>
  (db.prepare('SELECT * FROM notifications ORDER BY created_at DESC LIMIT 60').all() as any[]).map((r) => ({ id: r.id, kind: r.kind, text: r.text, agentId: r.agent_id, chatId: r.chat_id, read: !!r.read, createdAt: r.created_at }));
export function markNotificationsRead(ids?: string[]) {
  if (ids?.length) db.prepare(`UPDATE notifications SET read=1 WHERE id IN (${ids.map(() => '?').join(',')})`).run(...ids);
  else db.prepare('UPDATE notifications SET read=1').run();
  hub.emit({ type: 'changed', what: 'notifications' });
}
