import { db, getSetting, now, setSetting } from './db.js';
import { hub } from './lib/hub.js';
import { newId } from './lib/ids.js';
import type { Notification, NotificationPreferences, NotificationPriority } from './types.js';

const DEFAULT_PREFS: NotificationPreferences = {
  desktopEnabled: true,
  soundEnabled: true,
  quietHoursEnabled: false,
  quietStart: '22:00',
  quietEnd: '08:00',
  onApproval: true,
  onRunComplete: true,
  onRoutine: true,
  onPlaybook: true,
  onAgentNotice: true,
};

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function getNotificationPreferences(): NotificationPreferences {
  const stored = getSetting<Partial<NotificationPreferences>>('notifications.prefs', {});
  return {
    desktopEnabled: stored.desktopEnabled ?? DEFAULT_PREFS.desktopEnabled,
    soundEnabled: stored.soundEnabled ?? DEFAULT_PREFS.soundEnabled,
    quietHoursEnabled: stored.quietHoursEnabled ?? DEFAULT_PREFS.quietHoursEnabled,
    quietStart: typeof stored.quietStart === 'string' && HHMM.test(stored.quietStart) ? stored.quietStart : DEFAULT_PREFS.quietStart,
    quietEnd: typeof stored.quietEnd === 'string' && HHMM.test(stored.quietEnd) ? stored.quietEnd : DEFAULT_PREFS.quietEnd,
    onApproval: stored.onApproval ?? DEFAULT_PREFS.onApproval,
    onRunComplete: stored.onRunComplete ?? DEFAULT_PREFS.onRunComplete,
    onRoutine: stored.onRoutine ?? DEFAULT_PREFS.onRoutine,
    onPlaybook: stored.onPlaybook ?? DEFAULT_PREFS.onPlaybook,
    onAgentNotice: stored.onAgentNotice ?? DEFAULT_PREFS.onAgentNotice,
  };
}

export function setNotificationPreferences(patch: Partial<NotificationPreferences>): NotificationPreferences {
  const cur = getNotificationPreferences();
  const next: NotificationPreferences = {
    desktopEnabled: typeof patch.desktopEnabled === 'boolean' ? patch.desktopEnabled : cur.desktopEnabled,
    soundEnabled: typeof patch.soundEnabled === 'boolean' ? patch.soundEnabled : cur.soundEnabled,
    quietHoursEnabled: typeof patch.quietHoursEnabled === 'boolean' ? patch.quietHoursEnabled : cur.quietHoursEnabled,
    quietStart: typeof patch.quietStart === 'string' && HHMM.test(patch.quietStart) ? patch.quietStart : cur.quietStart,
    quietEnd: typeof patch.quietEnd === 'string' && HHMM.test(patch.quietEnd) ? patch.quietEnd : cur.quietEnd,
    onApproval: typeof patch.onApproval === 'boolean' ? patch.onApproval : cur.onApproval,
    onRunComplete: typeof patch.onRunComplete === 'boolean' ? patch.onRunComplete : cur.onRunComplete,
    onRoutine: typeof patch.onRoutine === 'boolean' ? patch.onRoutine : cur.onRoutine,
    onPlaybook: typeof patch.onPlaybook === 'boolean' ? patch.onPlaybook : cur.onPlaybook,
    onAgentNotice: typeof patch.onAgentNotice === 'boolean' ? patch.onAgentNotice : cur.onAgentNotice,
  };
  setSetting('notifications.prefs', next);
  hub.emit({ type: 'changed', what: 'notifications' });
  return next;
}

function parseMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

/** True if `date` falls inside configured quiet hours (handles midnight wrap like 22:00 -> 08:00). */
export function isInQuietHours(prefs: NotificationPreferences, date = new Date()): boolean {
  if (!prefs.quietHoursEnabled) return false;
  const cur = date.getHours() * 60 + date.getMinutes();
  const start = parseMinutes(prefs.quietStart);
  const end = parseMinutes(prefs.quietEnd);
  if (start === end) return false;
  if (start < end) return cur >= start && cur < end;
  return cur >= start || cur < end;
}

export function shouldDeliverDesktop(
  kind: Notification['kind'],
  priority: NotificationPriority = 'normal',
  prefs: NotificationPreferences = getNotificationPreferences(),
  date = new Date(),
): boolean {
  if (!prefs.desktopEnabled) return false;
  if (priority !== 'high' && isInQuietHours(prefs, date)) return false;
  if (kind === 'approval' || kind === 'question') return prefs.onApproval;
  if (kind === 'done' || kind === 'failed') return prefs.onRunComplete;
  if (kind === 'playbook') return prefs.onPlaybook;
  if (kind === 'agent') return prefs.onAgentNotice;
  return true;
}

/** In-app + live desktop notifications: things that need the owner's attention while they are elsewhere. */
export function notify(n: {
  kind: Notification['kind'];
  title?: string;
  text: string;
  priority?: NotificationPriority;
  agentId?: string | null;
  chatId?: string | null;
  category?: string;
  metadata?: Record<string, unknown>;
}): Notification {
  const id = newId('ntf');
  const title = (n.title ?? '').trim().slice(0, 120);
  const text = n.text.slice(0, 400);
  const priority: NotificationPriority = n.priority ?? (n.kind === 'approval' || n.kind === 'failed' ? 'high' : 'normal');
  const category = (n.category ?? '').trim().slice(0, 64);
  const metadata = n.metadata && typeof n.metadata === 'object' ? n.metadata : undefined;
  const createdAt = now();
  db.prepare('INSERT INTO notifications(id,kind,title,text,priority,agent_id,chat_id,category,metadata_json,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(id, n.kind, title, text, priority, n.agentId ?? null, n.chatId ?? null, category, JSON.stringify(metadata ?? {}), createdAt);
  db.prepare('DELETE FROM notifications WHERE id NOT IN (SELECT id FROM notifications ORDER BY created_at DESC LIMIT 300)').run();
  const item: Notification = {
    id,
    kind: n.kind,
    ...(title ? { title } : {}),
    text,
    priority,
    agentId: n.agentId ?? null,
    chatId: n.chatId ?? null,
    ...(category ? { category } : {}),
    ...(metadata ? { metadata } : {}),
    read: false,
    createdAt,
  };
  if (shouldDeliverDesktop(item.kind, priority)) {
    hub.emit({ type: 'notification', notification: item });
  }
  hub.emit({ type: 'changed', what: 'notifications' });
  return item;
}

export const listNotifications = (): Notification[] =>
  (db.prepare('SELECT * FROM notifications ORDER BY created_at DESC LIMIT 60').all() as any[]).map((r) => {
    let metadata: Record<string, unknown> | undefined;
    try {
      const parsed = JSON.parse(r.metadata_json || '{}');
      if (parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0) metadata = parsed;
    } catch { /* ignore */ }
    return {
      id: r.id,
      kind: r.kind,
      ...(r.title ? { title: r.title } : {}),
      text: r.text,
      priority: (r.priority || 'normal') as NotificationPriority,
      agentId: r.agent_id,
      chatId: r.chat_id,
      ...(r.category ? { category: r.category } : {}),
      ...(metadata ? { metadata } : {}),
      read: !!r.read,
      createdAt: r.created_at,
    };
  });

export function markNotificationsRead(ids?: string[]) {
  if (ids?.length) db.prepare('UPDATE notifications SET read=1 WHERE id IN (SELECT value FROM json_each(?))').run(JSON.stringify(ids));
  else db.prepare('UPDATE notifications SET read=1').run();
  hub.emit({ type: 'changed', what: 'notifications' });
}
