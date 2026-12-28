import { db } from '../db.js';
import type {
  MemoryProvider,
  MemoryProviderRecallHit,
  MemoryProviderRecallInput,
  MemoryProviderReflectResult,
  MemoryProviderRetainInput,
  MemoryProviderRetainResult,
  ProviderGraphData,
} from './types.js';
import { plural } from '../activity.js';

/**
 * Unicode-safe FTS5 query builder. Preserves non-ASCII letters/numbers via \p{L}\p{N}
 * and joins tokens with OR while quoting each term so punctuation never breaks FTS5 syntax.
 * With `prefix`, a term also finds words that begin with it.
 */
export function buildUnicodeFtsQuery(raw: string, opts: { prefix?: boolean } = {}): string {
  const tokens = raw
    .replace(/['’]/g, '')
    .split(/[^\p{L}\p{N}_-]+/u)
    .map((t) => t.replace(/^[-_]+|[-_]+$/g, ''))
    .filter((t) => t.length >= 2)
    .slice(0, 12);
  return tokens.map((t) => `"${t}"${opts.prefix ? '*' : ''}`).join(' OR ');
}

/**
 * Synchronize one memory_records row into memory_records_fts.
 */
export function syncMemoryRecordFts(record: { id: string; bankId: string; content: string; tags: string[]; entities: string[]; deleted?: boolean }) {
  db.prepare('DELETE FROM memory_records_fts WHERE record_id=?').run(record.id);
  if (record.deleted || !record.content.trim()) return;
  db.prepare('INSERT INTO memory_records_fts(content, tags, entities, record_id, bank_id) VALUES (?,?,?,?,?)')
    .run(record.content, record.tags.join(' '), record.entities.join(' '), record.id, record.bankId);
}

/**
 * Graceful local fallback MemoryProvider using SQLite memory_records + FTS5.
 * Never replaces Hindsight as primary engine; ensures ordinary Kanto workflows
 * remain responsive if Hindsight is temporarily unavailable.
 */
export class SqliteFallbackProvider implements MemoryProvider {
  readonly name = 'sqlite-fallback';

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async ensureBank(_bankId: string): Promise<void> {
    // Banks are logical partitions in memory_records.bank_id.
  }

  async retain(_input: MemoryProviderRetainInput): Promise<MemoryProviderRetainResult> {
    // Orchestrator writes to memory_records + FTS5 and queues Hindsight replay.
    return { ok: true, async: false };
  }

  async recall(input: MemoryProviderRecallInput): Promise<MemoryProviderRecallHit[]> {
    const limit = Math.max(1, Math.min(50, input.limit ?? 15));
    const ftsQ = buildUnicodeFtsQuery(input.query);
    const hits = new Map<string, MemoryProviderRecallHit>();
    const terms = input.query
      .toLowerCase()
      .split(/\s+/)
      .map((t) => t.replace(/[^\p{L}\p{N}_-]+/gu, ''))
      .filter((t) => t.length >= 2)
      .slice(0, 6);

    if (ftsQ) {
      try {
        const rows = db.prepare(`
          SELECT m.*, bm25(memory_records_fts, 4.0, 2.0, 2.0) AS rank
          FROM memory_records_fts f
          JOIN memory_records m ON m.id = f.record_id
          WHERE memory_records_fts MATCH ?
            AND f.bank_id = ?
            AND m.deleted_at IS NULL
            AND m.status IN ('active', 'conflicted', 'stale')
          ORDER BY rank ASC
          LIMIT ?
        `).all(ftsQ, input.bankId, limit * 2) as any[];

        for (const r of rows) {
          const tags = parseJsonArr(r.tags);
          if (!matchesTags(tags, input.tags, input.tagsMatch)) continue;
          // How much of the question it covers, then how strong a match it is.
          // bm25 is negative, and lower is better.
          const hay = `${r.content} ${tags.join(' ')} ${parseJsonArr(r.entities).join(' ')}`.toLowerCase();
          const covered = terms.length ? terms.filter((t) => hay.includes(t)).length / terms.length : 0.4;
          const strength = Math.max(0, -Number(r.rank ?? 0)) * 0.1;
          const baseScore = 0.35 + covered * 0.5 + 0.14 * (strength / (1 + strength));
          hits.set(r.id, {
            id: r.id,
            text: r.content,
            type: r.epistemic_type === 'agent_observed' ? 'experience' : 'world',
            score: Math.min(0.99, Math.max(0.15, baseScore)),
            documentId: r.document_id ?? null,
            tags,
            entities: parseJsonArr(r.entities),
            metadata: safeParseObj(r.source_json),
            mentionedAt: new Date(r.updated_at).toISOString(),
          });
        }
      } catch {
        // Fall through to LIKE scan if FTS query cannot be parsed.
      }
    }

    if (hits.size < limit) {
      const rows = db.prepare(`
        SELECT * FROM memory_records
        WHERE bank_id = ? AND deleted_at IS NULL AND status IN ('active', 'conflicted', 'stale')
        ORDER BY pinned_core DESC, importance DESC, updated_at DESC
        LIMIT 200
      `).all(input.bankId) as any[];
      for (const r of rows) {
        if (hits.has(r.id)) continue;
        const tags = parseJsonArr(r.tags);
        if (!matchesTags(tags, input.tags, input.tagsMatch)) continue;
        const hay = `${r.content} ${tags.join(' ')}`.toLowerCase();
        const matched = terms.length === 0 ? 1 : terms.filter((t) => hay.includes(t)).length;
        if (terms.length > 0 && matched === 0) continue;
        const ratio = terms.length > 0 ? matched / terms.length : 0.4;
        hits.set(r.id, {
          id: r.id,
          text: r.content,
          type: r.epistemic_type === 'agent_observed' ? 'experience' : 'world',
          score: Math.min(0.85, 0.25 + ratio * 0.5),
          documentId: r.document_id ?? null,
          tags,
          entities: parseJsonArr(r.entities),
          metadata: safeParseObj(r.source_json),
          mentionedAt: new Date(r.updated_at).toISOString(),
        });
        if (hits.size >= limit) break;
      }
    }

    return [...hits.values()].sort((a, b) => b.score - a.score).slice(0, limit);
  }

  async reflect(bankId: string, query: string, opts?: { tags?: string[] }): Promise<MemoryProviderReflectResult> {
    const items = await this.recall({ bankId, query, tags: opts?.tags, limit: 16 });
    if (!items.length) {
      return {
        text: 'No matching memories found in local fallback store (Hindsight is currently offline).',
        basedOn: [],
        provider: this.name,
      };
    }
    const bullets = items.slice(0, 10).map((h) => `- ${h.text}`);
    return {
      text: `Synthesized from ${plural(items.length, 'local memory record')} (Hindsight offline fallback):\n${bullets.join('\n')}`,
      basedOn: items.map((h) => ({ id: h.id, text: h.text, type: h.type })),
      provider: this.name,
    };
  }

  async deleteMemory(_bankId: string, memoryId: string): Promise<boolean> {
    db.prepare('DELETE FROM memory_records_fts WHERE record_id=?').run(memoryId);
    return true;
  }

  async deleteDocument(bankId: string, documentId: string): Promise<boolean> {
    const ids = db.prepare('SELECT id FROM memory_records WHERE bank_id=? AND document_id=?').all(bankId, documentId) as { id: string }[];
    for (const row of ids) db.prepare('DELETE FROM memory_records_fts WHERE record_id=?').run(row.id);
    return true;
  }

  async getGraph(bankId: string, opts?: { limit?: number }): Promise<ProviderGraphData> {
    const limit = Math.max(10, Math.min(200, opts?.limit ?? 80));
    const rows = db.prepare(`
      SELECT id, content, entities, scope, epistemic_type
      FROM memory_records
      WHERE bank_id = ? AND deleted_at IS NULL AND status != 'deleted'
      ORDER BY updated_at DESC
      LIMIT ?
    `).all(bankId, limit) as any[];

    const nodes: ProviderGraphData['nodes'] = [];
    const edges: ProviderGraphData['edges'] = [];
    const entityIds = new Set<string>();

    for (const r of rows) {
      nodes.push({
        id: r.id,
        label: String(r.content).slice(0, 72),
        type: 'memory',
        bankId,
        metadata: { scope: r.scope, epistemicType: r.epistemic_type },
      });
      for (const ent of parseJsonArr(r.entities)) {
        const eid = `ent:${ent.toLowerCase()}`;
        if (!entityIds.has(eid)) {
          entityIds.add(eid);
          nodes.push({ id: eid, label: ent, type: 'entity', bankId });
        }
        edges.push({ source: r.id, target: eid, relation: 'mentions', weight: 0.7 });
      }
    }
    return { nodes, edges };
  }
}

function parseJsonArr(raw: unknown): string[] {
  if (typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function safeParseObj(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string') return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function matchesTags(itemTags: string[], filterTags?: string[], mode: MemoryProviderRecallInput['tagsMatch'] = 'any'): boolean {
  if (!filterTags?.length) return true;
  const set = new Set(itemTags.map((t) => t.toLowerCase()));
  const want = filterTags.map((t) => t.toLowerCase());
  if (mode === 'all' || mode === 'all_strict') return want.every((t) => set.has(t));
  if (mode === 'exact') return want.length === set.size && want.every((t) => set.has(t));
  if (mode === 'any_strict') return want.some((t) => set.has(t));
  return itemTags.length === 0 || want.some((t) => set.has(t));
}

export const sqliteFallbackProvider = new SqliteFallbackProvider();
