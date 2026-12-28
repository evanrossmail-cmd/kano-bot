import { getAgentCore, listAgentsCore } from '../agents.js';
import { db, now } from '../db.js';
import { getHindsightSettings, hindsightService } from '../hindsight/service.js';
import { recordChange, registerRestorer, type Actor } from '../history.js';
import { hub } from '../lib/hub.js';
import { newId } from '../lib/ids.js';
import { log } from '../lib/log.js';
import { forgetFact, listFacts, onFactChanged, renderAllFiles, updateFact } from '../memory.js';
import type { Fact } from '../types.js';
import { hindsightProvider } from './hindsight-provider.js';
import {
  authorizedProjectIdsForAgent,
  bankIdForScope,
  canReadScope,
  canWriteScope,
  closedProjectIdsForAgent,
  getChatMemoryMeta,
  getMemoryPolicy,
  isChatPrivate,
} from './policies.js';
import { containsSecret, formatMemoryContextBlock, isConversationalNoise, scrubForMemory } from './scrub.js';
import { sqliteFallbackProvider, syncMemoryRecordFts } from './sqlite-fallback.js';
import type {
  EpistemicType,
  MemoryActivityEvent,
  MemoryAttribution,
  MemoryProvider,
  MemoryRecallItem,
  MemoryRecord,
  MemoryScope,
  MemoryStatus,
  MemorySyncState,
} from './types.js';
import { plural } from '../activity.js';

type AuthActor =
  | { kind: 'owner'; label?: string }
  | { kind: 'agent'; agentId: string; label?: string }
  | { kind: 'mcp'; sharedOnly: boolean; writeAllowed: boolean; label?: string }
  | { kind: 'librarian'; label?: string };

function toPolicyActor(actor: AuthActor): { kind: 'owner' } | { kind: 'agent'; agentId: string } | { kind: 'mcp'; sharedOnly: boolean; writeAllowed: boolean } {
  if (actor.kind === 'librarian' || actor.kind === 'owner') return { kind: 'owner' };
  if (actor.kind === 'agent') return { kind: 'agent', agentId: actor.agentId };
  return { kind: 'mcp', sharedOnly: actor.sharedOnly, writeAllowed: actor.writeAllowed };
}

function toHistoryActor(actor: AuthActor): Actor {
  if (actor.kind === 'agent') {
    const a = getAgentCore(actor.agentId);
    return { kind: 'agent', id: actor.agentId, name: a?.name ?? actor.label ?? actor.agentId };
  }
  if (actor.kind === 'mcp') return { kind: 'system', id: 'mcp', name: actor.label ?? 'MCP client' };
  if (actor.kind === 'librarian') return { kind: 'system', id: 'librarian', name: 'Librarian' };
  return { kind: 'owner', id: null, name: actor.label ?? 'You' };
}

function actorLabel(actor: AuthActor): string {
  if (actor.label) return actor.label;
  if (actor.kind === 'agent') return getAgentCore(actor.agentId)?.name ?? actor.agentId;
  return actor.kind;
}

function parseJsonArr(raw: unknown): string[] {
  if (typeof raw !== 'string') return [];
  try {
    const p = JSON.parse(raw);
    return Array.isArray(p) ? p.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function parseJsonObj(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string') return {};
  try {
    const p = JSON.parse(raw);
    return p && typeof p === 'object' ? p : {};
  } catch {
    return {};
  }
}

function rowToRecord(r: any): MemoryRecord {
  return {
    id: r.id,
    providerId: r.provider_id ?? null,
    documentId: r.document_id ?? null,
    bankId: r.bank_id,
    scope: r.scope as MemoryScope,
    agentId: r.agent_id ?? null,
    projectId: r.project_id ?? null,
    chatId: r.chat_id ?? null,
    runId: r.run_id ?? null,
    content: r.content,
    category: r.category ?? 'fact',
    epistemicType: (r.epistemic_type ?? 'agent_observed') as EpistemicType,
    importance: Number(r.importance ?? 2),
    confidence: Number(r.confidence ?? 0.8),
    pinnedCore: Boolean(r.pinned_core),
    tags: parseJsonArr(r.tags),
    entities: parseJsonArr(r.entities),
    source: parseJsonObj(r.source_json),
    sourceVaultPath: r.source_vault_path ?? null,
    supersededBy: r.superseded_by ?? null,
    status: (r.status ?? 'active') as MemoryStatus,
    syncState: (r.sync_state ?? 'pending') as MemorySyncState,
    syncError: r.sync_error ?? null,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

// ---------- Retrieval cache with invalidation ----------

const recallCache = new Map<string, { at: number; items: MemoryRecallItem[] }>();
const CACHE_TTL_MS = 30_000;
const RECALL_CACHE_MAX = 200;

function setRecallCache(key: string, items: MemoryRecallItem[]) {
  const ts = Date.now();
  recallCache.delete(key);
  recallCache.set(key, { at: ts, items });
  if (recallCache.size > RECALL_CACHE_MAX) {
    for (const [k, v] of recallCache) {
      if (ts - v.at > CACHE_TTL_MS || recallCache.size > RECALL_CACHE_MAX) recallCache.delete(k);
      if (recallCache.size <= Math.floor(RECALL_CACHE_MAX * 0.75)) break;
    }
  }
}

export function invalidateRecallCache() {
  recallCache.clear();
}

// ---------- Provider selection ----------

export async function activeProvider(): Promise<MemoryProvider> {
  if (await hindsightProvider.isAvailable()) return hindsightProvider;
  return sqliteFallbackProvider;
}

// ---------- Activity stream ----------

let activityWritesSincePrune = 0;

export function logMemoryActivity(input: {
  kind: MemoryActivityEvent['kind'];
  actor: string;
  scope?: string | null;
  agentId?: string | null;
  projectId?: string | null;
  chatId?: string | null;
  summary: string;
  detail?: Record<string, unknown>;
}) {
  const id = newId('mact');
  const ts = now();
  try {
    db.prepare(`
      INSERT INTO memory_activity(id, kind, actor, scope, agent_id, project_id, chat_id, summary, detail_json, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)
    `).run(
      id,
      input.kind,
      input.actor,
      input.scope ?? null,
      input.agentId ?? null,
      input.projectId ?? null,
      input.chatId ?? null,
      input.summary.slice(0, 400),
      JSON.stringify(input.detail ?? {}),
      ts,
    );
    // Keep activity log bounded to recent 5,000 entries, pruned periodically rather than every insert.
    if (++activityWritesSincePrune >= 50) {
      activityWritesSincePrune = 0;
      const cutoff = db.prepare('SELECT created_at FROM memory_activity ORDER BY created_at DESC LIMIT 1 OFFSET 4999').get() as { created_at: number } | undefined;
      if (cutoff) db.prepare('DELETE FROM memory_activity WHERE created_at < ?').run(cutoff.created_at);
    }
  } catch (e: any) {
    log.warn('memory', `activity log error: ${e?.message ?? e}`);
  }
}

export function listMemoryActivity(f: { kind?: string; agentId?: string; projectId?: string; limit?: number } = {}): MemoryActivityEvent[] {
  const where: string[] = [];
  const args: unknown[] = [];
  if (f.kind) {
    const aliasMap: Record<string, string[]> = {
      update: ['correct', 'update'],
      delete: ['forget', 'delete'],
      vault: ['vault_write', 'vault_index', 'vault'],
      flag: ['flag', 'flagged'],
    };
    const kinds = aliasMap[f.kind];
    if (kinds) {
      where.push(`kind IN (${kinds.map(() => '?').join(',')})`);
      args.push(...kinds);
    } else {
      where.push('kind=?');
      args.push(f.kind);
    }
  }
  if (f.agentId) { where.push('agent_id=?'); args.push(f.agentId); }
  if (f.projectId) { where.push('project_id=?'); args.push(f.projectId); }
  const limit = Math.max(1, Math.min(200, f.limit ?? 80));
  const sql = `SELECT * FROM memory_activity${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT ?`;
  return (db.prepare(sql).all(...args, limit) as any[]).map((r) => ({
    id: r.id,
    kind: r.kind,
    actor: r.actor,
    scope: r.scope ?? null,
    agentId: r.agent_id ?? null,
    projectId: r.project_id ?? null,
    chatId: r.chat_id ?? null,
    summary: r.summary,
    detail: parseJsonObj(r.detail_json),
    createdAt: Number(r.created_at),
  }));
}

// ---------- Core Memory (Hermes USER.md / MEMORY.md, written by memory.ts) ----------

let coreSyncTimer: NodeJS.Timeout | null = null;
function scheduleCoreSync() {
  if (coreSyncTimer) return;
  coreSyncTimer = setTimeout(() => {
    coreSyncTimer = null;
    try { renderAllFiles(); } catch (e: any) { log.warn('memory', `core sync: ${e?.message ?? e}`); }
  }, 200);
  coreSyncTimer.unref();
}

// ---------- Durable Outbox Queue ----------

/** Forget what is still waiting to be sent for a document (it is about to be replaced or sent directly). */
export function dropQueuedDocument(bankId: string, documentId: string) {
  db.prepare("DELETE FROM memory_queue WHERE bank_id=? AND op IN ('retain','delete_document') AND json_extract(payload_json,'$.documentId')=?")
    .run(bankId, documentId);
}

function enqueueOutbox(op: 'retain' | 'delete' | 'delete_document', bankId: string, payload: Record<string, unknown>) {
  const id = newId('mq');
  const ts = now();
  // The newest instruction for a document replaces whatever is still waiting for it. Otherwise an older
  // one that failed and is retried later would bring back deleted text, or undo a correction.
  if (typeof payload.documentId === 'string' && payload.updateMode !== 'append') dropQueuedDocument(bankId, payload.documentId);
  db.prepare(`
    INSERT INTO memory_queue(id, op, bank_id, payload_json, attempts, next_attempt_at, created_at)
    VALUES (?,?,?,?,0,?,?)
  `).run(id, op, bankId, JSON.stringify(payload), ts, ts);
  scheduleQueueFlush(250);
}

let queueTimer: NodeJS.Timeout | null = null;
let flushing = false;

function scheduleQueueFlush(delayMs = 500) {
  if (queueTimer) return;
  queueTimer = setTimeout(() => {
    queueTimer = null;
    void flushMemoryQueue();
  }, delayMs);
  queueTimer.unref();
}

/** Delete a document from Hindsight, now or as soon as it can be reached. */
export function queueDocumentDeletion(bankId: string, documentId: string) {
  enqueueOutbox('delete_document', bankId, { documentId });
}

/** `retryAll` also tries what is waiting out a delay or was given up on. */
export async function flushMemoryQueue(opts: { retryAll?: boolean } = {}): Promise<{ processed: number; remaining: number }> {
  if (opts.retryAll) db.prepare('UPDATE memory_queue SET attempts=0, next_attempt_at=? WHERE attempts > 0').run(now());
  if (flushing) return { processed: 0, remaining: pendingQueueCount() };
  flushing = true;
  let processed = 0;
  let retryMs = 10_000;
  try {
    const avail = await hindsightProvider.isAvailable();
    if (!avail) retryMs = 30_000;
    if (!avail) return { processed: 0, remaining: pendingQueueCount() };

    const items = db.prepare(`
      SELECT * FROM memory_queue
      WHERE next_attempt_at <= ? AND attempts < 10
      ORDER BY created_at ASC
      LIMIT 25
    `).all(now()) as any[];

    for (const item of items) {
      const payload = parseJsonObj(item.payload_json);
      try {
        if (item.op === 'retain') {
          await hindsightProvider.retain({
            bankId: item.bank_id,
            content: String(payload.content ?? ''),
            context: payload.context ? String(payload.context) : undefined,
            documentId: payload.documentId ? String(payload.documentId) : undefined,
            tags: Array.isArray(payload.tags) ? payload.tags.map(String) : undefined,
            metadata: payload.metadata && typeof payload.metadata === 'object' ? (payload.metadata as Record<string, string>) : undefined,
            timestamp: payload.timestamp ? String(payload.timestamp) : undefined,
            updateMode: payload.updateMode === 'append' ? 'append' : 'replace',
            async: true,
          });
          if (payload.recordId) {
            // Syncing is not an edit, so the memory keeps its own date.
            db.prepare("UPDATE memory_records SET sync_state='synced', sync_error=NULL WHERE id=?").run(String(payload.recordId));
            // Forgotten or replaced while it was being sent: take it out again.
            const live = db.prepare('SELECT status, bank_id FROM memory_records WHERE id=?').get(String(payload.recordId)) as { status: string; bank_id: string } | undefined;
            if (payload.documentId && live && (live.bank_id !== item.bank_id || !SEARCHABLE_STATUSES.has(live.status))) {
              enqueueOutbox('delete_document', item.bank_id, { documentId: payload.documentId });
            }
          }
        } else if (item.op === 'delete_document') {
          if (!(await hindsightProvider.deleteDocument(item.bank_id, String(payload.documentId ?? '')))) throw new Error('Hindsight did not delete the document.');
        } else if (item.op === 'delete') {
          if (!(await hindsightProvider.deleteMemory(item.bank_id, String(payload.providerId ?? '')))) throw new Error('Hindsight did not delete the memory.');
        }
        db.prepare('DELETE FROM memory_queue WHERE id=?').run(item.id);
        processed += 1;
      } catch (e: any) {
        const attempts = Number(item.attempts ?? 0) + 1;
        const backoff = Math.min(300_000, 3_000 * Math.pow(2, attempts));
        const errMsg = String(e?.message ?? e).slice(0, 300);
        db.prepare('UPDATE memory_queue SET attempts=?, last_error=?, next_attempt_at=? WHERE id=?')
          .run(attempts, errMsg, now() + backoff, item.id);
        if (payload.recordId) {
          db.prepare("UPDATE memory_records SET sync_state='error', sync_error=? WHERE id=?").run(errMsg, String(payload.recordId));
        }
      }
    }
  } finally {
    flushing = false;
    // A full batch usually means there is more ready to go.
    if (pendingQueueCount() > 0) scheduleQueueFlush(processed >= 25 ? 500 : retryMs);
  }
  return { processed, remaining: pendingQueueCount() };
}

export function pendingQueueCount(): number {
  const r = db.prepare('SELECT COUNT(*) AS n FROM memory_queue WHERE attempts < 10').get() as { n: number };
  return Number(r?.n ?? 0);
}

// ---------- One memory, two stores ----------
// The older fact ledger (memory.ts) still fills the agents' memory files, voice calls and the memory map, and most
// memories are written to both. Correcting or forgetting either one does the same to the other, so a forgotten
// memory is really gone.

const sameText = (record: string, fact: string) => normContent(record.replace(/\s+/g, ' ').trim().slice(0, 600)) === normContent(fact);

/** Facts that say the same as this memory, to the same audience. */
function factsSaying(m: MemoryRecord): Fact[] {
  const shared = m.scope === 'global' || (m.scope === 'core' && !m.agentId);
  return listFacts().filter((f) => sameText(m.content, f.text) && (
    m.scope === 'project' ? f.projectId === m.projectId
      : shared ? f.scope === 'shared' || f.source.kind === 'agent-memory' // the copy an agent's own file once made of it
        : f.scope !== 'shared' && f.agentId === m.agentId));
}

function mirrorToFacts(before: MemoryRecord, after: MemoryRecord | null) {
  try {
    const actor: Actor = { kind: 'system', id: 'memory', name: 'Second Brain' };
    for (const f of factsSaying(before)) {
      const shared = !!after && (after.scope === 'global' || (after.scope === 'core' && !after.agentId));
      const sameAudience = !!after && after.scope === before.scope && after.agentId === before.agentId && after.projectId === before.projectId;
      const to = !after ? null
        : sameAudience ? {}
          : shared ? { scope: 'shared' as const, agentId: null }
            : (after.scope === 'agent' || after.scope === 'core') && after.agentId ? { scope: 'agent' as const, agentId: after.agentId } : null;
      if (!after || !to) { forgetFact(f.id, actor); continue; }
      const basis = after.epistemicType === 'user_explicit' ? 'stated' as const : f.basis;
      if (sameAudience && sameText(after.content, f.text) && after.content.slice(0, 600) === f.text && basis === f.basis) continue;
      updateFact(f.id, { text: after.content, basis, ...to }, actor);
    }
  } catch (e: any) { log.warn('memory', `mirror to facts: ${e?.message ?? e}`); }
}

onFactChanged(({ before, after }) => {
  const rows = db.prepare(`
    SELECT * FROM memory_records WHERE deleted_at IS NULL AND status IN ('active','conflicted','stale')
      AND (document_id=? OR (CASE ?
        WHEN 'shared' THEN (scope IN ('global','core') AND agent_id IS NULL) OR (scope='project' AND project_id=?)
        WHEN 'project' THEN (scope='project' AND project_id=?) OR (scope='agent' AND agent_id=?)
        ELSE scope IN ('agent','core') AND agent_id=? END))
  `).all(`legacy-fact:${before.id}`, before.scope, before.projectId, before.projectId, before.agentId, before.agentId) as any[];
  const owner: AuthActor = { kind: 'owner', label: 'You' };
  for (const rec of rows.map(rowToRecord).filter((r) => sameText(r.content, before.text))) {
    const work = !after ? forgetMemory(rec.id, owner) : updateMemory(rec.id, {
      ...(normContent(after.text) !== normContent(before.text) ? { content: after.text } : {}),
      ...(after.basis === 'stated' ? { epistemicType: 'user_explicit' as const } : {}),
      ...(after.scope === before.scope && after.agentId === before.agentId ? {}
        : after.scope === 'shared' ? { scope: 'global' as const, agentId: null, projectId: null }
          : after.scope === 'project' && after.projectId ? { scope: 'project' as const, agentId: after.agentId, projectId: after.projectId }
            : { scope: 'agent' as const, agentId: after.agentId, projectId: null }),
    }, owner);
    work.catch((e: any) => log.warn('memory', `mirror fact ${before.id}: ${e?.message ?? e}`));
  }
});

registerRestorer('memory', (c, opts) => {
  if (c.action !== 'create' || !getMemoryRecord(c.target_id)) return { ok: false, conflict: false, message: 'That memory is already gone.' };
  // The local copy goes at once; Hindsight's follows.
  forgetMemory(c.target_id, { kind: 'owner', label: opts.actor.name }).catch((e: any) => log.warn('memory', `undo: ${e?.message ?? e}`));
  return { ok: true, note: 'Memory forgotten.' };
});

/** A deleted agent's private memories go with it. */
export async function forgetAgentMemories(agentId: string): Promise<number> {
  const rows = db.prepare("SELECT id FROM memory_records WHERE deleted_at IS NULL AND agent_id=? AND scope IN ('agent','core')").all(agentId) as { id: string }[];
  for (const r of rows) await forgetMemory(r.id, { kind: 'owner', label: 'You' });
  return rows.length;
}

// ---------- Retain / Update / Supersede / Forget ----------

export interface RetainMemoryInput {
  content: string;
  scope: MemoryScope;
  agentId?: string | null;
  projectId?: string | null;
  chatId?: string | null;
  runId?: string | null;
  category?: string;
  epistemicType?: EpistemicType;
  importance?: number;
  confidence?: number;
  pinnedCore?: boolean;
  tags?: string[];
  entities?: string[];
  source?: Record<string, unknown>;
  sourceVaultPath?: string | null;
  documentId?: string | null;
  /** Skip Hindsight sync (used internally when mirroring vault doc that already syncs directly). */
  skipProviderSync?: boolean;
  /** Allow explicit user override to force synchronous Hindsight retain when available. */
  syncNow?: boolean;
}

const SEARCHABLE_STATUSES = new Set<string>(['active', 'conflicted', 'stale']);
const normContent = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

export async function retainMemory(input: RetainMemoryInput, actor: AuthActor): Promise<MemoryRecord> {
  const policyActor = toPolicyActor(actor);
  const effectiveAgentId = input.scope === 'agent' || (input.scope === 'core' && input.agentId)
    ? (input.agentId ?? (actor.kind === 'agent' ? actor.agentId : null))
    : input.agentId ?? null;

  if (!canWriteScope(policyActor, input.scope, { agentId: effectiveAgentId, projectId: input.projectId })) {
    throw new Error(`Permission denied: cannot write to ${input.scope} memory scope.`);
  }

  const rawText = input.content.replace(/\s+/g, ' ').trim().slice(0, 4000);
  if (!rawText) throw new Error('Memory content cannot be empty.');

  const secretHit = containsSecret(rawText);
  if (secretHit) {
    throw new Error(`Refused to store potential secret (${secretHit}). Keep credentials in Settings → Secrets (Keychain).`);
  }

  const settings = getHindsightSettings();
  const scrubbed = scrubForMemory(rawText, settings.exclusions);
  if (scrubbed.blocked) {
    throw new Error(scrubbed.blockReason ?? 'Memory blocked by privacy exclusion rule.');
  }

  const content = scrubbed.text.trim();
  const bankId = bankIdForScope(input.scope, { agentId: effectiveAgentId, projectId: input.projectId });
  const epistemicType: EpistemicType = input.epistemicType ?? (actor.kind === 'owner' ? 'user_explicit' : 'agent_observed');
  const tags = [...new Set([...(input.tags ?? []), `scope:${input.scope}`, `epistemic:${epistemicType}`].map((t) => t.replace(/^#/, '').trim().toLowerCase()).filter(Boolean))].slice(0, 24);
  const entities = [...new Set((input.entities ?? []).map((e) => e.trim()).filter(Boolean))].slice(0, 20);
  const importance = Math.max(1, Math.min(3, Math.round(input.importance ?? (epistemicType === 'user_explicit' ? 3 : 2))));
  const confidence = Math.max(0.1, Math.min(1.0, input.confidence ?? defaultConfidence(epistemicType)));
  const pinnedCore = Boolean(input.pinnedCore || input.scope === 'core');

  // Deduplicate exact normalized content within same bank & active status
  const existing = (db.prepare(`
    SELECT * FROM memory_records
    WHERE bank_id=? AND deleted_at IS NULL AND status='active'
    ORDER BY updated_at DESC LIMIT 250
  `).all(bankId) as any[]).find((r) => normContent(r.content) === normContent(content));

  if (existing) {
    // Upgrade epistemic confidence/importance if a stronger source confirms an existing memory
    const upgraded = Math.max(Number(existing.importance ?? 2), importance);
    const upgradedPin = existing.pinned_core || (pinnedCore ? 1 : 0);
    const upgradedEpistemic = epistemicRank(epistemicType) > epistemicRank(existing.epistemic_type) ? epistemicType : existing.epistemic_type;
    db.prepare('UPDATE memory_records SET importance=?, pinned_core=?, epistemic_type=?, updated_at=? WHERE id=?')
      .run(upgraded, upgradedPin, upgradedEpistemic, now(), existing.id);
    if (upgradedPin) scheduleCoreSync();
    invalidateRecallCache();
    return getMemoryRecord(existing.id)!;
  }

  const id = newId('mem');
  const documentId = input.documentId ?? `kano-mem:${id}`;
  const ts = now();

  db.prepare(`
    INSERT INTO memory_records(
      id, provider_id, document_id, bank_id, scope, agent_id, project_id, chat_id, run_id,
      content, category, epistemic_type, importance, confidence, pinned_core,
      tags, entities, source_json, source_vault_path, status, sync_state, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'active',?,?,?)
  `).run(
    id, null, documentId, bankId, input.scope,
    input.scope === 'global' ? null : effectiveAgentId,
    input.projectId ?? null,
    input.chatId ?? null,
    input.runId ?? null,
    content,
    (input.category ?? 'fact').slice(0, 48),
    epistemicType,
    importance,
    confidence,
    pinnedCore ? 1 : 0,
    JSON.stringify(tags),
    JSON.stringify(entities),
    JSON.stringify(input.source ?? { actor: actorLabel(actor) }),
    input.sourceVaultPath ?? null,
    input.skipProviderSync ? 'synced' : 'pending',
    ts, ts,
  );

  syncMemoryRecordFts({ id, bankId, content, tags, entities });
  invalidateRecallCache();

  if (pinnedCore) scheduleCoreSync();

  recordChange({
    actor: toHistoryActor(actor),
    targetType: 'memory',
    targetId: id,
    targetLabel: content.slice(0, 80),
    action: 'create',
    reason: `Retained in ${input.scope} memory (${epistemicType})`,
    runId: input.runId,
    after: JSON.stringify({ content, scope: input.scope, bankId, epistemicType }),
    restorable: true,
  });

  logMemoryActivity({
    kind: 'retain',
    actor: actorLabel(actor),
    scope: input.scope,
    agentId: effectiveAgentId,
    projectId: input.projectId,
    chatId: input.chatId,
    summary: `Remembered (${input.scope}): ${content.slice(0, 120)}`,
    detail: { memoryId: id, epistemicType, bankId },
  });

  if (!input.skipProviderSync) {
    const providerPayload = {
      recordId: id,
      content,
      documentId,
      tags,
      context: `Kanto ${input.scope} memory (${epistemicType})${input.projectId ? ` project=${input.projectId}` : ''}`,
      metadata: {
        kano_memory_id: id,
        scope: input.scope,
        epistemic_type: epistemicType,
        ...(effectiveAgentId ? { agent_id: effectiveAgentId } : {}),
        ...(input.projectId ? { project_id: input.projectId } : {}),
        ...(input.chatId ? { chat_id: input.chatId } : {}),
      },
      timestamp: new Date(ts).toISOString(),
      updateMode: 'replace',
    };

    if (input.syncNow && (await hindsightProvider.isAvailable())) {
      try {
        await hindsightProvider.retain({
          bankId,
          content: providerPayload.content,
          documentId: providerPayload.documentId,
          tags: providerPayload.tags,
          context: providerPayload.context,
          metadata: providerPayload.metadata,
          timestamp: providerPayload.timestamp,
          updateMode: 'replace',
          async: false,
        });
        db.prepare("UPDATE memory_records SET sync_state='synced', sync_error=NULL WHERE id=?").run(id);
      } catch (e: any) {
        db.prepare("UPDATE memory_records SET sync_state='pending', sync_error=? WHERE id=?").run(String(e?.message ?? e).slice(0, 240), id);
        enqueueOutbox('retain', bankId, providerPayload);
      }
    } else if (await hindsightProvider.isAvailable()) {
      enqueueOutbox('retain', bankId, providerPayload);
    } else {
      db.prepare("UPDATE memory_records SET sync_state='fallback' WHERE id=?").run(id);
      enqueueOutbox('retain', bankId, providerPayload);
    }
  }

  hub.emit({ type: 'changed', what: 'brain' });
  hub.emit({ type: 'changed', what: 'memory' });
  return getMemoryRecord(id)!;
}

export async function updateMemory(
  id: string,
  patch: {
    content?: string;
    scope?: MemoryScope;
    agentId?: string | null;
    projectId?: string | null;
    epistemicType?: EpistemicType;
    importance?: number;
    pinnedCore?: boolean;
    tags?: string[];
    status?: MemoryStatus;
    supersedeOld?: boolean;
  },
  actor: AuthActor,
): Promise<MemoryRecord | null> {
  const cur = getMemoryRecord(id);
  if (!cur) return null;

  const nextScope = patch.scope ?? cur.scope;
  const nextAgentId = nextScope === 'global' ? null : (patch.agentId !== undefined ? patch.agentId : cur.agentId);
  const nextProjectId = patch.projectId !== undefined ? patch.projectId : cur.projectId;

  const policyActor = toPolicyActor(actor);
  if (!canWriteScope(policyActor, cur.scope, { agentId: cur.agentId, projectId: cur.projectId })) {
    throw new Error('Permission denied: cannot modify this memory.');
  }
  if (!canWriteScope(policyActor, nextScope, { agentId: nextAgentId, projectId: nextProjectId })) {
    throw new Error(`Permission denied: cannot move memory to ${nextScope} scope.`);
  }

  let nextContent = cur.content;
  if (patch.content !== undefined) {
    const raw = patch.content.replace(/\s+/g, ' ').trim().slice(0, 4000);
    if (!raw) throw new Error('Memory content cannot be empty.');
    const secretHit = containsSecret(raw);
    if (secretHit) throw new Error(`Refused to store potential secret (${secretHit}).`);
    // The same privacy exclusions as when a memory is first saved.
    const scrubbed = scrubForMemory(raw, getHindsightSettings().exclusions);
    if (scrubbed.blocked) throw new Error(scrubbed.blockReason ?? 'Memory blocked by privacy exclusion rule.');
    nextContent = scrubbed.text.trim();
    if (!nextContent) throw new Error('Memory content cannot be empty.');
  }

  const nextBankId = bankIdForScope(nextScope, { agentId: nextAgentId, projectId: nextProjectId });

  // If supersedeOld is requested and text changed, preserve historical record as superseded and create new active record.
  // (A change of only capitals or spaces is the same memory, so it is edited in place below.)
  if (patch.supersedeOld && normContent(nextContent) !== normContent(cur.content)) {
    const replacement = await retainMemory({
      content: nextContent,
      scope: nextScope,
      agentId: nextAgentId,
      projectId: nextProjectId,
      chatId: cur.chatId,
      category: cur.category,
      epistemicType: patch.epistemicType ?? (actor.kind === 'owner' ? 'user_explicit' : cur.epistemicType),
      importance: patch.importance ?? cur.importance,
      pinnedCore: patch.pinnedCore ?? cur.pinnedCore,
      tags: patch.tags ?? cur.tags.filter((t) => !t.startsWith('scope:') && !t.startsWith('epistemic:')),
      entities: cur.entities,
      source: { ...cur.source, supersedes: cur.id },
    }, actor);

    db.prepare("UPDATE memory_records SET status='superseded', superseded_by=?, pinned_core=0, updated_at=? WHERE id=?")
      .run(replacement.id, now(), cur.id);
    syncMemoryRecordFts({ id: cur.id, bankId: cur.bankId, content: '', tags: [], entities: [], deleted: true });
    if (cur.documentId) enqueueOutbox('delete_document', cur.bankId, { documentId: cur.documentId });
    mirrorToFacts(cur, replacement);
    scheduleCoreSync();
    invalidateRecallCache();
    logMemoryActivity({
      kind: 'correct',
      actor: actorLabel(actor),
      scope: nextScope,
      agentId: nextAgentId,
      projectId: nextProjectId,
      summary: `Superseded memory: "${cur.content.slice(0, 60)}" → "${nextContent.slice(0, 60)}"`,
      detail: { oldId: cur.id, newId: replacement.id },
    });
    hub.emit({ type: 'changed', what: 'brain' });
    return replacement;
  }

  const nextEpistemic = patch.epistemicType ?? cur.epistemicType;
  const nextImportance = patch.importance !== undefined ? Math.max(1, Math.min(3, Math.round(patch.importance))) : cur.importance;
  const nextPinned = patch.pinnedCore !== undefined ? patch.pinnedCore : cur.pinnedCore;
  const nextStatus = patch.status ?? cur.status;
  const baseTags = patch.tags !== undefined
    ? patch.tags
    : cur.tags.filter((t) => !t.startsWith('scope:') && !t.startsWith('epistemic:'));
  const nextTags = [...new Set([...baseTags, `scope:${nextScope}`, `epistemic:${nextEpistemic}`].map((t) => t.replace(/^#/, '').trim().toLowerCase()).filter(Boolean))].slice(0, 24);
  const ts = now();
  const docId = cur.documentId ?? `kano-mem:${id}`;
  const searchable = SEARCHABLE_STATUSES.has(nextStatus);

  db.prepare(`
    UPDATE memory_records
    SET bank_id=?, scope=?, agent_id=?, project_id=?, content=?, epistemic_type=?,
        importance=?, pinned_core=?, tags=?, status=?, document_id=?, sync_state='pending', sync_error=NULL, updated_at=?
    WHERE id=?
  `).run(
    nextBankId, nextScope, nextAgentId, nextProjectId, nextContent, nextEpistemic,
    nextImportance, nextPinned ? 1 : 0, JSON.stringify(nextTags), nextStatus, docId, ts, id,
  );

  syncMemoryRecordFts({
    id,
    bankId: nextBankId,
    content: searchable ? nextContent : '',
    tags: nextTags,
    entities: cur.entities,
    deleted: !searchable,
  });

  // If bank changed, delete old document from old bank first
  if (cur.bankId !== nextBankId && cur.documentId) {
    enqueueOutbox('delete_document', cur.bankId, { documentId: cur.documentId });
  }
  if (searchable) {
    enqueueOutbox('retain', nextBankId, {
      recordId: id,
      content: nextContent,
      documentId: docId,
      tags: nextTags,
      context: `Kanto ${nextScope} memory (${nextEpistemic})${nextProjectId ? ` project=${nextProjectId}` : ''}`,
      metadata: {
        kano_memory_id: id,
        scope: nextScope,
        epistemic_type: nextEpistemic,
        ...(nextAgentId ? { agent_id: nextAgentId } : {}),
        ...(nextProjectId ? { project_id: nextProjectId } : {}),
        ...(cur.chatId ? { chat_id: cur.chatId } : {}),
      },
      timestamp: new Date(ts).toISOString(),
      updateMode: 'replace',
    });
  } else {
    // A superseded memory must not keep turning up in Hindsight's own search and reflection.
    enqueueOutbox('delete_document', nextBankId, { documentId: docId });
  }

  mirrorToFacts(cur, searchable ? getMemoryRecord(id) : null);
  scheduleCoreSync();
  invalidateRecallCache();

  logMemoryActivity({
    kind: 'correct',
    actor: actorLabel(actor),
    scope: nextScope,
    agentId: nextAgentId,
    projectId: nextProjectId,
    summary: `Updated memory (${nextScope}): ${nextContent.slice(0, 120)}`,
    detail: { memoryId: id, bankChanged: cur.bankId !== nextBankId },
  });

  hub.emit({ type: 'changed', what: 'brain' });
  hub.emit({ type: 'changed', what: 'memory' });
  return getMemoryRecord(id);
}

/**
 * Genuine deletion: removes memory from SQLite catalog, FTS5 index, caches,
 * Hermes Core files, attribution links, and Hindsight bank (document + memory).
 */
export async function forgetMemory(id: string, actor: AuthActor): Promise<{ deleted: boolean; disclosure: string }> {
  const cur = getMemoryRecord(id);
  if (!cur) return { deleted: false, disclosure: 'Memory not found.' };

  const policyActor = toPolicyActor(actor);
  if (!canWriteScope(policyActor, cur.scope, { agentId: cur.agentId, projectId: cur.projectId })) {
    throw new Error('Permission denied: cannot delete this memory.');
  }

  const ts = now();
  db.prepare("UPDATE memory_records SET status='deleted', deleted_at=?, content='', pinned_core=0, sync_state='pending', updated_at=? WHERE id=?")
    .run(ts, ts, id);
  syncMemoryRecordFts({ id, bankId: cur.bankId, content: '', tags: [], entities: [], deleted: true });
  db.prepare('DELETE FROM memory_attributions WHERE memory_id=?').run(id);
  invalidateRecallCache();
  mirrorToFacts(cur, null);
  if (cur.pinnedCore || cur.scope === 'core') scheduleCoreSync();

  // Nothing still waiting to be sent may bring it back.
  if (cur.documentId) {
    db.prepare("DELETE FROM memory_queue WHERE op='retain' AND json_extract(payload_json,'$.documentId')=?").run(cur.documentId);
  }

  // Delete from Hindsight immediately if online, else queue guaranteed deletion
  let remoteCleared = false;
  if (await hindsightProvider.isAvailable()) {
    try {
      remoteCleared = (!cur.documentId || await hindsightProvider.deleteDocument(cur.bankId, cur.documentId))
        && (!cur.providerId || await hindsightProvider.deleteMemory(cur.bankId, cur.providerId));
      if (remoteCleared) db.prepare("UPDATE memory_records SET sync_state='synced' WHERE id=?").run(id);
    } catch {
      remoteCleared = false;
    }
  }
  if (!remoteCleared) {
    if (cur.documentId) enqueueOutbox('delete_document', cur.bankId, { documentId: cur.documentId });
    if (cur.providerId) enqueueOutbox('delete', cur.bankId, { providerId: cur.providerId });
  }

  logMemoryActivity({
    kind: 'forget',
    actor: actorLabel(actor),
    scope: cur.scope,
    agentId: cur.agentId,
    projectId: cur.projectId,
    summary: `Deleted memory from ${cur.scope} scope`,
    detail: { memoryId: id, bankId: cur.bankId, remoteCleared },
  });

  hub.emit({ type: 'changed', what: 'brain' });
  hub.emit({ type: 'changed', what: 'memory' });

  return {
    deleted: true,
    disclosure: `Removed from active memory store, search index, caches${remoteCleared ? ', and Hindsight bank' : '. Its copy in Hindsight is deleted as soon as Hindsight can be reached'}. Original chat transcripts and pre-existing backups are unaffected unless separately deleted.`,
  };
}

// ---------- Querying & Listing ----------

export function getMemoryRecord(id: string): MemoryRecord | null {
  const r = db.prepare('SELECT * FROM memory_records WHERE id=? AND deleted_at IS NULL').get(id) as any;
  return r ? rowToRecord(r) : null;
}

export function listMemoryRecords(f: {
  scope?: MemoryScope;
  agentId?: string;
  projectId?: string;
  epistemicType?: EpistemicType;
  status?: MemoryStatus;
  pinnedCore?: boolean;
  q?: string;
  since?: number;
  limit?: number;
  actor?: AuthActor;
} = {}): MemoryRecord[] {
  const where = ['deleted_at IS NULL'];
  const args: unknown[] = [];
  if (f.scope) { where.push('scope=?'); args.push(f.scope); }
  if (f.agentId) { where.push('agent_id=?'); args.push(f.agentId); }
  if (f.projectId) { where.push('project_id=?'); args.push(f.projectId); }
  if (f.epistemicType) { where.push('epistemic_type=?'); args.push(f.epistemicType); }
  if (f.status) { where.push('status=?'); args.push(f.status); }
  else { where.push("status != 'deleted'"); }
  if (f.pinnedCore !== undefined) { where.push('pinned_core=?'); args.push(f.pinnedCore ? 1 : 0); }
  if (f.since) { where.push('updated_at >= ?'); args.push(f.since); }
  if (f.q?.trim()) {
    for (const tok of f.q.trim().split(/\s+/).slice(0, 6)) {
      where.push('(content LIKE ? OR tags LIKE ? OR entities LIKE ?)');
      const pat = `%${tok.replace(/[%_]/g, '')}%`;
      args.push(pat, pat, pat);
    }
  }
  const limit = Math.max(1, Math.min(500, f.limit ?? 150));
  const rows = db.prepare(`SELECT * FROM memory_records WHERE ${where.join(' AND ')} ORDER BY pinned_core DESC, importance DESC, updated_at DESC LIMIT ?`).all(...args, limit) as any[];
  const records = rows.map(rowToRecord);
  if (!f.actor || f.actor.kind === 'owner' || f.actor.kind === 'librarian') return records;
  const pa = toPolicyActor(f.actor);
  return records.filter((rec) => canReadScope(pa, rec.scope, { agentId: rec.agentId, projectId: rec.projectId }));
}

// ---------- Multi-Scope Ranked Recall & Reflect ----------

function epistemicMultiplier(e: EpistemicType): number {
  switch (e) {
    case 'user_explicit': return 1.28;
    case 'verified_external': return 1.18;
    case 'agent_observed': return 1.0;
    case 'inferred': return 0.88;
    case 'unconfirmed': return 0.72;
  }
}

function epistemicRank(e: string): number {
  const order: Record<string, number> = { unconfirmed: 1, inferred: 2, agent_observed: 3, verified_external: 4, user_explicit: 5 };
  return order[e] ?? 2;
}

function defaultConfidence(e: EpistemicType): number {
  switch (e) {
    case 'user_explicit': return 1.0;
    case 'verified_external': return 0.92;
    case 'agent_observed': return 0.82;
    case 'inferred': return 0.65;
    case 'unconfirmed': return 0.45;
  }
}

export interface RecallOptions {
  query: string;
  actor: AuthActor;
  agentId?: string | null;
  projectId?: string | null;
  scopes?: MemoryScope[];
  limit?: number;
  budget?: 'low' | 'mid' | 'high';
  maxTokens?: number;
  includeVault?: boolean;
  skipCache?: boolean;
}

export async function recallMemories(opts: RecallOptions): Promise<{ items: MemoryRecallItem[]; provider: string; degraded: boolean }> {
  const query = opts.query.trim();
  const limit = Math.max(1, Math.min(40, opts.limit ?? 12));
  const policyActor = toPolicyActor(opts.actor);

  // Determine exact authorized banks to query (never query unauthorized banks!)
  const banks: Array<{ bankId: string; scope: MemoryScope; agentId?: string | null; projectId?: string | null; scopeBoost: number }> = [];
  const wantScope = (s: MemoryScope) => !opts.scopes?.length || opts.scopes.includes(s);

  if (wantScope('global') && canReadScope(policyActor, 'global')) {
    banks.push({ bankId: 'kano-global', scope: 'global', scopeBoost: 1.05 });
  }

  const targetAgentId = opts.agentId ?? (opts.actor.kind === 'agent' ? opts.actor.agentId : null);
  if (targetAgentId && wantScope('agent') && canReadScope(policyActor, 'agent', { agentId: targetAgentId })) {
    banks.push({ bankId: bankIdForScope('agent', { agentId: targetAgentId }), scope: 'agent', agentId: targetAgentId, scopeBoost: 1.12 });
  } else if (opts.actor.kind === 'owner' && !targetAgentId && wantScope('agent')) {
    for (const a of listAgentsCore()) {
      banks.push({ bankId: bankIdForScope('agent', { agentId: a.id }), scope: 'agent', agentId: a.id, scopeBoost: 0.98 });
    }
  }

  if (opts.projectId && wantScope('project') && canReadScope(policyActor, 'project', { projectId: opts.projectId })) {
    banks.push({ bankId: bankIdForScope('project', { projectId: opts.projectId }), scope: 'project', projectId: opts.projectId, scopeBoost: 1.22 });
  } else if (wantScope('project')) {
    const allowedProjects = opts.actor.kind === 'agent'
      ? authorizedProjectIdsForAgent(opts.actor.agentId)
      : (db.prepare('SELECT id FROM projects').all() as { id: string }[]).map((p) => p.id);
    for (const pid of allowedProjects.slice(0, 8)) {
      if (canReadScope(policyActor, 'project', { projectId: pid })) {
        banks.push({ bankId: bankIdForScope('project', { projectId: pid }), scope: 'project', projectId: pid, scopeBoost: 1.02 });
      }
    }
  }

  const useVault = opts.includeVault !== false
    && (opts.actor.kind !== 'agent' || getMemoryPolicy('agent', opts.actor.agentId).vaultRead);
  const vaultReader = useVault && opts.actor.kind === 'agent'
    ? { agentId: opts.actor.agentId, closedProjects: closedProjectIdsForAgent(opts.actor.agentId) }
    : null;
  // Everything that changes the answer, including what this caller may read.
  const cacheKey = JSON.stringify({
    q: query.toLowerCase(),
    banks: banks.map((b) => [b.bankId, b.scopeBoost]),
    limit,
    vault: useVault,
    vaultReader,
    project: opts.projectId ?? null,
    budget: opts.budget ?? 'mid',
    maxTokens: opts.maxTokens ?? 1200,
  });
  if (!opts.skipCache) {
    const cached = recallCache.get(cacheKey);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
      const avail = await hindsightProvider.isAvailable();
      return { items: cached.items, provider: avail ? 'hindsight' : 'sqlite-fallback', degraded: !avail };
    }
  }

  const useHindsight = await hindsightProvider.isAvailable();
  const provider: MemoryProvider = useHindsight ? hindsightProvider : sqliteFallbackProvider;
  const results: MemoryRecallItem[] = [];
  const seenText = new Set<string>();

  await Promise.all(
    banks.map(async (b) => {
      try {
        const hits = await provider.recall({
          bankId: b.bankId,
          query: query || 'important preferences projects decisions',
          budget: opts.budget ?? 'mid',
          maxTokens: opts.maxTokens ?? 1200,
          limit: Math.min(20, limit * 2),
        });
        for (const h of hits) {
          const key = `${b.bankId}::${normContent(h.text).slice(0, 140)}`;
          if (seenText.has(key)) continue;
          seenText.add(key);

          // Enrich from local catalog if matched by kano_memory_id or document_id
          const localRec = matchLocalRecord(h.id, h.documentId, h.metadata);
          if (localRec && (localRec.status === 'superseded' || localRec.status === 'deleted')) continue;

          const epistemic = localRec?.epistemicType ?? extractEpistemicFromTags(h.tags) ?? (h.type === 'observation' ? 'inferred' : 'agent_observed');
          const importance = localRec?.importance ?? 2;
          const updatedAt = localRec?.updatedAt ?? (h.mentionedAt ? Date.parse(h.mentionedAt) : null);
          const recencyFactor = updatedAt && Number.isFinite(updatedAt)
            ? 0.9 + 0.2 * Math.exp(-Math.max(0, Date.now() - updatedAt) / (1000 * 60 * 60 * 24 * 60))
            : 1.0;
          const importanceFactor = importance === 3 ? 1.18 : importance === 1 ? 0.9 : 1.0;
          const finalScore = Number((h.score * epistemicMultiplier(epistemic) * importanceFactor * recencyFactor * b.scopeBoost).toFixed(4));

          const vaultPath = localRec?.sourceVaultPath
            ?? (h.documentId?.startsWith('vault:') ? h.documentId.slice('vault:'.length) : null);

          results.push({
            id: localRec?.id ?? h.id,
            providerMemoryId: useHindsight ? h.id : null,
            bankId: b.bankId,
            scope: localRec?.scope ?? b.scope,
            content: h.text,
            score: finalScore,
            epistemicType: epistemic,
            importance,
            agentId: localRec?.agentId ?? b.agentId ?? null,
            projectId: localRec?.projectId ?? b.projectId ?? null,
            chatId: localRec?.chatId ?? null,
            vaultPath,
            sourceLabel: buildSourceLabel(localRec, vaultPath, b.scope),
            tags: localRec?.tags ?? h.tags ?? [],
            entities: localRec?.entities ?? h.entities ?? [],
            createdAt: updatedAt,
            type: vaultPath ? 'vault' : h.type,
          });
        }
      } catch (e: any) {
        log.warn('memory', `recall(${b.bankId}) failed: ${String(e?.message ?? e).slice(0, 160)}`);
        // Fallback to SQLite for this bank if Hindsight errored mid-request
        if (useHindsight) {
          const fb = await sqliteFallbackProvider.recall({ bankId: b.bankId, query, limit });
          for (const h of fb) {
            const localRec = getMemoryRecord(h.id);
            results.push({
              id: h.id,
              providerMemoryId: null,
              bankId: b.bankId,
              scope: localRec?.scope ?? b.scope,
              content: h.text,
              score: h.score * b.scopeBoost,
              epistemicType: localRec?.epistemicType ?? 'agent_observed',
              importance: localRec?.importance ?? 2,
              agentId: localRec?.agentId ?? b.agentId ?? null,
              projectId: localRec?.projectId ?? b.projectId ?? null,
              chatId: localRec?.chatId ?? null,
              vaultPath: localRec?.sourceVaultPath ?? null,
              sourceLabel: buildSourceLabel(localRec, localRec?.sourceVaultPath ?? null, b.scope),
              tags: localRec?.tags ?? [],
              entities: localRec?.entities ?? [],
              createdAt: localRec?.updatedAt ?? null,
              type: h.type,
            });
          }
        }
      }
    }),
  );

  // Also blend direct vault_fts hits (ensures immediate recall of newly edited Obsidian notes even before async Hindsight extraction finishes)
  if (useVault && query) {
    const mayRead = (r: { project_id?: string | null; agent_id?: string | null; scope?: string | null }) => !vaultReader
      || ((!r.project_id || !vaultReader.closedProjects.includes(r.project_id)) && (r.scope !== 'agent' || !r.agent_id || r.agent_id === vaultReader.agentId));
    for (const vh of recallVaultFts(query, opts.projectId, Math.min(6, limit), mayRead)) {
      if (results.some((r) => r.vaultPath === vh.vaultPath)) continue;
      results.push(vh);
    }
  }

  results.sort((a, b) => b.score - a.score);
  const top = results.slice(0, limit);
  setRecallCache(cacheKey, top);
  return { items: top, provider: useHindsight ? 'hindsight' : 'sqlite-fallback', degraded: !useHindsight };
}

function matchLocalRecord(providerId: string, documentId?: string | null, metadata?: Record<string, unknown>): MemoryRecord | null {
  const kanoId = metadata && typeof metadata.kano_memory_id === 'string' ? metadata.kano_memory_id : null;
  if (kanoId) {
    const r = db.prepare('SELECT * FROM memory_records WHERE id=?').get(kanoId) as any;
    if (r) return rowToRecord(r);
  }
  if (documentId?.startsWith('kano-mem:')) {
    const id = documentId.slice('kano-mem:'.length);
    const r = db.prepare('SELECT * FROM memory_records WHERE id=?').get(id) as any;
    if (r) return rowToRecord(r);
  }
  const byProv = db.prepare('SELECT * FROM memory_records WHERE provider_id=? OR id=? LIMIT 1').get(providerId, providerId) as any;
  return byProv ? rowToRecord(byProv) : null;
}

function extractEpistemicFromTags(tags?: string[]): EpistemicType | null {
  if (!tags?.length) return null;
  for (const t of tags) {
    if (t.startsWith('epistemic:')) {
      const val = t.slice('epistemic:'.length);
      if (['user_explicit', 'verified_external', 'agent_observed', 'inferred', 'unconfirmed'].includes(val)) {
        return val as EpistemicType;
      }
    }
  }
  return null;
}

function buildSourceLabel(rec: MemoryRecord | null, vaultPath: string | null, fallbackScope: MemoryScope): string {
  if (vaultPath) return `Vault: ${vaultPath}`;
  if (rec?.chatId) return `Chat ${rec.chatId.slice(0, 12)}`;
  if (rec?.source && typeof rec.source.actor === 'string') return rec.source.actor;
  return `${fallbackScope} memory`;
}

function recallVaultFts(query: string, projectId: string | null | undefined, limit: number, mayRead: (row: any) => boolean): MemoryRecallItem[] {
  const tokens = query.trim().split(/\s+/).map((t) => t.replace(/[^\p{L}\p{N}_-]+/gu, '')).filter((t) => t.length >= 2).slice(0, 8);
  if (!tokens.length) return [];
  const ftsQ = tokens.map((t) => `"${t}"`).join(' OR ');
  try {
    const rows = db.prepare(`
      SELECT v.*, bm25(vault_fts, 4.0, 1.5, 2.0) AS rank
      FROM vault_fts f
      JOIN vault_index v ON v.path = f.path
      WHERE vault_fts MATCH ?
      ORDER BY rank ASC
      LIMIT ?
    `).all(ftsQ, limit * 2) as any[];
    return rows
      .filter((r) => (!projectId || !r.project_id || r.project_id === projectId) && mayRead(r))
      .slice(0, limit)
      .map((r) => {
        const strength = Math.max(0, -Number(r.rank ?? 0)) * 0.1; // bm25 is negative, and lower is better
        const base = 0.5 + 0.45 * (strength / (1 + strength));
        const boost = projectId && r.project_id === projectId ? 1.2 : 1.0;
        return {
          id: `vault:${r.path}`,
          providerMemoryId: null,
          bankId: r.hindsight_bank ?? 'kano-global',
          scope: (r.scope ?? (r.project_id ? 'project' : 'global')) as MemoryScope,
          content: `${r.title}: ${r.excerpt}`.trim(),
          score: Number((base * boost * 1.05).toFixed(4)),
          epistemicType: (r.epistemic_type ?? 'user_explicit') as EpistemicType,
          importance: 2,
          agentId: r.agent_id ?? null,
          projectId: r.project_id ?? null,
          chatId: null,
          vaultPath: r.path,
          sourceLabel: `Vault: ${r.path}`,
          tags: parseJsonArr(r.tags_json),
          entities: [],
          createdAt: Number(r.updated_at ?? 0),
          type: 'vault' as const,
        };
      });
  } catch {
    return [];
  }
}

export async function reflectMemories(opts: {
  query: string;
  actor: AuthActor;
  agentId?: string | null;
  projectId?: string | null;
  context?: string;
  budget?: 'low' | 'mid' | 'high';
}): Promise<{ text: string; basedOn: MemoryRecallItem[]; provider: string; degraded: boolean }> {
  const policyActor = toPolicyActor(opts.actor);
  if (opts.projectId && !canReadScope(policyActor, 'project', { projectId: opts.projectId })) {
    throw new Error('Permission denied: no access to that project.');
  }
  const recalled = await recallMemories({
    query: opts.query,
    actor: opts.actor,
    agentId: opts.agentId,
    projectId: opts.projectId,
    limit: 16,
    budget: opts.budget ?? 'mid',
  });

  const primary: { scope: MemoryScope; agentId?: string; projectId?: string } = opts.projectId
    ? { scope: 'project', projectId: opts.projectId }
    : opts.agentId ? { scope: 'agent', agentId: opts.agentId } : { scope: 'global' };
  if (canReadScope(policyActor, primary.scope, primary) && await hindsightProvider.isAvailable()) {
    const primaryBank = bankIdForScope(primary.scope, primary);
    try {
      const res = await hindsightProvider.reflect(primaryBank, opts.query, {
        context: opts.context,
        budget: opts.budget ?? 'mid',
      });
      logMemoryActivity({
        kind: 'reflect',
        actor: actorLabel(opts.actor),
        scope: opts.projectId ? 'project' : opts.agentId ? 'agent' : 'global',
        agentId: opts.agentId,
        projectId: opts.projectId,
        summary: `Reflected on: ${opts.query.slice(0, 100)}`,
      });
      return { text: res.text, basedOn: recalled.items, provider: 'hindsight', degraded: false };
    } catch (e: any) {
      log.warn('memory', `Hindsight reflect fallback: ${String(e?.message ?? e).slice(0, 160)}`);
    }
  }

  const lines = recalled.items.slice(0, 12).map((i) => `- [${i.scope} · ${i.epistemicType}] ${i.content}`);
  const text = lines.length
    ? `Synthesized across ${plural(recalled.items.length, 'authorized memory record')}:\n${lines.join('\n')}`
    : 'No relevant memories found across your authorized scopes.';
  return { text, basedOn: recalled.items, provider: 'sqlite-fallback', degraded: true };
}

// ---------- Pre-Turn Injection, Attributions & Post-Turn Retention ----------

export async function buildPreTurnMemoryContext(params: {
  agentId: string;
  chatId: string;
  runId: string;
  userText: string;
}): Promise<{ block: string; attributions: MemoryAttribution[]; degraded: boolean }> {
  const settings = getHindsightSettings();
  const policy = getMemoryPolicy('agent', params.agentId);
  if (!settings.autoRecall || !policy.autoRecall) {
    return { block: '', attributions: [], degraded: false };
  }

  const chatMeta = getChatMemoryMeta(params.chatId);
  const query = params.userText.trim();
  if (!query) return { block: '', attributions: [], degraded: false };

  const tokenBudget = Math.min(settings.defaultTokenBudget, policy.tokenBudget);
  const maxChars = Math.max(800, tokenBudget * 3.5);

  const recalled = await recallMemories({
    query,
    actor: { kind: 'agent', agentId: params.agentId },
    agentId: params.agentId,
    projectId: chatMeta.projectId,
    limit: settings.maxInjectedMemories,
    maxTokens: tokenBudget,
    budget: 'low',
  });

  if (!recalled.items.length) {
    return { block: '', attributions: [], degraded: recalled.degraded };
  }

  const block = formatMemoryContextBlock(
    recalled.items.map((i) => ({
      scope: i.scope,
      sourceLabel: i.sourceLabel,
      epistemicType: i.epistemicType,
      content: i.content,
      vaultPath: i.vaultPath,
    })),
    maxChars,
  );

  const ts = now();
  const attributions: MemoryAttribution[] = [];
  const topItems = recalled.items.slice(0, 10);
  const candidateIds = topItems.filter((it) => !it.id.startsWith('vault:')).map((it) => it.id);
  const localMemIds = new Set<string>(
    candidateIds.length
      ? (db.prepare('SELECT id FROM memory_records WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))').all(JSON.stringify(candidateIds)) as { id: string }[]).map((r) => r.id)
      : [],
  );
  const stmt = db.prepare(`
    INSERT INTO memory_attributions(
      id, run_id, chat_id, row_seq, agent_id, memory_id, provider_memory_id,
      vault_path, scope, source_label, snippet, score, epistemic_type, flagged, created_at
    ) VALUES (?,?,?,NULL,?,?,?,?,?,?,?,?,?,0,?)
  `);

  db.transaction(() => {
    for (const item of topItems) {
      const aid = newId('mattr');
      const isLocalMem = localMemIds.has(item.id);
      const snippet = item.content.slice(0, 280);
      stmt.run(
        aid,
        params.runId,
        params.chatId,
        params.agentId,
        isLocalMem ? item.id : null,
        item.providerMemoryId,
        item.vaultPath,
        item.scope,
        item.sourceLabel,
        snippet,
        item.score,
        item.epistemicType,
        ts,
      );
      attributions.push({
        id: aid,
        runId: params.runId,
        chatId: params.chatId,
        rowSeq: null,
        agentId: params.agentId,
        memoryId: isLocalMem ? item.id : null,
        providerMemoryId: item.providerMemoryId,
        vaultPath: item.vaultPath,
        scope: item.scope,
        sourceLabel: item.sourceLabel,
        snippet,
        score: item.score,
        epistemicType: item.epistemicType,
        flagged: false,
        flaggedReason: null,
        createdAt: ts,
      });
    }
  })();

  logMemoryActivity({
    kind: 'recall',
    actor: getAgentCore(params.agentId)?.name ?? params.agentId,
    scope: chatMeta.projectId ? 'project' : 'agent',
    agentId: params.agentId,
    projectId: chatMeta.projectId,
    chatId: params.chatId,
    summary: `Injected ${plural(attributions.length, 'memory item')} for turn`,
    detail: { runId: params.runId, provider: recalled.provider, count: attributions.length },
  });

  return { block, attributions, degraded: recalled.degraded };
}

export function bindRunAttributionsToRow(runId: string, rowSeq: number) {
  db.prepare('UPDATE memory_attributions SET row_seq=? WHERE run_id=? AND row_seq IS NULL').run(rowSeq, runId);
}

export function listChatAttributions(chatId: string): MemoryAttribution[] {
  const rows = db.prepare('SELECT * FROM memory_attributions WHERE chat_id=? ORDER BY created_at DESC LIMIT 200').all(chatId) as any[];
  return rows.map((r) => ({
    id: r.id,
    runId: r.run_id,
    chatId: r.chat_id,
    rowSeq: r.row_seq === null ? null : Number(r.row_seq),
    agentId: r.agent_id,
    memoryId: r.memory_id ?? null,
    providerMemoryId: r.provider_memory_id ?? null,
    vaultPath: r.vault_path ?? null,
    scope: r.scope as MemoryScope,
    sourceLabel: r.source_label ?? '',
    snippet: r.snippet,
    score: Number(r.score ?? 0),
    epistemicType: (r.epistemic_type ?? 'agent_observed') as EpistemicType,
    flagged: Boolean(r.flagged),
    flaggedReason: r.flagged_reason ?? null,
    createdAt: Number(r.created_at),
  }));
}

export function flagAttribution(id: string, reason: string): MemoryAttribution | null {
  db.prepare('UPDATE memory_attributions SET flagged=1, flagged_reason=? WHERE id=?').run(reason.slice(0, 300), id);
  const r = db.prepare('SELECT * FROM memory_attributions WHERE id=?').get(id) as any;
  if (!r) return null;
  if (r.memory_id) {
    db.prepare("UPDATE memory_records SET status='conflicted', updated_at=? WHERE id=? AND status IN ('active','stale')").run(now(), r.memory_id);
    invalidateRecallCache();
    scheduleCoreSync(); // a disputed memory leaves the agents' core files
  }
  logMemoryActivity({
    kind: 'flag',
    actor: 'owner',
    scope: r.scope ?? null,
    agentId: r.agent_id ?? null,
    chatId: r.chat_id ?? null,
    summary: `Flagged memory attribution: ${reason.slice(0, 120)}`,
    detail: { attributionId: id, memoryId: r.memory_id ?? null, vaultPath: r.vault_path ?? null },
  });
  hub.emit({ type: 'changed', what: 'brain' });
  return {
    id: r.id,
    runId: r.run_id,
    chatId: r.chat_id,
    rowSeq: r.row_seq === null ? null : Number(r.row_seq),
    agentId: r.agent_id,
    memoryId: r.memory_id ?? null,
    providerMemoryId: r.provider_memory_id ?? null,
    vaultPath: r.vault_path ?? null,
    scope: r.scope as MemoryScope,
    sourceLabel: r.source_label ?? '',
    snippet: r.snippet,
    score: Number(r.score ?? 0),
    epistemicType: (r.epistemic_type ?? 'agent_observed') as EpistemicType,
    flagged: true,
    flaggedReason: r.flagged_reason ?? null,
    createdAt: Number(r.created_at),
  };
}

let postTurnRetainCounter = 0;
const librarianTurnCallbacks: Array<() => void> = [];
export function onTurnsRetained(cb: () => void) {
  librarianTurnCallbacks.push(cb);
}

/**
 * Post-turn asynchronous memory retention.
 * Strictly respects private chats, global/agent auto-retain toggles, secret scrubbing,
 * and conversational noise filtering.
 */
export function schedulePostTurnRetention(params: {
  agentId: string;
  chatId: string;
  runId: string;
  userText: string;
  assistantText: string;
}) {
  const settings = getHindsightSettings();
  if (!settings.autoRetain) return;
  if (isChatPrivate(params.chatId)) return;

  const policy = getMemoryPolicy('agent', params.agentId);
  if (!policy.autoRetain) return;
  if (isConversationalNoise(params.userText, params.assistantText)) return;

  const uScrub = scrubForMemory(params.userText, settings.exclusions);
  const aScrub = scrubForMemory(params.assistantText, settings.exclusions);
  if (uScrub.blocked || aScrub.blocked) return;

  const chatMeta = getChatMemoryMeta(params.chatId);
  const scope: MemoryScope = chatMeta.projectId ? 'project' : 'agent';
  const bankId = bankIdForScope(scope, { agentId: params.agentId, projectId: chatMeta.projectId });
  const agent = getAgentCore(params.agentId);

  const exchange = [
    `User: ${uScrub.text.slice(0, 1500)}`,
    aScrub.text.trim() ? `${agent?.name ?? 'Agent'}: ${aScrub.text.slice(0, 1500)}` : '',
  ].filter(Boolean).join('\n');

  enqueueOutbox('retain', bankId, {
    content: exchange,
    documentId: `kano-turn:${params.chatId}:${params.runId}`,
    tags: [
      `scope:${scope}`,
      `chat:${params.chatId}`,
      `agent:${params.agentId}`,
      ...(chatMeta.projectId ? [`project:${chatMeta.projectId}`] : []),
      'epistemic:agent_observed',
    ],
    context: `Conversation exchange in Kanto Bot (${scope}${chatMeta.projectId ? `, project ${chatMeta.projectId}` : ''})`,
    metadata: {
      chat_id: params.chatId,
      run_id: params.runId,
      agent_id: params.agentId,
      ...(chatMeta.projectId ? { project_id: chatMeta.projectId } : {}),
    },
    timestamp: new Date().toISOString(),
    updateMode: 'replace',
  });

  postTurnRetainCounter += 1;
  if (settings.librarianEventDriven && postTurnRetainCounter % 5 === 0) {
    for (const cb of librarianTurnCallbacks) {
      try { cb(); } catch { /* ignore */ }
    }
  }
}

export function getOverviewSummary() {
  const recentMemories = listMemoryRecords({ limit: 8 });
  const pinnedMemories = listMemoryRecords({ pinnedCore: true, limit: 8 });
  const pendingProposals = (db.prepare("SELECT * FROM librarian_proposals WHERE status='pending' ORDER BY created_at DESC LIMIT 8").all() as any[]).map((r) => ({
    id: r.id,
    kind: r.kind,
    title: r.title,
    summary: r.summary,
    severity: r.severity,
    status: r.status,
    scope: r.scope,
    createdAt: Number(r.created_at),
  }));
  const recentDocs = db.prepare('SELECT path, title, folder, note_type, COALESCE(mtime_ms, updated_at) AS updated_at, excerpt FROM vault_index ORDER BY COALESCE(mtime_ms, updated_at) DESC LIMIT 8').all() as any[];
  const projects = db.prepare('SELECT id, name, slug, summary, status, vault_folder, created_at, updated_at FROM projects ORDER BY COALESCE(updated_at, created_at) DESC LIMIT 12').all() as any[];
  const counts = {
    memories: Number((db.prepare("SELECT COUNT(*) AS n FROM memory_records WHERE deleted_at IS NULL AND status != 'deleted'").get() as any)?.n ?? 0),
    documents: Number((db.prepare('SELECT COUNT(*) AS n FROM vault_index').get() as any)?.n ?? 0),
    projects: Number((db.prepare('SELECT COUNT(*) AS n FROM projects').get() as any)?.n ?? 0),
    pendingProposals: Number((db.prepare("SELECT COUNT(*) AS n FROM librarian_proposals WHERE status='pending'").get() as any)?.n ?? 0),
    conflictedMemories: Number((db.prepare("SELECT COUNT(*) AS n FROM memory_records WHERE deleted_at IS NULL AND status='conflicted'").get() as any)?.n ?? 0),
  };
  return {
    health: hindsightService.status(),
    counts,
    recentMemories,
    pinnedMemories,
    recentDocs,
    projects,
    pendingProposals,
  };
}
