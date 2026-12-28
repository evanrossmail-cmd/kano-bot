export type MemoryScope = 'global' | 'agent' | 'project' | 'conversation' | 'core';

export type EpistemicType =
  | 'user_explicit'
  | 'verified_external'
  | 'agent_observed'
  | 'inferred'
  | 'unconfirmed';

export type MemoryStatus = 'active' | 'superseded' | 'conflicted' | 'stale' | 'deleted';

export type MemorySyncState = 'synced' | 'pending' | 'fallback' | 'error';

export type HindsightMode = 'local' | 'remote' | 'cloud' | 'disabled';

export interface HindsightSettings {
  mode: HindsightMode;
  /** Used when mode is 'remote' or 'cloud'. Local mode always uses 127.0.0.1:config.hindsightPort. */
  remoteUrl: string;
  /** LLM backend for Hindsight retain/reflect/consolidation (e.g. openai, anthropic, gemini, ollama, openai-codex, openrouter). */
  llmProvider: string;
  llmModel: string;
  llmBaseUrl: string;
  /** Optional lighter model override for retain extraction. */
  retainModel: string;
  /** Automatic post-turn retention enabled globally. */
  autoRetain: boolean;
  /** Automatic pre-turn recall injection enabled globally. */
  autoRecall: boolean;
  /** Default token budget for pre-turn recalled memory context. */
  defaultTokenBudget: number;
  /** Maximum memory results injected per turn. */
  maxInjectedMemories: number;
  /** Librarian cadence in minutes (0 = manual/event-only). */
  librarianIntervalMinutes: number;
  /** Whether Librarian runs event-driven after batches of retained turns. */
  librarianEventDriven: boolean;
  /** Custom regex/keyword exclusions that must never be retained. */
  exclusions: string[];
  /** Custom external Obsidian vault path (empty = default ~/.kanobot/vault). */
  vaultPath: string;
  /** Retention days for conversation-scoped memories (0 = indefinite). */
  conversationRetentionDays: number;
}

export interface HindsightRuntimeStatus {
  mode: HindsightMode;
  state: 'running' | 'starting' | 'stopped' | 'degraded' | 'unavailable' | 'disabled' | 'external';
  installed: boolean;
  url: string;
  baseUrl?: string;
  version: string | null;
  detail: string;
  pid: number | null;
  startedAt: number | null;
  lastHealthAt: number | null;
  restarts: number;
  queueDepth: number;
  queuePending?: number;
  queueFailed?: number;
}

export interface MemoryPolicy {
  entityType: 'agent' | 'project';
  entityId: string;
  readGlobal: boolean;
  writeGlobal: boolean;
  readAgent: boolean;
  writeAgent: boolean;
  autoRetain: boolean;
  autoRecall: boolean;
  vaultRead: boolean;
  vaultWrite: boolean;
  coreWrite: boolean;
  tokenBudget: number;
  retentionDays: number;
  updatedAt: number;
}

export interface ProjectAgentAccess {
  projectId: string;
  agentId: string;
  role: 'read' | 'write' | 'none';
  updatedAt: number;
}

export interface MemoryRecord {
  id: string;
  providerId: string | null;
  documentId: string | null;
  bankId: string;
  scope: MemoryScope;
  agentId: string | null;
  projectId: string | null;
  chatId: string | null;
  runId: string | null;
  content: string;
  category: string;
  epistemicType: EpistemicType;
  importance: number;
  confidence: number;
  pinnedCore: boolean;
  tags: string[];
  entities: string[];
  source: Record<string, unknown>;
  sourceVaultPath: string | null;
  supersededBy: string | null;
  status: MemoryStatus;
  syncState: MemorySyncState;
  syncError: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface MemoryRecallItem {
  id: string;
  providerMemoryId: string | null;
  bankId: string;
  scope: MemoryScope;
  content: string;
  score: number;
  epistemicType: EpistemicType;
  importance: number;
  agentId: string | null;
  projectId: string | null;
  chatId: string | null;
  vaultPath: string | null;
  sourceLabel: string;
  tags: string[];
  entities: string[];
  createdAt: number | null;
  type: 'world' | 'experience' | 'observation' | 'vault' | 'core';
}

export interface MemoryAttribution {
  id: string;
  runId: string;
  chatId: string;
  rowSeq: number | null;
  agentId: string;
  memoryId: string | null;
  providerMemoryId: string | null;
  vaultPath: string | null;
  scope: MemoryScope;
  sourceLabel: string;
  snippet: string;
  score: number;
  epistemicType: EpistemicType;
  flagged: boolean;
  flaggedReason: string | null;
  createdAt: number;
}

export interface MemoryProviderRetainInput {
  bankId: string;
  content: string;
  context?: string;
  documentId?: string;
  tags?: string[];
  metadata?: Record<string, string>;
  timestamp?: string;
  entities?: Array<{ text: string; type?: string }>;
  async?: boolean;
  updateMode?: 'replace' | 'append';
}

export interface MemoryProviderRetainResult {
  ok: boolean;
  providerId?: string;
  operationId?: string;
  async?: boolean;
}

export interface MemoryProviderRecallInput {
  bankId: string;
  query: string;
  maxTokens?: number;
  budget?: 'low' | 'mid' | 'high';
  types?: Array<'world' | 'experience' | 'observation'>;
  tags?: string[];
  tagsMatch?: 'any' | 'all' | 'any_strict' | 'all_strict' | 'exact';
  limit?: number;
}

export interface MemoryProviderRecallHit {
  id: string;
  text: string;
  type: 'world' | 'experience' | 'observation';
  score: number;
  documentId?: string | null;
  tags?: string[];
  entities?: string[];
  metadata?: Record<string, unknown>;
  mentionedAt?: string | null;
  occurredStart?: string | null;
}

export interface MemoryProviderReflectResult {
  text: string;
  basedOn: Array<{ id: string; text: string; type?: string }>;
  provider: string;
}

export interface ProviderGraphData {
  nodes: Array<{
    id: string;
    label: string;
    type: string;
    bankId: string;
    metadata?: Record<string, unknown>;
  }>;
  edges: Array<{
    source: string;
    target: string;
    relation: string;
    weight?: number;
  }>;
}

/**
 * Provider abstraction keeping Kanto independent of any single memory backend.
 * Hindsight is the primary implementation; SQLite fallback provides continuity
 * when Hindsight is offline or disabled.
 */
export interface MemoryProvider {
  readonly name: string;
  isAvailable(): Promise<boolean>;
  ensureBank(bankId: string, opts?: { name?: string; mission?: string }): Promise<void>;
  retain(input: MemoryProviderRetainInput): Promise<MemoryProviderRetainResult>;
  recall(input: MemoryProviderRecallInput): Promise<MemoryProviderRecallHit[]>;
  reflect(bankId: string, query: string, opts?: { context?: string; budget?: 'low' | 'mid' | 'high'; tags?: string[] }): Promise<MemoryProviderReflectResult>;
  deleteMemory(bankId: string, memoryId: string): Promise<boolean>;
  deleteDocument(bankId: string, documentId: string): Promise<boolean>;
  getGraph(bankId: string, opts?: { limit?: number }): Promise<ProviderGraphData>;
}

export interface LibrarianProposal {
  id: string;
  kind:
    | 'contradiction'
    | 'duplicate_merge'
    | 'stale_review'
    | 'vault_update'
    | 'project_summary'
    | 'lesson'
    | 'unresolved_question'
    | 'link_suggestion';
  title: string;
  summary: string;
  severity: 'info' | 'warn' | 'action';
  status: 'pending' | 'approved' | 'rejected' | 'applied';
  scope: MemoryScope;
  agentId: string | null;
  projectId: string | null;
  targetMemoryIds: string[];
  targetVaultPath: string | null;
  payload: Record<string, unknown>;
  createdAt: number;
  resolvedAt: number | null;
}

export interface MemoryActivityEvent {
  id: string;
  kind: 'retain' | 'recall' | 'reflect' | 'correct' | 'forget' | 'vault_write' | 'vault_index' | 'librarian' | 'migrate' | 'sync' | 'flag';
  actor: string;
  scope: string | null;
  agentId: string | null;
  projectId: string | null;
  chatId: string | null;
  summary: string;
  detail: Record<string, unknown>;
  createdAt: number;
}
