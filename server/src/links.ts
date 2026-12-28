import { getAgent } from './agents.js';
import { getChat } from './chats.js';
import { db, now } from './db.js';
import { getDocument, listDocuments } from './documents.js';
import { recordChange, type Actor } from './history.js';
import { hub } from './lib/hub.js';
import { newId } from './lib/ids.js';
import { getGoal, getTask, listGoals, listTasks } from './tasks.js';
import type { Decision, EntityRef, EntityType, Link, Project } from './types.js';
import { resolveVaultNotePath } from './vault-notes.js';

/**
 * Related knowledge: plain "this is related to that, because..." links between
 * projects, decisions, conversations, documents, goals and tasks, in two small
 * tables. Agents can only SUGGEST links; a suggestion never changes the things
 * it points at, and stays marked as a suggestion until the owner confirms it.
 */
const changed = () => hub.emit({ type: 'changed', what: 'links' });

// ---------- projects and decisions ----------
const toProject = (r: any): Project => ({ id: r.id, name: r.name, description: r.description, repoPath: r.repo_path, createdAt: r.created_at });
export const listProjects = (): Project[] => (db.prepare('SELECT * FROM projects ORDER BY created_at DESC').all() as any[]).map(toProject);
export const getProject = (id: string): Project | null => { const r = db.prepare('SELECT * FROM projects WHERE id=?').get(id) as any; return r ? toProject(r) : null; };
export function saveProject(p: { id?: string; name: string; description?: string; repoPath?: string | null }): Project {
  const id = p.id ?? newId('prj');
  db.prepare('INSERT INTO projects(id,name,description,repo_path,created_at) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, description=excluded.description, repo_path=excluded.repo_path')
    .run(id, p.name.trim().slice(0, 120) || 'Project', (p.description ?? '').slice(0, 1000), p.repoPath?.trim() || null, now());
  changed();
  return getProject(id)!;
}
export function deleteProject(id: string) {
  db.prepare('DELETE FROM projects WHERE id=?').run(id);
  db.prepare("DELETE FROM links WHERE (from_type='project' AND from_id=?) OR (to_type='project' AND to_id=?)").run(id, id);
  changed();
}
const toDecision = (r: any): Decision => ({ id: r.id, projectId: r.project_id, title: r.title, detail: r.detail, decidedAt: r.decided_at, chatId: r.chat_id });
export const listDecisions = (): Decision[] => (db.prepare('SELECT * FROM decisions ORDER BY decided_at DESC').all() as any[]).map(toDecision);
export function createDecision(d: { title: string; detail?: string; projectId?: string | null; chatId?: string | null }, actor: Actor, runId?: string | null): Decision {
  const id = newId('dec');
  db.prepare('INSERT INTO decisions(id,project_id,title,detail,chat_id,decided_at) VALUES (?,?,?,?,?,?)').run(id, d.projectId ?? null, d.title.trim().slice(0, 160), (d.detail ?? '').slice(0, 1200), d.chatId ?? null, now());
  const src = { kind: actor.kind === 'agent' ? ('agent' as const) : ('owner' as const), agentId: actor.id ?? undefined, runId: runId ?? undefined, chatId: d.chatId ?? undefined };
  if (d.projectId) addLink({ from: { type: 'decision', id, label: d.title }, to: { type: 'project', id: d.projectId, label: getProject(d.projectId)?.name ?? '' }, relation: 'decided for', reason: 'Recorded against this project', source: src, status: 'confirmed' });
  if (d.chatId) addLink({ from: { type: 'decision', id, label: d.title }, to: { type: 'chat', id: d.chatId, label: getChat(d.chatId)?.title ?? '' }, relation: 'made in', reason: 'The conversation where this was decided', source: src, status: 'confirmed' });
  recordChange({ actor, targetType: 'link', targetId: id, targetLabel: `Decision: ${d.title}`, action: 'create', reason: 'Decision recorded', runId, chatId: d.chatId, after: d.detail ?? '', restorable: false, restoreNote: 'Remove the decision from the Related view.' });
  changed();
  return toDecision(db.prepare('SELECT * FROM decisions WHERE id=?').get(id));
}
export function deleteDecision(id: string) {
  db.prepare('DELETE FROM decisions WHERE id=?').run(id);
  db.prepare("DELETE FROM links WHERE (from_type='decision' AND from_id=?) OR (to_type='decision' AND to_id=?)").run(id, id);
  changed();
}

// ---------- entities ----------
/** Every agent's first chat has the same title, so it is told apart by the agent. */
const CHAT_LABEL = "CASE WHEN kind='main' THEN COALESCE((SELECT name FROM agents WHERE agents.id=chats.agent_id) || ' · ', '') || title ELSE title END";
export function labelOf(type: EntityType, id: string): string | null {
  switch (type) {
    case 'project': return getProject(id)?.name ?? null;
    case 'decision': return (db.prepare('SELECT title FROM decisions WHERE id=?').get(id) as any)?.title ?? null;
    case 'chat': return (db.prepare(`SELECT ${CHAT_LABEL} AS label FROM chats WHERE id=?`).get(id) as any)?.label ?? null;
    case 'document': return getDocument(id)?.title ?? null;
    case 'goal': return getGoal(id)?.title ?? null;
    case 'task': return getTask(id)?.title ?? null;
    case 'agent': return getAgent(id)?.name ?? null;
    case 'fact': return (db.prepare('SELECT text FROM facts WHERE id=? AND deleted_at IS NULL').get(id) as any)?.text?.slice(0, 60) ?? null;
    case 'experiment': return (db.prepare('SELECT title FROM experiments WHERE id=?').get(id) as any)?.title ?? null;
    case 'entity': return (db.prepare('SELECT name FROM brain_entities WHERE id=?').get(id) as any)?.name ?? null;
    case 'vault': return id ? id.replace(/\.md$/i, '').split('/').pop() ?? id : null;
  }
}
/** Find a thing by id or by (case-insensitive) title. */
export function resolveEntity(type: EntityType, ref: string): EntityRef | null {
  const direct = labelOf(type, ref);
  if (direct && type !== 'vault') return { type, id: ref, label: direct };
  const want = ref.trim().toLowerCase();
  if (!want) return null;
  const pools: Partial<Record<EntityType, { id: string; label: string }[]>> = {
    project: listProjects().map((p) => ({ id: p.id, label: p.name })),
    decision: listDecisions().map((d) => ({ id: d.id, label: d.title })),
    document: listDocuments().map((d) => ({ id: d.id, label: d.title })),
    goal: listGoals().map((g) => ({ id: g.id, label: g.title })),
    task: listTasks().map((t) => ({ id: t.id, label: t.title })),
    chat: (db.prepare(`SELECT id, ${CHAT_LABEL} AS label FROM chats WHERE archived=0`).all() as any[]).map((c) => ({ id: c.id, label: c.label })),
    entity: (db.prepare('SELECT id, name FROM brain_entities').all() as any[]).map((e) => ({ id: e.id, label: e.name })),
    fact: (db.prepare('SELECT id, text FROM facts WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT 300').all() as any[]).map((f) => ({ id: f.id, label: String(f.text).slice(0, 60) })),
  };
  if (type === 'vault') {
    const resolved = resolveVaultNotePath(ref);
    return resolved ? { type: 'vault', id: resolved, label: labelOf('vault', resolved) ?? resolved } : null;
  }
  const pool = pools[type] ?? [];
  const hit = pool.find((x) => x.label.toLowerCase() === want) ?? pool.find((x) => x.label.toLowerCase().includes(want));
  return hit ? { type, id: hit.id, label: hit.label } : null;
}

// ---------- links ----------
const LABEL_QUERIES: Partial<Record<EntityType, { table: string; col: string; extra?: string; clip?: number }>> = {
  project: { table: 'projects', col: 'name' },
  decision: { table: 'decisions', col: 'title' },
  chat: { table: 'chats', col: CHAT_LABEL },
  document: { table: 'documents', col: 'title' },
  goal: { table: 'goals', col: 'title' },
  task: { table: 'tasks', col: 'title' },
  agent: { table: 'agents', col: 'name' },
  fact: { table: 'facts', col: 'text', extra: 'deleted_at IS NULL', clip: 60 },
  experiment: { table: 'experiments', col: 'title' },
  entity: { table: 'brain_entities', col: 'name' },
};

function batchLabels(pairs: { type: EntityType; id: string }[]): Map<string, string> {
  const out = new Map<string, string>();
  const byType = new Map<EntityType, Set<string>>();
  for (const p of pairs) {
    if (p.type === 'vault') {
      const lbl = labelOf('vault', p.id);
      if (lbl) out.set(`vault:${p.id}`, lbl);
      continue;
    }
    let set = byType.get(p.type);
    if (!set) { set = new Set(); byType.set(p.type, set); }
    set.add(p.id);
  }
  for (const [type, idSet] of byType.entries()) {
    const spec = LABEL_QUERIES[type];
    const ids = [...idSet];
    if (!spec || !ids.length) continue;
    for (let i = 0; i < ids.length; i += 400) {
      const chunk = ids.slice(i, i + 400);
      const placeholders = chunk.map(() => '?').join(',');
      const where = spec.extra ? `${spec.extra} AND id IN (${placeholders})` : `id IN (${placeholders})`;
      const rows = db.prepare(`SELECT id, ${spec.col} AS lbl FROM ${spec.table} WHERE ${where}`).all(...chunk) as any[];
      for (const r of rows) {
        if (r.lbl != null) out.set(`${type}:${r.id}`, spec.clip ? String(r.lbl).slice(0, spec.clip) : String(r.lbl));
      }
    }
  }
  return out;
}

function toLink(r: any, labels?: Map<string, string>): Link | null {
  const fl = labels ? labels.get(`${r.from_type}:${r.from_id}`) ?? null : labelOf(r.from_type, r.from_id);
  const tl = labels ? labels.get(`${r.to_type}:${r.to_id}`) ?? null : labelOf(r.to_type, r.to_id);
  if (!fl || !tl) return null;
  return { id: r.id, from: { type: r.from_type, id: r.from_id, label: fl }, to: { type: r.to_type, id: r.to_id, label: tl }, relation: r.relation, reason: r.reason, source: JSON.parse(r.source || '{}'), status: r.status, createdAt: r.created_at };
}
export function listLinks(f: { type?: EntityType; id?: string; status?: string } = {}): Link[] {
  const rows = (f.type && f.id
    ? db.prepare('SELECT * FROM links WHERE (from_type=? AND from_id=?) OR (to_type=? AND to_id=?) ORDER BY created_at DESC').all(f.type, f.id, f.type, f.id)
    : db.prepare('SELECT * FROM links ORDER BY created_at DESC LIMIT 400').all()) as any[];
  const filtered = f.status ? rows.filter((r) => r.status === f.status) : rows;
  if (!filtered.length) return [];
  const pairs: { type: EntityType; id: string }[] = [];
  for (const r of filtered) {
    pairs.push({ type: r.from_type, id: r.from_id }, { type: r.to_type, id: r.to_id });
  }
  const labels = batchLabels(pairs);
  return filtered.map((r) => toLink(r, labels)).filter((l): l is Link => !!l);
}
export function addLink(l: { from: EntityRef; to: EntityRef; relation: string; reason: string; source: Link['source']; status: Link['status'] }): Link | null {
  if (l.from.type === l.to.type && l.from.id === l.to.id) return null;
  const id = newId('lnk');
  db.prepare('INSERT OR IGNORE INTO links(id,from_type,from_id,to_type,to_id,relation,reason,source,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(id, l.from.type, l.from.id, l.to.type, l.to.id, l.relation.trim().slice(0, 40) || 'related to', l.reason.trim().slice(0, 300), JSON.stringify(l.source), l.status, now());
  changed();
  const r = db.prepare('SELECT * FROM links WHERE from_type=? AND from_id=? AND to_type=? AND to_id=? AND relation=?').get(l.from.type, l.from.id, l.to.type, l.to.id, l.relation.trim().slice(0, 40) || 'related to');
  return r ? toLink(r) : null;
}
export function updateLink(id: string, p: { status?: Link['status']; relation?: string; reason?: string }) {
  const r = db.prepare('SELECT * FROM links WHERE id=?').get(id) as any;
  if (!r) return null;
  db.prepare('UPDATE links SET status=?, relation=?, reason=? WHERE id=?').run(p.status ?? r.status, p.relation?.trim().slice(0, 40) || r.relation, p.reason !== undefined ? p.reason.trim().slice(0, 300) : r.reason, id);
  changed();
  return toLink(db.prepare('SELECT * FROM links WHERE id=?').get(id));
}
export function deleteLink(id: string) { db.prepare('DELETE FROM links WHERE id=?').run(id); changed(); }

/** Everything that can be linked, for pickers and the small graph. */
export function allEntities(): EntityRef[] {
  return [
    ...(db.prepare('SELECT id, name FROM brain_entities ORDER BY updated_at DESC LIMIT 200').all() as any[]).map((e) => ({ type: 'entity' as const, id: e.id, label: e.name })),
    ...listProjects().map((p) => ({ type: 'project' as const, id: p.id, label: p.name })),
    ...listDecisions().map((d) => ({ type: 'decision' as const, id: d.id, label: d.title })),
    ...listGoals().map((g) => ({ type: 'goal' as const, id: g.id, label: g.title })),
    ...listDocuments().map((d) => ({ type: 'document' as const, id: d.id, label: d.title })),
    ...listTasks().slice(0, 100).map((t) => ({ type: 'task' as const, id: t.id, label: t.title })),
    ...(db.prepare(`SELECT id, ${CHAT_LABEL} AS label FROM chats WHERE archived=0 AND kind IN ('main','chat','team') ORDER BY updated_at DESC LIMIT 60`).all() as any[]).map((c) => ({ type: 'chat' as const, id: c.id, label: c.label })),
  ];
}
