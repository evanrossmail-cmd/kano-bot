import { useState } from 'react';
import type { Effort, OrchestratorConfig, OrchestratorState } from '@shared/types';
import { api } from '../../lib/api';
import { useAction, useLoad } from '../../lib/hooks';
import { useStore } from '../../store';
import { Async, Button, Field, Notice, Section, Toggle } from '../../components/ui';
import { Choices } from '../../components/Choices';

const EFFORTS: { value: Effort; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'minimal', label: 'Minimal' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'Extra high' },
];

export function OrchestratorSettings() {
  const agents = useStore((s) => s.agents);
  const state = useLoad(() => api.get<OrchestratorState>('/orchestrator'), [], ['orchestrator', 'roster']);
  const [draft, setDraft] = useState<Partial<OrchestratorConfig>>({});
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const act = useAction();

  const saveDefault = (patch?: Partial<OrchestratorConfig>) => {
    const payload = patch ?? draft;
    return act.run(async () => {
      setError(null);
      await api.put('/orchestrator', payload);
      setDraft({});
      setSaved('Orchestrator defaults saved.');
      setTimeout(() => setSaved(null), 2500);
      state.reload();
    }, setError);
  };

  const setAgentMode = (agentId: string, mode: 'inherit' | 'on' | 'off') =>
    act.run(async () => {
      setError(null);
      if (mode === 'inherit') await api.put(`/orchestrator/${agentId}`, { inherit: true });
      else await api.put(`/orchestrator/${agentId}`, { enabled: mode === 'on' });
      state.reload();
    }, setError);

  return (
    <div className="embedded">
      <Section
        title="Two-Model Orchestrator"
        hint="Pair a frontier Planner with a fast Executor inside the same chat (toggle per chat with /orchestrator)."
      >
        {error && <Notice tone="error">{error}</Notice>}
        {saved && <Notice tone="info">{saved}</Notice>}
        <Async state={state}>
          {(data) => {
            const cur: OrchestratorConfig = { ...data.default, ...draft };
            const dirty = Object.keys(draft).length > 0;
            return (
              <div className="clean-composer" style={{ marginBottom: 0 }}>
                <div className="compact-row__head" style={{ padding: 0 }}>
                  <div className="compact-row__main">
                    <div className="compact-row__title">Enable Orchestrator by default</div>
                    <div className="compact-row__meta">Agents without an override run Planner → Executor automatically.</div>
                  </div>
                  <Toggle
                    label="Enable Orchestrator by default"
                    checked={cur.enabled}
                    disabled={act.busy}
                    onChange={(v) => void saveDefault({ ...cur, enabled: v })}
                  />
                </div>

                <div className="grid2">
                  <Field label="Planner provider"><input className="text-input" value={cur.plannerProvider} onChange={(e) => setDraft({ ...draft, plannerProvider: e.target.value })} placeholder="Inherit agent provider" spellCheck={false} /></Field>
                  <Field label="Planner model"><input className="text-input" value={cur.plannerModel} onChange={(e) => setDraft({ ...draft, plannerModel: e.target.value })} placeholder="claude-opus-4-6, o3, gemini-2.5-pro" spellCheck={false} /></Field>
                  <Field label="Executor provider"><input className="text-input" value={cur.executorProvider} onChange={(e) => setDraft({ ...draft, executorProvider: e.target.value })} placeholder="Inherit agent provider" spellCheck={false} /></Field>
                  <Field label="Executor model"><input className="text-input" value={cur.executorModel} onChange={(e) => setDraft({ ...draft, executorModel: e.target.value })} placeholder="claude-sonnet-4-6, gpt-4.1-mini" spellCheck={false} /></Field>
                </div>

                {showAdvanced && (
                  <>
                    <div className="grid2">
                      <Field label="Planner reasoning effort">
                        <Choices value={cur.plannerEffort} onChange={(e) => setDraft({ ...draft, plannerEffort: e.target.value as Effort })}>
                          {EFFORTS.map((ef) => <option key={ef.value} value={ef.value}>{ef.label}</option>)}
                        </Choices>
                      </Field>
                      <Field label="Executor reasoning effort">
                        <Choices value={cur.executorEffort} onChange={(e) => setDraft({ ...draft, executorEffort: e.target.value as Effort })}>
                          {EFFORTS.map((ef) => <option key={ef.value} value={ef.value}>{ef.label}</option>)}
                        </Choices>
                      </Field>
                    </div>
                    <div className="compact-row__head" style={{ padding: 0 }}>
                      <div className="compact-row__main">
                        <div className="compact-row__title">Escalate failures to Planner</div>
                        <div className="compact-row__meta">Planner diagnoses Executor errors and posts recovery guidance.</div>
                      </div>
                      <Toggle
                        label="Escalate failures to Planner"
                        checked={cur.escalateOnError}
                        disabled={act.busy}
                        onChange={(v) => setDraft({ ...draft, escalateOnError: v })}
                      />
                    </div>
                  </>
                )}

                <div className="compact-row__foot">
                  <Button size="sm" variant="ghost" type="button" onClick={() => setShowAdvanced((x) => !x)}>
                    {showAdvanced ? '− Hide effort & escalation' : `+ Effort (${cur.plannerEffort}/${cur.executorEffort}) & escalation`}
                  </Button>
                  <Button size="sm" variant="primary" busy={act.busy} disabled={!dirty} onClick={() => void saveDefault()}>
                    Save defaults
                  </Button>
                </div>
              </div>
            );
          }}
        </Async>
      </Section>

      <Section title="Per-agent mode">
        <Async state={state}>
          {(data) => (
            <ul className="compact-list">
              {agents.map((a) => {
                const ov = data.agents[a.id];
                const eff = data.effective[a.id] ?? data.default;
                const mode: 'inherit' | 'on' | 'off' = ov === null || ov === undefined ? 'inherit' : ov.enabled ? 'on' : 'off';
                return (
                  <li key={a.id} className="compact-row">
                    <div className="compact-row__head">
                      <div className="compact-row__main">
                        <div className="compact-row__title">{a.name}</div>
                        <div className="compact-row__meta">
                          {eff.enabled
                            ? `${eff.plannerModel || a.model || 'default'} → ${eff.executorModel || a.model || 'default'}`
                            : `Single model (${a.model || 'not set'})`}
                        </div>
                      </div>
                      <div className="autonomy-seg">
                        <Button size="sm" variant={mode === 'inherit' ? 'primary' : 'ghost'} busy={act.busy} onClick={() => void setAgentMode(a.id, 'inherit')}>Default</Button>
                        <Button size="sm" variant={mode === 'on' ? 'primary' : 'ghost'} busy={act.busy} onClick={() => void setAgentMode(a.id, 'on')}>On</Button>
                        <Button size="sm" variant={mode === 'off' ? 'primary' : 'ghost'} busy={act.busy} onClick={() => void setAgentMode(a.id, 'off')}>Off</Button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Async>
      </Section>
    </div>
  );
}
