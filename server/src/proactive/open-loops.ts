import { db, now } from '../db.js';
import { getHindsightSettings } from '../hindsight/service.js';
import { hub } from '../lib/hub.js';
import { newId, sha256 } from '../lib/ids.js';
import { getChatMemoryMeta, isChatPrivate } from '../memory/policies.js';
import { scrubForMemory } from '../memory/scrub.js';
import type { OpenLoop, OpenLoopKind, OpenLoopSource, OpenLoopStatus } from './types.js';

const OPEN_LOOP_KINDS: OpenLoopKind[] = ['commitment', 'waiting_on', 'follow_up', 'deadline', 'question'];
const OPEN_LOOP_STATUSES: OpenLoopStatus[] = ['open', 'snoozed', 'done', 'dismissed'];

function rowToLoop(r: any): OpenLoop {
  return {
    id: r.id,
    kind: r.kind as OpenLoopKind,
    title: r.title,
    detail: r.detail ?? '',
    counterparty: r.counterparty ?? '',
    sourceKind: r.source_kind as OpenLoopSource,
    sourceRef: r.source_ref ?? '',
    agentId: r.agent_id ?? null,
    chatId: r.chat_id ?? null,
    projectId: r.project_id ?? null,
    dueAt: r.due_at == null ? null : Number(r.due_at),
    status: r.status as OpenLoopStatus,
    snoozedUntil: r.snoozed_until == null ? null : Number(r.snoozed_until),
    nudgeCount: Number(r.nudge_count ?? 0),
    lastNudgedAt: r.last_nudged_at == null ? null : Number(r.last_nudged_at),
    dedupeKey: r.dedupe_key ?? null,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function normalizeLoopKey(kind: string, title: string, counterparty: string): string {
  const norm = `${kind}|${title}|${counterparty}`
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return sha256(norm).slice(0, 24);
}

/** Wake up any snoozed loops whose snooze window has passed. */
export function unsnoozeExpiredLoops(ts = now()): number {
  const res = db
    .prepare("UPDATE open_loops SET status='open', snoozed_until=NULL, updated_at=? WHERE status='snoozed' AND snoozed_until IS NOT NULL AND snoozed_until <= ?")
    .run(ts, ts);
  return res.changes;
}

export function getOpenLoop(id: string): OpenLoop | null {
  const r = db.prepare('SELECT * FROM open_loops WHERE id=?').get(id) as any;
  return r ? rowToLoop(r) : null;
}

export function listOpenLoops(opts: {
  status?: OpenLoopStatus | 'active' | 'all';
  kind?: OpenLoopKind;
  agentId?: string;
  limit?: number;
} = {}): OpenLoop[] {
  unsnoozeExpiredLoops();
  const limit = Math.max(1, Math.min(200, opts.limit ?? 50));
  const where: string[] = [];
  const params: unknown[] = [];

  const status = opts.status ?? 'active';
  if (status === 'active') {
    where.push("status IN ('open','snoozed')");
  } else if (status !== 'all' && OPEN_LOOP_STATUSES.includes(status)) {
    where.push('status = ?');
    params.push(status);
  }
  if (opts.kind && OPEN_LOOP_KINDS.includes(opts.kind)) {
    where.push('kind = ?');
    params.push(opts.kind);
  }
  if (opts.agentId) {
    where.push('(agent_id = ? OR agent_id IS NULL)');
    params.push(opts.agentId);
  }
  const sql = `
    SELECT * FROM open_loops
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY
      CASE status WHEN 'open' THEN 0 WHEN 'snoozed' THEN 1 ELSE 2 END,
      CASE WHEN due_at IS NULL THEN 1 ELSE 0 END,
      due_at ASC,
      updated_at DESC
    LIMIT ?
  `;
  params.push(limit);
  return (db.prepare(sql).all(...params) as any[]).map(rowToLoop);
}

export function upsertOpenLoop(input: {
  id?: string;
  kind?: OpenLoopKind;
  title: string;
  detail?: string;
  counterparty?: string;
  sourceKind?: OpenLoopSource;
  sourceRef?: string;
  agentId?: string | null;
  chatId?: string | null;
  projectId?: string | null;
  dueAt?: number | null;
  dedupeKey?: string;
}): OpenLoop {
  const ts = now();
  const kind: OpenLoopKind = input.kind && OPEN_LOOP_KINDS.includes(input.kind) ? input.kind : 'commitment';
  const title = input.title.replace(/\s+/g, ' ').trim().slice(0, 180);
  if (!title) throw new Error('Open loop title is required.');
  const detail = (input.detail ?? '').trim().slice(0, 600);
  const counterparty = (input.counterparty ?? '').trim().slice(0, 100);
  const sourceKind: OpenLoopSource = input.sourceKind ?? 'chat';
  const sourceRef = (input.sourceRef ?? '').slice(0, 200);
  const dedupeKey = input.dedupeKey ?? normalizeLoopKey(kind, title, counterparty);

  if (input.id) {
    const existing = getOpenLoop(input.id);
    if (existing) {
      db.prepare(`
        UPDATE open_loops
        SET kind=?, title=?, detail=?, counterparty=?, due_at=?, updated_at=?
        WHERE id=?
      `).run(
        kind,
        title,
        detail || existing.detail,
        counterparty || existing.counterparty,
        input.dueAt !== undefined ? input.dueAt : existing.dueAt,
        ts,
        existing.id,
      );
      hub.emit({ type: 'changed', what: 'proactive' });
      return getOpenLoop(existing.id)!;
    }
  }

  const byKey = db.prepare('SELECT * FROM open_loops WHERE dedupe_key=?').get(dedupeKey) as any;
  if (byKey) {
    // If already open/snoozed, refresh detail/dueAt; if previously dismissed/done, only reopen if explicitly manual or new due date in future
    const newDeadline = input.dueAt != null && input.dueAt > ts && (byKey.due_at == null || input.dueAt > Number(byKey.due_at));
    const shouldKeepClosed = (byKey.status === 'done' || byKey.status === 'dismissed') && sourceKind !== 'manual' && !newDeadline;
    if (shouldKeepClosed) return rowToLoop(byKey);
    db.prepare(`
      UPDATE open_loops
      SET title=?, detail=CASE WHEN ? <> '' THEN ? ELSE detail END,
          counterparty=CASE WHEN ? <> '' THEN ? ELSE counterparty END,
          due_at=COALESCE(?, due_at),
          status=CASE WHEN status IN ('done','dismissed') THEN 'open' ELSE status END,
          updated_at=?
      WHERE id=?
    `).run(title, detail, detail, counterparty, counterparty, input.dueAt ?? null, ts, byKey.id);
    hub.emit({ type: 'changed', what: 'proactive' });
    return getOpenLoop(byKey.id)!;
  }

  const id = newId('loop');
  db.prepare(`
    INSERT INTO open_loops(
      id, kind, title, detail, counterparty, source_kind, source_ref,
      agent_id, chat_id, project_id, due_at, status, dedupe_key, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,'open',?,?,?)
  `).run(
    id,
    kind,
    title,
    detail,
    counterparty,
    sourceKind,
    sourceRef,
    input.agentId ?? null,
    input.chatId ?? null,
    input.projectId ?? null,
    input.dueAt ?? null,
    dedupeKey,
    ts,
    ts,
  );
  hub.emit({ type: 'changed', what: 'proactive' });
  return getOpenLoop(id)!;
}

export function resolveOpenLoop(
  id: string,
  status: 'done' | 'dismissed' | 'snoozed' | 'open',
  opts: { snoozedUntil?: number | null; note?: string } = {},
): OpenLoop | null {
  const existing = getOpenLoop(id);
  if (!existing) return null;
  const ts = now();
  const snoozedUntil = status === 'snoozed' ? (opts.snoozedUntil ?? ts + 24 * 3600_000) : null;
  const detail = opts.note ? `${existing.detail ? `${existing.detail}\n` : ''}${opts.note}`.slice(0, 600) : existing.detail;
  db.prepare('UPDATE open_loops SET status=?, snoozed_until=?, detail=?, updated_at=? WHERE id=?')
    .run(status, snoozedUntil, detail, ts, id);
  hub.emit({ type: 'changed', what: 'proactive' });
  return getOpenLoop(id);
}

const REMINDER_DONE = 'Completed in Reminders.';

/**
 * Keep the loops that came from Apple Reminders in step with it: what is due soon is tracked, a moved deadline moves,
 * and what is ticked off there is done here. `whole` says that every open reminder is in the list, so a missing one is finished.
 */
export function syncReminderLoops(
  reminders: Array<{ list?: string; title: string; completed?: boolean; due?: string | null; notes?: string }>,
  opts: { whole: boolean; nowMs?: number; horizonMs?: number },
): number {
  const ts = opts.nowMs ?? now();
  const horizon = ts + (opts.horizonMs ?? 48 * 3600_000);
  const present = new Set<string>();
  let synced = 0;
  for (const r of reminders) {
    const title = r.title?.trim();
    if (r.completed || !title) continue;
    const dedupeKey = `rem:${(r.list || '').toLowerCase()}:${title.toLowerCase().slice(0, 80)}`;
    const parsed = r.due ? Date.parse(r.due) : NaN;
    const dueAt = Number.isFinite(parsed) ? parsed : null;
    const again = present.has(dedupeKey); // two reminders with one name share a loop, which follows the first
    present.add(dedupeKey);
    const known = db.prepare("SELECT * FROM open_loops WHERE dedupe_key=? AND source_kind='reminder'").get(dedupeKey) as any;
    if (dueAt == null || dueAt > horizon) {
      if (known && !again && ['open', 'snoozed'].includes(known.status) && known.due_at !== dueAt) {
        db.prepare('UPDATE open_loops SET due_at=?, updated_at=? WHERE id=?').run(dueAt, ts, known.id);
      }
      continue;
    }
    // Ticked off by mistake and then put back.
    if (known?.status === 'done' && String(known.detail).endsWith(REMINDER_DONE)) resolveOpenLoop(known.id, 'open');
    upsertOpenLoop({
      kind: 'deadline',
      title,
      detail: r.notes ? `[Reminders/${r.list || 'Default'}] ${r.notes}` : `[Reminders/${r.list || 'Default'}]`,
      sourceKind: 'reminder',
      sourceRef: `${r.list || ''}:${title}`,
      dueAt,
      dedupeKey,
    });
    synced++;
  }
  if (opts.whole) {
    for (const l of db.prepare("SELECT id, dedupe_key FROM open_loops WHERE source_kind='reminder' AND status IN ('open','snoozed')").all() as any[]) {
      if (!present.has(l.dedupe_key)) resolveOpenLoop(l.id, 'done', { note: REMINDER_DONE });
    }
  }
  return synced;
}

export function markLoopNudged(id: string, ts = now()) {
  db.prepare('UPDATE open_loops SET nudge_count = nudge_count + 1, last_nudged_at = ?, updated_at = ? WHERE id = ?')
    .run(ts, ts, id);
}

export function dueOpenLoops(horizonMs = 24 * 3600_000, ts = now()): { overdue: OpenLoop[]; dueSoon: OpenLoop[]; stale: OpenLoop[] } {
  unsnoozeExpiredLoops(ts);
  const open = listOpenLoops({ status: 'open', limit: 100 });
  const overdue: OpenLoop[] = [];
  const dueSoon: OpenLoop[] = [];
  const stale: OpenLoop[] = [];
  const staleCutoff = ts - 4 * 24 * 3600_000; // waiting_on / follow_up untouched for 4+ days

  for (const loop of open) {
    if (loop.dueAt != null) {
      if (loop.dueAt <= ts) overdue.push(loop);
      else if (loop.dueAt <= ts + horizonMs) dueSoon.push(loop);
    } else if ((loop.kind === 'waiting_on' || loop.kind === 'follow_up') && loop.createdAt <= staleCutoff) {
      stale.push(loop);
    }
  }
  return { overdue, dueSoon, stale };
}

// ---------- Deterministic temporal parser (zero LLM, zero deps) ----------

const WEEKDAYS: Record<string, number> = {
  sunday: 0, sun: 0,
  monday: 1, mon: 1,
  tuesday: 2, tue: 2, tues: 2,
  wednesday: 3, wed: 3,
  thursday: 4, thu: 4, thur: 4, thurs: 4,
  friday: 5, fri: 5,
  saturday: 6, sat: 6,
};

/** Best-effort natural deadline parser for phrases like "by Friday", "tomorrow at 3pm", "in 2 days", "2026-12-15". */
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = '(?<month>jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const MONTH_DAY = new RegExp(`\\b${MONTH}\\.?\\s+(?<day>[0-3]?\\d)(?:st|nd|rd|th)?\\b(?:,?\\s+(?<year>20\\d{2})\\b)?`);
const DAY_MONTH = new RegExp(`\\b(?<day>[0-3]?\\d)(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}\\b(?:,?\\s+(?<year>20\\d{2})\\b)?`);

/** A due time given by an agent: an exact timestamp, or a phrase. Never left to Date.parse alone, which reads "by May 5" as 2001. */
export function parseDue(text: string, refMs = now()): number | null {
  const exact = /^\d{4}-\d{2}-\d{2}[T ]\d{1,2}:\d{2}/.test(text.trim()) ? Date.parse(text.trim()) : NaN;
  return Number.isFinite(exact) ? exact : parseDueHint(text, refMs);
}

export function parseDueHint(text: string, refMs = now()): number | null {
  const ref = new Date(refMs);
  const lower = text.toLowerCase();

  // Relative "in N hours/days/weeks"
  const rel = lower.match(/\bin\s+(\d{1,2})\s+(hour|hours|hr|hrs|day|days|week|weeks)\b/);
  if (rel) {
    const n = Number(rel[1]);
    const unit = rel[2];
    if (n > 0 && n <= 60) {
      const mult = unit.startsWith('h') ? 3600_000 : unit.startsWith('w') ? 7 * 24 * 3600_000 : 24 * 3600_000;
      return refMs + n * mult;
    }
  }

  // Optional time of day ("at 3pm", "3pm", "by 14:30", "by 5 pm")
  let hour = 17;
  let minute = 0;
  let hasExplicitTime = false;
  const tm = lower.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/) ?? lower.match(/\b(?:at|by)\s+(\d{1,2}):(\d{2})\b/);
  if (tm) {
    let h = Number(tm[1]);
    const m = Number(tm[2] ?? 0);
    const ap = tm[3];
    if (ap === 'pm' && h < 12) h += 12;
    if (ap === 'am' && h === 12) h = 0;
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      hour = h;
      minute = m;
      hasExplicitTime = true;
    }
  }

  // A date: "2026-05-05", "May 5", "5 May 2027". Without a year it is the next one.
  const iso = lower.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  const named = lower.match(MONTH_DAY) ?? lower.match(DAY_MONTH);
  if (iso || named) {
    const g = named?.groups;
    const [y, m, day] = iso ? [Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])] : [g?.year ? Number(g.year) : ref.getFullYear(), MONTHS.indexOf(g!.month.slice(0, 3)), Number(g!.day)];
    const d = new Date(y, m, day, hour, minute, 0, 0);
    if (d.getMonth() === m && d.getDate() === day) {
      if (!iso && !g?.year && d.getTime() < refMs - 24 * 3600_000) d.setFullYear(y + 1);
      return d.getTime();
    }
  }

  if (/\b(?:tonight|eod|end of day|today)\b/.test(lower)) {
    const d = new Date(ref);
    d.setHours(hasExplicitTime ? hour : (/\btonight\b/.test(lower) ? 20 : 17), minute, 0, 0);
    return d.getTime() < refMs ? refMs + 2 * 3600_000 : d.getTime();
  }

  if (/\btomorrow\b/.test(lower)) {
    const d = new Date(ref);
    d.setDate(d.getDate() + 1);
    d.setHours(hasExplicitTime ? hour : 10, minute, 0, 0);
    return d.getTime();
  }

  if (/\b(?:eow|end of (?:the )?week|this week)\b/.test(lower)) {
    const d = new Date(ref);
    d.setDate(d.getDate() + ((5 - d.getDay() + 7) % 7));
    d.setHours(17, 0, 0, 0);
    if (d.getTime() <= refMs) d.setDate(d.getDate() + 7);
    return d.getTime();
  }

  const dayMatch = lower.match(/\b(?:by|on|before|next|this)\s+(monday|mon|tuesday|tues|tue|wednesday|wed|thursday|thurs|thur|thu|friday|fri|saturday|sat|sunday|sun)\b/);
  if (dayMatch) {
    const target = WEEKDAYS[dayMatch[1]];
    if (target !== undefined) {
      const d = new Date(ref);
      let diff = (target - d.getDay() + 7) % 7;
      if (diff === 0) diff = 7;
      d.setDate(d.getDate() + diff);
      d.setHours(hasExplicitTime ? hour : 17, minute, 0, 0);
      return d.getTime();
    }
  }

  if (hasExplicitTime) {
    const d = new Date(ref);
    d.setHours(hour, minute, 0, 0);
    if (d.getTime() <= refMs) d.setDate(d.getDate() + 1);
    return d.getTime();
  }

  return null;
}

// ---------- Fast Zero-LLM Commitment & Completion Extractor ----------

const COMMITMENT_PATTERNS: Array<{ kind: OpenLoopKind; re: RegExp }> = [
  { kind: 'waiting_on', re: /\b(?:i'?m |we'?re |still )?(?:waiting on|awaiting|waiting for|expecting)\s+([^.!?\n]{4,120})/gi },
  { kind: 'follow_up', re: /\b(?:need to|have to|gotta|must|should|remember to|don'?t let me forget to|remind me to)\s+(?:follow up|check in|chase|ping|email|reply to|message|call|send|review|submit|pay|book|finish|ship)\s+([^.!?\n]{3,120})/gi },
  { kind: 'commitment', re: /\b(?:i'?ll|i will|i promised to|i need to|remind me to|don'?t let me forget to)\s+([^.!?\n]{6,120})/gi },
  { kind: 'deadline', re: /\b(?:deadline|due)\s+(?:for|on|by|is)\s+([^.!?\n]{4,120})/gi },
];

const COMPLETION_PATTERNS = [
  /\b(?:i )?(?:just )?(?:sent|replied to|emailed|finished|completed|done with|wrapped up|submitted|paid|booked|resolved|closed|handled)\s+([^.!?\n]{3,100})/gi,
  /\b([A-Z][a-z]{1,20})\s+(?:replied|got back to me|sent (?:it|the|over)|confirmed|approved)\b/g,
];

const TRIVIAL_PHRASES = /\b(?:let you know|think about it|see|check|try that|look at it|be right back|brb|talk later)\b/i;

function extractCounterparty(snippet: string): string {
  // Look for "with/to/from/on <Capitalized Name>"
  const m = snippet.match(/\b(?:with|to|from|on|ping|email|call|chase|ask)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\b/);
  if (!m) return '';
  const name = m[1];
  if (/^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Today|Tomorrow|The|This|That|My|Our|Your|Kano|Kanto)$/.test(name)) {
    return '';
  }
  return name.slice(0, 60);
}

function tokenSet(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !['the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'will', 'need', 'just', 'about', 'into'].includes(w)),
  );
}

/** One word in common says little unless it is the only word there is: "finished lunch with the team" is not "Book the team offsite". */
function overlapScore(a: Set<string>, b: Set<string>): number {
  let hits = 0;
  for (const t of a) if (b.has(t)) hits++;
  const least = Math.min(a.size, b.size);
  return hits >= 2 || hits === least ? hits / (least || 1) : 0;
}

/**
 * Observe a completed user/assistant turn and deterministically:
 *  1. Auto-resolve open loops that the user indicates they finished.
 *  2. Extract genuine owner commitments, waiting-on items, follow-ups, and deadlines.
 * Strictly respects private chats and memory secret/exclusion scrubbing.
 */
export function extractOpenLoopsFromTurn(params: {
  agentId: string;
  chatId: string;
  runId: string;
  userText: string;
  assistantText?: string;
  nowMs?: number;
}): { created: OpenLoop[]; resolved: OpenLoop[] } {
  const created: OpenLoop[] = [];
  const resolved: OpenLoop[] = [];
  if (!params.userText?.trim()) return { created, resolved };
  if (isChatPrivate(params.chatId)) return { created, resolved };

  const settings = getHindsightSettings();
  const scrubbed = scrubForMemory(params.userText, settings.exclusions);
  if (scrubbed.blocked) return { created, resolved };
  const text = scrubbed.text.trim();
  if (text.length < 10) return { created, resolved };

  const ts = params.nowMs ?? now();
  const chatMeta = getChatMemoryMeta(params.chatId);

  // 1. Check for completions of existing open loops first
  const active = listOpenLoops({ status: 'active', limit: 60 });
  if (active.length) {
    for (const re of COMPLETION_PATTERNS) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        const phrase = (m[1] || m[0] || '').trim();
        const pTokens = tokenSet(phrase);
        if (!pTokens.size) continue;
        for (const loop of active) {
          if (loop.status === 'done' || loop.status === 'dismissed') continue;
          const lTokens = tokenSet(`${loop.title} ${loop.counterparty}`);
          // The same person, and either nothing else is said or something else matches too.
          const cpTokens = tokenSet(loop.counterparty);
          const rest = [...pTokens].filter((t) => !cpTokens.has(t));
          const cpMatch = loop.counterparty && phrase.toLowerCase().includes(loop.counterparty.toLowerCase())
            && (!rest.length || rest.some((t) => lTokens.has(t)));
          if (cpMatch || overlapScore(pTokens, lTokens) >= 0.5) {
            const done = resolveOpenLoop(loop.id, 'done', { note: `Auto-resolved from chat: "${phrase.slice(0, 120)}"` });
            if (done) { resolved.push(done); loop.status = 'done'; }
          }
        }
      }
    }
  }

  // 2. Skip extracting new commitments if the user is asking a pure question to the agent ("can you ...", "what is ...")
  const lines = text.split(/\n+/).map((l) => l.trim()).filter(Boolean).slice(0, 12);
  const seenTitles = new Set<string>();

  for (const line of lines) {
    // Ignore questions directed at Kanto unless explicitly saying "remind me" or "waiting on"
    const isDirectQuestion = /\?\s*$/.test(line) && !/\b(remind me|waiting on|don'?t let me forget)\b/i.test(line);
    if (isDirectQuestion) continue;

    for (const pat of COMMITMENT_PATTERNS) {
      pat.re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = pat.re.exec(line)) !== null) {
        const full = m[0].trim();
        const body = (m[1] ?? '').trim().replace(/^[,;:\-–—\s]+/, '').replace(/[,;:\-–—\s]+$/, '');
        if (body.length < 5 || TRIVIAL_PHRASES.test(body)) continue;
        // Skip agent-command phrasing ("I need you to...")
        if (/^(?:you|kano)\s+to\b/i.test(body)) continue;

        const title = pat.kind === 'waiting_on'
          ? `Waiting on ${body}`
          : pat.kind === 'follow_up'
            ? full.replace(/^(?:i\s+)?(?:need to|have to|gotta|must|should|remember to|don'?t let me forget to|remind me to)\s+/i, '')
            : pat.kind === 'deadline'
              ? `Deadline: ${body}`
              : body;

        const cleanTitle = (title.charAt(0).toUpperCase() + title.slice(1)).slice(0, 150);
        const norm = cleanTitle.toLowerCase();
        if (seenTitles.has(norm)) continue;
        seenTitles.add(norm);

        const counterparty = extractCounterparty(full) || extractCounterparty(line);
        const dueAt = parseDueHint(full, ts) ?? parseDueHint(line, ts);

        const loop = upsertOpenLoop({
          kind: pat.kind,
          title: cleanTitle,
          detail: line.slice(0, 260),
          counterparty,
          sourceKind: 'chat',
          sourceRef: params.runId,
          agentId: params.agentId,
          chatId: params.chatId,
          projectId: chatMeta.projectId,
          dueAt,
        });
        created.push(loop);
        if (created.length >= 3) return { created, resolved };
        break; // one match per line is plenty
      }
    }
  }

  return { created, resolved };
}

/** Auto-resolve matching open loops when the owner sends an email draft. */
export function resolveMatchingLoopsForSentEmail(draft: { to: string[]; subject: string; body: string }): OpenLoop[] {
  const active = listOpenLoops({ status: 'open', limit: 60 });
  if (!active.length) return [];
  const hayTokens = tokenSet(`${draft.to.join(' ')} ${draft.subject} ${draft.body.slice(0, 300)}`);
  const resolved: OpenLoop[] = [];
  for (const loop of active) {
    if (loop.kind !== 'commitment' && loop.kind !== 'follow_up') continue;
    const lTokens = tokenSet(`${loop.title} ${loop.counterparty}`);
    const toMatch = loop.counterparty && draft.to.some((addr) => addr.toLowerCase().includes(loop.counterparty.toLowerCase()));
    if (toMatch || overlapScore(lTokens, hayTokens) >= 0.5) {
      const done = resolveOpenLoop(loop.id, 'done', { note: `Sent email "${draft.subject}" to ${draft.to.join(', ')}` });
      if (done) resolved.push(done);
    }
  }
  return resolved;
}
