import { useEffect, useMemo, useState } from 'react';
import { ServiceMark } from '../../components/ServiceMark';
import { Check, Copy, ExternalLink, KeyRound, LogIn, RefreshCw, Search, Sparkles, X } from 'lucide-react';
import type { ModelProviderEntry, ModelProviderOAuthFlow, ModelProvidersOverview } from '@shared/types';
import { api } from '../../lib/api';
import { useAction, useLoad } from '../../lib/hooks';
import { Choices } from '../../components/Choices';
import { Dropdown } from '../../components/Dropdown';
import { Async, Badge, Button, ConfirmButton, Field, Notice, Section } from '../../components/ui';
import { AutoModelsSection } from './AutoModels';

const ACCESS_LABEL: Record<ModelProviderEntry['access'], string> = {
  'api-key-billing': 'API key',
  'subscription-login': 'Account sign-in',
  local: 'Local endpoint',
  test: 'Test',
  unsupported: 'Unsupported',
};

export function ModelProvidersSettings() {
  const [refreshTick, setRefreshTick] = useState(0);
  const [filter, setFilter] = useState<'all' | 'connected' | 'available'>('all');
  const [query, setQuery] = useState('');
  const [addingCustom, setAddingCustom] = useState(false);
  const [customEnv, setCustomEnv] = useState({ name: '', scope: 'shared', key: '' });
  const [customErr, setCustomErr] = useState<string | null>(null);
  const act = useAction();

  const state = useLoad(
    () => api.get<ModelProvidersOverview>(`/model-providers${refreshTick > 0 ? '?refresh=1' : ''}`),
    [refreshTick],
    ['vault', 'agents'],
  );

  const reload = (fresh = true) => {
    if (fresh) setRefreshTick((n) => n + 1);
    else state.reload();
  };

  const providers = state.data?.providers ?? [];
  const connectedCount = providers.filter((p) => p.authenticated).length;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return providers.filter((p) => {
      if (filter === 'connected' && !p.authenticated) return false;
      if (filter === 'available' && p.authenticated) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q)
        || p.slug.toLowerCase().includes(q)
        || (p.keyEnv ?? '').toLowerCase().includes(q)
        || p.models.some((m) => m.toLowerCase().includes(q))
      );
    });
  }, [providers, filter, query]);

  const connectedList = filtered.filter((p) => p.authenticated);
  const availableList = filtered.filter((p) => !p.authenticated);

  const saveCustomKey = (e: React.FormEvent) => {
    e.preventDefault();
    const envName = customEnv.name.trim().toUpperCase();
    act.run(async () => {
      setCustomErr(null);
      await api.put('/model-providers/custom-env/key', {
        envName,
        scope: customEnv.scope,
        key: customEnv.key.trim(),
      });
      setCustomEnv({ name: '', scope: 'shared', key: '' });
      setAddingCustom(false);
      reload(true);
    }, (msg) => setCustomErr(msg));
  };

  return (
    <div className="stack">
      {(connectedCount > 0 || !state.data) && <AutoModelsSection />}
      <Section
        title="Model providers"
        hint="Link the AI providers your agents can use. API keys are stored in your Mac mini's Keychain; OAuth providers sign in directly with a one-time code."
        action={
          <div className="row">
            <Button size="sm" variant="ghost" onClick={() => setAddingCustom((v) => !v)}>
              <KeyRound size={12} /> {addingCustom ? 'Close custom key' : 'Custom env key'}
            </Button>
            <Button size="sm" onClick={() => reload(true)} busy={state.loading}>
              <RefreshCw size={12} /> Refresh
            </Button>
          </div>
        }
      >
        <Async state={state}>{(data) => (
          <div className="stack">
            {!data.hermesReachable && (
              <Notice tone="warn">
                Hermes is currently unreachable ({data.hermesError ?? 'offline'}). You can still store API keys below and they will take effect as soon as Hermes reconnects.
              </Notice>
            )}

            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                <Button size="sm" variant={filter === 'all' ? 'primary' : 'ghost'} onClick={() => setFilter('all')}>
                  All ({providers.length})
                </Button>
                <Button size="sm" variant={filter === 'connected' ? 'primary' : 'ghost'} onClick={() => setFilter('connected')}>
                  Connected ({connectedCount})
                </Button>
                <Button size="sm" variant={filter === 'available' ? 'primary' : 'ghost'} onClick={() => setFilter('available')}>
                  Not linked ({providers.length - connectedCount})
                </Button>
              </div>
              <div className="row" style={{ gap: 6, flex: '1 1 180px', maxWidth: 280 }}>
                <div className="settings__search" style={{ width: '100%', margin: 0 }}>
                  <Search size={13} className="settings__search-icon" aria-hidden />
                  <input
                    type="text"
                    className="settings__search-input"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Filter providers or models…"
                    aria-label="Filter model providers"
                  />
                  {query && (
                    <button type="button" className="settings__search-clear" onClick={() => setQuery('')} aria-label="Clear filter">
                      <X size={12} />
                    </button>
                  )}
                </div>
              </div>
            </div>

            {addingCustom && (
              <form className="clean-composer" onSubmit={saveCustomKey}>
                <div className="clean-kicker"># Custom model provider environment key</div>
                <div className="grid3">
                  <Field label="Environment variable">
                    <input
                      className="text-input"
                      value={customEnv.name}
                      onChange={(e) => setCustomEnv({ ...customEnv, name: e.target.value })}
                      placeholder="ANTHROPIC_API_KEY"
                      spellCheck={false}
                      required
                    />
                  </Field>
                  <Field label="Available to">
                    <Choices value={customEnv.scope} onChange={(e) => setCustomEnv({ ...customEnv, scope: e.target.value })}>
                      <option value="shared">All agents</option>
                      {data.agents.map((a) => <option key={a.id} value={a.profile}>Only {a.name}</option>)}
                    </Choices>
                  </Field>
                  <Field label="API key">
                    <input
                      className="text-input"
                      type="password"
                      value={customEnv.key}
                      onChange={(e) => setCustomEnv({ ...customEnv, key: e.target.value })}
                      placeholder="sk-…"
                      autoComplete="off"
                      required
                    />
                  </Field>
                </div>
                {customErr && <Notice tone="error">{customErr}</Notice>}
                <div className="compact-row__foot">
                  <span className="muted">Stored in your Mac mini Keychain and loaded into Hermes only at runtime.</span>
                  <div className="row">
                    <Button size="sm" variant="ghost" type="button" onClick={() => setAddingCustom(false)}>Cancel</Button>
                    <Button size="sm" variant="primary" type="submit" busy={act.busy} disabled={!customEnv.name.trim() || customEnv.key.trim().length < 8}>Store key</Button>
                  </div>
                </div>
              </form>
            )}

            {connectedList.length > 0 && (
              <div className="stack" style={{ gap: 6 }}>
                <div className="clean-kicker"># Connected ({connectedList.length})</div>
                <ul className="compact-list">
                  {connectedList.map((p) => (
                    <ProviderRow key={p.slug} p={p} agents={data.agents} onReload={() => reload(true)} />
                  ))}
                </ul>
              </div>
            )}

            {availableList.length > 0 && (
              <div className="stack" style={{ gap: 6 }}>
                <div className="clean-kicker"># Available to link ({availableList.length})</div>
                <ul className="compact-list">
                  {availableList.map((p) => (
                    <ProviderRow key={p.slug} p={p} agents={data.agents} onReload={() => reload(true)} />
                  ))}
                </ul>
              </div>
            )}

            {filtered.length === 0 && (
              <p className="muted" style={{ margin: '8px 0' }}>No providers match &ldquo;{query}&rdquo;.</p>
            )}
          </div>
        )}</Async>
      </Section>

    </div>
  );
}

function ProviderRow({
  p,
  agents,
  onReload,
}: {
  p: ModelProviderEntry;
  agents: ModelProvidersOverview['agents'];
  onReload: () => void;
}) {
  const [editingKey, setEditingKey] = useState(false);
  const [keyValue, setKeyValue] = useState('');
  const [scope, setScope] = useState('shared');
  const [assigning, setAssigning] = useState(false);
  const [assignAgent, setAssignAgent] = useState(agents[0]?.id ?? 'all');
  const [assignModel, setAssignModel] = useState(p.models[0] ?? '');
  const [customModel, setCustomModel] = useState(false);
  const [assignDone, setAssignDone] = useState<string | null>(null);
  const [flow, setFlow] = useState<ModelProviderOAuthFlow | null>(p.oauthFlow);
  const [oauthCode, setOAuthCode] = useState('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = useAction();

  useEffect(() => {
    if (p.oauthFlow) setFlow(p.oauthFlow);
  }, [p.oauthFlow]);

  useEffect(() => {
    if (!assignModel && p.models[0]) setAssignModel(p.models[0]);
    if (p.models.length > 0 && customModel && p.models.includes(assignModel)) setCustomModel(false);
  }, [p.models, assignModel]);

  // Poll live OAuth status while waiting for user approval in browser.
  useEffect(() => {
    if (!flow || (flow.status !== 'starting' && flow.status !== 'waiting')) return;
    let alive = true;
    const poll = async () => {
      try {
        const res = await api.get<{ flow: ModelProviderOAuthFlow | null }>(`/model-providers/${encodeURIComponent(p.slug)}/oauth/status`);
        if (!alive) return;
        if (res.flow) {
          setFlow(res.flow);
          if (res.flow.status === 'succeeded') onReload();
        }
      } catch { /* retry on next tick */ }
    };
    const timer = window.setInterval(poll, 2000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [flow?.id, flow?.status, p.slug, onReload]);

  const canAddKey = !!p.keyEnv && (p.authType === 'api_key' || !p.oauthSupported);
  const flowActive = flow && (flow.status === 'starting' || flow.status === 'waiting');

  const saveKey = () => act.run(async () => {
    setError(null);
    await api.put(`/model-providers/${encodeURIComponent(p.slug)}/key`, {
      key: keyValue.trim(),
      scope,
      envName: p.keyEnv ?? undefined,
    });
    setKeyValue('');
    setEditingKey(false);
    onReload();
  }, (msg) => setError(msg));

  const removeKey = () => act.run(async () => {
    setError(null);
    const scopesToDelete = p.keyScopes.length ? p.keyScopes : ['shared'];
    for (const sc of scopesToDelete) {
      await api.del(`/model-providers/${encodeURIComponent(p.slug)}/key?scope=${encodeURIComponent(sc)}${p.keyEnv ? `&envName=${encodeURIComponent(p.keyEnv)}` : ''}`);
    }
    onReload();
  }, (msg) => setError(msg));

  const startOAuth = () => act.run(async () => {
    setError(null);
    setOAuthCode('');
    const next = await api.post<ModelProviderOAuthFlow>(`/model-providers/${encodeURIComponent(p.slug)}/oauth/start`, {});
    setFlow(next);
    if (next.status === 'succeeded') onReload();
  }, (msg) => setError(msg));

  const submitOAuthCode = () => act.run(async () => {
    setError(null);
    const next = await api.post<ModelProviderOAuthFlow>(`/model-providers/${encodeURIComponent(p.slug)}/oauth/code`, { code: oauthCode.trim() });
    setFlow(next);
    setOAuthCode('');
    if (next.status === 'succeeded') onReload();
  }, (msg) => setError(msg));

  const cancelOAuth = () => act.run(async () => {
    setError(null);
    setOAuthCode('');
    await api.post(`/model-providers/${encodeURIComponent(p.slug)}/oauth/cancel`, {});
    setFlow(null);
  }, (msg) => setError(msg));

  const disconnectOAuth = () => act.run(async () => {
    setError(null);
    await api.post(`/model-providers/${encodeURIComponent(p.slug)}/oauth/disconnect`, {});
    setFlow(null);
    onReload();
  }, (msg) => setError(msg));

  const applyModel = () => act.run(async () => {
    setError(null);
    await api.post('/model-providers/assign', { agentId: assignAgent, provider: p.slug, model: assignModel.trim() });
    const who = assignAgent === 'all' ? 'all agents' : (agents.find((a) => a.id === assignAgent)?.name ?? 'agent');
    setAssignDone(`Switched ${who} to ${assignModel.trim()}.`);
    setAssigning(false);
    onReload();
    window.setTimeout(() => setAssignDone(null), 4000);
  }, (msg) => setError(msg));

  const copyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch { /* clipboard unavailable */ }
  };

  return (
    <li className="compact-row" data-provider={p.slug}>
      <div className="compact-row__head">
        <div className="compact-row__main">
          <div className="compact-row__title">
            <b className="service-name"><ServiceMark kind="provider" id={p.slug} />{p.name}</b>
            <Badge tone={p.authenticated ? 'ok' : flowActive ? 'warn' : 'neutral'}>
              {p.authenticated ? 'Connected' : flowActive ? 'Signing in…' : p.keyStored ? 'Key saved' : 'Not linked'}
            </Badge>
            <Badge>{ACCESS_LABEL[p.access]}</Badge>
          </div>
          <div className="compact-row__meta">
            {p.modelsCount > 0 ? `${p.modelsCount} model${p.modelsCount === 1 ? '' : 's'}` : p.keyEnv ? p.keyEnv : p.slug}
            {p.keyEnv && p.modelsCount > 0 ? ` · ${p.keyEnv}` : ''}
            {p.setupHint && (p.slug === 'antigravity' || p.slug === 'claude-code') ? ` · ${p.setupHint}` : ''}
            {p.agentsUsing.length > 0 && ` · Used by ${p.agentsUsing.map((a) => `${a.name} (${a.model || 'unset'})`).join(', ')}`}
          </div>
        </div>

        <div className="compact-row__right">
          {p.authenticated && agents.length > 0 && (
            <Button size="sm" variant="ghost" onClick={() => { setAssigning((v) => !v); setEditingKey(false); }}>
              <Sparkles size={12} /> Use on agent
            </Button>
          )}
          {p.oauthSupported && !flowActive && !(p.slug === 'claude-code' && p.authenticated) && (
            <Button size="sm" variant={p.authenticated ? 'ghost' : 'primary'} busy={act.busy} onClick={startOAuth}>
              <LogIn size={12} /> {p.authenticated ? 'Re-link' : p.slug === 'claude-code' ? 'Link' : 'Sign in'}
            </Button>
          )}
          {canAddKey && !editingKey && (
            <Button size="sm" variant={p.authenticated ? 'ghost' : 'primary'} onClick={() => { setEditingKey(true); setAssigning(false); }}>
              {p.authenticated || p.keyStored ? 'Replace key' : 'Add API key'}
            </Button>
          )}
          {p.keyStored && (
            <ConfirmButton variant="ghost" confirm={`Remove ${p.name} key`} busy={act.busy} onConfirm={removeKey}>
              Remove
            </ConfirmButton>
          )}
          {p.oauthSupported && p.authenticated && !p.keyStored && (
            <ConfirmButton variant="ghost" confirm={`Disconnect ${p.name}`} busy={act.busy} onConfirm={disconnectOAuth}>
              Disconnect
            </ConfirmButton>
          )}
          {p.docsUrl && (
            <a className="link-btn" href={p.docsUrl} target="_blank" rel="noreferrer noopener">
              <ExternalLink size={12} /> {p.slug === 'antigravity' || p.slug === 'claude-code' ? 'Set-up guide' : p.oauthSupported ? 'Account' : 'Get key'}
            </a>
          )}
        </div>
      </div>

      {assignDone && (
        <div className="compact-row__drawer">
          <Notice tone="ok">{assignDone}</Notice>
        </div>
      )}

      {editingKey && p.keyEnv && (
        <div className="compact-row__drawer">
          <p className="muted" style={{ margin: '0 0 8px' }}>
            Paste your <b>{p.name}</b> API key (<code>{p.keyEnv}</code>). Stored securely in your Mac mini Keychain and never shown in chat or prompts.
          </p>
          <div className="inline-form" style={{ flexWrap: 'wrap' }}>
            <input
              className="text-input"
              type="password"
              value={keyValue}
              onChange={(e) => setKeyValue(e.target.value)}
              placeholder={p.keyEnv}
              aria-label={`${p.name} API key`}
              autoComplete="off"
              spellCheck={false}
              autoFocus
            />
            <Choices value={scope} onChange={(e) => setScope(e.target.value)} aria-label="Who may use this key">
              <option value="shared">All agents</option>
              {agents.map((a) => <option key={a.id} value={a.profile}>Only {a.name}</option>)}
            </Choices>
            <Button size="sm" variant="primary" busy={act.busy} disabled={keyValue.trim().length < 8} onClick={saveKey}>
              Store key
            </Button>
            {p.docsUrl && (
              <a className="link-btn" href={p.docsUrl} target="_blank" rel="noreferrer noopener">
                <ExternalLink size={12} /> Get API key
              </a>
            )}
            <Button size="sm" variant="ghost" onClick={() => { setEditingKey(false); setKeyValue(''); setError(null); }}>
              Cancel
            </Button>
          </div>
          {error && <Notice tone="error">{error}</Notice>}
        </div>
      )}

      {flow && (
        <div className="compact-row__drawer">
          <div className="setup-box" style={{ margin: 0 }}>
            <b>
              {flow.status === 'succeeded' ? `${p.name} connected`
                : flow.status === 'failed' ? `${p.name} sign-in failed`
                : `Sign in to ${p.name}`}
            </b>
            {flow.message && <p style={{ margin: '4px 0 8px' }}>{flow.message}</p>}
            {(flow.status === 'starting' || flow.status === 'waiting') && (
              <div className="stack" style={{ gap: 8 }}>
                {flow.userCode && (
                  <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <code style={{ fontSize: 16, fontWeight: 700, letterSpacing: '0.08em', padding: '6px 10px', border: '1px solid var(--border)' }}>
                      {flow.userCode}
                    </code>
                    <Button size="sm" onClick={() => copyCode(flow.userCode!)}>
                      {copied ? <><Check size={12} /> Copied</> : <><Copy size={12} /> Copy code</>}
                    </Button>
                  </div>
                )}
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  {flow.verificationUrl && (
                    <a className="btn btn--primary btn--sm" href={flow.verificationUrl} target="_blank" rel="noreferrer noopener">
                      <ExternalLink size={12} /> Open sign-in page
                    </a>
                  )}
                  <Button size="sm" variant="ghost" busy={act.busy} onClick={cancelOAuth}>Cancel</Button>
                </div>
                {flow.requiresCodeInput && flow.status === 'waiting' && (
                  <div className="inline-form" style={{ flexWrap: 'wrap' }}>
                    <input
                      className="text-input"
                      value={oauthCode}
                      onChange={(e) => setOAuthCode(e.target.value)}
                      placeholder="Paste authorization code or callback URL…"
                      aria-label="Authorization code"
                      autoComplete="off"
                      spellCheck={false}
                    />
                    <Button size="sm" variant="primary" busy={act.busy} disabled={!oauthCode.trim()} onClick={submitOAuthCode}>
                      Complete sign-in
                    </Button>
                  </div>
                )}
                {flow.verificationUrl && (
                  <div className="muted" style={{ fontSize: 11.5, wordBreak: 'break-all' }}>{flow.verificationUrl}</div>
                )}
              </div>
            )}
            {flow.status === 'failed' && (
              <div className="row" style={{ gap: 8 }}>
                <Button size="sm" variant="primary" busy={act.busy} onClick={startOAuth}>Try again</Button>
                <Button size="sm" variant="ghost" onClick={() => setFlow(null)}>Dismiss</Button>
              </div>
            )}
            {flow.status === 'succeeded' && (
              <div className="row">
                <Button size="sm" variant="ghost" onClick={() => setFlow(null)}>Done</Button>
              </div>
            )}
          </div>
        </div>
      )}

      {assigning && (
        <div className="compact-row__drawer">
          <div className="stack" style={{ gap: 8 }}>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-start' }}>
              <Dropdown
                aria-label="Choose agent"
                value={assignAgent}
                onChange={setAssignAgent}
                options={[
                  ...agents.map((a) => ({ value: a.id, label: a.name })),
                  ...(agents.length > 1 ? [{ value: 'all', label: `All agents (${agents.length})` }] : []),
                ]}
              />
              {p.models.length > 0 && !customModel ? (
                <Dropdown
                  aria-label="Choose model"
                  value={assignModel}
                  placeholder="Choose a model…"
                  onChange={setAssignModel}
                  options={[
                    ...(assignModel && !p.models.includes(assignModel) ? [{ value: assignModel, label: assignModel, badge: 'Custom', badgeTone: 'muted' as const }] : []),
                    ...p.models.map((m) => ({ value: m, label: m })),
                  ]}
                  footerAction={{ label: 'Enter a custom model ID…', onSelect: () => setCustomModel(true) }}
                />
              ) : (
                <div className="row" style={{ flex: '1 1 220px', gap: 6 }}>
                  <input
                    className="text-input"
                    value={assignModel}
                    onChange={(e) => setAssignModel(e.target.value)}
                    placeholder="Exact model ID"
                    spellCheck={false}
                  />
                  {p.models.length > 0 && (
                    <Button size="sm" variant="ghost" onClick={() => setCustomModel(false)}>List</Button>
                  )}
                </div>
              )}
            </div>
            <div className="row" style={{ gap: 8 }}>
              <Button size="sm" variant="primary" busy={act.busy} disabled={!assignModel.trim()} onClick={applyModel}>
                Apply
              </Button>
              <Button size="sm" variant="ghost" onClick={onReload}>
                <RefreshCw size={12} /> Refresh models
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setAssigning(false)}>Cancel</Button>
            </div>
          </div>
        </div>
      )}

      {!editingKey && error && (
        <div className="compact-row__drawer">
          <Notice tone="error">{error}</Notice>
        </div>
      )}
    </li>
  );
}
