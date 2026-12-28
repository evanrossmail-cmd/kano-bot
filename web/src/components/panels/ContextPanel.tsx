// What this agent is given, beside the chat: its instructions (SOUL.md), the facts rendered into its
// memory files, and the skills it can load. Everything here is editable in place, and "Draft for me"
// asks the agent to propose new instructions, which only the owner can apply.
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { NotebookPen } from 'lucide-react';
import type { Agent, AgentContextSnapshot, Fact } from '@shared/types';
import { api, errorText } from '../../lib/api';
import { ago } from '../../lib/format';
import { useAction, useLoad } from '../../lib/hooks';
import { useStore } from '../../store';
import { Badge, Button, ConfirmButton, Notice, Segmented, Spinner, Toggle } from '../ui';

const fmt = (n: number) => n.toLocaleString('en-GB');

export function ContextPanel({ agent }: { agent: Agent }) {
  const ctx = useLoad(() => api.get<AgentContextSnapshot>(`/agents/${agent.id}/context`), [agent.id], ['context', 'memory', 'skills', 'mcp_hub']);
  const snap = ctx.data;
  return (
    <div className="panel">
      <div className="panel__head"><div className="panel__title">Instructions &amp; memory</div></div>
      <div className="panel__scroll context-panel">
        {!snap ? (ctx.error ? <Notice tone="error">{ctx.error}</Notice> : <div className="ov-empty"><Spinner size={13} /> Reading what {agent.name} is given…</div>) : (
          <>
            <Instructions agent={agent} snap={snap} onSaved={(s) => ctx.setData(s)} />
            <Memory agent={agent} snap={snap} reload={ctx.reload} />
            <Skills agent={agent} snap={snap} reload={ctx.reload} />
          </>
        )}
      </div>
    </div>
  );
}

function Instructions({ agent, snap, onSaved }: { agent: Agent; snap: AgentContextSnapshot; onSaved: (s: AgentContextSnapshot) => void }) {
  const [text, setText] = useState(snap.instructions.text);
  // The version of the file the editor last loaded or saved: edits are measured against it, not the newest file.
  const [synced, setSynced] = useState(snap.instructions.text);
  const [base, setBase] = useState(snap.instructions.hash);
  const [fromDraft, setFromDraft] = useState<{ chatId: string; seq: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drafting, setDrafting] = useState(false);
  const act = useAction();
  const dirty = text !== synced || !!fromDraft;
  const follow = (s: AgentContextSnapshot) => { setText(s.instructions.text); setSynced(s.instructions.text); setBase(s.instructions.hash); };
  // Someone else changed the file (a draft applied from its card, another device): follow it unless there are unsaved edits.
  useEffect(() => { if (!dirty) follow(snap); }, [snap.instructions.hash]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = () => act.run(async () => {
    setError(null);
    const next = await api.put<AgentContextSnapshot>(`/agents/${agent.id}/context/instructions`, fromDraft ? { text, draft: fromDraft } : { text, baseHash: base });
    setFromDraft(null); follow(next); onSaved(next);
  }, (m) => setError(m));
  const reload = () => { follow(snap); setFromDraft(null); setError(null); };
  const draft = snap.draft;
  const draftAct = (action: 'apply' | 'discard') => act.run(async () => { setError(null); await api.post(`/chats/${draft!.chatId}/rows/${draft!.seq}/instructions`, { action }); });
  const over = text.length > snap.instructions.limit;

  return (
    <section className="ctx-section" aria-labelledby="ctx-instructions">
      <div className="ov-label-row">
        <h3 className="ov-label" id="ctx-instructions">Instructions</h3>
        <button type="button" className="ov-action" onClick={() => setDrafting((v) => !v)} aria-expanded={drafting}><NotebookPen size={13} /> Draft for me</button>
      </div>
      <p className="ctx-hint">{agent.name}'s personality and how it works (SOUL.md). Sent with every conversation.</p>
      {snap.drafting && <Notice tone="info" action={<Button size="sm" variant="ghost" onClick={() => void useStore.getState().openChat(agent.id, snap.drafting!.chatId)}>Watch</Button>}>{agent.name} is drafting new instructions. The proposal appears here when it is ready.</Notice>}
      {drafting && !snap.drafting && <DraftForm agent={agent} onStarted={() => setDrafting(false)} />}
      {draft && (
        <div className="ctx-draft">
          <div className="ctx-draft__head"><Badge tone="warn">Proposed by {agent.name}</Badge><span className="ctx-draft__sum">{draft.body.summary}</span></div>
          <div className="card__actions">
            <Button size="sm" variant="agent" busy={act.busy} onClick={() => void draftAct('apply')}>Apply as written</Button>
            <Button size="sm" disabled={act.busy} onClick={() => { setText(draft.body.text); setFromDraft({ chatId: draft.chatId, seq: draft.seq }); }}>Edit first</Button>
            <Button size="sm" variant="ghost" disabled={act.busy} onClick={() => void draftAct('discard')}>Discard</Button>
          </div>
          {draft.body.baseHash !== snap.instructions.hash && <p className="card__fine">Drafted from an older version of the instructions.</p>}
        </div>
      )}
      {fromDraft && <Notice tone="info">Editing {agent.name}'s proposal. Saving applies it; reload to go back to the current instructions.</Notice>}
      <textarea className="text-input ctx-instructions" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} aria-label={`${agent.name}'s instructions`} rows={14} />
      <div className="ctx-foot">
        <span className={over ? 'is-over' : ''}>{fmt(text.length)} / {fmt(snap.instructions.limit)} characters</span>
        <span className="ctx-foot__actions">
          {dirty && <Button size="sm" variant="ghost" disabled={act.busy} onClick={reload}>Revert</Button>}
          <Button size="sm" variant="agent" busy={act.busy} disabled={!dirty || over || !text.trim()} onClick={() => void save()}>Save</Button>
        </span>
      </div>
      {error && <Notice tone="error" action={<Button size="sm" variant="ghost" onClick={reload}>Reload</Button>}>{error}</Notice>}
    </section>
  );
}

function DraftForm({ agent, onStarted }: { agent: Agent; onStarted: () => void }) {
  const [source, setSource] = useState<'chats' | 'folder'>('chats');
  const [folder, setFolder] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const act = useAction();
  const start = (e: FormEvent) => { e.preventDefault(); void act.run(async () => {
    setError(null);
    await api.post(`/agents/${agent.id}/context/draft`, { source, folder: folder.trim(), note: note.trim() });
    onStarted();
  }, (m) => setError(m)); };
  return (
    <form className="ctx-draftform" onSubmit={start}>
      <Segmented label="Draft from" value={source} onChange={setSource} options={[{ value: 'chats', label: 'Recent chats' }, { value: 'folder', label: 'A folder' }]} />
      {source === 'folder' && <input className="text-input" value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="~/Projects/my-app" aria-label="Folder on the Kanto Mac" maxLength={1000} />}
      <input className="text-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Anything to change or keep (optional)" aria-label="Note for the draft" maxLength={1000} />
      <p className="card__fine">{source === 'folder' ? `${agent.name} reads the folder's listing and a few key files (README, AGENTS.md, package files) on the Mac running Kanto.` : `${agent.name} reads your recent messages to it.`} It proposes new instructions; nothing changes until you apply them.</p>
      <div className="card__actions"><Button size="sm" variant="agent" type="submit" busy={act.busy} disabled={source === 'folder' && !folder.trim()}>Start draft</Button></div>
      {error && <Notice tone="error">{error}</Notice>}
    </form>
  );
}

function FactRow({ fact, busy, onSave, onForget }: { fact: Fact; busy: boolean; onSave: (text: string) => void; onForget: () => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(fact.text);
  if (editing) {
    return (
      <form className="ctx-fact is-editing" onSubmit={(e) => { e.preventDefault(); if (text.trim() && text.trim() !== fact.text) onSave(text.trim()); setEditing(false); }}>
        <input className="text-input" value={text} onChange={(e) => setText(e.target.value)} maxLength={600} autoFocus aria-label="Fact" />
        <Button size="sm" variant="agent" type="submit" disabled={!text.trim()}>Save</Button>
        <Button size="sm" variant="ghost" onClick={() => { setText(fact.text); setEditing(false); }}>Cancel</Button>
      </form>
    );
  }
  return (
    <div className="ctx-fact">
      <span className="ctx-fact__text">{fact.text}<span className="ctx-fact__meta">{fact.basis === 'stated' ? 'You said' : 'Inferred'} · {ago(fact.updatedAt)}</span></span>
      <span className="ctx-fact__actions">
        <button type="button" className="link-btn" disabled={busy} onClick={() => setEditing(true)}>Edit</button>
        <ConfirmButton size="sm" variant="ghost" confirm="Forget" busy={busy} onConfirm={onForget}>Forget</ConfirmButton>
      </span>
    </div>
  );
}

function Memory({ agent, snap, reload }: { agent: Agent; snap: AgentContextSnapshot; reload: () => void }) {
  const [text, setText] = useState('');
  const [scope, setScope] = useState<'shared' | 'agent'>('shared');
  const [error, setError] = useState<string | null>(null);
  const [showFiles, setShowFiles] = useState(false);
  const act = useAction();
  const shared = snap.facts.filter((f) => f.scope === 'shared');
  const own = snap.facts.filter((f) => f.scope !== 'shared');
  const run = (fn: () => Promise<unknown>) => act.run(async () => { setError(null); await fn(); reload(); }, (m) => setError(m));
  const add = (e: FormEvent) => { e.preventDefault(); if (!text.trim()) return; void run(async () => { await api.post('/memory', { text: text.trim(), scope, agentId: agent.id }); setText(''); }); };
  const list = (facts: Fact[], empty: string) => facts.length ? facts.map((f) => (
    <FactRow key={f.id} fact={f} busy={act.busy} onSave={(t) => void run(() => api.patch(`/memory/${f.id}`, { text: t }))} onForget={() => void run(() => api.del(`/memory/${f.id}`))} />
  )) : <div className="ov-empty">{empty}</div>;

  return (
    <section className="ctx-section" aria-labelledby="ctx-memory">
      <div className="ov-label-row"><h3 className="ov-label" id="ctx-memory">Memory</h3><button type="button" className="ov-action" aria-expanded={showFiles} onClick={() => setShowFiles((v) => !v)}>{showFiles ? 'Hide files' : 'Show files'}</button></div>
      <p className="ctx-hint">Facts {agent.name} has in every session. Editing one updates its memory files straight away.</p>
      <form className="ctx-add" onSubmit={add}>
        <input className="text-input" value={text} onChange={(e) => setText(e.target.value)} placeholder="Something to remember" maxLength={600} aria-label="New fact" />
        <Segmented label="Who can see it" value={scope} onChange={setScope} options={[{ value: 'shared', label: 'Every agent' }, { value: 'agent', label: `Only ${agent.name}` }]} />
        <Button size="sm" variant="agent" type="submit" busy={act.busy} disabled={!text.trim()}>Add</Button>
      </form>
      <h4 className="ctx-sub">About you · shared with every agent <span>{fmt(snap.files.user.length)} / {fmt(snap.files.userLimit)} characters in USER.md</span></h4>
      <div className="ov-card">{list(shared, 'Nothing shared yet.')}</div>
      <h4 className="ctx-sub">Only {agent.name} <span>{fmt(snap.files.memory.length)} / {fmt(snap.files.memoryLimit)} characters in MEMORY.md</span></h4>
      <div className="ov-card">{list(own, `${agent.name} has no private notes yet.`)}</div>
      {showFiles && (
        <div className="ctx-files">
          <h4 className="ctx-sub">USER.md, as {agent.name} reads it</h4><pre className="code">{snap.files.user || '(empty)'}</pre>
          <h4 className="ctx-sub">MEMORY.md</h4><pre className="code">{snap.files.memory || '(empty)'}</pre>
        </div>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </section>
  );
}

function Skills({ agent, snap, reload }: { agent: Agent; snap: AgentContextSnapshot; reload: () => void }) {
  const [q, setQ] = useState('');
  const [error, setError] = useState<string | null>(null);
  const act = useAction();
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return t ? snap.skills.filter((s) => s.name.toLowerCase().includes(t) || s.description.toLowerCase().includes(t)) : snap.skills;
  }, [q, snap.skills]);
  const toggle = (name: string, enabled: boolean) => act.run(async () => { setError(null); await api.post(`/agents/${agent.id}/skills/toggle`, { name, enabled }); reload(); }, (m) => setError(m));
  const on = snap.skills.filter((s) => s.enabled).length;
  return (
    <section className="ctx-section" aria-labelledby="ctx-skills">
      <div className="ov-label-row"><h3 className="ov-label" id="ctx-skills">Skills</h3><span className="ctx-count">{on} of {snap.skills.length} on</span></div>
      <p className="ctx-hint">{agent.name} sees each skill's name and loads the full instructions only when a request needs it.</p>
      {snap.skillsError && <Notice tone="warn">Skills could not be read: {snap.skillsError}</Notice>}
      {snap.skills.length > 12 && <input className="text-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${snap.skills.length} skills`} aria-label="Search skills" />}
      <div className="ov-card ctx-skills">
        {shown.length ? shown.map((s) => (
          <div key={s.path} className="ov-row" title={s.description}>
            <span className="ov-row__text"><span className="ov-row__title">{s.name}</span><span className="ov-row__sub">{s.description || s.category}</span></span>
            <Toggle checked={s.enabled} onChange={(v) => void toggle(s.name, v)} label={`${s.name} ${s.enabled ? 'on' : 'off'}`} disabled={act.busy} />
          </div>
        )) : <div className="ov-empty">{snap.skills.length ? 'No skills match.' : 'No skills installed for this agent.'}</div>}
      </div>
      {snap.mcpSkills.length > 0 && (
        <>
          <h4 className="ctx-sub">From connected MCP servers</h4>
          <div className="ov-card">
            {snap.mcpSkills.map((m) => (
              <div key={m.serverId} className="ov-row">
                <span className="ov-row__text">
                  <span className="ov-row__title">{m.server}</span>
                  <span className="ov-row__sub">{[...m.skills.map((s) => s.name), ...m.prompts.map((p) => `${p.name} (prompt)`)].join(', ')}</span>
                </span>
                <Badge tone={m.enabled ? 'ok' : 'neutral'}>{m.enabled ? 'Allowed' : 'Not allowed'}</Badge>
              </div>
            ))}
            <button type="button" className="ov-more" onClick={() => useStore.getState().setView('settings', 'mcp')}>Choose in MCP Hub</button>
          </div>
        </>
      )}
      {error && <Notice tone="error">{errorText(error)}</Notice>}
    </section>
  );
}
