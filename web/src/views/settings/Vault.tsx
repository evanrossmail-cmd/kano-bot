import { Choices } from '../../components/Choices';
import { useEffect, useState, type FormEvent } from 'react';
import { KeyRound } from 'lucide-react';
import type { OwnerProfile, SecretRef } from '@shared/types';
import { api } from '../../lib/api';
import { ago } from '../../lib/format';
import { useAction, useLoad } from '../../lib/hooks';
import { useStore } from '../../store';
import { Async, Badge, Button, ConfirmButton, Empty, Field, Notice, Section, Toggle } from '../../components/ui';

interface Vault {
  secrets: SecretRef[];
  envKeys: { name: string; scope: string; present: boolean }[];
  profile?: OwnerProfile;
  store: { kind: 'encrypted-file+keychain' | 'macos-keychain' | 'test-file'; label: string };
}
const KIND: Record<SecretRef['kind'], string> = { password: 'Password', api_key: 'API key', token: 'Token', note: 'Secret note' };

const EMPTY_PROFILE: OwnerProfile = {
  fullName: '',
  preferredName: '',
  email: '',
  phone: '',
  company: '',
  jobTitle: '',
  website: '',
  addressLine1: '',
  addressLine2: '',
  city: '',
  region: '',
  postalCode: '',
  country: '',
  notes: '',
  shareWithAllAgents: true,
  agentIds: [],
  updatedAt: null,
};

export function VaultSettings() {
  const agents = useStore((s) => s.agents);
  const vault = useLoad(() => api.get<Vault>('/vault'), [], ['vault']);
  const [f, setF] = useState({ name: '', service: '', kind: 'password' as SecretRef['kind'], username: '', loginHosts: '', allowedHosts: '', value: '', agentIds: [] as string[] });
  const [editingHostsId, setEditingHostsId] = useState<string | null>(null);
  const [hostsDraft, setHostsDraft] = useState('');
  const [editingLoginHostsId, setEditingLoginHostsId] = useState<string | null>(null);
  const [loginHostsDraft, setLoginHostsDraft] = useState('');
  const [profile, setProfile] = useState<OwnerProfile>(EMPTY_PROFILE);
  const [profileDirty, setProfileDirty] = useState(false);
  const [profileSaved, setProfileSaved] = useState(false);
  const [env, setEnv] = useState({ name: '', scope: 'shared', value: '' });
  const [error, setError] = useState<string | null>(null);
  const act = useAction();

  useEffect(() => {
    if (vault.data?.profile && !profileDirty) {
      setProfile({ ...EMPTY_PROFILE, ...vault.data.profile });
    }
  }, [vault.data?.profile, profileDirty]);

  const call = (fn: () => Promise<unknown>) => act.run(async () => { setError(null); await fn(); vault.reload(); }, (msg) => setError(msg));
  const addSecret = (e: FormEvent) => {
    e.preventDefault();
    void call(async () => {
      await api.post('/vault/secrets', f);
      setF({ name: '', service: '', kind: 'password', username: '', loginHosts: '', allowedHosts: '', value: '', agentIds: [] });
    });
  };
  const saveHosts = (id: string) => void call(async () => { await api.patch(`/vault/secrets/${id}`, { allowedHosts: hostsDraft }); setEditingHostsId(null); setHostsDraft(''); });
  const saveLoginHosts = (id: string) => void call(async () => { await api.patch(`/vault/secrets/${id}`, { loginHosts: loginHostsDraft }); setEditingLoginHostsId(null); setLoginHostsDraft(''); });
  const addEnv = (e: FormEvent) => { e.preventDefault(); void call(async () => { await api.put('/vault/env', { ...env, name: env.name.trim().toUpperCase() }); setEnv({ name: '', scope: 'shared', value: '' }); }); };
  const updateProfileField = <K extends keyof OwnerProfile>(key: K, val: OwnerProfile[K]) => {
    setProfile((prev) => ({ ...prev, [key]: val }));
    setProfileDirty(true);
    setProfileSaved(false);
  };
  const saveProfile = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      setError(null);
      const saved = await api.put<OwnerProfile>('/vault/profile', profile);
      setProfile({ ...EMPTY_PROFILE, ...saved });
      setProfileDirty(false);
      setProfileSaved(true);
      vault.reload();
    }, (msg) => setError(msg));
  };
  const scopeName = (s: string) => (s === 'shared' ? 'All agents' : `Only ${agents.find((a) => a.profile === s)?.name ?? s}`);

  return (
    <Async state={vault}>{(v) => (
      <>
        <Section title="Where secrets are kept">
          <Notice tone={v.store.kind === 'test-file' ? 'warn' : 'info'}>{v.store.label}. Kano Bot's SQLite database holds only the name of each item, never its value, and secrets stay readable across reboots and headless SSH sessions.</Notice>
          <p className="muted">A secret is handed only to the tool that needs it, at the moment it runs, and only for agents you have ticked. It is not placed in prompts, chat, memory, logs or diagnostics, and an agent that lists its secrets sees names, login sites, and allowed hosts only. Agents can match website logins by domain (<code>find_vault_login</code>), type usernames or passwords blindly into a focused desktop field (<code>computer_fill_secret</code> with domain check), or make authenticated HTTPS API calls (<code>secret_http_request</code>) restricted strictly to the Allowed API hosts you set below.</p>
        </Section>
        {error && <Notice tone="error">{error}</Notice>}

        <Section title="Passwords and tokens" hint="For sites, logins, and API keys with no official connection. Agents use them blindly without ever seeing the value.">
          {v.secrets.length === 0 ? <Empty icon={<KeyRound size={26} />} title="No secrets stored" /> : (
            <ul className="rows">
              {v.secrets.map((s) => (
                <li key={s.id} className="rowitem rowitem--stack">
                  <div className="rowitem__line"><div className="rowitem__main"><b>{s.name}</b><span>{KIND[s.kind]}{s.service ? ` · ${s.service}` : ''}{s.username ? ` · ${s.username}` : ''} · {s.lastUsedAt ? `last used ${ago(s.lastUsedAt)}` : 'never used'}</span></div>
                    <ConfirmButton variant="ghost" confirm="Delete and revoke" busy={act.busy} onConfirm={() => call(() => api.del(`/vault/secrets/${s.id}`))}>Delete</ConfirmButton></div>
                  <div className="grants">
                    <span>Login sites:</span>
                    {editingLoginHostsId === s.id ? (
                      <>
                        <input
                          className="text-input"
                          style={{ maxWidth: 280 }}
                          value={loginHostsDraft}
                          onChange={(e) => setLoginHostsDraft(e.target.value)}
                          placeholder="e.g. github.com, *.linear.app"
                          aria-label={`Login sites for ${s.name}`}
                          spellCheck={false}
                        />
                        <Button size="sm" variant="primary" busy={act.busy} onClick={() => saveLoginHosts(s.id)}>Save sites</Button>
                        <Button size="sm" variant="ghost" onClick={() => setEditingLoginHostsId(null)}>Cancel</Button>
                      </>
                    ) : (
                      <>
                        {s.loginHosts?.length ? s.loginHosts.map((h) => <Badge key={h} tone="ok">{h}</Badge>) : <Badge>No site domains set</Badge>}
                        <Button size="sm" variant="ghost" onClick={() => { setEditingLoginHostsId(s.id); setLoginHostsDraft((s.loginHosts ?? []).join(', ')); }}>Edit sites</Button>
                      </>
                    )}
                  </div>
                  <div className="grants">
                    <span>Allowed API hosts:</span>
                    {editingHostsId === s.id ? (
                      <>
                        <input
                          className="text-input"
                          style={{ maxWidth: 280 }}
                          value={hostsDraft}
                          onChange={(e) => setHostsDraft(e.target.value)}
                          placeholder="e.g. api.github.com, *.linear.app"
                          aria-label={`Allowed API hosts for ${s.name}`}
                          spellCheck={false}
                        />
                        <Button size="sm" variant="primary" busy={act.busy} onClick={() => saveHosts(s.id)}>Save hosts</Button>
                        <Button size="sm" variant="ghost" onClick={() => setEditingHostsId(null)}>Cancel</Button>
                      </>
                    ) : (
                      <>
                        {s.allowedHosts?.length ? s.allowedHosts.map((h) => <Badge key={h} tone="ok">{h}</Badge>) : <Badge>Desktop fill only (no API hosts)</Badge>}
                        <Button size="sm" variant="ghost" onClick={() => { setEditingHostsId(s.id); setHostsDraft((s.allowedHosts ?? []).join(', ')); }}>Edit hosts</Button>
                      </>
                    )}
                  </div>
                  <div className="grants"><span>May be used by:</span>{agents.map((a) => <label key={a.id} className="check"><input type="checkbox" checked={s.agentIds.includes(a.id)} disabled={act.busy} onChange={(e) => call(() => api.patch(`/vault/secrets/${s.id}`, { agentIds: e.target.checked ? [...s.agentIds, a.id] : s.agentIds.filter((x) => x !== a.id) }))} /> {a.name}</label>)}{s.agentIds.length === 0 && <Badge>No agent can use this</Badge>}</div>
                </li>
              ))}
            </ul>
          )}
          <form className="form form--card" onSubmit={addSecret}>
            <div className="grid2">
              <Field label="Name"><input className="text-input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={80} required placeholder="GitHub login or API token" /></Field>
              <Field label="Site or service"><input className="text-input" value={f.service} onChange={(e) => setF({ ...f, service: e.target.value })} maxLength={120} placeholder="GitHub" /></Field>
              <Field label="Kind"><Choices value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as SecretRef['kind'] })}>{Object.entries(KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Choices></Field>
              <Field label="Username or email (optional)"><input className="text-input" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} maxLength={200} autoComplete="off" /></Field>
            </div>
            <div className="grid2">
              <Field label="Login sites (optional)" hint="Website domains for desktop login matching & autofill (e.g. github.com, *.okta.com). Does not grant API access.">
                <input className="text-input" value={f.loginHosts} onChange={(e) => setF({ ...f, loginHosts: e.target.value })} maxLength={600} placeholder="github.com, *.linear.app" spellCheck={false} />
              </Field>
              <Field label="Allowed API hosts (optional)" hint="Required for blind HTTPS API requests (secret_http_request). Leave empty for desktop fill-in only.">
                <input className="text-input" value={f.allowedHosts} onChange={(e) => setF({ ...f, allowedHosts: e.target.value })} maxLength={600} placeholder="api.github.com, *.linear.app" spellCheck={false} />
              </Field>
            </div>
            <Field label="Secret value" hint="Shown only while you type it. It cannot be viewed afterwards, only replaced or deleted."><input className="text-input" type="password" value={f.value} onChange={(e) => setF({ ...f, value: e.target.value })} required autoComplete="new-password" /></Field>
            <div className="grants"><span>May be used by:</span>{agents.map((a) => <label key={a.id} className="check"><input type="checkbox" checked={f.agentIds.includes(a.id)} onChange={(e) => setF({ ...f, agentIds: e.target.checked ? [...f.agentIds, a.id] : f.agentIds.filter((x) => x !== a.id) })} /> {a.name}</label>)}</div>
            <div className="form__row"><Button variant="primary" type="submit" busy={act.busy} disabled={!f.name.trim() || !f.value}>Store in the Keychain</Button></div>
          </form>
        </Section>

        <Section
          title="Owner contact profile (autofill)"
          hint="Non-secret personal & business details agents can autofill into web forms, sign-ups, and checkouts via get_owner_profile and computer_fill_profile_field. Never put passwords or card numbers here."
        >
          <form className="form form--card" onSubmit={saveProfile}>
            <div className="grid2">
              <Field label="Full name"><input className="text-input" value={profile.fullName} onChange={(e) => updateProfileField('fullName', e.target.value)} maxLength={160} placeholder="Jane Doe" /></Field>
              <Field label="Preferred name"><input className="text-input" value={profile.preferredName} onChange={(e) => updateProfileField('preferredName', e.target.value)} maxLength={120} placeholder="Jane" /></Field>
              <Field label="Email"><input className="text-input" type="email" value={profile.email} onChange={(e) => updateProfileField('email', e.target.value)} maxLength={200} placeholder="jane@example.com" /></Field>
              <Field label="Phone"><input className="text-input" value={profile.phone} onChange={(e) => updateProfileField('phone', e.target.value)} maxLength={60} placeholder="+1 555 010 9999" /></Field>
              <Field label="Company"><input className="text-input" value={profile.company} onChange={(e) => updateProfileField('company', e.target.value)} maxLength={160} placeholder="Acme Labs" /></Field>
              <Field label="Job title"><input className="text-input" value={profile.jobTitle} onChange={(e) => updateProfileField('jobTitle', e.target.value)} maxLength={160} placeholder="Founder" /></Field>
              <Field label="Website"><input className="text-input" value={profile.website} onChange={(e) => updateProfileField('website', e.target.value)} maxLength={240} placeholder="https://example.com" spellCheck={false} /></Field>
              <Field label="Country"><input className="text-input" value={profile.country} onChange={(e) => updateProfileField('country', e.target.value)} maxLength={100} placeholder="United Kingdom" /></Field>
              <Field label="Address line 1"><input className="text-input" value={profile.addressLine1} onChange={(e) => updateProfileField('addressLine1', e.target.value)} maxLength={200} placeholder="123 High Street" /></Field>
              <Field label="Address line 2"><input className="text-input" value={profile.addressLine2} onChange={(e) => updateProfileField('addressLine2', e.target.value)} maxLength={200} placeholder="Apt 4B" /></Field>
              <Field label="City"><input className="text-input" value={profile.city} onChange={(e) => updateProfileField('city', e.target.value)} maxLength={120} placeholder="London" /></Field>
              <Field label="State / region"><input className="text-input" value={profile.region} onChange={(e) => updateProfileField('region', e.target.value)} maxLength={120} placeholder="Greater London" /></Field>
              <Field label="Postal / ZIP code"><input className="text-input" value={profile.postalCode} onChange={(e) => updateProfileField('postalCode', e.target.value)} maxLength={40} placeholder="SW1A 1AA" /></Field>
            </div>
            <Field label="Autofill notes (optional)" hint="Extra non-secret form preferences, e.g. preferred timezone, billing contact, or shirt size.">
              <textarea className="text-input text-area" rows={2} value={profile.notes} onChange={(e) => updateProfileField('notes', e.target.value)} maxLength={1000} />
            </Field>
            <Field label="Agent access">
              <Toggle
                checked={profile.shareWithAllAgents}
                onChange={(checked) => updateProfileField('shareWithAllAgents', checked)}
                label={profile.shareWithAllAgents ? 'Shared with all agents' : 'Shared only with selected agents'}
              />
            </Field>
            {!profile.shareWithAllAgents && (
              <div className="grants">
                <span>May read & autofill:</span>
                {agents.map((a) => (
                  <label key={a.id} className="check">
                    <input
                      type="checkbox"
                      checked={profile.agentIds.includes(a.id)}
                      onChange={(e) => updateProfileField('agentIds', e.target.checked ? [...profile.agentIds, a.id] : profile.agentIds.filter((x) => x !== a.id))}
                    />{' '}
                    {a.name}
                  </label>
                ))}
                {profile.agentIds.length === 0 && <Badge>No agent can access profile</Badge>}
              </div>
            )}
            <div className="form__row">
              <Button variant="primary" type="submit" busy={act.busy}>Save contact profile</Button>
              {profileSaved && <Badge tone="ok">Saved</Badge>}
              {profile.updatedAt && !profileDirty && !profileSaved && <span className="muted">Updated {ago(profile.updatedAt)}</span>}
            </div>
          </form>
        </Section>

        <Section title="Model provider keys" hint="API keys for the model providers Hermes uses. Each is given to Hermes from the Keychain when an agent that may use it starts work.">
          {v.envKeys.length === 0 ? <p className="muted">No provider keys stored. You can also add one from an agent's Model settings.</p> : (
            <ul className="rows">{v.envKeys.map((k) => (
              <li key={`${k.scope}:${k.name}`} className="rowitem"><div className="rowitem__main"><b><code>{k.name}</code></b><span>{scopeName(k.scope)}</span></div>
                <Badge tone={k.present ? 'ok' : 'error'}>{k.present ? 'Stored' : 'Missing from the Keychain'}</Badge>
                <ConfirmButton variant="ghost" confirm="Delete key" busy={act.busy} onConfirm={() => call(() => api.del(`/vault/env?name=${encodeURIComponent(k.name)}&scope=${encodeURIComponent(k.scope)}`))}>Delete</ConfirmButton></li>
            ))}</ul>
          )}
          <form className="inline-form" onSubmit={addEnv}>
            <input className="text-input" value={env.name} onChange={(e) => setEnv({ ...env, name: e.target.value })} placeholder="Name, e.g. ANTHROPIC_API_KEY" spellCheck={false} required aria-label="Key name" />
            <Choices value={env.scope} onChange={(e) => setEnv({ ...env, scope: e.target.value })} aria-label="Who may use it"><option value="shared">All agents</option>{agents.map((a) => <option key={a.id} value={a.profile}>Only {a.name}</option>)}</Choices>
            <input className="text-input" type="password" value={env.value} onChange={(e) => setEnv({ ...env, value: e.target.value })} placeholder="Key" required autoComplete="off" aria-label="Key value" />
            <Button type="submit" busy={act.busy} disabled={!env.name.trim() || !env.value.trim()}>Store</Button>
          </form>
        </Section>
      </>
    )}</Async>
  );
}

