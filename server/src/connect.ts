import { getAgent } from './agents.js';
import { getRow, patchRow } from './chats.js';
import { catalog, grantsFor, listConnections, setGrants, startConnect, toolkitInfo } from './connections.js';
import { db, now } from './db.js';
import { ownerUid } from './identity.js';
import { hub } from './lib/hub.js';
import { newId } from './lib/ids.js';
import { log } from './lib/log.js';
import { addChatNote } from './notes.js';
import { startRun } from './runs.js';
import type { CardBody, Toolkit } from './types.js';

/**
 * Connecting an app, from the first click to "connected".
 *
 * Each click on Connect is recorded as an attempt before the browser leaves for
 * the app's sign-in: which app, which account the platform said it would create,
 * and who asked. When the browser comes back, what the address bar says is not
 * believed. The attempt is looked up, it must belong to this owner and to a
 * signed-in browser, and the platform is asked directly whether that exact
 * account now exists, is active, and is filed under this owner's account id.
 * Only then is anything marked connected.
 *
 * Access is still per agent. Connecting from Settings gives no agent access.
 * Connecting from a card an agent put in a chat gives access to that one agent,
 * which is what the card says it will do. That agent then picks up the task it
 * had to pause.
 */
type ConnectCard = Extract<CardBody, { card: 'connect' }>;
const ATTEMPT_TTL_MS = 60 * 60_000;

interface Attempt {
  id: string; toolkit: string; connected_account_id: string | null; owner_uid: string; session_hash: string;
  agent_id: string | null; chat_id: string | null; seq: number | null; status: 'pending' | 'connected' | 'failed'; detail: string | null; created_at: number;
}
const getAttempt = (id: string) => db.prepare('SELECT * FROM connect_attempts WHERE id=?').get(id) as Attempt | undefined;

export interface ConnectFrom { origin: string; sessionHash: string; chatId?: string; seq?: number }

export async function beginConnect(toolkit: string, from: ConnectFrom): Promise<{ redirectUrl: string; attemptId: string }> {
  db.prepare('DELETE FROM connect_attempts WHERE created_at<?').run(now() - 7 * 24 * 3600_000);
  // From a chat card: the agent that asked is recorded now, from the card itself, never from what the browser sends later.
  let agentId: string | null = null, chatId: string | null = null, seq: number | null = null;
  if (from.chatId && from.seq) {
    const row = getRow(from.chatId, from.seq);
    const b = row?.body;
    if (!b || b.type !== 'card' || b.card !== 'connect' || b.toolkit !== toolkit || b.status !== 'pending') throw new Error('That request is no longer waiting.');
    const chat = db.prepare('SELECT agent_id FROM chats WHERE id=?').get(from.chatId) as { agent_id: string } | undefined;
    agentId = (b.agentId && getAgent(b.agentId) ? b.agentId : chat?.agent_id) ?? null;
    chatId = from.chatId; seq = from.seq;
  }
  const id = newId('att');
  const r = await startConnect(toolkit, `${from.origin}/api/connections/callback?attempt=${encodeURIComponent(id)}`);
  db.prepare('INSERT INTO connect_attempts(id,toolkit,connected_account_id,owner_uid,session_hash,agent_id,chat_id,seq,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(id, toolkit, r.connectedAccountId, ownerUid(), from.sessionHash, agentId, chatId, seq, 'pending', now());
  return { redirectUrl: r.redirectUrl, attemptId: id };
}

export interface Settled { status: 'connected' | 'pending' | 'failed'; toolkit: string; toolkitName: string; detail?: string; grantedTo?: string | null }

/**
 * Decide whether an attempt really ended in a connection. `claimedAccountId` and
 * `claimedFailed` are what the returning browser said; they can only make the
 * answer stricter, never looser.
 */
// Callback, return page and opener can all arrive at once. Serialize per attempt
// so granting and resuming are performed once, including across those routes.
const settling = new Map<string, Promise<Settled | null>>();
export async function settleAttempt(id: string, claim: { accountId?: string | null; failed?: boolean } = {}): Promise<Settled | null> {
  const previous = settling.get(id);
  if (previous) await previous;
  const work = settleOne(id, claim);
  settling.set(id, work);
  try { return await work; } finally { if (settling.get(id) === work) settling.delete(id); }
}
async function settleOne(id: string, claim: { accountId?: string | null; failed?: boolean }): Promise<Settled | null> {
  const a = getAttempt(id);
  if (!a) return null;
  const info = await toolkitInfo(a.toolkit).catch(() => undefined);
  const toolkitName = info?.name ?? a.toolkit;
  const done = (status: Settled['status'], detail?: string, grantedTo?: string | null): Settled => {
    if (status !== 'pending') db.prepare('UPDATE connect_attempts SET status=?, detail=?, settled_at=? WHERE id=?').run(status, detail ?? null, now(), id);
    return { status, toolkit: a.toolkit, toolkitName, ...(detail ? { detail } : {}), ...(grantedTo !== undefined ? { grantedTo } : {}) };
  };
  if (a.status === 'connected') {
    const b = a.chat_id && a.seq ? getRow(a.chat_id, a.seq)?.body : null;
    const granted = b?.type === 'card' && b.card === 'connect' && b.granted;
    return { status: 'connected', toolkit: a.toolkit, toolkitName, detail: a.detail ?? undefined, grantedTo: granted && a.agent_id ? getAgent(a.agent_id)?.name ?? null : null };
  }
  if (a.status === 'failed') return { status: 'failed', toolkit: a.toolkit, toolkitName, detail: a.detail ?? undefined };
  if (a.owner_uid !== ownerUid()) return done('failed', 'This sign-in was started for a different account.');
  if (now() - a.created_at > ATTEMPT_TTL_MS) return done('failed', 'This sign-in took too long and has expired. Start it again.');
  if (claim.accountId && a.connected_account_id && claim.accountId !== a.connected_account_id) {
    log.warn('connect', `A connect callback for ${a.toolkit} named a different account than the one that was started; refused.`);
    return done('failed', 'The sign-in that came back was not the one that was started here.');
  }

  // Ask the platform itself: the list is restricted to this owner's account id, so an account found here is this owner's.
  let accounts;
  try { accounts = await listConnections(); } catch (e: any) { return { status: 'pending', toolkit: a.toolkit, toolkitName, detail: String(e?.message ?? e).slice(0, 200) }; }
  if (!a.connected_account_id) return done('failed', 'This connection attempt has no verifiable account ID. Start again.');
  const acct = accounts.find((c) => c.id === a.connected_account_id);
  if (!acct || acct.toolkit !== a.toolkit) return claim.failed ? done('failed', `${toolkitName} did not finish signing in.`) : { status: 'pending', toolkit: a.toolkit, toolkitName };
  if (acct.status !== 'active') {
    if (['failed', 'expired', 'revoked', 'inactive'].includes(acct.status) || claim.failed) return done('failed', `${toolkitName} did not finish signing in.`);
    return { status: 'pending', toolkit: a.toolkit, toolkitName };
  }

  // Record the verified outcome before side effects. Repeated checks cannot queue another run.
  done('connected');
  // Connected. Give access only to the agent whose card this came from, if any.
  const request = a.chat_id && a.seq ? getRow(a.chat_id, a.seq)?.body : null;
  const stillRequested = request?.type === 'card' && request.card === 'connect' && request.status === 'pending';
  const agent = a.agent_id && stillRequested ? getAgent(a.agent_id) : null;
  let detail: string | undefined;
  if (agent && a.chat_id && a.seq) detail = continueCard(a.chat_id, a.seq, agent.id, a.toolkit, toolkitName);
  else if (a.chat_id && a.seq && stillRequested) patchRow<ConnectCard>(a.chat_id, a.seq, (b) => ({ ...b, status: 'connected', granted: false }));
  settleOtherCards(a.toolkit, toolkitName);
  hub.emit({ type: 'changed', what: 'connections' });
  return done('connected', detail, agent?.name ?? null);

}

/** Called only after a verified account exists and explicit consent from this
 * card. The run and card update are synchronous and atomic; duplicate attempts
 * or retries cannot queue the same continuation twice. */
function continueCard(chatId: string, seq: number, agentId: string, toolkit: string, toolkitName: string): string | undefined {
  try {
    db.transaction(() => {
      if (!grantsFor(toolkit).includes(agentId)) setGrants(toolkit, [...grantsFor(toolkit), agentId]);
      const run = startRun({ agentId, chatId, origin: 'system', showInput: false, input: `The owner has connected ${toolkitName} and allowed you to use it. Continue with what you were doing before you asked for it.` });
      patchRow<ConnectCard>(chatId, seq, (b) => ({ ...b, status: 'connected', granted: true, resumeError: undefined, resumeRunId: run.id }));
    })();
  } catch {
    const detail = 'The app connected, but the task could not resume. Try Resume task in the chat.';
    patchRow<ConnectCard>(chatId, seq, (b) => ({ ...b, status: 'connected', resumeError: detail }));
    log.warn('connect', `Could not queue continuation after connecting ${toolkit}.`);
    return detail;
  }
}

export async function resumeConnectedCard(chatId: string, seq: number) {
  let b = getRow(chatId, seq)?.body;
  if (b?.type !== 'card' || b.card !== 'connect' || b.status !== 'connected') throw new Error('That card is not ready to resume.');
  const toolkit = b.toolkit;
  if (!(await listConnections()).some((c) => c.toolkit === toolkit && c.status === 'active')) throw new Error('This app is no longer connected. Sign in again under Connected apps.');
  // Re-read after the network wait: another click may have resumed it already.
  b = getRow(chatId, seq)?.body;
  if (b?.type !== 'card' || b.card !== 'connect' || b.status !== 'connected') throw new Error('That request has changed.');
  if (b.resumeRunId) return { ok: true };
  const chat = db.prepare('SELECT agent_id FROM chats WHERE id=?').get(chatId) as { agent_id: string } | undefined;
  const agentId = b.agentId ?? chat?.agent_id;
  if (!agentId || !getAgent(agentId)) throw new Error('The agent is no longer available.');
  const error = continueCard(chatId, seq, agentId, b.toolkit, b.toolkitName);
  if (error) throw new Error(error);
  return { ok: true };
}

/** Other cards still asking for an app that is now connected: marked connected, without giving anyone access. */
function settleOtherCards(toolkit: string, toolkitName: string) {
  const rows = db.prepare("SELECT chat_id, seq FROM rows WHERE kind='card' AND json_extract(body,'$.card')='connect' AND json_extract(body,'$.toolkit')=? AND json_extract(body,'$.status')='pending'").all(toolkit) as { chat_id: string; seq: number }[];
  for (const r of rows) {
    patchRow<ConnectCard>(r.chat_id, r.seq, (b) => ({ ...b, status: 'connected', granted: false }));
    const chat = db.prepare('SELECT agent_id FROM chats WHERE id=?').get(r.chat_id) as { agent_id: string } | undefined;
    if (chat) addChatNote(r.chat_id, chat.agent_id, `The owner connected ${toolkitName}. You may use it only if they have also given you access to it.`);
  }
}

/** Re-check everything still open for one app (the "Check now" button, and coming back to the window). */
export async function recheckToolkit(toolkit: string): Promise<boolean> {
  const open = db.prepare("SELECT id FROM connect_attempts WHERE toolkit=? AND status='pending' AND created_at>? ORDER BY created_at DESC").all(toolkit, now() - ATTEMPT_TTL_MS) as { id: string }[];
  let connected = false;
  for (const o of open) connected = (await settleAttempt(o.id))?.status === 'connected' || connected;
  if (connected) return true;
  let active = false;
  try { active = (await listConnections()).some((c) => c.toolkit === toolkit && c.status === 'active'); } catch { active = false; }
  if (active) { settleOtherCards(toolkit, (await toolkitInfo(toolkit).catch(() => undefined))?.name ?? toolkit); hub.emit({ type: 'changed', what: 'connections' }); }
  return active;
}

/** Well-known apps offered first in the welcome guide. Only those the platform really lists are shown. */
const FEATURED = ['gmail', 'googlecalendar', 'googledrive', 'notion', 'slack', 'github', 'googlesheets', 'outlook'];
export async function featuredApps(connected: Set<string>): Promise<Toolkit[]> {
  const cat = await catalog();
  return FEATURED.map((slug) => cat.find((t) => t.slug === slug)).filter((t): t is NonNullable<typeof t> => !!t && !t.needsOwnApp).map((t) => ({ ...t, connected: connected.has(t.slug) }));
}
