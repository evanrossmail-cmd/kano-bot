import { briefingSurface } from '../a2ui.js';
import { mainAgent } from '../agents.js';
import { appendRow, ensureMainChat } from '../chats.js';
import { config } from '../config.js';
import { db, now } from '../db.js';
import { createDraft } from '../drafts.js';
import { gateway } from '../hermes/gateway.js';
import { hub } from '../lib/hub.js';
import { log } from '../lib/log.js';
import { isMacosCapabilityEnabled, macCalendarList, macMailRead, macMailSearch, macRemindersList } from '../macos-native.js';
import { recallMemories } from '../memory/orchestrator.js';
import { notify } from '../notifications.js';
import { effectiveOrchestrator, runEphemeralHermesTurn } from '../orchestrator.js';
import { pauseState } from '../policy.js';
import { listGoals, listTasks } from '../tasks.js';
import { writeVaultNote } from '../vault-notes.js';
import {
  assessAttentionState,
  decideDelivery,
  getProactivePreferences,
  hasSignal,
  observeFocusTransition,
  recordProactiveSignal,
  settleIgnoredSignals,
} from './attention.js';
import {
  autoResolveLoopsFromMail,
  correlateSignals,
  extractEmailAddress,
  extractSenderName,
  type MailHeader,
} from './correlate.js';
import { evaluateDueFollowups } from './followups.js';
import { dueOpenLoops, listOpenLoops, markLoopNudged, upsertOpenLoop } from './open-loops.js';
import { listWorkflowPatterns } from './patterns.js';
import { selectSpecialistAgent } from './router.js';
import type {
  CachedCalendarEvent,
  CrossSourceCorrelation,
  ProactiveSignal,
  PulseSummary,
  ReadyItem,
  ReadySnapshot,
  ReadySummary,
} from './types.js';

export interface PulseState {
  lastPulseAt: number | null;
  lastSummary: PulseSummary | null;
  upcomingEvents: CachedCalendarEvent[];
  recentMail: MailHeader[];
  correlations: CrossSourceCorrelation[];
  lastPresenceCheckAt: number;
}

const state: PulseState = {
  lastPulseAt: null,
  lastSummary: null,
  upcomingEvents: [],
  recentMail: [],
  correlations: [],
  lastPresenceCheckAt: 0,
};

let pulseRunning = false;
let pulseTimer: NodeJS.Timeout | null = null;
let bootDelayTimer: NodeJS.Timeout | null = null;
let presenceTimer: NodeJS.Timeout | null = null;
let lastPresenceSource = '';

export function getPulseState(): Readonly<PulseState> {
  return state;
}

/** Injectable dependencies for deterministic testing without live JXA/LLM calls. */
export interface PulseDeps {
  nowMs?: number;
  probeSystem?: boolean;
  calendarEvents?: Array<{ calendar?: string; title: string; start: string; end: string; location?: string; allDay?: boolean }>;
  reminders?: Array<{ list?: string; title: string; completed?: boolean; due?: string | null; notes?: string }>;
  unreadMail?: Array<{ id: string; subject: string; sender: string; date: string; read?: boolean; content?: string }>;
  skipLlmPolish?: boolean;
  skipDraftAhead?: boolean;
}

function dayStamp(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function sanitizeFileSegment(s: string): string {
  return s
    .replace(/[\\/:*?"<>|#[\]^`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 72) || 'Untitled';
}

function formatClockTime(ms: number): string {
  try {
    return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: config.timezone }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(11, 16);
  }
}

function isUrgentMail(m: { subject: string; sender: string }): boolean {
  const s = `${m.subject} ${m.sender}`.toLowerCase();
  if (/\b(noreply|no-reply|newsletter|digest|unsubscribe|marketing|notifications@|promo|donotreply|mailer-daemon)\b/.test(s)) return false;
  return m.subject.includes('?') || /\b(urgent|asap|action required|invoice|deadline|follow[- ]?up|contract|approval|review needed|waiting on|checking in)\b/.test(s);
}

/** Unified "Ready for You" counts across Kano's existing tables (pure fast SQLite). */
export function getReadySnapshot(ts = now()): ReadySnapshot {
  const count = (sql: string, ...args: unknown[]) => Number((db.prepare(sql).get(...args) as any)?.n ?? 0);
  const { overdue, dueSoon } = dueOpenLoops(24 * 3600_000, ts);
  return {
    pendingApprovals: count("SELECT COUNT(*) AS n FROM approvals WHERE status='pending'"),
    pendingDrafts: count("SELECT COUNT(*) AS n FROM email_drafts WHERE status='draft'"),
    pendingProposals: count("SELECT COUNT(*) AS n FROM librarian_proposals WHERE status='pending'"),
    tasksNeedingInput: count("SELECT COUNT(*) AS n FROM tasks WHERE state='needs_input'"),
    overdueLoops: overdue.length,
    dueSoonLoops: dueSoon.length,
    readyPatterns: count("SELECT COUNT(*) AS n FROM workflow_patterns WHERE status='ready'"),
    unreadUrgentMail: state.recentMail.filter((m) => !m.read && isUrgentMail(m)).length,
    pendingStagedActions: count("SELECT COUNT(*) AS n FROM proactive_staged_actions WHERE status='pending'"),
    activeFollowups: count("SELECT COUNT(*) AS n FROM proactive_followups WHERE status='watching'"),
  };
}

/**
 * Compact ready summary consumed by the macOS Menu Bar dot (Item 01) and Quick-Bar 1-line strip (Item 02).
 * Pure fast SQLite — zero network or LLM calls.
 */
export function getReadySummary(ts = now()): ReadySummary {
  const counts = getReadySnapshot(ts);
  const items: ReadyItem[] = [];

  for (const r of db.prepare("SELECT id, chat_id, title FROM approvals WHERE status='pending' ORDER BY created_at DESC LIMIT 3").all() as any[]) {
    items.push({ kind: 'approval', id: r.id, title: String(r.title || 'Pending approval'), chatId: r.chat_id ?? null });
  }
  for (const r of db.prepare("SELECT id, chat_id, title FROM proactive_staged_actions WHERE status='pending' ORDER BY created_at DESC LIMIT 3").all() as any[]) {
    items.push({ kind: 'staged_action', id: r.id, title: String(r.title || 'Staged action'), chatId: r.chat_id ?? null });
  }
  for (const r of db.prepare("SELECT id, chat_id, draft FROM email_drafts WHERE status='draft' ORDER BY updated_at DESC LIMIT 3").all() as any[]) {
    let subj = 'Email draft';
    try { subj = String(JSON.parse(r.draft || '{}').subject || 'Email draft'); } catch { /* ignore */ }
    items.push({ kind: 'draft', id: r.id, title: subj, chatId: r.chat_id ?? null });
  }
  for (const r of db.prepare("SELECT id, chat_id, title FROM tasks WHERE state='needs_input' ORDER BY updated_at DESC LIMIT 2").all() as any[]) {
    items.push({ kind: 'task', id: r.id, title: String(r.title || 'Task needing input'), chatId: r.chat_id ?? null });
  }
  const { overdue } = dueOpenLoops(24 * 3600_000, ts);
  for (const l of overdue.slice(0, 2)) {
    items.push({ kind: 'loop', id: l.id, title: l.title, chatId: l.chatId });
  }

  const total =
    counts.pendingApprovals
    + counts.pendingStagedActions
    + counts.pendingDrafts
    + counts.tasksNeedingInput
    + counts.overdueLoops;

  const parts: string[] = [];
  if (counts.pendingApprovals) parts.push(`${counts.pendingApprovals} approval${counts.pendingApprovals === 1 ? '' : 's'}`);
  if (counts.pendingStagedActions) parts.push(`${counts.pendingStagedActions} staged action${counts.pendingStagedActions === 1 ? '' : 's'}`);
  if (counts.pendingDrafts) parts.push(`${counts.pendingDrafts} draft${counts.pendingDrafts === 1 ? '' : 's'}`);
  if (counts.tasksNeedingInput) parts.push(`${counts.tasksNeedingInput} task${counts.tasksNeedingInput === 1 ? '' : 's'}`);
  if (counts.overdueLoops) parts.push(`${counts.overdueLoops} overdue loop${counts.overdueLoops === 1 ? '' : 's'}`);

  const main = mainAgent();
  const primaryChatId = items.find((i) => i.chatId)?.chatId ?? (main ? ensureMainChat(main.id).id : null);

  return {
    total,
    headline: parts.join(' · '),
    primaryChatId,
    counts,
    items: items.slice(0, 6),
  };
}

function normalizeCalendarEvents(raw: Array<{ calendar?: string; title: string; start: string; end: string; location?: string; allDay?: boolean }>): CachedCalendarEvent[] {
  const out: CachedCalendarEvent[] = [];
  for (const ev of raw) {
    const startMs = Date.parse(ev.start);
    const endMs = Date.parse(ev.end);
    if (!Number.isFinite(startMs)) continue;
    const safeEnd = Number.isFinite(endMs) && endMs > startMs ? endMs : startMs + 3600_000;
    const title = String(ev.title || '').trim();
    if (!title) continue;
    out.push({
      calendar: String(ev.calendar || ''),
      title,
      start: new Date(startMs).toISOString(),
      end: new Date(safeEnd).toISOString(),
      startMs,
      endMs: safeEnd,
      location: String(ev.location || ''),
      allDay: !!ev.allDay,
      eventKey: `${title.toLowerCase().slice(0, 60)}@${new Date(startMs).toISOString().slice(0, 16)}`,
    });
  }
  out.sort((a, b) => a.startMs - b.startMs);
  return out;
}

/** Optional cheap/fast LLM synthesis using existing Hermes ephemeral runner; falls back cleanly to null. */
async function optionalFastTakeaway(
  prompt: string,
  skip = false,
  instructions = 'You are Kano Bot proactive background triage. Write at most 2 crisp, concrete sentences of practical advice. Plain text only, no markdown headers, no tools.',
  maxChars = 360,
): Promise<string | null> {
  if (skip || config.testMode) return null;
  const g = gateway.status();
  if (g.state !== 'running' && g.state !== 'external') return null;
  const agent = mainAgent();
  if (!agent || !agent.model) return null;
  try {
    const orch = effectiveOrchestrator(agent.id);
    const provider = orch.executorProvider || agent.provider;
    const model = orch.executorModel || agent.model;
    const res = await runEphemeralHermesTurn({
      profile: agent.profile,
      input: prompt.slice(0, 3500),
      instructions,
      provider,
      model,
      effort: 'minimal',
      timeoutMs: 14_000,
      sessionPrefix: 'pulse',
    });
    const out = res.output.trim();
    return out ? out.slice(0, maxChars) : null;
  } catch {
    return null;
  }
}

async function prepareMeetingBrief(
  ev: CachedCalendarEvent,
  ts: number,
  delivery: 'notification' | 'chat' | 'silent',
  correlations: CrossSourceCorrelation[],
  skipLlm = false,
): Promise<ProactiveSignal | null> {
  const dedupeKey = `meeting_prep:${ev.eventKey}`;
  if (hasSignal(dedupeKey)) return null;

  const routed = selectSpecialistAgent({
    category: 'meeting_prep',
    text: `${ev.title} ${ev.location} ${ev.calendar}`,
  });
  const agent = routed.agent ?? mainAgent();
  const minsUntil = Math.max(1, Math.round((ev.startMs - ts) / 60_000));
  const actor = { kind: 'agent' as const, id: agent?.id ?? null, name: agent?.name ?? 'Kano' };

  // Recall relevant memories & Vault notes (bounded timeout, gracefully degrades to empty)
  let recalledSnippets: Array<{ source: string; content: string }> = [];
  if (agent) {
    try {
      const rec = await Promise.race([
        recallMemories({
          query: `${ev.title} ${ev.location}`.trim(),
          actor: { kind: 'agent', agentId: agent.id },
          agentId: agent.id,
          limit: 6,
          budget: 'low',
        }),
        new Promise<{ items: any[] }>((resolve) => setTimeout(() => resolve({ items: [] }), 2000)),
      ]);
      recalledSnippets = rec.items.slice(0, 5).map((it) => ({
        source: it.vaultPath || it.sourceLabel || it.scope,
        content: String(it.content || '').replace(/\s+/g, ' ').trim().slice(0, 220),
      }));
    } catch { /* non-fatal */ }
  }

  // Match open loops mentioning keywords from the meeting title
  const titleWords = ev.title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !['meeting', 'call', 'sync', 'catch', 'chat', 'weekly', 'daily', 'review', 'with'].includes(w));
  const matchingLoops = listOpenLoops({ status: 'open', limit: 40 }).filter((loop) => {
    const hay = `${loop.title} ${loop.counterparty} ${loop.detail}`.toLowerCase();
    return titleWords.some((w) => hay.includes(w));
  }).slice(0, 4);

  const matchingMail = state.recentMail.filter((m) => {
    const hay = `${m.subject} ${m.sender}`.toLowerCase();
    return titleWords.some((w) => hay.includes(w));
  }).slice(0, 3);

  const eventCorrelations = correlations.filter((c) => c.eventKey === ev.eventKey).slice(0, 3);

  const takeaway = (recalledSnippets.length || matchingLoops.length || matchingMail.length || eventCorrelations.length)
    ? await optionalFastTakeaway(
        `Upcoming meeting in ${minsUntil}m: "${ev.title}" (${formatClockTime(ev.startMs)}-${formatClockTime(ev.endMs)}).`
        + `\nCross-source links: ${eventCorrelations.map((c) => c.headline).join('; ') || 'none'}`
        + `\nRelated open loops: ${matchingLoops.map((l) => l.title).join('; ') || 'none'}`
        + `\nRelated context: ${recalledSnippets.map((r) => r.content).join(' | ') || 'none'}`
        + `\nRecent emails: ${matchingMail.map((m) => `${m.subject} (${m.sender})`).join('; ') || 'none'}`
        + `\nGive 2 crisp pre-meeting talking points or open questions.`,
        skipLlm,
      )
    : null;

  // Always save a structured Pre-Flight Brief note into the Knowledge Vault
  const vaultRel = `Briefs/${dayStamp(ev.startMs)} - ${sanitizeFileSegment(ev.title)}.md`;
  const mdLines = [
    `# Pre-Flight Brief: ${ev.title}`,
    '',
    `- **When:** ${formatClockTime(ev.startMs)} – ${formatClockTime(ev.endMs)} (${ev.calendar || 'Calendar'})`,
    ...(ev.location ? [`- **Location:** ${ev.location}`] : []),
    ...(routed.routedToSpecialist && agent ? [`- **Prepared by:** ${agent.name} (${agent.role || 'Specialist'})`] : []),
    '',
    ...(takeaway ? ['## Talking Points & Focus', takeaway, ''] : []),
    ...(eventCorrelations.length
      ? ['## Cross-Source Signals', ...eventCorrelations.map((c) => `- ${c.headline}`), '']
      : []),
    '## Open Loops & Commitments',
    ...(matchingLoops.length
      ? matchingLoops.map((l) => `- [${l.kind}] ${l.title}${l.counterparty ? ` (${l.counterparty})` : ''}`)
      : ['- No matching open loops found.']),
    '',
    '## Relevant Memory & Vault Context',
    ...(recalledSnippets.length
      ? recalledSnippets.map((r) => `- **${r.source}:** ${r.content}`)
      : ['- No prior notes matched this meeting yet.']),
    ...(matchingMail.length
      ? ['', '## Recent Related Mail', ...matchingMail.map((m) => `- **${m.subject}** — ${m.sender}`)]
      : []),
    '',
    '## Post-Meeting Notes',
    '- Decisions:',
    '- Action items:',
    '',
  ];
  let savedVaultPath: string | null = null;
  try {
    writeVaultNote(vaultRel, mdLines.join('\n'), actor, { reason: `Pre-flight brief for ${ev.title}` });
    savedVaultPath = vaultRel;
  } catch (e: any) {
    log.warn('proactive', `failed writing brief to vault: ${e?.message ?? e}`);
  }

  let chatId: string | null = null;
  let rowSeq: number | null = null;
  let notificationId: string | null = null;

  if (agent && (delivery === 'chat' || delivery === 'notification')) {
    const chat = ensureMainChat(agent.id);
    chatId = chat.id;
    const sections: Array<{ heading: string; text: string; facts?: Array<{ label: string; value: string }> }> = [
      {
        heading: 'Schedule',
        text: takeaway || `Starts in ~${minsUntil} minutes.${ev.location ? ` Location: ${ev.location}.` : ''} Saved to Vault at ${vaultRel}.`,
        facts: [
          { label: 'Starts', value: formatClockTime(ev.startMs) },
          { label: 'Ends', value: formatClockTime(ev.endMs) },
          ...(ev.calendar ? [{ label: 'Calendar', value: ev.calendar.slice(0, 32) }] : []),
        ],
      },
    ];
    if (eventCorrelations.length) {
      sections.push({
        heading: 'Cross-source highlights',
        text: eventCorrelations.map((c) => `• ${c.headline}`).join('\n'),
      });
    }
    if (matchingLoops.length) {
      sections.push({
        heading: 'Related open loops',
        text: matchingLoops.map((l) => `• ${l.title}`).join('\n'),
      });
    }
    if (recalledSnippets.length) {
      sections.push({
        heading: 'Context from your Brain',
        text: recalledSnippets.slice(0, 3).map((r) => `• ${r.content}`).join('\n'),
      });
    }
    if (matchingMail.length) {
      sections.push({
        heading: 'Recent emails',
        text: matchingMail.map((m) => `• ${m.subject} (${m.sender})`).join('\n'),
      });
    }
    const surface = briefingSurface({
      title: `Pre-Flight Brief: ${ev.title}`.slice(0, 120),
      sections,
    });
    const row = appendRow(
      chat.id,
      'card',
      { type: 'card', card: 'a2ui', messages: [{ surfaceUpdate: surface.surfaceUpdate }, { beginRendering: surface.beginRendering }] },
      { unread: true },
    );
    rowSeq = row.seq;

    if (delivery === 'notification') {
      const n = notify({
        kind: 'agent',
        title: `In ${minsUntil}m: ${ev.title}`,
        text: takeaway || `Pre-flight brief ready (${matchingLoops.length} open loop${matchingLoops.length === 1 ? '' : 's'}, ${recalledSnippets.length} context note${recalledSnippets.length === 1 ? '' : 's'}).`,
        priority: 'normal',
        agentId: agent.id,
        chatId: chat.id,
        category: 'kano.loop',
        metadata: { proactiveCategory: 'meeting_prep', eventKey: ev.eventKey, vaultPath: savedVaultPath },
      });
      notificationId = n.id;
    }
  }

  return recordProactiveSignal({
    category: 'meeting_prep',
    dedupeKey,
    title: `Pre-Flight Brief: ${ev.title}`,
    summary: takeaway || `Prepared brief for ${ev.title} at ${formatClockTime(ev.startMs)}`,
    chatId,
    rowSeq,
    notificationId,
    vaultPath: savedVaultPath,
    deliveredVia: delivery === 'silent' ? (savedVaultPath ? 'vault' : 'silent') : delivery,
    metadata: {
      eventKey: ev.eventKey,
      startMs: ev.startMs,
      endMs: ev.endMs,
      loops: matchingLoops.length,
      memories: recalledSnippets.length,
      correlations: eventCorrelations.length,
      routedAgent: agent?.name ?? null,
    },
    createdAt: ts,
  });
}

/**
 * Draft-Ahead Shadow Work (Item 05):
 * For urgent unread emails from real people, pre-drafts a concise reply card in chat so the owner
 * only needs to review and click Send (or Discard). Never sends automatically!
 */
async function maybeDraftAheadUrgentMail(
  mail: Array<MailHeader & { content?: string }>,
  ts: number,
  delivery: 'notification' | 'chat' | 'silent',
  correlations: CrossSourceCorrelation[],
  skipLlm = false,
): Promise<number> {
  if (delivery === 'silent') return 0;
  const urgent = mail.filter((m) => !m.read && isUrgentMail(m));
  if (!urgent.length) return 0;

  let drafted = 0;
  // Cap at 1 draft-ahead per pulse cycle to stay ultra-calm and tasteful
  for (const msg of urgent) {
    if (drafted >= 1) break;
    const toEmail = extractEmailAddress(msg.sender);
    if (!toEmail) continue;
    const dedupeKey = `mail_draft:${msg.id || `${toEmail}:${msg.subject.toLowerCase().slice(0, 60)}`}`;
    if (hasSignal(dedupeKey)) continue;

    const routed = selectSpecialistAgent({
      category: 'mail_triage',
      text: `${msg.subject} ${msg.sender}`,
      preferredTools: ['email', 'mail'],
    });
    const agent = routed.agent ?? mainAgent();
    if (!agent) continue;

    let bodyExcerpt = (msg.content ?? '').trim();
    if (!bodyExcerpt && !config.testMode && msg.id && isMacosCapabilityEnabled('mail')) {
      try {
        const full = await macMailRead(msg.id);
        if (full && typeof full.content === 'string') bodyExcerpt = full.content.trim().slice(0, 2000);
      } catch { /* non-fatal */ }
    }

    let contextHint = '';
    try {
      const rec = await Promise.race([
        recallMemories({
          query: `${msg.subject} ${extractSenderName(msg.sender)}`.trim(),
          actor: { kind: 'agent', agentId: agent.id },
          agentId: agent.id,
          limit: 3,
          budget: 'low',
        }),
        new Promise<{ items: any[] }>((resolve) => setTimeout(() => resolve({ items: [] }), 1500)),
      ]);
      if (rec.items.length) {
        contextHint = rec.items.map((it) => String(it.content || '').replace(/\s+/g, ' ').slice(0, 140)).join(' | ');
      }
    } catch { /* non-fatal */ }

    const senderName = extractSenderName(msg.sender);
    const firstName = senderName.split(/\s+/)[0] || senderName;
    const linkedCor = correlations.find((c) => c.mailId === msg.id);

    const llmBody = await optionalFastTakeaway(
      `Draft a short, polite, direct email reply on behalf of the owner.`
      + `\nFrom: ${msg.sender}`
      + `\nSubject: ${msg.subject}`
      + (bodyExcerpt ? `\nIncoming message:\n${bodyExcerpt.slice(0, 1200)}` : '')
      + (contextHint ? `\nRelevant memory context: ${contextHint}` : '')
      + (linkedCor ? `\nCross-source context: ${linkedCor.headline}` : '')
      + `\nWrite ONLY the email body (3-6 lines, no subject line, keep placeholders in [brackets] if a decision is needed).`,
      skipLlm,
      'You write crisp, natural, concise email reply drafts. Output only the plain text email body.',
      1200,
    );

    const draftBody = llmBody || (
      `Hi ${firstName},\n\n`
      + `Thanks for reaching out about "${msg.subject}". I saw your note and am reviewing the details now`
      + (linkedCor ? ` ahead of our upcoming sync` : '')
      + ` — I'll follow up shortly with [confirmation / next steps].\n\nBest,`
    );
    const replySubject = /^re:/i.test(msg.subject.trim()) ? msg.subject.trim() : `Re: ${msg.subject.trim()}`;

    const chat = ensureMainChat(agent.id);
    const draftCard = createDraft({ chatId: chat.id, agentId: agent.id, runId: null }, {
      to: [toEmail],
      cc: [],
      subject: replySubject,
      body: draftBody,
    });

    let notificationId: string | null = null;
    if (delivery === 'notification') {
      const n = notify({
        kind: 'agent',
        title: `Draft reply ready · ${senderName}`,
        text: `${replySubject}${linkedCor ? ` (${linkedCor.headline.slice(0, 120)})` : ''}`,
        priority: 'normal',
        agentId: agent.id,
        chatId: chat.id,
        category: 'kano.draft',
        metadata: {
          draftId: draftCard.draftId,
          proactiveCategory: 'mail_triage',
          mailId: msg.id,
        },
      });
      notificationId = n.id;
    }

    recordProactiveSignal({
      category: 'mail_triage',
      dedupeKey,
      title: `Drafted reply to ${senderName}: ${replySubject}`,
      summary: draftBody.slice(0, 300),
      chatId: chat.id,
      notificationId,
      deliveredVia: delivery,
      metadata: {
        draftId: draftCard.draftId,
        mailId: msg.id,
        to: toEmail,
        routedAgent: agent.name,
        crossSource: !!linkedCor,
      },
      createdAt: ts,
    });

    drafted++;
  }
  return drafted;
}

/**
 * Post-Meeting Debrief Trigger (Item 06):
 * Within 2-25 minutes after a calendar event finishes, sends a gentle, actionable inline-reply
 * banner (`kano.debrief`) so the owner can jot decisions/next steps without even opening the app.
 */
async function maybePromptMeetingDebrief(
  events: CachedCalendarEvent[],
  ts: number,
  delivery: 'notification' | 'chat' | 'silent',
): Promise<number> {
  if (delivery !== 'notification') return 0;
  let prompted = 0;

  for (const ev of events) {
    if (ev.allDay) continue;
    const endedAgo = ts - ev.endMs;
    if (endedAgo < 2 * 60_000 || endedAgo > 25 * 60_000) continue;

    const dedupeKey = `meeting_debrief:${ev.eventKey}`;
    if (hasSignal(dedupeKey)) continue;

    const routed = selectSpecialistAgent({ category: 'meeting_debrief', text: `${ev.title} ${ev.location}` });
    const agent = routed.agent ?? mainAgent();
    if (!agent) continue;

    const chat = ensureMainChat(agent.id);
    const vaultRel = `Briefs/${dayStamp(ev.startMs)} - ${sanitizeFileSegment(ev.title)} (Debrief).md`;
    const n = notify({
      kind: 'agent',
      title: `Wrapped: ${ev.title}`,
      text: 'Reply right here to capture decisions or action items into your Vault.',
      priority: 'low',
      agentId: agent.id,
      chatId: chat.id,
      category: 'kano.debrief',
      metadata: {
        proactiveCategory: 'meeting_debrief',
        meetingTitle: ev.title,
        vaultPath: vaultRel,
        eventKey: ev.eventKey,
      },
    });

    recordProactiveSignal({
      category: 'meeting_debrief',
      dedupeKey,
      title: `Debrief prompt: ${ev.title}`,
      summary: `Invited post-meeting note capture for ${ev.title}`,
      chatId: chat.id,
      notificationId: n.id,
      vaultPath: vaultRel,
      deliveredVia: 'notification',
      metadata: { eventKey: ev.eventKey, meetingTitle: ev.title },
      createdAt: ts,
    });
    prompted++;
    break; // At most one debrief prompt per pulse
  }
  return prompted;
}

async function maybeDeliverMorningBrief(
  ts: number,
  ready: ReadySnapshot,
  todayEvents: CachedCalendarEvent[],
  correlations: CrossSourceCorrelation[],
  delivery: 'notification' | 'chat' | 'silent',
  skipLlm = false,
): Promise<boolean> {
  const prefs = getProactivePreferences();
  if (!prefs.morningBriefEnabled || delivery === 'silent') return false;

  const d = new Date(ts);
  const hour = d.getHours();
  if (hour < prefs.morningWindowStartHour || hour >= prefs.morningWindowEndHour) return false;

  const dedupeKey = `morning_brief:${dayStamp(ts)}`;
  if (hasSignal(dedupeKey)) return false;

  const { overdue, dueSoon } = dueOpenLoops(24 * 3600_000, ts);
  const actionableReadyCount =
    ready.pendingApprovals + ready.pendingDrafts + ready.pendingStagedActions + ready.pendingProposals + ready.tasksNeedingInput;
  const patterns = listWorkflowPatterns({ status: 'ready', limit: 2 });

  // Never send an empty morning brief if literally nothing is on the radar
  if (!todayEvents.length && !overdue.length && !dueSoon.length && !actionableReadyCount && !patterns.length) {
    return false;
  }

  const agent = mainAgent();
  if (!agent) return false;

  const focusSummary = await optionalFastTakeaway(
    `Morning briefing context:`
    + `\nEvents today: ${todayEvents.slice(0, 6).map((e) => `${formatClockTime(e.startMs)} ${e.title}`).join('; ') || 'none'}`
    + `\nOverdue loops: ${overdue.slice(0, 5).map((l) => l.title).join('; ') || 'none'}`
    + `\nDue today: ${dueSoon.slice(0, 5).map((l) => l.title).join('; ') || 'none'}`
    + `\nCross-source links: ${correlations.slice(0, 3).map((c) => c.headline).join('; ') || 'none'}`
    + `\nReady items: ${ready.pendingDrafts} drafts, ${ready.pendingStagedActions} staged actions, ${ready.pendingApprovals} approvals, ${ready.pendingProposals} librarian proposals, ${ready.tasksNeedingInput} tasks needing input.`
    + `\nWrite a crisp 1-2 sentence morning focus note.`,
    skipLlm,
  );

  const sections: Array<{ heading: string; text: string; facts?: Array<{ label: string; value: string }> }> = [
    {
      heading: 'At a glance',
      text: focusSummary || 'Here is what is lined up and waiting for you today.',
      facts: [
        { label: 'Events', value: String(todayEvents.length) },
        { label: 'Open loops', value: String(overdue.length + dueSoon.length) },
        { label: 'Ready items', value: String(actionableReadyCount) },
      ],
    },
  ];

  if (todayEvents.length) {
    sections.push({
      heading: 'Today’s schedule',
      text: todayEvents.slice(0, 6).map((e) => `• ${e.allDay ? 'All day' : formatClockTime(e.startMs)} — ${e.title}`).join('\n'),
    });
  }
  if (correlations.length) {
    sections.push({
      heading: 'Connected signals',
      text: correlations.slice(0, 3).map((c) => `• ${c.headline}`).join('\n'),
    });
  }
  if (overdue.length || dueSoon.length) {
    const items = [
      ...overdue.slice(0, 4).map((l) => `• [Overdue] ${l.title}`),
      ...dueSoon.slice(0, 4).map((l) => `• [Due soon] ${l.title}`),
    ];
    sections.push({ heading: 'Commitments & follow-ups', text: items.join('\n') });
  }
  if (actionableReadyCount > 0) {
    const parts: string[] = [];
    if (ready.pendingDrafts) parts.push(`${ready.pendingDrafts} email draft${ready.pendingDrafts === 1 ? '' : 's'} ready to review`);
    if (ready.pendingStagedActions) parts.push(`${ready.pendingStagedActions} staged action${ready.pendingStagedActions === 1 ? '' : 's'} ready to apply`);
    if (ready.pendingApprovals) parts.push(`${ready.pendingApprovals} pending approval${ready.pendingApprovals === 1 ? '' : 's'}`);
    if (ready.tasksNeedingInput) parts.push(`${ready.tasksNeedingInput} task${ready.tasksNeedingInput === 1 ? '' : 's'} needing input`);
    if (ready.pendingProposals) parts.push(`${ready.pendingProposals} Brain/Librarian suggestion${ready.pendingProposals === 1 ? '' : 's'}`);
    sections.push({ heading: 'Ready for you', text: parts.map((p) => `• ${p}`).join('\n') });
  }
  if (patterns.length) {
    sections.push({
      heading: 'Automation idea',
      text: `You’ve repeated "${patterns[0].samplePrompt.slice(0, 90)}" ${patterns[0].occurrences} times — tell me if you want to turn it into an automatic ${patterns[0].suggestedKind}.`,
    });
  }

  const chat = ensureMainChat(agent.id);
  const surface = briefingSurface({ title: 'Morning Briefing', sections });
  const row = appendRow(
    chat.id,
    'card',
    { type: 'card', card: 'a2ui', messages: [{ surfaceUpdate: surface.surfaceUpdate }, { beginRendering: surface.beginRendering }] },
    { unread: true },
  );

  let notificationId: string | null = null;
  if (delivery === 'notification') {
    const n = notify({
      kind: 'agent',
      title: 'Morning briefing ready',
      text: focusSummary || `${todayEvents.length} event(s), ${overdue.length + dueSoon.length} due loop(s), ${actionableReadyCount} item(s) ready for review.`,
      priority: 'low',
      agentId: agent.id,
      chatId: chat.id,
      category: 'kano.loop',
      metadata: { proactiveCategory: 'morning_brief' },
    });
    notificationId = n.id;
  }

  recordProactiveSignal({
    category: 'morning_brief',
    dedupeKey,
    title: 'Morning Briefing',
    summary: focusSummary || `${todayEvents.length} events, ${overdue.length + dueSoon.length} loops, ${actionableReadyCount} ready`,
    chatId: chat.id,
    rowSeq: row.seq,
    notificationId,
    deliveredVia: delivery,
    metadata: { events: todayEvents.length, overdue: overdue.length, dueSoon: dueSoon.length, ready: actionableReadyCount },
    createdAt: ts,
  });
  return true;
}

/** Silent overnight/idle prep for active Goals with unstarted next steps (Vault only — zero interruption). */
async function maybePrepareOvernightGoalNote(ts: number, skipLlm = false): Promise<number> {
  const prefs = getProactivePreferences();
  if (!prefs.overnightGoalPrepEnabled) return 0;

  const goals = listGoals().filter((g) => g.status === 'active');
  if (!goals.length) return 0;

  for (const g of goals) {
    const pendingSteps = g.nextSteps.filter((s) => !s.done);
    if (!pendingSteps.length) continue;
    // Only prep goals untouched for at least 24h, at most once every 3 days per goal
    if (ts - g.updatedAt < 24 * 3600_000) continue;
    const bucket = Math.floor(ts / (3 * 24 * 3600_000));
    const dedupeKey = `goal_prep:${g.id}:${bucket}`;
    if (hasSignal(dedupeKey)) continue;

    const routed = selectSpecialistAgent({
      category: 'goal_nudge',
      text: `${g.title} ${g.detail} ${pendingSteps[0].text}`,
      fallbackAgentId: g.agentId,
    });
    const agent = routed.agent ?? mainAgent();
    const actor = { kind: 'agent' as const, id: agent?.id ?? null, name: agent?.name ?? 'Kano' };

    let snippets: string[] = [];
    if (agent) {
      try {
        const rec = await Promise.race([
          recallMemories({
            query: `${g.title} ${pendingSteps[0].text}`,
            actor: { kind: 'agent', agentId: agent.id },
            agentId: agent.id,
            limit: 5,
            budget: 'low',
          }),
          new Promise<{ items: any[] }>((resolve) => setTimeout(() => resolve({ items: [] }), 2000)),
        ]);
        snippets = rec.items.map((it) => `- **${it.vaultPath || it.sourceLabel}:** ${String(it.content).replace(/\s+/g, ' ').slice(0, 220)}`);
      } catch { /* non-fatal */ }
    }

    const concretePlan = await optionalFastTakeaway(
      `Active goal: "${g.title}"\nDetail: ${g.detail || 'none'}\nNext unfinished step: "${pendingSteps[0].text}"\nContext:\n${snippets.join('\n') || 'none'}\nDraft a concrete 3-bullet action plan to kick off that next step.`,
      skipLlm,
      'You are Kano Bot doing quiet overnight goal preparation. Write 3 concise, concrete bullet points starting with "- ". No headers.',
      600,
    );

    const relatedTasks = listTasks({ goalId: g.id }).slice(0, 6);
    const vaultRel = `Goals/${sanitizeFileSegment(g.title)} - Prep.md`;
    const md = [
      `# Goal Prep: ${g.title}`,
      '',
      g.detail ? `> ${g.detail}` : '',
      ...(routed.routedToSpecialist && agent ? [`- **Assigned specialist:** ${agent.name}`] : []),
      '',
      '## Next Unfinished Steps',
      ...pendingSteps.slice(0, 5).map((s) => `- [ ] ${s.text}`),
      ...(concretePlan ? ['', '## Drafted Kickoff Plan', concretePlan] : []),
      ...(relatedTasks.length
        ? ['', '## Linked Tasks', ...relatedTasks.map((t) => `- [${t.state}] ${t.title}${t.note ? ` — ${t.note.slice(0, 120)}` : ''}`)]
        : []),
      ...(snippets.length ? ['', '## Relevant Brain Context', ...snippets] : []),
      '',
    ].filter((line, idx, arr) => !(line === '' && arr[idx - 1] === '')).join('\n');

    try {
      writeVaultNote(vaultRel, md, actor, { reason: `Silent background goal prep for ${g.title}` });
      recordProactiveSignal({
        category: 'goal_nudge',
        dedupeKey,
        title: `Goal prep: ${g.title}`,
        summary: `Prepared next-step brief in ${vaultRel}`,
        vaultPath: vaultRel,
        deliveredVia: 'vault',
        outcome: 'suppressed',
        metadata: { goalId: g.id, nextStep: pendingSteps[0].text, routedAgent: agent?.name ?? null },
        createdAt: ts,
      });
      return 1;
    } catch {
      return 0;
    }
  }
  return 0;
}

/**
 * Run one complete Pulse cycle:
 *  Stage 1: Zero-LLM delta scan (Calendar, Reminders, Mail, Cross-Source Correlation, Follow-Ups, Ready Snapshot)
 *  Stage 2: Attention & Worthiness-gated synthesis (Pre-Flight Briefs, Draft-Ahead Urgent Mail, Post-Meeting Debrief, Morning Briefing, Due Loop Bundled Nudge, Silent Goal Prep)
 */
export async function runProactivePulse(reason = 'scheduled', deps: PulseDeps = {}): Promise<PulseSummary> {
  const ts = deps.nowMs ?? now();
  const prefs = getProactivePreferences();

  if (pulseRunning) {
    return state.lastSummary ?? {
      ranAt: ts, reason, skipped: 'already_running', calendarEvents: 0, remindersSynced: 0,
      mailChecked: 0, meetingBriefsPrepared: 0, morningBriefSent: false, loopsNudged: 0, goalPrepsSaved: 0,
      draftsPrepared: 0, followupsTriggered: 0, followupsResolved: 0, debriefsPrompted: 0, correlationsFound: 0,
      ready: getReadySnapshot(ts),
    };
  }
  if (!prefs.enabled) {
    return {
      ranAt: ts, reason, skipped: 'disabled', calendarEvents: 0, remindersSynced: 0,
      mailChecked: 0, meetingBriefsPrepared: 0, morningBriefSent: false, loopsNudged: 0, goalPrepsSaved: 0,
      draftsPrepared: 0, followupsTriggered: 0, followupsResolved: 0, debriefsPrompted: 0, correlationsFound: 0,
      ready: getReadySnapshot(ts),
    };
  }
  if (pauseState().paused) {
    return {
      ranAt: ts, reason, skipped: 'paused', calendarEvents: 0, remindersSynced: 0,
      mailChecked: 0, meetingBriefsPrepared: 0, morningBriefSent: false, loopsNudged: 0, goalPrepsSaved: 0,
      draftsPrepared: 0, followupsTriggered: 0, followupsResolved: 0, debriefsPrompted: 0, correlationsFound: 0,
      ready: getReadySnapshot(ts),
    };
  }

  pulseRunning = true;
  let remindersSynced = 0;
  let mailChecked = 0;
  let meetingBriefsPrepared = 0;
  let morningBriefSent = false;
  let loopsNudged = 0;
  let goalPrepsSaved = 0;
  let draftsPrepared = 0;
  let followupsTriggered = 0;
  let followupsResolved = 0;
  let debriefsPrompted = 0;
  let correlationsFound = 0;

  try {
    // 0. Settle any stale unengaged signals (>24h) for adaptive taste decay
    settleIgnoredSignals(ts);

    // Stage 1A: Apple Calendar scan (next 2 days)
    if (deps.calendarEvents) {
      state.upcomingEvents = normalizeCalendarEvents(deps.calendarEvents);
    } else if (!config.testMode && isMacosCapabilityEnabled('calendar')) {
      try {
        const rawCal = await macCalendarList(2);
        state.upcomingEvents = normalizeCalendarEvents(rawCal);
      } catch (e: any) {
        log.warn('proactive', `calendar scan skipped: ${e?.message ?? e}`);
      }
    }

    // Stage 1B: Apple Reminders scan -> sync due/overdue reminders as Open Loops
    let rawReminders: Array<{ list?: string; title: string; completed?: boolean; due?: string | null; notes?: string }> = [];
    if (deps.reminders) {
      rawReminders = deps.reminders;
    } else if (!config.testMode && isMacosCapabilityEnabled('reminders')) {
      try {
        rawReminders = await macRemindersList({ includeCompleted: false });
      } catch (e: any) {
        log.warn('proactive', `reminders scan skipped: ${e?.message ?? e}`);
      }
    }
    const horizon48h = ts + 48 * 3600_000;
    for (const r of rawReminders) {
      if (r.completed || !r.title?.trim() || !r.due) continue;
      const dueMs = Date.parse(r.due);
      if (!Number.isFinite(dueMs) || dueMs > horizon48h) continue;
      upsertOpenLoop({
        kind: 'deadline',
        title: r.title.trim(),
        detail: r.notes ? `[Reminders/${r.list || 'Default'}] ${r.notes}` : `[Reminders/${r.list || 'Default'}]`,
        sourceKind: 'reminder',
        sourceRef: `${r.list || ''}:${r.title.trim()}`,
        dueAt: dueMs,
        dedupeKey: `rem:${(r.list || '').toLowerCase()}:${r.title.trim().toLowerCase().slice(0, 80)}`,
      });
      remindersSynced++;
    }

    // Stage 1C: Apple Mail unread scan (lightweight metadata only)
    let mailWithContent: Array<MailHeader & { content?: string }> = [];
    if (deps.unreadMail) {
      mailWithContent = deps.unreadMail.map((m) => ({ ...m, read: !!m.read }));
      state.recentMail = mailWithContent.map(({ id, subject, sender, date, read }) => ({ id, subject, sender, date, read }));
      mailChecked = state.recentMail.length;
    } else if (!config.testMode && isMacosCapabilityEnabled('mail')) {
      try {
        const msgs = await macMailSearch({ unreadOnly: true, limit: 10 });
        state.recentMail = msgs.map((m: any) => ({
          id: String(m.id || ''),
          subject: String(m.subject || ''),
          sender: String(m.sender || ''),
          date: String(m.date || ''),
          read: !!m.read,
        }));
        mailWithContent = state.recentMail;
        mailChecked = state.recentMail.length;
      } catch (e: any) {
        log.warn('proactive', `mail scan skipped: ${e?.message ?? e}`);
      }
    }

    // Stage 1D: Cross-Source Entity Correlation & Mail Auto-Resolution (Item 09)
    const activeLoops = listOpenLoops({ status: 'open', limit: 60 });
    autoResolveLoopsFromMail(state.recentMail, activeLoops);
    const refreshedLoops = listOpenLoops({ status: 'open', limit: 60 });
    state.correlations = correlateSignals({
      events: state.upcomingEvents,
      mail: state.recentMail,
      loops: refreshedLoops,
      nowMs: ts,
    });
    correlationsFound = state.correlations.length;

    // Assess current attention & interruptibility state (+ Focus exit transition)
    const attention = await assessAttentionState({
      upcomingEvents: state.upcomingEvents,
      nowMs: ts,
      probeSystem: deps.probeSystem ?? !config.testMode,
    });
    const { exitedFocus } = observeFocusTransition(attention.focusActive);

    // Stage 1E: Evaluate due self-scheduling conditional follow-ups (Item 07, respecting attention & prefs)
    const fupRes = await evaluateDueFollowups({
      nowMs: ts,
      recentMail: state.recentMail,
      skipNetwork: config.testMode || !!deps.unreadMail,
      attention,
      prefs,
    });
    followupsTriggered = fupRes.triggered;
    followupsResolved = fupRes.resolved;
    if (followupsTriggered > 0 && attention.interruptible) {
      attention.dailyInterruptsUsed += followupsTriggered;
    }

    const ready = getReadySnapshot(ts);

    // Stage 2A: Pre-Flight Meeting Briefs for meetings starting within [4m, leadMinutes + 10m]
    if (prefs.meetingPrepEnabled && state.upcomingEvents.length) {
      const minLead = 4 * 60_000;
      const maxLead = (prefs.meetingPrepLeadMinutes + 10) * 60_000;
      for (const ev of state.upcomingEvents) {
        if (ev.allDay) continue;
        const delta = ev.startMs - ts;
        if (delta >= minLead && delta <= maxLead) {
          const hasCorr = state.correlations.some((c) => c.eventKey === ev.eventKey);
          const decision = decideDelivery('meeting_prep', 'normal', attention, prefs, ts, {
            novelty: 0.85,
            actionability: 0.9,
            crossSource: hasCorr,
          });
          const sig = await prepareMeetingBrief(ev, ts, decision.delivery, state.correlations, deps.skipLlmPolish);
          if (sig) {
            meetingBriefsPrepared++;
            if (decision.delivery === 'chat' || decision.delivery === 'notification') {
              attention.dailyInterruptsUsed++;
            }
          }
        }
      }
    }

    // Stage 2B: Draft-Ahead Shadow Work for urgent unread emails (Item 05)
    if (!deps.skipDraftAhead && mailWithContent.length) {
      const hasUrgent = mailWithContent.some((m) => !m.read && isUrgentMail(m));
      if (hasUrgent) {
        const hasMailCorr = state.correlations.some((c) => c.mailId);
        const mailDecision = decideDelivery('mail_triage', 'normal', attention, prefs, ts, {
          novelty: 0.85,
          actionability: 0.95,
          crossSource: hasMailCorr,
        });
        draftsPrepared = await maybeDraftAheadUrgentMail(
          mailWithContent,
          ts,
          mailDecision.delivery,
          state.correlations,
          deps.skipLlmPolish,
        );
        if (draftsPrepared > 0 && mailDecision.delivery === 'notification') {
          attention.dailyInterruptsUsed++;
        }
      }
    }

    // Stage 2C: Post-Meeting Debrief Capture (Item 06)
    if (prefs.meetingPrepEnabled && state.upcomingEvents.length) {
      const debDecision = decideDelivery('meeting_debrief', 'normal', attention, prefs, ts, {
        novelty: 0.8,
        actionability: 0.9,
      });
      debriefsPrompted = await maybePromptMeetingDebrief(state.upcomingEvents, ts, debDecision.delivery);
      if (debriefsPrompted > 0) attention.dailyInterruptsUsed++;
    }

    // Stage 2D: First-Unlock / Morning Briefing (or Focus-Exit catch-up)
    const todayKey = dayStamp(ts);
    const todayEvents = state.upcomingEvents.filter((e) => dayStamp(e.startMs) === todayKey && e.endMs >= ts);
    const ownerActiveOrReturned =
      attention.online
      || (attention.idleSeconds !== null && attention.idleSeconds < 300)
      || ['owner_active', 'manual', 'wake', 'unlock', 'focus_exit'].includes(reason)
      || exitedFocus;
    if (ownerActiveOrReturned) {
      const mDecision = decideDelivery('morning_brief', 'normal', attention, prefs, ts);
      const sent = await maybeDeliverMorningBrief(ts, getReadySnapshot(ts), todayEvents, state.correlations, mDecision.delivery, deps.skipLlmPolish);
      if (sent) {
        morningBriefSent = true;
        attention.dailyInterruptsUsed++;
      }
    }

    // Stage 2E: Bundled Nudge for Overdue Open Loops (never spam individual pings)
    if (prefs.openLoopNudgesEnabled) {
      const { overdue } = dueOpenLoops(24 * 3600_000, ts);
      const nudgeable = overdue.filter((l) => !l.lastNudgedAt || ts - l.lastNudgedAt >= 6 * 3600_000).slice(0, 4);
      if (nudgeable.length > 0) {
        const decision = decideDelivery('open_loop', 'normal', attention, prefs, ts, {
          novelty: 0.78,
          actionability: 0.85,
          crossSource: state.correlations.some((c) => c.loopId && nudgeable.some((l) => l.id === c.loopId)),
        });
        const agent = mainAgent();
        if (agent && decision.delivery !== 'silent') {
          const dedupeKey = `open_loop_bundle:${dayStamp(ts)}:${nudgeable.map((l) => l.id).sort().join(',')}`;
          if (!hasSignal(dedupeKey)) {
            const chat = ensureMainChat(agent.id);
            const headline = nudgeable.length === 1
              ? `Follow-up due: ${nudgeable[0].title}`
              : `${nudgeable.length} open commitments are due`;
            const body = nudgeable.map((l) => `• ${l.title}${l.counterparty ? ` (${l.counterparty})` : ''}`).join('\n');
            const surface = briefingSurface({
              title: headline.slice(0, 120),
              sections: [{ heading: 'Open loops', text: body }],
            });
            const row = appendRow(
              chat.id,
              'card',
              { type: 'card', card: 'a2ui', messages: [{ surfaceUpdate: surface.surfaceUpdate }, { beginRendering: surface.beginRendering }] },
              { unread: true },
            );
            let notificationId: string | null = null;
            if (decision.delivery === 'notification') {
              const n = notify({
                kind: 'agent',
                title: headline,
                text: nudgeable.map((l) => l.title).join(' · ').slice(0, 260),
                priority: 'normal',
                agentId: agent.id,
                chatId: chat.id,
                category: 'kano.loop',
                metadata: {
                  proactiveCategory: 'open_loop',
                  loopId: nudgeable[0].id,
                  loopIds: nudgeable.map((l) => l.id),
                },
              });
              notificationId = n.id;
            }
            for (const l of nudgeable) markLoopNudged(l.id, ts);
            recordProactiveSignal({
              category: 'open_loop',
              dedupeKey,
              title: headline,
              summary: body.slice(0, 400),
              chatId: chat.id,
              rowSeq: row.seq,
              notificationId,
              deliveredVia: decision.delivery,
              metadata: { loopIds: nudgeable.map((l) => l.id) },
              createdAt: ts,
            });
            loopsNudged = nudgeable.length;
            attention.dailyInterruptsUsed++;
          }
        }
      }
    }

    // Stage 2F: Silent Overnight / Away Goal Prep (strictly Vault-only when quiet/idle)
    const isQuietOrAway = attention.quietHours || (attention.idleSeconds !== null && attention.idleSeconds >= 3600);
    if (isQuietOrAway || reason === 'overnight') {
      goalPrepsSaved = await maybePrepareOvernightGoalNote(ts, deps.skipLlmPolish);
    }

    const finalReady = getReadySnapshot(ts);
    const summary: PulseSummary = {
      ranAt: ts,
      reason,
      calendarEvents: state.upcomingEvents.length,
      remindersSynced,
      mailChecked,
      meetingBriefsPrepared,
      morningBriefSent,
      loopsNudged,
      goalPrepsSaved,
      draftsPrepared,
      followupsTriggered,
      followupsResolved,
      debriefsPrompted,
      correlationsFound,
      ready: finalReady,
    };
    state.lastPulseAt = ts;
    state.lastSummary = summary;
    if (meetingBriefsPrepared || morningBriefSent || loopsNudged || draftsPrepared || followupsTriggered || debriefsPrompted) {
      hub.emit({ type: 'changed', what: 'proactive' });
    }
    return summary;
  } catch (e: any) {
    log.warn('proactive', `pulse (${reason}) failed: ${e?.message ?? e}`);
    let safeReady: ReadySnapshot;
    try {
      safeReady = getReadySnapshot(ts);
    } catch {
      safeReady = {
        pendingApprovals: 0, pendingDrafts: 0, pendingProposals: 0, tasksNeedingInput: 0,
        overdueLoops: 0, dueSoonLoops: 0, readyPatterns: 0, unreadUrgentMail: 0,
        pendingStagedActions: 0, activeFollowups: 0,
      };
    }
    const fallback: PulseSummary = {
      ranAt: ts, reason, skipped: String(e?.message ?? e), calendarEvents: state.upcomingEvents.length,
      remindersSynced, mailChecked, meetingBriefsPrepared, morningBriefSent, loopsNudged, goalPrepsSaved,
      draftsPrepared, followupsTriggered, followupsResolved, debriefsPrompted, correlationsFound,
      ready: safeReady,
    };
    state.lastSummary = fallback;
    return fallback;
  } finally {
    pulseRunning = false;
  }
}

/**
 * Called when an SSE client connects, or when macOS fires Wake / Screen-Unlock / Focus-Exit.
 * Triggers morning briefing & held proactive checks with smart debouncing.
 */
export function onOwnerPresence(source = 'sse_connect', opts: { immediate?: boolean } = {}) {
  if (config.testMode) return;
  const ts = now();
  const prefs = getProactivePreferences();
  if (!prefs.enabled || pauseState().paused) return;

  const isBypassAfterWake = (source === 'unlock' || source === 'focus_exit') && lastPresenceSource === 'wake';
  const minCooldown = opts.immediate || ['wake', 'unlock', 'focus_exit'].includes(source) ? 45_000 : 5 * 60_000;
  if (!isBypassAfterWake && ts - state.lastPresenceCheckAt < minCooldown) return;

  const h = new Date(ts).getHours();
  const morningDue = prefs.morningBriefEnabled
    && h >= prefs.morningWindowStartHour
    && h < prefs.morningWindowEndHour
    && !hasSignal(`morning_brief:${dayStamp(ts)}`);

  const shouldRun = morningDue
    || ['wake', 'unlock', 'focus_exit'].includes(source)
    || !state.lastPulseAt
    || ts - state.lastPulseAt >= 15 * 60_000;

  if (!shouldRun) return;
  state.lastPresenceCheckAt = ts;
  lastPresenceSource = source;

  if (presenceTimer) {
    clearTimeout(presenceTimer);
    presenceTimer = null;
  }
  presenceTimer = setTimeout(() => {
    presenceTimer = null;
    void runProactivePulse(morningDue && source === 'sse_connect' ? 'owner_active' : source);
  }, opts.immediate ? 800 : 2500);
  presenceTimer.unref?.();
}

const PULSE_INTERVAL_MS = 15 * 60_000;

export function startProactiveEngine() {
  stopProactiveEngine();
  if (config.testMode) return;
  bootDelayTimer = setTimeout(() => {
    bootDelayTimer = null;
    void runProactivePulse('boot');
    pulseTimer = setInterval(() => {
      void runProactivePulse('scheduled');
    }, PULSE_INTERVAL_MS);
    pulseTimer.unref?.();
  }, 45_000);
  bootDelayTimer.unref?.();
}

export function stopProactiveEngine() {
  if (bootDelayTimer) {
    clearTimeout(bootDelayTimer);
    bootDelayTimer = null;
  }
  if (pulseTimer) {
    clearInterval(pulseTimer);
    pulseTimer = null;
  }
  if (presenceTimer) {
    clearTimeout(presenceTimer);
    presenceTimer = null;
  }
}
