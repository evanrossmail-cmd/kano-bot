import { useState, type FormEvent } from 'react';
import { ChevronDown, ChevronRight, Laptop, Plus, Radio, RefreshCw, Server, Smartphone, Terminal, Wifi, X } from 'lucide-react';
import type { DevicesOverview, RemoteDevice, RemoteDeviceKind, TailscalePeer } from '@shared/types';
import { Choices } from '../../components/Choices';
import { Async, Badge, Button, ConfirmButton, Empty, Field, Notice, Section } from '../../components/ui';
import { api } from '../../lib/api';
import { getClientDevice, setClientDeviceName } from '../../lib/device';
import { ago } from '../../lib/format';
import { useAction, useLoad } from '../../lib/hooks';
import { useStore } from '../../store';

const KIND_LABELS: Record<RemoteDeviceKind, string> = {
  mac: 'Mac',
  linux: 'Linux',
  server: 'Server',
  vps: 'VPS',
  windows: 'Windows',
  other: 'Other',
};

function guessKindFromOs(os: string): RemoteDeviceKind {
  const s = os.toLowerCase();
  if (s.includes('mac') || s.includes('darwin')) return 'mac';
  if (s.includes('win')) return 'windows';
  if (s.includes('linux')) return 'linux';
  return 'server';
}

const STATUS_LABELS: Record<RemoteDevice['lastStatus'], string> = {
  online: 'Online',
  offline: 'Offline',
  auth_error: 'Auth error',
  unknown: 'Unknown',
};

function statusTone(status: RemoteDevice['lastStatus']): 'ok' | 'warn' | 'error' | 'neutral' {
  if (status === 'online') return 'ok';
  if (status === 'auth_error') return 'error';
  if (status === 'offline') return 'warn';
  return 'neutral';
}

const EMPTY_FORM = {
  name: '',
  kind: 'mac' as RemoteDeviceKind,
  host: '',
  port: '22',
  username: '',
  sshKeyPath: '',
  workspacePath: '',
  notes: '',
  allowShell: true,
  allowFiles: true,
};

export function DevicesSettings() {
  const data = useLoad(() => api.get<DevicesOverview>('/devices'), [], ['devices']);
  const act = useAction();
  const [error, setError] = useState<string | null>(null);
  const [pingResult, setPingResult] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [localLabel, setLocalLabel] = useState(() => getClientDevice().name);
  const [renaming, setRenaming] = useState(false);
  const [showPair, setShowPair] = useState(false);
  const [showAdvancedPair, setShowAdvancedPair] = useState(false);
  const [openDevice, setOpenDevice] = useState<string | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);

  const call = (fn: () => Promise<unknown>) =>
    act.run(async () => {
      setError(null);
      await fn();
      data.reload();
    }, (msg) => setError(msg));

  const addDevice = (e: FormEvent) => {
    e.preventDefault();
    void call(async () => {
      await api.post('/devices', {
        name: form.name.trim(),
        kind: form.kind,
        host: form.host.trim(),
        port: Number(form.port) || 22,
        username: form.username.trim(),
        sshKeyPath: form.sshKeyPath.trim(),
        workspacePath: form.workspacePath.trim(),
        notes: form.notes.trim(),
        allowShell: form.allowShell,
        allowFiles: form.allowFiles,
      });
      setForm(EMPTY_FORM);
      setShowPair(false);
      setShowAdvancedPair(false);
      useStore.getState().notify('Remote device paired');
    });
  };

  const pairTailscalePeer = (peer: TailscalePeer, defaultUser: string) => {
    const host = peer.dnsName || peer.ips[0] || peer.hostname;
    setForm((cur) => ({
      ...cur,
      name: peer.hostname,
      kind: guessKindFromOs(peer.os),
      host,
      username: cur.username || defaultUser,
      port: '22',
      notes: peer.os ? `Tailscale peer (${peer.os})` : 'Tailscale peer',
    }));
    setShowPair(true);
    useStore.getState().notify(`Pre-filled ${peer.hostname} — verify SSH username and click Pair`);
  };

  const testSsh = (dev: RemoteDevice) => {
    void act.run(async () => {
      setError(null);
      const res = await api.post<{ ok: boolean; latencyMs: number; output?: string; error?: string }>(`/devices/${dev.id}/ping`, {});
      setPingResult((cur) => ({
        ...cur,
        [dev.id]: {
          ok: res.ok,
          text: res.ok
            ? `SSH ok (${res.latencyMs}ms)${res.output ? ` · ${res.output}` : ''}`
            : (res.error || 'SSH failed'),
        },
      }));
      data.reload();
    }, (msg) => setError(msg));
  };

  const pingClient = (clientId: string, name: string) => {
    void act.run(async () => {
      setError(null);
      await api.post('/devices/handoff', {
        target: clientId,
        action: 'notify',
        title: 'Kanto cross-device ping',
        body: `Hello from ${getClientDevice().name}! Cross-device handoff to ${name} is working.`,
      });
      useStore.getState().notify(`Ping sent to ${name}`);
    }, (msg) => setError(msg));
  };

  const saveLocalLabel = (e: FormEvent) => {
    e.preventDefault();
    const updated = setClientDeviceName(localLabel);
    setLocalLabel(updated.name);
    setRenaming(false);
    useStore.getState().notify(`Device renamed to "${updated.name}". Reload to update across connected devices.`);
  };

  const localId = getClientDevice().id;

  return (
    <Async state={data}>{(d) => {
      const unpairedPeers = d.tailscale.peers.filter((p) => !p.alreadyPaired);
      return (
        <>
          <div className="clean-bar">
            <div className="status-pill">
              <span className="status-dot" />
              <Server size={13} />
              <b>{d.host.hostname}</b>
              <span className="muted">{d.host.platform}/{d.host.arch} · <code>{d.host.user}</code></span>
              <span className="muted">·</span>
              <Wifi size={13} />
              {d.tailscale.running ? (
                <>
                  <Badge tone="ok">{d.tailscale.backendState}</Badge>
                  {d.tailscale.self?.dnsName && <code>{d.tailscale.self.dnsName}</code>}
                </>
              ) : d.tailscale.installed ? (
                <Badge tone="warn">{d.tailscale.backendState || 'Tailscale stopped'}</Badge>
              ) : (
                <Badge>No Tailscale</Badge>
              )}
            </div>
            <div className="rowitem__actions">
              <Button size="sm" variant="ghost" onClick={() => setRenaming((v) => !v)}>
                {renaming ? 'Cancel rename' : 'Rename this device'}
              </Button>
              <Button size="sm" icon={<RefreshCw size={13} />} onClick={() => data.reload()}>Refresh</Button>
            </div>
          </div>

          {d.host.publicUrl && (
            <p className="muted" style={{ marginTop: 0 }}>Reachable URL: <code>{d.host.publicUrl}</code></p>
          )}

          {renaming && (
            <form className="clean-composer" onSubmit={saveLocalLabel}>
              <div className="inline-form">
                <input
                  className="text-input"
                  value={localLabel}
                  onChange={(e) => setLocalLabel(e.target.value)}
                  placeholder="Name this browser or device"
                  maxLength={80}
                  aria-label="This device name"
                  autoFocus
                />
                <Button type="submit" size="sm" variant="primary">Save name</Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => setRenaming(false)}>Cancel</Button>
              </div>
            </form>
          )}

          {error && <Notice tone="error">{error}</Notice>}

          <Section
            title={`Paired remote machines (${d.remoteDevices.length})`}
            hint="SSH and Tailscale SSH hosts agents can run commands on and transfer files with."
            action={
              <Button
                size="sm"
                variant={showPair ? 'ghost' : 'primary'}
                icon={showPair ? <X size={13} /> : <Plus size={13} />}
                onClick={() => setShowPair((v) => !v)}
              >
                {showPair ? 'Cancel' : 'Pair machine'}
              </Button>
            }
          >
            {showPair && (
              <form className="clean-composer" onSubmit={addDevice}>
                <div className="grid2">
                  <Field label="Device name">
                    <input
                      className="text-input"
                      value={form.name}
                      onChange={(e) => setForm({ ...form, name: e.target.value })}
                      maxLength={80}
                      required
                      placeholder="MacBook Pro"
                      autoFocus
                    />
                  </Field>
                  <Field label="Kind">
                    <Choices value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as RemoteDeviceKind })}>
                      {Object.entries(KIND_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                    </Choices>
                  </Field>
                  <Field label="Host or Tailscale DNS">
                    <input
                      className="text-input"
                      value={form.host}
                      onChange={(e) => setForm({ ...form, host: e.target.value })}
                      maxLength={253}
                      required
                      spellCheck={false}
                      placeholder="macbook.tailnet.ts.net or 100.x.y.z"
                    />
                  </Field>
                  <Field label="SSH username">
                    <input
                      className="text-input"
                      value={form.username}
                      onChange={(e) => setForm({ ...form, username: e.target.value })}
                      maxLength={64}
                      spellCheck={false}
                      placeholder={d.host.user}
                    />
                  </Field>
                </div>

                <div className="grants">
                  <span>Permissions:</span>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={form.allowShell}
                      onChange={(e) => setForm({ ...form, allowShell: e.target.checked })}
                    />{' '}
                    Shell commands
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={form.allowFiles}
                      onChange={(e) => setForm({ ...form, allowFiles: e.target.checked })}
                    />{' '}
                    Files &amp; transfers
                  </label>
                </div>

                <div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setShowAdvancedPair((v) => !v)}
                  >
                    {showAdvancedPair ? 'Hide SSH options' : '+ SSH port, key path, workspace & notes'}
                  </Button>
                </div>

                {showAdvancedPair && (
                  <>
                    <div className="grid2">
                      <Field label="SSH port">
                        <input
                          className="text-input"
                          value={form.port}
                          onChange={(e) => setForm({ ...form, port: e.target.value })}
                          inputMode="numeric"
                          placeholder="22"
                        />
                      </Field>
                      <Field label="SSH key path (optional)">
                        <input
                          className="text-input"
                          value={form.sshKeyPath}
                          onChange={(e) => setForm({ ...form, sshKeyPath: e.target.value })}
                          maxLength={300}
                          spellCheck={false}
                          placeholder="~/.ssh/id_ed25519"
                        />
                      </Field>
                    </div>
                    <div className="grid2">
                      <Field label="Default workspace path">
                        <input
                          className="text-input"
                          value={form.workspacePath}
                          onChange={(e) => setForm({ ...form, workspacePath: e.target.value })}
                          maxLength={300}
                          spellCheck={false}
                          placeholder="~/projects"
                        />
                      </Field>
                      <Field label="Notes">
                        <input
                          className="text-input"
                          value={form.notes}
                          onChange={(e) => setForm({ ...form, notes: e.target.value })}
                          maxLength={500}
                          placeholder="Laptop with Xcode, GPU server, etc."
                        />
                      </Field>
                    </div>
                  </>
                )}

                <div className="form__row">
                  <Button variant="primary" size="sm" type="submit" busy={act.busy} disabled={!form.name.trim() || !form.host.trim()}>
                    Pair remote machine
                  </Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setShowPair(false)}>Cancel</Button>
                </div>
              </form>
            )}

            {d.remoteDevices.length === 0 ? (
              <Empty icon={<Laptop size={22} />} title="No remote machines paired">
                Pair another Mac, Linux workstation, or VPS over Tailscale or SSH.
              </Empty>
            ) : (
              <ul className="compact-list">
                {d.remoteDevices.map((dev) => {
                  const isOpen = openDevice === dev.id;
                  const ping = pingResult[dev.id];
                  return (
                    <li key={dev.id} className="compact-row">
                      <div
                        className="compact-row__head compact-row__head--clickable"
                        onClick={() => setOpenDevice(isOpen ? null : dev.id)}
                      >
                        <div className="compact-row__main">
                          <div className="compact-row__title">
                            {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                            <b>{dev.name}</b>
                            <Badge tone={statusTone(dev.lastStatus)}>{STATUS_LABELS[dev.lastStatus] ?? dev.lastStatus}</Badge>
                            <Badge>{KIND_LABELS[dev.kind] ?? dev.kind}</Badge>
                          </div>
                          <div className="compact-row__meta">
                            <code>{dev.username ? `${dev.username}@` : ''}{dev.host}{dev.port !== 22 ? `:${dev.port}` : ''}</code>
                            {dev.lastSeenAt ? ` · seen ${ago(dev.lastSeenAt)}` : ''}
                            {ping && (
                              <span className={ping.ok ? '' : 'device-err'}> · {ping.text}</span>
                            )}
                            {!ping && dev.lastError && <span className="device-err"> · {dev.lastError}</span>}
                          </div>
                        </div>
                        <div className="compact-row__right" onClick={(e) => e.stopPropagation()}>
                          <Button size="sm" icon={<Terminal size={12} />} busy={act.busy} onClick={() => testSsh(dev)}>
                            Test SSH
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setOpenDevice(isOpen ? null : dev.id)}>
                            {isOpen ? 'Done' : 'Manage'}
                          </Button>
                        </div>
                      </div>

                      {isOpen && (
                        <div className="compact-row__drawer">
                          {dev.workspacePath && (
                            <div className="compact-row__meta">Default workspace: <code>{dev.workspacePath}</code></div>
                          )}
                          {dev.notes && <div className="compact-row__meta">{dev.notes}</div>}
                          <div className="grants">
                            <span>Agent access:</span>
                            <label className="check">
                              <input
                                type="checkbox"
                                checked={dev.allowShell}
                                disabled={act.busy}
                                onChange={(e) => call(() => api.patch(`/devices/${dev.id}`, { allowShell: e.target.checked }))}
                              />{' '}
                              Run shell commands
                            </label>
                            <label className="check">
                              <input
                                type="checkbox"
                                checked={dev.allowFiles}
                                disabled={act.busy}
                                onChange={(e) => call(() => api.patch(`/devices/${dev.id}`, { allowFiles: e.target.checked }))}
                              />{' '}
                              Read / write / transfer files
                            </label>
                          </div>
                          <div className="compact-row__foot">
                            <ConfirmButton
                              variant="ghost"
                              confirm="Remove device"
                              busy={act.busy}
                              onConfirm={() => call(() => api.del(`/devices/${dev.id}`))}
                            >
                              Remove machine
                            </ConfirmButton>
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}

            {d.tailscale.peers.length > 0 && (
              <details className="autonomy-more" open={unpairedPeers.length > 0 && d.remoteDevices.length === 0}>
                <summary>
                  Discovered on Tailscale ({d.tailscale.peers.length}{unpairedPeers.length > 0 ? `, ${unpairedPeers.length} unpaired` : ''})
                </summary>
                <ul className="compact-list" style={{ marginTop: 8 }}>
                  {d.tailscale.peers.map((p) => (
                    <li key={p.id} className="compact-row">
                      <div className="compact-row__head">
                        <div className="compact-row__main">
                          <div className="compact-row__title">
                            <b>{p.hostname}</b>
                            <Badge tone={p.online ? 'ok' : 'neutral'}>{p.online ? 'Online' : 'Offline'}</Badge>
                            {p.alreadyPaired && <Badge tone="ok">Paired</Badge>}
                          </div>
                          <div className="compact-row__meta">
                            <code>{p.dnsName || p.ips[0]}</code>
                            {p.os ? ` · ${p.os}` : ''}
                          </div>
                        </div>
                        {!p.alreadyPaired && (
                          <div className="compact-row__right">
                            <Button size="sm" onClick={() => pairTailscalePeer(p, d.host.user)}>
                              Pre-fill
                            </Button>
                          </div>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </Section>

          <Section
            title={`Live clients (${d.clients.length})`}
            hint="Browsers, phones, and macOS apps currently connected for link, clipboard, and notification handoff."
          >
            {d.clients.length === 0 ? (
              <Empty icon={<Smartphone size={22} />} title="No live clients detected" />
            ) : (
              <ul className="compact-list">
                {d.clients.map((c) => (
                  <li key={c.id} className="compact-row">
                    <div className="compact-row__head">
                      <div className="compact-row__main">
                        <div className="compact-row__title">
                          <b>{c.name}</b>
                          {c.id === localId && <Badge tone="ok">This device</Badge>}
                        </div>
                        <div className="compact-row__meta">
                          <span><code>{c.platform}</code> · connected {ago(c.connectedAt)} · active {ago(c.lastSeenAt)}</span>
                        </div>
                      </div>
                      <div className="compact-row__right">
                        <Button size="sm" icon={<Radio size={12} />} busy={act.busy} onClick={() => pingClient(c.id, c.name)}>
                          Test ping
                        </Button>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <details className="autonomy-more">
            <summary>Signed-in sessions ({d.sessions.length})</summary>
            <div style={{ marginTop: 8 }}>
              {d.sessions.length === 0 ? (
                <p className="muted">No active sessions found.</p>
              ) : (
                <ul className="compact-list">
                  {d.sessions.map((s) => (
                    <li key={s.id} className="compact-row">
                      <div className="compact-row__head">
                        <div className="compact-row__main">
                          <div className="compact-row__title">
                            <b>{s.label || 'Browser session'}</b>
                            {s.current && <Badge tone="ok">Current</Badge>}
                          </div>
                          <div className="compact-row__meta">Signed in {ago(s.createdAt)}</div>
                        </div>
                        {!s.current && (
                          <div className="compact-row__right">
                            <ConfirmButton
                              variant="ghost"
                              confirm="Revoke session"
                              busy={act.busy}
                              onConfirm={() => call(() => api.del(`/devices/sessions/${s.id}`))}
                            >
                              Sign out
                            </ConfirmButton>
                          </div>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </details>
        </>
      );
    }}</Async>
  );
}

