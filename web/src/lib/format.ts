// Dates, numbers and money, shown the British way and in the timezone the
// server is configured for (Europe/London unless changed).
import { useStore } from '../store';

const tz = () => useStore.getState().config?.timezone ?? 'Europe/London';
const dtfCache = new Map<string, Intl.DateTimeFormat>();
const nfCache = new Map<string, Intl.NumberFormat>();

const fmt = (key: string, opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat => {
  const zone = tz();
  const full = `${zone}|${key}`;
  let cached = dtfCache.get(full);
  if (!cached) {
    try {
      cached = new Intl.DateTimeFormat('en-GB', { timeZone: zone, ...opts });
    } catch {
      cached = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', ...opts });
    }
    if (dtfCache.size > 64) dtfCache.clear();
    dtfCache.set(full, cached);
  }
  return cached;
};

const dayKey = (ts: number) => fmt('day', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(ts);

export const clock = (ts: number) => fmt('clock', { hour: '2-digit', minute: '2-digit', hour12: false }).format(ts);
export const fullDate = (ts: number) => fmt('full', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).format(ts);
export const dateTime = (ts: number) => `${fmt('date', { day: 'numeric', month: 'short', year: 'numeric' }).format(ts)}, ${clock(ts)}`;

/** "Today 09:02" / "Yesterday 23:24" / "Fri 6 Nov 15:56" */
export function dividerLabel(ts: number, now = Date.now()): string {
  if (dayKey(ts) === dayKey(now)) return `Today ${clock(ts)}`;
  if (dayKey(ts) === dayKey(now - 86_400_000)) return `Yesterday ${clock(ts)}`;
  const sameYear = fmt('year', { year: 'numeric' }).format(ts) === fmt('year', { year: 'numeric' }).format(now);
  const f = sameYear
    ? fmt('div-same', { weekday: 'short', day: 'numeric', month: 'short' })
    : fmt('div-year', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  return `${f.format(ts)} ${clock(ts)}`;
}

export function relativeShort(ts: number, now = Date.now()): string {
  const s = (now - ts) / 1000;
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (dayKey(ts) === dayKey(now)) return clock(ts);
  if (s < 7 * 86400) return fmt('wk', { weekday: 'short' }).format(ts);
  return fmt('dm', { day: 'numeric', month: 'short' }).format(ts);
}

export function ago(ts: number | null | undefined, now = Date.now()): string {
  if (!ts) return 'never';
  const s = Math.max(0, (now - ts) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.round(s / 86400)} d ago`;
  return dateTime(ts);
}

export function until(ts: number | null | undefined, now = Date.now()): string {
  if (!ts) return 'not scheduled';
  const s = (ts - now) / 1000;
  if (s <= 0) return 'due now';
  if (s < 3600) return `in ${Math.max(1, Math.round(s / 60))} min`;
  if (s < 86400) return `in ${Math.round(s / 3600)} h`;
  return dateTime(ts);
}

/** Compact elapsed: "12s", "3m", "1h 4m". */
export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export function duration(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)} s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  return `${(seconds / 3600).toFixed(1)} h`;
}

export function tokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(2)}M`;
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Money from a US-dollar amount, converted only when the owner has entered a rate. */
export function money(usd: number | null | undefined, display: { currency: 'GBP' | 'USD'; usdToDisplay: number }): string {
  if (usd == null) return 'unavailable';
  const v = usd * display.usdToDisplay;
  const digits = v !== 0 && Math.abs(v) < 1 ? 4 : 2;
  const key = `${display.currency}|${digits}`;
  let nf = nfCache.get(key);
  if (!nf) {
    nf = new Intl.NumberFormat('en-GB', { style: 'currency', currency: display.currency, minimumFractionDigits: 2, maximumFractionDigits: digits });
    nfCache.set(key, nf);
  }
  return nf.format(v);
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
