import { useState } from 'react';
import type { Effort, OrchestratorConfig, OrchestratorState } from '@shared/types';
import { api } from '../../lib/api';
import { useAction, useLoad } from '../../lib/hooks';
import { useStore } from '../../store';
import { Async, Badge, Button, Field, Notice, Section, Toggle } from '../../components/ui';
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
    <>
      <Section
        title="Two-Model Orchestrator"
        hint="Two-model Planner + Executor pairing: a strong frontier model plans and diagnoses errors, while a fast model executes routine tool calls inside the same chat. You can also toggle it per chat with /orchestrator."
      >
        {error && <Notice tone="error">{error}</Notice>}
        {saved && <Notice tone="info">{saved}</Notice>}
        <Async state={state}>
          {(data) => {
            const cur: OrchestratorConfig = { ...data.default, ...draft };
            const dirty = Object.keys(draft).length > 0;
            return (
              <div className="form form--card">
                <div className="rowitem">
                  <div className="rowitem__main">
                    <b>Enable Orchestrator by default</b>
                    <span>When on, agents without an override run Planner → Executor automatically.</span>
                  </div>
                  <Toggle
                    label="Enable Orchestrator by default"
                    checked={cur.enabled}
                    disabled={act.busy}
                    onChange={(v) => void saveDefault({ ...cur, enabled: v })}
                  />
                </div>

                <div className="grid2">
                  <Field label="Planner provider" hint="Leave blank to inherit the agent's provider.">
                    <input
                      className="text-input"
                      value={cur.plannerProvider}
                      onChange={(e) => setDraft({ ...draft, plannerProvider: e.target.value })}
                      placeholder="e.g. anthropic, openai-codex, google"
                      spellCheck={false}
                    />
                  </Field>
                  <Field label="Planner model" hint="Frontier reasoning model for planning & reviews.">
                    <input
                      className="text-input"
                      value={cur.plannerModel}
                      onChange={(e) => setDraft({ ...draft, plannerModel: e.target.value })}
                      placeholder="e.g. claude-opus-4-6, o3, gemini-2.5-pro"
                      spellCheck={false}
                    />
                  </Field>
                  <Field label="Executor provider" hint="Leave blank to inherit the agent's provider.">
                    <input
                      className="text-input"
                      value={cur.executorProvider}
                      onChange={(e) => setDraft({ ...draft, executorProvider: e.target.value })}
                      placeholder="e.g. anthropic, openai-codex, google"
                      spellCheck={false}
                    />
                  </Field>
                  <Field label="Executor model" hint="Fast, cost-efficient model for tool execution.">
                    <input
                      className="text-input"
                      value={cur.executorModel}
                      onChange={(e) => setDraft({ ...draft, executorModel: e.target.value })}
                      placeholder="e.g. claude-sonnet-4-6, gpt-4.1-mini, gemini-2.5-flash"
                      spellCheck={false}
                    />
                  </Field>
                </div>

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

                <div className="rowitem">
                  <div className="rowitem__main">
                    <b>Escalate failures to Planner</b>
                    <span>When an Executor run fails, the Planner diagnoses the failure and posts recovery guidance.</span>
                  </div>
                  <Toggle
                    label="Escalate failures to Planner"
                    checked={cur.escalateOnError}
                    disabled={act.busy}
                    onChange={(v) => setDraft({ ...draft, escalateOnError: v })}
                  />
                </div>

                <div className="form__row">
                  <Button variant="primary" busy={act.busy} disabled={!dirty} onClick={() => void saveDefault()}>
                    Save Orchestrator defaults
                  </Button>
                </div>
              </div>
            );
          }}
        </Async>
      </Section>

      <Section title="Per-agent Orchestrator mode" hint="Override whether each agent uses Orchestrator mode or inherits the global default.">
        <Async state={state}>
          {(data) => (
            <ul className="rows">
              {agents.map((a) => {
                const ov = data.agents[a.id];
                const eff = data.effective[a.id] ?? data.default;
                const mode: 'inherit' | 'on' | 'off' = ov === null || ov === undefined ? 'inherit' : ov.enabled ? 'on' : 'off';
                return (
                  <li key={a.id} className="rowitem">
                    <div className="rowitem__main">
                      <b>{a.name}</b>
                      <span>
                        {eff.enabled
                          ? `Planner: ${eff.plannerModel || a.model || 'agent default'} → Executor: ${eff.executorModel || a.model || 'agent default'}`
                          : `Single model (${a.model || 'not set'})`}
                      </span>
                    </div>
                    <Badge tone={eff.enabled ? 'ok' : 'neutral'}>{eff.enabled ? 'Orchestrator' : 'Standard'}</Badge>
                    <div className="autonomy-seg">
                      <Button size="sm" variant={mode === 'inherit' ? 'primary' : 'ghost'} busy={act.busy} onClick={() => void setAgentMode(a.id, 'inherit')}>Default</Button>
                      <Button size="sm" variant={mode === 'on' ? 'primary' : 'ghost'} busy={act.busy} onClick={() => void setAgentMode(a.id, 'on')}>On</Button>
                      <Button size="sm" variant={mode === 'off' ? 'primary' : 'ghost'} busy={act.busy} onClick={() => void setAgentMode(a.id, 'off')}>Off</Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Async>
      </Section>
    </>
  );
}
