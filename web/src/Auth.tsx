import { useEffect, useState, type FormEvent } from 'react';
import { SIGNIN_PROBLEM } from './App';
import { BrandMark } from './avatar/Avatar';
import { Button, Field, Notice } from './components/ui';
import { api, errorText } from './lib/api';
import { useStore } from './store';

/**
 * First-run setup (only on the Mac itself) and sign-in. One owner; no accounts to
 * manage. The passphrase always works. "Continue with Google" appears once the
 * owner has set it up and linked their account; it only proves who you are.
 */
export function Auth() {
  const phase = useStore((s) => s.phase);
  const auth = useStore((s) => s.auth);
  const init = useStore((s) => s.init);
  const [name, setName] = useState('');
  const [agentName, setAgentName] = useState('Kano');
  const [pass, setPass] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setup = phase === 'setup';
  const [leaving, setLeaving] = useState(false);

  // Coming back from Google without being signed in: /?signin=<reason>
  useEffect(() => {
    const reason = new URLSearchParams(location.search).get('signin');
    if (!reason) return;
    setError(SIGNIN_PROBLEM[reason] ?? SIGNIN_PROBLEM.failed);
    history.replaceState(null, '', '/');
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (setup && pass !== again) return setError('The two passphrases are not the same.');
    setBusy(true);
    try {
      if (setup) await api.post('/auth/setup', { name: name.trim(), passphrase: pass, agentName: agentName.trim() });
      else await api.post('/auth/login', { passphrase: pass });
      useStore.setState({ phase: 'loading' });
      await init();
    } catch (err) { setError(errorText(err)); }
    finally { setBusy(false); }
  };

  return (
    <div className="auth">
      <form className="auth__card" onSubmit={submit}>
        <div className="auth__brand"><BrandMark size={40} /><span>Kano Bot</span></div>
        {setup ? (
          auth?.canSetupHere ? (
            <>
              <h1 className="auth__title">Set up Kano Bot</h1>
              <p className="auth__text">This creates the one owner of this installation and your main agent. Everything stays on this Mac.</p>
              <Field label="Your name"><input className="text-input" value={name} onChange={(e) => setName(e.target.value)} autoFocus autoComplete="name" required maxLength={60} /></Field>
              <Field label="Name for your main agent" hint="You can rename it, and add more agents, later."><input className="text-input" value={agentName} onChange={(e) => setAgentName(e.target.value)} required maxLength={40} /></Field>
              <Field label="Passphrase" hint="At least 10 characters. You will use it to sign in from your Mac and iPhone."><input className="text-input" type="password" value={pass} onChange={(e) => setPass(e.target.value)} autoComplete="new-password" required minLength={10} /></Field>
              <Field label="Passphrase again"><input className="text-input" type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" required /></Field>
            </>
          ) : (
            <>
              <h1 className="auth__title">Finish setup on the Mac</h1>
              <Notice tone="warn">Kano Bot has not been set up yet. For safety, first-run setup only works in a browser on the Mac that runs it (http://localhost:8787). Do that once, then sign in here.</Notice>
            </>
          )
        ) : (
          <>
            <h1 className="auth__title">Welcome back</h1>
            {auth?.methods?.google && (
              <>
                <a className={`btn btn--secondary auth__google${leaving ? ' is-leaving' : ''}`} href="/api/auth/google/start" onClick={() => setLeaving(true)}><span className="gmark" aria-hidden>G</span>Continue with Google</a>
                <div className="auth__or" role="separator"><span>or</span></div>
              </>
            )}
            <Field label="Passphrase"><input className="text-input" type="password" value={pass} onChange={(e) => setPass(e.target.value)} autoFocus={!auth?.methods?.google} autoComplete="current-password" required /></Field>
          </>
        )}
        {error && <Notice tone="error">{error}</Notice>}
        {(!setup || auth?.canSetupHere) && <Button variant="primary" type="submit" busy={busy} className="auth__submit">{setup ? 'Create and continue' : auth?.methods?.google ? 'Sign in with passphrase' : 'Sign in'}</Button>}
        {!setup && <p className="auth__foot">This browser stays signed in for 30 days, renewed while you use it.</p>}
        {auth?.testMode && <p className="auth__foot">Test mode</p>}
      </form>
    </div>
  );
}
