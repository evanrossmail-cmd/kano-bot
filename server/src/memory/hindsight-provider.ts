import { HindsightClient } from '@vectorize-io/hindsight-client';
import { activeHindsightUrl, getHindsightSettings, hindsightService, resolveRemoteApiKey } from '../hindsight/service.js';
import { log } from '../lib/log.js';
import type {
  MemoryProvider,
  MemoryProviderRecallHit,
  MemoryProviderRecallInput,
  MemoryProviderReflectResult,
  MemoryProviderRetainInput,
  MemoryProviderRetainResult,
  ProviderGraphData,
} from './types.js';

/**
 * Primary MemoryProvider backed by Hindsight via @vectorize-io/hindsight-client.
 *
 * Uses official SDK methods for banks, retain, recall, reflect, and documents,
 * plus typed REST calls for memory deletion and entity/memory graph retrieval.
 */
export class HindsightProvider implements MemoryProvider {
  readonly name = 'hindsight';
  private ensuredBanks = new Set<string>();
  private clientCache: { key: string; client: HindsightClient } | null = null;

  private async getClient(): Promise<{ client: HindsightClient; baseUrl: string; apiKey: string | null }> {
    const settings = getHindsightSettings();
    const baseUrl = activeHindsightUrl(settings);
    const apiKey = settings.mode === 'local' ? null : await resolveRemoteApiKey();
    const cacheKey = `${baseUrl}::${apiKey ?? ''}`;
    if (!this.clientCache || this.clientCache.key !== cacheKey) {
      this.clientCache = {
        key: cacheKey,
        client: new HindsightClient({
          baseUrl,
          ...(apiKey ? { apiKey } : {}),
        }),
      };
      this.ensuredBanks.clear();
    }
    return { client: this.clientCache.client, baseUrl, apiKey };
  }

  private unavailableUntil = 0;
  private probing: Promise<boolean> | null = null;

  async isAvailable(): Promise<boolean> {
    const st = hindsightService.status();
    if (st.state === 'disabled') return false;
    if (st.state === 'running' || st.state === 'external') return true;
    // While Hindsight is down, every message would otherwise wait up to 1.5 s for a health probe before
    // using the local fallback. A failed probe is trusted for 20 s, and concurrent callers share one probe.
    // A recovered service still counts at once, because its state above switches to running.
    if (Date.now() < this.unavailableUntil) return false;
    this.probing ??= hindsightService.checkHealth(1_500)
      .then((h) => { if (!h.ok) this.unavailableUntil = Date.now() + 20_000; return h.ok; })
      .finally(() => { this.probing = null; });
    return this.probing;
  }

  async ensureBank(bankId: string, opts?: { name?: string; mission?: string }): Promise<void> {
    if (this.ensuredBanks.has(bankId)) return;
    const { client } = await this.getClient();
    try {
      await client.createBank(bankId, {
        name: opts?.name ?? bankId,
        ...(opts?.mission ? { mission: opts.mission } : {}),
      } as any);
      this.ensuredBanks.add(bankId);
    } catch (e: any) {
      // Bank may already exist or API may auto-create on first retain; log and continue.
      const msg = String(e?.message ?? e);
      if (/already exists|409/i.test(msg)) {
        this.ensuredBanks.add(bankId);
      } else {
        log.warn('hindsight', `ensureBank(${bankId}): ${msg.slice(0, 180)}`);
      }
    }
  }

  async retain(input: MemoryProviderRetainInput): Promise<MemoryProviderRetainResult> {
    await this.ensureBank(input.bankId);
    const { client } = await this.getClient();
    const res = await client.retain(input.bankId, input.content, {
      ...(input.context ? { context: input.context } : {}),
      ...(input.documentId ? { documentId: input.documentId } : {}),
      ...(input.tags?.length ? { tags: input.tags } : {}),
      ...(input.metadata ? { metadata: input.metadata } : {}),
      ...(input.timestamp ? { timestamp: input.timestamp } : {}),
      ...(input.entities?.length ? { entities: input.entities } : {}),
      ...(input.updateMode ? { updateMode: input.updateMode } : {}),
      async: input.async ?? false,
    });
    return {
      ok: Boolean((res as any)?.success ?? true),
      operationId: (res as any)?.operation_id ?? undefined,
      async: Boolean((res as any)?.async ?? input.async),
    };
  }

  async recall(input: MemoryProviderRecallInput): Promise<MemoryProviderRecallHit[]> {
    const { client } = await this.getClient();
    const res = await client.recall(input.bankId, input.query, {
      maxTokens: input.maxTokens ?? 1600,
      budget: input.budget ?? 'mid',
      ...(input.types?.length ? { types: input.types } : {}),
      ...(input.tags?.length ? { tags: input.tags, tagsMatch: input.tagsMatch ?? 'any' } : {}),
      includeEntities: true,
    });
    const raw = (res as any)?.results ?? [];
    const limit = input.limit ?? 20;
    return raw.slice(0, limit).map((item: any, idx: number) => ({
      id: String(item.id ?? `${input.bankId}:${idx}`),
      text: String(item.text ?? ''),
      type: (item.type === 'experience' || item.type === 'observation' ? item.type : 'world') as 'world' | 'experience' | 'observation',
      score: typeof item.score === 'number' ? item.score : Math.max(0.1, 1 - idx * 0.04),
      documentId: item.document_id ?? null,
      tags: Array.isArray(item.tags) ? item.tags.map(String) : [],
      entities: Array.isArray(item.entities) ? item.entities.map((e: any) => (typeof e === 'string' ? e : String(e?.name ?? e?.text ?? ''))).filter(Boolean) : [],
      metadata: item.metadata && typeof item.metadata === 'object' ? item.metadata : undefined,
      mentionedAt: item.mentioned_at ?? null,
      occurredStart: item.occurred_start ?? null,
    }));
  }

  async reflect(
    bankId: string,
    query: string,
    opts?: { context?: string; budget?: 'low' | 'mid' | 'high'; tags?: string[] },
  ): Promise<MemoryProviderReflectResult> {
    const { client } = await this.getClient();
    const res = await client.reflect(bankId, query, {
      ...(opts?.context ? { context: opts.context } : {}),
      budget: opts?.budget ?? 'mid',
      ...(opts?.tags?.length ? { tags: opts.tags } : {}),
    });
    const basedOnRaw = (res as any)?.based_on ?? [];
    const basedOn = Array.isArray(basedOnRaw)
      ? basedOnRaw.map((b: any) => ({ id: String(b.id ?? ''), text: String(b.text ?? ''), type: b.type ? String(b.type) : undefined }))
      : [];
    return {
      text: String((res as any)?.text ?? ''),
      basedOn,
      provider: this.name,
    };
  }

  async deleteMemory(bankId: string, memoryId: string): Promise<boolean> {
    const { baseUrl, apiKey } = await this.getClient();
    const headers: Record<string, string> = {};
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const res = await fetch(
      `${baseUrl}/v1/default/banks/${encodeURIComponent(bankId)}/memories/${encodeURIComponent(memoryId)}`,
      { method: 'DELETE', headers, signal: AbortSignal.timeout(10_000) },
    );
    return res.ok || res.status === 404;
  }

  async deleteDocument(bankId: string, documentId: string): Promise<boolean> {
    try {
      const { client } = await this.getClient();
      await client.deleteDocument(bankId, documentId);
      return true;
    } catch (e: any) {
      if (/404|not found/i.test(String(e?.message ?? e))) return true;
      log.warn('hindsight', `deleteDocument(${bankId}, ${documentId}): ${String(e?.message ?? e).slice(0, 180)}`);
      return false;
    }
  }

  async getGraph(bankId: string, opts?: { limit?: number }): Promise<ProviderGraphData> {
    const { baseUrl, apiKey } = await this.getClient();
    const headers: Record<string, string> = {};
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const limit = Math.max(10, Math.min(300, opts?.limit ?? 120));
    try {
      const res = await fetch(
        `${baseUrl}/v1/default/banks/${encodeURIComponent(bankId)}/entities/graph?limit=${limit}`,
        { headers, signal: AbortSignal.timeout(8_000) },
      );
      if (!res.ok) return { nodes: [], edges: [] };
      const data = (await res.json()) as any;
      const nodes = Array.isArray(data?.nodes)
        ? data.nodes.map((n: any) => ({
            id: String(n.id ?? n.name),
            label: String(n.name ?? n.label ?? n.id),
            type: String(n.type ?? 'entity'),
            bankId,
            metadata: n,
          }))
        : [];
      const edges = Array.isArray(data?.edges ?? data?.links)
        ? (data.edges ?? data.links).map((e: any) => ({
            source: String(e.source ?? e.from),
            target: String(e.target ?? e.to),
            relation: String(e.relation ?? e.type ?? 'related'),
            weight: typeof e.weight === 'number' ? e.weight : 1,
          }))
        : [];
      return { nodes, edges };
    } catch {
      return { nodes: [], edges: [] };
    }
  }
}

export const hindsightProvider = new HindsightProvider();
