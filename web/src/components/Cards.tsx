// Typed chat cards. The server decides which card to show and validates every
// action; nothing here renders model-written markup or runs model-written code.
import { useEffect, useState } from 'react';
import { FileMark, ServiceMark, ToolMark } from './ServiceMark';
import { BedDouble, Bell, CalendarDays, Check, CircleHelp, Clock, CloudSun, Droplets, ExternalLink, FileText, FlaskConical, FolderInput, ListChecks, Mail, MapPin, NotebookPen, Plane, ShoppingBag, SlidersHorizontal, Sparkles, Star, Wind, Wrench } from 'lucide-react';
import type { Agent, ApprovalChoice, CardBody, Chat, ElicitField, EmailDraft, RichItem, Row, Task } from '@shared/types';
import { api, ApiError } from '../lib/api';
import { useConnect } from './apps';
import { ago, dateTime } from '../lib/format';
import { useAction } from '../lib/hooks';
import { useStore } from '../store';
import { Avatar } from '../avatar/Avatar';
import { ArtifactCard } from './ArtifactCard';
import { ChatPane } from './ChatPane';
import { Modal, Badge, Button, ConfirmButton, Notice, Toggle } from './ui';
import { Choices } from './Choices';

type CardOf<K extends CardBody['card']> = Extract<CardBody, { card: K }>;
interface Props { row: Row; body: CardBody; agent: Agent; chatId: string; chatAgentId: string; task?: Task }

export function Card({ row, body, agent, chatId, chatAgentId, task }: Props) {
  switch (body.card) {
    case 'a2ui': {
      const [{surfaceUpdate:u},{beginRendering:b}]=body.messages;
      const nodes=new Map(u.components.map(c=>[c.id,c.component]));
      const ordered=(u.surfaceId===b.surfaceId ? nodes.get(b.root)?.Column?.children.explicitList : [])?.map(id=>nodes.get(id)) ?? [];
      const labels=ordered.map(n=>n?.Text);
      return <section className="brief-board" aria-label="Agent briefing">
        <small>Agent briefing</small>
        <h2>{labels[0]?.text.literalString}</h2>
        <div>{labels.map((heading, i) => {
          if (heading?.usageHint !== 'h3') return null;
          const title = heading.text.literalString;
          const metrics = ordered[i + 2]?.Row?.children.explicitList;
          return <article key={i} className={/next step|^recommend/i.test(title) ? 'brief-next' : ''}>
            <h3>{title}</h3>
            <p>{labels[i + 1]?.text.literalString}</p>
            {metrics && <dl>{metrics.map(id => {
              const pair = nodes.get(id)?.Column?.children.explicitList;
              if (!pair) return null;
              return <div key={id}>
                <dt>{nodes.get(pair[0])?.Text?.text.literalString}</dt>
                <dd>{nodes.get(pair[1])?.Text?.text.literalString}</dd>
              </div>;
            })}</dl>}
          </article>;
        })}</div>
      </section>;
    }
    case 'approval': return <ApprovalCard body={body} />;
    case 'email': return <EmailCard body={body} />;
    case 'weather': return <WeatherCard body={body} />;
    case 'task': return <TaskCard task={task} agent={agent} />;
    case 'document': return <DocumentCard body={body} agent={agent} />;
    case 'connect': return <ConnectCard body={body} row={row} chatId={chatId} chatAgentId={chatAgentId} />;
    case 'request': return <RequestCard body={body} />;
    case 'experiment': return <ExperimentCard body={body} />;
    case 'setup': return <SetupCard body={body} agent={agent} />;
    case 'question': return <QuestionCard body={body} row={row} chatId={chatId} />;
    case 'items': return <ItemsCard body={body} />;
    case 'artifact': return <ArtifactCard body={body} row={row} chatId={chatId} agentId={chatAgentId} />;
    case 'staged_action': return <StagedActionCard body={body} />;
    case 'followup': return <FollowupCard body={body} />;
    case 'elicitation': return <ElicitationCard body={body} row={row} chatId={chatId} />;
    case 'mcp_task': return <McpTaskCard body={body} row={row} chatId={chatId} />;
    case 'instructions_draft': return <InstructionsDraftCard body={body} row={row} chatId={chatId} agent={agent} />;
    case 'settings_change': return <SettingsChangeCard body={body} row={row} chatId={chatId} />;
  }
}

function Shell({ icon, title, tone, children, aside }: { icon: React.ReactNode; title: React.ReactNode; tone?: 'attention' | 'done' | 'muted'; children?: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <div className={`card${tone ? ` is-${tone}` : ''}`}>
      <div className="card__head"><span className="card__icon">{icon}</span><span className="card__title">{title}</span>{aside}</div>
      {children}
    </div>
  );
}

// ---------- approval ----------
const CHOICE_LABEL: Record<ApprovalChoice, string> = { once: 'Allow once', session: 'Allow in this chat', always: 'Always allow', deny: "Don't allow" };
const APPROVAL_STATUS: Record<CardOf<'approval'>['status'], string> = {
  pending: 'Waiting for you', allowed: 'Allowed', always: 'Always allowed from now on', denied: 'Not allowed', expired: 'Expired without an answer',
  superseded: 'The request changed, so this approval no longer applies',
};

function ApprovalCard({ body }: { body: CardOf<'approval'> }) {
  const { busy, run } = useAction();
  const [error, setError] = useState<string | null>(null);
  const [showPayload, setShowPayload] = useState(false);
  const pending = body.status === 'pending';
  const payload = body.payload == null ? '' : typeof body.payload === 'string' ? body.payload : JSON.stringify(body.payload, null, 2);
  const answer = (choice: ApprovalChoice) => run(async () => { setError(null); await api.post(`/approvals/${body.approvalId}`, { choice }); }, (msg) => setError(msg));
  return (
    <Shell icon={<ToolMark name={body.tool} payload={body.payload} size={18} fallback="approval" />} title={body.title} tone={pending ? 'attention' : body.status === 'denied' ? 'muted' : 'done'} aside={!pending && <Badge tone={body.status === 'allowed' || body.status === 'always' ? 'ok' : 'neutral'}>{APPROVAL_STATUS[body.status]}</Badge>}>
      {body.detail && <p className="card__text">{body.detail}</p>}
      {payload && (
        <div className="card__payload">
          <button type="button" className="link-btn" onClick={() => setShowPayload((s) => !s)} aria-expanded={showPayload}>{showPayload ? 'Hide' : 'Show'} exactly what will be done</button>
          {(showPayload || (pending && payload.length < 400)) && <pre className="code">{payload}</pre>}
        </div>
      )}
      {pending && <p className="card__fine">Your answer applies to exactly this action. If the agent changes it, it has to ask again.</p>}
      {error && <Notice tone="error">{error}</Notice>}
      {pending && (
        <div className="card__actions">
          {body.choices.filter((c) => c !== 'deny').map((c) => <Button key={c} size="sm" variant={c === 'once' ? 'agent' : 'secondary'} busy={busy} onClick={() => answer(c)}>{CHOICE_LABEL[c]}</Button>)}
          {body.choices.includes('deny') && <Button size="sm" variant="ghost" busy={busy} onClick={() => answer('deny')}>{CHOICE_LABEL.deny}</Button>}
        </div>
      )}
    </Shell>
  );
}

// ---------- email draft ----------
const splitList = (s: string) => s.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);

function EmailCard({ body }: { body: CardOf<'email'> }) {
  const [draft, setDraft] = useState<EmailDraft>(body.draft);
  const [to, setTo] = useState(body.draft.to.join(', '));
  const [cc, setCc] = useState(body.draft.cc.join(', '));
  const [error, setError] = useState<string | null>(null);
  const [route, setRoute] = useState<{ via: string; detail: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const save = useAction();
  const send = useAction();
  // A newer version from the server (saved elsewhere, or changed by the agent) replaces what is on screen.
  useEffect(() => { setDraft(body.draft); setTo(body.draft.to.join(', ')); setCc(body.draft.cc.join(', ')); setConfirming(false); }, [body.version, body.payloadHash]); // eslint-disable-line react-hooks/exhaustive-deps

  const current: EmailDraft = { ...draft, to: splitList(to), cc: splitList(cc) };
  const dirty = JSON.stringify(current) !== JSON.stringify(body.draft);
  const editable = body.status === 'draft' || body.status === 'failed' || body.status === 'unknown';

  const doSave = () => save.run(async () => { setError(null); await api.put(`/drafts/${body.draftId}`, { draft: current, version: body.version }); }, (msg) => setError(msg));
  const review = () => send.run(async () => {
    setError(null);
    const p = await api.get<{ payloadHash: string; route: { via: string; detail: string }; problem: string | null }>(`/drafts/${body.draftId}/preview`);
    if (p.problem) { setError(p.problem); return; }
    if (p.payloadHash !== body.payloadHash) { setError('This draft changed a moment ago. Check the text again before sending.'); return; }
    setRoute(p.route); setConfirming(true);
  }, (msg) => setError(msg));
  const doSend = () => send.run(async () => {
    setError(null);
    // The approval is for the exact text shown: the server refuses if the draft no longer matches this hash.
    await api.post(`/drafts/${body.draftId}/send`, { payloadHash: body.payloadHash });
    setConfirming(false);
  }, (msg, e) => { setConfirming(false); setError(e instanceof ApiError && e.status === 409 ? msg : `Not sent. ${msg}`); });
  const discard = () => save.run(() => api.post(`/drafts/${body.draftId}/discard`), (msg) => setError(msg));

  const status = body.status === 'sent' ? <Badge tone="ok">Sent{body.sentAt ? ` ${dateTime(body.sentAt)}` : ''}</Badge>
    : body.status === 'sending' ? <Badge tone="warn">Sending…</Badge>
    : body.status === 'failed' ? <Badge tone="error">Not sent</Badge>
    : body.status === 'discarded' ? <Badge>Discarded</Badge>
    : body.status === 'unknown' ? <Badge tone="warn">Unconfirmed</Badge>
    : <Badge>Draft · v{body.version}</Badge>;

  return (
    <Shell icon={<Mail size={16} />} title="Email draft" tone={body.status === 'draft' ? 'attention' : body.status === 'sent' ? 'done' : 'muted'} aside={status}>
      <div className="email">
        <label className="email__row"><span>To</span><input className="email__input" value={to} onChange={(e) => setTo(e.target.value)} disabled={!editable} placeholder="name@example.com" /></label>
        <label className="email__row"><span>Cc</span><input className="email__input" value={cc} onChange={(e) => setCc(e.target.value)} disabled={!editable} /></label>
        <label className="email__row"><span>Subject</span><input className="email__input" value={draft.subject} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} disabled={!editable} /></label>
        <textarea className="email__body" value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} disabled={!editable} rows={Math.min(14, Math.max(5, draft.body.split('\n').length + 1))} aria-label="Message" />
      </div>
      {body.status === 'failed' && body.error && <Notice tone="error">It was not sent: {body.error}</Notice>}
      {body.status === 'unknown' && <Notice tone="warn">It is not known whether this was sent{body.error ? `: ${body.error}` : '.'} Check your Sent folder. If it is not there, change the text to send a fresh copy; if it is, discard this draft.</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      {confirming && route && (
        <Notice tone="warn" action={<span className="confirm"><Button size="sm" variant="agent" busy={send.busy} onClick={doSend}>Send now</Button><Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Not yet</Button></span>}>
          Send this exact email to {current.to.join(', ') || 'nobody yet'}{current.cc.length ? ` (cc ${current.cc.join(', ')})` : ''} using {route.detail}? A sent email cannot be taken back.
        </Notice>
      )}
      {editable && !confirming && (
        <div className="card__actions">
          {dirty ? <Button size="sm" variant="agent" busy={save.busy} onClick={doSave}>Save changes</Button> : body.status !== 'unknown' && <Button size="sm" variant="agent" busy={send.busy} onClick={review}>{body.status === 'failed' ? 'Review and try again' : 'Review and send'}</Button>}
          {dirty && <Button size="sm" variant="ghost" onClick={() => { setDraft(body.draft); setTo(body.draft.to.join(', ')); setCc(body.draft.cc.join(', ')); }}>Undo edits</Button>}
          <ConfirmButton variant="ghost" confirm="Discard draft" onConfirm={discard}>Discard</ConfirmButton>
          {dirty && <span className="card__fine">Save your edits before sending, so what is sent is exactly what you reviewed.</span>}
        </div>
      )}
    </Shell>
  );
}

// ---------- weather ----------
const WEATHER_DAY_FMT = new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'UTC' });

function WeatherCard({ body }: { body: CardOf<'weather'> }) {
  const day = (iso: string) => WEATHER_DAY_FMT.format(new Date(`${iso}T12:00:00Z`));
  return (
    <Shell icon={<CloudSun size={16} />} title={body.location} aside={<span className="card__meta">{ago(body.updatedAt)}</span>}>
      <div className="weather">
        <div className="weather__now">
          <span className="weather__temp">{Math.round(body.current.tempC)}°</span>
          <span className="weather__cond">
            <b>{body.current.condition}</b>
            {body.current.feelsLikeC != null && <span>Feels like {Math.round(body.current.feelsLikeC)}°</span>}
          </span>
          <span className="weather__extra">
            {body.current.windKph != null && <span><Wind size={13} /> {Math.round(body.current.windKph)} km/h</span>}
            {body.current.humidity != null && <span><Droplets size={13} /> {Math.round(body.current.humidity)}%</span>}
          </span>
        </div>
        {body.days.length > 0 && (
          <div className="weather__days">
            {body.days.slice(0, 5).map((d) => (
              <div key={d.date} className="weather__day">
                <span className="weather__dname">{day(d.date)}</span>
                <span className="weather__dcond" title={d.condition}>{d.condition}</span>
                <span className="weather__drange">{Math.round(d.maxC)}° <i>{Math.round(d.minC)}°</i></span>
                {d.rainChance != null && <span className="weather__drain">{Math.round(d.rainChance)}%</span>}
              </div>
            ))}
          </div>
        )}
      </div>
      <p className="card__fine">Forecast from {body.source}, fetched {dateTime(body.updatedAt)}.</p>
    </Shell>
  );
}

// ---------- task ----------
const TASK_STATE: Record<Task['state'], { label: string; tone: 'neutral' | 'ok' | 'warn' | 'error' | 'agent' }> = {
  todo: { label: 'To do', tone: 'neutral' }, working: { label: 'Working', tone: 'agent' }, needs_input: { label: 'Needs you', tone: 'warn' },
  done: { label: 'Done', tone: 'ok' }, cancelled: { label: 'Cancelled', tone: 'neutral' }, failed: { label: 'Failed', tone: 'error' },
};
export const taskState = (s: Task['state']) => TASK_STATE[s];

function TaskCard({ task, agent }: { task?: Task; agent: Agent }) {
  const { busy, run } = useAction();
  const openTab = useStore((s) => s.openTab);
  if (!task) return <Shell icon={<ListChecks size={16} />} title="Task" tone="muted"><p className="card__text">This task has been removed.</p></Shell>;
  const st = TASK_STATE[task.state];
  const open = !['done', 'cancelled', 'failed'].includes(task.state);
  const patch = (state: Task['state']) => run(() => api.patch(`/tasks/${task.id}`, { state }));
  return (
    <Shell icon={<ListChecks size={16} />} title={task.title} tone={task.state === 'needs_input' ? 'attention' : open ? undefined : 'done'} aside={<Badge tone={st.tone}>{st.label}</Badge>}>
      {task.note && <p className="card__text">{task.note}</p>}
      {task.progress != null && open && <div className="progress" role="progressbar" aria-valuenow={Math.round(task.progress * 100)} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${Math.round(task.progress * 100)}%` }} /></div>}
      <div className="card__actions">
        {open && <Button size="sm" busy={busy} icon={<Check size={14} />} onClick={() => patch('done')}>Mark done</Button>}
        {open && <Button size="sm" variant="ghost" busy={busy} onClick={() => patch('cancelled')}>Cancel task</Button>}
        {!open && <Button size="sm" variant="ghost" busy={busy} onClick={() => patch('todo')}>Reopen</Button>}
        <Button size="sm" variant="ghost" onClick={() => openTab(agent.id, 'tasks')}>All tasks</Button>
      </div>
    </Shell>
  );
}

// ---------- document ----------
function DocumentCard({ body, agent }: { body: CardOf<'document'>; agent: Agent }) {
  const showDocument = useStore((s) => s.showDocument);
  return (
    <Shell icon={<FileMark name={body.title} kind={body.docKind} size={16} />} title={body.title} aside={<Badge>{body.docKind === 'page' ? 'Page' : body.docKind === 'file' ? 'File' : 'Note'} · v{body.version}</Badge>}>
      {body.excerpt && <p className="card__text card__excerpt">{body.excerpt}</p>}
      <div className="card__actions"><Button size="sm" variant="agent" onClick={() => showDocument(agent.id, body.documentId)}>Open</Button></div>
    </Shell>
  );
}

// ---------- connect an app ----------
function ConnectCard({ body, row, chatId, chatAgentId }: { body: CardOf<'connect'>; row: Row; chatId: string; chatAgentId: string }) {
  const { busy, run } = useAction();
  const setView = useStore((s) => s.setView);
  const agents = useStore((s) => s.agents);
  // The agent that asked. Connecting from this card lets that one agent use the app, and nobody else.
  const asker = agents.find((a) => a.id === (body.agentId ?? chatAgentId));
  const { pending: opening, error, connect, check } = useConnect();
  const [opened, setOpened] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const start = () => { setNote(null); setOpened(true); void connect(body.toolkit, { chatId, seq: row.seq }); };
  const recheck = () => run(async () => {
    await check();
    const r = await api.post<{ connected: boolean }>(`/apps/recheck/${body.toolkit}`);
    if (!r.connected) setNote(`${body.toolkitName} is not connected yet. Finish the sign-in in the window that opened, then check again.`);
  });
  const skip = () => run(() => api.post(`/apps/cards/${chatId}/${row.seq}/skip`));
  const pending = body.status === 'pending';
  return (
    <Shell icon={<ServiceMark id={body.toolkit} logo={body.logo} size={18} />} title={`Connect ${body.toolkitName}`} tone={pending ? 'attention' : body.status === 'connected' ? 'done' : 'muted'}
      aside={!pending && <Badge tone={body.status === 'connected' ? 'ok' : 'neutral'}>{body.status === 'connected' ? 'Connected' : body.status === 'skipped' ? 'Skipped' : 'Not available'}</Badge>}>
      <p className="card__text">{body.reason}</p>
      {body.status === 'unavailable' && <p className="card__fine">This app cannot be connected here: either the connection service does not offer it, or it needs a developer app of your own set up first.</p>}
      {body.status === 'connected' && <p className="card__fine">{body.resumeError ? body.resumeError : body.granted ? `${asker?.name ?? 'The agent'} can use it now. Its task has been queued to continue.` : 'Connected. No agent can use it until you choose which may, under Settings → Connected apps.'}</p>}
      {body.status === 'connected' && !body.resumeRunId && <div className="card__actions"><Button size="sm" busy={busy} onClick={() => run(() => api.post(`/apps/cards/${chatId}/${row.seq}/resume`))}>{body.granted ? 'Resume task' : `Allow ${asker?.name ?? 'agent'} and resume`}</Button></div>}
      {pending && <p className="card__fine">Opens {body.toolkitName}'s own sign-in page. Connecting from here lets {asker?.name ?? 'this agent'} use it, and no other agent. Anything that sends, changes or deletes will still ask you first.</p>}
      {(error || note) && <Notice tone="error" action={error?.need === 'composio' ? <Button size="sm" onClick={() => setView('settings', 'apps')}>Open Connected apps</Button> : undefined}>{error?.msg ?? note}</Notice>}
      {pending && (
        <div className="card__actions">
          <Button size="sm" variant="agent" busy={busy || !!opening && !opened} onClick={start}>{opened ? 'Open sign-in again' : `Connect ${body.toolkitName}`}</Button>
          {opened && <Button size="sm" busy={busy} onClick={recheck}>I have signed in</Button>}
          <Button size="sm" variant="ghost" busy={busy} onClick={skip}>Not now</Button>
        </div>
      )}
    </Shell>
  );
}

// ---------- agent-to-agent request ----------
function RequestCard({ body }: { body: CardOf<'request'> }) {
  const agents = useStore((s) => s.agents);
  const [exchange, setExchange] = useState<Chat | null>(null);
  const view = useAction();
  const [open, setOpen] = useState(false);
  const from = agents.find((a) => a.id === body.fromAgentId);
  const to = agents.find((a) => a.id === body.toAgentId);
  return <div className="exchange-note">
    <button type="button" disabled={view.busy} aria-label={`View their conversation: ${from?.name ?? 'Agent'} and ${to?.name ?? 'agent'}`} onClick={() => view.run(async () => {
      const { chat } = await api.get<{chat:Chat}>(`/chats/${body.teamChatId}?limit=1`);
      setExchange(chat);
    }, msg => useStore.getState().notify(msg,"error"))}>
      Messaged {to && <Avatar shape={to.avatarShape} color={to.avatarColor} size={18} />} {to?.name ?? 'agent'} ›
    </button>
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{body.status}</button>
    {open && <div>{body.summary}{body.answer && <p>{body.answer}</p>}</div>}
    {exchange && (from || to) && <Modal title={exchange.title} onClose={() => setExchange(null)} wide footer={<Button onClick={() => setExchange(null)}>Close chat</Button>}>
      <div style={{height:'min(60vh, 600px)'}}><ChatPane chat={exchange} agent={(from ?? to)!} compact /></div>
    </Modal>}
  </div>;
}

function ExperimentCard({ body }: { body: CardOf<'experiment'> }) {
  return (
    <Shell icon={<FlaskConical size={16} />} title={body.title}>
      <p className="card__text">An experiment comparing approaches. Results appear there with what was actually measured; nothing is merged until you choose.</p>
      <div className="card__actions"><Button size="sm" variant="agent" onClick={() => { useStore.setState({ openExperimentId: body.experimentId }); useStore.getState().setView('experiments'); }}>Open experiment</Button></div>
    </Shell>
  );
}

function SetupCard({ body, agent }: { body: CardOf<'setup'>; agent: Agent }) {
  const openModal = useStore((s) => s.openModal);
  const setView = useStore((s) => s.setView);
  const go = () => (body.need === 'model' ? openModal({ kind: 'agent-settings', agentId: agent.id, tab: 'model' }) : setView('settings', body.need === 'honcho' ? 'memory' : body.need === 'orgo' || body.need === 'computer' ? 'computer' : body.need === 'composio' ? 'apps' : 'platform'));
  return (
    <Shell icon={<Wrench size={16} />} title={body.title} tone="attention">
      <p className="card__text">{body.detail}</p>
      <div className="card__actions"><Button size="sm" variant="agent" onClick={go}>{body.need === 'model' ? 'Choose a model' : 'Set it up'}</Button></div>
    </Shell>
  );
}

// ---------- question (the agent asks; tap a choice, pick several, or type an answer) ----------
function QuestionCard({ body, row, chatId }: { body: CardOf<'question'>; row: Row; chatId: string }) {
  const { busy, run } = useAction();
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [other, setOther] = useState('');
  const pending = body.status === 'pending';
  const send = (answer: string | string[]) => run(async () => { setError(null); await api.post(`/chats/${chatId}/rows/${row.seq}/answer`, { answer }); }, (m) => setError(m));
  const toggle = (c: string) => setPicked((p) => (p.includes(c) ? p.filter((x) => x !== c) : [...p, c]));
  return (
    <Shell icon={<CircleHelp size={16} />} title="Question" tone={pending ? 'attention' : body.status === 'expired' ? 'muted' : undefined}>
      <p className="card__text question__text">{body.question}</p>
      {pending ? (
        <>
          {body.choices.length > 0 && (
            <div className="question__choices" role={body.multiSelect ? 'group' : undefined} aria-label="Choices">
              {body.choices.map((c, i) => body.multiSelect ? (
                <label key={c} className={`question__choice is-check${picked.includes(c) ? ' is-on' : ''}`}>
                  <input type="checkbox" checked={picked.includes(c)} onChange={() => toggle(c)} disabled={busy} />
                  <span>{c}</span>{body.recommended === i && <Badge>Recommended</Badge>}
                </label>
              ) : (
                <button key={c} type="button" className="question__choice" onClick={() => void send(c)} disabled={busy}>
                  <span>{c}</span>{body.recommended === i && <Badge>Recommended</Badge>}
                </button>
              ))}
            </div>
          )}
          <form className="question__other" onSubmit={(e) => { e.preventDefault(); if (other.trim()) void send(other.trim()); }}>
            <input className="text-input" value={other} onChange={(e) => setOther(e.target.value)} placeholder={body.choices.length ? 'Or type your own answer' : 'Type your answer'} aria-label="Your answer" maxLength={4000} disabled={busy} />
            <Button size="sm" variant="agent" type="submit" disabled={busy || !other.trim()}>Send</Button>
          </form>
          {(body.multiSelect || body.skippable) && (
            <div className="card__actions">
              {body.multiSelect && <Button size="sm" variant="agent" busy={busy} disabled={!picked.length} onClick={() => void send(body.choices.filter((c) => picked.includes(c)))}>Send {picked.length || ''} {picked.length === 1 ? 'choice' : 'choices'}</Button>}
              {body.skippable && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void send('skip')}>Skip</Button>}
            </div>
          )}
        </>
      ) : body.status === 'answered' ? (
        <p className="card__answer"><Check size={13} /> {body.answer}</p>
      ) : (
        <p className="card__fine">No longer waiting for an answer.</p>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </Shell>
  );
}

// ---------- rich cards: products, flights, hotels, calendar events ----------
const ITEMS_META: Record<CardOf<'items'>['kind'], { icon: React.ReactNode; label: string }> = {
  product: { icon: <ShoppingBag size={16} />, label: 'Products' },
  flight: { icon: <Plane size={16} />, label: 'Flights' },
  hotel: { icon: <BedDouble size={16} />, label: 'Hotels' },
  event: { icon: <CalendarDays size={16} />, label: 'Calendar' },
};
function Rating({ value, reviews }: { value?: number; reviews?: number }) {
  if (value == null) return null;
  return <span className="rich__rating" aria-label={`Rated ${value} out of 5${reviews ? ` from ${reviews} reviews` : ''}`}><Star size={12} aria-hidden /> {value.toFixed(1)}{reviews != null && <i> ({reviews.toLocaleString('en-GB')})</i>}</span>;
}
const Link = ({ url, label = 'View' }: { url?: string; label?: string }) => url ? <a className="rich__link" href={url} target="_blank" rel="noreferrer noopener">{label} <ExternalLink size={12} aria-hidden /></a> : null;

function ItemsCard({ body }: { body: CardOf<'items'> }) {
  const meta = ITEMS_META[body.kind];
  return (
    <Shell icon={meta.icon} title={body.title || meta.label}>
      <div className={`rich rich--${body.kind}`}>
        {body.items.map((it, i) => <RichEntry key={i} kind={body.kind} it={it} />)}
      </div>
    </Shell>
  );
}
function RichEntry({ kind, it }: { kind: CardOf<'items'>['kind']; it: RichItem }) {
  if (kind === 'flight') return (
    <article className="rich__item rich__flight">
      <div className="rich__route"><b>{it.from}</b><Plane size={13} aria-hidden /><b>{it.to}</b></div>
      <div className="rich__times"><span>{it.depart}</span>{it.arrive && <span>→ {it.arrive}</span>}</div>
      <div className="rich__meta">{[it.airline, it.flightNumber, it.duration, it.stops == null ? null : it.stops === 0 ? 'Nonstop' : `${it.stops} stop${it.stops > 1 ? 's' : ''}`].filter(Boolean).join(' · ')}</div>
      {it.detail && <p className="rich__detail">{it.detail}</p>}
      <div className="rich__foot">{it.price && <span className="rich__price">{it.price}</span>}<Link url={it.url} label="Book" /></div>
    </article>
  );
  if (kind === 'event') return (
    <article className="rich__item rich__event">
      <div className="rich__when"><Clock size={13} aria-hidden /> {it.allDay ? `${it.start} · All day` : `${it.start}${it.end ? ` – ${it.end}` : ''}`}</div>
      <b className="rich__title">{it.title}</b>
      {(it.location || it.calendar) && <div className="rich__meta">{it.location && <span><MapPin size={12} aria-hidden /> {it.location}</span>}{it.calendar && <span>{it.calendar}</span>}</div>}
      {it.detail && <p className="rich__detail">{it.detail}</p>}
      <Link url={it.url} label="Open" />
    </article>
  );
  return (
    <article className="rich__item rich__tile">
      {it.image && <img className="rich__image" src={it.image} alt="" loading="lazy" referrerPolicy="no-referrer" />}
      <div className="rich__body">
        <b className="rich__title">{it.url ? <a href={it.url} target="_blank" rel="noreferrer noopener">{it.title}</a> : it.title}</b>
        <div className="rich__meta">
          {it.price && <span className="rich__price">{it.price}</span>}
          <Rating value={it.rating} reviews={it.reviews} />
          {kind === 'product' && it.store && <span>{it.store}</span>}
          {kind === 'hotel' && it.location && <span><MapPin size={12} aria-hidden /> {it.location}</span>}
        </div>
        {kind === 'hotel' && (it.checkIn || it.checkOut) && <div className="rich__meta">{[it.checkIn && `In ${it.checkIn}`, it.checkOut && `Out ${it.checkOut}`].filter(Boolean).join(' · ')}</div>}
        {it.detail && <p className="rich__detail">{it.detail}</p>}
      </div>
    </article>
  );
}

// ---------- staged proactive action ----------
const STAGED_META: Record<CardOf<'staged_action'>['kind'], { icon: React.ReactNode; label: string }> = {
  calendar_event: { icon: <CalendarDays size={16} />, label: 'Calendar' },
  reminder_create: { icon: <Bell size={16} />, label: 'Reminder' },
  finder_move: { icon: <FolderInput size={16} />, label: 'Finder' },
  vault_note: { icon: <FileText size={16} />, label: 'Vault note' },
  draft_bundle: { icon: <Sparkles size={16} />, label: 'Staged bundle' },
};

function StagedActionCard({ body }: { body: CardOf<'staged_action'> }) {
  const { busy, run } = useAction();
  const [error, setError] = useState<string | null>(null);
  const meta = STAGED_META[body.kind] ?? { icon: <Sparkles size={16} />, label: 'Staged action' };
  const actionable = body.status === 'pending' || body.status === 'failed';

  useEffect(() => { setError(null); }, [body.status, body.error]);

  const apply = () => run(async () => {
    setError(null);
    await api.post(`/proactive/staged/${body.actionId}/apply`, {});
  }, (msg) => setError(msg));

  const discard = () => run(async () => {
    setError(null);
    await api.post(`/proactive/staged/${body.actionId}/discard`, {});
  }, (msg) => setError(msg));

  const badge = body.status === 'applied' ? <Badge tone="ok">Applied</Badge>
    : body.status === 'applying' ? <Badge tone="warn">Applying…</Badge>
    : body.status === 'failed' ? <Badge tone="error">Failed</Badge>
    : body.status === 'discarded' ? <Badge>Discarded</Badge>
    : <Badge tone="warn">Staged · {meta.label}</Badge>;

  const displayError = error || (body.status === 'failed' ? body.error : null);

  return (
    <Shell icon={meta.icon} title={body.title} tone={body.status === 'pending' ? 'attention' : body.status === 'applied' ? 'done' : 'muted'} aside={badge}>
      {body.summary && <p className="card__text">{body.summary}</p>}
      {body.details.length > 0 && (
        <dl className="card__kv">
          {body.details.map((d, i) => (
            <div key={i} style={{ display: 'contents' }}>
              <dt>{d.label}</dt>
              <dd>{d.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {body.resultText && <p className="card__answer"><Check size={13} /> {body.resultText}</p>}
      {displayError && <Notice tone="error">{displayError}</Notice>}
      {actionable && (
        <div className="card__actions">
          <Button size="sm" variant="agent" busy={busy} onClick={apply}>{body.status === 'failed' ? 'Retry apply' : 'Apply'}</Button>
          <Button size="sm" variant="ghost" busy={busy} onClick={discard}>Discard</Button>
        </div>
      )}
    </Shell>
  );
}

// ---------- conditional follow-up ----------
function FollowupCard({ body }: { body: CardOf<'followup'> }) {
  const { busy, run } = useAction();
  const [error, setError] = useState<string | null>(null);
  const watching = body.status === 'watching';

  useEffect(() => { setError(null); }, [body.status]);

  const runNow = () => run(async () => {
    setError(null);
    await api.post(`/proactive/followups/${body.followupId}/run`, {});
  }, (msg) => setError(msg));

  const cancel = () => run(async () => {
    setError(null);
    await api.post(`/proactive/followups/${body.followupId}/cancel`, {});
  }, (msg) => setError(msg));

  const badge = body.status === 'watching' ? <Badge tone="agent">Watching</Badge>
    : body.status === 'triggered' ? <Badge tone="ok">Triggered</Badge>
    : body.status === 'auto_resolved' ? <Badge tone="ok">Auto-resolved</Badge>
    : body.status === 'cancelled' ? <Badge>Cancelled</Badge>
    : <Badge>Expired</Badge>;

  return (
    <Shell icon={<Clock size={16} />} title={body.title} tone={watching ? 'attention' : body.status === 'triggered' || body.status === 'auto_resolved' ? 'done' : 'muted'} aside={badge}>
      <dl className="card__kv">
        <div style={{ display: 'contents' }}>
          <dt>If</dt>
          <dd>{body.conditionText}</dd>
        </div>
        <div style={{ display: 'contents' }}>
          <dt>Then</dt>
          <dd>{body.actionText}</dd>
        </div>
        <div style={{ display: 'contents' }}>
          <dt>Check</dt>
          <dd>{dateTime(body.checkAt)}</dd>
        </div>
      </dl>
      {body.outcomeText && <p className="card__answer">{body.outcomeText}</p>}
      {error && <Notice tone="error">{error}</Notice>}
      {watching && (
        <div className="card__actions">
          <Button size="sm" variant="secondary" busy={busy} onClick={runNow}>Run now</Button>
          <Button size="sm" variant="ghost" busy={busy} onClick={cancel}>Cancel</Button>
        </div>
      )}
    </Shell>
  );
}


// ---------- MCP: a server asks the owner for input mid-call ----------
const ELICIT_STATUS: Record<CardOf<'elicitation'>['status'], string> = {
  pending: 'Waiting for you', accepted: 'Sent', declined: 'Declined', cancelled: 'Cancelled', expired: 'No longer waiting',
};
function initialValue(f: ElicitField): string | boolean | string[] {
  if (f.type === 'boolean') return f.default === true;
  if (f.type === 'multi') return Array.isArray(f.default) ? f.default : [];
  return f.default !== undefined ? String(f.default) : '';
}
function ElicitInput({ f, value, set, disabled }: { f: ElicitField; value: string | boolean | string[]; set: (v: string | boolean | string[]) => void; disabled: boolean }) {
  const id = `elicit-${f.name}`;
  if (f.type === 'boolean') return <span className="elicit__bool"><Toggle checked={value === true} onChange={(v) => set(v)} label={f.title} disabled={disabled} /><span>{value === true ? 'Yes' : 'No'}</span></span>;
  if (f.type === 'enum') return <Choices value={String(value)} onChange={(e) => set(e.target.value)} disabled={disabled} small aria-label={f.title}>{!f.required && <option value="">None</option>}{f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</Choices>;
  if (f.type === 'multi') {
    const list = Array.isArray(value) ? value : [];
    return <div className="question__choices" role="group" aria-label={f.title}>{f.options?.map((o) => (
      <label key={o.value} className={`question__choice is-check${list.includes(o.value) ? ' is-on' : ''}`}>
        <input type="checkbox" checked={list.includes(o.value)} disabled={disabled} onChange={() => set(list.includes(o.value) ? list.filter((x) => x !== o.value) : [...list, o.value])} /><span>{o.label}</span>
      </label>
    ))}</div>;
  }
  const type = f.type === 'number' || f.type === 'integer' ? 'number' : f.format === 'email' ? 'email' : f.format === 'uri' ? 'url' : f.format === 'date' ? 'date' : f.format === 'date-time' ? 'datetime-local' : 'text';
  return <input id={id} className="text-input" type={type} value={String(value)} onChange={(e) => set(e.target.value)} disabled={disabled} required={f.required}
    {...(f.type === 'integer' ? { step: 1 } : f.type === 'number' ? { step: 'any' } : {})}
    {...(type === 'number' ? { min: f.min, max: f.max } : { minLength: f.min, maxLength: f.max ?? 4000 })} aria-label={f.title} />;
}
function ElicitationCard({ body, row, chatId }: { body: CardOf<'elicitation'>; row: Row; chatId: string }) {
  const { busy, run } = useAction();
  const [error, setError] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string | boolean | string[]>>(() => Object.fromEntries(body.fields.map((f) => [f.name, initialValue(f)])));
  const pending = body.status === 'pending';
  const send = (action: 'accept' | 'decline' | 'cancel', content?: Record<string, unknown>) =>
    run(async () => { setError(null); await api.post(`/chats/${chatId}/rows/${row.seq}/elicit`, { action, ...(content ? { content } : {}) }); }, (m) => setError(m));
  const submit = () => {
    const content: Record<string, unknown> = {};
    for (const f of body.fields) {
      const v = values[f.name];
      if (v === '' || (Array.isArray(v) && !v.length)) continue;
      content[f.name] = f.format === 'date-time' && typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : v;
    }
    void send('accept', content);
  };
  let host = '';
  try { host = body.url ? new URL(body.url).host : ''; } catch { /* shown as is */ }
  return (
    <Shell icon={<ServiceMark id={body.server} kind="server" size={16} />} title={<>{body.server} needs your input</>} tone={pending ? 'attention' : body.status === 'accepted' ? 'done' : 'muted'} aside={<Badge tone={pending ? 'warn' : body.status === 'accepted' ? 'ok' : 'neutral'}>{ELICIT_STATUS[body.status]}</Badge>}>
      <p className="card__text question__text">{body.message}</p>
      {body.tool && <p className="card__fine">Asked while running {body.tool}. Your answer goes only to {body.server}.</p>}
      {pending && body.mode === 'url' && body.url && (
        <>
          <dl className="card__kv"><dt>Site</dt><dd><strong>{host}</strong></dd><dt>Address</dt><dd>{body.url}</dd></dl>
          <div className="card__actions">
            <Button size="sm" variant="agent" busy={busy} icon={<ExternalLink size={13} />} onClick={() => { window.open(body.url, '_blank', 'noopener,noreferrer'); void send('accept'); }}>Open {host}</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void send('decline')}>Decline</Button>
          </div>
        </>
      )}
      {pending && body.mode === 'form' && (
        <form className="elicit" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          {body.fields.map((f) => (
            <div key={f.name} className="elicit__field">
              <label className="field__label" htmlFor={`elicit-${f.name}`}>{f.title}{f.required ? '' : ' (optional)'}</label>
              {f.description && <span className="field__hint">{f.description}</span>}
              <ElicitInput f={f} value={values[f.name]} set={(v) => setValues((x) => ({ ...x, [f.name]: v }))} disabled={busy} />
            </div>
          ))}
          <div className="card__actions">
            <Button size="sm" variant="agent" type="submit" busy={busy}>{body.fields.length ? 'Send' : 'Continue'}</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void send('decline')}>Decline</Button>
          </div>
        </form>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </Shell>
  );
}

// ---------- MCP: a long-running tool as a background task ----------
const TASK_LABEL: Record<CardOf<'mcp_task'>['status'], { label: string; tone: 'agent' | 'warn' | 'ok' | 'error' | 'neutral' }> = {
  working: { label: 'Running', tone: 'agent' }, input_required: { label: 'Needs your input', tone: 'warn' }, completed: { label: 'Finished', tone: 'ok' }, failed: { label: 'Failed', tone: 'error' }, cancelled: { label: 'Cancelled', tone: 'neutral' },
};
function McpTaskCard({ body, row, chatId }: { body: CardOf<'mcp_task'>; row: Row; chatId: string }) {
  const { busy, run } = useAction();
  const [error, setError] = useState<string | null>(null);
  const open = body.status === 'working' || body.status === 'input_required';
  const st = TASK_LABEL[body.status];
  return (
    <Shell icon={<ServiceMark id={body.server} kind="server" size={16} />} title={<>{body.server}: {body.tool}</>} tone={open ? undefined : body.status === 'completed' ? 'done' : 'muted'} aside={<Badge tone={st.tone}>{st.label}</Badge>}>
      {body.statusMessage && open && <p className="card__text">{body.statusMessage}</p>}
      <p className="card__fine">Started {ago(body.startedAt)}{open ? ` · updated ${ago(body.updatedAt)}` : ` · ended ${ago(body.updatedAt)}`}. {open ? 'You can keep chatting; the result comes back here.' : ''}</p>
      {body.resultPreview && <p className="card__answer">{body.resultPreview}</p>}
      {body.error && <Notice tone="error">{body.error}</Notice>}
      {open && <div className="card__actions"><ConfirmButton confirm="Cancel task" busy={busy} onConfirm={() => void run(async () => { setError(null); await api.post(`/chats/${chatId}/rows/${row.seq}/cancel-task`, {}); }, (m) => setError(m))}>Cancel</ConfirmButton></div>}
      {error && <Notice tone="error">{error}</Notice>}
    </Shell>
  );
}

// ---------- instructions the agent drafted for itself ----------
function InstructionsDraftCard({ body, row, chatId, agent }: { body: CardOf<'instructions_draft'>; row: Row; chatId: string; agent: Agent }) {
  const { busy, run } = useAction();
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const pending = body.status === 'pending';
  const act = (action: 'apply' | 'discard') => run(async () => { setError(null); await api.post(`/chats/${chatId}/rows/${row.seq}/instructions`, { action }); }, (m) => setError(m));
  const lines = body.text.split('\n');
  return (
    <Shell icon={<NotebookPen size={16} />} title="Proposed instructions" tone={pending ? 'attention' : body.status === 'applied' ? 'done' : 'muted'} aside={<Badge tone={pending ? 'warn' : body.status === 'applied' ? 'ok' : 'neutral'}>{pending ? 'For you to review' : body.status === 'applied' ? 'Applied' : 'Discarded'}</Badge>}>
      <p className="card__text">{body.summary}</p>
      <pre className="code draft__text">{showAll ? body.text : lines.slice(0, 14).join('\n')}{!showAll && lines.length > 14 ? '\n…' : ''}</pre>
      {lines.length > 14 && <button type="button" className="link-btn" onClick={() => setShowAll((v) => !v)}>{showAll ? 'Show less' : `Show all ${lines.length} lines`}</button>}
      {pending && (
        <div className="card__actions">
          <Button size="sm" variant="agent" busy={busy} onClick={() => void act('apply')}>Apply</Button>
          <Button size="sm" disabled={busy} onClick={() => useStore.getState().openTab(agent.id, 'context')}>Edit in Context</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act('discard')}>Discard</Button>
        </div>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </Shell>
  );
}

// ---------- a settings change an agent proposed ----------
function SettingsChangeCard({ body, row, chatId }: { body: CardOf<'settings_change'>; row: Row; chatId: string }) {
  const { busy, run } = useAction();
  const [error, setError] = useState<string | null>(null);
  const setView = useStore((s) => s.setView);
  const proposer = useStore((s) => s.agents.find((a) => a.id === body.agentId));
  const pending = body.status === 'pending';
  const act = (action: 'apply' | 'discard') => run(async () => { setError(null); await api.post(`/chats/${chatId}/rows/${row.seq}/settings-change`, { action }); }, (m) => setError(m));
  return (
    <Shell icon={<SlidersHorizontal size={16} />} title={body.title} tone={pending ? 'attention' : body.status === 'applied' ? 'done' : 'muted'} aside={<Badge tone={pending ? 'warn' : body.status === 'applied' ? 'ok' : 'neutral'}>{pending ? 'For you to review' : body.status === 'applied' ? 'Applied' : 'Discarded'}</Badge>}>
      {body.summary && <p className="card__text">{body.summary}</p>}
      <dl className="card__kv">
        {body.lines.map((l) => (
          <div key={l.label} style={{ display: 'contents' }}>
            <dt>{l.label}</dt>
            <dd><span className="settings-change__before">{l.before}</span> → <strong>{l.after}</strong></dd>
          </div>
        ))}
      </dl>
      {pending && body.elevates && <Notice tone="warn">This lets {proposer?.name ?? 'an agent'} do more without asking you first. Nothing changes until you apply it.</Notice>}
      {pending && (
        <div className="card__actions">
          <Button size="sm" variant="agent" busy={busy} onClick={() => void act('apply')}>Apply</Button>
          <Button size="sm" disabled={busy} onClick={() => setView('settings', body.tab)}>Open in Settings</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act('discard')}>Discard</Button>
        </div>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </Shell>
  );
}
