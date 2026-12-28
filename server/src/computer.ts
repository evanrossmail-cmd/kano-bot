import { getAgent } from './agents.js';
import { localProvider } from './computers/local.js';
import { orgoProvider } from './computers/orgo-provider.js';
import { SetupRequired, type ComputerProvider, type MachineStatus, type ProviderId } from './computers/provider.js';
import { db, getSetting, now, setSetting } from './db.js';
import { hub } from './lib/hub.js';
import { log } from './lib/log.js';
import { addChatNote } from './notes.js';
import type { Agent, ComputerState } from './types.js';
import { recordComputer } from './usage.js';

export { SetupRequired };

/**
 * The agents' computer (adapted from the Grokbot clone's computer.ts).
 *
 * One machine for the whole install, from one of two backends (computers/):
 * a Linux virtual machine on this Mac, or Orgo's cloud computer. Each agent
 * that needs a desktop gets its own desktop on that machine, up to the
 * backend's limit. Separate desktops keep agents' work apart; they are not
 * separate machines.
 *
 * Rules this module enforces, whatever the backend:
 *   - Kanto never creates a computer on its own. The owner sets it up from the
 *     Computer tab, where the size and any cost are shown.
 *   - It never creates a second machine. When every desktop is in use by
 *     agents that are mid-task, further desktop work waits in a visible queue.
 *   - One party at a time may send input to a desktop: the owner (after Take
 *     control) or one agent run. The others wait.
 */
const PROVIDERS: Record<ProviderId, ComputerProvider> = { local: localProvider, orgo: orgoProvider };

/** Which backend this install uses. Local unless the owner chose Orgo, or an Orgo computer already exists from before. */
export function providerId(): ProviderId {
  const chosen = getSetting<string | null>('computer.provider', null);
  if (chosen === 'local' || chosen === 'orgo') return chosen;
  return row().orgo_id && row().orgo_id !== 'kanobot' ? 'orgo' : 'local';
}
export const provider = (): ComputerProvider => PROVIDERS[providerId()];

/** Switch backend. Each backend remembers its own machine; desktops and holds belong to the machine, so they are cleared. */
export async function setProvider(next: ProviderId): Promise<ComputerState> {
  const cur = providerId();
  const r = row();
  if (next !== cur) {
    setSetting(`computer.id:${cur}`, r.orgo_id ?? null);
    const known = getSetting<string | null>(`computer.id:${next}`, null);
    if (r.status === 'running' && r.running_since && PROVIDERS[cur].billed) recordComputer((now() - r.running_since) / 1000, cur);
    db.prepare("UPDATE computer SET orgo_id=?, status='absent', error=NULL, running_since=NULL, updated_at=? WHERE id=1").run(known, now());
    db.prepare('DELETE FROM screens').run();
    db.prepare('DELETE FROM takeovers').run();
    holds.clear();
    wakeAll();
    log.info('computer', `backend changed from ${cur} to ${next}`);
  }
  setSetting('computer.provider', next);
  return refreshComputer();
}

const idleMinutes = () => getSetting<number>(`computer.idleMinutes:${providerId()}`, providerId() === 'orgo' ? getSetting('computer.idleSuspendMinutes', 20) : 0);
export const setIdleMinutes = (m: number) => setSetting(`computer.idleMinutes:${providerId()}`, m);

const HOLD_IDLE_MS = 90_000;
const WAIT_LIMIT_MS = 10 * 60_000;

function row() {
  let r = db.prepare('SELECT * FROM computer WHERE id=1').get() as any;
  if (!r) { db.prepare("INSERT INTO computer(id,status,updated_at) VALUES (1,'absent',?)").run(now()); r = db.prepare('SELECT * FROM computer WHERE id=1').get(); }
  return r;
}

// ---------- input ownership ----------
interface Hold { runId: string; agentId: string; chatId: string | null; since: number; lastUsed: number }
/** Which agent run currently owns input on each screen (in memory: a restart ends every run's hold, which is the safe direction). */
const holds = new Map<string, Hold>();
interface Waiter { agentId: string; runId: string | null; chatId: string | null; reason: 'display-limit' | 'input-held' | 'owner-control'; since: number; wake: () => void }
const waiters = new Set<Waiter>();

const takeoverFor = (screenId: string) => db.prepare('SELECT * FROM takeovers WHERE screen_id=?').get(screenId) as { screen_id: string; agent_id: string; since: number } | undefined;
export const ownerControls = (screenId: string) => !!takeoverFor(screenId);

function wakeAll() { for (const w of [...waiters]) w.wake(); }
function emit() {
  void computerState()
    .then((state) => hub.emit({ type: 'computer', state }))
    .catch((e) => log.warn('computer', `state emit failed: ${e?.message ?? e}`));
}

async function wait(w: Omit<Waiter, 'wake' | 'since'>, until: () => boolean, deadline: number): Promise<boolean> {
  while (!until()) {
    const left = deadline - Date.now();
    if (left <= 0) return false;
    await new Promise<void>((resolve) => {
      const entry: Waiter = { ...w, since: now(), wake: () => { waiters.delete(entry); clearTimeout(t); resolve(); } };
      const t = setTimeout(entry.wake, Math.min(left, 5000));
      waiters.add(entry);
      emit();
    });
  }
  return true;
}

function sweepHolds() {
  for (const [screen, h] of holds) if (Date.now() - h.lastUsed > HOLD_IDLE_MS) { holds.delete(screen); wakeAll(); }
}

/** A finished run gives up the screen it was driving. */
export function releaseRun(runId: string) {
  let freed = false;
  for (const [screen, h] of holds) if (h.runId === runId) { holds.delete(screen); freed = true; }
  if (freed) { wakeAll(); emit(); }
}

export interface InputGrant { computerId: string; screenId: string; agent: Agent; note: string | null }

/**
 * Called before every agent action on the desktop. Returns once this run owns
 * input on the agent's screen, or throws with an explanation the agent can relay.
 */
export async function acquireInput(agentId: string, run: { id: string; chat_id: string } | null): Promise<InputGrant> {
  const deadline = Date.now() + WAIT_LIMIT_MS;
  const runId = run?.id ?? `adhoc:${agentId}`;
  const { computerId, screenId, agent } = await screenFor(agentId, runId, run?.chat_id ?? null, deadline);
  let note: string | null = null;
  sweepHolds();
  if (ownerControls(screenId)) {
    const since = takeoverFor(screenId)!.since;
    const ok = await wait({ agentId, runId, chatId: run?.chat_id ?? null, reason: 'owner-control' }, () => !ownerControls(screenId), deadline);
    if (!ok) throw new Error('The owner has taken control of this screen and has not handed it back. Stop using the computer for now and tell them you are waiting.');
    note = `The owner took control of your screen for ${Math.max(1, Math.round((Date.now() - since) / 1000))} seconds and has handed it back. The screen may have changed: take a fresh screenshot before acting.`;
  }
  const mine = () => { const h = holds.get(screenId); return !h || h.runId === runId || Date.now() - h.lastUsed > HOLD_IDLE_MS; };
  if (!mine()) {
    const ok = await wait({ agentId, runId, chatId: run?.chat_id ?? null, reason: 'input-held' }, () => mine() && !ownerControls(screenId), deadline);
    if (!ok) throw new Error('Another of your sessions is using this screen and has not finished. Try again later.');
    note = (note ? `${note} ` : '') + 'Another session was using this screen before you: take a fresh screenshot before acting.';
  }
  const prev = holds.get(screenId);
  holds.set(screenId, { runId, agentId, chatId: run?.chat_id ?? null, since: prev?.runId === runId ? prev.since : now(), lastUsed: Date.now() });
  db.prepare('UPDATE screens SET last_used_at=? WHERE agent_id=?').run(now(), agentId);
  if (prev?.runId !== runId) emit();
  return { computerId, screenId, agent, note };
}

// ---------- owner takeover ----------
export async function takeControl(agentId: string): Promise<ComputerState> {
  const s = db.prepare('SELECT screen_id FROM screens WHERE agent_id=?').get(agentId) as any;
  if (!s) throw new Error('This agent has no screen yet.');
  db.prepare('INSERT OR REPLACE INTO takeovers(screen_id,agent_id,since) VALUES (?,?,?)').run(s.screen_id, agentId, now());
  holds.delete(s.screen_id); // the agent's hold is suspended; its next action waits for hand-back
  log.info('computer', `owner took control of screen ${s.screen_id} (agent ${agentId})`);
  emit();
  return computerState();
}
export async function handBack(agentId: string): Promise<ComputerState> {
  const s = db.prepare('SELECT screen_id FROM screens WHERE agent_id=?').get(agentId) as any;
  const t = s ? takeoverFor(s.screen_id) : undefined;
  if (s && t) {
    db.prepare('DELETE FROM takeovers WHERE screen_id=?').run(s.screen_id);
    const chat = db.prepare("SELECT chat_id FROM runs WHERE agent_id=? AND status IN ('running','waiting') ORDER BY started_at DESC LIMIT 1").get(agentId) as any;
    const agent = getAgent(agentId);
    if (agent?.activeChatId || chat) addChatNote(chat?.chat_id ?? agent!.activeChatId!, agentId, 'The owner used your computer screen directly and has handed it back. Look at the screen as it is now before continuing.');
    log.info('computer', `owner handed back screen ${s.screen_id}`);
    wakeAll();
  }
  emit();
  return computerState();
}

// ---------- state ----------
let progressLine: string | null = null;
const toStatus = (m: MachineStatus): ComputerState['status'] => (m === 'missing' ? 'absent' : m);

export async function computerState(): Promise<ComputerState> {
  const r = row();
  const p = provider();
  const ready = await p.readiness().catch((e) => ({ ok: false, title: 'The computer backend could not be checked', detail: String(e?.message ?? e) }));
  const screens = (db.prepare('SELECT agent_id, screen_id, last_used_at FROM screens').all() as any[]).map((s) => ({ agentId: s.agent_id, screenId: s.screen_id, lastUsedAt: s.last_used_at }));
  sweepHolds();
  const rate = p.billed ? getSetting<number | null>('usage.computerUsdPerHour', null) : null;
  return {
    provider: p.id, providerLabel: p.label, billed: p.billed, sleepVerb: p.sleepVerb, sleepNote: p.sleepNote, resources: p.resources(),
    configured: ready.ok, setup: ready.ok ? null : { title: ready.title ?? 'Not set up', detail: ready.detail ?? '', command: (ready as any).command ?? null },
    status: ready.ok ? r.status : 'unconfigured', computerId: r.orgo_id, progress: r.status === 'creating' ? progressLine : null, error: r.error, screens, maxScreens: p.maxScreens(),
    control: screens.map((s) => {
      const t = takeoverFor(s.screenId);
      const h = holds.get(s.screenId);
      return t ? { screenId: s.screenId, owner: 'owner' as const, agentId: s.agentId, runId: null, since: t.since } : h ? { screenId: s.screenId, owner: 'agent' as const, agentId: h.agentId, runId: h.runId, since: h.since } : { screenId: s.screenId, owner: 'none' as const, agentId: s.agentId, runId: null, since: null };
    }),
    queue: [...waiters].map((w) => ({ agentId: w.agentId, runId: w.runId, chatId: w.chatId, reason: w.reason, since: w.since })),
    idleSuspendMinutes: idleMinutes(),
    estimatedHourlyCost: rate == null ? null : { amount: rate, currency: 'USD', basis: 'the hourly rate you entered in Settings → Usage' },
    runningSince: r.running_since,
  };
}

function setStatus(status: ComputerState['status'], extra: { id?: string; error?: string | null } = {}) {
  const r = row();
  // Book runtime whenever the computer leaves the running state, so usage is measured rather than guessed.
  if (r.status === 'running' && status !== 'running' && r.running_since && provider().billed) recordComputer((now() - r.running_since) / 1000, providerId());
  const since = status === 'running' ? (r.status === 'running' && r.running_since ? r.running_since : now()) : null;
  db.prepare('UPDATE computer SET status=?, orgo_id=COALESCE(?, orgo_id), error=?, running_since=?, updated_at=? WHERE id=1').run(status, extra.id ?? null, extra.error ?? null, since, now());
  emit();
}

function forgetLocally() {
  db.prepare("UPDATE computer SET orgo_id=NULL, status='absent', error=NULL, running_since=NULL WHERE id=1").run();
  db.prepare('DELETE FROM screens').run();
  db.prepare('DELETE FROM takeovers').run();
  holds.clear();
}

let creating: Promise<ComputerState> | null = null;
/** The owner's explicit action: set up the one machine. Never called by an agent. Returns at once; progress arrives as events. */
export function createComputer(): Promise<ComputerState> {
  if (creating) return computerState();
  const p = provider();
  const r = row();
  if (r.orgo_id && r.status !== 'error') return computerState();
  progressLine = 'Starting…';
  setStatus('creating');
  let last = 0;
  creating = p.create((line) => { progressLine = line; if (Date.now() - last > 1500) { last = Date.now(); emit(); } })
    .then((id) => { progressLine = null; setStatus('running', { id }); return computerState(); })
    .catch((e: any) => { progressLine = null; setStatus(row().orgo_id ? 'error' : 'absent', { error: String(e?.message ?? e).slice(0, 400) }); log.warn('computer', `setup failed: ${e?.message ?? e}`); return computerState(); })
    .finally(() => { creating = null; });
  return computerState();
}

const inflight = new Map<string, Promise<string>>();
let suspending: Promise<void> | null = null;

/** Make sure the existing computer is running; wakes it if allowed. Throws if there is none. */
export function ensureComputer(): Promise<string> {
  const existing = inflight.get('c');
  if (existing) return existing;
  const run = (async () => {
    await suspending?.catch(() => {});
    const p = provider();
    const ready = await p.readiness();
    if (!ready.ok) throw new SetupRequired('computer', ready.title ?? 'The computer is not set up', ready.detail ?? '');
    let r = row();
    if (!r.orgo_id && p.id === 'local') { await refreshComputer(); r = row(); } // a machine made with scripts/kano-vm.sh is picked up here
    if (r.status === 'creating') throw new Error('The computer is still being set up. Try again in a few minutes.');
    if (!r.orgo_id) throw new SetupRequired('computer', 'No computer has been set up yet', p.id === 'local' ? 'Open the Computer tab and choose "Set up the computer". It runs on this Mac and costs nothing.' : 'Open the Computer tab and choose "Create the computer". Kanto Bot does not create paid computers on its own.');
    try {
      const st = await p.status(r.orgo_id);
      if (st === 'missing') { forgetLocally(); emit(); throw new SetupRequired('computer', 'The computer no longer exists', 'It was removed outside Kanto Bot. Set it up again from the Computer tab.'); }
      if (st === 'running') { if (r.status !== 'running') setStatus('running'); return r.orgo_id as string; }
      if (!getSetting('computer.autoWake', true)) throw new Error('The computer is not running and starting it automatically is turned off. Start it from the Computer tab.');
      setStatus(st === 'suspended' || st === 'suspending' ? 'resuming' : 'starting');
      await p.wake(r.orgo_id, st);
      setStatus('running');
      return r.orgo_id as string;
    } catch (e: any) {
      if (!(e instanceof SetupRequired)) setStatus(row().orgo_id ? 'error' : 'absent', { error: String(e?.message ?? e).slice(0, 400) });
      throw e;
    } finally { inflight.delete('c'); }
  })();
  inflight.set('c', run);
  return run;
}

/** Get (or lease) this agent's desktop. Waits in the queue when every desktop is busy; never evicts an agent mid-task. */
export async function screenFor(agentId: string, runId: string | null = null, chatId: string | null = null, deadline = Date.now() + WAIT_LIMIT_MS): Promise<{ computerId: string; screenId: string; agent: Agent }> {
  const computerId = await ensureComputer();
  const p = provider();
  const agent = getAgent(agentId);
  if (!agent) throw new Error('That agent no longer exists.');
  for (;;) {
    const mine = db.prepare('SELECT screen_id FROM screens WHERE agent_id=?').get(agentId) as any;
    if (mine) {
      if (await p.ensureScreen(computerId, mine.screen_id, agent)) return { computerId, screenId: mine.screen_id, agent };
      db.prepare('DELETE FROM screens WHERE agent_id=?').run(agentId);
    }
    const leased = db.prepare('SELECT agent_id, screen_id, last_used_at FROM screens ORDER BY last_used_at ASC').all() as any[];
    const taken = new Set<string>(leased.map((l) => l.screen_id));
    let screenId = await p.allocateScreen(computerId, taken, agent, leased.length > 0);
    if (!screenId) {
      // Every desktop is leased. Reuse one only from an agent that is not working and that the owner is not using.
      sweepHolds();
      const idle = leased.find((l) => !holds.has(l.screen_id) && !ownerControls(l.screen_id) && !db.prepare("SELECT 1 FROM runs WHERE agent_id=? AND status IN ('running','waiting')").get(l.agent_id));
      if (idle) {
        db.prepare('DELETE FROM screens WHERE agent_id=?').run(idle.agent_id);
        screenId = idle.screen_id;
        await p.releaseScreen(computerId, idle.screen_id, getAgent(idle.agent_id));
      }
    }
    if (screenId) {
      db.prepare('INSERT OR REPLACE INTO screens(agent_id,screen_id,last_used_at) VALUES (?,?,?)').run(agentId, screenId, now());
      if (!(await p.ensureScreen(computerId, screenId, agent))) { db.prepare('DELETE FROM screens WHERE agent_id=?').run(agentId); throw new Error('That desktop could not be started.'); }
      emit();
      return { computerId, screenId, agent };
    }
    const ok = await wait({ agentId, runId, chatId, reason: 'display-limit' }, () => false, Math.min(deadline, Date.now() + 5000));
    if (!ok && Date.now() >= deadline) throw new Error(`All ${p.maxScreens()} desktops on the computer are in use by other agents that are still working. This request waited and was not started; try again when one finishes.`);
  }
}

export function suspendComputer(reason = 'manual'): Promise<void> {
  if (suspending) return suspending;
  const run = (async () => {
    const r = row();
    if (!r.orgo_id) return;
    log.info('computer', `putting ${r.orgo_id} to sleep (${reason})`);
    setStatus('suspending');
    try {
      await provider().sleep(r.orgo_id);
      // A machine that was shut down loses its running desktops; the leases stay, and each desktop is started again on next use.
      holds.clear();
      setStatus(providerId() === 'local' ? 'stopped' : 'suspended');
    } catch (e: any) { setStatus('running', { error: String(e?.message ?? e).slice(0, 400) }); throw e; }
  })();
  suspending = run;
  run.finally(() => { suspending = null; }).catch(() => {});
  return run;
}

/** Refresh status from the backend. Does not wake the computer. */
export async function refreshComputer(): Promise<ComputerState> {
  const p = provider();
  let r = row();
  if (r.status === 'creating' && creating) return computerState();
  if (!(await p.readiness().catch(() => ({ ok: false }))).ok) return computerState();
  try {
    // The local machine has one fixed name, so one that already exists (made by scripts/kano-vm.sh) is adopted.
    if (!r.orgo_id && p.id === 'local' && (await p.status('kanobot')) !== 'missing') {
      db.prepare('UPDATE computer SET orgo_id=? WHERE id=1').run('kanobot');
      r = row();
    }
    if (r.orgo_id) {
      const st = await p.status(r.orgo_id);
      if (st === 'missing') { forgetLocally(); emit(); }
      else if (toStatus(st) !== r.status || r.error) setStatus(toStatus(st));
    } else if (r.status !== 'absent') setStatus('absent');
  } catch (e: any) {
    if (r.status !== 'error') setStatus('error', { error: `Could not reach the computer: ${String(e?.message ?? e).slice(0, 200)}` });
  }
  return computerState();
}

/** Remove the computer. The local machine is deleted with its files; an Orgo computer is only forgotten here. */
export async function removeComputer(): Promise<{ state: ComputerState; note: string }> {
  const r = row();
  let note = 'There was no computer to remove.';
  if (r.orgo_id) note = (await provider().remove(r.orgo_id)).note;
  forgetLocally();
  emit();
  return { state: await computerState(), note };
}

// ---------- idle suspension and runtime metering ----------
let viewers = 0;
let lastBusy = Date.now();
export const viewerOpened = () => { viewers++; lastBusy = Date.now(); };
export const viewerClosed = () => { viewers = Math.max(0, viewers - 1); lastBusy = Date.now(); };

export function startComputerWatcher() {
  const t = setInterval(() => {
    const r = row();
    if (r.status !== 'running' || !r.orgo_id) return;
    // Meter runtime in slices so a crash loses at most a few minutes of accounting.
    if (r.running_since && now() - r.running_since > 5 * 60_000) {
      if (provider().billed) recordComputer((now() - r.running_since) / 1000, providerId());
      db.prepare('UPDATE computer SET running_since=? WHERE id=1').run(now());
    }
    sweepHolds();
    const busy = viewers > 0 || holds.size > 0 || !!db.prepare("SELECT 1 FROM takeovers LIMIT 1").get() || !!db.prepare("SELECT 1 FROM runs WHERE status IN ('running','waiting') LIMIT 1").get();
    if (busy) { lastBusy = Date.now(); return; }
    const minutes = idleMinutes();
    if (minutes > 0 && Date.now() - lastBusy > minutes * 60_000) suspendComputer('idle').catch((e) => log.warn('computer', `idle sleep failed: ${e?.message ?? e}`));
  }, 60_000);
  t.unref?.();
}
