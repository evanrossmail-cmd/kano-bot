// The in-call bar (adapted from the Grokbot clone's VoiceCallBar). It shows the microphone state,
// what was said, and any work handed to the agent, with mute and end-call controls.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Mic, MicOff, PhoneOff, X } from 'lucide-react';
import { AgentAvatar } from '../avatar/AgentAvatar';
import { agentVars } from '../lib/colors';
import { useStore } from '../store';
import { callLevels, endCall, toggleMute, useVoice } from '../voice/call';

const fmt = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

export function VoiceCallBar({ floating }: { floating?: boolean }) {
  const status = useVoice((s) => s.status);
  if (status === 'idle' || status === 'ending') return null;
  return <VoiceCallBarInner floating={floating} />;
}

function VoiceCallBarInner({ floating }: { floating?: boolean }) {
  const v = useVoice();
  const agent = useStore((s) => s.agents.find((a) => a.id === v.agentId));
  const setView = useStore((s) => s.setView);
  const [now, setNow] = useState(Date.now());
  const [expanded, setExpanded] = useState(false);
  const avatarRef = useRef<HTMLSpanElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const active = v.status === 'connecting' || v.status === 'live';

  useEffect(() => {
    if (v.status !== 'live') return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [v.status]);

  // Drive the level animation from the audio without re-rendering React every frame.
  useEffect(() => {
    if (!active) return;
    let raf = 0, out = 0, mic = 0;
    const tick = () => {
      const l = callLevels();
      out = out * 0.7 + l.out * 0.3;
      mic = mic * 0.7 + Math.min(1, l.mic * 3) * 0.3;
      const el = avatarRef.current;
      if (el) { el.style.setProperty('--out', out.toFixed(3)); el.style.setProperty('--mic', mic.toFixed(3)); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [active]);

  useLayoutEffect(() => { if (expanded && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }, [expanded, v.captions]);

  if (v.status === 'idle' || v.status === 'ending' || !agent) return null;

  const working = v.working.length > 0;
  // Every message about a missing or refused voice key says where the keys are.
  const needsKey = v.status === 'error' && (v.error ?? '').includes('Settings → Platform');
  const status =
    v.status === 'connecting' ? 'Connecting…'
    : v.status === 'error' ? v.error ?? 'Call ended'
    : v.muted ? 'Your microphone is muted'
    : v.speaking ? `${agent.name} is speaking`
    : v.listening ? 'Listening to you'
    : working ? 'Working on it…'
    : v.thinking ? 'Thinking…'
    : 'Microphone on, listening';
  const lines = v.captions.filter((c) => c.text.trim());
  const last = lines.slice(-2);
  const task = working ? v.working[v.working.length - 1].request : '';

  return (
    <div className={`vcall is-${v.status}${v.speaking ? ' is-speaking' : ''}${v.listening ? ' is-listening' : ''}${working ? ' is-working' : ''}${floating ? ' is-floating' : ''}`} style={agentVars(agent.avatarColor)} role="region" aria-label={`Voice call with ${agent.name}`}>
      <div className="vcall__main">
        <span className="vcall__avatar" ref={avatarRef}>
          <span className="vcall__halo" aria-hidden />
          <AgentAvatar agent={agent} size={36} />
        </span>
        <div className="vcall__info">
          <div className="vcall__title">
            <span className="vcall__name">{agent.name}</span>
            {v.status === 'live' && v.startedAt && <span className="vcall__time">{fmt(now - v.startedAt)}</span>}
          </div>
          <div className={`vcall__status${working && !v.speaking && !v.listening ? ' vcall__shimmer' : ''}`} aria-live="polite">
            {status}{working && <span className="vcall__task" title={task}> · {task}</span>}
          </div>
        </div>
        <div className="vcall__actions">
          {needsKey && <button type="button" className="vcall__link" onClick={() => setView('settings', 'platform')}>Open Platform settings</button>}
          {active && <button type="button" className={`vcall__btn${v.muted ? ' is-on' : ''}`} onClick={toggleMute} aria-pressed={v.muted} aria-label={v.muted ? 'Unmute' : 'Mute'} title={v.muted ? 'Unmute' : 'Mute'}>{v.muted ? <MicOff size={16} /> : <Mic size={16} />}</button>}
          {active
            ? <button type="button" className="vcall__btn vcall__btn--end" onClick={endCall} aria-label="End call" title="End call"><PhoneOff size={17} /></button>
            : <button type="button" className="vcall__btn" onClick={() => useVoice.setState({ status: 'idle', agentId: null, chatId: null, error: null })} aria-label="Dismiss"><X size={15} /></button>}
        </div>
      </div>
      {v.status === 'live' && (
        expanded ? (
          <div className="vcall__log" ref={logRef}>
            {lines.length ? lines.map((c) => <div key={c.id} className={`vcall__line is-${c.role}`}><b>{c.role === 'user' ? 'You' : agent.name}</b> {c.text}</div>) : <div className="vcall__line is-empty">Nothing said yet.</div>}
            <button type="button" className="vcall__toggle" onClick={() => setExpanded(false)}>Hide transcript</button>
          </div>
        ) : (
          <button type="button" className="vcall__captions" onClick={() => setExpanded(true)} title="Show the full transcript">
            {last.length ? last.map((c) => <span key={c.id} className={`vcall__caption is-${c.role}${c.final ? '' : ' is-partial'}`}>{c.text}</span>) : <span className="vcall__caption is-empty">{v.muted ? 'You are muted.' : `Say hello to ${agent.name}. Speak over it at any time to interrupt.`}</span>}
          </button>
        )
      )}
    </div>
  );
}
