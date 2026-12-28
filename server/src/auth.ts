import crypto from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { config } from './config.js';
import { db, now } from './db.js';
import { sha256, token } from './lib/ids.js';

/**
 * Kanto Bot has one owner. The passphrase is the sign-in that always works; it is
 * kept only as a scrypt hash (Node's built-in crypto; nothing home-grown). The
 * owner may also link "Sign in with Google" (identity.ts). Either way, signing
 * in to Kanto Bot is completely separate from any connected app account.
 *
 * - The first-run setup that creates the owner is only accepted from this
 *   machine itself (loopback), so the install cannot be claimed over a network.
 * - Sessions are random tokens stored hashed, sent as an HttpOnly, SameSite
 *   cookie, marked Secure when the app is served over HTTPS.
 * - Repeated wrong passphrases are slowed down.
 */
const COOKIE = 'kano_session';
const TTL_MS = 30 * 24 * 3600 * 1000;
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };

function hashPassphrase(pass: string): string {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pass.normalize('NFKC'), salt, 32, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}
function verifyPassphrase(pass: string, stored: string): boolean {
  const [alg, N, r, p, salt, key] = stored.split('$');
  if (alg !== 'scrypt' || !salt || !key) return false;
  const want = Buffer.from(key, 'base64');
  const got = crypto.scryptSync(pass.normalize('NFKC'), Buffer.from(salt, 'base64'), want.length, { N: +N, r: +r, p: +p, maxmem: 128 * 1024 * 1024 });
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

export const ownerExists = () => !!db.prepare('SELECT 1 FROM owner WHERE id=1').get();
export const ownerName = (): string | null => (db.prepare('SELECT name FROM owner WHERE id=1').get() as any)?.name ?? null;

export function createOwner(name: string, passphrase: string) {
  if (ownerExists()) throw new Error('An owner already exists.');
  if (passphrase.length < 10) throw new Error('Use a passphrase of at least 10 characters.');
  db.prepare('INSERT INTO owner(id,name,pass_hash,created_at) VALUES (1,?,?,?)').run(name.trim().slice(0, 60) || 'Owner', hashPassphrase(passphrase), now());
}
export function changePassphrase(current: string, next: string) {
  const o = db.prepare('SELECT pass_hash FROM owner WHERE id=1').get() as any;
  if (!o || !verifyPassphrase(current, o.pass_hash)) throw new Error('The current passphrase is wrong.');
  if (!replacePassphrase(o.pass_hash, next)) throw new Error('Please try again.');
}

const sessionClosers = new Set<() => void>();
/** Long-lived streams and sockets can outlive their original HTTP request. */
export function onPassphraseChange(close: () => void) {
  sessionClosers.add(close);
  return () => { sessionClosers.delete(close); };
}

const liveBySession = new Map<string, Set<() => void>>();
/** Like onPassphraseChange, and also called when this one session is signed out or removed under Devices. */
export function onSessionEnd(hash: string, close: () => void) {
  const mine = liveBySession.get(hash) ?? new Set();
  mine.add(close);
  liveBySession.set(hash, mine);
  const off = onPassphraseChange(close);
  return () => { off(); mine.delete(close); if (!mine.size && liveBySession.get(hash) === mine) liveBySession.delete(hash); };
}

/** Sign one session out, and close the event stream, terminals and screens it has open. */
export function endSession(hash: string): boolean {
  const removed = db.prepare('DELETE FROM auth_sessions WHERE token_hash=?').run(hash).changes > 0;
  for (const close of [...(liveBySession.get(hash) ?? [])]) { try { close(); } catch { /* already gone */ } }
  return removed;
}

/** Both ordinary changes and verified resets must still refer to the same credential. */
export function replacePassphrase(expectedHash: string, next: string): boolean {
  if (next.length < 10 || next.length > 400) throw new Error('Use 10 to 400 characters.');
  const hash = hashPassphrase(next);
  const changed = db.transaction(() => {
    const result = db.prepare('UPDATE owner SET pass_hash=? WHERE id=1 AND pass_hash=?').run(hash, expectedHash);
    if (!result.changes) return false;
    db.prepare('DELETE FROM auth_sessions').run();
    return true;
  })();
  if (changed) {
    attempts.count = attempts.lockedUntil = 0;
    for (const close of [...sessionClosers]) {
      try { close(); } catch { /* a disconnected client cannot undo the change */ }
    }
  }
  return changed;
}

const attempts = { count: 0, lockedUntil: 0 };
export function checkPassphrase(pass: string): { ok: boolean; retryAfterSec?: number } {
  if (Date.now() < attempts.lockedUntil) return { ok: false, retryAfterSec: Math.ceil((attempts.lockedUntil - Date.now()) / 1000) };
  const o = db.prepare('SELECT pass_hash FROM owner WHERE id=1').get() as any;
  if (o && verifyPassphrase(pass, o.pass_hash)) { attempts.count = 0; return { ok: true }; }
  attempts.count++;
  if (attempts.count >= 5) attempts.lockedUntil = Date.now() + Math.min(300_000, 2000 * 2 ** (attempts.count - 5));
  return { ok: false };
}

const isHttps = (c: Context) => (c.req.header('x-forwarded-proto') ?? new URL(c.req.url).protocol.replace(':', '')) === 'https';

export function createSession(c: Context, label = '') {
  const t = token();
  db.prepare('INSERT INTO auth_sessions(token_hash,label,created_at,last_seen_at,expires_at) VALUES (?,?,?,?,?)').run(sha256(t), label.slice(0, 120), now(), now(), now() + TTL_MS);
  db.prepare('DELETE FROM auth_sessions WHERE expires_at<?').run(now());
  setCookie(c, COOKIE, t, { httpOnly: true, sameSite: 'Lax', path: '/', maxAge: TTL_MS / 1000, secure: isHttps(c) });
}
/** Identifies this request's sign-in, for things that must end with it. */
export const sessionHash = (c: Context) => sha256(getCookie(c, COOKIE) ?? '');

export function destroySession(c: Context) {
  const t = getCookie(c, COOKIE);
  if (t) endSession(sha256(t));
  deleteCookie(c, COOKIE, { path: '/' });
}
function lookupSession(t: string | undefined): { hash: string; lastSeenAt: number; expiresAt: number; ts: number } | null {
  if (!t) return null;
  const hash = sha256(t);
  const ts = now();
  const r = db.prepare('SELECT last_seen_at, expires_at FROM auth_sessions WHERE token_hash=? AND expires_at>?').get(hash, ts) as { last_seen_at: number; expires_at: number } | undefined;
  if (!r) return null;
  if (ts - r.last_seen_at >= 60_000) db.prepare('UPDATE auth_sessions SET last_seen_at=? WHERE token_hash=?').run(ts, hash);
  return { hash, lastSeenAt: r.last_seen_at, expiresAt: r.expires_at, ts };
}
/** The signed-in session behind this request, as the hash it is stored under; null when not signed in. */
export function currentSessionHash(c: Context): string | null {
  return lookupSession(getCookie(c, COOKIE))?.hash ?? null;
}
export function sessionFromCookieHeader(cookieHeader: string | undefined): string | null {
  const m = cookieHeader?.split(/;\s*/).find((p) => p.startsWith(`${COOKIE}=`));
  if (!m) return null;
  try { return lookupSession(decodeURIComponent(m.slice(COOKIE.length + 1)))?.hash ?? null; } catch { return null; }
}
export const ownerFromCookieHeader = (cookieHeader: string | undefined): boolean => sessionFromCookieHeader(cookieHeader) !== null;

/** True when the TCP connection comes from this machine. Reverse proxies (Tailscale Serve) connect from loopback too, so forwarded headers are checked as well. */
export function isLoopback(c: Context): boolean {
  const addr = (c.env as any)?.incoming?.socket?.remoteAddress as string | undefined;
  const local = !!addr && (addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1');
  return local && !c.req.header('x-forwarded-for') && !c.req.header('tailscale-user-login');
}

/** Reject state-changing requests that a different website caused the browser to send. */
export const sameOriginGuard: MiddlewareHandler = async (c, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) return next();
  const origin = c.req.header('origin');
  if (origin) {
    let host = '';
    try { host = new URL(origin).host; } catch { /* malformed */ }
    const expected = c.req.header('x-forwarded-host') ?? c.req.header('host');
    if (host !== expected && origin !== config.devOrigin) return c.json({ error: 'cross-site request refused' }, 403);
  }
  return next();
};

export const requireOwner: MiddlewareHandler = async (c, next) => {
  const t = getCookie(c, COOKIE);
  const sess = lookupSession(t);
  if (!sess) return c.json({ error: 'unauthenticated' }, 401);
  // Staying signed in: renew once past half its life so active browsers stay signed in.
  if (t && sess.expiresAt - sess.ts <= TTL_MS / 2) {
    db.prepare('UPDATE auth_sessions SET expires_at=? WHERE token_hash=?').run(sess.ts + TTL_MS, sess.hash);
    setCookie(c, COOKIE, t, { httpOnly: true, sameSite: 'Lax', path: '/', maxAge: TTL_MS / 1000, secure: isHttps(c) });
  }
  await next();
};
