import { useState, type FormEvent } from 'react';
import { Eye, FolderOpen, Globe, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { WatcherMark } from '../components/ServiceMark';
import type { WatcherConditionType, WatcherEventRecord, WatcherKind, WatcherRecord } from '@shared/types';
import { api, ApiError } from '../lib/api';
import { ago } from '../lib/format';
import { useAction, useLoad } from '../lib/hooks';
import { useStore } from '../store';
import { Choices } from '../components/Choices';
import { Async, Badge, Button, ConfirmButton, Empty, Field, Notice, Segmented, Toggle } from '../components/ui';

interface WatchersResp {
  watchers: WatcherRecord[];
  events: WatcherEventRecord[];
}

const CONDITIONS: { value: WatcherConditionType; label: string }[] = [
  { value: 'any_change', label: 'Any meaningful change' },
  { value: 'contains', label: 'Contains keyword' },
  { value: 'not_contains', label: 'No longer contains' },
  { value: 'regex', label: 'Matches regex' },
  { value: 'price_below', label: 'Price drops below ($)' },
];

const INTERVALS: { value: number; label: string }[] = [
  { value: 300, label: 'Every 5 min' },
  { value: 900, label: 'Every 15 min' },
  { value: 1800, label: 'Every 30 min' },
  { value: 3600, label: 'Every 1 hour' },
  { value: 21600, label: 'Every 6 hours' },
  { value: 86400, label: 'Daily' },
];

const STATUS_TONE: Record<string, 'ok' | 'warn' | 'error' | 'neutral'> = {
  triggered: 'warn',
  ok: 'ok',
  error: 'error',
  idle: 'neutral',
};

export function WatchersPanel() {
  const agents = useStore((s) => s.agents);
  const data = useLoad(() => api.get<WatchersResp>('/watchers'), [], ['watchers']);
  const act = useAction();

  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<WatcherKind>('web');
  const [target, setTarget] = useState('');
  const [selector, setSelector] = useState('');
  const [conditionType, setConditionType] = useState<WatcherConditionType>('any_change');
  const [conditionValue, setConditionValue] = useState('');
  const [intervalSec, setIntervalSec] = useState(900);
  const [agentId, setAgentId] = useState(agents[0]?.id ?? '');
  const [prompt, setPrompt] = useState('');
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [note, setNote] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  const resetForm = () => {
    setName('');
    setKind('web');
    setTarget('');
    setSelector('');
    setConditionType('any_change');
    setConditionValue('');
    setIntervalSec(900);
    setPrompt('');
    setAdding(false);
  };

  const create = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      setNote(null);
      await api.post('/watchers', {
        name: name.trim(),
        kind,
        target: target.trim(),
        selector: selector.trim(),
        conditionType: kind === 'web' ? conditionType : 'any_change',
        conditionValue: kind === 'web' ? conditionValue.trim() : '',
        intervalSec,
        agentId: agentId || agents[0]?.id,
        prompt: prompt.trim(),
      });
      const createdName = name.trim();
      resetForm();
      data.reload();
      setNote({ tone: 'ok', text: `Created watcher "${createdName}".` });
    }, (msg) => setNote({ tone: 'error', text: msg }));
  };

  const checkNow = (w: WatcherRecord) => {
    setCheckingId(w.id);
    setNote(null);
    void act.run(async () => {
      try {
        const res = await api.post<{ ok: boolean; changed: boolean; summary: string }>(`/watchers/${w.id}/check`, {});
        data.reload();
        setNote({ tone: res.ok ? 'ok' : 'error', text: `${w.name}: ${res.summary}` });
      } finally {
        setCheckingId(null);
      }
    }, (msg, e) => {
      setCheckingId(null);
      data.reload();
      const summary = e instanceof ApiError && typeof e.data?.summary === 'string' && e.data.summary ? e.data.summary : msg;
      setNote({ tone: 'error', text: `${w.name}: ${summary}` });
    });
  };

  const toggle = (w: WatcherRecord) => {
    void act.run(async () => {
      await api.patch(`/watchers/${w.id}`, { enabled: !w.enabled });
      data.reload();
    }, (msg) => setNote({ tone: 'error', text: msg }));
  };

  const remove = (w: WatcherRecord) => {
    void act.run(async () => {
      await api.del(`/watchers/${w.id}`);
      data.reload();
      setNote({ tone: 'ok', text: `Removed watcher "${w.name}".` });
    }, (msg) => setNote({ tone: 'error', text: msg }));
  };

  return (
    <Async state={data}>
      {({ watchers, events }) => (
        <div style={{ display: 'grid', gap: 16 }}>
          {note && <Notice tone={note.tone}>{note.text}</Notice>}

          <div className="clean-bar">
            <span className="card__fine">
              {watchers.length} watcher{watchers.length === 1 ? '' : 's'} · Silent until something actually changes
            </span>
            <Button size="sm" variant="primary" onClick={() => setAdding((v) => !v)}>
              <Plus size={13} /> {adding ? 'Close' : 'New watcher'}
            </Button>
          </div>

          {adding && (
            <form className="clean-composer" onSubmit={create}>
              <div className="grid2">
                <Field label="Name">
                  <input className="text-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Mac Studio price drop or Downloads PDFs" required />
                </Field>
                <Field label="Type">
                  <Segmented<WatcherKind>
                    label="Watcher type"
                    value={kind}
                    onChange={setKind}
                    options={[
                      { value: 'web', label: 'Web page', icon: Globe },
                      { value: 'folder', label: 'Local folder', icon: FolderOpen },
                    ]}
                  />
                </Field>
              </div>

              <div className="grid2">
                <Field label={kind === 'web' ? 'URL to monitor' : 'Folder path (inside ~)'}>
                  <input
                    className="text-input"
                    value={target}
                    onChange={(e) => setTarget(e.target.value)}
                    placeholder={kind === 'web' ? 'https://example.com/pricing' : '~/Downloads'}
                    required
                  />
                </Field>
                <Field label={kind === 'web' ? 'CSS selector (optional)' : 'Filename filter (optional)'}>
                  <input
                    className="text-input"
                    value={selector}
                    onChange={(e) => setSelector(e.target.value)}
                    placeholder={kind === 'web' ? 'e.g. .price or main' : 'e.g. *.pdf, *.csv'}
                  />
                </Field>
              </div>

              {kind === 'web' && (
                <div className="grid2">
                  <Field label="Trigger condition">
                    <Choices
                      value={conditionType}
                      onChange={(e) => setConditionType(e.target.value as WatcherConditionType)}
                      aria-label="Condition"
                    >
                      {CONDITIONS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                    </Choices>
                  </Field>
                  {conditionType !== 'any_change' ? (
                    <Field label={conditionType === 'price_below' ? 'Target price ($)' : 'Match value'}>
                      <input
                        className="text-input"
                        value={conditionValue}
                        onChange={(e) => setConditionValue(e.target.value)}
                        placeholder={conditionType === 'price_below' ? '1499' : 'in stock'}
                        required
                      />
                    </Field>
                  ) : (
                    <Field label="Check interval">
                      <Choices
                        value={intervalSec}
                        onChange={(e) => setIntervalSec(Number(e.target.value))}
                        aria-label="Check interval"
                      >
                        {INTERVALS.map((i) => <option key={i.value} value={i.value}>{i.label}</option>)}
                      </Choices>
                    </Field>
                  )}
                </div>
              )}

              <div className="grid2">
                {kind === 'web' && conditionType !== 'any_change' && (
                  <Field label="Check interval">
                    <Choices
                      value={intervalSec}
                      onChange={(e) => setIntervalSec(Number(e.target.value))}
                      aria-label="Check interval"
                    >
                      {INTERVALS.map((i) => <option key={i.value} value={i.value}>{i.label}</option>)}
                    </Choices>
                  </Field>
                )}
                {agents.length > 0 && (
                  <Field label="Agent">
                    <Choices value={agentId || agents[0]?.id || ''} onChange={(e) => setAgentId(e.target.value)} aria-label="Agent">
                      {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </Choices>
                  </Field>
                )}
              </div>

              <Field label="Optional agent action when triggered" hint="Leave empty to just notify you with the diff.">
                <textarea
                  className="text-input"
                  rows={2}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  placeholder="e.g. Summarize the changes and save key details to my Vault."
                />
              </Field>

              <div className="form__row">
                <Button size="sm" variant="primary" type="submit" busy={act.busy}>Save watcher</Button>
                <Button size="sm" variant="ghost" type="button" onClick={resetForm}>Cancel</Button>
              </div>
            </form>
          )}

          {watchers.length === 0 ? (
            <Empty icon={<Eye size={28} />} title="No watchers yet" action={<Button onClick={() => setAdding(true)}>Add a watcher</Button>}>
              Watch web pages for price drops, release notes, or stock changes, or monitor local folders like <code>~/Downloads</code> for new files.
            </Empty>
          ) : (
            <ul className="compact-list">
              {watchers.map((w) => (
                <li key={w.id} className="compact-row">
                  <div className="compact-row__head">
                    <div className="compact-row__main">
                      <div className="compact-row__title">
                        <WatcherMark kind={w.kind} target={w.target} size={15} />
                        <b>{w.name}</b>
                        <Badge tone={STATUS_TONE[w.lastStatus] ?? 'neutral'}>{w.lastStatus}</Badge>
                        {w.changeCount > 0 && <Badge tone="neutral">{w.changeCount} trigger{w.changeCount === 1 ? '' : 's'}</Badge>}
                      </div>
                      <div className="compact-row__meta">
                        {w.target}
                        {w.selector ? ` · ${w.selector}` : ''}
                        {w.kind === 'web' ? ` · ${w.conditionType}${w.conditionValue ? ` (${w.conditionValue})` : ''} · every ${Math.round(w.intervalSec / 60)}m` : ''}
                        {w.lastCheckedAt ? ` · checked ${ago(w.lastCheckedAt)}` : ''}
                      </div>
                      {w.lastError && <p className="card__fine" style={{ color: 'var(--color-danger-text)' }}>{w.lastError}</p>}
                    </div>
                    <div className="compact-row__right">
                      <Toggle label={`Enable ${w.name}`} checked={w.enabled} onChange={() => toggle(w)} />
                      {w.kind === 'web' && (
                        <Button size="sm" variant="ghost" busy={checkingId === w.id} onClick={() => checkNow(w)}>
                          <RefreshCw size={12} /> Check
                        </Button>
                      )}
                      <ConfirmButton size="sm" variant="ghost" confirm="Remove" onConfirm={() => remove(w)}>
                        <Trash2 size={12} />
                      </ConfirmButton>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {events.length > 0 && (
            <details className="autonomy-more">
              <summary>Recent watcher triggers ({events.length})</summary>
              <ul className="compact-list" style={{ marginTop: 8 }}>
                {events.slice(0, 12).map((ev) => (
                  <li key={ev.id} className="compact-row">
                    <div className="compact-row__head">
                      <div className="compact-row__main">
                        <div className="compact-row__title">
                          <b>{ev.summary}</b>
                          <span className="card__fine">{ago(ev.createdAt)}</span>
                        </div>
                        {ev.diffText && (
                          <pre className="code" style={{ marginTop: 6, whiteSpace: 'pre-wrap', fontSize: 11 }}>{ev.diffText.slice(0, 600)}</pre>
                        )}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </Async>
  );
}
