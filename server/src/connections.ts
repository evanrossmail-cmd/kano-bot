import { COMPOSIO_KEY_HELP, composioRequest, validateComposioKey } from './lib/composio-errors.js';
import fs from 'node:fs';
import path from 'node:path';
import { config, paths } from './config.js';
import { db, getSetting, setSetting } from './db.js';
import { ownerUid } from './identity.js';
import { integrationKey, registerHealthCheck } from './integrations.js';
import { hub } from './lib/hub.js';
import type { Connection, EmailDraft, Toolkit } from './types.js';

/**
 * Connected apps (adapted from the Grokbot clone's composio.ts).
 *
 * Composio is the infrastructure underneath, not something the owner "connects":
 * it supplies the catalogue of supported apps, runs each app's official sign-in,
 * holds the resulting tokens, and executes app actions. Kano Bot presents all of
 * that as its own Connected apps screen and its own chat cards, and adds what
 * Composio does not have: which agent may use which connection, and approval
 * before anything is sent, changed or deleted.
 *
 * Three kinds of sign-in stay separate: signing in to Kano Bot itself (auth.ts,
 * identity.ts), each agent's model provider (Hermes), and these app accounts.
 * Signing in to Kano Bot connects nothing here; each app is its own consent.
 *
 * What the platform needs from this install: one project API key, held in the
 * Keychain and used only by this server. Apps that the platform signs in with
 * its own managed credentials (Gmail, Google Calendar, Notion, Slack, GitHub and
 * many more) need no auth-config id, OAuth client or redirect address from the
 * owner: the session creates what it needs. Connections are filed under the
 * owner's stable account id (identity.ts), never a name or an email address.
 *
 * Without the platform key every function here reports "not configured" rather
 * than pretending: there is no built-in fake app catalogue.
 */
/** Test mode only: a local stand-in for the platform, so the connect flow can be exercised without a real project. */
const TEST_BASE = config.testMode && process.env.KANO_TEST_COMPOSIO_URL ? process.env.KANO_TEST_COMPOSIO_URL.replace(/\/$/, '') : null;
const REST = `${TEST_BASE ?? 'https://backend.composio.dev'}/api/v3.1`;

export class NotConfigured extends Error {
  constructor() { super('Connected apps are not switched on yet. Add the platform key under Settings → Platform.'); }
}

async function rest<T = any>(p: string): Promise<T> {
  const key = await integrationKey('composio');
  if (!key) throw new NotConfigured();
  validateComposioKey(key);
  const res = await fetch(`${REST}${p}`, { headers: { 'x-api-key': key }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ? `Composio did not accept this key or its permissions. ${COMPOSIO_KEY_HELP}` : `The connected-apps service answered ${res.status}. Try again or check the service dashboard.`);
  return res.json() as Promise<T>;
}
registerHealthCheck('composio', async () => { const r = await rest<any>('/toolkits?limit=1'); return `App catalogue reachable (${r.total_items ?? 'ok'})`; });

let sdk: { key: string; composio: any } | null = null;
async function client(): Promise<any> {
  const key = await integrationKey('composio');
  if (!key) throw new NotConfigured();
  validateComposioKey(key);
  if (sdk?.key === key) return sdk.composio;
  const { Composio } = await import('@composio/core');
  sdk = { key, composio: new Composio({ apiKey: key, ...(TEST_BASE ? { baseURL: TEST_BASE } : {}) }) };
  session = null;
  return sdk.composio;
}

// ---------- catalogue ----------
type CatalogItem = Omit<Toolkit, 'connected'>;
let catalogCache: { at: number; items: CatalogItem[] } | null = null;
export async function catalog(): Promise<CatalogItem[]> {
  if (catalogCache && Date.now() - catalogCache.at < 3600_000) return catalogCache.items;
  const items: CatalogItem[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 3; page++) {
    const r = await rest<any>(`/toolkits?sort_by=usage&limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    for (const t of r.items ?? []) {
      const managedAuth = (t.composio_managed_auth_schemes ?? []).length > 0, noAuth = !!t.no_auth;
      const schemes: string[] = (t.auth_schemes ?? []).map((x: any) => String(x).toUpperCase());
      // An app that only offers OAuth, and that the platform has no managed credentials for, needs a developer app of
      // your own registered with the platform first. Kano Bot does not pretend it can connect those.
      const needsOwnApp = !managedAuth && !noAuth && schemes.length > 0 && schemes.every((x) => x.startsWith('OAUTH'));
      items.push({ slug: t.slug, name: t.name, logo: t.meta?.logo, description: t.meta?.description, categories: (t.meta?.categories ?? []).map((c: any) => c.name ?? c.id), managedAuth, noAuth, needsOwnApp });
    }
    cursor = r.next_cursor;
    if (!cursor) break;
  }
  catalogCache = { at: Date.now(), items };
  return items;
}
export const toolkitInfo = async (slug: string) => (await catalog()).find((t) => t.slug === slug);

// ---------- connections and per-agent grants ----------
export const grantsFor = (toolkit: string): string[] => (db.prepare('SELECT agent_id FROM connection_grants WHERE toolkit=?').all(toolkit) as any[]).map((r) => r.agent_id);
export const agentMayUse = (agentId: string, toolkit: string) => !!db.prepare('SELECT 1 FROM connection_grants WHERE toolkit=? AND agent_id=?').get(toolkit.toLowerCase(), agentId);
export function setGrants(toolkit: string, agentIds: string[]) {
  db.transaction(() => {
    db.prepare('DELETE FROM connection_grants WHERE toolkit=?').run(toolkit);
    for (const id of new Set(agentIds)) if (db.prepare('SELECT 1 FROM agents WHERE id=?').get(id)) db.prepare('INSERT INTO connection_grants(toolkit,agent_id) VALUES (?,?)').run(toolkit, id);
  })();
  hub.emit({ type: 'changed', what: 'connections' });
}

export async function listConnections(): Promise<Connection[]> {
  const c = await client();
  const r = await composioRequest<any>(() => c.connectedAccounts.list({ userIds: [ownerUid()] } as any));
  const cat = await catalog().catch(() => [] as CatalogItem[]);
  return ((r as any).items ?? []).map((i: any) => {
    const slug = String(i.toolkit?.slug ?? i.toolkitSlug ?? '').toLowerCase();
    const info = cat.find((t) => t.slug === slug);
    const scopes = i.data?.scope ?? i.state?.val?.scope ?? i.params?.scope;
    return {
      id: i.id, toolkit: slug, toolkitName: info?.name ?? slug, logo: info?.logo, status: String(i.status ?? '').toLowerCase(),
      account: typeof i.state?.val?.displayName === 'string' ? i.state.val.displayName.slice(0, 200) : null, scopes: typeof scopes === 'string' ? scopes.split(/[\s,]+/).filter(Boolean) : Array.isArray(scopes) ? scopes : [],
      createdAt: i.createdAt ? Date.parse(i.createdAt) : null, agentIds: grantsFor(slug),
    } satisfies Connection;
  });
}
export const activeToolkits = (connections: Connection[]) => new Set(connections.filter((c) => c.status === 'active').map((c) => c.toolkit));
export async function connectedToolkits(): Promise<Set<string>> {
  return activeToolkits(await listConnections());
}

let session: any = null;
async function sessionFor(): Promise<any> {
  const c = await client();
  if (session) return session;
  // A platform session belongs to one account id. It is reused only for the id it was made for.
  const uid = ownerUid();
  const saved = getSetting<string | null>('composio.sessionId', null);
  const savedFor = getSetting<string | null>('composio.sessionUser', 'kano-owner');
  if (saved && savedFor === uid) { try { session = await composioRequest<any>(() => c.use(saved)); } catch { session = null; } }
  if (!session) {
    // manageConnections off: Kano Bot's own screens and chat cards do the connecting, not the platform's in-chat tool.
    session = await composioRequest<any>(() => c.create(uid, { manageConnections: false } as any));
    setSetting('composio.sessionId', session.sessionId);
    setSetting('composio.sessionUser', uid);
  }
  return session;
}

/**
 * Start connecting an app. Returns the platform's hosted sign-in link and the id
 * of the account it will create, which the callback is later checked against.
 */
export async function startConnect(toolkit: string, callbackUrl: string): Promise<{ redirectUrl: string; connectedAccountId: string | null }> {
  const s = await sessionFor();
  const req = await composioRequest<any>(() => s.authorize(toolkit, { callbackUrl }));
  if (!req?.id) throw new Error('The connection service did not return an account ID. Nothing has been authorised in Kano Bot.');
  if (!req?.redirectUrl) throw new Error('The connection service did not return a sign-in page for this app.');
  return { redirectUrl: req.redirectUrl, connectedAccountId: req.id ?? null };
}
export async function disconnect(connectionId: string, toolkit: string) {
  const owned = (await listConnections()).find((a) => a.id === connectionId && a.toolkit === toolkit);
  if (!owned) throw new Error('That connection does not belong to this Kano Bot account.');
  const c = await client();
  await composioRequest(() => c.connectedAccounts.delete(connectionId));
  db.prepare('DELETE FROM connection_grants WHERE toolkit=?').run(toolkit);
  session = null;
  hub.emit({ type: 'changed', what: 'connections' });
}

// ---------- tools ----------
const READ_RE = /_(GET|LIST|SEARCH|FETCH|FIND|READ|RETRIEVE|QUERY|LOOKUP|CHECK|DESCRIBE|VIEW|COUNT)(_|$)/;
/** Composio tool slugs that only read. Anything else is treated as a write and needs approval. */
export const isReadOnlySlug = (slug: string) => READ_RE.test(slug.toUpperCase());
export const toolkitOfSlug = (slug: string) => slug.split('_')[0].toLowerCase();

export async function searchTools(toolkit: string, query: string): Promise<{ slug: string; name: string; description: string; readOnly: boolean }[]> {
  const r = await rest<any>(`/tools?toolkit_slug=${encodeURIComponent(toolkit)}&limit=25${query ? `&query=${encodeURIComponent(query)}` : ''}`);
  return (r.items ?? []).map((t: any) => ({ slug: t.slug, name: t.name, description: String(t.description ?? '').slice(0, 300), readOnly: isReadOnlySlug(t.slug) }));
}
export async function toolSchema(slug: string): Promise<unknown> {
  const r = await rest<any>(`/tools/${encodeURIComponent(slug)}`);
  return r.input_parameters ?? r.inputParameters ?? {};
}
export async function executeTool(slug: string, args: Record<string, unknown>): Promise<{ data?: unknown; error?: unknown }> {
  const s = await sessionFor();
  const r = (await composioRequest(() => s.execute(slug, args))) as { data?: unknown; error?: unknown; resultType?: string };
  // The platform reports the outcome in resultType; a call that did not complete is an error even if `error` is empty.
  if (r.resultType && r.resultType !== 'completed' && !r.error) return { data: r.data, error: `The app did not complete this action (${r.resultType}).` };
  return r;
}

// ---------- email ----------
export interface SendResult { ok: boolean; messageId?: string; error?: string; /** True when it is not known whether the provider accepted the message. */ ambiguous?: boolean; via: string }
const outboxFile = path.join(paths.data, 'test-outbox.jsonl');
export const readTestOutbox = (): any[] => { try { return fs.readFileSync(outboxFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

/** Which route an email would take right now, without sending anything. */
/** How a draft would be sent. `connected` saves asking the platform again when the caller has just done so. */
export async function emailRoute(connected?: Set<string>): Promise<{ via: 'gmail' | 'test-outbox' | 'none'; detail: string }> {
  if (await integrationKey('composio')) {
    try { if ((connected ?? await connectedToolkits()).has('gmail')) return { via: 'gmail', detail: 'your connected Gmail account' }; } catch (e: any) { return { via: 'none', detail: String(e?.message ?? e) }; }
    return { via: 'none', detail: 'Gmail is not connected yet. Connect it under Settings → Connected apps.' };
  }
  if (config.testMode) return { via: 'test-outbox', detail: 'a local test outbox (test mode: nothing is really sent)' };
  return { via: 'none', detail: 'No email account is connected. Connect Gmail under Settings → Connected apps.' };
}

export async function sendEmail(draft: EmailDraft, sendKey: string): Promise<SendResult> {
  const route = await emailRoute();
  if (route.via === 'none') return { ok: false, error: route.detail, via: 'none' };
  if (route.via === 'test-outbox') {
    if (readTestOutbox().some((m) => m.sendKey === sendKey)) return { ok: true, messageId: `test-${sendKey.slice(-12)}`, via: 'test-outbox' };
    fs.appendFileSync(outboxFile, JSON.stringify({ sendKey, at: Date.now(), ...draft }) + '\n', { mode: 0o600 });
    return { ok: true, messageId: `test-${sendKey.slice(-12)}`, via: 'test-outbox' };
  }
  try {
    const [first, ...rest_] = draft.to;
    const r = await executeTool('GMAIL_SEND_EMAIL', { recipient_email: first, extra_recipients: rest_, cc: draft.cc, subject: draft.subject, body: draft.body, is_html: false });
    if (r.error) return { ok: false, error: typeof r.error === 'string' ? r.error : JSON.stringify(r.error).slice(0, 300), via: 'gmail' };
    const data: any = r.data ?? {};
    return { ok: true, messageId: String(data.id ?? data.response_data?.id ?? data.messageId ?? ''), via: 'gmail' };
  } catch (e: any) {
    // The request may or may not have reached Gmail. Never retry this automatically.
    return { ok: false, ambiguous: true, error: String(e?.message ?? e).slice(0, 300), via: 'gmail' };
  }
}
