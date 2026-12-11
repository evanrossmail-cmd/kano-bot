import { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from '../store';
import { errorText } from './api';

export interface Loaded<T> { data: T | undefined; error: string | null; loading: boolean; reload: () => void; setData: (d: T) => void }

/**
 * Loads something from the server and keeps it fresh: it is read again when
 * `deps` change and whenever the server reports a change to any kind named in `watch`.
 */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[], watch: string[] = []): Loaded<T> {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [n, setN] = useState(0);
  const ticks = useStore((s) => `${s.resyncTick}:${watch.map((w) => s.tick[w] ?? 0).join(',')}`);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const hasDataRef = useRef(false);
  const seq = useRef(0);
  useEffect(() => {
    const mine = ++seq.current;
    if (!hasDataRef.current) setLoading(true);
    fnRef.current().then(
      (d) => { if (mine === seq.current) { hasDataRef.current = true; setData(d); setError(null); setLoading(false); } },
      (e) => { if (mine === seq.current) { setError(errorText(e)); setLoading(false); } },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, ticks, n]);
  const reload = useCallback(() => setN((x) => x + 1), []);
  const setDataWrapped = useCallback((d: T) => { hasDataRef.current = true; setData(d); }, []);
  return { data, error, loading, reload, setData: setDataWrapped };
}

/** Debounces a fast-changing value (e.g., search input) by `ms` milliseconds. */
export function useDebouncedValue<T>(value: T, ms = 200): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return debounced;
}

/** True on phone-sized screens, where only one panel is shown at a time. */
export function useNarrow(maxWidth = 860): boolean {
  const q = `(max-width: ${maxWidth}px)`;
  const [narrow, setNarrow] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const on = () => setNarrow(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [q]);
  return narrow;
}

/** Runs an action with a busy flag and reports failures as a toast (or to `onError`). */
export function useAction(): { busy: boolean; run: <T>(fn: () => Promise<T>, onError?: (msg: string, e: unknown) => void) => Promise<T | undefined> } {
  const [busy, setBusy] = useState(false);
  const pending = useRef(0);
  const run = useCallback(async <T,>(fn: () => Promise<T>, onError?: (msg: string, e: unknown) => void) => {
    pending.current += 1;
    setBusy(true);
    try { return await fn(); }
    catch (e) { if (onError) onError(errorText(e), e); else useStore.getState().notify(errorText(e), 'error'); return undefined; }
    finally {
      pending.current = Math.max(0, pending.current - 1);
      if (pending.current === 0) setBusy(false);
    }
  }, []);
  return { busy, run };
}

/** Re-renders every `ms` while `active`, for elapsed-time labels. */
export function useNow(active: boolean, ms = 1000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [active, ms]);
  return now;
}
