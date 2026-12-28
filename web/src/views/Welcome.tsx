// The welcome guide. Shown once after the account is created, once to an account
// that existed before sign-in and app connections were reworked, and again on
// request from Settings → Account.
//
// Three short steps: how you sign in, which apps your agents may use, done. Every
// step can be skipped; nothing here is required for chatting. Signing in to Kanto
// Bot and connecting an app stay separate: each app is its own sign-in at that
// app, and no agent can use one until you say so.
import { useEffect, useRef, useState } from 'react';
import { ServiceMark } from '../components/ServiceMark';
import { Check, ExternalLink, ShieldCheck } from 'lucide-react';
import type { Connection, Toolkit } from '@shared/types';
import { useConnect } from '../components/apps';
import { GoogleSignIn } from '../components/GoogleSignIn';
import { Async, Badge, Button, Notice } from '../components/ui';
import { api } from '../lib/api';
import { useAction, useLoad } from '../lib/hooks';
import { useStore } from '../store';

interface Apps { configured: boolean; connections: Connection[]; featured: Toolkit[]; error: string | null }
const STEPS = ['Signing in', 'Your apps', 'Ready'];

export function Welcome({ kind }: { kind: 'new' | 'upgrade' | 'again' }) {
  const dialog = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState(0);
  const ownerName = useStore((s) => s.ownerName);
  const act = useAction();
  const finish = () => act.run(async () => {
    try { await api.post('/onboarding/done'); }
    finally { useStore.setState({ onboarding: null }); }
  });
  useEffect(() => {
    const el = dialog.current!;
    const previous = document.activeElement as HTMLElement | null;
    const siblings = Array.from(el.parentElement!.parentElement!.children).filter((n) => n !== el.parentElement) as HTMLElement[];
    const inertBefore = siblings.map((n) => n.inert);
    siblings.forEach((n) => { n.inert = true; });
    el.focus();
    const trap = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const items = Array.from(el.querySelectorAll<HTMLElement>('button:not(:disabled),a[href],input:not(:disabled),select:not(:disabled)')).filter((n) => n.offsetParent !== null);
      const first = items[0], last = items.at(-1);
      if (e.shiftKey && (document.activeElement === first || document.activeElement === el)) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
    };
    el.addEventListener('keydown', trap);
    return () => { siblings.forEach((n,i) => { n.inert = inertBefore[i]; }); el.removeEventListener('keydown', trap); previous?.focus(); };
  }, []);
  const first = ownerName.split(/\s+/)[0];

  return (
    <div className="welcome">
      <div ref={dialog} tabIndex={-1} className="welcome__card" role="dialog" aria-label="Welcome guide" aria-modal="true">
        <ol className="welcome__steps" aria-label="Steps">
          {STEPS.map((s, i) => <li key={s} className={i === step ? 'is-on' : i < step ? 'is-done' : ''} aria-current={i === step ? 'step' : undefined}><span className="welcome__dot">{i < step ? <Check size={12} /> : i + 1}</span>{s}</li>)}
        </ol>

        <div className="welcome__body" key={step}>
          {step === 0 && (
            <>
              <h1 className="welcome__title">{kind === 'upgrade' ? 'Signing in has a new option' : kind === 'again' ? 'How you sign in' : `Welcome${first ? `, ${first}` : ''}`}</h1>
              {kind === 'upgrade' ? (
                <Notice tone="ok">Your account, agents, chats and settings are exactly as you left them, and your passphrase works as before. A copy of your data was saved in <code>~/.kanobot/backups</code> before anything changed.</Notice>
              ) : (
                <p className="welcome__text">You are signed in, and this browser will stay signed in. Your passphrase always works, on this Mac and from your iPhone.</p>
              )}
              <div className="welcome__box"><GoogleSignIn compact /></div>
              <p className="welcome__fine"><ShieldCheck size={13} /> Signing in to Kanto Bot never connects an app or gives an agent access to anything.</p>
            </>
          )}
          {step === 1 && <AppsStep />}
          {step === 2 && (
            <>
              <h1 className="welcome__title">You are ready</h1>
              <p className="welcome__text">Say hello to your main agent. When an agent needs an app you have not connected, it will ask with a card in the chat; connecting from that card lets that one agent use the app, and it carries on from where it stopped.</p>
              <p className="welcome__text">Everything in this guide can be changed later under Settings: <b>Account</b> for signing in, <b>Connected apps</b> for apps.</p>
            </>
          )}
        </div>

        <div className="welcome__foot">
          {step > 0 ? <Button variant="ghost" onClick={() => setStep(step - 1)}>Back</Button> : <span />}
          <div className="welcome__foot-end">
            {step < 2 && <Button variant="ghost" busy={act.busy} onClick={finish}>Skip the guide</Button>}
            {step < 2 ? <Button variant="primary" onClick={() => setStep(step + 1)}>Continue</Button> : <Button variant="primary" busy={act.busy} onClick={finish}>Start using Kanto Bot</Button>}
          </div>
        </div>
      </div>
    </div>
  );
}

function AppsStep() {
  const apps = useLoad(() => api.get<Apps>('/apps'), [], ['connections']);
  const [key, setKey] = useState('');
  const [keyError, setKeyError] = useState<string | null>(null);
  const act = useAction();
  const { pending, error, connect } = useConnect((r) => { if (r.status === 'connected') { useStore.getState().notify(`${r.toolkitName} is connected.`); apps.reload(); } });
  const store = () => act.run(async () => { setKeyError(null); await api.put('/integrations/composio', { key: key.trim() }); await api.post('/integrations/composio/check'); setKey(''); apps.reload(); }, (m) => setKeyError(m));

  return (
    <>
      <h1 className="welcome__title">Choose the apps your agents can use</h1>
      <p className="welcome__text">Each app opens its own sign-in page, at that app. Connecting one does not give any agent access to it: you choose which agents may use it afterwards, and anything that sends, changes or deletes still asks you first.</p>
      <Async state={apps}>{(a) => !a.configured ? (
        <div className="welcome__box">
          <div className="rowitem__line"><span className="welcome__icon"><ServiceMark id="composio" size={20} /></span><div className="rowitem__main"><b>One step before apps can be connected</b><span>Connecting apps is built into Kanto Bot and runs on a connection service (Composio). It needs one project key for this installation.</span></div></div>
          <ol className="checklist__list">
            <li>Open <a className="link" href="https://dashboard.composio.dev" target="_blank" rel="noreferrer noopener">dashboard.composio.dev <ExternalLink size={11} /></a> and sign up or sign in (there is a free plan).</li>
            <li>Switch to <b>Platform</b>, select your project, then open <b>Settings → API Keys</b>. Create or copy a project key (<code>ak_…</code>). The <b>For You / Connect → Sessions &amp; API Key</b> key (<code>ck_…</code>) is for MCP clients and will not work here.</li>
            <li>Paste it here. It is stored in the macOS Keychain, used only by Kanto Bot on this Mac, and never shown again.</li>
          </ol>
          <div className="row">
            <input className="text-input" type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="Project API key" aria-label="Connection service project API key" autoComplete="off" spellCheck={false} />
            <Button variant="primary" size="sm" busy={act.busy} disabled={key.trim().length < 8} onClick={store}>Store key</Button>
          </div>
          {keyError && <Notice tone="error">{keyError}</Notice>}
          <p className="welcome__fine">You can skip this and add it later under Settings → Platform. Until then no app is connected, and agents will say so rather than pretend.</p>
        </div>
      ) : (
        <>
          {a.error && <Notice tone="error" action={<Button size="sm" onClick={apps.reload}>Try again</Button>}>The list of apps could not be loaded. {a.error}</Notice>}
          {error && <Notice tone="error">{error.msg}</Notice>}
          <ul className="app-grid app-grid--guide">
            {a.featured.map((t) => (
              <li key={t.slug} className="app-tile">
                <ServiceMark id={t.slug} logo={t.logo} size={24} />
                <span className="app-tile__text"><span className="app-tile__name">{t.name}</span>{t.description && <span className="app-tile__desc">{t.description}</span>}</span>
                {t.connected ? <Badge tone="ok">Connected</Badge> : <Button size="sm" busy={pending === t.slug} disabled={!!pending} onClick={() => connect(t.slug)}>Connect</Button>}
              </li>
            ))}
          </ul>
          {a.featured.length === 0 && !a.error && <p className="muted">No apps to show yet.</p>}
          <p className="welcome__fine">These are a few common ones. Every supported app is listed under Settings → Connected apps.</p>
        </>
      )}</Async>
    </>
  );
}
