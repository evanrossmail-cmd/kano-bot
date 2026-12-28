import { z } from 'zod';
import { proposeSettingsChange, readSettings, SETTINGS_SECTIONS, type SettingsChangeInput } from '../settings-agent.js';
import { TOOL_CATEGORIES } from '../policy.js';
import { defineTool, isRoutineCtx } from './registry.js';

/**
 * Kanto's own settings, for agents. Reading is open; changing is a proposal card
 * the owner applies. Keys, tokens and passwords are never readable here, and
 * signing in to providers or apps stays with the owner.
 */

defineTool({
  name: 'kano_settings',
  description:
    "Read Kanto's own settings so you can explain what is set up, find what is missing, and help the owner set things up. "
    + "Start with section 'overview' (what needs attention, and a summary). Other sections: agents, models (linked providers, their models, automatic choice), "
    + 'permissions (autonomy modes, tool categories, standing rules), connections (connected apps and MCP servers, and who may use each), '
    + 'platform (which platform keys are present and working), computer, usage (budgets), notifications, about (Kanto and Hermes versions, gateway). '
    + 'Key and password values are never shown. For failed runs and tools, use kano_diagnostics. For schedules, use list_routines. To change a setting, use propose_settings_change.',
  schema: z.object({
    section: z.enum(SETTINGS_SECTIONS).default('overview'),
  }),
  activity: (a) => ({ kind: 'working', text: a.section === 'overview' ? 'Checking Kanto settings' : `Checking ${a.section} settings` }),
  async handler(a, ctx) {
    return { result: await readSettings(a.section, ctx.agent) };
  },
});

const agentRef = z.string().trim().min(1).max(80).describe("'self', or an agent's name or id");
const catPerm = z.enum(['inherit', 'allow', 'ask', 'deny']);

const strictChange = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('routine_model'),
    routine_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/),
    revision: z.string().regex(/^[a-f0-9]{16}$/),
    binding: z.enum(['pin_current', 'inherit']),
  }).strict(),
  z.object({
    kind: z.literal('autonomy'),
    target: z.string().trim().min(1).max(80).describe("'global' for the default every agent follows, or an agent ('self', name or id) for its own override"),
    mode: z.enum(['ask', 'workspace_auto', 'full_auto']).optional(),
    categories: z.object(Object.fromEntries(TOOL_CATEGORIES.map((c) => [c, catPerm.optional()]))).strict().optional(),
    reset: z.boolean().optional().describe("Drop an agent's own override so it follows the global setting"),
  }),
  z.object({
    kind: z.literal('agent_model'),
    agent: z.string().trim().min(1).max(80).describe("'self', an agent's name or id, or 'all'"),
    provider: z.string().trim().min(1).max(60).describe('Provider slug as kano_settings models lists it; it must already be linked'),
    model: z.string().trim().min(1).max(120),
    effort: z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh']).optional(),
  }),
  z.object({
    kind: z.literal('auto_model'),
    agent: z.string().trim().min(1).max(80).describe("'global' for the default every agent follows, or an agent ('self', name or id)"),
    enabled: z.boolean().optional(),
    goal: z.enum(['save', 'balanced', 'best']).optional(),
    allow_paid: z.boolean().optional(),
    paid_daily_usd: z.number().min(0).max(1000).optional(),
  }),
  z.object({
    kind: z.literal('app_access'),
    toolkit: z.string().trim().min(1).max(60).describe('Connected app short name, e.g. gmail'),
    agents: z.array(agentRef).min(1).max(20),
    access: z.enum(['grant', 'revoke']),
  }),
  z.object({
    kind: z.literal('mcp_access'),
    server: z.string().trim().min(1).max(80).describe('MCP server name or id'),
    agents: z.array(agentRef).min(1).max(20),
    access: z.enum(['grant', 'revoke']),
  }),
  z.object({
    kind: z.literal('budget'),
    scope: z.enum(['all', 'agent']),
    agent: agentRef.optional().describe("For scope 'agent'"),
    period: z.enum(['day', 'month']),
    limit_usd: z.number().positive().max(100_000),
    warn_at: z.number().min(0.1).max(1).optional().describe('Fraction of the limit that triggers a warning; default 0.8'),
    action: z.enum(['warn', 'stop']),
  }),
  z.object({
    kind: z.literal('notifications'),
    prefs: z.object({
      desktopEnabled: z.boolean(), soundEnabled: z.boolean(), quietHoursEnabled: z.boolean(),
      quietStart: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/), quietEnd: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/),
      onApproval: z.boolean(), onRunComplete: z.boolean(), onRoutine: z.boolean(), onPlaybook: z.boolean(), onAgentNotice: z.boolean(),
    }).partial(),
  }),
]);

/**
 * The model sees one flat object (a top-level oneOf trips some providers' tool
 * schemas); the handler then checks it strictly against the change's kind.
 */
const effort = z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh']);
const flatChange = z.object({
  kind: z.enum(['autonomy', 'agent_model', 'routine_model', 'auto_model', 'app_access', 'mcp_access', 'budget', 'notifications']),
  routine_id: z.string().optional().describe('routine_model: your scheduled routine id from inspect_routine'),
  revision: z.string().optional().describe('routine_model: current revision from inspect_routine'),
  binding: z.enum(['pin_current', 'inherit']).optional().describe('routine_model: fix this job to your current Hermes model, or remove the override to follow scheduler defaults'),
  target: z.string().optional().describe("autonomy: 'global' for the default every agent follows, or an agent ('self', name or id)"),
  mode: z.enum(['ask', 'workspace_auto', 'full_auto']).optional().describe('autonomy'),
  categories: z.object(Object.fromEntries(TOOL_CATEGORIES.map((c) => [c, catPerm.optional()]))).optional().describe('autonomy: per tool category allow, ask, deny, or inherit to drop the target\'s own setting'),
  reset: z.boolean().optional().describe("autonomy: drop an agent's own override so it follows the global setting"),
  agent: z.string().optional().describe("agent_model: 'self', a name or id, or 'all'. auto_model: the same, or 'global' for the default. budget with scope 'agent': which agent"),
  provider: z.string().optional().describe("agent_model: a linked provider slug."),
  model: z.string().optional().describe('agent_model'),
  effort: effort.optional().describe('agent_model'),
  enabled: z.boolean().optional().describe('auto_model: whether Kanto chooses the model for each message'),
  goal: z.enum(['save', 'balanced', 'best']).optional().describe('auto_model with agent global: spend least, balance, or best quality'),
  allow_paid: z.boolean().optional().describe('auto_model with agent global: may use providers billed per use once subscriptions run out'),
  paid_daily_usd: z.number().optional().describe('auto_model with agent global: the most that may cost in a day'),
  toolkit: z.string().optional().describe('app_access: connected app short name, e.g. gmail'),
  server: z.string().optional().describe('mcp_access: MCP server name or id'),
  agents: z.array(z.string()).optional().describe("app_access, mcp_access: agents ('self', names or ids)"),
  access: z.enum(['grant', 'revoke']).optional().describe('app_access, mcp_access'),
  scope: z.enum(['all', 'agent']).optional().describe('budget'),
  period: z.enum(['day', 'month']).optional().describe('budget'),
  limit_usd: z.number().optional().describe('budget'),
  warn_at: z.number().optional().describe('budget: fraction of the limit that warns, default 0.8'),
  action: z.enum(['warn', 'stop']).optional().describe('budget: what happens at the limit'),
  prefs: z.object({
    desktopEnabled: z.boolean(), soundEnabled: z.boolean(), quietHoursEnabled: z.boolean(), quietStart: z.string().describe('HH:MM'), quietEnd: z.string().describe('HH:MM'),
    onApproval: z.boolean(), onRunComplete: z.boolean(), onRoutine: z.boolean(), onPlaybook: z.boolean(), onAgentNotice: z.boolean(),
  }).partial().optional().describe('notifications: only the fields to change'),
});

defineTool({
  name: 'propose_settings_change',
  description:
    "Propose a change to Kanto's settings. The owner sees it as a card showing exactly what changes (before and after) and applies or discards it; "
    + 'nothing changes until they do. Use it when the owner asks you to set something up or change a setting, or when kano_settings shows something you can fix. '
    + 'Kinds: autonomy (permission mode and tool categories, globally or for one agent), agent_model, routine_model (one of your schedules, after inspect_routine), auto_model (Kanto chooses the model for each message, for everyone or one agent; choosing an agent_model turns it off for that agent), app_access (which agents may use a connected app), '
    + 'mcp_access, budget (add a spending limit), notifications. Read the relevant kano_settings section first so the change is based on what is set now. '
    + 'You cannot add keys, passwords or sign-ins; for those, tell the owner where in Settings to go. One card per setting: a newer proposal for the same setting replaces your older one.',
  schema: z.object({
    change: flatChange,
    reason: z.string().trim().min(1).max(400).describe('One or two sentences on why, shown on the card'),
  }),
  activity: () => ({ kind: 'working', text: 'Proposing a settings change' }),
  async handler(a, ctx) {
    if (a.change.kind === 'routine_model' && isRoutineCtx(ctx)) {
      return { result: { proposed: false, error: 'Open a chat to propose a routine model change.' } };
    }
    const parsed = strictChange.safeParse(a.change);
    if (!parsed.success) {
      return { result: { proposed: false, error: `For kind "${a.change.kind}": ${parsed.error.issues.map((i) => `${i.path.join('.') || 'change'}: ${i.message}`).join('; ')}` } };
    }
    try {
      const r = await proposeSettingsChange(ctx.agent, ctx.chat.id, parsed.data as SettingsChangeInput, a.reason);
      return {
        result: {
          proposed: true, proposalId: r.proposalId, title: r.title, changes: r.lines,
          note: a.change.kind === 'routine_model'
            ? 'Only the owner can apply this card. Check inspect_routine afterwards. Applying it does not start a run.'
            : 'The owner sees this as a card and decides whether to apply it. Tell them briefly what you proposed and why; do not claim it is done. Check kano_settings later to see whether it was applied.',
        },
      };
    } catch (e: any) {
      return { result: { proposed: false, error: String(e?.message ?? e) } };
    }
  },
});
