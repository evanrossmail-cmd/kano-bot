// The centre of the app (the Grokbot clone's ChatView, adapted): one conversation
// with its composer at the bottom, and a floating pill at the top showing who you
// are talking to. The pill opens and closes that agent's workspace panel.
//
// For an agent the centre is always its permanent Main chat; its other chats open
// as tabs in the workspace panel, so the two can be used side by side. A team or
// group conversation picked in the sidebar is shown here instead.
import { useState, type MouseEvent as RMouseEvent } from 'react';
import { Activity as TraceIcon, Archive, ChevronLeft, MoreHorizontal, PanelRight, Pin, PinOff, Plus, SlidersHorizontal, Trash2, X } from 'lucide-react';
import type { Agent, Chat, LiveState } from '@shared/types';
import { GroupAvatar } from '../avatar/Avatar';
import { api, errorText } from '../lib/api';
import { pinMenuItem } from '../lib/chatPins';
import { agentVars } from '../lib/colors';
import { elapsed } from '../lib/format';
import { useNow } from '../lib/hooks';
import { AgentAvatar, useAgentMood } from '../avatar/AgentAvatar';
import { agentLive, chatById, chatLive, mainChatOf, useSelectedAgent, useStore, workspaceOf } from '../store';
import { useVoice } from '../voice/call';
import { ChatPane } from './ChatPane';
import { ActionPanel, anchorFromEvent, type AnchorRect, type MenuEntry } from './Menu';
import { convoMembers, convoTitle } from './Sidebar';
import { Button, Empty, IconButton } from './ui';

export const chatLabel = (c: Chat) => (c.kind === 'main' ? 'Main' : c.title);

export function chatDropdownItems(chat: Chat, agentId: string): MenuEntry[] {
  const { openModal } = useStore.getState();
  const pinned = chat.pinPosition != null;
  const archive = () => {
    api.patch(`/chats/${chat.id}`, { archived: true }).then(() => {
      const st = useStore.getState();
      st.closeTab(agentId, `chat:${chat.id}`);
      if (st.convoId === chat.id) st.selectAgent(agentId);
    }).catch((e) => useStore.getState().notify(errorText(e), 'error'));
  };
  return [
    { ...pinMenuItem(chat), icon: pinned ? <PinOff size={15} /> : <Pin size={15} /> },
    { label: 'Conversation settings', icon: <SlidersHorizontal size={15} />, onSelect: () => openModal({ kind: 'chat-options', chatId: chat.id, agentId }) },
    { label: 'Show runtime trace', icon: <TraceIcon size={15} />, onSelect: () => openModal({ kind: 'trace', chatId: chat.id, agentId }) },
    ...(chat.kind !== 'main' ? [
      'divider' as const,
      { label: 'Archive conversation', icon: <Archive size={15} />, onSelect: archive },
      { label: 'Delete conversation…', icon: <Trash2 size={15} />, danger: true, onSelect: () => openModal({ kind: 'chat-options', chatId: chat.id, agentId }) },
    ] : []),
  ];
}

export function Conversation({ onBack }: { onBack?: () => void }) {
  const selected = useSelectedAgent();
  const agents = useStore((s) => s.agents);
  const convo = useStore((s) => chatById(s, s.convoId));
  const main = useStore((s) => (selected ? mainChatOf(s, selected.id) : null));
  const openModal = useStore((s) => s.openModal);
  const chat = convo ?? main;
  // A shared conversation belongs to the agent that started it; replies are attributed per member inside.
  const agent = convo ? agents.find((a) => a.id === convo.agentId) ?? selected : selected;
  const panelKey = convo ? convo.id : agent?.id ?? '';
  const open = useStore((s) => workspaceOf(s, panelKey).open);
  const toggle = useStore((s) => s.togglePanel);
  const [menuAnchor, setMenuAnchor] = useState<AnchorRect | null>(null);

  if (!agent) {
    return (
      <main className="convo-pane convo-pane--empty">
        <Empty title="No agent yet" action={<Button variant="primary" icon={<Plus size={16} />} onClick={() => openModal({ kind: 'new-agent' })}>Add an agent</Button>}>
          Agents are persistent helpers with their own name, role, model and memory.
        </Empty>
      </main>
    );
  }

  const members = convo ? convoMembers(convo, agents) : [];
  const name = convo ? convoTitle(convo, agents) : agent.name;
  const openOptions = (e: RMouseEvent<HTMLButtonElement>) => setMenuAnchor(anchorFromEvent(e));

  return (
    <main className="convo-pane" style={agentVars(agent.avatarColor)}>
      <header className="chat-topbar pillbar">
        <div className="chat-topbar__left">
          {onBack && <IconButton label="Back to agents" onClick={onBack}><ChevronLeft size={18} /></IconButton>}
          <button
            type="button"
            className={`chat-topbar__id${open ? ' is-open' : ''}`}
            onClick={() => toggle(panelKey)}
            aria-expanded={open}
            aria-controls="workspace"
            title={open ? `Close ${convo ? 'details' : `${agent.name}'s workspace`}` : `Open ${convo ? 'details' : `${agent.name}'s workspace`}`}
          >
            {convo ? <GroupAvatar members={members} size={24} /> : <PillAvatar agent={agent} />}
            <span className="pill__name chat-topbar__name">{name}</span>
          </button>
          {chat && <Activity agent={agent} chat={chat} shared={!!convo} />}
        </div>
        <div className="chat-topbar__right">
          <button
            type="button"
            className={`chat-topbar__ws${open ? ' is-open' : ''}`}
            onClick={() => toggle(panelKey)}
            aria-expanded={open}
            aria-controls="workspace"
            title={open ? `Close ${convo ? 'details' : 'workspace'}` : `Open ${convo ? 'details' : 'workspace'}`}
          >
            <PanelRight size={14} />
            <span>{convo ? 'Details' : 'Workspace'}</span>
          </button>
          {chat && <IconButton label="Conversation options" onClick={openOptions}><MoreHorizontal size={17} /></IconButton>}
        </div>
      </header>
      {chat
        ? <ChatPane key={chat.id} agent={agent} chat={chat} />
        : <div className="chat"><Empty title="This agent has no chat yet">Reload the page to create its Main chat.</Empty></div>}
      {chat && menuAnchor && (
        <ActionPanel
          label="Conversation options"
          anchor={menuAnchor}
          align="right"
          items={chatDropdownItems(chat, agent.id)}
          onClose={() => setMenuAnchor(null)}
        />
      )}
    </main>
  );
}

function PillAvatar({ agent }: { agent: Agent }) {
  return <AgentAvatar key={agent.id} agent={agent} size={24} location="header" />;
}

/**
 * What is happening right now, shown inline in the top bar. It is built only
 * from the live run state the server reports (tool and run events from Hermes).
 */
function Activity({ agent, chat, shared }: { agent: Agent; chat: Chat; shared: boolean }) {
  const l = useStore((s): LiveState | null => {
    const here = chatLive(s.live, chat.id);
    return shared ? here[0] ?? null : here.find((x) => x.agentId === agent.id) ?? agentLive(s.live, agent.id);
  });
  const agents = useStore((s) => s.agents);
  const paused = useStore((s) => s.pause.paused);
  const chats = useStore((s) => s.chats[agent.id]) ?? [];
  const openChat = useStore((s) => s.openChat);
  const openModal = useStore((s) => s.openModal);
  const mood = useAgentMood(agent);
  const reaction = useStore((s) => s.reactions[agent.id]);
  const speaking = useVoice((v) => v.speaking && v.agentId === agent.id);
  const elsewhere = l && l.chatId !== chat.id ? chats.find((c) => c.id === l.chatId) : null;
  const who = shared && l ? agents.find((a) => a.id === l.agentId)?.name : null;
  const now = useNow(!!l?.startedAt && l.state === 'running');
  const [stopping, setStopping] = useState(false);

  let text: string | null = null;
  let tone = 'working';
  if (mood === 'offline') { text = agent.status === 'needs_model' ? 'Choose a model to get started' : 'Agent unavailable'; tone = 'quiet'; }
  else if (mood === 'listening') text = 'Listening';
  else if (speaking) text = 'Speaking';
  else if (l?.state === 'running') text = l.activity?.text ?? 'Thinking';
  else if (l?.state === 'waiting') { text = l.activity?.text ?? 'Waiting for your answer'; tone = 'waiting'; }
  else if (l?.state === 'queued') { text = paused ? 'Paused before starting' : 'Queued, starting soon'; tone = 'quiet'; }
  else if (l?.state === 'paused') { text = 'Paused'; tone = 'quiet'; }
  else if (!shared && agent.status === 'needs_model') { text = 'Choose a model to get started'; tone = 'waiting'; }
  else if (!shared && agent.status === 'error') { text = agent.statusDetail ?? 'Needs attention'; tone = 'waiting'; }
  else if (!shared && agent.status === 'provisioning') { text = 'Getting ready'; tone = 'quiet'; }
  if (!text && mood === 'error') { text = 'The last run needs attention'; tone = 'waiting'; }
  if (!text) return null;

  const stop = async () => {
    if (!l) return;
    setStopping(true);
    try { await api.post(`/chats/${l.chatId}/stop`); } catch (e) { useStore.getState().notify(errorText(e), 'error'); }
    finally { setStopping(false); }
  };
  const act = elsewhere ? () => void openChat(agent.id, elsewhere.id) : agent.status === 'needs_model' && !l ? () => openModal({ kind: 'agent-settings', agentId: agent.id, tab: 'model' }) : mood === 'error' ? () => { if (reaction?.chatId) void openChat(agent.id, reaction.chatId); else openModal({ kind: 'agent-settings', agentId: agent.id }); } : undefined;

  return (
    <div className={`topbar-status bubble-now is-${tone}`} role="status" aria-live="polite">
      <span className="topbar-status__dot" aria-hidden="true" />
      <button type="button" className="bubble-now__text" onClick={act} disabled={!act} title={elsewhere ? `Open ${chatLabel(elsewhere)}` : undefined}>
        {who && <span className="bubble-now__who">{who}: </span>}
        <span className={tone === 'working' ? 'shimmer' : ''}>{text}{mood === 'error' ? ' · View error' : ''}</span>
        {elsewhere && <span className="bubble-now__where"> in {chatLabel(elsewhere)}</span>}
        {l?.state === 'running' && l.startedAt && <span className="bubble-now__time"> · {elapsed(now - l.startedAt)}</span>}
        {l && l.queued > 0 && <span className="bubble-now__time"> · {l.queued} queued</span>}
      </button>
      {l && (l.state === 'running' || l.state === 'queued' || l.state === 'waiting') && (
        <button type="button" className="bubble-now__stop" onClick={stop} disabled={stopping} aria-label="Stop" title="Stop"><X size={13} /></button>
      )}
    </div>
  );
}
