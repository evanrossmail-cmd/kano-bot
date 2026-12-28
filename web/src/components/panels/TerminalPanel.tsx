import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { CircleStop, SquareTerminal } from 'lucide-react';
import type { Agent } from '@shared/types';
import { useStore } from '../../store';
import { Badge, Button, Empty } from '../ui';

interface Entry { id: number; command: string; output: string; code: number | null; error?: string }
type Target = 'remote' | 'local' | 'host' | 'none';

/**
 * Commands you type, run in the selected agent's workspace: its folder on the
 * agents' computer by default, or its scoped folder on this Mac when that agent
 * has been given local execution. One command at a time; not a full TTY.
 */
export function TerminalPanel({ agent }: { agent: Agent }) {
  const computer = useStore((s) => s.computer);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [target, setTarget] = useState<Target | null>(null);
  const [note, setNote] = useState('');
  const [cwd, setCwd] = useState('');
  const [busy, setBusy] = useState(false);
  const [conn, setConn] = useState<'connecting' | 'open' | 'closed'>('connecting');
  const [input, setInput] = useState('');
  const [attempt, setAttempt] = useState(0);
  const ws = useRef<WebSocket | null>(null);
  const nextId = useRef(1);
  const past = useRef<string[]>([]);
  const cursor = useRef(-1);
  const scroll = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setConn('connecting'); setBusy(false);
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const sock = new WebSocket(`${proto}://${location.host}/api/agents/${agent.id}/terminal`);
    ws.current = sock;
    sock.onopen = () => setConn('open');
    sock.onclose = () => { if (ws.current === sock) { setConn('closed'); setBusy(false); } };
    sock.onmessage = (m) => {
      let msg: any;
      try { msg = JSON.parse(String(m.data)); } catch { return; }
      if (msg.type === 'ready') { setTarget(msg.target); setCwd(msg.cwd ?? ''); setNote(msg.note ?? ''); return; }
      if (msg.type === 'output') setEntries((es) => es.map((e) => (e.id === msg.id ? { ...e, output: (e.output + msg.data).slice(-200_000) } : e)));
      if (msg.type === 'exit') { setEntries((es) => es.map((e) => (e.id === msg.id ? { ...e, code: msg.code, error: msg.error } : e))); if (msg.cwd) setCwd(msg.cwd); setBusy(false); }
      if (msg.type === 'error') { setEntries((es) => es.map((e) => (e.id === msg.id ? { ...e, code: 1, error: msg.error } : e))); setBusy(false); }
    };
    return () => { ws.current = null; sock.close(); };
  }, [agent.id, agent.execTarget, attempt]);

  useEffect(() => { const el = scroll.current; if (el) el.scrollTop = el.scrollHeight; }, [entries]);

  const run = (e: FormEvent) => {
    e.preventDefault();
    const command = input.trim();
    if (!command || busy || ws.current?.readyState !== WebSocket.OPEN) return;
    if (command === 'clear') { setEntries([]); setInput(''); return; }
    const id = nextId.current++;
    setEntries((es) => [...es.slice(-200), { id, command, output: '', code: null }]);
    past.current = [command, ...past.current.filter((c) => c !== command)].slice(0, 100);
    cursor.current = -1;
    setInput(''); setBusy(true);
    ws.current.send(JSON.stringify({ type: 'run', id, command }));
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      cursor.current = Math.max(-1, Math.min(past.current.length - 1, cursor.current + (e.key === 'ArrowUp' ? 1 : -1)));
      setInput(cursor.current < 0 ? '' : past.current[cursor.current]);
    }
    if (e.key === 'c' && e.ctrlKey && busy) ws.current?.send(JSON.stringify({ type: 'interrupt' }));
  };

  if (target === 'none') {
    return (
      <div className="panel"><Empty icon={<SquareTerminal size={28} />} title="No terminal for this agent" action={<Button onClick={() => useStore.getState().openModal({ kind: 'agent-settings', agentId: agent.id, tab: 'access' })}>Change where it works</Button>}>{note}</Empty></div>
    );
  }

  const remoteLabel = computer?.provider === 'orgo' ? 'Cloud computer' : (computer?.providerLabel || 'Local Linux VM');
  const badgeText = target === 'host'
    ? 'This Mac (host)'
    : target === 'local'
      ? 'This Mac, scoped folder'
      : target === 'remote'
        ? remoteLabel
        : 'Connecting';

  return (
    <div className="panel panel--terminal">
      <div className="panel__head">
        <div className="panel__title">Terminal <Badge tone={target === 'local' || target === 'host' ? 'warn' : 'neutral'}>{badgeText}</Badge></div>
        {busy && (target === 'local' || target === 'host') && <Button size="sm" icon={<CircleStop size={14} />} onClick={() => ws.current?.send(JSON.stringify({ type: 'interrupt' }))}>Interrupt</Button>}
      </div>
      <div className="term" ref={scroll} onClick={() => { if (!window.getSelection()?.toString()) field.current?.focus(); }}>
        <div className="term__note">
          {target === 'remote' ? `Commands run in ${agent.name}'s own folder on the agents' computer (${remoteLabel}), not on this Mac. The first command starts the computer if it is not running.` : target === 'host' ? `Commands run directly on the Kanto host Mac as your user.` : target === 'local' ? `Commands run on this Mac, starting in ${agent.name}'s workspace folder. They run as you, so take the same care as in Terminal.` : 'Connecting…'}
          {' '}One command at a time: editors and other full-screen programs will not work here.
        </div>
        {entries.map((e) => (
          <div key={e.id} className="term__entry">
            <div className="term__cmd"><span className="term__prompt">$</span> {e.command}</div>
            {e.output && <pre className="term__out">{e.output}</pre>}
            {e.error && <div className="term__err">{e.error}</div>}
            {e.code != null && e.code !== 0 && !e.error && <div className="term__code">exit {e.code}</div>}
            {e.code == null && <div className="term__running">running…</div>}
          </div>
        ))}
        {conn === 'closed' && <div className="term__err">Disconnected. <button type="button" className="link-btn" onClick={() => setAttempt((n) => n + 1)}>Reconnect</button></div>}
      </div>
      <form className="term__input" onSubmit={run}>
        <span className="term__cwd" title={cwd}>{cwd.split('/').slice(-2).join('/') || '~'}</span>
        <span className="term__prompt">$</span>
        <input ref={field} value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={onKey} disabled={conn !== 'open'} placeholder={busy ? 'Running…' : 'Type a command'} spellCheck={false} autoCapitalize="off" autoCorrect="off" aria-label="Command" />
      </form>
    </div>
  );
}
