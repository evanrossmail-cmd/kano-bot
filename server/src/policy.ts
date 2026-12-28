import { appendRow, getRow, patchRow } from './chats.js';
import { db, deleteSetting, getSetting, now, setSetting } from './db.js';
import { hermes } from './hermes/cli.js';
import { HermesError, hermesClient } from './hermes/client.js';
import { hub } from './lib/hub.js';
import { newId, payloadHash } from './lib/ids.js';
import { log } from './lib/log.js';
import { clearApprovalNotice, notify } from './notifications.js';
import type { Agent, Approval, ApprovalChoice, AutonomyMode, AutonomyProfile, AutonomyState, CardBody, CategoryPermission, Chat, Rule, ToolCategory } from './types.js';

/**
 * Permissions. One engine decides for every tool call, whoever started the work
 * (chat, voice, routine, card, another agent): the kano-bridge plugin asks here
 * before Hermes runs any tool, and Hermes's own terminal approval requests are
 * checked against the same autonomy settings and standing rules.
 *
 * Precedence:
 *   1. Global Pause -> ALWAYS block
 *   2. Explicit standing rule (agent > global, deny > allow on ties)
 *   3. Tool category override (agent > global: allow / ask / deny)
 *   4. Autonomy preset (agent > global: full_auto / workspace_auto / ask)
 *   5. One-time payload-bound approval
 */
export type Risk = 'read' | 'internal' | 'external-send' | 'destructive' | 'purchase' | 'secret' | 'access';
/** Shell commands that could wipe or stop a machine. They need the owner's approval everywhere except in Full Auto. */
export const DESTRUCTIVE_COMMAND = /\brm\s+(?:-\S+\s+)*-[a-z]*r[a-z]*\s+(?:-\S+\s+)*["']?(?:\/|~\/?|\$\{?HOME\}?\/?)\*?["']?(?=\s|$|[;&|])|\bmkfs\b|\bdiskutil\s+(?:\S+\s+)?erase|\bdd\s+if=|\bshutdown\b|\breboot\b|\bpoweroff\b|:\(\)\s*\{|\bchmod\s+-R\s+0?00\b|>\s*\/dev\/(?:sd|nvme|r?disk)/i;
/** Kanto's own shell tools report such a command as 'destructive'; Hermes's terminal sends the command itself. */
const SHELL_TOOLS = ['computer_shell', 'device_exec'];
const ASK: Risk[] = ['external-send', 'destructive', 'purchase', 'secret', 'access'];
const WORKSPACE_AUTO_CATEGORIES: ToolCategory[] = ['terminal', 'files', 'computer', 'web', 'vault'];
const WORKSPACE_AUTO_ASK_RISKS: Risk[] = ['external-send', 'purchase', 'secret', 'access'];

export const TOOL_CATEGORIES: ToolCategory[] = ['terminal', 'files', 'computer', 'web', 'apps', 'vault'];
const AUTONOMY_MODES: AutonomyMode[] = ['ask', 'workspace_auto', 'full_auto'];
const CATEGORY_PERMS: CategoryPermission[] = ['inherit', 'allow', 'ask', 'deny'];

export interface ToolPolicy {
  risk: Risk;
  /** Stable properties of the call that standing rules can match on, e.g. { toolkit: 'gmail' }. */
  facets?: Record<string, string>;
  /** What the owner is shown: the exact action. */
  title: string;
  detail: string;
  /** The payload the approval is bound to (already free of secret values). */
  payload: unknown;
}

// ---------- autonomy presets & category toggles ----------
const DEFAULT_AUTONOMY: AutonomyProfile = { mode: 'ask', categories: {} };

export function normalizeAutonomyProfile(raw: unknown): AutonomyProfile {
  const obj = raw && typeof raw === 'object' ? (raw as any) : {};
  const mode: AutonomyMode = AUTONOMY_MODES.includes(obj.mode) ? obj.mode : 'ask';
  const categories: Partial<Record<ToolCategory, CategoryPermission>> = {};
  if (obj.categories && typeof obj.categories === 'object') {
    for (const cat of TOOL_CATEGORIES) {
      const v = obj.categories[cat];
      if (CATEGORY_PERMS.includes(v) && v !== 'inherit') categories[cat] = v;
    }
  }
  return { mode, categories };
}

export function getGlobalAutonomy(): AutonomyProfile {
  return normalizeAutonomyProfile(getSetting('autonomy.global', DEFAULT_AUTONOMY));
}

export function setGlobalAutonomy(profile: Partial<AutonomyProfile>): AutonomyProfile {
  const cur = getGlobalAutonomy();
  const next = normalizeAutonomyProfile({
    mode: profile.mode ?? cur.mode,
    categories: profile.categories !== undefined ? profile.categories : cur.categories,
  });
  setSetting('autonomy.global', next);
  hub.emit({ type: 'changed', what: 'autonomy' });
  hub.emit({ type: 'changed', what: 'rules' });
  hub.emit({ type: 'roster' });
  return next;
}

export function getAgentAutonomy(agentId: string): AutonomyProfile | null {
  const stored = getSetting<AutonomyProfile | null>(`autonomy.agent:${agentId}`, null);
  return stored ? normalizeAutonomyProfile(stored) : null;
}

export function setAgentAutonomy(agentId: string, profile: Partial<AutonomyProfile> | null): AutonomyProfile | null {
  if (profile === null) {
    deleteSetting(`autonomy.agent:${agentId}`);
  } else {
    const cur = getAgentAutonomy(agentId) ?? getGlobalAutonomy();
    const next = normalizeAutonomyProfile({
      mode: profile.mode ?? cur.mode,
      categories: profile.categories !== undefined ? profile.categories : cur.categories,
    });
    setSetting(`autonomy.agent:${agentId}`, next);
  }
  hub.emit({ type: 'changed', what: 'autonomy', agentId });
  hub.emit({ type: 'changed', what: 'rules', agentId });
  hub.emit({ type: 'roster' });
  return getAgentAutonomy(agentId);
}

export function effectiveAutonomy(agentId: string): AutonomyProfile {
  const global = getGlobalAutonomy();
  const agent = getAgentAutonomy(agentId);
  if (!agent) return global;
  return {
    mode: agent.mode,
    categories: { ...global.categories, ...agent.categories },
  };
}

export function autonomyState(agentIds: string[]): AutonomyState {
  const global = getGlobalAutonomy();
  const agents: Record<string, AutonomyProfile | null> = {};
  const effective: Record<string, AutonomyProfile> = {};
  for (const id of agentIds) {
    agents[id] = getAgentAutonomy(id);
    effective[id] = effectiveAutonomy(id);
  }
  return { global, agents, effective };
}

export function toolCategory(tool: string): ToolCategory {
  const t = tool.toLowerCase();
  if (t === 'terminal' || t === 'bash' || t === 'shell' || t === 'code_execution' || t.startsWith('execute_') || t === 'device_exec' || t.startsWith('sandbox_') || t.startsWith('forge_')) return 'terminal';
  if (t.startsWith('computer_') || t.startsWith('your_mac_') || t === 'computer_use' || t.startsWith('browser') || t === 'device_handoff' || t === 'devices_list' || t.startsWith('mac_clipboard_') || t === 'mac_active_context') return 'computer';
  if (t.startsWith('vault_') || t.startsWith('memory_') || t.startsWith('brain_') || t.includes('remember') || t.includes('forget') || t.includes('recall') || t === 'find_vault_login' || t === 'get_owner_profile' || t === 'list_secrets') return 'vault';
  if (t.includes('file') || t === 'patch' || t.startsWith('edit_') || t.startsWith('write_') || t.startsWith('read_') || t === 'inspect_attachment' || t === 'export_file' || t.startsWith('mac_finder_') || t.startsWith('mac_spotlight_') || t === 'local_watch_manage') return 'files';
  if (t.startsWith('mcp_') || t.startsWith('mac_') || t.includes('playbook') || t === 'generate_image') return 'apps';
  if (t.startsWith('web_') || t === 'x_search' || t.startsWith('fetch_') || t.includes('search') || t === 'deep_research' || t.includes('watcher')) return 'web';
  return 'apps';
}

function resolveCategoryPermission(agentId: string, category: ToolCategory): CategoryPermission {
  const agent = getAgentAutonomy(agentId);
  if (agent?.categories?.[category] && agent.categories[category] !== 'inherit') return agent.categories[category]!;
  const global = getGlobalAutonomy();
  if (global.categories?.[category] && global.categories[category] !== 'inherit') return global.categories[category]!;
  return 'inherit';
}

// ---------- global pause ----------
export const pauseState = () => ({ paused: getSetting('paused', false), reason: getSetting<string | null>('pauseReason', null) });

export async function setPaused(paused: boolean, reason: string | null) {
  setSetting('paused', paused);
  setSetting('pauseReason', paused ? reason : null);
  hub.emit({ type: 'pause', paused, reason: paused ? reason : null });
  // Hermes's own emergency stop also holds cron dispatch and new gateway turns.
  const r = await hermes(paused ? ['pause', ...(reason ? ['--reason', reason] : [])] : ['resume'], { timeoutMs: 30_000 });
  if (r.code !== 0) log.warn('policy', `hermes ${paused ? 'pause' : 'resume'} exited ${r.code}: ${(r.stderr || r.stdout).trim().slice(-200)}`);
}

// ---------- standing rules ----------
const toRule = (r: any): Rule => ({ id: r.id, agentId: r.agent_id, tool: r.tool, match: r.match ? JSON.parse(r.match) : null, effect: r.effect, note: r.note, createdAt: r.created_at, source: r.source });
let rulesCache: Rule[] | null = null;
hub.subscribe((ev) => {
  if ((ev.type === 'changed' && (ev.what === 'rules' || ev.what === 'autonomy')) || ev.type === 'roster') rulesCache = null;
});
export const listRules = (): Rule[] => {
  if (!rulesCache) rulesCache = (db.prepare('SELECT * FROM rules ORDER BY created_at DESC').all() as any[]).map(toRule);
  return rulesCache;
};

export function addRule(r: { agentId: string | null; tool: string; match: Record<string, string> | null; effect: Rule['effect']; note?: string; source?: Rule['source'] }): Rule {
  const id = newId('rule');
  db.prepare('INSERT INTO rules(id,agent_id,tool,match,effect,note,source,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, r.agentId, r.tool, r.match && Object.keys(r.match).length ? JSON.stringify(r.match) : null, r.effect, r.note ?? '', r.source ?? 'owner', now());
  rulesCache = null;
  hub.emit({ type: 'changed', what: 'rules' });
  return toRule(db.prepare('SELECT * FROM rules WHERE id=?').get(id));
}
export function deleteRule(id: string) {
  db.prepare('DELETE FROM rules WHERE id=?').run(id);
  rulesCache = null;
  hub.emit({ type: 'changed', what: 'rules' });
}

/** Most specific matching rule: agent-specific before global, constrained before unconstrained; deny beats allow on ties. */
function matchRule(agentId: string, tool: string, facets: Record<string, string>): Rule | null {
  const candidates = listRules().filter((r) => (r.agentId === null || r.agentId === agentId) && (r.tool === tool || r.tool === '*' || (r.tool.endsWith('*') && tool.startsWith(r.tool.slice(0, -1)))));
  const matching = candidates.filter((r) => !r.match || Object.entries(r.match).every(([k, v]) => facets[k] !== undefined && (facets[k] === v || (v.startsWith('*') && facets[k].endsWith(v.slice(1))))));
  const score = (r: Rule) => (r.agentId ? 4 : 0) + (r.match ? 2 : 0) + (r.tool === tool ? 1 : 0) + (r.effect === 'deny' ? 0.5 : 0);
  return matching.sort((a, b) => score(b) - score(a))[0] ?? null;
}

/** Unified policy evaluation for a tool call, combining standing rules, category permissions, and autonomy preset. */
export function evaluatePolicy(agentId: string, tool: string, risk: Risk, facets: Record<string, string> = {}): { action: 'allow' | 'ask' | 'deny'; reason?: string } {
  const rule = matchRule(agentId, tool, facets);
  if (rule?.effect === 'deny') return { action: 'deny', reason: rule.note ? `standing rule (${rule.note})` : 'standing rule' };
  if (rule?.effect === 'ask') return { action: 'ask', reason: 'standing rule' };
  if (rule?.effect === 'allow') return { action: 'allow', reason: 'standing rule' };

  const cat = toolCategory(tool);
  const catPerm = resolveCategoryPermission(agentId, cat);
  if (catPerm === 'deny') return { action: 'deny', reason: `${cat} permissions set to deny` };
  if (catPerm === 'allow') return { action: 'allow', reason: `${cat} permissions set to always allow` };
  if (catPerm === 'ask') return { action: 'ask', reason: `${cat} permissions set to ask` };

  const eff = effectiveAutonomy(agentId);
  if (eff.mode === 'full_auto') return { action: 'allow', reason: 'Full Auto autonomy' };
  if (eff.mode === 'workspace_auto') {
    const wipes = facets.command !== undefined ? DESTRUCTIVE_COMMAND.test(facets.command) : risk === 'destructive' && SHELL_TOOLS.includes(tool);
    if (wipes) return { action: 'ask', reason: 'this command could wipe or stop a machine' };
    if (WORKSPACE_AUTO_CATEGORIES.includes(cat) && !WORKSPACE_AUTO_ASK_RISKS.includes(risk)) {
      return { action: 'allow', reason: 'Workspace Auto autonomy' };
    }
  }
  return ASK.includes(risk) ? { action: 'ask' } : { action: 'allow' };
}

// ---------- decisions ----------
export interface Decision { action: 'allow' | 'block' | 'approve'; message?: string; ruleKey?: string }

interface Pending { tool: string; hash: string; policy: ToolPolicy; agentId: string; at: number }
const PENDING_TTL_MS = 15 * 60_000;
/** Queued Kanto tool calls each Hermes session is currently asking approval for. */
const pendingBySession = new Map<string, Pending[]>();

function prunePending(ts: number) {
  for (const [sid, list] of pendingBySession.entries()) {
    const kept = list.filter((p) => ts - p.at < PENDING_TTL_MS);
    if (kept.length) pendingBySession.set(sid, kept);
    else pendingBySession.delete(sid);
  }
}

/** What Hermes is given to show, and gives back with its approval request. */
const approvalText = (p: ToolPolicy) => `${p.title}\n${p.detail}`.slice(0, 900);
/** Hermes names the tool as "<device_exec> (plugin approval rule)". */
const named = (command: string | undefined, tool: string) => new RegExp(`(^|[^A-Za-z0-9_])${tool.replace(/[^A-Za-z0-9_]/g, '\\$&')}([^A-Za-z0-9_]|$)`).test(command ?? '');

export function decide(agent: Agent, sessionId: string, tool: string, policy: ToolPolicy | null): Decision {
  const p = pauseState();
  if (p.paused) return { action: 'block', message: `Kanto Bot is paused by the owner${p.reason ? ` (${p.reason})` : ''}. Nothing was run. Stop here and tell the owner you will continue when they resume.` };
  const facets = policy?.facets ?? {};
  const evalResult = evaluatePolicy(agent.id, tool, policy?.risk ?? 'read', facets);
  if (evalResult.action === 'deny') return { action: 'block', message: `The owner has blocked ${tool}${evalResult.reason ? ` (${evalResult.reason})` : ''}. Do not try another route to the same result.` };
  if (!policy) return { action: 'allow' }; // a Hermes built-in tool: Hermes's own dangerous-command approval still applies (and is checked by handleHermesApproval)
  if (evalResult.action === 'allow') return { action: 'allow' };
  const hash = payloadHash({ tool, payload: policy.payload });
  if (hasUnusedApproval(agent.id, tool, hash)) return { action: 'allow' };
  const ts = now();
  prunePending(ts);
  const queue = pendingBySession.get(sessionId) ?? [];
  queue.push({ tool, hash, policy, agentId: agent.id, at: ts });
  if (queue.length > 20) queue.shift();
  pendingBySession.set(sessionId, queue);
  return { action: 'approve', message: approvalText(policy), ruleKey: `kano:${tool}:${hash.slice(0, 24)}` };
}

const hasUnusedApproval = (agentId: string, tool: string, hash: string) =>
  !!db.prepare("SELECT 1 FROM approvals WHERE agent_id=? AND tool=? AND payload_hash=? AND status IN ('allowed','always') AND consumed=0 AND created_at > ?").get(agentId, tool, hash, now() - 3600_000);

/**
 * Called by the tool executor immediately before a risky action runs. Even if
 * Hermes's gate was satisfied some other way, the action only proceeds when a
 * standing rule / autonomy preset covers it or an approval for exactly this payload exists.
 */
export function authorize(agent: Agent, tool: string, policy: ToolPolicy): { ok: true } | { ok: false; message: string } {
  if (pauseState().paused) return { ok: false, message: 'Kanto Bot is paused by the owner.' };
  const evalResult = evaluatePolicy(agent.id, tool, policy.risk, policy.facets ?? {});
  if (evalResult.action === 'deny') return { ok: false, message: `Blocked: ${evalResult.reason ?? 'not permitted'}.` };
  if (evalResult.action === 'allow') return { ok: true };
  const hash = payloadHash({ tool, payload: policy.payload });
  const row = db.prepare("SELECT id FROM approvals WHERE agent_id=? AND tool=? AND payload_hash=? AND status IN ('allowed','always') AND consumed=0 AND created_at > ? ORDER BY created_at DESC").get(agent.id, tool, hash, now() - 3600_000) as any;
  if (!row) return { ok: false, message: 'This exact action has not been approved by the owner. If the details changed after approval, approval must be requested again.' };
  db.prepare('UPDATE approvals SET consumed=1 WHERE id=?').run(row.id);
  return { ok: true };
}

/** Marks a one-time approval as used (for tools Hermes runs itself, where Kanto only sees the result). */
export function consumeApproval(agent: Agent, tool: string, payload: unknown) {
  db.prepare("UPDATE approvals SET consumed=1 WHERE agent_id=? AND tool=? AND payload_hash=? AND status IN ('allowed','always') AND consumed=0").run(agent.id, tool, payloadHash({ tool, payload }));
}

// ---------- approvals ----------
const toApproval = (r: any): Approval => ({
  id: r.id, runId: r.run_id, chatId: r.chat_id, agentId: r.agent_id, tool: r.tool, title: r.title, detail: r.detail,
  payload: JSON.parse(r.payload), payloadHash: r.payload_hash, status: r.status, createdAt: r.created_at, resolvedAt: r.resolved_at,
});
export const listApprovals = (status?: string): Approval[] =>
  (db.prepare(`SELECT * FROM approvals ${status ? 'WHERE status=?' : ''} ORDER BY created_at DESC LIMIT 200`).all(...(status ? [status] : [])) as any[]).map(toApproval);

/**
 * Check whether an incoming Hermes approval request (e.g. built-in terminal command)
 * should be automatically allowed or denied based on the agent's autonomy preset,
 * category permissions, or standing rules. Returns null when human confirmation is needed.
 */
export function autoDecisionForHermesApproval(
  ctx: { agent: Agent; sessionId: string },
  ev: { command?: string; description?: string },
): { action: 'allow' | 'deny'; reason: string } | null {
  if (pauseState().paused) return { action: 'deny', reason: 'Kanto Bot is paused by the owner' };
  const queue = pendingBySession.get(ctx.sessionId);
  if (queue?.length && /plugin approval rule/.test(ev.command ?? '')) {
    // Kanto plugin approval already ran through decide(); do not bypass it here.
    return null;
  }
  const facets: Record<string, string> = {};
  if (ev.command) facets.command = ev.command;
  const evalResult = evaluatePolicy(ctx.agent.id, 'terminal', 'destructive', facets);
  if (evalResult.action === 'allow') return { action: 'allow', reason: evalResult.reason ?? 'autonomy settings' };
  if (evalResult.action === 'deny') return { action: 'deny', reason: evalResult.reason ?? 'standing rule' };
  return null;
}

/** Record an auto-handled Hermes approval in the approvals audit table (without blocking UI). */
export function recordAutoApproval(
  ctx: { run: { id: string }; chat: Chat; agent: Agent },
  ev: { prompt_id: string; execution_generation: number; command?: string; description?: string },
  status: 'allowed' | 'denied',
  reason: string,
) {
  const existing = db.prepare('SELECT 1 FROM approvals WHERE hermes_prompt_id=?').get(ev.prompt_id);
  if (existing) return;
  const ts = now();
  const id = newId('apr');
  const title = ev.description ? `Run a command (${ev.description})` : 'Run a command';
  const detail = ev.command ?? '';
  const payload = { command: detail, flagged: ev.description ?? '', autoReason: reason };
  db.prepare('INSERT INTO approvals(id,run_id,chat_id,agent_id,row_seq,tool,title,detail,payload,payload_hash,facets,status,hermes_prompt_id,hermes_generation,created_at,resolved_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, ctx.run.id, ctx.chat.id, ctx.agent.id, null, 'terminal', title, detail, JSON.stringify(payload), null, null, status, ev.prompt_id, ev.execution_generation, ts, ts);
}

/** Hermes reported that a run is waiting on a human decision: show the card. */
export function openApproval(ctx: { run: { id: string }; chat: Chat; agent: Agent; sessionId: string }, ev: { prompt_id: string; execution_generation: number; command?: string; description?: string; choices?: string[] }): Approval {
  const existing = db.prepare('SELECT * FROM approvals WHERE hermes_prompt_id=?').get(ev.prompt_id) as any;
  if (existing) return toApproval(existing);
  const ts = now();
  prunePending(ts);
  const queue = pendingBySession.get(ctx.sessionId);
  let pending: Pending | undefined;
  if (queue?.length && /plugin approval rule/.test(ev.command ?? '')) {
    // Several calls to one tool can wait at once, or an earlier one can have ended without asking. The text Hermes
    // repeats back says which call this is, so the card never shows one action while another is approved.
    const flat = (t: string) => t.replace(/\s+/g, ' ').trim();
    const asked = flat(ev.description ?? '');
    const same = queue.findIndex((p) => named(ev.command, p.tool) && asked !== '' && flat(approvalText(p.policy)) === asked);
    const idx = same >= 0 ? same : queue.findIndex((p) => named(ev.command, p.tool));
    if (idx >= 0) {
      [pending] = queue.splice(idx, 1);
      if (!queue.length) pendingBySession.delete(ctx.sessionId);
    }
  }
  const isKanto = !!pending;
  const id = newId('apr');
  const tool = isKanto ? pending!.tool : 'terminal';
  const title = isKanto ? pending!.policy.title : (ev.description ? `Run a command (${ev.description})` : 'Run a command');
  const detail = isKanto ? pending!.policy.detail : (ev.command ?? '');
  const payload = isKanto ? pending!.policy.payload : { command: ev.command ?? '', flagged: ev.description ?? '' };
  const hash = isKanto ? pending!.hash : null;
  const choices: ApprovalChoice[] = isKanto ? ['once', 'always', 'deny'] : ((ev.choices ?? ['once', 'deny']).filter((c) => ['once', 'session', 'always', 'deny'].includes(c)) as ApprovalChoice[]);
  const card: CardBody = { type: 'card', card: 'approval', approvalId: id, title, detail, tool, payload, payloadHash: hash, choices, status: 'pending', runId: ctx.run.id };
  const row = appendRow(ctx.chat.id, 'card', card, { unread: true });
  db.prepare('INSERT INTO approvals(id,run_id,chat_id,agent_id,row_seq,tool,title,detail,payload,payload_hash,facets,status,hermes_prompt_id,hermes_generation,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, ctx.run.id, ctx.chat.id, ctx.agent.id, row.seq, tool, title, detail, JSON.stringify(payload), hash, isKanto && pending!.policy.facets ? JSON.stringify(pending!.policy.facets) : null, 'pending', ev.prompt_id, ev.execution_generation, ts);
  notify({
    kind: 'approval',
    title: `${ctx.agent.name} needs approval`,
    text: title,
    agentId: ctx.agent.id,
    chatId: ctx.chat.id,
    category: 'kano.approval',
    metadata: { approvalId: id },
  });
  return toApproval(db.prepare('SELECT * FROM approvals WHERE id=?').get(id));
}

/** In-process waiters for interactive approvals triggered outside Hermes (e.g. Antigravity MCP tools). */
const localApprovalWaiters = new Map<string, (choice: ApprovalChoice | 'expired') => void>();

/**
 * Opens an interactive approval card in chat for a non-Hermes runtime (e.g. Antigravity MCP)
 * and waits until the owner clicks Allow once / Always allow / Deny, the run ends, or timeout elapses.
 */
export function requestInteractiveApproval(
  ctx: { run: { id: string } | null; chat: Chat; agent: Agent },
  tool: string,
  policy: ToolPolicy,
  timeoutMs = 5 * 60_000,
): Promise<ApprovalChoice | 'expired'> {
  const id = newId('apr');
  const ts = now();
  const hash = payloadHash({ tool, payload: policy.payload });
  const choices: ApprovalChoice[] = ['once', 'always', 'deny'];
  const runId = ctx.run?.id ?? `local:${id}`;
  const card: CardBody = {
    type: 'card',
    card: 'approval',
    approvalId: id,
    title: policy.title,
    detail: policy.detail,
    tool,
    payload: policy.payload,
    payloadHash: hash,
    choices,
    status: 'pending',
    runId,
  };
  const row = appendRow(ctx.chat.id, 'card', card, { unread: true });
  db.prepare('INSERT INTO approvals(id,run_id,chat_id,agent_id,row_seq,tool,title,detail,payload,payload_hash,facets,status,hermes_prompt_id,hermes_generation,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, runId, ctx.chat.id, ctx.agent.id, row.seq, tool, policy.title, policy.detail, JSON.stringify(policy.payload), hash, policy.facets ? JSON.stringify(policy.facets) : null, 'pending', `local:${id}`, 0, ts);
  notify({
    kind: 'approval',
    title: `${ctx.agent.name} needs approval`,
    text: policy.title,
    agentId: ctx.agent.id,
    chatId: ctx.chat.id,
    category: 'kano.approval',
    metadata: { approvalId: id, tool, choices },
  });
  return new Promise((resolve) => {
    const finish = (choice: ApprovalChoice | 'expired') => {
      clearTimeout(timer);
      localApprovalWaiters.delete(id);
      resolve(choice);
    };
    const timer = setTimeout(() => {
      setApprovalStatus(id, 'expired');
      hub.emit({ type: 'changed', what: 'notifications' });
      finish('expired');
    }, timeoutMs);
    timer.unref?.();
    localApprovalWaiters.set(id, finish);
  });
}

function setApprovalStatus(id: string, status: Approval['status']) {
  const r = db.prepare('SELECT * FROM approvals WHERE id=?').get(id) as any;
  if (!r) return;
  db.prepare('UPDATE approvals SET status=?, resolved_at=? WHERE id=?').run(status, now(), id);
  clearApprovalNotice(id);
  if (r.row_seq != null && getRow(r.chat_id, r.row_seq)) patchRow<Extract<CardBody, { card: 'approval' }>>(r.chat_id, r.row_seq, (b) => ({ ...b, status }));
}

export async function resolveApproval(id: string, choice: ApprovalChoice, profileOf: (agentId: string) => string | null, hermesRunOf: (runId: string) => string | null): Promise<{ ok: boolean; error?: string }> {
  const r = db.prepare('SELECT * FROM approvals WHERE id=?').get(id) as any;
  if (!r) return { ok: false, error: 'not found' };
  if (r.status !== 'pending') return { ok: false, error: `already ${r.status}` };
  const kano = !!r.payload_hash;
  const isLocal = String(r.hermes_prompt_id ?? '').startsWith('local:');
  const status: Approval['status'] = choice === 'deny' ? 'denied' : choice === 'always' ? 'always' : 'allowed';

  if (isLocal) {
    const waiter = localApprovalWaiters.get(id);
    if (!waiter) {
      setApprovalStatus(id, 'expired');
      return { ok: false, error: 'This approval request is no longer waiting.' };
    }
    const claimed = db.prepare("UPDATE approvals SET status=?, consumed=1 WHERE id=? AND status='pending'").run(status, id);
    if (claimed.changes !== 1) return { ok: false, error: 'already resolved' };
    setApprovalStatus(id, status);
    if (choice === 'always' && kano) {
      const facets = r.facets ? (JSON.parse(r.facets) as Record<string, string>) : null;
      addRule({ agentId: r.agent_id, tool: r.tool, match: facets, effect: 'allow', note: `From approval: ${r.title}`.slice(0, 160), source: 'approval' });
    }
    waiter(choice);
    hub.emit({ type: 'changed', what: 'notifications' });
    return { ok: true };
  }

  const profile = profileOf(r.agent_id);
  const hermesRun = hermesRunOf(r.run_id);
  if (!profile || !hermesRun) { setApprovalStatus(id, 'expired'); return { ok: false, error: 'The run this approval belonged to is no longer active.' }; }
  // For Kanto tools Hermes is always told "once": Kanto, not a Hermes allowlist, remembers standing rules,
  // and the executor re-checks the payload hash, so "always" can never cover a different payload.
  const hermesChoice = choice === 'deny' ? 'deny' : kano ? 'once' : choice;
  // Atomically claim the pending approval before releasing it to Hermes so double-clicks cannot race.
  const claimed = db.prepare("UPDATE approvals SET status=? WHERE id=? AND status='pending'").run(status, id);
  if (claimed.changes !== 1) return { ok: false, error: 'already resolved' };
  try {
    await hermesClient(profile).approve(hermesRun, { request_id: r.hermes_prompt_id, execution_generation: r.hermes_generation, choice: hermesChoice });
  } catch (e: any) {
    db.prepare("UPDATE approvals SET status='pending' WHERE id=? AND status=?").run(id, status);
    if (e instanceof HermesError && (e.status === 409 || e.status === 404)) { setApprovalStatus(id, 'expired'); return { ok: false, error: 'This request is no longer waiting (it expired or the run ended).' }; }
    return { ok: false, error: String(e?.message ?? e) };
  }
  setApprovalStatus(id, status);
  if (choice === 'always' && kano) {
    const facets = r.facets ? (JSON.parse(r.facets) as Record<string, string>) : null;
    addRule({ agentId: r.agent_id, tool: r.tool, match: facets, effect: 'allow', note: `From approval: ${r.title}`.slice(0, 160), source: 'approval' });
  }
  hub.emit({ type: 'changed', what: 'notifications' });
  return { ok: true };
}

/** A run ended or was cancelled: anything it was still waiting on can no longer be answered. */
export function expireApprovalsForRun(runId: string) {
  for (const r of db.prepare("SELECT id FROM approvals WHERE run_id=? AND status='pending'").all(runId) as any[]) {
    setApprovalStatus(r.id, 'expired');
    localApprovalWaiters.get(r.id)?.('expired');
  }
}
