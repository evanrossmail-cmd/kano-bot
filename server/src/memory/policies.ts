import { db, now } from '../db.js';
import { hub } from '../lib/hub.js';
import type { MemoryPolicy, MemoryScope, ProjectAgentAccess } from './types.js';

/**
 * Canonical Hindsight bank IDs enforcing hard isolation between scopes:
 *  - global       -> kano-global
 *  - agent        -> kano-agent-<agentId>
 *  - project      -> kano-project-<projectId>
 *  - conversation -> kano-agent-<agentId> (tagged chat:<chatId>) or kano-project-<projectId>
 *  - core         -> kano-global (or kano-agent-<agentId> when agent-bound)
 */
export function bankIdForScope(scope: MemoryScope, ids: { agentId?: string | null; projectId?: string | null } = {}): string {
  if (scope === 'project') {
    if (!ids.projectId) throw new Error('Project memory scope requires a projectId.');
    return `kano-project-${sanitizeBankSegment(ids.projectId)}`;
  }
  if (scope === 'agent') {
    if (!ids.agentId) throw new Error('Agent memory scope requires an agentId.');
    return `kano-agent-${sanitizeBankSegment(ids.agentId)}`;
  }
  if (scope === 'conversation') {
    if (ids.projectId) return `kano-project-${sanitizeBankSegment(ids.projectId)}`;
    if (ids.agentId) return `kano-agent-${sanitizeBankSegment(ids.agentId)}`;
    return 'kano-global';
  }
  if (scope === 'core' && ids.agentId) {
    return `kano-agent-${sanitizeBankSegment(ids.agentId)}`;
  }
  return 'kano-global';
}

function sanitizeBankSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
}

const DEFAULT_POLICY = (entityType: 'agent' | 'project', entityId: string): MemoryPolicy => ({
  entityType,
  entityId,
  readGlobal: true,
  writeGlobal: true,
  readAgent: true,
  writeAgent: true,
  autoRetain: true,
  autoRecall: true,
  vaultRead: true,
  vaultWrite: true,
  coreWrite: false,
  tokenBudget: 1600,
  retentionDays: 0,
  updatedAt: 0,
});

function rowToPolicy(r: any): MemoryPolicy {
  return {
    entityType: r.entity_type,
    entityId: r.entity_id,
    readGlobal: Boolean(r.read_global),
    writeGlobal: Boolean(r.write_global),
    readAgent: Boolean(r.read_agent),
    writeAgent: Boolean(r.write_agent),
    autoRetain: Boolean(r.auto_retain),
    autoRecall: Boolean(r.auto_recall),
    vaultRead: Boolean(r.vault_read),
    vaultWrite: Boolean(r.vault_write),
    coreWrite: Boolean(r.core_write),
    tokenBudget: Number(r.token_budget ?? 1600),
    retentionDays: Number(r.retention_days ?? 0),
    updatedAt: Number(r.updated_at ?? 0),
  };
}

export function getMemoryPolicy(entityType: 'agent' | 'project', entityId: string): MemoryPolicy {
  const row = db.prepare('SELECT * FROM memory_policies WHERE entity_type=? AND entity_id=?').get(entityType, entityId) as any;
  return row ? rowToPolicy(row) : DEFAULT_POLICY(entityType, entityId);
}

export function listMemoryPolicies(entityType?: 'agent' | 'project'): MemoryPolicy[] {
  const rows = entityType
    ? (db.prepare('SELECT * FROM memory_policies WHERE entity_type=? ORDER BY entity_id').all(entityType) as any[])
    : (db.prepare('SELECT * FROM memory_policies ORDER BY entity_type, entity_id').all() as any[]);
  return rows.map(rowToPolicy);
}

export function upsertMemoryPolicy(
  entityType: 'agent' | 'project',
  entityId: string,
  patch: Partial<Omit<MemoryPolicy, 'entityType' | 'entityId' | 'updatedAt'>>,
): MemoryPolicy {
  const cur = getMemoryPolicy(entityType, entityId);
  const next: MemoryPolicy = {
    ...cur,
    ...patch,
    tokenBudget: Math.max(256, Math.min(8192, Number(patch.tokenBudget ?? cur.tokenBudget) || 1600)),
    retentionDays: Math.max(0, Math.min(3650, Number(patch.retentionDays ?? cur.retentionDays) || 0)),
    updatedAt: now(),
  };
  db.prepare(`
    INSERT INTO memory_policies(
      entity_type, entity_id, read_global, write_global, read_agent, write_agent,
      auto_retain, auto_recall, vault_read, vault_write, core_write, token_budget, retention_days, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(entity_type, entity_id) DO UPDATE SET
      read_global=excluded.read_global, write_global=excluded.write_global,
      read_agent=excluded.read_agent, write_agent=excluded.write_agent,
      auto_retain=excluded.auto_retain, auto_recall=excluded.auto_recall,
      vault_read=excluded.vault_read, vault_write=excluded.vault_write,
      core_write=excluded.core_write, token_budget=excluded.token_budget,
      retention_days=excluded.retention_days, updated_at=excluded.updated_at
  `).run(
    next.entityType, next.entityId,
    next.readGlobal ? 1 : 0, next.writeGlobal ? 1 : 0,
    next.readAgent ? 1 : 0, next.writeAgent ? 1 : 0,
    next.autoRetain ? 1 : 0, next.autoRecall ? 1 : 0,
    next.vaultRead ? 1 : 0, next.vaultWrite ? 1 : 0,
    next.coreWrite ? 1 : 0, next.tokenBudget, next.retentionDays, next.updatedAt,
  );
  hub.emit({ type: 'changed', what: 'brain' });
  return next;
}

export function listProjectAccess(projectId?: string): ProjectAgentAccess[] {
  const rows = projectId
    ? (db.prepare('SELECT * FROM project_agent_access WHERE project_id=? ORDER BY agent_id').all(projectId) as any[])
    : (db.prepare('SELECT * FROM project_agent_access ORDER BY project_id, agent_id').all() as any[]);
  return rows.map((r) => ({
    projectId: r.project_id,
    agentId: r.agent_id,
    role: r.role as ProjectAgentAccess['role'],
    updatedAt: Number(r.updated_at),
  }));
}

export function setProjectAgentAccess(projectId: string, agentId: string, role: 'read' | 'write' | 'none'): ProjectAgentAccess {
  const ts = now();
  db.prepare(`
    INSERT INTO project_agent_access(project_id, agent_id, role, updated_at)
    VALUES (?,?,?,?)
    ON CONFLICT(project_id, agent_id) DO UPDATE SET role=excluded.role, updated_at=excluded.updated_at
  `).run(projectId, agentId, role, ts);
  hub.emit({ type: 'changed', what: 'brain' });
  return { projectId, agentId, role, updatedAt: ts };
}

/**
 * Determine whether an agent has read or write access to a specific project.
 * If no explicit access rows exist for a project yet, all agents default to 'write'
 * so existing projects work out of the box; once any agent is explicitly assigned
 * or set to 'none', access is strictly enforced to authorized agents only.
 */
export function agentProjectRole(agentId: string, projectId: string): 'read' | 'write' | 'none' {
  const explicit = db.prepare('SELECT role FROM project_agent_access WHERE project_id=? AND agent_id=?').get(projectId, agentId) as { role: string } | undefined;
  if (explicit) return explicit.role as 'read' | 'write' | 'none';
  const anyExplicit = db.prepare("SELECT 1 FROM project_agent_access WHERE project_id=? AND role != 'none' LIMIT 1").get(projectId);
  return anyExplicit ? 'none' : 'write';
}

export function authorizedProjectIdsForAgent(agentId: string): string[] {
  const projects = db.prepare('SELECT id FROM projects').all() as { id: string }[];
  return projects.map((p) => p.id).filter((pid) => agentProjectRole(agentId, pid) !== 'none');
}

/** Projects this agent has been kept out of. */
export function closedProjectIdsForAgent(agentId: string): string[] {
  const projects = db.prepare('SELECT DISTINCT project_id AS id FROM project_agent_access').all() as { id: string }[];
  return projects.map((p) => p.id).filter((pid) => agentProjectRole(agentId, pid) === 'none');
}

/**
 * Backend-enforced access check before reading a memory scope.
 */
export function canReadScope(
  actor: { kind: 'owner' } | { kind: 'agent'; agentId: string } | { kind: 'mcp'; sharedOnly: boolean },
  scope: MemoryScope,
  target: { agentId?: string | null; projectId?: string | null } = {},
): boolean {
  if (actor.kind === 'owner') return true;
  if (actor.kind === 'mcp') {
    return scope === 'global' || scope === 'project' || (scope === 'core' && !target.agentId);
  }
  const policy = getMemoryPolicy('agent', actor.agentId);
  if (scope === 'global' || (scope === 'core' && !target.agentId)) return policy.readGlobal;
  if (scope === 'agent' || (scope === 'core' && target.agentId)) {
    // Hard isolation: agents can NEVER read another agent's private bank.
    if (target.agentId && target.agentId !== actor.agentId) return false;
    return policy.readAgent;
  }
  if (scope === 'project') {
    if (!target.projectId) return false;
    return agentProjectRole(actor.agentId, target.projectId) !== 'none';
  }
  if (scope === 'conversation') {
    if (target.projectId) return agentProjectRole(actor.agentId, target.projectId) !== 'none';
    if (target.agentId && target.agentId !== actor.agentId) return false;
    return policy.readAgent;
  }
  return false;
}

/**
 * Backend-enforced access check before writing or modifying a memory scope.
 */
export function canWriteScope(
  actor: { kind: 'owner' } | { kind: 'agent'; agentId: string } | { kind: 'mcp'; writeAllowed: boolean },
  scope: MemoryScope,
  target: { agentId?: string | null; projectId?: string | null } = {},
): boolean {
  if (actor.kind === 'owner') return true;
  if (actor.kind === 'mcp') {
    if (!actor.writeAllowed) return false;
    return scope === 'global' || scope === 'project';
  }
  const policy = getMemoryPolicy('agent', actor.agentId);
  if (scope === 'global') return policy.writeGlobal;
  if (scope === 'core') {
    if (target.agentId && target.agentId !== actor.agentId) return false;
    return policy.coreWrite;
  }
  if (scope === 'agent') {
    if (target.agentId && target.agentId !== actor.agentId) return false;
    return policy.writeAgent;
  }
  if (scope === 'project') {
    if (!target.projectId) return false;
    return agentProjectRole(actor.agentId, target.projectId) === 'write';
  }
  if (scope === 'conversation') {
    if (target.projectId) return agentProjectRole(actor.agentId, target.projectId) === 'write';
    if (target.agentId && target.agentId !== actor.agentId) return false;
    return policy.writeAgent;
  }
  return false;
}

export function isChatPrivate(chatId: string | null | undefined): boolean {
  if (!chatId) return false;
  const r = db.prepare('SELECT is_private FROM chats WHERE id=?').get(chatId) as { is_private?: number } | undefined;
  return Boolean(r?.is_private);
}

export function setChatPrivacy(chatId: string, isPrivate: boolean): void {
  db.prepare('UPDATE chats SET is_private=? WHERE id=?').run(isPrivate ? 1 : 0, chatId);
  hub.emit({ type: 'changed', what: 'memory' });
}

export function setChatProject(chatId: string, projectId: string | null): void {
  db.prepare('UPDATE chats SET project_id=? WHERE id=?').run(projectId, chatId);
  hub.emit({ type: 'changed', what: 'memory' });
}

export function getChatMemoryMeta(chatId: string): { isPrivate: boolean; projectId: string | null } {
  const r = db.prepare('SELECT is_private, project_id FROM chats WHERE id=?').get(chatId) as { is_private?: number; project_id?: string | null } | undefined;
  return { isPrivate: Boolean(r?.is_private), projectId: r?.project_id ?? null };
}
