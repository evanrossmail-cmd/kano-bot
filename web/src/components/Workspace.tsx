import { pinMenuItem } from '../lib/chatPins';
// The right-hand panel: one agent's workspace (proportions from the Grokbot
// clone's DetailsPanel: avatar and name at the top, then the navigation, then the
// content). Where the original had Activity / Library, this has a browser-style
// tab strip: the agent's chats, its computer, terminal, documents and tasks.
//
// Tabs belong to the agent and are remembered per agent (store.workspaces).
import { lazy, Suspense, useEffect, useRef, useState, type DragEvent, type FormEvent, type KeyboardEvent as RKeyboardEvent, type MouseEvent, type PointerEvent as RPointerEvent } from 'react';
import { AppWindow, BookUser, CalendarClock, FileText, FlaskConical, Home, ListChecks, MessageCircle, Monitor, MoreHorizontal, Plus, Settings as Cog, SquareTerminal, X } from 'lucide-react';
import type { Agent, Chat, PinnedApp } from '@shared/types';
import { Avatar, GroupAvatar } from '../avatar/Avatar';
import { api, errorText } from '../lib/api';
import { agentVars } from '../lib/colors';
import { AgentAvatar } from '../avatar/AgentAvatar';
import { chatLive, isShared, MAIN_TAB, PANEL_DEFAULT, PANEL_MIN, useStore, workspaceOf, type SingletonTab, type Tab } from '../store';
import { ChatPane } from './ChatPane';
import { chatDropdownItems } from './Conversation';
import { ActionPanel, anchorFromEvent, type AnchorRect, type MenuEntry } from './Menu';
import { OverviewPanel } from './panels/OverviewPanel';
import { TasksPanel } from './panels/TasksPanel';
import { convoMembers, convoTitle } from './Sidebar';
import { IconButton, Spinner } from './ui';
import { useLoad } from '../lib/hooks';

const ComputerPanel = lazy(() => import('./panels/ComputerPanel').then((m) => ({ default: m.ComputerPanel })));
const TerminalPanel = lazy(() => import('./panels/TerminalPanel').then((m) => ({ default: m.TerminalPanel })));
const DocumentsPanel = lazy(() => import('./panels/DocumentsPanel').then((m) => ({ default: m.DocumentsPanel })));
const DocumentTab = lazy(() => import('./panels/DocumentsPanel').then((m) => ({ default: m.DocumentTab })));
const ContextPanel = lazy(() => import('./panels/ContextPanel').then((m) => ({ default: m.ContextPanel })));
const AppPanel = lazy(() => import('./panels/AppPanel').then((m) => ({ default: m.AppPanel })));

const SINGLETONS: { id: SingletonTab; label: string; icon: typeof Monitor }[] = [
  { id: 'computer', label: 'Computer', icon: Monitor },
  { id: 'terminal', label: 'Terminal', icon: SquareTerminal },
  { id: 'documents', label: 'Documents', icon: FileText },
  { id: 'tasks', label: 'Tasks', icon: ListChecks },
  { id: 'context', label: 'Context', icon: BookUser },
];
const CHAT_ICON: Partial<Record<Chat['kind'], typeof Monitor>> = { routine: CalendarClock, experiment: FlaskConical };

/** How the panel is placed: beside the conversation, as a drawer over it, or as the whole screen on a phone. */
export type PanelMode = 'side' | 'drawer' | 'full';

function tabLabel(t: Tab, chats: Chat[]): string {
  if (t.kind === 'main') return 'Activity';
  if (t.kind === 'documents') return 'Library';
  if (t.kind === 'chat') return chats.find((c) => c.id === t.chatId)?.title ?? 'Chat';
  if (t.kind === 'doc') return t.title || 'Document';
  if (t.kind === 'app') return t.title || 'App';
  return SINGLETONS.find((s) => s.id === t.kind)?.label ?? t.kind;
}
function TabIcon({ t, chats }: { t: Tab; chats: Chat[] }) {
  const Icon = t.kind === 'main' ? Home : t.kind === 'doc' ? FileText : t.kind === 'app' ? AppWindow : t.kind === 'chat' ? CHAT_ICON[chats.find((c) => c.id === t.chatId)?.kind ?? 'chat'] ?? MessageCircle : SINGLETONS.find((s) => s.id === t.kind)?.icon ?? FileText;
  return <Icon size={14} className="tab__icon" />;
}

export function WorkspacePanel({ agent, mode }: { agent: Agent; mode: PanelMode }) {
  const ws = useStore((s) => workspaceOf(s, agent.id));
  const allChats = useStore((s) => s.chats[agent.id]) ?? [];
  const normalWidth = useStore((s) => s.panelWidth);
  const [documentWidth, setDocumentWidth] = useState<number | null>(null);
  const { togglePanel, openModal, setPanelWidth: saveNormalWidth } = useStore.getState();
  const chats = allChats.filter((c) => !isShared(c) && c.kind !== 'main' && !c.archived);
  // A chat tab whose chat has since been deleted simply drops out of the strip.
  const tabs = ws.tabs.filter((t) => t.kind !== 'chat' || chats.some((c) => c.id === t.chatId));
  const active = tabs.find((t) => t.id === ws.active) ?? MAIN_TAB;
  const wide = active.kind === 'doc' || active.kind === 'app';
  const width = wide ? documentWidth ?? Math.max(700,normalWidth) : normalWidth;
  const setPanelWidth = (value:number) => wide ? setDocumentWidth(Math.max(PANEL_MIN, Math.min(1400,value))) : saveNormalWidth(value);
  const ref = useRef<HTMLElement>(null);
  const startNewChatRef = useRef<(() => void) | null>(null);
  const close = () => togglePanel(agent.id, false);

  // As a drawer or full screen it behaves like a dialog: focus moves in, Escape closes.
  useEffect(() => {
    if (mode === 'side') return;
    ref.current?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && !document.fullscreenElement && !document.querySelector('.modal-layer, .menu, .action-panel, .btw-popout')) togglePanel(agent.id, false); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, agent.id]);

  const drag = useRef<{x:number; width:number} | null>(null);
  const startResize = (e:RPointerEvent<HTMLDivElement>) => {
    drag.current = {x:e.clientX,width:ref.current?.offsetWidth ?? width};
    e.currentTarget.setPointerCapture(e.pointerId);
    document.body.classList.add('is-resizing');
  };
  const resize = (e:RPointerEvent<HTMLDivElement>) => {
    if (!drag.current || !ref.current) return;
    const max = (ref.current.parentElement?.clientWidth ?? window.innerWidth) - 420;
    ref.current.style.width = Math.max(PANEL_MIN,Math.min(max,drag.current.width + drag.current.x - e.clientX)) + 'px';
  };
  const stopResize = () => {
    document.body.classList.remove('is-resizing');
    if (drag.current && ref.current) setPanelWidth(ref.current.offsetWidth);
    drag.current = null;
  };
  const resizeKey = (e: RKeyboardEvent) => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); setPanelWidth(width + 40); }
    if (e.key === 'ArrowRight') { e.preventDefault(); setPanelWidth(width - 40); }
  };

  const chat = active.kind === 'chat' ? chats.find((c) => c.id === active.chatId) : undefined;
  const [chatMenuAnchor, setChatMenuAnchor] = useState<AnchorRect | null>(null);

  return (
    <aside
      ref={ref} id="workspace" tabIndex={-1} className={`wpanel is-${mode}${active.kind === 'doc' ? ' is-reading' : ''}`} style={{ ...agentVars(agent.avatarColor), ...(mode === 'side' ? { width } : {}) }}
      aria-label={`${agent.name}'s workspace`} role={mode === 'side' ? 'complementary' : 'dialog'} aria-modal={mode === 'side' ? undefined : true}
    >
      {mode === 'side' && (
        <div className="wpanel__resize" role="separator" aria-orientation="vertical" aria-label="Resize the workspace" aria-valuenow={width} aria-valuemin={PANEL_MIN} tabIndex={0}
          onPointerDown={startResize} onPointerMove={resize} onLostPointerCapture={stopResize} onKeyDown={resizeKey} onDoubleClick={() => setPanelWidth(width > PANEL_DEFAULT + 60 ? PANEL_DEFAULT : 640)} title="Drag to resize. Double-click to switch between narrow and wide." />
      )}
      <div className="wpanel__bar">
        <div className="wpanel__bar-end">
          <IconButton label={`${agent.name}'s settings`} onClick={() => openModal({ kind: 'agent-settings', agentId: agent.id })}><Cog size={16} /></IconButton>
          <IconButton label="Close workspace" onClick={close}><X size={17} /></IconButton>
        </div>
      </div>
      <div className="wpanel__identity">
        <AgentAvatar agent={agent} size={58} location="panel" />
        <div className="wpanel__name">{agent.name}</div>
        <div className="wpanel__role">{agent.role || (agent.isMain ? 'Main agent' : 'Agent')}</div>
      </div>
      {!tabs.some(t => t.kind === 'documents') && active.kind === 'main' && <button type="button" className="library-shortcut" onClick={() => useStore.getState().openTab(agent.id,'documents')}>Open library</button>}
      <TabStrip agent={agent} tabs={tabs} active={active.id} chats={chats} onNewChatRef={startNewChatRef} />
      {/* Keyed by tab, so changing tab brings the new content in with the same short fade every time. */}
      <div key={active.id} className="wpanel__body" role="tabpanel" aria-label={tabLabel(active, chats)}>
        {active.kind === 'main' && <OverviewPanel agent={agent} chats={chats} onNewChat={() => startNewChatRef.current?.()} />}
        {active.kind === 'chat' && chat && (
          <div className="wchat">
            <div className="wchat__head">
              <div className="wchat__titles"><span className="wchat__title">{chat.title}</span><span className="wchat__sub">{chat.kind === 'routine' ? 'Where this routine reports' : chat.kind === 'experiment' ? 'Where this experiment ran' : `Its own conversation with ${agent.name}`}, separate from Main</span></div>
              <IconButton plain label="Chat options" onClick={(e) => setChatMenuAnchor(anchorFromEvent(e))}><MoreHorizontal size={17} /></IconButton>
            </div>
            <ChatPane key={chat.id} agent={agent} chat={chat} compact />
          </div>
        )}
        <Suspense fallback={<div className="loading"><Spinner /> Loading…</div>}>
          {active.kind === 'computer' && <ComputerPanel agent={agent} />}
          {active.kind === 'terminal' && <TerminalPanel agent={agent} />}
          {active.kind === 'documents' && <DocumentsPanel agent={agent} />}
          {active.kind === 'doc' && active.docId && <DocumentTab key={active.docId} agent={agent} id={active.docId} tabId={active.id} />}
          {active.kind === 'context' && <ContextPanel agent={agent} />}
          {active.kind === 'app' && active.appId && <AppPanel key={active.appId} agent={agent} appId={active.appId} tabId={active.id} />}
        </Suspense>
        {active.kind === 'tasks' && <TasksPanel agent={agent} />}
      </div>
      {chat && chatMenuAnchor && (
        <ActionPanel
          label="Chat options"
          anchor={chatMenuAnchor}
          align="right"
          items={chatDropdownItems(chat, agent.id)}
          onClose={() => setChatMenuAnchor(null)}
        />
      )}
    </aside>
  );
}

/** Details for a team or group conversation: who is in it. Tabs belong to agents, so there are none here. */
export function ConvoPanel({ chat, mode }: { chat: Chat; mode: PanelMode }) {
  const agents = useStore((s) => s.agents);
  const width = useStore((s) => s.panelWidth);
  const { togglePanel, selectAgent, openModal } = useStore.getState();
  const members = convoMembers(chat, agents);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (mode === 'side') return;
    ref.current?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && !document.fullscreenElement && !document.querySelector('.modal-layer, .menu, .action-panel, .btw-popout')) togglePanel(chat.id, false); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [mode, chat.id, togglePanel]);
  return (
    <aside ref={ref} id="workspace" tabIndex={-1} className={`wpanel is-${mode}`} style={mode === 'side' ? { width: Math.min(width, PANEL_DEFAULT) } : undefined} aria-label="Conversation details" role={mode === 'side' ? 'complementary' : 'dialog'} aria-modal={mode === 'side' ? undefined : true}>
      <div className="wpanel__bar"><div className="wpanel__bar-end">
        <IconButton label="Conversation options" onClick={() => openModal({ kind: 'chat-options', chatId: chat.id, agentId: chat.agentId })}><Cog size={16} /></IconButton>
        <IconButton label="Close details" onClick={() => togglePanel(chat.id, false)}><X size={17} /></IconButton>
      </div></div>
      <div className="wpanel__identity">
        <GroupAvatar members={members} size={64} />
        <div className="wpanel__name">{convoTitle(chat, agents)}</div>
        <div className="wpanel__role">{chat.kind === 'team' ? 'Agent-to-agent thread' : 'Group chat'}</div>
      </div>
      <div className="wpanel__body">
        <div className="overview">
          <section className="ov-section">
            <h3 className="ov-label">In this conversation</h3>
            <div className="ov-card">
              {members.map((m) => (
                <button key={m.id} type="button" className="ov-row ov-row--link" onClick={() => selectAgent(m.id)}>
                  <Avatar shape={m.avatarShape} color={m.avatarColor} size={30} main={m.isMain} />
                  <span className="ov-row__text"><span className="ov-row__title">{m.name}</span><span className="ov-row__sub">{m.role || (m.isMain ? 'Main agent' : 'Agent')}</span></span>
                </button>
              ))}
            </div>
            <p className="ov-note">{chat.kind === 'team' ? 'When one of these agents asks the other for help, the exchange is kept here so you can read it.' : 'Mention someone with @ to choose who answers.'} Each agent takes part through its own session, with its own memory and permissions.</p>
          </section>
        </div>
      </div>
    </aside>
  );
}

// ---------- the tab strip ----------
function TabStrip({ agent, tabs, active, chats, onNewChatRef }: { agent: Agent; tabs: Tab[]; active: string; chats: Chat[]; onNewChatRef: React.MutableRefObject<(() => void) | null> }) {
  const live = useStore((s) => s.live);
  const { selectTab, closeTab, moveTab, openTab } = useStore.getState();
  const [menu, setMenu] = useState<{ items: MenuEntry[]; label: string; anchor?: AnchorRect | null; align?: 'left' | 'right' } | null>(null);
  const [naming, setNaming] = useState<{ chatId: string | null; value: string } | null>(null); // chatId null = a new chat
  const [busy, setBusy] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => { scroller.current?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(active)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [active, tabs.length]);
  // Which edges have tabs running off them, so those edges can fade.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const mark = () => { const left = el.scrollLeft > 2, right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2; el.dataset.more = left && right ? 'both' : left ? 'left' : right ? 'right' : 'none'; };
    mark();
    el.addEventListener('scroll', mark, { passive: true });
    const ro = new ResizeObserver(mark);
    ro.observe(el);
    return () => { el.removeEventListener('scroll', mark); ro.disconnect(); };
  }, [tabs.length, active, naming]);
  useEffect(() => {
    onNewChatRef.current = () => setNaming({ chatId: null, value: '' });
    return () => { onNewChatRef.current = null; };
  }, [onNewChatRef]);
  useEffect(() => { if (naming) { input.current?.focus(); input.current?.select(); scroller.current?.scrollTo({ left: naming.chatId ? scroller.current.scrollLeft : scroller.current.scrollWidth }); } }, [naming?.chatId, !!naming]); // eslint-disable-line react-hooks/exhaustive-deps

  const submitName = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!naming || busy) return;
    setBusy(true);
    try {
      if (naming.chatId) {
        if (naming.value.trim()) await api.patch(`/chats/${naming.chatId}`, { title: naming.value.trim() });
      } else {
        const chat = await api.post<Chat>(`/agents/${agent.id}/chats`, { title: naming.value.trim() || 'New chat' });
        useStore.setState((s) => ({ chats: { ...s.chats, [agent.id]: [...(s.chats[agent.id] ?? []).filter((c) => c.id !== chat.id), chat] } }));
        await useStore.getState().openChat(agent.id, chat.id);
      }
      setNaming(null);
    } catch (err) { useStore.getState().notify(errorText(err), 'error'); }
    finally { setBusy(false); }
  };

  const apps = useLoad(() => api.get<PinnedApp[]>(`/pinned-apps?agentId=${agent.id}`), [agent.id], ['apps']);
  const plusMenu = (e: MouseEvent<HTMLButtonElement>) => {
    const openIds = new Set(tabs.map((t) => t.id));
    const closed = chats.filter((c) => !openIds.has(`chat:${c.id}`));
    setMenu({
      label: 'Open a tab',
      anchor: anchorFromEvent(e),
      align: 'right',
      items: [
        { label: 'New chat', icon: <Plus size={15} />, hint: `with ${agent.name}`, onSelect: () => setNaming({ chatId: null, value: '' }) },
        ...(closed.length ? [{ heading: 'Chats not open' } as MenuEntry, ...closed.slice(0, 12).map((c): MenuEntry => ({ label: c.title, icon: <MessageCircle size={15} />, onSelect: () => void useStore.getState().openChat(agent.id, c.id) }))] : []),
        'divider',
        // A tab that is already open is brought forward instead of being opened a second time.
        ...SINGLETONS.map((s): MenuEntry => ({ label: s.label, icon: <s.icon size={15} />, hint: openIds.has(s.id) ? 'Open' : undefined, onSelect: () => openTab(agent.id, s.id) })),
        ...(apps.data?.length ? [{ heading: 'Pinned apps' } as MenuEntry, ...apps.data.slice(0, 12).map((a): MenuEntry => ({ label: a.title, icon: <AppWindow size={15} />, hint: openIds.has(`app:${a.id}`) ? 'Open' : undefined, onSelect: () => useStore.getState().showApp(agent.id, a.id, a.title) }))] : []),
      ],
    });
  };
  const tabMenu = (t: Tab, e: MouseEvent<HTMLElement>) => {
    e.preventDefault();
    const i = tabs.findIndex((x) => x.id === t.id);
    const conversation = (useStore.getState().chats[agent.id] ?? []).find(c => t.kind === 'main' ? c.kind === 'main' : c.id === t.chatId);
    const pinItems = conversation ? [pinMenuItem(conversation)] : [];
    setMenu({
      label: `${tabLabel(t, chats)} tab`,
      anchor: anchorFromEvent(e),
      items: t.kind === 'main' ? [...pinItems, { label: 'Main stays open', disabled: true, onSelect: () => {} }] : [
        ...pinItems,
        ...(t.kind === 'chat' && t.chatId ? [{ label: 'Rename', onSelect: () => setNaming({ chatId: t.chatId!, value: tabLabel(t, chats) }) } as MenuEntry] : []),
        { label: 'Move left', disabled: i <= 1, onSelect: () => moveTab(agent.id, t.id, i - 1) },
        { label: 'Move right', disabled: i >= tabs.length - 1, onSelect: () => moveTab(agent.id, t.id, i + 1) },
        'divider',
        { label: t.kind === 'chat' ? 'Close tab (the chat is kept)' : 'Close tab', onSelect: () => closeTab(agent.id, t.id) },
        { label: 'Close other tabs', disabled: tabs.length <= 2, onSelect: () => { for (const x of tabs) if (x.id !== t.id) closeTab(agent.id, x.id); } },
      ],
    });
  };

  const onKey = (e: RKeyboardEvent, t: Tab) => {
    const i = tabs.findIndex((x) => x.id === t.id);
    const go = (j: number) => { const n = tabs[(j + tabs.length) % tabs.length]; selectTab(agent.id, n.id); requestAnimationFrame(() => scroller.current?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(n.id)}"] .tab__main`)?.focus()); };
    if (e.key === 'ArrowRight') { e.preventDefault(); if (e.altKey) moveTab(agent.id, t.id, i + 1); else go(i + 1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); if (e.altKey) moveTab(agent.id, t.id, i - 1); else go(i - 1); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && t.kind !== 'main') { e.preventDefault(); closeTab(agent.id, t.id); }
    else if (e.key === 'F2' && t.kind === 'chat' && t.chatId) setNaming({ chatId: t.chatId, value: tabLabel(t, chats) });
  };

  const drop = (target: Tab) => {
    const to = tabs.findIndex((x) => x.id === target.id);
    if (dragId && dragId !== target.id && to >= 0) moveTab(agent.id, dragId, to);
    setDragId(null); setOverId(null);
  };

  return (
    <div className="tabstrip">
      <div className="tabstrip__scroll" ref={scroller} role="tablist" aria-label={`${agent.name}'s workspace tabs`} onWheel={(e) => { if (e.deltaY && !e.deltaX && scroller.current) scroller.current.scrollLeft += e.deltaY; }}>
        {tabs.map((t) => {
          const on = t.id === active;
          const c = t.kind === 'chat' ? chats.find((x) => x.id === t.chatId) : undefined;
          const working = c ? chatLive(live, c.id).length > 0 : false;
          const renaming = naming?.chatId && naming.chatId === t.chatId;
          const label = tabLabel(t, chats);
          return (
            <div
              key={t.id} data-tab={t.id} className={`tab${on ? ' is-on' : ''}${t.kind === 'main' ? ' is-fixed' : ''}${dragId === t.id ? ' is-dragging' : ''}${overId === t.id && dragId && dragId !== t.id ? ' is-over' : ''}`}
              draggable={t.kind !== 'main' && !renaming}
              onDragStart={(e: DragEvent) => { setDragId(t.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', t.id); }}
              onDragEnd={() => { setDragId(null); setOverId(null); }}
              onDragOver={dragId && t.kind !== 'main' ? (e: DragEvent) => { e.preventDefault(); if (overId !== t.id) setOverId(t.id); } : undefined}
              onDrop={dragId && t.kind !== 'main' ? (e: DragEvent) => { e.preventDefault(); drop(t); } : undefined}
              onContextMenu={(e) => tabMenu(t, e)}
              onAuxClick={(e) => { if (e.button === 1 && t.kind !== 'main') closeTab(agent.id, t.id); }}
            >
              {renaming ? (
                <form className="tab__form" onSubmit={submitName}>
                  <input ref={input} className="tab__input" value={naming.value} onChange={(e) => setNaming({ ...naming, value: e.target.value })} maxLength={80} aria-label="Chat name" onBlur={() => void submitName()} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setNaming(null); } }} />
                </form>
              ) : (
                <button type="button" role="tab" id={`tab-${t.id}`} aria-selected={on} tabIndex={on ? 0 : -1} className="tab__main" title={t.kind === 'main' ? `${agent.name}'s home. The Main chat is the conversation in the centre.` : label}
                  onClick={() => selectTab(agent.id, t.id)} onDoubleClick={() => { if (t.kind === 'chat' && t.chatId) setNaming({ chatId: t.chatId, value: label }); }} onKeyDown={(e) => onKey(e, t)}>
                  <TabIcon t={t} chats={chats} />
                  <span className="tab__label">{label}</span>
                  {working ? <span className="dot is-working" aria-label="Working" /> : c && c.unread > 0 && !on ? <span className="dot is-unread" aria-label="Unread" /> : null}
                </button>
              )}
              {t.kind !== 'main' && !renaming && <button type="button" className="tab__close" aria-label={`Close ${label}`} title={t.kind === 'chat' ? 'Close tab (the chat is kept)' : 'Close tab'} onClick={() => closeTab(agent.id, t.id)}><X size={13} /></button>}
            </div>
          );
        })}
        {naming && !naming.chatId && (
          <div className="tab is-on is-new">
            <form className="tab__form" onSubmit={submitName}>
              <MessageCircle size={14} className="tab__icon" />
              <input ref={input} className="tab__input" value={naming.value} onChange={(e) => setNaming({ ...naming, value: e.target.value })} placeholder="Name this chat" maxLength={80} aria-label="Name this chat" disabled={busy} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setNaming(null); } }} />
              <button type="submit" className="tab__go" disabled={busy}>Create</button>
            </form>
            <button type="button" className="tab__close" aria-label="Cancel" onClick={() => setNaming(null)}><X size={13} /></button>
          </div>
        )}
      </div>
      <button type="button" className="tabstrip__add" aria-label="Open a tab" title="New chat, computer, terminal, documents or tasks" aria-haspopup="dialog" onClick={plusMenu}><Plus size={16} /></button>
      {menu && <ActionPanel label={menu.label} items={menu.items} anchor={menu.anchor} align={menu.align} onClose={() => setMenu(null)} />}
    </div>
  );
}
