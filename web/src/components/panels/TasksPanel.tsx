import { useState, type FormEvent } from 'react';
import { ListChecks, Play, Trash2 } from 'lucide-react';
import type { Agent, RunRecord, Task } from '@shared/types';
import { api } from '../../lib/api';
import { ago, tokens } from '../../lib/format';
import { useAction, useLoad } from '../../lib/hooks';
import { useStore } from '../../store';
import { taskState } from '../Cards';
import { Async, Badge, Button, ConfirmButton, Empty, Section } from '../ui';

const RUN_TONE: Record<string, 'neutral' | 'ok' | 'warn' | 'error' | 'agent'> = { queued: 'neutral', running: 'agent', waiting: 'warn', paused: 'neutral', completed: 'ok', failed: 'error', cancelled: 'neutral', interrupted: 'warn' };
const ORIGIN: Record<RunRecord['origin'], string> = { chat: 'Chat', voice: 'Voice call', routine: 'Routine', agent: 'Asked by an agent', card: 'Card', experiment: 'Experiment', feed: 'Feed', system: 'System' };

/** What this agent has on its plate, and the work sessions it is running or has finished. */
export function TasksPanel({ agent }: { agent: Agent }) {
  const tasks = useLoad(() => api.get<Task[]>(`/tasks?agentId=${agent.id}`), [agent.id], ['tasks']);
  const liveCount = useStore((s) => Object.values(s.live).filter((l) => l.agentId === agent.id && l.state).length);
  const runs = useLoad(() => api.get<RunRecord[]>(`/runs?agentId=${agent.id}&limit=20`), [agent.id, liveCount], ['usage']);
  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const act = useAction();

  const add = (start: boolean) => act.run(async () => {
    if (!title.trim()) return;
    await api.post('/tasks', { agentId: agent.id, title: title.trim(), note: note.trim(), start });
    setTitle(''); setNote(''); tasks.reload();
  });
  const patch = (id: string, state: Task['state']) => act.run(async () => { await api.patch(`/tasks/${id}`, { state }); tasks.reload(); });
  const remove = (id: string) => act.run(async () => { await api.del(`/tasks/${id}`); tasks.reload(); });

  return (
    <div className="panel">
      <div className="panel__head"><div className="panel__title">Tasks</div></div>
      <div className="panel__scroll">
        <form className="task-add" onSubmit={(e: FormEvent) => { e.preventDefault(); void add(false); }}>
          <input className="text-input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={`A task for ${agent.name}`} maxLength={200} aria-label="Task title" />
          {title.trim() && <input className="text-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Notes (optional)" maxLength={2000} aria-label="Notes" />}
          {title.trim() && (
            <div className="card__actions">
              <Button size="sm" variant="agent" busy={act.busy} icon={<Play size={13} />} onClick={() => add(true)}>Add and start now</Button>
              <Button size="sm" type="submit" busy={act.busy}>Add for later</Button>
            </div>
          )}
        </form>
        <Async state={tasks}>{(list) => {
          const open = list.filter((t) => !['done', 'cancelled', 'failed'].includes(t.state));
          const closed = list.filter((t) => ['done', 'cancelled', 'failed'].includes(t.state)).slice(0, 30);
          if (!list.length) return <Empty icon={<ListChecks size={28} />} title="No tasks yet">Add one above, or ask {agent.name} in chat. Tasks it takes on appear here and update as it works.</Empty>;
          const row = (t: Task) => {
            const st = taskState(t.state);
            const isOpen = !['done', 'cancelled', 'failed'].includes(t.state);
            return (
              <li key={t.id} className="task">
                <div className="task__top"><span className="task__title">{t.title}</span><Badge tone={st.tone}>{st.label}</Badge></div>
                {t.note && <div className="task__note">{t.note}</div>}
                {t.progress != null && isOpen && <div className="progress" role="progressbar" aria-valuenow={Math.round(t.progress * 100)} aria-valuemin={0} aria-valuemax={100} aria-label={`${t.title} progress`}><span style={{ width: `${Math.round(t.progress * 100)}%` }} /></div>}
                <div className="task__foot">
                  <span>Updated {ago(t.updatedAt)}</span>
                  {isOpen ? <button type="button" className="link-btn" disabled={act.busy} onClick={() => patch(t.id, 'done')}>Mark done</button> : <button type="button" className="link-btn" disabled={act.busy} onClick={() => patch(t.id, 'todo')}>Reopen</button>}
                  {isOpen && <button type="button" className="link-btn" disabled={act.busy} onClick={() => patch(t.id, 'cancelled')}>Cancel</button>}
                  <ConfirmButton variant="ghost" confirm="Delete" busy={act.busy} icon={<Trash2 size={12} />} onConfirm={() => remove(t.id)}>Delete</ConfirmButton>
                </div>
              </li>
            );
          };
          return (
            <>
              {open.length > 0 && <ul className="tasks">{open.map(row)}</ul>}
              {closed.length > 0 && <Section title="Finished"><ul className="tasks is-closed">{closed.map(row)}</ul></Section>}
            </>
          );
        }}</Async>

        <Section title="Work sessions" hint="Every piece of work this agent runs, however it was started, goes through the same Hermes runtime and is listed here.">
          <Async state={runs}>{(list) => list.length === 0 ? <p className="muted">Nothing has run yet.</p> : (
            <ul className="runs">
              {list.map((r) => (
                <li key={r.id} className="run">
                  <div className="run__top"><Badge tone={RUN_TONE[r.status] ?? 'neutral'}>{r.status}</Badge><span className="run__origin">{ORIGIN[r.origin]}{r.depth > 0 ? ` · depth ${r.depth}` : ''}</span><span className="run__time">{ago(r.startedAt ?? r.queuedAt)}</span></div>
                  <div className="run__text">{r.inputPreview}</div>
                  <div className="run__meta">
                    {r.model ? `${r.provider}/${r.model}` : 'model not recorded'} · {tokens(r.inputTokens)} in, {tokens(r.outputTokens)} out · {r.toolCalls} tool {r.toolCalls === 1 ? 'call' : 'calls'}
                    {r.error ? ` · ${r.error}` : ''}
                    {['queued', 'running', 'waiting'].includes(r.status) && <button type="button" className="link-btn" onClick={() => act.run(async () => { await api.post(`/runs/${r.id}/stop`, { tree: true }); runs.reload(); })}>Stop</button>}
                  </div>
                </li>
              ))}
            </ul>
          )}</Async>
        </Section>
      </div>
    </div>
  );
}
