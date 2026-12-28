// The Main tab: the agent's home. The Main chat itself is the conversation in the
// centre, so this tab does not repeat it; it shows what surrounds it, in the
// same sectioned layout as the Grokbot clone's details panel: what the agent is
// doing, its other chats, what is scheduled, its computer and its voice.
import { useState } from 'react';
import { AppWindow, BookUser, CalendarClock, Clock, ChevronRight, FlaskConical, MessageCircle, Monitor, Plus } from 'lucide-react';
import type { Agent, Chat, PinnedApp, Routine } from '@shared/types';
import { api, errorText } from '../../lib/api';
import { ago, until } from '../../lib/format';
import { useLoad } from '../../lib/hooks';
import { activityLine } from '../../lib/mood';
import { chatLive, mainChatOf, useStore } from '../../store';
import { chatDropdownItems } from '../Conversation';
import { ActionPanel, anchorFromEvent, type AnchorRect } from '../Menu';
import { ServiceMark } from '../ServiceMark';
import { Spinner, Toggle } from '../ui';
import { computerStatusText } from '../../lib/computer';
import { voiceLabel } from '../../voice/api';

interface RoutineList { routines: Routine[]; errors: { agentId: string; error: string }[] }
const KIND_ICON: Partial<Record<Chat['kind'], typeof MessageCircle>> = { routine: CalendarClock, experiment: FlaskConical };

export function OverviewPanel({ agent, chats, onNewChat }: { agent: Agent; chats: Chat[]; onNewChat?: () => void }) {
  const [showAllRoutines,setShowAllRoutines] = useState(false);
  const [chatMenu, setChatMenu] = useState<{ chat: Chat; anchor: AnchorRect } | null>(null);
  const live = useStore((s) => s.live);
  const main = useStore((s) => mainChatOf(s, agent.id));
  const computer = useStore((s) => s.computer);
  const { openTab, openModal, openChat, setView } = useStore.getState();
  const routines = useLoad(() => api.get<RoutineList>(`/routines?agentId=${agent.id}`), [agent.id], ['routines']);
  const apps = useLoad(() => api.get<PinnedApp[]>(`/pinned-apps?agentId=${agent.id}`), [agent.id], ['apps']);
  const doing = activityLine(agent, live);
  const screen = computer?.screens.find((s) => s.agentId === agent.id);

  const toggleRoutine = (r: Routine, enabled: boolean) => {
    routines.setData({ routines: (routines.data?.routines ?? []).map((x) => (x.id === r.id ? { ...x, enabled } : x)), errors: routines.data?.errors ?? [] });
    api.patch(`/routines/${r.id}?agentId=${r.agentId}`, { enabled }).catch((e) => { useStore.getState().notify(errorText(e), 'error'); routines.reload(); });
  };
  const sorted = [...chats].sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  const model = agent.status === 'needs_model' ? null : agent.autoModel ? 'Auto' : [agent.provider, agent.model].filter(Boolean).join(' · ');

  return (
    <div className="overview">
      <section className="ov-section">
        <div className="ov-label-row">
          <h3 className="ov-label">Routines</h3>
          <button type="button" className="ov-action" onClick={() => setView('routines')}>Manage</button>
        </div>
        <div className="ov-card">
          {routines.data === undefined ? (routines.loading ? <div className="ov-empty"><Spinner size={13} /> Reading the schedule…</div> : <div className="ov-empty">The schedule could not be read. {routines.error}</div>)
            : routines.data.routines.length === 0 ? <div className="ov-empty">Nothing scheduled. Ask in chat, for example “send me a summary every weekday at 8am”.</div>
            : routines.data.routines.slice(0,showAllRoutines ? undefined : 5).map((r) => (
              <div key={r.id} className="ov-row" title={r.prompt}>
                <Clock size={15} className="ov-row__icon" />
                <span className="ov-row__text"><span className="ov-row__title">{r.name}</span><span className="ov-row__sub">{r.enabled ? `${r.scheduleDisplay || r.schedule}${r.nextRunAt ? ` · next ${until(r.nextRunAt)}` : ''}` : 'Paused'}</span></span>
                <Toggle checked={r.enabled} onChange={(v) => toggleRoutine(r, v)} label={`${r.name} ${r.enabled ? 'on' : 'off'}`} />
              </div>
            ))}
          {(routines.data?.routines.length ?? 0) > 5 && <button type="button" className="ov-more" aria-expanded={showAllRoutines} onClick={() => setShowAllRoutines(!showAllRoutines)}>{showAllRoutines ? 'Show less' : 'Show more'}</button>}
        </div>
      </section>

      <section className="ov-section">
        <h3 className="ov-label">Context</h3>
        <div className="ov-card">
          <button type="button" className="ov-row ov-row--link" onClick={() => openTab(agent.id, 'context')}>
            <BookUser size={15} className="ov-row__icon" />
            <span className="ov-row__text"><span className="ov-row__title">Instructions &amp; memory</span><span className="ov-row__sub">What {agent.name} is given in every chat, and its skills</span></span>
            <ChevronRight size={14} className="ov-row__chev" />
          </button>
        </div>
      </section>

      {(apps.data?.length ?? 0) > 0 && (
        <section className="ov-section">
          <h3 className="ov-label">Apps</h3>
          <div className="ov-card">
            {apps.data!.map((a) => (
              <button key={a.id} type="button" className="ov-row ov-row--link" onClick={() => useStore.getState().showApp(agent.id, a.id, a.title)}>
                <AppWindow size={15} className="ov-row__icon" />
                <span className="ov-row__text"><span className="ov-row__title">{a.title}</span><span className="ov-row__sub">Version {a.version} · updated {ago(a.updatedAt)}{a.allowAsk ? ` · can message ${agent.name}` : ''}</span></span>
                <ChevronRight size={14} className="ov-row__chev" />
              </button>
            ))}
          </div>
        </section>
      )}

      <section className="ov-section">
        <h3 className="ov-label">Computer</h3>
        <div className="ov-card">
          <button type="button" className="ov-row ov-row--link" onClick={() => openTab(agent.id, 'computer')}>
            <Monitor size={15} className="ov-row__icon" />
            <span className="ov-row__text">
              <span className="ov-row__title">{['remote','host'].includes(agent.execTarget) ? `${agent.name}'s desktop` : agent.execTarget === 'local' ? 'Works in a folder on this Mac' : 'No workspace'}</span>
              <span className="ov-row__sub">{!['remote','host'].includes(agent.execTarget) ? 'No desktop to show' : !computer ? 'Checking…' : `${computer.providerLabel} · ${computerStatusText(computer)}${computer.status === 'running' ? (screen ? ' · desktop open' : ' · no desktop open yet') : ''}`}</span>
            </span>
            <ChevronRight size={14} className="ov-row__chev" />
          </button>
        </div>
      </section>

      <section className="ov-section">
        <h3 className="ov-label">Voice</h3>
        <div className="ov-card">
          <button type="button" className="ov-row ov-row--link" onClick={() => openModal({ kind: 'agent-settings', agentId: agent.id, tab: 'voice' })}>
            <span className="ov-row__text"><span className="ov-row__title">{voiceLabel(agent.voice, 'Default voice')}</span><span className="ov-row__sub">{agent.voiceLanguage && agent.voiceLanguage !== 'auto' ? agent.voiceLanguage : 'Language detected automatically'} · speed {agent.voiceSpeed ?? 1}×</span></span>
            <ChevronRight size={14} className="ov-row__chev" />
          </button>
        </div>
      </section>
      <section className="ov-section">
        <h3 className="ov-label">Main chat</h3>
        <div className="ov-card">
          <div className="ov-row">
            <span className="ov-row__text">
              <span className="ov-row__title">{doing ?? (agent.status === 'needs_model' ? 'Needs a model before it can answer' : agent.status === 'error' ? agent.statusDetail ?? 'Needs attention' : 'Ready')}</span>
              <span className="ov-row__sub">The conversation in the center. It is permanent and always open.</span>
            </span>
            {doing && <span className="dot is-working" />}
          </div>
          <button type="button" className="ov-row ov-row--link" onClick={() => openModal({ kind: 'agent-settings', agentId: agent.id, tab: 'model' })}>
            <ServiceMark id={agent.autoModel ? 'auto' : agent.provider} kind="provider" size={16} />
            <span className="ov-row__text"><span className="ov-row__title">{model ?? 'Choose a model'}</span><span className="ov-row__sub">Model{agent.effort ? ` · ${agent.effort} effort` : ''}</span></span>
            <ChevronRight size={14} className="ov-row__chev" />
          </button>
          {main && <div className="ov-row ov-row--meta" title="The Hermes session that holds this conversation">Session <code>{main.hermesSessionId}</code></div>}
        </div>
      </section>

      <section className="ov-section">
        <div className="ov-label-row">
          <h3 className="ov-label">Other chats</h3>
          <button type="button" className="ov-action" onClick={() => onNewChat?.()}><Plus size={13} /> New</button>
        </div>
        <div className="ov-card">
          {sorted.length === 0 ? <div className="ov-empty">None yet. A chat is a separate conversation with the same {agent.name}: use one for each piece of work. Start one with the + beside the tabs.</div>
            : sorted.map((c) => {
              const Icon = KIND_ICON[c.kind] ?? MessageCircle;
              const busy = chatLive(live, c.id).length > 0;
              return (
                <button key={c.id} type="button" className="ov-row ov-row--link" onContextMenu={e => { e.preventDefault(); setChatMenu({ chat: c, anchor: anchorFromEvent(e) }); }} onClick={() => void openChat(agent.id, c.id)}>
                  <Icon size={15} className="ov-row__icon" />
                  <span className="ov-row__text"><span className="ov-row__title">{c.title}</span><span className="ov-row__sub">{busy ? 'Working…' : c.lastPreview ?? `Started ${ago(c.createdAt)}`}</span></span>
                  {busy ? <span className="dot is-working" /> : c.unread > 0 ? <span className="dot is-unread" /> : null}
                </button>
              );
            })}
        </div>
      </section>
      {chatMenu && (
        <ActionPanel
          label={`${chatMenu.chat.title} options`}
          anchor={chatMenu.anchor}
          items={chatDropdownItems(chatMenu.chat, agent.id)}
          onClose={() => setChatMenu(null)}
        />
      )}
    </div>
  );
}
