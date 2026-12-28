import crypto from 'node:crypto';
import http2 from 'node:http2';
import { db, getSetting, now, setSetting } from './db.js';
import { hub } from './lib/hub.js';
import { newId } from './lib/ids.js';
import { keychain } from './lib/keychain.js';
import { log } from './lib/log.js';
import { sendWebPush } from './web-push.js';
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
  if (kind === 'routine') return prefs.onRoutine;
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
    void dispatchApnsPush(item).catch((e: any) => log.warn('apns', `push dispatch skipped: ${e?.message ?? e}`));
    void announceInBrowsers(item).catch((e: any) => log.warn('web-push', `skipped: ${e?.message ?? e}`));
  }
  hub.emit({ type: 'changed', what: 'notifications' });
  return item;
}

function rowToNotification(r: any): Notification {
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
}

export const listNotifications = (): Notification[] =>
  (db.prepare('SELECT * FROM notifications ORDER BY created_at DESC LIMIT 60').all() as any[]).map(rowToNotification);

/** What the app badge counts: unread notices plus pending approvals, whose own notices are not counted again. */
function attention(): { unreadCount: number; pendingApprovals: number } {
  return db.prepare(`SELECT
    (SELECT COUNT(*) FROM notifications n WHERE n.read=0 AND NOT EXISTS
      (SELECT 1 FROM approvals a WHERE a.status='pending' AND a.id=json_extract(n.metadata_json,'$.approvalId'))) AS unreadCount,
    (SELECT COUNT(*) FROM approvals WHERE status='pending') AS pendingApprovals`).get() as any;
}

/** An answered or expired approval needs no attention: retire the notice that announced it. */
export function clearApprovalNotice(approvalId: string) {
  db.prepare("UPDATE notifications SET read=1 WHERE read=0 AND kind='approval' AND json_extract(metadata_json,'$.approvalId')=?").run(approvalId);
}

/** Lightweight delta query for iOS background refresh & reconnect catch-up. */
export function listNotificationsSince(afterMs: number): { notifications: Notification[]; unreadCount: number; pendingApprovals: number; serverTime: number } {
  const prefs = getNotificationPreferences();
  const rows = (db.prepare('SELECT * FROM notifications WHERE read=0 AND created_at > ? ORDER BY created_at ASC LIMIT 30').all(Math.max(0, Math.floor(afterMs))) as any[]).map(rowToNotification)
    // Same rules as a live alert: a phone catching up must not announce what the owner turned off or what came in quiet hours.
    .filter((n) => shouldDeliverDesktop(n.kind, n.priority, prefs, new Date(n.createdAt)));
  return { notifications: rows, ...attention(), serverTime: now() };
}

export function markNotificationsRead(ids?: string[]) {
  if (ids?.length) db.prepare('UPDATE notifications SET read=1 WHERE id IN (SELECT value FROM json_each(?))').run(JSON.stringify(ids));
  else db.prepare('UPDATE notifications SET read=1').run();
  hub.emit({ type: 'changed', what: 'notifications' });
}

// ---------- Native iOS APNs Push Delivery (zero external deps, Node http2 + ES256) ----------

export interface PushDeviceRecord {
  token: string;
  platform: 'ios' | 'macos';
  bundleId: string;
  sandbox: boolean;
  label?: string;
  updatedAt: number;
}

export interface ApnsMetaConfig {
  teamId: string;
  keyId: string;
  bundleId: string;
  sandbox: boolean;
}

const PUSH_DEVICES_KEY = 'notifications.pushDevices';
const APNS_META_KEY = 'notifications.apnsMeta';
const APNS_SECRET_KEY = 'apns.p8';

export function listPushDevices(): PushDeviceRecord[] {
  const raw = getSetting<PushDeviceRecord[]>(PUSH_DEVICES_KEY, []);
  return Array.isArray(raw) ? raw.filter((d) => d && typeof d.token === 'string' && d.token.length >= 16) : [];
}

export function registerPushDevice(input: { token: string; platform?: 'ios' | 'macos'; bundleId?: string; sandbox?: boolean; label?: string }): PushDeviceRecord {
  const token = input.token.replace(/[^0-9a-f]/gi, '').toLowerCase();
  if (token.length < 32 || token.length > 256) throw new Error('Invalid APNs device token.');
  const rec: PushDeviceRecord = {
    token,
    platform: input.platform === 'macos' ? 'macos' : 'ios',
    bundleId: (input.bundleId || 'dev.kanobot.iphone').trim().slice(0, 120),
    sandbox: Boolean(input.sandbox),
    ...(input.label ? { label: input.label.trim().slice(0, 80) } : {}),
    updatedAt: now(),
  };
  const next = [...listPushDevices().filter((d) => d.token !== token), rec].slice(-20);
  setSetting(PUSH_DEVICES_KEY, next);
  return rec;
}

export function unregisterPushDevice(token: string) {
  const clean = token.replace(/[^0-9a-f]/gi, '').toLowerCase();
  const next = listPushDevices().filter((d) => d.token !== clean);
  setSetting(PUSH_DEVICES_KEY, next);
}

export async function getApnsStatus(): Promise<{ configured: boolean; teamId: string; keyId: string; bundleId: string; sandbox: boolean; registeredDevices: number }> {
  const meta = getSetting<Partial<ApnsMetaConfig>>(APNS_META_KEY, {});
  const hasKey = Boolean(await keychain.get(APNS_SECRET_KEY).catch(() => null));
  const devices = listPushDevices();
  return {
    configured: Boolean(hasKey && meta.teamId && meta.keyId && meta.bundleId),
    teamId: meta.teamId ?? '',
    keyId: meta.keyId ?? '',
    bundleId: meta.bundleId ?? 'dev.kanobot.iphone',
    sandbox: meta.sandbox ?? true,
    registeredDevices: devices.length,
  };
}

export async function saveApnsConfig(input: { teamId: string; keyId: string; bundleId?: string; p8Key?: string; sandbox?: boolean }) {
  const teamId = input.teamId.trim().slice(0, 32);
  const keyId = input.keyId.trim().slice(0, 32);
  const bundleId = (input.bundleId || 'dev.kanobot.iphone').trim().slice(0, 120);
  if (!teamId || !keyId) throw new Error('Apple Team ID and Key ID are required.');
  if (input.p8Key && input.p8Key.trim()) {
    const pem = input.p8Key.trim();
    if (!pem.includes('BEGIN PRIVATE KEY')) throw new Error('Paste the full .p8 AuthKey PEM file contents.');
    // The secret store keeps single lines only, and Apple's key file has several.
    await keychain.set(APNS_SECRET_KEY, Buffer.from(pem).toString('base64'));
    cachedJwt = null; // signed with the previous key
  }
  setSetting(APNS_META_KEY, { teamId, keyId, bundleId, sandbox: input.sandbox ?? true });
  return getApnsStatus();
}

export async function clearApnsConfig() {
  await keychain.delete(APNS_SECRET_KEY).catch(() => {});
  setSetting(APNS_META_KEY, {});
  return getApnsStatus();
}

let cachedJwt: { token: string; issuedAt: number; keyId: string; teamId: string } | null = null;

function buildApnsJwt(teamId: string, keyId: string, pem: string): string {
  const nowSec = Math.floor(Date.now() / 1000);
  if (cachedJwt && cachedJwt.teamId === teamId && cachedJwt.keyId === keyId && nowSec - cachedJwt.issuedAt < 45 * 60) {
    return cachedJwt.token;
  }
  const header = Buffer.from(JSON.stringify({ alg: 'ES256', kid: keyId })).toString('base64url');
  const claims = Buffer.from(JSON.stringify({ iss: teamId, iat: nowSec })).toString('base64url');
  const unsigned = `${header}.${claims}`;
  const sig = crypto.sign('sha256', Buffer.from(unsigned), { key: pem, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  const jwt = `${unsigned}.${sig}`;
  cachedJwt = { token: jwt, issuedAt: nowSec, keyId, teamId };
  return jwt;
}

async function sendSingleApns(device: PushDeviceRecord, jwt: string, collapseId: string, bodyJson: string): Promise<{ status: number; reason?: string }> {
  const host = device.sandbox ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com';
  return new Promise((resolve) => {
    const client = http2.connect(host);
    let settled = false;
    const done = (res: { status: number; reason?: string }) => {
      if (settled) return;
      settled = true;
      try { client.close(); } catch { /* ignore */ }
      resolve(res);
    };
    client.on('error', (err) => done({ status: 0, reason: err.message }));
    const req = client.request({
      ':method': 'POST',
      ':path': `/3/device/${device.token}`,
      authorization: `bearer ${jwt}`,
      'apns-topic': device.bundleId,
      'apns-push-type': 'alert',
      'apns-priority': '10',
      // The phone's own copy of a notice uses the same identifier, so one replaces the other.
      'apns-collapse-id': collapseId,
      'content-type': 'application/json',
    });
    let status = 0;
    let data = '';
    req.setTimeout(8000, () => { try { req.close(); } catch { /* ignore */ } done({ status: 0, reason: 'timeout' }); });
    req.on('response', (headers) => { status = Number(headers[':status'] ?? 0); });
    req.on('data', (chunk) => { data += String(chunk); });
    req.on('end', () => {
      let reason: string | undefined;
      try { reason = JSON.parse(data)?.reason; } catch { /* ignore */ }
      done({ status, reason });
    });
    req.on('error', (err) => done({ status: 0, reason: err.message }));
    req.end(bodyJson);
  });
}

function announceInBrowsers(item: Notification): Promise<void> {
  const { unreadCount, pendingApprovals } = attention();
  return sendWebPush({
    id: item.id,
    title: item.title || 'Kanto Bot',
    text: item.text,
    badge: unreadCount + pendingApprovals,
    ...(item.agentId ? { agentId: item.agentId } : {}),
    ...(item.chatId ? { chatId: item.chatId } : {}),
    ...(getNotificationPreferences().soundEnabled ? {} : { silent: true }),
  });
}

async function dispatchApnsPush(item: Notification): Promise<void> {
  const devices = listPushDevices();
  if (!devices.length) return;
  const meta = getSetting<Partial<ApnsMetaConfig>>(APNS_META_KEY, {});
  if (!meta.teamId || !meta.keyId) return;
  const stored = await keychain.get(APNS_SECRET_KEY).catch(() => null);
  if (!stored) return;
  const pem = Buffer.from(stored, 'base64').toString();

  const jwt = buildApnsJwt(meta.teamId, meta.keyId, pem);
  const { unreadCount, pendingApprovals } = attention();
  const approvalId = typeof item.metadata?.approvalId === 'string' ? item.metadata.approvalId : undefined;
  const payload = JSON.stringify({
    aps: {
      alert: {
        title: item.title || 'Kanto Bot',
        body: item.text,
      },
      ...(getNotificationPreferences().soundEnabled ? { sound: 'default' } : {}),
      badge: Math.max(1, unreadCount + pendingApprovals),
      category: item.kind === 'approval' ? 'KANO_APPROVAL' : 'KANO_CHAT',
      'interruption-level': item.priority === 'high' ? 'time-sensitive' : 'active',
    },
    notificationId: item.id,
    kind: item.kind,
    ...(item.agentId ? { agentId: item.agentId } : {}),
    ...(item.chatId ? { chatId: item.chatId } : {}),
    ...(approvalId ? { approvalId } : {}),
  });

  for (const dev of devices) {
    const res = await sendSingleApns(dev, jwt, `kano-${item.id}`, payload);
    if (res.status === 410 || res.reason === 'BadDeviceToken' || res.reason === 'Unregistered') {
      unregisterPushDevice(dev.token);
    } else if (res.status !== 200) {
      log.warn('apns', `push to ${dev.platform} failed (${res.status}): ${res.reason ?? 'unknown'}`);
    }
  }
}
