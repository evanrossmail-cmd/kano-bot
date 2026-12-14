// Shared pieces for connecting an app: the logo, and the one function every
// Connect button uses.
//
// Connecting always goes: Kano Bot records the attempt, the app's own sign-in
// opens in a small window (run by the connection platform), and that window
// comes back to Kano Bot, where the server checks with the platform that the
// connection really exists before anything is shown as connected.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api, errorText, openPopup } from '../lib/api';

export function AppLogo({ src, name, size }: { src?: string; name: string; size?: number }) {
  const [broken, setBroken] = useState(false);
  const style = size ? { width: size, height: size } : undefined;
  return src && !broken
    ? <img className="app-logo" src={src} alt="" style={style} onError={() => setBroken(true)} />
    : <span className="app-logo app-logo--blank" style={style} aria-hidden>{name[0]?.toUpperCase()}</span>;
}

export interface Settled { status: 'connected' | 'pending' | 'failed'; toolkit: string; toolkitName: string; detail?: string; grantedTo?: string | null }

/**
 * Start connecting an app and follow it to the end.
 *   pending   the app whose sign-in window is open
 *   connect   call from a click, so the browser allows the window to open
 */
export function useConnect(onSettled?: (r: Settled) => void) {
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<{ msg: string; need?: string } | null>(null);
  const attempt = useRef<string | null>(null);
  const popupRef = useRef<Window | null>(null);
  const cb = useRef(onSettled);
  cb.current = onSettled;

  const cancel = useCallback(() => {
    attempt.current = null;
    try { popupRef.current?.close(); } catch { /* cross-origin or already closed */ }
    popupRef.current = null;
    setPending(null);
  }, []);

  const check = useCallback(async (popupClosed = false) => {
    const id = attempt.current;
    if (!id) return;
    try {
      const r = await api.post<Settled>(`/apps/attempts/${id}/settle`);
      if (r.status === 'pending') {
        if (popupClosed) {
          attempt.current = null;
          popupRef.current = null;
          setPending(null);
        }
        return;
      }
      attempt.current = null;
      popupRef.current = null;
      setPending(null);
      if (r.status === 'failed') setError({ msg: r.detail ?? `${r.toolkitName} did not finish connecting. You can try again.` });
      cb.current?.(r);
    } catch {
      if (popupClosed) {
        attempt.current = null;
        popupRef.current = null;
        setPending(null);
      }
    }
  }, []);

  // Coming back to this window after the sign-in window: ask the server how it ended.
  useEffect(() => {
    const message = (e: MessageEvent) => { if (e.origin === location.origin && e.data?.type === 'kano:connection-return' && e.data.attemptId === attempt.current) void check(); };
    const on = () => {
      if (!attempt.current || document.visibilityState !== 'visible') return;
      const closed = !!popupRef.current && popupRef.current.closed;
      void check(closed);
    };
    window.addEventListener('message', message);
    window.addEventListener('focus', on);
    document.addEventListener('visibilitychange', on);
    return () => { window.removeEventListener('message', message); window.removeEventListener('focus', on); document.removeEventListener('visibilitychange', on); };
  }, [check]);

  // If the user closes the OAuth popup directly without finishing, settle once and release the pending state.
  useEffect(() => {
    if (!pending) return;
    const t = window.setInterval(() => {
      if (popupRef.current && popupRef.current.closed) {
        popupRef.current = null;
        void check(true);
      }
    }, 600);
    return () => window.clearInterval(t);
  }, [pending, check]);

  const connect = useCallback(async (toolkit: string, card?: { chatId: string; seq: number }) => {
    setError(null);
    setPending(toolkit);
    // Opened straight away, while this is still the click, so the browser allows it; the address is filled in when it arrives.
    const phone = window.webkit?.messageHandlers?.kano;
    const popup = phone ? null : openPopup('about:blank');
    popupRef.current = popup;
    try {
      const r = await api.post<{ redirectUrl: string; attemptId: string }>('/apps/connect', { toolkit, ...(card ?? {}) });
      attempt.current = r.attemptId;
      if (phone) phone.postMessage({ type: 'connect', url: r.redirectUrl });
      else if (popup) popup.location.href = r.redirectUrl;
      else window.location.assign(r.redirectUrl);
    } catch (e) {
      popup?.close();
      popupRef.current = null;
      setPending(null);
      setError({ msg: errorText(e), need: e instanceof ApiError ? e.data.need : undefined });
    }
  }, []);

  return { pending, error, connect, check, cancel, clearError: () => setError(null) };
}
