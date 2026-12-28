import { useState, type FormEvent } from 'react';
import { ServiceMark } from '../../components/ServiceMark';
import { Plus, RefreshCw, Trash2 } from 'lucide-react';
import type { McpServerRecord } from '@shared/types';
import { api } from '../../lib/api';
import { ago, plural } from '../../lib/format';
import { useAction, useLoad } from '../../lib/hooks';
import { joinArguments, kvToText, splitArguments, textToKv } from '../../lib/mcp-form';
import { useStore } from '../../store';
import { Async, Badge, Button, ConfirmButton, Field, Notice, Section, Segmented, Toggle } from '../../components/ui';

interface McpPreset {
  id: string;
  name: string;
  description: string;
  transport: 'stdio' | 'http';
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
}

interface HubResponse {
  servers: McpServerRecord[];
  presets: McpPreset[];
}

export function McpHubSettings() {
  const agents = useStore((s) => s.agents);
  const data = useLoad(() => api.get<HubResponse>('/mcp-hub/servers'), [], ['mcp_hub']);
  const act = useAction();
  const [adding, setAdding] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [note, setNote] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  // Composer state
  const [name, setName] = useState('');
  const [transport, setTransport] = useState<'stdio' | 'http'>('stdio');
  const [command, setCommand] = useState('npx');
  const [argsText, setArgsText] = useState('');
  const [url, setUrl] = useState('');
  const [kvText, setKvText] = useState('');
  const [selectedAgents, setSelectedAgents] = useState<string[]>([]);

  const applyPreset = (p: McpPreset) => {
    setName(p.name);
    setTransport(p.transport);
    setCommand(p.command ?? 'npx');
    setArgsText(joinArguments(p.args ?? []));
    setUrl(p.url ?? '');
    setKvText(kvToText(p.transport === 'http' ? (p.headers ?? {}) : (p.env ?? {})));
    setSelectedAgents([]);
    setAdding(true);
    setNote(null);
  };

  const resetForm = () => {
    setName('');
    setTransport('stdio');
    setCommand('npx');
    setArgsText('');
    setUrl('');
    setKvText('');
    setSelectedAgents([]);
    setAdding(false);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      setNote(null);
      const args = splitArguments(argsText);
      const kv = textToKv(kvText);
      const created = await api.post<McpServerRecord>('/mcp-hub/servers', {
        name: name.trim(),
        transport,
        command: transport === 'stdio' ? command.trim() : '',
        args: transport === 'stdio' ? args : [],
        url: transport === 'http' ? url.trim() : '',
        env: transport === 'stdio' ? kv : {},
        headers: transport === 'http' ? kv : {},
        agentIds: selectedAgents,
      });
      resetForm();
      data.reload();
      setNote({ tone: 'ok', text: `Added MCP server "${created.name}". Click Sync tools to test the connection.` });
    }, (msg) => setNote({ tone: 'error', text: msg }));
  };

  const syncServer = (s: McpServerRecord) => {
    setSyncingId(s.id);
    setNote(null);
    void act.run(async () => {
      try {
        const res = await api.post<{ ok: boolean; tools?: unknown[]; error?: string }>(`/mcp-hub/servers/${s.id}/sync`, {});
        data.reload();
        if (res.ok) setNote({ tone: 'ok', text: `Synced "${s.name}": ${plural(res.tools?.length ?? 0, 'tool')} available.` });
        else setNote({ tone: 'error', text: res.error || `Could not sync "${s.name}".` });
      } finally {
        setSyncingId(null);
      }
    }, (msg) => {
      setSyncingId(null);
      setNote({ tone: 'error', text: msg });
      data.reload();
    });
  };

  const toggleEnabled = (s: McpServerRecord) => {
    void act.run(async () => {
      await api.patch(`/mcp-hub/servers/${s.id}`, { enabled: !s.enabled });
      data.reload();
    }, (msg) => setNote({ tone: 'error', text: msg }));
  };

  /** An empty list means every agent, so the last one ticked cannot simply be unticked. */
  const setGrants = (s: McpServerRecord, next: string[]) => {
    void act.run(async () => {
      await api.patch(`/mcp-hub/servers/${s.id}`, { agentIds: next });
      data.reload();
    }, (msg) => setNote({ tone: 'error', text: msg }));
  };

  const removeServer = (s: McpServerRecord) => {
    void act.run(async () => {
      await api.del(`/mcp-hub/servers/${s.id}`);
      data.reload();
      setNote({ tone: 'ok', text: `Removed "${s.name}".` });
    }, (msg) => setNote({ tone: 'error', text: msg }));
  };

  return (
    <Async state={data}>
      {({ servers, presets }) => (
        <>
          <Section
            title={<span className="service-name"><ServiceMark id="mcp" size={18} />External MCP servers</span>}
            hint="Connect any stdio or Streamable HTTP MCP server so agents can discover and call its tools. Reference Vault secrets with vault:<name> — raw secrets stay on the server."
          >
            {note && <Notice tone={note.tone}>{note.text}</Notice>}

            <div className="clean-bar">
              <span className="card__fine">{servers.length} connected server{servers.length === 1 ? '' : 's'}</span>
              <Button size="sm" variant="primary" onClick={() => setAdding((v) => !v)}>
                <Plus size={13} /> {adding ? 'Cancel' : 'Add MCP server'}
              </Button>
            </div>

            {adding && (
              <form className="clean-composer" onSubmit={submit}>
                <div className="grid2">
                  <Field label="Name">
                    <input className="text-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. GitHub" required />
                  </Field>
                  <Field label="Transport">
                    <Segmented<'stdio' | 'http'>
                      label="MCP transport"
                      value={transport}
                      onChange={setTransport}
                      options={[
                        { value: 'stdio', label: 'Stdio command' },
                        { value: 'http', label: 'Streamable HTTP' },
                      ]}
                    />
                  </Field>
                </div>

                {transport === 'stdio' ? (
                  <div className="grid2">
                    <Field label="Command">
                      <input className="text-input" value={command} onChange={(e) => setCommand(e.target.value)} placeholder="npx, uvx, node" required />
                    </Field>
                    <Field label="Arguments" hint="Put quotes around one with spaces. Supports vault:<secret_name>.">
                      <input className="text-input" value={argsText} onChange={(e) => setArgsText(e.target.value)} placeholder="-y @modelcontextprotocol/server-github" />
                    </Field>
                  </div>
                ) : (
                  <Field label="Endpoint URL">
                    <input className="text-input" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://mcp.example.com/mcp" required />
                  </Field>
                )}

                <Field
                  label={transport === 'stdio' ? 'Environment variables (KEY=VALUE, one per line)' : 'HTTP headers (Header: Value, one per line)'}
                  hint="Use vault:<secret_name> anywhere to inject a Keychain Vault secret securely at runtime."
                >
                  <textarea
                    className="text-input"
                    rows={3}
                    value={kvText}
                    onChange={(e) => setKvText(e.target.value)}
                    placeholder={transport === 'stdio' ? 'GITHUB_PERSONAL_ACCESS_TOKEN=vault:github_token' : 'Authorization: Bearer vault:linear_api_key'}
                  />
                </Field>

                <div className="form__row">
                  <Button size="sm" variant="primary" type="submit" busy={act.busy}>Save server</Button>
                  <Button size="sm" variant="ghost" type="button" onClick={resetForm}>Cancel</Button>
                </div>
              </form>
            )}

            {servers.length === 0 ? (
              <p className="muted">No external MCP servers configured yet. Pick a preset below or add your own.</p>
            ) : (
              <ul className="compact-list">
                {servers.map((s) => (
                  <li key={s.id} className="compact-row">
                    <div className="compact-row__head">
                      <div className="compact-row__main">
                        <div className="compact-row__title">
                          <b className="service-name"><ServiceMark id={s.name} kind="server" size={18} />{s.name}</b>
                          <Badge tone={s.lastStatus === 'ok' ? 'ok' : s.lastStatus === 'error' ? 'error' : 'neutral'}>
                            {s.lastStatus === 'ok' ? plural(s.cachedTools.length, 'tool') : s.lastStatus}
                          </Badge>
                          <Badge tone="neutral">{s.transport}</Badge>
                        </div>
                        <div className="compact-row__meta">
                          {s.transport === 'stdio' ? `${s.command} ${s.args.join(' ')}`.trim() : s.url}
                          {s.lastCheckedAt ? ` · synced ${ago(s.lastCheckedAt)}` : ''}
                        </div>
                        {s.lastError && <p className="card__fine" style={{ color: 'var(--color-danger-text)' }}>{s.lastError}</p>}
                      </div>
                      <div className="compact-row__right">
                        <Toggle label={`Enable ${s.name}`} checked={s.enabled} onChange={() => toggleEnabled(s)} />
                        <Button size="sm" variant="ghost" busy={syncingId === s.id} onClick={() => syncServer(s)}>
                          <RefreshCw size={12} /> Sync
                        </Button>
                        <ConfirmButton size="sm" variant="ghost" confirm="Remove" onConfirm={() => removeServer(s)}>
                          <Trash2 size={12} />
                        </ConfirmButton>
                      </div>
                    </div>

                    <details className="autonomy-more" style={{ padding: '0 12px 10px' }}>
                      <summary>
                        Access ({s.agentIds.length === 0 ? 'All agents' : `${s.agentIds.length} agent${s.agentIds.length === 1 ? '' : 's'}`}) & tools ({s.cachedTools.length})
                      </summary>
                      <div style={{ display: 'grid', gap: 10, marginTop: 8 }}>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                          <span className="card__fine">Used by:</span>
                          <Button size="sm" variant={s.agentIds.length === 0 ? 'primary' : 'secondary'} aria-pressed={s.agentIds.length === 0} onClick={() => setGrants(s, [])}>
                            All agents
                          </Button>
                          {agents.map((a) => {
                            const on = s.agentIds.includes(a.id);
                            const last = on && s.agentIds.length === 1;
                            return (
                              <Button
                                key={a.id}
                                size="sm"
                                variant={on ? 'primary' : 'secondary'}
                                aria-pressed={on}
                                disabled={last}
                                title={last ? 'Turn the server off to block every agent' : undefined}
                                onClick={() => setGrants(s, on ? s.agentIds.filter((id) => id !== a.id) : [...s.agentIds, a.id])}
                              >
                                {a.name}
                              </Button>
                            );
                          })}
                        </div>
                        {s.cachedTools.length > 0 && (
                          <div style={{ display: 'grid', gap: 4 }}>
                            {s.cachedTools.slice(0, 25).map((t) => (
                              <div key={t.name} className="card__fine">
                                <code>{t.name}</code>{t.taskSupport ? <> <Badge tone="neutral" title="Runs as a background task: the chat stays free and the result comes back when it ends">Background</Badge></> : null}{t.description ? ` — ${t.description}` : ''}
                              </div>
                            ))}
                            {s.cachedTools.length > 25 && (
                              <div className="card__fine">…and {plural(s.cachedTools.length - 25, 'more tool')}.</div>
                            )}
                          </div>
                        )}
                      </div>
                    </details>
                    {(s.cachedSkills.length > 0 || s.cachedPrompts.length > 0) && <McpSkills server={s} onChanged={data.reload} />}
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <details className="autonomy-more">
            <summary>Quick-add presets ({presets.length})</summary>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 8, marginTop: 10 }}>
              {presets.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="choice"
                  onClick={() => applyPreset(p)}
                  style={{ textAlign: 'left' }}
                >
                  <b className="service-name"><ServiceMark id={p.id} kind="server" size={18} />{p.name}</b>
                  <span>{p.description}</span>
                </button>
              ))}
            </div>
          </details>
        </>
      )}
    </Async>
  );
}

/** Skills (SKILL.md workflows) and prompts a server ships. Third-party instructions, so off until the owner allows them. */
function McpSkills({ server, onChanged }: { server: McpServerRecord; onChanged: () => void }) {
  const act = useAction();
  const [arming, setArming] = useState(false);
  const [preview, setPreview] = useState<{ name: string; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const set = (enabled: boolean) => act.run(async () => { setError(null); await api.post(`/mcp-hub/servers/${server.id}/skills`, { enabled, confirm: true }); setArming(false); onChanged(); }, (m) => setError(m));
  const show = (name: string, uri: string) => act.run(async () => { setError(null); const r = await api.get<{ text: string }>(`/mcp-hub/servers/${server.id}/skills/read?uri=${encodeURIComponent(uri)}`); setPreview({ name, text: r.text }); }, (m) => setError(m));
  const count = server.cachedSkills.length + server.cachedPrompts.length;
  return (
    <div className="mcp-skills">
      <div className="mcp-skills__head">
        <span className="mcp-skills__title">Skills &amp; prompts ({count})</span>
        {server.skillsEnabled ? <Badge tone="ok">Agents can use them</Badge> : <Badge tone="neutral">Not allowed</Badge>}
        <span className="mcp-skills__actions">
          {server.skillsEnabled
            ? <Button size="sm" variant="ghost" busy={act.busy} onClick={() => void set(false)}>Stop using</Button>
            : arming
              ? <><Button size="sm" variant="agent" busy={act.busy} onClick={() => void set(true)}>Allow</Button><Button size="sm" variant="ghost" onClick={() => setArming(false)}>Cancel</Button></>
              : <Button size="sm" onClick={() => setArming(true)}>Allow…</Button>}
        </span>
      </div>
      {arming && !server.skillsEnabled && <Notice tone="warn">These are instructions written by {server.name}'s publisher. Agents with access to this server will see their names and load one when a request matches. They never grant permissions. Preview them first if you are unsure.</Notice>}
      <ul className="mcp-skills__list">
        {server.cachedSkills.map((k) => (
          <li key={k.uri}><code>{k.name}</code>{k.description ? ` — ${k.description}` : ''}{k.files.length ? <span className="card__fine"> · {k.files.length} file{k.files.length === 1 ? '' : 's'}</span> : null} <button type="button" className="link-btn" disabled={act.busy} onClick={() => void show(k.name, k.uri)}>Preview</button></li>
        ))}
        {server.cachedPrompts.map((p) => (
          <li key={`p:${p.name}`}><code>{p.name}</code> <Badge tone="neutral">Prompt</Badge>{p.description ? ` — ${p.description}` : ''}{p.arguments.length ? <span className="card__fine"> ({p.arguments.map((a) => a.name).join(', ')})</span> : null}</li>
        ))}
      </ul>
      {preview && (
        <div className="mcp-skills__preview">
          <div className="mcp-skills__head"><span className="mcp-skills__title">{preview.name}</span><Button size="sm" variant="ghost" onClick={() => setPreview(null)}>Close</Button></div>
          <pre className="code">{preview.text || '(empty)'}</pre>
        </div>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}
