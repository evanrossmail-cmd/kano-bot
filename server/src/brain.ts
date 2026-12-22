import { config } from './config.js';
import { db, now } from './db.js';
import { listDocuments } from './documents.js';
import { recordChange, type Actor } from './history.js';
import { hub } from './lib/hub.js';
import { newId } from './lib/ids.js';
import { addLink, listDecisions, listLinks, listProjects } from './links.js';
import { addFact, listFacts } from './memory.js';
import { buildUnicodeFtsQuery } from './memory/sqlite-fallback.js';
import { listGoals } from './tasks.js';
import type {
  BrainEntity,
  BrainEntityKind,
  BrainGraph,
  BrainGraphEdge,
  BrainGraphNode,
  BrainNodeType,
  BrainRecallHit,
  BrainReflectResult,
  EntityType,
  Fact,
  FactScope,
} from './types.js';
import { hasVaultChangedOnDisk, listVaultNotes, listVaultNotesWithContent, markVaultIndexed, resolveVaultNotePath, vaultRoot } from './vault-notes.js';

/**
 * Unified Second Brain engine built into Kano Bot.
 *
 * Combines Kano's explicit fact ledger, typed entities (people, places, topics,
 * devices, preferences, standing mental models), projects, goals, decisions,
 * documents, and the local Markdown vault (~/.kanobot/vault) into one graph
 * with SQLite FTS5 BM25 + 1-hop graph-expanded recall and reflection.
 */

export const BRAIN_ENTITY_KINDS: readonly BrainEntityKind[] = ['person', 'place', 'topic', 'device', 'preference', 'model'] as const;
const CREDENTIAL_RE = /(?:(password|passcode|api[_ -]?key|secret key|cvv|card number)\s*(is|:|=)|\b(?:sk-[a-z0-9_-]{16,}|ghp_[a-z0-9]{20,}|xox[baprs]-[a-z0-9-]{16,}|kano_mcp_[a-f0-9]{16,})\b)/i;

const changed = () => hub.emit({ type: 'changed', what: 'brain' });

const parseJsonArr = (raw: unknown): string[] => {
  if (typeof raw !== 'string') return [];
  try { const a = JSON.parse(raw); return Array.isArray(a) ? a.map((x) => String(x).trim()).filter(Boolean) : []; } catch { return []; }
};

const toEntity = (r: any): BrainEntity => ({
  id: r.id,
  kind: r.kind as BrainEntityKind,
  name: r.name,
  summary: r.summary ?? '',
  tags: parseJsonArr(r.tags),
  aliases: parseJsonArr(r.aliases),
  vaultPath: r.vault_path ?? null,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

// ---------- entities ----------

export function listEntities(f: { kind?: BrainEntityKind; q?: string } = {}): BrainEntity[] {
  const where: string[] = [];
  const args: unknown[] = [];
  if (f.kind) { where.push('kind=?'); args.push(f.kind); }
  if (f.q?.trim()) {
    const q = `%${f.q.trim().replace(/[%_]/g, '')}%`;
    where.push('(name LIKE ? OR summary LIKE ? OR tags LIKE ? OR aliases LIKE ?)');
    args.push(q, q, q, q);
  }
  const sql = `SELECT * FROM brain_entities${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY updated_at DESC LIMIT 500`;
  return (db.prepare(sql).all(...args) as any[]).map(toEntity);
}

export function getEntity(id: string): BrainEntity | null {
  const r = db.prepare('SELECT * FROM brain_entities WHERE id=?').get(id) as any;
  return r ? toEntity(r) : null;
}

export function findEntityByName(name: string, kind?: BrainEntityKind): BrainEntity | null {
  const want = name.trim().toLowerCase();
  if (!want) return null;
  const list = listEntities(kind ? { kind } : {});
  return list.find((e) => e.name.toLowerCase() === want || e.aliases.some((a) => a.toLowerCase() === want)) ?? null;
}

export function upsertEntity(
  input: { id?: string; kind: BrainEntityKind; name: string; summary?: string; tags?: string[]; aliases?: string[]; vaultPath?: string | null },
  actor: Actor,
  runId?: string | null,
): BrainEntity {
  const name = input.name.replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!name) throw new Error('An entity needs a name.');
  if (!BRAIN_ENTITY_KINDS.includes(input.kind)) throw new Error(`Invalid entity kind: ${input.kind}`);
  const existing = (input.id ? getEntity(input.id) : null) ?? findEntityByName(name, input.kind);
  const summary = (input.summary !== undefined ? input.summary : existing?.summary ?? '').trim().slice(0, 1200);
  const tags = input.tags !== undefined
    ? [...new Set(input.tags.map((t) => t.replace(/^#/, '').trim().toLowerCase()).filter(Boolean))].slice(0, 20)
    : existing?.tags ?? [];
  const aliases = input.aliases !== undefined
    ? [...new Set(input.aliases.map((a) => a.trim()).filter((a) => a && a.toLowerCase() !== name.toLowerCase()))].slice(0, 20)
    : existing?.aliases ?? [];
  const vaultPath = input.vaultPath !== undefined ? (input.vaultPath?.trim() || null) : existing?.vaultPath ?? null;
  const ts = now();

  if (existing) {
    db.prepare('UPDATE brain_entities SET kind=?, name=?, summary=?, tags=?, aliases=?, vault_path=?, updated_at=? WHERE id=?')
      .run(input.kind, name, summary, JSON.stringify(tags), JSON.stringify(aliases), vaultPath, ts, existing.id);
    recordChange({
      actor, targetType: 'entity', targetId: existing.id, targetLabel: `${input.kind}: ${name}`,
      action: 'update', reason: 'Updated memory entity', runId, before: JSON.stringify(existing), after: JSON.stringify({ kind: input.kind, name, summary, tags, aliases, vaultPath }), restorable: false,
    });
    markIndexDirty();
    changed();
    return getEntity(existing.id)!;
  }

  const id = newId('ent');
  db.prepare('INSERT INTO brain_entities(id,kind,name,summary,tags,aliases,vault_path,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(id, input.kind, name, summary, JSON.stringify(tags), JSON.stringify(aliases), vaultPath, ts, ts);
  recordChange({
    actor, targetType: 'entity', targetId: id, targetLabel: `${input.kind}: ${name}`,
    action: 'create', reason: 'Added memory entity', runId, after: JSON.stringify({ kind: input.kind, name, summary, tags, aliases, vaultPath }), restorable: false,
  });
  markIndexDirty();
  changed();
  return getEntity(id)!;
}

export function deleteEntity(id: string, actor: Actor): boolean {
  const existing = getEntity(id);
  if (!existing) return false;
  db.prepare('DELETE FROM brain_entities WHERE id=?').run(id);
  db.prepare("DELETE FROM links WHERE (from_type='entity' AND from_id=?) OR (to_type='entity' AND to_id=?)").run(id, id);
  recordChange({
    actor, targetType: 'entity', targetId: id, targetLabel: `${existing.kind}: ${existing.name}`,
    action: 'delete', reason: 'Removed memory entity', before: JSON.stringify(existing), restorable: false,
  });
  markIndexDirty();
  changed();
  return true;
}

// ---------- retain (fact + metadata + optional entity links) ----------

export interface RetainInput {
  text: string;
  scope?: FactScope;
  agentId?: string | null;
  projectId?: string | null;
  category?: string;
  entities?: string[];
  importance?: number;
  basis?: Fact['basis'];
  source?: Fact['source'];
}

export function brainRetain(input: RetainInput, actor: Actor, runId?: string | null): Fact {
  if (CREDENTIAL_RE.test(input.text)) {
    throw new Error('That looks like a credential. Credentials belong in the Vault under Settings, not in shared memory.');
  }
  const known = new Set(db.prepare('SELECT id FROM facts WHERE deleted_at IS NULL').pluck().all());
  const fact = addFact({
    text: input.text,
    scope: input.scope ?? 'shared',
    agentId: input.agentId ?? null,
    projectId: input.projectId ?? null,
    basis: input.basis ?? 'stated',
    source: input.source ?? { kind: actor.kind === 'agent' ? 'agent-memory' : 'owner', agentId: actor.id ?? undefined, runId: runId ?? undefined },
  }, actor, runId);

  // Saving something already known adds to it: what was noted about it before is not reset to defaults.
  const before = known.has(fact.id) ? db.prepare('SELECT category, entities, importance FROM facts WHERE id=?').get(fact.id) as any : null;
  const given = (input.category ?? '').trim().toLowerCase().slice(0, 32);
  const category = (given && given !== 'fact' ? given : before?.category || given) || 'fact';
  const entityNames = [...new Set([...parseJsonArr(before?.entities), ...(input.entities ?? []).map((e) => e.trim()).filter(Boolean)])].slice(0, 12);
  const importance = Math.max(1, Math.min(3, Math.round(input.importance ?? before?.importance ?? (fact.basis === 'stated' ? 2 : 1)) || 1));
  db.prepare('UPDATE facts SET category=?, entities=?, importance=? WHERE id=?')
    .run(category, JSON.stringify(entityNames), importance, fact.id);

  for (const entName of entityNames) {
    const ent = findEntityByName(entName);
    if (ent) {
      addLink({
        from: { type: 'fact', id: fact.id, label: fact.text.slice(0, 60) },
        to: { type: 'entity', id: ent.id, label: ent.name },
        relation: 'about',
        reason: 'Tagged when saving memory',
        source: { kind: actor.kind === 'agent' ? 'agent' : 'owner', agentId: actor.id ?? undefined, runId: runId ?? undefined },
        status: 'confirmed',
      });
    }
  }
  markIndexDirty();
  changed();
  return fact;
}

// ---------- unified knowledge graph ----------

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function nodeKey(entityType: EntityType, rawId: string): string {
  return `${entityType}:${rawId}`;
}

function factRowToGraphNode(r: any): Omit<BrainGraphNode, 'degree'> {
  const cat = r.category || 'fact';
  const ents = parseJsonArr(r.entities);
  return {
    id: nodeKey('fact', r.id),
    type: 'fact',
    entityType: 'fact',
    rawId: r.id,
    label: r.text.length > 64 ? `${r.text.slice(0, 61)}…` : r.text,
    subtitle: `${r.scope === 'shared' ? 'Shared' : 'Private'} · ${r.basis === 'stated' ? 'Stated' : 'Inferred'}`,
    detail: r.text,
    tags: [cat, ...ents.map((e) => e.toLowerCase())].filter(Boolean),
    scope: r.scope,
    basis: r.basis,
    updatedAt: r.updated_at,
  };
}

export function getBrainGraph(opts: { visibleTo?: string; sharedOnly?: boolean; types?: BrainNodeType[]; q?: string } = {}): BrainGraph {
  const nodesMap = new Map<string, BrainGraphNode>();
  const addNode = (n: Omit<BrainGraphNode, 'degree'>) => {
    nodesMap.set(n.id, { ...n, degree: 0 });
  };

  // 1. Facts
  const factRows = (opts.sharedOnly
    ? db.prepare("SELECT * FROM facts WHERE deleted_at IS NULL AND scope='shared' ORDER BY updated_at DESC LIMIT 300").all()
    : opts.visibleTo
      ? db.prepare("SELECT * FROM facts WHERE deleted_at IS NULL AND (scope='shared' OR agent_id=?) ORDER BY updated_at DESC LIMIT 300").all(opts.visibleTo)
      : db.prepare('SELECT * FROM facts WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT 300').all()) as any[];
  const factMeta = new Map<string, { projectId: string | null; entities: string[]; importance: number; category: string }>();
  for (const r of factRows) {
    const id = nodeKey('fact', r.id);
    const cat = r.category || 'fact';
    const ents = parseJsonArr(r.entities);
    factMeta.set(id, { projectId: r.project_id ?? null, entities: ents, importance: r.importance ?? 1, category: cat });
    addNode(factRowToGraphNode(r));
  }

  // 2. Brain entities (people, places, topics, devices, preferences, models)
  const entities = listEntities();
  for (const e of entities) {
    addNode({
      id: nodeKey('entity', e.id),
      type: e.kind,
      entityType: 'entity',
      rawId: e.id,
      label: e.name,
      subtitle: e.kind.charAt(0).toUpperCase() + e.kind.slice(1) + (e.aliases.length ? ` · aka ${e.aliases.slice(0, 2).join(', ')}` : ''),
      detail: e.summary || `${e.kind} in your second brain`,
      tags: e.tags,
      path: e.vaultPath ?? undefined,
      updatedAt: e.updatedAt,
    });
  }

  // 3. Vault Markdown notes
  const vaultNotes = listVaultNotes();
  for (const n of vaultNotes) {
    addNode({
      id: nodeKey('vault', n.path),
      type: 'vault',
      entityType: 'vault',
      rawId: n.path,
      label: n.title,
      subtitle: n.folder ? `Vault / ${n.folder}` : 'Vault',
      detail: n.summary || n.path,
      tags: n.tags,
      path: n.path,
      updatedAt: n.updatedAt,
    });
  }

  // 4. Projects, Goals, Decisions, Documents
  const projects = listProjects();
  for (const p of projects) {
    addNode({
      id: nodeKey('project', p.id),
      type: 'project',
      entityType: 'project',
      rawId: p.id,
      label: p.name,
      subtitle: p.repoPath ? `Project · ${p.repoPath}` : 'Project',
      detail: p.description || p.name,
      tags: [],
      updatedAt: p.createdAt,
    });
  }

  const goals = listGoals();
  for (const g of goals) {
    const doneCount = g.nextSteps.filter((s) => s.done).length;
    addNode({
      id: nodeKey('goal', g.id),
      type: 'goal',
      entityType: 'goal',
      rawId: g.id,
      label: g.title,
      subtitle: `Goal · ${g.status}${g.nextSteps.length ? ` · ${doneCount}/${g.nextSteps.length} steps` : ''}`,
      detail: g.detail || g.title,
      tags: [g.kind, g.status],
      updatedAt: g.updatedAt,
    });
  }

  const decisions = listDecisions();
  for (const d of decisions) {
    addNode({
      id: nodeKey('decision', d.id),
      type: 'decision',
      entityType: 'decision',
      rawId: d.id,
      label: d.title,
      subtitle: 'Decision',
      detail: d.detail || d.title,
      tags: [],
      updatedAt: d.decidedAt,
    });
  }

  const docs = listDocuments().slice(0, 120);
  for (const d of docs) {
    addNode({
      id: nodeKey('document', d.id),
      type: 'document',
      entityType: 'document',
      rawId: d.id,
      label: d.title,
      subtitle: `Document · v${d.version}`,
      detail: `${d.title} (${d.kind}, ${d.size} bytes)`,
      tags: [d.kind],
      updatedAt: d.updatedAt,
    });
  }

  // ---------- edges ----------
  const edges: BrainGraphEdge[] = [];
  const seenEdge = new Set<string>();
  const connectedPairs = new Set<string>();
  const addEdge = (e: BrainGraphEdge) => {
    if (e.from === e.to) return;
    if (!nodesMap.has(e.from) || !nodesMap.has(e.to)) return;
    const pair = e.from < e.to ? `${e.from}|${e.to}` : `${e.to}|${e.from}`;
    if (e.kind === 'mention' && connectedPairs.has(pair)) return;
    const key = `${e.from}|${e.to}|${e.relation.toLowerCase()}`;
    if (seenEdge.has(key)) return;
    seenEdge.add(key);
    connectedPairs.add(pair);
    edges.push(e);
  };

  // A. Explicit links from the `links` table
  for (const l of listLinks()) {
    addEdge({
      id: `lnk:${l.id}`,
      from: nodeKey(l.from.type, l.from.id),
      to: nodeKey(l.to.type, l.to.id),
      relation: l.relation,
      kind: 'explicit',
      status: l.status,
      reason: l.reason,
      linkId: l.id,
    });
  }

  // B. Structural edges (fact -> project, decision -> project, entity -> vault note)
  const entityByName = new Map<string, BrainEntity>();
  for (const e of entities) {
    entityByName.set(e.name.toLowerCase(), e);
    for (const a of e.aliases) {
      const k = a.toLowerCase();
      if (!entityByName.has(k)) entityByName.set(k, e);
    }
  }
  for (const [fid, meta] of factMeta.entries()) {
    if (meta.projectId) {
      addEdge({ id: `st:${fid}:prj:${meta.projectId}`, from: fid, to: nodeKey('project', meta.projectId), relation: 'part of', kind: 'structural', status: 'confirmed' });
    }
    for (const entName of meta.entities) {
      const ent = entityByName.get(entName.trim().toLowerCase());
      if (ent) addEdge({ id: `st:${fid}:ent:${ent.id}`, from: fid, to: nodeKey('entity', ent.id), relation: 'about', kind: 'structural', status: 'confirmed' });
    }
  }
  for (const d of decisions) {
    if (d.projectId) {
      addEdge({ id: `st:dec:${d.id}:prj:${d.projectId}`, from: nodeKey('decision', d.id), to: nodeKey('project', d.projectId), relation: 'decided for', kind: 'structural', status: 'confirmed' });
    }
  }
  const vaultPathLookup = new Map<string, string>();
  for (const vn of vaultNotes) {
    vaultPathLookup.set(vn.path.toLowerCase().replace(/\.md$/, ''), vn.path);
    const base = vn.path.split('/').pop()!.toLowerCase().replace(/\.md$/, '');
    if (!vaultPathLookup.has(base)) vaultPathLookup.set(base, vn.path);
    vaultPathLookup.set(vn.title.trim().toLowerCase(), vn.path);
  }
  for (const e of entities) {
    if (e.vaultPath) {
      const resolved = vaultPathLookup.get(e.vaultPath.trim().toLowerCase().replace(/\.md$/, '')) ?? null;
      if (resolved) addEdge({ id: `st:ent:${e.id}:v:${resolved}`, from: nodeKey('entity', e.id), to: nodeKey('vault', resolved), relation: 'manual', kind: 'structural', status: 'confirmed' });
    }
  }

  // C. Obsidian [[WikiLinks]] from vault notes -> vault notes, entities, projects, or goals
  const lookupByLabel = new Map<string, string>();
  for (const n of nodesMap.values()) {
    if (n.type === 'fact') continue;
    lookupByLabel.set(n.label.toLowerCase(), n.id);
    if (n.path) {
      lookupByLabel.set(n.path.toLowerCase().replace(/\.md$/, ''), n.id);
      const base = n.path.split('/').pop()!.toLowerCase().replace(/\.md$/, '');
      if (!lookupByLabel.has(base)) lookupByLabel.set(base, n.id);
    }
  }
  for (const e of entities) {
    for (const a of e.aliases) lookupByLabel.set(a.toLowerCase(), nodeKey('entity', e.id));
  }
  for (const vn of vaultNotes) {
    const srcId = nodeKey('vault', vn.path);
    for (const wl of vn.wikilinks) {
      const target = lookupByLabel.get(wl.trim().toLowerCase().replace(/\.md$/, ''));
      if (target) {
        addEdge({ id: `wl:${srcId}:${target}`, from: srcId, to: target, relation: 'links to', kind: 'wikilink', status: 'confirmed', reason: `[[${wl}]] in ${vn.path}` });
      }
    }
  }

  // D. Entity & project mention links from facts and decisions (whole-word match, >= 3 chars)
  const mentionTargets: { id: string; terms: string[] }[] = [
    ...entities.map((e) => ({ id: nodeKey('entity', e.id), terms: [e.name, ...e.aliases].filter((t) => t.length >= 3) })),
    ...projects.map((p) => ({ id: nodeKey('project', p.id), terms: [p.name].filter((t) => t.length >= 3) })),
  ].filter((t) => t.terms.length > 0);
  const targetMatchers = mentionTargets.map((t) => ({
    id: t.id,
    // Whole words in any alphabet: \b only knows a to z, so it misses "Zoë" and "C++".
    re: new RegExp(`(?<![\\p{L}\\p{N}_])(?:${t.terms.map(escapeRegex).join('|')})(?![\\p{L}\\p{N}_])`, 'iu'),
  }));
  for (const n of nodesMap.values()) {
    if (n.type !== 'fact' && n.type !== 'decision' && n.type !== 'goal') continue;
    const text = `${n.label} ${n.detail}`;
    for (const m of targetMatchers) {
      if (m.id !== n.id && m.re.test(text)) {
        addEdge({ id: `mn:${n.id}:${m.id}`, from: n.id, to: m.id, relation: 'mentions', kind: 'mention', status: 'confirmed' });
      }
    }
  }

  // Compute node degrees before optional UI filtering
  for (const e of edges) {
    const a = nodesMap.get(e.from), b = nodesMap.get(e.to);
    if (a) a.degree++;
    if (b) b.degree++;
  }

  let nodes = [...nodesMap.values()];
  if (opts.types?.length) {
    const allow = new Set(opts.types);
    nodes = nodes.filter((n) => allow.has(n.type));
  }
  if (opts.q?.trim()) {
    const q = opts.q.trim().toLowerCase();
    const directIds = new Set(nodes.filter((n) => `${n.label} ${n.detail} ${n.tags.join(' ')} ${n.path ?? ''}`.toLowerCase().includes(q)).map((n) => n.id));
    // Include 1-hop neighbors of query hits so the filtered map stays connected!
    const expanded = new Set(directIds);
    for (const e of edges) {
      if (directIds.has(e.from)) expanded.add(e.to);
      if (directIds.has(e.to)) expanded.add(e.from);
    }
    nodes = nodes.filter((n) => expanded.has(n.id));
  }
  const kept = new Set(nodes.map((n) => n.id));
  const keptEdges = edges.filter((e) => kept.has(e.from) && kept.has(e.to));

  return {
    nodes,
    edges: keptEdges,
    vaultPath: vaultRoot(),
    mcpUrl: `${config.publicUrl}/mcp`,
    stats: {
      nodes: nodes.length,
      edges: keptEdges.length,
      facts: factRows.length,
      entities: entities.length,
      vaultNotes: vaultNotes.length,
      projects: projects.length,
      goals: goals.length,
      decisions: decisions.length,
      documents: docs.length,
    },
  };
}

// ---------- FTS5 index & multi-signal recall ----------

let indexDirty = true;

export function markIndexDirty(): void {
  indexDirty = true;
}

hub.subscribe((ev) => {
  if (ev.type === 'changed' && (ev.what === 'memory' || ev.what === 'links' || ev.what === 'goals' || ev.what === 'documents' || ev.what === 'brain')) {
    indexDirty = true;
  }
});

export function rebuildBrainIndex(): { indexed: number } {
  const rows: { title: string; body: string; tags: string; nodeId: string; nodeType: BrainNodeType }[] = [];

  for (const f of listFacts()) {
    rows.push({ title: f.text.slice(0, 120), body: f.text, tags: `${f.scope} ${f.basis}`, nodeId: nodeKey('fact', f.id), nodeType: 'fact' });
  }
  for (const e of listEntities()) {
    rows.push({ title: `${e.name} ${e.aliases.join(' ')}`.trim(), body: `${e.kind}: ${e.name}. ${e.summary}`, tags: e.tags.join(' '), nodeId: nodeKey('entity', e.id), nodeType: e.kind });
  }
  for (const note of listVaultNotesWithContent()) {
    rows.push({
      title: `${note.title} ${note.aliases.join(' ')} ${note.path}`.trim(),
      body: (note.content || note.summary).slice(0, 32_000),
      tags: `${note.folder} ${note.tags.join(' ')} ${note.wikilinks.join(' ')}`,
      nodeId: nodeKey('vault', note.path),
      nodeType: 'vault',
    });
  }
  for (const p of listProjects()) {
    rows.push({ title: p.name, body: `${p.description} ${p.repoPath ?? ''}`.trim(), tags: 'project', nodeId: nodeKey('project', p.id), nodeType: 'project' });
  }
  for (const g of listGoals()) {
    const steps = g.nextSteps.map((s) => s.text).join(' ');
    rows.push({ title: g.title, body: `${g.detail} ${steps}`.trim(), tags: `goal ${g.kind} ${g.status}`, nodeId: nodeKey('goal', g.id), nodeType: 'goal' });
  }
  for (const d of listDecisions()) {
    rows.push({ title: d.title, body: d.detail, tags: 'decision', nodeId: nodeKey('decision', d.id), nodeType: 'decision' });
  }
  for (const doc of listDocuments().slice(0, 120)) {
    rows.push({ title: doc.title, body: `${doc.title} ${doc.kind}`, tags: doc.kind, nodeId: nodeKey('document', doc.id), nodeType: 'document' });
  }

  const tx = db.transaction(() => {
    db.prepare('DELETE FROM brain_fts').run();
    const ins = db.prepare('INSERT INTO brain_fts(title, body, tags, node_id, node_type) VALUES (?,?,?,?,?)');
    for (const r of rows) ins.run(r.title, r.body, r.tags, r.nodeId, r.nodeType);
  });
  tx();
  markVaultIndexed();
  indexDirty = false;
  return { indexed: rows.length };
}

function ensureIndexFresh() {
  if (indexDirty || hasVaultChangedOnDisk()) rebuildBrainIndex();
}

function hydrateMissingFactNodes(
  missingFactIds: string[],
  opts: { visibleTo?: string; sharedOnly?: boolean },
): BrainGraphNode[] {
  if (!missingFactIds.length) return [];
  let sql = 'SELECT * FROM facts WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))';
  const args: unknown[] = [JSON.stringify(missingFactIds)];
  if (opts.sharedOnly) {
    sql += " AND scope='shared'";
  } else if (opts.visibleTo) {
    sql += " AND (scope='shared' OR agent_id=?)";
    args.push(opts.visibleTo);
  }
  const rows = db.prepare(sql).all(...args) as any[];
  return rows.map((r) => ({ ...factRowToGraphNode(r), degree: 0 }));
}

function recallWithGraph(
  query: string,
  graph: BrainGraph,
  opts: { visibleTo?: string; sharedOnly?: boolean; limit?: number; types?: BrainNodeType[]; includeGraph?: boolean } = {},
): { hits: BrainRecallHit[]; nodeById: Map<string, BrainGraphNode> } {
  ensureIndexFresh();
  const limit = Math.max(1, Math.min(50, opts.limit ?? 15));
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  const allowTypes = opts.types?.length ? new Set(opts.types) : null;

  const q = query.trim();
  if (!q) {
    return {
      nodeById,
      hits: graph.nodes
        .filter((n) => !allowTypes || allowTypes.has(n.type))
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, limit)
        .map((n) => ({
          nodeId: n.id,
          type: n.type,
          rawId: n.rawId,
          label: n.label,
          snippet: n.detail.slice(0, 260),
          score: 1,
          via: 'direct',
          path: n.path,
          tags: n.tags,
          updatedAt: n.updatedAt,
        })),
    };
  }

  const directScores = new Map<string, { score: number; snippet: string }>();

  // 1. SQLite FTS5 BM25 search (hydrating older facts beyond the 300-node graph cap)
  const ftsQuery = buildUnicodeFtsQuery(q, { prefix: true });
  if (ftsQuery) {
    try {
      const ftsRows = db
        .prepare("SELECT node_id, bm25(brain_fts, 4.0, 1.0, 2.0) AS rank, snippet(brain_fts, 1, '', '', '…', 24) AS snip FROM brain_fts WHERE brain_fts MATCH ? ORDER BY rank LIMIT 40")
        .all(ftsQuery) as { node_id: string; rank: number; snip: string }[];
      const missingFactIds: string[] = [];
      for (const r of ftsRows) {
        if (!nodeById.has(r.node_id) && r.node_id.startsWith('fact:')) {
          missingFactIds.push(r.node_id.slice('fact:'.length));
        }
      }
      if (missingFactIds.length) {
        for (const hydrated of hydrateMissingFactNodes(missingFactIds, opts)) {
          nodeById.set(hydrated.id, hydrated);
        }
      }
      for (const r of ftsRows) {
        const node = nodeById.get(r.node_id);
        if (!node) continue;
        // SQLite bm25 returns negative values (more negative = better match)
        const bm25Boost = Math.max(0.5, 10 / (1 + Math.exp(r.rank * 0.35)));
        directScores.set(r.node_id, { score: bm25Boost, snippet: (r.snip || node.detail).replace(/\s+/g, ' ').trim().slice(0, 260) });
      }
    } catch { /* fall through to token scorer */ }
  }

  // 2. Exact / substring / tag / recency signal boost across visible graph & hydrated nodes
  const qLower = q.toLowerCase();
  const terms = qLower.split(/\s+/).filter((t) => t.length >= 2).slice(0, 8);
  const nowMs = Date.now();
  for (const n of nodeById.values()) {
    const hay = `${n.label} ${n.detail} ${n.tags.join(' ')} ${n.path ?? ''}`.toLowerCase();
    let bonus = 0;
    if (n.label.toLowerCase() === qLower) bonus += 8;
    else if (n.label.toLowerCase().includes(qLower)) bonus += 4;
    if (hay.includes(qLower)) bonus += 2.5;
    for (const t of terms) {
      if (n.label.toLowerCase().includes(t)) bonus += 1.5;
      if (n.tags.some((tag) => tag.includes(t))) bonus += 1.2;
      if (hay.includes(t)) bonus += 0.5;
    }
    const prev = directScores.get(n.id);
    if (!prev && bonus <= 0) continue;
    const ageDays = Math.max(0, (nowMs - n.updatedAt) / 86_400_000);
    const recency = 1 + 0.25 / (1 + ageDays / 30);
    const statedBoost = n.basis === 'stated' ? 1.15 : 1.0;
    const total = ((prev?.score ?? 0) + bonus) * recency * statedBoost;
    directScores.set(n.id, { score: total, snippet: prev?.snippet || n.detail.slice(0, 260) });
  }

  const hits = new Map<string, BrainRecallHit>();
  const sortedDirect = [...directScores.entries()].sort((a, b) => b[1].score - a[1].score);
  for (const [id, info] of sortedDirect) {
    const n = nodeById.get(id);
    if (!n) continue;
    if (allowTypes && !allowTypes.has(n.type)) continue;
    hits.set(id, {
      nodeId: n.id,
      type: n.type,
      rawId: n.rawId,
      label: n.label,
      snippet: info.snippet,
      score: Math.round(info.score * 100) / 100,
      via: 'direct',
      path: n.path,
      tags: n.tags,
      updatedAt: n.updatedAt,
    });
  }

  // 3. 1-Hop Graph Expansion from top direct seeds (Hindsight-style associative recall)
  if (opts.includeGraph !== false) {
    const seeds = sortedDirect.slice(0, 6);
    for (const [seedId, seedInfo] of seeds) {
      const seedNode = nodeById.get(seedId);
      if (!seedNode) continue;
      for (const e of graph.edges) {
        const neighborId = e.from === seedId ? e.to : e.to === seedId ? e.from : null;
        if (!neighborId || hits.has(neighborId)) continue;
        const neighbor = nodeById.get(neighborId);
        if (!neighbor) continue;
        if (allowTypes && !allowTypes.has(neighbor.type)) continue;
        const weight = e.kind === 'explicit' ? 0.65 : e.kind === 'wikilink' ? 0.6 : e.kind === 'structural' ? 0.55 : 0.4;
        const score = Math.round(seedInfo.score * weight * 100) / 100;
        hits.set(neighborId, {
          nodeId: neighbor.id,
          type: neighbor.type,
          rawId: neighbor.rawId,
          label: neighbor.label,
          snippet: neighbor.detail.slice(0, 260),
          score,
          via: 'graph',
          viaReason: `${e.relation} ${seedNode.label}`,
          path: neighbor.path,
          tags: neighbor.tags,
          updatedAt: neighbor.updatedAt,
        });
      }
    }
  }

  return { hits: [...hits.values()].sort((a, b) => b.score - a.score).slice(0, limit), nodeById };
}

export function brainRecall(
  query: string,
  opts: { visibleTo?: string; sharedOnly?: boolean; limit?: number; types?: BrainNodeType[]; includeGraph?: boolean } = {},
): BrainRecallHit[] {
  const graph = getBrainGraph({ visibleTo: opts.visibleTo, sharedOnly: opts.sharedOnly });
  return recallWithGraph(query, graph, opts).hits;
}

// ---------- reflect (structured topic brief) ----------

export function brainReflect(topic: string, opts: { visibleTo?: string; sharedOnly?: boolean } = {}): BrainReflectResult {
  const cleanTopic = topic.trim();
  const graph = getBrainGraph({ visibleTo: opts.visibleTo, sharedOnly: opts.sharedOnly });
  const { hits, nodeById } = recallWithGraph(cleanTopic, graph, { visibleTo: opts.visibleTo, sharedOnly: opts.sharedOnly, limit: 28, includeGraph: true });
  const hitIds = new Set(hits.map((h) => h.nodeId));

  const statedFacts: BrainReflectResult['statedFacts'] = [];
  const inferredFacts: BrainReflectResult['inferredFacts'] = [];
  const entityIds = new Set<string>();
  const decisions: BrainReflectResult['decisions'] = [];
  const goals: BrainReflectResult['goals'] = [];
  const vaultNotes: BrainReflectResult['vaultNotes'] = [];

  for (const h of hits) {
    const n = nodeById.get(h.nodeId);
    if (!n) continue;
    if (n.type === 'fact') {
      const entry = { id: n.rawId, text: n.detail, updatedAt: n.updatedAt };
      if (n.basis === 'stated') statedFacts.push(entry);
      else inferredFacts.push(entry);
    } else if (n.entityType === 'entity') {
      entityIds.add(n.rawId);
    } else if (n.type === 'decision') {
      decisions.push({ id: n.rawId, title: n.label, detail: n.detail, decidedAt: n.updatedAt });
    } else if (n.type === 'goal') {
      goals.push({ id: n.rawId, title: n.label, detail: n.detail, status: n.tags[1] ?? 'active' });
    } else if (n.type === 'vault' && n.path) {
      vaultNotes.push({ path: n.path, title: n.label, excerpt: h.snippet || n.detail, tags: n.tags });
    }
  }

  const entities = [...entityIds].map((id) => getEntity(id)).filter((e): e is BrainEntity => !!e);
  const connections = graph.edges
    .filter((e) => hitIds.has(e.from) || hitIds.has(e.to))
    .slice(0, 30)
    .map((e) => ({
      from: nodeById.get(e.from)?.label ?? e.from,
      relation: e.relation,
      to: nodeById.get(e.to)?.label ?? e.to,
      kind: e.kind,
    }));

  const parts: string[] = [];
  if (statedFacts.length) parts.push(`${statedFacts.length} stated fact${statedFacts.length === 1 ? '' : 's'}`);
  if (inferredFacts.length) parts.push(`${inferredFacts.length} inferred fact${inferredFacts.length === 1 ? '' : 's'}`);
  if (entities.length) parts.push(`${entities.length} entit${entities.length === 1 ? 'y' : 'ies'}`);
  if (vaultNotes.length) parts.push(`${vaultNotes.length} vault manual${vaultNotes.length === 1 ? '' : 's'}`);
  if (decisions.length) parts.push(`${decisions.length} decision${decisions.length === 1 ? '' : 's'}`);
  if (goals.length) parts.push(`${goals.length} goal${goals.length === 1 ? '' : 's'}`);

  const summary = parts.length
    ? `Found ${parts.join(', ')} related to "${cleanTopic || 'everything'}".`
    : `Nothing recorded yet for "${cleanTopic}".`;

  return { topic: cleanTopic, summary, statedFacts, inferredFacts, entities, decisions, goals, vaultNotes, connections };
}
