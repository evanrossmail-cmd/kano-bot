import { useState, type FormEvent } from 'react';
import { Laptop, Radio, RefreshCw, Server, Smartphone, Terminal, Wifi } from 'lucide-react';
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

export function DevicesSettings() {
  const data = useLoad(() => api.get<DevicesOverview>('/devices'), [], ['devices']);
  const act = useAction();
  const [error, setError] = useState<string | null>(null);
  const [pingResult, setPingResult] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [localLabel, setLocalLabel] = useState(() => getClientDevice().name);

  const [form, setForm] = useState({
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
  });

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
      setForm({
        name: '',
        kind: 'mac',
        host: '',
        port: '22',
        username: '',
        sshKeyPath: '',
        workspacePath: '',
        notes: '',
        allowShell: true,
        allowFiles: true,
      });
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
    useStore.getState().notify(`Pre-filled ${peer.hostname} below — verify SSH username and click Pair`);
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
        title: 'Kano cross-device ping',
        body: `Hello from ${getClientDevice().name}! Cross-device handoff to ${name} is working.`,
      });
      useStore.getState().notify(`Ping sent to ${name}`);
    }, (msg) => setError(msg));
  };

  const saveLocalLabel = (e: FormEvent) => {
    e.preventDefault();
    const updated = setClientDeviceName(localLabel);
    setLocalLabel(updated.name);
    useStore.getState().notify(`Device renamed to "${updated.name}". Reload to update across connected devices.`);
  };

  const localId = getClientDevice().id;

  return (
    <Async state={data}>{(d) => (
      <>
        <Section
          title="Cross-device mesh"
          hint="Agents can run commands, read and write files, move attachments, and push links or clipboard items across this host, your VM, paired Tailscale/SSH machines, and your live browsers/Mac app."
          action={<Button size="sm" icon={<RefreshCw size={13} />} onClick={() => data.reload()}>Refresh</Button>}
        >
          <div className="device-host-card">
            <div className="device-host-card__row">
              <Server size={15} />
              <b>{d.host.hostname}</b>
              <Badge tone="ok">Host</Badge>
              <span className="muted">{d.host.platform}/{d.host.arch} · user <code>{d.host.user}</code></span>
            </div>
            <div className="device-host-card__row">
              <Wifi size={15} />
              <span>Tailscale:</span>
              {d.tailscale.running ? (
                <>
                  <Badge tone="ok">{d.tailscale.backendState}</Badge>
                  {d.tailscale.self?.dnsName && <code>{d.tailscale.self.dnsName}</code>}
                  {d.tailscale.self?.ips?.[0] && <span className="muted">({d.tailscale.self.ips[0]})</span>}
                </>
              ) : d.tailscale.installed ? (
                <Badge tone="warn">{d.tailscale.backendState || 'Stopped'}</Badge>
              ) : (
                <Badge>Not installed</Badge>
              )}
            </div>
            {d.host.publicUrl && (
              <div className="device-host-card__row">
                <span className="muted">URL: <code>{d.host.publicUrl}</code></span>
              </div>
            )}
          </div>

          <form className="inline-form" onSubmit={saveLocalLabel} style={{ marginTop: 10 }}>
            <input
              className="text-input"
              value={localLabel}
              onChange={(e) => setLocalLabel(e.target.value)}
              placeholder="Name this browser or device"
              maxLength={80}
              aria-label="This device name"
            />
            <Button type="submit" size="sm">Rename this device</Button>
          </form>
        </Section>

        {error && <Notice tone="error">{error}</Notice>}

        <Section
          title={`Live connected clients (${d.clients.length})`}
          hint="Every browser, phone, and macOS app currently connected to Kano. Agents can hand off links, clipboard snippets, and notifications directly to any of them."
        >
          {d.clients.length === 0 ? (
            <Empty icon={<Smartphone size={24} />} title="No live clients detected" />
          ) : (
            <ul className="rows">
              {d.clients.map((c) => (
                <li key={c.id} className="rowitem">
                  <div className="rowitem__main">
                    <b>
                      {c.name}{' '}
                      {c.id === localId && <Badge tone="ok">This device</Badge>}
                    </b>
                    <span>
                      <code>{c.platform}</code> · connected {ago(c.connectedAt)} · active {ago(c.lastSeenAt)}
                    </span>
                  </div>
                  <Button size="sm" icon={<Radio size={12} />} busy={act.busy} onClick={() => pingClient(c.id, c.name)}>
                    Test ping
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section
          title={`Paired remote machines (${d.remoteDevices.length})`}
          hint="Machines reachable over SSH or Tailscale SSH (non-interactive key auth). Agents use device_exec, device_read_file, device_write_file, and device_transfer_file to work seamlessly across them."
        >
          {d.remoteDevices.length === 0 ? (
            <Empty icon={<Laptop size={24} />} title="No remote machines paired yet">
              Pair another Mac, Linux workstation, or VPS over Tailscale or SSH so Kano agents can work across all your devices.
            </Empty>
          ) : (
            <ul className="rows">
              {d.remoteDevices.map((dev) => (
                <li key={dev.id} className="rowitem rowitem--stack">
                  <div className="rowitem__line">
                    <div className="rowitem__main">
                      <b>
                        {dev.name}{' '}
                        <Badge tone={statusTone(dev.lastStatus)}>{STATUS_LABELS[dev.lastStatus] ?? dev.lastStatus}</Badge>{' '}
                        <Badge>{KIND_LABELS[dev.kind] ?? dev.kind}</Badge>
                      </b>
                      <span>
                        <code>{dev.username ? `${dev.username}@` : ''}{dev.host}{dev.port !== 22 ? `:${dev.port}` : ''}</code>
                        {dev.workspacePath ? ` · cwd ${dev.workspacePath}` : ''}
                        {dev.lastSeenAt ? ` · seen ${ago(dev.lastSeenAt)}` : ''}
                      </span>
                      {dev.notes && <span className="muted">{dev.notes}</span>}
                      {dev.lastError && <span className="device-err">{dev.lastError}</span>}
                      {pingResult[dev.id] && (
                        <span className={pingResult[dev.id].ok ? 'muted' : 'device-err'}>
                          {pingResult[dev.id].text}
                        </span>
                      )}
                    </div>
                    <div className="rowitem__actions">
                      <Button size="sm" icon={<Terminal size={12} />} busy={act.busy} onClick={() => testSsh(dev)}>
                        Test SSH
                      </Button>
                      <ConfirmButton
                        variant="ghost"
                        confirm="Remove device"
                        busy={act.busy}
                        onConfirm={() => call(() => api.del(`/devices/${dev.id}`))}
                      >
                        Remove
                      </ConfirmButton>
                    </div>
                  </div>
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
                </li>
              ))}
            </ul>
          )}

          {d.tailscale.peers.length > 0 && (
            <div className="device-peers">
              <div className="autonomy-sub__title">Discovered on Tailscale</div>
              <ul className="rows">
                {d.tailscale.peers.map((p) => (
                  <li key={p.id} className="rowitem">
                    <div className="rowitem__main">
                      <b>
                        {p.hostname}{' '}
                        <Badge tone={p.online ? 'ok' : 'neutral'}>{p.online ? 'Online' : 'Offline'}</Badge>
                        {p.alreadyPaired && <Badge tone="ok">Paired</Badge>}
                      </b>
                      <span>
                        <code>{p.dnsName || p.ips[0]}</code>
                        {p.os ? ` · ${p.os}` : ''}
                      </span>
                    </div>
                    {!p.alreadyPaired && (
                      <Button size="sm" onClick={() => pairTailscalePeer(p, d.host.user)}>
                        Pre-fill to pair
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <form className="form form--card" onSubmit={addDevice} style={{ marginTop: 12 }}>
            <div className="grid2">
              <Field label="Device name">
                <input
                  className="text-input"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  maxLength={80}
                  required
                  placeholder="MacBook Pro"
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
                  placeholder="~/.ssh/id_ed25519 (leave empty for default / Tailscale SSH)"
                />
              </Field>
            </div>
            <Field label="Default workspace path (optional)">
              <input
                className="text-input"
                value={form.workspacePath}
                onChange={(e) => setForm({ ...form, workspacePath: e.target.value })}
                maxLength={300}
                spellCheck={false}
                placeholder="~/projects"
              />
            </Field>
            <Field label="Notes (optional)">
              <input
                className="text-input"
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                maxLength={500}
                placeholder="Laptop with Xcode, GPU server, etc."
              />
            </Field>
            <div className="grants">
              <span>Permissions:</span>
              <label className="check">
                <input
                  type="checkbox"
                  checked={form.allowShell}
                  onChange={(e) => setForm({ ...form, allowShell: e.target.checked })}
                />{' '}
                Allow shell commands
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={form.allowFiles}
                  onChange={(e) => setForm({ ...form, allowFiles: e.target.checked })}
                />{' '}
                Allow file read/write/transfer
              </label>
            </div>
            <div className="form__row">
              <Button variant="primary" type="submit" busy={act.busy} disabled={!form.name.trim() || !form.host.trim()}>
                Pair remote machine
              </Button>
            </div>
          </form>
        </Section>

        <Section
          title={`Signed-in sessions (${d.sessions.length})`}
          hint="Active sessions authorized to access this Kano host. Revoke any device you no longer use."
        >
          {d.sessions.length === 0 ? (
            <p className="muted">No active sessions found.</p>
          ) : (
            <ul className="rows">
              {d.sessions.map((s) => (
                <li key={s.id} className="rowitem">
                  <div className="rowitem__main">
                    <b>
                      {s.label || 'Browser session'}{' '}
                      {s.current && <Badge tone="ok">Current session</Badge>}
                    </b>
                    <span>Signed in {ago(s.createdAt)}</span>
                  </div>
                  {!s.current && (
                    <ConfirmButton
                      variant="ghost"
                      confirm="Revoke session"
                      busy={act.busy}
                      onConfirm={() => call(() => api.del(`/devices/sessions/${s.id}`))}
                    >
                      Sign out
                    </ConfirmButton>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Section>
      </>
    )}</Async>
  );
}
