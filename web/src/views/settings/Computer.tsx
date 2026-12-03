import { Choices } from '../../components/Choices';
import { useState } from 'react';
import type { ComputerState } from '@shared/types';
import { api } from '../../lib/api';
import { duration } from '../../lib/format';
import { useAction, useLoad } from '../../lib/hooks';
import { useStore } from '../../store';
import { computerStatusText } from '../../components/panels/ComputerPanel';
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
  local: 'A Linux virtual machine on this Mac. Nothing to pay and no account. Uses some of this Mac\'s memory and disk while it runs.',
  orgo: 'A computer hosted by Orgo. Billed by Orgo while it is awake. Needs an Orgo key under Platform.',
};

export function ComputerSettings() {
  const agents = useStore((s) => s.agents);
  const live = useStore((s) => s.computer);
  const data = useLoad(() => api.get<Resp>('/computer?refresh=1'), [live?.status, live?.provider], ['connections', 'usage']);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const act = useAction();
  const call = (fn: () => Promise<unknown>) => act.run(async () => { setError(null); setNote(null); await fn(); data.reload(); }, (msg) => setError(msg));
  const put = (body: Record<string, unknown>) => call(() => api.put('/computer/settings', body));
  return (
    <Async state={data}>{({ state, settings }) => {
      const local = state.provider === 'local';
      const exists = !!state.computerId;
      return (
        <>
          <Section title="Where the agents' computer runs" hint="Agents browse, use files and run commands on a separate computer, never on this Mac's own desktop. Chat, voice and connected apps work without one.">
            {error && <Notice tone="error">{error}</Notice>}
            {note && <Notice tone="ok">{note}</Notice>}
            <div className="choices" role="radiogroup" aria-label="Computer backend">
              {settings.providers.map((p) => (
                <button key={p.id} type="button" role="radio" aria-checked={p.selected} className={`choice${p.selected ? ' is-on' : ''}`} disabled={act.busy || state.status === 'creating'} onClick={() => !p.selected && call(() => api.put('/computer/provider', { provider: p.id }))}>
                  <b>{p.label}</b>
                  <span>{ABOUT[p.id]}</span>
                  {!p.ready && <span className="choice__warn">{p.detail}</span>}
                </button>
              ))}
            </div>
          </Section>

          <Section title={state.providerLabel}>
            <div className="setting">
              <div><b>Status <Badge tone={state.status === 'running' ? 'ok' : state.status === 'error' ? 'error' : 'neutral'}>{computerStatusText(state)}</Badge></b>
                <p>
                  {state.status === 'unconfigured' ? `${state.setup?.title}. ${state.setup?.detail}`
                    : state.status === 'absent' ? (local ? 'Not set up yet. Setting it up downloads Linux (about 2 GB) and takes a few minutes.' : 'No computer exists yet. Creating one starts usage billed by Orgo.')
                    : state.status === 'creating' ? state.progress ?? 'Working…'
                    : `${local ? 'Debian Linux' : `Orgo computer ${state.computerId ?? ''}`} · ${state.resources.cpus} cores · ${state.resources.memoryGb} GB memory${state.resources.diskGb ? ` · ${state.resources.diskGb} GB disk` : ''}${state.runningSince ? ` · running for ${duration((Date.now() - state.runningSince) / 1000)}` : ''}`}
                  {state.error ? ` · ${state.error}` : ''}
                </p>
                {state.setup?.command && <code className="code">{state.setup.command}</code>}
              </div>
              <span className="confirm">
                {state.status === 'unconfigured' && !local && <Button size="sm" onClick={() => useStore.getState().setView('settings', 'platform')}>Open Platform</Button>}
                {state.status === 'absent' && <ConfirmButton variant="primary" confirm={local ? 'Download and set it up' : 'Create it (starts Orgo billing)'} busy={act.busy} onConfirm={() => call(() => api.post('/computer/create', { confirm: true }))}>{local ? 'Set up the computer' : 'Create computer'}</ConfirmButton>}
                {(state.status === 'suspended' || state.status === 'stopped' || state.status === 'error') && <Button size="sm" busy={act.busy} onClick={() => call(() => api.post('/computer/wake'))}>{local ? 'Start' : 'Wake'}</Button>}
                {state.status === 'running' && <Button size="sm" busy={act.busy} onClick={() => call(() => api.post('/computer/suspend'))}>{state.sleepVerb}</Button>}
                {state.status !== 'creating' && <Button size="sm" variant="ghost" busy={act.busy} onClick={() => call(() => api.get('/computer?refresh=1'))}>Check again</Button>}
              </span>
            </div>
            <p className="muted">
              {local
                ? `This Mac has ${settings.host.cores} processor cores and ${settings.host.memoryGb} GB of memory. The computer may use up to ${state.resources.cpus} cores and ${state.resources.memoryGb} GB while it runs, and nothing when shut down. ${state.sleepNote}`
                : `Likely cost: ${state.estimatedHourlyCost ? `about $${state.estimatedHourlyCost.amount.toFixed(2)} for each hour it is awake, from ${state.estimatedHourlyCost.basis}.` : 'not known. Orgo bills by its plan while the computer is awake; enter your hourly rate under Usage to see an estimate here.'} ${state.sleepNote}`}
              {' '}Kano Bot never sets up a second computer by itself.
            </p>
          </Section>

          <Section title="Desktops" hint={`Each agent that needs one gets its own desktop on the computer. Up to ${settings.maxScreens} can be open at once${local ? ', a limit chosen for this Mac\'s memory' : ''}. When they are all in use, further desktop work waits in a queue, shown on the Computer tab, instead of starting another computer.`}>
            {state.screens.length === 0 ? <p className="muted">No agent has a desktop open.</p> : (
              <ul className="rows">{state.screens.map((s) => {
                const c = state.control.find((x) => x.screenId === s.screenId);
                return <li key={s.screenId} className="rowitem"><div className="rowitem__main"><b>{agents.find((a) => a.id === s.agentId)?.name ?? 'Removed agent'}</b><span>desktop {s.screenId} · last used {duration((Date.now() - s.lastUsedAt) / 1000)} ago</span></div><Badge tone={c?.owner === 'owner' ? 'warn' : c?.owner === 'agent' ? 'agent' : 'neutral'}>{c?.owner === 'owner' ? 'You have control' : c?.owner === 'agent' ? 'Agent is using it' : 'Idle'}</Badge></li>;
              })}</ul>
            )}
            {state.queue.length > 0 && <Notice tone="warn">{state.queue.length} waiting for a desktop.</Notice>}
          </Section>

          <Section title="Starting and stopping">
            <div className="setting"><div><b>Start it when an agent needs it</b><p>Off means desktop and command work waits until you start the computer yourself.</p></div><Toggle label="Start automatically" checked={settings.autoWake} disabled={act.busy} onChange={(v) => put({ autoWake: v })} /></div>
            <div className="grid2">
              <Field label={local ? 'Shut down after this many idle minutes' : 'Sleep after this many idle minutes'} hint={local ? '0 means leave it running. Shutting down frees memory but closes open windows.' : '0 means never sleep by itself, which costs the most.'}>
                <input className="text-input" type="number" min={0} max={1440} key={`${state.provider}-${settings.idleSuspendMinutes}`} defaultValue={settings.idleSuspendMinutes} onBlur={(e) => Number(e.target.value) !== settings.idleSuspendMinutes && put({ idleSuspendMinutes: Number(e.target.value) })} />
              </Field>
              {local ? (
                <Field label="Size and desktops" hint={exists ? 'Memory and cores are fixed when the computer is set up; to change them, delete it below and set it up again. The number of desktops applies straight away.' : 'Used when the computer is set up.'}>
                  <div className="row">
                    <Choices value={settings.local.memoryGb} disabled={exists || act.busy} onChange={(e) => put({ localMemoryGb: Number(e.target.value) })} aria-label="Memory">{[4, 6, 8, 12].filter((n) => n <= Math.floor(settings.host.memoryGb / 2)).map((n) => <option key={n} value={n}>{n} GB memory</option>)}</Choices>
                    <Choices value={settings.local.cpus} disabled={exists || act.busy} onChange={(e) => put({ localCpus: Number(e.target.value) })} aria-label="Processor cores">{[2, 4, 6].filter((n) => n <= settings.host.cores - 2).map((n) => <option key={n} value={n}>{n} cores</option>)}</Choices>
                    <Choices value={settings.local.maxScreens} disabled={act.busy} onChange={(e) => put({ localMaxScreens: Number(e.target.value) })} aria-label="Desktops">{[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n} {n === 1 ? 'desktop' : 'desktops'}</option>)}</Choices>
                  </div>
                </Field>
              ) : (
                <Field label="Size for a new computer" hint="Applies when a computer is created. Larger sizes cost more at Orgo.">
                  <div className="row"><Choices value={state.resources.memoryGb} onChange={(e) => put({ ramGb: Number(e.target.value) })} aria-label="Memory">{[4, 8, 16, 32].map((n) => <option key={n} value={n}>{n} GB memory</option>)}</Choices>
                    <Choices value={state.resources.cpus} onChange={(e) => put({ cpu: Number(e.target.value) })} aria-label="Processors">{[1, 2, 4, 8].map((n) => <option key={n} value={n}>{n} {n === 1 ? 'core' : 'cores'}</option>)}</Choices></div>
                </Field>
              )}
            </div>
          </Section>

          <Section title="What is kept apart, and what is not">
            {local ? (
              <ul className="plain muted">
                <li>The computer is a separate Linux machine. None of this Mac's folders are shared with it, and its desktops are reachable only from this Mac, through Kano Bot.</li>
                <li>Each agent has its own Linux account in it, with its own files, browser profile and desktop. One agent's account cannot read another's. They are still accounts on one machine, not separate machines.</li>
                <li>Agents' accounts have no administrator rights there and are blocked from reaching this Mac or other devices on your network. They can reach the internet.</li>
                <li>When you take control of a desktop, only you can type and click until you hand it back.</li>
              </ul>
            ) : (
              <p className="muted">Each agent has its own desktop, its own work folder and its own browser profile on the cloud computer, so their windows and sign-ins do not mix. That is tidiness, not a security wall: the desktops are on one machine under one account, so a determined process on one could reach another's files. Use separate secrets and connected-app access to keep data apart. When you take control of a desktop, only you can type and click until you hand it back.</p>
            )}
            {exists && state.status !== 'creating' && (
              <div className="form__row">
                <ConfirmButton variant="ghost" confirm={local ? 'Delete it and every file in it' : 'Forget it in Kano Bot only'} busy={act.busy} onConfirm={() => act.run(async () => { setError(null); const r = await api.post<{ note?: string }>('/computer/forget', { confirm: true }); setNote(r.note ?? null); data.reload(); }, (msg) => setError(msg))}>{local ? 'Delete this computer' : 'Forget this computer'}</ConfirmButton>
                <span className="card__fine">{local ? 'Removes the virtual machine from this Mac, with everything agents saved inside it. This cannot be undone.' : 'This does not delete it at Orgo: it may keep costing money until you delete it in your Orgo account.'}</span>
              </div>
            )}
          </Section>
        </>
      );
    }}</Async>
  );
}
