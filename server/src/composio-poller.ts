import { config } from './config.js';
import { connectedToolkits, executeTool, isReadOnlySlug, toolkitOfSlug } from './connections.js';
import { getSetting, setSetting } from './db.js';
import { emitRoutineEvent, listEventRoutines } from './event-routines.js';
import { integrationKey } from './integrations.js';
import { log } from './lib/log.js';
import { pauseState } from './policy.js';
import type { EventRoutine } from './types.js';

export interface ComposioPollResult {
  checkedToolkits: string[];
  emitted: number;
  seeded: number;
  skipped?: string;
  errors: string[];
  at: number;
}

export interface ComposioPollDeps {
  hasKey?: () => Promise<boolean>;
  listToolkits?: () => Promise<Set<string>>;
  runTool?: (slug: string, args: Record<string, unknown>) => Promise<{ data?: unknown; error?: unknown }>;
  /** For tests or explicit manual seeding bypass. Default false for inbox/custom feeds so old items don't spam on first run. */
  emitOnFirstPoll?: boolean;
}

const MAX_SEEN = 250;
let timer: NodeJS.Timeout | null = null;
let polling = false;
let lastResult: ComposioPollResult | null = null;

function seenKey(bucket: string): string {
  return `composio.poller.seen.${bucket}`;
}

function loadSeen(bucket: string): { initialized: boolean; ids: Set<string> } {
  const raw = getSetting<string[] | null>(seenKey(bucket), null);
  if (!Array.isArray(raw)) return { initialized: false, ids: new Set() };
  return { initialized: true, ids: new Set(raw.filter((x) => typeof x === 'string')) };
}

function saveSeen(bucket: string, ids: Set<string>) {
  const arr = [...ids].slice(-MAX_SEEN);
  setSetting(seenKey(bucket), arr);
}

function extractItems(data: unknown, keys: string[]): any[] {
  if (!data) return [];
  if (Array.isArray(data)) return data;
  if (typeof data === 'object') {
    const obj = data as Record<string, any>;
    for (const k of keys) {
      if (Array.isArray(obj[k])) return obj[k];
    }
    if (obj.data && typeof obj.data === 'object') {
      return extractItems(obj.data, keys);
    }
    if (obj.response_data && typeof obj.response_data === 'object') {
      return extractItems(obj.response_data, keys);
    }
  }
  return [];
}

function inferToolkit(r: EventRoutine): string | null {
  const explicit = (r.filter.toolkit ?? '').trim().toLowerCase();
  if (explicit) return explicit;
  const ev = (r.filter.event ?? '').trim().toLowerCase();
  if (ev.includes('.')) return ev.split('.')[0];
  const pollTool = (r.filter.pollTool ?? '').trim();
  if (pollTool) return toolkitOfSlug(pollTool);
  return null;
}

async function pollGmail(
  runTool: NonNullable<ComposioPollDeps['runTool']>,
  emitOnFirstPoll: boolean,
): Promise<{ emitted: number; seeded: number }> {
  const res = await runTool('GMAIL_FETCH_EMAILS', { max_results: 10, query: 'newer_than:1d' });
  if (res.error) throw new Error(typeof res.error === 'string' ? res.error : JSON.stringify(res.error).slice(0, 200));
  const messages = extractItems(res.data, ['messages', 'emails', 'items']);
  const state = loadSeen('gmail');
  const nextSeen = new Set(state.ids);
  let emitted = 0;
  let seeded = 0;

  for (const m of messages) {
    const id = String(m?.messageId ?? m?.id ?? m?.threadId ?? '').trim();
    if (!id || nextSeen.has(id)) continue;
    nextSeen.add(id);
    if (!state.initialized && !emitOnFirstPoll) {
      seeded++;
      continue;
    }
    const subject = String(m?.subject ?? m?.payload?.headers?.find?.((h: any) => /^subject$/i.test(h?.name))?.value ?? '(no subject)').slice(0, 200);
    const from = String(m?.sender ?? m?.from ?? m?.payload?.headers?.find?.((h: any) => /^from$/i.test(h?.name))?.value ?? 'unknown sender').slice(0, 160);
    const snippet = String(m?.preview?.body ?? m?.snippet ?? m?.messageText ?? '').slice(0, 400);
    const fired = emitRoutineEvent('composio_event', {
      summary: `Gmail: ${subject} (from ${from})`,
      fields: {
        toolkit: 'gmail',
        event: 'gmail.new_message',
        from,
        subject,
        snippet,
        id,
      },
      payload: { id, from, subject, snippet, date: m?.messageTimestamp ?? m?.date ?? null },
    });
    if (fired > 0) emitted += fired;
  }

  if (!state.initialized || nextSeen.size !== state.ids.size) {
    saveSeen('gmail', nextSeen);
  }
  return { emitted, seeded };
}

async function pollGoogleCalendar(
  runTool: NonNullable<ComposioPollDeps['runTool']>,
): Promise<{ emitted: number; seeded: number }> {
  const nowMs = Date.now();
  const timeMin = new Date(nowMs).toISOString();
  const timeMax = new Date(nowMs + 30 * 60_000).toISOString();
  const res = await runTool('GOOGLECALENDAR_EVENTS_LIST', {
    timeMin,
    timeMax,
    singleEvents: true,
    maxResults: 15,
  });
  if (res.error) throw new Error(typeof res.error === 'string' ? res.error : JSON.stringify(res.error).slice(0, 200));
  const events = extractItems(res.data, ['items', 'events']);
  const state = loadSeen('googlecalendar');
  const nextSeen = new Set(state.ids);
  let emitted = 0;

  for (const ev of events) {
    const rawId = String(ev?.id ?? '').trim();
    const start = String(ev?.start?.dateTime ?? ev?.start?.date ?? '').trim();
    const key = rawId ? `${rawId}@${start}` : '';
    if (!key || nextSeen.has(key)) continue;
    nextSeen.add(key);
    const title = String(ev?.summary ?? ev?.title ?? '(untitled event)').slice(0, 200);
    const attendees = Array.isArray(ev?.attendees)
      ? ev.attendees.map((a: any) => a?.email ?? a?.displayName ?? '').filter(Boolean).join(', ').slice(0, 240)
      : '';
    const fired = emitRoutineEvent('composio_event', {
      summary: `Calendar upcoming: ${title}${start ? ` (${start})` : ''}`,
      fields: {
        toolkit: 'googlecalendar',
        event: 'googlecalendar.upcoming_event',
        title,
        start,
        attendees,
        id: rawId,
      },
      payload: { id: rawId, title, start, end: ev?.end?.dateTime ?? ev?.end?.date ?? null, attendees, link: ev?.htmlLink ?? null },
    });
    if (fired > 0) emitted += fired;
  }

  if (!state.initialized || nextSeen.size !== state.ids.size) {
    saveSeen('googlecalendar', nextSeen);
  }
  return { emitted, seeded: 0 };
}

async function pollCustomTool(
  slug: string,
  runTool: NonNullable<ComposioPollDeps['runTool']>,
  emitOnFirstPoll: boolean,
): Promise<{ emitted: number; seeded: number }> {
  const cleanSlug = slug.trim().toUpperCase();
  if (!isReadOnlySlug(cleanSlug)) {
    throw new Error(`Refused non-read-only Composio pollTool "${cleanSlug}".`);
  }
  const toolkit = toolkitOfSlug(cleanSlug);
  const bucket = `tool_${cleanSlug.toLowerCase()}`;
  const res = await runTool(cleanSlug, {});
  if (res.error) throw new Error(typeof res.error === 'string' ? res.error : JSON.stringify(res.error).slice(0, 200));
  const items = extractItems(res.data, ['items', 'messages', 'issues', 'events', 'results', 'records']);
  const state = loadSeen(bucket);
  const nextSeen = new Set(state.ids);
  let emitted = 0;
  let seeded = 0;

  for (const item of items.slice(0, 20)) {
    const id = String(item?.id ?? item?.ts ?? item?.number ?? item?.url ?? '').trim();
    if (!id || nextSeen.has(id)) continue;
    nextSeen.add(id);
    if (!state.initialized && !emitOnFirstPoll) {
      seeded++;
      continue;
    }
    const title = String(item?.title ?? item?.subject ?? item?.name ?? item?.text ?? id).slice(0, 180);
    const fired = emitRoutineEvent('composio_event', {
      summary: `${toolkit} (${cleanSlug}): ${title}`,
      fields: {
        toolkit,
        event: `${toolkit}.item`,
        pollTool: cleanSlug,
        title,
        id,
      },
      payload: item,
    });
    if (fired > 0) emitted += fired;
  }

  if (!state.initialized || nextSeen.size !== state.ids.size) {
    saveSeen(bucket, nextSeen);
  }
  return { emitted, seeded };
}

/** Poll connected Composio apps for any enabled `composio_event` routines. Never throws. */
export async function pollComposioEvents(deps: ComposioPollDeps = {}): Promise<ComposioPollResult> {
  const at = Date.now();
  const base: ComposioPollResult = { checkedToolkits: [], emitted: 0, seeded: 0, errors: [], at };
  if (polling) return { ...base, skipped: 'already_running' };
  if (pauseState().paused) return { ...base, skipped: 'paused' };

  const routines = listEventRoutines().filter((r) => r.enabled && r.triggerType === 'composio_event');
  if (!routines.length) {
    lastResult = { ...base, skipped: 'no_routines' };
    return lastResult;
  }

  polling = true;
  try {
    const hasKey = deps.hasKey ? await deps.hasKey() : Boolean(await integrationKey('composio'));
    if (!hasKey) {
      lastResult = { ...base, skipped: 'not_configured' };
      return lastResult;
    }
    const connected = deps.listToolkits ? await deps.listToolkits() : await connectedToolkits();
    const runTool = deps.runTool ?? executeTool;
    const emitOnFirstPoll = Boolean(deps.emitOnFirstPoll);

    const wantedToolkits = new Set<string>();
    const customPollTools = new Set<string>();
    let anyWildcard = false;

    for (const r of routines) {
      const pt = (r.filter.pollTool ?? '').trim();
      if (pt) customPollTools.add(pt.toUpperCase());
      const tk = inferToolkit(r);
      if (tk) wantedToolkits.add(tk);
      else anyWildcard = true;
    }

    if ((anyWildcard || wantedToolkits.has('gmail')) && connected.has('gmail')) {
      base.checkedToolkits.push('gmail');
      try {
        const g = await pollGmail(runTool, emitOnFirstPoll);
        base.emitted += g.emitted;
        base.seeded += g.seeded;
      } catch (e: any) {
        const msg = `gmail: ${e?.message ?? e}`;
        base.errors.push(msg);
        log.warn('composio-poller', msg);
      }
    }

    if ((anyWildcard || wantedToolkits.has('googlecalendar')) && connected.has('googlecalendar')) {
      base.checkedToolkits.push('googlecalendar');
      try {
        const cal = await pollGoogleCalendar(runTool);
        base.emitted += cal.emitted;
        base.seeded += cal.seeded;
      } catch (e: any) {
        const msg = `googlecalendar: ${e?.message ?? e}`;
        base.errors.push(msg);
        log.warn('composio-poller', msg);
      }
    }

    for (const slug of customPollTools) {
      const tk = toolkitOfSlug(slug);
      if (!connected.has(tk)) continue;
      base.checkedToolkits.push(`${tk}:${slug}`);
      try {
        const c = await pollCustomTool(slug, runTool, emitOnFirstPoll);
        base.emitted += c.emitted;
        base.seeded += c.seeded;
      } catch (e: any) {
        const msg = `${slug}: ${e?.message ?? e}`;
        base.errors.push(msg);
        log.warn('composio-poller', msg);
      }
    }

    lastResult = base;
    return base;
  } catch (e: any) {
    base.errors.push(String(e?.message ?? e));
    log.warn('composio-poller', `poll failed: ${e?.message ?? e}`);
    lastResult = base;
    return base;
  } finally {
    polling = false;
  }
}

export function composioPollerStatus(): { running: boolean; lastResult: ComposioPollResult | null } {
  return { running: Boolean(timer), lastResult };
}

export function startComposioPoller(intervalMs = 120_000) {
  if (timer || config.testMode) return;
  // Gentle initial poll after boot settles, then every 2 minutes
  const initial = setTimeout(() => { void pollComposioEvents(); }, 20_000);
  initial.unref?.();
  timer = setInterval(() => { void pollComposioEvents(); }, Math.max(30_000, intervalMs));
  timer.unref?.();
}

export function stopComposioPoller() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
