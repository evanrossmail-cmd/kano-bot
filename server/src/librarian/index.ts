import { db, now } from '../db.js';
import { getHindsightSettings } from '../hindsight/service.js';
import { hub } from '../lib/hub.js';
import { newId } from '../lib/ids.js';
import { log } from '../lib/log.js';
import { noteFileName } from '../lib/slug.js';
import {
  forgetMemory,
  getMemoryRecord,
  listMemoryRecords,
  logMemoryActivity,
  onTurnsRetained,
  retainMemory,
  updateMemory,
} from '../memory/orchestrator.js';
import type { LibrarianProposal, MemoryRecord, MemoryScope } from '../memory/types.js';
import { onLibrarianProposalResolved } from '../proactive/context.js';
import { listVaultNotesWithContent, readVaultNote, writeVaultNote } from '../vault-notes.js';
import { plural } from '../activity.js';

/**
 * Internal Librarian maintenance service.
 *
 * Runs on configurable scheduled or event-driven triggers without busy-looping
 * or wasting LLM tokens. Never silently overwrites explicit user facts or user
 * vault documents—destructive, contradictory, or uncertain changes enter
 * librarian_proposals for explicit user approval.
 */

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'about', 'have',
  'will', 'your', 'user', 'owner', 'agent', 'should', 'would', 'could', 'they',
  'them', 'their', 'there', 'here', 'when', 'where', 'what', 'which', 'been',
]);

function tokenize(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !STOP_WORDS.has(t)),
  );
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter += 1;
  return inter / (a.size + b.size - inter);
}

function hasPendingProposal(kind: LibrarianProposal['kind'], keySignature: string): boolean {
  const rows = db.prepare("SELECT payload_json FROM librarian_proposals WHERE kind=? AND status='pending'").all(kind) as { payload_json: string }[];
  return rows.some((r) => {
    try { return JSON.parse(r.payload_json)?.signature === keySignature; } catch { return false; }
  });
}

function createProposal(input: {
  kind: LibrarianProposal['kind'];
  title: string;
  summary: string;
  severity: LibrarianProposal['severity'];
  scope: MemoryScope;
  agentId?: string | null;
  projectId?: string | null;
  targetMemoryIds?: string[];
  targetVaultPath?: string | null;
  payload: Record<string, unknown>;
}): LibrarianProposal {
  const id = newId('lib');
  const ts = now();
  db.prepare(`
    INSERT INTO librarian_proposals(
      id, kind, title, summary, severity, status, scope, agent_id, project_id,
      target_memory_ids, target_vault_path, payload_json, created_at
    ) VALUES (?,?,?,?,?,'pending',?,?,?,?,?,?,?)
  `).run(
    id,
    input.kind,
    input.title.slice(0, 160),
    input.summary.slice(0, 800),
    input.severity,
    input.scope,
    input.agentId ?? null,
    input.projectId ?? null,
    JSON.stringify(input.targetMemoryIds ?? []),
    input.targetVaultPath ?? null,
    JSON.stringify(input.payload),
    ts,
  );
  const proposal = getProposal(id)!;
  void import('../event-routines.js').then(({ emitRoutineEvent }) => {
    emitRoutineEvent('librarian_proposal', {
      summary: `Librarian proposal (${proposal.kind}): ${proposal.title}`,
      fields: { kind: proposal.kind, severity: proposal.severity, scope: proposal.scope, title: proposal.title },
      payload: proposal,
    });
  }).catch(() => {});
  return proposal;
}

function rowToProposal(r: any): LibrarianProposal {
  const parseArr = (s: unknown) => { try { const a = JSON.parse(String(s || '[]')); return Array.isArray(a) ? a.map(String) : []; } catch { return []; } };
  const parseObj = (s: unknown) => { try { const o = JSON.parse(String(s || '{}')); return o && typeof o === 'object' ? o : {}; } catch { return {}; } };
  return {
    id: r.id,
    kind: r.kind,
    title: r.title,
    summary: r.summary,
    severity: r.severity,
    status: r.status,
    scope: r.scope as MemoryScope,
    agentId: r.agent_id ?? null,
    projectId: r.project_id ?? null,
    targetMemoryIds: parseArr(r.target_memory_ids),
    targetVaultPath: r.target_vault_path ?? null,
    payload: parseObj(r.payload_json),
    createdAt: Number(r.created_at),
    resolvedAt: r.resolved_at === null ? null : Number(r.resolved_at),
  };
}

export function getProposal(id: string): LibrarianProposal | null {
  const r = db.prepare('SELECT * FROM librarian_proposals WHERE id=?').get(id) as any;
  return r ? rowToProposal(r) : null;
}

export function listProposals(opts: { status?: LibrarianProposal['status']; limit?: number } = {}): LibrarianProposal[] {
  const limit = Math.max(1, Math.min(200, opts.limit ?? 60));
  const rows = opts.status
    ? (db.prepare('SELECT * FROM librarian_proposals WHERE status=? ORDER BY created_at DESC LIMIT ?').all(opts.status, limit) as any[])
    : (db.prepare('SELECT * FROM librarian_proposals ORDER BY CASE status WHEN \'pending\' THEN 0 ELSE 1 END, created_at DESC LIMIT ?').all(limit) as any[]);
  return rows.map(rowToProposal);
}

const OPPOSING_POLARITY_RE = /\b(not|never|don't|do not|avoid|stopped|no longer|switched away|dislike|hate|instead of)\b/i;

function looksContradictory(a: MemoryRecord, b: MemoryRecord, sim: number): boolean {
  if (sim < 0.35) return false;
  const aNeg = OPPOSING_POLARITY_RE.test(a.content);
  const bNeg = OPPOSING_POLARITY_RE.test(b.content);
  if (aNeg !== bNeg) return true;
  // Detect preference/tool/value switch on same key phrase (e.g. "uses X" vs "uses Y")
  const prefA = a.content.match(/\b(prefers?|uses?|using|favorite|default|timezone|editor|framework|database|language)\s+(?:is\s+)?([A-Za-z0-9._-]{2,30})/i);
  const prefB = b.content.match(/\b(prefers?|uses?|using|favorite|default|timezone|editor|framework|database|language)\s+(?:is\s+)?([A-Za-z0-9._-]{2,30})/i);
  if (prefA && prefB && prefA[1].toLowerCase().slice(0, 4) === prefB[1].toLowerCase().slice(0, 4) && prefA[2].toLowerCase() !== prefB[2].toLowerCase()) {
    return true;
  }
  return false;
}

export interface LibrarianRunSummary {
  ranAt: number;
  proposalsCreated: number;
  duplicatesFound: number;
  contradictionsFound: number;
  staleFound: number;
  linkSuggestions: number;
  projectSummaries: number;
  lessonsProposed: number;
}

let running = false;
let lastRunSummary: LibrarianRunSummary | null = null;

export function getLibrarianStatus() {
  return {
    running,
    lastRun: lastRunSummary,
    lastRunAt: lastRunSummary?.ranAt ?? null,
    lastSummary: lastRunSummary
      ? `${plural(lastRunSummary.proposalsCreated, 'proposal')} (${plural(lastRunSummary.duplicatesFound, 'duplicate')}, ${plural(lastRunSummary.contradictionsFound, 'conflict')}, ${lastRunSummary.staleFound} stale)`
      : null,
    pendingCount: Number((db.prepare("SELECT COUNT(*) AS n FROM librarian_proposals WHERE status='pending'").get() as any)?.n ?? 0),
    intervalMinutes: getHindsightSettings().librarianIntervalMinutes,
    eventDriven: getHindsightSettings().librarianEventDriven,
  };
}

export async function runLibrarianPass(reason = 'scheduled'): Promise<LibrarianRunSummary> {
  if (running) {
    return lastRunSummary ?? {
      ranAt: now(), proposalsCreated: 0, duplicatesFound: 0, contradictionsFound: 0,
      staleFound: 0, linkSuggestions: 0, projectSummaries: 0, lessonsProposed: 0,
    };
  }
  running = true;
  const stats: LibrarianRunSummary = {
    ranAt: now(),
    proposalsCreated: 0,
    duplicatesFound: 0,
    contradictionsFound: 0,
    staleFound: 0,
    linkSuggestions: 0,
    projectSummaries: 0,
    lessonsProposed: 0,
  };

  try {
    // Preload pending proposal signatures once so checks inside loops are O(1) instead of querying SQLite per pair.
    const pendingKeys = new Set<string>();
    const pendingRows = db.prepare("SELECT kind, payload_json FROM librarian_proposals WHERE status='pending'").all() as { kind: string; payload_json: string }[];
    for (const pr of pendingRows) {
      try {
        const parsed = JSON.parse(pr.payload_json || '{}');
        if (typeof parsed?.signature === 'string') pendingKeys.add(`${pr.kind}\0${parsed.signature}`);
      } catch { /* ignore */ }
    }
    const hasPending = (kind: string, sig: string) => pendingKeys.has(`${kind}\0${sig}`);
    const markPending = (kind: string, sig: string) => { pendingKeys.add(`${kind}\0${sig}`); };

    const active = listMemoryRecords({ status: 'active', limit: 400 });
    const byBank = new Map<string, MemoryRecord[]>();
    for (const m of active) {
      const list = byBank.get(m.bankId) ?? [];
      list.push(m);
      byBank.set(m.bankId, list);
    }

    // 1. Duplicate & contradiction detection per bank
    for (const [, records] of byBank) {
      const tokens = records.map((r) => tokenize(r.content));
      for (let i = 0; i < records.length; i++) {
        for (let j = i + 1; j < records.length; j++) {
          const a = records[i];
          const b = records[j];
          const sim = jaccard(tokens[i], tokens[j]);
          const sig = [a.id, b.id].sort().join(':');

          if (looksContradictory(a, b, sim)) {
            stats.contradictionsFound += 1;
            if (!hasPending('contradiction', sig)) {
              const newer = a.updatedAt >= b.updatedAt ? a : b;
              const older = newer.id === a.id ? b : a;
              createProposal({
                kind: 'contradiction',
                title: 'Potential conflicting memories detected',
                summary: `Newer (${newer.epistemicType}): "${newer.content.slice(0, 120)}" vs Older (${older.epistemicType}): "${older.content.slice(0, 120)}". Approve to supersede the older record.`,
                severity: 'warn',
                scope: newer.scope,
                agentId: newer.agentId,
                projectId: newer.projectId,
                targetMemoryIds: [newer.id, older.id],
                payload: { signature: sig, keepId: newer.id, supersedeId: older.id },
              });
              markPending('contradiction', sig);
              stats.proposalsCreated += 1;
            }
          } else if (sim >= 0.72) {
            stats.duplicatesFound += 1;
            if (!hasPending('duplicate_merge', sig)) {
              const keep = a.updatedAt >= b.updatedAt ? a : b;
              const drop = keep.id === a.id ? b : a;
              createProposal({
                kind: 'duplicate_merge',
                title: `Merge near-duplicate memory (${Math.round(sim * 100)}% overlap)`,
                summary: `Keep "${keep.content.slice(0, 110)}" and supersede duplicate "${drop.content.slice(0, 110)}".`,
                severity: 'info',
                scope: keep.scope,
                agentId: keep.agentId,
                projectId: keep.projectId,
                targetMemoryIds: [keep.id, drop.id],
                payload: { signature: sig, keepId: keep.id, supersedeId: drop.id, similarity: Number(sim.toFixed(2)) },
              });
              markPending('duplicate_merge', sig);
              stats.proposalsCreated += 1;
            }
          }
        }
      }
    }

    // 2. Stale / unconfirmed memory review (> 45 days old, not pinned, not user_explicit)
    const staleCutoff = now() - 45 * 24 * 60 * 60 * 1000;
    for (const m of active) {
      if (m.pinnedCore || m.epistemicType === 'user_explicit') continue;
      if ((m.epistemicType === 'unconfirmed' || m.epistemicType === 'inferred') && m.updatedAt < staleCutoff) {
        stats.staleFound += 1;
        const sig = `stale:${m.id}`;
        if (!hasPending('stale_review', sig)) {
          createProposal({
            kind: 'stale_review',
            title: `Review aging ${m.epistemicType} memory`,
            summary: `Unverified memory older than 45 days: "${m.content.slice(0, 140)}". Approve to forget or reject to keep.`,
            severity: 'info',
            scope: m.scope,
            agentId: m.agentId,
            projectId: m.projectId,
            targetMemoryIds: [m.id],
            payload: { signature: sig, memoryId: m.id },
          });
          markPending('stale_review', sig);
          stats.proposalsCreated += 1;
        }
      }
    }

    // 3. Vault link suggestions (notes mentioning another note's title without [[WikiLink]])
    const notes = listVaultNotesWithContent();
    const compiledTargets = notes
      .filter((t) => t.title.length >= 4)
      .map((t) => ({
        path: t.path,
        title: t.title,
        titleLower: t.title.toLowerCase(),
        stemLower: t.path.replace(/\.md$/i, '').toLowerCase(),
        re: new RegExp(`\\b${t.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'),
      }));
    outerLinks:
    for (const src of notes.slice(0, 60)) {
      const existingLinks = new Set(src.wikilinks.map((w) => w.toLowerCase()));
      const lowerBody = src.content.toLowerCase();
      for (const target of compiledTargets) {
        if (target.path === src.path) continue;
        if (existingLinks.has(target.titleLower) || existingLinks.has(target.stemLower)) continue;
        if (!lowerBody.includes(target.titleLower)) continue;
        if (target.re.test(lowerBody)) {
          const sig = `link:${src.path}->${target.path}`;
          stats.linkSuggestions += 1;
          if (!hasPending('link_suggestion', sig)) {
            createProposal({
              kind: 'link_suggestion',
              title: `Link "${src.title}" → "${target.title}"`,
              summary: `"${src.path}" mentions "${target.title}" without a wikilink. Approve to append [[${target.path.replace(/\.md$/i, '')}]] under Related.`,
              severity: 'info',
              scope: 'global',
              targetVaultPath: src.path,
              payload: { signature: sig, sourcePath: src.path, targetPath: target.path, targetTitle: target.title },
            });
            markPending('link_suggestion', sig);
            stats.proposalsCreated += 1;
          }
          if (stats.linkSuggestions >= 5) break outerLinks;
        }
      }
    }

    // 4. Project summary maintenance & decision history rollups
    const projects = db.prepare('SELECT id, name, slug, summary, vault_folder FROM projects').all() as any[];
    for (const p of projects) {
      const pMems = listMemoryRecords({ projectId: p.id, limit: 20 });
      const pDecs = db.prepare('SELECT title, detail, decided_at FROM decisions WHERE project_id=? ORDER BY decided_at DESC LIMIT 10').all(p.id) as any[];
      if (pMems.length + pDecs.length < 2) continue;
      const digest = [
        `# ${p.name} — Project Summary`,
        '',
        '## Key Decisions',
        ...(pDecs.length ? pDecs.map((d) => `- **${d.title}**${d.detail ? `: ${d.detail}` : ''}`) : ['- None recorded yet.']),
        '',
        '## Accumulated Project Memory',
        ...pMems.slice(0, 12).map((m) => `- [${m.epistemicType}] ${m.content}`),
      ].join('\n');
      const sig = `proj:${p.id}:${pMems.length}:${pDecs.length}`;
      const vaultRel = `Projects/${p.slug || noteFileName(p.name, p.id)}/Summary.md`;
      const existingDoc = readVaultNote(vaultRel);
      if (!existingDoc || existingDoc.content.trim() !== digest.trim()) {
        stats.projectSummaries += 1;
        if (!hasPending('project_summary', sig)) {
          createProposal({
            kind: 'project_summary',
            title: `Update project summary for ${p.name}`,
            summary: `Refresh ${vaultRel} with ${pMems.length} project memories and ${pDecs.length} decisions.`,
            severity: 'info',
            scope: 'project',
            projectId: p.id,
            targetVaultPath: vaultRel,
            payload: { signature: sig, projectId: p.id, vaultPath: vaultRel, content: digest },
          });
          markPending('project_summary', sig);
          stats.proposalsCreated += 1;
        }
      }
    }

    // 5. Extract lessons from recently completed tasks (last 7 days)
    const recentTasks = db.prepare(`
      SELECT t.id, t.title, t.note, t.agent_id, c.project_id, t.updated_at
      FROM tasks t
      LEFT JOIN chats c ON c.id = t.chat_id
      WHERE t.state='done' AND t.note IS NOT NULL AND length(t.note) > 40 AND t.updated_at > ?
      ORDER BY t.updated_at DESC LIMIT 10
    `).all(now() - 7 * 24 * 60 * 60 * 1000) as any[];

    for (const t of recentTasks) {
      const sig = `lesson:task:${t.id}`;
      if (hasPendingProposal('lesson', sig)) continue;
      const alreadyMem = db.prepare("SELECT 1 FROM memory_records WHERE source_json LIKE ? AND deleted_at IS NULL LIMIT 1").get(`%${t.id}%`);
      if (alreadyMem) continue;
      stats.lessonsProposed += 1;
      createProposal({
        kind: 'lesson',
        title: `Extract lesson from task "${String(t.title).slice(0, 60)}"`,
        summary: `Task outcome: "${String(t.note).slice(0, 200)}". Approve to save as an agent lesson.`,
        severity: 'info',
        scope: t.project_id ? 'project' : 'agent',
        agentId: t.agent_id ?? null,
        projectId: t.project_id ?? null,
        payload: {
          signature: sig,
          taskId: t.id,
          content: `Lesson from completed task "${t.title}": ${String(t.note).slice(0, 320)}`,
        },
      });
      stats.proposalsCreated += 1;
    }

    lastRunSummary = stats;
    logMemoryActivity({
      kind: 'librarian',
      actor: 'librarian',
      summary: `Librarian pass (${reason}): ${plural(stats.proposalsCreated, 'new proposal')} (${plural(stats.duplicatesFound, 'duplicate')}, ${plural(stats.contradictionsFound, 'conflict')}, ${stats.staleFound} stale)`,
      detail: stats as unknown as Record<string, unknown>,
    });
    hub.emit({ type: 'changed', what: 'brain' });
  } catch (e: any) {
    log.warn('librarian', `pass failed: ${e?.message ?? e}`);
  } finally {
    running = false;
  }

  return stats;
}

export async function approveProposal(id: string): Promise<{ ok: boolean; proposal: LibrarianProposal | null; detail: string }> {
  const p = getProposal(id);
  if (!p || p.status !== 'pending') return { ok: false, proposal: p, detail: 'Proposal is not pending.' };
  const ownerActor = { kind: 'owner' as const, label: 'Owner (via Librarian)' };
  const fileActor = { kind: 'owner' as const, id: null, name: 'Owner (via Librarian)' };

  try {
    if (p.kind === 'duplicate_merge' || p.kind === 'contradiction') {
      const keepId = String(p.payload.keepId ?? '');
      const supersedeId = String(p.payload.supersedeId ?? '');
      const keep = keepId ? getMemoryRecord(keepId) : null;
      const old = supersedeId ? getMemoryRecord(supersedeId) : null;
      if (keep && old) {
        await updateMemory(old.id, { status: 'superseded' }, ownerActor);
        db.prepare('UPDATE memory_records SET superseded_by=? WHERE id=?').run(keep.id, old.id);
      }
    } else if (p.kind === 'stale_review') {
      const memId = String(p.payload.memoryId ?? p.targetMemoryIds[0] ?? '');
      if (memId) await forgetMemory(memId, ownerActor);
    } else if (p.kind === 'project_summary' || p.kind === 'vault_update') {
      const vaultPath = String(p.payload.vaultPath ?? p.targetVaultPath ?? '');
      const content = String(p.payload.content ?? '');
      if (vaultPath && content) {
        writeVaultNote(vaultPath, content, fileActor, { reason: `Librarian: ${p.title}` });
        if (p.projectId) {
          db.prepare('UPDATE projects SET summary=?, updated_at=? WHERE id=?').run(content.slice(0, 600), now(), p.projectId);
        }
      }
    } else if (p.kind === 'link_suggestion') {
      const sourcePath = String(p.payload.sourcePath ?? p.targetVaultPath ?? '');
      const targetPath = String(p.payload.targetPath ?? '');
      const note = sourcePath ? readVaultNote(sourcePath) : null;
      if (note && targetPath) {
        const wikilink = `[[${targetPath.replace(/\.md$/i, '')}]]`;
        if (!note.content.includes(wikilink)) {
          const next = `${note.content.trimEnd()}\n\n## Related\n- ${wikilink}\n`;
          writeVaultNote(sourcePath, next, fileActor, { reason: `Librarian linked ${wikilink}` });
        }
      }
    } else if (p.kind === 'lesson') {
      const content = String(p.payload.content ?? '');
      if (content) {
        await retainMemory({
          content,
          scope: p.scope,
          agentId: p.agentId,
          projectId: p.projectId,
          category: 'lesson',
          epistemicType: 'agent_observed',
          source: { librarianProposalId: p.id, taskId: p.payload.taskId },
          tags: ['lesson'],
        }, ownerActor);
      }
    }

    db.prepare("UPDATE librarian_proposals SET status='applied', resolved_at=? WHERE id=?").run(now(), id);
    logMemoryActivity({
      kind: 'librarian',
      actor: 'owner',
      scope: p.scope,
      agentId: p.agentId,
      projectId: p.projectId,
      summary: `Approved Librarian proposal: ${p.title}`,
      detail: { proposalId: id, kind: p.kind },
    });
    hub.emit({ type: 'changed', what: 'brain' });
    onLibrarianProposalResolved(true);
    return { ok: true, proposal: getProposal(id), detail: 'Applied.' };
  } catch (e: any) {
    return { ok: false, proposal: p, detail: String(e?.message ?? e) };
  }
}

export function rejectProposal(id: string): LibrarianProposal | null {
  const p = getProposal(id);
  if (!p) return null;
  db.prepare("UPDATE librarian_proposals SET status='rejected', resolved_at=? WHERE id=?").run(now(), id);
  logMemoryActivity({
    kind: 'librarian',
    actor: 'owner',
    scope: p.scope,
    summary: `Rejected Librarian proposal: ${p.title}`,
    detail: { proposalId: id, kind: p.kind },
  });
  hub.emit({ type: 'changed', what: 'brain' });
  onLibrarianProposalResolved(false);
  return getProposal(id);
}

// ---------- Scheduler ----------

let scheduleTimer: NodeJS.Timeout | null = null;

export function startLibrarianScheduler() {
  stopLibrarianScheduler();
  const mins = getHindsightSettings().librarianIntervalMinutes;
  if (mins > 0) {
    scheduleTimer = setInterval(() => {
      void runLibrarianPass('scheduled');
    }, mins * 60_000);
    scheduleTimer.unref();
  }
}

export function stopLibrarianScheduler() {
  if (scheduleTimer) {
    clearInterval(scheduleTimer);
    scheduleTimer = null;
  }
}

onTurnsRetained(() => {
  void runLibrarianPass('event-driven');
});
