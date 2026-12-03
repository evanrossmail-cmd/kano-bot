import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../config.js';
import { db, getSetting, now, setSetting } from '../db.js';
import { log } from '../lib/log.js';
import { flushMemoryQueue, logMemoryActivity, retainMemory } from './orchestrator.js';
import type { EpistemicType, MemoryScope } from './types.js';
import { syncVaultIndex } from '../vault-notes.js';

export interface MigrationReport {
  backupPath: string;
  factsMigrated: number;
  factsSkipped: number;
  decisionsMigrated: number;
  vaultNotesIndexed: number;
  queueRemaining: number;
  completedAt: number;
}

/**
 * Create a safe SQLite snapshot before migrating legacy memory records.
 */
export function createPreMigrationBackup(): string {
  fs.mkdirSync(paths.backups, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = path.join(paths.backups, `pre-memory-v2-${stamp}.db`);
  db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  return target;
}

/**
 * Idempotent migration from legacy SQLite `facts`, `decisions`, and Markdown vault
 * into the v2 Memory Orchestration Layer + Hindsight banks.
 *
 * Uses deterministic document_ids (`legacy-fact:<id>`, `legacy-decision:<id>`)
 * so re-running never creates duplicate memories.
 */
export async function migrateLegacyMemory(opts: { force?: boolean } = {}): Promise<MigrationReport> {
  const already = getSetting<MigrationReport | null>('memory.v2.migrated', null);
  if (already && !opts.force) return already;

  const backupPath = createPreMigrationBackup();
  let factsMigrated = 0;
  let factsSkipped = 0;
  let decisionsMigrated = 0;

  // 1. Migrate legacy `facts` rows
  const legacyFacts = db.prepare('SELECT * FROM facts WHERE deleted_at IS NULL ORDER BY created_at ASC').all() as any[];
  for (const f of legacyFacts) {
    const docId = `legacy-fact:${f.id}`;
    const exists = db.prepare('SELECT 1 FROM memory_records WHERE document_id=? AND deleted_at IS NULL').get(docId);
    if (exists) {
      factsSkipped += 1;
      continue;
    }
    const scope: MemoryScope = f.scope === 'project' && f.project_id
      ? 'project'
      : f.scope === 'agent' && f.agent_id
        ? 'agent'
        : 'global';
    const epistemic: EpistemicType = f.basis === 'stated' ? 'user_explicit' : 'inferred';
    let entities: string[] = [];
    try { entities = JSON.parse(f.entities || '[]'); } catch { entities = []; }
    let source: Record<string, unknown> = {};
    try { source = JSON.parse(f.source || '{}'); } catch { source = {}; }

    try {
      await retainMemory({
        content: String(f.text ?? ''),
        scope,
        agentId: scope === 'agent' ? f.agent_id : null,
        projectId: scope === 'project' ? f.project_id : null,
        category: f.category || 'fact',
        epistemicType: epistemic,
        importance: Number(f.importance ?? (f.basis === 'stated' ? 3 : 2)),
        pinnedCore: f.basis === 'stated' && Number(f.importance ?? 1) >= 2,
        entities,
        source: { ...source, migratedFrom: 'legacy_facts', legacyId: f.id },
        documentId: docId,
        tags: ['migrated'],
      }, { kind: 'owner', label: 'Migration' });
      factsMigrated += 1;
    } catch (e: any) {
      log.warn('migrate', `skipped legacy fact ${f.id}: ${e?.message ?? e}`);
      factsSkipped += 1;
    }
  }

  // 2. Migrate legacy `decisions` into project or global memory
  const legacyDecisions = db.prepare('SELECT * FROM decisions ORDER BY decided_at ASC').all() as any[];
  for (const d of legacyDecisions) {
    const docId = `legacy-decision:${d.id}`;
    const exists = db.prepare('SELECT 1 FROM memory_records WHERE document_id=? AND deleted_at IS NULL').get(docId);
    if (exists) continue;
    const detail = String(d.detail ?? '').trim();
    const text = detail ? `Decision — ${d.title}: ${detail}` : `Decision — ${d.title}`;
    try {
      await retainMemory({
        content: text,
        scope: d.project_id ? 'project' : 'global',
        projectId: d.project_id ?? null,
        category: 'decision',
        epistemicType: 'user_explicit',
        importance: 3,
        source: { migratedFrom: 'legacy_decisions', legacyId: d.id },
        documentId: docId,
        tags: ['decision', 'migrated'],
      }, { kind: 'owner', label: 'Migration' });
      decisionsMigrated += 1;
    } catch { /* skip */ }
  }

  // 3. Reconcile vault index incrementally
  const vaultRes = await syncVaultIndex({ syncHindsight: true });

  // 4. Flush pending queue to Hindsight if online
  const flush = await flushMemoryQueue();

  const report: MigrationReport = {
    backupPath,
    factsMigrated,
    factsSkipped,
    decisionsMigrated,
    vaultNotesIndexed: vaultRes.indexed,
    queueRemaining: flush.remaining,
    completedAt: now(),
  };

  setSetting('memory.v2.migrated', report);
  logMemoryActivity({
    kind: 'migrate',
    actor: 'system',
    summary: `Migrated ${factsMigrated} fact(s), ${decisionsMigrated} decision(s), indexed ${vaultRes.indexed} vault note(s)`,
    detail: report as unknown as Record<string, unknown>,
  });
  return report;
}

/**
 * Roll back migrated records (non-destructive to legacy `facts` table) if needed.
 */
export function rollbackMigration(): { removed: number } {
  const res = db.prepare("DELETE FROM memory_records WHERE document_id LIKE 'legacy-%'").run();
  db.prepare("DELETE FROM memory_records_fts WHERE record_id NOT IN (SELECT id FROM memory_records WHERE deleted_at IS NULL)").run();
  setSetting('memory.v2.migrated', null);
  return { removed: Number(res.changes ?? 0) };
}
