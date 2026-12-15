import { z } from 'zod';
import { createAutomationFromDescription, listAutomations } from '../automations.js';
import { config } from '../config.js';
import {
  WEBHOOK_PROVIDERS,
  convertScheduledRoutineToEvent,
  createEventRoutine,
  listEventRoutines,
  suggestPollingRoutineHint,
} from '../event-routines.js';
import { recordChange } from '../history.js';
import type { ToolPolicy } from '../policy.js';
import { listRoutines } from '../routines.js';
import { defineTool } from './registry.js';

const TRIGGER_ENUM = z.enum([
  'webhook',
  'vault_change',
  'feed_match',
  'run_completed',
  'task_completed',
  'librarian_proposal',
  'composio_event',
]);

const PROVIDER_ENUM = z.enum(['generic', 'github', 'slack', 'linear', 'stripe', 'sentry']);

function fullWebhookUrl(webhookPath: string | null): string | null {
  if (!webhookPath) return null;
  if (config.publicUrl) return `${config.publicUrl.replace(/\/$/, '')}${webhookPath}`;
  return webhookPath;
}

defineTool({
  name: 'create_automation',
  description:
    'Create a scheduled routine, web watcher, or ongoing goal from a plain-English description. Automatically picks the right trigger (e.g. cron schedule for "every weekday at 8am...", web watcher for monitoring a URL, or ongoing goal otherwise). Routine updates go to your Main chat and stay silent when nothing needs attention.',
  schema: z.object({
    description: z.string().min(4).max(4000).describe('Plain-English description of what to automate, including any schedule or URL'),
    name: z.string().max(80).optional().describe('Optional short title'),
    kind: z.enum(['auto', 'scheduled', 'watcher', 'goal']).default('auto').describe('Leave as auto to infer from the description'),
    schedule: z.string().max(120).optional().describe('Optional explicit schedule (e.g. "0 8 * * 1-5" or "every 2h")'),
    url: z.string().max(1000).optional().describe('Optional URL to monitor for changes'),
  }),
  activity: (a) => ({ kind: 'working', text: `Creating automation${a.name ? ` "${a.name.slice(0, 32)}"` : ''}` }),
  policy: (a): ToolPolicy => ({
    risk: 'internal',
    title: `Create automation: ${(a.name || a.description).slice(0, 60)}`,
    detail: a.description.slice(0, 300),
    payload: { name: a.name ?? null, kind: a.kind, schedule: a.schedule ?? null, url: a.url ?? null },
  }),
  handler: async (a, ctx) => {
    const out = await createAutomationFromDescription({
      description: a.description,
      agentId: ctx.agent.id,
      name: a.name,
      kindHint: a.kind,
      schedule: a.schedule,
      url: a.url,
    }, ctx.actor);
    return { result: out };
  },
});

defineTool({
  name: 'list_automations',
  description: 'List all active automations (scheduled routines, event triggers, web watchers, ongoing goals, and playbooks).',
  schema: z.object({
    include_other_agents: z.boolean().default(false),
  }),
  activity: () => ({ kind: 'working', text: 'Checking automations' }),
  handler: async (a, ctx) => ({
    result: await listAutomations(a.include_other_agents ? undefined : ctx.agent.id),
  }),
});

defineTool({
  name: 'list_routines',
  description:
    'List your scheduled (cron) routines and event-driven triggers. Scheduled routines that look like polling loops include a suggested event trigger so you can convert them with convert_routine_to_event.',
  schema: z.object({
    include_other_agents: z.boolean().default(false).describe('Include routines belonging to other agents (read-only overview)'),
  }),
  activity: () => ({ kind: 'working', text: 'Inspecting scheduled and event routines' }),
  handler: async (a, ctx) => {
    const scopeAgentId = a.include_other_agents ? undefined : ctx.agent.id;
    const [{ routines: scheduled, errors }, events] = await Promise.all([
      listRoutines(scopeAgentId),
      Promise.resolve(listEventRoutines(scopeAgentId)),
    ]);
    return {
      result: {
        scheduled: scheduled.map((r) => ({
          id: r.id,
          agent_id: r.agentId,
          name: r.name,
          schedule: r.schedule,
          schedule_display: r.scheduleDisplay,
          enabled: r.enabled,
          prompt_preview: r.prompt.slice(0, 240),
          polling_hint: suggestPollingRoutineHint(r),
        })),
        event_triggers: events.map((e) => ({
          id: e.id,
          agent_id: e.agentId,
          name: e.name,
          trigger_type: e.triggerType,
          webhook_provider: e.webhookProvider,
          has_webhook_secret: e.hasWebhookSecret,
          webhook_url: fullWebhookUrl(e.webhookPath),
          filter: e.filter,
          cooldown_sec: e.cooldownSec,
          enabled: e.enabled,
          fire_count: e.fireCount,
          last_fired_at: e.lastFiredAt,
        })),
        webhook_providers: WEBHOOK_PROVIDERS.map((p) => ({
          id: p.id,
          label: p.label,
          filter_key: p.filterKey,
          filter_example: p.filterPlaceholder,
          signature_header: p.signatureHeader,
        })),
        ...(errors.length ? { errors } : {}),
      },
    };
  },
});

defineTool({
  name: 'create_event_routine',
  description:
    'Create an event-driven trigger routine for yourself (webhook with GitHub/Slack/Linear/Stripe/Sentry preset, connected app event, Knowledge Vault note change, feed match, or lifecycle event). Never pass webhook signing secrets in chat; the owner can add an optional signing secret in Routines → Event triggers.',
  schema: z.object({
    name: z.string().min(1).max(120),
    prompt: z.string().min(1).max(8000),
    trigger_type: TRIGGER_ENUM.default('webhook'),
    webhook_provider: PROVIDER_ENUM.default('generic').describe('Provider template when trigger_type is "webhook"'),
    filter: z.record(z.string(), z.string()).optional().describe('Optional filter fields, e.g. {"event": "pull_request.opened, issues.opened"} or {"toolkit": "gmail"}'),
    cooldown_sec: z.number().int().min(0).max(86_400).default(60),
  }),
  activity: (a) => ({ kind: 'working', text: `Creating event trigger "${a.name.slice(0, 36)}"` }),
  policy: (a): ToolPolicy => ({
    risk: 'internal',
    facets: { trigger: a.trigger_type, provider: a.webhook_provider },
    title: `Create event trigger "${a.name}"`,
    detail: `${a.trigger_type}${a.trigger_type === 'webhook' ? ` (${a.webhook_provider})` : ''} · cooldown ${a.cooldown_sec}s`,
    payload: { name: a.name, trigger_type: a.trigger_type, webhook_provider: a.webhook_provider, filter: a.filter ?? {} },
  }),
  handler: (a, ctx) => {
    try {
      const ev = createEventRoutine({
        agentId: ctx.agent.id,
        name: a.name,
        prompt: a.prompt,
        triggerType: a.trigger_type,
        webhookProvider: a.webhook_provider,
        filter: a.filter ?? {},
        cooldownSec: a.cooldown_sec,
        enabled: true,
      });
      recordChange({
        actor: ctx.actor,
        targetType: 'routine',
        targetId: ev.id,
        targetLabel: `Event trigger "${ev.name}"`,
        action: 'create',
        reason: `Created ${ev.triggerType}${ev.triggerType === 'webhook' ? ` (${ev.webhookProvider})` : ''} trigger`,
        runId: ctx.run?.id,
        chatId: ctx.chat.id,
        restorable: false,
        restoreNote: 'Delete or pause the trigger in Routines → Event triggers.',
      });
      const providerInfo = WEBHOOK_PROVIDERS.find((p) => p.id === ev.webhookProvider);
      return {
        result: {
          created: true,
          id: ev.id,
          name: ev.name,
          trigger_type: ev.triggerType,
          webhook_provider: ev.webhookProvider,
          webhook_url: fullWebhookUrl(ev.webhookPath),
          setup_hint: ev.triggerType === 'webhook' ? providerInfo?.setupHint ?? null : null,
          filter: ev.filter,
          cooldown_sec: ev.cooldownSec,
        },
      };
    } catch (e: any) {
      return { result: { error: String(e?.message ?? e) } };
    }
  },
});

defineTool({
  name: 'convert_routine_to_event',
  description:
    'Convert one of your scheduled polling routines into an event-driven trigger (and pause the old scheduled cron job by default so it stops burning tokens on empty checks). Call list_routines first to get the routine_id.',
  schema: z.object({
    routine_id: z.string().min(1).max(80).describe('ID of your scheduled routine to convert (from list_routines)'),
    trigger_type: TRIGGER_ENUM.default('webhook'),
    webhook_provider: PROVIDER_ENUM.default('generic').describe('Provider template when trigger_type is "webhook"'),
    filter: z.record(z.string(), z.string()).optional().describe('Optional filter fields, e.g. {"event": "pull_request.opened"} or {"toolkit": "gmail"}'),
    cooldown_sec: z.number().int().min(0).max(86_400).default(60),
    name: z.string().max(120).optional().describe('Optional new name for the event trigger (defaults to the scheduled routine name)'),
    prompt: z.string().max(8000).optional().describe('Optional updated prompt for the event trigger (defaults to the scheduled routine prompt)'),
    original_action: z.enum(['pause', 'delete', 'keep']).default('pause').describe('What to do with the original scheduled routine (default: pause)'),
  }),
  activity: (a) => ({ kind: 'working', text: `Converting routine ${a.routine_id} to ${a.trigger_type} trigger` }),
  policy: (a): ToolPolicy => ({
    risk: a.original_action === 'delete' ? 'destructive' : 'internal',
    facets: { routine: a.routine_id, trigger: a.trigger_type, provider: a.webhook_provider },
    title: `Convert scheduled routine "${a.routine_id}" into an event trigger`,
    detail: `New trigger: ${a.trigger_type}${a.trigger_type === 'webhook' ? ` (${a.webhook_provider})` : ''} · original schedule: ${a.original_action}`,
    payload: {
      routine_id: a.routine_id,
      trigger_type: a.trigger_type,
      webhook_provider: a.webhook_provider,
      filter: a.filter ?? {},
      original_action: a.original_action,
    },
  }),
  handler: async (a, ctx) => {
    try {
      const res = await convertScheduledRoutineToEvent({
        agentId: ctx.agent.id,
        routineId: a.routine_id,
        triggerType: a.trigger_type,
        webhookProvider: a.webhook_provider,
        filter: a.filter ?? {},
        cooldownSec: a.cooldown_sec,
        name: a.name,
        prompt: a.prompt,
        originalAction: a.original_action,
        actor: ctx.actor,
      });
      const providerInfo = WEBHOOK_PROVIDERS.find((p) => p.id === res.eventRoutine.webhookProvider);
      return {
        result: {
          converted: true,
          scheduled_routine_id: res.scheduledRoutineId,
          original_action: res.originalAction,
          event_routine: {
            id: res.eventRoutine.id,
            name: res.eventRoutine.name,
            trigger_type: res.eventRoutine.triggerType,
            webhook_provider: res.eventRoutine.webhookProvider,
            webhook_url: fullWebhookUrl(res.eventRoutine.webhookPath),
            setup_hint: res.eventRoutine.triggerType === 'webhook' ? providerInfo?.setupHint ?? null : null,
            filter: res.eventRoutine.filter,
            cooldown_sec: res.eventRoutine.cooldownSec,
          },
        },
      };
    } catch (e: any) {
      return { result: { error: String(e?.message ?? e) } };
    }
  },
});
