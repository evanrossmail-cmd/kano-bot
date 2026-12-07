import { useEffect, useState } from 'react';
import { Archive, ArchiveRestore, Eye, Lock, Pause, Pin, Play, RefreshCw, RotateCcw, Save, ShieldCheck, Sparkles, Unlock } from 'lucide-react';
import type {
  CuratorActionResult,
  CuratorAgentSnapshot,
  CuratorConfig,
  CuratorOverview,
  CuratorSkillAction,
  CuratorSkillInfo,
} from '@shared/types';
import { api } from '../../lib/api';
import { ago, bytes } from '../../lib/format';
import { useAction, useLoad } from '../../lib/hooks';
import { Async, Badge, Button, ConfirmButton, Field, Notice, Section, Segmented, Toggle } from '../../components/ui';

type SkillFilter = 'all' | 'managed' | 'unmanaged' | 'pinned' | 'locked' | 'archived';

function isoAgo(iso: string | null | undefined): string {
  if (!iso) return 'never';
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ago(ms) : iso;
}

function provenanceLabel(p: CuratorSkillInfo['provenance']): string {
  switch (p) {
    case 'agent': return 'Agent';
    case 'bundled': return 'Built-in';
    case 'hub': return 'Hub';
    case 'external': return 'Custom';
  }
}

function skillTone(s: CuratorSkillInfo): 'ok' | 'warn' | 'neutral' | 'agent' {
  if (s.state === 'archived') return 'neutral';
  if (s.state === 'stale') return 'warn';
  if (s.managed) return 'ok';
  return 'neutral';
}

export function CuratorSettings() {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const overview = useLoad(
    () => api.get<CuratorOverview>(selectedId ? `/curator?agentId=${encodeURIComponent(selectedId)}` : '/curator'),
    [selectedId],
    ['curator', 'roster'],
  );

  const [draft, setDraft] = useState<Partial<CuratorConfig>>({});
  const [filter, setFilter] = useState<SkillFilter>('all');
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [outputLog, setOutputLog] = useState<{ title: string; text: string; tone: 'info' | 'error' } | null>(null);
  const [showReport, setShowReport] = useState(false);
  const act = useAction();

  const activeAgentId = overview.data?.selected?.agentId ?? selectedId;

  useEffect(() => {
    setDraft({});
    setOutputLog(null);
    setShowReport(false);
  }, [activeAgentId]);

  const flash = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice((prev) => (prev === msg ? null : prev)), 3500);
  };

  const saveConfig = (snap: CuratorAgentSnapshot, patch?: Partial<CuratorConfig>, applyToAll = false) => {
    const payload = { ...(patch ?? draft), ...(applyToAll ? { applyToAll: true } : {}) };
    return act.run(async () => {
      setError(null);
      await api.put(`/curator/${snap.agentId}/config`, payload);
      setDraft({});
      flash(applyToAll ? 'Curator settings applied to all agents.' : `Curator settings saved for ${snap.name}.`);
      overview.reload();
    }, setError);
  };

  const togglePaused = (snap: CuratorAgentSnapshot) =>
    act.run(async () => {
      setError(null);
      const res = await api.put<CuratorActionResult>(`/curator/${snap.agentId}/paused`, { paused: !snap.state.paused });
      flash(res.output);
      overview.reload();
    }, setError);

  const triggerRun = (snap: CuratorAgentSnapshot, opts: { dryRun?: boolean; consolidate?: boolean }) =>
    act.run(async () => {
      setError(null);
      const label = opts.dryRun ? 'Dry-run preview' : opts.consolidate ? 'Run + Consolidate' : 'Curator run';
      const res = await api.post<CuratorActionResult>(`/curator/${snap.agentId}/run`, opts);
      setOutputLog({ title: `${label} — ${snap.name}`, text: res.output, tone: res.ok ? 'info' : 'error' });
      if (!res.ok) setError(`Curator finished with warnings for ${snap.name}. See output below.`);
      else flash(`${label} completed for ${snap.name}.`);
      overview.reload();
    }, setError);

  const takeBackup = (snap: CuratorAgentSnapshot) =>
    act.run(async () => {
      setError(null);
      const res = await api.post<CuratorActionResult>(`/curator/${snap.agentId}/backup`, { reason: 'manual' });
      setOutputLog({ title: `Snapshot — ${snap.name}`, text: res.output, tone: res.ok ? 'info' : 'error' });
      flash(res.ok ? `Snapshot created for ${snap.name}.` : 'Snapshot failed.');
      overview.reload();
    }, setError);

  const skillAction = (snap: CuratorAgentSnapshot, skill: string, action: CuratorSkillAction) =>
    act.run(async () => {
      setError(null);
      const res = await api.post<CuratorActionResult>(`/curator/${snap.agentId}/skills/${encodeURIComponent(skill)}/${action}`);
      flash(res.output || `${action} ${skill}`);
      overview.reload();
    }, setError);

  const adoptAll = (snap: CuratorAgentSnapshot) =>
    act.run(async () => {
      setError(null);
      const res = await api.post<CuratorActionResult>(`/curator/${snap.agentId}/adopt-all`);
      setOutputLog({ title: `Adopt unmanaged — ${snap.name}`, text: res.output, tone: res.ok ? 'info' : 'error' });
      flash(res.ok ? `Adopted unmanaged skills for ${snap.name}.` : 'Adopt failed.');
      overview.reload();
    }, setError);

  const rollback = (snap: CuratorAgentSnapshot, payload: { backupId?: string; entryId?: string }, label: string) =>
    act.run(async () => {
      setError(null);
      const res = await api.post<CuratorActionResult>(`/curator/${snap.agentId}/rollback`, payload);
      setOutputLog({ title: `Rollback (${label}) — ${snap.name}`, text: res.output, tone: res.ok ? 'info' : 'error' });
      flash(res.ok ? `Rolled back ${label}.` : 'Rollback failed.');
      overview.reload();
    }, setError);

  return (
    <Async state={overview}>
      {(data) => {
        const snap = data.selected;
        if (!snap) {
          return (
            <Section title="Skill Curator" hint="Hermes's built-in background skill maintenance system.">
              <Notice tone="info">No agents exist yet. Create an agent first to configure its Skill Curator.</Notice>
            </Section>
          );
        }

        const cur: CuratorConfig = { ...snap.config, ...draft };
        const dirty = Object.keys(draft).length > 0;
        const statusTone = !snap.config.enabled ? 'neutral' : snap.state.paused ? 'warn' : 'ok';
        const statusLabel = !snap.config.enabled ? 'Disabled' : snap.state.paused ? 'Paused' : 'Active';

        const q = query.trim().toLowerCase();
        const visibleSkills = snap.skills.filter((s) => {
          if (filter === 'managed' && !s.managed) return false;
          if (filter === 'unmanaged' && !s.unmanaged) return false;
          if (filter === 'pinned' && !s.pinned) return false;
          if (filter === 'locked' && !s.locked) return false;
          if (filter === 'archived' && s.state !== 'archived') return false;
          if (q && !s.name.toLowerCase().includes(q) && !s.provenance.includes(q)) return false;
          return true;
        });

        return (
          <>
            <Section
              title="Skill Curator"
              hint="Hermes's inactivity-triggered background maintenance for agent-created skills: tracks usage, marks stale skills, archives unused ones (always recoverable), optionally consolidates overlaps, and keeps automatic rollback snapshots."
              action={<Button size="sm" icon={<RefreshCw size={13} />} onClick={overview.reload}>Refresh</Button>}
            >
              {!data.hermesInstalled && (
                <Notice tone="warn">Hermes is not installed on this machine. Configuration can be edited, but runs, snapshots, and rollbacks require Hermes.</Notice>
              )}
              {error && <Notice tone="error">{error}</Notice>}
              {notice && <Notice tone="info">{notice}</Notice>}

              {data.agents.length > 1 && (
                <div className="form__row" style={{ flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
                  {data.agents.map((a) => {
                    const isSelected = a.agentId === snap.agentId;
                    const badgeText = !a.enabled ? 'off' : a.paused ? 'paused' : `${a.managedCount}m`;
                    return (
                      <Button
                        key={a.agentId}
                        size="sm"
                        variant={isSelected ? 'primary' : 'secondary'}
                        onClick={() => setSelectedId(a.agentId)}
                      >
                        {a.name} ({badgeText})
                      </Button>
                    );
                  })}
                </div>
              )}

              <div className="form form--card">
                <div className="rowitem">
                  <div className="rowitem__main">
                    <b>{snap.name} · Curator status</b>
                    <span>
                      {snap.state.runCount} run{snap.state.runCount === 1 ? '' : 's'} · Last run: {isoAgo(snap.state.lastRunAt)}
                      {snap.state.lastRunDurationSeconds != null ? ` (${snap.state.lastRunDurationSeconds.toFixed(1)}s)` : ''}
                      {' · '}
                      {snap.counts.managed} managed, {snap.counts.stale} stale, {snap.counts.archived} archived, {snap.backups.length} snapshot{snap.backups.length === 1 ? '' : 's'}
                    </span>
                    {snap.state.lastRunSummary && (
                      <span style={{ fontFamily: 'var(--font-mono-stack)', fontSize: 12 }}>{snap.state.lastRunSummary}</span>
                    )}
                  </div>
                  <Badge tone={statusTone}>{statusLabel}</Badge>
                  <Badge tone={snap.config.consolidate ? 'agent' : 'neutral'}>
                    {snap.config.consolidate ? 'Consolidate: On' : 'Prune only'}
                  </Badge>
                </div>

                <div className="form__row" style={{ flexWrap: 'wrap', gap: 8 }}>
                  <Button
                    size="sm"
                    icon={<Eye size={13} />}
                    busy={act.busy}
                    disabled={!data.hermesInstalled}
                    onClick={() => void triggerRun(snap, { dryRun: true })}
                  >
                    Preview (Dry run)
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    icon={<Play size={13} />}
                    busy={act.busy}
                    disabled={!data.hermesInstalled}
                    onClick={() => void triggerRun(snap, { dryRun: false, consolidate: false })}
                  >
                    Run now
                  </Button>
                  <Button
                    size="sm"
                    icon={<Sparkles size={13} />}
                    busy={act.busy}
                    disabled={!data.hermesInstalled}
                    onClick={() => void triggerRun(snap, { dryRun: false, consolidate: true })}
                  >
                    Run + Consolidate
                  </Button>
                  <Button
                    size="sm"
                    icon={snap.state.paused ? <Play size={13} /> : <Pause size={13} />}
                    busy={act.busy}
                    onClick={() => void togglePaused(snap)}
                  >
                    {snap.state.paused ? 'Resume' : 'Pause'}
                  </Button>
                  <Button
                    size="sm"
                    icon={<Save size={13} />}
                    busy={act.busy}
                    disabled={!data.hermesInstalled}
                    onClick={() => void takeBackup(snap)}
                  >
                    Take snapshot
                  </Button>
                  {snap.lastReport && (
                    <Button size="sm" variant="ghost" onClick={() => setShowReport((v) => !v)}>
                      {showReport ? 'Hide last report' : 'View last report'}
                    </Button>
                  )}
                </div>

                {outputLog && (
                  <div style={{ border: '1px solid var(--edge-soft)', padding: 10, background: 'var(--surface-base)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                      <b style={{ fontSize: 12, fontFamily: 'var(--font-mono-stack)' }}>{outputLog.title}</b>
                      <Button size="sm" variant="ghost" onClick={() => setOutputLog(null)}>Clear</Button>
                    </div>
                    <pre style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: 12, fontFamily: 'var(--font-mono-stack)', maxHeight: 240, overflow: 'auto' }}>
                      {outputLog.text}
                    </pre>
                  </div>
                )}

                {showReport && snap.lastReport && (
                  <div style={{ border: '1px solid var(--edge-soft)', padding: 10, background: 'var(--surface-base)' }}>
                    <div style={{ fontSize: 12, fontFamily: 'var(--font-mono-stack)', marginBottom: 6 }}><b>Last curator report</b></div>
                    <pre style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: 12, fontFamily: 'var(--font-mono-stack)', maxHeight: 260, overflow: 'auto' }}>
                      {snap.lastReport}
                    </pre>
                  </div>
                )}
              </div>
            </Section>

            <Section
              title={`Configuration (${snap.name})`}
              hint="Stored directly in this agent's Hermes profile config.yaml. Built-in and Hub skills are protected unless you explicitly enable pruning unused built-ins."
            >
              <div className="form form--card">
                <div className="rowitem">
                  <div className="rowitem__main">
                    <b>Enable background Curator</b>
                    <span>Runs automatically when this agent has been idle longer than the minimum idle window and the interval has elapsed.</span>
                  </div>
                  <Toggle
                    label="Enable background Curator"
                    checked={cur.enabled}
                    disabled={act.busy}
                    onChange={(v) => setDraft({ ...draft, enabled: v })}
                  />
                </div>

                <div className="rowitem">
                  <div className="rowitem__main">
                    <b>LLM consolidation pass (opt-in)</b>
                    <span>Uses the auxiliary model to merge overlapping agent-created skills into cleaner umbrella skills. Off by default (prune-only).</span>
                  </div>
                  <Toggle
                    label="LLM consolidation pass"
                    checked={cur.consolidate}
                    disabled={act.busy}
                    onChange={(v) => setDraft({ ...draft, consolidate: v })}
                  />
                </div>

                <div className="grid2">
                  <Field label="Review interval (hours)" hint="Default: 168 (7 days).">
                    <input
                      className="text-input"
                      type="number"
                      min={1}
                      max={8760}
                      value={cur.intervalHours}
                      onChange={(e) => setDraft({ ...draft, intervalHours: Number(e.target.value) })}
                    />
                  </Field>
                  <Field label="Minimum idle before run (hours)" hint="Default: 2 hours.">
                    <input
                      className="text-input"
                      type="number"
                      min={0}
                      max={168}
                      step={0.5}
                      value={cur.minIdleHours}
                      onChange={(e) => setDraft({ ...draft, minIdleHours: Number(e.target.value) })}
                    />
                  </Field>
                  <Field label="Mark stale after (days)" hint="Default: 14 days without activity.">
                    <input
                      className="text-input"
                      type="number"
                      min={1}
                      max={3650}
                      value={cur.staleAfterDays}
                      onChange={(e) => setDraft({ ...draft, staleAfterDays: Number(e.target.value) })}
                    />
                  </Field>
                  <Field label="Archive after (days)" hint="Default: 30 days. Archived skills are always recoverable.">
                    <input
                      className="text-input"
                      type="number"
                      min={1}
                      max={3650}
                      value={cur.archiveAfterDays}
                      onChange={(e) => setDraft({ ...draft, archiveAfterDays: Number(e.target.value) })}
                    />
                  </Field>
                </div>

                <div className="rowitem">
                  <div className="rowitem__main">
                    <b>Automatic rollback snapshots</b>
                    <span>Creates a tar.gz backup of skills before every mutating curator run.</span>
                  </div>
                  <Toggle
                    label="Automatic rollback snapshots"
                    checked={cur.backupEnabled}
                    disabled={act.busy}
                    onChange={(v) => setDraft({ ...draft, backupEnabled: v })}
                  />
                </div>

                <div className="grid2">
                  <Field label="Snapshots to keep" hint="Default: 2 snapshots.">
                    <input
                      className="text-input"
                      type="number"
                      min={1}
                      max={50}
                      value={cur.backupKeep}
                      onChange={(e) => setDraft({ ...draft, backupKeep: Number(e.target.value) })}
                    />
                  </Field>
                  <div className="rowitem" style={{ alignSelf: 'end', borderBottom: 'none', paddingBottom: 4 }}>
                    <div className="rowitem__main">
                      <b>Prune unused built-ins</b>
                      <span>Suppress bundled skills that are never used.</span>
                    </div>
                    <Toggle
                      label="Prune unused built-ins"
                      checked={cur.pruneBuiltins}
                      disabled={act.busy}
                      onChange={(v) => setDraft({ ...draft, pruneBuiltins: v })}
                    />
                  </div>
                </div>

                <div className="form__row" style={{ gap: 8 }}>
                  <Button variant="primary" busy={act.busy} disabled={!dirty} onClick={() => void saveConfig(snap)}>
                    Save for {snap.name}
                  </Button>
                  {data.agents.length > 1 && (
                    <ConfirmButton
                      confirm="Apply to all agents"
                      busy={act.busy}
                      onConfirm={() => void saveConfig(snap, cur, true)}
                    >
                      Apply to all agents
                    </ConfirmButton>
                  )}
                </div>
              </div>
            </Section>

            <Section
              title={`Skills (${snap.counts.total})`}
              hint="Pin skills so Curator never auto-archives them. Lock skills to prevent the agent from modifying them while keeping them readable. Adopt unmanaged custom skills to hand them to Curator."
              action={snap.counts.unmanaged > 0 && data.hermesInstalled ? (
                <ConfirmButton
                  confirm={`Adopt ${snap.counts.unmanaged} skill(s)`}
                  busy={act.busy}
                  icon={<ShieldCheck size={13} />}
                  onConfirm={() => void adoptAll(snap)}
                >
                  Adopt all unmanaged ({snap.counts.unmanaged})
                </ConfirmButton>
              ) : undefined}
            >
              <div className="form__row" style={{ flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
                <Segmented<SkillFilter>
                  label="Filter skills"
                  value={filter}
                  onChange={setFilter}
                  options={[
                    { value: 'all', label: `All (${snap.counts.total})` },
                    { value: 'managed', label: `Managed (${snap.counts.managed})` },
                    { value: 'unmanaged', label: `Unmanaged (${snap.counts.unmanaged})` },
                    { value: 'pinned', label: `Pinned (${snap.counts.pinned})` },
                    { value: 'locked', label: `Locked (${snap.counts.locked})` },
                    { value: 'archived', label: `Archived (${snap.counts.archived})` },
                  ]}
                />
                <input
                  className="text-input"
                  style={{ maxWidth: 220 }}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filter by skill name…"
                  aria-label="Filter skills by name"
                />
              </div>

              {visibleSkills.length === 0 ? (
                <Notice tone="info">No skills match this filter.</Notice>
              ) : (
                <ul className="rows">
                  {visibleSkills.slice(0, 120).map((s) => (
                    <li key={s.name} className="rowitem">
                      <div className="rowitem__main">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <b>{s.name}</b>
                          <Badge tone={skillTone(s)}>{s.state}</Badge>
                          <Badge tone="neutral">{provenanceLabel(s.provenance)}</Badge>
                          {s.unmanaged && <Badge tone="warn">unmanaged</Badge>}
                          {s.pinned && <Badge tone="agent">pinned</Badge>}
                          {s.locked && <Badge tone="warn">locked</Badge>}
                        </div>
                        <span>
                          Uses: {s.useCount} · Views: {s.viewCount} · Patches: {s.patchCount}
                          {' · '}
                          Last active: {isoAgo(s.lastActivityAt)}
                          {s.archivedAt ? ` · Archived: ${isoAgo(s.archivedAt)}` : ''}
                        </span>
                      </div>

                      <div className="autonomy-seg" style={{ flexWrap: 'wrap' }}>
                        {s.state === 'archived' ? (
                          <Button
                            size="sm"
                            variant="primary"
                            icon={<ArchiveRestore size={12} />}
                            busy={act.busy}
                            disabled={!data.hermesInstalled}
                            onClick={() => void skillAction(snap, s.name, 'restore')}
                          >
                            Restore
                          </Button>
                        ) : (
                          <>
                            <Button
                              size="sm"
                              variant={s.pinned ? 'primary' : 'ghost'}
                              icon={<Pin size={12} />}
                              busy={act.busy}
                              onClick={() => void skillAction(snap, s.name, s.pinned ? 'unpin' : 'pin')}
                            >
                              {s.pinned ? 'Unpin' : 'Pin'}
                            </Button>
                            <Button
                              size="sm"
                              variant={s.locked ? 'primary' : 'ghost'}
                              icon={s.locked ? <Unlock size={12} /> : <Lock size={12} />}
                              busy={act.busy}
                              onClick={() => void skillAction(snap, s.name, s.locked ? 'unlock' : 'lock')}
                            >
                              {s.locked ? 'Unlock' : 'Lock'}
                            </Button>
                            {s.unmanaged && (
                              <Button
                                size="sm"
                                variant="secondary"
                                busy={act.busy}
                                onClick={() => void skillAction(snap, s.name, 'adopt')}
                              >
                                Adopt
                              </Button>
                            )}
                            {s.provenance !== 'bundled' && s.provenance !== 'hub' && data.hermesInstalled && (
                              <ConfirmButton
                                confirm="Archive"
                                variant="ghost"
                                icon={<Archive size={12} />}
                                busy={act.busy}
                                onConfirm={() => void skillAction(snap, s.name, 'archive')}
                              >
                                Archive
                              </ConfirmButton>
                            )}
                          </>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {visibleSkills.length > 120 && (
                <p className="field__hint">Showing first 120 of {visibleSkills.length} matching skills. Use the search box to narrow down.</p>
              )}
            </Section>

            <Section
              title={`Rollback Snapshots (${snap.backups.length})`}
              hint="Before any mutating Curator pass, Hermes creates a tar.gz snapshot of skills. Rolling back automatically snapshots the current state first, so every rollback is itself undoable."
            >
              {snap.backups.length === 0 ? (
                <Notice tone="info">No snapshots yet. Take a manual snapshot above or run Curator to create one automatically.</Notice>
              ) : (
                <ul className="rows">
                  {snap.backups.map((b) => (
                    <li key={b.id} className="rowitem">
                      <div className="rowitem__main">
                        <b style={{ fontFamily: 'var(--font-mono-stack)' }}>{b.id}</b>
                        <span>
                          Reason: {b.reason} · {b.skillFiles} file{b.skillFiles === 1 ? '' : 's'} · {bytes(b.archiveBytes)}
                          {b.createdAt ? ` · ${isoAgo(b.createdAt)}` : ''}
                        </span>
                      </div>
                      <ConfirmButton
                        confirm="Restore snapshot"
                        icon={<RotateCcw size={12} />}
                        busy={act.busy}
                        disabled={!data.hermesInstalled}
                        onConfirm={() => void rollback(snap, { backupId: b.id }, b.id)}
                      >
                        Rollback
                      </ConfirmButton>
                    </li>
                  ))}
                </ul>
              )}
            </Section>

            <Section
              title={`Audit Ledger (${snap.ledger.length})`}
              hint="Every skill mutation by Curator, the agent, or you is recorded here and can be rolled back individually."
            >
              {snap.ledger.length === 0 ? (
                <Notice tone="info">No skill mutations recorded in the ledger yet.</Notice>
              ) : (
                <ul className="rows">
                  {snap.ledger.map((e) => (
                    <li key={e.id} className="rowitem">
                      <div className="rowitem__main">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <b>{e.action}</b>
                          <span>{e.skill}</span>
                          <Badge tone={e.actor === 'curator' ? 'agent' : 'neutral'}>{e.actor}</Badge>
                          <span style={{ fontFamily: 'var(--font-mono-stack)', fontSize: 11 }}>{e.id}</span>
                        </div>
                        <span>
                          {isoAgo(e.ts)}
                          {e.detail ? ` · ${e.detail}` : ''}
                        </span>
                      </div>
                      <ConfirmButton
                        confirm="Undo mutation"
                        variant="ghost"
                        icon={<RotateCcw size={12} />}
                        busy={act.busy}
                        disabled={!data.hermesInstalled}
                        onConfirm={() => void rollback(snap, { entryId: e.id }, `entry ${e.id}`)}
                      >
                        Undo
                      </ConfirmButton>
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          </>
        );
      }}
    </Async>
  );
}
