import { useEffect, useState, type FormEvent } from 'react';
import { Bell, Contrast, KeyRound, LogIn, Monitor, Moon, Sun, Smartphone } from 'lucide-react';
import type { NotificationPreferences } from '@shared/types';
import { api } from '../../lib/api';
import { browserNotificationPermission, requestBrowserNotificationPermission } from '../../lib/desktopNotify';
import { useAction, useLoad } from '../../lib/hooks';
import { disableWebPush, enableWebPush, needsHomeScreen, refreshWebPush, webPushActive, webPushSupported } from '../../lib/webPush';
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
  const [closedAlerts, setClosedAlerts] = useState(webPushActive());
  useEffect(() => { void refreshWebPush().then(setClosedAlerts, () => {}); }, []);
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
      if (p === 'denied') return setNote({ tone: 'error', text: 'Notifications for Kanto are blocked. Allow them in this device’s settings, then try again.' });
      if (p !== 'granted') return;
      if (webPushSupported()) setClosedAlerts(await enableWebPush());
      setNote({ tone: 'ok', text: webPushSupported() ? 'Alerts are on for this device, even when Kanto is closed.' : 'Alerts are on while Kanto is open in this browser.' });
    }, (msg) => setNote({ tone: 'error', text: msg }));
  };

  const disableClosedAlerts = () => {
    void act.run(async () => {
      await disableWebPush();
      setClosedAlerts(false);
      setNote({ tone: 'ok', text: 'This device will no longer get alerts when Kanto is closed.' });
    }, (msg) => setNote({ tone: 'error', text: msg }));
  };

  const testNotif = () => {
    void act.run(async () => {
      await api.post('/notifications/test', { title: 'Kanto Bot', text: 'Kanto notifications are live.' });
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
    await disableWebPush().catch(() => {});
    await api.post('/auth/logout');
    useStore.setState({ phase: 'login' });
  });

  const prefs = notifPrefs.data;

  return (
    <>
      <Section icon={Contrast} title="Appearance">
        <Segmented<Theme>
          label="Theme"
          value={theme}
          onChange={setTheme}
          options={[
            { value: 'system', icon: Monitor, label: 'Match this device' },
            { value: 'light', icon: Sun, label: 'Light' },
            { value: 'dark', icon: Moon, label: 'Dark' },
          ]}
        />
        <p className="muted">Timezone: {config?.timezone ?? 'Europe/London'}.</p>
      </Section>

      <Section icon={Bell} title="Notifications" hint="Get alerted for approvals, finished background runs, playbooks, and agent notices.">
        {note && <Notice tone={note.tone}>{note.text}</Notice>}
        {prefs && (
          <div style={{ display: 'grid', gap: 10 }}>
            <div className="setting">
              <div>
                <b>{phone ? 'Live workspace alerts' : 'Desktop & browser alerts'}</b>
                <p>{phone ? 'Show alerts while Kanto is open. These preferences also apply to the Mac and browser.' : 'Push live notifications when Kanto needs your attention or finishes longer work.'}</p>
              </div>
              <Toggle label={phone ? "Enable live alerts" : "Enable desktop notifications"} checked={prefs.desktopEnabled} onChange={(v) => updateNotif({ desktopEnabled: v })} />
            </div>

            <div className="form__row">
              {!phone && <Badge tone={closedAlerts || browserPerm === 'granted' ? 'ok' : 'neutral'}>
                This device: {closedAlerts ? 'on, even when closed' : browserPerm === 'granted' ? 'only while Kanto is open' : browserPerm === 'denied' ? 'blocked' : 'off'}
              </Badge>}
              {!phone && browserPerm !== 'unsupported' && !closedAlerts && (browserPerm !== 'granted' || webPushSupported()) && (
                <Button size="sm" busy={act.busy} onClick={enableBrowserNotifs}>Turn on alerts on this device</Button>
              )}
              {closedAlerts && <Button size="sm" variant="ghost" busy={act.busy} onClick={disableClosedAlerts}>Turn off here</Button>}
              <Button size="sm" variant="secondary" busy={act.busy} onClick={testNotif}>Send test notification</Button>
            </div>

            {needsHomeScreen() && <Notice tone="info">To get alerts on this iPhone or iPad, tap Share, then Add to Home Screen. Open Kanto from its new icon, sign in, and turn on alerts here.</Notice>}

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

      <Section icon={LogIn} title="Sign-in" hint={`Signed in as ${ownerName}. Separate from connected apps and agent models.`}>
        <GoogleSignIn />
      </Section>

      <Section icon={KeyRound} title="Passphrase & session" hint="Required before changing sign-in settings.">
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

      <ApnsPushSection />

      <details className="autonomy-more">
        <summary>Using Kanto Bot from your iPhone</summary>
        <p className="muted" style={{ marginTop: 8 }}>
          Kanto Bot listens only on this Mac. Use Tailscale to give this Mac a private HTTPS address reachable only from your own devices, then sign in with the same passphrase. See <code>docs/OPERATIONS.md</code>. Never expose it directly on the public internet.
        </p>
      </details>

      <div className="clean-bar" style={{ marginTop: 12 }}>
        <span className="card__fine">Kanto Bot {config?.version}</span>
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

interface ApnsStatus {
  configured: boolean;
  teamId: string;
  keyId: string;
  bundleId: string;
  sandbox: boolean;
  registeredDevices: number;
}

function ApnsPushSection() {
  const [st, setSt] = useState<ApnsStatus | null>(null);
  const [editing, setEditing] = useState(false);
  const [teamId, setTeamId] = useState('');
  const [keyId, setKeyId] = useState('');
  const [bundleId, setBundleId] = useState('dev.kanobot.iphone');
  const [p8Key, setP8Key] = useState('');
  const [sandbox, setSandbox] = useState(true);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const act = useAction();

  useEffect(() => {
    void api.get<ApnsStatus>('/notifications/apns').then((s) => {
      setSt(s);
      setTeamId(s.teamId || '');
      setKeyId(s.keyId || '');
      setBundleId(s.bundleId || 'dev.kanobot.iphone');
      setSandbox(s.sandbox ?? true);
    }).catch(() => {});
  }, []);

  const save = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      const next = await api.put<ApnsStatus>('/notifications/apns', { teamId, keyId, bundleId, p8Key: p8Key || undefined, sandbox });
      setSt(next);
      setP8Key('');
      setEditing(false);
      setMsg({ tone: 'ok', text: 'Apple Push Notification key saved securely in Keychain.' });
    }, (err) => setMsg({ tone: 'error', text: err }));
  };

  return (
    <Section
      icon={Smartphone}
      title="iPhone & native push alerts"
      hint="Kanto delivers native notifications with one-tap Allow / Deny approval buttons on iPhone and Mac. iPhone works automatically while open or via Background Refresh; add an optional Apple APNs key for instant lock-screen push even when the app is closed."
      action={
        <div className="row" style={{ gap: 6 }}>
          <Button
            size="sm"
            onClick={() => void act.run(async () => {
              await api.post('/notifications/test', { title: 'Kanto Bot', text: 'Native notifications are active.' });
              setMsg({ tone: 'ok', text: 'Test alert sent.' });
            }, (err) => setMsg({ tone: 'error', text: err }))}
          >
            Send test alert
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setEditing((v) => !v)}>
            {editing ? 'Close' : st?.configured ? 'Edit APNs key' : 'Configure APNs'}
          </Button>
        </div>
      }
    >
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <Badge tone={st?.configured ? 'ok' : 'neutral'}>{st?.configured ? 'APNs active' : 'Local + Background Refresh'}</Badge>
        <Badge>{st?.registeredDevices ?? 0} iOS push device{(st?.registeredDevices ?? 0) === 1 ? '' : 's'}</Badge>
      </div>
      {msg && <div style={{ marginTop: 8 }}><Notice tone={msg.tone}>{msg.text}</Notice></div>}
      {editing && (
        <form onSubmit={save} className="stack" style={{ marginTop: 10, gap: 8 }}>
          <div className="grid3">
            <Field label="Apple Team ID">
              <input className="text-input" value={teamId} onChange={(e) => setTeamId(e.target.value)} placeholder="ABCDE12345" required />
            </Field>
            <Field label="APNs Key ID">
              <input className="text-input" value={keyId} onChange={(e) => setKeyId(e.target.value)} placeholder="12345ABCDE" required />
            </Field>
            <Field label="iOS Bundle ID">
              <input className="text-input" value={bundleId} onChange={(e) => setBundleId(e.target.value)} placeholder="dev.kanobot.iphone" required />
            </Field>
          </div>
          <Field label="AuthKey .p8 contents (stored in Keychain)">
            <textarea className="text-input" rows={4} value={p8Key} onChange={(e) => setP8Key(e.target.value)} placeholder="-----BEGIN PRIVATE KEY-----&#10;...&#10;-----END PRIVATE KEY-----" />
          </Field>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <Toggle checked={sandbox} onChange={setSandbox} label="Development / Xcode sandbox APNs" />
            <div className="row" style={{ gap: 6 }}>
              {st?.configured && (
                <Button size="sm" variant="ghost" onClick={() => void act.run(async () => {
                  const next = await api.del<ApnsStatus>('/notifications/apns');
                  setSt(next);
                  setEditing(false);
                }, (err) => setMsg({ tone: 'error', text: err }))}>
                  Remove key
                </Button>
              )}
              <Button size="sm" variant="primary" type="submit" busy={act.busy}>Save APNs key</Button>
            </div>
          </div>
        </form>
      )}
    </Section>
  );
}


