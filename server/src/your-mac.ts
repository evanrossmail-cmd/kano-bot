import { getSetting, now, setSetting } from './db.js';
import { listConnectedClients } from './devices.js';
import { hub } from './lib/hub.js';
import { newId } from './lib/ids.js';
import { log } from './lib/log.js';
import type { Risk } from './policy.js';
import type { YourMacMode, YourMacRequest, YourMacStatus } from './types.js';

/**
 * Your Mac: agents look at and work on the owner's own Macs, through the Kanto app running there.
 *
 * The app on each Mac decides whether it can be worked on: the switch, the mode and the macOS
 * permissions live on that Mac and are only reported here, so nothing on the server (or an agent)
 * can turn the feature on. A request travels to the Mac over the live event stream every Kanto app
 * already holds, and the Mac posts the answer back. If the Mac is asleep, closed or switched off,
 * the agent is told so instead of waiting.
 *
 * Adapted from Freefall (github.com/walidboulanouar/freefall, MIT): look first, prefer accessibility
 * elements to raw coordinates, show where it is about to act, ask before what cannot be undone,
 * Esc twice stops everything.
 */

const ONLINE_GRACE_MS = 90_000;
const STOP_HOLD_MS = 15_000;
const KNOWN_KEY = 'yourMac.known';
const EVER_KEY = 'yourMac.everEnabled';

interface KnownMac { deviceId: string; name: string; enabled: boolean; mode: YourMacMode; lastSeenAt: number }

const statuses = new Map<string, YourMacStatus>();
const stoppedUntil = new Map<string, number>();
/** Runs that worked on a Mac recently, so Esc twice there can stop them. */
const runsByMac = new Map<string, Map<string, number>>();
interface Pending { deviceId: string; resolve: (r: YourMacReply) => void; timer: NodeJS.Timeout }
const pending = new Map<string, Pending>();

export interface YourMacReply {
  ok: boolean;
  error?: string;
  result?: Record<string, unknown>;
  /** A JPEG or PNG screenshot as a data URL. */
  image?: string;
}

const MODES: YourMacMode[] = ['look', 'background', 'drive'];
const clean = (s: unknown, max: number) => (typeof s === 'string' ? s.trim().slice(0, max) : '');

function knownMacs(): KnownMac[] {
  const raw = getSetting<KnownMac[]>(KNOWN_KEY, []);
  return Array.isArray(raw) ? raw.filter((m) => m && typeof m.deviceId === 'string') : [];
}

function rememberMac(s: YourMacStatus) {
  const list = knownMacs().filter((m) => m.deviceId !== s.deviceId);
  list.unshift({ deviceId: s.deviceId, name: s.name, enabled: s.enabled, mode: s.mode, lastSeenAt: s.lastSeenAt });
  setSetting(KNOWN_KEY, list.slice(0, 12));
}

/** Whether any Mac has ever been switched on: until then agents are not offered the tools at all. */
export const yourMacEverEnabled = () => getSetting<boolean>(EVER_KEY, false);

let onFirstEnable: (() => void) | null = null;
/** Called once, the first time any Mac is switched on (index.ts reprovisions agents so they get the tools). */
export function setYourMacFirstEnableHook(fn: () => void) { onFirstEnable = fn; }

/** The Kanto app on a Mac reports its switch, mode and permissions (on launch, on change, and every minute). */
export function reportMacStatus(deviceId: string, input: Record<string, any>): YourMacStatus {
  const id = clean(deviceId, 80);
  if (!id) throw new Error('This Mac did not say who it is.');
  const perms = input.permissions && typeof input.permissions === 'object' ? input.permissions : {};
  const display = input.display && typeof input.display === 'object' ? input.display : null;
  const prev = statuses.get(id);
  const next: YourMacStatus = {
    deviceId: id,
    name: clean(input.name, 80) || prev?.name || 'Mac',
    enabled: input.enabled === true,
    mode: MODES.includes(input.mode) ? input.mode : 'background',
    permissions: { screen: perms.screen === true, accessibility: perms.accessibility === true, microphone: perms.microphone === true },
    display: display && Number(display.width) > 0 && Number(display.height) > 0
      ? { width: Math.round(Number(display.width)), height: Math.round(Number(display.height)) }
      : null,
    frontApp: clean(input.frontApp, 80) || null,
    talkAgentId: clean(input.talkAgentId, 40) || null,
    appVersion: clean(input.appVersion, 40) || null,
    lastSeenAt: now(),
  };
  statuses.set(id, next);
  const changed = !prev || prev.enabled !== next.enabled || prev.mode !== next.mode || prev.name !== next.name
    || prev.permissions.screen !== next.permissions.screen || prev.permissions.accessibility !== next.permissions.accessibility;
  if (changed) {
    rememberMac(next);
    hub.emit({ type: 'changed', what: 'devices' });
    if (!next.enabled) {
      // Switching off answers anything still waiting on this Mac.
      for (const [rid, p] of pending) if (p.deviceId === id) settle(rid, { ok: false, error: `${next.name} was switched off for agents.` });
    }
  }
  if (next.enabled && !yourMacEverEnabled()) {
    setSetting(EVER_KEY, true);
    try { onFirstEnable?.(); } catch (e: any) { log.warn('your-mac', `first enable: ${e?.message ?? e}`); }
  }
  return next;
}

const isStreaming = (deviceId: string) => listConnectedClients().some((c) => c.id === deviceId);

export interface YourMacListing extends YourMacStatus { online: boolean; ready: boolean; problem: string | null }

function describe(s: YourMacStatus): YourMacListing {
  const online = isStreaming(s.deviceId) && now() - s.lastSeenAt < ONLINE_GRACE_MS;
  let problem: string | null = null;
  if (!online) problem = `${s.name} is not online (the Kanto app there is closed, or the Mac is asleep).`;
  else if (!s.enabled) problem = `${s.name} has not been opened to agents. The owner turns it on in the Kanto app on that Mac: Settings → Your Mac.`;
  else if (!s.permissions.screen) problem = `${s.name} has not given Kanto Screen Recording permission yet.`;
  return { ...s, online, ready: problem === null, problem };
}

/** Every Mac that has reported in, newest first, including ones seen before this server started. */
export function listYourMacs(): YourMacListing[] {
  const out = new Map<string, YourMacListing>();
  for (const s of statuses.values()) out.set(s.deviceId, describe(s));
  for (const k of knownMacs()) {
    if (out.has(k.deviceId)) continue;
    out.set(k.deviceId, {
      ...describe({ deviceId: k.deviceId, name: k.name, enabled: k.enabled, mode: k.mode, permissions: { screen: false, accessibility: false, microphone: false }, display: null, frontApp: null, talkAgentId: null, appVersion: null, lastSeenAt: k.lastSeenAt }),
      online: false,
      ready: false,
      problem: `${k.name} is not online (the Kanto app there is closed, or the Mac is asleep).`,
    });
  }
  return [...out.values()].sort((a, b) => Number(b.ready) - Number(a.ready) || b.lastSeenAt - a.lastSeenAt);
}

export function forgetMac(deviceId: string) {
  statuses.delete(deviceId);
  setSetting(KNOWN_KEY, knownMacs().filter((m) => m.deviceId !== deviceId));
  hub.emit({ type: 'changed', what: 'devices' });
}

const norm = (s: string) => s.toLowerCase().replace(/[’']/g, '').replace(/\s+/g, ' ').trim();

/**
 * Which Mac a tool call means. A name or id the agent gave wins; otherwise the Mac the message came
 * from, if it is open to agents; otherwise the only ready Mac. Several ready Macs and no hint is an error
 * that names them, so the agent asks instead of guessing.
 */
export function resolveMac(query?: string | null, originDevice?: string | null): YourMacListing {
  const all = listYourMacs();
  const q = norm(query ?? '');
  if (q) {
    const hit = all.find((m) => m.deviceId.toLowerCase() === q) ?? all.find((m) => norm(m.name) === q) ?? all.find((m) => norm(m.name).includes(q));
    if (!hit) throw new Error(`No Mac called "${query}". ${macsLine(all)}`);
    if (!hit.ready) throw new Error(hit.problem ?? `${hit.name} is not ready.`);
    return hit;
  }
  const ready = all.filter((m) => m.ready);
  const origin = norm(originDevice ?? '');
  if (origin) {
    const fromOrigin = ready.find((m) => origin === norm(m.name) || origin.startsWith(norm(m.name)));
    if (fromOrigin) return fromOrigin;
  }
  if (ready.length === 1) return ready[0];
  if (!ready.length) {
    const first = all[0];
    throw new Error(first?.problem ?? 'No Mac is open to agents. The owner turns this on in the Kanto app on the Mac they want you to use: Settings → Your Mac.');
  }
  throw new Error(`Several Macs are open to you: ${ready.map((m) => m.name).join(', ')}. Pass mac with the one the owner means, or ask them.`);
}

function macsLine(all = listYourMacs()): string {
  const ready = all.filter((m) => m.ready).map((m) => m.name);
  return ready.length ? `Macs open to you: ${ready.join(', ')}.` : 'No Mac is open to agents right now.';
}

function settle(id: string, reply: YourMacReply) {
  const p = pending.get(id);
  if (!p) return false;
  pending.delete(id);
  clearTimeout(p.timer);
  p.resolve(reply);
  return true;
}

export interface MacRequestMeta {
  agent?: { id: string; name: string; avatarShape: string; avatarColor: string } | null;
  chatId?: string | null;
  runId?: string | null;
  /** What the companion shows while it works, e.g. "Clicking Send". */
  label?: string | null;
}

/** Sends one request to a Mac and waits for its answer. Never throws: failures come back as { ok: false }. */
export function requestMac(deviceId: string, op: YourMacRequest['op'], args: Record<string, unknown>, meta: MacRequestMeta = {}, timeoutMs = 25_000): Promise<YourMacReply> {
  const held = stoppedUntil.get(deviceId) ?? 0;
  if (held > now()) {
    return Promise.resolve({ ok: false, error: 'The owner pressed Esc twice on this Mac to stop agents. Stop now, and only continue on their Mac if they ask again.' });
  }
  if (meta.runId) {
    const runs = runsByMac.get(deviceId) ?? new Map<string, number>();
    runs.set(meta.runId, now());
    for (const [rid, at] of runs) if (now() - at > 30 * 60_000) runs.delete(rid);
    runsByMac.set(deviceId, runs);
  }
  const id = newId('ym');
  return new Promise<YourMacReply>((resolve) => {
    const timer = setTimeout(() => settle(id, { ok: false, error: 'The Mac did not answer in time. It may be asleep or busy; look again before acting.' }), timeoutMs);
    timer.unref?.();
    pending.set(id, { deviceId, resolve, timer });
    const request: YourMacRequest = {
      id,
      op,
      args,
      agent: meta.agent ?? null,
      chatId: meta.chatId ?? null,
      label: meta.label ?? null,
    };
    hub.emit({ type: 'your_mac', deviceId, request });
  });
}

/** The Mac's answer to a request. Only the Mac it was sent to can answer it. */
export function deliverMacResult(deviceId: string, requestId: string, body: Record<string, any>): boolean {
  const p = pending.get(requestId);
  if (!p || p.deviceId !== deviceId) return false;
  const image = typeof body.image === 'string' && /^data:image\/(jpeg|png);base64,/.test(body.image) ? body.image : undefined;
  return settle(requestId, {
    ok: body.ok === true,
    error: body.ok === true ? undefined : clean(body.error, 600) || 'The Mac could not do that.',
    result: body.result && typeof body.result === 'object' && !Array.isArray(body.result) ? body.result : undefined,
    image,
  });
}

/**
 * Esc twice on a Mac: answer everything waiting on it, refuse new requests for a moment, and stop the
 * runs that were working on it. Returns how many runs were stopped.
 */
export async function stopFromMac(deviceId: string, stop: (runId: string) => Promise<boolean>): Promise<number> {
  stoppedUntil.set(deviceId, now() + STOP_HOLD_MS);
  for (const [rid, p] of pending) if (p.deviceId === deviceId) settle(rid, { ok: false, error: 'The owner pressed Esc twice to stop.' });
  const runs = [...(runsByMac.get(deviceId)?.keys() ?? [])];
  runsByMac.delete(deviceId);
  let stopped = 0;
  for (const runId of runs) {
    try { if (await stop(runId)) stopped++; } catch { /* already finished */ }
  }
  hub.emit({ type: 'changed', what: 'devices' });
  return stopped;
}

/** For the agent's per-message context: which Macs it can work on right now. */
export function yourMacPromptLine(): string | null {
  const all = listYourMacs();
  if (!all.length) return null;
  const ready = all.filter((m) => m.ready);
  if (!ready.length) return 'Owner\'s Macs open to you (your_mac_* tools): none right now.';
  return `Owner's Macs open to you (your_mac_* tools): ${ready.map((m) => `${m.name} (${m.mode === 'look' ? 'look only' : m.mode === 'drive' ? 'real mouse and keyboard' : 'works in the background'}${m.frontApp ? `, ${m.frontApp} in front` : ''})`).join('; ')}.`;
}

export const YOUR_MAC_GUIDANCE = 'Your Mac: the your_mac_* tools reach the owner\'s own Macs (their real apps, files and accounts), not the agents\' computer. Use them only when the owner asks for something on their Mac. Look first (your_mac_look), prefer element ids from your_mac_find to raw coordinates, do one step at a time, and check the screenshot each action returns before the next. Never type passwords there. If the owner presses Esc twice, stop.';

// ---------- risk: what needs the owner's approval ----------

export interface MacTarget {
  app?: string | null;
  role?: string | null;
  name?: string | null;
  secure?: boolean;
  /** The focused or targeted field's label, for typing. */
  field?: string | null;
}

export interface MacActionArgs {
  action: string;
  text?: string;
  key?: string;
  url?: string;
  app?: string;
}

const SEND = /\b(send|post|reply|reply all|forward|submit|publish|tweet|share|comment|invite|respond|rsvp)\b/i;
const DELETE = /\b(delete|remove|trash|erase|discard|destroy|uninstall|empty|wipe|unsubscribe|deactivate|revoke|cancel (my )?(subscription|order|account|plan|membership)|clear (all|history|data)|format|reset)\b/i;
const PURCHASE = /\b(buy|pay|purchase|checkout|check out|place (your )?order|order now|subscribe|donate|confirm (payment|purchase|order)|add (a )?(card|payment)|upgrade|book now|reserve|transfer)\b/i;
const SENSITIVE_FIELD = /\b(password|passcode|passphrase|pin|card number|cvv|cvc|security code|ssn|social security|one[- ]time|otp|2fa|verification code|recovery|seed|private key|api key|secret)\b/i;
const MESSAGING_APPS = /\b(messages|mail|outlook|slack|discord|whatsapp|telegram|signal|teams|messenger|spark|superhuman|airmail|mimestream|thunderbird|wechat|line)\b/i;
const VAULT_APPS = /\b(1password|bitwarden|lastpass|dashlane|keepass|keepassxc|enpass|nordpass|keychain access|passwords)\b/i;
const SENDING_KEYS = /^(cmd\+)?(enter|return)$|^(cmd|ctrl)\+(shift\+)?(enter|return|d)$/i;
const DELETING_KEYS = /^(cmd\+)(delete|backspace)$|^(cmd\+shift\+)(delete|backspace)$|^shift\+delete$/i;

export interface MacRisk { risk: Risk; reason: string | null }

/** Freefall's rule, in Kanto's terms: ask before sending, deleting, paying, or anything to do with passwords. */
export function classifyMacAction(a: MacActionArgs, target: MacTarget | null): MacRisk {
  const app = target?.app ?? '';
  const name = (target?.name ?? '').replace(/\s+/g, ' ').trim();
  if (VAULT_APPS.test(app)) return { risk: 'secret', reason: `acts in ${app}` };
  if (a.action === 'type') {
    if (target?.secure || SENSITIVE_FIELD.test(target?.field ?? '') || SENSITIVE_FIELD.test(name)) return { risk: 'secret', reason: 'types into a password or security field' };
    if (MESSAGING_APPS.test(app) && /\n/.test(a.text ?? '')) return { risk: 'external-send', reason: `typing a new line in ${app} can send` };
    return { risk: 'internal', reason: null };
  }
  if (a.action === 'key') {
    const k = (a.key ?? '').toLowerCase().replace(/\s+/g, '');
    if (SENDING_KEYS.test(k) && MESSAGING_APPS.test(app)) return { risk: 'external-send', reason: `${a.key} in ${app} sends` };
    if (DELETING_KEYS.test(k)) return { risk: 'destructive', reason: `${a.key} deletes` };
    return { risk: 'internal', reason: null };
  }
  if (['click', 'double_click', 'right_click', 'press'].includes(a.action)) {
    if (!name) return { risk: 'internal', reason: null };
    if (PURCHASE.test(name)) return { risk: 'purchase', reason: `"${name}" may spend money` };
    if (DELETE.test(name)) return { risk: 'destructive', reason: `"${name}" may delete something` };
    if (SEND.test(name)) return { risk: 'external-send', reason: `"${name}" may send something` };
  }
  return { risk: 'internal', reason: null };
}
