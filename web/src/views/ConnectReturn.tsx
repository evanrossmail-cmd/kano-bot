// Where an app's sign-in window lands when it comes back to Kanto Bot
// (/?connect=<attempt>). It asks the server how that attempt really ended (the
// server checks with the connection platform; nothing in the address is
// trusted) and says so. The main window hears about it on its own.
import { useEffect, useState } from 'react';
import { ServiceMark } from '../components/ServiceMark';
import { CircleAlert, CircleCheck } from 'lucide-react';
import type { Settled } from '../components/apps';
import { Button, Spinner } from '../components/ui';
import { api, errorText } from '../lib/api';

export function ConnectReturn({ attemptId }: { attemptId: string }) {
  const [r, setR] = useState<Settled | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const inPopup = !!window.opener && window.opener !== window;

  useEffect(() => {
    let live = true;
    api.post<Settled>(`/apps/attempts/${encodeURIComponent(attemptId)}/settle`).then(
      (s) => {
        if (!live) return;
        setR(s);
        // The app may take a moment to confirm: look again a few times before saying it is not finished.
        if (s.status === 'pending' && tries < 5) setTimeout(() => live && setTries((n) => n + 1), 1500);
        if (s.status !== 'pending' && inPopup) window.opener.postMessage({ type: 'kano:connection-return', attemptId }, location.origin);
        if (s.status === 'connected' && inPopup) setTimeout(() => { if (live) window.close(); }, 1400);
      },
      (e) => live && setError(errorText(e)),
    );
    return () => { live = false; };
  }, [attemptId, tries, inPopup]);

  const back = () => { if (inPopup) window.close(); else window.location.assign('/?settings=apps'); };
  const waiting = !error && (!r || (r.status === 'pending' && tries < 5));
  const app = r && <span className="service-name"><ServiceMark id={r.toolkit} size={24} />{r.toolkitName}</span>;
  return (
    <div className="auth">
      <div className="auth__card connect-return" role="status" aria-live="polite">
        {waiting ? (
          <><Spinner size={22} /><h1 className="auth__title">Checking the connection…</h1></>
        ) : error ? (
          <><CircleAlert size={30} className="connect-return__icon is-bad" /><h1 className="auth__title">This could not be checked</h1><p className="auth__text">{error}</p></>
        ) : r!.status === 'connected' ? (
          <>
            <CircleCheck size={34} className="connect-return__icon is-ok" />
            <h1 className="auth__title">{app} is connected</h1>
            <p className="auth__text">{r!.detail ? r!.detail : r!.grantedTo ? `${r!.grantedTo} can now use it. Its task has been queued to continue.` : 'No agent can use it yet. Choose which agents may, under Connected apps.'}</p>
          </>
        ) : r!.status === 'pending' ? (
          <><CircleAlert size={30} className="connect-return__icon" /><h1 className="auth__title">{app} is not connected yet</h1><p className="auth__text">The sign-in was not finished. Nothing has been connected. You can start again from Connected apps.</p></>
        ) : (
          <><CircleAlert size={30} className="connect-return__icon is-bad" /><h1 className="auth__title">{app} was not connected</h1><p className="auth__text">{r!.detail ?? 'The sign-in did not complete.'} Nothing has been connected.</p></>
        )}
        {!waiting && <Button variant="primary" className="auth__submit" onClick={back}>{inPopup ? 'Close this window' : 'Back to Kanto Bot'}</Button>}
      </div>
    </div>
  );
}
