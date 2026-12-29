// Shared API contract between the Kanto server and the web app (the web app imports these as types only).

export const AVATAR_SHAPES = ['orb', 'pebble', 'drop', 'bloom', 'shield', 'spark', 'cloud', 'gem', 'leaf', 'tile', 'moon', 'peak'] as const;
export type AvatarShape = (typeof AVATAR_SHAPES)[number];
export const AGENT_COLORS = ['ink', 'coral', 'amber', 'moss', 'teal', 'sky', 'indigo', 'plum', 'rose', 'clay', 'slate'] as const;
export type AgentColor = (typeof AGENT_COLORS)[number];

export interface Owner { name: string }

export type ExecTarget = 'remote' | 'local' | 'host' | 'none';
export type Effort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

export interface Agent {
  id: string;
  /** Hermes profile name. Never changes after creation. */
  profile: string;
  name: string;
  role: string;
  description: string;
  avatarShape: AvatarShape;
  avatarColor: AgentColor;
  isMain: boolean;
  pinned: boolean;
  sort: number;
  provider: string;
  model: string;
  effort: Effort;
  /** Where shell and file work runs: the Orgo computer, a scoped local folder, or nowhere. */
  execTarget: ExecTarget;
  voice: string;
  voiceSpeed: number;
  voiceLanguage: string;
  status: 'ready' | 'needs_model' | 'provisioning' | 'error';
  statusDetail: string | null;
  /** The chat that was open the last time this agent was selected. */
  activeChatId: string | null;
  unread: number;
  lastPreview: string | null;
  lastActivityAt: number;
  createdAt: number;
  autonomyMode?: AutonomyMode;
  /** Kanto chooses this agent's model for each message (auto-model.ts). `provider` and `model` are then only its own spare choice. */
  autoModel?: boolean;
  /** The specialists it is set up as (ids from presets.ts), main one first. */
  specialists?: string[];
  /** First questions for an empty chat. Absent for an agent without a specialist, which uses the general ones. */
  starters?: string[];
}

/** 'auto': Kanto chooses. 'fixed': the chosen model, or the agent's own. Absent: as the agent is set. The last two are what older versions saved. */
export type ChatModelMode = 'auto' | 'fixed' | 'default' | 'orchestrator';
export type ChatKind = 'main' | 'chat' | 'team' | 'routine' | 'experiment' | 'group';
export type RunState = 'queued' | 'running' | 'waiting' | 'paused' | 'completed' | 'failed' | 'cancelled';

export interface Chat {
  pinPosition?: number | null;
  id: string;
  agentId: string;
  kind: ChatKind;
  title: string;
  /** For team chats: the agent on the other side. */
  peerAgentId: string | null;
  /** For group chats: member agent ids. */
  memberIds: string[];
  hermesSessionId: string;
  archived: boolean;
  unread: number;
  lastPreview: string | null;
  lastActivityAt: number;
  createdAt: number;
  modelOverride: { provider?: string; model?: string; effort?: Effort; mode?: ChatModelMode } | null;
  isPrivate?: boolean;
  projectId?: string | null;
}

export type RowKind = 'message' | 'tool' | 'card' | 'event' | 'notice';

export interface Row {
  chatId: string;
  seq: number;
  updatedSeq: number;
  kind: RowKind;
  body: RowBody;
  createdAt: number;
}

export type RowBody = MessageBody | ToolBody | CardBody | EventBody | NoticeBody;

export interface Attachment { id: string; name: string; mime: string; size: number }
export interface Reaction { emoji: string; by: 'owner' | string }

export interface MessageBody {
  type: 'message';
  role: 'user' | 'assistant';
  text: string;
  streaming?: boolean;
  /** Mid-turn commentary rather than the final answer. */
  interim?: boolean;
  /** Who actually wrote it, when it is not the owner typing or this chat's agent answering. */
  from?: { kind: 'agent' | 'routine' | 'voice' | 'card' | 'system'; id: string; name: string };
  runId?: string;
  attachments?: Attachment[];
  reactions?: Reaction[];
  /** A voice memo: the attachment is the spoken audio and `text` is its transcript. */
  voice?: boolean;
  /** Which model wrote a finished reply, and why it was chosen when Kanto chose it. */
  model?: { provider: string; model: string; auto: boolean; why?: string };
}

/** One entry of a rich card. Which fields apply depends on the card's kind; the server checks them. */
export interface RichItem {
  title: string;
  url?: string;
  image?: string;
  detail?: string;
  price?: string;
  rating?: number;
  reviews?: number;
  /** product */
  store?: string;
  /** flight */
  airline?: string; flightNumber?: string; from?: string; to?: string; depart?: string; arrive?: string; duration?: string; stops?: number;
  /** hotel */
  location?: string; checkIn?: string; checkOut?: string;
  /** calendar event */
  start?: string; end?: string; allDay?: boolean; calendar?: string;
}
export type RichKind = 'product' | 'flight' | 'hotel' | 'event';

export interface ToolBody {
  type: 'tool';
  callId: string;
  name: string;
  /** Human phrase derived from the real tool event, e.g. "Searching sources". */
  label: string;
  status: 'running' | 'done' | 'error' | 'awaiting-approval' | 'denied';
  /** Redacted, truncated argument preview from Hermes. */
  preview?: string;
  /** Redacted, truncated result preview from Hermes. */
  summary?: string;
  durationMs?: number;
  runId: string;
}

export interface EmailDraft { to: string[]; cc: string[]; subject: string; body: string }

export type BriefingComponent = {id:string;component:{Row?:{children:{explicitList:string[]}};Column?:{children:{explicitList:string[]}}; Text?:{text:{literalString:string};usageHint:string}}};
export type CardBody =
  | {type:'card';card:'a2ui';messages:[{surfaceUpdate:{surfaceId:string;components:BriefingComponent[]}},{beginRendering:{surfaceId:string;root:string}}]}
  | {
      type: 'card'; card: 'approval'; approvalId: string; title: string; detail: string; tool: string;
      /** Exact payload the approval is bound to, already redacted for display. */
      payload: unknown; payloadHash: string | null;
      choices: ApprovalChoice[];
      status: 'pending' | 'allowed' | 'always' | 'denied' | 'expired' | 'superseded';
      runId: string;
    }
  | {
      type: 'card'; card: 'email'; draftId: string; connection: string | null; draft: EmailDraft; version: number; payloadHash: string;
      status: 'draft' | 'sending' | 'sent' | 'failed' | 'discarded' | 'unknown';
      error?: string; sentAt?: number; providerMessageId?: string;
    }
  | {
      type: 'card'; card: 'weather'; location: string; updatedAt: number; source: string;
      current: { tempC: number; feelsLikeC: number | null; condition: string; windKph: number | null; humidity: number | null };
      days: { date: string; minC: number; maxC: number; condition: string; rainChance: number | null }[];
    }
  | { type: 'card'; card: 'task'; taskId: string }
  | { type: 'card'; card: 'document'; documentId: string; title: string; excerpt: string; version: number; docKind: DocumentKind }
  | { type: 'card'; card: 'connect'; toolkit: string; toolkitName: string; logo?: string; reason: string; status: 'pending' | 'connected' | 'skipped' | 'unavailable'; /** The agent that asked, and whether connecting from this card gave it access. */ agentId?: string; granted?: boolean; resumeError?: string; resumeRunId?: string }
  | { type: 'card'; card: 'request'; requestId: string; fromAgentId: string; toAgentId: string; teamChatId: string; summary: string; status: 'running' | 'answered' | 'failed' | 'refused'; answer?: string }
  | { type: 'card'; card: 'experiment'; experimentId: string; title: string }
  | {
      /** A question from the agent (Hermes's clarify tool): tap a choice, pick several, or type an answer. */
      type: 'card'; card: 'question'; promptId: string; generation: number; runId: string;
      question: string; choices: string[]; multiSelect: boolean;
      /** Hermes's exact labels, sent back when a choice is picked; `choices` are the same without its "(Recommended)" tag. */
      rawChoices?: string[]; recommended?: number; skippable?: boolean;
      status: 'pending' | 'answered' | 'expired'; answer?: string;
    }
  | { type: 'card'; card: 'items'; kind: RichKind; title?: string; items: RichItem[] }
  | {
      type: 'card'; card: 'artifact'; artifactId: string; title: string;
      kind: 'html' | 'svg' | 'table' | 'chart' | 'code';
      content: string; summary?: string; language?: string;
      table?: { columns: string[]; rows: (string | number | boolean | null)[][] };
      chart?: { chartType: 'bar' | 'line' | 'pie'; labels: string[]; values: number[]; unit?: string };
      /** The artifact this one revises, when the agent iterated on an earlier version. */
      revises?: string;
      /** Set when this artifact (or a later revision of it) is pinned as an app. */
      appId?: string;
    }
  | {
      /** An MCP server paused a tool call to ask the owner for input (MCP elicitation). */
      type: 'card'; card: 'elicitation'; elicitationId: string; serverId: string; server: string; tool?: string;
      message: string; mode: 'form' | 'url'; fields: ElicitField[]; url?: string;
      status: 'pending' | 'accepted' | 'declined' | 'cancelled' | 'expired';
    }
  | {
      /** A long-running MCP tool call running as a background task (MCP Tasks). */
      type: 'card'; card: 'mcp_task'; taskId: string; serverId: string; server: string; tool: string;
      status: 'working' | 'input_required' | 'completed' | 'failed' | 'cancelled';
      statusMessage?: string; startedAt: number; updatedAt: number; resultPreview?: string; error?: string;
    }
  | {
      /** New instructions an agent drafted for itself; only the owner can apply them. */
      type: 'card'; card: 'instructions_draft'; draftId: string; agentId: string;
      summary: string; text: string; baseHash: string; status: 'pending' | 'applied' | 'discarded';
    }
  | {
      /** A change to Kanto's settings that an agent proposed; nothing changes until the owner applies it. */
      type: 'card'; card: 'settings_change'; proposalId: string; agentId: string;
      title: string; summary: string; change: SettingsChange; lines: SettingsChangeLine[];
      /** True when applying it lets an agent do more without asking, or reach more. */
      elevates: boolean; tab: SettingsChangeTab;
      /** Which setting it changes; a newer proposal for the same key replaces a pending one. */
      key: string;
      status: 'pending' | 'applied' | 'discarded'; settledAt?: number;
    }
  | { type: 'card'; card: 'setup'; need: 'model' | 'computer' | 'orgo' | 'composio' | 'xai' | 'honcho'; title: string; detail: string }
  | {
      type: 'card'; card: 'staged_action'; actionId: string;
      kind: 'calendar_event' | 'reminder_create' | 'finder_move' | 'vault_note' | 'draft_bundle';
      title: string; summary: string; details: { label: string; value: string }[];
      status: 'pending' | 'applying' | 'applied' | 'discarded' | 'failed';
      resultText?: string; error?: string;
    }
  | {
      type: 'card'; card: 'followup'; followupId: string;
      kind: 'mail_no_reply' | 'url_change' | 'time_check' | 'custom_check';
      title: string; conditionText: string; actionText: string;
      checkAt: number; expiresAt: number;
      status: 'watching' | 'triggered' | 'auto_resolved' | 'cancelled' | 'expired';
      outcomeText?: string;
    };

export type ApprovalChoice = 'once' | 'session' | 'always' | 'deny';

export interface EventBody {
  type: 'event';
  event: 'run' | 'routine' | 'voice-call' | 'takeover' | 'agent' | 'memory' | 'system';
  text: string;
  ref?: string;
  origin?: { section:'feed'|'goals'|'routines'|'experiments'; id:string };
  call?: VoiceCallRecord;
}
export interface NoticeBody { type: 'notice'; text: string; tone?: 'info' | 'warn' | 'error' }

export interface VoiceCallRecord {
  id: string; phase: 'started' | 'ended'; durationMs?: number; summary?: string;
  transcript?: { role: 'user' | 'assistant'; text: string }[]; tasks?: string[];
}
/** A voice an agent can speak with. OpenAI voice ids start with "openai:"; xAI's are bare. */
export interface VoiceOption { id: string; name: string; gender?: string; provider?: 'xai' | 'openai'; available?: boolean }

/** What an agent is visibly doing. Always derived from a real run or tool event. */
export type ActivityKind = 'thinking' | 'working' | 'researching' | 'computer' | 'terminal' | 'writing' | 'messaging' | 'apps' | 'remembering' | 'speaking' | 'waiting' | 'queued' | 'paused';

export interface LiveState {
  chatId: string;
  agentId: string;
  runId: string | null;
  state: RunState | 'interrupted' | null;
  activity: { kind: ActivityKind; text: string; since: number } | null;
  /** Messages waiting behind the current run in this chat. */
  queued: number;
  startedAt: number | null;
}

export interface RunRecord {
  id: string; hermesRunId: string | null; agentId: string; chatId: string;
  origin: 'chat' | 'voice' | 'routine' | 'agent' | 'card' | 'experiment' | 'feed' | 'system';
  status: RunState | 'interrupted'; inputPreview: string; parentRunId: string | null; rootRunId: string; depth: number;
  queuedAt: number; startedAt: number | null; endedAt: number | null; error: string | null;
  provider: string | null; model: string | null;
  inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number;
  toolCalls: number;
}

// ---------- tasks, goals, feed ----------
export interface Task {
  id: string; agentId: string; chatId: string | null; goalId: string | null; title: string; note: string;
  state: 'todo' | 'working' | 'needs_input' | 'done' | 'cancelled' | 'failed';
  progress: number | null; runId: string | null; createdAt: number; updatedAt: number;
}
export interface Routine {
  id: string; agentId: string; name: string; prompt: string; schedule: string; scheduleDisplay: string; timezone: string;
  enabled: boolean; state: string; nextRunAt: number | null; lastRunAt: number | null; lastStatus: string | null; lastError: string | null;
  catchUp: boolean | null; continuity: boolean;
  modelOverride?: string | null; providerOverride?: string | null; noAgent?: boolean;
  manualRunPending?: boolean; pausedReason?: string | null;
  execution?: { id:string; status:string; startedAt:number|null; progressAt:number|null } | null;
  /** Code Mode: runs may keep a script of their tool calls and reuse it. */
  codeMode: boolean;
  script: RoutineScript | null;
}
export interface RoutineScript {
  code: string; savedAt: number;
  /** The routine's instructions changed after it was saved, so it is no longer used. */
  outdated: boolean;
  runs: number; lastRunAt: number | null; lastOk: boolean | null; lastError: string | null; lastCalls: number | null;
}
export interface RoutineRun { id: string; routineId: string; startedAt: number; finishedAt: number | null; status: string; summary: string }
export interface Goal {
  id: string; title: string; detail: string; kind: 'personal' | 'work'; status: 'active' | 'paused' | 'done';
  agentId: string | null; nextSteps: { id: string; text: string; done: boolean; suggestedBy: 'owner' | string; evidence?: string; completedAt?: number | null }[];
  taskIds: string[]; createdAt: number; updatedAt: number;
}
export interface FeedTopic { id: string; topic: string; agentId: string; frequency: 'hourly' | 'daily' | 'weekly' | 'manual'; muted: boolean; lastRunAt: number | null; routineId: string | null }
export interface FeedItem {
  id: string; topicId: string | null; agentId: string | null; kind: 'finding' | 'update' | 'announcement' | 'summary';
  title: string; summary: string; url: string | null; source: string | null; publishedAt: number | null; fetchedAt: number; read: boolean; saved: boolean;
}

// ---------- memory ----------
export type FactScope = 'shared' | 'agent' | 'project';
export interface Fact {
  id: string; text: string; scope: FactScope; agentId: string | null; projectId: string | null;
  /** 'stated' = the owner said it or typed it; 'inferred' = an agent concluded it. */
  basis: 'stated' | 'inferred';
  source: { kind: 'owner' | 'chat' | 'agent-memory' | 'voice' | 'import'; chatId?: string; seq?: number; runId?: string; agentId?: string; quote?: string };
  sync: { honcho: 'synced' | 'pending' | 'failed' | 'off'; files: 'synced' | 'pending' | 'failed'; error?: string };
  createdAt: number; updatedAt: number;
}
export interface MemoryStatus {
  honcho: { configured: boolean; reachable: boolean | null; workspace: string | null; pending: number; failed: number; lastError: string | null; lastSyncAt: number | null; pluginInstalled: boolean };
  files: { pending: number };
}

// ---------- connections, vault, permissions ----------
export interface Toolkit {
  slug: string; name: string; logo?: string; description?: string; categories: string[];
  managedAuth: boolean; noAuth: boolean; connected: boolean;
  /** Offers OAuth only, with no managed credentials: needs a developer app of your own at the platform first. */
  needsOwnApp: boolean;
}
export interface Connection {
  id: string; toolkit: string; toolkitName: string; logo?: string; status: 'active' | 'expired' | 'failed' | 'initiating' | string;
  account: string | null; scopes: string[]; createdAt: number | null; agentIds: string[];
}
export interface IntegrationStatus {
  id: 'orgo' | 'composio' | 'xai' | 'openai' | 'honcho' | 'agentmail';
  name: string; purpose: string; required: boolean; configured: boolean;
  health: 'ok' | 'error' | 'unchecked' | 'missing'; detail: string | null; checkedAt: number | null; docsUrl: string; recurringCost: string;
}
export interface SecretRef {
  id: string; name: string; service: string; kind: 'password' | 'api_key' | 'token' | 'note';
  username: string | null; allowedHosts: string[]; loginHosts: string[]; agentIds: string[]; tools: string[]; createdAt: number; lastUsedAt: number | null;
}
export interface OwnerProfile {
  fullName: string;
  preferredName: string;
  email: string;
  phone: string;
  company: string;
  jobTitle: string;
  website: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  region: string;
  postalCode: string;
  country: string;
  notes: string;
  shareWithAllAgents: boolean;
  agentIds: string[];
  updatedAt: number | null;
}
export interface Rule {
  id: string; agentId: string | null; tool: string; match: Record<string, string> | null;
  effect: 'allow' | 'ask' | 'deny'; note: string; createdAt: number; source: 'owner' | 'approval';
}
export interface Approval {
  id: string; runId: string; chatId: string; agentId: string; tool: string; title: string; detail: string;
  payload: unknown; payloadHash: string | null; status: 'pending' | 'allowed' | 'always' | 'denied' | 'expired' | 'superseded';
  createdAt: number; resolvedAt: number | null;
}

// ---------- models ----------
export interface ProviderOption {
  slug: string; name: string; authenticated: boolean;
  authType: 'api_key' | 'oauth' | 'subscription' | 'none' | 'other';
  /** How Hermes says this route is billed or accessed. */
  access: 'api-key-billing' | 'subscription-login' | 'local' | 'test' | 'unsupported';
  keyEnv: string | null; setupHint: string | null; docsUrl?: string | null; models: string[]; totalModels: number; isCurrent: boolean;
  /** What each model costs, US dollars per million tokens, where Hermes knows. */
  pricing?: Record<string, { input: number; output: number }>;
  /** Models the provider reports as unable to reason; an effort is not sent to them. */
  noReasoning?: string[];
  /** The models an aggregator such as OpenRouter recommends. */
  featured?: string[];
  /** How much of a plan's allowance is used. `models`: the window covers only models whose id contains one of these words. */
  windows?: { label: string; usedPercent: number; resetsAt: number | null; models?: string[] }[];
  /** Out of allowance until then, for everything ('*') or for single models. */
  limitedUntil?: Record<string, number>;
}

export interface ModelProviderOAuthFlow {
  id: string;
  slug: string;
  status: 'starting' | 'waiting' | 'succeeded' | 'failed' | 'cancelled';
  verificationUrl: string | null;
  userCode: string | null;
  /** True when the provider's OAuth flow asks the user to paste back an authorization code or callback URL. */
  requiresCodeInput?: boolean;
  message: string | null;
  startedAt: number;
  finishedAt: number | null;
}

export interface ModelProviderEntry {
  slug: string;
  name: string;
  authenticated: boolean;
  authType: ProviderOption['authType'];
  access: ProviderOption['access'];
  keyEnv: string | null;
  keyStored: boolean;
  keyScopes: string[];
  modelsCount: number;
  models: string[];
  setupHint: string | null;
  docsUrl: string | null;
  oauthSupported: boolean;
  agentsUsing: { id: string; name: string; model: string }[];
  oauthFlow: ModelProviderOAuthFlow | null;
}

export interface ModelProvidersOverview {
  hermesReachable: boolean;
  hermesError: string | null;
  providers: ModelProviderEntry[];
  agents: { id: string; name: string; profile: string; provider: string; model: string; status: Agent['status'] }[];
  envKeys: { name: string; scope: string; present: boolean }[];
}

// ---------- computer ----------
export interface ComputerState {
  /** Which backend runs the agents' computer: a Linux VM on this Mac, or Orgo's cloud computer. */
  provider: 'local' | 'orgo';
  providerLabel: string;
  /** True when keeping it running costs money at a third party. */
  billed: boolean;
  sleepVerb: string;
  sleepNote: string;
  resources: { cpus: number; memoryGb: number; diskGb: number | null; resolution: string };
  /** False when the backend cannot be used yet; `setup` then says what is missing. */
  configured: boolean;
  setup: { title: string; detail: string; command: string | null } | null;
  status: 'absent' | 'creating' | 'starting' | 'running' | 'suspending' | 'suspended' | 'resuming' | 'error' | 'stopped' | 'unconfigured';
  computerId: string | null;
  /** The latest line of progress while the computer is being set up. */
  progress: string | null;
  error: string | null;
  screens: { agentId: string; screenId: string; lastUsedAt: number }[];
  maxScreens: number;
  /** Who may send input to each screen right now. */
  control: { screenId: string; owner: 'owner' | 'agent' | 'none'; agentId: string | null; runId: string | null; since: number | null }[];
  /** Runs waiting for a display or for input ownership. */
  queue: { agentId: string; runId: string | null; chatId: string | null; reason: 'display-limit' | 'input-held' | 'owner-control'; since: number }[];
  idleSuspendMinutes: number;
  estimatedHourlyCost: { amount: number; currency: 'USD'; basis: string } | null;
  runningSince: number | null;
}

// ---------- documents, history, links, experiments ----------
export type DocumentKind = 'page' | 'note' | 'file';
export interface DocumentMeta {
  id: string; agentId: string | null; title: string; kind: DocumentKind; mime: string; version: number; size: number;
  createdAt: number; updatedAt: number; updatedBy: string;
}
// ---------- settings changes an agent proposes ----------
export type SettingsChangeTab = 'permissions' | 'models' | 'apps' | 'mcp' | 'usage' | 'account';
export interface SettingsChangeLine { label: string; before: string; after: string }
/** Every reference to an agent is resolved to its id before the card is written. */
export type SettingsChange =
  | { kind: 'autonomy'; target: 'global' | string; mode?: AutonomyMode; categories?: Partial<Record<ToolCategory, CategoryPermission>>; reset?: boolean }
  | { kind: 'agent_model'; agentIds: string[]; provider: string; model: string; effort?: Effort }
  | { kind: 'routine_model'; agentId: string; routineId: string; revision: string; provider: string | null; model: string | null }
  | { kind: 'auto_model'; agentIds: string[] | null; enabled?: boolean; goal?: ModelGoal; allowPaid?: boolean; paidDailyUsd?: number }
  /** From before Auto; a card still open can only be discarded. */
  | { kind: 'fallback_model' }
  | { kind: 'app_access'; toolkit: string; agentIds: string[]; access: 'grant' | 'revoke' }
  | { kind: 'mcp_access'; serverId: string; agentIds: string[]; access: 'grant' | 'revoke' }
  | { kind: 'budget'; scope: 'all' | 'agent'; agentId: string | null; period: 'day' | 'month'; limitUsd: number; warnAt: number; action: 'warn' | 'stop' }
  | { kind: 'notifications'; prefs: Partial<NotificationPreferences> };

export interface DocumentVersion { version: number; actor: string; reason: string; runId: string | null; createdAt: number; size: number }

export interface Change {
  id: string; at: number;
  actor: { kind: 'owner' | 'agent' | 'system'; id: string | null; name: string };
  targetType: 'document' | 'task' | 'goal' | 'agent' | 'fact' | 'memory' | 'entity' | 'rule' | 'file' | 'external' | 'routine' | 'link' | 'setting';
  targetId: string; targetLabel: string; action: 'create' | 'update' | 'delete' | 'send' | 'run';
  reason: string; runId: string | null; chatId: string | null;
  /** Whether this change can be restored, and if not, why. */
  restorable: boolean; restoreNote: string | null; undoneAt: number | null; hasDiff: boolean;
}
export interface ChangeDetail extends Change { before: string | null; after: string | null }

export type EntityType = 'project' | 'decision' | 'chat' | 'document' | 'goal' | 'task' | 'fact' | 'agent' | 'experiment' | 'entity' | 'vault';
export interface EntityRef { type: EntityType; id: string; label: string }
export interface Link {
  id: string; from: EntityRef; to: EntityRef; relation: string; reason: string;
  source: { kind: 'owner' | 'agent' | 'system'; agentId?: string; runId?: string; chatId?: string };
  status: 'suggested' | 'confirmed'; createdAt: number;
}
export interface Project { id: string; name: string; description: string; repoPath: string | null; createdAt: number }
export interface Decision { id: string; projectId: string | null; title: string; detail: string; decidedAt: number; chatId: string | null }

export interface ExperimentVariant {
  id: string; label: string; approach: string; branch: string | null; workdir: string | null;
  status: 'pending' | 'running' | 'measuring' | 'done' | 'failed' | 'cancelled';
  runId: string | null; chatId: string | null;
  /** Only values that were actually measured. */
  measurements: { name: string; value: number | string; unit: string; how: string }[];
  diffStat: { files: number; insertions: number; deletions: number } | null;
  checkExitCode: number | null; checkOutputTail: string | null; error: string | null;
  tokens: number; startedAt: number | null; endedAt: number | null;
}
export interface Experiment {
  id: string; projectId: string; agentId: string; title: string; goal: string; checkCommand: string | null;
  status: 'draft' | 'running' | 'ready' | 'merged' | 'cancelled' | 'failed';
  limits: { maxVariants: number; maxMinutes: number; maxTokens: number };
  variants: ExperimentVariant[]; chosenVariantId: string | null; mergedAt: number | null; mergeNote: string | null;
  baseBranch: string | null; baseCommit: string | null; createdAt: number; updatedAt: number;
}

// ---------- usage ----------
export type UsageBasis = 'provider-reported' | 'estimated' | 'unavailable' | 'measured';
export interface UsagePoint { bucket: string; inputTokens: number; outputTokens: number; costUsd: number; voiceSeconds: number; computerSeconds: number; runs: number }
export interface UsageBreakdown { key: string; label: string; inputTokens: number; outputTokens: number; costUsd: number | null; costBasis: UsageBasis; runs: number; seconds: number }
export interface OrchestratorUsageBucket { turns: number; inputTokens: number; outputTokens: number; costUsd: number | null; costBasis: UsageBasis }
export interface OrchestratorUsageSummary {
  runs: number;
  planner: OrchestratorUsageBucket;
  executor: OrchestratorUsageBucket;
  offloadPercent: number;
  estimatedBaselineUsd: number | null;
  estimatedSavingsUsd: number | null;
  estimatedSavingsPercent: number | null;
}
export interface UsageReport {
  from: number; to: number; timezone: string;
  series: UsagePoint[];
  byAgent: UsageBreakdown[]; byModel: UsageBreakdown[]; byKind: UsageBreakdown[]; byTask: UsageBreakdown[];
  totals: { inputTokens: number; outputTokens: number; costUsd: number; costBasis: UsageBasis; voiceSeconds: number; computerSeconds: number; runs: number; unpricedRuns: number };
  orchestrator: OrchestratorUsageSummary;
  display: { currency: 'GBP' | 'USD'; usdToDisplay: number; rateBasis: string };
  budgets: Budget[];
  notes: string[];
}
export interface Budget { id: string; scope: 'all' | 'agent'; agentId: string | null; period: 'day' | 'month'; limitUsd: number; warnAt: number; action: 'warn' | 'stop'; spentUsd: number; state: 'ok' | 'warning' | 'exceeded' }

// ---------- skills ----------
export interface SkillInfo {
  name: string; description: string; category: string; enabled: boolean; source: 'bundled' | 'installed' | 'agent';
  requiresTools: string[]; requiresToolsets: string[]; requiresEnv: string[]; platforms: string[]; version: string | null; path: string | null;
}

// ---------- runtime diagnostics ----------
export interface UpdateStatus {
  isGitRepo: boolean;
  branch: string | null;
  commit: string | null;
  commitMessage: string | null;
  commitDate: string | null;
  remoteUrl: string | null;
  upstream: string | null;
  dirty: boolean;
  behindCount: number;
  aheadCount: number;
  latestCommit: string | null;
  latestMessage: string | null;
  updateAvailable: boolean;
  lastCheckedAt: number | null;
  updating: boolean;
  lastResult: { ok: boolean; message: string; at: number; fromCommit?: string | null; toCommit?: string | null } | null;
}
export interface RuntimeStatus {
  kano: { version: string; uptimeSec: number; testMode: boolean; home: string; timezone: string; paused: boolean; pauseReason: string | null };
  secrets?: { backend: string; encryptedCount: number; filePath: string; keychainLockedWarning: boolean };
  hermes: {
    installed: boolean; version: string | null; commit: string | null; pinnedTag: string; pinnedCommit: string; pinMatches: boolean;
    gateway: 'starting' | 'running' | 'stopped' | 'error' | 'external'; gatewayPid: number | null; gatewayDetail: string | null;
    health: unknown; home: string; supervised: boolean; restarts: number;
  };
  agents: { agentId: string; name: string; profile: string; provider: string; model: string; reachable: boolean; bridgeEnabled: boolean; activeRuns: { runId: string; hermesRunId: string | null; chatId: string; sessionId: string; state: string }[]; toolsets: string[]; error: string | null }[];
  integrations: IntegrationStatus[];
  limits: Limits;
}
export interface Limits { maxConcurrentRuns: number; maxDelegationDepth: number; maxRequestsPerRootRun: number; maxRunMinutes: number; requestTimeoutSec: number }

export type NotificationPriority = 'low' | 'normal' | 'high';
export interface Notification {
  id: string;
  kind: 'approval' | 'failed' | 'done' | 'budget' | 'memory' | 'system' | 'question' | 'agent' | 'playbook' | 'routine';
  title?: string;
  text: string;
  priority?: NotificationPriority;
  agentId: string | null;
  chatId: string | null;
  category?: string;
  metadata?: Record<string, unknown>;
  read: boolean;
  createdAt: number;
}

export interface NotificationPreferences {
  desktopEnabled: boolean;
  soundEnabled: boolean;
  quietHoursEnabled: boolean;
  quietStart: string; // HH:MM
  quietEnd: string;   // HH:MM
  onApproval: boolean;
  onRunComplete: boolean;
  onRoutine: boolean;
  onPlaybook: boolean;
  onAgentNotice: boolean;
}

export interface SearchHit { chatId: string; agentId: string; seq: number; text: string; createdAt: number; chatTitle: string; role: string }

// ---------- Your Mac: agents working on the owner's own Macs through the Kanto app ----------
export type YourMacMode = 'look' | 'background' | 'drive';
export interface YourMacStatus {
  deviceId: string;
  name: string;
  /** Switched on in the Kanto app on that Mac. Only that Mac can change it. */
  enabled: boolean;
  mode: YourMacMode;
  permissions: { screen: boolean; accessibility: boolean; microphone: boolean };
  display: { width: number; height: number } | null;
  frontApp: string | null;
  talkAgentId: string | null;
  appVersion: string | null;
  lastSeenAt: number;
}
export interface YourMacRequest {
  id: string;
  op: 'look' | 'find' | 'act' | 'point' | 'describe';
  args: Record<string, unknown>;
  agent: { id: string; name: string; avatarShape: string; avatarColor: string } | null;
  chatId: string | null;
  label: string | null;
}

/** Server-sent events on GET /api/events */
export type ServerEvent =
  | { type: 'hello'; serverTime: number; bootId: string }
  | { type: 'rows'; chatId: string; rows: Row[] }
  | { type: 'live'; state: LiveState }
  | { type: 'queue'; chatId: string; items: QueuedPrompt[] }
  | { type: 'device_action'; action: DeviceActionEvent }
  | { type: 'your_mac'; deviceId: string; request: YourMacRequest }
  | { type: 'notification'; notification: Notification }
  | { type: 'ui'; ui: Record<string, unknown> }
  | { type: 'roster' }
  | { type: 'agent'; agent: Agent }
  | { type: 'chat'; chat: Chat }
  | { type: 'chats'; agentId: string }
  | { type: 'computer'; state: ComputerState }
  | { type: 'changed'; what: 'tasks' | 'routines' | 'memory' | 'connections' | 'goals' | 'feed' | 'documents' | 'history' | 'links' | 'experiments' | 'usage' | 'rules' | 'vault' | 'skills' | 'notifications' | 'runtime' | 'brain' | 'slash' | 'autonomy' | 'auto-models' | 'curator' | 'devices' | 'mcp_hub' | 'playbooks' | 'macos_native' | 'watchers' | 'custom_tools' | 'proactive' | 'apps' | 'context'; agentId?: string; chatId?: string }
  | { type: 'pause'; paused: boolean; reason: string | null }
  | { type: 'ping' };

// A local, personal RSS reader. Preferences never enter agent personalities.
export interface NewsSource { id:string; name:string; topic:string; url:string }
export interface NewsPreferences { interests:{name:string;kind:'topic'|'person'|'organisation'}[]; sourceIds:string[]; hiddenSources:string[]; mutedTopics:string[] }
export interface NewsArticle { id:string;url:string;title:string;excerpt:string;publisher:string;sourceId:string;topic:string;publishedAt:number|null;fetchedAt:number;saved:boolean;read:boolean;followed:boolean;hidden:boolean;vote:number;reason:string;connections?:{kind:'goals'|'project';id:string;title:string;reason:string}[];related:NewsArticle[] }
export interface NewsState { preferences:NewsPreferences;sources:NewsSource[];articles:NewsArticle[];refresh:{at:number;added:number;errors:{source:string;message:string}[];sourceCount:number}|null;suggestions:{name:string;why:string}[] }

// ---------- second brain: memory map, markdown vault, mcp ----------
export type BrainEntityKind = 'person' | 'place' | 'topic' | 'device' | 'preference' | 'model';
export interface BrainEntity {
  id: string;
  kind: BrainEntityKind;
  name: string;
  summary: string;
  tags: string[];
  aliases: string[];
  vaultPath: string | null;
  createdAt: number;
  updatedAt: number;
}
export interface VaultNoteMeta {
  path: string;
  folder: string;
  title: string;
  kind: string | null;
  noteType?: string;
  summary: string;
  tags: string[];
  aliases: string[];
  wikilinks: string[];
  backlinks: string[];
  size: number;
  sizeBytes?: number;
  wordCount?: number;
  updatedAt: number;
}
export interface VaultNote extends VaultNoteMeta {
  content: string;
}
export type BrainNodeType = 'fact' | 'person' | 'place' | 'topic' | 'device' | 'preference' | 'model' | 'vault' | 'project' | 'goal' | 'decision' | 'document';
export interface BrainGraphNode {
  id: string;
  type: BrainNodeType;
  entityType: EntityType;
  rawId: string;
  label: string;
  subtitle: string;
  detail: string;
  tags: string[];
  scope?: FactScope;
  basis?: Fact['basis'];
  path?: string;
  updatedAt: number;
  degree: number;
}
export interface BrainGraphEdge {
  id: string;
  from: string;
  to: string;
  relation: string;
  kind: 'explicit' | 'wikilink' | 'mention' | 'structural';
  status: 'confirmed' | 'suggested';
  reason?: string;
  linkId?: string;
}
export interface BrainGraph {
  nodes: BrainGraphNode[];
  edges: BrainGraphEdge[];
  vaultPath: string;
  mcpUrl: string;
  stats: { nodes: number; edges: number; facts: number; entities: number; vaultNotes: number; projects: number; goals: number; decisions: number; documents: number };
}
export interface BrainRecallHit {
  nodeId: string;
  type: BrainNodeType;
  rawId: string;
  label: string;
  snippet: string;
  score: number;
  via: 'direct' | 'graph';
  viaReason?: string;
  path?: string;
  tags: string[];
  updatedAt: number;
}
export interface BrainReflectResult {
  topic: string;
  summary: string;
  statedFacts: { id: string; text: string; updatedAt: number }[];
  inferredFacts: { id: string; text: string; updatedAt: number }[];
  entities: BrainEntity[];
  decisions: { id: string; title: string; detail: string; decidedAt: number }[];
  goals: { id: string; title: string; detail: string; status: string }[];
  vaultNotes: { path: string; title: string; excerpt: string; tags: string[] }[];
  connections: { from: string; relation: string; to: string; kind: string }[];
}
export interface McpTokenInfo {
  id: string;
  name: string;
  tokenPrefix: string;
  scope: 'read' | 'read_write';
  lastUsedAt: number | null;
  requestCount: number;
  createdAt: number;
  revokedAt: number | null;
}

// ---------- autonomy & tool permissions ----------
export type AutonomyMode = 'ask' | 'workspace_auto' | 'full_auto';
export type ToolCategory = 'terminal' | 'files' | 'computer' | 'web' | 'apps' | 'vault';
export type CategoryPermission = 'inherit' | 'allow' | 'ask' | 'deny';
export interface AutonomyProfile {
  mode: AutonomyMode;
  categories: Partial<Record<ToolCategory, CategoryPermission>>;
}
export interface AutonomyState {
  global: AutonomyProfile;
  agents: Record<string, AutonomyProfile | null>;
  effective: Record<string, AutonomyProfile>;
}

// ---------- automatic model choice ----------
export type ModelGoal = 'save' | 'balanced' | 'best';
export type TaskLevel = 'quick' | 'normal' | 'hard';
export interface AutoModelConfig {
  /** The default for every agent that has no setting of its own. */
  enabled: boolean;
  goal: ModelGoal;
  /** May use providers billed per use once the subscriptions run out. */
  allowPaid: boolean;
  /** The most Auto may spend on those in one day, in US dollars. */
  paidDailyUsd: number;
  /** When a model someone fixed is out of quota or down, finish that reply on another one. */
  rescueFixed: boolean;
}
export interface AutoModelPick { provider: string; model: string; effort?: Effort; level: TaskLevel; why: string; paid: boolean }
export interface AutoModelProvider {
  slug: string; name: string;
  billing: 'subscription' | 'paid' | 'free';
  /** Whether Auto would use it right now, and if not, why. */
  usable: boolean; note: string | null;
  usedPercent: number | null; resetsAt: number | null;
}
export interface AutoModelState {
  config: AutoModelConfig;
  /** An agent's own setting (null: follows the default) and whether Auto is on for it. */
  agents: Record<string, { setting: boolean | null; active: boolean }>;
  providers: AutoModelProvider[];
  /** What Auto would choose now for each kind of task. */
  examples: Record<TaskLevel, AutoModelPick | null>;
  paidTodayUsd: number;
  /** No subscription is signed in, so API keys are used whatever `allowPaid` says. */
  onlyPaid: boolean;
}

// ---------- slash commands, /goal, /loop, /swarm, /btw ----------
export interface SlashCommandDef {
  name: string;
  usage: string;
  description: string;
  category: 'execution' | 'workflow' | 'memory' | 'chat';
  insertsOnly?: boolean;
}
export interface GoalRun {
  id: string;
  chatId: string;
  agentId: string;
  goalId: string | null;
  objective: string;
  status: 'running' | 'completed' | 'stopped' | 'failed';
  iteration: number;
  maxIterations: number;
  lastRunId: string | null;
  summary: string;
  createdAt: number;
  updatedAt: number;
}
export interface LoopRun {
  id: string;
  chatId: string;
  agentId: string;
  prompt: string;
  intervalSec: number;
  maxIterations: number;
  iteration: number;
  status: 'running' | 'completed' | 'stopped' | 'failed';
  lastRunId: string | null;
  nextRunAt: number | null;
  createdAt: number;
  updatedAt: number;
}
export interface SwarmWorker {
  id: string;
  agentId: string;
  agentName: string;
  role: string;
  subtask: string;
  status: 'queued' | 'running' | 'done' | 'failed' | 'stopped';
  runId: string | null;
  summary: string;
}
export interface SwarmRun {
  id: string;
  chatId: string;
  coordinatorAgentId: string;
  objective: string;
  status: 'planning' | 'running' | 'verifying' | 'completed' | 'stopped' | 'failed';
  workers: SwarmWorker[];
  synthesis: string;
  createdAt: number;
  updatedAt: number;
}
export interface BtwMessage {
  role: 'user' | 'assistant';
  text: string;
  createdAt: number;
}
export interface BtwResponse {
  answer: string;
  provider: string | null;
  model: string | null;
}

// ---------- event-driven routines ----------
export type EventRoutineTrigger =
  | 'webhook'
  | 'vault_change'
  | 'feed_match'
  | 'run_completed'
  | 'task_completed'
  | 'librarian_proposal'
  | 'composio_event';
export type WebhookProvider = 'generic' | 'github' | 'slack' | 'linear' | 'stripe' | 'sentry';
export interface WebhookProviderInfo {
  id: WebhookProvider;
  label: string;
  signatureHeader: string;
  filterKey: string;
  filterPlaceholder: string;
  setupHint: string;
}
export interface EventRoutine {
  id: string;
  agentId: string;
  name: string;
  prompt: string;
  triggerType: EventRoutineTrigger;
  filter: Record<string, string>;
  webhookToken: string | null;
  webhookPath: string | null;
  webhookProvider: WebhookProvider;
  hasWebhookSecret: boolean;
  cooldownSec: number;
  enabled: boolean;
  lastFiredAt: number | null;
  fireCount: number;
  createdAt: number;
  updatedAt: number;
}
export interface EventRoutineRun {
  id: string;
  routineId: string;
  agentId: string;
  runId: string | null;
  triggerType: EventRoutineTrigger;
  eventSummary: string;
  /** Trigger dispatch and the resulting Kanto run have separate lifecycles. */
  status: string;
  runStatus: string | null;
  runError: string | null;
  endedAt: number | null;
  createdAt: number;
}

// ---------- skill curator (Hermes built-in background skill maintenance) ----------
export interface CuratorConfig {
  enabled: boolean;
  intervalHours: number;
  minIdleHours: number;
  staleAfterDays: number;
  archiveAfterDays: number;
  consolidate: boolean;
  pruneBuiltins: boolean;
  backupEnabled: boolean;
  backupKeep: number;
}

export interface CuratorState {
  lastRunAt: string | null;
  lastRunDurationSeconds: number | null;
  lastRunSummary: string | null;
  lastReportPath: string | null;
  paused: boolean;
  runCount: number;
}

export type CuratorSkillProvenance = 'agent' | 'bundled' | 'hub' | 'external';
export type CuratorSkillLifecycle = 'active' | 'stale' | 'archived';
export type CuratorSkillAction = 'pin' | 'unpin' | 'lock' | 'unlock' | 'adopt' | 'archive' | 'restore';

export interface CuratorSkillInfo {
  name: string;
  provenance: CuratorSkillProvenance;
  managed: boolean;
  unmanaged: boolean;
  state: CuratorSkillLifecycle;
  pinned: boolean;
  locked: boolean;
  useCount: number;
  viewCount: number;
  patchCount: number;
  activityCount: number;
  lastActivityAt: string | null;
  createdAt: string | null;
  archivedAt: string | null;
}

export interface CuratorBackupInfo {
  id: string;
  reason: string;
  createdAt: string | null;
  archiveBytes: number;
  skillFiles: number;
}

export interface CuratorLedgerEntry {
  id: string;
  ts: string;
  actor: string;
  action: string;
  skill: string;
  detail: string | null;
}

export interface CuratorCounts {
  total: number;
  managed: number;
  active: number;
  stale: number;
  archived: number;
  pinned: number;
  locked: number;
  unmanaged: number;
  bundled: number;
  hub: number;
}

export interface CuratorAgentSummary {
  agentId: string;
  name: string;
  profile: string;
  enabled: boolean;
  paused: boolean;
  consolidate: boolean;
  runCount: number;
  lastRunAt: string | null;
  lastRunSummary: string | null;
  managedCount: number;
  staleCount: number;
  pinnedCount: number;
  lockedCount: number;
  unmanagedCount: number;
  archivedCount: number;
  backupCount: number;
}

export interface CuratorAgentSnapshot {
  agentId: string;
  name: string;
  profile: string;
  hermesInstalled: boolean;
  config: CuratorConfig;
  state: CuratorState;
  counts: CuratorCounts;
  skills: CuratorSkillInfo[];
  backups: CuratorBackupInfo[];
  ledger: CuratorLedgerEntry[];
  lastReport: string | null;
}

export interface CuratorOverview {
  hermesInstalled: boolean;
  agents: CuratorAgentSummary[];
  selected: CuratorAgentSnapshot | null;
}

export interface CuratorActionResult {
  ok: boolean;
  output: string;
  snapshot: CuratorAgentSnapshot;
}

// ---------- prompt queue ----------
export interface QueuedPrompt {
  id: string;
  chatId: string;
  agentId: string | null;
  text: string;
  attachmentIds: string[];
  attachments: Attachment[];
  /** When true, automatically dispatches as soon as the current run finishes. When false, staged until Run or another message is sent. */
  autoSend: boolean;
  originDevice: string | null;
  createdAt: number;
}

// ---------- cross-device & remote machines ----------
export type RemoteDeviceKind = 'mac' | 'linux' | 'server' | 'vps' | 'windows' | 'other';
export type RemoteDeviceStatus = 'online' | 'offline' | 'auth_error' | 'unknown';

export interface RemoteDevice {
  id: string;
  name: string;
  kind: RemoteDeviceKind;
  host: string;
  port: number;
  username: string;
  sshKeyPath: string;
  workspacePath: string;
  os: string;
  tags: string[];
  notes: string;
  allowShell: boolean;
  allowFiles: boolean;
  lastSeenAt: number | null;
  lastStatus: RemoteDeviceStatus;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ConnectedClient {
  id: string;
  name: string;
  platform: string;
  userAgent: string;
  activeChatId: string | null;
  connectedAt: number;
  lastSeenAt: number;
}

export interface DeviceActionEvent {
  id: string;
  targetDeviceId: string | null;
  targetName: string | null;
  action: 'open_url' | 'clipboard' | 'notify';
  url?: string;
  text?: string;
  title?: string;
  body?: string;
  chatId?: string | null;
  agentId?: string | null;
  createdAt: number;
}

export interface TailscalePeer {
  id: string;
  hostname: string;
  dnsName: string;
  ips: string[];
  os: string;
  online: boolean;
  active: boolean;
  isSelf: boolean;
  lastSeen: string | null;
  alreadyPaired: boolean;
}

export interface TailscaleStatus {
  installed: boolean;
  running: boolean;
  backendState: string;
  self: TailscalePeer | null;
  peers: TailscalePeer[];
  error: string | null;
}

export interface AuthSessionInfo {
  id: string;
  label: string;
  createdAt: number;
  expiresAt: number;
  current: boolean;
}

export interface DevicesOverview {
  host: {
    hostname: string;
    platform: string;
    arch: string;
    user: string;
    home: string;
    publicUrl: string | null;
  };
  tailscale: TailscaleStatus;
  clients: ConnectedClient[];
  remoteDevices: RemoteDevice[];
  sessions: AuthSessionInfo[];
}

// ---------- client-side MCP Hub ----------
export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
  /** MCP Tasks: whether the server lets this tool run as a long-running task. */
  taskSupport?: 'forbidden' | 'optional' | 'required';
}

/** A skill a connected MCP server ships as a SKILL.md resource (Skills over MCP). */
export interface McpSkillInfo {
  name: string;
  description: string;
  uri: string;
  /** Other resources in the same skill folder (reference notes, scripts), loaded only on request. */
  files: { uri: string; name: string }[];
}

/** A prompt (reusable workflow template) a connected MCP server offers. */
export interface McpPromptInfo {
  name: string;
  title?: string;
  description: string;
  arguments: { name: string; description?: string; required?: boolean }[];
}

/** One field of an MCP elicitation form, reduced to what the card can render. */
export interface ElicitField {
  name: string;
  title: string;
  description?: string;
  type: 'string' | 'number' | 'integer' | 'boolean' | 'enum' | 'multi';
  required: boolean;
  format?: 'email' | 'uri' | 'date' | 'date-time';
  options?: { value: string; label: string }[];
  min?: number;
  max?: number;
  default?: string | number | boolean | string[];
}

export interface McpServerRecord {
  id: string;
  name: string;
  transport: 'stdio' | 'http';
  command: string;
  args: string[];
  url: string;
  headers: Record<string, string>;
  env: Record<string, string>;
  enabled: boolean;
  agentIds: string[];
  cachedTools: McpToolInfo[];
  cachedSkills: McpSkillInfo[];
  cachedPrompts: McpPromptInfo[];
  /** The owner chose to let agents use this server's skills and prompts (third-party instructions). */
  skillsEnabled: boolean;
  /** Whether the server can run tool calls as background tasks. */
  supportsTasks: boolean;
  lastStatus: 'untested' | 'ok' | 'error';
  lastError: string | null;
  lastCheckedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

// ---------- multi-step playbooks ----------
export type PlaybookStepKind = 'agent' | 'condition' | 'approval' | 'notify' | 'save_vault';

export interface PlaybookStep {
  id: string;
  title: string;
  kind: PlaybookStepKind;
  /** For 'agent': prompt template (supports {{input}} and {{steps.<id>.output}}). */
  prompt?: string;
  /** Optional agent override for 'agent' step. */
  agentId?: string | null;
  /** For 'condition': source step id (defaults to previous step), operator & match value. */
  sourceStepId?: string;
  operator?: 'contains' | 'not_contains' | 'matches_regex' | 'non_empty';
  matchValue?: string;
  /** For 'approval' & 'notify': message template. */
  message?: string;
  /** For 'notify': priority. */
  priority?: NotificationPriority;
  /** For 'save_vault': target vault path template & content template. */
  vaultPath?: string;
  content?: string;
}

export interface Playbook {
  id: string;
  name: string;
  description: string;
  agentId: string;
  enabled: boolean;
  steps: PlaybookStep[];
  lastRunAt: number | null;
  lastStatus: string | null;
  runCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface PlaybookStepResult {
  stepId: string;
  title: string;
  kind: PlaybookStepKind;
  status: 'pending' | 'running' | 'awaiting_approval' | 'completed' | 'skipped' | 'failed';
  output: string;
  error?: string | null;
  startedAt: number | null;
  endedAt: number | null;
}

export interface PlaybookRun {
  id: string;
  playbookId: string;
  playbookName: string;
  agentId: string;
  chatId: string | null;
  status: 'running' | 'awaiting_approval' | 'completed' | 'failed' | 'cancelled';
  input: string;
  currentStepIndex: number;
  stepResults: PlaybookStepResult[];
  error: string | null;
  startedAt: number;
  endedAt: number | null;
}

// ---------- native macOS integration & structured browser ----------
export interface MacosNativeSettings {
  supported: boolean;
  enabled: boolean;
  calendar: boolean;
  reminders: boolean;
  notes: boolean;
  contacts: boolean;
  shortcuts: boolean;
  clipboard: boolean;
  finder: boolean;
  mail: boolean;
}

export interface BrowserStatus {
  available: boolean;
  executablePath: string | null;
  activeSessions: number;
  cdpUrl: string | null;
}

// ---------- stateful watchers (web & local folders) ----------
export type WatcherKind = 'web' | 'folder';
export type WatcherConditionType = 'any_change' | 'contains' | 'not_contains' | 'regex' | 'price_below';

export interface WatcherRecord {
  id: string;
  name: string;
  kind: WatcherKind;
  target: string;
  selector: string;
  conditionType: WatcherConditionType;
  conditionValue: string;
  intervalSec: number;
  agentId: string;
  playbookId: string | null;
  prompt: string;
  enabled: boolean;
  lastHash: string;
  lastSnapshot: string;
  lastCheckedAt: number | null;
  lastChangedAt: number | null;
  lastStatus: string;
  lastError: string | null;
  changeCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface WatcherEventRecord {
  id: string;
  watcherId: string;
  summary: string;
  diffText: string;
  payload: Record<string, unknown>;
  createdAt: number;
}

// ---------- Tool Forge (self-extending custom tools) ----------
export type CustomToolRuntime = 'node' | 'python';
export type CustomToolRisk = 'read' | 'internal' | 'external-send';

export interface CustomToolRecord {
  id: string;
  name: string;
  description: string;
  runtime: CustomToolRuntime;
  code: string;
  inputSchema: Record<string, unknown>;
  risk: CustomToolRisk;
  secretNames: string[];
  enabled: boolean;
  agentIds: string[];
  runCount: number;
  lastStatus: 'untested' | 'ok' | 'error';
  lastError: string | null;
  lastRunAt: number | null;
  createdAt: number;
  updatedAt: number;
}

// ---------- Deep Research runs ----------
export interface ResearchRun {
  id: string;
  chatId: string;
  agentId: string;
  topic: string;
  status: 'running' | 'completed' | 'stopped' | 'failed';
  phase: string;
  subQuestions: string[];
  sources: { title: string; url: string }[];
  vaultPath: string | null;
  pdfAttachmentId: string | null;
  summary: string;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}




// ---------- pinned artifact apps ----------
/** An HTML or SVG artifact the owner pinned as a standing mini-app. */
export interface PinnedApp {
  id: string;
  agentId: string;
  /** Where it was first shown. */
  chatId: string;
  /** The artifact the app currently shows (the newest revision). */
  artifactId: string;
  title: string;
  kind: 'html' | 'svg';
  content: string;
  version: number;
  /** The owner allows the app to send messages to its agent through window.kano.ask. */
  allowAsk: boolean;
  /** Bytes of saved app state. */
  stateBytes: number;
  createdAt: number;
  updatedAt: number;
}

/** What an agent is given: its instructions, remembered facts, the rendered memory files and its skills. */
export interface AgentContextSnapshot {
  agentId: string;
  instructions: { text: string; hash: string; limit: number };
  facts: Fact[];
  files: { user: string; memory: string; userLimit: number; memoryLimit: number };
  skills: SkillInfo[];
  skillsError: string | null;
  mcpSkills: { serverId: string; server: string; enabled: boolean; skills: { name: string; description: string }[]; prompts: { name: string; description: string }[] }[];
  draft: { chatId: string; seq: number; body: Extract<CardBody, { card: 'instructions_draft' }> } | null;
  drafting: { chatId: string; runId: string } | null;
}
