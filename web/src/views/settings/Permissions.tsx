import { Choices } from '../../components/Choices';
import { useState, type FormEvent } from 'react';
import type { Approval, AutonomyMode, AutonomyState, CategoryPermission, Limits, Rule, ToolCategory } from '@shared/types';
import { api } from '../../lib/api';
import { ago } from '../../lib/format';
import { useAction, useLoad } from '../../lib/hooks';
import { useStore } from '../../store';
import { Async, Badge, Button, ConfirmButton, Field, Notice, Section } from '../../components/ui';

const TOOLS = ['terminal', 'write_file', 'patch', 'computer_*', 'draft_email', 'apps_run', 'computer_shell', 'computer_click', 'computer_type', 'computer_open_url', 'computer_fill_secret', 'save_document', 'remember_fact', 'forget_fact', 'ask_agent', 'request_connection', 'propose_experiment', 'web_search', 'cronjob', '*'];
const EFFECT: Record<Rule['effect'], { label: string; tone: 'ok' | 'warn' | 'error' }> = { allow: { label: 'Always allowed', tone: 'ok' }, ask: { label: 'Always ask me', tone: 'warn' }, deny: { label: 'Never allowed', tone: 'error' } };

const MODES: { id: AutonomyMode; label: string; desc: string }[] = [
  { id: 'ask', label: 'Ask Every Time', desc: 'Prompt before dangerous terminal commands, destructive writes, and external app actions.' },
  { id: 'workspace_auto', label: 'Workspace Auto', desc: 'Auto-allow terminal, files, computer, web, and vault tools. Still ask before external sends, purchases, or secrets.' },
  { id: 'full_auto', label: 'Full Auto (Always Allow)', desc: 'Auto-allow all tools & terminal commands without prompting. Global Pause and explicit Never Allow rules still apply.' },
];

const CATEGORIES: { id: ToolCategory; label: string; desc: string }[] = [
  { id: 'terminal', label: 'Terminal & Shell', desc: 'Shell commands, scripts, and code execution' },
  { id: 'files', label: 'Files & Patches', desc: 'Reading, writing, and patching files' },
  { id: 'computer', label: 'Computer & Browser', desc: 'Desktop clicks, typing, and browser automation' },
  { id: 'web', label: 'Web Search & Fetch', desc: 'Searching the web and reading pages' },
  { id: 'vault', label: 'Second Brain & Vault', desc: 'Memories and Obsidian Knowledge Vault notes' },
  { id: 'apps', label: 'Connected Apps & Email', desc: 'External apps, messages, and third-party actions' },
];

const MODE_LABEL: Record<AutonomyMode, { label: string; tone: 'ok' | 'warn' | 'neutral' }> = {
  ask: { label: 'Ask', tone: 'neutral' },
  workspace_auto: { label: 'Workspace Auto', tone: 'ok' },
  full_auto: { label: 'Full Auto', tone: 'warn' },
};

export function PermissionsSettings() {
  const agents = useStore((s) => s.agents);
  const pause = useStore((s) => s.pause);
  const pending = useStore((s) => s.approvals);
  const autonomy = useLoad(() => api.get<AutonomyState>('/autonomy'), [], ['autonomy', 'rules', 'roster']);
  const rules = useLoad(() => api.get<Rule[]>('/rules'), [], ['rules']);
  const recent = useLoad(() => api.get<Approval[]>('/approvals'), [pending.length], ['rules', 'notifications']);
  const [reason, setReason] = useState('');
  const [stop, setStop] = useState(false);
  const [showAdvancedRules, setShowAdvancedRules] = useState(false);
  const [f, setF] = useState({ agentId: '', tool: '', effect: 'ask' as Rule['effect'], note: '', match: '' });
  const [lim, setLim] = useState<Partial<Limits & { maxTurns: number }>>({});
  const limits = useStore((s) => s.limits);
  const [error, setError] = useState<string | null>(null);
  const act = useAction();

  const call = (fn: () => Promise<unknown>) => act.run(async () => { setError(null); await fn(); rules.reload(); autonomy.reload(); }, (msg) => setError(msg));

  const setGlobalMode = (mode: AutonomyMode) => call(() => api.put('/autonomy', { mode }));
  const setGlobalCategory = (cat: ToolCategory, perm: CategoryPermission, current: Partial<Record<ToolCategory, CategoryPermission>>) => {
    const next = { ...current };
    if (perm === 'inherit') delete next[cat];
    else next[cat] = perm;
    return call(() => api.put('/autonomy', { categories: next }));
  };
  const setAgentMode = (agentId: string, mode: AutonomyMode | 'inherit') =>
    call(() => (mode === 'inherit' ? api.put(`/autonomy/${agentId}`, { inherit: true }) : api.put(`/autonomy/${agentId}`, { mode })));

  const addRule = (e: FormEvent) => {
    e.preventDefault();
    const match = Object.fromEntries(f.match.split(/[,\n]/).map((p) => p.split('=').map((x) => x.trim())).filter((p) => p.length === 2 && p[0] && p[1]));
    void call(async () => { await api.post('/rules', { agentId: f.agentId || null, tool: f.tool.trim(), effect: f.effect, note: f.note, match: Object.keys(match).length ? match : undefined }); setF({ agentId: '', tool: '', effect: 'ask', note: '', match: '' }); });
  };
  const saveLimits = () => act.run(async () => { const l = await api.put<Limits>('/limits', lim); useStore.setState({ limits: l }); setLim({}); });
  const num = (k: keyof Limits, label: string, hint: string, min: number, max: number) => (
    <Field label={label} hint={hint}><input className="text-input" type="number" min={min} max={max} value={lim[k] ?? limits?.[k] ?? ''} onChange={(e) => setLim({ ...lim, [k]: Number(e.target.value) })} /></Field>
  );

  return (
    <>
      {error && <Notice tone="error">{error}</Notice>}

      <Section title="Agent Autonomy & Always-Allow" hint="Choose how freely agents can run terminal commands, edit files, and use tools without stopping to ask you every time.">
        <Async state={autonomy}>
          {(st) => (
            <>
              <div className="autonomy-cards">
                {MODES.map((m) => {
                  const active = st.global.mode === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      className={`autonomy-card${active ? ' is-on' : ''}`}
                      disabled={act.busy}
                      onClick={() => void setGlobalMode(m.id)}
                      aria-pressed={active}
                    >
                      <div className="autonomy-card__head">
                        <b>{m.label}</b>
                        {active && <Badge tone={m.id === 'full_auto' ? 'warn' : 'ok'}>Active</Badge>}
                      </div>
                      <p>{m.desc}</p>
                    </button>
                  );
                })}
              </div>

              <div className="autonomy-sub">
                <div className="autonomy-sub__title">Tool category overrides (applies globally unless an agent overrides)</div>
                <ul className="rows">
                  {CATEGORIES.map((c) => {
                    const cur: CategoryPermission = st.global.categories[c.id] ?? 'inherit';
                    return (
                      <li key={c.id} className="rowitem">
                        <div className="rowitem__main">
                          <b>{c.label}</b>
                          <span>{c.desc}</span>
                        </div>
                        <div className="autonomy-seg">
                          {(['inherit', 'allow', 'ask', 'deny'] as CategoryPermission[]).map((perm) => (
                            <Button
                              key={perm}
                              size="sm"
                              variant={cur === perm ? 'primary' : 'ghost'}
                              busy={act.busy}
                              onClick={() => void setGlobalCategory(c.id, perm, st.global.categories)}
                            >
                              {perm === 'inherit' ? 'Preset' : perm === 'allow' ? 'Always allow' : perm === 'ask' ? 'Ask' : 'Deny'}
                            </Button>
                          ))}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>

              <div className="autonomy-sub">
                <div className="autonomy-sub__title">Per-agent autonomy</div>
                <ul className="rows">
                  {agents.map((a) => {
                    const ov = st.agents[a.id];
                    const eff = st.effective[a.id] ?? st.global;
                    const selected: AutonomyMode | 'inherit' = ov ? ov.mode : 'inherit';
                    return (
                      <li key={a.id} className="rowitem">
                        <div className="rowitem__main">
                          <b>{a.name}</b>
                          <span>{ov ? `Custom override (${MODE_LABEL[ov.mode].label})` : `Inherits global (${MODE_LABEL[st.global.mode].label})`}</span>
                        </div>
                        <Badge tone={MODE_LABEL[eff.mode].tone}>{MODE_LABEL[eff.mode].label}</Badge>
                        <div className="autonomy-seg">
                          <Button size="sm" variant={selected === 'inherit' ? 'primary' : 'ghost'} busy={act.busy} onClick={() => void setAgentMode(a.id, 'inherit')}>Default</Button>
                          <Button size="sm" variant={selected === 'ask' ? 'primary' : 'ghost'} busy={act.busy} onClick={() => void setAgentMode(a.id, 'ask')}>Ask</Button>
                          <Button size="sm" variant={selected === 'workspace_auto' ? 'primary' : 'ghost'} busy={act.busy} onClick={() => void setAgentMode(a.id, 'workspace_auto')}>Workspace</Button>
                          <Button size="sm" variant={selected === 'full_auto' ? 'primary' : 'ghost'} busy={act.busy} onClick={() => void setAgentMode(a.id, 'full_auto')}>Full Auto</Button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </>
          )}
        </Async>
      </Section>

      <Section title="Emergency Pause" hint="Immediately holds all new work across every agent, overriding Full Auto until you resume.">
        {pause.paused ? (
          <Notice tone="warn" action={<Button size="sm" variant="primary" busy={act.busy} onClick={() => act.run(() => api.post('/pause', { paused: false }))}>Resume</Button>}>All agents are paused{pause.reason ? `: ${pause.reason}` : ''}. Messages and routines wait in the queue.</Notice>
        ) : (
          <div className="inline-form">
            <input className="text-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (optional)" maxLength={200} aria-label="Reason" />
            <label className="check"><input type="checkbox" checked={stop} onChange={(e) => setStop(e.target.checked)} /> Also stop what is running now</label>
            <Button variant="danger" busy={act.busy} onClick={() => act.run(() => api.post('/pause', { paused: true, reason: reason.trim() || 'Paused by you', stopRunning: stop }))}>Pause all agents</Button>
          </div>
        )}
      </Section>

      <Section
        title="Advanced Standing Rules"
        hint="Fine-grained per-tool allow/ask/deny rules with optional key=value filters. Deny rules always beat Full Auto."
        action={<Button size="sm" variant="ghost" onClick={() => setShowAdvancedRules((v) => !v)}>{showAdvancedRules ? 'Hide rule editor' : 'Add custom rule'}</Button>}
      >
        <Async state={rules}>{(list) => list.length === 0 ? <p className="muted">No custom standing rules yet. Use the Autonomy presets above for everyday control.</p> : (
          <ul className="rows">{list.map((r) => (
            <li key={r.id} className="rowitem">
              <div className="rowitem__main"><b><code>{r.tool}</code>{r.match ? ` where ${Object.entries(r.match).map(([k, v]) => `${k} is ${v}`).join(' and ')}` : ''}</b><span>{r.agentId ? agents.find((a) => a.id === r.agentId)?.name ?? 'Removed agent' : 'Every agent'} · {r.source === 'approval' ? 'made when you chose “Always allow”' : 'added by you'} {ago(r.createdAt)}{r.note ? ` · ${r.note}` : ''}</span></div>
              <Badge tone={EFFECT[r.effect].tone}>{EFFECT[r.effect].label}</Badge>
              <ConfirmButton variant="ghost" confirm="Remove rule" busy={act.busy} onConfirm={() => call(() => api.del(`/rules/${r.id}`))}>Remove</ConfirmButton>
            </li>
          ))}</ul>
        )}</Async>
        {showAdvancedRules && (
          <form className="form form--card" onSubmit={addRule}>
            <div className="grid2">
              <Field label="Action" hint="A tool name. End with * to cover a family, such as computer_*."><input className="text-input" autoComplete="off" value={f.tool} onChange={(e) => setF({ ...f, tool: e.target.value })} required spellCheck={false} /></Field>
              <Field label="Rule"><Choices value={f.effect} onChange={(e) => setF({ ...f, effect: e.target.value as Rule['effect'] })}><option value="ask">Always ask me first</option><option value="allow">Always allow</option><option value="deny">Never allow</option></Choices></Field>
              <Field label="Applies to"><Choices value={f.agentId} onChange={(e) => setF({ ...f, agentId: e.target.value })}><option value="">Every agent</option>{agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Choices></Field>
              <Field label="Only when (optional)" hint="Narrow the rule, for example to=me@example.com or toolkit=gmail."><input className="text-input" value={f.match} onChange={(e) => setF({ ...f, match: e.target.value })} spellCheck={false} placeholder="key=value" /></Field>
            </div>
            <Field group label="Known actions" hint="Choose one to fill in Action, or type your own above.">
              <Choices value={f.tool} onChange={(e) => setF({ ...f, tool: e.target.value })}>{TOOLS.map((t) => <option key={t} value={t}>{t}</option>)}</Choices>
            </Field>
            <Field label="Note (optional)"><input className="text-input" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} maxLength={160} /></Field>
            <div className="form__row"><Button variant="primary" type="submit" busy={act.busy} disabled={!f.tool.trim()}>Add rule</Button></div>
          </form>
        )}
      </Section>

      <Section title="Recent approvals">
        <Async state={recent}>{(list) => list.length === 0 ? <p className="muted">Nothing has needed approval yet.</p> : (
          <ul className="rows">{list.slice(0, 20).map((a) => (
            <li key={a.id} className="rowitem"><div className="rowitem__main"><b>{a.title}</b><span>{agents.find((x) => x.id === a.agentId)?.name ?? 'Removed agent'} · <code>{a.tool}</code> · {ago(a.createdAt)}</span></div>
              <Badge tone={a.status === 'pending' ? 'warn' : a.status === 'allowed' || a.status === 'always' ? 'ok' : 'neutral'}>{a.status === 'pending' ? 'Waiting for you' : a.status === 'allowed' ? 'Allowed' : a.status === 'always' ? 'Always allowed' : a.status === 'denied' ? 'Not allowed' : a.status === 'superseded' ? 'Request changed' : 'Expired'}</Badge></li>
          ))}</ul>
        )}</Async>
      </Section>

      <Section title="Execution Limits" hint="Bounds on concurrency, delegation depth, and run duration.">
        <div className="grid2">
          {num('maxConcurrentRuns', 'Pieces of work at once', 'Others wait in a queue you can see.', 1, 10)}
          {num('maxDelegationDepth', 'How deep agents may hand work on', '0 stops agents asking each other at all.', 0, 4)}
          {num('maxRequestsPerRootRun', 'Requests to other agents per task', 'Stops two agents going back and forth.', 0, 20)}
          {num('maxRunMinutes', 'Longest a piece of work may run (minutes)', 'It is stopped after this.', 1, 240)}
          {num('requestTimeoutSec', 'How long one agent waits for another (seconds)', '', 30, 3600)}
        </div>
        <div className="form__row"><Button variant="primary" busy={act.busy} disabled={!Object.keys(lim).length} onClick={saveLimits}>Save limits</Button><span className="card__fine">Spending limits are under Usage.</span></div>
      </Section>
    </>
  );
}
