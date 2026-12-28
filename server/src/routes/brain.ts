import fs from 'node:fs';
import { Readable } from 'node:stream';
import { Hono } from 'hono';
import { listAgentsCore } from '../agents.js';
import { requireOwner } from '../auth.js';
import {
  BRAIN_ENTITY_KINDS,
  brainRecall,
  brainReflect,
  brainRetain,
  deleteEntity,
  getBrainGraph,
  getEntity,
  listEntities,
  markIndexDirty,
  rebuildBrainIndex,
  upsertEntity,
} from '../brain.js';
import { config } from '../config.js';
import { db, now } from '../db.js';
import {
  getHindsightSettings,
  HINDSIGHT_LLM_KEY_ACCOUNT,
  HINDSIGHT_REMOTE_TOKEN_ACCOUNT,
  hindsightService,
  updateHindsightSettings,
} from '../hindsight/service.js';
import { OWNER } from '../history.js';
import { hub } from '../lib/hub.js';
import { newId } from '../lib/ids.js';
import { keychain } from '../lib/keychain.js';
import { approveProposal, getLibrarianStatus, listProposals, rejectProposal, runLibrarianPass, startLibrarianScheduler } from '../librarian/index.js';
import { createMcpToken, listMcpTokens, revokeMcpToken } from '../mcp.js';
import { renderAllFiles } from '../memory.js';
import { hindsightProvider } from '../memory/hindsight-provider.js';
import { migrateLegacyMemory } from '../memory/migrate.js';
import {
  flagAttribution,
  flushMemoryQueue,
  forgetMemory,
  getMemoryRecord,
  getOverviewSummary,
  listChatAttributions,
  listMemoryActivity,
  listMemoryRecords,
  recallMemories,
  reflectMemories,
  retainMemory,
  updateMemory,
} from '../memory/orchestrator.js';
import {
  agentProjectRole,
  bankIdForScope,
  getChatMemoryMeta,
  getMemoryPolicy,
  listMemoryPolicies,
  listProjectAccess,
  setChatPrivacy,
  setChatProject,
  setProjectAgentAccess,
  upsertMemoryPolicy,
} from '../memory/policies.js';
import type { EpistemicType, MemoryScope, MemoryStatus } from '../memory/types.js';
import type { BrainEntityKind, BrainNodeType } from '../types.js';
import {
  deleteVaultNote,
  exportVaultBundle,
  importVaultNotes,
  isExternalVault,
  listVaultAttachments,
  listVaultFolders,
  listVaultNotes,
  listVaultVersions,
  readVaultNote,
  relatedVaultNotes,
  resolveVaultAttachmentPath,
  resolveVaultNotePath,
  restartVaultWatcher,
  restoreVaultVersion,
  saveVaultAttachment,
  searchVaultNotes,
  syncVaultIndex,
  vaultRoot,
  writeVaultNote,
} from '../vault-notes.js';
import { bad, body, notFound, str } from './util.js';
import { plural } from '../activity.js';

export const brainApi = new Hono();
brainApi.use('*', requireOwner);

// ---------- Overview & Health ----------

brainApi.get('/brain/overview', (c) => {
  const summary = getOverviewSummary();
  let recentDocs = summary.recentDocs;
  let docCount = summary.counts.documents;
  if (docCount === 0) {
    const diskNotes = listVaultNotes();
    if (diskNotes.length > 0) {
      docCount = diskNotes.length;
      recentDocs = diskNotes.slice(0, 8).map((n) => ({
        path: n.path,
        title: n.title,
        folder: n.folder,
        note_type: n.noteType ?? n.kind ?? 'note',
        updated_at: n.updatedAt,
        excerpt: n.summary,
      }));
    }
  }
  return c.json({
    ...summary,
    counts: { ...summary.counts, documents: docCount },
    recentDocs,
    librarian: getLibrarianStatus(),
    vault: {
      path: vaultRoot(),
      external: isExternalVault(),
      folders: listVaultFolders(),
    },
  });
});

// ---------- Hindsight-Backed Memories (v2) ----------

brainApi.get('/brain/memories', (c) => {
  const scope = c.req.query('scope') as MemoryScope | undefined;
  const agentId = c.req.query('agentId') || undefined;
  const projectId = c.req.query('projectId') || undefined;
  const epistemicType = c.req.query('epistemic') as EpistemicType | undefined;
  const status = c.req.query('status') as MemoryStatus | undefined;
  const pinnedRaw = c.req.query('pinned');
  const pinnedCore = pinnedRaw === '1' || pinnedRaw === 'true' ? true : pinnedRaw === '0' ? false : undefined;
  const q = c.req.query('q') || undefined;
  const limit = Math.max(1, Math.min(500, Number(c.req.query('limit') ?? 150) || 150));
  return c.json({
    memories: listMemoryRecords({ scope, agentId, projectId, epistemicType, status, pinnedCore, q, limit }),
    health: hindsightService.status(),
  });
});

brainApi.get('/brain/memories/search', async (c) => {
  const q = c.req.query('q') ?? '';
  const scope = c.req.query('scope') as MemoryScope | undefined;
  const agentId = c.req.query('agentId') || undefined;
  const projectId = c.req.query('projectId') || undefined;
  const limit = Math.max(1, Math.min(40, Number(c.req.query('limit') ?? 16) || 16));
  const res = await recallMemories({
    query: q,
    actor: { kind: 'owner' },
    agentId,
    projectId,
    scopes: scope ? [scope] : undefined,
    limit,
  });
  return c.json({ query: q, ...res, results: res.items });
});

brainApi.post('/brain/memories/reflect', async (c) => {
  const b = await body(c);
  const query = str(b.query ?? b.topic, 500);
  if (!query) return bad(c, 'Provide a topic or question to reflect on.');
  const res = await reflectMemories({
    query,
    actor: { kind: 'owner' },
    agentId: typeof b.agentId === 'string' ? b.agentId : undefined,
    projectId: typeof b.projectId === 'string' ? b.projectId : undefined,
    context: typeof b.context === 'string' ? b.context : undefined,
  });
  return c.json({ ...res, answer: res.text });
});

brainApi.post('/brain/memories', async (c) => {
  const b = await body(c);
  const content = str(b.content ?? b.text, 4000);
  if (!content) return bad(c, 'Memory content is required.');
  const scope = (['global', 'agent', 'project', 'conversation', 'core'].includes(String(b.scope)) ? b.scope : 'global') as MemoryScope;
  const epistemic = (['user_explicit', 'verified_external', 'agent_observed', 'inferred', 'unconfirmed'].includes(String(b.epistemicType))
    ? b.epistemicType
    : 'user_explicit') as EpistemicType;
  try {
    const rec = await retainMemory({
      content,
      scope,
      agentId: typeof b.agentId === 'string' ? b.agentId : null,
      projectId: typeof b.projectId === 'string' ? b.projectId : null,
      category: typeof b.category === 'string' ? b.category : 'fact',
      epistemicType: epistemic,
      importance: typeof b.importance === 'number' ? b.importance : 2,
      pinnedCore: Boolean(b.pinnedCore),
      tags: Array.isArray(b.tags) ? b.tags.map(String) : typeof b.tags === 'string' ? b.tags.split(',') : [],
      entities: Array.isArray(b.entities) ? b.entities.map(String) : [],
      source: { kind: 'owner' },
    }, { kind: 'owner' });
    return c.json(rec, 201);
  } catch (e: any) {
    return bad(c, e.message);
  }
});

brainApi.patch('/brain/memories/:id', async (c) => {
  const id = c.req.param('id');
  if (!getMemoryRecord(id)) return notFound(c);
  const b = await body(c);
  try {
    const updated = await updateMemory(id, {
      content: b.content !== undefined ? str(b.content, 4000) : undefined,
      scope: ['global', 'agent', 'project', 'conversation', 'core'].includes(String(b.scope)) ? (b.scope as MemoryScope) : undefined,
      agentId: b.agentId !== undefined ? (typeof b.agentId === 'string' ? b.agentId : null) : undefined,
      projectId: b.projectId !== undefined ? (typeof b.projectId === 'string' ? b.projectId : null) : undefined,
      epistemicType: ['user_explicit', 'verified_external', 'agent_observed', 'inferred', 'unconfirmed'].includes(String(b.epistemicType))
        ? (b.epistemicType as EpistemicType)
        : undefined,
      importance: typeof b.importance === 'number' ? b.importance : undefined,
      pinnedCore: typeof b.pinnedCore === 'boolean' ? b.pinnedCore : undefined,
      tags: Array.isArray(b.tags) ? b.tags.map(String) : undefined,
      status: ['active', 'superseded', 'conflicted', 'stale'].includes(String(b.status)) ? (b.status as MemoryStatus) : undefined,
      supersedeOld: Boolean(b.supersedeOld),
    }, { kind: 'owner' });
    return updated ? c.json(updated) : notFound(c);
  } catch (e: any) {
    return bad(c, e.message);
  }
});

brainApi.delete('/brain/memories/:id', async (c) => {
  try {
    const res = await forgetMemory(c.req.param('id'), { kind: 'owner' });
    return res.deleted ? c.json({ ok: true, disclosure: res.disclosure }) : notFound(c);
  } catch (e: any) {
    return bad(c, e.message);
  }
});

// ---------- Projects Hub ----------

brainApi.get('/brain/projects', (c) => {
  const projects = db.prepare('SELECT * FROM projects ORDER BY COALESCE(updated_at, created_at) DESC').all() as any[];
  const agents = listAgentsCore();
  const countMap = (sql: string) => new Map(
    (db.prepare(sql).all() as { project_id: string; n: number }[]).map((r) => [r.project_id, Number(r.n)]),
  );
  const memCounts = countMap("SELECT project_id, COUNT(*) AS n FROM memory_records WHERE project_id IS NOT NULL AND deleted_at IS NULL AND status != 'deleted' GROUP BY project_id");
  const docCounts = countMap('SELECT project_id, COUNT(*) AS n FROM vault_index WHERE project_id IS NOT NULL GROUP BY project_id');
  const decCounts = countMap('SELECT project_id, COUNT(*) AS n FROM decisions WHERE project_id IS NOT NULL GROUP BY project_id');
  const chatCounts = countMap('SELECT project_id, COUNT(*) AS n FROM chats WHERE project_id IS NOT NULL AND archived=0 GROUP BY project_id');
  const accessByKey = new Map<string, string>();
  for (const row of listProjectAccess()) accessByKey.set(`${row.agentId}:${row.projectId}`, row.role);

  const out = projects.map((p) => {
    const assignedAgents = agents
      .map((a) => ({ agentId: a.id, name: a.name, role: accessByKey.get(`${a.id}:${p.id}`) ?? 'none' }))
      .filter((a) => a.role !== 'none');
    return {
      id: p.id,
      name: p.name,
      slug: p.slug ?? p.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      summary: p.summary ?? '',
      status: p.status ?? 'active',
      vaultFolder: p.vault_folder ?? `Projects/${p.slug || p.name}`,
      createdAt: Number(p.created_at),
      updatedAt: Number(p.updated_at ?? p.created_at),
      counts: {
        memories: memCounts.get(p.id) ?? 0,
        documents: docCounts.get(p.id) ?? 0,
        decisions: decCounts.get(p.id) ?? 0,
        chats: chatCounts.get(p.id) ?? 0,
      },
      assignedAgents,
    };
  });
  return c.json({ projects: out });
});

brainApi.post('/brain/projects', async (c) => {
  const b = await body(c);
  const name = str(b.name, 120).replace(/\s+/g, ' ').trim();
  if (!name) return bad(c, 'Give the project a name.');
  const id = newId('proj');
  const wanted = (str(b.slug, 64) || name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || id;
  // Two projects of the same name must not share a folder: the second would overwrite the first one's overview.
  const taken = db.prepare('SELECT 1 FROM projects WHERE lower(slug)=? OR vault_folder=?');
  let slug = wanted;
  for (let n = 2; taken.get(slug, `Projects/${slug}`); n++) slug = `${wanted}-${n}`;
  const ts = now();
  const vaultFolder = `Projects/${slug}`;
  const summary = str(b.summary, 1200);
  db.prepare('INSERT INTO projects(id, name, status, slug, summary, vault_folder, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, name, 'active', slug, summary, vaultFolder, ts, ts);

  // Create starter Obsidian project brief in Projects/<slug>/Overview.md
  try {
    if (!readVaultNote(`${vaultFolder}/Overview.md`)) writeVaultNote(
      `${vaultFolder}/Overview.md`,
      `---\ntitle: ${JSON.stringify(name)}\ntype: project\nproject_id: ${id}\nscope: project\ntags: [project, ${slug}]\nepistemic: user_explicit\n---\n\n# ${name}\n\n${summary || 'Project requirements, decisions, and accumulated knowledge.'}\n\n## Decisions\n\n## Milestones\n`,
      OWNER,
      { reason: `Initialized project ${name}` },
    );
  } catch { /* non-fatal */ }

  if (Array.isArray(b.agentIds) && b.agentIds.length) {
    for (const a of listAgentsCore()) {
      setProjectAgentAccess(id, a.id, b.agentIds.includes(a.id) ? 'write' : 'none');
    }
  }
  hub.emit({ type: 'changed', what: 'brain' });
  return c.json({ id, name, slug, summary, vaultFolder, createdAt: ts }, 201);
});

brainApi.get('/brain/projects/:id', (c) => {
  const id = c.req.param('id');
  const p = db.prepare('SELECT * FROM projects WHERE id=?').get(id) as any;
  if (!p) return notFound(c);
  const memories = listMemoryRecords({ projectId: id, limit: 100 });
  const documents = listVaultNotes({ projectId: id });
  const decisions = db.prepare('SELECT * FROM decisions WHERE project_id=? ORDER BY decided_at DESC LIMIT 50').all(id) as any[];
  const tasks = db.prepare(`
    SELECT t.id, t.title, t.state AS status, t.agent_id, t.updated_at
    FROM tasks t
    INNER JOIN chats c ON c.id = t.chat_id
    WHERE c.project_id=?
    ORDER BY t.updated_at DESC LIMIT 50
  `).all(id) as any[];
  const chats = db.prepare('SELECT id, title, agent_id, is_private, updated_at FROM chats WHERE project_id=? AND archived=0 ORDER BY updated_at DESC LIMIT 30').all(id) as any[];
  const agents = listAgentsCore().map((a) => ({
    id: a.id,
    name: a.name,
    role: a.role,
    access: agentProjectRole(a.id, id),
  }));
  return c.json({
    project: {
      id: p.id,
      name: p.name,
      slug: p.slug ?? p.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      summary: p.summary ?? '',
      status: p.status ?? 'active',
      vaultFolder: p.vault_folder ?? `Projects/${p.slug || p.name}`,
      createdAt: Number(p.created_at),
      updatedAt: Number(p.updated_at ?? p.created_at),
    },
    memories,
    documents,
    decisions,
    tasks,
    chats,
    agents,
  });
});

brainApi.put('/brain/projects/:id/access', async (c) => {
  const id = c.req.param('id');
  const p = db.prepare('SELECT id FROM projects WHERE id=?').get(id);
  if (!p) return notFound(c);
  const b = await body(c);
  const agentId = str(b.agentId, 64);
  const role = b.role === 'read' || b.role === 'write' || b.role === 'none' ? b.role : null;
  if (!agentId || !role) return bad(c, 'Provide agentId and role (read, write, or none).');
  return c.json(setProjectAgentAccess(id, agentId, role));
});

// ---------- Connections Graph (Real Relationships Only) ----------

brainApi.get('/brain/connections', async (c) => {
  const q = c.req.query('q') || undefined;
  const projectId = c.req.query('projectId') || undefined;
  const base = getBrainGraph({ q });
  const nodes = [...base.nodes];
  const edges = [...base.edges];
  const nodeIds = new Set(nodes.map((n) => n.id));
  const edgeKeys = new Set(edges.map((e) => `${e.from}|${e.to}|${e.relation}`));
  const linked = new Set(edges.map((e) => `${e.from}|${e.to}`));
  // A memory is usually kept as a fact too: one node for both, not two saying the same.
  const sameText = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 600).toLowerCase();
  const factNodes = new Map(nodes.filter((n) => n.entityType === 'fact').map((n) => [sameText(n.detail), n.id]));

  // Add real v2 memory_records & their real project/agent/vault links
  const mems = listMemoryRecords({ projectId, q, limit: 120 });
  for (const m of mems) {
    const nid = factNodes.get(sameText(m.content)) ?? `mem:${m.id}`;
    if (!nodeIds.has(nid)) {
      nodeIds.add(nid);
      nodes.push({
        id: nid,
        rawId: m.id,
        type: 'fact',
        entityType: 'fact',
        label: m.content.slice(0, 72),
        subtitle: `${m.scope} · ${m.epistemicType}`,
        detail: m.content,
        tags: m.tags,
        degree: 0,
        scope: m.scope === 'global' ? 'shared' : (m.scope === 'project' ? 'project' : 'agent'),
        basis: m.epistemicType === 'user_explicit' ? 'stated' : 'inferred',
        updatedAt: m.updatedAt,
      });
    }
    if (m.projectId) {
      const pid = `project:${m.projectId}`;
      const ek = `${nid}|${pid}|project_memory`;
      if (nodeIds.has(pid) && !edgeKeys.has(ek) && !linked.has(`${nid}|${pid}`)) {
        edgeKeys.add(ek);
        edges.push({ id: `e:${ek}`, from: nid, to: pid, relation: 'project_memory', kind: 'structural', status: 'confirmed' });
      }
    }
    if (m.sourceVaultPath) {
      const vid = `vault:${m.sourceVaultPath}`;
      const ek = `${nid}|${vid}|sourced_from`;
      if (nodeIds.has(vid) && !edgeKeys.has(ek)) {
        edgeKeys.add(ek);
        edges.push({ id: `e:${ek}`, from: nid, to: vid, relation: 'sourced_from', kind: 'structural', status: 'confirmed' });
      }
    }
  }

  // Merge Hindsight live entity graph if online
  if (await hindsightProvider.isAvailable()) {
    const bank = projectId ? bankIdForScope('project', { projectId }) : 'kano-global';
    const hg = await hindsightProvider.getGraph(bank, { limit: 80 });
    for (const n of hg.nodes) {
      const nid = `hs:${n.id}`;
      if (!nodeIds.has(nid)) {
        nodeIds.add(nid);
        nodes.push({
          id: nid,
          rawId: n.id,
          type: 'topic',
          entityType: 'entity',
          label: n.label,
          subtitle: `${n.type} · ${bank}`,
          detail: `Hindsight entity (${bank})`,
          tags: [bank],
          degree: 0,
          updatedAt: now(),
        });
      }
    }
    for (const e of hg.edges) {
      const s = `hs:${e.source}`;
      const t = `hs:${e.target}`;
      const ek = `${s}|${t}|${e.relation}`;
      if (nodeIds.has(s) && nodeIds.has(t) && !edgeKeys.has(ek)) {
        edgeKeys.add(ek);
        edges.push({ id: `e:${ek}`, from: s, to: t, relation: e.relation, kind: 'explicit', status: 'confirmed' });
      }
    }
  }

  // Recalculate degrees from real edges
  const deg = new Map<string, number>();
  for (const e of edges) {
    deg.set(e.from, (deg.get(e.from) ?? 0) + 1);
    deg.set(e.to, (deg.get(e.to) ?? 0) + 1);
  }
  for (const n of nodes) n.degree = deg.get(n.id) ?? 0;

  return c.json({
    nodes,
    edges,
    vaultPath: base.vaultPath,
    mcpUrl: base.mcpUrl,
    stats: {
      ...base.stats,
      nodes: nodes.length,
      edges: edges.length,
      hindsightOnline: await hindsightProvider.isAvailable(),
    },
  });
});

// ---------- Legacy-Compatible Graph / Recall / Reflect / Retain ----------

brainApi.get('/brain/graph', (c) => {
  const q = c.req.query('q') || undefined;
  const visibleTo = c.req.query('visibleTo') || undefined;
  const rawTypes = c.req.query('types');
  const types = rawTypes ? (rawTypes.split(',').map((s) => s.trim()).filter(Boolean) as BrainNodeType[]) : undefined;
  return c.json(getBrainGraph({ q, visibleTo, types }));
});

brainApi.get('/brain/recall', (c) => {
  const q = c.req.query('q') ?? '';
  const limit = Math.max(1, Math.min(40, Number(c.req.query('limit') ?? 16) || 16));
  const visibleTo = c.req.query('visibleTo') || undefined;
  const rawTypes = c.req.query('types');
  const types = rawTypes ? (rawTypes.split(',').map((s) => s.trim()).filter(Boolean) as BrainNodeType[]) : undefined;
  const includeGraph = c.req.query('graph') !== '0';
  return c.json({ query: q, hits: brainRecall(q, { visibleTo, limit, types, includeGraph }) });
});

brainApi.get('/brain/reflect', (c) => {
  const topic = c.req.query('topic') ?? '';
  const visibleTo = c.req.query('visibleTo') || undefined;
  return c.json(brainReflect(topic, { visibleTo }));
});

brainApi.post('/brain/retain', async (c) => {
  const b = await body(c);
  const text = str(b.text, 600);
  if (!text) return bad(c, 'A fact needs some text.');
  const scope = b.scope === 'agent' || b.scope === 'project' ? b.scope : 'shared';
  try {
    const fact = brainRetain({
      text,
      scope,
      agentId: typeof b.agentId === 'string' ? b.agentId : null,
      projectId: typeof b.projectId === 'string' ? b.projectId : null,
      category: typeof b.category === 'string' ? b.category : 'fact',
      entities: Array.isArray(b.entities) ? b.entities.map(String) : [],
      importance: typeof b.importance === 'number' ? b.importance : 2,
      basis: 'stated',
      source: { kind: 'owner' },
    }, OWNER);
    void retainMemory({
      content: text,
      scope: scope === 'shared' ? 'global' : scope,
      agentId: typeof b.agentId === 'string' ? b.agentId : null,
      projectId: typeof b.projectId === 'string' ? b.projectId : null,
      epistemicType: 'user_explicit',
      importance: typeof b.importance === 'number' ? b.importance : 2,
    }, { kind: 'owner' }).catch(() => {});
    renderAllFiles();
    return c.json(fact, 201);
  } catch (e: any) {
    return bad(c, e.message);
  }
});

// ---------- Typed Entities ----------

brainApi.get('/brain/entities', (c) => {
  const kind = c.req.query('kind') as BrainEntityKind | undefined;
  const q = c.req.query('q') || undefined;
  return c.json({ entities: listEntities({ kind: kind && BRAIN_ENTITY_KINDS.includes(kind) ? kind : undefined, q }) });
});

brainApi.post('/brain/entities', async (c) => {
  const b = await body(c);
  const kind = str(b.kind, 32) as BrainEntityKind;
  if (!BRAIN_ENTITY_KINDS.includes(kind)) return bad(c, `Kind must be one of: ${BRAIN_ENTITY_KINDS.join(', ')}.`);
  const name = str(b.name, 120);
  if (!name) return bad(c, 'Give this node a name.');
  const tags = Array.isArray(b.tags) ? b.tags.map(String) : typeof b.tags === 'string' ? b.tags.split(',') : [];
  const aliases = Array.isArray(b.aliases) ? b.aliases.map(String) : typeof b.aliases === 'string' ? b.aliases.split(',') : [];
  try {
    const entity = upsertEntity({
      id: typeof b.id === 'string' ? b.id : undefined,
      kind,
      name,
      summary: str(b.summary, 1200),
      tags,
      aliases,
      vaultPath: typeof b.vaultPath === 'string' ? b.vaultPath : null,
    }, OWNER);
    return c.json(entity, 201);
  } catch (e: any) {
    return bad(c, e.message);
  }
});

brainApi.patch('/brain/entities/:id', async (c) => {
  const existing = getEntity(c.req.param('id'));
  if (!existing) return notFound(c);
  const b = await body(c);
  const kind = (b.kind !== undefined ? str(b.kind, 32) : existing.kind) as BrainEntityKind;
  if (!BRAIN_ENTITY_KINDS.includes(kind)) return bad(c, `Kind must be one of: ${BRAIN_ENTITY_KINDS.join(', ')}.`);
  const name = b.name !== undefined ? str(b.name, 120) : existing.name;
  if (!name) return bad(c, 'Give this node a name.');
  const tags = Array.isArray(b.tags) ? b.tags.map(String) : typeof b.tags === 'string' ? b.tags.split(',') : undefined;
  const aliases = Array.isArray(b.aliases) ? b.aliases.map(String) : typeof b.aliases === 'string' ? b.aliases.split(',') : undefined;
  try {
    const entity = upsertEntity({
      id: existing.id,
      kind,
      name,
      summary: b.summary !== undefined ? str(b.summary, 1200) : undefined,
      tags,
      aliases,
      vaultPath: b.vaultPath !== undefined ? (typeof b.vaultPath === 'string' ? b.vaultPath : null) : undefined,
    }, OWNER);
    return c.json(entity);
  } catch (e: any) {
    return bad(c, e.message);
  }
});

brainApi.delete('/brain/entities/:id', (c) => {
  return deleteEntity(c.req.param('id'), OWNER) ? c.json({ ok: true }) : notFound(c);
});

// ---------- Obsidian-Compatible Knowledge Vault ----------

function formatVaultVersionMeta<T extends { content?: string; summary: string }>(v: T) {
  const { content: _c, ...meta } = v;
  return { ...meta, reason: meta.summary };
}

function vaultNotePayload(note: NonNullable<ReturnType<typeof readVaultNote>>) {
  return {
    ...note,
    note,
    related: relatedVaultNotes(note.path),
    versions: listVaultVersions(note.path).map(formatVaultVersionMeta),
  };
}

function attachmentMimeType(filename: string): string {
  const ext = filename.toLowerCase().split('.').pop() ?? '';
  switch (ext) {
    case 'png': return 'image/png';
    case 'jpg':
    case 'jpeg': return 'image/jpeg';
    case 'gif': return 'image/gif';
    case 'webp': return 'image/webp';
    case 'avif': return 'image/avif';
    case 'svg': return 'image/svg+xml';
    case 'pdf': return 'application/pdf';
    case 'txt':
    case 'md':
    case 'markdown': return 'text/plain; charset=utf-8';
    case 'json': return 'application/json; charset=utf-8';
    case 'mp3': return 'audio/mpeg';
    case 'wav': return 'audio/wav';
    case 'mp4': return 'video/mp4';
    case 'webm': return 'video/webm';
    default: return 'application/octet-stream';
  }
}

brainApi.get('/brain/vault', (c) => {
  const folder = c.req.query('folder') || undefined;
  const tag = c.req.query('tag') || undefined;
  const projectId = c.req.query('projectId') || undefined;
  const root = vaultRoot();
  return c.json({
    root,
    vaultPath: root,
    external: isExternalVault(),
    folders: listVaultFolders(),
    notes: listVaultNotes({ folder, tag, projectId }),
    attachments: listVaultAttachments(),
  });
});

brainApi.get('/brain/vault/search', (c) => {
  const q = c.req.query('q') ?? '';
  const limit = Math.max(1, Math.min(40, Number(c.req.query('limit') ?? 20) || 20));
  return c.json({ query: q, results: searchVaultNotes(q, limit) });
});

brainApi.get('/brain/vault/note', (c) => {
  const rel = c.req.query('path') ?? '';
  if (!rel) return bad(c, 'Provide a note path.');
  const resolveFlag = c.req.query('resolve') === '1' || c.req.query('resolve') === 'true';
  try {
    let note = readVaultNote(rel);
    if (!note && resolveFlag) {
      const target = rel.split('|')[0].split('#')[0].trim();
      const resolved = target ? resolveVaultNotePath(target) : null;
      if (resolved) note = readVaultNote(resolved);
    }
    if (!note) return notFound(c);
    return c.json(vaultNotePayload(note));
  } catch (e: any) {
    return bad(c, e.message);
  }
});

brainApi.get('/brain/vault/versions', (c) => {
  const rel = c.req.query('path') ?? '';
  if (!rel) return bad(c, 'Provide a note path.');
  try {
    return c.json({ versions: listVaultVersions(rel).map((v) => ({ ...v, reason: v.summary })) });
  } catch (e: any) {
    return bad(c, e.message);
  }
});

brainApi.post('/brain/vault/restore', async (c) => {
  const b = await body(c);
  const rel = str(b.path, 240);
  const versionId = str(b.versionId, 64);
  if (!rel || !versionId) return bad(c, 'Provide path and versionId.');
  try {
    const restored = restoreVaultVersion(rel, versionId, OWNER);
    return restored ? c.json(vaultNotePayload(restored)) : notFound(c);
  } catch (e: any) {
    return bad(c, e.message);
  }
});

brainApi.put('/brain/vault/note', async (c) => {
  const b = await body(c);
  const rel = str(b.path, 240);
  if (!rel) return bad(c, 'Provide a note path, e.g. Knowledge/Architecture.md.');
  const content = typeof b.content === 'string' ? b.content : '';
  try {
    // A new note must not replace one that is already there.
    if (b.create === true && readVaultNote(/\.md$/i.test(rel) ? rel : `${rel}.md`)) return bad(c, `There is already a note at ${rel}.`, 409);
    const note = writeVaultNote(rel, content, OWNER, { reason: str(b.reason, 160) || undefined });
    markIndexDirty();
    return c.json(vaultNotePayload(note));
  } catch (e: any) {
    return bad(c, e.message);
  }
});

brainApi.delete('/brain/vault/note', (c) => {
  const rel = c.req.query('path') ?? '';
  if (!rel) return bad(c, 'Provide a note path.');
  try {
    const ok = deleteVaultNote(rel, OWNER);
    if (ok) markIndexDirty();
    return ok ? c.json({ ok: true }) : notFound(c);
  } catch (e: any) {
    return bad(c, e.message);
  }
});

brainApi.post('/brain/vault/reindex', async (c) => {
  const res = rebuildBrainIndex();
  const synced = await syncVaultIndex({ syncHindsight: true });
  hub.emit({ type: 'changed', what: 'brain' });
  return c.json({ ok: true, ...res, ...synced, vaultPath: vaultRoot(), root: vaultRoot(), notes: listVaultNotes().length });
});

brainApi.get('/brain/vault/export', (c) => {
  const folder = c.req.query('folder') || undefined;
  return c.json(exportVaultBundle(folder));
});

brainApi.post('/brain/vault/import', async (c) => {
  const b = await body(c);
  if (!Array.isArray(b.notes)) return bad(c, 'Provide notes: [{ path, content }].');
  const items = b.notes
    .filter((n: any) => n && typeof n.path === 'string' && typeof n.content === 'string')
    .map((n: any) => ({ path: n.path, content: n.content }));
  const res = importVaultNotes(items, OWNER);
  return c.json(res, 201);
});

brainApi.post('/brain/vault/attachments', async (c) => {
  const b = await body(c);
  const filename = str(b.filename, 140);
  const base64 = typeof b.base64 === 'string' ? b.base64 : '';
  if (!filename || !base64) return bad(c, 'Provide filename and base64 payload.');
  try {
    const meta = saveVaultAttachment(filename, Buffer.from(base64, 'base64'));
    return c.json(meta, 201);
  } catch (e: any) {
    return bad(c, e.message);
  }
});

brainApi.get('/brain/vault/attachments/:name', async (c) => {
  try {
    const name = c.req.param('name');
    const hit = resolveVaultAttachmentPath(name);
    if (!hit) return notFound(c);
    let st: fs.Stats;
    try { st = await fs.promises.stat(hit.abs); } catch { return notFound(c); }
    const etag = `"vatt-${st.size}-${Math.round(st.mtimeMs)}"`;
    if (c.req.header('if-none-match') === etag) {
      return new Response(null, { status: 304, headers: { etag, 'cache-control': 'private, max-age=300' } });
    }
    const mime = attachmentMimeType(hit.rel);
    const headers: Record<string, string> = {
      'content-type': mime,
      'content-length': String(st.size),
      etag,
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, max-age=300',
    };
    if (mime === 'image/svg+xml') headers['content-security-policy'] = "sandbox; default-src 'none'; style-src 'unsafe-inline'";
    const stream = Readable.toWeb(fs.createReadStream(hit.abs)) as ReadableStream;
    return new Response(stream, { headers });
  } catch (e: any) {
    return bad(c, e.message);
  }
});

// ---------- Librarian ----------

brainApi.get('/brain/librarian', (c) => {
  const status = c.req.query('status') as any;
  return c.json({
    status: getLibrarianStatus(),
    proposals: listProposals({ status: status || undefined }),
  });
});

brainApi.post('/brain/librarian/run', async (c) => {
  const summary = await runLibrarianPass('manual');
  const message = `Librarian pass complete: ${plural(summary.proposalsCreated, 'new proposal')} (${plural(summary.duplicatesFound, 'duplicate')}, ${plural(summary.contradictionsFound, 'conflict')}, ${summary.staleFound} stale)`;
  return c.json({ ok: true, summary, message, proposals: listProposals({ status: 'pending' }) });
});

brainApi.post('/brain/librarian/proposals/:id/approve', async (c) => {
  const res = await approveProposal(c.req.param('id'));
  return res.ok ? c.json(res) : bad(c, res.detail);
});

brainApi.post('/brain/librarian/proposals/:id/reject', (c) => {
  const p = rejectProposal(c.req.param('id'));
  return p ? c.json({ ok: true, proposal: p }) : notFound(c);
});

// ---------- Activity ----------

brainApi.get('/brain/activity', (c) => {
  const kind = c.req.query('kind') || undefined;
  const agentId = c.req.query('agentId') || undefined;
  const projectId = c.req.query('projectId') || undefined;
  const limit = Math.max(1, Math.min(200, Number(c.req.query('limit') ?? 80) || 80));
  return c.json({ events: listMemoryActivity({ kind, agentId, projectId, limit }) });
});

// ---------- Chat Memory Transparency & Privacy ----------

brainApi.get('/brain/chats/:chatId/memory', (c) => {
  const chatId = c.req.param('chatId');
  return c.json({
    ...getChatMemoryMeta(chatId),
    attributions: listChatAttributions(chatId),
  });
});

brainApi.patch('/brain/chats/:chatId/memory', async (c) => {
  const chatId = c.req.param('chatId');
  const b = await body(c);
  if (typeof b.isPrivate === 'boolean') setChatPrivacy(chatId, b.isPrivate);
  if (b.projectId !== undefined) setChatProject(chatId, typeof b.projectId === 'string' && b.projectId ? b.projectId : null);
  return c.json(getChatMemoryMeta(chatId));
});

brainApi.post('/brain/attributions/:id/flag', async (c) => {
  const b = await body(c);
  const reason = str(b.reason, 300) || 'Flagged as inaccurate by owner';
  const updated = flagAttribution(c.req.param('id'), reason);
  return updated ? c.json(updated) : notFound(c);
});

// ---------- Settings, Policies, Hindsight Lifecycle & Migration ----------

brainApi.get('/brain/settings', async (c) => {
  const settings = getHindsightSettings();
  const agents = listAgentsCore().map((a) => ({
    id: a.id,
    name: a.name,
    role: a.role,
    policy: getMemoryPolicy('agent', a.id),
  }));
  const llmKeyStored = await keychain.has(HINDSIGHT_LLM_KEY_ACCOUNT);
  const remoteTokenStored = await keychain.has(HINDSIGHT_REMOTE_TOKEN_ACCOUNT);
  return c.json({
    settings,
    health: hindsightService.status(),
    llmKeyStored,
    remoteTokenStored,
    agents,
    projectAccess: listProjectAccess(),
  });
});

brainApi.patch('/brain/settings', async (c) => {
  const b = await body(c);
  const prev = getHindsightSettings();
  const next = updateHindsightSettings({
    ...(b.mode && ['local', 'remote', 'cloud', 'disabled'].includes(String(b.mode)) ? { mode: b.mode } : {}),
    ...(typeof b.remoteUrl === 'string' ? { remoteUrl: b.remoteUrl.trim() } : {}),
    ...(typeof b.llmProvider === 'string' ? { llmProvider: b.llmProvider.trim() } : {}),
    ...(typeof b.llmModel === 'string' ? { llmModel: b.llmModel.trim() } : {}),
    ...(typeof b.llmBaseUrl === 'string' ? { llmBaseUrl: b.llmBaseUrl.trim() } : {}),
    ...(typeof b.retainModel === 'string' ? { retainModel: b.retainModel.trim() } : {}),
    ...(typeof b.autoRetain === 'boolean' ? { autoRetain: b.autoRetain } : {}),
    ...(typeof b.autoRecall === 'boolean' ? { autoRecall: b.autoRecall } : {}),
    ...(typeof b.defaultTokenBudget === 'number' ? { defaultTokenBudget: b.defaultTokenBudget } : {}),
    ...(typeof b.maxInjectedMemories === 'number' ? { maxInjectedMemories: b.maxInjectedMemories } : {}),
    ...(typeof b.librarianIntervalMinutes === 'number' ? { librarianIntervalMinutes: b.librarianIntervalMinutes } : {}),
    ...(typeof b.librarianEventDriven === 'boolean' ? { librarianEventDriven: b.librarianEventDriven } : {}),
    ...(typeof b.conversationRetentionDays === 'number' ? { conversationRetentionDays: b.conversationRetentionDays } : {}),
    ...(Array.isArray(b.exclusions) ? { exclusions: b.exclusions.map(String) } : {}),
    ...(typeof b.vaultPath === 'string' ? { vaultPath: b.vaultPath.trim() } : {}),
  });

  if (typeof b.llmApiKey === 'string') {
    if (b.llmApiKey.trim()) await keychain.set(HINDSIGHT_LLM_KEY_ACCOUNT, b.llmApiKey.trim());
    else await keychain.delete(HINDSIGHT_LLM_KEY_ACCOUNT);
  }
  if (typeof b.remoteApiKey === 'string') {
    if (b.remoteApiKey.trim()) await keychain.set(HINDSIGHT_REMOTE_TOKEN_ACCOUNT, b.remoteApiKey.trim());
    else await keychain.delete(HINDSIGHT_REMOTE_TOKEN_ACCOUNT);
  }

  if (prev.vaultPath !== next.vaultPath) restartVaultWatcher();
  if (prev.librarianIntervalMinutes !== next.librarianIntervalMinutes) startLibrarianScheduler();
  if (
    prev.mode !== next.mode ||
    prev.llmProvider !== next.llmProvider ||
    prev.llmModel !== next.llmModel ||
    prev.llmBaseUrl !== next.llmBaseUrl ||
    prev.remoteUrl !== next.remoteUrl ||
    typeof b.llmApiKey === 'string' ||
    typeof b.remoteApiKey === 'string'
  ) {
    void hindsightService.restart();
  }

  return c.json({ settings: next, health: hindsightService.status() });
});

brainApi.get('/brain/policies', (c) => {
  return c.json({ policies: listMemoryPolicies(), projectAccess: listProjectAccess() });
});

brainApi.put('/brain/policies/:entityType/:entityId', async (c) => {
  const entityType = c.req.param('entityType');
  if (entityType !== 'agent' && entityType !== 'project') return bad(c, 'entityType must be agent or project.');
  const b = await body(c);
  const updated = upsertMemoryPolicy(entityType, c.req.param('entityId'), {
    ...(typeof b.readGlobal === 'boolean' ? { readGlobal: b.readGlobal } : {}),
    ...(typeof b.writeGlobal === 'boolean' ? { writeGlobal: b.writeGlobal } : {}),
    ...(typeof b.readAgent === 'boolean' ? { readAgent: b.readAgent } : {}),
    ...(typeof b.writeAgent === 'boolean' ? { writeAgent: b.writeAgent } : {}),
    ...(typeof b.autoRetain === 'boolean' ? { autoRetain: b.autoRetain } : {}),
    ...(typeof b.autoRecall === 'boolean' ? { autoRecall: b.autoRecall } : {}),
    ...(typeof b.vaultRead === 'boolean' ? { vaultRead: b.vaultRead } : {}),
    ...(typeof b.vaultWrite === 'boolean' ? { vaultWrite: b.vaultWrite } : {}),
    ...(typeof b.coreWrite === 'boolean' ? { coreWrite: b.coreWrite } : {}),
    ...(typeof b.tokenBudget === 'number' ? { tokenBudget: b.tokenBudget } : {}),
    ...(typeof b.retentionDays === 'number' ? { retentionDays: b.retentionDays } : {}),
  });
  renderAllFiles(); // whether an agent reads shared memory also decides what its memory files hold
  return c.json(updated);
});

brainApi.post('/brain/hindsight/install', async (c) => {
  const res = await hindsightService.installLocal();
  return c.json({ ...res, health: hindsightService.status() }, res.ok ? 200 : 500);
});

brainApi.post('/brain/hindsight/restart', async (c) => {
  const health = await hindsightService.restart();
  if (health.state === 'running' || health.state === 'external') void flushMemoryQueue({ retryAll: true });
  return c.json({ ok: true, health });
});

brainApi.post('/brain/hindsight/flush', async (c) => {
  const res = await flushMemoryQueue({ retryAll: true });
  return c.json({ ok: true, ...res, flushed: res.processed });
});

brainApi.post('/brain/migrate', async (c) => {
  const b = await body(c);
  const report = await migrateLegacyMemory({ force: Boolean(b.force) });
  return c.json({ ok: true, report });
});

// ---------- Remote MCP Tokens ----------

brainApi.get('/brain/mcp/tokens', (c) => {
  const localUrl = `http://127.0.0.1:${config.port}/mcp`;
  const publicUrl = `${config.publicUrl}/mcp`;
  return c.json({
    endpoint: localUrl,
    publicEndpoint: publicUrl !== localUrl ? publicUrl : null,
    protocol: '2025-03-26',
    tokens: listMcpTokens(),
  });
});

brainApi.post('/brain/mcp/tokens', async (c) => {
  const b = await body(c);
  const name = str(b.name, 80);
  if (!name) return bad(c, 'Give this MCP key a name, e.g. Claude Desktop.');
  const scope = b.scope === 'read' ? 'read' : 'read_write';
  return c.json(createMcpToken(name, scope), 201);
});

brainApi.delete('/brain/mcp/tokens/:id', (c) => {
  return revokeMcpToken(c.req.param('id')) ? c.json({ ok: true }) : notFound(c);
});
