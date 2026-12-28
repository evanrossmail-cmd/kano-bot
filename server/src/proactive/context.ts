import { config } from '../config.js';
import { now } from '../db.js';
import { isChatPrivate } from '../memory/policies.js';
import { getProactivePreferences, markChatSignalsEngaged, recordProactiveFeedback } from './attention.js';
import { dueOpenLoops, extractOpenLoopsFromTurn, listOpenLoops, resolveMatchingLoopsForSentEmail } from './open-loops.js';
import { listWorkflowPatterns, observeWorkflowPrompt } from './patterns.js';
import { getPulseState, getReadySnapshot } from './pulse.js';
import { plural } from '../activity.js';

function shortTime(ms: number): string {
  try {
    return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: config.timezone }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(11, 16);
  }
}

function shortDue(dueAt: number, ts: number): string {
  const diffH = Math.round((dueAt - ts) / 3600_000);
  if (diffH < -24) return `${Math.abs(Math.round(diffH / 24))}d overdue`;
  if (diffH < 0) return `${Math.abs(diffH)}h overdue`;
  if (diffH < 24) return `due in ${Math.max(1, diffH)}h`;
  return `due in ${Math.round(diffH / 24)}d`;
}

/**
 * Pure local (<2ms, zero network/JXA) proactive radar snapshot injected into <kano_turn>.
 * Strictly capped to ~1400 chars so prompt caching & token usage stay tiny.
 */
export function buildPreTurnProactiveContext(agentId: string, chatId: string, ts = now()): string {
  const prefs = getProactivePreferences();
  if (!prefs.enabled) return '';

  const lines: string[] = [];
  const pulse = getPulseState();

  // 1. Meetings starting in the next 3 hours OR ended in the last 45 minutes (post-meeting capture!)
  const soonMeetings = pulse.upcomingEvents.filter((e) => !e.allDay && e.startMs >= ts && e.startMs <= ts + 3 * 3600_000).slice(0, 3);
  const justEnded = pulse.upcomingEvents.filter((e) => !e.allDay && e.endMs <= ts && ts - e.endMs <= 45 * 60_000).slice(0, 2);
  const activeMeeting = pulse.upcomingEvents.find((e) => !e.allDay && e.startMs <= ts && e.endMs > ts);

  if (activeMeeting) {
    lines.push(`Now in meeting: "${activeMeeting.title}" (until ${shortTime(activeMeeting.endMs)})`);
  }
  if (soonMeetings.length) {
    lines.push(
      `Upcoming (<3h): ${soonMeetings.map((e) => `${shortTime(e.startMs)} "${e.title}"`).join('; ')}`,
    );
  }
  if (justEnded.length) {
    lines.push(
      `Just wrapped (<45m ago): ${justEnded.map((e) => `"${e.title}" (${Math.max(1, Math.round((ts - e.endMs) / 60_000))}m ago)`).join('; ')} — offer to capture notes/action items if relevant`,
    );
  }

  // 2. Open loops (overdue / due soon / top active)
  const { overdue, dueSoon } = dueOpenLoops(48 * 3600_000, ts);
  const topLoops = [
    ...overdue.slice(0, 3),
    ...dueSoon.filter((l) => !overdue.some((o) => o.id === l.id)).slice(0, 2),
  ];
  if (!topLoops.length) {
    topLoops.push(...listOpenLoops({ status: 'open', agentId, limit: 3 }));
  }
  if (topLoops.length) {
    lines.push(
      'Open loops: '
      + topLoops
        .slice(0, 5)
        .map((l) => `[${l.id}|${l.kind}${l.dueAt ? `|${shortDue(l.dueAt, ts)}` : ''}] ${l.title.slice(0, 75)}`)
        .join('; '),
    );
  }

  // 3. Unified "Ready for You" counts
  const ready = getReadySnapshot(ts);
  const readyParts: string[] = [];
  if (ready.pendingStagedActions) readyParts.push(plural(ready.pendingStagedActions, 'staged action'));
  if (ready.pendingDrafts) readyParts.push(plural(ready.pendingDrafts, 'email draft'));
  if (ready.pendingApprovals) readyParts.push(plural(ready.pendingApprovals, 'approval'));
  if (ready.tasksNeedingInput) readyParts.push(`${plural(ready.tasksNeedingInput, 'task')} needing input`);
  if (ready.pendingProposals) readyParts.push(plural(ready.pendingProposals, 'Brain proposal'));
  if (ready.unreadUrgentMail) readyParts.push(plural(ready.unreadUrgentMail, 'urgent unread email'));
  if (ready.activeFollowups) readyParts.push(plural(ready.activeFollowups, 'active follow-up watcher'));
  if (readyParts.length) {
    lines.push(`Ready for owner: ${readyParts.join(', ')}`);
  }

  // 4. Cross-source entity correlations (Calendar ↔ Mail ↔ Open Loops)
  if (pulse.correlations.length) {
    lines.push(
      `Cross-source links: ${pulse.correlations.slice(0, 2).map((c) => c.headline.slice(0, 120)).join('; ')}`,
    );
  }

  // 5. Detected repeated workflow patterns ready to automate
  if (prefs.workflowSuggestionsEnabled) {
    const patterns = listWorkflowPatterns({ status: 'ready', limit: 2 });
    if (patterns.length) {
      lines.push(
        `Repeated workflow spotted: "${patterns[0].samplePrompt.slice(0, 80)}" (${patterns[0].occurrences}x → could become a ${patterns[0].suggestedKind}${patterns[0].suggestedSchedule ? ` at "${patterns[0].suggestedSchedule}"` : ''})`,
      );
    }
  }

  // Always record implicit positive engagement if the owner is actively replying in a chat that recently received a proactive signal
  if (chatId) {
    try { markChatSignalsEngaged(chatId, 20 * 60_000, ts); } catch { /* non-fatal */ }
  }

  if (!lines.length) return '';

  const body = lines.join('\n').slice(0, 1400);
  return `<proactive_context>\n${body}\n</proactive_context>`;
}

/**
 * Post-turn zero-LLM observer wired alongside schedulePostTurnRetention:
 *  - Extracts commitments / waiting-on items / deadlines and auto-resolves completed loops
 *  - Mines repeated workflow patterns for future automation suggestions
 * Strictly respects private chats.
 */
export function observeCompletedTurn(params: {
  agentId: string;
  chatId: string;
  runId: string;
  userText: string;
  assistantText: string;
}) {
  if (isChatPrivate(params.chatId)) return;
  try {
    extractOpenLoopsFromTurn({
      agentId: params.agentId,
      chatId: params.chatId,
      runId: params.runId,
      userText: params.userText,
      assistantText: params.assistantText,
    });
  } catch { /* non-fatal */ }
  try {
    observeWorkflowPrompt({
      chatId: params.chatId,
      userText: params.userText,
    });
  } catch { /* non-fatal */ }
}

/** Hook from drafts.ts when an email draft is sent. */
export function onEmailDraftSent(draft: { to: string[]; subject: string; body: string }) {
  try {
    const resolved = resolveMatchingLoopsForSentEmail(draft);
    if (resolved.length > 0) recordProactiveFeedback('open_loop', 'approved');
  } catch { /* non-fatal */ }
}

/** Hook from drafts.ts when an email draft is discarded. */
export function onEmailDraftDiscarded() {
  try {
    recordProactiveFeedback('mail_triage', 'dismissed');
  } catch { /* non-fatal */ }
}

/** Hook from librarian/index.ts when a proposal is approved or rejected. */
export function onLibrarianProposalResolved(approved: boolean) {
  try {
    recordProactiveFeedback('ready_digest', approved ? 'approved' : 'dismissed');
  } catch { /* non-fatal */ }
}
