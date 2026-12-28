import { useEffect, useState } from 'react';
import { ServiceMark } from '../../components/ServiceMark';
import type { AutoModelConfig, AutoModelState, ModelGoal, TaskLevel } from '@shared/types';
import { api } from '../../lib/api';
import { useAction, useLoad } from '../../lib/hooks';
import { useStore } from '../../store';
import { Async, Badge, Button, Notice, Section, Toggle } from '../../components/ui';

const GOALS: { value: ModelGoal; label: string; hint: string }[] = [
  { value: 'save', label: 'Save money', hint: 'Light models wherever they will do.' },
  { value: 'balanced', label: 'Balanced', hint: 'Light models for quick questions, strong ones for hard work.' },
  { value: 'best', label: 'Best quality', hint: 'Strong models for everything. Uses your allowance up sooner.' },
];
const LEVELS: { value: TaskLevel; label: string }[] = [
  { value: 'quick', label: 'Quick questions' }, { value: 'normal', label: 'Everyday tasks' }, { value: 'hard', label: 'Hard tasks' },
];
const BILLING = { subscription: 'Subscription', paid: 'Billed per use', free: 'Free' } as const;

/** One switch row: what it does on the left, the control on the right. */
function Row({ title, detail, wide, children }: { title: string; detail?: React.ReactNode; wide?: boolean; children: React.ReactNode }) {
  return (
    <div className="compact-row__head" style={{ padding: 0, ...(wide ? { flexWrap: 'wrap' as const } : {}) }}>
      <div className="compact-row__main" style={wide ? { flex: '1 1 240px' } : undefined}><div className="compact-row__title">{title}</div>{detail && <div className="compact-row__meta">{detail}</div>}</div>
      {children}
    </div>
  );
}

/** Settings → Models & AI: whether and how Kanto chooses the model for each message. */
export function AutoModelsSection() {
  const agents = useStore((s) => s.agents);
  const state = useLoad(() => api.get<AutoModelState>('/auto-models'), [], ['auto-models', 'usage', 'vault']);
  const [limit, setLimit] = useState('');
  const [error, setError] = useState<string | null>(null);
  const act = useAction();
  const cfg = state.data?.config;
  useEffect(() => { if (cfg) setLimit(String(cfg.paidDailyUsd)); }, [cfg?.paidDailyUsd]);

  const save = (patch: Partial<AutoModelConfig>) => act.run(async () => { setError(null); state.setData(await api.put<AutoModelState>('/auto-models', patch)); }, setError);
  const setAgent = (id: string, auto: boolean | null) => act.run(async () => { setError(null); state.setData(await api.put<AutoModelState>(`/auto-models/${id}`, { auto })); }, setError);
  const saveLimit = () => { const n = Number(limit); if (limit.trim() && n >= 0 && n !== cfg?.paidDailyUsd) void save({ paidDailyUsd: n }); else setLimit(String(cfg?.paidDailyUsd ?? '')); };

  return (
    <Section title="Automatic model choice" hint="Kanto picks the model for each message from the providers you have linked: what the task needs, what is left of each allowance, and what it costs. If one cannot answer, the next best takes over.">
      {error && <Notice tone="error">{error}</Notice>}
      <Async state={state}>{(d) => (
        <div className="stack" style={{ gap: 12 }}>
          <div className="clean-composer" style={{ marginBottom: 0 }}>
            <Row title="Choose automatically" detail="The default for every agent, now and later. A model you fix for an agent or a chat is always used instead.">
              <Toggle label="Choose models automatically" checked={d.config.enabled} disabled={act.busy} onChange={(v) => void save({ enabled: v })} />
            </Row>
            <Row title="Aim for" wide detail={GOALS.find((g) => g.value === d.config.goal)?.hint}>
              <div className="autonomy-seg" role="group" aria-label="Aim for">
                {GOALS.map((g) => <button key={g.value} type="button" disabled={act.busy} aria-pressed={d.config.goal === g.value} className={d.config.goal === g.value ? 'is-on' : ''} onClick={() => void save({ goal: g.value })}>{g.label}</button>)}
              </div>
            </Row>
            <Row title="Pay per use when subscriptions run out" detail={d.onlyPaid ? 'No subscription is signed in, so your API keys are used either way.' : 'Off: when every allowance is used up, Kanto waits for it to reset instead of spending on API keys.'}>
              <Toggle label="Pay per use when subscriptions run out" checked={d.config.allowPaid} disabled={act.busy} onChange={(v) => void save({ allowPaid: v })} />
            </Row>
            {d.config.allowPaid && (
              <Row title="Most to spend in a day" detail={`About $${d.paidTodayUsd.toFixed(2)} so far today`}>
                <span className="row" style={{ gap: 4, alignItems: 'center' }}>$<input className="text-input" style={{ width: 80 }} inputMode="decimal" aria-label="Daily spending limit in US dollars" value={limit} onChange={(e) => setLimit(e.target.value)} onBlur={saveLimit} onKeyDown={(e) => { if (e.key === 'Enter') saveLimit(); }} /></span>
              </Row>
            )}
            <Row title="Stand in for a fixed model that fails" detail="If a model you fixed is out of quota or down, finish that one reply on another.">
              <Toggle label="Stand in for a fixed model that fails" checked={d.config.rescueFixed} disabled={act.busy} onChange={(v) => void save({ rescueFixed: v })} />
            </Row>
          </div>

          <ul className="compact-list" aria-label="What Kanto would choose now">
            {LEVELS.map((l) => {
              const pick = d.examples[l.value];
              return (
                <li key={l.value} className="compact-row"><div className="compact-row__head">
                  <div className="compact-row__main"><div className="compact-row__title">{l.label}</div></div>
                  <span className="compact-row__meta">
                    {pick && <ServiceMark id={pick.provider} kind="provider" size={16} />}
                    {pick?.model ?? 'Nothing available right now'}
                  </span>
                </div></li>
              );
            })}
          </ul>

          {d.providers.length > 0 && (
            <ul className="compact-list" aria-label="Providers Kanto chooses from">
              {d.providers.map((p) => (
                <li key={p.slug} className="compact-row"><div className="compact-row__head">
                  <div className="compact-row__main">
                    <div className="compact-row__title"><span className="service-name"><ServiceMark id={p.slug} kind="provider" size={18} />{p.name}</span> <Badge>{BILLING[p.billing]}</Badge></div>
                    <div className="compact-row__meta">{p.note ?? (p.usedPercent != null ? `${p.usedPercent}% used${p.resetsAt ? `, resets ${new Date(p.resetsAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}` : 'Does not say how much is left; Kanto notices when it runs out')}</div>
                  </div>
                  <Badge tone={p.usable ? 'ok' : 'warn'}>{p.usable ? 'In use' : 'Not used now'}</Badge>
                </div></li>
              ))}
            </ul>
          )}

          <ul className="compact-list" aria-label="Automatic choice per agent">
            {agents.map((a) => {
              const s = d.agents[a.id];
              const set = (v: boolean | null, label: string) => <Button size="sm" variant={(s?.setting ?? null) === v ? 'primary' : 'ghost'} disabled={act.busy} onClick={() => void setAgent(a.id, v)}>{label}</Button>;
              return (
                <li key={a.id} className="compact-row"><div className="compact-row__head">
                  <div className="compact-row__main">
                    <div className="compact-row__title">{a.name}</div>
                    <div className="compact-row__meta">{s?.active ? 'Kanto chooses' : `Fixed: ${a.model || 'no model yet'}${s?.setting === null && a.provider === 'custom' && d.config.enabled ? ' (runs locally, so it stays there unless you switch this on)' : ''}`}</div>
                  </div>
                  <div className="autonomy-seg" role="group" aria-label={`Automatic choice for ${a.name}`}>{set(null, 'Default')}{set(true, 'Auto')}{set(false, 'Fixed')}</div>
                </div></li>
              );
            })}
          </ul>
        </div>
      )}</Async>
    </Section>
  );
}
