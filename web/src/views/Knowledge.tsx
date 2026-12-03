import { Choices } from '../components/Choices';
import { useState, type FormEvent } from 'react';
import { BookOpen, Link2 } from 'lucide-react';
import type { Decision, EntityRef, Link, Project } from '@shared/types';
import { api } from '../lib/api';
import { ago, fullDate } from '../lib/format';
import { useAction, useLoad } from '../lib/hooks';
import { useStore } from '../store';
import { Async, Badge, Button, ConfirmButton, Empty, Notice, Page, Section } from '../components/ui';

interface Related { projects: Project[]; decisions: Decision[]; links: Link[]; entities: EntityRef[] }
const TYPE_LABEL: Record<EntityRef['type'], string> = { project: 'Project', decision: 'Decision', chat: 'Chat', document: 'Document', goal: 'Goal', task: 'Task', fact: 'Fact', agent: 'Agent', experiment: 'Experiment', entity: 'Neuron', vault: 'Vault' };
const key = (e: EntityRef) => `${e.type}:${e.id}`;

/**
 * Related knowledge: projects, decisions, and the explicit links between
 * chats, documents, goals and tasks. Every link says who made it and why;
 * links an agent proposed stay "suggested" until you confirm them.
 */
export function Knowledge({ onBack }: { onBack?: () => void }) {
  const agents = useStore((s) => s.agents);
  const data = useLoad(() => api.get<Related>('/related'), [], ['links', 'documents', 'goals', 'tasks']);
  const [focus, setFocus] = useState('');
  const [link, setLink] = useState({ from: '', to: '', relation: 'related to', reason: '' });
  const [project, setProject] = useState({ name: '', description: '', repoPath: '' });
  const [decision, setDecision] = useState({ title: '', detail: '', projectId: '' });
  const [error, setError] = useState<string | null>(null);
  const act = useAction();
  const call = (fn: () => Promise<unknown>) => act.run(async () => { setError(null); await fn(); data.reload(); }, (msg) => setError(msg));
  const parse = (k: string) => { const i = k.indexOf(':'); return { type: k.slice(0, i), id: k.slice(i + 1) }; };

  return (
    <Page title="Related" subtitle="How your projects, decisions, chats and documents connect" onBack={onBack}>
      <Async state={data}>{(d) => {
        const links = focus ? d.links.filter((l) => key(l.from) === focus || key(l.to) === focus) : d.links;
        const open = (e: EntityRef) => {
          const st = useStore.getState();
          if (e.type === 'chat') { const owner = Object.entries(st.chats).find(([, list]) => list.some((c) => c.id === e.id)); if (owner) void st.openChat(owner[0], e.id); }
          else if (e.type === 'document') { const a = st.selectedAgentId ?? st.agents[0]?.id; if (a) st.showDocument(a, e.id); }
          else if (e.type === 'goal') st.setView('goals');
          else if (e.type === 'experiment') { useStore.setState({ openExperimentId: e.id }); st.setView('experiments'); }
          else setFocus(key(e));
        };
        const ent = (e: EntityRef) => <button type="button" className="entity" onClick={() => open(e)} title={`${TYPE_LABEL[e.type]}: ${e.label}`}><span className="entity__type">{TYPE_LABEL[e.type]}</span>{e.label}</button>;
        return (
          <>
            {error && <Notice tone="error">{error}</Notice>}
            <Section title="Links" hint="Only links someone actually made are shown: nothing is inferred behind the scenes."
              action={<Choices value={focus} onChange={(e) => setFocus(e.target.value)} aria-label="Show links for"><option value="">Everything</option>{d.entities.map((e) => <option key={key(e)} value={key(e)}>{TYPE_LABEL[e.type]}: {e.label.slice(0, 50)}</option>)}</Choices>}>
              {links.length === 0 ? <Empty icon={<Link2 size={26} />} title={focus ? 'Nothing is linked to this yet' : 'No links yet'}>Link two things below, or ask an agent to note how things relate. Its suggestions appear here for you to confirm.</Empty> : (
                <ul className="rows">
                  {links.map((l) => (
                    <li key={l.id} className="rowitem rowitem--stack">
                      <div className="link-line">{ent(l.from)}<span className="link-line__rel">{l.relation}</span>{ent(l.to)}{l.status === 'suggested' && <Badge tone="warn">Suggested</Badge>}</div>
                      <div className="rowitem__actions">
                        <span className="muted">{l.reason || 'No reason given'} · {l.source.kind === 'owner' ? 'added by you' : l.source.kind === 'agent' ? `suggested by ${agents.find((a) => a.id === l.source.agentId)?.name ?? 'an agent'}` : 'added by Kano Bot'} · {ago(l.createdAt)}</span>
                        {l.status === 'suggested' && <Button size="sm" busy={act.busy} onClick={() => call(() => api.patch(`/links/${l.id}`, { status: 'confirmed' }))}>Confirm</Button>}
                        {l.source.chatId && l.source.agentId && <button type="button" className="link-btn" onClick={() => void useStore.getState().openChat(l.source.agentId!, l.source.chatId!)}>Where it came from</button>}
                        <ConfirmButton variant="ghost" confirm="Remove link" onConfirm={() => call(() => api.del(`/links/${l.id}`))}>Remove</ConfirmButton>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              <form className="inline-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void call(async () => { await api.post('/links', { from: parse(link.from), to: parse(link.to), relation: link.relation, reason: link.reason }); setLink({ from: '', to: '', relation: 'related to', reason: '' }); }); }}>
                <Choices value={link.from} onChange={(e) => setLink({ ...link, from: e.target.value })} aria-label="From" required><option value="">Link this…</option>{d.entities.map((e) => <option key={key(e)} value={key(e)}>{TYPE_LABEL[e.type]}: {e.label.slice(0, 50)}</option>)}</Choices>
                <input className="text-input text-input--narrow" value={link.relation} onChange={(e) => setLink({ ...link, relation: e.target.value })} maxLength={60} aria-label="Relation" />
                <Choices value={link.to} onChange={(e) => setLink({ ...link, to: e.target.value })} aria-label="To" required><option value="">…to this</option>{d.entities.filter((e) => key(e) !== link.from).map((e) => <option key={key(e)} value={key(e)}>{TYPE_LABEL[e.type]}: {e.label.slice(0, 50)}</option>)}</Choices>
                <input className="text-input" value={link.reason} onChange={(e) => setLink({ ...link, reason: e.target.value })} placeholder="Why (optional)" maxLength={400} aria-label="Reason" />
                <Button type="submit" busy={act.busy} disabled={!link.from || !link.to}>Link</Button>
              </form>
            </Section>

            <Section title="Projects" hint="A project groups related work. Give it a repository folder to run experiments in it.">
              {d.projects.length === 0 ? <p className="muted">No projects yet.</p> : (
                <ul className="rows">{d.projects.map((p) => (
                  <li key={p.id} className="rowitem"><div className="rowitem__main"><b>{p.name}</b><span>{p.description || 'No description'}{p.repoPath ? ` · ${p.repoPath}` : ' · no repository'}</span></div>
                    <Button size="sm" variant="ghost" onClick={() => setFocus(`project:${p.id}`)}>Links</Button>
                    <ConfirmButton variant="ghost" confirm="Delete project" onConfirm={() => call(() => api.del(`/projects/${p.id}`))}>Delete</ConfirmButton></li>
                ))}</ul>
              )}
              <form className="inline-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void call(async () => { await api.post('/projects', { name: project.name.trim(), description: project.description, repoPath: project.repoPath.trim() || undefined }); setProject({ name: '', description: '', repoPath: '' }); }); }}>
                <input className="text-input" value={project.name} onChange={(e) => setProject({ ...project, name: e.target.value })} placeholder="Project name" maxLength={80} required aria-label="Project name" />
                <input className="text-input" value={project.description} onChange={(e) => setProject({ ...project, description: e.target.value })} placeholder="What it is (optional)" maxLength={1000} aria-label="Description" />
                <input className="text-input" value={project.repoPath} onChange={(e) => setProject({ ...project, repoPath: e.target.value })} placeholder="Git folder on this Mac, e.g. ~/code/site (optional)" spellCheck={false} aria-label="Repository folder" />
                <Button type="submit" busy={act.busy} disabled={!project.name.trim()}>Add project</Button>
              </form>
            </Section>

            <Section title="Decisions" hint="Things you have settled, so agents and future you can find why.">
              {d.decisions.length === 0 ? <p className="muted">No decisions recorded yet.</p> : (
                <ul className="rows">{d.decisions.map((x) => (
                  <li key={x.id} className="rowitem"><div className="rowitem__main"><b>{x.title}</b><span>{x.detail || 'No detail'} · {fullDate(x.decidedAt)}{x.projectId ? ` · ${d.projects.find((p) => p.id === x.projectId)?.name ?? ''}` : ''}</span></div>
                    <Button size="sm" variant="ghost" onClick={() => setFocus(`decision:${x.id}`)}>Links</Button>
                    <ConfirmButton variant="ghost" confirm="Delete decision" onConfirm={() => call(() => api.del(`/decisions/${x.id}`))}>Delete</ConfirmButton></li>
                ))}</ul>
              )}
              <form className="inline-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void call(async () => { await api.post('/decisions', { title: decision.title.trim(), detail: decision.detail, projectId: decision.projectId || null }); setDecision({ title: '', detail: '', projectId: '' }); }); }}>
                <input className="text-input" value={decision.title} onChange={(e) => setDecision({ ...decision, title: e.target.value })} placeholder="What was decided" maxLength={200} required aria-label="Decision" />
                <input className="text-input" value={decision.detail} onChange={(e) => setDecision({ ...decision, detail: e.target.value })} placeholder="Why (optional)" maxLength={4000} aria-label="Why" />
                <Choices value={decision.projectId} onChange={(e) => setDecision({ ...decision, projectId: e.target.value })} aria-label="Project"><option value="">No project</option>{d.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Choices>
                <Button type="submit" busy={act.busy} disabled={!decision.title.trim()}>Record</Button>
              </form>
            </Section>
            {d.entities.length === 0 && <Empty icon={<BookOpen size={26} />} title="Nothing to relate yet">As you create documents, goals and projects, they can be linked here.</Empty>}
          </>
        );
      }}</Async>
    </Page>
  );
}
