// "Sign in with Google" for Kanto Bot itself: setting it up, linking the owner's
// Google account to this Kanto Bot account, and removing it again.
//
// This is identity only. Google is asked who you are (openid, email, profile) and
// nothing else, so it gives Kanto Bot no access to mail, calendars or files. Those
// are connected separately, one app at a time, under Connected apps.
//
// Used in Settings → Account and in the welcome guide.
import { useState } from 'react';
import { ServiceMark } from './ServiceMark';
import { Check, Copy, ExternalLink } from 'lucide-react';
import { api } from '../lib/api';
import { ago } from '../lib/format';
import { useAction, useLoad } from '../lib/hooks';
import { useStore } from '../store';
import { Async, Badge, Button, Field, Notice } from './ui';

export interface GoogleStatus {
  configured: boolean; clientId: string | null;
  linked: { email: string | null; name: string | null; linkedAt: number; lastUsedAt: number | null } | null;
  redirectUris: string[]; unlistedOrigin: string | null;
}

function CopyLine({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  const copy = () => { void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1600); }); };
  return (
    <span className="copyline">
      <code>{text}</code>
      <button type="button" className={`copyline__btn${done ? ' is-done' : ''}`} onClick={copy} aria-label={`Copy ${text}`} title={done ? 'Copied' : 'Copy'}>{done ? <Check size={13} /> : <Copy size={13} />}</button>
    </span>
  );
}

export function GoogleSignIn({ compact }: { compact?: boolean }) {
  const state = useLoad(() => api.get<{ google: GoogleStatus }>('/signin'), []);
  return <Async state={state}>{(d) => <Inner g={d.google} compact={compact} onChange={(g) => state.setData({ google: g })} />}</Async>;
}

function Inner({ g, compact, onChange }: { g: GoogleStatus; compact?: boolean; onChange: (g: GoogleStatus) => void }) {
  const [editing, setEditing] = useState(false);
  const [clientId, setClientId] = useState(g.clientId ?? '');
  const [secret, setSecret] = useState('');
  const [pass, setPass] = useState('');
  const [ask, setAsk] = useState<null | 'save' | 'link' | 'unlink' | 'remove'>(null);
  const [error, setError] = useState<string | null>(null);
  const act = useAction();
  const fail = (msg: string) => setError(msg);
  const done = (r: { google: GoogleStatus }) => { onChange(r.google); setAsk(null); setPass(''); setSecret(''); setEditing(false); setError(null); };

  const confirm = () => act.run(async () => {
    setError(null);
    if (ask === 'save') done(await api.put('/signin/google', { passphrase: pass, clientId: clientId.trim(), ...(secret.trim() ? { clientSecret: secret.trim() } : {}) }));
    else if (ask === 'unlink') { done(await api.post('/signin/google/unlink', { passphrase: pass })); useStore.getState().notify('Google sign-in is switched off. Your passphrase still works.'); }
    else if (ask === 'remove') done(await api.post('/signin/google/remove', { passphrase: pass }));
    else if (ask === 'link') {
      const native = window.webkit?.messageHandlers?.kanoLink;
      const r = await api.post<{ url: string }>('/signin/google/link', { passphrase: pass, desktop: !!native });
      if (!native) return window.location.assign(r.url);
      setPass('');
      await native.postMessage(r.url);
      done(await api.get<{ google: GoogleStatus }>('/signin'));
    }
  }, fail);
  const allowOrigin = () => act.run(async () => onChange((await api.post<{ google: GoogleStatus }>('/signin/origins', { origin: g.unlistedOrigin })).google), fail);

  const passphrasePrompt = ask && (
    <form className="confirm-pass" onSubmit={(e) => { e.preventDefault(); void confirm(); }}>
      <Field label="Your Kanto Bot passphrase" hint={ask === 'link' ? 'Asked again because this adds a new way to sign in. You will then be sent to Google to choose the account.' : 'Asked again because this changes how you sign in.'}>
        <input className="text-input" type="password" value={pass} onChange={(e) => setPass(e.target.value)} autoComplete="current-password" autoFocus required />
      </Field>
      <div className="form__row">
        <Button variant="primary" type="submit" busy={act.busy} disabled={!pass}>{ask === 'link' ? 'Continue to Google' : ask === 'save' ? 'Save' : ask === 'unlink' ? 'Switch off Google sign-in' : 'Remove'}</Button>
        <Button variant="ghost" onClick={() => { setAsk(null); setPass(''); setError(null); }}>Cancel</Button>
      </div>
    </form>
  );

  return (
    <div className="signin-method">
      <div className="rowitem__line">
        <ServiceMark id="google" size={22} />
        <div className="rowitem__main">
          <b>Sign in with Google</b>
          <span>{g.linked ? `${g.linked.email ?? g.linked.name ?? 'A Google account'} · linked ${ago(g.linked.linkedAt)}${g.linked.lastUsedAt ? ` · last used ${ago(g.linked.lastUsedAt)}` : ''}` : g.configured ? 'Set up. No Google account is linked yet, so it cannot be used to sign in.' : 'Not set up. Your passphrase is the only way in.'}</span>
        </div>
        <Badge tone={g.linked ? 'ok' : 'neutral'}>{g.linked ? 'On' : 'Off'}</Badge>
      </div>

      {!compact && <p className="rowitem__text">One click instead of typing the passphrase. Google is asked only who you are; it gives Kanto Bot no access to your mail, calendar or files, and it connects no apps. Only the one account you link here can sign in.</p>}

      {(!g.configured || editing) && !ask && (
        <div className="checklist">
          <p className="checklist__lead">This needs a Google sign-in client of your own, because it has to name the address your Kanto Bot runs at. Set it up once:</p>
          <ol>
            <li>Open <a className="link" href="https://console.cloud.google.com/auth/clients" target="_blank" rel="noreferrer noopener">Google Cloud console → Google Auth Platform → Clients <ExternalLink size={11} /></a> (create a project first if asked, and fill in the short consent-screen form: app name, your email).</li>
            <li>Create a client of type <b>Web application</b>.</li>
            <li>Under <b>Authorised redirect URIs</b>, add exactly: {g.redirectUris.map((u) => <CopyLine key={u} text={u} />)}</li>
            <li>Copy the <b>Client ID</b> and <b>Client secret</b> it shows you into the boxes below. The secret is stored in the macOS Keychain and never shown again.</li>
          </ol>
          <div className="grid2">
            <Field label="Client ID"><input className="text-input" value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="….apps.googleusercontent.com" autoComplete="off" spellCheck={false} /></Field>
            <Field label="Client secret"><input className="text-input" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={g.configured ? 'Leave empty to keep the stored one' : ''} autoComplete="off" spellCheck={false} /></Field>
          </div>
          <div className="form__row">
            <Button variant="primary" size="sm" disabled={clientId.trim().length < 8 || (!g.configured && secret.trim().length < 8)} onClick={() => setAsk('save')}>Save</Button>
            {editing && <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>Cancel</Button>}
          </div>
        </div>
      )}

      {g.unlistedOrigin && g.configured && !ask && (
        <Notice tone="info" action={<Button size="sm" busy={act.busy} onClick={allowOrigin}>Allow this address</Button>}>
          You are using Kanto Bot at <b>{g.unlistedOrigin}</b>, which is not set up for Google sign-in yet. Allow it here, then add <code>{g.unlistedOrigin}/api/auth/google/callback</code> to the redirect URIs at Google.
        </Notice>
      )}

      {passphrasePrompt}
      {error && <Notice tone="error">{error}</Notice>}

      {g.configured && !editing && !ask && (
        <div className="rowitem__actions">
          {!g.linked && <Button size="sm" variant="primary" onClick={() => setAsk('link')}>Link my Google account</Button>}
          {g.linked && <Button size="sm" onClick={() => setAsk('link')}>Link a different account</Button>}
          {g.linked && <Button size="sm" variant="ghost" onClick={() => setAsk('unlink')}>Switch off</Button>}
          <Button size="sm" variant="ghost" onClick={() => { setClientId(g.clientId ?? ''); setEditing(true); }}>Change client</Button>
          <Button size="sm" variant="ghost" onClick={() => setAsk('remove')}>Remove</Button>
        </div>
      )}
    </div>
  );
}
