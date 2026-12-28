import { Choices } from '../components/Choices';
import { ServiceMark, TriggerTypeIcon, webhookIcon } from '../components/ServiceMark';
import { eventTriggerService } from '../lib/serviceMarks';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { CalendarClock, Eye, ListChecks, Play, Plus, ArrowRight, Target, Zap, Copy, RefreshCw, ShieldCheck } from 'lucide-react';
import type { EventRoutine, EventRoutineRun, EventRoutineTrigger, Routine, RoutineRun, WebhookProvider, WebhookProviderInfo } from '@shared/types';
import { api, errorText } from '../lib/api';
import { ago, dateTime, until } from '../lib/format';
import { useAction, useLoad } from '../lib/hooks';
import { useStore } from '../store';
import { AgentAvatar } from '../avatar/AgentAvatar';
import { Async, Badge, Button, ConfirmButton, EmbeddedPage, Empty, Field, Notice, Page, Toggle } from '../components/ui';
import { RoomIntro, Discuss } from '../components/Rooms';
import { Goals } from './Goals';
import { PlaybooksPanel } from './PlaybooksPanel';
import { WatchersPanel } from './WatchersPanel';

interface RoutineList { routines: Routine[]; errors: { agentId: string; error: string }[] }
interface ComposioPollResult { checkedToolkits: string[]; emitted: number; seeded: number; skipped?: string; errors: string[]; at: number }
interface EventRoutineList {
  routines: EventRoutine[];
  triggers: EventRoutineTrigger[];
  webhookProviders?: WebhookProviderInfo[];
  composioPoller?: { running: boolean; lastResult: ComposioPollResult | null };
}

const DEFAULT_WEBHOOK_PROVIDERS: WebhookProviderInfo[] = [
  { id: 'generic', label: 'Generic webhook', signatureHeader: 'X-Webhook-Signature / X-Webhook-Secret', filterKey: 'source', filterPlaceholder: 'Source or event filter (optional, comma-separated)', setupHint: 'POST JSON or text to this URL. Optional secret checks X-Webhook-Signature (sha256 HMAC) or X-Webhook-Secret.' },
  { id: 'github', label: 'GitHub', signatureHeader: 'X-Hub-Signature-256', filterKey: 'event', filterPlaceholder: 'e.g. pull_request.opened, issues.opened, push', setupHint: 'Add as a GitHub repo/org Webhook (application/json). Paste the same secret here to verify X-Hub-Signature-256.' },
  { id: 'slack', label: 'Slack Events API', signatureHeader: 'X-Slack-Signature', filterKey: 'event', filterPlaceholder: 'e.g. app_mention, message', setupHint: 'Paste into Slack App → Event Subscriptions Request URL (url_verification handled automatically). Use Slack Signing Secret.' },
  { id: 'linear', label: 'Linear', signatureHeader: 'Linear-Signature', filterKey: 'event', filterPlaceholder: 'e.g. Issue.create, Issue.update, Comment.create', setupHint: 'Add in Linear Settings → API → Webhooks. Paste the Linear signing secret to verify Linear-Signature.' },
  { id: 'stripe', label: 'Stripe', signatureHeader: 'Stripe-Signature', filterKey: 'event', filterPlaceholder: 'e.g. invoice.paid, checkout.session.completed', setupHint: 'Add in Stripe Developers → Webhooks. Paste the whsec_ signing secret to verify Stripe-Signature.' },
  { id: 'sentry', label: 'Sentry', signatureHeader: 'Sentry-Hook-Signature', filterKey: 'event', filterPlaceholder: 'e.g. issue.created, event_alert.triggered', setupHint: 'Add as a Sentry Internal Integration webhook. Paste the client secret to verify Sentry-Hook-Signature.' },
];

const TRIGGER_META: Record<EventRoutineTrigger, { label: string; filterKey: string; filterLabel: string; filterPlaceholder: string; hasWebhook?: boolean }> = {
  webhook: { label: 'Webhook', filterKey: 'source', filterLabel: 'Event / source filter (optional)', filterPlaceholder: 'e.g. github or stripe', hasWebhook: true },
  vault_change: { label: 'Vault Note Change', filterKey: 'pathPrefix', filterLabel: 'Path prefix (optional)', filterPlaceholder: 'e.g. Projects/ or Daily/' },
  feed_match: { label: 'Feed Match', filterKey: 'keyword', filterLabel: 'Keyword filter (optional)', filterPlaceholder: 'e.g. anthropic, swift' },
  run_completed: { label: 'Agent Run Completed', filterKey: 'agentId', filterLabel: 'Source agent ID (optional)', filterPlaceholder: 'Leave empty for any agent' },
  task_completed: { label: 'Task Completed', filterKey: 'keyword', filterLabel: 'Title keyword (optional)', filterPlaceholder: 'e.g. deploy or audit' },
  librarian_proposal: { label: 'Librarian Proposal', filterKey: 'keyword', filterLabel: 'Keyword filter (optional)', filterPlaceholder: 'Leave empty for all proposals' },
  composio_event: { label: 'Connected App (Composio)', filterKey: 'toolkit', filterLabel: 'App / toolkit filter (optional)', filterPlaceholder: 'e.g. gmail, googlecalendar (polls every 2m + webhook)', hasWebhook: true },
};

const ALL_TRIGGERS: EventRoutineTrigger[] = ['webhook', 'vault_change', 'feed_match', 'run_completed', 'task_completed', 'librarian_proposal', 'composio_event'];

function getProviderInfo(id: WebhookProvider | undefined, providers?: WebhookProviderInfo[]): WebhookProviderInfo {
  const list = providers?.length ? providers : DEFAULT_WEBHOOK_PROVIDERS;
  return list.find((p) => p.id === id) ?? list[0]!;
}

function guessConversionDefaults(r: Routine): { triggerType: EventRoutineTrigger; webhookProvider: WebhookProvider; filterVal: string; looksLikePolling: boolean; hint: string } {
  const text = `${r.name} ${r.prompt}`.toLowerCase();
  const sched = `${r.schedule} ${r.scheduleDisplay ?? ''}`.toLowerCase();
  const frequent = /\bevery\s+\d+\s*(m|min|minute|minutes|h|hr|hour)\b|\*\/\d+/.test(sched)
    || /\b(check|poll|watch|monitor)\b.*\b(new|incoming|unread|latest|mention|pr|pull request|issue|webhook|alert|error|payment|invoice|email|inbox|calendar)\b/.test(text);
  if (/\b(gmail|email|inbox|mail|calendar|google\s*calendar)\b/.test(text)) {
    const isCal = /\bcalendar\b/.test(text) && !/\b(gmail|email|inbox)\b/.test(text);
    return { triggerType: 'composio_event', webhookProvider: 'generic', filterVal: isCal ? 'googlecalendar' : 'gmail', looksLikePolling: frequent, hint: isCal ? 'Google Calendar trigger' : 'Gmail event trigger' };
  }
  if (/\b(github|pull request|\bpr\b|commit|repo)\b/.test(text)) {
    return { triggerType: 'webhook', webhookProvider: 'github', filterVal: '', looksLikePolling: frequent, hint: 'GitHub webhook' };
  }
  if (/\bslack\b/.test(text)) {
    return { triggerType: 'webhook', webhookProvider: 'slack', filterVal: '', looksLikePolling: frequent, hint: 'Slack Events webhook' };
  }
  if (/\blinear\b/.test(text)) {
    return { triggerType: 'webhook', webhookProvider: 'linear', filterVal: '', looksLikePolling: frequent, hint: 'Linear webhook' };
  }
  if (/\bstripe\b|\b(invoice|payment|checkout|subscription)\b/.test(text)) {
    return { triggerType: 'webhook', webhookProvider: 'stripe', filterVal: '', looksLikePolling: frequent, hint: 'Stripe webhook' };
  }
  if (/\bsentry\b/.test(text)) {
    return { triggerType: 'webhook', webhookProvider: 'sentry', filterVal: '', looksLikePolling: frequent, hint: 'Sentry webhook' };
  }
  if (/\b(vault|obsidian|note)\b/.test(text)) {
    return { triggerType: 'vault_change', webhookProvider: 'generic', filterVal: '', looksLikePolling: frequent, hint: 'Vault change trigger' };
  }
  return { triggerType: 'webhook', webhookProvider: 'generic', filterVal: '', looksLikePolling: frequent, hint: 'event trigger' };
}

const failed = (r: Routine) => !!r.lastError || ['error', 'failed', 'interrupted', 'blocked_config', 'delivery_failed'].includes(r.lastStatus ?? '');
const formatStatus = (s: string) => s === 'ok' ? 'Completed' : s.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
const formatters = new Map<string, Intl.DateTimeFormat>();
function fmtInTz(t: number, tz: string, kind: 'full' | 'hm' = 'full') {
  const key = `${kind}:${tz}`;
  let f = formatters.get(key);
  if (!f) {
    f = kind === 'hm'
      ? new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: tz })
      : new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });
    formatters.set(key, f);
  }
  return f.format(t);
}

/** Run now was accepted, and Hermes has not started it yet. */
const runPending = (r: Routine) => r.enabled && !r.execution && !!r.manualRunPending;

export function Routines({ onBack }: { onBack?: () => void }) {
  const agents = useStore((s) => s.agents), approvals = useStore((s) => s.approvals), tz = useStore((s) => s.config?.timezone ?? 'Europe/London');
  const list = useLoad(() => api.get<RoutineList>('/routines'), [], ['routines']);
  const events = useLoad(() => api.get<EventRoutineList>('/event-routines'), [], ['routines']);
  const [mode, setMode] = useState<'scheduled' | 'events' | 'watchers' | 'goals' | 'playbooks'>('scheduled');
  const [adding, setAdding] = useState(false);
  const [quickPrompt, setQuickPrompt] = useState('');
  const [quickAgent, setQuickAgent] = useState('');
  const [quickBusy, setQuickBusy] = useState(false);
  const [quickMsg, setQuickMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [pollingApps, setPollingApps] = useState(false);
  const [pollMsg, setPollMsg] = useState<string | null>(null);
  const loadingRef = useRef(list.loading);
  loadingRef.current = mode === 'scheduled' ? list.loading : events.loading;
  const hasActiveRoutine = (list.data?.routines ?? []).some((r) => !!r.execution || runPending(r));
  useEffect(() => {
    if (mode !== 'scheduled' || !hasActiveRoutine) return;
    const t = setInterval(() => {
      if (!document.hidden && !loadingRef.current) {
        list.reload();
      }
    }, 2500);
    return () => clearInterval(t);
  }, [list.reload, mode, hasActiveRoutine]);

  const providers = events.data?.webhookProviders?.length ? events.data.webhookProviders : DEFAULT_WEBHOOK_PROVIDERS;
  const eventCount = events.data?.routines.length ?? 0;
  const hasComposioTrigger = (events.data?.routines ?? []).some((r) => r.triggerType === 'composio_event');
  const pollNow = async () => {
    setPollingApps(true);
    setPollMsg(null);
    try {
      const res = await api.post<ComposioPollResult>('/event-routines/poll-composio', {});
      if (res.skipped) {
        setPollMsg(res.skipped === 'not_configured' ? 'Composio is not configured yet (add key in Settings → Platform).' : `Skipped: ${formatStatus(res.skipped)}.`);
      } else {
        const tk = res.checkedToolkits.length ? res.checkedToolkits.join(', ') : 'no connected Gmail/Calendar toolkits';
        setPollMsg(`Checked ${tk} · ${res.emitted} triggered${res.seeded ? ` · ${res.seeded} existing items seeded` : ''}${res.errors.length ? ` · ${res.errors.length} ${res.errors.length === 1 ? 'error' : 'errors'}` : ''}.`);
      }
      events.reload();
    } catch (e) {
      setPollMsg(errorText(e));
    } finally {
      setPollingApps(false);
    }
  };

  const handleConverted = () => {
    list.reload();
    events.reload();
    setMode('events');
    setAdding(false);
  };

  const createQuickAutomation = async (e: FormEvent) => {
    e.preventDefault();
    if (!quickPrompt.trim() || quickBusy) return;
    setQuickBusy(true);
    setQuickMsg(null);
    try {
      const res = await api.post<{ kind: 'scheduled' | 'watcher' | 'goal'; summary: string }>('/automations/from-prompt', {
        description: quickPrompt.trim(),
        agentId: quickAgent || agents.find((a) => a.isMain)?.id || agents[0]?.id,
      });
      setQuickPrompt('');
      setQuickMsg({ tone: 'ok', text: res.summary });
      list.reload();
      events.reload();
      if (res.kind === 'watcher') setMode('watchers');
      else if (res.kind === 'goal') setMode('goals');
      else setMode('scheduled');
    } catch (err) {
      setQuickMsg({ tone: 'error', text: errorText(err) });
    } finally {
      setQuickBusy(false);
    }
  };

  return (
    <Page
      title="Automations"
      subtitle="Describe what you want automated — schedules, triggers, web watchers, ongoing goals, and playbooks in one place"
      onBack={onBack}
      actions={
        <div className="row">
          <div className="autonomy-seg" role="group" aria-label="Automation type">
            <button type="button" className={mode === 'scheduled' ? 'is-on' : ''} onClick={() => { setMode('scheduled'); setAdding(false); }}><CalendarClock size={13} aria-hidden />Scheduled</button>
            <button type="button" className={mode === 'events' ? 'is-on' : ''} onClick={() => { setMode('events'); setAdding(false); }}><Zap size={13} aria-hidden />Events{eventCount ? ` (${eventCount})` : ''}</button>
            <button type="button" className={mode === 'watchers' ? 'is-on' : ''} onClick={() => { setMode('watchers'); setAdding(false); }}><Eye size={13} aria-hidden />Watchers</button>
            <button type="button" className={mode === 'goals' ? 'is-on' : ''} onClick={() => { setMode('goals'); setAdding(false); }}><Target size={13} aria-hidden />Goals</button>
            <button type="button" className={mode === 'playbooks' ? 'is-on' : ''} onClick={() => { setMode('playbooks'); setAdding(false); }}><ListChecks size={13} aria-hidden />Playbooks</button>
          </div>
          {mode === 'events' && hasComposioTrigger && (
            <Button size="sm" busy={pollingApps} onClick={() => void pollNow()}>Check apps</Button>
          )}
          {mode !== 'playbooks' && mode !== 'watchers' && mode !== 'goals' && (
            <Button size="sm" variant="primary" icon={adding ? undefined : <Plus size={14} />} onClick={() => setAdding(!adding)}>
              {adding ? 'Close' : mode === 'scheduled' ? 'New routine' : 'New trigger'}
            </Button>
          )}
        </div>
      }
    >
      <div className="room room-routines">
        <form
          onSubmit={(e) => void createQuickAutomation(e)}
          className="clean-composer"
          style={{ marginBottom: 14, display: 'flex', flexDirection: 'column', gap: 8 }}
        >
          <div className="clean-kicker"># Describe an automation in plain English</div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <input
              type="text"
              className="text-input"
              value={quickPrompt}
              onChange={(e) => setQuickPrompt(e.target.value)}
              placeholder='e.g. "Every weekday at 8am check my inbox and calendar" or "Watch https://… for price drops"'
              style={{ flex: '1 1 320px' }}
            />
            {agents.length > 1 && (
              <Choices
                value={quickAgent || agents.find((a) => a.isMain)?.id || agents[0]?.id || ''}
                onChange={(e) => setQuickAgent(e.target.value)}
              >
                {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </Choices>
            )}
            <Button type="submit" variant="primary" size="sm" busy={quickBusy} disabled={!quickPrompt.trim()}>
              <Zap size={13} /> Automate
            </Button>
          </div>
          {quickMsg && <Notice tone={quickMsg.tone}>{quickMsg.text}</Notice>}
        </form>

        {mode === 'watchers' ? (
          <WatchersPanel />
        ) : mode === 'goals' ? (
          <EmbeddedPage.Provider value><Goals /></EmbeddedPage.Provider>
        ) : mode === 'playbooks' ? (
          <PlaybooksPanel />
        ) : mode === 'scheduled' ? (
          <>
            <RoomIntro eyebrow={tz.replace('/', ' / ')} title="Your day, in motion">Scheduled work has a place. So does anything that needs you.</RoomIntro>
            {adding && <RoutineForm onDone={() => { setAdding(false); list.reload(); }} />}
            {!!approvals.length && (
              <Notice tone="warn" action={<Button onClick={() => useStore.getState().setView('settings', 'permissions')}>Review permissions</Button>}>
                {approvals.length} pending approval{approvals.length === 1 ? '' : 's'} across your agents. Open the requesting conversation below to review the exact action.
                {approvals.map((a) => <Button key={a.id} size="sm" onClick={() => void useStore.getState().openChat(a.agentId, a.chatId)}>Open request</Button>)}
              </Notice>
            )}
            <Async state={list}>
              {({ routines, errors }) => {
                const live = routines.filter((r) => r.execution);
                const scheduled = routines.filter((r) => !r.execution && r.enabled).sort((a, b) => (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity));
                const paused = routines.filter((r) => !r.execution && !r.enabled);
                return (
                  <>
                    {errors.map((e) => <Notice key={e.agentId} tone="warn" action={<Button onClick={list.reload}>Retry</Button>}>{agents.find((a) => a.id === e.agentId)?.name}: schedule unavailable. {e.error}</Notice>)}
                    {!routines.length ? (
                      <Empty icon={<CalendarClock size={32} />} title="No routines yet" action={<Button onClick={() => setAdding(true)}>Plan a routine</Button>}>
                        Turn a regular request into a schedule. Your agent keeps the same permissions and asks when approval is needed.
                      </Empty>
                    ) : (
                      <>
                        <section className="routine-live">
                          <span className="room-kicker">Right now</span>
                          {live.length ? (
                            <>
                              <h3>Work in progress</h3>
                              {live.map((r) => <RoutineEntry key={`${r.agentId}:${r.id}`} routine={r} tz={tz} reload={list.reload} providers={providers} onConverted={handleConverted} />)}
                            </>
                          ) : (
                            <div className="routine-quiet">
                              <CalendarClock size={26} />
                              <div>
                                <h3>No routines running</h3>
                                <p>{scheduled[0]?.nextRunAt ? `Next: ${scheduled[0].name}, ${fmtInTz(scheduled[0].nextRunAt, tz)}` : 'Your schedules are resting.'}</p>
                              </div>
                            </div>
                          )}
                        </section>
                        <div className="routine-timeline">
                          <div className="room-kicker">Coming up · {tz}</div>
                          {scheduled.map((r, i) => (
                            <div className="routine-slot" key={`${r.agentId}:${r.id}`}>
                              <div className="routine-time">
                                {r.nextRunAt ? <><b>{fmtInTz(r.nextRunAt, tz, 'hm')}</b><span>{fmtInTz(r.nextRunAt, tz).split(',')[0]}</span></> : <b>Unscheduled</b>}
                                {i === 0 && <small>UP NEXT</small>}
                              </div>
                              <RoutineEntry routine={r} tz={tz} reload={list.reload} providers={providers} onConverted={handleConverted} />
                            </div>
                          ))}
                        </div>
                        {!!paused.length && <section className="routine-paused"><h3>On hold</h3>{paused.map((r) => <RoutineEntry key={`${r.agentId}:${r.id}`} routine={r} tz={tz} reload={list.reload} providers={providers} onConverted={handleConverted} />)}</section>}
                      </>
                    )}
                  </>
                );
              }}
            </Async>
          </>
        ) : (
          <>
            <RoomIntro eyebrow="EVENT-DRIVEN AUTOMATION" title="React when things happen">
              Fire agents immediately on verified webhooks, vault edits, feed matches, or connected apps.
            </RoomIntro>
            {pollMsg && <Notice tone="info">{pollMsg}</Notice>}
            {adding && <EventRoutineForm providers={providers} onDone={() => { setAdding(false); events.reload(); }} onCancel={() => setAdding(false)} />}
            <Async state={events}>
              {({ routines }) => !routines.length ? (
                <Empty icon={<Zap size={32} />} title="No event triggers yet" action={<Button onClick={() => setAdding(true)}>Create event trigger</Button>}>
                  Create a verified webhook or internal trigger so your agent reacts immediately without waiting for a schedule.
                </Empty>
              ) : (
                <ul className="compact-list">
                  {routines.map((r) => <EventRoutineEntry key={r.id} routine={r} providers={providers} reload={events.reload} onPollApps={pollNow} pollingApps={pollingApps} />)}
                </ul>
              )}
            </Async>
          </>
        )}
      </div>
    </Page>
  );
}

function RoutineForm({ routine: r, onDone }: { routine?: Routine; onDone: () => void }) {
  const agents = useStore((s) => s.agents), tz = useStore((s) => s.config?.timezone ?? 'Europe/London');
  const [f, setF] = useState({ agentId: r?.agentId ?? '', name: r?.name ?? '', schedule: r?.schedule ?? '0 8 * * *', prompt: r?.prompt ?? '', continuity: r?.continuity ?? false });
  const act = useAction();
  const [error, setError] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      if (r) await api.patch(`/routines/${r.id}?agentId=${r.agentId}`, f);
      else await api.post('/routines', { ...f, agentId: f.agentId || agents.find((a) => a.isMain)?.id });
      onDone();
    }, setError);
  };
  return (
    <form className="clean-composer" onSubmit={submit}>
      <div className="clean-kicker">{r ? '# Edit routine' : '# New routine'}</div>
      <div className="grid2">
        <Field label="Name"><input className="text-input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required maxLength={80} placeholder="Morning brief" /></Field>
        <Field label="Agent">
          <Choices disabled={!!r} value={f.agentId} onChange={(e) => setF({ ...f, agentId: e.target.value })}>
            <option value="">Main agent</option>
            {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </Choices>
        </Field>
      </div>
      <Field label="When" hint={`${tz}. Use cron (0 8 * * *) or an interval (every 2h).`}>
        <input className="text-input" value={f.schedule} onChange={(e) => setF({ ...f, schedule: e.target.value })} required maxLength={120} />
      </Field>
      <Field label="What to do">
        <textarea className="text-input text-area" value={f.prompt} onChange={(e) => setF({ ...f, prompt: e.target.value })} rows={3} maxLength={5000} required />
      </Field>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="compact-row__foot">
        <Toggle checked={f.continuity} onChange={(v) => setF({ ...f, continuity: v })} label={f.continuity ? 'Continuity on' : 'Continuity off'} />
        <Button size="sm" type="submit" busy={act.busy} variant="primary">{r ? 'Save routine' : 'Create routine'}</Button>
      </div>
    </form>
  );
}

function EventRoutineForm({ routine: r, providers, onDone, onCancel }: { routine?: EventRoutine; providers: WebhookProviderInfo[]; onDone: () => void; onCancel?: () => void }) {
  const agents = useStore((s) => s.agents);
  const initialTrigger: EventRoutineTrigger = r?.triggerType ?? 'webhook';
  const initialProvider: WebhookProvider = r?.webhookProvider ?? 'generic';
  const initialFilterKey = initialTrigger === 'webhook'
    ? getProviderInfo(initialProvider, providers).filterKey
    : TRIGGER_META[initialTrigger].filterKey;
  const initialFilter = r?.filter?.[initialFilterKey] ?? r?.filter?.event ?? r?.filter?.source ?? '';

  const [name, setName] = useState(r?.name ?? '');
  const [agentId, setAgentId] = useState(r?.agentId ?? '');
  const [triggerType, setTriggerType] = useState<EventRoutineTrigger>(initialTrigger);
  const [webhookProvider, setWebhookProvider] = useState<WebhookProvider>(initialProvider);
  const [webhookSecret, setWebhookSecret] = useState('');
  const [clearWebhookSecret, setClearWebhookSecret] = useState(false);
  const [filterVal, setFilterVal] = useState(initialFilter);
  const [cooldownSec, setCooldownSec] = useState(String(r?.cooldownSec ?? 60));
  const [prompt, setPrompt] = useState(r?.prompt ?? '');
  const [showAdvanced, setShowAdvanced] = useState(Boolean(initialFilter || r?.hasWebhookSecret || (r && r.cooldownSec !== 60)));
  const act = useAction();
  const [error, setError] = useState('');
  const meta = TRIGGER_META[triggerType];
  const pInfo = getProviderInfo(webhookProvider, providers);
  const activeFilterKey = triggerType === 'webhook' ? pInfo.filterKey : meta.filterKey;
  const activeFilterLabel = triggerType === 'webhook'
    ? (pInfo.filterKey === 'event' ? `${pInfo.label} event filter` : 'Source filter')
    : meta.filterLabel;
  const activeFilterPlaceholder = triggerType === 'webhook' ? pInfo.filterPlaceholder : meta.filterPlaceholder;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      const filter = filterVal.trim() ? { [activeFilterKey]: filterVal.trim() } : {};
      const cd = Math.max(0, Math.min(86400, Number(cooldownSec) || 0));
      const payload: Record<string, unknown> = {
        name,
        triggerType,
        filter,
        cooldownSec: cd,
        prompt,
        ...(triggerType === 'webhook' ? { webhookProvider } : {}),
        ...(triggerType === 'webhook' && webhookSecret.trim() ? { webhookSecret: webhookSecret.trim() } : {}),
        ...(r && clearWebhookSecret ? { clearWebhookSecret: true } : {}),
      };
      if (r) {
        await api.patch(`/event-routines/${r.id}`, payload);
      } else {
        await api.post('/event-routines', { ...payload, agentId: agentId || agents.find((a) => a.isMain)?.id });
      }
      onDone();
    }, setError);
  };

  return (
    <form className="clean-composer" onSubmit={submit}>
      <div className="clean-kicker">{r ? '# Edit event trigger' : '# New event trigger'}</div>
      <div className="grid2">
        <Field label="Name"><input className="text-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Triage new GitHub PRs" required maxLength={120} /></Field>
        <Field label="Agent">
          <Choices disabled={!!r} value={agentId} onChange={(e) => setAgentId(e.target.value)}>
            <option value="">Main agent</option>
            {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </Choices>
        </Field>
      </div>
      <div className={triggerType === 'webhook' ? 'grid2' : undefined}>
        <Field label="Source">
          <Choices value={triggerType} onChange={(e) => {
            const next = e.target.value as EventRoutineTrigger;
            setTriggerType(next);
            const nextKey = next === 'webhook' ? getProviderInfo(webhookProvider, providers).filterKey : TRIGGER_META[next].filterKey;
            setFilterVal(r?.triggerType === next ? (r.filter?.[nextKey] ?? '') : '');
          }}>
            {ALL_TRIGGERS.map((t) => <option key={t} value={t}>{TRIGGER_META[t].label}</option>)}
          </Choices>
        </Field>
        {triggerType === 'webhook' && (
          <Field label="Webhook provider">
            <Choices icon={webhookIcon} value={webhookProvider} onChange={(e) => setWebhookProvider(e.target.value as WebhookProvider)}>
              {providers.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </Choices>
          </Field>
        )}
      </div>
      <Field label="What should the agent do?">
        <textarea className="text-input text-area" value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={3} maxLength={8000} placeholder="Inspect the event payload and summarize next steps." required />
      </Field>

      {showAdvanced && (
        <div className="grid3">
          <Field label={activeFilterLabel}>
            <input className="text-input" value={filterVal} onChange={(e) => setFilterVal(e.target.value)} placeholder={activeFilterPlaceholder} maxLength={200} />
          </Field>
          {triggerType === 'webhook' && (
            <Field label={`Signing secret (${pInfo.signatureHeader})`}>
              <div className="row">
                <input
                  className="text-input"
                  type="password"
                  value={webhookSecret}
                  disabled={clearWebhookSecret}
                  onChange={(e) => setWebhookSecret(e.target.value)}
                  placeholder={r?.hasWebhookSecret ? (clearWebhookSecret ? 'Will clear on save' : 'Stored — enter to rotate') : 'Optional HMAC secret'}
                  autoComplete="new-password"
                  maxLength={512}
                />
                {r?.hasWebhookSecret && (
                  <Button size="sm" variant="ghost" type="button" onClick={() => { setClearWebhookSecret(!clearWebhookSecret); setWebhookSecret(''); }}>
                    {clearWebhookSecret ? 'Keep' : 'Clear'}
                  </Button>
                )}
              </div>
            </Field>
          )}
          <Field label="Cooldown (sec)">
            <input className="text-input" type="number" min={0} max={86400} value={cooldownSec} onChange={(e) => setCooldownSec(e.target.value)} />
          </Field>
        </div>
      )}

      {error && <Notice tone="error">{error}</Notice>}
      <div className="compact-row__foot">
        <Button size="sm" variant="ghost" type="button" onClick={() => setShowAdvanced((x) => !x)}>
          {showAdvanced ? '− Hide advanced' : '+ Advanced (filter, signature, cooldown)'}
        </Button>
        <div className="row">
          {onCancel && <Button size="sm" variant="ghost" type="button" onClick={onCancel}>Cancel</Button>}
          <Button size="sm" type="submit" busy={act.busy} variant="primary">{r ? 'Save trigger' : 'Create trigger'}</Button>
        </div>
      </div>
    </form>
  );
}

function ConvertRoutineForm({
  routine: r,
  providers,
  onCancel,
  onConverted,
}: {
  routine: Routine;
  providers: WebhookProviderInfo[];
  onCancel: () => void;
  onConverted: () => void;
}) {
  const defaults = guessConversionDefaults(r);
  const [triggerType, setTriggerType] = useState<EventRoutineTrigger>(defaults.triggerType);
  const [webhookProvider, setWebhookProvider] = useState<WebhookProvider>(defaults.webhookProvider);
  const [webhookSecret, setWebhookSecret] = useState('');
  const [filterVal, setFilterVal] = useState(defaults.filterVal);
  const [cooldownSec, setCooldownSec] = useState('60');
  const [originalAction, setOriginalAction] = useState<'pause' | 'delete' | 'keep'>('pause');
  const [showAdvanced, setShowAdvanced] = useState(Boolean(defaults.filterVal));
  const [error, setError] = useState('');
  const act = useAction();

  const meta = TRIGGER_META[triggerType];
  const pInfo = getProviderInfo(webhookProvider, providers);
  const activeFilterKey = triggerType === 'webhook' ? pInfo.filterKey : meta.filterKey;
  const activeFilterPlaceholder = triggerType === 'webhook' ? pInfo.filterPlaceholder : meta.filterPlaceholder;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      const filter = filterVal.trim() ? { [activeFilterKey]: filterVal.trim() } : {};
      const cd = Math.max(0, Math.min(86400, Number(cooldownSec) || 0));
      await api.post(`/routines/${r.id}/convert-to-event?agentId=${encodeURIComponent(r.agentId)}`, {
        triggerType,
        webhookProvider: triggerType === 'webhook' ? webhookProvider : 'generic',
        ...(triggerType === 'webhook' && webhookSecret.trim() ? { webhookSecret: webhookSecret.trim() } : {}),
        filter,
        cooldownSec: cd,
        originalAction,
      });
      useStore.getState().notify(
        originalAction === 'delete'
          ? `Converted "${r.name}" to an event trigger and deleted the old schedule.`
          : originalAction === 'pause'
            ? `Converted "${r.name}" to an event trigger and paused the old schedule.`
            : `Created an event trigger from "${r.name}" (original schedule kept active).`,
      );
      onConverted();
    }, setError);
  };

  return (
    <form className="clean-composer" onSubmit={submit}>
      <div className="clean-kicker"># Convert to event trigger</div>
      <div className="grid3">
        <Field label="Source">
          <Choices value={triggerType} onChange={(e) => { setTriggerType(e.target.value as EventRoutineTrigger); setFilterVal(''); }}>
            {ALL_TRIGGERS.map((t) => <option key={t} value={t}>{TRIGGER_META[t].label}</option>)}
          </Choices>
        </Field>
        {triggerType === 'webhook' && (
          <Field label="Webhook provider">
            <Choices icon={webhookIcon} value={webhookProvider} onChange={(e) => setWebhookProvider(e.target.value as WebhookProvider)}>
              {providers.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </Choices>
          </Field>
        )}
        <Field label="Original schedule">
          <Choices value={originalAction} onChange={(e) => setOriginalAction(e.target.value as 'pause' | 'delete' | 'keep')}>
            <option value="pause">Pause original</option>
            <option value="delete">Delete original</option>
            <option value="keep">Keep both</option>
          </Choices>
        </Field>
      </div>

      {showAdvanced && (
        <div className="grid3">
          <Field label={triggerType === 'webhook' ? `${pInfo.label} filter` : meta.filterLabel}>
            <input className="text-input" value={filterVal} onChange={(e) => setFilterVal(e.target.value)} placeholder={activeFilterPlaceholder} maxLength={200} />
          </Field>
          {triggerType === 'webhook' && (
            <Field label={`Signing secret (${pInfo.signatureHeader})`}>
              <input className="text-input" type="password" value={webhookSecret} onChange={(e) => setWebhookSecret(e.target.value)} placeholder="Optional secret" autoComplete="new-password" maxLength={512} />
            </Field>
          )}
          <Field label="Cooldown (sec)">
            <input className="text-input" type="number" min={0} max={86400} value={cooldownSec} onChange={(e) => setCooldownSec(e.target.value)} />
          </Field>
        </div>
      )}

      {error && <Notice tone="error">{error}</Notice>}
      <div className="compact-row__foot">
        <Button size="sm" variant="ghost" type="button" onClick={() => setShowAdvanced((x) => !x)}>
          {showAdvanced ? '− Hide options' : '+ Filter, signature & cooldown'}
        </Button>
        <div className="row">
          <Button size="sm" type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
          <Button size="sm" type="submit" busy={act.busy} variant="primary" icon={<Zap size={13} />}>Convert</Button>
        </div>
      </div>
    </form>
  );
}

function EventRoutineEntry({
  routine: r,
  providers,
  reload,
  onPollApps,
  pollingApps,
}: {
  routine: EventRoutine;
  providers: WebhookProviderInfo[];
  reload: () => void;
  onPollApps: () => Promise<void>;
  pollingApps: boolean;
}) {
  const agent = useStore((s) => s.agents.find((a) => a.id === r.agentId));
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const act = useAction();
  const runs = useLoad(
    () => (open && showHistory) ? api.get<EventRoutineRun[]>(`/event-routines/${r.id}/runs`) : Promise.resolve<EventRoutineRun[]>([]),
    [open, showHistory, r.id, r.lastFiredAt, r.fireCount],
    ['routines'],
  );
  const meta = TRIGGER_META[r.triggerType];
  const pInfo = r.triggerType === 'webhook' ? getProviderInfo(r.webhookProvider, providers) : null;
  const fullWebhookUrl = r.webhookPath ? `${window.location.origin}${r.webhookPath}` : null;
  const filterEntries = Object.entries(r.filter || {}).filter(([, v]) => !!v);
  const sourceBadge = pInfo && pInfo.id !== 'generic' ? pInfo.label : (meta?.label ?? r.triggerType);

  const copyWebhook = () => {
    if (!fullWebhookUrl) return;
    void navigator.clipboard.writeText(fullWebhookUrl).then(() => {
      useStore.getState().notify('Webhook URL copied to clipboard.');
    });
  };

  return (
    <li className="compact-row">
      <div className="compact-row__head compact-row__head--clickable" onClick={() => setOpen((x) => !x)}>
        <div className="compact-row__main">
          <div className="compact-row__title">
            <span>{r.name}</span>
            <Badge>
              {(() => {
                const svc = eventTriggerService(r.triggerType, r.webhookProvider, r.filter);
                return svc
                  ? <ServiceMark id={svc} kind={r.triggerType === 'webhook' ? 'webhook' : 'service'} size={14} />
                  : <TriggerTypeIcon triggerType={r.triggerType} size={13} />;
              })()}
              {sourceBadge}
            </Badge>
            {r.triggerType === 'webhook' && r.hasWebhookSecret && <Badge tone="ok"><ShieldCheck size={11} /> Signed</Badge>}
            {!r.enabled && <Badge>Paused</Badge>}
          </div>
          <div className="compact-row__meta">
            <span>{agent?.name ?? 'Removed agent'}</span>
            {filterEntries.length > 0 && <><span>·</span><span>{filterEntries.map(([, v]) => v).join(', ')}</span></>}
            <span>·</span>
            <span>{r.fireCount} {r.fireCount === 1 ? 'fire' : 'fires'}{r.lastFiredAt ? ` · ${ago(r.lastFiredAt)}` : ''}</span>
          </div>
        </div>
        <div className="compact-row__right" onClick={(e) => e.stopPropagation()}>
          {fullWebhookUrl && (
            <Button size="sm" variant="ghost" icon={<Copy size={12} />} onClick={copyWebhook}>Copy URL</Button>
          )}
          {r.triggerType === 'composio_event' && (
            <Button size="sm" variant="ghost" busy={pollingApps} onClick={() => void onPollApps()}>Check now</Button>
          )}
          <Toggle
            label={`Enable ${r.name}`}
            checked={r.enabled}
            disabled={act.busy}
            onChange={(v) => act.run(async () => { await api.patch(`/event-routines/${r.id}`, { enabled: v }); reload(); })}
          />
        </div>
      </div>

      {open && (
        <div className="compact-row__drawer">
          <p className="muted" style={{ whiteSpace: 'pre-wrap' }}>{r.prompt}</p>

          {fullWebhookUrl && (
            <div className="event-routine__hook" style={{ margin: 0 }}>
              <code className="mono">{fullWebhookUrl}</code>
              <Button size="sm" variant="ghost" icon={<Copy size={12} />} onClick={copyWebhook}>Copy</Button>
              <ConfirmButton
                confirm="Rotate webhook token"
                onConfirm={() => act.run(async () => { await api.patch(`/event-routines/${r.id}`, { rotateToken: true }); reload(); useStore.getState().notify('Webhook token rotated.'); })}
              >
                <RefreshCw size={12} /> Rotate
              </ConfirmButton>
            </div>
          )}

          {pInfo && (
            <span className="room-meta">
              {pInfo.setupHint}
              {r.hasWebhookSecret ? ` Verifies ${pInfo.signatureHeader}.` : ' Edit trigger to add a signing secret.'}
            </span>
          )}

          <div className="compact-row__foot">
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <Button
                size="sm"
                icon={<Play size={12} />}
                busy={act.busy}
                onClick={() => act.run(async () => {
                  await api.post(`/event-routines/${r.id}/test`, {});
                  reload();
                  useStore.getState().notify(`Test trigger fired for "${r.name}".`);
                })}
              >
                Test fire
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setEditing((x) => !x)}>{editing ? 'Close edit' : 'Edit'}</Button>
              <Button size="sm" variant="ghost" onClick={() => setShowHistory((x) => !x)}>
                {showHistory ? 'Hide history' : `History (${r.fireCount})`}
              </Button>
            </div>
            <ConfirmButton variant="ghost" confirm="Delete trigger" onConfirm={() => act.run(async () => { await api.del(`/event-routines/${r.id}`); reload(); })}>Delete</ConfirmButton>
          </div>

          {editing && <EventRoutineForm routine={r} providers={providers} onDone={() => { setEditing(false); reload(); }} onCancel={() => setEditing(false)} />}

          {showHistory && (
            <Async state={runs}>
              {(history) => !history.length ? (
                <p className="muted">No trigger fires recorded yet.</p>
              ) : (
                <ol className="routine-history">
                  {history.map((x) => (
                    <li key={x.id}>
                      <div>
                        <Badge tone={x.status === 'triggered' || x.status === 'fired' ? 'ok' : 'warn'}>{x.status}</Badge>
                        <time>{dateTime(x.createdAt)}</time>
                      </div>
                      <p>{x.eventSummary || x.triggerType}</p>
                    </li>
                  ))}
                </ol>
              )}
            </Async>
          )}
        </div>
      )}
    </li>
  );
}

function codeModeStatus({ codeMode, script }: Routine): string {
  if (!codeMode) return 'Off — works out each step every run';
  if (!script) return 'On — a run can save a script to reuse';
  if (script.outdated) return 'On — instructions changed, so the next run writes a new script';
  if (!script.runs) return 'On — script saved, used from the next run';
  return `On — script used ${script.runs === 1 ? 'once' : `${script.runs} times`}`;
}

function RoutineEntry({
  routine: r,
  tz,
  reload,
  providers,
  onConverted,
}: {
  routine: Routine;
  tz: string;
  reload: () => void;
  providers: WebhookProviderInfo[];
  onConverted: () => void;
}) {
  const agent = useStore((s) => s.agents.find((a) => a.id === r.agentId));
  const focus = useStore((s) => s.roomFocus);
  const [open, setOpen] = useState(focus?.section === 'routines' && focus.id === r.id);
  const [editing, setEditing] = useState(false);
  const [converting, setConverting] = useState(false);
  const act = useAction();
  useEffect(() => { if (focus?.section === 'routines' && focus.id === r.id) { setOpen(true); useStore.setState({ roomFocus: undefined }); } }, [focus, r.id]);
  const runs = useLoad(() => open ? api.get<RoutineRun[]>(`/routines/${r.id}/runs?agentId=${r.agentId}`) : Promise.resolve<RoutineRun[]>([]), [open, r.id, r.lastRunAt, r.execution?.id], ['routines']);
  const q = `?agentId=${r.agentId}`;
  const st = r.execution ? (r.execution.status === 'running' ? 'Running' : 'Queued') : runPending(r) ? 'Starting' : !r.enabled ? 'Paused' : failed(r) ? 'Needs attention' : 'Scheduled';
  const pollingGuess = guessConversionDefaults(r);
  return (
    <article className={`routine-entry ${r.execution ? 'is-live' : ''}`}>
      <header>
        {agent && <AgentAvatar agent={agent} size={40} />}
        <div><h3>{r.name}</h3><span className="room-meta">{agent?.name ?? 'Removed agent'} · {r.scheduleDisplay || r.schedule}{r.continuity ? ' · Continuity' : ''}</span></div>
        <Badge tone={r.execution ? 'agent' : failed(r) ? 'error' : 'neutral'}>{st}</Badge>
        <Toggle label={`Enable ${r.name}`} checked={r.enabled} disabled={act.busy} onChange={(v) => act.run(async () => { await api.patch(`/routines/${r.id}${q}`, { enabled: v }); reload(); })} />
      </header>
      {r.execution && (
        <div className="routine-progress" role="status">
          {r.execution.status === 'running' ? 'Hermes is executing this routine.' : 'Hermes has claimed this run; execution is pending.'}
          {r.execution.startedAt && <span>Started {fmtInTz(r.execution.startedAt, tz)}</span>}
          {r.execution.progressAt && <span>Last activity {fmtInTz(r.execution.progressAt, tz)}</span>}
        </div>
      )}
      {!r.execution && open && runs.data?.[0] && <div className="routine-result"><span className="room-kicker">Latest result</span><p>{runs.data[0].summary.slice(0, 220) || 'No result text recorded.'}</p></div>}
      {r.lastError && !r.execution && <Notice tone="error">{r.lastError}</Notice>}
      {pollingGuess.looksLikePolling && !r.execution && !converting && (
        <div className="poll-nudge">
          <span>Looks like a polling loop — switch to a {pollingGuess.hint} to run only when events arrive.</span>
          <Button size="sm" variant="primary" onClick={() => { setOpen(true); setEditing(false); setConverting(true); }}>Convert →</Button>
        </div>
      )}
      <div className="room-toolbar">
        <Button size="sm" icon={<Play size={13} />} busy={act.busy} disabled={!!r.execution || runPending(r)} onClick={() => act.run(async () => { await api.post(`/routines/${r.id}/run${q}`); reload(); useStore.getState().notify('Run requested. Waiting for Hermes to confirm execution.'); })}>
          {failed(r) ? 'Retry run' : 'Run now'}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? 'Hide details' : 'Details & history'} <ArrowRight size={13} /></Button>
        <span className="room-meta">{r.lastStatus && !r.execution ? `Last: ${formatStatus(r.lastStatus)}` : r.nextRunAt ? until(r.nextRunAt) : ''}</span>
      </div>
      {open && (
        <div className="routine-detail">
          <p>{r.prompt}</p>
          <dl className="kv">
            <dt>Next run</dt><dd>{r.nextRunAt ? fmtInTz(r.nextRunAt, tz) : 'Not scheduled'} ({r.timezone})</dd>
            <dt>Continuity</dt>
            <dd>
              <Toggle
                label={`Continuity for ${r.name}`}
                checked={!!r.continuity}
                disabled={act.busy}
                onChange={(v) => act.run(async () => { await api.patch(`/routines/${r.id}${q}`, { continuity: v }); reload(); })}
              />
              {' '}
              {r.continuity ? 'On — sees previous output' : 'Off — starts fresh'}
            </dd>
            <dt>Code Mode</dt>
            <dd>
              <Toggle
                label={`Code Mode for ${r.name}`}
                checked={r.codeMode}
                disabled={act.busy}
                onChange={(v) => act.run(async () => { await api.patch(`/routines/${r.id}${q}`, { codeMode: v }); reload(); })}
              />
              {' '}
              {codeModeStatus(r)}
            </dd>
          </dl>
          {r.codeMode && r.script?.lastOk === false && r.script.lastError && <Notice tone="error">The saved script failed: {r.script.lastError}</Notice>}
          {r.codeMode && r.script && (
            <details className="routine-script">
              <summary>Saved script</summary>
              <pre>{r.script.code}</pre>
              <ConfirmButton variant="ghost" confirm="Start again" onConfirm={() => act.run(async () => { await api.del(`/routines/${r.id}/script${q}`); reload(); })}>Discard script</ConfirmButton>
            </details>
          )}
          <div className="compact-row__foot">
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <Button size="sm" onClick={() => { setEditing(!editing); setConverting(false); }}>Edit</Button>
              <Button size="sm" variant="ghost" icon={<Zap size={13} />} onClick={() => { setConverting(!converting); setEditing(false); }}>Convert to event</Button>
              <Button size="sm" variant="ghost" onClick={() => useStore.getState().setView('settings', 'apps')}>Apps</Button>
              <Discuss kind="routines" id={r.id} agentId={r.agentId} />
            </div>
            <ConfirmButton variant="ghost" confirm="Delete routine" onConfirm={() => act.run(async () => { await api.del(`/routines/${r.id}${q}`); reload(); })}>Delete</ConfirmButton>
          </div>
          {editing && <RoutineForm routine={r} onDone={() => { setEditing(false); reload(); }} />}
          {converting && (
            <ConvertRoutineForm
              routine={r}
              providers={providers}
              onCancel={() => setConverting(false)}
              onConverted={() => { setConverting(false); onConverted(); }}
            />
          )}
          <h4>Execution history</h4>
          <Async state={runs}>
            {(history) => !history.length ? <p className="muted">No finished runs recorded yet.</p> : (
              <ol className="routine-history">
                {history.map((x) => (
                  <li key={x.id}>
                    <div><Badge tone={x.status === 'ok' ? 'ok' : 'error'}>{formatStatus(x.status)}</Badge><time>{dateTime(x.finishedAt ?? x.startedAt)}</time></div>
                    <p>{x.summary || 'No result text recorded.'}</p>
                  </li>
                ))}
              </ol>
            )}
          </Async>
        </div>
      )}
    </article>
  );
}
