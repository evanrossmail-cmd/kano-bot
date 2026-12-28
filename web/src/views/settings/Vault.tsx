import { Choices } from '../../components/Choices';
import { ServiceMark } from '../../components/ServiceMark';
import { useEffect, useState, type FormEvent } from 'react';
import { KeyRound, Plus } from 'lucide-react';
import type { OwnerProfile, SecretRef } from '@shared/types';
import { api } from '../../lib/api';
import { ago } from '../../lib/format';
import { useAction, useLoad } from '../../lib/hooks';
import { useStore } from '../../store';
import { Async, Badge, Button, ConfirmButton, Empty, Field, Notice, Toggle } from '../../components/ui';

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

type VaultTab = 'vault' | 'profile' | 'keys';

export function VaultSettings() {
  const agents = useStore((s) => s.agents);
  const vault = useLoad(() => api.get<Vault>('/vault'), [], ['vault']);
  const [tab, setTab] = useState<VaultTab>('vault');
  const [addingSecret, setAddingSecret] = useState(false);
  const [addingKey, setAddingKey] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [loginHostsDraft, setLoginHostsDraft] = useState('');
  const [allowedHostsDraft, setAllowedHostsDraft] = useState('');
  const [showMoreProfile, setShowMoreProfile] = useState(false);

  const [f, setF] = useState({ name: '', service: '', kind: 'password' as SecretRef['kind'], username: '', loginHosts: '', allowedHosts: '', value: '', agentIds: [] as string[] });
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

  const openManage = (s: SecretRef) => {
    if (expandedId === s.id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(s.id);
    setLoginHostsDraft((s.loginHosts ?? []).join(', '));
    setAllowedHostsDraft((s.allowedHosts ?? []).join(', '));
  };

  const addSecret = (e: FormEvent) => {
    e.preventDefault();
    void call(async () => {
      await api.post('/vault/secrets', f);
      setF({ name: '', service: '', kind: 'password', username: '', loginHosts: '', allowedHosts: '', value: '', agentIds: [] });
      setAddingSecret(false);
    });
  };

  const saveSecretHosts = (id: string) => void call(async () => {
    await api.patch(`/vault/secrets/${id}`, { loginHosts: loginHostsDraft, allowedHosts: allowedHostsDraft });
    setExpandedId(null);
  });

  const addEnv = (e: FormEvent) => {
    e.preventDefault();
    void call(async () => {
      await api.put('/vault/env', { ...env, name: env.name.trim().toUpperCase() });
      setEnv({ name: '', scope: 'shared', value: '' });
      setAddingKey(false);
    });
  };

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
      <div className="embedded">
        <div className="clean-bar">
          <div className="autonomy-seg" role="tablist" aria-label="Secrets sections">
            <button type="button" role="tab" aria-selected={tab === 'vault'} className={tab === 'vault' ? 'is-on' : ''} onClick={() => setTab('vault')}>
              Vault{v.secrets.length ? ` (${v.secrets.length})` : ''}
            </button>
            <button type="button" role="tab" aria-selected={tab === 'profile'} className={tab === 'profile' ? 'is-on' : ''} onClick={() => setTab('profile')}>
              Autofill profile
            </button>
            <button type="button" role="tab" aria-selected={tab === 'keys'} className={tab === 'keys' ? 'is-on' : ''} onClick={() => setTab('keys')}>
              Provider keys{v.envKeys.length ? ` (${v.envKeys.length})` : ''}
            </button>
          </div>
          <div className="row">
            <span className={`status-pill${v.store.kind === 'test-file' ? ' is-warn' : ''}`} title={v.store.label}>
              <i className="status-dot" aria-hidden="true" />
              {v.store.kind === 'test-file' ? v.store.label : 'Keychain + AES-256 · Blind to agents'}
            </span>
            {tab === 'vault' && (
              <Button size="sm" variant="primary" icon={addingSecret ? undefined : <Plus size={13} />} onClick={() => setAddingSecret((x) => !x)}>
                {addingSecret ? 'Close' : 'Add secret'}
              </Button>
            )}
            {tab === 'keys' && (
              <Button size="sm" variant="primary" icon={addingKey ? undefined : <Plus size={13} />} onClick={() => setAddingKey((x) => !x)}>
                {addingKey ? 'Close' : 'Add key'}
              </Button>
            )}
          </div>
        </div>

        {error && <Notice tone="error">{error}</Notice>}

        {tab === 'vault' && (
          <>
            {addingSecret && (
              <form className="clean-composer" onSubmit={addSecret}>
                <div className="clean-kicker"># New vault secret</div>
                <div className="grid2">
                  <Field label="Name"><input className="text-input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={80} required placeholder="GitHub login or API token" /></Field>
                  <Field label="Kind"><Choices value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as SecretRef['kind'] })}>{Object.entries(KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Choices></Field>
                  <Field label="Username or email (optional)"><input className="text-input" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} maxLength={200} autoComplete="off" placeholder="you@example.com" /></Field>
                  <Field label="Secret value"><input className="text-input" type="password" value={f.value} onChange={(e) => setF({ ...f, value: e.target.value })} required autoComplete="new-password" placeholder="Never shown again after save" /></Field>
                  <Field label="Login sites (browser autofill)"><input className="text-input" value={f.loginHosts} onChange={(e) => setF({ ...f, loginHosts: e.target.value })} maxLength={600} placeholder="github.com, *.linear.app" spellCheck={false} /></Field>
                  <Field label="Allowed API hosts (HTTPS calls)"><input className="text-input" value={f.allowedHosts} onChange={(e) => setF({ ...f, allowedHosts: e.target.value })} maxLength={600} placeholder="api.github.com" spellCheck={false} /></Field>
                </div>
                <div className="compact-row__foot">
                  <div className="grants">
                    <span>Agents:</span>
                    {agents.map((a) => (
                      <label key={a.id} className="check">
                        <input type="checkbox" checked={f.agentIds.includes(a.id)} onChange={(e) => setF({ ...f, agentIds: e.target.checked ? [...f.agentIds, a.id] : f.agentIds.filter((x) => x !== a.id) })} />
                        {' '}{a.name}
                      </label>
                    ))}
                  </div>
                  <div className="row">
                    <Button size="sm" variant="ghost" type="button" onClick={() => setAddingSecret(false)}>Cancel</Button>
                    <Button size="sm" variant="primary" type="submit" busy={act.busy} disabled={!f.name.trim() || !f.value}>Store in Keychain</Button>
                  </div>
                </div>
              </form>
            )}

            {v.secrets.length === 0 ? (
              <Empty
                icon={<KeyRound size={26} />}
                title="No secrets stored"
                action={!addingSecret ? <Button variant="primary" onClick={() => setAddingSecret(true)}>Add first secret</Button> : undefined}
              >
                Store logins, API keys, and tokens in your Keychain. Agents use them blindly without ever seeing the value.
              </Empty>
            ) : (
              <ul className="compact-list">
                {v.secrets.map((s) => {
                  const isOpen = expandedId === s.id;
                  const agentCount = s.agentIds.length;
                  return (
                    <li key={s.id} className="compact-row">
                      <div className="compact-row__head compact-row__head--clickable" onClick={() => openManage(s)}>
                        <div className="compact-row__main">
                          <div className="compact-row__title">
                            <span>{s.name}</span>
                            <Badge>{KIND[s.kind]}</Badge>
                            {(s.loginHosts ?? []).slice(0, 2).map((h) => <Badge key={`l:${h}`} tone="ok">{h}</Badge>)}
                            {(s.allowedHosts ?? []).slice(0, 2).map((h) => <Badge key={`a:${h}`} tone="ok">{h}</Badge>)}
                            {((s.loginHosts?.length ?? 0) + (s.allowedHosts?.length ?? 0) > 4) && <Badge>+more</Badge>}
                          </div>
                          <div className="compact-row__meta">
                            {s.username && <><span>{s.username}</span><span>·</span></>}
                            {s.service && <><span>{s.service}</span><span>·</span></>}
                            <span>{agentCount === 0 ? 'No agents' : `${agentCount} ${agentCount === 1 ? 'agent' : 'agents'}`}</span>
                            <span>·</span>
                            <span>{s.lastUsedAt ? `used ${ago(s.lastUsedAt)}` : 'never used'}</span>
                          </div>
                        </div>
                        <div className="compact-row__right" onClick={(e) => e.stopPropagation()}>
                          <Button size="sm" variant="ghost" onClick={() => openManage(s)} aria-expanded={isOpen}>
                            {isOpen ? 'Done' : 'Manage'}
                          </Button>
                        </div>
                      </div>

                      {isOpen && (
                        <div className="compact-row__drawer">
                          <div className="kv-edit">
                            <span className="kv-edit__label">Login sites</span>
                            <input
                              className="text-input"
                              value={loginHostsDraft}
                              onChange={(e) => setLoginHostsDraft(e.target.value)}
                              placeholder="github.com, *.linear.app (desktop autofill)"
                              aria-label={`Login sites for ${s.name}`}
                              spellCheck={false}
                            />
                            <span className="kv-edit__label">Allowed API hosts</span>
                            <input
                              className="text-input"
                              value={allowedHostsDraft}
                              onChange={(e) => setAllowedHostsDraft(e.target.value)}
                              placeholder="api.github.com (blind HTTPS calls)"
                              aria-label={`Allowed API hosts for ${s.name}`}
                              spellCheck={false}
                            />
                            <span className="kv-edit__label">Agent access</span>
                            <div className="grants">
                              {agents.map((a) => (
                                <label key={a.id} className="check">
                                  <input
                                    type="checkbox"
                                    checked={s.agentIds.includes(a.id)}
                                    disabled={act.busy}
                                    onChange={(e) => call(() => api.patch(`/vault/secrets/${s.id}`, { agentIds: e.target.checked ? [...s.agentIds, a.id] : s.agentIds.filter((x) => x !== a.id) }))}
                                  />
                                  {' '}{a.name}
                                </label>
                              ))}
                              {s.agentIds.length === 0 && <Badge>None</Badge>}
                            </div>
                          </div>
                          <div className="compact-row__foot">
                            <ConfirmButton variant="ghost" confirm="Delete and revoke" busy={act.busy} onConfirm={() => call(() => api.del(`/vault/secrets/${s.id}`))}>Delete secret</ConfirmButton>
                            <Button size="sm" variant="primary" busy={act.busy} onClick={() => saveSecretHosts(s.id)}>Save hosts</Button>
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}

        {tab === 'profile' && (
          <form className="clean-composer" onSubmit={saveProfile}>
            <div className="clean-bar" style={{ marginBottom: 0 }}>
              <span className="muted">Non-secret details for forms &amp; sign-ups. Never store passwords or card numbers here.</span>
              <Toggle
                checked={profile.shareWithAllAgents}
                onChange={(checked) => updateProfileField('shareWithAllAgents', checked)}
                label={profile.shareWithAllAgents ? 'All agents' : 'Selected agents'}
              />
            </div>

            {!profile.shareWithAllAgents && (
              <div className="grants">
                <span>Agents:</span>
                {agents.map((a) => (
                  <label key={a.id} className="check">
                    <input
                      type="checkbox"
                      checked={profile.agentIds.includes(a.id)}
                      onChange={(e) => updateProfileField('agentIds', e.target.checked ? [...profile.agentIds, a.id] : profile.agentIds.filter((x) => x !== a.id))}
                    />
                    {' '}{a.name}
                  </label>
                ))}
                {profile.agentIds.length === 0 && <Badge>No agent can access profile</Badge>}
              </div>
            )}

            <div>
              <div className="clean-kicker"># Identity</div>
              <div className="grid3">
                <Field label="Full name"><input className="text-input" value={profile.fullName} onChange={(e) => updateProfileField('fullName', e.target.value)} maxLength={160} placeholder="Jane Doe" /></Field>
                <Field label="Email"><input className="text-input" type="email" value={profile.email} onChange={(e) => updateProfileField('email', e.target.value)} maxLength={200} placeholder="jane@example.com" /></Field>
                <Field label="Phone"><input className="text-input" value={profile.phone} onChange={(e) => updateProfileField('phone', e.target.value)} maxLength={60} placeholder="+1 555 010 9999" /></Field>
              </div>
            </div>

            <div>
              <div className="clean-kicker"># Work</div>
              <div className="grid3">
                <Field label="Company"><input className="text-input" value={profile.company} onChange={(e) => updateProfileField('company', e.target.value)} maxLength={160} placeholder="Acme Labs" /></Field>
                <Field label="Job title"><input className="text-input" value={profile.jobTitle} onChange={(e) => updateProfileField('jobTitle', e.target.value)} maxLength={160} placeholder="Founder" /></Field>
                <Field label="Website"><input className="text-input" value={profile.website} onChange={(e) => updateProfileField('website', e.target.value)} maxLength={240} placeholder="https://example.com" spellCheck={false} /></Field>
              </div>
            </div>

            <div>
              <div className="clean-kicker"># Address</div>
              <div className="grid3">
                <div className="grid3__span2">
                  <Field label="Street address"><input className="text-input" value={profile.addressLine1} onChange={(e) => updateProfileField('addressLine1', e.target.value)} maxLength={200} placeholder="123 High Street" /></Field>
                </div>
                <Field label="City"><input className="text-input" value={profile.city} onChange={(e) => updateProfileField('city', e.target.value)} maxLength={120} placeholder="London" /></Field>
                <Field label="State / region"><input className="text-input" value={profile.region} onChange={(e) => updateProfileField('region', e.target.value)} maxLength={120} placeholder="Greater London" /></Field>
                <Field label="Postal / ZIP"><input className="text-input" value={profile.postalCode} onChange={(e) => updateProfileField('postalCode', e.target.value)} maxLength={40} placeholder="SW1A 1AA" /></Field>
                <Field label="Country"><input className="text-input" value={profile.country} onChange={(e) => updateProfileField('country', e.target.value)} maxLength={100} placeholder="United Kingdom" /></Field>
              </div>
            </div>

            {showMoreProfile && (
              <div className="grid2">
                <Field label="Preferred name"><input className="text-input" value={profile.preferredName} onChange={(e) => updateProfileField('preferredName', e.target.value)} maxLength={120} placeholder="Jane" /></Field>
                <Field label="Address line 2"><input className="text-input" value={profile.addressLine2} onChange={(e) => updateProfileField('addressLine2', e.target.value)} maxLength={200} placeholder="Apt 4B" /></Field>
                <div style={{ gridColumn: '1 / -1' }}>
                  <Field label="Autofill notes (optional)"><textarea className="text-input text-area" rows={2} value={profile.notes} onChange={(e) => updateProfileField('notes', e.target.value)} maxLength={1000} placeholder="Preferred timezone, billing contact, etc." /></Field>
                </div>
              </div>
            )}

            <div className="compact-row__foot">
              <Button size="sm" variant="ghost" type="button" onClick={() => setShowMoreProfile((x) => !x)}>
                {showMoreProfile ? '− Hide optional fields' : '+ Preferred name, line 2 & notes'}
              </Button>
              <div className="row">
                {profileSaved && <Badge tone="ok">Saved</Badge>}
                {profile.updatedAt && !profileDirty && !profileSaved && <span className="muted">Updated {ago(profile.updatedAt)}</span>}
                <Button size="sm" variant="primary" type="submit" busy={act.busy}>Save profile</Button>
              </div>
            </div>
          </form>
        )}

        {tab === 'keys' && (
          <>
            {addingKey && (
              <form className="clean-composer" onSubmit={addEnv}>
                <div className="clean-kicker"># New model provider key</div>
                <div className="grid3">
                  <Field label="Environment variable"><input className="text-input" value={env.name} onChange={(e) => setEnv({ ...env, name: e.target.value })} placeholder="ANTHROPIC_API_KEY" spellCheck={false} required /></Field>
                  <Field label="Available to">
                    <Choices value={env.scope} onChange={(e) => setEnv({ ...env, scope: e.target.value })}>
                      <option value="shared">All agents</option>
                      {agents.map((a) => <option key={a.id} value={a.profile}>Only {a.name}</option>)}
                    </Choices>
                  </Field>
                  <Field label="Key value"><input className="text-input" type="password" value={env.value} onChange={(e) => setEnv({ ...env, value: e.target.value })} placeholder="sk-..." required autoComplete="off" /></Field>
                </div>
                <div className="compact-row__foot">
                  <span className="muted">Loaded into Hermes from your Keychain only when an authorised agent starts work.</span>
                  <div className="row">
                    <Button size="sm" variant="ghost" type="button" onClick={() => setAddingKey(false)}>Cancel</Button>
                    <Button size="sm" variant="primary" type="submit" busy={act.busy} disabled={!env.name.trim() || !env.value.trim()}>Store key</Button>
                  </div>
                </div>
              </form>
            )}

            {v.envKeys.length === 0 ? (
              <Empty
                icon={<KeyRound size={26} />}
                title="No provider keys stored"
                action={!addingKey ? <Button variant="primary" onClick={() => setAddingKey(true)}>Add provider key</Button> : undefined}
              >
                Add API keys for the model providers Hermes uses, or configure them per-agent in Model settings.
              </Empty>
            ) : (
              <ul className="compact-list">
                {v.envKeys.map((k) => (
                  <li key={`${k.scope}:${k.name}`} className="compact-row">
                    <div className="compact-row__head">
                      <div className="compact-row__main">
                        <div className="compact-row__title">
                          <ServiceMark id={k.name} kind="key" size={16} />
                          <code>{k.name}</code>
                          <Badge tone={k.present ? 'ok' : 'error'}>{k.present ? 'Stored' : 'Missing'}</Badge>
                        </div>
                        <div className="compact-row__meta"><span>{scopeName(k.scope)}</span></div>
                      </div>
                      <div className="compact-row__right">
                        <ConfirmButton variant="ghost" confirm="Delete key" busy={act.busy} onConfirm={() => call(() => api.del(`/vault/env?name=${encodeURIComponent(k.name)}&scope=${encodeURIComponent(k.scope)}`))}>Delete</ConfirmButton>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    )}</Async>
  );
}
