import { appendRow, patchRow } from './chats.js';
import { emailRoute, sendEmail, type SendResult } from './connections.js';
import { db, now } from './db.js';
import { OWNER, recordChange, type Actor } from './history.js';
import { hub } from './lib/hub.js';
import { newId, payloadHash } from './lib/ids.js';
import { addChatNote } from './notes.js';
import { onEmailDraftDiscarded, onEmailDraftSent } from './proactive/context.js';
import type { CardBody, EmailDraft } from './types.js';

/**
 * Email drafts shown as cards. Only the owner can send one, from the card.
 *
 * The approval is the owner's Send click, and it is bound to the exact draft:
 * the click carries the hash of what was on screen, and the server refuses to
 * send if the stored draft no longer has that hash (it was edited in between).
 * Editing clears any approval. A send is keyed by draft id + hash, so pressing
 * Send twice, or retrying after a network error, cannot send twice.
 */
type EmailCard = Extract<CardBody, { card: 'email' }>;
/** What the owner can still change or throw away. One that may or may not have gone is edited to send a fresh copy, never sent again as it is. */
const OPEN = ['draft', 'failed', 'unknown'];
const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

export function cleanDraft(d: Partial<EmailDraft>): EmailDraft {
  const list = (v: unknown) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,;]/) : []).map((s) => String(s).trim()).filter(Boolean).slice(0, 30);
  return { to: list(d.to), cc: list(d.cc), subject: String(d.subject ?? '').replace(/[\r\n]+/g, ' ').slice(0, 300), body: String(d.body ?? '').slice(0, 50_000) };
}
export const draftHash = (d: EmailDraft) => payloadHash({ kind: 'email', ...d });
const invalid = (d: EmailDraft) => (!d.to.length ? 'Add at least one recipient.' : [...d.to, ...d.cc].find((a) => !EMAIL_RE.test(a)) ? `"${[...d.to, ...d.cc].find((a) => !EMAIL_RE.test(a))}" is not a valid email address.` : !d.subject.trim() && !d.body.trim() ? 'The email is empty.' : null);

const getRow_ = (id: string) => db.prepare('SELECT * FROM email_drafts WHERE id=?').get(id) as any;
function card(r: any): EmailCard {
  return { type: 'card', card: 'email', draftId: r.id, connection: r.connection, draft: JSON.parse(r.draft), version: r.version, payloadHash: r.payload_hash, status: r.status, ...(r.error ? { error: r.error } : {}), ...(r.sent_at ? { sentAt: r.sent_at } : {}), ...(r.provider_message_id ? { providerMessageId: r.provider_message_id } : {}) };
}
function refresh(id: string) {
  const r = getRow_(id);
  if (r?.row_seq != null) patchRow<EmailCard>(r.chat_id, r.row_seq, () => card(r));
  return card(r);
}

export function createDraft(ctx: { chatId: string; agentId: string; runId: string | null }, input: Partial<EmailDraft>): EmailCard {
  const draft = cleanDraft(input);
  const id = newId('eml');
  db.prepare('INSERT INTO email_drafts(id,chat_id,agent_id,run_id,draft,payload_hash,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)').run(id, ctx.chatId, ctx.agentId, ctx.runId, JSON.stringify(draft), draftHash(draft), now(), now());
  const row = appendRow(ctx.chatId, 'card', card(getRow_(id)), { unread: true });
  db.prepare('UPDATE email_drafts SET row_seq=? WHERE id=?').run(row.seq, id);
  hub.emit({ type: 'changed', what: 'proactive' });
  return card(getRow_(id));
}

export function saveDraft(id: string, input: Partial<EmailDraft>, expectedVersion: number): { ok: true; card: EmailCard } | { ok: false; status: number; error: string } {
  const r = getRow_(id);
  if (!r) return { ok: false, status: 404, error: 'Draft not found.' };
  if (!OPEN.includes(r.status)) return { ok: false, status: 409, error: `This email is ${r.status} and can no longer be edited.` };
  if (r.version !== expectedVersion) return { ok: false, status: 409, error: 'This draft was changed somewhere else. Reload to see the latest version.' };
  const draft = cleanDraft(input);
  const hash = draftHash(draft);
  if (hash === r.payload_hash) return { ok: true, card: card(r) };
  // New content means any earlier approval no longer applies.
  db.prepare("UPDATE email_drafts SET draft=?, payload_hash=?, version=version+1, approved_hash=NULL, send_key=NULL, status='draft', error=NULL, updated_at=? WHERE id=?").run(JSON.stringify(draft), hash, now(), id);
  recordChange({ actor: OWNER, targetType: 'external', targetId: id, targetLabel: `Email draft: ${draft.subject || '(no subject)'}`, action: 'update', reason: 'Edited the draft', chatId: r.chat_id, before: r.draft, after: JSON.stringify(draft), restorable: false, restoreNote: 'Edit the draft again to change it back.' });
  return { ok: true, card: refresh(id) };
}

export function discardDraft(id: string, opts?: { skipFeedback?: boolean }) {
  const r = getRow_(id);
  if (!r || !OPEN.includes(r.status)) return null;
  db.prepare("UPDATE email_drafts SET status='discarded', approved_hash=NULL, updated_at=? WHERE id=?").run(now(), id);
  addChatNote(r.chat_id, r.agent_id, r.status === 'unknown' ? 'The owner closed the email draft whose sending could not be confirmed. It may have been sent.' : 'The owner discarded the email draft without sending it.');
  if (!opts?.skipFeedback) onEmailDraftDiscarded();
  hub.emit({ type: 'changed', what: 'proactive' });
  return refresh(id);
}

/** What exactly would be sent, and how. Shown before the owner confirms. */
export async function previewSend(id: string) {
  const r = getRow_(id);
  if (!r) return null;
  const draft = JSON.parse(r.draft) as EmailDraft;
  return { draft, payloadHash: r.payload_hash as string, version: r.version as number, route: await emailRoute(), problem: invalid(draft), status: r.status as string };
}

export async function sendDraft(id: string, approvedHash: string, actor: Actor = OWNER): Promise<{ ok: true; card: EmailCard; replayed: boolean } | { ok: false; status: number; error: string; card?: EmailCard }> {
  const r = getRow_(id);
  if (!r) return { ok: false, status: 404, error: 'Draft not found.' };
  if (approvedHash !== r.payload_hash) return { ok: false, status: 409, error: 'The draft changed after you reviewed it, so that approval no longer applies. Review the current text and send again.', card: card(r) };
  const sendKey = `${id}:${r.payload_hash}`;
  // A repeat of a send that already happened (double click, retried request) returns the first result.
  if (r.status === 'sent' && r.send_key === sendKey) return { ok: true, card: card(r), replayed: true };
  if (r.status === 'sending') return { ok: false, status: 409, error: 'This email is already being sent.', card: card(r) };
  if (r.status === 'unknown') return { ok: false, status: 409, error: 'An earlier attempt may have gone through. Check your Sent folder before trying again; if it is not there, edit the draft to send a fresh copy.', card: card(r) };
  if (!['draft', 'failed'].includes(r.status)) return { ok: false, status: 409, error: `This email is ${r.status}.`, card: card(r) };
  const draft = JSON.parse(r.draft) as EmailDraft;
  const problem = invalid(draft);
  if (problem) return { ok: false, status: 400, error: problem, card: card(r) };
  // Claim the send atomically: only one request can move draft → sending for this hash.
  const claimed = db.prepare("UPDATE email_drafts SET status='sending', approved_hash=?, send_key=?, error=NULL, updated_at=? WHERE id=? AND status IN ('draft','failed') AND payload_hash=?").run(approvedHash, sendKey, now(), id, approvedHash);
  if (claimed.changes !== 1) return { ok: false, status: 409, error: 'This email is already being sent.', card: card(getRow_(id)) };
  refresh(id);
  // An error thrown here came before anything was sent; one from the send itself is reported as ambiguous.
  const res = await sendEmail(draft, sendKey).catch((e: any): SendResult => ({ ok: false, error: String(e?.message ?? e).slice(0, 300), via: 'gmail' }));
  if (res.ok) {
    db.prepare("UPDATE email_drafts SET status='sent', provider_message_id=?, sent_at=?, updated_at=? WHERE id=?").run(res.messageId ?? null, now(), now(), id);
    recordChange({ actor, targetType: 'external', targetId: id, targetLabel: `Email to ${draft.to.join(', ')}: ${draft.subject || '(no subject)'}`, action: 'send', reason: `Sent by you from the draft card (${res.via})`, runId: r.run_id, chatId: r.chat_id, after: JSON.stringify(draft), restorable: false, restoreNote: 'A sent email cannot be unsent.' });
    addChatNote(r.chat_id, r.agent_id, `The owner reviewed and sent the email "${draft.subject}" to ${draft.to.join(', ')}.`);
    onEmailDraftSent(draft);
    hub.emit({ type: 'changed', what: 'proactive' });
    return { ok: true, card: refresh(id), replayed: false };
  }
  db.prepare('UPDATE email_drafts SET status=?, error=?, updated_at=? WHERE id=?').run(res.ambiguous ? 'unknown' : 'failed', res.error ?? 'Sending failed.', now(), id);
  return { ok: false, status: res.via === 'none' ? 424 : 502, error: res.error ?? 'Sending failed.', card: refresh(id) };
}

/** On startup: a send that was in flight when the server stopped has an unknown outcome. */
export function recoverDrafts() {
  for (const r of db.prepare("SELECT id FROM email_drafts WHERE status='sending'").all() as any[]) {
    db.prepare("UPDATE email_drafts SET status='unknown', error='Kanto Bot restarted while this was being sent, so it is not known whether it went.' WHERE id=?").run(r.id);
    refresh(r.id);
  }
}
