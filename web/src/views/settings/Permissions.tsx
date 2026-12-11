import { Choices } from '../../components/Choices';
import { useState, type FormEvent } from 'react';
import { Plus } from 'lucide-react';
import type { Approval, AutonomyMode, AutonomyState, CategoryPermission, Limits, Rule, ToolCategory } from '@shared/types';
import { api } from '../../lib/api';
import { ago } from '../../lib/format';
import { useAction, useLoad } from '../../lib/hooks';
import { useStore } from '../../store';
import { Async, Badge, Button, ConfirmButton, Field, Notice, Section } from '../../components/ui';

const TOOLS = ['terminal', 'write_file', 'patch', 'computer_*', 'draft_email', 'apps_run', 'computer_shell', 'computer_click', 'computer_type', 'computer_open_url', 'computer_fill_secret', 'save_document', 'remember_fact', 'forget_fact', 'ask_agent', 'request_connection', 'propose_experiment', 'web_search', 'cronjob', '*'];
const EFFECT: Record<Rule['effect'], { label: string; tone: 'ok' | 'warn' | 'error' }> = { allow: { label: 'Allow', tone: 'ok' }, ask: { label: 'Ask', tone: 'warn' }, deny: { label: 'Deny', tone: 'error' } };

const MODES: { id: AutonomyMode; label: string; desc: string }[] = [
  { id: 'ask', label: 'Ask Every Time', desc: 'Prompt before dangerous commands, destructive writes, and external app actions.' },
  { id: 'workspace_auto', label: 'Workspace Auto', desc: 'Auto-allow terminal, files, computer, web, and vault. Still ask before external sends or secrets.' },
  { id: 'full_auto', label: 'Full Auto', desc: 'Auto-allow all tools & commands without prompting. Global Pause and Deny rules still apply.' },
];

const CATEGORIES: { id: ToolCategory; label: string; desc: string }[] = [
  { id: 'terminal', label: 'Terminal & Shell', desc: 'Shell commands, scripts, and code execution' },
  { id: 'files', label: 'Files & Patches', desc: 'Reading, writing, and patching files' },
  { id: 'computer', label: 'Computer & Browser', desc: 'Desktop clicks, typing, and browser automation' },
  { id: 'web', label: 'Web Search & Fetch', desc: 'Searching the web and reading pages' },
  { id: 'vault', label: 'Second Brain & Vault', desc: 'Memories and Obsidian Knowledge Vault notes' },
  { id: 'apps', label: 'Connected Apps & Email', desc: 'External apps, messages, and third-party actions' },
];

const MODE_LABEL: Record<AutonomyMode, string> = {
  ask: 'Ask',
  workspace_auto: 'Workspace Auto',
  full_auto: 'Full Auto',
};

type PermTab = 'autonomy' | 'rules' | 'limits';

export function PermissionsSettings() {
  const agents = useStore((s) => s.agents);
  const pause = useStore((s) => s.pause);
  const pending = useStore((s) => s.approvals);
  const autonomy = useLoad(() => api.get<AutonomyState>('/autonomy'), [], ['autonomy', 'rules', 'roster']);
  const rules = useLoad(() => api.get<Rule[]>('/rules'), [], ['rules']);
  const recent = useLoad(() => api.get<Approval[]>('/approvals'), [pending.length], ['rules', 'notifications']);
  const [tab, setTab] = useState<PermTab>('autonomy');
  const [showPauseForm, setShowPauseForm] = useState(false);
  const [reason, setReason] = useState('');
  const [stop, setStop] = useState(false);
  const [showAddRule, setShowAddRule] = useState(false);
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
    void call(async () => {
      await api.post('/rules', { agentId: f.agentId || null, tool: f.tool.trim(), effect: f.effect, note: f.note, match: Object.keys(match).length ? match : undefined });
      setF({ agentId: '', tool: '', effect: 'ask', note: '', match: '' });
      setShowAddRule(false);
    });
  };
  const saveLimits = () => act.run(async () => { const l = await api.put<Limits>('/limits', lim); useStore.setState({ limits: l }); setLim({}); });
  const num = (k: keyof Limits, label: string, hint: string, min: number, max: number) => (
    <Field label={label} hint={hint}><input className="text-input" type="number" min={min} max={max} value={lim[k] ?? limits?.[k] ?? ''} onChange={(e) => setLim({ ...lim, [k]: Number(e.target.value) })} /></Field>
  );

  const ruleCount = rules.data?.length ?? 0;

  return (
    <div className="embedded">
      <div className="clean-bar">
        <div className="autonomy-seg" role="tablist" aria-label="Permission sections">
          <button type="button" role="tab" aria-selected={tab === 'autonomy'} className={tab === 'autonomy' ? 'is-on' : ''} onClick={() => setTab('autonomy')}>Autonomy</button>
          <button type="button" role="tab" aria-selected={tab === 'rules'} className={tab === 'rules' ? 'is-on' : ''} onClick={() => setTab('rules')}>
            Rules &amp; approvals{ruleCount ? ` (${ruleCount})` : ''}
          </button>
          <button type="button" role="tab" aria-selected={tab === 'limits'} className={tab === 'limits' ? 'is-on' : ''} onClick={() => setTab('limits')}>Limits</button>
        </div>
        <div className="row">
          {pause.paused ? (
            <Button size="sm" variant="primary" busy={act.busy} onClick={() => act.run(() => api.post('/pause', { paused: false }))}>Resume all agents</Button>
          ) : (
            <Button size="sm" variant={showPauseForm ? 'ghost' : 'danger'} onClick={() => setShowPauseForm((v) => !v)}>
              {showPauseForm ? 'Cancel pause' : 'Pause all agents'}
            </Button>
          )}
        </div>
      </div>

      {pause.paused && (
        <Notice tone="warn" action={<Button size="sm" variant="primary" busy={act.busy} onClick={() => act.run(() => api.post('/pause', { paused: false }))}>Resume</Button>}>
          All agents are paused{pause.reason ? `: ${pause.reason}` : ''}. Messages and routines wait in the queue.
        </Notice>
      )}

      {showPauseForm && !pause.paused && (
        <div className="clean-composer">
          <div className="clean-kicker"># Emergency pause</div>
          <div className="inline-form" style={{ marginTop: 0 }}>
            <input className="text-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (optional)" maxLength={200} aria-label="Reason" />
            <label className="check"><input type="checkbox" checked={stop} onChange={(e) => setStop(e.target.checked)} /> Stop running work now</label>
            <Button size="sm" variant="danger" busy={act.busy} onClick={() => act.run(async () => { await api.post('/pause', { paused: true, reason: reason.trim() || 'Paused by you', stopRunning: stop }); setShowPauseForm(false); setReason(''); })}>Confirm pause</Button>
          </div>
        </div>
      )}

      {error && <Notice tone="error">{error}</Notice>}

      {tab === 'autonomy' && (
        <Async state={autonomy}>
          {(st) => {
            const customCatCount = Object.keys(st.global.categories).length;
            return (
              <>
                <div className="autonomy-cards" style={{ marginBottom: 4 }}>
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

                <div>
                  <div className="clean-kicker"># Per-agent autonomy</div>
                  <ul className="compact-list">
                    {agents.map((a) => {
                      const ov = st.agents[a.id];
                      const selected: AutonomyMode | 'inherit' = ov ? ov.mode : 'inherit';
                      return (
                        <li key={a.id} className="compact-row">
                          <div className="compact-row__head">
                            <div className="compact-row__main">
                              <div className="compact-row__title">{a.name}</div>
                              <div className="compact-row__meta">
                                {ov ? `Override: ${MODE_LABEL[ov.mode]}` : `Global (${MODE_LABEL[st.global.mode]})`}
                              </div>
                            </div>
                            <div className="autonomy-seg">
                              <Button size="sm" variant={selected === 'inherit' ? 'primary' : 'ghost'} busy={act.busy} onClick={() => void setAgentMode(a.id, 'inherit')}>Default</Button>
                              <Button size="sm" variant={selected === 'ask' ? 'primary' : 'ghost'} busy={act.busy} onClick={() => void setAgentMode(a.id, 'ask')}>Ask</Button>
                              <Button size="sm" variant={selected === 'workspace_auto' ? 'primary' : 'ghost'} busy={act.busy} onClick={() => void setAgentMode(a.id, 'workspace_auto')}>Workspace</Button>
                              <Button size="sm" variant={selected === 'full_auto' ? 'primary' : 'ghost'} busy={act.busy} onClick={() => void setAgentMode(a.id, 'full_auto')}>Full Auto</Button>
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>

                <details className="details" open={customCatCount > 0}>
                  <summary>Tool category overrides{customCatCount ? ` (${customCatCount} custom)` : ''}</summary>
                  <ul className="compact-list" style={{ marginTop: 8 }}>
                    {CATEGORIES.map((c) => {
                      const cur: CategoryPermission = st.global.categories[c.id] ?? 'inherit';
                      return (
                        <li key={c.id} className="compact-row">
                          <div className="compact-row__head">
                            <div className="compact-row__main">
                              <div className="compact-row__title">{c.label}</div>
                              <div className="compact-row__meta">{c.desc}</div>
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
                                  {perm === 'inherit' ? 'Preset' : perm === 'allow' ? 'Allow' : perm === 'ask' ? 'Ask' : 'Deny'}
                                </Button>
                              ))}
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </details>
              </>
            );
          }}
        </Async>
      )}

      {tab === 'rules' && (
        <>
          <Section
            title="Standing tool rules"
            hint="Per-tool allow/ask/deny rules with optional key=value filters. Deny rules always beat Full Auto."
            action={
              <Button size="sm" variant="primary" icon={showAddRule ? undefined : <Plus size={13} />} onClick={() => setShowAddRule((v) => !v)}>
                {showAddRule ? 'Close' : 'Add rule'}
              </Button>
            }
          >
            {showAddRule && (
              <form className="clean-composer" onSubmit={addRule}>
                <div className="clean-kicker"># New standing rule</div>
                <div className="grid2">
                  <Field label="Tool or pattern"><input className="text-input" autoComplete="off" value={f.tool} onChange={(e) => setF({ ...f, tool: e.target.value })} required spellCheck={false} placeholder="terminal, computer_*, *" /></Field>
                  <Field label="Effect"><Choices value={f.effect} onChange={(e) => setF({ ...f, effect: e.target.value as Rule['effect'] })}><option value="ask">Ask first</option><option value="allow">Always allow</option><option value="deny">Never allow</option></Choices></Field>
                  <Field label="Agent"><Choices value={f.agentId} onChange={(e) => setF({ ...f, agentId: e.target.value })}><option value="">Every agent</option>{agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Choices></Field>
                  <Field label="Only when (optional)"><input className="text-input" value={f.match} onChange={(e) => setF({ ...f, match: e.target.value })} spellCheck={false} placeholder="key=value" /></Field>
                </div>
                <details className="details">
                  <summary>Pick from known tools</summary>
                  <div style={{ marginTop: 6 }}>
                    <Choices value={f.tool} onChange={(e) => setF({ ...f, tool: e.target.value })}>{TOOLS.map((t) => <option key={t} value={t}>{t}</option>)}</Choices>
                  </div>
                </details>
                <Field label="Note (optional)"><input className="text-input" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} maxLength={160} /></Field>
                <div className="compact-row__foot">
                  <Button size="sm" variant="ghost" type="button" onClick={() => setShowAddRule(false)}>Cancel</Button>
                  <Button size="sm" variant="primary" type="submit" busy={act.busy} disabled={!f.tool.trim()}>Add rule</Button>
                </div>
              </form>
            )}

            <Async state={rules}>{(list) => list.length === 0 ? <p className="muted">No custom standing rules yet.</p> : (
              <ul className="compact-list">{list.map((r) => (
                <li key={r.id} className="compact-row">
                  <div className="compact-row__head">
                    <div className="compact-row__main">
                      <div className="compact-row__title">
                        <code>{r.tool}</code>
                        <Badge tone={EFFECT[r.effect].tone}>{EFFECT[r.effect].label}</Badge>
                        {r.match && <Badge>{Object.entries(r.match).map(([k, v]) => `${k}=${v}`).join(', ')}</Badge>}
                      </div>
                      <div className="compact-row__meta">
                        <span>{r.agentId ? agents.find((a) => a.id === r.agentId)?.name ?? 'Removed agent' : 'Every agent'}</span>
                        <span>·</span>
                        <span>{ago(r.createdAt)}{r.note ? ` · ${r.note}` : ''}</span>
                      </div>
                    </div>
                    <ConfirmButton variant="ghost" confirm="Remove rule" busy={act.busy} onConfirm={() => call(() => api.del(`/rules/${r.id}`))}>Remove</ConfirmButton>
                  </div>
                </li>
              ))}</ul>
            )}</Async>
          </Section>

          <Section title="Recent approvals">
            <Async state={recent}>{(list) => list.length === 0 ? <p className="muted">Nothing has needed approval yet.</p> : (
              <ul className="compact-list">{list.slice(0, 20).map((a) => (
                <li key={a.id} className="compact-row">
                  <div className="compact-row__head">
                    <div className="compact-row__main">
                      <div className="compact-row__title">{a.title}</div>
                      <div className="compact-row__meta">
                        <span>{agents.find((x) => x.id === a.agentId)?.name ?? 'Removed agent'}</span>
                        <span>·</span>
                        <code>{a.tool}</code>
                        <span>·</span>
                        <span>{ago(a.createdAt)}</span>
                      </div>
                    </div>
                    <Badge tone={a.status === 'pending' ? 'warn' : a.status === 'allowed' || a.status === 'always' ? 'ok' : 'neutral'}>
                      {a.status === 'pending' ? 'Waiting' : a.status === 'allowed' ? 'Allowed' : a.status === 'always' ? 'Always' : a.status === 'denied' ? 'Denied' : a.status === 'superseded' ? 'Changed' : 'Expired'}
                    </Badge>
                  </div>
                </li>
              ))}</ul>
            )}</Async>
          </Section>
        </>
      )}

      {tab === 'limits' && (
        <Section title="Execution limits" hint="Bounds on concurrency, delegation depth, and run duration. Spending limits live under Usage.">
          <div className="clean-composer" style={{ marginBottom: 0 }}>
            <div className="grid2">
              {num('maxConcurrentRuns', 'Pieces of work at once', 'Others wait in queue.', 1, 10)}
              {num('maxDelegationDepth', 'Delegation depth', '0 disables agent-to-agent handoffs.', 0, 4)}
              {num('maxRequestsPerRootRun', 'Requests to other agents per task', 'Prevents loops.', 0, 20)}
              {num('maxRunMinutes', 'Max run duration (minutes)', 'Stopped after this.', 1, 240)}
              {num('requestTimeoutSec', 'Agent wait timeout (seconds)', '', 30, 3600)}
            </div>
            <div className="compact-row__foot">
              <span className="muted">Applies across all agents.</span>
              <Button size="sm" variant="primary" busy={act.busy} disabled={!Object.keys(lim).length} onClick={saveLimits}>Save limits</Button>
            </div>
          </div>
        </Section>
      )}
    </div>
  );
}
