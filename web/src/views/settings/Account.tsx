import { useState, type FormEvent } from 'react';
import type { NotificationPreferences } from '@shared/types';
import { api } from '../../lib/api';
import { browserNotificationPermission, requestBrowserNotificationPermission } from '../../lib/desktopNotify';
import { useAction, useLoad } from '../../lib/hooks';
import { useStore, type Theme } from '../../store';
import { GoogleSignIn } from '../../components/GoogleSignIn';
import { Badge, Button, Field, Notice, Section, Segmented, Toggle } from '../../components/ui';

export function AccountSettings() {
  const phone = !!window.kanoLaunch;
  const ownerName = useStore((s) => s.ownerName);
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  const config = useStore((s) => s.config);
  const notifPrefs = useLoad(() => api.get<NotificationPreferences>('/notifications/preferences'), [], ['notifications']);
  const [browserPerm, setBrowserPerm] = useState(browserNotificationPermission());
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [note, setNote] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const act = useAction();

  const updateNotif = (patch: Partial<NotificationPreferences>) => {
    void act.run(async () => {
      await api.put('/notifications/preferences', patch);
      notifPrefs.reload();
    }, (msg) => setNote({ tone: 'error', text: msg }));
  };

  const enableBrowserNotifs = () => {
    void act.run(async () => {
      const p = await requestBrowserNotificationPermission();
      setBrowserPerm(p);
      if (p === 'granted') setNote({ tone: 'ok', text: 'Browser notifications enabled.' });
      else if (p === 'denied') setNote({ tone: 'error', text: 'Browser notifications are blocked in your browser site settings.' });
    });
  };

  const testNotif = () => {
    void act.run(async () => {
      await api.post('/notifications/test', { title: 'Kano Bot', text: 'Kano notifications are live.' });
      setNote({ tone: 'ok', text: 'Sent a test notification.' });
    }, (msg) => setNote({ tone: 'error', text: msg }));
  };

  const change = (e: FormEvent) => {
    e.preventDefault();
    if (next !== again) return setNote({ tone: 'error', text: 'The two new passphrases are not the same.' });
    void act.run(async () => {
      await api.post('/auth/passphrase', { current: cur, next });
      window.dispatchEvent(new Event('kano:session-changed'));
      setCur('');
      setNext('');
      setAgain('');
      setShowPassphrase(false);
      setNote({ tone: 'ok', text: 'Passphrase changed. Other browsers have been signed out.' });
    }, (msg) => setNote({ tone: 'error', text: msg }));
  };

  const signOut = () => act.run(async () => {
    await api.post('/auth/logout');
    useStore.setState({ phase: 'login' });
  });

  const prefs = notifPrefs.data;

  return (
    <>
      <Section title="Appearance">
        <Segmented<Theme>
          label="Theme"
          value={theme}
          onChange={setTheme}
          options={[
            { value: 'system', label: 'Match this device' },
            { value: 'light', label: 'Light' },
            { value: 'dark', label: 'Dark' },
          ]}
        />
        <p className="muted">Timezone: {config?.timezone ?? 'Europe/London'}.</p>
      </Section>

      <Section title="Notifications" hint="Get alerted for approvals, finished background runs, playbooks, and agent notices.">
        {note && <Notice tone={note.tone}>{note.text}</Notice>}
        {prefs && (
          <div style={{ display: 'grid', gap: 10 }}>
            <div className="setting">
              <div>
                <b>{phone ? 'Live workspace alerts' : 'Desktop & browser alerts'}</b>
                <p>{phone ? 'Show alerts while Kano is open. These preferences also apply to the Mac and browser.' : 'Push live notifications when Kano needs your attention or finishes longer work.'}</p>
              </div>
              <Toggle label={phone ? "Enable live alerts" : "Enable desktop notifications"} checked={prefs.desktopEnabled} onChange={(v) => updateNotif({ desktopEnabled: v })} />
            </div>

            <div className="form__row">
              {!phone && <Badge tone={browserPerm === 'granted' ? 'ok' : 'neutral'}>
                Browser permission: {browserPerm}
              </Badge>}
              {!phone && browserPerm !== 'granted' && browserPerm !== 'unsupported' && (
                <Button size="sm" onClick={enableBrowserNotifs}>Allow browser alerts</Button>
              )}
              <Button size="sm" variant="secondary" busy={act.busy} onClick={testNotif}>Send test notification</Button>
            </div>

            <details className="autonomy-more">
              <summary>Notification triggers &amp; quiet hours</summary>
              <div style={{ display: 'grid', gap: 8, marginTop: 10 }}>
                <div className="setting"><div><b>Approvals &amp; questions</b></div><Toggle label="Notify on approvals" checked={prefs.onApproval} onChange={(v) => updateNotif({ onApproval: v })} /></div>
                <div className="setting"><div><b>Completed long runs &amp; errors</b></div><Toggle label="Notify on runs" checked={prefs.onRunComplete} onChange={(v) => updateNotif({ onRunComplete: v })} /></div>
                <div className="setting"><div><b>Scheduled &amp; event routines</b></div><Toggle label="Notify on routines" checked={prefs.onRoutine} onChange={(v) => updateNotif({ onRoutine: v })} /></div>
                <div className="setting"><div><b>Playbooks &amp; approval gates</b></div><Toggle label="Notify on playbooks" checked={prefs.onPlaybook} onChange={(v) => updateNotif({ onPlaybook: v })} /></div>
                <div className="setting"><div><b>Direct agent notices (send_notification)</b></div><Toggle label="Notify on agent alerts" checked={prefs.onAgentNotice} onChange={(v) => updateNotif({ onAgentNotice: v })} /></div>
                <div className="setting"><div><b>Notification sound</b></div><Toggle label="Play sound" checked={prefs.soundEnabled} onChange={(v) => updateNotif({ soundEnabled: v })} /></div>
                <div className="setting"><div><b>Quiet hours</b><p>Suppress normal notifications overnight (high-priority approvals still get through).</p></div><Toggle label="Quiet hours" checked={prefs.quietHoursEnabled} onChange={(v) => updateNotif({ quietHoursEnabled: v })} /></div>
                {prefs.quietHoursEnabled && (
                  <div className="grid2">
                    <Field label="Quiet start (HH:MM)">
                      <input className="text-input" value={prefs.quietStart} onChange={(e) => updateNotif({ quietStart: e.target.value })} placeholder="22:00" />
                    </Field>
                    <Field label="Quiet end (HH:MM)">
                      <input className="text-input" value={prefs.quietEnd} onChange={(e) => updateNotif({ quietEnd: e.target.value })} placeholder="07:00" />
                    </Field>
                  </div>
                )}
              </div>
            </details>
          </div>
        )}
      </Section>

      <Section title="Sign-in" hint={`Signed in as ${ownerName}. Separate from connected apps and agent models.`}>
        <GoogleSignIn />
      </Section>

      <Section title="Passphrase & session" hint="Required before changing sign-in settings.">
        <div className="form__row">
          <Button size="sm" onClick={() => setShowPassphrase((v) => !v)}>
            {showPassphrase ? 'Cancel passphrase change' : 'Change passphrase'}
          </Button>
          <Button size="sm" variant="ghost" busy={act.busy} onClick={signOut}>
            Sign out of this browser
          </Button>
        </div>
        {showPassphrase && (
          <form className="clean-composer" onSubmit={change}>
            <Field label="Current passphrase">
              <input className="text-input" type="password" value={cur} onChange={(e) => setCur(e.target.value)} autoComplete="current-password" required autoFocus />
            </Field>
            <div className="grid2">
              <Field label="New passphrase" hint="At least 10 characters.">
                <input className="text-input" type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" minLength={10} required />
              </Field>
              <Field label="Confirm new passphrase">
                <input className="text-input" type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" required />
              </Field>
            </div>
            <div className="form__row">
              <Button variant="primary" size="sm" type="submit" busy={act.busy}>Update passphrase</Button>
              <Button size="sm" variant="ghost" onClick={() => setShowPassphrase(false)}>Cancel</Button>
            </div>
          </form>
        )}
      </Section>

      <details className="autonomy-more">
        <summary>Using Kano Bot from your iPhone</summary>
        <p className="muted" style={{ marginTop: 8 }}>
          Kano Bot listens only on this Mac. Use Tailscale to give this Mac a private HTTPS address reachable only from your own devices, then sign in with the same passphrase. See <code>docs/OPERATIONS.md</code>. Never expose it directly on the public internet.
        </p>
      </details>

      <div className="clean-bar" style={{ marginTop: 12 }}>
        <span className="card__fine">Kano Bot {config?.version}</span>
        <Button
          size="sm"
          variant="ghost"
          busy={act.busy}
          onClick={() => {
            void act.run(async () => {
              await api.post('/onboarding/reopen');
              useStore.setState({ onboarding: 'again' });
            }, (msg) => setNote({ tone: 'error', text: msg }));
          }}
        >
          Show welcome guide again
        </Button>
      </div>
    </>
  );
}


