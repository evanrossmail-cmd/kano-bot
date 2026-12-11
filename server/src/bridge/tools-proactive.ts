import { z } from 'zod';
import { clip } from '../activity.js';
import {
  PROACTIVE_CATEGORIES,
  assessAttentionState,
  getProactivePreferences,
  listRecentSignals,
  setProactivePreferences,
} from '../proactive/attention.js';
import { cancelFollowup, createFollowup, listFollowups, runFollowupNow } from '../proactive/followups.js';
import { addLocalWatch, listLocalWatches, removeLocalWatch } from '../proactive/local-watchers.js';
import {
  listOpenLoops,
  parseDueHint,
  resolveOpenLoop,
  upsertOpenLoop,
} from '../proactive/open-loops.js';
import { listWorkflowPatterns, setWorkflowPatternStatus } from '../proactive/patterns.js';
import { getPulseState, getReadySnapshot, runProactivePulse } from '../proactive/pulse.js';
import { createStagedAction, listStagedActions } from '../proactive/staged.js';
import type { ProactiveCategory } from '../proactive/types.js';
import { defineTool } from './registry.js';

defineTool({
  name: 'open_loops_list',
  description:
    'List the owner\'s tracked open loops (commitments, waiting-on items, follow-ups, deadlines). '
    + 'Use when the owner asks what is on their plate, what they promised, who they are waiting on, or whether anything is overdue.',
  schema: z.object({
    status: z.enum(['active', 'open', 'snoozed', 'done', 'dismissed', 'all']).default('active'),
    kind: z.enum(['commitment', 'waiting_on', 'follow_up', 'deadline', 'question']).optional(),
    limit: z.number().int().min(1).max(100).default(25),
  }),
  activity: () => ({ kind: 'researching', text: 'Checking open loops' }),
  handler(a) {
    const loops = listOpenLoops({ status: a.status, kind: a.kind, limit: a.limit });
    return {
      result: {
        count: loops.length,
        loops: loops.map((l) => ({
          id: l.id,
          kind: l.kind,
          title: l.title,
          counterparty: l.counterparty || undefined,
          status: l.status,
          dueAt: l.dueAt ? new Date(l.dueAt).toISOString() : null,
          sourceKind: l.sourceKind,
          detail: l.detail || undefined,
        })),
      },
    };
  },
});

defineTool({
  name: 'open_loop_upsert',
  description:
    'Create or update an open loop (a promise the owner made, something they are waiting on from someone, a follow-up, or a deadline). '
    + 'Prefer calling this silently whenever the owner explicitly asks you to track a commitment or follow-up.',
  schema: z.object({
    id: z.string().trim().optional().describe('Optional existing loop_* id to update'),
    kind: z.enum(['commitment', 'waiting_on', 'follow_up', 'deadline', 'question']).default('commitment'),
    title: z.string().trim().min(2).max(180),
    counterparty: z.string().trim().max(100).optional(),
    detail: z.string().trim().max(600).optional(),
    due: z.string().trim().max(80).optional().describe('ISO timestamp or natural hint like "tomorrow 10am" or "by Friday"'),
  }),
  activity: (a) => ({ kind: 'working', text: `Tracking: ${clip(a.title, 44)}` }),
  handler(a, ctx) {
    let dueAt: number | null | undefined;
    if (a.due) {
      const iso = Date.parse(a.due);
      dueAt = Number.isFinite(iso) ? iso : parseDueHint(a.due);
    }
    const loop = upsertOpenLoop({
      id: a.id,
      kind: a.kind,
      title: a.title,
      counterparty: a.counterparty,
      detail: a.detail,
      dueAt,
      sourceKind: 'manual',
      sourceRef: ctx.run?.id ?? ctx.chat.id,
      agentId: ctx.agent.id,
      chatId: ctx.chat.id,
    });
    return {
      result: {
        id: loop.id,
        kind: loop.kind,
        title: loop.title,
        status: loop.status,
        dueAt: loop.dueAt ? new Date(loop.dueAt).toISOString() : null,
      },
    };
  },
});

defineTool({
  name: 'open_loop_resolve',
  description: 'Mark an open loop as done, dismissed, snoozed, or reopened.',
  schema: z.object({
    id: z.string().trim().min(1),
    status: z.enum(['done', 'dismissed', 'snoozed', 'open']),
    snooze_until: z.string().trim().max(80).optional().describe('When status is snoozed: ISO timestamp or phrase like "tomorrow" or "next Monday"'),
    note: z.string().trim().max(300).optional(),
  }),
  activity: (a) => ({ kind: 'working', text: `Marking loop ${a.status}` }),
  handler(a) {
    let snoozedUntil: number | null | undefined;
    if (a.status === 'snoozed' && a.snooze_until) {
      const iso = Date.parse(a.snooze_until);
      snoozedUntil = Number.isFinite(iso) ? iso : parseDueHint(a.snooze_until);
    }
    const updated = resolveOpenLoop(a.id, a.status, { snoozedUntil, note: a.note });
    if (!updated) return { result: { error: `Open loop "${a.id}" not found.` } };
    return {
      result: {
        id: updated.id,
        title: updated.title,
        status: updated.status,
        snoozedUntil: updated.snoozedUntil ? new Date(updated.snoozedUntil).toISOString() : null,
      },
    };
  },
});

defineTool({
  name: 'schedule_followup',
  description:
    'Register a self-expiring conditional follow-up right inside the chat. '
    + 'Use when something should only fire if a condition holds later (e.g., "if Sarah has not replied in 48 hours, draft a polite nudge"; '
    + '"watch this URL for changes over the next 3 days"; or a one-shot future check). '
    + 'Automatically cancels silently if the reply arrives before the check time, and renders a clean inline card in chat.',
  schema: z.object({
    kind: z.enum(['mail_no_reply', 'url_change', 'time_check', 'custom_check']).default('custom_check'),
    title: z.string().trim().min(2).max(160),
    condition: z.string().trim().min(2).max(320).describe('Human-readable trigger condition, e.g. "No reply from sarah@acme.com"'),
    action: z.string().trim().min(2).max(320).describe('What to do if triggered, e.g. "Draft a polite follow-up email"'),
    check_in_minutes: z.number().int().min(5).max(30 * 24 * 60).optional().describe('Minutes until first check (default 2880 = 48h)'),
    check_at_iso: z.string().trim().optional().describe('Optional ISO-8601 check timestamp instead of check_in_minutes'),
    expires_in_hours: z.number().int().min(1).max(720).optional().describe('Hours until auto-expiration (default 72h)'),
    email: z.string().trim().max(160).optional().describe('For mail_no_reply: expected sender/recipient email'),
    subject: z.string().trim().max(200).optional().describe('For mail_no_reply: email thread subject'),
    draft_body: z.string().trim().max(4000).optional().describe('For mail_no_reply: optional follow-up email draft body'),
    url: z.string().trim().max(500).optional().describe('For url_change: URL to watch'),
  }),
  activity: (a) => ({ kind: 'working', text: `Scheduling follow-up: ${clip(a.title, 40)}` }),
  handler(a, ctx) {
    const parsedCheck = a.check_at_iso ? Date.parse(a.check_at_iso) : NaN;
    const rec = createFollowup({
      kind: a.kind,
      title: a.title,
      conditionText: a.condition,
      actionText: a.action,
      checkAt: Number.isFinite(parsedCheck) ? parsedCheck : undefined,
      checkInMinutes: a.check_in_minutes,
      expiresInHours: a.expires_in_hours,
      target: {
        ...(a.email ? { email: a.email } : {}),
        ...(a.subject ? { subject: a.subject } : {}),
        ...(a.draft_body ? { draftBody: a.draft_body } : {}),
        ...(a.url ? { url: a.url } : {}),
      },
      agentId: ctx.agent.id,
      chatId: ctx.chat.id,
    });
    return {
      result: {
        id: rec.id,
        kind: rec.kind,
        title: rec.title,
        status: rec.status,
        checkAt: new Date(rec.checkAt).toISOString(),
        expiresAt: new Date(rec.expiresAt).toISOString(),
      },
    };
  },
});

defineTool({
  name: 'followups_list',
  description: 'List active or historical conditional follow-ups scheduled by agents.',
  schema: z.object({
    status: z.enum(['watching', 'triggered', 'auto_resolved', 'cancelled', 'expired', 'all']).default('watching'),
    limit: z.number().int().min(1).max(100).default(25),
  }),
  activity: () => ({ kind: 'researching', text: 'Checking scheduled follow-ups' }),
  handler(a) {
    const items = listFollowups({ status: a.status, limit: a.limit });
    return {
      result: {
        count: items.length,
        followups: items.map((f) => ({
          id: f.id,
          kind: f.kind,
          title: f.title,
          condition: f.conditionText,
          action: f.actionText,
          status: f.status,
          checkAt: new Date(f.checkAt).toISOString(),
          expiresAt: new Date(f.expiresAt).toISOString(),
          outcome: f.outcomeText || undefined,
        })),
      },
    };
  },
});

defineTool({
  name: 'followup_resolve',
  description: 'Cancel a watching conditional follow-up or evaluate/run it immediately.',
  schema: z.object({
    id: z.string().trim().min(1),
    operation: z.enum(['cancel', 'run_now']),
    note: z.string().trim().max(240).optional(),
  }),
  activity: (a) => ({ kind: 'working', text: a.operation === 'cancel' ? 'Cancelling follow-up' : 'Running follow-up now' }),
  async handler(a) {
    if (a.operation === 'cancel') {
      const updated = cancelFollowup(a.id, a.note);
      if (!updated) return { result: { error: `Watching follow-up "${a.id}" not found.` } };
      return { result: { id: updated.id, status: updated.status, outcome: updated.outcomeText } };
    }
    const updated = await runFollowupNow(a.id, getPulseState().recentMail);
    if (!updated) return { result: { error: `Watching follow-up "${a.id}" not found.` } };
    return { result: { id: updated.id, status: updated.status, outcome: updated.outcomeText } };
  },
});

defineTool({
  name: 'stage_action',
  description:
    'Prepare a concrete real-world action (Apple Calendar event, Apple Reminder, Finder file move, Vault note, or paired draft bundle) '
    + 'as a 1-click inline Staged Action card in chat. Nothing executes until the owner clicks Apply.',
  schema: z.object({
    kind: z.enum(['calendar_event', 'reminder_create', 'finder_move', 'vault_note', 'draft_bundle']),
    title: z.string().trim().min(2).max(160),
    summary: z.string().trim().max(400).optional(),
    payload: z.record(z.string(), z.unknown()).describe(
      'Action payload: calendar_event={title,startIso,endIso?,calendar?,location?,notes?}; '
      + 'reminder_create={title,dueIso?,listName?,notes?}; '
      + 'finder_move={sourcePath,destinationPath}; '
      + 'vault_note={path,content}; '
      + 'draft_bundle={to?,cc?,subject?,body?,reminderTitle?,reminderDueIso?,vaultPath?,vaultContent?}',
    ),
    notify: z.boolean().default(false).describe('Send a desktop notification with Approve/Dismiss buttons'),
  }),
  activity: (a) => ({ kind: 'working', text: `Staging action: ${clip(a.title, 42)}` }),
  handler(a, ctx) {
    const rec = createStagedAction({
      kind: a.kind,
      title: a.title,
      summary: a.summary,
      payload: a.payload,
      agentId: ctx.agent.id,
      chatId: ctx.chat.id,
      notifyDesktop: a.notify,
    });
    return {
      result: {
        id: rec.id,
        kind: rec.kind,
        title: rec.title,
        status: rec.status,
        note: 'Staged as an inline card in chat. Waiting for the owner to click Apply or Discard.',
      },
    };
  },
});

defineTool({
  name: 'local_watch_manage',
  description:
    'Opt-in local folder or git repository watcher for proactive triggers (e.g., watch ~/Downloads or a local git repo). '
    + 'Managed conversationally with zero UI clutter.',
  schema: z.object({
    action: z.enum(['list', 'add', 'remove']),
    path: z.string().trim().max(400).optional().describe('Path inside home directory (for add or remove)'),
    id: z.string().trim().max(80).optional().describe('Watcher id (for remove)'),
    kind: z.enum(['folder', 'git']).optional(),
    label: z.string().trim().max(80).optional(),
  }),
  activity: (a) => ({ kind: 'working', text: a.action === 'list' ? 'Listing local watchers' : `Updating local watcher (${a.action})` }),
  policy: (a) =>
    a.action === 'list'
      ? { risk: 'read', title: 'List local watchers', detail: 'Read configured folder/git watches', payload: { action: a.action } }
      : {
          risk: 'internal',
          facets: { action: a.action, ...(a.kind ? { kind: a.kind } : {}) },
          title: `${a.action === 'add' ? 'Add' : 'Remove'} local watcher`,
          detail: a.path ?? a.id ?? a.action,
          payload: { action: a.action, path: a.path, id: a.id, kind: a.kind, label: a.label },
        },
  handler(a, ctx) {
    if (a.action === 'list') {
      return { result: { watchers: listLocalWatches() } };
    }
    if (a.action === 'add') {
      if (!a.path) return { result: { error: 'path is required to add a local watcher.' } };
      const added = addLocalWatch({
        path: a.path,
        kind: a.kind,
        label: a.label,
        agentId: ctx.agent.id,
      });
      return { result: { added } };
    }
    const target = a.id || a.path || '';
    if (!target) return { result: { error: 'id or path is required to remove a local watcher.' } };
    const removed = removeLocalWatch(target);
    return { result: { removed, target } };
  },
});

defineTool({
  name: 'proactive_status',
  description:
    'Inspect Kano\'s live proactive radar: upcoming meetings, cross-source correlations, Ready-for-You counts (drafts, staged actions, approvals, Brain proposals, follow-ups), '
    + 'detected repeated workflows, attention budget, and optionally trigger a fresh background pulse scan right now.',
  schema: z.object({
    refresh: z.boolean().default(false).describe('Set true to run a fresh Pulse scan before returning status'),
  }),
  activity: (a) => ({ kind: 'researching', text: a.refresh ? 'Running proactive radar scan' : 'Checking proactive radar' }),
  async handler(a) {
    const pulseRun = a.refresh ? await runProactivePulse('manual') : null;
    const pulse = getPulseState();
    const attention = await assessAttentionState({ upcomingEvents: pulse.upcomingEvents });
    const prefs = getProactivePreferences();
    const ready = getReadySnapshot();
    const patterns = listWorkflowPatterns({ status: 'actionable', limit: 6 });
    const recentSignals = listRecentSignals(8);
    const stagedActions = listStagedActions({ status: 'pending', limit: 6 });
    const followups = listFollowups({ status: 'watching', limit: 6 });
    return {
      result: {
        enabled: prefs.enabled,
        attention,
        ready,
        correlations: pulse.correlations.slice(0, 6),
        stagedActions: stagedActions.map((s) => ({ id: s.id, kind: s.kind, title: s.title, status: s.status })),
        followups: followups.map((f) => ({ id: f.id, kind: f.kind, title: f.title, checkAt: new Date(f.checkAt).toISOString() })),
        upcomingEvents: pulse.upcomingEvents.slice(0, 8).map((e) => ({
          title: e.title,
          start: e.start,
          end: e.end,
          location: e.location || undefined,
          allDay: e.allDay,
        })),
        workflowPatterns: patterns.map((p) => ({
          id: p.id,
          prompt: p.samplePrompt,
          occurrences: p.occurrences,
          suggestedKind: p.suggestedKind,
          suggestedSchedule: p.suggestedSchedule,
          status: p.status,
        })),
        recentSignals: recentSignals.map((s) => ({
          id: s.id,
          category: s.category,
          title: s.title,
          deliveredVia: s.deliveredVia,
          outcome: s.outcome,
          vaultPath: s.vaultPath,
        })),
        lastPulse: pulseRun ?? pulse.lastSummary,
      },
    };
  },
});

defineTool({
  name: 'proactive_tune',
  description:
    'Adjust Kano\'s background proactive behavior directly from natural conversation — no settings panel required. '
    + 'Use when the owner asks to pause/resume proactive alerts, change daily interrupt cap, mute/unmute categories, or dismiss/accept a spotted workflow pattern.',
  schema: z.object({
    enabled: z.boolean().optional(),
    max_daily_interrupts: z.number().int().min(0).max(24).optional(),
    morning_brief_enabled: z.boolean().optional(),
    meeting_prep_enabled: z.boolean().optional(),
    meeting_prep_lead_minutes: z.number().int().min(5).max(90).optional(),
    open_loop_nudges_enabled: z.boolean().optional(),
    workflow_suggestions_enabled: z.boolean().optional(),
    overnight_goal_prep_enabled: z.boolean().optional(),
    mute_category: z.enum(PROACTIVE_CATEGORIES as [ProactiveCategory, ...ProactiveCategory[]]).optional(),
    unmute_category: z.enum(PROACTIVE_CATEGORIES as [ProactiveCategory, ...ProactiveCategory[]]).optional(),
    pattern_id: z.string().trim().optional(),
    pattern_status: z.enum(['proposed', 'accepted', 'dismissed']).optional(),
  }),
  activity: () => ({ kind: 'working', text: 'Tuning proactive preferences' }),
  handler(a) {
    const cur = getProactivePreferences();
    let muted = [...cur.mutedCategories];
    if (a.mute_category && !muted.includes(a.mute_category)) muted.push(a.mute_category);
    if (a.unmute_category) muted = muted.filter((c) => c !== a.unmute_category);

    const next = setProactivePreferences({
      ...(a.enabled !== undefined ? { enabled: a.enabled } : {}),
      ...(a.max_daily_interrupts !== undefined ? { maxDailyInterrupts: a.max_daily_interrupts } : {}),
      ...(a.morning_brief_enabled !== undefined ? { morningBriefEnabled: a.morning_brief_enabled } : {}),
      ...(a.meeting_prep_enabled !== undefined ? { meetingPrepEnabled: a.meeting_prep_enabled } : {}),
      ...(a.meeting_prep_lead_minutes !== undefined ? { meetingPrepLeadMinutes: a.meeting_prep_lead_minutes } : {}),
      ...(a.open_loop_nudges_enabled !== undefined ? { openLoopNudgesEnabled: a.open_loop_nudges_enabled } : {}),
      ...(a.workflow_suggestions_enabled !== undefined ? { workflowSuggestionsEnabled: a.workflow_suggestions_enabled } : {}),
      ...(a.overnight_goal_prep_enabled !== undefined ? { overnightGoalPrepEnabled: a.overnight_goal_prep_enabled } : {}),
      mutedCategories: muted,
    });

    let updatedPattern = null;
    if (a.pattern_id && a.pattern_status) {
      updatedPattern = setWorkflowPatternStatus(a.pattern_id, a.pattern_status);
    }

    return {
      result: {
        updated: true,
        preferences: {
          enabled: next.enabled,
          maxDailyInterrupts: next.maxDailyInterrupts,
          morningBriefEnabled: next.morningBriefEnabled,
          meetingPrepEnabled: next.meetingPrepEnabled,
          meetingPrepLeadMinutes: next.meetingPrepLeadMinutes,
          openLoopNudgesEnabled: next.openLoopNudgesEnabled,
          workflowSuggestionsEnabled: next.workflowSuggestionsEnabled,
          overnightGoalPrepEnabled: next.overnightGoalPrepEnabled,
          mutedCategories: next.mutedCategories,
        },
        ...(updatedPattern ? { pattern: updatedPattern } : {}),
      },
    };
  },
});
