import { useState, type FormEvent } from 'react';
import { Check, Layers, Play, Plus, Trash2, X } from 'lucide-react';
import type { Playbook, PlaybookRun, PlaybookStep, PlaybookStepKind } from '@shared/types';
import { api } from '../lib/api';
import { ago } from '../lib/format';
import { useAction, useLoad } from '../lib/hooks';
import { useStore } from '../store';
import { Choices } from '../components/Choices';
import { Async, Badge, Button, ConfirmButton, Field, Notice, Toggle } from '../components/ui';

interface PlaybookTemplate {
  id: string;
  name: string;
  description: string;
  steps: PlaybookStep[];
}

interface PlaybooksResp {
  playbooks: Playbook[];
  runs: PlaybookRun[];
  templates: PlaybookTemplate[];
}

const STEP_KINDS: { value: PlaybookStepKind; label: string }[] = [
  { value: 'agent', label: 'Agent step' },
  { value: 'condition', label: 'Condition' },
  { value: 'approval', label: 'Approval gate' },
  { value: 'notify', label: 'Notify' },
  { value: 'save_vault', label: 'Save to Vault' },
];

const STATUS_TONE: Record<string, 'ok' | 'warn' | 'error' | 'neutral'> = {
  completed: 'ok',
  running: 'warn',
  awaiting_approval: 'warn',
  failed: 'error',
  cancelled: 'neutral',
  skipped: 'neutral',
  pending: 'neutral',
};

function newBlankStep(idx: number): PlaybookStep {
  return { id: `step_${idx + 1}`, title: `Step ${idx + 1}`, kind: 'agent', prompt: '{{input}}' };
}

export function PlaybooksPanel() {
  const agents = useStore((s) => s.agents);
  const data = useLoad(() => api.get<PlaybooksResp>('/playbooks'), [], ['playbooks']);
  const act = useAction();

  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [agentId, setAgentId] = useState(agents[0]?.id ?? '');
  const [steps, setSteps] = useState<PlaybookStep[]>([newBlankStep(0)]);
  const [runInputById, setRunInputById] = useState<Record<string, string>>({});
  const [runTargetId, setRunTargetId] = useState<string | null>(null);
  const [note, setNote] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  const applyTemplate = (tpl: PlaybookTemplate) => {
    setName(tpl.name);
    setDescription(tpl.description);
    setAgentId(agents[0]?.id ?? '');
    setSteps(tpl.steps.map((s) => ({ ...s })));
    setAdding(true);
    setNote(null);
  };

  const resetForm = () => {
    setName('');
    setDescription('');
    setSteps([newBlankStep(0)]);
    setAdding(false);
  };

  const updateStep = (idx: number, patch: Partial<PlaybookStep>) => {
    setSteps((prev) => prev.map((s, i) => (i === idx ? { ...s, ...patch } : s)));
  };

  const removeStep = (idx: number) => {
    setSteps((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== idx)));
  };

  const create = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      setNote(null);
      await api.post('/playbooks', {
        name: name.trim(),
        description: description.trim(),
        agentId: agentId || agents[0]?.id,
        steps,
      });
      resetForm();
      data.reload();
      setNote({ tone: 'ok', text: `Saved playbook "${name.trim()}".` });
    }, (msg) => setNote({ tone: 'error', text: msg }));
  };

  const runNow = (pb: Playbook) => {
    void act.run(async () => {
      setNote(null);
      const input = (runInputById[pb.id] ?? '').trim();
      await api.post(`/playbooks/${pb.id}/run`, { input });
      setRunTargetId(null);
      setRunInputById((prev) => ({ ...prev, [pb.id]: '' }));
      data.reload();
      setNote({ tone: 'ok', text: `Started playbook "${pb.name}".` });
    }, (msg) => setNote({ tone: 'error', text: msg }));
  };

  const approveRun = (runId: string) => {
    void act.run(async () => {
      await api.post(`/playbooks/runs/${runId}/approve`, {});
      data.reload();
    }, (msg) => setNote({ tone: 'error', text: msg }));
  };

  const cancelRun = (runId: string) => {
    void act.run(async () => {
      await api.post(`/playbooks/runs/${runId}/cancel`, {});
      data.reload();
    }, (msg) => setNote({ tone: 'error', text: msg }));
  };

  return (
    <Async state={data}>
      {({ playbooks, runs, templates }) => {
        const pendingApprovalRuns = runs.filter((r) => r.status === 'awaiting_approval');
        return (
          <div style={{ display: 'grid', gap: 16 }}>
            {note && <Notice tone={note.tone}>{note.text}</Notice>}

            {pendingApprovalRuns.length > 0 && (
              <div className="card is-attention">
                <div className="card__head">
                  <span className="card__title">Waiting for your approval ({pendingApprovalRuns.length})</span>
                </div>
                <ul className="compact-list">
                  {pendingApprovalRuns.map((r) => {
                    const step = r.stepResults[r.currentStepIndex];
                    return (
                      <li key={r.id} className="compact-row">
                        <div className="compact-row__head">
                          <div className="compact-row__main">
                            <div className="compact-row__title">
                              <b>{r.playbookName}</b>
                              <Badge tone="warn">{step?.title ?? 'Approval'}</Badge>
                            </div>
                            {step?.output && <p className="card__text" style={{ marginTop: 4 }}>{step.output}</p>}
                          </div>
                          <div className="compact-row__right">
                            <Button size="sm" variant="primary" busy={act.busy} onClick={() => approveRun(r.id)}>
                              <Check size={12} /> Approve & continue
                            </Button>
                            <Button size="sm" variant="ghost" busy={act.busy} onClick={() => cancelRun(r.id)}>
                              <X size={12} /> Cancel
                            </Button>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            <div className="clean-bar">
              <span className="card__fine">
                Reusable multi-step pipelines. Run from here, via <code>/playbook &lt;name&gt;</code>, or from any agent.
              </span>
              <Button size="sm" variant="primary" onClick={() => setAdding((v) => !v)}>
                <Plus size={13} /> {adding ? 'Cancel' : 'New playbook'}
              </Button>
            </div>

            {adding && (
              <form className="clean-composer" onSubmit={create}>
                <div className="grid2">
                  <Field label="Playbook name">
                    <input className="text-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Morning Brief" required />
                  </Field>
                  <Field label="Default agent">
                    <Choices
                      aria-label="Default agent"
                      value={agentId || agents[0]?.id || ''}
                      onChange={(e) => setAgentId(e.target.value)}
                    >
                      {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </Choices>
                  </Field>
                </div>

                <Field label="Description">
                  <input className="text-input" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What this pipeline produces" />
                </Field>

                <div style={{ display: 'grid', gap: 10 }}>
                  <div className="clean-bar">
                    <b>Steps ({steps.length})</b>
                    <Button size="sm" variant="secondary" type="button" onClick={() => setSteps((s) => [...s, newBlankStep(s.length)])}>
                      <Plus size={12} /> Add step
                    </Button>
                  </div>

                  {steps.map((step, idx) => (
                    <div key={idx} style={{ border: '1px solid var(--edge-strong)', padding: 10, display: 'grid', gap: 8 }}>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                        <Badge tone="neutral">{idx + 1}</Badge>
                        <input
                          className="text-input"
                          style={{ flex: 1, minWidth: 140 }}
                          value={step.title}
                          onChange={(e) => updateStep(idx, { title: e.target.value })}
                          placeholder="Step title"
                          required
                        />
                        <input
                          className="text-input"
                          style={{ width: 110 }}
                          value={step.id}
                          onChange={(e) => updateStep(idx, { id: e.target.value })}
                          placeholder="step_id"
                          title="ID used in {{steps.<id>.output}}"
                        />
                        <Choices
                          small
                          aria-label="Step kind"
                          value={step.kind}
                          onChange={(e) => updateStep(idx, { kind: e.target.value as PlaybookStepKind })}
                        >
                          {STEP_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
                        </Choices>
                        {steps.length > 1 && (
                          <Button size="sm" variant="ghost" type="button" onClick={() => removeStep(idx)}>
                            <Trash2 size={12} />
                          </Button>
                        )}
                      </div>

                      {step.kind === 'agent' && (
                        <textarea
                          className="text-input"
                          rows={2}
                          value={step.prompt ?? ''}
                          onChange={(e) => updateStep(idx, { prompt: e.target.value })}
                          placeholder="Prompt template (supports {{input}}, {{prev}}, {{steps.<id>.output}})"
                        />
                      )}
                      {step.kind === 'condition' && (
                        <div className="grid2">
                          <Choices
                            small
                            aria-label="Condition"
                            value={step.operator ?? 'contains'}
                            onChange={(e) => updateStep(idx, { operator: e.target.value as PlaybookStep['operator'] })}
                          >
                            <option value="contains">Contains</option>
                            <option value="not_contains">Does not contain</option>
                            <option value="non_empty">Non-empty</option>
                            <option value="matches_regex">Matches regex</option>
                          </Choices>
                          <input
                            className="text-input"
                            value={step.matchValue ?? ''}
                            onChange={(e) => updateStep(idx, { matchValue: e.target.value })}
                            placeholder="Text or regex to match in previous step output"
                          />
                        </div>
                      )}
                      {(step.kind === 'approval' || step.kind === 'notify') && (
                        <input
                          className="text-input"
                          value={step.message ?? ''}
                          onChange={(e) => updateStep(idx, { message: e.target.value })}
                          placeholder="Message template (supports {{prev}}, {{input}}, {{steps.<id>.output}})"
                        />
                      )}
                      {step.kind === 'save_vault' && (
                        <div className="grid2">
                          <input
                            className="text-input"
                            value={step.vaultPath ?? ''}
                            onChange={(e) => updateStep(idx, { vaultPath: e.target.value })}
                            placeholder="Inbox/Report-{{date}}.md"
                          />
                          <input
                            className="text-input"
                            value={step.content ?? ''}
                            onChange={(e) => updateStep(idx, { content: e.target.value })}
                            placeholder="{{prev}}"
                          />
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                <div className="form__row">
                  <Button size="sm" variant="primary" type="submit" busy={act.busy}>Save playbook</Button>
                  <Button size="sm" variant="ghost" type="button" onClick={resetForm}>Cancel</Button>
                </div>
              </form>
            )}

            {playbooks.length === 0 ? (
              <p className="muted">No playbooks saved yet. Start from a template below or build a custom multi-step pipeline.</p>
            ) : (
              <ul className="compact-list">
                {playbooks.map((pb) => {
                  const agentName = agents.find((a) => a.id === pb.agentId)?.name ?? 'Agent';
                  const openInput = runTargetId === pb.id;
                  return (
                    <li key={pb.id} className="compact-row">
                      <div className="compact-row__head">
                        <div className="compact-row__main">
                          <div className="compact-row__title">
                            <Layers size={13} />
                            <b>{pb.name}</b>
                            <Badge tone="neutral">{pb.steps.length} steps</Badge>
                            {pb.lastStatus && <Badge tone={STATUS_TONE[pb.lastStatus] ?? 'neutral'}>{pb.lastStatus}</Badge>}
                          </div>
                          <div className="compact-row__meta">
                            {agentName}
                            {pb.description ? ` · ${pb.description}` : ''}
                            {pb.lastRunAt ? ` · last run ${ago(pb.lastRunAt)}` : ''}
                            {pb.runCount > 0 ? ` · ${pb.runCount} run${pb.runCount === 1 ? '' : 's'}` : ''}
                          </div>
                        </div>
                        <div className="compact-row__right">
                          <Toggle
                            label={`Enable ${pb.name}`}
                            checked={pb.enabled}
                            onChange={() => void act.run(async () => { await api.patch(`/playbooks/${pb.id}`, { enabled: !pb.enabled }); data.reload(); })}
                          />
                          <Button size="sm" variant="secondary" disabled={!pb.enabled} onClick={() => setRunTargetId(openInput ? null : pb.id)}>
                            <Play size={12} /> Run
                          </Button>
                          <ConfirmButton size="sm" variant="ghost" confirm="Delete" onConfirm={() => void act.run(async () => { await api.del(`/playbooks/${pb.id}`); data.reload(); })}>
                            <Trash2 size={12} />
                          </ConfirmButton>
                        </div>
                      </div>

                      {openInput && (
                        <div className="form__row" style={{ marginTop: 8 }}>
                          <input
                            className="text-input"
                            style={{ flex: 1 }}
                            value={runInputById[pb.id] ?? ''}
                            onChange={(e) => setRunInputById((prev) => ({ ...prev, [pb.id]: e.target.value }))}
                            placeholder="Optional input for {{input}}…"
                          />
                          <Button size="sm" variant="primary" busy={act.busy} onClick={() => runNow(pb)}>Start run</Button>
                        </div>
                      )}

                      <details className="autonomy-more" style={{ marginTop: 6 }}>
                        <summary>Pipeline ({pb.steps.map((s) => s.title).join(' → ')})</summary>
                        <ol style={{ margin: '8px 0 0 18px', display: 'grid', gap: 4, fontSize: 12 }}>
                          {pb.steps.map((s) => (
                            <li key={s.id}>
                              <b>{s.title}</b> <Badge tone="neutral">{s.kind}</Badge>
                              {s.prompt ? <span className="muted"> — {s.prompt.slice(0, 100)}</span> : null}
                            </li>
                          ))}
                        </ol>
                      </details>
                    </li>
                  );
                })}
              </ul>
            )}

            {runs.length > 0 && (
              <details className="autonomy-more" open={runs.some((r) => r.status === 'running' || r.status === 'awaiting_approval')}>
                <summary>Recent playbook runs ({runs.length})</summary>
                <ul className="compact-list" style={{ marginTop: 8 }}>
                  {runs.slice(0, 12).map((r) => (
                    <li key={r.id} className="compact-row">
                      <div className="compact-row__head">
                        <div className="compact-row__main">
                          <div className="compact-row__title">
                            <b>{r.playbookName}</b>
                            <Badge tone={STATUS_TONE[r.status] ?? 'neutral'}>{r.status.replace('_', ' ')}</Badge>
                          </div>
                          <div className="compact-row__meta">
                            {ago(r.startedAt)}
                            {r.input ? ` · "${r.input.slice(0, 80)}"` : ''}
                            {r.error ? ` · ${r.error}` : ''}
                          </div>
                        </div>
                        {(r.status === 'running' || r.status === 'awaiting_approval') && (
                          <div className="compact-row__right">
                            {r.status === 'awaiting_approval' && (
                              <Button size="sm" variant="primary" busy={act.busy} onClick={() => approveRun(r.id)}>Approve</Button>
                            )}
                            <Button size="sm" variant="ghost" busy={act.busy} onClick={() => cancelRun(r.id)}>Cancel</Button>
                          </div>
                        )}
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                        {r.stepResults.map((sr) => (
                          <Badge key={sr.stepId} tone={STATUS_TONE[sr.status] ?? 'neutral'}>
                            {sr.title}: {sr.status.replace('_', ' ')}
                          </Badge>
                        ))}
                      </div>
                    </li>
                  ))}
                </ul>
              </details>
            )}

            <details className="autonomy-more">
              <summary>Starter templates ({templates.length})</summary>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 8, marginTop: 10 }}>
                {templates.map((tpl) => (
                  <button key={tpl.id} type="button" className="choice" onClick={() => applyTemplate(tpl)} style={{ textAlign: 'left' }}>
                    <b>{tpl.name}</b>
                    <span>{tpl.description}</span>
                  </button>
                ))}
              </div>
            </details>
          </div>
        );
      }}
    </Async>
  );
}
