import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { ArrowUp, CornerDownRight, Layers, Repeat, Search, Sparkles, Square, Target, Trash2, X } from 'lucide-react';
import type { Agent, BtwMessage, BtwResponse, Chat, GoalRun, LoopRun, ResearchRun, SlashCommandDef, SwarmRun } from '@shared/types';
import { api, errorText } from '../lib/api';
import { useLoad } from '../lib/hooks';
import { useStore } from '../store';
import { Badge, Button, IconButton, Spinner } from './ui';
import { SlashCommandIcon } from './ServiceMark';

export const FALLBACK_SLASH_COMMANDS: SlashCommandDef[] = [
  { name: 'goal', usage: '/goal <desired outcome>', description: 'Work non-stop in execute-verify iterations until verified complete', category: 'execution' },
  { name: 'research', usage: '/research <topic> [--pdf] [--deep]', description: 'Run parallel deep research, save a cited brief to Knowledge Vault, and optionally attach PDF', category: 'execution' },
  { name: 'btw', usage: '/btw <question>', description: 'Temporary floating side chat using current context (not saved to chat)', category: 'chat', insertsOnly: true },
  { name: 'auto', usage: '/auto [on|off|status|reset]', description: 'Let Kanto choose the model for each message in this chat', category: 'chat' },
  { name: 'curator', usage: '/curator [status|dry-run|run|consolidate|pause|resume|backup]', description: 'Inspect or run Hermes Skill Curator maintenance for this agent', category: 'workflow' },
  { name: 'playbook', usage: '/playbook [list | <name> [input]]', description: 'Run a saved multi-step Playbook workflow or list available playbooks', category: 'workflow' },
  { name: 'grill-me', usage: '/grill-me [topic]', description: 'Interview you one sharp question at a time before acting', category: 'workflow' },
  { name: 'loop', usage: '/loop [5m|30s|3x] <task>', description: 'Repeat a prompt on an interval or fixed count until stopped', category: 'execution' },
  { name: 'swarm', usage: '/swarm <task>', description: 'Split task across parallel workers + verifier and synthesize results', category: 'execution' },
  { name: 'plan', usage: '/plan <task>', description: 'Create a step-by-step plan and wait for approval before acting', category: 'workflow' },
  { name: 'remember', usage: '/remember <fact>', description: 'Save directly to Second Brain memory', category: 'memory' },
  { name: 'recall', usage: '/recall <query>', description: 'Search Second Brain memories and Knowledge Vault inline', category: 'memory' },
  { name: 'vault', usage: '/vault [new Title | body] or <query>', description: 'Search or create a Knowledge Vault note', category: 'memory' },
  { name: 'private', usage: '/private [on|off]', description: 'Toggle Private Chat mode (pauses auto memory retention)', category: 'memory' },
  { name: 'model', usage: '/model [auto|provider/model|reset]', description: 'Fix a model for this chat, or let Kanto choose', category: 'chat' },
  { name: 'summarize', usage: '/summarize', description: 'Summarize this conversation concisely', category: 'chat' },
  { name: 'clear', usage: '/clear', description: 'Start a fresh context window in this chat', category: 'chat' },
];

export function filterSlashCommands(commands: SlashCommandDef[], draft: string): SlashCommandDef[] {
  const trimmed = draft.trimStart();
  if (!trimmed.startsWith('/') || trimmed.includes('\n')) return [];
  const spaceIdx = trimmed.indexOf(' ');
  // Keep palette open only while typing the command token (before the first space)
  if (spaceIdx > 0) return [];
  const q = trimmed.slice(1).toLowerCase();
  if (!q) return commands;

  const prefixMatches = commands.filter((c) => {
    const name = c.name.toLowerCase();
    if (name.startsWith(q)) return true;
    if (q.length >= 2) {
      return name.split('-').slice(1).some((part) => part.startsWith(q));
    }
    return false;
  });
  if (prefixMatches.length > 0) return prefixMatches;

  if (q.length < 2) return [];
  const nameContains = commands.filter((c) => c.name.toLowerCase().includes(q));
  const seen = new Set(nameContains.map((c) => c.name));
  const wordMatches = commands.filter((c) => {
    if (seen.has(c.name)) return false;
    const words = `${c.category} ${c.description}`.toLowerCase().split(/[^a-z0-9]+/);
    return words.some((w) => w.startsWith(q));
  });
  return [...nameContains, ...wordMatches];
}

export function SlashPalette({
  commands,
  selectedIndex,
  onHover,
  onSelect,
  onClose,
}: {
  commands: SlashCommandDef[];
  selectedIndex: number;
  onHover: (idx: number) => void;
  onSelect: (cmd: SlashCommandDef) => void;
  onClose: () => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const item = list.children[selectedIndex] as HTMLElement | undefined;
    item?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex, commands]);

  if (!commands.length) return null;
  return (
    <div className="slash-palette" role="dialog" aria-label="Slash commands">
      <div className="slash-palette__head">
        <span>SLASH COMMANDS</span>
        <span className="slash-palette__hint">↑↓ navigate · Tab complete · Enter run · Esc close</span>
        <IconButton label="Close slash commands" plain onClick={onClose}><X size={12} /></IconButton>
      </div>
      <div className="slash-palette__list" ref={listRef}>
        {commands.map((cmd, i) => (
          <button
            key={cmd.name}
            type="button"
            className={`slash-palette__item${i === selectedIndex ? ' is-selected' : ''}`}
            onMouseEnter={() => onHover(i)}
            onMouseDown={(e) => { e.preventDefault(); onSelect(cmd); }}
          >
            <div className="slash-palette__main">
              <SlashCommandIcon name={cmd.name} size={14} />
              <span className="slash-palette__cmd">/{cmd.name}</span>
              <span className="slash-palette__usage">{cmd.usage.replace(`/${cmd.name}`, '').trim()}</span>
            </div>
            <div className="slash-palette__desc">{cmd.description}</div>
            <span className="slash-palette__cat">{cmd.category}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function BtwPopout({
  chat,
  agent,
  initialQuestion,
  requestId,
  onClose,
}: {
  chat: Chat;
  agent: Agent;
  initialQuestion?: string;
  requestId?: number;
  onClose: () => void;
}) {
  const [messages, setMessages] = useState<BtwMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [promotedIdx, setPromotedIdx] = useState<Set<number>>(new Set());
  const inputRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const lastRequestId = useRef(-1);

  const ask = async (raw: string) => {
    const q = raw.trim();
    if (!q || busy) return;
    setError(null);
    const userMsg: BtwMessage = { role: 'user', text: q, createdAt: Date.now() };
    const nextHist = [...messages, userMsg];
    setMessages(nextHist);
    setInput('');
    setBusy(true);
    try {
      const res = await api.post<BtwResponse>(`/chats/${chat.id}/btw`, {
        question: q,
        history: messages.map((m) => ({ role: m.role, text: m.text })),
      });
      setMessages((cur) => [...cur, { role: 'assistant', text: res.answer, createdAt: Date.now() }]);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  };

  useEffect(() => {
    inputRef.current?.focus();
    const id = requestId ?? 0;
    if (initialQuestion?.trim() && id !== lastRequestId.current) {
      lastRequestId.current = id;
      void ask(initialQuestion);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialQuestion, requestId]);

  useEffect(() => {
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, busy]);

  useEffect(() => {
    const onEsc = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('.modal-layer, .action-panel-backdrop')) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [onClose]);

  const [promotingIdx, setPromotingIdx] = useState<number | null>(null);
  const promote = async (idx: number) => {
    if (promotingIdx !== null || promotedIdx.has(idx)) return;
    const answer = messages[idx]?.text;
    const question = messages[idx - 1]?.role === 'user' ? messages[idx - 1].text : 'Side question';
    if (!answer) return;
    setPromotingIdx(idx);
    try {
      await api.post(`/chats/${chat.id}/btw/promote`, { question, answer });
      setPromotedIdx((s) => new Set([...s, idx]));
      useStore.getState().notify('Promoted /btw answer into the main chat.');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPromotingIdx(null);
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void ask(input);
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') { e.preventDefault(); onClose(); }
  };

  return (
    <div className="btw-popout" role="dialog" aria-label="Temporary side chat">
      <div className="btw-popout__head">
        <div className="btw-popout__title">
          <Sparkles size={13} />
          <b>/btw side chat</b>
          <span className="btw-popout__meta">Reads {agent.name}’s current context · Not saved to transcript</span>
        </div>
        <div className="btw-popout__actions">
          {messages.length > 0 && (
            <Button size="sm" variant="ghost" icon={<Trash2 size={12} />} onClick={() => { setMessages([]); setPromotedIdx(new Set()); setError(null); }}>
              Clear
            </Button>
          )}
          <IconButton label="Close side chat" plain onClick={onClose}><X size={14} /></IconButton>
        </div>
      </div>

      <div className="btw-popout__body" ref={bodyRef}>
        {messages.length === 0 && !busy && (
          <div className="btw-popout__empty">
            Ask a quick tangential question without interrupting or cluttering this conversation. Press Esc to dismiss.
          </div>
        )}
        {messages.map((m, idx) => (
          <div key={idx} className={`btw-msg btw-msg--${m.role}`}>
            <div className="btw-msg__role">{m.role === 'user' ? 'YOU' : agent.name.toUpperCase()}</div>
            <div className="btw-msg__text">{m.text}</div>
            {m.role === 'assistant' && (
              <div className="btw-msg__foot">
                {promotedIdx.has(idx) ? (
                  <span className="btw-msg__promoted">Promoted to chat</span>
                ) : (
                  <button type="button" className="btw-msg__promote" disabled={promotingIdx !== null} onClick={() => void promote(idx)}>
                    <CornerDownRight size={11} /> {promotingIdx === idx ? 'Promoting…' : 'Promote to chat'}
                  </button>
                )}
              </div>
            )}
          </div>
        ))}
        {busy && <div className="btw-popout__loading"><Spinner size={12} /> Thinking in side context…</div>}
        {error && <div className="btw-popout__error">{error}</div>}
      </div>

      <form className="btw-popout__form" onSubmit={onSubmit}>
        <span className="btw-popout__prompt">/btw&gt;</span>
        <input
          ref={inputRef}
          className="btw-popout__input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKey}
          placeholder="Ask a quick side question…"
          aria-label="Side chat question"
          disabled={busy}
        />
        <button type="submit" className="btw-popout__send" disabled={busy || !input.trim()} aria-label="Ask side question" title="Ask side question">
          <ArrowUp size={13} />
        </button>
      </form>
    </div>
  );
}

export function AutomationBar({ chatId }: { chatId: string }) {
  const auto = useLoad<{ goals: GoalRun[]; loops: LoopRun[]; swarms: SwarmRun[]; research?: ResearchRun[] }>(
    () => api.get<{ goals: GoalRun[]; loops: LoopRun[]; swarms: SwarmRun[]; research?: ResearchRun[] }>(`/chats/${chatId}/automations`).catch(() => ({ goals: [], loops: [], swarms: [], research: [] })),
    [chatId],
    ['slash'],
  );
  const [stopping, setStopping] = useState<string | null>(null);
  const [stoppingAll, setStoppingAll] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const activeGoals = (auto.data?.goals ?? []).filter((g) => g.status === 'running');
  const activeLoops = (auto.data?.loops ?? []).filter((l) => l.status === 'running');
  const activeSwarms = (auto.data?.swarms ?? []).filter((s) => s.status === 'planning' || s.status === 'running' || s.status === 'verifying');
  const activeResearch = (auto.data?.research ?? []).filter((r) => r.status === 'running');

  const total = activeGoals.length + activeLoops.length + activeSwarms.length + activeResearch.length;
  if (!total) return null;

  const stop = async (kind: 'goals' | 'loops' | 'swarms' | 'research', id: string) => {
    setStopping(id);
    try {
      await api.post(`/slash/${kind}/${id}/stop`);
      auto.reload();
    } catch (e) {
      useStore.getState().notify(errorText(e), 'error');
    } finally {
      setStopping(null);
    }
  };

  const stopAll = async () => {
    setStoppingAll(true);
    try {
      const jobs: Promise<unknown>[] = [
        ...activeGoals.map((g) => api.post(`/slash/goals/${g.id}/stop`)),
        ...activeResearch.map((r) => api.post(`/slash/research/${r.id}/stop`)),
        ...activeLoops.map((l) => api.post(`/slash/loops/${l.id}/stop`)),
        ...activeSwarms.map((s) => api.post(`/slash/swarms/${s.id}/stop`)),
      ];
      await Promise.allSettled(jobs);
      auto.reload();
    } catch (e) {
      useStore.getState().notify(errorText(e), 'error');
    } finally {
      setStoppingAll(false);
    }
  };

  const showRows = total === 1 || expanded;

  return (
    <div className="automation-bar" role="status">
      {total > 1 && (
        <div className="automation-bar__summary">
          <span className="automation-bar__dot" aria-hidden="true" />
          <span className="automation-bar__count">{total} active automations</span>
          <span className="automation-bar__kinds">
            {activeGoals.length > 0 && <Badge tone="warn">/goal{activeGoals.length > 1 ? ` ×${activeGoals.length}` : ''}</Badge>}
            {activeResearch.length > 0 && <Badge tone="agent">/research{activeResearch.length > 1 ? ` ×${activeResearch.length}` : ''}</Badge>}
            {activeLoops.length > 0 && <Badge tone="ok">/loop{activeLoops.length > 1 ? ` ×${activeLoops.length}` : ''}</Badge>}
            {activeSwarms.length > 0 && <Badge tone="agent">/swarm{activeSwarms.length > 1 ? ` ×${activeSwarms.length}` : ''}</Badge>}
          </span>
          <div className="automation-bar__actions">
            <button type="button" className="prompt-queue__btn" onClick={() => setExpanded((e) => !e)}>
              {expanded ? 'Hide' : 'Details'}
            </button>
            <Button size="sm" variant="danger" icon={<Square size={10} />} busy={stoppingAll} onClick={() => void stopAll()}>Stop all</Button>
          </div>
        </div>
      )}
      {showRows && (
        <div className="automation-bar__rows">
          {activeGoals.map((g) => (
            <div key={g.id} className="automation-bar__row">
              <Target size={13} />
              <Badge tone="warn">/goal</Badge>
              <span className="automation-bar__text">
                <b>{g.objective}</b> · iter {g.iteration}/{g.maxIterations}{g.summary ? ` · ${g.summary}` : ''}
              </span>
              <Button size="sm" variant="danger" icon={<Square size={10} />} busy={stopping === g.id} onClick={() => void stop('goals', g.id)}>Stop</Button>
            </div>
          ))}
          {activeResearch.map((r) => (
            <div key={r.id} className="automation-bar__row">
              <Search size={13} />
              <Badge tone="agent">/research</Badge>
              <span className="automation-bar__text">
                <b>{r.topic}</b> · {r.phase}{r.subQuestions.length ? ` (${r.subQuestions.length} threads)` : ''}
              </span>
              <Button size="sm" variant="danger" icon={<Square size={10} />} busy={stopping === r.id} onClick={() => void stop('research', r.id)}>Stop</Button>
            </div>
          ))}
          {activeLoops.map((l) => (
            <div key={l.id} className="automation-bar__row">
              <Repeat size={13} />
              <Badge tone="ok">/loop</Badge>
              <span className="automation-bar__text">
                <b>{l.prompt}</b> · iter {l.iteration}{l.maxIterations ? `/${l.maxIterations}` : ''} · every {l.intervalSec}s
              </span>
              <Button size="sm" variant="danger" icon={<Square size={10} />} busy={stopping === l.id} onClick={() => void stop('loops', l.id)}>Stop</Button>
            </div>
          ))}
          {activeSwarms.map((s) => (
            <div key={s.id} className="automation-bar__row">
              <Layers size={13} />
              <Badge tone="agent">/swarm</Badge>
              <span className="automation-bar__text">
                <b>{s.objective}</b> · {s.status} ({s.workers.filter((w) => w.status === 'done').length}/{s.workers.length} workers done)
              </span>
              <Button size="sm" variant="danger" icon={<Square size={10} />} busy={stopping === s.id} onClick={() => void stop('swarms', s.id)}>Stop</Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
