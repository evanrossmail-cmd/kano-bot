import fs from 'node:fs';
import { config } from './config.js';
import { clearLiveForAgent, ensureMainChat, listAllChatsByAgent, listChats } from './chats.js';
import { db, deleteSetting, getSetting, now, setSetting } from './db.js';
import { hub } from './lib/hub.js';
import { newId, safeEqual, sha256 } from './lib/ids.js';
import { log } from './lib/log.js';
import { evictHermesClient } from './hermes/client.js';
import { profileChanged } from './hermes/gateway.js';
import { defaultSoul, deleteProfile, LOCAL_MODEL_KEY, profileNameFor, refreshPrompts, soulIntro, syncProfile, touchProfileEnv, writeSoul, readSoul } from './hermes/profiles.js';
import { agentUsesAuto, autoOptions, deleteAutoSettings, getAutoRoute, onAutoChanged, updateAutoRoute } from './auto-model.js';
import { effectiveAutonomy } from './policy.js';
import { AGENT_PRESETS, combinedDescription, combinedRole, combinedStarters, presetForRole, presetsByIds } from './presets.js';
import { forgetSpecialists, presetsOf, syncSpecialists } from './specialists.js';
import { AGENT_COLORS, AVATAR_SHAPES, type Agent, type AgentColor, type AvatarShape, type Chat, type Effort, type ExecTarget } from './types.js';

/** Hermes toolsets a new agent starts with. Nothing here can touch this Mac's files or shell. */
export const BASE_TOOLSETS = ['web', 'skills', 'todo', 'memory', 'session_search', 'delegation', 'cronjob', 'vision', 'kano'];
/** Added only when the owner grants an agent local execution, scoped to its workspace folder. */
export const LOCAL_TOOLSETS = ['terminal', 'file', 'code_execution'];
export const OPTIONAL_TOOLSETS = ['x_search', 'image_gen', 'tts', 'browser'];

type ToolSchemaProvider = (agent: Agent) => unknown[];
let toolSchemas: ToolSchemaProvider = () => [];
export const setToolSchemaProvider = (fn: ToolSchemaProvider) => { toolSchemas = fn; };

type SecretEnvProvider = (profile: string) => string[];
let secretEnvFor: SecretEnvProvider = () => [];
export const setSecretEnvProvider = (fn: SecretEnvProvider) => { secretEnvFor = fn; };

const specialistFields = (r: any): Pick<Agent, 'specialists' | 'starters'> => {
  const presets = presetsOf(r);
  const starters = combinedStarters(presets);
  return { specialists: presets.map((p) => p.id), ...(starters.length ? { starters } : {}) };
};

function toAgentWithChats(r: any, chats: Chat[]): Agent {
  const latest = chats.slice().sort((a, b) => b.lastActivityAt - a.lastActivityAt)[0];
  return {
    id: r.id, profile: r.profile, name: r.name, role: r.role, description: r.description,
    avatarShape: r.avatar_shape, avatarColor: r.avatar_color, isMain: !!r.is_main, pinned: !!r.pinned, sort: r.sort,
    provider: r.provider, model: r.model, effort: r.effort, execTarget: r.exec_target,
    voice: r.voice, voiceSpeed: r.voice_speed, voiceLanguage: r.voice_language,
    status: r.status, statusDetail: r.status_detail,
    activeChatId: r.active_chat_id && chats.some((c) => c.id === r.active_chat_id) ? r.active_chat_id : (chats.find((c) => c.kind === 'main')?.id ?? null),
    unread: chats.filter((c) => c.agentId === r.id && (c.kind === 'main' || c.kind === 'chat')).reduce((n, c) => n + c.unread, 0),
    lastPreview: latest?.lastPreview ?? null,
    lastActivityAt: latest?.lastActivityAt ?? r.updated_at,
    createdAt: r.created_at,
    autonomyMode: effectiveAutonomy(r.id).mode,
    autoModel: agentUsesAuto(r),
    ...specialistFields(r),
  };
}

/** Lightweight agent projection without querying chats — used on high-frequency bridge auth paths. */
function toAgentCore(r: any): Agent {
  return {
    id: r.id, profile: r.profile, name: r.name, role: r.role, description: r.description,
    avatarShape: r.avatar_shape, avatarColor: r.avatar_color, isMain: !!r.is_main, pinned: !!r.pinned, sort: r.sort,
    provider: r.provider, model: r.model, effort: r.effort, execTarget: r.exec_target,
    voice: r.voice, voiceSpeed: r.voice_speed, voiceLanguage: r.voice_language,
    status: r.status, statusDetail: r.status_detail,
    activeChatId: r.active_chat_id ?? null,
    unread: 0,
    lastPreview: null,
    lastActivityAt: r.updated_at,
    createdAt: r.created_at,
    autonomyMode: effectiveAutonomy(r.id).mode,
    autoModel: agentUsesAuto(r),
    ...specialistFields(r),
  };
}

export function toAgent(r: any): Agent {
  return toAgentWithChats(r, listChats(r.id));
}

export const getAgentRow = (id: string) => db.prepare('SELECT * FROM agents WHERE id=?').get(id) as any;
export const getAgent = (id: string): Agent | null => { const r = getAgentRow(id); return r ? toAgent(r) : null; };
/** Lightweight agent lookup without loading all chats or latest previews. */
export const getAgentCore = (id: string): Agent | null => { const r = getAgentRow(id); return r ? toAgentCore(r) : null; };
export const listAgentsCore = (): Agent[] =>
  (db.prepare('SELECT * FROM agents ORDER BY is_main DESC, pinned DESC, sort ASC, created_at ASC').all() as any[]).map(toAgentCore);
export const agentByProfile = (profile: string): Agent | null => { const r = db.prepare('SELECT * FROM agents WHERE profile=?').get(profile) as any; return r ? toAgent(r) : null; };

export function listAgentsAndChats(): { agents: Agent[]; chats: Record<string, Chat[]> } {
  const rows = db.prepare('SELECT * FROM agents ORDER BY is_main DESC, pinned DESC, sort ASC, created_at ASC').all() as any[];
  const byAgent = listAllChatsByAgent(rows.map((r) => r.id));
  const agents = rows.map((r) => toAgentWithChats(r, byAgent.get(r.id) ?? []));
  const chats: Record<string, Chat[]> = {};
  for (const a of agents) chats[a.id] = byAgent.get(a.id) ?? [];
  return { agents, chats };
}

export const listAgents = (): Agent[] => listAgentsAndChats().agents;
export const mainAgent = (): Agent | null => {
  const r = db.prepare('SELECT * FROM agents WHERE is_main=1 LIMIT 1').get() as any;
  return r ? toAgent(r) : null;
};
export const agentToolsets = (id: string): string[] => JSON.parse(getAgentRow(id)?.toolsets ?? '[]');

/** Resolves a bridge call to the agent whose profile holds this token. */
export function agentByBridgeToken(tokenValue: string, profile: string): Agent | null {
  const r = db.prepare('SELECT * FROM agents WHERE profile=?').get(profile) as any;
  if (!r || !r.bridge_token_hash) return null;
  return safeEqual(sha256(tokenValue), r.bridge_token_hash) ? toAgentCore(r) : null;
}

export function findAgentByName(name: string): Agent | null {
  const wanted = name.trim().toLowerCase().replace(/^@/, '');
  const all = listAgents();
  return all.find((a) => a.id === name) ?? all.find((a) => a.name.toLowerCase() === wanted) ?? all.find((a) => a.profile === wanted) ?? all.find((a) => a.name.toLowerCase().startsWith(wanted)) ?? null;
}

export function emitAgent(id: string) {
  const a = getAgent(id);
  if (a) hub.emit({ type: 'agent', agent: a });
}

function hashPick<T>(seed: string, list: readonly T[]): T {
  let h = 0x811c9dc5;
  for (const ch of seed) { h ^= ch.charCodeAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return list[h % list.length];
}

function effectiveToolsets(r: any): string[] {
  const stored: string[] = JSON.parse(r.toolsets || '[]');
  const set = new Set(stored.length ? stored : BASE_TOOLSETS);
  set.add('kano');
  set.add('clarify'); // question cards: ask the owner with tappable choices
  for (const t of LOCAL_TOOLSETS) { if (r.exec_target === 'local' || r.exec_target === 'host') set.add(t); else set.delete(t); }
  if (r.exec_target === 'host') set.add('computer_use'); else set.delete('computer_use');
  return [...set];
}

const ownerName = (): string => (db.prepare('SELECT name FROM owner WHERE id=1').get() as any)?.name ?? 'the owner';

/** Bring the Hermes profile in line with the agent row. Safe to call repeatedly. */
export async function provisionAgent(id: string, opts: { restoreSpecialists?: boolean } = {}): Promise<Agent> {
  const r = getAgentRow(id);
  if (!r) throw new Error('agent not found');
  // An agent matched by its role ("Coder") keeps that specialist from now on, even if the role is reworded later.
  if (!r.specialists && presetForRole(r.role)) {
    r.specialists = presetForRole(r.role)!.id;
    db.prepare('UPDATE agents SET specialists=? WHERE id=?').run(r.specialists, id);
  }
  try {
    const agent = toAgent(r);
    // With Auto on, the profile carries what it chose for schedules, which Hermes runs without asking Kanto.
    const route = agentUsesAuto(r) ? getAutoRoute(id) : null;
    const wrote = getSetting(`auto.wrote:${id}`, false); // so that a chain written by hand is never removed
    if (route?.fallbacks.length && !wrote) setSetting(`auto.wrote:${id}`, true);
    const secretEnv = secretEnvFor(r.profile);
    const res = await syncProfile(
      {
        profile: r.profile, name: r.name, role: r.role, provider: route?.primary.provider ?? r.provider, model: route?.primary.model ?? r.model, effort: r.effort,
        fallbacks: route?.fallbacks.length ? route.fallbacks : wrote ? [] : undefined,
        baseUrl: !route && r.provider === 'custom' ? getSetting<string | null>(`customBaseUrl:${r.id}`, null) : null,
        keyEnv: !route && r.provider === 'custom' && secretEnv.includes(LOCAL_MODEL_KEY) ? LOCAL_MODEL_KEY : null,
        toolsets: effectiveToolsets(r), execTarget: r.exec_target,
        honcho: getSetting('honcho.enabled', false) && getSetting('honcho.pluginInstalled', false),
        secretEnv, maxTurns: getSetting('limits.maxTurns', 60),
      },
      toolSchemas(agent),
      r.bridge_token_hash,
    );
    if (res.changed) {
      // Bump the profile's .env so Hermes sees a change even when only the plugin's tool list moved, then ask it to re-read now.
      touchProfileEnv(r.profile);
      void profileChanged(r.profile);
    }
    if (res.created) writeSoul(r.profile, defaultSoul(r.name, r.role, r.description, ownerName(), presetsOf(r)));
    const taught = syncSpecialists(r, { restore: res.created || opts.restoreSpecialists });
    if ((taught || opts.restoreSpecialists) && !res.created) await refreshPrompts(r.profile);
    const status = r.model || route ? 'ready' : 'needs_model';
    const detail = r.model || route ? null : 'Sign in to a provider, or choose a model for this agent.';
    db.prepare('UPDATE agents SET bridge_token_hash=?, status=?, status_detail=?, updated_at=? WHERE id=?').run(res.bridgeTokenHash, status, detail, now(), id);
  } catch (e: any) {
    log.error('agents', `provisioning ${r.profile} failed: ${e?.message ?? e}`);
    db.prepare("UPDATE agents SET status='error', status_detail=?, updated_at=? WHERE id=?").run(String(e?.message ?? e).slice(0, 400), now(), id);
  }
  emitAgent(id);
  return getAgent(id)!;
}

export interface AgentInput {
  name: string; role?: string; description?: string; avatarShape?: string; avatarColor?: string;
  provider?: string; model?: string; effort?: string; isMain?: boolean; pinned?: boolean; execTarget?: ExecTarget;
  /** Preset ids from presets.ts, main one first: they fill the role, description, effort, execution scope and toolsets that were not given. */
  specialists?: string[];
}

export async function createAgent(input: AgentInput): Promise<Agent> {
  const id = newId('agt');
  const presets = presetsByIds(input.specialists);
  const main = presets[0];
  const name = input.name.trim().slice(0, 40) || main?.role.slice(0, 40) || 'New agent';
  const profile = profileNameFor(name, (p) => !!db.prepare('SELECT 1 FROM agents WHERE profile=?').get(p));
  const hasMain = !!db.prepare('SELECT 1 FROM agents WHERE is_main=1').get();
  const template = db.prepare('SELECT provider, model, effort FROM agents WHERE is_main=1').get() as any;
  const count = (db.prepare('SELECT COUNT(*) n FROM agents').get() as any).n;
  const shape = AVATAR_SHAPES.includes(input.avatarShape as AvatarShape) ? input.avatarShape : main?.avatarShape ?? hashPick(id, AVATAR_SHAPES);
  const color = AGENT_COLORS.includes(input.avatarColor as AgentColor) ? input.avatarColor : main?.avatarColor ?? hashPick(id, AGENT_COLORS.filter((c) => c !== 'ink'));
  const role = input.role?.trim() || combinedRole(presets);
  const description = input.description?.trim() || combinedDescription(presets);
  const toolsets = [...new Set([...BASE_TOOLSETS, ...presets.flatMap((p) => p.extraToolsets)])];
  const effort = input.effort ?? highestEffort(presets) ?? template?.effort ?? 'medium';
  const execTarget = input.execTarget ?? (presets.some((p) => p.execTarget === 'local') ? 'local' : 'remote');
  db.prepare(
    `INSERT INTO agents(id,profile,name,role,description,avatar_shape,avatar_color,is_main,pinned,sort,provider,model,effort,exec_target,toolsets,specialists,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id, profile, name, role.slice(0, 80), description.slice(0, 600), shape, color,
    input.isMain && !hasMain ? 1 : 0, input.pinned ? 1 : 0, count,
    input.provider ?? template?.provider ?? '', input.model ?? template?.model ?? '', effort,
    execTarget, JSON.stringify(toolsets), presets.map((p) => p.id).join(','), now(), now(),
  );
  ensureMainChat(id);
  hub.emit({ type: 'roster' });
  refreshAutoRoutesSoon();
  return provisionAgent(id);
}

const EFFORTS: Effort[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'];
const effortRank = (e: string) => EFFORTS.indexOf(e as Effort);
const highestEffort = (list: { effort: string }[]): string | undefined => list.map((p) => p.effort).sort((a, b) => effortRank(b) - effortRank(a))[0];

export async function updateAgent(id: string, p: Partial<AgentInput> & { voice?: string; voiceSpeed?: number; voiceLanguage?: string; toolsets?: string[]; sort?: number; activeChatId?: string; customBaseUrl?: string | null }): Promise<Agent | null> {
  const r = getAgentRow(id);
  if (!r) return null;
  const set = (col: string, v: unknown) => db.prepare(`UPDATE agents SET ${col}=?, updated_at=? WHERE id=?`).run(v as any, now(), id);
  let reprovision = false;
  if (p.name !== undefined) set('name', p.name.trim().slice(0, 40) || r.name);
  if (p.role !== undefined) {
    set('role', p.role.slice(0, 80));
    if (!r.specialists && presetForRole(p.role)) reprovision = true; // now names a specialist: give it the handbook and habits
  }
  if (p.description !== undefined) set('description', p.description.slice(0, 600));
  if (p.avatarShape !== undefined && AVATAR_SHAPES.includes(p.avatarShape as AvatarShape)) set('avatar_shape', p.avatarShape);
  if (p.avatarColor !== undefined && AGENT_COLORS.includes(p.avatarColor as AgentColor)) set('avatar_color', p.avatarColor);
  if (p.pinned !== undefined) set('pinned', p.pinned ? 1 : 0);
  if (p.sort !== undefined) set('sort', p.sort);
  if (p.voice !== undefined) set('voice', String(p.voice).slice(0, 40));
  if (p.voiceSpeed !== undefined) set('voice_speed', Math.min(1.5, Math.max(0.7, Number(p.voiceSpeed) || 1)));
  if (p.voiceLanguage !== undefined) set('voice_language', String(p.voiceLanguage).slice(0, 12));
  if (p.activeChatId !== undefined) { set('active_chat_id', p.activeChatId); }
  if (p.provider !== undefined && p.provider !== r.provider) { set('provider', p.provider.slice(0, 60)); reprovision = true; }
  if (p.model !== undefined && p.model !== r.model) { set('model', p.model.slice(0, 120)); reprovision = true; }
  if (p.effort !== undefined && EFFORTS.includes(p.effort as Effort) && p.effort !== r.effort) { set('effort', p.effort); reprovision = true; }
  if (p.execTarget !== undefined && ['remote', 'local', 'host', 'none'].includes(p.execTarget) && p.execTarget !== r.exec_target) { set('exec_target', p.execTarget); reprovision = true; }
  if (p.toolsets !== undefined) { set('toolsets', JSON.stringify(p.toolsets.filter((t) => /^[a-z0-9_-]{1,40}$/.test(t)))); reprovision = true; }
  if (p.customBaseUrl !== undefined) { setSetting(`customBaseUrl:${id}`, p.customBaseUrl); reprovision = true; }
  if (reprovision) return provisionAgent(id);
  emitAgent(id);
  return getAgent(id);
}

/** Empty, or nothing but specialists' own words. */
const filledRole = (role: string) => !role.trim() || role.split(', ').every((r) => presetForRole(r));
const filledDescription = (text: string) => !AGENT_PRESETS.reduce((rest, p) => rest.replace(p.description, ''), text).trim();

/**
 * Set an existing agent up as these specialists, main one first, in place of the ones it had; an empty list makes it a
 * general agent. Its name, character, chats, memory and anything the owner wrote stay. It gains tools and effort but
 * never loses any, and it gets commands on this Mac only when `allowLocal` says the owner agreed to that.
 */
export async function applySpecialists(id: string, ids: string[], opts: { allowLocal?: boolean } = {}): Promise<Agent | null> {
  const r = getAgentRow(id);
  if (!r) return null;
  const next = presetsByIds(ids);
  // Only words Kanto filled in follow the specialists; the owner's own stay.
  const role = next.length && filledRole(r.role) ? combinedRole(next) : r.role;
  const description = next.length && filledDescription(r.description) ? combinedDescription(next) : r.description;
  const stored: string[] = JSON.parse(r.toolsets || '[]');
  const extra = next.flatMap((p) => p.extraToolsets);
  // An empty list means the standard set, so extras are added to that.
  const toolsets = extra.length ? [...new Set([...(stored.length ? stored : BASE_TOOLSETS), ...extra])] : stored;
  const effort = highestEffort([...next, r]);
  const execTarget = opts.allowLocal && next.some((p) => p.execTarget === 'local') && !['local', 'host'].includes(r.exec_target) ? 'local' : r.exec_target;
  const soul = readSoul(r.profile);
  const intro = soulIntro(r.name, r.role, r.description, ownerName());
  if (soul.includes(intro)) writeSoul(r.profile, soul.replace(intro, () => soulIntro(r.name, role, description, ownerName())));
  db.prepare('UPDATE agents SET specialists=?, role=?, description=?, toolsets=?, effort=?, exec_target=?, updated_at=? WHERE id=?')
    .run(next.map((p) => p.id).join(',') || 'none', role, description, JSON.stringify(toolsets), effort, execTarget, now(), id);
  return provisionAgent(id, { restoreSpecialists: true });
}

export async function deleteAgent(id: string): Promise<boolean> {
  const r = getAgentRow(id);
  if (!r || r.is_main) return false;
  deleteAutoSettings(id);
  const ownedChats = (db.prepare('SELECT id FROM chats WHERE agent_id=?').all(id) as { id: string }[]).map((c) => c.id);
  const attachPaths = ownedChats.length
    ? (db.prepare('SELECT path FROM attachments WHERE chat_id IN (SELECT value FROM json_each(?))').all(JSON.stringify(ownedChats)) as { path: string }[]).map((a) => a.path)
    : [];
  db.transaction(() => {
    for (const cid of ownedChats) {
      db.prepare('DELETE FROM rows_fts WHERE chat_id=?').run(cid);
      db.prepare('DELETE FROM notifications WHERE chat_id=?').run(cid);
      db.prepare('DELETE FROM email_drafts WHERE chat_id=?').run(cid);
      db.prepare('DELETE FROM approvals WHERE chat_id=?').run(cid);
      db.prepare("DELETE FROM links WHERE (from_type='chat' AND from_id=?) OR (to_type='chat' AND to_id=?)").run(cid, cid);
    }
    db.prepare('DELETE FROM screens WHERE agent_id=?').run(id);
    db.prepare('DELETE FROM takeovers WHERE agent_id=?').run(id);
    db.prepare('DELETE FROM rules WHERE agent_id=?').run(id);
    db.prepare('DELETE FROM approvals WHERE agent_id=?').run(id);
    db.prepare('DELETE FROM notifications WHERE agent_id=?').run(id);
    db.prepare('DELETE FROM routine_runs_seen WHERE agent_id=?').run(id);
    db.prepare('DELETE FROM routine_scripts WHERE agent_id=?').run(id);
    db.prepare("DELETE FROM facts WHERE scope='agent' AND agent_id=?").run(id);
    db.prepare('DELETE FROM budgets WHERE agent_id=?').run(id);
    db.prepare('UPDATE goals SET agent_id=NULL WHERE agent_id=?').run(id);
    deleteSetting(`customBaseUrl:${id}`);
    forgetSpecialists(id);
    deleteSetting(`memory.rendered:${id}`);
    db.prepare('DELETE FROM agents WHERE id=?').run(id);
  })();
  for (const p of attachPaths) { try { fs.unlinkSync(p); } catch { /* already gone */ } }
  clearLiveForAgent(id);
  evictHermesClient(r.profile);
  hub.emit({ type: 'roster' });
  await deleteProfile(r.profile);
  return true;
}

export function setMainAgent(id: string) {
  if (!getAgentRow(id)) return;
  db.prepare('UPDATE agents SET is_main = (id = ?)').run(id);
  hub.emit({ type: 'roster' });
}

export const agentSoul = {
  read: (a: Agent) => readSoul(a.profile),
  /** Resolves once open chats will use the new text from their next message. */
  write: async (a: Agent, text: string) => { writeSoul(a.profile, text); await refreshPrompts(a.profile); },
};

/** Re-sync every profile (boot, plugin update, secret or memory provider change). */
/** Work out again what Auto agents' schedules run on, and write it where it changed. Called when anything it depends on may have. */
export async function refreshAutoRoutes(): Promise<void> {
  for (const a of listAgentsCore()) {
    const options = agentUsesAuto(a) ? await autoOptions(a) : [];
    if (updateAutoRoute(a, options)) await provisionAgent(a.id);
  }
}

let autoTimer: NodeJS.Timeout | null = null;
let autoStarted = false;
/** Soon rather than now: one change often comes with others, and the wait lets them share a pass. */
export function refreshAutoRoutesSoon(delayMs = 3_000) {
  if (!autoStarted) return;
  if (autoTimer) clearTimeout(autoTimer);
  autoTimer = setTimeout(() => {
    autoTimer = null;
    refreshAutoRoutes().catch((e: any) => log.warn('auto-model', `schedules: ${e?.message ?? e}`)).finally(() => { if (!autoTimer) refreshAutoRoutesSoon(10 * 60_000); }); // allowances run down and reset
  }, delayMs);
  autoTimer.unref();
}
export function startAutoRoutes() {
  autoStarted = true;
  onAutoChanged.push(() => refreshAutoRoutesSoon());
  refreshAutoRoutesSoon(1_000);
}
export function stopAutoRoutes() { autoStarted = false; if (autoTimer) clearTimeout(autoTimer); }

export async function provisionAll(): Promise<void> {
  for (const a of db.prepare('SELECT id FROM agents').all() as any[]) await provisionAgent(a.id);
}

/** In test mode a new install points its first agent at the scripted test model so it works with no credentials. */
export const defaultModel = () => (config.testMode ? { provider: 'custom', model: 'kano-scripted-test' } : { provider: '', model: '' });
