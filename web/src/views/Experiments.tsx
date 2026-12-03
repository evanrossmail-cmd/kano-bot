import { Choices } from '../components/Choices';
import { useEffect, useState, type FormEvent } from 'react';
import { FlaskConical, GitBranch, Plus } from 'lucide-react';
import type { Experiment, ExperimentVariant, Project } from '@shared/types';
import { api } from '../lib/api';
import { ago, dateTime, tokens } from '../lib/format';
import { useAction, useLoad } from '../lib/hooks';
import { AgentAvatar } from '../avatar/AgentAvatar';
import { AgentGuide, Discuss, RoomIntro } from '../components/Rooms';
import { useStore } from '../store';
import { Async, Badge, Button, ConfirmButton, Empty, Field, Notice, Page, Section, Modal, Segmented } from '../components/ui';

const STATUS: Record<Experiment['status'], { label: string; tone: 'neutral' | 'ok' | 'warn' | 'error' | 'agent' }> = {
  draft: { label: 'Not started', tone: 'neutral' }, running: { label: 'Running', tone: 'agent' }, ready: { label: 'Ready to compare', tone: 'warn' },
  merged: { label: 'Merged', tone: 'ok' }, cancelled: { label: 'Cancelled', tone: 'neutral' }, failed: { label: 'Failed', tone: 'error' },
};
const V_STATUS: Record<ExperimentVariant['status'], string> = { pending: 'Waiting', running: 'Building', measuring: 'Measuring', done: 'Finished', failed: 'Failed', cancelled: 'Cancelled' };

/**
 * Try two or more approaches to a change side by side. Each is built by an
 * agent in its own git branch and worktree, then checked with your command.
 * Only what was actually measured is shown, and nothing is merged until you choose.
 */
export function Experiments({ onBack }: { onBack?: () => void }) {
  const list = useLoad(() => api.get<Experiment[]>('/experiments'), [], ['experiments']);
  const focus = useStore((s) => s.roomFocus);
  const openId = useStore((s) => s.openExperimentId ?? (s.roomFocus?.section === 'experiments' ? s.roomFocus.id : null));
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    if (focus?.section === 'experiments') {
      useStore.setState({ openExperimentId: focus.id, roomFocus: undefined });
    }
  }, [focus]);
  const open = (id: string | null) => useStore.setState({ openExperimentId: id, roomFocus: undefined });
  const current = list.data?.find((e) => e.id === openId);
  if (current) return <ExperimentDetail key={current.id} exp={current} onBack={() => open(null)} onChange={list.reload} />;
  return (
    <Page title="Experiments" subtitle="Compare approaches on real evidence before choosing one" onBack={onBack} actions={<Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={() => setCreating((c) => !c)}>{creating ? 'Close' : 'New experiment'}</Button>}>
      <div className="room room-experiments"><RoomIntro eyebrow="The workshop" title="A question. A few possibilities.">Explore the trade-offs before changing anything.</RoomIntro>
      {creating && <NewExperiment onDone={(e) => { setCreating(false); list.reload(); open(e.id); }} />}
      <Async state={list}>{(exps) => exps.length === 0 ? (
        <Empty icon={<FlaskConical size={28} />} title="No experiments yet">Describe a change to a project and two or more ways of doing it. An agent builds each in its own branch, your check command is run against each, and you pick the winner.</Empty>
      ) : (
        <ul className="experiment-shelf">{exps.map((e) => (
          <li key={e.id}><button type="button" className="experiment-folder" onClick={() => open(e.id)}>
            <span className="room-kicker">{e.variants.length} alternatives</span><h3>{e.title}</h3><p>{e.goal || "Compare the changes and their evidence."}</p><div className="experiment-folder__slots">{e.variants.map(v=><span key={v.id}>{v.label} · {V_STATUS[v.status]}</span>)}</div><span className="room-meta">Updated {ago(e.updatedAt)}</span>
            <Badge tone={STATUS[e.status].tone}>{STATUS[e.status].label}</Badge>
          </button></li>
        ))}</ul>
      )}</Async></div>
    </Page>
  );
}

function NewExperiment({ onDone }: { onDone: (e: Experiment) => void }) {
  const agents = useStore((s) => s.agents);
  const related = useLoad(() => api.get<{ projects: Project[] }>('/related'), [], ['links']);
  const projects = (related.data?.projects ?? []).filter((p) => p.repoPath);
  const [f, setF] = useState({ projectId: '', agentId: '', title: '', goal: '', checkCommand: '' });
  const [approaches, setApproaches] = useState([{ label: 'A', approach: '' }, { label: 'B', approach: '' }]);
  const [error, setError] = useState<string | null>(null);
  const act = useAction();
  useEffect(() => { if (!f.projectId && projects[0]) setF((x) => ({ ...x, projectId: projects[0].id })); }, [projects, f.projectId]);
  const submit = (e: FormEvent) => { e.preventDefault(); void act.run(async () => { setError(null); onDone(await api.post<Experiment>('/experiments', { ...f, approaches })); }, (msg) => setError(msg)); };
  return (
    <form className="form form--card" onSubmit={submit}>
      {related.data && projects.length === 0 && <Notice tone="warn" action={<Button size="sm" onClick={() => useStore.getState().setView('settings', 'related')}>Add a project</Button>}>Experiments run in a git repository. Add a project with a repository folder first.</Notice>}
      <div className="grid2">
        <Field label="Project"><Choices value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })} required>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Choices></Field>
        <Field label="Agent that builds the approaches" hint="It needs local execution on this Mac to edit the repository."><Choices value={f.agentId} onChange={(e) => setF({ ...f, agentId: e.target.value })}><option value="">Main agent</option>{agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Choices></Field>
      </div>
      <Field label="Title"><input className="text-input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} required maxLength={120} /></Field>
      <Field label="What should be achieved"><textarea className="text-input text-area" rows={2} value={f.goal} onChange={(e) => setF({ ...f, goal: e.target.value })} maxLength={1000} /></Field>
      {approaches.map((a, i) => (
        <Field key={i} label={`Approach ${a.label}`}><textarea className="text-input text-area" rows={2} value={a.approach} onChange={(e) => setApproaches(approaches.map((x, j) => (j === i ? { ...x, approach: e.target.value } : x)))} maxLength={2000} required={i < 2} /></Field>
      ))}
      {approaches.length < 4 && <button type="button" className="link-btn" onClick={() => setApproaches([...approaches, { label: String.fromCharCode(65 + approaches.length), approach: '' }])}>Add another approach</button>}
      <Field label="Check command" hint="Run in each approach's folder when it is built, for example npm test. Its exit code and output are the evidence. Leave empty to compare the changes only."><input className="text-input" value={f.checkCommand} onChange={(e) => setF({ ...f, checkCommand: e.target.value })} spellCheck={false} maxLength={400} /></Field>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="form__row"><Button variant="primary" type="submit" busy={act.busy} disabled={!f.projectId}>Create (does not start yet)</Button></div>
    </form>
  );
}

function ExperimentDetail({ exp, onBack, onChange }: { exp: Experiment; onBack: () => void; onChange: () => void }) {
  const agents = useStore((s) => s.agents);
  const [selected, setSelected] = useState(exp.variants[0]?.id ?? '');
  const [review, setReview] = useState<ExperimentVariant | null>(null);
  const [limits, setLimits] = useState(exp.limits);
  const [check, setCheck] = useState(exp.checkCommand ?? '');
  const [diff, setDiff] = useState<{ id: string; text: string; truncated: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const act = useAction();
  const call = (fn: () => Promise<unknown>) => act.run(async () => { setError(null); await fn(); onChange(); }, (msg) => setError(msg));
  const showDiff = (v: ExperimentVariant) => act.run(async () => { if (diff?.id === v.id) return setDiff(null); const d = await api.get<{ diff: string; truncated: boolean }>(`/experiments/${exp.id}/variants/${v.id}/diff`); setDiff({ id: v.id, text: d.diff || 'No changes.', truncated: d.truncated }); }, (msg) => setError(msg));
  const st = STATUS[exp.status];
  return (
    <Page title={exp.title} subtitle={<><Badge tone={st.tone}>{st.label}</Badge> built by {agents.find((a) => a.id === exp.agentId)?.name ?? 'a removed agent'} · started from {exp.baseBranch ?? 'the current branch'}{exp.baseCommit ? ` at ${exp.baseCommit.slice(0, 8)}` : ''}</>} onBack={onBack}
      actions={<>
        {exp.status === 'draft' && <Button size="sm" variant="primary" busy={act.busy} onClick={() => call(() => api.post(`/experiments/${exp.id}/start`))}>Start</Button>}
        {exp.status === 'running' && <Button size="sm" busy={act.busy} onClick={() => call(() => api.post(`/experiments/${exp.id}/cancel`))}>Cancel</Button>}
        {exp.status !== 'running' && <ConfirmButton variant="ghost" confirm="Delete experiment and its branches" busy={act.busy} onConfirm={() => act.run(async () => { await api.del(`/experiments/${exp.id}`); onChange(); onBack(); })}>Delete</ConfirmButton>}
      </>}>
<div className="room room-workshop"><RoomIntro eyebrow="Question under test" title={exp.goal || exp.title}>Compare the evidence below. Unmeasured qualities remain open questions.</RoomIntro>
      <AgentGuide agent={agents.find(a=>a.id===exp.agentId)} eyebrow="Workshop companion" action={<Discuss kind="experiments" id={exp.id} agentId={exp.agentId}>Discuss the trade-offs</Discuss>}>{exp.status === "running" ? "Alternatives are being built in isolated branches. Results appear as each becomes ready." : exp.status === "ready" ? "The results are ready to inspect. Review an option before approving any change." : "Choose what to test and how you will judge the result."}</AgentGuide>
      {error && <Notice tone="error">{error}</Notice>}
      <details className="workshop-config"><summary>Criteria, configuration & resource limits</summary><dl className="kv">
        <dt>Check command</dt><dd>{exp.checkCommand ? <code>{exp.checkCommand}</code> : 'None: approaches are compared by their changes only'}</dd>
        <dt>Limits</dt><dd>{exp.limits.maxMinutes} minutes and {tokens(exp.limits.maxTokens)} tokens per approach</dd>
        {exp.mergedAt && <><dt>Merged</dt><dd>{dateTime(exp.mergedAt)}{exp.mergeNote ? ` · ${exp.mergeNote}` : ''}</dd></>}
      </dl>{exp.status === "draft" && <form className="form" onSubmit={e=>{e.preventDefault();void call(()=>api.patch(`/experiments/${exp.id}`,{limits,checkCommand:check}));}}><Field label="Check command"><input className="text-input" value={check} onChange={e=>setCheck(e.target.value)} maxLength={400}/></Field><div className="grid2"><Field label="Minutes per alternative"><input type="number" min={1} max={120} className="text-input" value={limits.maxMinutes} onChange={e=>setLimits({...limits,maxMinutes:Number(e.target.value)})}/></Field><Field label="Tokens per alternative"><input type="number" min={1000} max={5000000} className="text-input" value={limits.maxTokens} onChange={e=>setLimits({...limits,maxTokens:Number(e.target.value)})}/></Field></div><Button type="submit" busy={act.busy}>Save criteria & limits</Button></form>}</details>
      {exp.status === 'ready' && <Notice tone="warn">The experiment has settled. Nothing has been merged: choose one below, or leave it. The figures are only what was measured here; they say nothing about how it will feel to use.</Notice>}
<div className="comparison-switch"><Segmented label="Alternative" value={selected} onChange={setSelected} options={exp.variants.map(v=>({value:v.id,label:`Alternative ${v.label}`}))}/></div>
      <div className="variants comparison-workspace">
        {exp.variants.map((v) => (
          <section key={v.id} className={`variant${exp.chosenVariantId === v.id ? ' is-chosen' : ''}${selected === v.id ? ' is-mobile-selected' : ''}`}>
            <header className="variant__head"><h3>Alternative {v.label}</h3><Badge tone={v.status === 'done' ? 'ok' : v.status === 'failed' ? 'error' : v.status === 'running' || v.status === 'measuring' ? 'agent' : 'neutral'}>{V_STATUS[v.status]}</Badge>{exp.chosenVariantId === v.id && <Badge tone="ok">Chosen</Badge>}</header>
            <div className="variant-owner">{agents.find(a=>a.id===exp.agentId) && <AgentAvatar agent={agents.find(a=>a.id===exp.agentId)!} size={30}/>}<span>{agents.find(a=>a.id===exp.agentId)?.name} · {V_STATUS[v.status]}</span></div><p className="variant__text">{v.approach}</p>
            {v.branch && <p className="variant__branch"><GitBranch size={12} /> <code>{v.branch}</code></p>}
            {v.error && <Notice tone="error">{v.error}</Notice>}
            <Section title="Evidence" hint="Measured in this run. Anything not listed was not measured.">
              {v.status === 'pending' || v.status === 'running' ? <p className="muted">Nothing measured yet.</p> : (
                <table className="table">
                  <tbody>
                    <tr><th>Check command</th><td>{v.checkExitCode == null ? 'Not run' : v.checkExitCode === 0 ? 'Passed (exit 0)' : `Failed (exit ${v.checkExitCode})`}</td></tr>
                    <tr><th>Changes</th><td>{v.diffStat ? `${v.diffStat.files} ${v.diffStat.files === 1 ? 'file' : 'files'}, +${v.diffStat.insertions} −${v.diffStat.deletions} lines` : 'Not measured'}</td></tr>
                    <tr><th>Tokens used to build it</th><td>{v.tokens ? tokens(v.tokens) : 'Not recorded'}</td></tr>
                    <tr><th>Time taken</th><td>{v.startedAt && v.endedAt ? `${Math.round((v.endedAt - v.startedAt) / 1000)} s` : 'Not recorded'}</td></tr>
                    {v.measurements.map((m, i) => <tr key={i}><th>{m.name}</th><td>{m.value} {m.unit} <span className="muted">({m.how})</span></td></tr>)}
                  </tbody>
                </table>
              )}
              {v.checkOutputTail && <details className="details"><summary>End of the check output</summary><pre className="code code--tall">{v.checkOutputTail}</pre></details>}
            </Section>
            <div className="card__actions">
              {v.branch && v.status !== 'pending' && <Button size="sm" busy={act.busy} onClick={() => showDiff(v)}>{diff?.id === v.id ? 'Hide changes' : 'Show changes'}</Button>}
              {v.chatId && <Button size="sm" variant="ghost" onClick={() => void useStore.getState().openChat(exp.agentId, v.chatId!)}>Open the agent's work</Button>}
              {exp.status === 'ready' && v.status === 'done' && <Button variant="agent" size="sm" onClick={() => { setReview(v); if(diff?.id!==v.id) void showDiff(v); }}>Review this option</Button>}
            </div>
            {diff?.id === v.id && <><pre className="code code--diff">{diff.text}</pre>{diff.truncated && <p className="card__fine">The changes are longer than shown here.</p>}</>}
          </section>
        ))}
      </div>
      <p className="room-fine">Check results and code changes are evidence for this run only. Usability and other untested criteria have not been measured.</p>
      {review && <Modal title={`Review alternative ${review.label}`} onClose={()=>setReview(null)} wide footer={<ConfirmButton variant="agent" confirm={`Merge approach ${review.label} into ${exp.baseBranch ?? 'the base branch'}`} busy={act.busy} onConfirm={()=>call(async()=>{await api.post(`/experiments/${exp.id}/merge`,{variantId:review.id});setReview(null);})}>Approve this option</ConfirmButton>}>
        <p>{review.approach}</p><p>Adopting this option merges its branch into <b>{exp.baseBranch ?? 'the base branch'}</b>. Your other alternatives remain separate. The existing owner approval and merge checks still apply.</p>
        <dl className="kv"><dt>Changes</dt><dd>{review.diffStat?`${review.diffStat.files} files, +${review.diffStat.insertions} / −${review.diffStat.deletions} lines`:'Not measured'}</dd><dt>Check result</dt><dd>{review.checkExitCode==null?'Not run':review.checkExitCode===0?'Passed':`Failed (exit ${review.checkExitCode})`}</dd></dl>
        {review.checkExitCode!==0 && <Notice tone="warn">This option does not have a recorded passing check. Inspect the evidence before deciding.</Notice>}
        <h4>Change preview</h4>{diff?.id===review.id?<pre className="code code--diff">{diff.text}</pre>:<p>Loading the actual diff…</p>}{diff?.truncated&&<p className="muted">Preview truncated. Inspect the branch for the full diff.</p>}
      </Modal>}</div>
    </Page>
  );
}
