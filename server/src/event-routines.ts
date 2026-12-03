import { Hono } from 'hono';
import { getAgent } from './agents.js';
import { appendRow } from './chats.js';
import { db, now } from './db.js';
import { hub } from './lib/hub.js';
import { newId, safeEqual, token } from './lib/ids.js';
import { log } from './lib/log.js';
import { pauseState } from './policy.js';
import { routinesChat } from './routines.js';
import { startRun } from './runs.js';
import type { EventRoutine, EventRoutineRun, EventRoutineTrigger } from './types.js';

export const EVENT_ROUTINE_TRIGGERS: EventRoutineTrigger[] = [
  'webhook',
  'vault_change',
  'feed_match',
  'run_completed',
  'task_completed',
  'librarian_proposal',
  'composio_event',
];

const toEventRoutine = (r: any): EventRoutine => ({
  id: r.id,
  agentId: r.agent_id,
  name: r.name,
  prompt: r.prompt,
  triggerType: r.trigger_type,
  filter: JSON.parse(r.filter_json || '{}'),
  webhookToken: r.webhook_token ?? null,
  webhookPath: r.webhook_token ? `/api/routines/hooks/${r.webhook_token}` : null,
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
  const cooldownSec = Math.max(0, Math.min(86_400, Math.round(Number(input.cooldownSec ?? 60))));
  const cleanFilter: Record<string, string> = {};
  if (input.filter && typeof input.filter === 'object') {
    for (const [k, v] of Object.entries(input.filter)) {
      if (typeof v === 'string' && v.trim()) cleanFilter[k.slice(0, 40)] = v.trim().slice(0, 200);
    }
  }
  db.prepare(`
    INSERT INTO event_routines(id,agent_id,name,prompt,trigger_type,filter_json,webhook_token,cooldown_sec,enabled,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)
  `).run(id, agent.id, name, prompt, input.triggerType, JSON.stringify(cleanFilter), webhookToken, cooldownSec, input.enabled === false ? 0 : 1, ts, ts);
  emitRoutines(agent.id);
  return getEventRoutine(id)!;
}

export function updateEventRoutine(
  id: string,
  patch: Partial<{ name: string; prompt: string; triggerType: EventRoutineTrigger; filter: Record<string, string>; cooldownSec: number; enabled: boolean; rotateToken: boolean }>,
): EventRoutine | null {
  const cur = getEventRoutine(id);
  if (!cur) return null;
  const name = typeof patch.name === 'string' && patch.name.trim() ? patch.name.trim().slice(0, 120) : cur.name;
  const prompt = typeof patch.prompt === 'string' && patch.prompt.trim() ? patch.prompt.trim().slice(0, 8000) : cur.prompt;
  const triggerType = patch.triggerType && EVENT_ROUTINE_TRIGGERS.includes(patch.triggerType) ? patch.triggerType : cur.triggerType;
  const cooldownSec = typeof patch.cooldownSec === 'number' ? Math.max(0, Math.min(86_400, Math.round(patch.cooldownSec))) : cur.cooldownSec;
  const enabled = typeof patch.enabled === 'boolean' ? patch.enabled : cur.enabled;
  const filter = patch.filter && typeof patch.filter === 'object'
    ? Object.fromEntries(Object.entries(patch.filter).filter(([, v]) => typeof v === 'string' && v.trim()).map(([k, v]) => [k.slice(0, 40), String(v).trim().slice(0, 200)]))
    : cur.filter;
  const needsToken = triggerType === 'webhook' || triggerType === 'composio_event';
  let webhookToken = cur.webhookToken;
  if (needsToken && (!webhookToken || patch.rotateToken)) webhookToken = `hook_${token(18)}`;
  if (!needsToken) webhookToken = null;

  db.prepare(`
    UPDATE event_routines SET name=?, prompt=?, trigger_type=?, filter_json=?, webhook_token=?, cooldown_sec=?, enabled=?, updated_at=? WHERE id=?
  `).run(name, prompt, triggerType, JSON.stringify(filter), webhookToken, cooldownSec, enabled ? 1 : 0, now(), id);
  emitRoutines(cur.agentId);
  return getEventRoutine(id);
}

export function deleteEventRoutine(id: string): boolean {
  const cur = getEventRoutine(id);
  if (!cur) return false;
  db.prepare('DELETE FROM event_routines WHERE id=?').run(id);
  emitRoutines(cur.agentId);
  return true;
}

export function listEventRoutineRuns(routineId: string, limit = 30): EventRoutineRun[] {
  return (db.prepare('SELECT * FROM event_routine_runs WHERE routine_id=? ORDER BY created_at DESC LIMIT ?').all(routineId, Math.min(limit, 100)) as any[]).map(toEventRoutineRun);
}

function matchesFilter(routine: EventRoutine, ctx: Record<string, string>): boolean {
  for (const [k, wanted] of Object.entries(routine.filter)) {
    if (!wanted) continue;
    const actual = (ctx[k] ?? '').toLowerCase();
    const w = wanted.toLowerCase();
    if (k === 'keyword' || k === 'contains') {
      const hay = Object.values(ctx).join(' ').toLowerCase();
      if (!hay.includes(w)) return false;
    } else if (k === 'pathPrefix') {
      const targetPath = (ctx.path ?? ctx.pathPrefix ?? '').toLowerCase();
      if (!targetPath.startsWith(w)) return false;
    } else if (actual !== w && !actual.includes(w)) {
      return false;
    }
  }
  return true;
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
    ? routine.prompt.replace(/\{\{event\}\}/g, payloadText || opts.eventSummary)
    : `${routine.prompt}\n\n[Trigger event (${routine.triggerType}): ${opts.eventSummary}]${payloadText ? `\n\`\`\`\n${payloadText}\n\`\`\`` : ''}`;

  const chat = routinesChat(agent);
  appendRow(chat.id, 'event', {
    type: 'event',
    event: 'routine',
    text: `Event routine "${routine.name}" triggered (${routine.triggerType}): ${opts.eventSummary.slice(0, 140)}`,
    ref: routine.id,
  });

  let runId: string | null = null;
  let status = 'triggered';
  try {
    const run = startRun({
      agentId: agent.id,
      chatId: chat.id,
      origin: 'routine',
      input: expandedPrompt,
      display: `[${routine.name}] ${opts.eventSummary}`,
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
  return { fired: true, runId, logId };
}

/** Broadcast an internal Kano event to all enabled matching event-driven routines. Never throws. */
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

/** Public token-authenticated webhook route: POST /api/routines/hooks/:token */
export const routineHooksRoute = new Hono();
routineHooksRoute.post('/:token', async (c) => {
  const incoming = c.req.param('token') ?? '';
  if (!incoming || incoming.length < 10) return c.json({ error: 'invalid hook token' }, 404);
  const candidates = db.prepare("SELECT * FROM event_routines WHERE webhook_token IS NOT NULL AND enabled=1").all() as any[];
  const matched = candidates.find((r) => typeof r.webhook_token === 'string' && safeEqual(r.webhook_token, incoming));
  if (!matched) return c.json({ error: 'hook not found or disabled' }, 404);
  const routine = toEventRoutine(matched);

  const ct = c.req.header('content-type') ?? '';
  let payload: unknown = null;
  let summary = `Webhook received for ${routine.name}`;
  try {
    if (ct.includes('application/json')) {
      payload = await c.req.json();
      if (payload && typeof payload === 'object') {
        const obj = payload as any;
        const hint = obj.event ?? obj.type ?? obj.title ?? obj.subject ?? obj.action ?? obj.message;
        if (typeof hint === 'string' && hint.trim()) summary = `${routine.triggerType}: ${hint.trim().slice(0, 160)}`;
      }
    } else {
      const text = (await c.req.text()).slice(0, 12_000);
      payload = text;
      if (text.trim()) summary = `${routine.triggerType}: ${text.trim().slice(0, 120)}`;
    }
  } catch {
    payload = null;
  }

  const filterFields: Record<string, string> = {
    summary,
    body: typeof payload === 'string' ? payload : JSON.stringify(payload ?? ''),
    ...(payload && typeof payload === 'object' ? Object.fromEntries(Object.entries(payload as any).filter(([, v]) => typeof v === 'string').map(([k, v]) => [k, String(v)])) : {}),
  };
  if (!matchesFilter(routine, filterFields)) {
    return c.json({ ok: true, fired: false, reason: 'filtered' }, 200);
  }
  const res = fireEventRoutine(routine, { eventSummary: summary, payload });
  return c.json({ ok: true, ...res }, res.fired ? 202 : 200);
});
