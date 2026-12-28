// The Computer tab: one agent's desktop, live. The same panel serves both backends
// (the Linux computer on this Mac and Orgo's cloud computer): the server relays either
// one over the same WebSocket and reports the same states. Whether the owner's mouse and
// keyboard reach the desktop is decided by the server, per message (server/src/vnc.ts);
// this panel only asks for control and mirrors who holds it.
import { useEffect, useReducer, useRef, useState } from 'react';
import type RFBType from '@novnc/novnc';
import { Hand, Monitor, Moon, MousePointer2, Power, RefreshCw } from 'lucide-react';
import type { Agent, ComputerState } from '@shared/types';
import { api } from '../../lib/api';
import { duration, elapsed } from '../../lib/format';
import { useAction, useNow } from '../../lib/hooks';
import { useStore } from '../../store';
import { computerStatusText } from '../../lib/computer';
import { Badge, Button, ConfirmButton, Empty, Notice, Spinner } from '../ui';

export function ComputerPanel({ agent }: { agent: Agent }) {
  const computer = useStore((s) => s.computer);
  const agents = useStore((s) => s.agents);
  const setView = useStore((s) => s.setView);
  const act = useAction();
  const panel = useRef<HTMLDivElement>(null);
  const [fullscreen,setFullscreen] = useState(false);
  useEffect(() => {
    const changed = () => setFullscreen(!!panel.current && document.fullscreenElement === panel.current);
    document.addEventListener('fullscreenchange',changed);
    return () => document.removeEventListener('fullscreenchange',changed);
  }, []);
  const [wanted, setWanted] = useState(false);
  useEffect(() => { setWanted(false); }, [agent.id]);
  useEffect(() => { api.get<{ state: ComputerState }>('/computer').then((c) => useStore.setState({ computer: c.state })).catch(() => {}); }, [agent.id]);
  const now = useNow(computer?.status === 'running', 30_000);

  const post = (path: string, body?: unknown) => act.run(async () => { const r = await api.post<ComputerState>(path, body); if (r && 'status' in r) useStore.setState({ computer: r }); });
  const name = (id: string | null) => agents.find((a) => a.id === id)?.name ?? 'An agent';

  if (!computer) return <div className="panel"><div className="loading loading--center"><Spinner /> Checking the computer…</div></div>;

  const screen = computer.screens.find((s) => s.agentId === agent.id);
  const control = screen ? computer.control.find((c) => c.screenId === screen.screenId) : undefined;
  const mine = control?.owner === 'owner';
  const queue = computer.queue;
  const busy = ['starting', 'resuming', 'suspending'].includes(computer.status);

  const local = computer.provider === 'local';
  const r = computer.resources;
  let stage: React.ReactNode;
  if (!['remote','host'].includes(agent.execTarget)) {
    stage = <Empty icon={<Monitor size={26} />} title={`${agent.name} does not use the computer`} action={<Button onClick={() => useStore.getState().openModal({ kind: 'agent-settings', agentId: agent.id, tab: 'access' })}>Change where it works</Button>}>
      {agent.execTarget === 'local' ? 'This agent runs commands in its own folder on this Mac instead. It has no desktop to show.' : 'This agent has no workspace for running commands or using a desktop.'}
    </Empty>;
  } else if (computer.status === 'unconfigured') {
    stage = <Empty icon={<Monitor size={26} />} title={computer.setup?.title ?? 'The computer is not set up'} action={<Button variant="agent" onClick={() => setView('settings', 'computer')}>Open Computer settings</Button>}>
      {computer.setup?.detail}
      {computer.setup?.command && <code className="screen-cmd">{computer.setup.command}</code>}
    </Empty>;
  } else if (computer.status === 'absent') {
    stage = local
      ? <Empty icon={<Monitor size={26} />} title="Set up the agents' computer" action={<ConfirmButton variant="agent" size="md" confirm="Download and set it up" busy={act.busy} onConfirm={() => post('/computer/create', { confirm: true })}>Set up the computer</ConfirmButton>}>
          Agents browse, use files and run commands on a small Linux computer that runs on this Mac, so they never drive the Mac's own screen. It is shared by all your agents, each with a separate desktop. Setting it up downloads Linux (about 2 GB) and takes a few minutes. While running it may use up to {r.memoryGb} GB of memory and {r.cpus} processor cores. No account, no charge.
          {computer.error && <span className="screen-error">Last attempt: {computer.error}</span>}
        </Empty>
      : <Empty icon={<Monitor size={26} />} title="No computer has been created yet" action={<ConfirmButton variant="agent" size="md" confirm="Create it (starts Orgo billing)" busy={act.busy} onConfirm={() => post('/computer/create', { confirm: true })}>Create the computer</ConfirmButton>}>
          One cloud computer is shared by all your agents, each with its own desktop on it. Creating it starts usage that Orgo bills to your account. It sleeps when idle.
          {computer.error && <span className="screen-error">Last attempt: {computer.error}</span>}
        </Empty>;
  } else if (computer.status === 'creating') {
    stage = <div className="screen-state"><Spinner size={22} /><span>Setting up the computer</span><span className="screen-state__fine">{computer.progress ?? 'Working…'}</span><span className="screen-state__fine">{local ? 'The first time takes a few minutes. You can keep using Kanto Bot meanwhile.' : 'This usually takes under a minute.'}</span></div>;
  } else if (busy) {
    stage = <div className="screen-state"><Spinner size={22} /><span>{computerStatusText(computer)}</span><span className="screen-state__fine">This usually takes under a minute.</span></div>;
  } else if (computer.status === 'suspended' || computer.status === 'stopped') {
    stage = <div className="screen-state"><Moon size={26} /><span>The computer is {local ? 'shut down' : 'asleep'}</span><span className="screen-state__fine">{local ? 'Starting it takes about half a minute. Files are as they were left; windows that were open are closed.' : 'Waking it resumes Orgo usage.'} It also starts by itself when an agent needs it.</span><Button variant="agent" busy={act.busy} icon={<Power size={15} />} onClick={() => post('/computer/wake')}>{local ? 'Start the computer' : 'Wake computer'}</Button></div>;
  } else if (computer.status === 'error') {
    stage = <div className="screen-state"><Notice tone="error">{computer.error ?? 'The computer reported a problem.'}</Notice><div className="confirm"><Button busy={act.busy} icon={<RefreshCw size={15} />} onClick={() => act.run(async () => { const c = await api.get<{ state: ComputerState }>('/computer?refresh=1'); useStore.setState({ computer: c.state }); })}>Check again</Button><Button busy={act.busy} icon={<Power size={15} />} onClick={() => post('/computer/wake')}>Try starting it</Button></div></div>;
  } else if (!screen && !wanted) {
    stage = <div className="screen-state"><Monitor size={26} /><span>{agent.name} has no desktop open yet</span><span className="screen-state__fine">One appears when {agent.name} starts work that needs it. {computer.screens.length >= computer.maxScreens ? `All ${computer.maxScreens} desktops are in use, so opening one waits in the queue.` : 'You can also open it now.'}</span><Button onClick={() => setWanted(true)}>Open {agent.name}'s desktop</Button></div>;
  } else {
    stage = <LiveScreen key={agent.id} agentId={agent.id} acceptInput={mine} agentName={agent.name} />;
  }

  const running = computer.status === 'running';
  const held = mine || control?.owner === 'agent';
  const holder = mine
    ? `You are in control. ${agent.name} waits until you hand it back.`
    : control?.owner === 'agent' ? `${name(control.agentId)} is working on this desktop. You are watching.`
    : screen ? 'This desktop is idle. You are watching.' : null;
  return (
    <div ref={panel} className="panel panel--computer">
      <div className="panel__head">
        <div className="panel__title">{agent.name}'s desktop <Badge tone={running ? 'ok' : computer.status === 'error' ? 'error' : 'neutral'}>{computerStatusText(computer)}</Badge></div>
        {running && screen && document.fullscreenEnabled && <Button size="sm" onClick={() => {
          const task = fullscreen ? document.exitFullscreen() : panel.current?.requestFullscreen();
          task?.catch(() => useStore.getState().notify("Could not change full screen mode.","error"));
        }}>{fullscreen ? 'Exit full screen' : 'Full screen'}</Button>}
        {running && screen && (
          <Button
            size="sm"
            variant={mine ? 'agent' : 'secondary'}
            busy={act.busy}
            icon={mine ? <Hand size={14} /> : <MousePointer2 size={14} />}
            onClick={() => post(`/agents/${agent.id}/${mine ? 'handback' : 'takeover'}`)}
          >
            {mine ? 'Hand back' : 'Take control'}
          </Button>
        )}
      </div>
      <div className={`screen${mine ? ' is-control' : ''}`}>{stage}</div>
      {running && (
        <div className="panel__foot">
          <span className="who">{held && <span className="dot is-working" />}{held ? ' ' : ''}{holder}</span>
          {queue.length > 0 && (
            <div className="queue">
              <b>Waiting for a desktop</b>
              {queue.map((q, i) => <div key={i}>{name(q.agentId)}: {q.reason === 'display-limit' ? `all ${computer.maxScreens} desktops are in use` : q.reason === 'owner-control' ? 'you have control of its desktop' : 'another task is using its desktop'} · {elapsed(now - q.since)}</div>)}
            </div>
          )}
          <span className="panel__meta">
            {computer.providerLabel}
            {computer.runningSince && <> · running for {duration((now - computer.runningSince) / 1000)}</>}
            {computer.idleSuspendMinutes > 0 ? ` · ${local ? 'shuts down' : 'sleeps'} after ${computer.idleSuspendMinutes} min idle` : ` · stays on until you ${local ? 'shut it down' : 'put it to sleep'}`}
            {!computer.billed ? ' · no charge' : computer.estimatedHourlyCost ? ` · about $${computer.estimatedHourlyCost.amount.toFixed(2)}/h (estimate from ${computer.estimatedHourlyCost.basis})` : ' · cost per hour not entered'}
            <button type="button" className="link-btn" onClick={() => post('/computer/suspend')} disabled={act.busy}>{computer.sleepVerb} now</button>
          </span>
        </div>
      )}
    </div>
  );
}

// ---- The live stream ----------------------------------------------------------------

/** How the viewer's link to the desktop is doing. `round` changes whenever a fresh connection should be made. */
interface Link { phase: 'connecting' | 'live' | 'waiting' | 'gave-up'; misses: number; wasLive: boolean; round: number }
type LinkEvent = 'connected' | 'lost' | 'try-again' | 'start-over';

/** Consecutive failed connections allowed before the viewer stops and offers a button instead. */
const MAX_MISSES = 6;
/** Wait before the next try: 1 s, 2 s, 4 s, 8 s, then 16 s. */
const waitAfter = (misses: number) => Math.min(1000 * 2 ** (misses - 1), 16_000);
/** How long the window may sit in the background before the stream is let go. */
const BACKGROUND_GRACE_MS = 60_000;
/** How long without a picture before the "taking longer" hint appears. */
const SLOW_HINT_MS = 10_000;

function linkReducer(s: Link, e: LinkEvent): Link {
  switch (e) {
    case 'connected': return { ...s, phase: 'live', misses: 0, wasLive: true };
    case 'lost': {
      const misses = s.misses + 1;
      return { ...s, misses, phase: misses >= MAX_MISSES ? 'gave-up' : 'waiting' };
    }
    case 'try-again': return { ...s, phase: 'connecting', round: s.round + 1 };
    case 'start-over': return { ...s, phase: 'connecting', misses: 0, round: s.round + 1 };
  }
}

/**
 * True once the page has been hidden for `graceMs`, so a background tab does not keep
 * the computer awake. Calls `onBack` when the page is visible again after that.
 */
function useBackgroundRelease(graceMs: number, onBack: () => void): boolean {
  const [released, setReleased] = useState(false);
  const releasedNow = useRef(false);
  const back = useRef(onBack);
  back.current = onBack;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      clearTimeout(timer);
      if (document.hidden) {
        timer = setTimeout(() => { releasedNow.current = true; setReleased(true); }, graceMs);
      } else if (releasedNow.current) {
        releasedNow.current = false;
        setReleased(false);
        back.current();
      }
    };
    document.addEventListener('visibilitychange', update);
    return () => { document.removeEventListener('visibilitychange', update); clearTimeout(timer); };
  }, [graceMs]);
  return released;
}

/** noVNC over the Kanto relay. The server decides whether input is accepted; `acceptInput` only stops the viewer sending it. */
function LiveScreen({ agentId, acceptInput, agentName }: { agentId: string; acceptInput: boolean; agentName: string }) {
  const host = useRef<HTMLDivElement>(null);
  const viewer = useRef<RFBType | null>(null);
  const wantsInput = useRef(acceptInput);
  wantsInput.current = acceptInput;
  const [link, send] = useReducer(linkReducer, { phase: 'connecting', misses: 0, wasLive: false, round: 0 });
  const released = useBackgroundRelease(BACKGROUND_GRACE_MS, () => send('start-over'));
  const live = link.phase === 'live' && !released;

  // One viewer per round. Its events only count while it is the current one.
  useEffect(() => {
    const el = host.current;
    if (released || !el) return;
    let current = true;
    let reported = false;
    let rfb: RFBType | null = null;
    const lost = () => { if (current && !reported) { reported = true; send('lost'); } };
    import('@novnc/novnc').then(({ default: RFB }) => {
      if (!current) return;
      const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
      rfb = new RFB(el, `${scheme}://${location.host}/api/agents/${agentId}/screen`, { shared: true, wsProtocols: ['binary'] });
      Object.assign(rfb, { viewOnly: !wantsInput.current, scaleViewport: true, resizeSession: false, background: 'transparent', focusOnClick: true });
      rfb.addEventListener('connect', () => {
        if (!current) return;
        send('connected');
        if (wantsInput.current) rfb?.focus();
      });
      rfb.addEventListener('disconnect', lost);
      rfb.addEventListener('securityfailure', lost);
      viewer.current = rfb;
    }, lost);
    return () => {
      current = false;
      try { rfb?.disconnect(); } catch { /* already closed */ }
      if (viewer.current === rfb) viewer.current = null;
      el.replaceChildren();
    };
  }, [agentId, link.round, released]);

  // After a lost connection, wait, then start the next round.
  useEffect(() => {
    if (link.phase !== 'waiting') return;
    const t = setTimeout(() => send('try-again'), waitAfter(link.misses));
    return () => clearTimeout(t);
  }, [link.phase, link.misses]);

  // Control changes need no reconnect: the server already gates input; this just stops or resumes sending it.
  useEffect(() => {
    const rfb = viewer.current;
    if (!rfb) return;
    rfb.viewOnly = !acceptInput;
    if (acceptInput) rfb.focus(); else rfb.blur();
  }, [acceptInput]);

  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (live || released) return;
    const t = setTimeout(() => setSlow(true), SLOW_HINT_MS);
    return () => clearTimeout(t);
  }, [live, released]);

  let overlay: React.ReactNode = null;
  if (released) {
    overlay = <span>Paused while this window was in the background.</span>;
  } else if (link.phase === 'gave-up') {
    overlay = <><span>The screen could not be reached.</span><Button size="sm" onClick={() => send('start-over')}>Reconnect</Button></>;
  } else if (!live) {
    overlay = <>
      <Spinner size={20} />
      <span>{link.wasLive ? 'Reconnecting…' : `Connecting to ${agentName}'s screen…`}</span>
      {slow && <span className="screen-state__fine">This is taking longer than usual. If every desktop is in use, it is waiting its turn in the queue.</span>}
    </>;
  }

  return (
    <>
      <div ref={host} className="screen__canvas" />
      {overlay && <div className="screen__overlay">{overlay}</div>}
    </>
  );
}
