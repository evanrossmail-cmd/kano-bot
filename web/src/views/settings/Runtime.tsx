import { useState } from 'react';
import type { RuntimeStatus, UpdateStatus } from '@shared/types';
import { api, ApiError } from '../../lib/api';
import { duration } from '../../lib/format';
import { useAction, useLoad } from '../../lib/hooks';
import { Async, Badge, Button, ConfirmButton, Notice, Section, Segmented } from '../../components/ui';

interface Existing { found: boolean; home: string; note: string; hasConfig?: boolean; hasSessions?: boolean; hasSoul?: boolean; memoryFiles?: string[]; profiles?: string[]; lastBackup?: string | null }

/** What is actually running: read from the Hermes install and its gateway, not from Kano Bot's own settings. */
export function RuntimeSettings() {
  const rt = useLoad(() => api.get<RuntimeStatus>('/runtime'), [], ['runtime']);
  const upd = useLoad(() => api.get<UpdateStatus>('/runtime/update'), [], ['runtime']);
  const existing = useLoad(() => api.get<Existing>('/runtime/existing-hermes'), []);
  const [which, setWhich] = useState<'kano' | 'gateway'>('kano');
  const [logs, setLogs] = useState<string | null>(null);
  const [force, setForce] = useState(false);
  const [forceUpdate, setForceUpdate] = useState(false);
  const [note, setNote] = useState<{ tone: 'ok' | 'error' | 'warn'; text: string } | null>(null);
  const act = useAction();
  const loadLogs = (w: 'kano' | 'gateway') => act.run(async () => { setWhich(w); setLogs((await api.get<{ text: string }>(`/runtime/logs?which=${w}`)).text || '(empty)'); });
  const restart = (f: boolean) => act.run(async () => {
    const r = await api.post<{ ok: boolean }>('/runtime/restart-gateway', { force: f });
    setForce(false); setNote(r.ok ? { tone: 'ok', text: 'The Hermes gateway restarted and is answering.' } : { tone: 'error', text: 'The gateway did not come back. See the gateway log below.' }); rt.reload();
  }, (msg, e) => { if (e instanceof ApiError && e.status === 409) { setForce(true); setNote({ tone: 'warn', text: msg }); } else setNote({ tone: 'error', text: msg }); });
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
  }, (msg, e) => { if (e instanceof ApiError && e.status === 409) { setForceUpdate(true); setNote({ tone: 'warn', text: msg }); } else setNote({ tone: 'error', text: msg }); });
  const doImport = () => act.run(async () => {
    const r = await api.post<{ backup: string; imported: number }>('/runtime/existing-hermes/import', { confirm: true });
    setNote({ tone: 'ok', text: `Backed up to ${r.backup}. ${r.imported} memory ${r.imported === 1 ? 'note was' : 'notes were'} copied in as facts to review under Memory. The other installation was not changed.` }); existing.reload();
  }, (msg) => setNote({ tone: 'error', text: msg }));

  return (
    <>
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
      <Async state={rt} loadingLabel="Asking Hermes…">{(r) => (
        <>
          <Section title="Hermes Agent" hint="Every agent runs on Hermes. Kano Bot starts and watches its gateway, and passes all work to it." action={<Button size="sm" busy={act.busy} onClick={rt.reload}>Refresh</Button>}>
            {!r.hermes.installed && <Notice tone="error">Hermes is not installed, so agents cannot work. Run <code>scripts/install-hermes.sh</code> in the Kano Bot folder, then restart Kano Bot.</Notice>}
            {r.hermes.installed && !r.hermes.pinMatches && <Notice tone="warn">The installed Hermes ({r.hermes.commit ?? 'unknown commit'}) is not the release Kano Bot was tested with ({r.hermes.pinnedTag}). It may work, but it has not been checked.</Notice>}
            <dl className="kv">
              <dt>Version</dt><dd>{r.hermes.version ?? 'unknown'} {r.hermes.pinMatches && <Badge tone="ok">matches pinned {r.hermes.pinnedTag}</Badge>}</dd>
              <dt>Commit</dt><dd><code>{r.hermes.commit ?? 'unknown'}</code> (pinned <code>{r.hermes.pinnedCommit.slice(0, 12)}</code>)</dd>
              <dt>Gateway</dt><dd><Badge tone={r.hermes.gateway === 'running' || r.hermes.gateway === 'external' ? 'ok' : r.hermes.gateway === 'starting' ? 'warn' : 'error'}>{r.hermes.gateway}</Badge> {r.hermes.gatewayPid ? `process ${r.hermes.gatewayPid}` : ''} · {r.hermes.supervised ? `started by Kano Bot, restarted ${r.hermes.restarts} ${r.hermes.restarts === 1 ? 'time' : 'times'}` : 'not managed by Kano Bot'}{r.hermes.gatewayDetail ? ` · ${r.hermes.gatewayDetail}` : ''}</dd>
              <dt>Hermes home</dt><dd><code>{r.hermes.home}</code></dd>
            </dl>
            <div className="form__row"><ConfirmButton confirm="Restart the gateway" busy={act.busy} onConfirm={() => restart(false)}>Restart Hermes gateway</ConfirmButton></div>
          </Section>

          <Section title="Agents in Hermes" hint="The model shown is what each Hermes profile is configured with right now, read back from its own files.">
            <div className="table-wrap"><table className="table">
              <thead><tr><th>Agent</th><th>Profile</th><th>Provider and model</th><th>Reachable</th><th>Kano tools</th><th>Working now</th></tr></thead>
              <tbody>{r.agents.map((a) => (
                <tr key={a.agentId}>
                  <td>{a.name}</td><td><code>{a.profile}</code></td><td>{a.provider || '–'} / {a.model || '–'}</td>
                  <td><Badge tone={a.reachable ? 'ok' : 'error'} title={a.error ?? undefined}>{a.reachable ? 'Yes' : 'No'}</Badge></td>
                  <td><Badge tone={a.bridgeEnabled ? 'ok' : 'error'}>{a.bridgeEnabled ? 'Connected' : 'Not loaded'}</Badge></td>
                  <td>{a.activeRuns.length === 0 ? '–' : a.activeRuns.map((x) => <div key={x.runId} className="mono">{x.state}: session {x.sessionId}{x.hermesRunId ? `, Hermes ${x.hermesRunId.slice(0, 16)}` : ''}</div>)}</td>
                </tr>
              ))}</tbody>
            </table></div>
            {r.agents.some((a) => a.error) && <ul className="plain">{r.agents.filter((a) => a.error).map((a) => <li key={a.agentId} className="muted">{a.name}: {a.error}</li>)}</ul>}
          </Section>

          <Section title="Kano Bot">
            <dl className="kv">
              <dt>Version</dt><dd>{r.kano.version}{r.kano.testMode && <> <Badge tone="warn">Test mode</Badge></>}</dd>
              <dt>Running for</dt><dd>{duration(r.kano.uptimeSec)}</dd>
              <dt>Data folder</dt><dd><code>{r.kano.home}</code></dd>
              <dt>Secret storage</dt>
              <dd>
                <Badge tone={r.secrets?.keychainLockedWarning ? 'warn' : 'ok'}>
                  {r.secrets?.backend ?? 'encrypted-file+keychain'} ({r.secrets?.encryptedCount ?? 0} keys)
                </Badge>{' '}
                <span className="muted">Stored in <code>~/.kanobot/data/secrets.enc</code> — never wiped by code updates or Mac Keychain locks.</span>
              </dd>
              <dt>Timezone</dt><dd>{r.kano.timezone}</dd>
              <dt>Services</dt><dd className="chips">{r.integrations.map((i) => <Badge key={i.id} tone={i.health === 'ok' ? 'ok' : i.health === 'error' ? 'error' : 'neutral'} title={i.detail ?? undefined}>{i.name}: {i.health === 'ok' ? 'working' : i.health === 'error' ? 'problem' : i.configured ? 'not checked' : 'not set up'}</Badge>)}</dd>
            </dl>
          </Section>

          <Section
            title="Server Updates (GitHub)"
            hint="Pulls the latest commit from GitHub, rebuilds Kano Bot, and restarts the server. Your keys, Connected Apps, chats, and Vault in ~/.kanobot are never touched."
            action={<Button size="sm" busy={act.busy} disabled={!upd.data?.remoteUrl} onClick={checkUpdates}>Check for updates</Button>}
          >
            <Async state={upd}>{(u) => (
              <>
                {!u.isGitRepo && <Notice tone="warn">This server folder is not a git clone yet. Clone your private GitHub repo to enable one-click updates.</Notice>}
                {u.isGitRepo && !u.remoteUrl && <Notice tone="info">No GitHub remote is configured yet. Add a private remote (<code>git remote add origin …</code>) or deploy with <code>npm run deploy:mini</code> from your Mac.</Notice>}
                {u.dirty && <Notice tone="warn">This server has uncommitted local edits. Commit or clean them before applying an in-app update.</Notice>}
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
                    confirm="Pull from GitHub, rebuild, and restart Kano server"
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
        </>
      )}</Async>

      <Section title="Logs" hint="The most recent lines. Secret values are removed before anything is written to a log.">
        <div className="toolbar"><Segmented label="Log" value={which} onChange={(w) => void loadLogs(w)} options={[{ value: 'kano', label: 'Kano Bot' }, { value: 'gateway', label: 'Hermes gateway' }]} /><Button size="sm" busy={act.busy} onClick={() => loadLogs(which)}>{logs == null ? 'Show' : 'Refresh'}</Button></div>
        {logs != null && <pre className="code code--log">{logs}</pre>}
      </Section>

      <Section title="Another Hermes on this Mac" hint="Kano Bot runs its own private copy of Hermes and never uses or changes one you installed yourself.">
        <Async state={existing}>{(e) => (
          <>
            <p className="muted">{e.note}</p>
            {e.found && (
              <>
                <dl className="kv"><dt>Folder</dt><dd><code>{e.home}</code></dd><dt>Holds</dt><dd>{[e.hasConfig && 'settings', e.hasSessions && 'conversations', e.hasSoul && 'a personality file', e.memoryFiles?.length && `memory notes (${e.memoryFiles.join(', ')})`, e.profiles?.length && `${e.profiles.length} profiles`].filter(Boolean).join(', ') || 'nothing recognised'}</dd>{e.lastBackup && <><dt>Last backup</dt><dd><code>{e.lastBackup}</code></dd></>}</dl>
                <div className="form__row"><ConfirmButton confirm="Back it up, then copy its memory notes" busy={act.busy} disabled={!e.memoryFiles?.length} onConfirm={doImport}>Import its memory notes</ConfirmButton>{!e.memoryFiles?.length && <span className="card__fine">It has no memory notes to import.</span>}</div>
              </>
            )}
          </>
        )}</Async>
      </Section>
    </>
  );
}
