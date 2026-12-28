import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import * as oidc from 'openid-client';
import { config } from './config.js';
import { db, getSetting, now, setSetting } from './db.js';
import { safeEqual, sha256, token } from './lib/ids.js';
import { keychain } from './lib/keychain.js';
import { log } from './lib/log.js';

/**
 * Who the owner is, and the ways they may sign in.
 *
 * Three things are kept apart on purpose:
 *
 *   1. The Kanto Bot account. There is one owner. It has a stable, random account
 *      id (`uid`) that never changes and is not a name or an email address.
 *   2. Ways to prove you are that owner: the passphrase (auth.ts), and optionally
 *      "Sign in with Google". Google is used for identity only, through standard
 *      OpenID Connect with the scopes `openid email profile`. It gives Kanto Bot
 *      no access to mail, calendars or files.
 *   3. Connected apps (connections.ts). Those are separate consents, one app at a
 *      time, held by the connection platform under the account id from (1).
 *
 * A Google account can only sign in after the owner has linked it deliberately,
 * while signed in and after typing the passphrase again. Signing in never creates
 * an account and never connects an app.
 *
 * The OpenID Connect work (discovery, PKCE, state, nonce, ID-token signature and
 * claim checks) is done by the `openid-client` library; nothing here is
 * home-grown cryptography.
 */
const GOOGLE_ISSUER = 'https://accounts.google.com';
const SECRET_ACCOUNT = 'signin/GOOGLE_CLIENT_SECRET';
const FLOW_COOKIE = 'kano_flow';
const FLOW_TTL_MS = 10 * 60_000;

/** Test mode only: a local stand-in for Google, so the whole flow can be exercised without a real account. */
const issuer = () => (config.testMode && process.env.KANO_TEST_OIDC_ISSUER ? process.env.KANO_TEST_OIDC_ISSUER : GOOGLE_ISSUER);

// ---------- the account id ----------

/**
 * The owner's stable account id. Created once and kept for good. An install that
 * was already using connected apps keeps the id those connections were made
 * under, so nothing is orphaned.
 */
export function ownerUid(): string {
  const row = db.prepare('SELECT uid FROM owner WHERE id=1').get() as { uid: string | null } | undefined;
  if (!row) throw new Error('Kanto Bot has not been set up yet.');
  if (row.uid) return row.uid;
  const uid = getSetting<string | null>('composio.sessionId', null) ? 'kano-owner' : `usr_${token(12)}`;
  db.prepare('UPDATE owner SET uid=? WHERE id=1').run(uid);
  return uid;
}

// ---------- which addresses may be used for sign-in ----------

const originOf = (u: string): string | null => { try { return new URL(u).origin; } catch { return null; } };

/** Addresses Kanto Bot may be opened from, and so may be sent back to after a sign-in. */
export function allowedOrigins(): string[] {
  const own = [config.publicUrl, `http://localhost:${config.port}`, `http://127.0.0.1:${config.port}`];
  const extra = getSetting<string[]>('signin.origins', []);
  return [...new Set([...own, ...extra].map(originOf).filter((o): o is string => !!o))];
}
export function addAllowedOrigin(origin: string) {
  const o = originOf(origin);
  if (!o || !/^https:\/\//.test(o)) throw new Error('Only an https address can be added. On this Mac itself, http://localhost already works.');
  const list = getSetting<string[]>('signin.origins', []);
  if (!list.includes(o)) setSetting('signin.origins', [...list, o].slice(-6));
}
export function removeAllowedOrigin(origin: string) {
  setSetting('signin.origins', getSetting<string[]>('signin.origins', []).filter((o) => o !== origin));
}

/** The address this request came in on, if it is one Kanto Bot knows; otherwise the configured one. Never trusted beyond the allow-list. */
export function requestOrigin(c: Context): string {
  const proto = c.req.header('x-forwarded-proto') ?? new URL(c.req.url).protocol.replace(':', '');
  const host = c.req.header('x-forwarded-host') ?? c.req.header('host') ?? '';
  const candidate = originOf(`${proto}://${host}`);
  return candidate && allowedOrigins().includes(candidate) ? candidate : originOf(config.publicUrl)!;
}
/** The address the browser says it is on, known or not (for showing "this address is not set up yet"). */
export function seenOrigin(c: Context): string | null {
  const proto = c.req.header('x-forwarded-proto') ?? new URL(c.req.url).protocol.replace(':', '');
  return originOf(`${proto}://${c.req.header('x-forwarded-host') ?? c.req.header('host') ?? ''}`);
}

const redirectUri = (origin: string) => `${origin}/api/auth/google/callback`;

// ---------- Google sign-in: configuration ----------

interface GoogleConfig { clientId: string }
const googleConfig = () => getSetting<GoogleConfig | null>('signin.google', null);

export interface LinkedIdentity { provider: 'google'; email: string | null; name: string | null; linkedAt: number; lastUsedAt: number | null }
export function linkedGoogle(): LinkedIdentity | null {
  const r = db.prepare("SELECT email, name, linked_at, last_used_at FROM identities WHERE provider='google' ORDER BY linked_at DESC LIMIT 1").get() as any;
  return r ? { provider: 'google', email: r.email, name: r.name, linkedAt: r.linked_at, lastUsedAt: r.last_used_at } : null;
}

export interface GoogleSignInStatus {
  /** A Google OAuth client has been entered. */
  configured: boolean;
  /** Shown back so it can be checked; a client id is not a secret. */
  clientId: string | null;
  linked: LinkedIdentity | null;
  /** Exactly what to register with Google as "Authorised redirect URIs". */
  redirectUris: string[];
  /** The address this browser is on, when it is not one of the above yet. */
  unlistedOrigin: string | null;
}
export async function googleStatus(c: Context): Promise<GoogleSignInStatus> {
  const g = googleConfig();
  const seen = seenOrigin(c);
  const allowed = allowedOrigins();
  return {
    configured: !!g?.clientId && !!(await keychain.get(SECRET_ACCOUNT)),
    clientId: g?.clientId ?? null,
    linked: linkedGoogle(),
    redirectUris: allowed.map(redirectUri),
    unlistedOrigin: seen && !allowed.includes(seen) ? seen : null,
  };
}
/** True when the sign-in screen should offer Google: it is set up and an account has been linked. */
export async function googleSignInReady(): Promise<boolean> {
  return !!googleConfig()?.clientId && !!linkedGoogle() && !!(await keychain.get(SECRET_ACCOUNT));
}

export async function setGoogleConfig(clientId: string, clientSecret: string | null) {
  const id = clientId.trim();
  if (!/^[A-Za-z0-9._-]{8,200}$/.test(id)) throw new Error('That does not look like a client ID. It usually ends in .apps.googleusercontent.com.');
  if (clientSecret !== null) {
    const secret = clientSecret.trim();
    if (secret.length < 8 || /\s/.test(secret)) throw new Error('That does not look like a client secret.');
    await keychain.set(SECRET_ACCOUNT, secret);
  } else if (!(await keychain.get(SECRET_ACCOUNT))) throw new Error('Enter the client secret as well.');
  setSetting('signin.google', { clientId: id } satisfies GoogleConfig);
  discovered = null;
}
export async function clearGoogleConfig() {
  await keychain.delete(SECRET_ACCOUNT);
  setSetting('signin.google', null);
  db.prepare("DELETE FROM identities WHERE provider='google'").run();
  discovered = null;
}
export function unlinkGoogle() {
  db.prepare("DELETE FROM identities WHERE provider='google'").run();
}

let discovered: { key: string; cfg: oidc.Configuration } | null = null;
async function provider(): Promise<oidc.Configuration> {
  const g = googleConfig();
  const secret = g?.clientId ? await keychain.get(SECRET_ACCOUNT) : null;
  if (!g?.clientId || !secret) throw new Error('Sign in with Google has not been set up.');
  const key = sha256(`${issuer()}|${g.clientId}|${secret}`);
  if (discovered?.key === key) return discovered.cfg;
  const insecure = issuer().startsWith('http://');
  const cfg = await oidc.discovery(new URL(issuer()), g.clientId, secret, undefined, insecure ? { execute: [oidc.allowInsecureRequests] } : undefined);
  discovered = { key, cfg };
  return cfg;
}

// ---------- Google sign-in: the flow ----------

interface Flow {
  desktopChallenge?: string;
  purpose: 'login' | 'link';
  /** Hash of a value held only in this browser's cookie, so a sign-in started elsewhere cannot be finished here. */
  binder: string;
  nonce: string;
  verifier: string;
  redirectUri: string;
  origin: string;
  /** For linking: the session that asked, so only that same signed-in browser can complete it. */
  sessionHash: string | null;
  at: number;
}
const flows = new Map<string, Flow>();
const sweep = () => { for (const [k, f] of flows) if (now() - f.at > FLOW_TTL_MS) flows.delete(k); };

const isHttps = (c: Context) => (c.req.header('x-forwarded-proto') ?? new URL(c.req.url).protocol.replace(':', '')) === 'https';

/** Start a sign-in or a link. Returns the address at Google to send the browser to. */
export async function beginGoogle(c: Context, purpose: 'login' | 'link', sessionHash: string | null, desktopChallenge?: string): Promise<string> {
  sweep();
  if (flows.size > 200) throw new Error('Too many sign-ins in progress. Try again in a few minutes.');
  const cfg = await provider();
  const origin = requestOrigin(c);
  const state = oidc.randomState();
  const binder = token(24);
  const flow: Flow = { desktopChallenge, purpose, binder: sha256(binder), nonce: oidc.randomNonce(), verifier: oidc.randomPKCECodeVerifier(), redirectUri: redirectUri(origin), origin, sessionHash, at: now() };
  flows.set(state, flow);
  setCookie(c, FLOW_COOKIE, binder, { httpOnly: true, sameSite: 'Lax', path: '/api/auth', maxAge: FLOW_TTL_MS / 1000, secure: isHttps(c) });
  return oidc.buildAuthorizationUrl(cfg, {
    redirect_uri: flow.redirectUri,
    scope: 'openid email profile', // identity only: no mail, calendar or file access is asked for
    state,
    nonce: flow.nonce,
    code_challenge: await oidc.calculatePKCECodeChallenge(flow.verifier),
    code_challenge_method: 'S256',
    prompt: 'select_account',
  }).href;
}

export type GoogleResult =
  | { ok: true; purpose: 'login' | 'link'; origin: string; desktopChallenge?: string }
  | { ok: false; purpose: 'login' | 'link' | null; origin: string; desktopChallenge?: string; reason: 'expired' | 'cancelled' | 'failed' | 'unverified' | 'not-linked' | 'not-signed-in' };

/** Finish at the callback. `currentSessionHash` is the signed-in session making the request, if any. */
export async function finishGoogle(c: Context, currentSessionHash: string | null, q = new URL(c.req.url).searchParams): Promise<GoogleResult> {
  sweep();
  const fallback = requestOrigin(c);
  const state = q.get('state') ?? '';
  const flow = flows.get(state);
  const binder = getCookie(c, FLOW_COOKIE);
  deleteCookie(c, FLOW_COOKIE, { path: '/api/auth' });
  if (!flow || !binder || !safeEqual(sha256(binder), flow.binder)) return { ok: false, purpose: flow?.purpose ?? null, origin: flow?.origin ?? fallback, reason: 'expired' };
  flows.delete(state); // one use
  if (q.get('error')) return { ok: false, desktopChallenge: flow.desktopChallenge, purpose: flow.purpose, origin: flow.origin, reason: q.get('error') === 'access_denied' ? 'cancelled' : 'failed' };

  let claims: oidc.IDToken | undefined;
  try {
    const cfg = await provider();
    // The library checks state, the PKCE verifier, and the ID token's signature, issuer, audience, expiry and nonce.
    const tokens = await oidc.authorizationCodeGrant(cfg, new URL(`${flow.redirectUri}?${q.toString()}`), { pkceCodeVerifier: flow.verifier, expectedState: state, expectedNonce: flow.nonce, idTokenExpected: true });
    claims = tokens.claims();
  } catch (e: any) {
    log.warn('signin', `Google sign-in could not be completed: ${String(e?.code ?? e?.message ?? e).slice(0, 200)}`);
    return { ok: false, desktopChallenge: flow.desktopChallenge, purpose: flow.purpose, origin: flow.origin, reason: 'failed' };
  }
  if (!claims?.sub) return { ok: false, desktopChallenge: flow.desktopChallenge, purpose: flow.purpose, origin: flow.origin, reason: 'failed' };
  if (claims.email && claims.email_verified === false) return { ok: false, desktopChallenge: flow.desktopChallenge, purpose: flow.purpose, origin: flow.origin, reason: 'unverified' };
  const email = typeof claims.email === 'string' ? claims.email.slice(0, 200) : null;
  const name = typeof claims.name === 'string' ? claims.name.slice(0, 120) : null;

  if (flow.purpose === 'link') {
    // Only the browser that asked, still signed in as the owner, may attach a new way to sign in.
    if (!currentSessionHash || currentSessionHash !== flow.sessionHash) return { ok: false, purpose: 'link', origin: flow.origin, reason: 'not-signed-in' };
    db.transaction(() => {
      db.prepare("DELETE FROM identities WHERE provider='google'").run();
      db.prepare("INSERT INTO identities(provider,subject,email,name,linked_at) VALUES ('google',?,?,?,?)").run(String(claims!.sub), email, name, now());
    })();
    log.info('signin', 'A Google account was linked for sign-in.');
    return { ok: true, purpose: 'link', origin: flow.origin };
  }

  // The identity is the provider's stable subject id, never the email address (which can change hands).
  const known = db.prepare("UPDATE identities SET last_used_at=?, email=COALESCE(?,email), name=COALESCE(?,name) WHERE provider='google' AND subject=? RETURNING subject").get(now(), email, name, String(claims.sub));
  if (!known) return { ok: false, desktopChallenge: flow.desktopChallenge, purpose: 'login', origin: flow.origin, reason: 'not-linked' };
  return { ok: true, purpose: 'login', origin: flow.origin, desktopChallenge: flow.desktopChallenge };
}
