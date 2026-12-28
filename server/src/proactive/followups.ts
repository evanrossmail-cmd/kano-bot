import dns from 'node:dns/promises';
import net from 'node:net';
import { getAgentCore, mainAgent } from '../agents.js';
import { appendRow, ensureMainChat, patchRow } from '../chats.js';
import { config } from '../config.js';
import { db, now } from '../db.js';
import { createDraft } from '../drafts.js';
import { hub } from '../lib/hub.js';
import { newId, sha256 } from '../lib/ids.js';
import { isMacosCapabilityEnabled, macMailSearch } from '../macos-native.js';
import { addChatNote } from '../notes.js';
import { notify } from '../notifications.js';
import { isBlockedIp } from '../secret-http.js';
import {
  decideDelivery,
  getProactivePreferences,
  recordProactiveFeedback,
  recordProactiveSignal,
} from './attention.js';
import { extractEmailAddress, extractEntityTokens, type MailHeader } from './correlate.js';
import { selectSpecialistAgent } from './router.js';
import type { CardBody } from '../types.js';
import type {
  AttentionState,
  FollowupKind,
  FollowupRecord,
  FollowupStatus,
  ProactivePreferences,
} from './types.js';

type FollowupCard = Extract<CardBody, { card: 'followup' }>;

const VALID_KINDS: FollowupKind[] = ['mail_no_reply', 'url_change', 'time_check', 'custom_check'];
const MAX_URL_BYTES = 262_144; // 256 KB cap
const inFlightFollowups = new Set<string>();

function validateFollowupUrlSync(raw: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error('Invalid follow-up URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Follow-up URL must use http:// or https://.');
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error(`Refused private/local follow-up host "${host}".`);
  }
  if (net.isIP(host) && isBlockedIp(host)) {
    throw new Error(`Refused blocked IP follow-up target "${host}".`);
  }
  return parsed;
}

async function resolveSafeFollowupUrl(raw: string): Promise<URL | null> {
  let parsed: URL;
  try {
    parsed = validateFollowupUrlSync(raw);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    return isBlockedIp(host) ? null : parsed;
  }
  try {
    const records = await dns.lookup(host, { all: true });
    if (!records.length) return null;
    for (const r of records) {
      if (isBlockedIp(r.address)) return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function rowToFollowup(r: any): FollowupRecord {
  let target: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(r.target_json || '{}');
    if (parsed && typeof parsed === 'object') target = parsed;
  } catch { /* ignore */ }
  return {
    id: r.id,
    kind: r.kind as FollowupKind,
    title: r.title,
    conditionText: r.condition_text ?? '',
    actionText: r.action_text ?? '',
    target,
    checkAt: Number(r.check_at),
    expiresAt: Number(r.expires_at),
    status: r.status as FollowupStatus,
    outcomeText: r.outcome_text ?? null,
    agentId: r.agent_id ?? null,
    chatId: r.chat_id ?? null,
    rowSeq: r.row_seq == null ? null : Number(r.row_seq),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    resolvedAt: r.resolved_at == null ? null : Number(r.resolved_at),
  };
}

function toCard(rec: FollowupRecord): FollowupCard {
  return {
    type: 'card',
    card: 'followup',
    followupId: rec.id,
    kind: rec.kind,
    title: rec.title,
    conditionText: rec.conditionText,
    actionText: rec.actionText,
    checkAt: rec.checkAt,
    expiresAt: rec.expiresAt,
    status: rec.status,
    ...(rec.outcomeText ? { outcomeText: rec.outcomeText } : {}),
  };
}

function refreshCard(id: string): FollowupRecord | null {
  const rec = getFollowup(id);
  if (!rec) return null;
  if (rec.chatId && rec.rowSeq != null) {
    patchRow<FollowupCard>(rec.chatId, rec.rowSeq, () => toCard(rec));
  }
  hub.emit({ type: 'changed', what: 'proactive' });
  return rec;
}

export function getFollowup(id: string): FollowupRecord | null {
  const r = db.prepare('SELECT * FROM proactive_followups WHERE id=?').get(id) as any;
  return r ? rowToFollowup(r) : null;
}

export function listFollowups(opts: { status?: FollowupStatus | 'all'; limit?: number } = {}): FollowupRecord[] {
  const limit = Math.max(1, Math.min(100, opts.limit ?? 30));
  if (opts.status && opts.status !== 'all') {
    return (db.prepare('SELECT * FROM proactive_followups WHERE status=? ORDER BY check_at ASC LIMIT ?').all(opts.status, limit) as any[]).map(rowToFollowup);
  }
  return (db.prepare('SELECT * FROM proactive_followups ORDER BY CASE status WHEN \'watching\' THEN 0 ELSE 1 END, check_at ASC LIMIT ?').all(limit) as any[]).map(rowToFollowup);
}

export function createFollowup(input: {
  kind?: FollowupKind;
  title: string;
  conditionText: string;
  actionText: string;
  target?: Record<string, unknown>;
  checkInMinutes?: number;
  checkAt?: number;
  expiresInHours?: number;
  expiresAt?: number;
  agentId?: string | null;
  chatId?: string | null;
}): FollowupRecord {
  const ts = now();
  const kind: FollowupKind = input.kind && VALID_KINDS.includes(input.kind) ? input.kind : 'custom_check';
  const title = input.title.replace(/\s+/g, ' ').trim().slice(0, 160);
  if (!title) throw new Error('Follow-up title is required.');
  const conditionText = input.conditionText.trim().slice(0, 320);
  const actionText = input.actionText.trim().slice(0, 320);
  const target = { ...(input.target ?? {}) };
  if (kind === 'url_change') {
    const rawUrl = String(target.url || '').trim();
    if (!rawUrl) throw new Error('A public http(s) URL is required for url_change follow-ups.');
    target.url = validateFollowupUrlSync(rawUrl).toString();
  }

  const checkAt = input.checkAt ?? (ts + Math.max(5, Math.min(30 * 24 * 60, input.checkInMinutes ?? 48 * 60)) * 60_000);
  const defaultExpiry = Math.max(checkAt + 24 * 3600_000, ts + (input.expiresInHours ?? 72) * 3600_000);
  const expiresAt = input.expiresAt && input.expiresAt > checkAt ? input.expiresAt : defaultExpiry;

  const agent = (input.agentId ? getAgentCore(input.agentId) : null)
    ?? selectSpecialistAgent({ category: 'followup', text: `${title} ${conditionText} ${actionText}` }).agent
    ?? mainAgent();
  const chatId = input.chatId ?? (agent ? ensureMainChat(agent.id).id : null);

  const id = newId('fup');
  db.prepare(`
    INSERT INTO proactive_followups(
      id, kind, title, condition_text, action_text, target_json, check_at, expires_at,
      status, agent_id, chat_id, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,'watching',?,?,?,?)
  `).run(
    id,
    kind,
    title,
    conditionText,
    actionText,
    JSON.stringify(target),
    checkAt,
    expiresAt,
    agent?.id ?? null,
    chatId,
    ts,
    ts,
  );

  let rec = getFollowup(id)!;
  if (chatId) {
    const row = appendRow(chatId, 'card', toCard(rec), { unread: false });
    db.prepare('UPDATE proactive_followups SET row_seq=? WHERE id=?').run(row.seq, id);
    rec = getFollowup(id)!;
  }

  hub.emit({ type: 'changed', what: 'proactive' });
  if (kind === 'url_change') void rememberPage(id, String(target.url));
  return rec;
}

/** "Changed" means since the owner asked, so the page is read once at the start, not at the first check days later. */
async function rememberPage(id: string, url: string) {
  if (config.testMode) return;
  const hash = await fetchUrlTextHash(url);
  const rec = getFollowup(id);
  if (!hash || rec?.status !== 'watching' || rec.target.lastHash) return;
  db.prepare('UPDATE proactive_followups SET target_json=? WHERE id=?').run(JSON.stringify({ ...rec.target, lastHash: hash }), id);
}

export function cancelFollowup(id: string, note?: string, opts?: { skipFeedback?: boolean }): FollowupRecord | null {
  const rec = getFollowup(id);
  if (!rec || rec.status !== 'watching') return null;
  const ts = now();
  const outcome = note?.trim() || 'Cancelled by owner.';
  const res = db.prepare("UPDATE proactive_followups SET status='cancelled', outcome_text=?, updated_at=?, resolved_at=? WHERE id=? AND status='watching'").run(outcome, ts, ts, id);
  if (res.changes === 0) return getFollowup(id);
  if (rec.chatId && rec.agentId) {
    addChatNote(rec.chatId, rec.agentId, `The owner cancelled conditional follow-up "${rec.title}".`);
  }
  if (!opts?.skipFeedback) {
    recordProactiveFeedback('followup', 'dismissed');
  }
  return refreshCard(id);
}

export function snoozeFollowup(id: string, delayMs = 2 * 3600_000): FollowupRecord | null {
  const rec = getFollowup(id);
  if (!rec || rec.status !== 'watching') return null;
  const ts = now();
  const nextCheck = Math.max(ts + delayMs, rec.checkAt + delayMs);
  const nextExp = Math.max(rec.expiresAt, nextCheck + 24 * 3600_000);
  db.prepare('UPDATE proactive_followups SET check_at=?, expires_at=?, updated_at=? WHERE id=?').run(nextCheck, nextExp, ts, id);
  return refreshCard(id);
}

function replyMatchesFollowup(rec: FollowupRecord, mail: MailHeader[]): MailHeader | null {
  const targetEmail = String(rec.target.email || '').trim().toLowerCase();
  const targetSender = String(rec.target.sender || rec.target.counterparty || '').trim();
  const targetSubject = String(rec.target.subject || '').trim();
  const senderTokens = extractEntityTokens(`${targetEmail} ${targetSender}`);
  const subjTokens = extractEntityTokens(targetSubject || rec.title);

  for (const m of mail) {
    const mTime = m.date ? Date.parse(m.date) : NaN;
    if (Number.isFinite(mTime) && mTime + 60_000 < rec.createdAt) continue;

    const mEmail = extractEmailAddress(m.sender);
    if (targetEmail && mEmail && mEmail === targetEmail) return m;

    if (senderTokens.size > 0) {
      const mTokens = extractEntityTokens(m.sender);
      const hitSender = [...senderTokens].some((t) => mTokens.has(t));
      if (hitSender) {
        const mSubjTokens = extractEntityTokens(m.subject);
        if (!subjTokens.size || [...subjTokens].some((t) => mSubjTokens.has(t)) || /^re:/i.test(m.subject.trim())) {
          return m;
        }
      }
    }
  }
  return null;
}

async function readBoundedText(res: Response, maxBytes: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return (await res.text()).slice(0, maxBytes);
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        const remaining = maxBytes - total;
        chunks.push(value.byteLength > remaining ? value.subarray(0, remaining) : value);
        total += Math.min(value.byteLength, remaining);
        if (total >= maxBytes) {
          void reader.cancel().catch(() => {});
          break;
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(merged);
}

async function fetchUrlTextHash(url: string): Promise<string | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    let currentUrl = url;
    let res: Response | null = null;
    for (let hop = 0; hop < 4; hop++) {
      const safeUrl = await resolveSafeFollowupUrl(currentUrl);
      if (!safeUrl) return null;
      const attempt = await fetch(safeUrl.toString(), {
        signal: ctrl.signal,
        redirect: 'manual',
        headers: { 'user-agent': 'KantoBot-Followup/1.0' },
      });
      if (attempt.status >= 300 && attempt.status < 400) {
        const loc = attempt.headers.get('location');
        void attempt.body?.cancel().catch(() => {});
        if (!loc) return null;
        currentUrl = new URL(loc, safeUrl).toString();
        continue;
      }
      res = attempt;
      break;
    }
    if (!res || !res.ok) return null;
    const raw = await readBoundedText(res, MAX_URL_BYTES);
    const text = raw
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return sha256(text.slice(0, 12_000));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function evaluateSingleFollowup(
  rec: FollowupRecord,
  opts: {
    nowMs: number;
    recentMail: MailHeader[];
    skipNetwork?: boolean;
    forceRun?: boolean;
    attention?: AttentionState;
    prefs?: ProactivePreferences;
  },
): Promise<'triggered' | 'auto_resolved' | 'expired' | 'deferred'> {
  if (inFlightFollowups.has(rec.id)) return 'deferred';
  inFlightFollowups.add(rec.id);
  try {
    const ts = opts.nowMs;

    if (!opts.forceRun && ts > rec.expiresAt) {
      const res = db.prepare("UPDATE proactive_followups SET status='expired', outcome_text=?, updated_at=?, resolved_at=? WHERE id=? AND status='watching'").run(
        'Window expired without triggering.',
        ts,
        ts,
        rec.id,
      );
      if (res.changes === 0) return 'deferred';
      refreshCard(rec.id);
      return 'expired';
    }

    let mailPool = opts.recentMail;
    if (rec.kind === 'mail_no_reply' && !opts.skipNetwork && !config.testMode && isMacosCapabilityEnabled('mail')) {
      const query = String(rec.target.email || rec.target.sender || rec.target.subject || '').trim();
      if (query) {
        try {
          const live = await macMailSearch({ query, unreadOnly: false, limit: 10 });
          mailPool = [
            ...mailPool,
            ...live.map((m: any) => ({
              id: String(m.id || ''),
              subject: String(m.subject || ''),
              sender: String(m.sender || ''),
              date: String(m.date || ''),
              read: !!m.read,
            })),
          ];
        } catch { /* fallback to recentMail */ }
      }
    }

    if (rec.kind === 'mail_no_reply') {
      const reply = replyMatchesFollowup(rec, mailPool);
      if (reply) {
        const outcome = `Reply already arrived ("${reply.subject.slice(0, 80)}") — cancelled automatically.`;
        const res = db.prepare("UPDATE proactive_followups SET status='auto_resolved', outcome_text=?, updated_at=?, resolved_at=? WHERE id=? AND status='watching'").run(outcome, ts, ts, rec.id);
        if (res.changes === 0) return 'deferred';
        refreshCard(rec.id);
        return 'auto_resolved';
      }
    }

    if (rec.kind === 'url_change') {
      const url = String(rec.target.url || '').trim();
      if (!url || opts.skipNetwork || config.testMode) {
        const nextCheck = Math.min(rec.expiresAt, ts + 30 * 60_000);
        db.prepare("UPDATE proactive_followups SET check_at=?, updated_at=? WHERE id=? AND status='watching'").run(nextCheck, ts, rec.id);
        refreshCard(rec.id);
        return 'deferred';
      }
      const nextHash = await fetchUrlTextHash(url);
      if (!nextHash) {
        // Network/5xx/SSRF failure: defer cleanly instead of falsely triggering
        const nextCheck = Math.min(rec.expiresAt, ts + 30 * 60_000);
        db.prepare("UPDATE proactive_followups SET check_at=?, updated_at=? WHERE id=? AND status='watching'").run(nextCheck, ts, rec.id);
        refreshCard(rec.id);
        return 'deferred';
      }
      const prevHash = String(rec.target.lastHash || '');
      if (!prevHash) {
        const nextTarget = { ...rec.target, lastHash: nextHash };
        const nextCheck = Math.min(rec.expiresAt, ts + 6 * 3600_000);
        db.prepare("UPDATE proactive_followups SET target_json=?, check_at=?, updated_at=? WHERE id=? AND status='watching'").run(JSON.stringify(nextTarget), nextCheck, ts, rec.id);
        refreshCard(rec.id);
        return 'deferred';
      }
      if (nextHash === prevHash) {
        const nextCheck = Math.min(rec.expiresAt, ts + 6 * 3600_000);
        db.prepare("UPDATE proactive_followups SET check_at=?, updated_at=? WHERE id=? AND status='watching'").run(nextCheck, ts, rec.id);
        refreshCard(rec.id);
        return 'deferred';
      }
    }

    // Condition met -> check attention budget for automatic triggers before claiming
    const prefs = opts.prefs ?? getProactivePreferences();
    let delivery: 'notification' | 'chat' | 'silent' = 'notification';
    if (!opts.forceRun && opts.attention) {
      const decision = decideDelivery('followup', 'normal', opts.attention, prefs, ts, {
        novelty: 0.88,
        actionability: rec.kind === 'mail_no_reply' ? 0.92 : 0.78,
      });
      if (decision.delivery === 'silent') {
        if (prefs.mutedCategories.includes('followup')) {
          // Look again later, so that it neither repeats its check every few minutes nor holds back the others.
          db.prepare("UPDATE proactive_followups SET check_at=?, updated_at=? WHERE id=? AND status='watching'")
            .run(Math.min(rec.expiresAt, ts + 30 * 60_000), ts, rec.id);
          return 'deferred';
        }
        delivery = 'chat';
      } else {
        delivery = decision.delivery;
      }
    }

    // Atomically claim the watching row BEFORE performing side effects (drafts/notices/notifications)
    const initialOutcome = rec.actionText || `Condition triggered: ${rec.conditionText}`;
    const claim = db.prepare(
      "UPDATE proactive_followups SET status='triggered', outcome_text=?, updated_at=?, resolved_at=? WHERE id=? AND status='watching'",
    ).run(initialOutcome, ts, ts, rec.id);
    if (claim.changes === 0) return 'deferred';

    const agent = (rec.agentId ? getAgentCore(rec.agentId) : null)
      ?? selectSpecialistAgent({ category: 'followup', text: `${rec.title} ${rec.conditionText} ${rec.actionText}` }).agent
      ?? mainAgent();
    const chatId = rec.chatId ?? (agent ? ensureMainChat(agent.id).id : null);

    let outcome = initialOutcome;
    let draftId: string | null = null;

    // Draft-ahead: for mail_no_reply with a known email address, pre-draft the polite follow-up automatically!
    if (rec.kind === 'mail_no_reply' && chatId && agent) {
      const toEmail = String(rec.target.email || '').trim();
      if (toEmail && toEmail.includes('@')) {
        const subjectRaw = String(rec.target.subject || rec.title);
        const subject = /^re:/i.test(subjectRaw) ? subjectRaw : `Re: ${subjectRaw}`;
        const body = String(rec.target.draftBody || '').trim()
          || `Hi,\n\nJust following up on "${subjectRaw}" when you have a moment.\n\nBest,`;
        const draftCard = createDraft({ chatId, agentId: agent.id, runId: null }, {
          to: [toEmail],
          cc: [],
          subject,
          body,
        });
        draftId = draftCard.draftId;
        outcome = `No reply received — drafted follow-up email to ${toEmail} for your review.`;
        db.prepare('UPDATE proactive_followups SET outcome_text=?, updated_at=? WHERE id=?').run(outcome, ts, rec.id);
      }
    }

    refreshCard(rec.id);

    let notifId: string | null = null;
    let noticeRowSeq: number | null = rec.rowSeq;
    if (chatId && agent) {
      if (!draftId) {
        const noticeRow = appendRow(chatId, 'notice', { type: 'notice', text: `Follow-up triggered: ${rec.title} — ${outcome}`, tone: 'info' }, { unread: true });
        noticeRowSeq = noticeRow.seq;
      }
      if (delivery === 'notification') {
        const n = notify({
          kind: 'agent',
          title: `Follow-up ready: ${rec.title}`,
          text: outcome.slice(0, 260),
          priority: 'normal',
          agentId: agent.id,
          chatId,
          category: draftId ? 'kano.draft' : 'kano.loop',
          metadata: {
            followupId: rec.id,
            ...(draftId ? { draftId } : {}),
            proactiveCategory: 'followup',
          },
        });
        notifId = n.id;
      }
      recordProactiveSignal({
        category: 'followup',
        dedupeKey: `followup:${rec.id}`,
        title: rec.title,
        summary: outcome.slice(0, 260),
        chatId,
        rowSeq: noticeRowSeq,
        notificationId: notifId,
        deliveredVia: delivery === 'notification' ? 'notification' : 'chat',
        metadata: { followupId: rec.id, ...(draftId ? { draftId } : {}) },
      });
    }

    return 'triggered';
  } finally {
    inFlightFollowups.delete(rec.id);
  }
}

export async function evaluateDueFollowups(opts: {
  nowMs?: number;
  recentMail?: MailHeader[];
  skipNetwork?: boolean;
  attention?: AttentionState;
  prefs?: ProactivePreferences;
} = {}): Promise<{ triggered: number; resolved: number; expired: number }> {
  const ts = opts.nowMs ?? now();
  const due = (db.prepare("SELECT * FROM proactive_followups WHERE status='watching' AND (check_at <= ? OR expires_at < ?) ORDER BY check_at ASC LIMIT 12").all(ts, ts) as any[]).map(rowToFollowup);
  let triggered = 0;
  let resolved = 0;
  let expired = 0;

  for (const rec of due) {
    const res = await evaluateSingleFollowup(rec, {
      nowMs: ts,
      recentMail: opts.recentMail ?? [],
      skipNetwork: opts.skipNetwork,
      attention: opts.attention,
      prefs: opts.prefs,
    });
    if (res === 'triggered') triggered++;
    else if (res === 'auto_resolved') resolved++;
    else if (res === 'expired') expired++;
  }
  return { triggered, resolved, expired };
}

export async function runFollowupNow(id: string, recentMail: MailHeader[] = []): Promise<FollowupRecord | null> {
  const rec = getFollowup(id);
  if (!rec || rec.status !== 'watching') return null;
  await evaluateSingleFollowup(rec, { nowMs: now(), recentMail, forceRun: true });
  return getFollowup(id);
}
