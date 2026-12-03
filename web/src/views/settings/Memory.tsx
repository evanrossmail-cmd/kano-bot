import { Choices } from '../../components/Choices';
import { useState, type FormEvent } from 'react';
import { Brain } from 'lucide-react';
import type { Fact, MemoryStatus } from '@shared/types';
import { api, qs } from '../../lib/api';
import { ago, dateTime } from '../../lib/format';
import { useAction, useLoad } from '../../lib/hooks';
import { useStore } from '../../store';
import { Async, Badge, Button, ConfirmButton, Empty, Field, Notice, Section, Toggle } from '../../components/ui';

interface Honcho { enabled: boolean; baseUrl: string; workspace: string; keyStored: boolean; plugin: { name: string; ref: string; version: string; installed: boolean }; status: MemoryStatus }
const SOURCE: Record<Fact['source']['kind'], string> = { owner: 'typed by you here', chat: 'from a chat', 'agent-memory': "from an agent's own notes", voice: 'from a voice call', import: 'imported' };

export function MemorySettings() {
  const agents = useStore((s) => s.agents);
  const [scope, setScope] = useState('');
  const [agentId, setAgentId] = useState('');
  const [q, setQ] = useState('');
  const mem = useLoad(() => api.get<{ facts: Fact[]; status: MemoryStatus }>(`/memory${qs({ scope, visibleTo: agentId, q })}`), [scope, agentId, q], ['memory']);
  const [text, setText] = useState('');
  const [newScope, setNewScope] = useState('shared');
  const act = useAction();
  const add = (e: FormEvent) => { e.preventDefault(); void act.run(async () => { await api.post('/memory', newScope === 'shared' ? { text: text.trim(), scope: 'shared' } : { text: text.trim(), scope: 'agent', agentId: newScope }); setText(''); mem.reload(); }); };
  const name = (id: string | null) => agents.find((a) => a.id === id)?.name ?? 'a removed agent';

  return (
    <>
      <Section title="How memory works here">
        <p className="muted">The list below is the record of what your agents know about you: Kano Bot's fact ledger is the one authoritative store for explicit facts. Each fact is either shared with every agent or private to one. From it, Kano Bot writes the memory files that Hermes loads for each agent, and, when Honcho is on, sends the same facts to Honcho, which adds its own longer-term picture from conversations. Edit or forget a fact here and all three follow.</p>
        <Async state={mem}>{({ status }) => (
          <div className="statusline">
            <Badge tone={status.files.pending ? 'warn' : 'ok'}>Agent files: {status.files.pending ? `${status.files.pending} waiting to be written` : 'up to date'}</Badge>
            <Badge tone={!status.honcho.configured ? 'neutral' : status.honcho.failed ? 'error' : status.honcho.pending ? 'warn' : status.honcho.reachable === false ? 'error' : 'ok'}>
              Honcho: {!status.honcho.configured ? 'off' : status.honcho.reachable === false ? 'cannot be reached' : status.honcho.failed ? `${status.honcho.failed} failed to sync` : status.honcho.pending ? `${status.honcho.pending} waiting to sync` : 'in step'}
            </Badge>
            {status.honcho.lastSyncAt && <span className="muted">last synced {ago(status.honcho.lastSyncAt)}</span>}
            <Button size="sm" busy={act.busy} onClick={() => act.run(async () => { await api.post('/memory/sync'); mem.reload(); })}>Sync now</Button>
            <Button size="sm" variant="primary" onClick={() => useStore.getState().setView('brain')}>Open Memory Map &amp; Vault</Button>
          </div>
        )}</Async>
        {mem.data?.status.honcho.lastError && <Notice tone="warn">Honcho: {mem.data.status.honcho.lastError}. Your agents keep working from their memory files meanwhile; unsent changes are retried.</Notice>}
      </Section>

      <Section title="Facts">
        <form className="inline-form" onSubmit={add}>
          <input className="text-input" value={text} onChange={(e) => setText(e.target.value)} placeholder="Something to remember, for example: I am vegetarian" maxLength={600} aria-label="New fact" />
          <Choices value={newScope} onChange={(e) => setNewScope(e.target.value)} aria-label="Who should know"><option value="shared">All agents</option>{agents.map((a) => <option key={a.id} value={a.id}>Only {a.name}</option>)}</Choices>
          <Button variant="primary" type="submit" busy={act.busy} disabled={!text.trim()}>Remember</Button>
        </form>
        <div className="toolbar">
          <Choices value={scope} onChange={(e) => setScope(e.target.value)} aria-label="Scope"><option value="">Shared and private</option><option value="shared">Shared only</option><option value="agent">Private only</option></Choices>
          <Choices value={agentId} onChange={(e) => setAgentId(e.target.value)} aria-label="Agent"><option value="">Every agent</option>{agents.map((a) => <option key={a.id} value={a.id}>What {a.name} can see</option>)}</Choices>
          <input className="text-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search facts" aria-label="Search facts" />
        </div>
        <Async state={mem}>{({ facts }) => facts.length === 0 ? <Empty icon={<Brain size={26} />} title="Nothing remembered yet">Add a fact above, or tell an agent something about yourself. What it keeps appears here, marked as said by you or worked out by it.</Empty> : (
          <ul className="facts">{facts.map((f) => <FactRow key={f.id} fact={f} name={name} onChange={mem.reload} />)}</ul>
        )}</Async>
      </Section>

      <HonchoSection />
      <FilesSection />

      <Section title="Forgetting, and its limits">
        <p className="muted">Forgetting a fact removes it from this list and from every agent's memory files straight away, and asks Honcho to delete its copy. Three things are outside that: the original chat message stays in the conversation until you delete that chat; Honcho may already have drawn conclusions from it (listed above, each deletable); and the model providers you use keep request logs under their own retention policies, which Kano Bot cannot reach.</p>
      </Section>
    </>
  );
}

function FactRow({ fact: f, name, onChange }: { fact: Fact; name: (id: string | null) => string; onChange: () => void }) {
  const agents = useStore((s) => s.agents);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(f.text);
  const act = useAction();
  const patch = (p: Record<string, unknown>) => act.run(async () => { await api.patch(`/memory/${f.id}`, p); setEditing(false); onChange(); });
  const src = f.source;
  return (
    <li className="fact">
      {editing ? (
        <div className="row"><input className="text-input" value={text} onChange={(e) => setText(e.target.value)} maxLength={600} autoFocus aria-label="Fact" /><Button size="sm" variant="primary" busy={act.busy} disabled={!text.trim()} onClick={() => patch({ text: text.trim() })}>Save</Button><Button size="sm" variant="ghost" onClick={() => { setEditing(false); setText(f.text); }}>Cancel</Button></div>
      ) : <div className="fact__text">{f.text}</div>}
      <div className="fact__meta">
        <Badge tone={f.scope === 'shared' ? 'neutral' : 'agent'}>{f.scope === 'shared' ? 'All agents' : `Only ${name(f.agentId)}`}</Badge>
        <Badge tone={f.basis === 'stated' ? 'ok' : 'warn'} title={f.basis === 'stated' ? 'You said or typed this' : 'An agent concluded this; correct it if it is wrong'}>{f.basis === 'stated' ? 'You said this' : 'Worked out by an agent'}</Badge>
        {(f.sync.files !== 'synced' || f.sync.honcho === 'pending' || f.sync.honcho === 'failed') && <Badge tone={f.sync.honcho === 'failed' || f.sync.files === 'failed' ? 'error' : 'warn'} title={f.sync.error}>{f.sync.files !== 'synced' ? `files ${f.sync.files}` : `Honcho ${f.sync.honcho}`}</Badge>}
        <span className="fact__src">
          {SOURCE[src.kind]}{src.agentId ? ` (${name(src.agentId)})` : ''} · {dateTime(f.createdAt)}{f.updatedAt - f.createdAt > 2000 ? ` · edited ${ago(f.updatedAt)}` : ''}
          {src.chatId && src.agentId && <> · <button type="button" className="link-btn" onClick={() => { if (src.seq) useStore.setState({ focus: { chatId: src.chatId!, seq: src.seq } }); void useStore.getState().openChat(src.agentId!, src.chatId!); }}>see where</button></>}
        </span>
      </div>
      {src.quote && <div className="fact__quote">“{src.quote}”</div>}
      <div className="fact__actions">
        {!editing && <button type="button" className="link-btn" onClick={() => setEditing(true)}>Correct</button>}
        <Choices small value={f.scope === 'shared' ? 'shared' : f.agentId ?? ''} onChange={(e) => patch(e.target.value === 'shared' ? { scope: 'shared', agentId: null } : { scope: 'agent', agentId: e.target.value })} aria-label="Who knows this" disabled={act.busy}>
          <option value="shared">Share with all agents</option>{agents.map((a) => <option key={a.id} value={a.id}>Keep to {a.name}</option>)}
        </Choices>
        {f.basis === 'inferred' && <button type="button" className="link-btn" onClick={() => patch({ basis: 'stated' })}>Confirm it is right</button>}
        <ConfirmButton variant="ghost" confirm="Forget this" busy={act.busy} onConfirm={() => act.run(async () => { await api.del(`/memory/${f.id}`); onChange(); })}>Forget</ConfirmButton>
      </div>
    </li>
  );
}

function HonchoSection() {
  const agents = useStore((s) => s.agents);
  const h = useLoad(() => api.get<Honcho>('/memory/honcho'), [], ['memory', 'connections']);
  const [workspace, setWorkspace] = useState<string | null>(null);
  const [baseUrl, setBaseUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [install, setInstall] = useState<{ ok: boolean; results: { agentId: string; ok: boolean; output: string }[] } | null>(null);
  const [who, setWho] = useState('');
  const conclusions = useLoad<{ items: { id: string; content: string; created_at?: string }[]; error: string | null }>(() => (who ? api.get(`/memory/honcho/conclusions/${who}`) : Promise.resolve({ items: [], error: null })), [who]);
  const act = useAction();
  const put = (body: Record<string, unknown>) => act.run(async () => { setError(null); await api.put('/memory/honcho', body); setWorkspace(null); setBaseUrl(null); h.reload(); }, (msg) => setError(msg));
  return (
    <Section title="Honcho" hint="Optional long-term memory service. With it on, Hermes also gives Honcho each conversation so it can build a fuller picture over time.">
      <Async state={h}>{(d) => (
        <>
          <div className="setting"><div><b>Use Honcho</b><p>{d.keyStored ? 'A Honcho key is stored.' : 'No Honcho key yet: add one under Connections, or point to your own Honcho server below.'} {d.plugin.installed ? `The Hermes plugin (${d.plugin.name} ${d.plugin.version}) is installed.` : 'The Hermes plugin is not installed yet.'}</p></div><Toggle label="Use Honcho" checked={d.enabled} disabled={act.busy} onChange={(v) => put({ enabled: v })} /></div>
          {!d.plugin.installed && (
            <Notice tone="warn" action={<ConfirmButton confirm="Download and install it" busy={act.busy} onConfirm={() => act.run(async () => { setInstall(await api.post('/memory/honcho/install-plugin', { confirm: true })); h.reload(); }, (msg) => setError(msg))}>Install plugin</ConfirmButton>}>
              Honcho reaches Hermes through its official plugin (plastic-labs/honcho), which is third-party code. Installing downloads it at one fixed version ({d.plugin.ref.slice(0, 10)}) into each agent's Hermes profile.
            </Notice>
          )}
          {install && <Notice tone={install.ok ? 'ok' : 'error'}>{install.ok ? 'The plugin is installed for every agent.' : `Some installs failed: ${install.results.filter((r) => !r.ok).map((r) => `${agents.find((a) => a.id === r.agentId)?.name}: ${r.output.slice(-160)}`).join(' | ')}`}</Notice>}
          <div className="grid2">
            <Field label="Workspace" hint="Keeps this installation's memory apart from anything else in your Honcho account."><input className="text-input" value={workspace ?? d.workspace} onChange={(e) => setWorkspace(e.target.value)} spellCheck={false} /></Field>
            <Field label="Honcho address" hint="Change only if you run your own Honcho server."><input className="text-input" value={baseUrl ?? d.baseUrl} onChange={(e) => setBaseUrl(e.target.value)} spellCheck={false} /></Field>
          </div>
          {(workspace !== null || baseUrl !== null) && <div className="form__row"><Button size="sm" variant="primary" busy={act.busy} onClick={() => put({ ...(workspace !== null ? { workspace } : {}), ...(baseUrl !== null ? { baseUrl } : {}) })}>Save</Button></div>}
          {error && <Notice tone="error">{error}</Notice>}
          {d.enabled && (
            <>
              <p className="muted">What Honcho has concluded about you is its own, derived from conversations. It is shown here as it is; you can delete an item, but not edit it. Honcho keeps its data on its servers under its own retention terms.</p>
              <div className="row"><Choices value={who} onChange={(e) => setWho(e.target.value)} aria-label="Agent"><option value="">Choose an agent to see its Honcho conclusions</option>{agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Choices></div>
              {who && <Async state={conclusions}>{(c) => c.error ? <Notice tone="warn">{c.error}</Notice> : c.items.length === 0 ? <p className="muted">Honcho has no conclusions for this agent yet.</p> : (
                <ul className="rows">{c.items.map((i) => <li key={i.id} className="rowitem"><div className="rowitem__main"><span>{i.content}</span></div><ConfirmButton variant="ghost" confirm="Delete from Honcho" onConfirm={() => act.run(async () => { await api.del(`/memory/honcho/conclusions/${i.id}`); conclusions.reload(); })}>Delete</ConfirmButton></li>)}</ul>
              )}</Async>}
            </>
          )}
        </>
      )}</Async>
    </Section>
  );
}

function FilesSection() {
  const agents = useStore((s) => s.agents);
  const [who, setWho] = useState('');
  const files = useLoad<{ user: string; memory: string; dir: string } | null>(() => (who ? api.get(`/memory/files/${who}`) : Promise.resolve(null)), [who], ['memory']);
  return (
    <Section title="What an agent is actually given" hint="The memory files Hermes loads for an agent, exactly as they are on disk. They are written from the facts above; if an agent adds a note of its own, it is taken into the list as a fact it worked out.">
      <div className="row"><Choices value={who} onChange={(e) => setWho(e.target.value)} aria-label="Agent"><option value="">Choose an agent</option>{agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Choices></div>
      {who && <Async state={files}>{(f) => f && (
        <>
          <p className="card__fine">{f.dir}</p>
          <div className="grid2"><div><span className="diff__label">About you (USER.md)</span><pre className="code code--tall">{f.user || '(empty)'}</pre></div><div><span className="diff__label">Its notes (MEMORY.md)</span><pre className="code code--tall">{f.memory || '(empty)'}</pre></div></div>
        </>
      )}</Async>}
    </Section>
  );
}
