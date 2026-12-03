// The Computer tab: one agent's desktop, live. The same panel serves both backends
// (the Linux computer on this Mac and Orgo's cloud computer): the server relays
// either one as the same kind of stream and reports the same states.
//
// The stream handling here (connection stages, retry with backoff, resting while the
// window is hidden, quieting noVNC's connection noise, and the Take control / Hand back
// interaction) is adapted from OrgoAI/bops, components/app/live-desktop.tsx and
// computer.tsx, which are licensed under the Functional Source License 1.1 (ALv2 future
// licence), Copyright 2026 Nick Vasilescu and Organic Intelligence, Inc. See
// licenses/bops. No Bops branding or artwork is used. The relay itself, and the rule
// about who may send input, live on the Kano server (server/src/vnc.ts).
import { useEffect, useRef, useState } from 'react';
import type RFBType from '@novnc/novnc';
import { Hand, Monitor, Moon, MousePointer2, Power, RefreshCw } from 'lucide-react';
import type { Agent, ComputerState } from '@shared/types';
import { api } from '../../lib/api';
import { duration, elapsed } from '../../lib/format';
import { useAction, useNow } from '../../lib/hooks';
import { useStore } from '../../store';
import { Badge, Button, ConfirmButton, Empty, Notice, Spinner } from '../ui';

// noVNC logs ordinary connects and drops as console errors. They are handled below, so they go to the debug log.
const NOISE = /^(Disconnection timed out\.|Failed (when connecting|while connected|when disconnecting): |Tried changing state of a disconnected RFB object|Got data while (disconnected|in an invalid state))/;
const g = globalThis as typeof globalThis & { __kanoVncQuiet?: boolean };
if (typeof window !== 'undefined' && !g.__kanoVncQuiet) {
  g.__kanoVncQuiet = true;
  const error = console.error.bind(console);
  console.error = (...args: unknown[]) => (typeof args[0] === 'string' && NOISE.test(args[0]) ? console.debug('[screen]', ...args) : error(...args));
}

const STATUS_TEXT: Record<ComputerState['status'], string> = {
  unconfigured: 'Not set up', absent: 'Not set up yet', creating: 'Being set up…', starting: 'Starting…', running: 'Running', suspending: 'Shutting down…',
  suspended: 'Asleep', resuming: 'Waking…', error: 'Problem', stopped: 'Shut down',
};
export const computerStatusText = (c: ComputerState | null) => (c ? STATUS_TEXT[c.status] : 'Checking…');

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
    stage = <div className="screen-state"><Spinner size={22} /><span>Setting up the computer</span><span className="screen-state__fine">{computer.progress ?? 'Working…'}</span><span className="screen-state__fine">{local ? 'The first time takes a few minutes. You can keep using Kano Bot meanwhile.' : 'This usually takes under a minute.'}</span></div>;
  } else if (busy) {
    stage = <div className="screen-state"><Spinner size={22} /><span>{STATUS_TEXT[computer.status]}</span><span className="screen-state__fine">This usually takes under a minute.</span></div>;
  } else if (computer.status === 'suspended' || computer.status === 'stopped') {
    stage = <div className="screen-state"><Moon size={26} /><span>The computer is {local ? 'shut down' : 'asleep'}</span><span className="screen-state__fine">{local ? 'Starting it takes about half a minute. Files are as they were left; windows that were open are closed.' : 'Waking it resumes Orgo usage.'} It also starts by itself when an agent needs it.</span><Button variant="agent" busy={act.busy} icon={<Power size={15} />} onClick={() => post('/computer/wake')}>{local ? 'Start the computer' : 'Wake computer'}</Button></div>;
  } else if (computer.status === 'error') {
    stage = <div className="screen-state"><Notice tone="error">{computer.error ?? 'The computer reported a problem.'}</Notice><div className="confirm"><Button busy={act.busy} icon={<RefreshCw size={15} />} onClick={() => act.run(async () => { const c = await api.get<{ state: ComputerState }>('/computer?refresh=1'); useStore.setState({ computer: c.state }); })}>Check again</Button><Button busy={act.busy} icon={<Power size={15} />} onClick={() => post('/computer/wake')}>Try starting it</Button></div></div>;
  } else if (!screen && !wanted) {
    stage = <div className="screen-state"><Monitor size={26} /><span>{agent.name} has no desktop open yet</span><span className="screen-state__fine">One appears when {agent.name} starts work that needs it. {computer.screens.length >= computer.maxScreens ? `All ${computer.maxScreens} desktops are in use, so opening one waits in the queue.` : 'You can also open it now.'}</span><Button onClick={() => setWanted(true)}>Open {agent.name}'s desktop</Button></div>;
  } else {
    stage = <LiveScreen key={agent.id} agentId={agent.id} interactive={mine} agentName={agent.name} />;
  }

  const running = computer.status === 'running';
  return (
    <div ref={panel} className="panel panel--computer">
      <div className="panel__head">
        <div className="panel__title">{agent.name}'s desktop <Badge tone={running ? 'ok' : computer.status === 'error' ? 'error' : 'neutral'}>{STATUS_TEXT[computer.status]}</Badge></div>
        {running && screen && document.fullscreenEnabled && <Button size="sm" onClick={() => {
          const task = fullscreen ? document.exitFullscreen() : panel.current?.requestFullscreen();
          task?.catch(() => useStore.getState().notify("Could not change full screen mode.","error"));
        }}>{fullscreen ? 'Exit full screen' : 'Full screen'}</Button>}
        {running && screen && (
          mine
            ? <Button size="sm" variant="agent" busy={act.busy} icon={<Hand size={14} />} onClick={() => post(`/agents/${agent.id}/handback`)}>Hand back</Button>
            : <Button size="sm" busy={act.busy} icon={<MousePointer2 size={14} />} onClick={() => post(`/agents/${agent.id}/takeover`)}>Take control</Button>
        )}
      </div>
      <div className={`screen${mine ? ' is-control' : ''}`}>{stage}</div>
      {running && (
        <div className="panel__foot">
          <span className="who">
            {mine ? <><span className="dot is-working" /> You have the mouse and keyboard. {agent.name} waits until you hand back.</>
              : control?.owner === 'agent' ? <><span className="dot is-working" /> {name(control.agentId)} is using this desktop. You are watching.</>
              : screen ? 'Nobody is using this desktop right now. You are watching.' : null}
          </span>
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

type Conn = 'reaching' | 'opening' | 'live' | 'reconnecting' | 'failed';
const BACKOFF = [1500, 3000, 6000, 12_000, 20_000];

/** noVNC over the Kano relay. Whether input is accepted is decided by the server, per message. */
function LiveScreen({ agentId, interactive, agentName }: { agentId: string; interactive: boolean; agentName: string }) {
  const host = useRef<HTMLDivElement>(null);
  const rfb = useRef<RFBType | null>(null);
  const [conn, setConn] = useState<Conn>('reaching');
  const [slow, setSlow] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [resting, setResting] = useState(false);
  const everLive = useRef(false);
  const tries = useRef(0);

  // Hidden for a minute: let the stream go and reconnect when the window is back (keeps the computer from being held awake by a background tab).
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const on = () => {
      clearTimeout(t);
      if (document.hidden) t = setTimeout(() => setResting(true), 60_000);
      else setResting((r) => { if (r) { tries.current = 0; setAttempt((n) => n + 1); } return false; });
    };
    document.addEventListener('visibilitychange', on);
    return () => { document.removeEventListener('visibilitychange', on); clearTimeout(t); };
  }, []);

  useEffect(() => {
    if (resting || !host.current) return;
    let disposed = false;
    let instance: RFBType | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    setConn(everLive.current ? 'reconnecting' : 'reaching');
    setSlow(false);
    const slowTimer = setTimeout(() => setSlow(true), 12_000);
    const again = () => {
      if (disposed || retry !== undefined) return;
      if (tries.current >= BACKOFF.length) { setConn('failed'); return; }
      setConn('reconnecting');
      retry = setTimeout(() => setAttempt((n) => n + 1), BACKOFF[tries.current++]);
    };
    (async () => {
      const { default: RFB } = await import('@novnc/novnc');
      if (disposed || !host.current) return;
      setConn((c) => (c === 'reaching' ? 'opening' : c));
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      instance = new RFB(host.current, `${proto}://${location.host}/api/agents/${agentId}/screen`, { shared: true, wsProtocols: ['binary'] });
      instance.viewOnly = !interactive;
      instance.scaleViewport = true;
      instance.resizeSession = false;
      instance.background = 'transparent';
      instance.focusOnClick = true;
      instance.addEventListener('connect', () => { if (disposed) return; everLive.current = true; tries.current = 0; clearTimeout(slowTimer); setConn('live'); });
      instance.addEventListener('disconnect', () => { if (!disposed) again(); });
      instance.addEventListener('securityfailure', () => { if (!disposed) again(); });
      rfb.current = instance;
    })().catch(() => again());
    return () => {
      disposed = true;
      clearTimeout(slowTimer); clearTimeout(retry);
      try { instance?.disconnect(); } catch { /* already closed */ }
      rfb.current = null;
      if (host.current) host.current.innerHTML = '';
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId, attempt, resting]);

  // Taking or handing back control needs no reconnect: the server gates input, this only changes what the viewer sends.
  useEffect(() => {
    if (!rfb.current) return;
    rfb.current.viewOnly = !interactive;
    if (interactive) rfb.current.focus(); else rfb.current.blur();
  }, [interactive, conn]);

  return (
    <>
      <div ref={host} className="screen__canvas" />
      {conn !== 'live' && (
        <div className="screen__overlay">
          {resting ? <span>Paused while this window was in the background.</span>
            : conn === 'failed' ? <><span>The screen could not be reached.</span><Button size="sm" onClick={() => { tries.current = 0; setAttempt((n) => n + 1); }}>Reconnect</Button></>
            : <><Spinner size={20} /><span>{conn === 'reaching' ? 'Reaching the computer…' : conn === 'opening' ? `Opening ${agentName}'s screen…` : 'Reconnecting…'}</span>{slow && <span className="screen-state__fine">This is taking longer than usual. If a display limit was reached, it is waiting in the queue.</span>}</>}
        </div>
      )}
    </>
  );
}
