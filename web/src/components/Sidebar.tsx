import { changePin, pinMenuItem } from '../lib/chatPins';
// The left sidebar (layout from the Grokbot clone's Sidebar, rebuilt for Kanto Bot):
// agents as avatar tiles, pinned ones first; shared conversations below; the four
// sections in a compact block at the bottom; you and the global controls last.
import { useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent } from 'react';
import { MessageCircle, MessagesSquare, ArrowLeft, ArrowRight, Blocks, Brain, Newspaper, Target, History, FlaskConical, MoreHorizontal, PanelRight, Pause, Pin, PinOff, Play, Plus, Search, Settings as Cog, Star } from 'lucide-react';
import type { Agent, Chat } from '@shared/types';
import { GroupAvatar } from '../avatar/Avatar';
import { api, errorText } from '../lib/api';
import { agentVars } from '../lib/colors';
import { useNow } from '../lib/hooks';
import { activityLine } from '../lib/mood';
import { agentLive, chatLive, sharedChats, workspaceOf, useStore, type View } from '../store';
import { AgentAvatar } from '../avatar/AgentAvatar';
import { deriveGlobalKantoState, KantoMark } from './KantoMark';
import { ActionPanel, anchorFromEvent, type AnchorRect, type MenuEntry } from './Menu';
import { IconButton } from './ui';

const NAV: { view: View; label: string; icon: typeof Newspaper }[] = [
  { view: 'feed', label: 'Feed', icon: Newspaper },
  { view: 'routines', label: 'Automations', icon: History },
  { view: 'goals', label: 'Goals', icon: Target },
  { view: 'experiments', label: 'Experiments', icon: FlaskConical },
  { view: 'brain', label: 'Brain', icon: Brain },
];

export const convoTitle = (c: Chat, agents: Agent[]) => {
  if (c.kind !== 'team') return c.title;
  const a = agents.find((x) => x.id === c.agentId), b = agents.find((x) => x.id === c.peerAgentId);
  return a && b ? `${a.name} and ${b.name}` : c.title;
};
export const convoMembers = (c: Chat, agents: Agent[]) => [c.agentId, ...(c.kind === 'team' && c.peerAgentId ? [c.peerAgentId] : c.memberIds)].filter((id, i, all) => all.indexOf(id) === i).map((id) => agents.find((a) => a.id === id)).filter((a): a is Agent => !!a);

export function Sidebar({ narrow }: { narrow: boolean }) {
  const agents = useStore((s) => s.agents);
  const chats = useStore((s) => s.chats);
  const live = useStore((s) => s.live);
  const selected = useStore((s) => s.selectedAgentId);
  const convoId = useStore((s) => s.convoId);
  const view = useStore((s) => s.view);
  const pause = useStore((s) => s.pause);
  const approvals = useStore((s) => s.approvals);
  const reactions = useStore((s) => s.reactions);
  const connected = useStore((s) => s.connected);
  const unreadNotes = useStore((s) => s.notifications);
  const ownerName = useStore((s) => s.ownerName);
  const selectAgent = useStore((s) => s.selectAgent);
  const openChat = useStore(s => s.openChat);
  const workspace = useStore(s => workspaceOf(s, selected ?? ''));
  const [chatMenu, setChatMenu] = useState<{ chat: Chat; anchor: AnchorRect } | null>(null);
  const setView = useStore((s) => s.setView);
  const openModal = useStore((s) => s.openModal);
  const [, bumpDone] = useState(0);
  useEffect(() => {
    const latestSuccess = Object.values(reactions)
      .filter((r): r is NonNullable<typeof r> => r?.mood === 'success')
      .reduce((max, r) => Math.max(max, r.at), 0);
    if (!latestSuccess) return;
    const wait = latestSuccess + 2200 - Date.now();
    if (wait <= 0) return;
    const timer = setTimeout(() => bumpDone((n) => n + 1), wait + 20);
    return () => clearTimeout(timer);
  }, [reactions]);
  const globalStatus = deriveGlobalKantoState({
    agents,
    live,
    approvals,
    reactions,
    connected,
    paused: pause.paused,
  });
  const handleMarkClick = () => {
    if (globalStatus.needsApproval && globalStatus.agentId) {
      openModal({ kind: 'attention', agentId: globalStatus.agentId });
      return;
    }
    if (globalStatus.agentId && globalStatus.chatId) {
      void openChat(globalStatus.agentId, globalStatus.chatId);
      return;
    }
    if (globalStatus.agentId) {
      selectAgent(globalStatus.agentId);
      return;
    }
    if (view === 'feed') {
      const main = agents.find((a) => a.isMain) ?? agents[0];
      if (main) selectAgent(main.id);
    } else {
      setView('feed');
    }
  };
  useNow(true, 60_000); // keeps "resting" honest
  const [menu, setMenu] = useState<{ agent: Agent; anchor: AnchorRect } | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const wasDragged = useRef(false);

  // The main agent is always pinned and always first. Pinned agents keep the order you gave them; the rest follow recent activity.
  const pinned = useMemo(() => agents.filter((a) => a.isMain || a.pinned).sort((a, b) => Number(b.isMain) - Number(a.isMain) || a.sort - b.sort || a.createdAt - b.createdAt), [agents]);
  const others = useMemo(() => agents.filter((a) => !a.isMain && !a.pinned).sort((a, b) => b.lastActivityAt - a.lastActivityAt), [agents]);
  const pins = useMemo(() => Array.from(new Map(Object.values(chats).flat()
    .filter(c => !c.archived && c.pinPosition != null && agents.some(a => a.id === c.agentId))
    .map(c => [c.id, c])).values()).sort((a,b) => a.pinPosition! - b.pinPosition!), [chats, agents]);
  // Side chats live in each agent's right panel. The sidebar lists them only when you ask it to (pinned ones always show).
  const [showSideChats, setShowSideChats] = useState(() => localStorage.getItem('kano.sidebar.sideChats') === '1');
  const toggleSideChats = () => setShowSideChats((on) => { localStorage.setItem('kano.sidebar.sideChats', on ? '0' : '1'); return !on; });
  const sideChats = useMemo(() => Object.values(chats).flat().filter(c => c.kind === 'chat' && !c.archived && c.pinPosition == null), [chats]);
  const convos = useMemo(() => [...sharedChats(chats).filter(c => c.kind === 'group' && c.pinPosition == null), ...(showSideChats ? sideChats : [])].sort((a,b) => b.lastActivityAt - a.lastActivityAt), [chats, sideChats, showSideChats]);
  const showChatMenu = (c:Chat, e:MouseEvent<HTMLElement>) => {
    e.preventDefault(); e.stopPropagation();
    setChatMenu({ chat: c, anchor: anchorFromEvent(e) });
  };

  const initials = ownerName.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase() || 'Me';
  const [sidebarWidth,setSidebarWidth] = useState(() => Math.max(190,Math.min(400,Number(localStorage.getItem('kano.sidebarWidth')) || 296)));
  const dragStart = useRef(0);
  const sidebarRef = useRef<HTMLElement>(null);
  function resizeSidebar(value:number,save:boolean) {
    const next = Math.max(190,Math.min(400,Math.round(value)));
    if (sidebarRef.current) {
      sidebarRef.current.style.width = next + "px";
      sidebarRef.current.classList.toggle("is-slim",next < 230);
    }
    if (save) setSidebarWidth(next);
    if (save) localStorage.setItem('kano.sidebarWidth',String(next));
  }
  const onAgentView = view === 'agent';

  const saveOrder = (list: Agent[]) => void useStore.getState().reorderAgents([...list, ...others].map((a) => a.id));
  const shift = (a: Agent, by: number) => {
    const i = pinned.findIndex((x) => x.id === a.id), j = i + by;
    if (i < 1 || j < 1 || j >= pinned.length) return; // the main agent keeps the first place
    const next = [...pinned];
    [next[i], next[j]] = [next[j], next[i]];
    saveOrder(next);
  };
  const drop = (targetId: string) => {
    const from = pinned.findIndex((x) => x.id === dragId), to = pinned.findIndex((x) => x.id === targetId);
    setDragId(null); setOverId(null);
    if (from < 1 || to < 0 || from === to) return;
    const next = [...pinned];
    const [moved] = next.splice(from, 1);
    next.splice(Math.max(1, to), 0, moved);
    saveOrder(next);
  };

  const menuFor = (a: Agent): MenuEntry[] => {
    const i = pinned.findIndex((x) => x.id === a.id);
    const isPinned = i >= 0;
    return [
      a.isMain ? { label: 'Main agent, always pinned', icon: <Pin size={15} />, disabled: true, onSelect: () => {} }
        : isPinned ? { label: 'Unpin', icon: <PinOff size={15} />, onSelect: () => void useStore.getState().pinAgent(a.id, false) }
        : { label: 'Pin to the top', icon: <Pin size={15} />, onSelect: () => { void useStore.getState().pinAgent(a.id, true).then(() => useStore.getState().reorderAgents([...pinned, a, ...others.filter((o) => o.id !== a.id)].map((x) => x.id))); } },
      ...(isPinned && !a.isMain ? [
        { label: 'Move earlier', icon: <ArrowLeft size={15} />, disabled: i <= 1, onSelect: () => shift(a, -1) },
        { label: 'Move later', icon: <ArrowRight size={15} />, disabled: i >= pinned.length - 1, onSelect: () => shift(a, 1) },
      ] : []),
      'divider',
      { label: 'Open workspace', icon: <PanelRight size={15} />, onSelect: () => { selectAgent(a.id); useStore.getState().togglePanel(a.id, true); } },
      { label: 'Settings', icon: <Cog size={15} />, onSelect: () => openModal({ kind: 'agent-settings', agentId: a.id }) },
      ...(!a.isMain ? [{ label: 'Make main agent', icon: <Star size={15} />, onSelect: () => { api.post(`/agents/${a.id}/main`).catch((e) => useStore.getState().notify(errorText(e), 'error')); } }] : []),
    ];
  };
  const openMenu = (a: Agent, e: MouseEvent<HTMLElement>) => {
    e.preventDefault(); e.stopPropagation();
    setMenu({ agent: a, anchor: anchorFromEvent(e) });
  };

  const tile = (a: Agent, draggable: boolean) => {
    const active = onAgentView && !convoId && selected === a.id;
    const doing = activityLine(a, live);
    const l = agentLive(live, a.id);
    const state = a.status === 'needs_model' ? 'Needs a model' : a.status === 'error' ? 'Needs attention' : doing;
    const needsAttention = approvals.some(p => p.agentId === a.id) || unreadNotes.some(n => !n.read && (n.agentId === a.id || (!n.agentId && a.isMain)));
    const drag = draggable && !a.isMain;
    return (
      <div
        key={a.id} role="listitem" className={`atile${active ? ' is-selected' : ''}${dragId === a.id ? ' is-dragging' : ''}${overId === a.id && dragId && dragId !== a.id ? ' is-over' : ''}`}
        style={agentVars(a.avatarColor)}
        draggable={drag}
        onDragStart={drag ? (e: DragEvent) => { wasDragged.current = true; setDragId(a.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', a.id); } : undefined}
        onDragEnd={() => { setDragId(null); setOverId(null); setTimeout(() => { wasDragged.current = false; }, 0); }}
        onDragOver={draggable && dragId ? (e: DragEvent) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (overId !== a.id) setOverId(a.id); } : undefined}
        onDrop={draggable && dragId ? (e: DragEvent) => { e.preventDefault(); drop(a.id); } : undefined}
        onContextMenu={(e) => openMenu(a, e)}
      >
        <button type="button" className="atile__main" onClick={() => { if (!wasDragged.current) selectAgent(a.id); }} aria-current={active ? 'true' : undefined} title={state ? `${a.name}: ${state}` : a.role ? `${a.name}, ${a.role}` : a.name}>
          <span className="atile__avatar">
            <AgentAvatar agent={a} size={draggable ? 56 : 34} main={a.isMain} animate />
            {a.unread > 0 && !active && !needsAttention ? <span className="atile__dot is-unread" aria-label="Unread messages" />
              : l?.state === 'running' ? <span className="atile__dot is-working" aria-label="Working" /> : null}
          </span>
          <span className="atile__name">{a.name}</span>
        </button>
        {needsAttention && <button type="button" className="atile__notice" title={`Notices for ${a.name}`} aria-label={`Notices for ${a.name}`} onClick={() => openModal({kind:'attention', agentId:a.id})} />}
        <button type="button" className="atile__more" aria-label={`Options for ${a.name}`} aria-haspopup="dialog" onClick={(e) => openMenu(a, e)}><MoreHorizontal size={15} /></button>
      </div>
    );
  };

  function conversationTile(c: Chat) {
    const isPinned = c.pinPosition != null;
    const active = onAgentView && (convoId === c.id || (!convoId && selected === c.agentId &&
      (c.kind === 'main' ? !workspace.open || workspace.active === 'main' : workspace.open && workspace.active === 'chat:' + c.id)));
    const title = convoTitle(c, agents);
    const preview = chatLive(live, c.id).length ? 'Working…' : c.lastPreview;
    const owner = agents.find((a) => a.id === c.agentId);
    return (
      <div key={`chat:${c.id}`} role="listitem" className={`atile atile--chat${active ? ' is-selected' : ''}`}
        style={owner ? agentVars(owner.avatarColor) : undefined}
        onContextMenu={e => showChatMenu(c, e)} draggable={isPinned}
        onDragStart={e => e.dataTransfer.setData('application/kano-chat-pin', c.id)}
        onDragOver={e => { if (isPinned && e.dataTransfer.types.includes('application/kano-chat-pin')) e.preventDefault(); }}
        onDrop={e => {
          const source = pins.find(p => p.id === e.dataTransfer.getData('application/kano-chat-pin'));
          if (isPinned && source) { e.preventDefault(); void changePin(source, 'move', c.id); }
        }}>
        <button type="button" className="atile__main" aria-current={active ? 'true' : undefined}
          title={preview ? `${title} · ${preview}` : title}
          onClick={() => { void openChat(c.agentId, c.id); if (c.kind === 'main') useStore.getState().togglePanel(c.agentId, false); }}>
          <span className="atile__avatar">
            <GroupAvatar members={convoMembers(c, agents)} size={isPinned ? 56 : 34} />
            <span className="atile__chat-mark" aria-label={isPinned ? 'Pinned conversation' : 'Conversation'}>{isPinned ? <Pin size={12} /> : <MessageCircle size={12} />}</span>
            {c.unread > 0 && !active && <span className="atile__count" aria-label={`${c.unread} unread`}>{c.unread > 9 ? '9+' : c.unread}</span>}
          </span>
          <span className="atile__name">{title}{!isPinned && preview && <small>{preview}</small>}</span>
        </button>
        <button type="button" className="atile__more" aria-label={`Options for ${title}`} aria-haspopup="dialog" onClick={e => showChatMenu(c, e)}><MoreHorizontal size={15} /></button>
      </div>
    );
  }

  return (
    <aside ref={sidebarRef} className={`sidebar${!narrow && sidebarWidth < 230 ? " is-slim" : ""}`} style={narrow ? undefined : {width:sidebarWidth}} aria-label="Agents and conversations">
      <div className="sidebar__top">
        <div className="sidebar__actions">
          <button
            type="button"
            className="sidebar__mark"
            data-state={globalStatus.state}
            onClick={handleMarkClick}
            title={globalStatus.label}
            aria-label={globalStatus.label}
          >
            <KantoMark state={globalStatus.state} size={52} />
          </button>
          <button type="button" className="sidebar__search" onClick={() => openModal({ kind: 'search' })} aria-label="Search conversations" title="Search conversations (⌘K)"><Search size={17} /></button>
          <IconButton label="New agent" onClick={() => openModal({ kind: 'new-agent' })}><Plus size={18} /></IconButton>
        </div>
      </div>

      <div className="sidebar__scroll">
        {(pinned.length > 0 || pins.length > 0) && <div className="sidebar__label"><span>Pinned</span></div>}
        <div className="atiles" role="list" aria-label="Pinned agents and conversations">
          {pinned.map(a => tile(a, true))}
          {pins.map(conversationTile)}
        </div>
        <div className="sidebar__label">
          <span>Agents and conversations</span>
          {sideChats.length > 0 && <button type="button" className={`sidebar__label-btn${showSideChats ? ' is-on' : ''}`} aria-pressed={showSideChats} aria-label={showSideChats ? 'Hide side chats' : 'Show side chats'} title={showSideChats ? 'Hide side chats' : 'Show side chats'} onClick={toggleSideChats}><MessagesSquare size={14} /></button>}
          <button type="button" className="sidebar__label-btn" aria-label="New group chat" title="New group chat" onClick={() => { const a = agents.find(x => x.id === selected) ?? agents.find(x => x.isMain) ?? agents[0]; if (a) openModal({ kind: 'new-group', agentId: a.id }); }}><Plus size={14} /></button>
        </div>
        <div className="atiles atiles--rows" role="list" aria-label="Other agents and conversations">
          {others.map(a => tile(a, false))}
          {convos.map(conversationTile)}
        </div>
        {agents.length === 0 && <button type="button" className="sidebar__hint" onClick={() => openModal({ kind: 'new-agent' })}>No agents yet. Add your first one.</button>}

      </div>

      <nav className="sidebar__nav" aria-label="Sections">
        {NAV.map((n) => <button key={n.view} type="button" className={`navlink${view === n.view ? ' is-selected' : ''}`} onClick={() => setView(n.view)} aria-current={view === n.view ? 'page' : undefined} aria-label={n.label} aria-describedby={`nav-tip-${n.view}`}><n.icon size={19} aria-hidden /><span id={`nav-tip-${n.view}`} role="tooltip" className="navlink__tip">{n.label}</span></button>)}
      </nav>

      <div className="sidebar__foot">
        <button type="button" className={`account${view === 'settings' ? ' is-selected' : ''}`} onClick={() => setView('settings')} title="Settings">
          <span className="account__initials">{initials}</span>
          <span className="account__name">{ownerName || 'Settings'}</span>
          <Cog size={15} className="account__cog" />
        </button>
        <IconButton label="Connected apps" onClick={() => setView('settings', 'apps')}><Blocks size={16} /></IconButton>
        <IconButton
          label={pause.paused ? 'Resume all agents' : 'Pause all agents'}
          className={pause.paused ? 'is-paused' : ''}
          onClick={() => api.post('/pause', { paused: !pause.paused, reason: pause.paused ? undefined : 'Paused by you' }).catch((e) => useStore.getState().notify(errorText(e), 'error'))}
        >
          {pause.paused ? <Play size={16} /> : <Pause size={16} />}
        </IconButton>
      </div>
      {chatMenu && <ActionPanel label="Conversation menu" anchor={chatMenu.anchor} onClose={()=>setChatMenu(null)} items={[
        pinMenuItem(chatMenu.chat), ...(chatMenu.chat.pinPosition == null ? [] : [
          {label:'Move up', disabled:pins[0]?.id===chatMenu.chat.id, onSelect:()=>void changePin(chatMenu.chat,'up')},
          {label:'Move down', disabled:pins.at(-1)?.id===chatMenu.chat.id, onSelect:()=>void changePin(chatMenu.chat,'down')},
        ])]} />}
      {narrow && <div className="sidebar__safe" />}
      {menu && <ActionPanel label={`${menu.agent.name} options`} anchor={menu.anchor} items={menuFor(menu.agent)} onClose={() => setMenu(null)} />}
      {!narrow && <div className="sidebar-resizer" role="separator" aria-orientation="vertical" aria-label="Sidebar width" tabIndex={0} aria-valuemin={190} aria-valuemax={400} aria-valuenow={sidebarWidth}
        onPointerDown={e=>{dragStart.current = sidebarWidth - e.clientX; e.currentTarget.setPointerCapture(e.pointerId); document.body.classList.add('is-resizing');}}
        onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId)) resizeSidebar(dragStart.current + e.clientX,false);}}
        onPointerUp={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId)){document.body.classList.remove('is-resizing'); resizeSidebar(dragStart.current + e.clientX,true);}}}
        onPointerCancel={()=>{document.body.classList.remove('is-resizing'); resizeSidebar(sidebarWidth,true);}}
        onLostPointerCapture={()=>{document.body.classList.remove('is-resizing');}}
        onDoubleClick={()=>resizeSidebar(296,true)}
        onKeyDown={e=>{if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();resizeSidebar(sidebarWidth + (e.key === 'ArrowRight' ? 24 : -24),true);}}} />}
    </aside>
  );
}
