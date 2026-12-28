import { useEffect, useState, type FormEvent } from 'react';
import { ServiceMark } from './components/ServiceMark';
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
  const [agentName, setAgentName] = useState('Kanto');
  const [pass, setPass] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setup = phase === 'setup';
  const [leaving, setLeaving] = useState(false);
  const [recovering, setRecovering] = useState(false);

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

  if (!setup && recovering) return <Recovery onBack={() => setRecovering(false)} />;
  return (
    <div className="auth">
      <form className="auth__card" onSubmit={submit}>
        <div className="auth__brand"><BrandMark size={40} /><span>Kanto Bot</span></div>
        {setup ? (
          auth?.canSetupHere ? (
            <>
              <h1 className="auth__title">Set up Kanto Bot</h1>
              <p className="auth__text">This creates the one owner of this installation and your main agent. Everything stays on this Mac.</p>
              <Field label="Your name"><input className="text-input" value={name} onChange={(e) => setName(e.target.value)} autoFocus autoComplete="name" required maxLength={60} /></Field>
              <Field label="Name for your main agent" hint="You can rename it, and add more agents, later."><input className="text-input" value={agentName} onChange={(e) => setAgentName(e.target.value)} required maxLength={40} /></Field>
              <Field label="Passphrase" hint="At least 10 characters. You will use it to sign in from your Mac and iPhone."><input className="text-input" type="password" value={pass} onChange={(e) => setPass(e.target.value)} autoComplete="new-password" required minLength={10} /></Field>
              <Field label="Passphrase again"><input className="text-input" type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" required /></Field>
            </>
          ) : (
            <>
              <h1 className="auth__title">Finish setup on the Mac</h1>
              <Notice tone="warn">Kanto Bot has not been set up yet. For safety, first-run setup only works in a browser on the Mac that runs it (http://localhost:8787). Do that once, then sign in here.</Notice>
            </>
          )
        ) : (
          <>
            <h1 className="auth__title">Welcome back</h1>
            {auth?.methods?.google && (
              <>
                <a className={`btn btn--secondary auth__google${leaving ? ' is-leaving' : ''}`} href="/api/auth/google/start" onClick={() => setLeaving(true)}><ServiceMark id="google" size={22} />Continue with Google</a>
                <div className="auth__or" role="separator"><span>or</span></div>
              </>
            )}
            <Field label="Passphrase"><input className="text-input" type="password" value={pass} onChange={(e) => setPass(e.target.value)} autoFocus={!auth?.methods?.google} autoComplete="current-password" required /></Field>
          </>
        )}
        {error && <Notice tone="error">{error}</Notice>}
        {(!setup || auth?.canSetupHere) && <Button variant="primary" type="submit" busy={busy} className="auth__submit">{setup ? 'Create and continue' : auth?.methods?.google ? 'Sign in with passphrase' : 'Sign in'}</Button>}
        {!setup && <Button variant="ghost" disabled={busy || leaving} onClick={() => {
          setPass(''); setError(null); setRecovering(true);
        }}>Forgot passphrase?</Button>}
        {!setup && <p className="auth__foot">This browser stays signed in for 30 days, renewed while you use it.</p>}
        {auth?.testMode && <p className="auth__foot">Test mode</p>}
      </form>
    </div>
  );
}

function Recovery({ onBack }: { onBack: () => void }) {
  const [step, setStep] = useState<'start' | 'enter' | 'sent' | 'done'>('start');
  const [busy, setBusy] = useState<'send' | 'reset' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [next, setNext] = useState('');
  const [confirmation, setConfirmation] = useState('');

  async function send() {
    if (busy) return;
    setError(null);
    setBusy('send');
    try {
      await api.post('/auth/recovery/request');
      setCode('');
      setStep('sent');
    } catch (err) { setError(errorText(err)); }
    finally { setBusy(null); }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (step === 'start') return send();
    if (busy || step === 'done') return;
    if (!/^[0-9]{8}$/.test(code.trim())) return setError('Enter the 8-digit code from your email.');
    if (!next.trim() || next.length < 10 || next.length > 400) return setError('Use 10 to 400 characters.');
    if (next !== confirmation) return setError('The passphrases don’t match.');
    setBusy('reset');
    setError(null);
    try {
      await api.post('/auth/recovery/reset', { code: code.trim(), next });
      setCode(''); setNext(''); setConfirmation('');
      setStep('done');
    } catch (err) { setError(errorText(err)); }
    finally { setBusy(null); }
  }

  return (
    <div className="auth">
      <form className="auth__card" onSubmit={submit}>
        <div className="auth__brand"><BrandMark size={40} /><span>Kanto Bot</span></div>
        <h1 className="auth__title">{step === 'done' ? 'Passphrase changed' : 'Reset passphrase'}</h1>
        {step === 'done' ? (
          <p role="status" className="auth__text">You’ve been signed out on every device. Sign in again with your new passphrase.</p>
        ) : step === 'start' ? (
          <p className="auth__text">Kanto will send an 8-digit code to the recovery email verified on your workspace Mac.</p>
        ) : (
          <>
            <p role="status" className="auth__text">{step === 'sent' ? 'Check your recovery inbox. Your latest code expires in 10 minutes.' : 'Enter the latest code from your recovery email.'}</p>
            <Field label="8-digit code"><input className="text-input" autoFocus inputMode="numeric" autoComplete="one-time-code" value={code} onChange={e => setCode(e.target.value)} required /></Field>
            <Field label="New passphrase" hint="Use at least 10 characters."><input className="text-input" type="password" autoComplete="new-password" minLength={10} maxLength={400} value={next} onChange={e => setNext(e.target.value)} required /></Field>
            <Field label="Confirm new passphrase"><input className="text-input" type="password" autoComplete="new-password" maxLength={400} value={confirmation} onChange={e => setConfirmation(e.target.value)} required /></Field>
            <p className="auth__text">Resetting signs out all devices and keeps your chats and agents.</p>
          </>
        )}
        {error && <Notice tone="error">{error}</Notice>}
        {step !== 'done' && (
          <>
            <Button variant="primary" type="submit" busy={busy === (step === 'start' ? 'send' : 'reset')} disabled={!!busy} className="auth__submit">{step === 'start' ? 'Email me a code' : 'Reset passphrase'}</Button>
            {step === 'start' ?
              <Button disabled={!!busy} onClick={() => { setError(null); setStep('enter'); }}>I already have a code</Button> :
              <Button disabled={!!busy} busy={busy === 'send'} onClick={send}>Send a new code</Button>}
          </>
        )}
        <Button variant={step === 'done' ? 'primary' : 'ghost'} disabled={!!busy} onClick={onBack}>Back to sign in</Button>
      </form>
    </div>
  );
}
