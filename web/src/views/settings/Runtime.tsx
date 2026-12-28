import { useState } from 'react';
import { ServiceMark } from '../../components/ServiceMark';
import type { RuntimeStatus, UpdateStatus } from '@shared/types';
import { api, ApiError } from '../../lib/api';
import { duration } from '../../lib/format';
import { useAction, useLoad } from '../../lib/hooks';
import { Async, Badge, Button, ConfirmButton, Notice, Section, Segmented } from '../../components/ui';

interface Existing { found: boolean; home: string; note: string; hasConfig?: boolean; hasSessions?: boolean; hasSoul?: boolean; memoryFiles?: string[]; profiles?: string[]; lastBackup?: string | null }
type RuntimeTab = 'status' | 'updates';

/** What is actually running: read from the Hermes install and its gateway, not from Kanto Bot's own settings. */
export function RuntimeSettings() {
  const [tab, setTab] = useState<RuntimeTab>('status');
  const rt = useLoad(() => api.get<RuntimeStatus>('/runtime'), [], ['runtime']);
  const upd = useLoad(() => api.get<UpdateStatus>('/runtime/update'), [], ['runtime']);
  const existing = useLoad(() => api.get<Existing>('/runtime/existing-hermes'), []);
  const [which, setWhich] = useState<'kano' | 'gateway'>('kano');
  const [logs, setLogs] = useState<string | null>(null);
  const [force, setForce] = useState(false);
  const [forceUpdate, setForceUpdate] = useState(false);
  const [note, setNote] = useState<{ tone: 'ok' | 'error' | 'warn'; text: string } | null>(null);
  const act = useAction();

  const loadLogs = (w: 'kano' | 'gateway') => act.run(async () => {
    setWhich(w);
    setLogs((await api.get<{ text: string }>(`/runtime/logs?which=${w}`)).text || '(empty)');
  });

  const restart = (f: boolean) => act.run(async () => {
    const r = await api.post<{ ok: boolean }>('/runtime/restart-gateway', { force: f });
    setForce(false);
    setNote(r.ok
      ? { tone: 'ok', text: 'The Hermes gateway restarted and is answering.' }
      : { tone: 'error', text: 'The gateway did not come back. Check the gateway log under Updates & Logs.' });
    rt.reload();
  }, (msg, e) => {
    if (e instanceof ApiError && e.status === 409) { setForce(true); setNote({ tone: 'warn', text: msg }); }
    else setNote({ tone: 'error', text: msg });
  });

  const checkUpdates = () => act.run(async () => {
    const st = await api.post<UpdateStatus>('/runtime/update/check', {});
    upd.reload();
    setNote(st.updateAvailable
      ? { tone: 'ok', text: `${st.behindCount} new commit${st.behindCount === 1 ? '' : 's'} available on ${st.upstream ?? 'origin'} (${st.latestCommit ?? 'latest'}).` }
      : { tone: 'ok', text: `Server is up to date (${st.commit ?? 'current'}).` });
  }, (msg) => setNote({ tone: 'error', text: msg }));

  const applyUpdate = (f: boolean) => act.run(async () => {
    const res = await api.post<{ ok: boolean; message: string }>('/runtime/update/apply', { force: f });
    setForceUpdate(false);
    setNote({ tone: 'ok', text: res.message });
    setTimeout(() => { rt.reload(); upd.reload(); }, 4500);
  }, (msg, e) => {
    if (e instanceof ApiError && e.status === 409) { setForceUpdate(true); setNote({ tone: 'warn', text: msg }); }
    else setNote({ tone: 'error', text: msg });
  });

  const doImport = () => act.run(async () => {
    const r = await api.post<{ backup: string; imported: number }>('/runtime/existing-hermes/import', { confirm: true });
    setNote({ tone: 'ok', text: `Backed up to ${r.backup}. ${r.imported} memory ${r.imported === 1 ? 'note was' : 'notes were'} copied in as facts to review under Memory.` });
    existing.reload();
  }, (msg) => setNote({ tone: 'error', text: msg }));

  const updatesReady = upd.data?.updateAvailable ? ` (${upd.data.behindCount})` : '';

  return (
    <>
      <div className="clean-bar">
        <div className="autonomy-seg" role="tablist" aria-label="Runtime sections">
          <button type="button" role="tab" aria-selected={tab === 'status'} className={`autonomy-seg__btn${tab === 'status' ? ' is-on' : ''}`} onClick={() => setTab('status')}>
            Status &amp; Agents
          </button>
          <button type="button" role="tab" aria-selected={tab === 'updates'} className={`autonomy-seg__btn${tab === 'updates' ? ' is-on' : ''}`} onClick={() => setTab('updates')}>
            Updates &amp; Logs{updatesReady}
          </button>
        </div>
        <Button size="sm" busy={act.busy} onClick={() => { rt.reload(); upd.reload(); }}>Refresh</Button>
      </div>

      {note && (
        <Notice
          tone={note.tone}
          action={
            force
              ? <Button size="sm" variant="danger" busy={act.busy} onClick={() => restart(true)}>Restart anyway</Button>
              : forceUpdate
                ? <Button size="sm" variant="danger" busy={act.busy} onClick={() => applyUpdate(true)}>Update &amp; restart anyway</Button>
                : undefined
          }
        >
          {note.text}
        </Notice>
      )}

      {tab === 'status' && (
        <>
          <Async state={rt} loadingLabel="Asking Hermes…">{(r) => (
            <>
              <Section
                title="Hermes gateway"
                action={<ConfirmButton confirm="Restart the gateway" busy={act.busy} onConfirm={() => restart(false)}>Restart gateway</ConfirmButton>}
              >
                {!r.hermes.installed && <Notice tone="error">Hermes is not installed. Run <code>scripts/install-hermes.sh</code> in the Kanto Bot folder, then restart.</Notice>}
                {r.hermes.installed && !r.hermes.pinMatches && <Notice tone="warn">Installed Hermes ({r.hermes.commit ?? 'unknown'}) differs from pinned release ({r.hermes.pinnedTag}).</Notice>}
                <dl className="kv">
                  <dt>Gateway</dt>
                  <dd>
                    <Badge tone={r.hermes.gateway === 'running' || r.hermes.gateway === 'external' ? 'ok' : r.hermes.gateway === 'starting' ? 'warn' : 'error'}>
                      {r.hermes.gateway}
                    </Badge>
                    {r.hermes.gatewayPid ? ` pid ${r.hermes.gatewayPid}` : ''}
                    {' · '}
                    {r.hermes.supervised ? `supervised, ${r.hermes.restarts} restart${r.hermes.restarts === 1 ? '' : 's'}` : 'external'}
                    {r.hermes.gatewayDetail ? ` · ${r.hermes.gatewayDetail}` : ''}
                  </dd>
                  <dt>Version</dt>
                  <dd>
                    {r.hermes.version ?? 'unknown'}{' '}
                    <code>{r.hermes.commit ?? '–'}</code>{' '}
                    {r.hermes.pinMatches && <Badge tone="ok">{r.hermes.pinnedTag}</Badge>}
                  </dd>
                  <dt>Hermes home</dt><dd><code>{r.hermes.home}</code></dd>
                </dl>
              </Section>

              <Section title={`Agents in Hermes (${r.agents.length})`}>
                <div className="table-wrap">
                  <table className="table">
                    <thead><tr><th>Agent</th><th>Profile</th><th>Provider / model</th><th>Reachable</th><th>Kanto tools</th><th>Active</th></tr></thead>
                    <tbody>{r.agents.map((a) => (
                      <tr key={a.agentId}>
                        <td>{a.name}</td>
                        <td><code>{a.profile}</code></td>
                        <td>{a.provider && <ServiceMark id={a.provider} kind="provider" size={16} />} {a.provider || '–'} / {a.model || '–'}</td>
                        <td><Badge tone={a.reachable ? 'ok' : 'error'} title={a.error ?? undefined}>{a.reachable ? 'Yes' : 'No'}</Badge></td>
                        <td><Badge tone={a.bridgeEnabled ? 'ok' : 'error'}>{a.bridgeEnabled ? 'Connected' : 'Not loaded'}</Badge></td>
                        <td>{a.activeRuns.length === 0 ? '–' : a.activeRuns.map((x) => <div key={x.runId} className="mono">{x.state}: {x.sessionId}</div>)}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
                {r.agents.some((a) => a.error) && (
                  <ul className="plain">{r.agents.filter((a) => a.error).map((a) => <li key={a.agentId} className="muted">{a.name}: {a.error}</li>)}</ul>
                )}
              </Section>

              <Section title="Kanto Bot">
                <dl className="kv">
                  <dt>Version</dt><dd>{r.kano.version}{r.kano.testMode && <> <Badge tone="warn">Test mode</Badge></>} · up {duration(r.kano.uptimeSec)} · {r.kano.timezone}</dd>
                  <dt>Data folder</dt><dd><code>{r.kano.home}</code></dd>
                  <dt>Secret storage</dt>
                  <dd>
                    <Badge tone={r.secrets?.keychainLockedWarning ? 'warn' : 'ok'}>
                      {r.secrets?.backend ?? 'encrypted-file+keychain'} ({r.secrets?.encryptedCount ?? 0} keys)
                    </Badge>
                  </dd>
                  <dt>Services</dt>
                  <dd className="chips">
                    {r.integrations.map((i) => (
                      <Badge key={i.id} tone={i.health === 'ok' ? 'ok' : i.health === 'error' ? 'error' : 'neutral'} title={i.detail ?? undefined}>
                        <ServiceMark id={i.id} size={14} /> {i.name}: {i.health === 'ok' ? 'ok' : i.health === 'error' ? 'problem' : i.configured ? 'unchecked' : 'off'}
                      </Badge>
                    ))}
                  </dd>
                </dl>
              </Section>
            </>
          )}</Async>

          {existing.data?.found ? (
            <Section title="Another Hermes on this Mac" hint="Kanto Bot runs its own private copy and never alters your standalone installation.">
              <p className="muted">{existing.data.note}</p>
              <dl className="kv">
                <dt>Folder</dt><dd><code>{existing.data.home}</code></dd>
                <dt>Holds</dt>
                <dd>{[existing.data.hasConfig && 'settings', existing.data.hasSessions && 'conversations', existing.data.hasSoul && 'a personality file', existing.data.memoryFiles?.length && `memory notes (${existing.data.memoryFiles.join(', ')})`, existing.data.profiles?.length && `${existing.data.profiles.length} profiles`].filter(Boolean).join(', ') || 'nothing recognised'}</dd>
                {existing.data.lastBackup && <><dt>Last backup</dt><dd><code>{existing.data.lastBackup}</code></dd></>}
              </dl>
              <div className="form__row">
                <ConfirmButton confirm="Back it up, then copy its memory notes" busy={act.busy} disabled={!existing.data.memoryFiles?.length} onConfirm={doImport}>
                  Import memory notes
                </ConfirmButton>
                {!existing.data.memoryFiles?.length && <span className="card__fine">No memory notes to import.</span>}
              </div>
            </Section>
          ) : existing.data ? (
            <details className="autonomy-more">
              <summary>Other Hermes installations on this Mac</summary>
              <p className="muted" style={{ marginTop: 8 }}>{existing.data.note}</p>
            </details>
          ) : null}
        </>
      )}

      {tab === 'updates' && (
        <>
          <Section
            title="Server updates (GitHub)"
            hint="Pulls the latest commit, rebuilds, and restarts. Your keys, apps, chats, and vault in ~/.kanobot are untouched."
            action={<Button size="sm" busy={act.busy} disabled={!upd.data?.remoteUrl} onClick={checkUpdates}>Check for updates</Button>}
          >
            <Async state={upd}>{(u) => (
              <>
                {!u.isGitRepo && <Notice tone="warn">This folder is not a git clone. Clone your repo to enable one-click updates.</Notice>}
                {u.isGitRepo && !u.remoteUrl && <Notice tone="info">No GitHub remote configured. Add <code>origin</code> or deploy with <code>npm run deploy:mini</code>.</Notice>}
                {u.dirty && <Notice tone="warn">Uncommitted local edits detected. Commit or clean before updating.</Notice>}
                <dl className="kv">
                  <dt>Branch &amp; commit</dt><dd><code>{u.branch ?? '–'}</code> · <code>{u.commit ?? '–'}</code>{u.commitMessage ? ` — ${u.commitMessage}` : ''}</dd>
                  <dt>Remote</dt><dd><code>{u.remoteUrl ?? 'Not connected'}</code></dd>
                  <dt>Status</dt>
                  <dd>
                    {u.updateAvailable
                      ? <Badge tone="warn">{u.behindCount} update{u.behindCount === 1 ? '' : 's'} ready ({u.latestCommit})</Badge>
                      : <Badge tone="ok">{u.remoteUrl ? 'Up to date' : 'Local repo'}</Badge>}
                    {u.updateAvailable && u.latestMessage ? <span className="muted"> · {u.latestMessage}</span> : null}
                  </dd>
                </dl>
                {u.lastResult && <p className="muted">Last update: {u.lastResult.message}</p>}
                <div className="form__row">
                  <ConfirmButton
                    confirm="Pull from GitHub, rebuild, and restart Kanto server"
                    busy={act.busy || u.updating}
                    disabled={!u.isGitRepo || !u.remoteUrl || u.dirty}
                    onConfirm={() => applyUpdate(false)}
                  >
                    {u.updateAvailable ? `Update & restart (${u.behindCount} new)` : 'Pull, rebuild & restart'}
                  </ConfirmButton>
                </div>
              </>
            )}</Async>
          </Section>

          <Section title="Logs" hint="Most recent lines with secrets redacted.">
            <div className="toolbar">
              <Segmented label="Log" value={which} onChange={(w) => void loadLogs(w)} options={[{ value: 'kano', label: 'Kanto Bot' }, { value: 'gateway', label: 'Hermes gateway' }]} />
              <Button size="sm" busy={act.busy} onClick={() => loadLogs(which)}>{logs == null ? 'Show' : 'Refresh'}</Button>
            </div>
            {logs != null && <pre className="code code--log">{logs}</pre>}
          </Section>
        </>
      )}
    </>
  );
}

