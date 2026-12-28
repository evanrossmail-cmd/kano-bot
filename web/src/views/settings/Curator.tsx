import { useEffect, useState } from 'react';
import { Archive, ArchiveRestore, ChevronDown, ChevronRight, Eye, Lock, MoreHorizontal, Pause, Pin, Play, RefreshCw, RotateCcw, Save, ShieldCheck, Sparkles, Unlock } from 'lucide-react';
import type {
  CuratorActionResult,
  CuratorAgentSnapshot,
  CuratorConfig,
  CuratorOverview,
  CuratorSkillAction,
  CuratorSkillInfo,
} from '@shared/types';
import { api } from '../../lib/api';
import { ago, bytes, plural } from '../../lib/format';
import { useAction, useLoad } from '../../lib/hooks';
import { Async, Badge, Button, ConfirmButton, Field, Notice, Section, Segmented, Toggle } from '../../components/ui';

type SkillFilter = 'all' | 'managed' | 'unmanaged' | 'pinned' | 'locked' | 'archived';
type CuratorTab = 'skills' | 'settings' | 'history';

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
  const [tab, setTab] = useState<CuratorTab>('skills');
  const [showMoreActions, setShowMoreActions] = useState(false);
  const [openSkill, setOpenSkill] = useState<string | null>(null);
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
    setOpenSkill(null);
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
            <Section title="Skill Curator" hint="Background skill maintenance for agent-created skills.">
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

        const historyCount = snap.backups.length + snap.ledger.length;

        return (
          <>
            {data.agents.length > 1 && (
              <div className="form__row" style={{ flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
                {data.agents.map((a) => {
                  const isSelected = a.agentId === snap.agentId;
                  const tag = !a.enabled ? ' (off)' : a.paused ? ' (paused)' : '';
                  return (
                    <Button
                      key={a.agentId}
                      size="sm"
                      variant={isSelected ? 'primary' : 'secondary'}
                      onClick={() => setSelectedId(a.agentId)}
                    >
                      {a.name}{tag}
                    </Button>
                  );
                })}
              </div>
            )}

            <div className="clean-bar">
              <div className={`status-pill${statusTone === 'warn' ? ' is-warn' : ''}`}>
                <span className="status-dot" />
                <b>{snap.name}</b>
                <Badge tone={statusTone}>{statusLabel}</Badge>
                <span className="muted">
                  {snap.state.runCount} run{snap.state.runCount === 1 ? '' : 's'} · last {isoAgo(snap.state.lastRunAt)} · {snap.counts.managed} managed · {snap.counts.stale} stale · {snap.counts.archived} archived
                </span>
              </div>
              <div className="rowitem__actions">
                <Button
                  size="sm"
                  variant="primary"
                  icon={<Play size={12} />}
                  busy={act.busy}
                  disabled={!data.hermesInstalled}
                  onClick={() => void triggerRun(snap, { dryRun: false, consolidate: false })}
                >
                  Run now
                </Button>
                <Button
                  size="sm"
                  icon={snap.state.paused ? <Play size={12} /> : <Pause size={12} />}
                  busy={act.busy}
                  onClick={() => void togglePaused(snap)}
                >
                  {snap.state.paused ? 'Resume' : 'Pause'}
                </Button>
                <Button
                  size="sm"
                  variant={showMoreActions ? 'secondary' : 'ghost'}
                  icon={<MoreHorizontal size={13} />}
                  onClick={() => setShowMoreActions((v) => !v)}
                  aria-label="More curator actions"
                >
                  More
                </Button>
                <Button size="sm" variant="ghost" icon={<RefreshCw size={12} />} onClick={overview.reload} aria-label="Refresh curator" />
              </div>
            </div>

            {showMoreActions && (
              <div className="clean-composer">
                <div className="form__row" style={{ flexWrap: 'wrap', gap: 8 }}>
                  <Button
                    size="sm"
                    icon={<Eye size={12} />}
                    busy={act.busy}
                    disabled={!data.hermesInstalled}
                    onClick={() => void triggerRun(snap, { dryRun: true })}
                  >
                    Dry run preview
                  </Button>
                  <Button
                    size="sm"
                    icon={<Sparkles size={12} />}
                    busy={act.busy}
                    disabled={!data.hermesInstalled}
                    onClick={() => void triggerRun(snap, { dryRun: false, consolidate: true })}
                  >
                    Run + Consolidate
                  </Button>
                  <Button
                    size="sm"
                    icon={<Save size={12} />}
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
                {snap.state.lastRunSummary && (
                  <div className="compact-row__meta" style={{ fontFamily: 'var(--font-mono-stack)' }}>
                    Last summary: {snap.state.lastRunSummary}
                  </div>
                )}
              </div>
            )}

            {!data.hermesInstalled && (
              <Notice tone="warn">Hermes is not installed on this machine. Runs, snapshots, and rollbacks require Hermes.</Notice>
            )}
            {error && <Notice tone="error">{error}</Notice>}
            {notice && <Notice tone="info">{notice}</Notice>}

            {outputLog && (
              <div className="clean-composer">
                <div className="clean-bar" style={{ marginBottom: 6 }}>
                  <b style={{ fontSize: 12, fontFamily: 'var(--font-mono-stack)' }}>{outputLog.title}</b>
                  <Button size="sm" variant="ghost" onClick={() => setOutputLog(null)}>Clear</Button>
                </div>
                <pre style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: 12, fontFamily: 'var(--font-mono-stack)', maxHeight: 220, overflow: 'auto' }}>
                  {outputLog.text}
                </pre>
              </div>
            )}

            {showReport && snap.lastReport && (
              <div className="clean-composer">
                <div className="clean-bar" style={{ marginBottom: 6 }}>
                  <b style={{ fontSize: 12, fontFamily: 'var(--font-mono-stack)' }}>Last curator report</b>
                  <Button size="sm" variant="ghost" onClick={() => setShowReport(false)}>Hide</Button>
                </div>
                <pre style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: 12, fontFamily: 'var(--font-mono-stack)', maxHeight: 240, overflow: 'auto' }}>
                  {snap.lastReport}
                </pre>
              </div>
            )}

            <div className="clean-bar" style={{ marginTop: 10 }}>
              <div className="autonomy-seg" role="tablist" aria-label="Curator sections">
                <button type="button" role="tab" aria-selected={tab === 'skills'} className={`autonomy-seg__btn${tab === 'skills' ? ' is-on' : ''}`} onClick={() => setTab('skills')}>
                  Skills ({snap.counts.total})
                </button>
                <button type="button" role="tab" aria-selected={tab === 'settings'} className={`autonomy-seg__btn${tab === 'settings' ? ' is-on' : ''}`} onClick={() => setTab('settings')}>
                  Settings{dirty ? ' •' : ''}
                </button>
                <button type="button" role="tab" aria-selected={tab === 'history'} className={`autonomy-seg__btn${tab === 'history' ? ' is-on' : ''}`} onClick={() => setTab('history')}>
                  Snapshots &amp; Ledger ({historyCount})
                </button>
              </div>
            </div>

            {tab === 'skills' && (
              <Section
                title={`Skills (${snap.counts.total})`}
                hint="Pin to prevent auto-archiving. Lock to keep read-only. Adopt unmanaged custom skills."
                action={snap.counts.unmanaged > 0 && data.hermesInstalled ? (
                  <ConfirmButton
                    confirm={`Adopt ${plural(snap.counts.unmanaged, 'skill')}`}
                    busy={act.busy}
                    icon={<ShieldCheck size={13} />}
                    onConfirm={() => void adoptAll(snap)}
                  >
                    Adopt all ({snap.counts.unmanaged})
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
                    style={{ flex: '1 1 210px', maxWidth: 320 }}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Filter by skill name…"
                    aria-label="Filter skills by name"
                  />
                </div>

                {visibleSkills.length === 0 ? (
                  <Notice tone="info">No skills match this filter.</Notice>
                ) : (
                  <ul className="compact-list">
                    {visibleSkills.slice(0, 120).map((s) => {
                      const isOpen = openSkill === s.name;
                      const flags = [s.pinned && 'pinned', s.locked && 'locked', s.unmanaged && 'unmanaged'].filter(Boolean) as string[];
                      return (
                        <li key={s.name} className="compact-row">
                          <div
                            className="compact-row__head compact-row__head--clickable"
                            onClick={() => setOpenSkill(isOpen ? null : s.name)}
                          >
                            <div className="compact-row__main">
                              <div className="compact-row__title">
                                {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                                <b>{s.name}</b>
                                <Badge tone={skillTone(s)}>{s.state}</Badge>
                                {flags.length > 0 && <Badge tone={s.pinned ? 'agent' : 'warn'}>{flags.join(' · ')}</Badge>}
                              </div>
                              <div className="compact-row__meta">
                                {provenanceLabel(s.provenance)} · {s.useCount} uses · {s.viewCount} views · {s.patchCount} patches · active {isoAgo(s.lastActivityAt)}
                                {s.archivedAt ? ` · archived ${isoAgo(s.archivedAt)}` : ''}
                              </div>
                            </div>
                            <div className="compact-row__right" onClick={(e) => e.stopPropagation()}>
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
                                <Button size="sm" variant="ghost" onClick={() => setOpenSkill(isOpen ? null : s.name)}>
                                  {isOpen ? 'Done' : 'Manage'}
                                </Button>
                              )}
                            </div>
                          </div>

                          {isOpen && s.state !== 'archived' && (
                            <div className="compact-row__drawer">
                              <div className="form__row" style={{ flexWrap: 'wrap', gap: 6 }}>
                                <Button
                                  size="sm"
                                  variant={s.pinned ? 'primary' : 'secondary'}
                                  icon={<Pin size={12} />}
                                  busy={act.busy}
                                  onClick={() => void skillAction(snap, s.name, s.pinned ? 'unpin' : 'pin')}
                                >
                                  {s.pinned ? 'Unpin' : 'Pin'}
                                </Button>
                                <Button
                                  size="sm"
                                  variant={s.locked ? 'primary' : 'secondary'}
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
                              </div>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
                {visibleSkills.length > 120 && (
                  <p className="field__hint">Showing first 120 of {visibleSkills.length} matching skills. Search to narrow down.</p>
                )}
              </Section>
            )}

            {tab === 'settings' && (
              <Section
                title={`Configuration (${snap.name})`}
                hint="Stored in this agent's Hermes profile config.yaml. Built-in and Hub skills stay protected unless enabled."
              >
                <div className="form form--card">
                  <div className="rowitem">
                    <div className="rowitem__main">
                      <b>Enable background Curator</b>
                      <span>Runs automatically when idle longer than the minimum window and interval has elapsed.</span>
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
                      <b>LLM consolidation pass</b>
                      <span>Opt-in. Merges overlapping agent-created skills using the auxiliary model.</span>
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
                    <Field label="Mark stale after (days)" hint="Default: 14 days.">
                      <input
                        className="text-input"
                        type="number"
                        min={1}
                        max={3650}
                        value={cur.staleAfterDays}
                        onChange={(e) => setDraft({ ...draft, staleAfterDays: Number(e.target.value) })}
                      />
                    </Field>
                    <Field label="Archive after (days)" hint="Default: 30 days. Always recoverable.">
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
                      <span>Creates a tar.gz backup before every mutating curator run.</span>
                    </div>
                    <Toggle
                      label="Automatic rollback snapshots"
                      checked={cur.backupEnabled}
                      disabled={act.busy}
                      onChange={(v) => setDraft({ ...draft, backupEnabled: v })}
                    />
                  </div>

                  <div className="grid2">
                    <Field label="Snapshots to keep" hint="Default: 2.">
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
                    <Button variant="primary" size="sm" busy={act.busy} disabled={!dirty} onClick={() => void saveConfig(snap)}>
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
            )}

            {tab === 'history' && (
              <>
                <Section
                  title={`Rollback snapshots (${snap.backups.length})`}
                  hint="Created automatically before mutating passes. Rolling back snapshots the current state first."
                  action={
                    <Button size="sm" icon={<Save size={12} />} busy={act.busy} disabled={!data.hermesInstalled} onClick={() => void takeBackup(snap)}>
                      Take snapshot
                    </Button>
                  }
                >
                  {snap.backups.length === 0 ? (
                    <Notice tone="info">No snapshots yet.</Notice>
                  ) : (
                    <ul className="compact-list">
                      {snap.backups.map((b) => (
                        <li key={b.id} className="compact-row">
                          <div className="compact-row__head">
                            <div className="compact-row__main">
                              <div className="compact-row__title">
                                <b style={{ fontFamily: 'var(--font-mono-stack)' }}>{b.id}</b>
                              </div>
                              <div className="compact-row__meta">
                                {b.reason} · {b.skillFiles} file{b.skillFiles === 1 ? '' : 's'} · {bytes(b.archiveBytes)}
                                {b.createdAt ? ` · ${isoAgo(b.createdAt)}` : ''}
                              </div>
                            </div>
                            <div className="compact-row__right">
                              <ConfirmButton
                                confirm="Restore snapshot"
                                icon={<RotateCcw size={12} />}
                                busy={act.busy}
                                disabled={!data.hermesInstalled}
                                onConfirm={() => void rollback(snap, { backupId: b.id }, b.id)}
                              >
                                Rollback
                              </ConfirmButton>
                            </div>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </Section>

                <Section
                  title={`Audit ledger (${snap.ledger.length})`}
                  hint="Every skill mutation recorded with single-entry undo."
                >
                  {snap.ledger.length === 0 ? (
                    <Notice tone="info">No skill mutations recorded yet.</Notice>
                  ) : (
                    <ul className="compact-list">
                      {snap.ledger.map((e) => (
                        <li key={e.id} className="compact-row">
                          <div className="compact-row__head">
                            <div className="compact-row__main">
                              <div className="compact-row__title">
                                <b>{e.action}</b>
                                <span>{e.skill}</span>
                                <Badge tone={e.actor === 'curator' ? 'agent' : 'neutral'}>{e.actor}</Badge>
                              </div>
                              <div className="compact-row__meta">
                                <code>{e.id}</code> · {isoAgo(e.ts)}
                                {e.detail ? ` · ${e.detail}` : ''}
                              </div>
                            </div>
                            <div className="compact-row__right">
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
                            </div>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </Section>
              </>
            )}
          </>
        );
      }}
    </Async>
  );
}

