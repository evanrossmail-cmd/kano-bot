import { Choices } from '../../components/Choices';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Plus } from 'lucide-react';
import type { Budget, UsageBasis, UsageBreakdown, UsagePoint, UsageReport } from '@shared/types';
import { api } from '../../lib/api';
import { duration, money, tokens } from '../../lib/format';
import { useAction, useLoad } from '../../lib/hooks';
import { useStore } from '../../store';
import { Async, Badge, Button, ConfirmButton, Field, Notice, Section, Segmented } from '../../components/ui';

interface Settings { usdToGbp: number | null; rateBasis: string; voiceUsdPerMinute: number | null; computerUsdPerHour: number | null; displayCurrency: string }
const BASIS: Record<UsageBasis, { label: string; tone: 'ok' | 'warn' | 'neutral' }> = {
  'provider-reported': { label: 'Reported', tone: 'ok' },
  measured: { label: 'Measured', tone: 'ok' },
  estimated: { label: 'Estimate', tone: 'warn' },
  unavailable: { label: 'Unpriced', tone: 'neutral' },
};
const USAGE_DAY_FMT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const day = (iso: string) => USAGE_DAY_FMT.format(new Date(`${iso}T12:00:00Z`));

export function UsageSettings() {
  const agents = useStore((s) => s.agents);
  const [days, setDays] = useState<'7' | '30' | '90'>('30');
  const [chartMode, setChartMode] = useState<'tokens' | 'cost'>('tokens');
  const [addingBudget, setAddingBudget] = useState(false);
  const usage = useLoad(() => api.get<{ report: UsageReport; settings: Settings }>(`/usage?days=${days}`), [days], ['usage']);
  const [by, setBy] = useState<'byAgent' | 'byModel' | 'byKind' | 'byTask'>('byAgent');
  const [rates, setRates] = useState<Partial<Settings>>({});
  const [b, setB] = useState({ scope: 'all', agentId: '', period: 'month', limit: '', action: 'warn' });
  const [error, setError] = useState<string | null>(null);
  const act = useAction();
  const call = (fn: () => Promise<unknown>) => act.run(async () => { setError(null); await fn(); usage.reload(); }, (msg) => setError(msg));
  const rate = (k: 'usdToGbp' | 'voiceUsdPerMinute' | 'computerUsdPerHour', cur: number | null) => (
    <input className="text-input" type="number" step="any" min={0} value={rates[k] === undefined ? cur ?? '' : rates[k] ?? ''} onChange={(e) => setRates({ ...rates, [k]: e.target.value === '' ? null : Number(e.target.value) })} placeholder="Not set" />
  );

  return (
    <Async state={usage}>{({ report: r, settings }) => {
      const d = r.display;
      const m = (usd: number | null) => money(usd, d);
      return (
        <div className="embedded">
          <div className="clean-bar" style={{ marginBottom: 0 }}>
            <Segmented label="Period" value={days} onChange={setDays} options={[{ value: '7', label: '7 days' }, { value: '30', label: '30 days' }, { value: '90', label: '90 days' }]} />
            <span className="muted">{r.timezone}</span>
          </div>

          <div className="tiles">
            <div className="tile">
              <span className="tile__label">Cost recorded</span>
              <span className="tile__value">{r.totals.costBasis === 'unavailable' ? '–' : m(r.totals.costUsd)}</span>
              <Badge tone={BASIS[r.totals.costBasis].tone}>
                {r.totals.costBasis === 'unavailable'
                  ? (r.totals.runs ? `${r.totals.runs} unpriced runs` : 'No runs')
                  : r.totals.unpricedRuns
                    ? `${BASIS[r.totals.costBasis].label} · ${r.totals.unpricedRuns}/${r.totals.runs} unpriced`
                    : BASIS[r.totals.costBasis].label}
              </Badge>
            </div>
            <div className="tile">
              <span className="tile__label">Tokens</span>
              <span className="tile__value">{tokens(r.totals.inputTokens + r.totals.outputTokens)}</span>
              <span className="tile__sub">{tokens(r.totals.inputTokens)} in · {tokens(r.totals.outputTokens)} out · {r.totals.runs} runs</span>
            </div>
            <div className="tile">
              <span className="tile__label">Voice</span>
              <span className="tile__value">{duration(r.totals.voiceSeconds)}</span>
              <span className="tile__sub">{settings.voiceUsdPerMinute == null ? 'no rate set' : `$${settings.voiceUsdPerMinute}/min`}</span>
            </div>
            <div className="tile">
              <span className="tile__label">Cloud computer</span>
              <span className="tile__value">{duration(r.totals.computerSeconds)}</span>
              <span className="tile__sub">{settings.computerUsdPerHour == null ? 'no rate set' : `$${settings.computerUsdPerHour}/h`}</span>
            </div>
          </div>
          {r.notes.map((n, i) => <p key={i} className="muted">{n}</p>)}

          <Section
            title={chartMode === 'tokens' ? 'Tokens per day' : `Cost per day (${d.currency})`}
            action={
              <div className="autonomy-seg" role="group" aria-label="Chart metric">
                <button type="button" className={chartMode === 'tokens' ? 'is-on' : ''} onClick={() => setChartMode('tokens')}>Tokens</button>
                <button type="button" className={chartMode === 'cost' ? 'is-on' : ''} onClick={() => setChartMode('cost')}>Cost ({d.currency})</button>
              </div>
            }
          >
            {chartMode === 'tokens' ? (
              <DayChart points={r.series} series={[{ key: 'inputTokens', label: 'Input', color: 'var(--viz-1)' }, { key: 'outputTokens', label: 'Output', color: 'var(--viz-2)' }]} format={tokens} empty="No model usage in this period." />
            ) : (
              <DayChart points={r.series.map((p) => ({ ...p, costUsd: p.costUsd * d.usdToDisplay }))} series={[{ key: 'costUsd', label: 'Cost', color: 'var(--viz-1)' }]} format={(v) => money(v / d.usdToDisplay, d)} empty="No priced usage in this period." />
            )}
          </Section>

          {r.orchestrator && (r.orchestrator.runs > 0 || r.orchestrator.planner.turns > 0) && (() => {
            const o = r.orchestrator;
            const planToks = o.planner.inputTokens + o.planner.outputTokens;
            const execToks = o.executor.inputTokens + o.executor.outputTokens;
            const totalToks = Math.max(1, planToks + execToks);
            const planPct = Math.round((planToks / totalToks) * 100);
            const execPct = 100 - planPct;
            const hasCost = o.planner.costUsd != null || o.executor.costUsd != null;
            const orchCost = (o.planner.costUsd ?? 0) + (o.executor.costUsd ?? 0);
            return (
              <Section title="Hard tasks, planned by a stronger model">
                <div className="tiles">
                  <div className="tile">
                    <span className="tile__label">Planned tasks</span>
                    <span className="tile__value">{o.runs}</span>
                    <span className="tile__sub">{o.planner.turns} plan{o.planner.turns === 1 ? '' : 's'}</span>
                  </div>
                  <div className="tile">
                    <span className="tile__label">Done by the lighter model</span>
                    <span className="tile__value">{o.offloadPercent}%</span>
                    <span className="tile__sub">{tokens(execToks)} work · {tokens(planToks)} plan</span>
                  </div>
                  <div className="tile">
                    <span className="tile__label">Spend</span>
                    <span className="tile__value">{hasCost ? m(orchCost) : '–'}</span>
                    <span className="tile__sub">
                      {o.planner.costUsd != null ? `Plan ${m(o.planner.costUsd)}` : 'Plan unpriced'} · {o.executor.costUsd != null ? `Work ${m(o.executor.costUsd)}` : 'Work unpriced'}
                    </span>
                  </div>
                  <div className="tile">
                    <span className="tile__label">Est. savings</span>
                    <span className="tile__value">{o.estimatedSavingsUsd != null ? m(o.estimatedSavingsUsd) : '–'}</span>
                    <span className="tile__sub">
                      {o.estimatedSavingsPercent != null && o.estimatedBaselineUsd != null
                        ? `${o.estimatedSavingsPercent}% vs ${m(o.estimatedBaselineUsd)}`
                        : 'Requires priced turns'}
                    </span>
                  </div>
                </div>
                <div style={{ marginTop: 8, border: '1px solid var(--edge-soft)', background: 'var(--surface-well)' }}>
                  <div style={{ display: 'flex', height: 8, width: '100%' }} role="img" aria-label={`Planning ${planPct}%, work ${execPct}%`}>
                    <div style={{ width: `${planPct}%`, background: 'var(--viz-1)' }} title={`Planning: ${tokens(planToks)} (${planPct}%)`} />
                    <div style={{ width: `${execPct}%`, background: 'var(--viz-2)' }} title={`Work: ${tokens(execToks)} (${execPct}%)`} />
                  </div>
                </div>
                <div className="viz__legend" style={{ marginTop: 4 }}>
                  <span className="viz__key"><i style={{ background: 'var(--viz-1)' }} />Planning ({planPct}%)</span>
                  <span className="viz__key"><i style={{ background: 'var(--viz-2)' }} />Work ({execPct}%)</span>
                </div>
              </Section>
            );
          })()}

          <Section title="Breakdown" action={<Segmented label="Break down by" value={by} onChange={setBy} options={[{ value: 'byAgent', label: 'Agent' }, { value: 'byModel', label: 'Model' }, { value: 'byKind', label: 'Kind' }, { value: 'byTask', label: 'Task' }]} />}>
            <Breakdown rows={r[by]} m={m} />
          </Section>

          <Section
            title="Budgets"
            action={
              <Button size="sm" variant="primary" icon={addingBudget ? undefined : <Plus size={13} />} onClick={() => setAddingBudget((x) => !x)}>
                {addingBudget ? 'Close' : 'Add budget'}
              </Button>
            }
          >
            {error && <Notice tone="error">{error}</Notice>}
            {addingBudget && (
              <form
                className="clean-composer"
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  void call(async () => {
                    await api.post('/usage/budgets', { scope: b.scope, agentId: b.agentId || undefined, period: b.period, limitUsd: Number(b.limit), action: b.action });
                    setB({ ...b, limit: '' });
                    setAddingBudget(false);
                  });
                }}
              >
                <div className="clean-kicker"># New spending budget</div>
                <div className="grid2">
                  <Field label="Scope">
                    <Choices value={b.scope === 'all' ? '' : b.agentId} onChange={(e) => setB({ ...b, scope: e.target.value ? 'agent' : 'all', agentId: e.target.value })} aria-label="For">
                      <option value="">Everything</option>
                      {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </Choices>
                  </Field>
                  <Field label="Limit (USD)">
                    <input className="text-input" type="number" min={0} step="any" value={b.limit} onChange={(e) => setB({ ...b, limit: e.target.value })} placeholder="50" required />
                  </Field>
                  <Field label="Period">
                    <Choices value={b.period} onChange={(e) => setB({ ...b, period: e.target.value })} aria-label="Period">
                      <option value="month">Each month</option>
                      <option value="day">Each day</option>
                    </Choices>
                  </Field>
                  <Field label="At the limit">
                    <Choices value={b.action} onChange={(e) => setB({ ...b, action: e.target.value })} aria-label="At the limit">
                      <option value="warn">Warn only</option>
                      <option value="stop">Stop new work</option>
                    </Choices>
                  </Field>
                </div>
                <div className="compact-row__foot">
                  <Button size="sm" variant="ghost" type="button" onClick={() => setAddingBudget(false)}>Cancel</Button>
                  <Button size="sm" variant="primary" type="submit" busy={act.busy} disabled={!(Number(b.limit) > 0)}>Save budget</Button>
                </div>
              </form>
            )}

            {r.budgets.length === 0 ? <p className="muted">No budgets set.</p> : (
              <ul className="compact-list">{r.budgets.map((x: Budget) => (
                <li key={x.id} className="compact-row">
                  <div className="compact-row__head" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
                    <div className="rowitem__line">
                      <div className="compact-row__main">
                        <div className="compact-row__title">
                          <span>{x.scope === 'all' ? 'Everything' : agents.find((a) => a.id === x.agentId)?.name ?? 'Removed agent'} · ${x.limitUsd}/{x.period}</span>
                          <Badge tone={x.state === 'ok' ? 'ok' : x.state === 'warning' ? 'warn' : 'error'}>
                            {x.state === 'ok' ? 'OK' : x.state === 'warning' ? 'Near limit' : 'Over limit'}
                          </Badge>
                        </div>
                        <div className="compact-row__meta">
                          <span>${x.spentUsd.toFixed(2)} recorded · {x.action === 'stop' ? 'stops new work' : 'warns only'} · warns at {Math.round(x.warnAt * 100)}%</span>
                        </div>
                      </div>
                      <ConfirmButton variant="ghost" confirm="Remove budget" busy={act.busy} onConfirm={() => call(() => api.del(`/usage/budgets/${x.id}`))}>Remove</ConfirmButton>
                    </div>
                    <div className="meter" role="img" aria-label={`${Math.round((x.spentUsd / x.limitUsd) * 100)}% used`}><span className={`is-${x.state}`} style={{ width: `${Math.min(100, (x.spentUsd / x.limitUsd) * 100)}%` }} /></div>
                  </div>
                </li>
              ))}</ul>
            )}
          </Section>

          <details className="details">
            <summary>Currency &amp; estimate rates</summary>
            <div className="clean-composer" style={{ marginTop: 8, marginBottom: 0 }}>
              <div className="grid3">
                <Field label="GBP per USD" hint={settings.usdToGbp ? `Now ${settings.usdToGbp}` : 'Empty = USD'}>{rate('usdToGbp', settings.usdToGbp)}</Field>
                <Field label="Voice ($/min)">{rate('voiceUsdPerMinute', settings.voiceUsdPerMinute)}</Field>
                <Field label="Cloud computer ($/hr)">{rate('computerUsdPerHour', settings.computerUsdPerHour)}</Field>
              </div>
              <div className="compact-row__foot">
                <span className="muted">Local Mac computer costs nothing.</span>
                <Button size="sm" variant="primary" busy={act.busy} disabled={!Object.keys(rates).length} onClick={() => call(async () => { await api.put('/usage/settings', { ...rates, ...(rates.usdToGbp ? { rateBasis: `rate you entered on ${new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' }).format(new Date())}` } : {}) }); setRates({}); })}>Save rates</Button>
              </div>
            </div>
          </details>
        </div>
      );
    }}</Async>
  );
}

function Breakdown({ rows, m }: { rows: UsageBreakdown[]; m: (usd: number | null) => string }) {
  if (!rows.length) return <p className="muted">Nothing recorded in this period.</p>;
  const max = Math.max(1, ...rows.map((r) => r.inputTokens + r.outputTokens));
  return (
    <div className="table-wrap">
      <table className="table table--usage">
        <thead><tr><th>Name</th><th className="num">Tokens</th><th aria-label="Share of tokens" /><th className="num">Runs</th><th className="num">Time</th><th className="num">Cost</th><th>Basis</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td>{r.label}</td>
              <td className="num">{tokens(r.inputTokens + r.outputTokens)}</td>
              <td className="table__bar"><span style={{ width: `${((r.inputTokens + r.outputTokens) / max) * 100}%` }} /></td>
              <td className="num">{r.runs || ''}</td>
              <td className="num">{r.seconds ? duration(r.seconds) : ''}</td>
              <td className="num">{r.costUsd == null ? '–' : m(r.costUsd)}</td>
              <td><Badge tone={BASIS[r.costBasis].tone}>{r.costUsd == null ? BASIS.unavailable.label : BASIS[r.costBasis].label}</Badge></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type Key = 'inputTokens' | 'outputTokens' | 'costUsd';
interface SeriesDef { key: Key; label: string; color: string }

/** Daily bars (stacked when there are two series): square bars, one axis, tooltip on hover or focus, and a table view. */
function DayChart({ points, series, format, empty }: { points: UsagePoint[]; series: SeriesDef[]; format: (v: number) => string; empty: string }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const total = (p: UsagePoint) => series.reduce((s, x) => s + p[x.key], 0);
  const max = points.length ? Math.max(...points.map(total)) : 0;
  const hasPlot = max > 0 && !table;
  useEffect(() => {
    if (!hasPlot) return;
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(Math.max(280, el.clientWidth)));
    ro.observe(el);
    setWidth(Math.max(280, el.clientWidth));
    return () => ro.disconnect();
  }, [hasPlot]);
  if (!(max > 0)) return <p className="muted">{empty}</p>;

  const H = 190, padL = 46, padR = 8, padT = 10, padB = 24;
  const innerW = width - padL - padR, innerH = H - padT - padB;
  const band = innerW / points.length;
  const barW = Math.max(2, Math.min(24, band * 0.68));
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;
  const y = (v: number) => padT + innerH - (v / top) * innerH;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const labelEvery = Math.max(1, Math.ceil(points.length / Math.max(2, Math.floor(innerW / 64))));
  const h = hover != null ? points[hover] : null;

  return (
    <div className="viz">
      <div className="viz__head">
        {series.length > 1 && <div className="viz__legend">{series.map((s) => <span key={s.key} className="viz__key"><i style={{ background: s.color }} />{s.label}</span>)}</div>}
        <button type="button" className="link-btn" onClick={() => setTable((t) => !t)}>{table ? 'Show chart' : 'Show as table'}</button>
      </div>
      {table ? (
        <div className="table-wrap"><table className="table"><thead><tr><th>Day</th>{series.map((s) => <th key={s.key} className="num">{s.label}</th>)}</tr></thead>
          <tbody>{points.filter((p) => total(p) > 0).map((p) => <tr key={p.bucket}><td>{day(p.bucket)}</td>{series.map((s) => <td key={s.key} className="num">{format(p[s.key])}</td>)}</tr>)}</tbody></table></div>
      ) : (
        <div className="viz__plot" ref={wrap} onPointerLeave={() => setHover(null)}>
          <svg width={width} height={H} role="img" aria-label={`${series.map((s) => s.label).join(' and ')} per day`}>
            {ticks.map((t) => <g key={t}><line x1={padL} x2={width - padR} y1={y(t)} y2={y(t)} className={t === 0 ? 'viz__axis' : 'viz__grid'} /><text x={padL - 8} y={y(t) + 4} textAnchor="end" className="viz__tick">{format(t)}</text></g>)}
            {points.map((p, i) => {
              const cx = padL + band * i + band / 2;
              let acc = 0;
              const live = series.filter((s) => p[s.key] > 0);
              return (
                <g key={p.bucket}>
                  {live.map((s, j) => {
                    const y1 = y(acc + p[s.key]);
                    const y0 = y(acc) - (j > 0 ? 2 : 0);
                    acc += p[s.key];
                    const hgt = Math.max(1, y0 - y1);
                    return <rect key={s.key} x={cx - barW / 2} y={y1} width={barW} height={hgt} fill={s.color} opacity={hover == null || hover === i ? 1 : 0.45} />;
                  })}
                  {i % labelEvery === 0 && <text x={cx} y={H - 6} textAnchor="middle" className="viz__tick">{day(p.bucket)}</text>}
                  <rect x={padL + band * i} y={padT} width={band} height={innerH} fill="transparent" tabIndex={0} aria-label={`${day(p.bucket)}: ${series.map((s) => `${s.label} ${format(p[s.key])}`).join(', ')}`} onPointerEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} />
                </g>
              );
            })}
          </svg>
          {h && hover != null && (
            <div className="viz__tip" style={{ left: Math.min(width - 150, Math.max(4, padL + band * hover + band / 2 - 70)) }}>
              <div className="viz__tip-title">{day(h.bucket)}</div>
              {series.map((s) => <div key={s.key} className="viz__tip-row"><i style={{ background: s.color }} /><b>{format(h[s.key])}</b><span>{s.label}</span></div>)}
              {series.length > 1 && <div className="viz__tip-row"><i /><b>{format(total(h))}</b><span>Total</span></div>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function niceStep(max: number): number {
  const raw = max / 3;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const n = raw / pow;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * pow;
}
