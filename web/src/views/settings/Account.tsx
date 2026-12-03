import { useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { useAction } from '../../lib/hooks';
import { useStore, type Theme } from '../../store';
import { GoogleSignIn } from '../../components/GoogleSignIn';
import { Button, Field, Notice, Section, Segmented } from '../../components/ui';

export function AccountSettings() {
  const ownerName = useStore((s) => s.ownerName);
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  const config = useStore((s) => s.config);
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [note, setNote] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const act = useAction();
  const change = (e: FormEvent) => {
    e.preventDefault();
    if (next !== again) return setNote({ tone: 'error', text: 'The two new passphrases are not the same.' });
    void act.run(async () => { await api.post('/auth/passphrase', { current: cur, next }); setCur(''); setNext(''); setAgain(''); setNote({ tone: 'ok', text: 'Passphrase changed. Other browsers have been signed out.' }); }, (msg) => setNote({ tone: 'error', text: msg }));
  };
  const signOut = () => act.run(async () => { await api.post('/auth/logout'); useStore.setState({ phase: 'login' }); });
  return (
    <>
      <Section title="Appearance">
        <Segmented<Theme> label="Theme" value={theme} onChange={setTheme} options={[{ value: 'system', label: 'Match this device' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} />
        <p className="muted">Dates and times are shown the British way, in {config?.timezone ?? 'Europe/London'} time.</p>
      </Section>
      <Section title="Ways to sign in" hint={`Signed in as ${ownerName}. There is one owner. Signing in to Kano Bot is separate from the apps you connect and from each agent's model: it gives access to neither.`}>
        <GoogleSignIn />
      </Section>
      <Section title="Passphrase" hint="Always works, and is asked again before anything about signing in is changed. Anyone with the passphrase and a way to reach this Mac has full access.">
        <form className="form" onSubmit={change}>
          <Field label="Current passphrase"><input className="text-input" type="password" value={cur} onChange={(e) => setCur(e.target.value)} autoComplete="current-password" required /></Field>
          <div className="grid2">
            <Field label="New passphrase" hint="At least 10 characters."><input className="text-input" type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" minLength={10} required /></Field>
            <Field label="New passphrase again"><input className="text-input" type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" required /></Field>
          </div>
          {note && <Notice tone={note.tone}>{note.text}</Notice>}
          <div className="form__row"><Button variant="primary" type="submit" busy={act.busy}>Change passphrase</Button><Button variant="ghost" busy={act.busy} onClick={signOut}>Sign out of this browser</Button></div>
        </form>
      </Section>
      <Section title="Using it from your iPhone">
        <p className="muted">Kano Bot listens only on this Mac. To reach it from your phone, use Tailscale: it gives the Mac a private HTTPS address that only your own devices can open, and you sign in there with the same passphrase. The setup steps are in <code>docs/OPERATIONS.md</code>. Do not forward a port from your router or put it on the public internet.</p>
      </Section>
      <Section title="Welcome guide" hint="The short guide to signing in and connecting apps.">
        <Button size="sm" busy={act.busy} onClick={() => { void act.run(async () => { await api.post('/onboarding/reopen'); useStore.setState({ onboarding: 'again' }); }, (msg) => setNote({ tone: 'error', text: msg })); }}>Show the guide again</Button>
      </Section>
      <p className="card__fine">Kano Bot {config?.version}</p>
    </>
  );
}
