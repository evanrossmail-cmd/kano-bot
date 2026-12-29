import { getAgent, getAgentCore, listAgents, updateAgent } from './agents.js';
import { appendRow, getRow, patchRow } from './chats.js';
import { computerState } from './computer.js';
import { config } from './config.js';
import { grantsFor, listConnections, setGrants } from './connections.js';
import { db } from './db.js';
import { hermesInstalled, hermesPin, hermesVersion } from './hermes/cli.js';
import { gateway } from './hermes/gateway.js';
import { OWNER, recordChange } from './history.js';
import { integrationConfigured, integrationStatuses } from './integrations.js';
import { diagnosticError, diagnosticText } from './lib/diagnostic-text.js';
import { hub } from './lib/hub.js';
import { newId } from './lib/ids.js';
import { getMcpServer, listMcpServers, updateMcpServer } from './mcp-client.js';
import { agentUsesAuto, autoOptions, autoState, getAutoConfig, getAutoRoute, setAgentAuto, setAutoConfig } from './auto-model.js';
import { assignProviderModel, listModelProviders } from './model-providers.js';
import { getNotificationPreferences, setNotificationPreferences } from './notifications.js';
import { effectiveAutonomy, getAgentAutonomy, getGlobalAutonomy, listRules, pauseState, setAgentAutonomy, setGlobalAutonomy, TOOL_CATEGORIES } from './policy.js';
import { getRoutine, routineRevision, setRoutineModel } from './routines.js';
import { listBudgets, saveBudget } from './usage.js';
import type { ModelGoal, Agent, AutonomyMode, AutonomyProfile, CardBody, CategoryPermission, Effort, NotificationPreferences, SettingsChange, SettingsChangeLine, SettingsChangeTab, ToolCategory } from './types.js';

/**
 * Kanto's settings as an agent sees them. Agents can read a summary of every
 * settings area so they can explain what is set up and what is missing, and can
 * propose a change as a card. Nothing an agent proposes takes effect until the
 * owner applies the card: the change is stored on the card server-side, and the
 * apply route reads it from there, never from the request.
 *
 * Nothing here returns a key, token, password, header or environment value.
 */

export const SETTINGS_SECTIONS = ['overview', 'agents', 'models', 'permissions', 'connections', 'platform', 'computer', 'usage', 'notifications', 'about'] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

type SettingsCard = Extract<CardBody, { card: 'settings_change' }>;

const MODE_LABEL: Record<AutonomyMode, string> = { ask: 'Ask first', workspace_auto: 'Workspace auto', full_auto: 'Full auto' };
const MODE_RANK: Record<AutonomyMode, number> = { ask: 0, workspace_auto: 1, full_auto: 2 };
const EFFORTS: Effort[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'];
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Any outside call (Hermes, Composio, a version check) gets this long before its section reports it could not be read. */
async function within<T>(ms: number, p: Promise<T>): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p, new Promise<never>((_, rej) => { t = setTimeout(() => rej(new Error('timed out')), ms); })]);
  } finally { if (t) clearTimeout(t); }
}
const errText = (e: unknown) => diagnosticError(e).slice(0, 200);

// ---------- resolving agents ----------
/** 'self', an id, an exact name or a profile name. Deliberately no prefix matching: these decide who gets access. */
export function resolveAgentRef(ref: string, self: Agent): Agent {
  const r = ref.trim();
  if (!r || r.toLowerCase() === 'self' || r.toLowerCase() === 'me') return self;
  const wanted = r.toLowerCase().replace(/^@/, '');
  const all = listAgents();
  const found = all.find((a) => a.id === r) ?? all.find((a) => a.name.toLowerCase() === wanted) ?? all.find((a) => a.profile === wanted);
  if (!found) throw new Error(`There is no agent called "${r}". The agents are: ${all.map((a) => a.name).join(', ')}.`);
  return found;
}
const agentName = (id: string | null) => (id ? getAgent(id)?.name ?? 'a removed agent' : 'every agent');
const names = (ids: string[]) => (ids.length ? ids.map((id) => agentName(id)).join(', ') : 'nobody');

// ---------- reading ----------
function agentsSection() {
  return listAgents().map((a) => ({
    id: a.id, name: a.name, role: a.role, isMain: a.isMain, status: a.status, statusDetail: a.statusDetail ? diagnosticText(a.statusDetail) : null,
    modelChoice: a.autoModel ? 'auto (Kanto chooses for each message)' : 'fixed', provider: a.provider, model: a.model, effort: a.effort, autonomy: MODE_LABEL[effectiveAutonomy(a.id).mode],
  }));
}

async function autoSection() {
  const main = listAgents().find((a) => a.isMain) ?? null;
  const s = autoState(listAgents(), main ? await autoOptions(main) : [], main);
  return {
    ...s.config, paidTodayUsd: s.paidTodayUsd,
    providers: s.providers.map(({ slug, billing, usable, note, usedPercent }) => ({ slug, billing, usable, note, usedPercent })),
    wouldChooseNow: Object.fromEntries(Object.entries(s.examples).map(([level, p]) => [level, p ? `${p.provider}/${p.model}` : null])),
    schedulesUse: Object.fromEntries(listAgents().filter((a) => a.autoModel).map((a) => [a.name, getAutoRoute(a.id)])),
  };
}

async function modelsSection() {
  const auto = await autoSection();
  try {
    const o = await within(8000, listModelProviders(false));
    return {
      providers: o.providers.map((p) => ({
        slug: p.slug, name: p.name, linked: p.authenticated, models: p.models.slice(0, 25), moreModels: Math.max(0, p.models.length - 25),
        howToLink: p.authenticated ? null : (p.setupHint ?? (p.oauthSupported ? 'Sign in under Settings → Models & AI.' : 'Add a key under Settings → Models & AI.')),
        usedBy: p.agentsUsing.map((a) => `${a.name} (${a.model})`),
      })),
      agents: o.agents.map((a) => ({ id: a.id, name: a.name, auto: !!getAgentCore(a.id)?.autoModel, provider: a.provider, model: a.model, status: a.status })),
      auto,
      ...(o.hermesReachable ? {} : { note: `The model list could not be read from Hermes: ${diagnosticText(o.hermesError ?? 'unreachable')}` }),
    };
  } catch (e) {
    return { providers: null, error: `Model providers could not be read: ${errText(e)}`, agents: agentsSection().map(({ id, name, provider, model, status }) => ({ id, name, provider, model, status })), auto };
  }
}

function permissionsSection(self: Agent) {
  const p = pauseState();
  const global = getGlobalAutonomy();
  const describe = (prof: AutonomyProfile) => ({ mode: prof.mode, modeLabel: MODE_LABEL[prof.mode], categories: prof.categories });
  return {
    paused: p.paused, pauseReason: p.reason,
    modes: { ask: 'Every risky action waits for the owner.', workspace_auto: 'Terminal, files, computer, web and notes run without asking; sending, buying, secrets and access still ask.', full_auto: 'Nothing asks except where a rule or category says so.' },
    categories: TOOL_CATEGORIES,
    global: describe(global),
    agents: listAgents().map((a) => ({ id: a.id, name: a.name, override: getAgentAutonomy(a.id) ? describe(getAgentAutonomy(a.id)!) : null, effective: describe(effectiveAutonomy(a.id)) })),
    standingRules: listRules().filter((r) => r.agentId === null || r.agentId === self.id).slice(0, 40).map((r) => ({ tool: r.tool, effect: r.effect, agent: agentName(r.agentId) })),
  };
}

async function connectionsSection(self: Agent) {
  const mcp = listMcpServers().map((s) => ({
    id: s.id, name: s.name, transport: s.transport, enabled: s.enabled,
    usableBy: s.agentIds.length ? names(s.agentIds) : 'every agent', youCanUse: s.enabled && (!s.agentIds.length || s.agentIds.includes(self.id)),
    tools: s.cachedTools.length,
  }));
  if (!(await integrationConfigured('composio'))) {
    return { connectedApps: { switchedOn: false, note: 'Connected apps are not switched on. The owner adds the Composio key under Settings → Models & AI → Platform keys.' }, mcpServers: mcp };
  }
  try {
    const conns = await within(8000, listConnections());
    return {
      connectedApps: {
        switchedOn: true,
        apps: conns.map((c) => ({ toolkit: c.toolkit, name: c.toolkitName, status: c.status, account: c.account, usableBy: names(c.agentIds), youCanUse: c.agentIds.includes(self.id) })),
      },
      mcpServers: mcp,
    };
  } catch (e) {
    return { connectedApps: { switchedOn: true, error: `Connected apps could not be listed: ${errText(e)}` }, mcpServers: mcp };
  }
}

async function platformSection() {
  return (await integrationStatuses()).map((i) => ({ id: i.id, name: i.name, purpose: i.purpose, required: i.required, configured: i.configured, health: i.health, detail: i.detail ? diagnosticText(i.detail) : null }));
}

async function computerSection() {
  try {
    const s = await within(6000, computerState());
    return { provider: s.providerLabel, status: s.status, billed: s.billed, setup: s.setup ? { title: s.setup.title, detail: s.setup.detail } : null, resources: s.resources, idleSuspendMinutes: s.idleSuspendMinutes };
  } catch (e) { return { error: `The computer's state could not be read: ${errText(e)}` }; }
}

function usageSection() {
  return { budgets: listBudgets().map((b) => ({ id: b.id, for: agentName(b.agentId), period: b.period, limitUsd: b.limitUsd, spentUsd: Math.round(b.spentUsd * 100) / 100, warnAt: b.warnAt, action: b.action, state: b.state })) };
}

let versionCache: { at: number; version: string | null; commit: string | null } | null = null;
async function aboutSection() {
  if (!versionCache || !versionCache.version || Date.now() - versionCache.at > 10 * 60_000) {
    const v = hermesInstalled() ? await within(5000, hermesVersion()).catch(() => ({ version: null, commit: null })) : { version: null, commit: null };
    versionCache = { at: Date.now(), ...v };
  }
  const pin = hermesPin();
  const g = gateway.status();
  const commit = versionCache.commit;
  return {
    kano: { version: config.version, testMode: config.testMode, timezone: config.timezone },
    hermes: {
      installed: hermesInstalled(), version: versionCache.version, pinnedTag: pin.tag,
      matchesPin: !!commit && (pin.commit.startsWith(commit) || commit.startsWith(pin.commit)), gateway: g.state, gatewayDetail: g.detail ? diagnosticText(g.detail) : null,
    },
  };
}

/** What needs the owner's attention, each with where it is fixed. Cheap checks only. */
async function overview(self: Agent) {
  const issues: { area: SettingsSection; issue: string; fix: string }[] = [];
  const p = pauseState();
  if (p.paused) issues.push({ area: 'permissions', issue: `Kanto is paused${p.reason ? ` (${p.reason})` : ''}; every agent action is blocked.`, fix: 'The owner resumes it from the pause switch.' });
  for (const a of listAgents()) {
    // The agent's most recent finished run, if it failed in the last day.
    const last = db.prepare(`SELECT r.status, r.error, r.ended_at FROM runs r JOIN chats c ON c.id=r.chat_id
      WHERE r.agent_id=? AND c.is_private=0 AND r.status IN ('completed','failed') ORDER BY r.ended_at DESC LIMIT 1`).get(a.id) as { status: string; error: string | null; ended_at: number } | undefined;
    if (last?.status === 'failed' && Date.now() - last.ended_at < 24 * 3600_000) {
      const detail = a.id === self.id && last.error ? ': ' + diagnosticText(last.error, 300) : '';
      issues.push({ area: 'models', issue: `${a.name}'s last run failed (${a.provider}/${a.model})${detail}`, fix: a.id === self.id ? 'Check kano_diagnostics for recent errors and possible fixes.' : 'Ask that agent to check kano_diagnostics.' });
    }
    if (a.status === 'needs_model') issues.push({ area: 'models', issue: `${a.name} has no working model.`, fix: 'Link a provider and pick a model (propose_settings_change kind agent_model once a provider is linked).' });
    if (a.status === 'error') issues.push({ area: 'agents', issue: `${a.name} is in an error state: ${diagnosticText(a.statusDetail ?? 'unknown')}.`, fix: 'Check Settings → Advanced → Runtime.' });
  }
  for (const i of await platformSection()) {
    if (i.required && !i.configured) issues.push({ area: 'platform', issue: `${i.name} is not set up (${i.purpose}).`, fix: 'The owner adds its key under Settings → Models & AI → Platform keys.' });
    else if (i.configured && i.health === 'error') issues.push({ area: 'platform', issue: `${i.name} reports a problem: ${i.detail}`, fix: 'The owner checks the key under Settings → Models & AI → Platform keys.' });
  }
  for (const b of listBudgets()) if (b.state !== 'ok') issues.push({ area: 'usage', issue: `The ${b.period}ly budget for ${agentName(b.agentId)} is ${b.state} ($${b.spentUsd.toFixed(2)} of $${b.limitUsd}).`, fix: b.action === 'stop' ? 'Work stops at the limit until the owner raises it.' : 'It only warns.' });
  const about = await aboutSection();
  if (about.hermes.gateway !== 'running') issues.push({ area: 'about', issue: `The Hermes gateway is ${about.hermes.gateway}.`, fix: 'Settings → Advanced → Runtime can restart it.' });
  if (about.hermes.installed && about.hermes.version && !about.hermes.matchesPin) issues.push({ area: 'about', issue: 'The installed Hermes does not match the version Kanto is pinned to.', fix: 'Settings → Advanced → Runtime.' });
  return {
    you: { id: self.id, name: self.name, provider: self.provider, model: self.model, autonomy: MODE_LABEL[effectiveAutonomy(self.id).mode] },
    agents: listAgents().length,
    paused: p.paused,
    globalAutonomy: MODE_LABEL[getGlobalAutonomy().mode],
    autoModels: getAutoConfig().enabled ? `on (${getAutoConfig().goal})` : 'off',
    connectedAppsSwitchedOn: await integrationConfigured('composio'),
    mcpServers: listMcpServers().length,
    budgets: listBudgets().length,
    quietHours: (() => { const n = getNotificationPreferences(); return n.quietHoursEnabled ? `${n.quietStart}–${n.quietEnd}` : 'off'; })(),
    kanoVersion: about.kano.version,
    needsAttention: issues,
    sections: SETTINGS_SECTIONS.filter((s) => s !== 'overview'),
  };
}

export async function readSettings(section: SettingsSection, self: Agent): Promise<unknown> {
  switch (section) {
    case 'overview': return overview(self);
    case 'agents': return { agents: agentsSection() };
    case 'models': return modelsSection();
    case 'permissions': return permissionsSection(self);
    case 'connections': return connectionsSection(self);
    case 'platform': return { keys: await platformSection(), note: 'Only whether each key is present and working is shown, never the key.' };
    case 'computer': return computerSection();
    case 'usage': return usageSection();
    case 'notifications': return getNotificationPreferences();
    case 'about': return aboutSection();
  }
}

// ---------- proposing ----------
/** What the agent asks for, before agent names are resolved and values checked. */
export type SettingsChangeInput =
  | { kind: 'autonomy'; target: string; mode?: AutonomyMode; categories?: Partial<Record<ToolCategory, CategoryPermission>>; reset?: boolean }
  | { kind: 'agent_model'; agent: string; provider: string; model: string; effort?: Effort }
  | { kind: 'routine_model'; routine_id: string; revision: string; binding: 'pin_current' | 'inherit' }
  | { kind: 'auto_model'; agent: string; enabled?: boolean; goal?: ModelGoal; allow_paid?: boolean; paid_daily_usd?: number }
  | { kind: 'app_access'; toolkit: string; agents: string[]; access: 'grant' | 'revoke' }
  | { kind: 'mcp_access'; server: string; agents: string[]; access: 'grant' | 'revoke' }
  | { kind: 'budget'; scope: 'all' | 'agent'; agent?: string; period: 'day' | 'month'; limit_usd: number; warn_at?: number; action: 'warn' | 'stop' }
  | { kind: 'notifications'; prefs: Partial<NotificationPreferences> };

interface Plan { change: SettingsChange; title: string; lines: SettingsChangeLine[]; elevates: boolean; tab: SettingsChangeTab; key: string }

const permLabel = (v: CategoryPermission | undefined) => (!v || v === 'inherit' ? 'default' : v === 'allow' ? 'allow' : v === 'ask' ? 'ask' : 'deny');
const onOff = (b: boolean) => (b ? 'on' : 'off');

const categoryLabel = (k: ToolCategory) => `${k[0].toUpperCase()}${k.slice(1)} tools`;

/** How much an agent may do with one kind of tool before it has to ask. "Ask" stops even reads, so following the preset is looser. */
function freedom(p: AutonomyProfile, k: ToolCategory): number {
  const v = p.categories[k];
  if (v === 'deny') return 0;
  if (v === 'ask') return 1;
  return v === 'allow' ? 5 : 2 + MODE_RANK[p.mode];
}
const moreFreedom = (before: AutonomyProfile, after: AutonomyProfile) =>
  MODE_RANK[after.mode] > MODE_RANK[before.mode] || TOOL_CATEGORIES.some((k) => freedom(after, k) > freedom(before, k));

function autonomyTargetProfile(target: string): { cur: AutonomyProfile; own: AutonomyProfile | null; label: string } {
  if (target === 'global') return { cur: getGlobalAutonomy(), own: getGlobalAutonomy(), label: 'every agent (default)' };
  return { cur: effectiveAutonomy(target), own: getAgentAutonomy(target), label: agentName(target) };
}

/** Categories the target ends up with: its own overrides plus the patch, without 'inherit' entries. */
function mergedCategories(own: AutonomyProfile | null, patch: Partial<Record<ToolCategory, CategoryPermission>>) {
  const out: Partial<Record<ToolCategory, CategoryPermission>> = { ...(own?.categories ?? {}) };
  for (const [k, v] of Object.entries(patch) as [ToolCategory, CategoryPermission][]) {
    if (v === 'inherit') delete out[k]; else out[k] = v;
  }
  return out;
}

/** Check the exact job in the proposing agent's profile both when preparing
 * the card and when applying it. A pin can only use that agent's own model. */
async function routineModelTarget(agentId: string, id: string, revision: string, pin: boolean) {
  const own = getAgentCore(agentId);
  if (!own) throw new Error('That agent no longer exists.');
  // With Auto on, its schedules run on what Auto chose for them.
  const agent = { ...own, ...(agentUsesAuto(own) ? getAutoRoute(own.id)?.primary : null) };
  const routine = await getRoutine(agent, id);
  if (!routine) throw new Error('Scheduled routine not found for this agent.');
  if (routineRevision(routine) !== revision) throw new Error('The routine changed. Use inspect_routine again before proposing a model.');
  if (routine.noAgent) throw new Error('This script-only routine does not use a model.');
  if (routine.execution || routine.manualRunPending) throw new Error('Wait for the active or pending run to finish first.');
  if (pauseState().paused) throw new Error('Kanto is paused by the owner.');
  if (pin && (!agent.model.trim() || !agent.provider.trim() || ['auto', 'antigravity', 'claude-code'].includes(agent.provider)
    || diagnosticText(agent.model) !== agent.model || diagnosticText(agent.provider) !== agent.provider)) {
    throw new Error('Choose a model with a linked Hermes provider for this agent in Settings → Models & AI first.');
  }
  const model = pin ? agent.model : null;
  const provider = pin ? agent.provider : null;
  if (routine.modelOverride === model && routine.providerOverride === provider) throw new Error('The routine already uses that model setting.');
  return { agent, routine, model, provider };
}

async function plan(input: SettingsChangeInput, self: Agent): Promise<Plan> {
  switch (input.kind) {
    case 'routine_model': {
      const { routine: r, model, provider } = await routineModelTarget(self.id, input.routine_id, input.revision, input.binding === 'pin_current');
      const defaults = 'Follow scheduler defaults';
      const before = r.modelOverride || r.providerOverride
        ? diagnosticText(`${r.providerOverride || 'Default provider'}/${r.modelOverride || 'default model'}`) : defaults;
      return {
        change: { kind: 'routine_model', agentId: self.id, routineId: r.id, revision: input.revision, model, provider },
        title: `Change the model for “${diagnosticText(r.name, 100)}”`,
        lines: [{ label: `${self.name} · ${r.id}`, before, after: model ? `Pin to ${provider}/${model}` : defaults }],
        elevates: false, tab: 'models', key: `routine_model:${r.id}`,
      };
    }
    case 'autonomy': {
      const target = input.target.trim().toLowerCase() === 'global' ? 'global' : resolveAgentRef(input.target, self).id;
      if (input.reset && target === 'global') throw new Error('Only an agent\'s own override can be reset; the global setting is the default everything else falls back to.');
      if (!input.reset && !input.mode && !input.categories) throw new Error('Say what to change: mode, categories, or reset.');
      for (const k of Object.keys(input.categories ?? {})) if (!TOOL_CATEGORIES.includes(k as ToolCategory)) throw new Error(`"${k}" is not a tool category. The categories are: ${TOOL_CATEGORIES.join(', ')}.`);
      const { cur, own, label } = autonomyTargetProfile(target);
      const lines: SettingsChangeLine[] = [];
      let elevates = false;
      if (input.reset) {
        const after = getGlobalAutonomy();
        if (!own) throw new Error(`${label} already follows the global setting.`);
        lines.push({ label: 'Autonomy', before: `${MODE_LABEL[cur.mode]} (own setting)`, after: `${MODE_LABEL[after.mode]} (follows global)` });
        // The agent's own limits go too, so the owner has to see each one that changes.
        for (const k of TOOL_CATEGORIES) {
          const [was, will] = [cur.categories[k], after.categories[k]];
          if (was !== will) lines.push({ label: categoryLabel(k), before: permLabel(was), after: permLabel(will) });
        }
        elevates = moreFreedom(cur, after);
      } else {
        if (input.mode && input.mode !== cur.mode) lines.push({ label: 'Autonomy', before: MODE_LABEL[cur.mode], after: MODE_LABEL[input.mode] });
        for (const [k, v] of Object.entries(input.categories ?? {}) as [ToolCategory, CategoryPermission][]) {
          const before = own?.categories?.[k];
          if ((before ?? 'inherit') === v) continue;
          lines.push({ label: categoryLabel(k), before: permLabel(before), after: permLabel(v) });
          if (v === 'allow') elevates = true;
        }
        const merged = input.categories ? mergedCategories(own, input.categories) : own?.categories ?? {};
        const after = { mode: input.mode ?? cur.mode, categories: target === 'global' ? merged : { ...getGlobalAutonomy().categories, ...merged } };
        elevates ||= moreFreedom(cur, after);
      }
      if (!lines.length) throw new Error(`${label} already has that setting; nothing would change.`);
      const change: SettingsChange = { kind: 'autonomy', target, ...(input.mode ? { mode: input.mode } : {}), ...(input.categories ? { categories: input.categories } : {}), ...(input.reset ? { reset: true } : {}) };
      return { change, title: target === 'global' ? 'Change permissions for every agent' : `Change ${label}'s permissions`, lines, elevates, tab: 'permissions', key: `autonomy:${target}` };
    }
    case 'agent_model': {
      const targets = input.agent.trim().toLowerCase() === 'all' ? listAgents() : [resolveAgentRef(input.agent, self)];
      const provider = input.provider.trim();
      const model = input.model.trim();
      if (!provider || !model) throw new Error('Give both a provider and a model.');
      if (input.effort && !EFFORTS.includes(input.effort)) throw new Error(`Effort must be one of ${EFFORTS.join(', ')}.`);
      try {
        const o = await within(8000, listModelProviders(false));
        if (o.hermesReachable) {
          const p = o.providers.find((x) => x.slug === provider);
          if (!p) throw new Error(`"${provider}" is not a provider Kanto knows. Linked providers: ${o.providers.filter((x) => x.authenticated).map((x) => x.slug).join(', ') || 'none yet'}.`);
          if (!p.authenticated) throw new Error(`${p.name} is not linked yet, so no agent can use it. The owner links it under Settings → Models & AI first.`);
          if (p.models.length && !p.models.includes(model)) throw new Error(`${p.name} has no model "${model}". Some it does have: ${p.models.slice(0, 15).join(', ')}.`);
        }
      } catch (e) { if (!/timed out/.test(errText(e))) throw e; }
      const lines = targets.map((a) => ({ label: `${a.name}'s model`, before: `${a.provider}/${a.model}${input.effort ? ` · ${a.effort}` : ''}`, after: `${provider}/${model}${input.effort ? ` · ${input.effort}` : ''}` }))
        .filter((l) => l.before !== l.after);
      if (!lines.length) throw new Error('That is already the model in use; nothing would change.');
      return { change: { kind: 'agent_model', agentIds: targets.map((a) => a.id), provider, model, ...(input.effort ? { effort: input.effort } : {}) }, title: targets.length > 1 ? `Switch every agent to ${model}` : `Switch ${targets[0].name} to ${model}`, lines, elevates: false, tab: 'models', key: `model:${targets.map((a) => a.id).join(',')}` };
    }
    case 'auto_model': {
      const who = input.agent.trim().toLowerCase();
      if (who !== 'global') {
        if (input.enabled === undefined) throw new Error('For an agent, say whether Auto is enabled. The goal and the spending limit are the same for everyone: use agent "global".');
        const targets = who === 'all' ? listAgents() : [resolveAgentRef(input.agent, self)];
        if (!input.enabled && targets.some((a) => !a.model)) throw new Error('An agent without a model of its own needs Auto. Propose an agent_model for it instead.');
        const lines = targets.filter((a) => !!a.autoModel !== input.enabled).map((a) => ({ label: `${a.name}: Kanto chooses the model`, before: onOff(!!a.autoModel), after: input.enabled ? 'on' : `off (${a.provider}/${a.model})` }));
        if (!lines.length) throw new Error('It is already set that way; nothing would change.');
        return { change: { kind: 'auto_model', agentIds: targets.map((a) => a.id), enabled: input.enabled }, title: `${input.enabled ? 'Let Kanto choose' : 'Stop Kanto choosing'} the model for ${targets.length > 1 ? 'every agent' : targets[0].name}`, lines, elevates: false, tab: 'models', key: `auto:${targets.map((a) => a.id).join(',')}` };
      }
      const cur = getAutoConfig();
      const next = { enabled: input.enabled ?? cur.enabled, goal: input.goal ?? cur.goal, allowPaid: input.allow_paid ?? cur.allowPaid, paidDailyUsd: input.paid_daily_usd ?? cur.paidDailyUsd };
      const goals = { save: 'save money', balanced: 'balanced', best: 'best quality' };
      const lines: SettingsChangeLine[] = [];
      if (next.enabled !== cur.enabled) lines.push({ label: 'Kanto chooses the model (default for agents)', before: onOff(cur.enabled), after: onOff(next.enabled) });
      if (next.goal !== cur.goal) lines.push({ label: 'Goal', before: goals[cur.goal], after: goals[next.goal] });
      if (next.allowPaid !== cur.allowPaid) lines.push({ label: 'May use providers billed per use', before: onOff(cur.allowPaid), after: onOff(next.allowPaid) });
      if (next.paidDailyUsd !== cur.paidDailyUsd) lines.push({ label: 'Most to spend on those in a day', before: `$${cur.paidDailyUsd}`, after: `$${next.paidDailyUsd}` });
      if (!lines.length) throw new Error('It is already set that way; nothing would change.');
      const spendsMore = (next.allowPaid && !cur.allowPaid) || (next.allowPaid && next.paidDailyUsd > cur.paidDailyUsd);
      return { change: { kind: 'auto_model', agentIds: null, enabled: input.enabled, goal: input.goal, allowPaid: input.allow_paid, paidDailyUsd: input.paid_daily_usd }, title: 'Change how Kanto chooses models', lines, elevates: spendsMore, tab: 'models', key: 'auto' };
    }
    case 'app_access': {
      const toolkit = input.toolkit.toLowerCase().replace(/[^a-z0-9_-]/g, '');
      if (!toolkit) throw new Error('Name the app by its short name, e.g. gmail.');
      const ids = [...new Set(input.agents.map((r) => resolveAgentRef(r, self).id))];
      if (!ids.length) throw new Error('Name at least one agent.');
      const cur = grantsFor(toolkit);
      const next = input.access === 'grant' ? [...new Set([...cur, ...ids])] : cur.filter((id) => !ids.includes(id));
      if (next.length === cur.length && next.every((id) => cur.includes(id))) throw new Error('Those agents already have that access; nothing would change.');
      return { change: { kind: 'app_access', toolkit, agentIds: ids, access: input.access }, title: `${input.access === 'grant' ? 'Let' : 'Stop'} ${names(ids)} ${input.access === 'grant' ? 'use' : 'using'} ${toolkit}`, lines: [{ label: `Who can use ${toolkit}`, before: names(cur), after: names(next) }], elevates: input.access === 'grant', tab: 'apps', key: `app:${toolkit}` };
    }
    case 'mcp_access': {
      const server = getMcpServer(input.server.trim());
      if (!server) throw new Error(`There is no MCP server called "${input.server}". Servers: ${listMcpServers().map((s) => s.name).join(', ') || 'none'}.`);
      const ids = [...new Set(input.agents.map((r) => resolveAgentRef(r, self).id))];
      if (!ids.length) throw new Error('Name at least one agent.');
      const all = listAgents().map((a) => a.id);
      const cur = server.agentIds.length ? server.agentIds : all;
      const next = input.access === 'grant' ? [...new Set([...cur, ...ids])] : cur.filter((id) => !ids.includes(id));
      if (!next.length) throw new Error('That would leave no agent able to use this server. The owner turns the server off in Settings → MCP Servers instead.');
      if (next.length === cur.length && next.every((id) => cur.includes(id))) throw new Error('Those agents already have that access; nothing would change.');
      const label = (l: string[]) => (server.agentIds.length === 0 && l === cur ? 'every agent' : names(l));
      return { change: { kind: 'mcp_access', serverId: server.id, agentIds: ids, access: input.access }, title: `${input.access === 'grant' ? 'Let' : 'Stop'} ${names(ids)} ${input.access === 'grant' ? 'use' : 'using'} the ${server.name} MCP server`, lines: [{ label: `Who can use ${server.name}`, before: label(cur), after: names(next) }], elevates: input.access === 'grant', tab: 'mcp', key: `mcp:${server.id}` };
    }
    case 'budget': {
      if (!(input.limit_usd > 0) || input.limit_usd > 100_000) throw new Error('A budget needs an amount above $0 and at most $100,000.');
      const agentId = input.scope === 'agent' ? resolveAgentRef(input.agent ?? 'self', self).id : null;
      const warnAt = Math.min(1, Math.max(0.1, input.warn_at ?? 0.8));
      return {
        change: { kind: 'budget', scope: input.scope, agentId, period: input.period, limitUsd: Math.round(input.limit_usd * 100) / 100, warnAt, action: input.action },
        title: `Add a ${input.period}ly budget for ${agentName(agentId)}`,
        lines: [{ label: 'Budget', before: 'none', after: `$${input.limit_usd} a ${input.period}, warn at ${Math.round(warnAt * 100)}%, then ${input.action === 'stop' ? 'stop work' : 'only warn'}` }],
        elevates: false, tab: 'usage', key: `budget:${agentId ?? 'all'}:${input.period}`,
      };
    }
    case 'notifications': {
      const cur = getNotificationPreferences();
      const lines: SettingsChangeLine[] = [];
      const prefs: Partial<NotificationPreferences> = {};
      for (const [k, v] of Object.entries(input.prefs) as [keyof NotificationPreferences, unknown][]) {
        if (!(k in cur)) throw new Error(`"${k}" is not a notification setting.`);
        if ((k === 'quietStart' || k === 'quietEnd') && (typeof v !== 'string' || !HHMM.test(v))) throw new Error(`${k} must be a 24-hour time like 22:00.`);
        if (k !== 'quietStart' && k !== 'quietEnd' && typeof v !== 'boolean') throw new Error(`${k} must be true or false.`);
        if (cur[k] === v) continue;
        (prefs as any)[k] = v;
        lines.push({ label: k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()), before: typeof cur[k] === 'boolean' ? onOff(cur[k] as boolean) : String(cur[k]), after: typeof v === 'boolean' ? onOff(v) : String(v) });
      }
      if (!lines.length) throw new Error('Notifications are already set that way; nothing would change.');
      return { change: { kind: 'notifications', prefs }, title: 'Change notification settings', lines, elevates: false, tab: 'account', key: 'notifications' };
    }
  }
}

const pendingSettingsCards = (agentId: string) =>
  db.prepare("SELECT chat_id, seq FROM rows WHERE kind='card' AND json_extract(body,'$.card')='settings_change' AND json_extract(body,'$.agentId')=? AND json_extract(body,'$.status')='pending'").all(agentId) as { chat_id: string; seq: number }[];

function settle(chatId: string, seq: number, status: 'applied' | 'discarded') {
  patchRow<SettingsCard>(chatId, seq, (b) => (b.card === 'settings_change' && b.status === 'pending' ? { ...b, status, settledAt: Date.now() } : b));
}

/**
 * The agent's propose_settings_change tool. Checks the change against the
 * current settings and shows it as a card. A newer proposal for the same
 * setting from the same agent replaces the older pending one.
 */
export async function proposeSettingsChange(agent: Agent, chatId: string, input: SettingsChangeInput, reason: string): Promise<{ proposalId: string; seq: number; title: string; lines: SettingsChangeLine[] }> {
  const p = await plan(input, agent);
  for (const r of pendingSettingsCards(agent.id)) {
    const b = getRow(r.chat_id, r.seq)?.body as SettingsCard | undefined;
    if (b && b.key === p.key) settle(r.chat_id, r.seq, 'discarded');
  }
  const card: SettingsCard = {
    type: 'card', card: 'settings_change', proposalId: newId('setprop'), agentId: agent.id,
    title: p.title, summary: reason.trim().slice(0, 400), change: p.change, lines: p.lines, elevates: p.elevates, tab: p.tab, status: 'pending', key: p.key,
  };
  const row = appendRow(chatId, 'card', card, { unread: true });
  return { proposalId: card.proposalId, seq: row.seq, title: card.title, lines: card.lines };
}

function cardAt(chatId: string, seq: number): SettingsCard | null {
  const b = getRow(chatId, seq)?.body as SettingsCard | undefined;
  return b?.type === 'card' && b.card === 'settings_change' ? b : null;
}

/** Makes the stored change. Called only from the owner's apply route. */
async function applyChange(c: SettingsChange): Promise<void> {
  switch (c.kind) {
    case 'routine_model': {
      const pin = c.model !== null;
      const target = await routineModelTarget(c.agentId, c.routineId, c.revision, pin);
      if (target.provider !== c.provider || target.model !== c.model) throw new Error('The agent model changed. Request a new proposal.');
      await setRoutineModel(target.agent, c.routineId, pin);
      return;
    }
    case 'autonomy': {
      if (c.target !== 'global' && !getAgent(c.target)) throw new Error('That agent no longer exists.');
      if (c.reset) { setAgentAutonomy(c.target, null); return; }
      const own = c.target === 'global' ? getGlobalAutonomy() : getAgentAutonomy(c.target);
      const categories = c.categories ? mergedCategories(own, c.categories) : undefined;
      const patch = { ...(c.mode ? { mode: c.mode } : {}), ...(categories ? { categories } : {}) };
      if (c.target === 'global') setGlobalAutonomy(patch); else setAgentAutonomy(c.target, patch);
      return;
    }
    case 'agent_model': {
      const live = c.agentIds.filter((id) => getAgent(id));
      if (!live.length) throw new Error('That agent no longer exists.');
      for (const id of live) {
        await assignProviderModel(id, c.provider, c.model);
        if (c.effort) await updateAgent(id, { effort: c.effort });
      }
      return;
    }
    case 'auto_model': {
      if (!c.agentIds) { setAutoConfig({ enabled: c.enabled, goal: c.goal, allowPaid: c.allowPaid, paidDailyUsd: c.paidDailyUsd }); return; }
      const live = c.agentIds.filter((id) => getAgent(id));
      if (!live.length) throw new Error('That agent no longer exists.');
      for (const id of live) setAgentAuto(id, c.enabled!);
      return;
    }
    case 'fallback_model': throw new Error('Kanto chooses backup models by itself now, so there is no such setting any more. Discard this card.');
    case 'app_access': {
      const cur = grantsFor(c.toolkit);
      setGrants(c.toolkit, c.access === 'grant' ? [...cur, ...c.agentIds] : cur.filter((id) => !c.agentIds.includes(id)));
      return;
    }
    case 'mcp_access': {
      const server = getMcpServer(c.serverId);
      if (!server) throw new Error('That MCP server has been removed.');
      const cur = server.agentIds.length ? server.agentIds : listAgents().map((a) => a.id);
      const next = c.access === 'grant' ? [...new Set([...cur, ...c.agentIds])] : cur.filter((id) => !c.agentIds.includes(id));
      if (!next.length) throw new Error('That would leave no agent able to use this server; turn it off in Settings → MCP Servers instead.');
      updateMcpServer(server.id, { agentIds: next });
      return;
    }
    case 'budget': {
      if (c.scope === 'agent' && (!c.agentId || !getAgent(c.agentId))) throw new Error('That agent no longer exists.');
      saveBudget({ scope: c.scope, agentId: c.agentId, period: c.period, limitUsd: c.limitUsd, warnAt: c.warnAt, action: c.action });
      return;
    }
    case 'notifications': setNotificationPreferences(c.prefs); return;
  }
}

export async function applySettingsProposal(chatId: string, seq: number): Promise<{ ok: true } | { ok: false; error: string; status: 400 | 404 | 409 }> {
  const card = cardAt(chatId, seq);
  if (!card) return { ok: false, error: 'not a settings proposal', status: 404 };
  if (card.status !== 'pending') return { ok: false, error: `already ${card.status}`, status: 409 };
  const binding = card.change.kind === 'routine_model' ? card.change : null;
  if (binding && binding.agentId !== card.agentId) return { ok: false, error: 'Routine owner mismatch', status: 409 };
  try { await applyChange(card.change); } catch (e) { return { ok: false, error: errText(e), status: 400 }; }
  settle(chatId, seq, 'applied');
  recordChange({
    actor: OWNER, targetType: binding ? 'routine' : 'setting', targetId: binding?.routineId ?? card.change.kind, targetLabel: card.title, action: 'update', chatId,
    reason: `Applied a change ${agentName(card.agentId)} proposed`,
    before: card.lines.map((l) => `${l.label}: ${l.before}`).join('\n'), after: card.lines.map((l) => `${l.label}: ${l.after}`).join('\n'), restorable: false,
    restoreNote: binding ? 'Inspect the routine and request a new model proposal to change its binding.' : 'Change it back in Settings.',
  });
  hub.emit({ type: 'roster' });
  return { ok: true };
}

export function discardSettingsProposal(chatId: string, seq: number): { ok: true } | { ok: false; error: string; status: 404 | 409 } {
  const card = cardAt(chatId, seq);
  if (!card) return { ok: false, error: 'not a settings proposal', status: 404 };
  if (card.status !== 'pending') return { ok: false, error: `already ${card.status}`, status: 409 };
  settle(chatId, seq, 'discarded');
  return { ok: true };
}
