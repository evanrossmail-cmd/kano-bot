import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react';
import { ArrowDown, ArrowUp, AudioLines, Brain, ChevronDown, Flag, Globe, ListPlus, Lock, Mic, Pencil, Phone, PhoneOff, Play, Plus, Shield, SmilePlus, Square, X } from 'lucide-react';
import { createPortal } from 'react-dom';
import type { Agent, Attachment, Chat, MessageBody, QueuedPrompt, Row, Task, ToolBody } from '@shared/types';
import { AgentAvatar } from '../avatar/AgentAvatar';
import { Avatar } from '../avatar/Avatar';
import { usesAuto } from '../lib/autoModel';
import { agentVars } from '../lib/colors';
import { api, errorText } from '../lib/api';
import { bytes, clock, dividerLabel, elapsed, plural } from '../lib/format';
import { useLoad } from '../lib/hooks';
import { chatLive, useStore } from '../store';
import { endCall, isCallActive, startCall, useVoice } from '../voice/call';
import { useDictation } from '../voice/dictation';
import { DictationPanel } from './DictationPanel';
import { FileMark, ServiceMark, ToolMark } from './ServiceMark';
import { Card } from './Cards';
import { Markdown } from './Markdown';
import { AutomationBar, BtwPopout, FALLBACK_SLASH_COMMANDS, filterSlashCommands, SlashPalette } from './SlashControls';
import { Button, IconButton, Modal, Notice, Spinner } from './ui';

interface ChatMemoryAttribution {
  id: string;
  rowSeq: number | null;
  runId: string;
  memoryId: string | null;
  vaultPath: string | null;
  scope: string;
  epistemicType: string;
  snippet: string;
  score: number;
  flagged: boolean;
}

type Item =
  | { type: 'divider'; key: string; at: number }
  | { type: 'steps'; key: string; rows: Row[] }
  | { type: 'row'; key: string; row: Row; showModel?: boolean };

const GAP_MS = 45 * 60_000;
const isStep = (r: Row) => r.body.type === 'tool' || (r.body.type === 'message' && r.body.role === 'assistant' && !!r.body.interim);

function buildItems(rows: Row[]): Item[] {
  const out: Item[] = [];
  let prevAt = 0;
  let steps: Row[] | null = null;
  const lastModel = new Map<string, string>();
  for (const row of rows) {
    if (!prevAt || row.createdAt - prevAt > GAP_MS) { steps = null; out.push({ type: 'divider', key: `d${row.seq}`, at: row.createdAt }); }
    prevAt = row.createdAt;
    if (isStep(row)) {
      if (!steps) { steps = []; out.push({ type: 'steps', key: `s${row.seq}`, rows: steps }); }
      steps.push(row);
      continue;
    }
    steps = null;
    let showModel = false;
    if (row.body.type === 'message' && row.body.model?.model) {
      const sender = row.body.from?.kind === 'agent' ? row.body.from.id : '';
      const key = `${row.body.model.provider}/${row.body.model.model}`;
      showModel = lastModel.get(sender) !== key;
      lastModel.set(sender, key);
    }
    out.push({ type: 'row', key: `r${row.seq}`, row, showModel });
  }
  return out;
}

const STARTERS = ['What can you help me with?', 'What do you remember about me?', 'Start my LifeOS review.', 'Check the weather for today.'];
const EMPTY_AGENTS: Agent[] = [];

/**
 * One conversation: transcript and composer. Used for the centre (with room left
 * at the top for the floating pill) and, more compactly, for a chat opened as a
 * tab in the workspace panel. Every instance is bound to exactly one chat id, so
 * two on screen at once never share messages, drafts or run state.
 */
export function ChatPane({ agent, chat, pill, compact }: { agent: Agent; chat: Chat; pill?: boolean; compact?: boolean }) {
  const shared = chat.kind === 'group' || chat.kind === 'team';
  const rows = useStore((s) => s.rows[chat.id]);
  const state = useStore((s) => s.rowState[chat.id]);
  const hasOlder = useStore((s) => s.hasOlder[chat.id]);
  const memberIds = useStore((s) => s.members[chat.id]);
  const agents = useStore((s) => (shared ? s.agents : EMPTY_AGENTS));
  const focus = useStore((s) => s.focus);
  const loadChat = useStore((s) => s.loadChat);
  const loadOlder = useStore((s) => s.loadOlder);
  const openModal = useStore((s) => s.openModal);
  const scroller = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const lastScrollTop = useRef(0);
  const autoScrolling = useRef(false);
  const scrollRaf = useRef(0);
  const loadingOlderRef = useRef(false);
  const seenSeq = useRef<number | null>(null);
  const [showJump, setShowJump] = useState(false);
  const [nearBottom, setNearBottom] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const composerFocus = useRef<(() => void) | null>(null);

  const markChatRead = useStore((s) => s.markChatRead);
  const hasUnreadNotice = useStore((s) => s.notifications.some((n) => n.chatId === chat.id && !n.read));
  const [pageActive, setPageActive] = useState(() => document.visibilityState === 'visible' && document.hasFocus());

  useEffect(() => {
    const sync = () => setPageActive(document.visibilityState === 'visible' && document.hasFocus());
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('focus', sync);
    window.addEventListener('blur', sync);
    return () => {
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('focus', sync);
      window.removeEventListener('blur', sync);
    };
  }, []);

  useEffect(() => { if (!state) void loadChat(chat.id); }, [chat.id, state, loadChat]);
  // Messages and chat notices are marked read once this chat is visible, focused, and scrolled near the bottom.
  const unread = chat.unread;
  useEffect(() => {
    if ((!unread && !hasUnreadNotice) || !pageActive || !nearBottom) return;
    const t = setTimeout(() => { markChatRead(chat.id); }, 150);
    return () => clearTimeout(t);
  }, [unread, hasUnreadNotice, pageActive, nearBottom, chat.id, markChatRead]);

  const items = useMemo(() => buildItems(rows ?? []), [rows]);
  const members = useMemo(
    () => (shared ? (memberIds ?? [chat.agentId]).map((id) => agents.find((a) => a.id === id)).filter((a): a is Agent => !!a) : [agent]),
    [shared, memberIds, agents, chat.agentId, agent],
  );
  const hasTaskCards = useMemo(() => (rows ?? []).some((r) => r.body.type === 'card' && r.body.card === 'task'), [rows]);
  const tasks = useLoad<Task[]>(() => (hasTaskCards ? api.get<Task[]>('/tasks') : Promise.resolve([])), [hasTaskCards], hasTaskCards ? ['tasks'] : []);
  const taskMap = useMemo(() => new Map((tasks.data ?? []).map((t) => [t.id, t])), [tasks.data]);
  const chatMem = useLoad<{ isPrivate: boolean; projectId: string | null; attributions: ChatMemoryAttribution[] }>(
    () => api.get<{ isPrivate: boolean; projectId: string | null; attributions: ChatMemoryAttribution[] }>(`/brain/chats/${chat.id}/memory`).catch(() => ({ isPrivate: !!chat.isPrivate, projectId: chat.projectId ?? null, attributions: [] })),
    [chat.id],
    ['memory', 'brain'],
  );
  const attrsByRow = useMemo(() => {
    const map = new Map<number, ChatMemoryAttribution[]>();
    for (const a of chatMem.data?.attributions ?? []) {
      if (a.rowSeq == null) continue;
      const list = map.get(a.rowSeq) ?? [];
      list.push(a);
      map.set(a.rowSeq, list);
    }
    return map;
  }, [chatMem.data]);
  const isPrivate = chatMem.data?.isPrivate ?? !!chat.isPrivate;

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const prevTop = lastScrollTop.current;
    const top = el.scrollTop;
    lastScrollTop.current = top;
    const away = el.scrollHeight - top - el.clientHeight;
    if (away <= 24) {
      autoScrolling.current = false;
      stick.current = true;
      setNearBottom(true);
      setShowJump(false);
      return;
    }
    if (autoScrolling.current) {
      if (top < prevTop - 2) {
        autoScrolling.current = false;
      } else {
        return;
      }
    }
    // Only unstick on upward user scrolling (or if already unstuck). Content
    // growing asynchronously leaves scrollTop unchanged and must keep sticking.
    if (top < prevTop - 2 || !stick.current) {
      stick.current = away < 48;
      setNearBottom(away < 80);
      setShowJump(away > 400);
    }
  };
  const toBottom = useCallback((smooth = false) => {
    const el = scroller.current;
    if (!el) return;
    if (smooth) {
      if (scrollRaf.current) { cancelAnimationFrame(scrollRaf.current); scrollRaf.current = 0; }
      autoScrolling.current = true;
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
      return;
    }
    if (scrollRaf.current) return;
    autoScrolling.current = true;
    el.scrollTop = el.scrollHeight;
    lastScrollTop.current = el.scrollTop;
    scrollRaf.current = requestAnimationFrame(() => {
      scrollRaf.current = 0;
      const node = scroller.current;
      if (node && stick.current) {
        node.scrollTop = node.scrollHeight;
        lastScrollTop.current = node.scrollTop;
      }
      autoScrolling.current = false;
    });
  }, []);
  useEffect(() => () => { if (scrollRaf.current) cancelAnimationFrame(scrollRaf.current); }, []);
  const pinToBottom = useCallback(() => {
    stick.current = true;
    setNearBottom(true);
    setShowJump(false);
    toBottom();
  }, [toBottom]);

  useLayoutEffect(() => {
    stick.current = !(focus && focus.chatId === chat.id);
    autoScrolling.current = false;
    seenSeq.current = null;
    setNearBottom(true);
    setShowJump(false);
  }, [chat.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    const focusingHere = !!(focus && focus.chatId === chat.id);
    if (stick.current && !focusingHere && !loadingOlderRef.current) toBottom();
  }, [chat.id, rows, state, toBottom, focus]);

  useEffect(() => {
    const el = scroller.current;
    const content = contentRef.current;
    if (!el || !content) return;
    const focusingHere = !!(focus && focus.chatId === chat.id);
    const observer = new ResizeObserver(() => {
      if (stick.current && !focusingHere && !loadingOlderRef.current) toBottom();
    });
    observer.observe(content);
    observer.observe(el);
    return () => observer.disconnect();
  }, [chat.id, toBottom, focus]);

  // Animate only newly appended rows once. Stream patches keep the same element;
  // initial history, paging backwards and remounts never replay entrances.
  useLayoutEffect(() => {
    if (!rows || state !== 'ready') return;
    const high = rows.length ? rows[rows.length - 1].seq : 0;
    const prev = seenSeq.current;
    if (prev !== null && high > prev && !loadingOlder && !matchMedia('(prefers-reduced-motion: reduce)').matches && document.visibilityState === 'visible') {
      for (let i = rows.length - 1; i >= 0 && rows[i].seq > prev; i -= 1) {
        scroller.current?.querySelector<HTMLElement>(`[data-seq="${rows[i].seq}"]`)?.animate(
          [{ opacity: .35, transform: 'translateY(5px)' }, { opacity: 1, transform: 'translateY(0)' }],
          { duration: 180, easing: 'ease-out' },
        );
      }
    }
    seenSeq.current = Math.max(prev ?? 0, high);
  }, [rows, state, loadingOlder]);

  // Arriving from search: bring the message into view and mark it briefly.
  const firstSeq = rows?.[0]?.seq;
  useEffect(() => {
    if (!focus || focus.chatId !== chat.id || state !== 'ready') return;
    const el = scroller.current?.querySelector<HTMLElement>(`[data-seq="${focus.seq}"]`);
    if (!el && hasOlder && firstSeq !== undefined && firstSeq > focus.seq) {
      // Further back than what is loaded: fetch towards it; this runs again as each page lands.
      loadOlder(chat.id, 500).catch((e) => { useStore.setState({ focus: null }); useStore.getState().notify(errorText(e), 'error'); });
      return;
    }
    if (el) {
      stick.current = false;
      autoScrolling.current = false;
      setNearBottom(false);
      el.scrollIntoView({ block: 'center' });
      if (scroller.current) lastScrollTop.current = scroller.current.scrollTop;
      el.classList.add('is-found');
      setTimeout(() => el.classList.remove('is-found'), 2400);
    }
    useStore.setState({ focus: null });
  }, [focus, chat.id, state, firstSeq, hasOlder, loadOlder]);

  const older = async () => {
    const el = scroller.current;
    const before = el?.scrollHeight ?? 0;
    stick.current = false;
    loadingOlderRef.current = true;
    setLoadingOlder(true);
    try { await loadOlder(chat.id); } catch (e) { useStore.getState().notify(errorText(e), 'error'); }
    setLoadingOlder(false);
    requestAnimationFrame(() => {
      if (el) {
        el.scrollTop += el.scrollHeight - before;
        lastScrollTop.current = el.scrollTop;
      }
      loadingOlderRef.current = false;
    });
  };

  const empty = state === 'ready' && (rows?.length ?? 0) === 0;
  const dropUploadRef = useRef<((files: File[]) => void) | null>(null);
  const dragDepthRef = useRef(0);
  const [droppingFiles, setDroppingFiles] = useState(false);

  const hasDraggedFiles = (e: DragEvent) => Array.from(e.dataTransfer.types ?? []).includes('Files');
  const onChatDragEnter = (e: DragEvent) => {
    if (chat.kind === 'team' || !hasDraggedFiles(e)) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setDroppingFiles(true);
  };
  const onChatDragOver = (e: DragEvent) => {
    if (chat.kind === 'team' || !hasDraggedFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };
  const onChatDragLeave = (e: DragEvent) => {
    if (chat.kind === 'team' || !hasDraggedFiles(e)) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDroppingFiles(false);
  };
  const onChatDrop = (e: DragEvent) => {
    if (chat.kind === 'team' || !hasDraggedFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setDroppingFiles(false);
    const dropped = Array.from(e.dataTransfer.files ?? []);
    if (dropped.length) dropUploadRef.current?.(dropped);
  };

  return (
    <div
      className={`chat${pill ? ' has-pill' : ''}${compact ? ' is-compact' : ''}${droppingFiles ? ' is-drop-target' : ''}`}
      style={agentVars(agent.avatarColor)}
      data-chat-id={chat.id}
      data-session={chat.hermesSessionId}
      onDragEnter={onChatDragEnter}
      onDragOver={onChatDragOver}
      onDragLeave={onChatDragLeave}
      onDrop={onChatDrop}
    >
      <div className="transcript-wrap">
        <div className="transcript" ref={scroller} onScroll={onScroll}>
          <div className="transcript__col" ref={contentRef}>
            {isPrivate && (
              <div className="mem-private-banner">
                <Lock size={12} /> Private chat — messages here are excluded from long-term memory retention.
              </div>
            )}
            {state === 'loading' && !rows && <div className="loading loading--center"><Spinner /> Loading the conversation…</div>}
            {state === 'error' && !rows && <Notice tone="error" action={<Button size="sm" onClick={() => void loadChat(chat.id)}>Try again</Button>}>This conversation could not be loaded.</Notice>}
            {empty && (
              <div className="empty-chat">
                <AgentAvatar agent={agent} size={compact ? 52 : 80} grounded location="empty" />
                <div className="empty-chat__title">{chat.kind === 'main' ? `This is your Main chat with ${agent.name}` : chat.kind === 'group' ? chat.title : `${chat.title} with ${agent.name}`}</div>
                <div className="empty-chat__sub">
                  {chat.kind === 'main' ? `It is always here. Start other chats from ${agent.name}'s workspace for separate pieces of work; they share ${agent.name}'s memory but keep their own conversation.`
                    : chat.kind === 'group' ? `${members.map((m) => m.name).join(', ')} are here. Mention someone with @ to pick who answers; otherwise ${agent.name} does.`
                    : chat.kind === 'team' ? 'When these two agents ask each other for help, the whole exchange appears here.'
                    : `A separate conversation with the same ${agent.name}. Nothing said here appears in Main.`}
                </div>
                {(chat.kind === 'main' || chat.kind === 'chat') && agent.status === 'ready' && (
                  <div className="starters">{(agent.starters?.length ? agent.starters : STARTERS).map((s) => <button key={s} type="button" className="starter" onClick={() => { useStore.getState().setDraft(chat.id, s); composerFocus.current?.(); }}>{s}</button>)}</div>
                )}
              </div>
            )}
            {hasOlder && rows && rows.length > 0 && <button type="button" className="older" onClick={older} disabled={loadingOlder}>{loadingOlder ? 'Loading…' : 'Show earlier messages'}</button>}
            {items.map((it) =>
              it.type === 'divider' ? <div key={it.key} className="divider">{dividerLabel(it.at)}</div>
                : it.type === 'steps' ? <Steps key={it.key} rows={it.rows} />
                : <RowView key={it.key} row={it.row} showModel={it.showModel} agent={agent} chatId={chat.id} chatAgentId={chat.agentId} members={members} shared={shared} tasks={taskMap} attributions={attrsByRow.get(it.row.seq)} onFlagAttr={chatMem.reload} />,
            )}
          </div>
        </div>
        {showJump && <button type="button" className="jump-btn" onClick={() => { stick.current = true; setNearBottom(true); setShowJump(false); toBottom(true); }} aria-label="Jump to latest"><ArrowDown size={16} /></button>}
      </div>
      {chat.kind !== 'team' && agent.status === 'needs_model' && (
        <div className="composer-note">
          <Notice tone="warn" action={<Button size="sm" variant="agent" onClick={() => openModal({ kind: 'agent-settings', agentId: agent.id, tab: 'model' })}>Choose a model</Button>}>
            {agent.name} has no working model yet, so messages will not get an answer.
          </Notice>
        </div>
      )}
      {chat.kind !== 'team' && <Composer agent={agent} chat={chat} members={members} compact={compact} focusRef={composerFocus} dropUploadRef={dropUploadRef} onSent={pinToBottom} />}
      {droppingFiles && chat.kind !== 'team' && (
        <div className="chat__drop-overlay" aria-hidden="true">
          <span>Drop images or files to attach</span>
        </div>
      )}
    </div>
  );
}

// ---------- tool steps ----------
function sameSteps(prev: { rows: Row[] }, next: { rows: Row[] }): boolean {
  if (prev.rows.length !== next.rows.length) return false;
  for (let i = 0; i < prev.rows.length; i += 1) {
    if (prev.rows[i].seq !== next.rows[i].seq || prev.rows[i].updatedSeq !== next.rows[i].updatedSeq) return false;
  }
  return true;
}

const Steps = memo(function Steps({ rows }: { rows: Row[] }) {
  const [open, setOpen] = useState(false);
  const tools = rows.filter((r) => r.body.type === 'tool').map((r) => r.body as ToolBody);
  const running = tools.find((t) => t.status === 'running' || t.status === 'awaiting-approval');
  const failed = tools.filter((t) => t.status === 'error' || t.status === 'denied').length;
  const labels = [...new Set(tools.map((t) => t.label))];
  const summary = running ? running.label : `${tools.length || rows.length} ${tools.length === 1 ? 'step' : 'steps'}${labels.length ? `: ${labels.slice(0, 2).join(', ')}${labels.length > 2 ? ` and ${labels.length - 2} more` : ''}` : ''}`;
  const leadTool = running ?? tools[0];
  return (
    <div className={`steps${open ? ' is-open' : ''}`}>
      <button type="button" className="steps__toggle" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {leadTool && <ToolMark name={leadTool.name} size={13} />}
        <span className={`steps__summary${running ? ' shimmer' : ''}`}>{summary}</span>
        {failed > 0 && <span className="steps__failed">{failed} did not finish</span>}
        <ChevronDown size={13} className="steps__chev" />
      </button>
      {open && (
        <ul className="steps__list">
          {rows.map((r) => {
            const b = r.body;
            if (b.type === 'message') return <li key={r.seq} className="step step--note"><span className="step__dot" /><span className="step__note">{b.text}</span></li>;
            if (b.type !== 'tool') return null;
            return (
              <li key={r.seq} className={`step is-${b.status}`}>
                <span className="step__dot" />
                <span className="step__label"><ToolMark name={b.name} size={13} />{b.label}</span>
                <span className="step__meta">
                  {b.status === 'running' ? 'running' : b.status === 'awaiting-approval' ? 'waiting for your approval' : b.status === 'denied' ? 'not allowed' : b.status === 'error' ? 'failed' : b.durationMs != null ? elapsed(b.durationMs) : ''}
                  <span className="step__tool"> · {b.name}</span>
                </span>
                {b.preview && <code className="step__preview">{b.preview}</code>}
                {b.summary && <span className="step__summary">{b.summary}</span>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}, sameSteps);

// ---------- one row ----------
interface RowProps {
  row: Row;
  showModel?: boolean;
  agent: Agent;
  chatId: string;
  chatAgentId: string;
  members: Agent[];
  shared: boolean;
  tasks: Map<string, Task>;
  attributions?: ChatMemoryAttribution[];
  onFlagAttr?: () => void;
}

const RowView = memo(function RowView({ row, showModel, agent, chatId, chatAgentId, members, shared, tasks, attributions, onFlagAttr }: RowProps) {
  const b = row.body;
  if (b.type === 'message') return <Bubble row={row} body={b} showModel={showModel} agent={agent} chatId={chatId} members={members} shared={shared} attributions={attributions} onFlagAttr={onFlagAttr} />;
  if (b.type === 'card') return <div className="card-row" data-seq={row.seq}><Card row={row} body={b} agent={agent} chatId={chatId} chatAgentId={chatAgentId} task={b.card === 'task' ? tasks.get(b.taskId) : undefined} /></div>;
  if (b.type === 'notice') return <div className={`notice is-${b.tone ?? 'info'}`} data-seq={row.seq}>{b.text}</div>;
  if (b.type === 'event') {
    if (b.origin) return <button type="button" className="system-event system-event--btn" data-seq={row.seq} onClick={() => { useStore.setState({ roomFocus: b.origin }); useStore.getState().setView(b.origin!.section); }}>{b.text} · Return to item ↗</button>;
    if (b.event === 'voice-call' && b.call?.phase === 'ended') return <CallSummary seq={row.seq} text={b.text} call={b.call} agent={agent} />;
    return <div className="system-event" data-seq={row.seq}>{b.event === 'voice-call' && <Phone size={11} />} {b.text}</div>;
  }
  return null;
});

function CallSummary({ seq, text, call, agent }: { seq: number; text: string; call: NonNullable<Extract<Row['body'], { type: 'event' }>['call']>; agent: Agent }) {
  const [open, setOpen] = useState(false);
  const lines = call.transcript ?? [];
  return (
    <div className="call-event" data-seq={seq}>
      <button type="button" className="system-event system-event--btn" onClick={() => setOpen((o) => !o)} aria-expanded={open} disabled={!lines.length && !call.tasks?.length}>
        <Phone size={11} /> {text}{lines.length || call.tasks?.length ? (open ? ' · hide' : ' · details') : ''}
      </button>
      {open && (
        <div className="call-event__body">
          {!!call.tasks?.length && <div className="call-event__tasks"><b>Handed to {agent.name} as work:</b>{call.tasks.map((t, i) => <div key={i}>• {t}</div>)}</div>}
          {lines.map((l, i) => <div key={i} className={`call-event__line is-${l.role}`}><b>{l.role === 'user' ? 'You' : agent.name}</b> {l.text}</div>)}
        </div>
      )}
    </div>
  );
}

function MemoryCitations({ items, onFlag }: { items: ChatMemoryAttribution[]; onFlag?: () => void }) {
  const [open, setOpen] = useState(false);
  const [flagging, setFlagging] = useState<string | null>(null);
  const flag = async (id: string) => {
    setFlagging(id);
    try {
      await api.post(`/brain/attributions/${id}/flag`, { note: 'Flagged from chat' });
      useStore.getState().notify('Flagged for review in Second Brain', 'info');
      onFlag?.();
    } catch (e) {
      useStore.getState().notify(errorText(e), 'error');
    } finally {
      setFlagging(null);
    }
  };
  return (
    <div className="mem-cite">
      <button type="button" className="mem-cite__toggle" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <Brain size={11} /> Memory used · {items.length} <ChevronDown size={11} className={open ? 'is-open' : ''} />
      </button>
      {open && (
        <ul className="mem-cite__list">
          {items.map((a) => (
            <li key={a.id} className="mem-cite__item">
              <div className="mem-cite__meta">
                <span className="mem-cite__tag">{a.scope.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())}</span>
                <span className="mem-cite__tag">{a.epistemicType.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())}</span>
                {a.vaultPath && <code className="mem-cite__path">{a.vaultPath}</code>}
                <button type="button" className="mem-cite__btn" onClick={() => useStore.getState().setView('brain')}>Inspect</button>
                <button type="button" className="mem-cite__btn" disabled={a.flagged || flagging === a.id} onClick={() => void flag(a.id)}>
                  <Flag size={10} /> {a.flagged ? 'Flagged' : 'Flag'}
                </button>
              </div>
              <div className="mem-cite__snippet">{a.snippet}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const REACTIONS: { emoji: string; label: string }[] = [
  { emoji: '👍', label: 'Thumbs up' },
  { emoji: '❤️', label: 'Heart' },
  { emoji: '😂', label: 'Laugh' },
  { emoji: '🎉', label: 'Celebrate' },
  { emoji: '👀', label: 'Eyes' },
  { emoji: '✅', label: 'Check' },
];
function Bubble({ row, body, showModel, agent, chatId, members, shared, attributions, onFlagAttr }: { row: Row; body: MessageBody; showModel?: boolean; agent: Agent; chatId: string; members: Agent[]; shared: boolean; attributions?: ChatMemoryAttribution[]; onFlagAttr?: () => void }) {
  const user = body.role === 'user' && body.from?.kind !== 'agent';
  const sections = user && (body.text?.length ?? 0) > 1200 ? body.text!.split(/\r?\n\r?\n/).filter(Boolean) : [];
  const [picking, setPicking] = useState(false);
  const author = !user ? (body.from?.kind === 'agent' ? members.find((m) => m.id === body.from!.id) ?? null : agent) : null;
  const label = user && body.from ? (body.from.kind === 'voice' ? 'You, on a call' : body.from.kind === 'routine' ? `Routine: ${body.from.name}` : body.from.kind === 'agent' ? `${body.from.name} asked` : body.from.name) : null;

  const react = (emoji: string) => {
    setPicking(false);
    api.post(`/chats/${chatId}/rows/${row.seq}/react`, { emoji }).catch((e) => useStore.getState().notify(errorText(e), 'error'));
  };
  const counts = new Map<string, number>();
  for (const r of body.reactions ?? []) counts.set(r.emoji, (counts.get(r.emoji) ?? 0) + 1);
  // Pictures stand on their own just above the message bubble; other files stay in the bubble as chips.
  const images = (body.attachments ?? []).filter(isPicture);
  const audios = (body.attachments ?? []).filter((a) => a.mime.startsWith('audio/'));
  const files = (body.attachments ?? []).filter((a) => !isPicture(a) && !a.mime.startsWith('audio/'));
  const imageOnly = !user && !body.streaming && IMAGE_ONLY.test(body.text ?? '');
  // A voice memo is its audio, with the transcript a tap away, so its text is not repeated in a bubble.
  const showBubble = files.length > 0 || !!body.streaming || (!!body.text?.trim() && !imageOnly && !(body.voice && audios.length));
  const imageMedia = images.length > 0 || imageOnly ? (
    <div className="msg__media">
      {imageOnly && <div className="msg__media-md"><Markdown text={body.text!} /></div>}
      {images.map((a) => <a key={a.id} href={`/api/attachments/${a.id}`} target="_blank" rel="noreferrer" className="msg-image"><img src={`/api/attachments/${a.id}`} alt={a.name} loading="lazy" /></a>)}
    </div>
  ) : null;
  const audioMedia = audios.length > 0 ? (
    <div className="msg__media">
      {audios.map((a) => (
        <div key={a.id} className="voice-memo">
          <span className="voice-memo__label"><Mic size={13} aria-hidden /> {body.voice ? 'Voice memo' : a.name}</span>
          <audio controls preload="metadata" src={`/api/attachments/${a.id}`} aria-label={body.voice ? 'Voice memo' : a.name} />
          {body.voice && body.text && <details className="voice-memo__transcript"><summary>Transcript</summary><p>{body.text}</p></details>}
        </div>
      ))}
    </div>
  ) : null;
  const reactors = new Map<string, string[]>();
  for (const r of body.reactions ?? []) reactors.set(r.emoji, [...(reactors.get(r.emoji) ?? []), r.by === 'owner' ? 'You' : (members.find((m) => m.id === r.by)?.name ?? (r.by === agent.id ? agent.name : 'An agent'))]);

  return (
    <div className={`msg ${user ? 'is-user' : 'is-agent'}`} style={author ? agentVars(author.avatarColor) : undefined} data-seq={row.seq}>
      {label && <div className="msg__label">{label}</div>}
      {!user && shared && author && (
        <div className="msg__author"><Avatar shape={author.avatarShape} color={author.avatarColor} size={18} /> {author.name}</div>
      )}
      {showBubble && imageMedia}
      <div className="msg__line">
        {showBubble ? (
          <div className={`bubble ${user ? 'is-user' : 'is-agent'}${body.streaming ? ' is-streaming' : ''}`}>
            {files.length > 0 && <Attachments list={files} />}
            {user ? (body.text ? <div className="bubble__plain">{sections.length > 1 ? sections.map((section, i) => <div className="bubble__section" key={i}>{section}</div>) : body.text}</div> : null) : (imageOnly ? null : <Markdown text={body.text || (body.streaming ? '…' : '')} streaming={!!body.streaming} />)}
          </div>
        ) : (imageMedia ?? audioMedia)}
        <div className="msg__side">
          <span className="msg__time" title={body.model ? `${body.model.model}${body.model.why ? ` · ${body.model.why}` : ''}` : undefined}>{clock(row.createdAt)}</span>
          {showModel && body.model && <button type="button" className="msg__model" title={`${body.model.auto ? 'Chosen by Kanto' : 'Fixed model'}${body.model.why ? `: ${body.model.why}` : ''}. Click to choose another for this chat.`} onClick={() => useStore.getState().openModal({ kind: 'chat-options', chatId, agentId: agent.id })}>
            <ServiceMark id={body.model.provider} kind="provider" size={13} />{body.model.model.split('/').pop()}
          </button>}
          {!body.streaming ? (
            <span className="react-anchor">
              <button type="button" className="react-btn" onClick={() => setPicking((p) => !p)} aria-label="React" title="React"><SmilePlus size={14} /></button>
              {picking && (
                createPortal(
                <Modal title="React" className="action-panel" onClose={() => setPicking(false)}>
                  <div className="react-row">{REACTIONS.map((r) => <button key={r.emoji} type="button" aria-label={`React with ${r.label}`} title={r.label} onClick={() => react(r.emoji)}>{r.emoji}</button>)}</div>
                </Modal>, document.body)
              )}
            </span>
          ) : (
            <span className="react-anchor is-placeholder" aria-hidden="true" />
          )}
        </div>
      </div>
      {(showBubble || imageMedia) && audioMedia}
      {!user && !body.streaming && attributions && attributions.length > 0 && (
        <MemoryCitations items={attributions} onFlag={onFlagAttr} />
      )}
      {counts.size > 0 && (
        <div className="reactions">{[...counts].map(([e, n]) => <button key={e} type="button" className="reaction" onClick={() => react(e)} title={`${(reactors.get(e) ?? []).join(', ')}${(reactors.get(e) ?? []).includes('You') ? ' · click to remove yours' : ' · click to add yours'}`}>{e}{n > 1 ? ` ${n}` : ''}</button>)}</div>
      )}
    </div>
  );
}

const isPicture = (a: Attachment) => /^image\/(png|jpeg|gif|webp)$/.test(a.mime);
/** A reply that is nothing but Markdown images. */
const IMAGE_ONLY = /^\s*(?:!\[[^\]\n]*\]\([^)\s]+(?:\s+"[^"\n]*")?\)\s*)+$/;

function Attachments({ list }: { list: Attachment[] }) {
  return (
    <div className="attachments">
      {list.map((a) =>
        /^image\/(png|jpeg|gif|webp)$/.test(a.mime)
          ? <a key={a.id} href={`/api/attachments/${a.id}`} target="_blank" rel="noreferrer" className="attachment-img"><img src={`/api/attachments/${a.id}`} alt={a.name} loading="lazy" /></a>
          : <a key={a.id} href={`/api/attachments/${a.id}`} target="_blank" rel="noreferrer" className="attachment"><FileMark name={a.name} mime={a.mime} size={14} /><span>{a.name}</span><span className="attachment__size">{bytes(a.size)}</span></a>,
      )}
    </div>
  );
}

const EMPTY_QUEUE: QueuedPrompt[] = [];

function PromptQueueTray({
  chatId,
  items,
  busy,
  onEdit,
}: {
  chatId: string;
  items: QueuedPrompt[];
  busy: boolean;
  onEdit: (item: QueuedPrompt) => void;
}) {
  const [acting, setActing] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  if (!items.length) return null;

  const hasStaged = items.some((i) => !i.autoSend);
  const runOne = async (itemId: string) => {
    setActing(itemId);
    try { await useStore.getState().runQueuedPrompt(chatId, itemId); }
    catch (e) { useStore.getState().notify(errorText(e), 'error'); }
    finally { setActing(null); }
  };
  const removeOne = async (itemId: string) => {
    setActing(itemId);
    try { await useStore.getState().removeQueuedPrompt(chatId, itemId); }
    catch (e) { useStore.getState().notify(errorText(e), 'error'); }
    finally { setActing(null); }
  };
  const runAll = async () => {
    setActing('all');
    try { await useStore.getState().runAllQueuedPrompts(chatId); }
    catch (e) { useStore.getState().notify(errorText(e), 'error'); }
    finally { setActing(null); }
  };
  const clearAll = async () => {
    setActing('clear');
    try {
      await api.del(`/chats/${chatId}/queue`);
      useStore.setState((s) => ({ queues: { ...s.queues, [chatId]: [] } }));
    } catch (e) { useStore.getState().notify(errorText(e), 'error'); }
    finally { setActing(null); }
  };

  const showList = items.length === 1 || expanded;
  const firstPreview = (items[0]?.text || '').trim() || (items[0]?.attachments.length ? plural(items[0].attachments.length, 'attachment') : '');

  return (
    <div className="prompt-queue" aria-label="Prompt queue">
      <div className="prompt-queue__head">
        <span className="prompt-queue__title">QUEUE · {items.length}</span>
        {!showList && firstPreview ? (
          <span className="prompt-queue__preview">Next: {firstPreview}</span>
        ) : (
          <span className="prompt-queue__hint">
            {busy ? 'auto-runs next when reply finishes' : hasStaged ? 'staged · press Run or send' : 'waiting to run'}
          </span>
        )}
        <div className="prompt-queue__head-actions">
          {items.length > 1 && (
            <button type="button" className="prompt-queue__btn" onClick={() => setExpanded((e) => !e)}>
              {expanded ? 'Hide' : 'Show all'}
            </button>
          )}
          {!busy && (
            <button type="button" className="prompt-queue__btn prompt-queue__btn--primary" onClick={() => void runAll()} disabled={acting !== null}>
              <Play size={11} /> Run{items.length > 1 ? ' queue' : ''}
            </button>
          )}
          {items.length > 1 && (
            <button type="button" className="prompt-queue__btn" onClick={() => void clearAll()} disabled={acting !== null}>
              Clear
            </button>
          )}
        </div>
      </div>
      {showList && (
        <div className="prompt-queue__list">
          {items.map((item, idx) => (
            <div key={item.id} className="prompt-queue__item" data-queue-id={item.id}>
              <div className="prompt-queue__meta">
                <span className="prompt-queue__badge">#{idx + 1}</span>
                <span className="prompt-queue__state">{item.autoSend ? 'runs next' : 'staged'}</span>
                {item.originDevice && <span className="prompt-queue__device">from {item.originDevice}</span>}
                <div className="prompt-queue__actions">
                  <button type="button" className="prompt-queue__btn" onClick={() => void runOne(item.id)} disabled={acting !== null} title="Run now" aria-label="Run queued prompt now">
                    <Play size={11} /> Run
                  </button>
                  <button type="button" className="prompt-queue__btn" onClick={() => onEdit(item)} disabled={acting !== null} title="Move back to composer to edit" aria-label="Edit queued prompt">
                    <Pencil size={11} /> Edit
                  </button>
                  <button type="button" className="prompt-queue__btn prompt-queue__btn--icon" onClick={() => void removeOne(item.id)} disabled={acting !== null} title="Remove from queue" aria-label="Remove queued prompt">
                    <X size={12} />
                  </button>
                </div>
              </div>
              {item.text && <div className="prompt-queue__text">{item.text}</div>}
              {item.attachments.length > 0 && (
                <div className="prompt-queue__files">
                  {item.attachments.map((f) => (
                    <span key={f.id} className="prompt-queue__file"><FileMark name={f.name} mime={f.mime} size={11} /> {f.name}</span>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- composer ----------
function Composer({ agent, chat, members, compact, focusRef, dropUploadRef, onSent }: { agent: Agent; chat: Chat; members: Agent[]; compact?: boolean; focusRef: React.MutableRefObject<(() => void) | null>; dropUploadRef?: React.MutableRefObject<((files: File[]) => void) | null>; onSent?: () => void }) {
  const text = useStore((s) => s.drafts[chat.id] ?? '');
  const queued = useStore((s) => s.queues[chat.id] ?? EMPTY_QUEUE);
  const setDraft = useStore((s) => s.setDraft);
  const runningCount = useStore((s) => chatLive(s.live, chat.id).filter((l) => l.state === 'running' || l.state === 'waiting' || l.state === 'queued').length);
  const paused = useStore((s) => s.pause.paused);
  const [files, setFiles] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);
  const [queueing, setQueueing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [slashIdx, setSlashIdx] = useState(0);
  const [btwOpen, setBtwOpen] = useState(false);
  const [btwInitial, setBtwInitial] = useState<string | undefined>(undefined);
  const [btwRequestId, setBtwRequestId] = useState(0);
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const shared = chat.kind === 'group' || chat.kind === 'team';
  const coarse = useMemo(() => window.matchMedia('(pointer: coarse)').matches, []);

  const slashMatches = useMemo(() => (slashDismissed ? [] : filterSlashCommands(FALLBACK_SLASH_COMMANDS, text)), [text, slashDismissed]);
  const slashVisible = slashMatches.length > 0;
  const clampedSlashIdx = slashMatches.length ? Math.min(slashIdx, slashMatches.length - 1) : 0;

  useEffect(() => {
    if (!text.trimStart().startsWith('/')) setSlashDismissed(false);
    setSlashIdx(0);
  }, [text]);

  useEffect(() => {
    focusRef.current = () => { input.current?.focus(); };
    return () => { focusRef.current = null; };
  }, [focusRef]);

  const resize = () => { const el = input.current; if (el) { el.style.height = 'auto'; el.style.height = `${Math.min(200, el.scrollHeight)}px`; } };
  useLayoutEffect(resize, [text, files.length]);
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth !== width) { width = el.clientWidth; resize(); }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // The centre composer takes focus when its chat opens. A chat in the workspace panel only does so when you have just opened it, not when the page loads with it already there.
  useEffect(() => { if (!coarse && (!compact || performance.now() > 4000)) input.current?.focus(); }, [chat.id, coarse, compact]);

  const sendLatest = useRef<(body: string) => void>(() => {});
  const dictation = useDictation(
    (words, sendNow) => {
      const cur = useStore.getState().drafts[chat.id] ?? '';
      const joined = `${cur}${cur && !/\s$/.test(cur) ? ' ' : ''}${words}`;
      setDraft(chat.id, joined);
      if (sendNow) sendLatest.current(joined);
      else setTimeout(() => input.current?.focus(), 0);
    },
    (msg) => setError(msg),
    agent.voiceLanguage && agent.voiceLanguage !== 'auto' ? agent.voiceLanguage.slice(0, 2) : undefined,
  );

  const upload = useCallback(async (list: File[]) => {
    if (!list.length) return;
    setUploading(true); setError(null);
    try {
      const fd = new FormData();
      for (const f of list.slice(0, 8)) fd.append('file', f);
      const saved = await api.post<Attachment[]>(`/chats/${chat.id}/attachments`, fd);
      setFiles((cur) => [...cur, ...saved].slice(0, 8));
    } catch (e) { setError(errorText(e)); }
    finally { setUploading(false); if (picker.current) picker.current.value = ''; }
  }, [chat.id]);

  useEffect(() => {
    if (!dropUploadRef) return;
    dropUploadRef.current = (list: File[]) => { void upload(list); };
    return () => { dropUploadRef.current = null; };
  }, [dropUploadRef, upload]);
  const onPaste = (e: ClipboardEvent) => {
    const pasted = [...e.clipboardData.files];
    if (pasted.length) { e.preventDefault(); void upload(pasted); }
  };

  const applySlashSelection = (cmd: typeof FALLBACK_SLASH_COMMANDS[number]) => {
    if (cmd.name === 'btw') {
      setDraft(chat.id, '');
      setBtwInitial(undefined);
      setBtwOpen(true);
      return;
    }
    if (cmd.name === 'summarize' || cmd.name === 'clear' || cmd.name === 'auto') {
      setDraft(chat.id, `/${cmd.name}`);
      setSlashDismissed(true);
      void sendOverride(`/${cmd.name}`);
      return;
    }
    setDraft(chat.id, `/${cmd.name} `);
    setSlashDismissed(true);
    setTimeout(() => input.current?.focus(), 0);
  };

  const sendOverride = async (overrideText?: string, withFiles = !overrideText) => {
    const sentRaw = overrideText ?? text;
    const body = sentRaw.trim();
    const sentFiles = withFiles ? files : [];
    if ((!body && !sentFiles.length) || sending) return;

    // Intercept /btw directly into the temporary floating pop-out side chat (never pollutes main transcript!)
    const btwMatch = body.match(/^\/btw(?:\s+([\s\S]*))?$/i);
    if (btwMatch && !sentFiles.length) {
      const q = (btwMatch[1] ?? '').trim() || undefined;
      setDraft(chat.id, '');
      setBtwInitial(q);
      if (q) setBtwRequestId((n) => n + 1);
      setBtwOpen(true);
      return;
    }

    setSending(true); setError(null);
    setDraft(chat.id, '');
    if (withFiles) setFiles([]);
    onSent?.();
    try {
      await useStore.getState().send(chat.id, body, sentFiles.map((f) => f.id));
    } catch (e) {
      setError(errorText(e));
      if (!useStore.getState().drafts[chat.id]) setDraft(chat.id, sentRaw);
      if (withFiles) setFiles((cur) => (cur.length ? cur : sentFiles));
    } finally {
      setSending(false);
    }
  };
  const send = () => sendOverride();
  sendLatest.current = (body) => void sendOverride(body, true);

  const queueCurrent = async () => {
    const sentRaw = text;
    const body = sentRaw.trim();
    const sentFiles = files;
    if ((!body && !sentFiles.length) || queueing || uploading) return;
    setQueueing(true); setError(null);
    setDraft(chat.id, '');
    setFiles([]);
    try {
      await useStore.getState().queuePrompt(chat.id, body, sentFiles.map((f) => f.id));
    } catch (e) {
      setError(errorText(e));
      if (!useStore.getState().drafts[chat.id]) setDraft(chat.id, sentRaw);
      setFiles((cur) => (cur.length ? cur : sentFiles));
    } finally {
      setQueueing(false);
    }
  };

  const editQueued = async (item: QueuedPrompt) => {
    try {
      await useStore.getState().removeQueuedPrompt(chat.id, item.id);
      const cur = useStore.getState().drafts[chat.id] ?? '';
      setDraft(chat.id, cur.trim() ? `${item.text}\n${cur}` : item.text);
      if (item.attachments.length) {
        setFiles((prev) => {
          const seen = new Set(prev.map((f) => f.id));
          return [...prev, ...item.attachments.filter((f) => !seen.has(f.id))].slice(0, 8);
        });
      }
      setTimeout(() => input.current?.focus(), 0);
    } catch (e) {
      setError(errorText(e));
    }
  };

  const stop = () => api.post(`/chats/${chat.id}/stop`).catch((e) => setError(errorText(e)));
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (dictation.state !== 'idle') { e.preventDefault(); return; }
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.shiftKey && !coarse && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (slashVisible) setSlashDismissed(true);
      void queueCurrent();
      return;
    }
    if (slashVisible) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setSlashIdx((i) => (i + 1) % slashMatches.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setSlashIdx((i) => (i - 1 + slashMatches.length) % slashMatches.length); return; }
      if (e.key === 'Escape') { e.preventDefault(); setSlashDismissed(true); return; }
      if (e.key === 'Tab') { e.preventDefault(); applySlashSelection(slashMatches[clampedSlashIdx]); return; }
      if (e.key === 'Enter' && !e.shiftKey && !coarse && !e.nativeEvent.isComposing) {
        e.preventDefault();
        applySlashSelection(slashMatches[clampedSlashIdx]);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !coarse && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); }
  };
  const mention = (name: string) => { setDraft(chat.id, `${text}${text && !/\s$/.test(text) ? ' ' : ''}@${name} `); input.current?.focus(); };

  const canSend = (text.trim().length > 0 || files.length > 0) && !uploading;
  const showStop = runningCount > 0 && !canSend;
  const inCall = useVoice((v) => isCallActive(v) && v.agentId === agent.id);
  const canCall = !shared && (chat.kind === 'main' || chat.kind === 'chat');
  const [autonomyMode, setAutonomyMode] = useState<'ask' | 'workspace_auto' | 'full_auto' | null>(null);
  const [autonomyBusy, setAutonomyBusy] = useState(false);

  useEffect(() => {
    if (shared || compact) return;
    let alive = true;
    void api.get<{ effective?: Record<string, { mode?: 'ask' | 'workspace_auto' | 'full_auto' }> }>('/autonomy')
      .then((res) => { if (alive) setAutonomyMode(res.effective?.[agent.id]?.mode ?? 'ask'); })
      .catch(() => {});
    return () => { alive = false; };
  }, [agent.id, shared, compact]);

  const cycleAutonomy = async () => {
    if (autonomyBusy) return;
    const order: Array<'ask' | 'workspace_auto' | 'full_auto'> = ['ask', 'workspace_auto', 'full_auto'];
    const cur = autonomyMode ?? 'ask';
    const next = order[(order.indexOf(cur) + 1) % order.length];
    setAutonomyBusy(true);
    setAutonomyMode(next);
    try {
      await api.put(`/autonomy/${encodeURIComponent(agent.id)}`, { mode: next });
    } catch (e) {
      setAutonomyMode(cur);
      setError(errorText(e));
    } finally {
      setAutonomyBusy(false);
    }
  };

  const auto = usesAuto(agent, chat);
  const activeModel = auto ? 'Auto' : chat.modelOverride?.model || agent.model || 'Select model';
  const activeEffort = chat.modelOverride?.effort || (auto ? '' : agent.effort || 'medium');
  const autonomyLabel = autonomyMode === 'full_auto' ? 'Full Auto' : autonomyMode === 'workspace_auto' ? 'Auto' : 'Ask';

  return (
    <div className="composer-area">
      {btwOpen && (
        <BtwPopout
          chat={chat}
          agent={agent}
          initialQuestion={btwInitial}
          requestId={btwRequestId}
          onClose={() => { setBtwOpen(false); setBtwInitial(undefined); input.current?.focus(); }}
        />
      )}
      {slashVisible && (
        <SlashPalette
          commands={slashMatches}
          selectedIndex={clampedSlashIdx}
          onHover={setSlashIdx}
          onSelect={applySlashSelection}
          onClose={() => setSlashDismissed(true)}
        />
      )}
      {error && <div className="composer__error" role="alert"><span>{error}</span><IconButton label="Dismiss" plain onClick={() => setError(null)}><X size={14} /></IconButton></div>}
      {shared && (
        <div className="mentions">
          {members.map((m) => <button key={m.id} type="button" className="mention" onClick={() => mention(m.name)}>@{m.name}</button>)}
          {chat.kind === 'group' && <button type="button" className="mention" onClick={() => mention('all')}>@all</button>}
        </div>
      )}
      <div className="composer-dock">
        <AutomationBar chatId={chat.id} />
        <PromptQueueTray chatId={chat.id} items={queued} busy={runningCount > 0} onEdit={(it) => void editQueued(it)} />
      </div>
      <div className={files.length ? "composer has-files" : "composer"}>
        {files.length > 0 && (
          <div className="composer__files">
            {files.map((f) => {
              const isImg = f.mime.startsWith('image/');
              return (
                <span key={f.id} className={isImg ? 'file-chip is-image' : 'file-chip'}>
                  {isImg ? <img className="composer-thumb" src={`/api/attachments/${f.id}`} alt={f.name} /> : <><FileMark name={f.name} mime={f.mime} size={15} /><span className="file-chip__name">{f.name}</span></>}
                  <button type="button" onClick={() => setFiles((cur) => cur.filter((x) => x.id !== f.id))} aria-label={`Remove ${f.name}`}><X size={12} /></button>
                </span>
              );
            })}
          </div>
        )}
        <div className={`composer__row${dictation.state === 'idle' ? '' : ' is-dictating'}`}>
          {dictation.state !== 'idle' && <DictationPanel state={dictation.state} hot={dictation.hot} sample={dictation.sample} onChoose={dictation.finish} />}
          <input ref={picker} type="file" multiple hidden onChange={(e) => void upload([...(e.target.files ?? [])])} />
          <button type="button" className="composer__btn composer__btn--add" onClick={() => picker.current?.click()} aria-label="Attach a file" title="Attach a file" disabled={uploading}>{uploading ? <Spinner size={14} /> : <Plus size={17} />}</button>
          <span className="composer__prompt" aria-hidden="true">&gt;</span>
          <textarea
            ref={input} className="composer__input" rows={1} value={text} placeholder={paused ? 'Agents are paused. Messages wait until you resume.' : files.length ? 'Add a message, or hit send (⌘↩ to queue)' : chat.kind === 'group' ? 'Message the group, @mention who should answer' : `Message ${agent.name} (Enter to send · ⌘↩ to queue · / commands)`}
            onChange={(e) => setDraft(chat.id, e.target.value)} onKeyDown={onKey} onPaste={onPaste} aria-label={`Message ${agent.name}`}
          />
          <div className="composer__actions">
            <button
              type="button" className="composer__btn composer__mic" {...dictation.mic}
              aria-label="Dictate" title="Dictate (tap, or hold and slide to a choice)"
            ><Mic size={15} /></button>
            {canSend && (
              <button
                type="button"
                className="composer__btn composer__btn--queue"
                onClick={() => void queueCurrent()}
                disabled={queueing || sending}
                aria-label="Add to prompt queue"
                title="Add to prompt queue (⌘↩)"
              >{queueing ? <Spinner size={13} /> : <ListPlus size={15} />}</button>
            )}
            {showStop
              ? <button type="button" className="composer__cta is-stop" onClick={stop} aria-label="Stop" title="Stop"><Square size={12} fill="currentColor" /></button>
              : inCall && !canSend
                ? <button type="button" className="composer__cta is-danger" onClick={() => endCall()} aria-label="End call" title="End call"><PhoneOff size={15} /></button>
                : canCall && !canSend && !sending
                  ? <button type="button" className="composer__cta" onClick={() => void startCall(agent.id, chat.id)} aria-label={`Call ${agent.name}`} title={`Talk to ${agent.name} out loud`}><AudioLines size={16} /></button>
                  : <button type="button" className="composer__cta" onClick={() => void send()} disabled={!canSend || sending} aria-label="Send" title={runningCount ? 'Send (runs after current work)' : 'Send (Enter)'}>{sending ? <Spinner size={14} /> : <ArrowUp size={16} />}</button>}
          </div>
        </div>
        {!shared && !compact && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', padding: '4px 10px 6px', borderTop: '1px solid var(--border-subtle, rgba(128,128,128,0.14))', fontSize: 11.5 }}>
            <button
              type="button"
              onClick={() => useStore.getState().openModal({ kind: 'agent-settings', agentId: agent.id, tab: 'model' })}
              title="Change model or reasoning effort"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '2px 8px', border: '1px solid var(--border)', background: 'transparent', color: 'inherit', opacity: 0.85, cursor: 'pointer', fontSize: 11.5 }}
            >
              <ServiceMark id={auto ? 'auto' : chat.modelOverride?.provider || agent.provider} kind="provider" size={14} />
              <span>{activeModel}</span>
              {activeEffort && <span style={{ opacity: 0.6 }}>· {activeEffort}</span>}
            </button>
            <button
              type="button"
              onClick={() => void cycleAutonomy()}
              disabled={autonomyBusy}
              title="Click to switch autonomy preset (Ask → Auto → Full Auto)"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '2px 8px', border: '1px solid var(--border)', background: 'transparent', color: 'inherit', opacity: 0.85, cursor: 'pointer', fontSize: 11.5 }}
            >
              <Shield size={11} />
              <span>{autonomyLabel}</span>
            </button>
            <button
              type="button"
              onClick={() => useStore.getState().setView('settings', 'browser')}
              title="Sign in once to websites in Kanto's persistent browser"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '2px 8px', border: '1px solid var(--border)', background: 'transparent', color: 'inherit', opacity: 0.72, cursor: 'pointer', fontSize: 11.5 }}
            >
              <Globe size={11} />
              <span>Browser Sign-In</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
