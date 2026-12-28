import { Choices } from '../../components/Choices';
import { ServiceMark } from '../../components/ServiceMark';
import { useState } from 'react';
import type { BrowserStatus, ComputerState, MacosNativeSettings } from '@shared/types';
import { api } from '../../lib/api';
import { duration, plural } from '../../lib/format';
import { useAction, useLoad } from '../../lib/hooks';
import { useStore } from '../../store';
import { computerStatusText } from '../../lib/computer';
import { Async, Badge, Button, ConfirmButton, Field, Notice, Section, Toggle } from '../../components/ui';

interface Provider { id: 'local' | 'orgo'; label: string; billed: boolean; selected: boolean; ready: boolean; detail: string | null }
interface Resp {
  state: ComputerState;
  settings: {
    idleSuspendMinutes: number; autoWake: boolean; maxScreens: number; hourlyRateUsd: number | null;
    host: { cores: number; memoryGb: number; arch: string };
    local: { cpus: number; memoryGb: number; diskGb: number | null; resolution: string; maxScreens: number };
    providers: Provider[];
  };
}
const ABOUT: Record<Provider['id'], string> = {
  local: 'Local Linux VM on this Mac. Free, no external account.',
  orgo: 'Cloud VM hosted by Orgo. Billed while awake; requires an Orgo Platform key.',
};

export function ComputerSettings() {
  const agents = useStore((s) => s.agents);
  const live = useStore((s) => s.computer);
  const data = useLoad(() => api.get<Resp>('/computer?refresh=1'), [live?.status, live?.provider], ['connections']);
  const macNative = useLoad(() => api.get<MacosNativeSettings>('/macos-native'), [], ['macos_native']);
  const browserStat = useLoad(() => api.get<BrowserStatus>('/browser/status'), [], []);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const act = useAction();
  const call = (fn: () => Promise<unknown>) => act.run(async () => { setError(null); setNote(null); await fn(); data.reload(); }, (msg) => setError(msg));
  const put = (body: Record<string, unknown>) => call(() => api.put('/computer/settings', body));
  const putMac = (patch: Partial<MacosNativeSettings>) => act.run(async () => {
    setError(null);
    await api.put('/macos-native', patch);
    macNative.reload();
  }, (msg) => setError(msg));

  return (
    <Async state={data}>{({ state, settings }) => {
      const local = state.provider === 'local';
      const exists = !!state.computerId;
      return (
        <>
          <Section title="Computer backend" hint="Separate sandboxed computer for browsing, files, and commands.">
            {error && <Notice tone="error">{error}</Notice>}
            {note && <Notice tone="ok">{note}</Notice>}
            <div className="choices" role="radiogroup" aria-label="Computer backend">
              {settings.providers.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  role="radio"
                  aria-checked={p.selected}
                  className={`choice${p.selected ? ' is-on' : ''}`}
                  disabled={act.busy || state.status === 'creating'}
                  onClick={() => !p.selected && call(() => api.put('/computer/provider', { provider: p.id }))}
                >
                  <b className="service-name"><ServiceMark kind="computer" id={p.id} size={18} />{p.label}</b>
                  <span>{ABOUT[p.id]}</span>
                  {!p.ready && <span className="choice__warn">{p.detail}</span>}
                </button>
              ))}
            </div>
          </Section>

          <Section title={state.providerLabel}>
            <div className="setting">
              <div>
                <b>Status <Badge tone={state.status === 'running' ? 'ok' : state.status === 'error' ? 'error' : 'neutral'}>{computerStatusText(state)}</Badge></b>
                <p>
                  {state.status === 'unconfigured' ? `${state.setup?.title}. ${state.setup?.detail}`
                    : state.status === 'absent' ? (local ? 'Not set up yet. Downloads Linux (~2 GB).' : 'No computer created yet. Creating one starts Orgo billing.')
                    : state.status === 'creating' ? state.progress ?? 'Working…'
                    : `${local ? 'Debian Linux' : `Orgo ${state.computerId ?? ''}`} · ${state.resources.cpus} cores · ${state.resources.memoryGb} GB RAM${state.resources.diskGb ? ` · ${state.resources.diskGb} GB disk` : ''}${state.runningSince ? ` · up ${duration((Date.now() - state.runningSince) / 1000)}` : ''}`}
                  {state.error ? ` · ${state.error}` : ''}
                </p>
                {state.setup?.command && <code className="code">{state.setup.command}</code>}
              </div>
              <span className="confirm">
                {state.status === 'unconfigured' && !local && <Button size="sm" onClick={() => useStore.getState().setView('settings', 'platform')}>Open Platform</Button>}
                {state.status === 'absent' && <ConfirmButton variant="primary" confirm={local ? 'Download and set it up' : 'Create it (starts Orgo billing)'} busy={act.busy} onConfirm={() => call(() => api.post('/computer/create', { confirm: true }))}>{local ? 'Set up computer' : 'Create computer'}</ConfirmButton>}
                {(state.status === 'suspended' || state.status === 'stopped' || state.status === 'error') && <Button size="sm" busy={act.busy} onClick={() => call(() => api.post('/computer/wake'))}>{local ? 'Start' : 'Wake'}</Button>}
                {state.status === 'running' && <Button size="sm" busy={act.busy} onClick={() => call(() => api.post('/computer/suspend'))}>{state.sleepVerb}</Button>}
                {state.status !== 'creating' && <Button size="sm" variant="ghost" busy={act.busy} onClick={() => call(() => api.get('/computer?refresh=1'))}>Check</Button>}
              </span>
            </div>
            <p className="muted">
              {local
                ? `Host: ${settings.host.cores} cores, ${settings.host.memoryGb} GB RAM. ${state.sleepNote}`
                : `${state.estimatedHourlyCost ? `Est. $${state.estimatedHourlyCost.amount.toFixed(2)}/hr (${state.estimatedHourlyCost.basis}). ` : 'Set an hourly rate under Usage for cost estimates. '}${state.sleepNote}`}
            </p>
          </Section>

          <Section title={`Active desktops (${state.screens.length}/${settings.maxScreens})`}>
            {state.screens.length === 0 ? (
              <p className="muted">No agent has a desktop open.</p>
            ) : (
              <ul className="compact-list">
                {state.screens.map((s) => {
                  const c = state.control.find((x) => x.screenId === s.screenId);
                  return (
                    <li key={s.screenId} className="compact-row">
                      <div className="compact-row__head">
                        <div className="compact-row__main">
                          <div className="compact-row__title">
                            <b>{agents.find((a) => a.id === s.agentId)?.name ?? 'Removed agent'}</b>
                            <Badge tone={c?.owner === 'owner' ? 'warn' : c?.owner === 'agent' ? 'agent' : 'neutral'}>
                              {c?.owner === 'owner' ? 'You have control' : c?.owner === 'agent' ? 'Agent active' : 'Idle'}
                            </Badge>
                          </div>
                          <div className="compact-row__meta">
                            desktop {s.screenId} · last used {duration((Date.now() - s.lastUsedAt) / 1000)} ago
                          </div>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            {state.queue.length > 0 && <Notice tone="warn">{state.queue.length} waiting for a desktop.</Notice>}
          </Section>

          <Section title="Lifecycle & resources">
            <div className="setting">
              <div>
                <b>Start automatically when needed</b>
                <p>When off, desktop and shell work waits until you start it manually.</p>
              </div>
              <Toggle label="Start automatically" checked={settings.autoWake} disabled={act.busy} onChange={(v) => put({ autoWake: v })} />
            </div>

            <div className="grid2" style={{ marginTop: 10 }}>
              <Field label={local ? 'Auto-shutdown after idle (min)' : 'Auto-sleep after idle (min)'} hint="0 disables auto-sleep.">
                <input
                  className="text-input"
                  type="number"
                  min={0}
                  max={1440}
                  key={`${state.provider}-${settings.idleSuspendMinutes}`}
                  defaultValue={settings.idleSuspendMinutes}
                  onBlur={(e) => Number(e.target.value) !== settings.idleSuspendMinutes && put({ idleSuspendMinutes: Number(e.target.value) })}
                />
              </Field>
              {local && (
                <Field label="Max concurrent desktops" hint="Applies immediately.">
                  <Choices value={settings.local.maxScreens} disabled={act.busy} onChange={(e) => put({ localMaxScreens: Number(e.target.value) })} aria-label="Desktops">
                    {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n} {n === 1 ? 'desktop' : 'desktops'}</option>)}
                  </Choices>
                </Field>
              )}
            </div>

            {local ? (
              <div className="grid2" style={{ marginTop: 8 }}>
                <Field label="VM memory" hint={exists ? 'Fixed after setup.' : 'Used when created.'}>
                  <Choices value={settings.local.memoryGb} disabled={exists || act.busy} onChange={(e) => put({ localMemoryGb: Number(e.target.value) })} aria-label="Memory">
                    {[4, 6, 8, 12].filter((n) => n <= Math.floor(settings.host.memoryGb / 2)).map((n) => <option key={n} value={n}>{n} GB</option>)}
                  </Choices>
                </Field>
                <Field label="VM cores" hint={exists ? 'Fixed after setup.' : 'Used when created.'}>
                  <Choices value={settings.local.cpus} disabled={exists || act.busy} onChange={(e) => put({ localCpus: Number(e.target.value) })} aria-label="Processor cores">
                    {[2, 4, 6].filter((n) => n <= settings.host.cores - 2).map((n) => <option key={n} value={n}>{n} cores</option>)}
                  </Choices>
                </Field>
              </div>
            ) : (
              <div className="grid2" style={{ marginTop: 8 }}>
                <Field label="Cloud memory" hint="Applies to new computers.">
                  <Choices value={state.resources.memoryGb} onChange={(e) => put({ ramGb: Number(e.target.value) })} aria-label="Memory">
                    {[4, 8, 16, 32].map((n) => <option key={n} value={n}>{n} GB</option>)}
                  </Choices>
                </Field>
                <Field label="Cloud cores" hint="Applies to new computers.">
                  <Choices value={state.resources.cpus} onChange={(e) => put({ cpu: Number(e.target.value) })} aria-label="Processors">
                    {[1, 2, 4, 8].map((n) => <option key={n} value={n}>{n} {n === 1 ? 'core' : 'cores'}</option>)}
                  </Choices>
                </Field>
              </div>
            )}
          </Section>

          <Section
            title="Structured browser & native Mac tools"
            hint="Fast headless Chrome (CDP) for clicking, forms, and Vault autofill, plus policy-gated Apple app tools."
          >
            {browserStat.data && (
              <div className="setting">
                <div>
                  <b>
                    Structured browser (CDP){' '}
                    <Badge tone={browserStat.data.available ? 'ok' : 'neutral'}>
                      {browserStat.data.available ? 'Ready' : 'Not found'}
                    </Badge>
                  </b>
                  <p>
                    {browserStat.data.available
                      ? `${browserStat.data.executablePath ? browserStat.data.executablePath.split('/').pop() : 'External CDP'} · ${plural(browserStat.data.activeSessions, 'active tab')}`
                      : 'Install Google Chrome, Brave, or Arc, or set KANO_BROWSER_CDP_URL.'}
                  </p>
                </div>
                <Button size="sm" variant="ghost" onClick={browserStat.reload}>Check</Button>
              </div>
            )}

            {macNative.data && (
              <>
                <div className="setting">
                  <div>
                    <b>
                      Native macOS integration{' '}
                      <Badge tone={macNative.data.enabled ? 'ok' : 'neutral'}>
                        {!macNative.data.supported ? 'macOS only' : macNative.data.enabled ? 'On' : 'Off'}
                      </Badge>
                    </b>
                    <p>Let agents read/create Calendar events, Reminders, Notes, Contacts, Shortcuts, Clipboard, Finder/Spotlight, and Apple Mail on this Mac.</p>
                  </div>
                  {macNative.data.supported && (
                    <Toggle
                      label="Enable native macOS tools"
                      checked={macNative.data.enabled}
                      onChange={(v) => void putMac({ enabled: v })}
                    />
                  )}
                </div>

                {macNative.data.supported && macNative.data.enabled && (
                  <details className="autonomy-more">
                    <summary>Per-app macOS permissions</summary>
                    <div style={{ display: 'grid', gap: 8, marginTop: 10 }}>
                      <div className="setting"><div><b>Apple Calendar</b></div><Toggle label="Calendar" checked={macNative.data.calendar} onChange={(v) => void putMac({ calendar: v })} /></div>
                      <div className="setting"><div><b>Apple Reminders</b></div><Toggle label="Reminders" checked={macNative.data.reminders} onChange={(v) => void putMac({ reminders: v })} /></div>
                      <div className="setting"><div><b>Apple Notes</b></div><Toggle label="Notes" checked={macNative.data.notes} onChange={(v) => void putMac({ notes: v })} /></div>
                      <div className="setting"><div><b>Apple Contacts</b></div><Toggle label="Contacts" checked={macNative.data.contacts} onChange={(v) => void putMac({ contacts: v })} /></div>
                      <div className="setting"><div><b>Apple Shortcuts</b></div><Toggle label="Shortcuts" checked={macNative.data.shortcuts} onChange={(v) => void putMac({ shortcuts: v })} /></div>
                      <div className="setting"><div><b>Mac Clipboard</b></div><Toggle label="Clipboard" checked={macNative.data.clipboard} onChange={(v) => void putMac({ clipboard: v })} /></div>
                      <div className="setting"><div><b>Finder &amp; Spotlight</b></div><Toggle label="Finder & Spotlight" checked={macNative.data.finder} onChange={(v) => void putMac({ finder: v })} /></div>
                      <div className="setting"><div><b>Apple Mail</b></div><Toggle label="Apple Mail" checked={macNative.data.mail} onChange={(v) => void putMac({ mail: v })} /></div>
                    </div>
                  </details>
                )}
              </>
            )}
          </Section>

          <details className="autonomy-more">
            <summary>Isolation &amp; security boundaries</summary>
            <div style={{ marginTop: 8 }}>
              {local ? (
                <ul className="plain muted">
                  <li>Separate Linux VM: none of this Mac's folders are shared, and desktops are reachable only from this Mac through Kanto Bot.</li>
                  <li>Each agent has its own non-root Linux account, files, browser profile, and desktop, blocked from reaching this Mac or LAN devices.</li>
                  <li>When you take control of a desktop, agents are locked out until you hand it back.</li>
                </ul>
              ) : (
                <p className="muted">Each agent gets its own desktop, work folder, and browser profile on the cloud VM. Desktops share one OS account, so use separate secrets and connected-app grants to keep data apart. Taking control locks agents out until you hand it back.</p>
              )}
            </div>
          </details>

          {exists && state.status !== 'creating' && (
            <div className="clean-bar" style={{ marginTop: 12 }}>
              <span className="card__fine">
                {local ? 'Deletes the local VM and everything inside it.' : 'Forgets it in Kanto Bot (does not delete it at Orgo).'}
              </span>
              <ConfirmButton
                variant="ghost"
                confirm={local ? 'Delete it and every file in it' : 'Forget it in Kanto Bot only'}
                busy={act.busy}
                onConfirm={() => act.run(async () => {
                  setError(null);
                  const r = await api.post<{ note?: string }>('/computer/forget', { confirm: true });
                  setNote(r.note ?? null);
                  data.reload();
                }, (msg) => setError(msg))}
              >
                {local ? 'Delete computer' : 'Forget computer'}
              </ConfirmButton>
            </div>
          )}
        </>
      );
    }}</Async>
  );
}

