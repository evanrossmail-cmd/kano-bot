import { getAgentCore, mainAgent } from '../agents.js';
import { appendRow, ensureMainChat } from '../chats.js';
import { db, now } from '../db.js';
import { discardDraft } from '../drafts.js';
import { OWNER } from '../history.js';
import { hub } from '../lib/hub.js';
import { markNotificationsRead } from '../notifications.js';
import { resolveApproval } from '../policy.js';
import { hermesRunIdOf } from '../runs.js';
import { readVaultNote, writeVaultNote } from '../vault-notes.js';
import { PROACTIVE_CATEGORIES, recordProactiveFeedback } from './attention.js';
import { cancelFollowup, snoozeFollowup } from './followups.js';
import { extractOpenLoopsFromTurn, getOpenLoop, resolveOpenLoop } from './open-loops.js';
import { applyStagedAction, discardStagedAction } from './staged.js';
import type { ProactiveCategory } from './types.js';

export interface NotificationActionInput {
  action: 'approve' | 'snooze' | 'dismiss' | 'capture_note' | 'engaged';
  notificationId?: string;
  signalId?: string;
  proactiveCategory?: string;
  approvalId?: string;
  stagedActionId?: string;
  draftId?: string;
  loopId?: string;
  followupId?: string;
  chatId?: string;
  agentId?: string;
  meetingTitle?: string;
  vaultPath?: string;
  noteText?: string;
  snoozeMinutes?: number;
}

export interface NotificationActionResult {
  ok: boolean;
  action: string;
  message: string;
  loopsCreated?: number;
  vaultPath?: string;
}

function asCategory(raw?: string): ProactiveCategory | null {
  if (!raw) return null;
  return PROACTIVE_CATEGORIES.includes(raw as ProactiveCategory) ? (raw as ProactiveCategory) : null;
}

function dayStamp(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function safeSegment(s: string): string {
  return s
    .replace(/[\\/:*?"<>|#[\]^`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 64) || 'Meeting';
}

function resolveLinkedSignal(input: NotificationActionInput): { signalId?: string; category: ProactiveCategory | null } {
  let signalId = input.signalId || undefined;
  let category = asCategory(input.proactiveCategory);
  if (!signalId && input.notificationId) {
    try {
      const row = db.prepare('SELECT id, category FROM proactive_signals WHERE notification_id=? LIMIT 1').get(input.notificationId) as { id?: string; category?: string } | undefined;
      if (row?.id) signalId = row.id;
      if (!category && row?.category) category = asCategory(row.category);
    } catch { /* ignore */ }
  }
  return { signalId, category };
}

/** One banner can stand for several commitments, and its buttons are for all of them that are still open. */
function linkedLoops(loopId: string | undefined, signalId: string | undefined): string[] {
  if (!loopId) return [];
  let ids = [loopId];
  try {
    const row = signalId ? (db.prepare('SELECT metadata_json FROM proactive_signals WHERE id=?').get(signalId) as { metadata_json: string } | undefined) : undefined;
    const all = JSON.parse(row?.metadata_json || '{}').loopIds;
    if (Array.isArray(all) && all.includes(loopId)) ids = all.map(String);
  } catch { /* just the one it names */ }
  return ids.filter((id) => ['open', 'snoozed'].includes(getOpenLoop(id)?.status ?? ''));
}

/**
 * Handles background & foreground action callbacks from native macOS notification banners
 * (Approve, Snooze 2h, Dismiss, Save Note inline reply, Open/Engage).
 * Automatically settles linked proactive_signals and updates adaptive taste weights once.
 */
export async function handleNotificationAction(input: NotificationActionInput): Promise<NotificationActionResult> {
  const ts = now();
  const { signalId, category: cat } = resolveLinkedSignal(input);
  const loopIds = linkedLoops(input.loopId, signalId);

  if (input.notificationId) {
    try { markNotificationsRead([input.notificationId]); } catch { /* ignore */ }
  }

  if (input.action === 'engaged') {
    if (cat) recordProactiveFeedback(cat, 'engaged', signalId);
    return { ok: true, action: 'engaged', message: 'Recorded engagement.' };
  }

  if (input.action === 'dismiss') {
    let acted = false;
    if (input.stagedActionId) {
      acted = !!discardStagedAction(input.stagedActionId, { skipFeedback: true }) || acted;
    }
    if (input.draftId) {
      acted = !!discardDraft(input.draftId, { skipFeedback: true }) || acted;
    }
    if (input.followupId) {
      acted = !!cancelFollowup(input.followupId, 'Dismissed from notification banner.', { skipFeedback: true }) || acted;
    }
    for (const id of loopIds) acted = !!resolveOpenLoop(id, 'dismissed') || acted;
    const feedbackCat = cat
      ?? (input.stagedActionId ? 'staged_action' : input.followupId ? 'followup' : input.draftId ? 'mail_triage' : input.loopId ? 'open_loop' : null);
    if (feedbackCat && (acted || signalId || cat)) {
      recordProactiveFeedback(feedbackCat, 'dismissed', signalId);
    }
    hub.emit({ type: 'changed', what: 'proactive' });
    return { ok: true, action: 'dismiss', message: 'Dismissed and tuned proactive quietness.' };
  }

  if (input.action === 'snooze') {
    const mins = Math.max(15, Math.min(24 * 60, input.snoozeMinutes ?? 120));
    const until = ts + mins * 60_000;
    let snoozedAny = false;
    for (const id of loopIds) snoozedAny = !!resolveOpenLoop(id, 'snoozed', { snoozedUntil: until }) || snoozedAny;
    if (input.followupId) {
      snoozedAny = !!snoozeFollowup(input.followupId, mins * 60_000) || snoozedAny;
    }
    if (signalId && cat) {
      // Mark the banner notification as engaged/handled so it isn't penalized as ignored later
      db.prepare("UPDATE proactive_signals SET outcome='engaged', resolved_at=? WHERE id=? AND outcome='pending'").run(ts, signalId);
    }
    hub.emit({ type: 'changed', what: 'proactive' });
    return {
      ok: true,
      action: 'snooze',
      message: snoozedAny ? `Snoozed for ${mins} minutes.` : 'Notification quieted — item stays ready in chat.',
    };
  }

  if (input.action === 'approve') {
    if (input.stagedActionId) {
      const res = await applyStagedAction(input.stagedActionId, { skipFeedback: true });
      if (res.ok) recordProactiveFeedback(cat ?? 'staged_action', 'approved', signalId);
      return {
        ok: res.ok,
        action: 'approve',
        message: res.ok ? (res.action.resultText || 'Staged action applied.') : res.error,
      };
    }
    if (input.approvalId) {
      const res = await resolveApproval(
        input.approvalId,
        'once',
        (agentId) => getAgentCore(agentId)?.profile ?? null,
        hermesRunIdOf,
      );
      if (cat && res.ok) recordProactiveFeedback(cat, 'approved', signalId);
      return {
        ok: res.ok,
        action: 'approve',
        message: res.ok ? 'Approval granted.' : (res.error || 'Approval could not be applied.'),
      };
    }
    if (cat) recordProactiveFeedback(cat, 'approved', signalId);
    return { ok: true, action: 'approve', message: 'Approved.' };
  }

  if (input.action === 'capture_note') {
    const noteText = String(input.noteText || '').trim();
    if (!noteText) {
      return { ok: false, action: 'capture_note', message: 'Note text was empty.' };
    }
    const agent = (input.agentId ? getAgentCore(input.agentId) : null) ?? mainAgent();
    const chatId = input.chatId ?? (agent ? ensureMainChat(agent.id).id : null);
    const title = (input.meetingTitle || 'Quick Debrief').trim();
    const fallbackPath = `Briefs/${dayStamp(ts)} - ${safeSegment(title)} (Debrief).md`;
    let savedPath = input.vaultPath?.trim() || fallbackPath;

    const buildContent = (targetPath: string) => {
      const stamp = new Date(ts).toISOString();
      const existing = readVaultNote(targetPath);
      if (existing && existing.content.trim()) {
        return `${existing.content.trimEnd()}\n\n## Owner Note (${stamp})\n${noteText}\n`;
      }
      return [
        `# Debrief: ${title}`,
        '',
        `- **Captured:** ${stamp}`,
        '',
        '## Owner Note',
        noteText,
        '',
      ].join('\n');
    };

    let vaultSaved = false;
    try {
      writeVaultNote(savedPath, buildContent(savedPath), OWNER, { reason: `Post-meeting debrief note for ${title}` });
      vaultSaved = true;
    } catch {
      if (savedPath !== fallbackPath) {
        try {
          savedPath = fallbackPath;
          writeVaultNote(savedPath, buildContent(savedPath), OWNER, { reason: `Post-meeting debrief note for ${title}` });
          vaultSaved = true;
        } catch { /* handled below */ }
      }
    }

    let loopsCreated = 0;
    if (agent && chatId) {
      const extracted = extractOpenLoopsFromTurn({
        agentId: agent.id,
        chatId,
        runId: `debrief_${ts}`,
        userText: noteText,
        nowMs: ts,
      });
      loopsCreated = extracted.created.length;
      const suffix = loopsCreated > 0 ? ` (${loopsCreated} open loop${loopsCreated === 1 ? '' : 's'} tracked)` : '';
      const locationText = vaultSaved ? `to Vault (${savedPath})` : '(Vault write failed; captured in chat)';
      appendRow(
        chatId,
        'notice',
        { type: 'notice', text: `Saved debrief for "${title}" ${locationText}${suffix}: "${noteText.slice(0, 160)}"`, tone: vaultSaved ? 'info' : 'error' },
        { unread: false },
      );
    }

    recordProactiveFeedback(cat ?? 'meeting_debrief', 'engaged', signalId);
    hub.emit({ type: 'changed', what: 'proactive' });
    return {
      ok: vaultSaved || loopsCreated > 0,
      action: 'capture_note',
      message: vaultSaved ? `Saved note to ${savedPath}.` : 'Could not write debrief note to Vault.',
      loopsCreated,
      ...(vaultSaved ? { vaultPath: savedPath } : {}),
    };
  }

  return { ok: false, action: String(input.action), message: 'Unknown notification action.' };
}
