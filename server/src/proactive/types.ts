export type OpenLoopKind = 'commitment' | 'waiting_on' | 'follow_up' | 'deadline' | 'question';
export type OpenLoopSource = 'chat' | 'mail' | 'calendar' | 'reminder' | 'task' | 'manual';
export type OpenLoopStatus = 'open' | 'snoozed' | 'done' | 'dismissed';

export interface OpenLoop {
  id: string;
  kind: OpenLoopKind;
  title: string;
  detail: string;
  counterparty: string;
  sourceKind: OpenLoopSource;
  sourceRef: string;
  agentId: string | null;
  chatId: string | null;
  projectId: string | null;
  dueAt: number | null;
  status: OpenLoopStatus;
  snoozedUntil: number | null;
  nudgeCount: number;
  lastNudgedAt: number | null;
  dedupeKey: string | null;
  createdAt: number;
  updatedAt: number;
}

export type ProactiveCategory =
  | 'meeting_prep'
  | 'meeting_debrief'
  | 'open_loop'
  | 'morning_brief'
  | 'workflow_pattern'
  | 'goal_nudge'
  | 'mail_triage'
  | 'ready_digest'
  | 'followup'
  | 'staged_action'
  | 'local_watch';

export type ProactiveDelivery = 'silent' | 'chat' | 'notification' | 'vault';
export type ProactiveOutcome = 'pending' | 'engaged' | 'approved' | 'dismissed' | 'ignored' | 'suppressed';
export type ProactiveUrgency = 'low' | 'normal' | 'high';

export interface ProactiveSignal {
  id: string;
  category: ProactiveCategory;
  dedupeKey: string;
  title: string;
  summary: string;
  chatId: string | null;
  rowSeq: number | null;
  notificationId: string | null;
  vaultPath: string | null;
  deliveredVia: ProactiveDelivery;
  outcome: ProactiveOutcome;
  metadata: Record<string, unknown>;
  createdAt: number;
  resolvedAt: number | null;
}

export interface ProactivePreferences {
  enabled: boolean;
  maxDailyInterrupts: number;
  morningBriefEnabled: boolean;
  morningWindowStartHour: number; // local hour inclusive, e.g. 6
  morningWindowEndHour: number;   // local hour exclusive, e.g. 12
  meetingPrepEnabled: boolean;
  meetingPrepLeadMinutes: number; // default 25
  openLoopNudgesEnabled: boolean;
  workflowSuggestionsEnabled: boolean;
  overnightGoalPrepEnabled: boolean;
  /** Per-category adaptive taste weights in [0.15, 2.0]. Lower = quieter. */
  categoryWeights: Record<ProactiveCategory, number>;
  /** Categories explicitly muted by the owner via conversation. */
  mutedCategories: ProactiveCategory[];
}

export interface AttentionState {
  interruptible: boolean;
  reasons: string[];
  quietHours: boolean;
  focusActive: boolean;
  inMeeting: boolean;
  currentMeetingTitle: string | null;
  idleSeconds: number | null;
  online: boolean;
  dailyInterruptsUsed: number;
  dailyInterruptsMax: number;
}

export interface WorkflowPattern {
  id: string;
  signature: string;
  samplePrompt: string;
  suggestedKind: 'routine' | 'playbook' | 'watcher';
  suggestedSchedule: string | null;
  occurrences: number;
  chatIds: string[];
  daysSeen: string[];
  hours: number[];
  status: 'observing' | 'ready' | 'proposed' | 'accepted' | 'dismissed';
  lastSeenAt: number;
  createdAt: number;
}

export interface CachedCalendarEvent {
  calendar: string;
  title: string;
  start: string;
  end: string;
  startMs: number;
  endMs: number;
  location: string;
  allDay: boolean;
  eventKey: string;
}

export type StagedActionKind = 'calendar_event' | 'reminder_create' | 'finder_move' | 'vault_note' | 'draft_bundle';
export type StagedActionStatus = 'pending' | 'applying' | 'applied' | 'discarded' | 'failed';

export interface StagedActionRecord {
  id: string;
  kind: StagedActionKind;
  title: string;
  summary: string;
  payload: Record<string, unknown>;
  details: { label: string; value: string }[];
  status: StagedActionStatus;
  resultText: string | null;
  error: string | null;
  agentId: string | null;
  chatId: string | null;
  rowSeq: number | null;
  createdAt: number;
  updatedAt: number;
  resolvedAt: number | null;
}

export type FollowupKind = 'mail_no_reply' | 'url_change' | 'time_check' | 'custom_check';
export type FollowupStatus = 'watching' | 'triggered' | 'auto_resolved' | 'cancelled' | 'expired';

export interface FollowupRecord {
  id: string;
  kind: FollowupKind;
  title: string;
  conditionText: string;
  actionText: string;
  target: Record<string, unknown>;
  checkAt: number;
  expiresAt: number;
  status: FollowupStatus;
  outcomeText: string | null;
  agentId: string | null;
  chatId: string | null;
  rowSeq: number | null;
  createdAt: number;
  updatedAt: number;
  resolvedAt: number | null;
}

export interface CrossSourceCorrelation {
  id: string;
  kind: 'meeting_mail' | 'meeting_loop' | 'mail_loop' | 'entity_cluster';
  entity: string;
  headline: string;
  detail: string;
  score: number;
  eventKey?: string;
  mailId?: string;
  loopId?: string;
}

export interface LocalWatchConfig {
  id: string;
  path: string;
  kind: 'folder' | 'git';
  label: string;
  agentId?: string | null;
  enabled: boolean;
  createdAt: number;
  lastEventAt?: number | null;
}

export interface ReadyItem {
  kind: 'draft' | 'staged_action' | 'approval' | 'followup' | 'proposal' | 'task' | 'loop';
  id: string;
  title: string;
  chatId: string | null;
}

export interface ReadySnapshot {
  pendingApprovals: number;
  pendingDrafts: number;
  pendingProposals: number;
  tasksNeedingInput: number;
  overdueLoops: number;
  dueSoonLoops: number;
  readyPatterns: number;
  unreadUrgentMail: number;
  pendingStagedActions: number;
  activeFollowups: number;
}

export interface ReadySummary {
  total: number;
  headline: string;
  primaryChatId: string | null;
  counts: ReadySnapshot;
  items: ReadyItem[];
}

export interface PulseSummary {
  ranAt: number;
  reason: string;
  skipped?: string;
  calendarEvents: number;
  remindersSynced: number;
  mailChecked: number;
  meetingBriefsPrepared: number;
  morningBriefSent: boolean;
  loopsNudged: number;
  goalPrepsSaved: number;
  draftsPrepared?: number;
  followupsTriggered?: number;
  followupsResolved?: number;
  debriefsPrompted?: number;
  correlationsFound?: number;
  ready: ReadySnapshot;
}
