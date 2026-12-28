import crypto from 'node:crypto';
import { config } from './config.js';
import { db, getSetting, now, setSetting } from './db.js';
import { keychain } from './lib/keychain.js';
import { log } from './lib/log.js';

/**
 * Alerts for the web app when it is closed (Web Push: RFC 8030, 8291, 8292), with no outside dependency.
 * The browser maker's push service relays each alert but cannot read it: only the browser holds the key.
 */
export interface WebPushSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
  /** The sign-in that asked for alerts. When it ends, so do they. */
  session: string;
  label: string;
  updatedAt: number;
}

const SUBS_KEY = 'notifications.webPush';
const VAPID_KEY = 'webpush.vapid';
const TTL_SECONDS = 24 * 60 * 60;
// Only the push services browsers use. The address comes from a browser, and Kanto posts to it.
const PUSH_HOSTS = [/^([a-z0-9-]+\.)*push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/, /^([a-z0-9-]+\.)*notify\.windows\.com$/];

const b64 = (b: Buffer) => b.toString('base64url');

function allowedEndpoint(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (config.testMode && u.hostname === '127.0.0.1') return true;
    return u.protocol === 'https:' && !u.port && !u.username && PUSH_HOSTS.some((h) => h.test(u.hostname));
  } catch { return false; }
}

const all = (): WebPushSubscription[] => {
  const raw = getSetting<WebPushSubscription[]>(SUBS_KEY, []);
  return Array.isArray(raw) ? raw.filter((s) => s && typeof s.endpoint === 'string') : [];
};

/** Browsers still signed in. A signed-out browser must not keep receiving what agents write. */
export function listWebPush(): WebPushSubscription[] {
  const live = new Set((db.prepare('SELECT token_hash FROM auth_sessions WHERE expires_at>?').all(now()) as { token_hash: string }[]).map((r) => r.token_hash));
  return all().filter((s) => live.has(s.session));
}

export function saveWebPush(input: { endpoint: string; p256dh: string; auth: string; session: string; label?: string }) {
  if (input.endpoint.length > 1000 || !allowedEndpoint(input.endpoint)) throw new Error('This browser uses a push service Kanto does not know.');
  const key = Buffer.from(input.p256dh, 'base64url');
  if (key.length !== 65 || key[0] !== 4 || Buffer.from(input.auth, 'base64url').length !== 16) throw new Error('The browser sent an incomplete alert key.');
  const sub: WebPushSubscription = {
    endpoint: input.endpoint, p256dh: b64(key), auth: input.auth, session: input.session, label: (input.label ?? '').trim().slice(0, 80), updatedAt: now(),
  };
  setSetting(SUBS_KEY, [...listWebPush().filter((s) => s.endpoint !== sub.endpoint), sub].slice(-20));
}

export function removeWebPush(endpoint: string) {
  setSetting(SUBS_KEY, all().filter((s) => s.endpoint !== endpoint));
}

interface Vapid { publicKey: string; privateKey: string }
let vapid: Promise<Vapid> | null = null;

/** This server's identity to push services. Subscriptions are tied to it, so it is made once and kept. */
function vapidKeys(): Promise<Vapid> {
  return vapid ??= (async () => {
    const saved = await keychain.get(VAPID_KEY);
    if (saved) return JSON.parse(saved) as Vapid;
    const ec = crypto.createECDH('prime256v1');
    ec.generateKeys();
    const keys = { publicKey: b64(ec.getPublicKey()), privateKey: b64(ec.getPrivateKey()) };
    await keychain.set(VAPID_KEY, JSON.stringify(keys));
    return keys;
  })().catch((e) => { vapid = null; throw e; });
}

export const webPushKey = async () => (await vapidKeys()).publicKey;

function vapidHeader(endpoint: string, keys: Vapid): string {
  const pub = Buffer.from(keys.publicKey, 'base64url');
  const key = crypto.createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: keys.privateKey, x: b64(pub.subarray(1, 33)), y: b64(pub.subarray(33)) } });
  const part = (v: unknown) => b64(Buffer.from(JSON.stringify(v)));
  // `sub` is a contact for the push service. A neutral one: neither the owner's address nor this Mac's name.
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60, sub: 'mailto:push@example.com' })}`;
  const sig = crypto.sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${unsigned}.${b64(sig)}, k=${keys.publicKey}`;
}

/** RFC 8291 (aes128gcm). `fixed` is only for checking against the RFC's worked example. */
export function encryptPush(text: string, p256dh: string, auth: string, fixed?: { salt: Buffer; privateKey: Buffer }): Buffer {
  const theirs = Buffer.from(p256dh, 'base64url');
  const ec = crypto.createECDH('prime256v1');
  if (fixed) ec.setPrivateKey(fixed.privateKey); else ec.generateKeys();
  const ours = ec.getPublicKey();
  const salt = fixed?.salt ?? crypto.randomBytes(16);
  const hkdf = (secret: Buffer, s: Buffer, info: Buffer, n: number) => Buffer.from(crypto.hkdfSync('sha256', secret, s, info, n));
  const ikm = hkdf(ec.computeSecret(theirs), Buffer.from(auth, 'base64url'), Buffer.concat([Buffer.from('WebPush: info\0'), theirs, ours]), 32);
  const cipher = crypto.createCipheriv('aes-128-gcm', hkdf(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16), hkdf(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const head = Buffer.alloc(5);
  head.writeUInt32BE(4096, 0);
  head[4] = ours.length;
  return Buffer.concat([salt, head, ours, body]);
}

export async function sendWebPush(payload: Record<string, unknown>): Promise<void> {
  const subs = listWebPush();
  if (!subs.length) return;
  const keys = await vapidKeys();
  const text = JSON.stringify(payload);
  await Promise.all(subs.map(async (s) => {
    try {
      const res = await fetch(s.endpoint, {
        method: 'POST',
        headers: { authorization: vapidHeader(s.endpoint, keys), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: String(TTL_SECONDS), urgency: 'high' },
        body: new Uint8Array(encryptPush(text, s.p256dh, s.auth)),
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      // The browser dropped this subscription; it makes a new one when alerts are allowed again.
      if (res.status === 404 || res.status === 410) removeWebPush(s.endpoint);
      else if (!res.ok) log.warn('web-push', `${new URL(s.endpoint).hostname} answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
    } catch (e: any) {
      log.warn('web-push', `could not reach ${new URL(s.endpoint).hostname}: ${e?.message ?? e}`);
    }
  }));
}
