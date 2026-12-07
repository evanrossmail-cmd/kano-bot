import { Choices } from '../../components/Choices';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Budget, UsageBasis, UsageBreakdown, UsagePoint, UsageReport } from '@shared/types';
import { api } from '../../lib/api';
import { duration, money, tokens } from '../../lib/format';
import { useAction, useLoad } from '../../lib/hooks';
import { useStore } from '../../store';
import { Async, Badge, Button, ConfirmButton, Field, Notice, Section, Segmented } from '../../components/ui';

interface Settings { usdToGbp: number | null; rateBasis: string; voiceUsdPerMinute: number | null; computerUsdPerHour: number | null; displayCurrency: string }
const BASIS: Record<UsageBasis, { label: string; tone: 'ok' | 'warn' | 'neutral' }> = {
  'provider-reported': { label: 'Reported by the provider', tone: 'ok' }, measured: { label: 'Measured here', tone: 'ok' },
  estimated: { label: 'Estimate', tone: 'warn' }, unavailable: { label: 'Cost unavailable', tone: 'neutral' },
};
const day = (iso: string) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${iso}T12:00:00Z`));

export function UsageSettings() {
  const agents = useStore((s) => s.agents);
  const [days, setDays] = useState<'7' | '30' | '90'>('30');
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
        <>
          <div className="toolbar"><Segmented label="Period" value={days} onChange={setDays} options={[{ value: '7', label: '7 days' }, { value: '30', label: '30 days' }, { value: '90', label: '90 days' }]} /><span className="muted">Days are {r.timezone} days.</span></div>
          <div className="tiles">
            <div className="tile"><span className="tile__label">Cost recorded</span>
              <span className="tile__value">{r.totals.costBasis === 'unavailable' ? 'Unavailable' : m(r.totals.costUsd)}</span>
              <Badge tone={BASIS[r.totals.costBasis].tone}>{r.totals.costBasis === 'unavailable' ? (r.totals.runs ? `No price for any of the ${r.totals.runs} runs` : 'Nothing priced yet') : r.totals.unpricedRuns ? `${BASIS[r.totals.costBasis].label}; ${r.totals.unpricedRuns} of ${r.totals.runs} runs unpriced` : BASIS[r.totals.costBasis].label}</Badge></div>
            <div className="tile"><span className="tile__label">Tokens</span><span className="tile__value">{tokens(r.totals.inputTokens + r.totals.outputTokens)}</span><span className="tile__sub">{tokens(r.totals.inputTokens)} in · {tokens(r.totals.outputTokens)} out · {r.totals.runs} runs</span></div>
            <div className="tile"><span className="tile__label">Voice</span><span className="tile__value">{duration(r.totals.voiceSeconds)}</span><span className="tile__sub">{settings.voiceUsdPerMinute == null ? 'time measured; no rate set' : `estimate at $${settings.voiceUsdPerMinute}/min`}</span></div>
            <div className="tile"><span className="tile__label">Cloud computer</span><span className="tile__value">{duration(r.totals.computerSeconds)}</span><span className="tile__sub">{settings.computerUsdPerHour == null ? 'time measured; no rate set' : `estimate at $${settings.computerUsdPerHour}/h`}</span></div>
          </div>
          {r.notes.map((n, i) => <p key={i} className="muted">{n}</p>)}

          <Section title="Tokens per day" hint="Counted by Hermes for each run.">
            <DayChart points={r.series} series={[{ key: 'inputTokens', label: 'Input', color: 'var(--viz-1)' }, { key: 'outputTokens', label: 'Output', color: 'var(--viz-2)' }]} format={tokens} empty="No model usage in this period." />
          </Section>
          <Section title={`Cost per day (${d.currency})`} hint={d.currency === 'GBP' ? `Converted from US dollars at ${d.usdToDisplay} (${d.rateBasis}).` : 'In US dollars, as providers price it.'}>
            <DayChart points={r.series.map((p) => ({ ...p, costUsd: p.costUsd * d.usdToDisplay }))} series={[{ key: 'costUsd', label: 'Cost', color: 'var(--viz-1)' }]} format={(v) => money(v / d.usdToDisplay, d)} empty="No priced usage in this period: either nothing ran, or the models used report no price." />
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
              <Section
                title="Two-Model Orchestrator"
                hint="Splits planning (frontier model) and tool execution (fast model). Savings compare orchestrated spend against running all executor tokens at your recorded planner rate."
              >
                <div className="tiles">
                  <div className="tile">
                    <span className="tile__label">Orchestrated runs</span>
                    <span className="tile__value">{o.runs}</span>
                    <span className="tile__sub">{o.planner.turns} planner/review pass{o.planner.turns === 1 ? '' : 'es'}</span>
                  </div>
                  <div className="tile">
                    <span className="tile__label">Executor offload</span>
                    <span className="tile__value">{o.offloadPercent}%</span>
                    <span className="tile__sub">{tokens(execToks)} executor · {tokens(planToks)} planner</span>
                  </div>
                  <div className="tile">
                    <span className="tile__label">Orchestrated spend</span>
                    <span className="tile__value">{hasCost ? m(orchCost) : 'Unpriced'}</span>
                    <span className="tile__sub">
                      {o.planner.costUsd != null ? `Planner ${m(o.planner.costUsd)}` : 'Planner unpriced'} · {o.executor.costUsd != null ? `Executor ${m(o.executor.costUsd)}` : 'Executor unpriced'}
                    </span>
                  </div>
                  <div className="tile">
                    <span className="tile__label">Estimated savings</span>
                    <span className="tile__value">{o.estimatedSavingsUsd != null ? m(o.estimatedSavingsUsd) : 'Unavailable'}</span>
                    <span className="tile__sub">
                      {o.estimatedSavingsPercent != null && o.estimatedBaselineUsd != null
                        ? `${o.estimatedSavingsPercent}% saved vs ${m(o.estimatedBaselineUsd)} planner-only`
                        : 'Requires priced planner & executor turns'}
                    </span>
                  </div>
                </div>
                <div style={{ marginTop: 10, border: '1px solid var(--edge-soft)', background: 'var(--surface-well)' }}>
                  <div style={{ display: 'flex', height: 10, width: '100%' }} role="img" aria-label={`Planner ${planPct}%, Executor ${execPct}%`}>
                    <div style={{ width: `${planPct}%`, background: 'var(--viz-1)' }} title={`Planner: ${tokens(planToks)} (${planPct}%)`} />
                    <div style={{ width: `${execPct}%`, background: 'var(--viz-2)' }} title={`Executor: ${tokens(execToks)} (${execPct}%)`} />
                  </div>
                </div>
                <div className="viz__legend" style={{ marginTop: 6 }}>
                  <span className="viz__key"><i style={{ background: 'var(--viz-1)' }} />Planner/Reviewer ({planPct}%)</span>
                  <span className="viz__key"><i style={{ background: 'var(--viz-2)' }} />Executor ({execPct}%)</span>
                </div>
              </Section>
            );
          })()}

          <Section title="Breakdown" action={<Segmented label="Break down by" value={by} onChange={setBy} options={[{ value: 'byAgent', label: 'Agent' }, { value: 'byModel', label: 'Model' }, { value: 'byKind', label: 'Kind' }, { value: 'byTask', label: 'Task' }]} />}>
            <Breakdown rows={r[by]} m={m} />
          </Section>

          <Section title="Budgets" hint="A budget warns you, or stops new work, when recorded cost passes a limit. It can only count costs Kano Bot knows: runs with no price do not count towards it.">
            {error && <Notice tone="error">{error}</Notice>}
            {r.budgets.length === 0 ? <p className="muted">No budgets set.</p> : (
              <ul className="rows">{r.budgets.map((x: Budget) => (
                <li key={x.id} className="rowitem rowitem--stack">
                  <div className="rowitem__line"><div className="rowitem__main"><b>{x.scope === 'all' ? 'Everything' : agents.find((a) => a.id === x.agentId)?.name ?? 'Removed agent'} · ${x.limitUsd} each {x.period}</b><span>${x.spentUsd.toFixed(2)} recorded so far · {x.action === 'stop' ? 'stops new work at the limit' : 'warns only'} · warns at {Math.round(x.warnAt * 100)}%</span></div>
                    <Badge tone={x.state === 'ok' ? 'ok' : x.state === 'warning' ? 'warn' : 'error'}>{x.state === 'ok' ? 'Within budget' : x.state === 'warning' ? 'Close to the limit' : 'Over the limit'}</Badge>
                    <ConfirmButton variant="ghost" confirm="Remove budget" busy={act.busy} onConfirm={() => call(() => api.del(`/usage/budgets/${x.id}`))}>Remove</ConfirmButton></div>
                  <div className="meter" role="img" aria-label={`${Math.round((x.spentUsd / x.limitUsd) * 100)}% of the budget used`}><span className={`is-${x.state}`} style={{ width: `${Math.min(100, (x.spentUsd / x.limitUsd) * 100)}%` }} /></div>
                </li>
              ))}</ul>
            )}
            <form className="inline-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void call(async () => { await api.post('/usage/budgets', { scope: b.scope, agentId: b.agentId || undefined, period: b.period, limitUsd: Number(b.limit), action: b.action }); setB({ ...b, limit: '' }); }); }}>
              <Choices value={b.scope === 'all' ? '' : b.agentId} onChange={(e) => setB({ ...b, scope: e.target.value ? 'agent' : 'all', agentId: e.target.value })} aria-label="For"><option value="">Everything</option>{agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Choices>
              <input className="text-input text-input--narrow" type="number" min={0} step="any" value={b.limit} onChange={(e) => setB({ ...b, limit: e.target.value })} placeholder="Limit in US dollars" aria-label="Limit in US dollars" required />
              <Choices value={b.period} onChange={(e) => setB({ ...b, period: e.target.value })} aria-label="Period"><option value="month">each month</option><option value="day">each day</option></Choices>
              <Choices value={b.action} onChange={(e) => setB({ ...b, action: e.target.value })} aria-label="At the limit"><option value="warn">warn me</option><option value="stop">stop new work</option></Choices>
              <Button type="submit" busy={act.busy} disabled={!(Number(b.limit) > 0)}>Add budget</Button>
            </form>
          </Section>

          <Section title="Rates" hint="Providers price in US dollars. Nothing is converted or estimated unless you enter the figure to use.">
            <div className="grid2">
              <Field label="Pounds per US dollar" hint={`Leave empty to show dollars. ${settings.usdToGbp ? `Currently ${settings.usdToGbp} (${settings.rateBasis}).` : ''}`}>{rate('usdToGbp', settings.usdToGbp)}</Field>
              <Field label="Voice, US dollars per minute" hint="From xAI's price list; turns measured call time into an estimate.">{rate('voiceUsdPerMinute', settings.voiceUsdPerMinute)}</Field>
              <Field label="Orgo cloud computer, US dollars per hour awake" hint="Only if you use Orgo: from your Orgo plan; turns measured running time into an estimate. The computer on this Mac costs nothing.">{rate('computerUsdPerHour', settings.computerUsdPerHour)}</Field>
            </div>
            <div className="form__row"><Button variant="primary" busy={act.busy} disabled={!Object.keys(rates).length} onClick={() => call(async () => { await api.put('/usage/settings', { ...rates, ...(rates.usdToGbp ? { rateBasis: `rate you entered on ${new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' }).format(new Date())}` } : {}) }); setRates({}); })}>Save rates</Button></div>
          </Section>
        </>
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

/** Daily bars (stacked when there are two series): one axis, thin bars, a tooltip on hover or focus, and a table view. */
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
                    const y0 = y(acc) - (j > 0 ? 2 : 0); // a 2px surface gap between stacked segments
                    acc += p[s.key];
                    const hgt = Math.max(1, y0 - y1);
                    const r = j === live.length - 1 ? Math.min(4, hgt, barW / 2) : 0; // only the data end is rounded
                    return <path key={s.key} d={`M${cx - barW / 2} ${y0}V${y1 + r}q0 ${-r} ${r} ${-r}h${barW - 2 * r}q${r} 0 ${r} ${r}V${y0}Z`} fill={s.color} opacity={hover == null || hover === i ? 1 : 0.45} />;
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
