import { Choices } from '../Choices';
import { pinMenuItem } from '../../lib/chatPins';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Bell, Check, Search } from 'lucide-react';
import { AGENT_COLORS, AVATAR_SHAPES, type Agent, type Approval, type Chat, type RunRecord, type SearchHit } from '@shared/types';
import { Avatar } from '../../avatar/Avatar';
import { api, errorText } from '../../lib/api';
import { usesAuto } from '../../lib/autoModel';
import { palette } from '../../lib/colors';
import { ago, dateTime, tokens } from '../../lib/format';
import { useAction, useLoad } from '../../lib/hooks';
import { useStore } from '../../store';
import { combinedDescription, combinedRole, presetsByIds } from '@shared/presets';
import { chatLabel } from '../Conversation';
import { ModelPicker, type ModelChoice } from '../ModelPicker';
import { SpecialistDetail, SpecialistGallery, specialistNames } from '../Specialists';
import { Async, Badge, Button, ConfirmButton, Empty, Field, Modal, Notice, Section } from '../ui';

export function AvatarPicker({ shape, color, onChange }: { shape: string; color: string; onChange: (p: { shape?: string; color?: string }) => void }) {
  return (
    <div className="avatar-picker">
      <div className="avatar-picker__preview"><Avatar shape={shape} color={color} size={72} motion="hover" /></div>
      <div className="avatar-picker__grid" role="radiogroup" aria-label="Shape">
        {AVATAR_SHAPES.map((s) => {
          const label = s.charAt(0).toUpperCase() + s.slice(1);
          return <button key={s} type="button" role="radio" aria-checked={s === shape} aria-label={label} title={label} className={`avatar-picker__shape${s === shape ? ' is-on' : ''}`} onClick={() => onChange({ shape: s })}><Avatar shape={s} color={color} size={30} /></button>;
        })}
      </div>
      <div className="avatar-picker__colors" role="radiogroup" aria-label="Colour">
        {AGENT_COLORS.map((c) => <button key={c} type="button" role="radio" aria-checked={c === color} aria-label={palette(c).name} title={palette(c).name} className={`swatch${c === color ? ' is-on' : ''}`} style={{ background: palette(c).fill }} onClick={() => onChange({ color: c })} />)}
      </div>
    </div>
  );
}

export function NewAgentModal({ onClose }: { onClose: () => void }) {
  const count = useStore((s) => s.agents.length);
  const [name, setName] = useState('');
  const [role, setRole] = useState('');
  const [description, setDescription] = useState('');
  // The character follows the first specialist until the owner picks a shape or colour of their own.
  const [ownShape, setOwnShape] = useState<string | null>(null);
  const [ownColor, setOwnColor] = useState<string | null>(null);
  const [pinned, setPinned] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  // On a narrow screen the gallery and the form take turns; side by side there is room for both.
  const [browsing, setBrowsing] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const act = useAction();
  const presets = presetsByIds(picked);
  const main = presets[0];
  const onMac = presets.filter((p) => p.execTarget === 'local');
  const shape = ownShape ?? main?.avatarShape ?? AVATAR_SHAPES[count % AVATAR_SHAPES.length];
  const color = ownColor ?? main?.avatarColor ?? AGENT_COLORS[(count + 1) % AGENT_COLORS.length];
  const finalName = name.trim() || (main?.role.slice(0, 40) ?? '');
  // The specialists fill Role and the purpose while those are empty or still their own words; typing over either keeps what you typed.
  const choose = (ids: string[]) => {
    const next = presetsByIds(ids);
    setPicked(ids);
    if (!role.trim() || role === combinedRole(presets)) setRole(combinedRole(next));
    if (!description.trim() || description === combinedDescription(presets)) setDescription(combinedDescription(next));
  };
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (!finalName || act.busy) return;
    void act.run(async () => {
      const a = await api.post<Agent>('/agents', { name: finalName, role: role.trim(), description: description.trim(), avatarShape: shape, avatarColor: color, pinned, specialists: picked });
      const st = useStore.getState();
      useStore.setState((s) => ({ agents: s.agents.some((x) => x.id === a.id) ? s.agents : [...s.agents, a] }));
      const chats = await api.get<Chat[]>(`/agents/${a.id}/chats`);
      useStore.setState((s) => ({ chats: { ...s.chats, [a.id]: chats } }));
      st.selectAgent(a.id);
      st.openModal(a.status === 'needs_model' ? { kind: 'agent-settings', agentId: a.id, tab: 'model' } : null);
    }, (msg) => setError(msg));
  };
  return (
    <Modal title="New agent" onClose={onClose} wide className={`modal--tall new-agent${browsing ? ' is-browsing' : ''}`} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button>{main && <Button variant="primary" className="new-agent__next" onClick={() => setBrowsing(false)}>Continue with {presets.length} {presets.length > 1 ? 'specialists' : 'specialist'}</Button>}<Button type="submit" form="new-agent-form" className="new-agent__create" variant="primary" busy={act.busy} disabled={!finalName}>Create agent</Button></>}>
      <div className="new-agent__cols">
        <div className="new-agent__gallery">
          <p className="muted">Choose one specialist or several, or start from blank. You can change any of it later.</p>
          <SpecialistGallery value={picked} onChange={choose} blank={{ label: 'Blank', summary: 'The standard tools. You describe the role.', onPick: () => { choose([]); setBrowsing(false); } }} />
        </div>
        <form id="new-agent-form" className="form new-agent__form" onSubmit={submit}>
          <div className="new-agent__back"><Button size="sm" onClick={() => setBrowsing(true)}>Change specialists</Button></div>
          <AvatarPicker shape={shape} color={color} onChange={(p) => { if (p.shape) setOwnShape(p.shape); if (p.color) setOwnColor(p.color); }} />
          <Field label="Name"><input className="text-input" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder={main?.role} autoFocus required={!main} /></Field>
          {main && <SpecialistDetail presets={presets} />}
          {presets.length > 1 && !(ownShape && ownColor && name.trim()) && <p className="card__fine">Its look and suggested name come from {main.label}, the first one you chose. You can change both.</p>}
          {onMac.length > 0 && <Notice>{specialistNames(onMac)} agents run commands on the Mac running Kanto, starting in their own workspace folder. Their file tools can only read and write inside that folder.</Notice>}
          <Field label="Role" hint="A few words, such as Researcher or Travel planner."><input className="text-input" value={role} onChange={(e) => setRole(e.target.value)} maxLength={80} /></Field>
          <Field label="What it is for" hint="Other agents read this when deciding whether to ask it for help."><textarea className="text-input text-area" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={600} rows={3} /></Field>
          <label className="check"><input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} /> Pin to the top of the sidebar</label>
          <p className="card__fine">It starts with the same model as your default; you can choose a different provider and model for it straight after. For a new topic with an agent you already have, start a new chat instead.</p>
          {error && <Notice tone="error">{error}</Notice>}
        </form>
      </div>
    </Modal>
  );
}

export function NewGroupModal({ agentId, onClose }: { agentId: string; onClose: () => void }) {
  const agents = useStore((s) => s.agents);
  const lead = agents.find((a) => a.id === agentId);
  const others = agents.filter((a) => a.id !== agentId);
  const [title, setTitle] = useState('');
  const [members, setMembers] = useState<string[]>([]);
  const act = useAction();
  const [error, setError] = useState<string | null>(null);
  const create = () => act.run(async () => {
    const chat = await api.post<Chat>(`/agents/${agentId}/chats`, { kind: 'group', title: title.trim(), memberIds: members });
    useStore.setState((s) => ({ chats: { ...s.chats, [agentId]: [...(s.chats[agentId] ?? []).filter((c) => c.id !== chat.id), chat] } }));
    await useStore.getState().openChat(agentId, chat.id);
    onClose();
  }, (msg) => setError(msg));
  return (
    <Modal title="New group chat" onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" busy={act.busy} disabled={!members.length} onClick={create}>Create group</Button></>}>
      <div className="form">
        <p className="muted">Several agents in one conversation. Mention an agent with @ to choose who answers; with no mention, {lead?.name ?? 'the lead agent'} answers. Each agent keeps its own memory and permissions.</p>
        <Field label="Name"><input className="text-input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} placeholder="For example, Trip planning" /></Field>
        {others.length === 0 ? <Notice>Add another agent first; a group needs at least two.</Notice> : (
          <div className="pick-list">
            {others.map((a) => (
              <label key={a.id} className="pick"><input type="checkbox" checked={members.includes(a.id)} onChange={(e) => setMembers((m) => (e.target.checked ? [...m, a.id] : m.filter((x) => x !== a.id)))} />
                <Avatar shape={a.avatarShape} color={a.avatarColor} size={26} /><span className="pick__name">{a.name}</span><span className="pick__sub">{a.role}</span></label>
            ))}
          </div>
        )}
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </Modal>
  );
}

export function SearchModal({ onClose }: { onClose: () => void }) {
  const agents = useStore((s) => s.agents);
  const [q, setQ] = useState('');
  const [scope, setScope] = useState('');
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setHits(null); setSearching(false); setActiveIdx(0); return; }
    const mine = ++seq.current;
    setSearching(true);
    const t = setTimeout(() => {
      api.get<SearchHit[]>(`/search?q=${encodeURIComponent(term)}${scope ? `&agentId=${encodeURIComponent(scope)}` : ''}`).then(
        (r) => { if (mine === seq.current) { setHits(r); setActiveIdx(0); setError(null); setSearching(false); } },
        (e) => { if (mine === seq.current) { setError(errorText(e)); setSearching(false); } },
      );
    }, 220);
    return () => clearTimeout(t);
  }, [q, scope]);
  const go = (h: SearchHit) => {
    useStore.setState({ focus: { chatId: h.chatId, seq: h.seq } });
    void useStore.getState().openChat(h.agentId, h.chatId);
    onClose();
  };
  return (
    <Modal title="Search conversations" onClose={onClose}>
      <div className="search">
        <div className="search__bar"><Search size={16} />
          <input
            autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Words from any message" aria-label="Search"
            onKeyDown={(e) => {
              if (!hits?.length) return;
              if (e.key === 'ArrowDown') { e.preventDefault(); setActiveIdx((i) => Math.min(hits.length - 1, i + 1)); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setActiveIdx((i) => Math.max(0, i - 1)); }
              else if (e.key === 'Enter') { e.preventDefault(); const pick = hits[activeIdx]; if (pick) go(pick); }
            }}
          />
        </div>
        {agents.length > 1 && (
          <Choices small value={scope} onChange={(e) => setScope(e.target.value)} aria-label="Filter by agent"><option value="">All agents</option>{agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Choices>
        )}
        {error && <Notice tone="error">{error}</Notice>}
        {searching && hits === null ? <p className="muted search__hint">Searching…</p>
          : hits === null ? <p className="muted search__hint">Type at least two letters.</p>
          : hits.length === 0 ? <Empty title="Nothing found">No message contains “{q.trim()}”.</Empty> : (
          <ul className="list">
            {hits.map((h, i) => {
              const a = agents.find((x) => x.id === h.agentId);
              return (
                <li key={`${h.chatId}:${h.seq}`}><button type="button" className={`list__row${i === activeIdx ? ' is-selected' : ''}`} onMouseEnter={() => setActiveIdx(i)} onClick={() => go(h)}>
                  {a && <Avatar shape={a.avatarShape} color={a.avatarColor} size={28} />}
                  <span className="list__main"><span className="list__title">{h.role === 'user' ? 'You' : a?.name ?? 'Agent'} <span className="list__when">in {h.chatTitle} · {ago(h.createdAt)}</span></span><span className="list__sub list__sub--wrap">{h.text.slice(0, 220)}</span></span>
                </button></li>
              );
            })}
          </ul>
        )}
      </div>
    </Modal>
  );
}

interface Trace { agentId: string; profile: string; sessionId: string; session: Record<string, any> | null; messages: Record<string, any>[]; runs: RunRecord[]; error: string | null }

/** What the Hermes runtime itself holds for this chat: proof of which session, profile and tools did the work. */
export function TraceModal({ chatId, agentId, onClose }: { chatId: string; agentId: string; onClose: () => void }) {
  const trace = useLoad(() => api.get<Trace>(`/chats/${chatId}/trace?agentId=${agentId}`), [chatId, agentId]);
  const text = (c: unknown) => (typeof c === 'string' ? c : c == null ? '' : JSON.stringify(c)).slice(0, 1500);
  return (
    <Modal title="Runtime trace" onClose={onClose} wide>
      <Async state={trace} loadingLabel="Reading the session from Hermes…">{(t) => (
        <div className="trace">
          <p className="muted">Read directly from the Hermes runtime. Kanto Bot's chat view is drawn from these events; Hermes holds the authoritative transcript.</p>
          {t.error && <Notice tone="warn">Hermes could not be read just now: {t.error}</Notice>}
          <dl className="kv">
            <dt>Hermes profile</dt><dd><code>{t.profile}</code></dd>
            <dt>Session</dt><dd><code>{t.sessionId}</code></dd>
            {t.session?.model && <><dt>Model in session</dt><dd><code>{String(t.session.model)}</code></dd></>}
            {t.session?.message_count != null && <><dt>Messages held</dt><dd>{String(t.session.message_count)}</dd></>}
          </dl>
          <Section title={`Runs (${t.runs.length})`}>
            {t.runs.length === 0 ? <p className="muted">No runs yet.</p> : (
              <ul className="runs">{t.runs.map((r) => (
                <li key={r.id} className="run"><div className="run__top"><Badge tone={r.status === 'completed' ? 'ok' : r.status === 'failed' ? 'error' : 'neutral'}>{r.status}</Badge><span className="run__origin">{r.origin}</span><span className="run__time">{dateTime(r.queuedAt)}</span></div>
                  <div className="run__meta">Kanto run <code>{r.id}</code> → Hermes run <code>{r.hermesRunId ?? 'not started'}</code> · {r.provider ?? '?'}/{r.model ?? '?'} · {tokens(r.inputTokens)} in, {tokens(r.outputTokens)} out · {r.toolCalls} tool calls{r.parentRunId ? ` · started by run ${r.parentRunId}` : ''}</div></li>
              ))}</ul>
            )}
          </Section>
          <Section title={`Hermes transcript (${t.messages.length} most recent)`}>
            {t.messages.length === 0 ? <p className="muted">The session is empty.</p> : (
              <ul className="trace__msgs">{t.messages.map((m, i) => (
                <li key={i} className={`trace__msg is-${m.role}`}>
                  <span className="trace__role">{String(m.role)}{m.tool_name ? ` · ${m.tool_name}` : ''}</span>
                  {Array.isArray(m.tool_calls) && m.tool_calls.length > 0 && <span className="trace__calls">calls: {m.tool_calls.map((c: any) => c?.function?.name ?? c?.name ?? 'tool').join(', ')}</span>}
                  {text(m.content) && <pre className="code">{text(m.content)}</pre>}
                </li>
              ))}</ul>
            )}
          </Section>
        </div>
      )}</Async>
    </Modal>
  );
}

export function ChatOptionsModal({ chatId, agentId, onClose }: { chatId: string; agentId: string; onClose: () => void }) {
  const chat = useStore((s) => (s.chats[agentId] ?? []).find((c) => c.id === chatId));
  const agents = useStore((s) => s.agents);
  const memberIds = useStore((s) => s.members[chatId]);
  const projects = useLoad(() => api.get<{ projects: { id: string; name: string }[] }>('/brain/projects'), [], ['brain']);
  const [title, setTitle] = useState(chat?.title ?? '');
  const [model, setModel] = useState<ModelChoice>({ provider: chat?.modelOverride?.provider ?? '', model: chat?.modelOverride?.model ?? '', effort: chat?.modelOverride?.effort ?? '' });
  const agentAuto = !!agents.find((a) => a.id === agentId)?.autoModel;
  const [auto, setAuto] = useState(chat ? usesAuto({ autoModel: agentAuto }, chat) : agentAuto);
  const [isPrivate, setIsPrivate] = useState(!!chat?.isPrivate);
  const [projectId, setProjectId] = useState<string>(chat?.projectId ?? '');
  const [error, setError] = useState<string | null>(null);
  const act = useAction();
  if (!chat) return null;
  const single = chat.kind === 'main' || chat.kind === 'chat';
  const save = () => act.run(async () => {
    const fixed = !auto && !!model.provider && !!model.model;
    // Only a difference from the agent's own setting is kept with the chat.
    const mode = !fixed && auto !== agentAuto ? (auto ? 'auto' : 'fixed') : undefined;
    const override = fixed || mode || model.effort ? { ...(fixed ? { provider: model.provider, model: model.model } : {}), effort: model.effort || undefined, mode } : null;
    await api.patch(`/chats/${chatId}`, { ...(chat.kind !== 'main' ? { title: title.trim() || chat.title } : {}), ...(single ? { modelOverride: override } : {}) });
    await api.patch(`/brain/chats/${chatId}/memory`, { isPrivate, projectId: projectId || null });
    useStore.setState((s) => ({
      chats: {
        ...s.chats,
        [agentId]: (s.chats[agentId] ?? []).map((c) => (c.id === chatId ? { ...c, isPrivate, projectId: projectId || null } : c)),
      },
    }));
    onClose();
  }, (msg) => setError(msg));
  // After a chat is archived or deleted: its tab closes, and a shared conversation in the centre gives way to the agent's Main chat.
  const leave = () => { const st = useStore.getState(); st.closeTab(agentId, `chat:${chatId}`); if (st.convoId === chatId) st.selectAgent(agentId); };
  const archive = () => act.run(async () => { await api.patch(`/chats/${chatId}`, { archived: true }); leave(); onClose(); }, (msg) => setError(msg));
  const remove = () => act.run(async () => { await api.del(`/chats/${chatId}`); leave(); onClose(); }, (msg) => setError(msg));
  return (
    <Modal title={`${chatLabel(chat)} · options`} onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>Close</Button><Button variant="primary" busy={act.busy} onClick={save}>Save</Button></>}>
      <div className="form">
        {chat.kind === 'main'
          ? <Notice>This is the permanent Main chat. It cannot be renamed, archived or deleted.</Notice>
          : <Field label="Name"><input className="text-input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} /></Field>}
        {(chat.kind === 'group' || chat.kind === 'team') && <p className="muted">In this chat: {(memberIds ?? []).map((id) => agents.find((a) => a.id === id)?.name).filter(Boolean).join(', ')}. Each takes part through its own Hermes session.</p>}
        <Section title="Memory & project context" hint="Private chats skip long-term memory retention and Librarian extraction. Linking a project shares that project's memory bank during this chat.">
          <label className="check">
            <input type="checkbox" checked={isPrivate} onChange={(e) => setIsPrivate(e.target.checked)} />
            Private chat (do not retain into Second Brain memory)
          </label>
          <Field label="Project">
            <Choices value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label="Project">
              <option value="">No project</option>
              {(projects.data?.projects ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Choices>
          </Field>
        </Section>
        {single && (
          <Section title="Model for this chat only" hint="A choice here applies to new messages in this chat and nowhere else.">
            <label className="check"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Let Kanto choose the model for each message</label>
            {!auto && <ModelPicker agentId={agentId} value={model} onChange={setModel} allowInherit />}
          </Section>
        )}
        {error && <Notice tone="error">{error}</Notice>}
        <div className="form__row">
          <Button size="sm" onClick={() => { pinMenuItem(chat).onSelect(); onClose(); }}>{pinMenuItem(chat).label}</Button>
          <Button size="sm" onClick={() => useStore.getState().openModal({ kind: 'trace', chatId, agentId })}>Show runtime trace</Button>
          {chat.kind !== 'main' && <ConfirmButton confirm="Archive this chat" busy={act.busy} onConfirm={archive}>Archive</ConfirmButton>}
          {chat.kind !== 'main' && <ConfirmButton variant="ghost" confirm="Delete for good" busy={act.busy} onConfirm={remove}>Delete</ConfirmButton>}
        </div>
        {chat.kind !== 'main' && <p className="card__fine">Deleting removes the conversation from Kanto Bot and from the Hermes session store. It cannot be undone.</p>}
      </div>
    </Modal>
  );
}

/** Everything waiting on you, in one place: approvals first, then notices. */
export function AttentionModal({ agentId, onClose }: { agentId:string; onClose: () => void }) {
  const approvals = useStore((s) => s.approvals).filter(p => p.agentId === agentId);
  const allNotices = useStore((s) => s.notifications);
  const agents = useStore((s) => s.agents);
  const agent = agents.find(a => a.id === agentId);
  const notifications = allNotices.filter(n => n.agentId === agentId || (!n.agentId && agent?.isMain));
  const act = useAction();
  const answer = (a: Approval, choice: 'once' | 'deny') => act.run(async () => { await api.post(`/approvals/${a.id}`, { choice }); useStore.setState((s) => ({ approvals: s.approvals.filter((x) => x.id !== a.id) })); });
  const open = (targetAgentId: string | null, chatId: string | null) => {
    const resolvedAgentId = targetAgentId ?? agentId;
    if (resolvedAgentId && chatId) { void useStore.getState().openChat(resolvedAgentId, chatId); onClose(); }
  };
  const unread = notifications.filter((n) => !n.read);
  const markAll = () => act.run(async () => { await api.post('/notifications/read', { ids: unread.map((n) => n.id) }); useStore.setState((s) => ({ notifications: s.notifications.map((n) => unread.some(item => item.id === n.id) ? {...n,read:true} : n) })); });
  return (
    <Modal title={`${agent?.name ?? "Agent"} · Notices`} onClose={onClose}>
      {approvals.length === 0 && notifications.length === 0 && <Empty icon={<Check size={26} />} title="Nothing needs you">Approvals and notices from your agents show up here.</Empty>}
      {approvals.length > 0 && (
        <Section title="Approvals">
          <ul className="list">{approvals.map((a) => (
            <li key={a.id} className="approval-item">
              <div className="approval-item__top"><b>{a.title}</b><span className="list__when">{agents.find((x) => x.id === a.agentId)?.name} · {ago(a.createdAt)}</span></div>
              {a.detail && <div className="list__sub list__sub--wrap">{a.detail}</div>}
              <div className="card__actions">
                <Button size="sm" variant="primary" busy={act.busy} onClick={() => answer(a, 'once')}>Allow once</Button>
                <Button size="sm" variant="ghost" busy={act.busy} onClick={() => answer(a, 'deny')}>Don't allow</Button>
                <Button size="sm" variant="ghost" onClick={() => open(a.agentId, a.chatId)}>See it in the chat</Button>
              </div>
            </li>
          ))}</ul>
        </Section>
      )}
      {notifications.length > 0 && (
        <Section title="Notices" action={unread.length > 0 ? <Button size="sm" variant="ghost" busy={act.busy} onClick={markAll}>Mark all read</Button> : undefined}>
          <ul className="list">{notifications.slice(0, 40).map((n) => (
            <li key={n.id}><button type="button" className={`list__row${n.read ? '' : ' is-unread'}`} onClick={() => open(n.agentId, n.chatId)}>
              <Bell size={15} className="list__icon" /><span className="list__main"><span className="list__title">{n.text}</span><span className="list__sub">{agents.find((x) => x.id === n.agentId)?.name ?? 'Kanto Bot'} · {ago(n.createdAt)}</span></span>
            </button></li>
          ))}</ul>
        </Section>
      )}
    </Modal>
  );
}
