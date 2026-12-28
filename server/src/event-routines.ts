import { createHmac } from 'node:crypto';
import { Hono } from 'hono';
import { getAgent } from './agents.js';
import { ensureMainChat } from './chats.js';
import { db, now } from './db.js';
import { OWNER, recordChange, type Actor } from './history.js';
import { diagnosticText } from './lib/diagnostic-text.js';
import { hub } from './lib/hub.js';
import { newId, safeEqual, token } from './lib/ids.js';
import { keychain } from './lib/keychain.js';
import { log } from './lib/log.js';
import { pauseState } from './policy.js';
import { deleteRoutine, listRoutines, setRoutineEnabled } from './routines.js';
import { startRun } from './runs.js';
import type { EventRoutine, EventRoutineRun, EventRoutineTrigger, Routine, WebhookProvider, WebhookProviderInfo } from './types.js';

export const EVENT_ROUTINE_TRIGGERS: EventRoutineTrigger[] = [
  'webhook',
  'vault_change',
  'feed_match',
  'run_completed',
  'task_completed',
  'librarian_proposal',
  'composio_event',
];

export const WEBHOOK_PROVIDERS: WebhookProviderInfo[] = [
  {
    id: 'generic',
    label: 'Generic webhook',
    signatureHeader: 'X-Webhook-Signature / X-Webhook-Secret',
    filterKey: 'source',
    filterPlaceholder: 'Source or event filter (optional, comma-separated)',
    setupHint: 'POST JSON or text to this URL. Optional secret checks X-Webhook-Signature (sha256 HMAC) or X-Webhook-Secret.',
  },
  {
    id: 'github',
    label: 'GitHub',
    signatureHeader: 'X-Hub-Signature-256',
    filterKey: 'event',
    filterPlaceholder: 'e.g. pull_request.opened, issues.opened, push',
    setupHint: 'Add as a GitHub repo/org Webhook (application/json). Paste the same secret here to verify X-Hub-Signature-256.',
  },
  {
    id: 'slack',
    label: 'Slack Events API',
    signatureHeader: 'X-Slack-Signature',
    filterKey: 'event',
    filterPlaceholder: 'e.g. app_mention, message',
    setupHint: 'Paste into Slack App → Event Subscriptions Request URL (url_verification handled automatically). Use Slack Signing Secret.',
  },
  {
    id: 'linear',
    label: 'Linear',
    signatureHeader: 'Linear-Signature',
    filterKey: 'event',
    filterPlaceholder: 'e.g. Issue.create, Issue.update, Comment.create',
    setupHint: 'Add in Linear Settings → API → Webhooks. Paste the Linear signing secret to verify Linear-Signature.',
  },
  {
    id: 'stripe',
    label: 'Stripe',
    signatureHeader: 'Stripe-Signature',
    filterKey: 'event',
    filterPlaceholder: 'e.g. invoice.paid, checkout.session.completed',
    setupHint: 'Add in Stripe Developers → Webhooks. Paste the whsec_ signing secret to verify Stripe-Signature.',
  },
  {
    id: 'sentry',
    label: 'Sentry',
    signatureHeader: 'Sentry-Hook-Signature',
    filterKey: 'event',
    filterPlaceholder: 'e.g. issue.created, event_alert.triggered',
    setupHint: 'Add as a Sentry Internal Integration webhook. Paste the client secret to verify Sentry-Hook-Signature.',
  },
];

export const WEBHOOK_PROVIDER_IDS: WebhookProvider[] = WEBHOOK_PROVIDERS.map((p) => p.id);

const webhookSecretAccount = (id: string) => `webhook/${id}`;

const normalizeProvider = (raw: unknown): WebhookProvider =>
  typeof raw === 'string' && WEBHOOK_PROVIDER_IDS.includes(raw as WebhookProvider)
    ? (raw as WebhookProvider)
    : 'generic';

const toEventRoutine = (r: any): EventRoutine => ({
  id: r.id,
  agentId: r.agent_id,
  name: r.name,
  prompt: r.prompt,
  triggerType: r.trigger_type,
  filter: JSON.parse(r.filter_json || '{}'),
  webhookToken: r.webhook_token ?? null,
  webhookPath: r.webhook_token ? `/api/routines/hooks/${r.webhook_token}` : null,
  webhookProvider: normalizeProvider(r.webhook_provider),
  hasWebhookSecret: Boolean(r.has_webhook_secret),
  cooldownSec: r.cooldown_sec ?? 60,
  enabled: Boolean(r.enabled),
  lastFiredAt: r.last_fired_at ?? null,
  fireCount: r.fire_count ?? 0,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const toEventRoutineRun = (r: any): EventRoutineRun => ({
  id: r.id,
  routineId: r.routine_id,
  agentId: r.agent_id,
  runId: r.run_id ?? null,
  triggerType: r.trigger_type,
  eventSummary: r.event_summary,
  status: r.status,
  runStatus: r.run_status ?? null,
  runError: r.run_error ? diagnosticText(r.run_error) : null,
  endedAt: r.ended_at ?? null,
  createdAt: r.created_at,
});

const emitRoutines = (agentId?: string) => hub.emit({ type: 'changed', what: 'routines', agentId });

export function listEventRoutines(agentId?: string): EventRoutine[] {
  const rows = agentId
    ? (db.prepare('SELECT * FROM event_routines WHERE agent_id=? ORDER BY created_at DESC').all(agentId) as any[])
    : (db.prepare('SELECT * FROM event_routines ORDER BY created_at DESC').all() as any[]);
  return rows.map(toEventRoutine);
}

export function getEventRoutine(id: string): EventRoutine | null {
  const r = db.prepare('SELECT * FROM event_routines WHERE id=?').get(id) as any;
  return r ? toEventRoutine(r) : null;
}

export function createEventRoutine(input: {
  agentId: string;
  name: string;
  prompt: string;
  triggerType: EventRoutineTrigger;
  webhookProvider?: WebhookProvider;
  filter?: Record<string, string>;
  cooldownSec?: number;
  enabled?: boolean;
}): EventRoutine {
  const agent = getAgent(input.agentId);
  if (!agent) throw new Error('Agent not found.');
  if (!EVENT_ROUTINE_TRIGGERS.includes(input.triggerType)) throw new Error('Invalid trigger type.');
  const name = input.name.trim().slice(0, 120);
  const prompt = input.prompt.trim().slice(0, 8000);
  if (!name || !prompt) throw new Error('An event routine needs a name and a prompt.');
  const id = newId('evr');
  const ts = now();
  const needsToken = input.triggerType === 'webhook' || input.triggerType === 'composio_event';
  const webhookToken = needsToken ? `hook_${token(18)}` : null;
  const webhookProvider = input.triggerType === 'webhook' ? normalizeProvider(input.webhookProvider) : 'generic';
  const cooldownSec = Math.max(0, Math.min(86_400, Math.round(Number(input.cooldownSec ?? 60))));
  const cleanFilter: Record<string, string> = {};
  if (input.filter && typeof input.filter === 'object') {
    for (const [k, v] of Object.entries(input.filter)) {
      if (typeof v === 'string' && v.trim()) cleanFilter[k.slice(0, 40)] = v.trim().slice(0, 200);
    }
  }
  db.prepare(`
    INSERT INTO event_routines(id,agent_id,name,prompt,trigger_type,filter_json,webhook_token,webhook_provider,has_webhook_secret,cooldown_sec,enabled,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(id, agent.id, name, prompt, input.triggerType, JSON.stringify(cleanFilter), webhookToken, webhookProvider, 0, cooldownSec, input.enabled === false ? 0 : 1, ts, ts);
  emitRoutines(agent.id);
  return getEventRoutine(id)!;
}

export function updateEventRoutine(
  id: string,
  patch: Partial<{ name: string; prompt: string; triggerType: EventRoutineTrigger; webhookProvider: WebhookProvider; filter: Record<string, string>; cooldownSec: number; enabled: boolean; rotateToken: boolean }>,
): EventRoutine | null {
  const cur = getEventRoutine(id);
  if (!cur) return null;
  const name = typeof patch.name === 'string' && patch.name.trim() ? patch.name.trim().slice(0, 120) : cur.name;
  const prompt = typeof patch.prompt === 'string' && patch.prompt.trim() ? patch.prompt.trim().slice(0, 8000) : cur.prompt;
  const triggerType = patch.triggerType && EVENT_ROUTINE_TRIGGERS.includes(patch.triggerType) ? patch.triggerType : cur.triggerType;
  const webhookProvider = triggerType === 'webhook'
    ? (patch.webhookProvider ? normalizeProvider(patch.webhookProvider) : cur.webhookProvider)
    : 'generic';
  const cooldownSec = typeof patch.cooldownSec === 'number' ? Math.max(0, Math.min(86_400, Math.round(patch.cooldownSec))) : cur.cooldownSec;
  const enabled = typeof patch.enabled === 'boolean' ? patch.enabled : cur.enabled;
  const filter = patch.filter && typeof patch.filter === 'object'
    ? Object.fromEntries(Object.entries(patch.filter).filter(([, v]) => typeof v === 'string' && v.trim()).map(([k, v]) => [k.slice(0, 40), String(v).trim().slice(0, 200)]))
    : cur.filter;
  const needsToken = triggerType === 'webhook' || triggerType === 'composio_event';
  let webhookToken = cur.webhookToken;
  if (needsToken && (!webhookToken || patch.rotateToken)) webhookToken = `hook_${token(18)}`;
  if (!needsToken) webhookToken = null;
  const hasSecret = needsToken ? (cur.hasWebhookSecret ? 1 : 0) : 0;
  if (!needsToken && cur.hasWebhookSecret) {
    void keychain.delete(webhookSecretAccount(id)).catch(() => {});
  }

  db.prepare(`
    UPDATE event_routines SET name=?, prompt=?, trigger_type=?, filter_json=?, webhook_token=?, webhook_provider=?, has_webhook_secret=?, cooldown_sec=?, enabled=?, updated_at=? WHERE id=?
  `).run(name, prompt, triggerType, JSON.stringify(filter), webhookToken, webhookProvider, hasSecret, cooldownSec, enabled ? 1 : 0, now(), id);
  emitRoutines(cur.agentId);
  return getEventRoutine(id);
}

/** Store or clear an HMAC webhook signing secret in the Keychain (never persisted in SQLite). */
export async function setEventRoutineWebhookSecret(id: string, secret: string | null): Promise<EventRoutine | null> {
  const cur = getEventRoutine(id);
  if (!cur) return null;
  const trimmed = typeof secret === 'string' ? secret.trim() : '';
  if (trimmed) {
    if (trimmed.length < 6) throw new Error('Webhook signing secret must be at least 6 characters.');
    await keychain.set(webhookSecretAccount(id), trimmed);
    db.prepare('UPDATE event_routines SET has_webhook_secret=1, updated_at=? WHERE id=?').run(now(), id);
  } else {
    await keychain.delete(webhookSecretAccount(id));
    db.prepare('UPDATE event_routines SET has_webhook_secret=0, updated_at=? WHERE id=?').run(now(), id);
  }
  emitRoutines(cur.agentId);
  return getEventRoutine(id);
}

export function deleteEventRoutine(id: string): boolean {
  const cur = getEventRoutine(id);
  if (!cur) return false;
  db.prepare('DELETE FROM event_routines WHERE id=?').run(id);
  if (cur.hasWebhookSecret) void keychain.delete(webhookSecretAccount(id)).catch(() => {});
  emitRoutines(cur.agentId);
  return true;
}

export function listEventRoutineRuns(routineId: string, limit = 30): EventRoutineRun[] {
  return (db.prepare(`
    SELECT e.*, r.status AS run_status, r.ended_at, CASE WHEN c.is_private=0 THEN r.error END AS run_error
    FROM event_routine_runs e
    LEFT JOIN runs r ON r.id=e.run_id AND r.agent_id=e.agent_id
    LEFT JOIN chats c ON c.id=r.chat_id
    WHERE e.routine_id=? ORDER BY e.created_at DESC, e.rowid DESC LIMIT ?
  `).all(routineId, Math.min(limit, 100)) as any[]).map(toEventRoutineRun);
}

export function eventRoutineRunning(routineId: string): boolean {
  return !!db.prepare(`
    SELECT 1 FROM event_routine_runs e JOIN runs r ON r.id=e.run_id AND r.agent_id=e.agent_id
    WHERE e.routine_id=? AND r.status IN ('queued','running','waiting') LIMIT 1
  `).get(routineId);
}

/** Detect scheduled routines that look like polling loops and would benefit from event triggers. */
export function suggestPollingRoutineHint(r: Pick<Routine, 'schedule' | 'scheduleDisplay' | 'prompt' | 'name'>): {
  isPollingCandidate: boolean;
  reason: string | null;
  suggestedTrigger: EventRoutineTrigger;
  suggestedProvider?: WebhookProvider;
  suggestedFilter?: Record<string, string>;
} {
  const text = `${r.name} ${r.prompt}`.toLowerCase();
  const sched = `${r.schedule} ${r.scheduleDisplay}`.toLowerCase();
  const frequent = /every\s+([1-9]|[12]\d|30)\s*m|\*\/([1-9]|[12]\d|30)\s+\*/i.test(sched);
  const pollingWords = /\b(poll|check (for|if)|watch (for|if)|monitor|any new|new email|unread email|new message|new pr|pull request|new issue|incoming|when .* arrives|whenever)\b/i.test(text);
  const isPollingCandidate = frequent || pollingWords;

  if (/\b(github|pull request|\bpr\b|commit|repo)\b/.test(text)) {
    return { isPollingCandidate, reason: isPollingCandidate ? 'Looks like GitHub polling — use a GitHub webhook trigger.' : null, suggestedTrigger: 'webhook', suggestedProvider: 'github', suggestedFilter: { event: 'pull_request.opened, issues.opened' } };
  }
  if (/\b(slack|channel|mention)\b/.test(text)) {
    return { isPollingCandidate, reason: isPollingCandidate ? 'Looks like Slack polling — use a Slack Events webhook trigger.' : null, suggestedTrigger: 'webhook', suggestedProvider: 'slack', suggestedFilter: { event: 'app_mention, message' } };
  }
  if (/\b(linear|ticket)\b/.test(text)) {
    return { isPollingCandidate, reason: isPollingCandidate ? 'Looks like Linear polling — use a Linear webhook trigger.' : null, suggestedTrigger: 'webhook', suggestedProvider: 'linear', suggestedFilter: { event: 'Issue.create, Comment.create' } };
  }
  if (/\b(stripe|invoice|payment|subscription|checkout)\b/.test(text)) {
    return { isPollingCandidate, reason: isPollingCandidate ? 'Looks like Stripe polling — use a Stripe webhook trigger.' : null, suggestedTrigger: 'webhook', suggestedProvider: 'stripe', suggestedFilter: { event: 'invoice.paid, checkout.session.completed' } };
  }
  if (/\b(sentry|error alert|exception|crash)\b/.test(text)) {
    return { isPollingCandidate, reason: isPollingCandidate ? 'Looks like Sentry polling — use a Sentry webhook trigger.' : null, suggestedTrigger: 'webhook', suggestedProvider: 'sentry', suggestedFilter: { event: 'issue.created' } };
  }
  if (/\b(gmail|email|inbox|mail)\b/.test(text)) {
    return { isPollingCandidate, reason: isPollingCandidate ? 'Looks like inbox polling — use a Connected App (gmail) event trigger.' : null, suggestedTrigger: 'composio_event', suggestedFilter: { toolkit: 'gmail' } };
  }
  if (/\b(calendar|meeting|upcoming event)\b/.test(text)) {
    return { isPollingCandidate, reason: isPollingCandidate ? 'Looks like calendar polling — use a Connected App (googlecalendar) event trigger.' : null, suggestedTrigger: 'composio_event', suggestedFilter: { toolkit: 'googlecalendar' } };
  }
  if (/\b(vault|obsidian|note)\b/.test(text)) {
    return { isPollingCandidate, reason: isPollingCandidate ? 'Can trigger immediately when a Vault note changes.' : null, suggestedTrigger: 'vault_change' };
  }
  return {
    isPollingCandidate,
    reason: isPollingCandidate ? 'Runs frequently or polls for changes — switching to an event trigger cuts token spend and latency.' : null,
    suggestedTrigger: 'webhook',
    suggestedProvider: 'generic',
  };
}

/** Convert an existing scheduled routine into an event-driven trigger, optionally pausing or deleting the schedule. */
export async function convertScheduledRoutineToEvent(opts: {
  agentId: string;
  routineId: string;
  triggerType: EventRoutineTrigger;
  webhookProvider?: WebhookProvider;
  webhookSecret?: string;
  filter?: Record<string, string>;
  cooldownSec?: number;
  name?: string;
  prompt?: string;
  originalAction?: 'pause' | 'delete' | 'keep';
  actor?: Actor;
}): Promise<{ eventRoutine: EventRoutine; originalAction: 'pause' | 'delete' | 'keep'; scheduledRoutineId: string }> {
  const agent = getAgent(opts.agentId);
  if (!agent) throw new Error('Agent not found.');
  const { routines } = await listRoutines(agent.id);
  const scheduled = routines.find((r) => r.id === opts.routineId);
  if (!scheduled) throw new Error(`Scheduled routine "${opts.routineId}" not found for ${agent.name}.`);

  const originalAction = opts.originalAction ?? 'pause';
  let ev = createEventRoutine({
    agentId: agent.id,
    name: (opts.name?.trim() || scheduled.name).slice(0, 120),
    prompt: (opts.prompt?.trim() || scheduled.prompt).slice(0, 8000),
    triggerType: opts.triggerType,
    webhookProvider: opts.webhookProvider,
    filter: opts.filter ?? {},
    cooldownSec: opts.cooldownSec ?? 60,
    enabled: true,
  });

  if (opts.webhookSecret?.trim() && opts.triggerType === 'webhook') {
    try {
      ev = (await setEventRoutineWebhookSecret(ev.id, opts.webhookSecret)) ?? ev;
    } catch (e) {
      deleteEventRoutine(ev.id);
      throw e;
    }
  }

  try {
    if (originalAction === 'pause' && scheduled.enabled) await setRoutineEnabled(agent, scheduled.id, false);
    else if (originalAction === 'delete') await deleteRoutine(agent, scheduled.id);
  } catch (e) {
    deleteEventRoutine(ev.id); // or the work would run on both the schedule and the event
    throw e;
  }

  recordChange({
    actor: opts.actor ?? OWNER,
    targetType: 'routine',
    targetId: ev.id,
    targetLabel: `Event trigger "${ev.name}"`,
    action: 'create',
    reason: `Converted scheduled routine "${scheduled.name}" (${originalAction === 'pause' ? 'schedule paused' : originalAction === 'delete' ? 'schedule deleted' : 'schedule kept'})`,
    restorable: false,
    restoreNote: 'Re-enable the scheduled routine or delete the event trigger in Routines.',
  });

  return { eventRoutine: ev, originalAction, scheduledRoutineId: scheduled.id };
}

function matchesFilter(routine: EventRoutine, ctx: Record<string, string>): boolean {
  for (const [k, rawWanted] of Object.entries(routine.filter)) {
    if (!rawWanted) continue;
    const options = rawWanted.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (!options.length) continue;

    if (k === 'keyword' || k === 'contains') {
      const hay = Object.values(ctx).join(' ').toLowerCase();
      if (!options.some((w) => hay.includes(w))) return false;
      continue;
    }
    if (k === 'pathPrefix') {
      const targetPath = (ctx.path ?? ctx.pathPrefix ?? '').toLowerCase();
      if (!options.some((w) => targetPath.startsWith(w))) return false;
      continue;
    }

    const candidates = [ctx[k] ?? ''];
    if (k === 'event') {
      if (ctx.eventFull) candidates.push(ctx.eventFull);
      if (ctx.eventBase) candidates.push(ctx.eventBase);
    }
    const cleanCandidates = candidates.map((c) => c.toLowerCase()).filter(Boolean);
    const matched = options.some((w) => cleanCandidates.some((actual) => actual === w || actual.includes(w)));
    if (!matched) return false;
  }
  return true;
}

/** Verify an incoming provider HMAC signature or shared secret. */
export function verifyWebhookSignature(
  provider: WebhookProvider,
  secret: string,
  rawBody: string,
  headers: { get(name: string): string | null | undefined },
  nowMs = Date.now(),
): { ok: boolean; reason?: string } {
  const hmacHex = (data: string) => createHmac('sha256', secret).update(data, 'utf8').digest('hex');
  const h = (name: string) => (headers.get(name) ?? '').trim();

  if (provider === 'github') {
    const sig = h('x-hub-signature-256');
    if (!sig.startsWith('sha256=')) return { ok: false, reason: 'missing X-Hub-Signature-256' };
    return safeEqual(sig.slice(7).toLowerCase(), hmacHex(rawBody)) ? { ok: true } : { ok: false, reason: 'invalid GitHub signature' };
  }

  if (provider === 'slack') {
    const sig = h('x-slack-signature');
    const tsRaw = h('x-slack-request-timestamp');
    const ts = Number(tsRaw);
    if (!sig.startsWith('v0=') || !Number.isFinite(ts)) return { ok: false, reason: 'missing Slack signature headers' };
    if (Math.abs(Math.floor(nowMs / 1000) - ts) > 300) return { ok: false, reason: 'stale Slack request timestamp' };
    return safeEqual(sig.slice(3).toLowerCase(), hmacHex(`v0:${tsRaw}:${rawBody}`)) ? { ok: true } : { ok: false, reason: 'invalid Slack signature' };
  }

  if (provider === 'linear') {
    const sig = h('linear-signature');
    if (!sig) return { ok: false, reason: 'missing Linear-Signature' };
    return safeEqual(sig.toLowerCase(), hmacHex(rawBody)) ? { ok: true } : { ok: false, reason: 'invalid Linear signature' };
  }

  if (provider === 'stripe') {
    const sigHeader = h('stripe-signature');
    if (!sigHeader) return { ok: false, reason: 'missing Stripe-Signature' };
    let tsRaw = '';
    const v1s: string[] = [];
    for (const part of sigHeader.split(',')) {
      const [k, v] = part.trim().split('=', 2);
      if (k === 't' && v) tsRaw = v;
      if (k === 'v1' && v) v1s.push(v.toLowerCase());
    }
    const ts = Number(tsRaw);
    if (!tsRaw || !Number.isFinite(ts) || !v1s.length) return { ok: false, reason: 'malformed Stripe-Signature' };
    if (Math.abs(Math.floor(nowMs / 1000) - ts) > 300) return { ok: false, reason: 'stale Stripe timestamp' };
    const expected = hmacHex(`${tsRaw}.${rawBody}`);
    return v1s.some((cand) => safeEqual(cand, expected)) ? { ok: true } : { ok: false, reason: 'invalid Stripe signature' };
  }

  if (provider === 'sentry') {
    const sig = h('sentry-hook-signature');
    if (!sig) return { ok: false, reason: 'missing Sentry-Hook-Signature' };
    return safeEqual(sig.toLowerCase(), hmacHex(rawBody)) ? { ok: true } : { ok: false, reason: 'invalid Sentry signature' };
  }

  // Generic webhook: accept X-Webhook-Signature (sha256=<hex> or <hex>) OR X-Webhook-Secret.
  const sig = h('x-webhook-signature');
  if (sig) {
    const hex = sig.toLowerCase().startsWith('sha256=') ? sig.slice(7).toLowerCase() : sig.toLowerCase();
    return safeEqual(hex, hmacHex(rawBody)) ? { ok: true } : { ok: false, reason: 'invalid X-Webhook-Signature' };
  }
  const direct = h('x-webhook-secret');
  if (direct) {
    return safeEqual(direct, secret) ? { ok: true } : { ok: false, reason: 'invalid X-Webhook-Secret' };
  }
  return { ok: false, reason: 'missing X-Webhook-Signature or X-Webhook-Secret' };
}

/** Stripe sends the smallest unit of a currency: cents, or whole yen where there are none. */
function stripeAmount(units: number, currency: string): string {
  let digits = 2;
  try { digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2; } catch { /* not a currency code Intl knows */ }
  return (units / 10 ** digits).toFixed(digits);
}

/** Normalize provider-specific webhook headers + JSON into filterable fields & concise human summaries. */
export function parseProviderWebhook(
  provider: WebhookProvider,
  headers: { get(name: string): string | null | undefined },
  payload: unknown,
  rawBody: string,
  routineName: string,
  triggerType: EventRoutineTrigger,
): {
  handshakeResponse?: Record<string, unknown>;
  ignoreReason?: string;
  summary: string;
  fields: Record<string, string>;
} {
  const h = (name: string) => (headers.get(name) ?? '').trim();
  const obj = payload && typeof payload === 'object' ? (payload as Record<string, any>) : null;
  const flatStrings = obj
    ? Object.fromEntries(Object.entries(obj).filter(([, v]) => typeof v === 'string').map(([k, v]) => [k, String(v).slice(0, 400)]))
    : {};

  if (provider === 'github') {
    const ghEvent = h('x-github-event') || String(obj?.event ?? '');
    if (ghEvent === 'ping') {
      return { handshakeResponse: { ok: true, pong: true, zen: obj?.zen ?? null }, summary: 'GitHub ping', fields: { source: 'github', event: 'ping' } };
    }
    const action = typeof obj?.action === 'string' ? obj.action : '';
    const eventFull = action ? `${ghEvent}.${action}` : ghEvent;
    const repo = String(obj?.repository?.full_name ?? '');
    const sender = String(obj?.sender?.login ?? '');
    const branch = typeof obj?.ref === 'string' ? obj.ref.replace(/^refs\/heads\//, '') : '';
    const title = String(obj?.pull_request?.title ?? obj?.issue?.title ?? obj?.release?.name ?? obj?.head_commit?.message ?? '').split('\n')[0].slice(0, 120);
    const num = obj?.pull_request?.number ?? obj?.issue?.number;
    const summary = `GitHub ${eventFull || 'webhook'}${repo ? ` on ${repo}` : ''}${title ? `: ${title}` : ''}${num ? ` (#${num})` : ''}`.slice(0, 220);
    return {
      summary,
      fields: {
        ...flatStrings,
        source: 'github',
        event: eventFull || ghEvent,
        eventFull,
        eventBase: ghEvent,
        action,
        repo,
        sender,
        branch,
        title,
        summary,
        body: rawBody.slice(0, 4000),
      },
    };
  }

  if (provider === 'slack') {
    if (obj?.type === 'url_verification' && typeof obj?.challenge === 'string') {
      return { handshakeResponse: { challenge: obj.challenge }, summary: 'Slack url_verification', fields: { source: 'slack', event: 'url_verification' } };
    }
    const ev = obj?.event && typeof obj.event === 'object' ? obj.event : null;
    if (ev?.bot_id || ev?.subtype === 'bot_message') {
      return { ignoreReason: 'bot_message', summary: 'Slack bot echo ignored', fields: { source: 'slack', event: String(ev?.type ?? '') } };
    }
    const evType = String(ev?.type ?? obj?.type ?? '');
    const channel = String(ev?.channel ?? '');
    const user = String(ev?.user ?? '');
    const text = String(ev?.text ?? '').slice(0, 200);
    const summary = `Slack ${evType || 'event'}${channel ? ` in ${channel}` : ''}${text ? `: ${text.slice(0, 120)}` : ''}`.slice(0, 220);
    return {
      summary,
      fields: {
        ...flatStrings,
        source: 'slack',
        event: evType,
        eventFull: evType,
        eventBase: evType,
        channel,
        user,
        text,
        summary,
        body: rawBody.slice(0, 4000),
      },
    };
  }

  if (provider === 'linear') {
    const type = String(obj?.type ?? '');
    const action = String(obj?.action ?? '');
    const eventFull = type && action ? `${type}.${action}` : (type || action);
    const data = obj?.data && typeof obj.data === 'object' ? obj.data : null;
    const team = String(data?.team?.key ?? data?.team?.name ?? '');
    const state = String(data?.state?.name ?? '');
    const identifier = String(data?.identifier ?? '');
    const title = String(data?.title ?? data?.body ?? '').slice(0, 120);
    const summary = `Linear ${eventFull || 'event'}${identifier ? ` ${identifier}` : ''}${title ? `: ${title}` : ''}`.slice(0, 220);
    return {
      summary,
      fields: {
        ...flatStrings,
        source: 'linear',
        event: eventFull,
        eventFull,
        eventBase: type,
        action,
        team,
        state,
        title,
        summary,
        body: rawBody.slice(0, 4000),
      },
    };
  }

  if (provider === 'stripe') {
    const evType = String(obj?.type ?? '');
    const dataObj = obj?.data?.object && typeof obj.data.object === 'object' ? obj.data.object : null;
    const customer = String(dataObj?.customer_email ?? dataObj?.customer ?? '');
    const status = String(dataObj?.status ?? '');
    const amountCents = typeof dataObj?.amount_paid === 'number' ? dataObj.amount_paid : (typeof dataObj?.amount_total === 'number' ? dataObj.amount_total : dataObj?.amount);
    const currency = typeof dataObj?.currency === 'string' ? dataObj.currency.toUpperCase() : '';
    const amountStr = typeof amountCents === 'number' && currency ? ` (${stripeAmount(amountCents, currency)} ${currency})` : '';
    const summary = `Stripe ${evType || 'event'}${amountStr}${customer ? ` · ${customer}` : ''}`.slice(0, 220);
    return {
      summary,
      fields: {
        ...flatStrings,
        source: 'stripe',
        event: evType,
        eventFull: evType,
        eventBase: evType.split('.')[0] ?? evType,
        customer,
        status,
        summary,
        body: rawBody.slice(0, 4000),
      },
    };
  }

  if (provider === 'sentry') {
    const resource = h('sentry-hook-resource') || String(obj?.resource ?? '');
    const action = String(obj?.action ?? '');
    const eventFull = resource && action ? `${resource}.${action}` : (resource || action);
    const issue = obj?.data?.issue ?? obj?.data?.event ?? obj?.data;
    const title = String(issue?.title ?? obj?.message ?? '').slice(0, 120);
    const project = String(issue?.project?.slug ?? issue?.project?.name ?? '');
    const level = String(issue?.level ?? '');
    const summary = `Sentry ${eventFull || 'event'}${project ? ` [${project}]` : ''}${title ? `: ${title}` : ''}`.slice(0, 220);
    return {
      summary,
      fields: {
        ...flatStrings,
        source: 'sentry',
        event: eventFull,
        eventFull,
        eventBase: resource || action,
        action,
        project,
        level,
        title,
        summary,
        body: rawBody.slice(0, 4000),
      },
    };
  }

  // Generic webhook
  let summary = `Webhook received for ${routineName}`;
  if (obj) {
    const hint = obj.event ?? obj.type ?? obj.title ?? obj.subject ?? obj.action ?? obj.message;
    if (typeof hint === 'string' && hint.trim()) summary = `${triggerType}: ${hint.trim().slice(0, 160)}`;
  } else if (rawBody.trim()) {
    summary = `${triggerType}: ${rawBody.trim().slice(0, 120)}`;
  }
  const eventVal = String(obj?.event ?? obj?.type ?? obj?.action ?? '');
  return {
    summary,
    fields: {
      ...flatStrings,
      event: eventVal,
      eventFull: eventVal,
      eventBase: eventVal.split('.')[0] ?? eventVal,
      summary,
      body: rawBody.slice(0, 4000),
    },
  };
}

export function fireEventRoutine(
  routine: EventRoutine,
  opts: { eventSummary: string; payload?: unknown; bypassCooldown?: boolean },
): { fired: boolean; reason?: string; runId?: string | null; logId?: string } {
  if (pauseState().paused) return { fired: false, reason: 'paused' };
  const ts = now();
  if (!opts.bypassCooldown && routine.cooldownSec > 0 && routine.lastFiredAt && ts - routine.lastFiredAt < routine.cooldownSec * 1000) {
    return { fired: false, reason: 'cooldown' };
  }
  const agent = getAgent(routine.agentId);
  if (!agent) return { fired: false, reason: 'agent_not_found' };

  const payloadText = opts.payload !== undefined
    ? (typeof opts.payload === 'string' ? opts.payload : JSON.stringify(opts.payload, null, 2)).slice(0, 6000)
    : '';
  const expandedPrompt = routine.prompt.includes('{{event}}')
    ? routine.prompt.replace(/\{\{event\}\}/g, () => payloadText || opts.eventSummary)
    : `${routine.prompt}\n\n[Trigger event (${routine.triggerType}${routine.triggerType === 'webhook' && routine.webhookProvider !== 'generic' ? `/${routine.webhookProvider}` : ''}): ${opts.eventSummary}]${payloadText ? `\n\`\`\`\n${payloadText}\n\`\`\`` : ''}`;

  const chat = ensureMainChat(agent.id);
  let runId: string | null = null;
  let status = 'triggered';
  try {
    const run = startRun({
      agentId: agent.id,
      chatId: chat.id,
      origin: 'routine',
      input: expandedPrompt,
      showInput: false,
      from: { kind: 'routine', id: routine.id, name: routine.name },
    });
    runId = run.id;
  } catch (e: any) {
    status = 'failed';
    log.warn('event-routines', `failed starting run for ${routine.id}: ${e?.message ?? e}`);
  }

  const logId = newId('evrun');
  db.prepare('INSERT INTO event_routine_runs(id,routine_id,agent_id,run_id,trigger_type,event_summary,status,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(logId, routine.id, agent.id, runId, routine.triggerType, opts.eventSummary.slice(0, 300), status, ts);
  db.prepare('UPDATE event_routines SET last_fired_at=?, fire_count=fire_count+1, updated_at=? WHERE id=?').run(ts, ts, routine.id);
  emitRoutines(agent.id);
  return runId ? { fired: true, runId, logId } : { fired: false, reason: 'failed', logId };
}

/** Broadcast an internal Kanto event to all enabled matching event-driven routines. Never throws. */
export function emitRoutineEvent(
  triggerType: EventRoutineTrigger,
  ctx: { summary: string; fields?: Record<string, string>; payload?: unknown },
): number {
  try {
    if (pauseState().paused) return 0;
    const candidates = (db.prepare('SELECT * FROM event_routines WHERE trigger_type=? AND enabled=1').all(triggerType) as any[]).map(toEventRoutine);
    let fired = 0;
    const fields = { summary: ctx.summary, ...(ctx.fields ?? {}) };
    for (const r of candidates) {
      if (!matchesFilter(r, fields)) continue;
      const res = fireEventRoutine(r, { eventSummary: ctx.summary, payload: ctx.payload });
      if (res.fired) fired++;
    }
    return fired;
  } catch (e: any) {
    log.warn('event-routines', `emitRoutineEvent(${triggerType}): ${e?.message ?? e}`);
    return 0;
  }
}

/** GitHub's own limit for a webhook, and the largest of the providers here. */
const MAX_HOOK_BODY = 25_000_000;

/** Public token-authenticated webhook route: POST /api/routines/hooks/:token */
export const routineHooksRoute = new Hono();
routineHooksRoute.post('/:token', async (c) => {
  const incoming = c.req.param('token') ?? '';
  if (!incoming || incoming.length < 10) return c.json({ error: 'invalid hook token' }, 404);
  const candidates = db.prepare('SELECT * FROM event_routines WHERE webhook_token IS NOT NULL AND enabled=1').all() as any[];
  const matched = candidates.find((r) => typeof r.webhook_token === 'string' && safeEqual(r.webhook_token, incoming));
  if (!matched) return c.json({ error: 'hook not found or disabled' }, 404);
  const routine = toEventRoutine(matched);

  // Whole, because a signature covers all of it: a cut-off body would be refused as forged.
  const rawBody = await c.req.text();
  if (rawBody.length > MAX_HOOK_BODY) return c.json({ error: 'payload too large' }, 413);

  if (routine.hasWebhookSecret) {
    const secret = await keychain.get(webhookSecretAccount(routine.id));
    if (!secret) {
      log.warn('event-routines', `webhook ${routine.id}: signing secret missing from Keychain`);
      return c.json({ error: 'webhook signing secret unavailable' }, 500);
    }
    const check = verifyWebhookSignature(routine.webhookProvider, secret, rawBody, c.req.raw.headers);
    if (!check.ok) {
      log.warn('event-routines', `webhook ${routine.id} (${routine.webhookProvider}) signature rejected: ${check.reason}`);
      return c.json({ error: check.reason || 'invalid signature' }, 401);
    }
  }

  const ct = c.req.header('content-type') ?? '';
  let payload: unknown = rawBody;
  if (ct.includes('application/json') || rawBody.trim().startsWith('{') || rawBody.trim().startsWith('[')) {
    try { payload = JSON.parse(rawBody); } catch { payload = rawBody.slice(0, 12_000); }
  } else {
    payload = rawBody.slice(0, 12_000);
  }

  const parsed = parseProviderWebhook(routine.webhookProvider, c.req.raw.headers, payload, rawBody, routine.name, routine.triggerType);
  if (parsed.handshakeResponse) {
    return c.json(parsed.handshakeResponse, 200);
  }
  if (parsed.ignoreReason) {
    return c.json({ ok: true, fired: false, reason: parsed.ignoreReason }, 200);
  }
  if (!matchesFilter(routine, parsed.fields)) {
    return c.json({ ok: true, fired: false, reason: 'filtered' }, 200);
  }
  const res = fireEventRoutine(routine, { eventSummary: parsed.summary, payload });
  return c.json({ ok: true, ...res }, res.fired ? 202 : 200);
});
