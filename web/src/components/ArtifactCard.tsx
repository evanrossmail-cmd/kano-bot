import { useMemo, useRef, useState } from 'react';
import { AppWindow, BarChart3, Check, Code2, Copy, Download, Eye, Pin, Table2, ArrowUpDown } from 'lucide-react';
import type { CardBody, PinnedApp, Row } from '@shared/types';
import { api } from '../lib/api';
import { memoryBridge, useAppBridge } from '../lib/appBridge';
import { useAction } from '../lib/hooks';
import { useStore } from '../store';
import { Badge, Button } from './ui';

type ArtifactBody = Extract<CardBody, { card: 'artifact' }>;

function downloadText(filename: string, text: string, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const CHART_PALETTE = ['var(--viz-1)', '#9ca3af', '#60a5fa', '#34d399', '#fbbf24', '#f87171', '#a78bfa'];

function ChartSvg({ chart }: { chart: NonNullable<ArtifactBody['chart']> }) {
  const { chartType, labels, values, unit } = chart;
  const fmt = (v: number) => `${Number.isInteger(v) ? v : v.toFixed(1)}${unit ? ` ${unit}` : ''}`;
  if (!labels.length || !values.length) return <p className="muted">No chart data.</p>;

  if (chartType === 'pie') {
    const total = values.reduce((a, b) => a + Math.max(0, b), 0) || 1;
    let angle = -Math.PI / 2;
    const cx = 110;
    const cy = 110;
    const r = 86;
    const slices = labels.map((label, i) => {
      const val = Math.max(0, values[i] ?? 0);
      const frac = val / total;
      const nextAngle = angle + frac * Math.PI * 2;
      const x1 = cx + r * Math.cos(angle);
      const y1 = cy + r * Math.sin(angle);
      const x2 = cx + r * Math.cos(nextAngle);
      const y2 = cy + r * Math.sin(nextAngle);
      const largeArc = frac > 0.5 ? 1 : 0;
      const d = `M ${cx} ${cy} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z`;
      angle = nextAngle;
      return { label, val, pct: Math.round(frac * 100), d, color: CHART_PALETTE[i % CHART_PALETTE.length] };
    });
    return (
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'center', padding: '8px 0' }}>
        <svg viewBox="0 0 220 220" width="200" height="200" role="img" aria-label="Pie chart">
          {slices.map((s, i) => (
            <path key={i} d={s.d} fill={s.color} stroke="var(--surface-raised)" strokeWidth="1.5">
              <title>{`${s.label}: ${fmt(s.val)} (${s.pct}%)`}</title>
            </path>
          ))}
        </svg>
        <div style={{ display: 'grid', gap: 6, fontSize: 12 }}>
          {slices.map((s, i) => (
            <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ width: 10, height: 10, background: s.color, display: 'inline-block', flexShrink: 0 }} />
              <span>{s.label}</span>
              <span className="muted">{fmt(s.val)} ({s.pct}%)</span>
            </div>
          ))}
        </div>
      </div>
    );
  }

  const W = 540;
  const H = 220;
  const padL = 48;
  const padR = 16;
  const padT = 16;
  const padB = 34;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxV = Math.max(...values, 1);
  const minV = Math.min(0, ...values);
  const range = maxV - minV || 1;
  const yOf = (v: number) => padT + plotH - ((v - minV) / range) * plotH;

  return (
    <div style={{ width: '100%', overflowX: 'auto' }}>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', maxHeight: 240, display: 'block' }} role="img" aria-label={`${chartType} chart`}>
        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const val = minV + range * t;
          const y = yOf(val);
          return (
            <g key={t}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="var(--edge)" strokeWidth="1" />
              <text x={padL - 6} y={y + 4} textAnchor="end" fontSize="10" fill="currentColor" opacity="0.55">
                {Number.isInteger(val) ? val : val.toFixed(1)}
              </text>
            </g>
          );
        })}

        {chartType === 'bar' && labels.map((lbl, i) => {
          const groupW = plotW / labels.length;
          const barW = Math.max(8, Math.min(44, groupW - 12));
          const x = padL + i * groupW + (groupW - barW) / 2;
          const v = values[i] ?? 0;
          const y0 = yOf(0);
          const yv = yOf(v);
          const y = Math.min(y0, yv);
          const h = Math.max(2, Math.abs(y0 - yv));
          return (
            <g key={i}>
              <rect x={x} y={y} width={barW} height={h} fill={CHART_PALETTE[i % CHART_PALETTE.length]}>
                <title>{`${lbl}: ${fmt(v)}`}</title>
              </rect>
              <text x={padL + i * groupW + groupW / 2} y={H - 12} textAnchor="middle" fontSize="10" fill="currentColor" opacity="0.65">
                {lbl.slice(0, 14)}
              </text>
            </g>
          );
        })}

        {chartType === 'line' && (
          <>
            <polyline
              fill="none"
              stroke={CHART_PALETTE[0]}
              strokeWidth="2"
              points={labels.map((_, i) => {
                const x = padL + (labels.length === 1 ? plotW / 2 : (i / (labels.length - 1)) * plotW);
                const y = yOf(values[i] ?? 0);
                return `${x.toFixed(1)},${y.toFixed(1)}`;
              }).join(' ')}
            />
            {labels.map((lbl, i) => {
              const x = padL + (labels.length === 1 ? plotW / 2 : (i / (labels.length - 1)) * plotW);
              const v = values[i] ?? 0;
              return (
                <g key={i}>
                  <rect x={x - 3} y={yOf(v) - 3} width="6" height="6" fill={CHART_PALETTE[0]}>
                    <title>{`${lbl}: ${fmt(v)}`}</title>
                  </rect>
                  <text x={x} y={H - 12} textAnchor="middle" fontSize="10" fill="currentColor" opacity="0.65">
                    {lbl.slice(0, 14)}
                  </text>
                </g>
              );
            })}
          </>
        )}
      </svg>
    </div>
  );
}

/** An HTML or SVG artifact in chat. window.kano works here too, with state kept only while the card is shown. */
function ArtifactFrame({ body, src }: { body: ArtifactBody; src: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const handler = useMemo(() => memoryBridge(new Map()), []);
  useAppBridge(frame, handler);
  return (
    <iframe
      ref={frame}
      title={body.title}
      sandbox="allow-scripts"
      src={src}
      style={{ width: '100%', height: body.kind === 'svg' ? 280 : 380, border: '1px solid var(--edge)', background: '#141414' }}
    />
  );
}

export function ArtifactCard({ body, row, chatId, agentId }: { body: ArtifactBody; row?: Row; chatId?: string; agentId?: string }) {
  const pin = useAction();
  const pinnable = (body.kind === 'html' || body.kind === 'svg') && !!row && !!chatId && !!agentId;
  const openApp = () => pin.run(async () => {
    if (!pinnable) return;
    if (body.appId) { useStore.getState().showApp(agentId!, body.appId, body.title); return; }
    const app = await api.post<PinnedApp>(`/chats/${chatId}/rows/${row!.seq}/pin`, {});
    useStore.getState().showApp(agentId!, app.id, app.title);
  });
  const [copied, setCopied] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const [sortCol, setSortCol] = useState<number | null>(null);
  const [sortAsc, setSortAsc] = useState(true);
  const [filter, setFilter] = useState('');

  const icon = body.kind === 'table' ? <Table2 size={15} />
    : body.kind === 'chart' ? <BarChart3 size={15} />
    : body.kind === 'code' ? <Code2 size={15} />
    : <Eye size={15} />;

  const sortedRows = useMemo(() => {
    const rows = body.table?.rows ?? [];
    const q = filter.trim().toLowerCase();
    const filtered = q ? rows.filter((r) => r.some((c) => String(c).toLowerCase().includes(q))) : rows;
    if (sortCol === null) return filtered;
    return [...filtered].sort((a, b) => {
      const av = String(a[sortCol] ?? '');
      const bv = String(b[sortCol] ?? '');
      const an = Number(av.replace(/[,$%]/g, ''));
      const bn = Number(bv.replace(/[,$%]/g, ''));
      const cmp = Number.isFinite(an) && Number.isFinite(bn) && av.trim() !== '' && bv.trim() !== ''
        ? an - bn
        : av.localeCompare(bv, undefined, { numeric: true, sensitivity: 'base' });
      return sortAsc ? cmp : -cmp;
    });
  }, [body.table, filter, sortCol, sortAsc]);

  const exportText = () => {
    if (body.kind === 'table' && body.table) {
      const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
      return [body.table.columns, ...body.table.rows].map((r) => r.map((c) => esc(String(c ?? ''))).join(',')).join('\n');
    }
    if (body.kind === 'chart' && body.chart) return JSON.stringify(body.chart, null, 2);
    return body.content ?? '';
  };

  const onCopy = () => {
    navigator.clipboard?.writeText(exportText()).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }).catch(() => {});
  };

  const onDownload = () => {
    const slug = body.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'artifact';
    const ext = body.kind === 'table' ? 'csv' : body.kind === 'chart' ? 'json' : body.kind === 'svg' ? 'svg' : body.kind === 'html' ? 'html' : (body.language || 'txt');
    downloadText(`${slug}.${ext}`, exportText());
  };

  const toggleSort = (idx: number) => {
    if (sortCol === idx) setSortAsc((v) => !v);
    else { setSortCol(idx); setSortAsc(true); }
  };

  return (
    <div className="card">
      <div className="card__head">
        <span className="card__icon">{icon}</span>
        <span className="card__title">{body.title}</span>
        <Badge tone="neutral">{body.language || body.kind}</Badge>
        <div style={{ marginLeft: 'auto', display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {pinnable && (
            <Button size="sm" variant="ghost" busy={pin.busy} onClick={() => void openApp()} title={body.appId ? 'Open the pinned app' : 'Keep this as an app in the workspace'}>
              {body.appId ? <AppWindow size={13} /> : <Pin size={13} />} {body.appId ? 'Open app' : 'Pin as app'}
            </Button>
          )}
          {(body.kind === 'html' || body.kind === 'svg') && (
            <Button size="sm" variant="ghost" onClick={() => setShowSource((v) => !v)}>
              {showSource ? 'Preview' : 'Source'}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={onCopy} title="Copy content">
            {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? 'Copied' : 'Copy'}
          </Button>
          <Button size="sm" variant="ghost" onClick={onDownload} title="Download">
            <Download size={13} />
          </Button>
        </div>
      </div>

      {body.summary && <p className="card__text">{body.summary}</p>}

      {body.kind === 'table' && body.table && (
        <div style={{ display: 'grid', gap: 8 }}>
          {body.table.rows.length > 6 && (
            <input
              className="text-input"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={`Filter ${body.table.rows.length} rows…`}
              style={{ maxWidth: 260 }}
            />
          )}
          <div style={{ overflowX: 'auto', border: '1px solid var(--edge)' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead>
                <tr>
                  {body.table.columns.map((col, idx) => (
                    <th key={idx} style={{ textAlign: 'left', borderBottom: '1px solid var(--edge)', padding: '6px 8px', background: 'var(--color-bg-subtle)' }}>
                      <button
                        type="button"
                        onClick={() => toggleSort(idx)}
                        style={{ all: 'unset', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 600 }}
                      >
                        <span>{col}</span>
                        <ArrowUpDown size={11} style={{ opacity: sortCol === idx ? 1 : 0.35 }} />
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sortedRows.slice(0, 200).map((row, ri) => (
                  <tr key={ri} style={{ borderBottom: '1px solid var(--edge-soft)' }}>
                    {body.table!.columns.map((_, ci) => (
                      <td key={ci} style={{ padding: '6px 8px', verticalAlign: 'top' }}>{row[ci] ?? ''}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {body.kind === 'chart' && body.chart && <ChartSvg chart={body.chart} />}

      {body.kind === 'code' && (
        <pre className="code" style={{ maxHeight: 420, overflow: 'auto', margin: 0 }}>{body.content}</pre>
      )}

      {(body.kind === 'html' || body.kind === 'svg') && (
        showSource ? (
          <pre className="code" style={{ maxHeight: 420, overflow: 'auto', margin: 0 }}>{body.content}</pre>
        ) : (
          row && chatId ? <ArtifactFrame body={body} src={`/api/frames/artifact/${chatId}/${row.seq}`} /> : <pre className="code" style={{ maxHeight: 420, overflow: 'auto', margin: 0 }}>{body.content}</pre>
        )
      )}
    </div>
  );
}
