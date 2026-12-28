import { getAgent, mainAgent } from './agents.js';
import { listEventRoutines } from './event-routines.js';
import { OWNER, type Actor } from './history.js';
import { listPlaybooks } from './playbooks.js';
import { createRoutine, listRoutines } from './routines.js';
import { createGoal, listGoals } from './tasks.js';
import { createWatcher, listWatchers } from './watchers.js';

export type AutomationKind = 'scheduled' | 'event' | 'watcher' | 'goal' | 'playbook';

export interface AutomationItem {
  id: string;
  kind: AutomationKind;
  name: string;
  summary: string;
  agentId: string | null;
  enabled: boolean;
  triggerLabel: string;
  status: string;
  lastRunAt: number | null;
  nextRunAt: number | null;
}

export interface AutomationsOverview {
  items: AutomationItem[];
  counts: Record<AutomationKind, number>;
}

/**
 * Unified read model over Goals, Scheduled Routines, Event Triggers, Watchers, and Playbooks
 * so the owner sees one cohesive Automations workspace without losing any underlying detail.
 */
export async function listAutomations(agentId?: string): Promise<AutomationsOverview> {
  const [{ routines }, eventRoutines, watchers, goals, playbooks] = await Promise.all([
    listRoutines(agentId),
    Promise.resolve(listEventRoutines(agentId)),
    Promise.resolve(listWatchers()),
    Promise.resolve(listGoals()),
    Promise.resolve(listPlaybooks(agentId)),
  ]);

  const items: AutomationItem[] = [];

  for (const r of routines) {
    items.push({
      id: r.id,
      kind: 'scheduled',
      name: r.name,
      summary: r.prompt.slice(0, 220),
      agentId: r.agentId,
      enabled: r.enabled,
      triggerLabel: r.scheduleDisplay || r.schedule,
      status: r.lastStatus ?? (r.enabled ? 'active' : 'paused'),
      lastRunAt: typeof r.lastRunAt === 'number' ? r.lastRunAt : null,
      nextRunAt: typeof r.nextRunAt === 'number' ? r.nextRunAt : null,
    });
  }

  for (const e of eventRoutines) {
    items.push({
      id: e.id,
      kind: 'event',
      name: e.name,
      summary: e.prompt.slice(0, 220),
      agentId: e.agentId,
      enabled: e.enabled,
      triggerLabel: e.triggerType === 'webhook' ? `Webhook (${e.webhookProvider})` : e.triggerType.replace(/_/g, ' '),
      status: e.enabled ? 'listening' : 'paused',
      lastRunAt: e.lastFiredAt ?? null,
      nextRunAt: null,
    });
  }

  for (const w of watchers) {
    if (agentId && w.agentId && w.agentId !== agentId) continue;
    items.push({
      id: w.id,
      kind: 'watcher',
      name: w.name,
      summary: w.prompt ? w.prompt.slice(0, 220) : `Watch ${w.target}`,
      agentId: w.agentId ?? null,
      enabled: w.enabled,
      triggerLabel: `${w.kind === 'web' ? 'Web' : 'Folder'} · every ${Math.max(1, Math.round(w.intervalSec / 60))}m`,
      status: w.lastError ? 'error' : w.enabled ? 'watching' : 'paused',
      lastRunAt: w.lastCheckedAt ?? null,
      nextRunAt: null,
    });
  }

  for (const g of goals) {
    if (agentId && g.agentId && g.agentId !== agentId) continue;
    items.push({
      id: g.id,
      kind: 'goal',
      name: g.title,
      summary: g.detail.slice(0, 220),
      agentId: g.agentId ?? null,
      enabled: g.status === 'active',
      triggerLabel: g.kind === 'work' ? 'Work goal' : 'Personal goal',
      status: g.status,
      lastRunAt: g.updatedAt ?? null,
      nextRunAt: null,
    });
  }

  for (const p of playbooks) {
    items.push({
      id: p.id,
      kind: 'playbook',
      name: p.name,
      summary: p.description ? p.description.slice(0, 220) : `${p.steps.length} step${p.steps.length === 1 ? '' : 's'}`,
      agentId: p.agentId ?? null,
      enabled: p.enabled,
      triggerLabel: `Playbook · ${p.steps.length} step${p.steps.length === 1 ? '' : 's'}`,
      status: p.enabled ? p.lastStatus ?? 'ready' : 'paused',
      lastRunAt: p.lastRunAt ?? null,
      nextRunAt: null,
    });
  }

  const counts: Record<AutomationKind, number> = {
    scheduled: items.filter((i) => i.kind === 'scheduled').length,
    event: items.filter((i) => i.kind === 'event').length,
    watcher: items.filter((i) => i.kind === 'watcher').length,
    goal: items.filter((i) => i.kind === 'goal').length,
    playbook: items.filter((i) => i.kind === 'playbook').length,
  };

  return { items, counts };
}

function parseNaturalTime(text: string): { hour: number; minute: number } | null {
  const m12 = text.match(/\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i);
  if (m12) {
    let h = Number(m12[1]);
    const min = Number(m12[2] ?? '0');
    const ap = m12[3].toLowerCase();
    if (ap === 'pm' && h < 12) h += 12;
    if (ap === 'am' && h === 12) h = 0;
    if (h >= 0 && h <= 23 && min >= 0 && min <= 59) return { hour: h, minute: min };
  }
  const m24 = text.match(/\bat\s+(\d{1,2}):(\d{2})\b/i);
  if (m24) {
    const h = Number(m24[1]);
    const min = Number(m24[2]);
    if (h >= 0 && h <= 23 && min >= 0 && min <= 59) return { hour: h, minute: min };
  }
  if (/\bevery\s+morning\b|\bmorning\b/i.test(text)) return { hour: 8, minute: 0 };
  if (/\bevery\s+evening\b|\bevening\b/i.test(text)) return { hour: 18, minute: 0 };
  if (/\bevery\s+night\b|\btonight\b/i.test(text)) return { hour: 21, minute: 0 };
  return null;
}

const DAY_NUM: Record<string, number> = {
  sun: 0, sunday: 0,
  mon: 1, monday: 1,
  tue: 2, tues: 2, tuesday: 2,
  wed: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5,
  sat: 6, saturday: 6,
};

/** Parses natural-language cadence phrases into a Hermes schedule string, or null if none detected. */
export function inferScheduleFromText(raw: string): string | null {
  const text = raw.trim();
  const explicitCron = text.match(/\b((?:\*|\d+(?:-\d+)?(?:,\d+)*(?:\/\d+)?)\s+(?:\*|\d+(?:-\d+)?(?:,\d+)*(?:\/\d+)?)\s+(?:\*|\d+(?:-\d+)?(?:,\d+)*(?:\/\d+)?)\s+(?:\*|\d+(?:-\d+)?(?:,\d+)*(?:\/\d+)?)\s+(?:\*|\d+(?:-\d+)?(?:,\d+)*(?:\/\d+)?))\b/);
  if (explicitCron) return explicitCron[1];

  const everyMins = text.match(/\bevery\s+(\d+)\s*(?:m|min|mins|minute|minutes)\b/i);
  if (everyMins) return `every ${Math.max(1, Number(everyMins[1]))}m`;

  const everyHours = text.match(/\bevery\s+(\d+)\s*(?:h|hr|hrs|hour|hours)\b/i);
  if (everyHours) return `every ${Math.max(1, Number(everyHours[1]))}h`;

  if (/\b(?:every\s+hour|hourly)\b/i.test(text)) return 'every 1h';

  const t = parseNaturalTime(text) ?? { hour: 9, minute: 0 };

  if (/\b(?:every\s+weekday|weekdays|mon(?:day)?\s*(?:to|-|through)\s*fri(?:day)?)\b/i.test(text)) {
    return `${t.minute} ${t.hour} * * 1-5`;
  }
  if (/\b(?:every\s+weekend|weekends)\b/i.test(text)) {
    return `${t.minute} ${t.hour} * * 0,6`;
  }

  const dayMatch = text.match(/\bevery\s+(sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?)\b/i);
  if (dayMatch) {
    const dow = DAY_NUM[dayMatch[1].toLowerCase()];
    if (dow !== undefined) return `${t.minute} ${t.hour} * * ${dow}`;
  }

  if (/\b(?:every\s+day|daily|every\s+morning|every\s+evening|every\s+night)\b/i.test(text) || /\bat\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/i.test(text)) {
    return `${t.minute} ${t.hour} * * *`;
  }

  if (/\bweekly\b/i.test(text)) {
    return `${t.minute} ${t.hour} * * 1`;
  }

  return null;
}

function deriveShortTitle(description: string): string {
  const cleaned = description
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\b(?:every\s+(?:day|weekday|weekend|morning|evening|night|hour|\d+\s*(?:min|minute|minutes|hr|hour|hours)|(?:mon|tue|wed|thu|fri|sat|sun)\w*)|daily|weekly|hourly|at\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\b/gi, '')
    .replace(/^[\s,.:;-]+|[\s,.:;-]+$/g, '')
    .replace(/\s+/g, ' ');
  const base = cleaned || description.trim();
  const capped = base.charAt(0).toUpperCase() + base.slice(1);
  return capped.slice(0, 68);
}

export async function createAutomationFromDescription(input: {
  description: string;
  agentId?: string;
  name?: string;
  kindHint?: 'auto' | 'scheduled' | 'watcher' | 'goal';
  schedule?: string;
  url?: string;
}, actor: Actor = OWNER): Promise<{ kind: 'scheduled' | 'watcher' | 'goal'; item: unknown; summary: string }> {
  const description = input.description.trim();
  if (!description) throw new Error('Describe what you want automated.');
  const agent = (input.agentId ? getAgent(input.agentId) : null) ?? mainAgent();
  if (!agent) throw new Error('Create an agent first.');

  const title = (input.name?.trim() || deriveShortTitle(description)).slice(0, 80);
  const urlMatch = input.url?.trim() || description.match(/https?:\/\/[^\s<>)"'`]+/i)?.[0] || '';
  const looksLikeWatch = Boolean(urlMatch) && (input.kindHint === 'watcher' || /\b(watch|monitor|track|price|drop|change|changes|stock|back in stock|alert me when|notify me when)\b/i.test(description));

  if (input.kindHint === 'watcher' || (input.kindHint !== 'scheduled' && input.kindHint !== 'goal' && looksLikeWatch)) {
    if (!urlMatch) throw new Error('Include a web URL to watch.');
    const watcher = createWatcher({
      name: title,
      kind: 'web',
      target: urlMatch,
      conditionType: 'any_change',
      intervalSec: 1800,
      agentId: agent.id,
      prompt: `${description}\nOnly report if there is a meaningful update; otherwise stay silent.`,
      enabled: true,
    });
    return {
      kind: 'watcher',
      item: watcher,
      summary: `Created web watcher "${watcher.name}" checking ${urlMatch} every 30 minutes.`,
    };
  }

  const schedule = input.schedule?.trim() || inferScheduleFromText(description);
  if (input.kindHint === 'scheduled' || (input.kindHint !== 'goal' && schedule)) {
    const finalSchedule = schedule || '0 9 * * *';
    const routine = await createRoutine(agent, {
      name: title,
      prompt: `${description}\nDeliver a concise update in Main chat only when there is something actionable or worth reporting; otherwise reply with [SILENT].`,
      schedule: finalSchedule,
      continuity: true,
    }, actor);
    return {
      kind: 'scheduled',
      item: routine,
      summary: `Created scheduled automation "${routine.name}" (${routine.scheduleDisplay || finalSchedule}) for ${agent.name}.`,
    };
  }

  const goal = createGoal({
    title,
    detail: description,
    kind: 'personal',
    agentId: agent.id,
  }, actor);
  return {
    kind: 'goal',
    item: goal,
    summary: `Created ongoing goal "${goal.title}" assigned to ${agent.name}.`,
  };
}
