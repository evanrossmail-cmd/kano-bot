import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { db, getSetting, now, setSetting } from '../db.js';
import { hub } from '../lib/hub.js';
import { newId } from '../lib/ids.js';
import { getNotificationPreferences, isInQuietHours, listPushDevices } from '../notifications.js';
import type {
  AttentionState,
  CachedCalendarEvent,
  ProactiveCategory,
  ProactiveDelivery,
  ProactiveOutcome,
  ProactivePreferences,
  ProactiveSignal,
  ProactiveUrgency,
} from './types.js';

const execFileAsync = promisify(execFile);

export const PROACTIVE_CATEGORIES: ProactiveCategory[] = [
  'meeting_prep',
  'meeting_debrief',
  'open_loop',
  'morning_brief',
  'workflow_pattern',
  'goal_nudge',
  'mail_triage',
  'ready_digest',
  'followup',
  'staged_action',
  'local_watch',
];

const DEFAULT_WEIGHTS: Record<ProactiveCategory, number> = {
  meeting_prep: 1.0,
  meeting_debrief: 0.9,
  open_loop: 1.0,
  morning_brief: 1.0,
  workflow_pattern: 0.85,
  goal_nudge: 0.75,
  mail_triage: 0.95,
  ready_digest: 0.95,
  followup: 1.0,
  staged_action: 1.0,
  local_watch: 0.8,
};

const DEFAULT_PREFS: ProactivePreferences = {
  enabled: true,
  maxDailyInterrupts: 6,
  morningBriefEnabled: true,
  morningWindowStartHour: 6,
  morningWindowEndHour: 12,
  meetingPrepEnabled: true,
  meetingPrepLeadMinutes: 25,
  openLoopNudgesEnabled: true,
  workflowSuggestionsEnabled: true,
  overnightGoalPrepEnabled: true,
  categoryWeights: { ...DEFAULT_WEIGHTS },
  mutedCategories: [],
};

export function getProactivePreferences(): ProactivePreferences {
  const stored = getSetting<Partial<ProactivePreferences>>('proactive.prefs', {});
  const weights: Record<ProactiveCategory, number> = { ...DEFAULT_WEIGHTS };
  if (stored.categoryWeights && typeof stored.categoryWeights === 'object') {
    for (const cat of PROACTIVE_CATEGORIES) {
      const w = Number((stored.categoryWeights as any)[cat]);
      if (Number.isFinite(w)) weights[cat] = Math.min(2.0, Math.max(0.15, w));
    }
  }
  const muted = Array.isArray(stored.mutedCategories)
    ? stored.mutedCategories.filter((c): c is ProactiveCategory => PROACTIVE_CATEGORIES.includes(c as ProactiveCategory))
    : [];
  return {
    enabled: typeof stored.enabled === 'boolean' ? stored.enabled : DEFAULT_PREFS.enabled,
    maxDailyInterrupts: Number.isFinite(stored.maxDailyInterrupts) ? Math.max(0, Math.min(24, Math.round(stored.maxDailyInterrupts!))) : DEFAULT_PREFS.maxDailyInterrupts,
    morningBriefEnabled: typeof stored.morningBriefEnabled === 'boolean' ? stored.morningBriefEnabled : DEFAULT_PREFS.morningBriefEnabled,
    morningWindowStartHour: Number.isFinite(stored.morningWindowStartHour) ? Math.max(0, Math.min(23, Math.round(stored.morningWindowStartHour!))) : DEFAULT_PREFS.morningWindowStartHour,
    morningWindowEndHour: Number.isFinite(stored.morningWindowEndHour) ? Math.max(1, Math.min(24, Math.round(stored.morningWindowEndHour!))) : DEFAULT_PREFS.morningWindowEndHour,
    meetingPrepEnabled: typeof stored.meetingPrepEnabled === 'boolean' ? stored.meetingPrepEnabled : DEFAULT_PREFS.meetingPrepEnabled,
    meetingPrepLeadMinutes: Number.isFinite(stored.meetingPrepLeadMinutes) ? Math.max(5, Math.min(90, Math.round(stored.meetingPrepLeadMinutes!))) : DEFAULT_PREFS.meetingPrepLeadMinutes,
    openLoopNudgesEnabled: typeof stored.openLoopNudgesEnabled === 'boolean' ? stored.openLoopNudgesEnabled : DEFAULT_PREFS.openLoopNudgesEnabled,
    workflowSuggestionsEnabled: typeof stored.workflowSuggestionsEnabled === 'boolean' ? stored.workflowSuggestionsEnabled : DEFAULT_PREFS.workflowSuggestionsEnabled,
    overnightGoalPrepEnabled: typeof stored.overnightGoalPrepEnabled === 'boolean' ? stored.overnightGoalPrepEnabled : DEFAULT_PREFS.overnightGoalPrepEnabled,
    categoryWeights: weights,
    mutedCategories: muted,
  };
}

export function setProactivePreferences(patch: Partial<ProactivePreferences>): ProactivePreferences {
  const cur = getProactivePreferences();
  const nextWeights = { ...cur.categoryWeights };
  if (patch.categoryWeights) {
    for (const cat of PROACTIVE_CATEGORIES) {
      const w = Number((patch.categoryWeights as any)[cat]);
      if (Number.isFinite(w)) nextWeights[cat] = Math.min(2.0, Math.max(0.15, w));
    }
  }
  const next: ProactivePreferences = {
    ...cur,
    ...(typeof patch.enabled === 'boolean' ? { enabled: patch.enabled } : {}),
    ...(Number.isFinite(patch.maxDailyInterrupts) ? { maxDailyInterrupts: Math.max(0, Math.min(24, Math.round(patch.maxDailyInterrupts!))) } : {}),
    ...(typeof patch.morningBriefEnabled === 'boolean' ? { morningBriefEnabled: patch.morningBriefEnabled } : {}),
    ...(Number.isFinite(patch.morningWindowStartHour) ? { morningWindowStartHour: Math.max(0, Math.min(23, Math.round(patch.morningWindowStartHour!))) } : {}),
    ...(Number.isFinite(patch.morningWindowEndHour) ? { morningWindowEndHour: Math.max(1, Math.min(24, Math.round(patch.morningWindowEndHour!))) } : {}),
    ...(typeof patch.meetingPrepEnabled === 'boolean' ? { meetingPrepEnabled: patch.meetingPrepEnabled } : {}),
    ...(Number.isFinite(patch.meetingPrepLeadMinutes) ? { meetingPrepLeadMinutes: Math.max(5, Math.min(90, Math.round(patch.meetingPrepLeadMinutes!))) } : {}),
    ...(typeof patch.openLoopNudgesEnabled === 'boolean' ? { openLoopNudgesEnabled: patch.openLoopNudgesEnabled } : {}),
    ...(typeof patch.workflowSuggestionsEnabled === 'boolean' ? { workflowSuggestionsEnabled: patch.workflowSuggestionsEnabled } : {}),
    ...(typeof patch.overnightGoalPrepEnabled === 'boolean' ? { overnightGoalPrepEnabled: patch.overnightGoalPrepEnabled } : {}),
    categoryWeights: nextWeights,
    mutedCategories: Array.isArray(patch.mutedCategories)
      ? [...new Set(patch.mutedCategories.filter((c): c is ProactiveCategory => PROACTIVE_CATEGORIES.includes(c as ProactiveCategory)))]
      : cur.mutedCategories,
  };
  setSetting('proactive.prefs', next);
  return next;
}

// ---------- Proactive Signals Ledger ----------

function rowToSignal(r: any): ProactiveSignal {
  let metadata: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(r.metadata_json || '{}');
    if (parsed && typeof parsed === 'object') metadata = parsed;
  } catch { /* ignore */ }
  return {
    id: r.id,
    category: r.category as ProactiveCategory,
    dedupeKey: r.dedupe_key,
    title: r.title,
    summary: r.summary ?? '',
    chatId: r.chat_id ?? null,
    rowSeq: r.row_seq == null ? null : Number(r.row_seq),
    notificationId: r.notification_id ?? null,
    vaultPath: r.vault_path ?? null,
    deliveredVia: r.delivered_via as ProactiveDelivery,
    outcome: r.outcome as ProactiveOutcome,
    metadata,
    createdAt: Number(r.created_at),
    resolvedAt: r.resolved_at == null ? null : Number(r.resolved_at),
  };
}

export function hasSignal(dedupeKey: string): boolean {
  return !!db.prepare('SELECT 1 FROM proactive_signals WHERE dedupe_key=?').get(dedupeKey);
}

export function recordProactiveSignal(input: {
  category: ProactiveCategory;
  dedupeKey: string;
  title: string;
  summary?: string;
  chatId?: string | null;
  rowSeq?: number | null;
  notificationId?: string | null;
  vaultPath?: string | null;
  deliveredVia: ProactiveDelivery;
  outcome?: ProactiveOutcome;
  metadata?: Record<string, unknown>;
  createdAt?: number;
}): ProactiveSignal | null {
  const ts = input.createdAt ?? now();
  const id = newId('sig');
  const res = db.prepare(`
    INSERT OR IGNORE INTO proactive_signals(
      id, category, dedupe_key, title, summary, chat_id, row_seq, notification_id,
      vault_path, delivered_via, outcome, metadata_json, created_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    id,
    input.category,
    input.dedupeKey,
    input.title.slice(0, 180),
    (input.summary ?? '').slice(0, 800),
    input.chatId ?? null,
    input.rowSeq ?? null,
    input.notificationId ?? null,
    input.vaultPath ?? null,
    input.deliveredVia,
    input.outcome ?? (input.deliveredVia === 'silent' || input.deliveredVia === 'vault' ? 'suppressed' : 'pending'),
    JSON.stringify(input.metadata ?? {}),
    ts,
  );
  if (res.changes !== 1) return null;
  // Prune very old signals (keep latest 500)
  db.prepare('DELETE FROM proactive_signals WHERE id NOT IN (SELECT id FROM proactive_signals ORDER BY created_at DESC LIMIT 500)').run();
  const row = db.prepare('SELECT * FROM proactive_signals WHERE id=?').get(id);
  return row ? rowToSignal(row) : null;
}

export function listRecentSignals(limit = 30): ProactiveSignal[] {
  return (db.prepare('SELECT * FROM proactive_signals ORDER BY created_at DESC LIMIT ?').all(Math.max(1, Math.min(200, limit))) as any[]).map(rowToSignal);
}

export function countDailyInterrupts(ts = now()): number {
  const startOfDay = new Date(ts);
  startOfDay.setHours(0, 0, 0, 0);
  const row = db.prepare(`
    SELECT COUNT(*) AS n FROM proactive_signals
    WHERE created_at >= ? AND delivered_via IN ('notification','chat')
  `).get(startOfDay.getTime()) as { n: number } | undefined;
  return Number(row?.n ?? 0);
}

export function lastSignalAtForCategory(category: ProactiveCategory): number | null {
  const row = db.prepare(`
    SELECT MAX(created_at) AS t FROM proactive_signals
    WHERE category = ? AND delivered_via IN ('notification','chat')
  `).get(category) as { t: number | null } | undefined;
  return row?.t == null ? null : Number(row.t);
}

// ---------- Adaptive Taste Learning Loop ----------

function adjustCategoryWeight(category: ProactiveCategory, delta: number) {
  const prefs = getProactivePreferences();
  const cur = prefs.categoryWeights[category] ?? 1.0;
  const next = Math.round(Math.min(2.0, Math.max(0.15, cur + delta)) * 100) / 100;
  if (next === cur) return;
  setProactivePreferences({ categoryWeights: { ...prefs.categoryWeights, [category]: next } });
}

export function recordProactiveFeedback(
  category: ProactiveCategory,
  outcome: 'engaged' | 'approved' | 'dismissed' | 'ignored',
  signalId?: string,
) {
  const ts = now();
  if (signalId) {
    const res = db.prepare("UPDATE proactive_signals SET outcome=?, resolved_at=? WHERE id=? AND outcome='pending'").run(outcome, ts, signalId);
    if (res.changes === 0) return;
  }
  const delta = outcome === 'approved' ? 0.12 : outcome === 'engaged' ? 0.08 : outcome === 'dismissed' ? -0.18 : -0.06;
  adjustCategoryWeight(category, delta);
}

/** Called when the owner sends a message in a chat — marks any recent proactive signal in that chat as engaged! */
export function markChatSignalsEngaged(chatId: string, windowMs = 20 * 60_000, ts = now()): number {
  const rows = db.prepare(`
    SELECT id, category FROM proactive_signals
    WHERE chat_id = ? AND outcome = 'pending' AND created_at >= ?
  `).all(chatId, ts - windowMs) as Array<{ id: string; category: ProactiveCategory }>;
  for (const r of rows) {
    recordProactiveFeedback(r.category, 'engaged', r.id);
  }
  return rows.length;
}

/** Gently decay categories for pending proactive signals that sat ignored for 24+ hours. */
export function settleIgnoredSignals(ts = now()): number {
  const cutoff = ts - 24 * 3600_000;
  const stale = db.prepare(`
    SELECT id, category FROM proactive_signals
    WHERE outcome = 'pending' AND delivered_via IN ('chat','notification') AND created_at <= ?
    LIMIT 20
  `).all(cutoff) as Array<{ id: string; category: ProactiveCategory }>;
  for (const r of stale) {
    recordProactiveFeedback(r.category, 'ignored', r.id);
  }
  return stale.length;
}

// ---------- macOS Presence & Interruptibility Sensing (Zero Permission Prompts) ----------

/** Returns macOS HID idle time in seconds via `ioreg`, or null if unavailable. */
export async function getMacIdleSeconds(): Promise<number | null> {
  if (process.platform !== 'darwin') return null;
  try {
    const { stdout } = await execFileAsync('/usr/sbin/ioreg', ['-c', 'IOHIDSystem', '-d', '4'], { timeout: 2500, maxBuffer: 512 * 1024 });
    const m = stdout.match(/"HIDIdleTime"\s*=\s*(\d+)/);
    if (!m) return null;
    const ns = Number(m[1]);
    return Number.isFinite(ns) ? Math.floor(ns / 1e9) : null;
  } catch {
    return null;
  }
}

/** Best-effort read of macOS Focus / Do Not Disturb assertion state (never prompts). */
export function isMacFocusActive(): boolean {
  if (process.platform !== 'darwin') return false;
  try {
    const file = path.join(os.homedir(), 'Library', 'DoNotDisturb', 'DB', 'Assertions.json');
    if (!fs.existsSync(file)) return false;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const data = Array.isArray(parsed?.data) ? parsed.data : [];
    for (const entry of data) {
      const records = entry?.storeAssertionRecords;
      if (Array.isArray(records) && records.length > 0) return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function assessAttentionState(opts: {
  upcomingEvents?: CachedCalendarEvent[];
  nowMs?: number;
  probeSystem?: boolean;
} = {}): Promise<AttentionState> {
  const ts = opts.nowMs ?? now();
  const prefs = getProactivePreferences();
  const notifPrefs = getNotificationPreferences();
  const dt = new Date(ts);
  const minsOfDay = dt.getHours() * 60 + dt.getMinutes();
  const defaultOvernightQuiet = minsOfDay >= 22 * 60 + 30 || minsOfDay < 6 * 60 + 30;
  const quietHours = notifPrefs.quietHoursEnabled ? isInQuietHours(notifPrefs, dt) : defaultOvernightQuiet;
  const focusActive = opts.probeSystem !== false ? isMacFocusActive() : false;
  const idleSeconds = opts.probeSystem !== false ? await getMacIdleSeconds() : null;
  const dailyInterruptsUsed = countDailyInterrupts(ts);
  const online = hub.online;

  let inMeeting = false;
  let currentMeetingTitle: string | null = null;
  for (const ev of opts.upcomingEvents ?? []) {
    if (!ev.allDay && ev.startMs <= ts && ev.endMs > ts) {
      inMeeting = true;
      currentMeetingTitle = ev.title;
      break;
    }
  }

  const reasons: string[] = [];
  if (!prefs.enabled) reasons.push('proactive_disabled');
  if (quietHours) reasons.push('quiet_hours');
  if (focusActive) reasons.push('macos_focus');
  if (inMeeting) reasons.push('in_meeting');
  if (dailyInterruptsUsed >= prefs.maxDailyInterrupts) reasons.push('daily_budget_exhausted');
  // Away means out of reach: nothing connected, and no phone that notifications could be pushed to.
  if (idleSeconds !== null && idleSeconds > 1800 && !online && !listPushDevices().length) reasons.push('owner_away');

  return {
    interruptible: reasons.length === 0,
    reasons,
    quietHours,
    focusActive,
    inMeeting,
    currentMeetingTitle,
    idleSeconds,
    online,
    dailyInterruptsUsed,
    dailyInterruptsMax: prefs.maxDailyInterrupts,
  };
}

const CATEGORY_COOLDOWN_MS: Record<ProactiveCategory, number> = {
  meeting_prep: 10 * 60_000,
  meeting_debrief: 25 * 60_000,
  open_loop: 4 * 3600_000,
  morning_brief: 18 * 3600_000,
  workflow_pattern: 24 * 3600_000,
  goal_nudge: 24 * 3600_000,
  mail_triage: 2 * 3600_000,
  ready_digest: 4 * 3600_000,
  followup: 15 * 60_000,
  staged_action: 15 * 60_000,
  local_watch: 30 * 60_000,
};

let lastObservedFocusState: boolean | null = null;

/** Tracks Focus/DND transitions across pulses so held items can be delivered once Focus ends. */
export function observeFocusTransition(focusActive: boolean): { exitedFocus: boolean } {
  const exitedFocus = lastObservedFocusState === true && !focusActive;
  lastObservedFocusState = focusActive;
  return { exitedFocus };
}

export interface InterruptWorthinessInput {
  category: ProactiveCategory;
  urgency: ProactiveUrgency;
  /** 0..1: how novel/non-repetitive this signal is (default 0.75) */
  novelty?: number;
  /** 0..1: how immediately actionable it is (e.g. pre-drafted reply or 1-click staged card = 0.95) */
  actionability?: number;
  /** Whether this correlates across multiple sources (Calendar + Mail + Loops) */
  crossSource?: boolean;
  prefs?: ProactivePreferences;
}

export interface InterruptWorthinessScore {
  score: number;
  recommendedDelivery: 'notification' | 'chat' | 'silent';
  factors: {
    novelty: number;
    urgency: number;
    actionability: number;
    tasteWeight: number;
    crossSourceBoost: number;
  };
}

/**
 * Fast "Worth Interrupting?" Gate (zero-latency deterministic scorer):
 * Combines novelty × urgency × actionability × adaptive taste weight (+ cross-source correlation boost).
 * Low-value signals route quietly to Vault/chat instead of interrupting.
 */
export function scoreInterruptWorthiness(input: InterruptWorthinessInput): InterruptWorthinessScore {
  const prefs = input.prefs ?? getProactivePreferences();
  const novelty = Math.max(0.1, Math.min(1.0, input.novelty ?? 0.75));
  const urgencyScore = input.urgency === 'high' ? 1.0 : input.urgency === 'normal' ? 0.72 : 0.42;
  const actionability = Math.max(0.1, Math.min(1.0, input.actionability ?? 0.7));
  const tasteWeight = Math.max(0.15, Math.min(2.0, prefs.categoryWeights[input.category] ?? 1.0));
  const crossSourceBoost = input.crossSource ? 0.12 : 0;

  // Weighted geometric-ish blend scaled by taste weight so a single weak factor dampens interruption
  const raw = Math.pow(novelty * urgencyScore * actionability, 1 / 2.2) * Math.min(1.25, tasteWeight) + crossSourceBoost;
  const score = Math.round(Math.max(0, Math.min(1.0, raw)) * 100) / 100;

  const recommendedDelivery: 'notification' | 'chat' | 'silent' =
    score >= 0.56 ? 'notification' : score >= 0.30 ? 'chat' : 'silent';

  return {
    score,
    recommendedDelivery,
    factors: {
      novelty,
      urgency: urgencyScore,
      actionability,
      tasteWeight,
      crossSourceBoost,
    },
  };
}

/**
 * Decide how (or whether) to surface a proactive item right now:
 *  - 'notification': post to chat + send desktop notification
 *  - 'chat': post quietly into Main chat without desktop banner (e.g., while Focus/meeting or lower taste weight)
 *  - 'silent': keep strictly in Vault + per-turn <proactive_context> so zero interruption occurs
 */
export function decideDelivery(
  category: ProactiveCategory,
  urgency: ProactiveUrgency,
  attention: AttentionState,
  prefs: ProactivePreferences = getProactivePreferences(),
  ts = now(),
  worthiness?: Omit<InterruptWorthinessInput, 'category' | 'urgency' | 'prefs'>,
): { delivery: 'notification' | 'chat' | 'silent'; reason: string; score?: number } {
  if (!prefs.enabled) return { delivery: 'silent', reason: 'proactive_disabled' };
  if (prefs.mutedCategories.includes(category)) return { delivery: 'silent', reason: 'category_muted' };

  const weight = prefs.categoryWeights[category] ?? 1.0;
  // Adaptive suppression: if the owner repeatedly dismissed/ignored a category, keep it silent unless high urgency
  if (weight < 0.35 && urgency !== 'high') return { delivery: 'silent', reason: 'taste_suppressed' };

  const lastAt = lastSignalAtForCategory(category);
  const cooldown = CATEGORY_COOLDOWN_MS[category] ?? 3600_000;
  if (lastAt !== null && ts - lastAt < cooldown && urgency !== 'high') {
    return { delivery: 'silent', reason: 'category_cooldown' };
  }

  if (attention.dailyInterruptsUsed >= prefs.maxDailyInterrupts && urgency !== 'high') {
    return { delivery: 'silent', reason: 'daily_budget_exhausted' };
  }

  if (attention.quietHours && urgency !== 'high') {
    return { delivery: 'silent', reason: 'quiet_hours' };
  }

  if (attention.focusActive || attention.inMeeting) {
    // Prepare silently in chat/vault for meeting_prep or morning_brief, but do NOT pop a desktop notification mid-meeting/Focus!
    if (category === 'meeting_prep' || urgency === 'high') {
      return { delivery: 'chat', reason: attention.inMeeting ? 'in_meeting_quiet_chat' : 'focus_quiet_chat' };
    }
    return { delivery: 'silent', reason: attention.inMeeting ? 'in_meeting' : 'macos_focus' };
  }

  if (weight < 0.65 && urgency === 'low') {
    return { delivery: 'silent', reason: 'low_weight_low_urgency' };
  }

  if (worthiness) {
    const gate = scoreInterruptWorthiness({
      category,
      urgency,
      novelty: worthiness.novelty,
      actionability: worthiness.actionability,
      crossSource: worthiness.crossSource,
      prefs,
    });
    if (gate.recommendedDelivery === 'silent' && urgency !== 'high') {
      return { delivery: 'silent', reason: `worthiness_low(${gate.score})`, score: gate.score };
    }
    if (gate.recommendedDelivery === 'chat' && urgency !== 'high') {
      return { delivery: 'chat', reason: `worthiness_chat(${gate.score})`, score: gate.score };
    }
    if (urgency === 'low') {
      return { delivery: 'chat', reason: 'low_urgency_chat_only', score: gate.score };
    }
    return { delivery: 'notification', reason: `interruptible(${gate.score})`, score: gate.score };
  }

  if (urgency === 'low') {
    return { delivery: 'chat', reason: 'low_urgency_chat_only' };
  }

  return { delivery: 'notification', reason: 'interruptible' };
}
