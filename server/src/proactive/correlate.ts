import { db, now } from '../db.js';
import { sha256 } from '../lib/ids.js';
import { resolveOpenLoop } from './open-loops.js';
import type { CachedCalendarEvent, CrossSourceCorrelation, OpenLoop } from './types.js';

const GENERIC_TOKENS = new Set([
  'meeting', 'call', 'sync', 'catch', 'chat', 'weekly', 'daily', 'monthly', 'review', 'with',
  'from', 'about', 'update', 'urgent', 'asap', 'follow', 'check', 'quick', 'hello', 'thanks',
  'thank', 'please', 'today', 'tomorrow', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday',
  'saturday', 'sunday', 'gmail', 'icloud', 'outlook', 'hotmail', 'yahoo', 'proton', 'protonmail',
  'mailto', 'inbox', 'noreply', 'notification', 'notifications', 'team', 'info', 'support',
  'admin', 'sales', 'billing', 'calendar', 'zoom', 'google', 'meet', 'teams', 'slack',
  // TLDs & URL schemes
  'com', 'org', 'net', 'edu', 'gov', 'mil', 'int', 'biz', 'app', 'dev', 'http', 'https', 'www',
  // Common English stopwords (3+ chars)
  'the', 'and', 'for', 'you', 'your', 'this', 'that', 'these', 'those', 'our', 'are', 'was',
  'were', 'have', 'has', 'had', 'not', 'but', 'can', 'will', 'just', 'all', 'any', 'out', 'into',
  'over', 'also', 'when', 'where', 'what', 'who', 'why', 'how', 'more', 'some', 'very', 'here',
  'there', 'after', 'before', 'then', 'than', 'they', 'their', 'them', 'she', 'her', 'his', 'him',
  'its', 'been', 'being', 'does', 'did', 'done', 'get', 'got', 'new', 'now', 'one', 'two', 'see',
  'let', 'may', 'might', 'could', 'would', 'should', 'still', 'need', 'needs', 'sent', 'send',
  'replied', 'reply', 'email', 'mail', 'message', 'note', 'notes', 'waiting', 'ready',
]);

export interface MailHeader {
  id: string;
  subject: string;
  sender: string;
  date: string;
  read: boolean;
}

export function extractEmailAddress(sender: string): string | null {
  const m = sender.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
  return m ? m[1].toLowerCase() : null;
}

export function extractSenderName(sender: string): string {
  const cleaned = sender
    .replace(/<[^>]+>/g, '')
    .replace(/["']/g, '')
    .trim();
  if (cleaned && !cleaned.includes('@')) return cleaned;
  const email = extractEmailAddress(sender);
  if (email) {
    const local = email.split('@')[0].replace(/[._-]+/g, ' ').trim();
    return local.replace(/\b\w/g, (c) => c.toUpperCase());
  }
  return sender.trim().slice(0, 60);
}

/** Extract meaningful person/org/project entity tokens from free text or email headers. */
export function extractEntityTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  const email = extractEmailAddress(text);
  if (email) {
    const [local, domain] = email.split('@');
    for (const part of local.split(/[._+-]+/)) {
      const p = part.toLowerCase().trim();
      if (p.length >= 3 && !GENERIC_TOKENS.has(p)) tokens.add(p);
    }
    const org = (domain || '').split('.')[0]?.toLowerCase() || '';
    if (org.length >= 3 && !GENERIC_TOKENS.has(org)) tokens.add(org);
  }
  const cleaned = text
    .replace(/<[^>]+>/g, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, ' ')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ');
  for (const w of cleaned.split(/\s+/)) {
    if (w.length >= 3 && !GENERIC_TOKENS.has(w) && !/^\d+$/.test(w)) {
      tokens.add(w);
    }
  }
  return tokens;
}

function sharedTokens(a: Set<string>, b: Set<string>): string[] {
  const hits: string[] = [];
  for (const t of a) {
    if (b.has(t)) hits.push(t);
  }
  return hits;
}

function knownBrainEntities(): Map<string, { name: string; kind: string }> {
  const map = new Map<string, { name: string; kind: string }>();
  try {
    const rows = db.prepare('SELECT name, kind FROM brain_entities LIMIT 150').all() as Array<{ name: string; kind: string }>;
    for (const r of rows) {
      const key = String(r.name || '').trim().toLowerCase();
      if (key.length >= 3 && !GENERIC_TOKENS.has(key)) {
        map.set(key, { name: r.name, kind: r.kind });
      }
    }
  } catch { /* brain_entities table optional */ }
  return map;
}

/**
 * Cross-Source Entity Correlation:
 * Connects upcoming Calendar meetings, recent Mail threads, active Open Loops, and Second Brain entities
 * in <3ms locally with zero network/LLM calls.
 */
export function correlateSignals(input: {
  events: CachedCalendarEvent[];
  mail: MailHeader[];
  loops: OpenLoop[];
  nowMs?: number;
}): CrossSourceCorrelation[] {
  const ts = input.nowMs ?? now();
  const correlations: CrossSourceCorrelation[] = [];
  const seen = new Set<string>();
  const brainEntities = knownBrainEntities();

  const soonEvents = input.events.filter((e) => !e.allDay && e.endMs >= ts && e.startMs <= ts + 24 * 3600_000);
  const unreadMail = input.mail.filter((m) => !m.read);
  const activeLoops = input.loops.filter((l) => l.status === 'open');

  // 1. Meeting ↔ Unread Mail correlation
  for (const ev of soonEvents) {
    const evTokens = extractEntityTokens(`${ev.title} ${ev.location}`);
    if (!evTokens.size) continue;
    const minsUntil = Math.max(0, Math.round((ev.startMs - ts) / 60_000));
    const whenLabel = minsUntil <= 120 ? `in ${Math.max(1, minsUntil)}m` : new Date(ev.startMs).toDateString() === new Date(ts).toDateString() ? 'today' : 'tomorrow';

    for (const m of unreadMail) {
      const mailTokens = extractEntityTokens(`${m.subject} ${m.sender}`);
      const hits = sharedTokens(evTokens, mailTokens);
      if (!hits.length) continue;

      const entity = hits.find((h) => brainEntities.has(h)) ?? hits[0];
      const entityLabel = brainEntities.get(entity)?.name ?? (entity[0].toUpperCase() + entity.slice(1));
      const key = `mm:${ev.eventKey}:${m.id}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const senderLabel = extractSenderName(m.sender);
      const score = Math.min(1.0, 0.55 + hits.length * 0.14 + (minsUntil <= 90 ? 0.2 : 0));
      correlations.push({
        id: `cor_${sha256(key).slice(0, 12)}`,
        kind: 'meeting_mail',
        entity: entityLabel,
        headline: `Unread email from ${senderLabel} ("${m.subject.slice(0, 64)}") connects to "${ev.title}" (${whenLabel})`,
        detail: `Matched on ${hits.slice(0, 3).join(', ')}`,
        score: Math.round(score * 100) / 100,
        eventKey: ev.eventKey,
        mailId: m.id,
      });
    }

    // 2. Meeting ↔ Open Loop correlation
    for (const loop of activeLoops) {
      const loopTokens = extractEntityTokens(`${loop.title} ${loop.counterparty} ${loop.detail}`);
      const hits = sharedTokens(evTokens, loopTokens);
      if (!hits.length) continue;

      const key = `ml:${ev.eventKey}:${loop.id}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const entity = loop.counterparty || hits[0];
      const score = Math.min(1.0, 0.5 + hits.length * 0.15 + (loop.dueAt && loop.dueAt <= ts ? 0.2 : 0));
      correlations.push({
        id: `cor_${sha256(key).slice(0, 12)}`,
        kind: 'meeting_loop',
        entity,
        headline: `Open ${loop.kind.replace('_', ' ')} "${loop.title.slice(0, 64)}" overlaps with "${ev.title}" (${whenLabel})`,
        detail: `Matched on ${hits.slice(0, 3).join(', ')}`,
        score: Math.round(score * 100) / 100,
        eventKey: ev.eventKey,
        loopId: loop.id,
      });
    }
  }

  // 3. Unread Mail ↔ Open Loop correlation (e.g., someone you're waiting on emailed!)
  for (const m of unreadMail) {
    const mailTokens = extractEntityTokens(`${m.subject} ${m.sender}`);
    const senderLabel = extractSenderName(m.sender);
    for (const loop of activeLoops) {
      const loopTokens = extractEntityTokens(`${loop.title} ${loop.counterparty}`);
      const hits = sharedTokens(mailTokens, loopTokens);
      if (hits.length < 1) continue;
      // Require counterparty match or >=2 content token overlaps to avoid noisy matches
      const counterpartyTokens = loop.counterparty ? extractEntityTokens(loop.counterparty) : new Set<string>();
      const counterpartyMatch = counterpartyTokens.size > 0 && sharedTokens(mailTokens, counterpartyTokens).length > 0;
      if (!counterpartyMatch && hits.length < 2) continue;

      const key = `mail_loop:${m.id}:${loop.id}`;
      if (seen.has(key)) continue;
      seen.add(key);

      correlations.push({
        id: `cor_${sha256(key).slice(0, 12)}`,
        kind: 'mail_loop',
        entity: loop.counterparty || senderLabel,
        headline: `${senderLabel} emailed ("${m.subject.slice(0, 60)}") — relates to your ${loop.kind.replace('_', ' ')}: "${loop.title.slice(0, 60)}"`,
        detail: `Matched on ${hits.slice(0, 3).join(', ')}`,
        score: counterpartyMatch ? 0.85 : 0.65,
        mailId: m.id,
        loopId: loop.id,
      });
    }
  }

  correlations.sort((a, b) => b.score - a.score);
  return correlations.slice(0, 12);
}

/**
 * Auto-resolve active `waiting_on` open loops when a recent email arrives from that counterparty
 * matching the loop topic (and received after the loop was created).
 */
export function autoResolveLoopsFromMail(mail: MailHeader[], loops: OpenLoop[]): OpenLoop[] {
  const resolved: OpenLoop[] = [];
  const waitingLoops = loops.filter((l) => l.status === 'open' && l.kind === 'waiting_on' && l.counterparty.trim().length >= 2);
  if (!waitingLoops.length || !mail.length) return resolved;

  for (const loop of waitingLoops) {
    const cpTokens = extractEntityTokens(loop.counterparty);
    const topicTokens = extractEntityTokens(loop.title);
    if (!cpTokens.size) continue;

    for (const m of mail) {
      const receivedMs = m.date ? Date.parse(m.date) : NaN;
      if (Number.isFinite(receivedMs) && receivedMs + 60_000 < loop.createdAt) continue;

      const senderTokens = extractEntityTokens(m.sender);
      const subjectTokens = extractEntityTokens(m.subject);
      const cpHit = sharedTokens(cpTokens, senderTokens).length > 0;
      const topicHit = sharedTokens(topicTokens, subjectTokens).length > 0 || /^re:/i.test(m.subject.trim());
      if (cpHit && topicHit) {
        const updated = resolveOpenLoop(loop.id, 'done', {
          note: `Auto-resolved: email received from ${extractSenderName(m.sender)} ("${m.subject.slice(0, 80)}").`,
        });
        if (updated) resolved.push(updated);
        break;
      }
    }
  }
  return resolved;
}
