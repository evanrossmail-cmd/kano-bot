import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { hermes, hermesInstalled } from './hermes/cli.js';
import { profileDir } from './hermes/client.js';
import { hub } from './lib/hub.js';
import { log } from './lib/log.js';
import type {
  CuratorActionResult,
  CuratorAgentSnapshot,
  CuratorAgentSummary,
  CuratorBackupInfo,
  CuratorConfig,
  CuratorCounts,
  CuratorLedgerEntry,
  CuratorOverview,
  CuratorSkillAction,
  CuratorSkillInfo,
  CuratorSkillLifecycle,
  CuratorSkillProvenance,
  CuratorState,
} from './types.js';

export interface CuratorAgentRef {
  id: string;
  name: string;
  profile: string;
}

export const DEFAULT_CURATOR_CONFIG: CuratorConfig = {
  enabled: true,
  intervalHours: 168,
  minIdleHours: 2,
  staleAfterDays: 14,
  archiveAfterDays: 30,
  consolidate: false,
  pruneBuiltins: false,
  backupEnabled: true,
  backupKeep: 2,
};

export const VALID_SKILL_ACTIONS: readonly CuratorSkillAction[] = [
  'pin', 'unpin', 'lock', 'unlock', 'adopt', 'archive', 'restore',
];

const SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const BACKUP_ID_RE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z(?:-\d{2})?$/;
const LEDGER_ID_RE = /^[a-f0-9]{6,32}$/i;

const EXCLUDED_SCAN_DIRS = new Set([
  '.archive',
  '.curator_backups',
  '.hub',
  '.locks',
  '.git',
  'node_modules',
  'venv',
  '.venv',
  '__pycache__',
]);

export function isValidSkillName(name: string): boolean {
  return SKILL_NAME_RE.test(name) && !name.includes('..');
}

export function isValidBackupId(id: string): boolean {
  return BACKUP_ID_RE.test(id);
}

export function isValidLedgerEntryId(id: string): boolean {
  return LEDGER_ID_RE.test(id);
}

export function cleanHermesOutput(stdout: string, stderr: string): string {
  const combined = `${stdout ?? ''}${stderr ? (stdout ? '\n' : '') + stderr : ''}`;
  return combined
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    .split('\n')
    .filter((line) => !/^\s*Command helper: helper output was not a KEY=VALUE map; nothing to apply\s*$/i.test(line))
    .join('\n')
    .trim();
}

function skillsDir(profile: string): string {
  return path.join(profileDir(profile), 'skills');
}

function readJsonFile<T>(file: string, fallback: T): T {
  try {
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.kano-tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function readYamlFile(file: string): Record<string, any> {
  try {
    const parsed = YAML.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeYamlAtomic(file: string, doc: Record<string, any>): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.kano-tmp`;
  fs.writeFileSync(tmp, YAML.stringify(doc), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function boundedInt(v: unknown, fallback: number, min: number, max: number): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  if (!Number.isFinite(n)) return fallback;
  const rounded = Math.round(n);
  if (rounded < min) return fallback;
  return Math.min(max, rounded);
}

function boundedFloat(v: unknown, fallback: number, min: number, max: number): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  if (!Number.isFinite(n) || n < min) return fallback;
  return Math.min(max, Math.round(n * 100) / 100);
}

function clampInt(v: unknown, fallback: number, min: number, max: number): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function clampFloat(v: unknown, fallback: number, min: number, max: number): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n * 100) / 100));
}

export function readCuratorConfig(profile: string): CuratorConfig {
  const doc = readYamlFile(path.join(profileDir(profile), 'config.yaml'));
  const raw = doc.curator && typeof doc.curator === 'object' ? doc.curator : {};
  const backup = raw.backup && typeof raw.backup === 'object' ? raw.backup : {};
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_CURATOR_CONFIG.enabled,
    intervalHours: boundedInt(raw.interval_hours, DEFAULT_CURATOR_CONFIG.intervalHours, 1, 8760),
    minIdleHours: boundedFloat(raw.min_idle_hours, DEFAULT_CURATOR_CONFIG.minIdleHours, 0, 168),
    staleAfterDays: boundedInt(raw.stale_after_days, DEFAULT_CURATOR_CONFIG.staleAfterDays, 1, 3650),
    archiveAfterDays: boundedInt(raw.archive_after_days, DEFAULT_CURATOR_CONFIG.archiveAfterDays, 1, 3650),
    consolidate: typeof raw.consolidate === 'boolean' ? raw.consolidate : DEFAULT_CURATOR_CONFIG.consolidate,
    pruneBuiltins: typeof raw.prune_builtins === 'boolean' ? raw.prune_builtins : DEFAULT_CURATOR_CONFIG.pruneBuiltins,
    backupEnabled: typeof backup.enabled === 'boolean' ? backup.enabled : DEFAULT_CURATOR_CONFIG.backupEnabled,
    backupKeep: boundedInt(backup.keep, DEFAULT_CURATOR_CONFIG.backupKeep, 1, 50),
  };
}

export function writeCuratorConfig(profile: string, patch: Partial<CuratorConfig>): CuratorConfig {
  const file = path.join(profileDir(profile), 'config.yaml');
  const current = readCuratorConfig(profile);
  const next: CuratorConfig = {
    enabled: typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
    intervalHours: patch.intervalHours !== undefined ? clampInt(patch.intervalHours, current.intervalHours, 1, 8760) : current.intervalHours,
    minIdleHours: patch.minIdleHours !== undefined ? clampFloat(patch.minIdleHours, current.minIdleHours, 0, 168) : current.minIdleHours,
    staleAfterDays: patch.staleAfterDays !== undefined ? clampInt(patch.staleAfterDays, current.staleAfterDays, 1, 3650) : current.staleAfterDays,
    archiveAfterDays: patch.archiveAfterDays !== undefined ? clampInt(patch.archiveAfterDays, current.archiveAfterDays, 1, 3650) : current.archiveAfterDays,
    consolidate: typeof patch.consolidate === 'boolean' ? patch.consolidate : current.consolidate,
    pruneBuiltins: typeof patch.pruneBuiltins === 'boolean' ? patch.pruneBuiltins : current.pruneBuiltins,
    backupEnabled: typeof patch.backupEnabled === 'boolean' ? patch.backupEnabled : current.backupEnabled,
    backupKeep: patch.backupKeep !== undefined ? clampInt(patch.backupKeep, current.backupKeep, 1, 50) : current.backupKeep,
  };
  // The file also holds the agent's model and tools: one that cannot be read must not be replaced by these settings alone.
  if (fs.existsSync(file)) {
    try { YAML.parse(fs.readFileSync(file, 'utf8')); } catch (e: any) { throw new Error(`${file} cannot be read, so nothing was changed: ${String(e?.message ?? e).split('\n')[0]}`); }
  }
  const doc = readYamlFile(file);
  const existingCurator = doc.curator && typeof doc.curator === 'object' && !Array.isArray(doc.curator) ? { ...doc.curator } : {};
  const existingBackup = existingCurator.backup && typeof existingCurator.backup === 'object' && !Array.isArray(existingCurator.backup)
    ? { ...existingCurator.backup }
    : {};
  doc.curator = {
    ...existingCurator,
    enabled: next.enabled,
    interval_hours: next.intervalHours,
    min_idle_hours: next.minIdleHours,
    stale_after_days: next.staleAfterDays,
    archive_after_days: next.archiveAfterDays,
    consolidate: next.consolidate,
    prune_builtins: next.pruneBuiltins,
    backup: {
      ...existingBackup,
      enabled: next.backupEnabled,
      keep: next.backupKeep,
    },
  };
  writeYamlAtomic(file, doc);
  return next;
}

export function readCuratorState(profile: string): CuratorState {
  const raw = readJsonFile<Record<string, any>>(path.join(skillsDir(profile), '.curator_state'), {});
  return {
    lastRunAt: typeof raw.last_run_at === 'string' && raw.last_run_at ? raw.last_run_at : null,
    lastRunDurationSeconds: typeof raw.last_run_duration_seconds === 'number' && Number.isFinite(raw.last_run_duration_seconds) ? raw.last_run_duration_seconds : null,
    lastRunSummary: typeof raw.last_run_summary === 'string' && raw.last_run_summary ? raw.last_run_summary : null,
    lastReportPath: typeof raw.last_report_path === 'string' && raw.last_report_path ? raw.last_report_path : null,
    paused: Boolean(raw.paused),
    runCount: typeof raw.run_count === 'number' && Number.isFinite(raw.run_count) ? Math.max(0, Math.round(raw.run_count)) : 0,
  };
}

function readSkillFrontmatterName(skillMdPath: string, fallback: string): string {
  try {
    const raw = fs.readFileSync(skillMdPath, 'utf8').replace(/^\uFEFF/, '').slice(0, 4000);
    const lines = raw.split(/\r?\n/).map((l) => l.trim());
    const start = lines.indexOf('---');
    if (start < 0) return fallback;
    const rest = lines.slice(start + 1);
    const end = rest.indexOf('---');
    const block = end >= 0 ? rest.slice(0, end) : rest;
    for (const line of block) {
      if (line.startsWith('name:')) {
        const val = line.slice(5).trim().replace(/^["']|["']$/g, '');
        if (val) return val;
      }
    }
  } catch { /* ignore unreadable SKILL.md */ }
  return fallback;
}

function readBundledNames(sDir: string): Set<string> {
  const out = new Set<string>();
  for (const file of ['.bundled_manifest', '.curator_suppressed']) {
    try {
      const text = fs.readFileSync(path.join(sDir, file), 'utf8').replace(/^\uFEFF/, '');
      for (const line of text.split(/\r?\n/)) {
        const name = line.split(':', 1)[0].trim();
        if (name && !name.startsWith('#')) out.add(name);
      }
    } catch { /* missing file is fine */ }
  }
  return out;
}

function readHubNames(sDir: string): Set<string> {
  const out = new Set<string>();
  const lock = readJsonFile<Record<string, any>>(path.join(sDir, '.hub', 'lock.json'), {});
  const installed = lock.installed && typeof lock.installed === 'object' ? lock.installed : lock;
  for (const [key, entry] of Object.entries(installed)) {
    if (!entry || typeof entry !== 'object') continue;
    if (key) out.add(key);
    const name = typeof (entry as any).name === 'string' ? (entry as any).name.trim() : '';
    if (name) out.add(name);
    const installPath = typeof (entry as any).install_path === 'string' ? (entry as any).install_path : '';
    if (installPath) {
      const md = path.join(sDir, installPath, 'SKILL.md');
      if (fs.existsSync(md)) out.add(readSkillFrontmatterName(md, path.basename(installPath)));
    }
  }
  return out;
}

function scanLiveSkills(sDir: string): Map<string, string> {
  const found = new Map<string, string>();
  if (!fs.existsSync(sDir)) return found;
  const walk = (dir: string, depth: number) => {
    if (depth > 4) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      if (ent.name.startsWith('.') || EXCLUDED_SCAN_DIRS.has(ent.name)) continue;
      const full = path.join(dir, ent.name);
      const md = path.join(full, 'SKILL.md');
      if (fs.existsSync(md)) {
        const name = readSkillFrontmatterName(md, ent.name);
        if (!found.has(name)) found.set(name, full);
      } else {
        walk(full, depth + 1);
      }
    }
  };
  walk(sDir, 0);
  return found;
}

function listArchivedNames(sDir: string): Set<string> {
  const out = new Set<string>();
  const archDir = path.join(sDir, '.archive');
  try {
    for (const ent of fs.readdirSync(archDir, { withFileTypes: true })) {
      if (ent.isDirectory() && !ent.name.startsWith('.')) out.add(ent.name);
    }
  } catch { /* no archive dir */ }
  return out;
}

function latestActivityIso(rec: Record<string, any> | undefined): string | null {
  if (!rec) return null;
  let bestMs = -Infinity;
  let bestIso: string | null = null;
  for (const key of ['last_used_at', 'last_viewed_at', 'last_patched_at']) {
    const raw = rec[key];
    if (typeof raw !== 'string' || !raw) continue;
    const ms = Date.parse(raw);
    if (Number.isFinite(ms) && ms > bestMs) {
      bestMs = ms;
      bestIso = raw;
    }
  }
  return bestIso;
}

function nonNegInt(v: unknown): number {
  if (typeof v === 'boolean') return 0;
  const n = Number(v ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export function readCuratorSkills(profile: string): CuratorSkillInfo[] {
  const sDir = skillsDir(profile);
  const bundled = readBundledNames(sDir);
  const hubInstalled = readHubNames(sDir);
  const live = scanLiveSkills(sDir);
  const archived = listArchivedNames(sDir);
  const usage = readJsonFile<Record<string, Record<string, any>>>(path.join(sDir, '.usage.json'), {});

  const allNames = new Set<string>([
    ...live.keys(),
    ...archived,
    ...Object.keys(usage),
  ]);

  const list: CuratorSkillInfo[] = [];
  for (const name of allNames) {
    if (!name || name.startsWith('.')) continue;
    const rec = usage[name];
    const isArchived = archived.has(name) || rec?.state === 'archived';
    const isLive = live.has(name);
    if (!isLive && !isArchived && !rec) continue;

    const isBundled = bundled.has(name);
    const isHub = !isBundled && hubInstalled.has(name);
    const createdBy = typeof rec?.created_by === 'string' ? rec.created_by : null;
    const managed = createdBy === 'agent' && !isBundled && !isHub;

    let provenance: CuratorSkillProvenance;
    if (isBundled) provenance = 'bundled';
    else if (isHub) provenance = 'hub';
    else if (managed) provenance = 'agent';
    else provenance = 'external';

    const unmanaged = isLive && !isArchived && !isBundled && !isHub && !managed;
    let state: CuratorSkillLifecycle = 'active';
    if (isArchived) state = 'archived';
    else if (rec?.state === 'stale') state = 'stale';

    const useCount = nonNegInt(rec?.use_count);
    const viewCount = nonNegInt(rec?.view_count);
    const patchCount = nonNegInt(rec?.patch_count);

    list.push({
      name,
      provenance,
      managed,
      unmanaged,
      state,
      pinned: Boolean(rec?.pinned),
      locked: Boolean(rec?.locked),
      useCount,
      viewCount,
      patchCount,
      activityCount: useCount + viewCount + patchCount,
      lastActivityAt: latestActivityIso(rec),
      createdAt: typeof rec?.created_at === 'string' && rec.created_at ? rec.created_at : null,
      archivedAt: typeof rec?.archived_at === 'string' && rec.archived_at ? rec.archived_at : null,
    });
  }

  // Sort: managed/unmanaged/archived/pinned/locked first, then by activity descending, then name.
  const rank = (s: CuratorSkillInfo): number => {
    if (s.state === 'archived') return 3;
    if (s.managed) return 0;
    if (s.unmanaged) return 1;
    if (s.pinned || s.locked || s.activityCount > 0) return 2;
    return 4;
  };
  list.sort((a, b) => {
    const r = rank(a) - rank(b);
    if (r !== 0) return r;
    if (b.activityCount !== a.activityCount) return b.activityCount - a.activityCount;
    return a.name.localeCompare(b.name);
  });
  return list;
}

export function readCuratorBackups(profile: string): CuratorBackupInfo[] {
  const bDir = path.join(skillsDir(profile), '.curator_backups');
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(bDir, { withFileTypes: true }); } catch { return []; }
  const out: CuratorBackupInfo[] = [];
  for (const ent of entries) {
    if (!ent.isDirectory() || !BACKUP_ID_RE.test(ent.name)) continue;
    const snapDir = path.join(bDir, ent.name);
    const archivePath = path.join(snapDir, 'skills.tar.gz');
    if (!fs.existsSync(archivePath)) continue;
    const manifest = readJsonFile<Record<string, any>>(path.join(snapDir, 'manifest.json'), {});
    let archiveBytes = nonNegInt(manifest.archive_bytes);
    if (!archiveBytes) {
      try { archiveBytes = fs.statSync(archivePath).size; } catch { archiveBytes = 0; }
    }
    out.push({
      id: ent.name,
      reason: typeof manifest.reason === 'string' && manifest.reason ? manifest.reason : 'snapshot',
      createdAt: typeof manifest.created_at === 'string' && manifest.created_at ? manifest.created_at : null,
      archiveBytes,
      skillFiles: nonNegInt(manifest.skill_files),
    });
  }
  out.sort((a, b) => b.id.localeCompare(a.id));
  return out;
}

export function readCuratorLedger(profile: string, limit = 40): CuratorLedgerEntry[] {
  const file = path.join(skillsDir(profile), '.curator_ledger.jsonl');
  let raw = '';
  try {
    raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  } catch {
    return [];
  }
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const out: CuratorLedgerEntry[] = [];
  for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
    try {
      const row = JSON.parse(lines[i]);
      if (!row || typeof row !== 'object') continue;
      const id = typeof row.id === 'string' ? row.id : '';
      if (!id) continue;
      const ev = row.evidence && typeof row.evidence === 'object' ? row.evidence : null;
      const detail = typeof ev?.reason === 'string'
        ? ev.reason
        : typeof ev?.note === 'string'
          ? ev.note
          : typeof ev?.summary === 'string'
            ? ev.summary
            : null;
      out.push({
        id,
        ts: typeof row.ts === 'string' ? row.ts : '',
        actor: typeof row.actor === 'string' ? row.actor : 'unknown',
        action: typeof row.action === 'string' ? row.action : 'update',
        skill: typeof row.skill === 'string' ? row.skill : '',
        detail,
      });
    } catch { /* skip malformed line */ }
  }
  return out;
}

export function readLastReport(profile: string, reportPath: string | null): string | null {
  if (!reportPath) return null;
  const pRoot = path.resolve(profileDir(profile));
  const resolved = path.resolve(reportPath);
  if (!resolved.startsWith(pRoot + path.sep)) return null;
  try {
    const st = fs.statSync(resolved);
    if (!st.isFile()) return null;
    return fs.readFileSync(resolved, 'utf8').slice(0, 16_000).trim() || null;
  } catch {
    return null;
  }
}

export function computeCounts(skills: CuratorSkillInfo[]): CuratorCounts {
  const counts: CuratorCounts = {
    total: skills.length,
    managed: 0,
    active: 0,
    stale: 0,
    archived: 0,
    pinned: 0,
    locked: 0,
    unmanaged: 0,
    bundled: 0,
    hub: 0,
  };
  for (const s of skills) {
    if (s.managed) counts.managed++;
    if (s.unmanaged) counts.unmanaged++;
    if (s.state === 'active') counts.active++;
    else if (s.state === 'stale') counts.stale++;
    else if (s.state === 'archived') counts.archived++;
    if (s.pinned) counts.pinned++;
    if (s.locked) counts.locked++;
    if (s.provenance === 'bundled') counts.bundled++;
    if (s.provenance === 'hub') counts.hub++;
  }
  return counts;
}

export function getAgentCuratorSnapshot(agent: CuratorAgentRef, opts: { includeDetails?: boolean } = {}): CuratorAgentSnapshot {
  const includeDetails = opts.includeDetails !== false;
  const cfg = readCuratorConfig(agent.profile);
  const state = readCuratorState(agent.profile);
  const skills = readCuratorSkills(agent.profile);
  const backups = readCuratorBackups(agent.profile);
  const ledger = includeDetails ? readCuratorLedger(agent.profile, 40) : [];
  const counts = computeCounts(skills);
  const lastReport = includeDetails ? readLastReport(agent.profile, state.lastReportPath) : null;
  return {
    agentId: agent.id,
    name: agent.name,
    profile: agent.profile,
    hermesInstalled: hermesInstalled(),
    config: cfg,
    state,
    counts,
    skills,
    backups,
    ledger,
    lastReport,
  };
}

export function getCuratorOverview(
  agents: CuratorAgentRef[],
  selectedAgentId?: string | null,
): CuratorOverview {
  const summaries: CuratorAgentSummary[] = [];
  let selected: CuratorAgentSnapshot | null = null;
  const targetId = selectedAgentId && agents.some((a) => a.id === selectedAgentId)
    ? selectedAgentId
    : agents[0]?.id ?? null;

  for (const a of agents) {
    const isTarget = a.id === targetId;
    const snap = getAgentCuratorSnapshot(a, { includeDetails: isTarget });
    summaries.push({
      agentId: snap.agentId,
      name: snap.name,
      profile: snap.profile,
      enabled: snap.config.enabled,
      paused: snap.state.paused,
      consolidate: snap.config.consolidate,
      runCount: snap.state.runCount,
      lastRunAt: snap.state.lastRunAt,
      lastRunSummary: snap.state.lastRunSummary,
      managedCount: snap.counts.managed,
      staleCount: snap.counts.stale,
      pinnedCount: snap.counts.pinned,
      lockedCount: snap.counts.locked,
      unmanagedCount: snap.counts.unmanaged,
      archivedCount: snap.counts.archived,
      backupCount: snap.backups.length,
    });
    if (isTarget) selected = snap;
  }

  return {
    hermesInstalled: hermesInstalled(),
    agents: summaries,
    selected,
  };
}

function emitCuratorChanged(agentId?: string) {
  hub.emit({ type: 'changed', what: 'curator', ...(agentId ? { agentId } : {}) });
}

export function updateAgentCuratorConfig(
  agent: CuratorAgentRef,
  patch: Partial<CuratorConfig>,
): CuratorAgentSnapshot {
  writeCuratorConfig(agent.profile, patch);
  emitCuratorChanged(agent.id);
  return getAgentCuratorSnapshot(agent);
}

export function updateAllCuratorConfig(
  agents: CuratorAgentRef[],
  patch: Partial<CuratorConfig>,
): void {
  const failed: string[] = [];
  // One agent whose file cannot be read must not keep the others from changing.
  for (const a of agents) {
    try { writeCuratorConfig(a.profile, patch); } catch (e: any) { failed.push(`${a.name}: ${e?.message ?? e}`); }
  }
  emitCuratorChanged();
  if (failed.length) throw new Error(`Saved for ${agents.length - failed.length} of ${agents.length} agents. ${failed.join(' ')}`);
}

export async function setAgentCuratorPaused(
  agent: CuratorAgentRef,
  paused: boolean,
): Promise<CuratorActionResult> {
  if (hermesInstalled()) {
    const r = await hermes(['curator', paused ? 'pause' : 'resume'], { profile: agent.profile, timeoutMs: 30_000 });
    const output = cleanHermesOutput(r.stdout, r.stderr);
    emitCuratorChanged(agent.id);
    return { ok: r.code === 0, output: output || (paused ? 'Curator paused.' : 'Curator resumed.'), snapshot: getAgentCuratorSnapshot(agent) };
  }
  const statePath = path.join(skillsDir(agent.profile), '.curator_state');
  const prev = readJsonFile<Record<string, any>>(statePath, {});
  writeJsonAtomic(statePath, { ...prev, paused: Boolean(paused) });
  emitCuratorChanged(agent.id);
  return {
    ok: true,
    output: paused ? 'Curator paused.' : 'Curator resumed.',
    snapshot: getAgentCuratorSnapshot(agent),
  };
}

export async function runAgentCurator(
  agent: CuratorAgentRef,
  opts: { dryRun?: boolean; consolidate?: boolean } = {},
): Promise<CuratorActionResult> {
  if (!hermesInstalled()) {
    throw new Error('Hermes is not installed. Install Hermes first to run Curator.');
  }
  const args = ['curator', 'run', '--sync'];
  if (opts.dryRun) args.push('--dry-run');
  if (opts.consolidate) args.push('--consolidate');
  log.info('curator', `running ${args.join(' ')} for ${agent.profile}`);
  const r = await hermes(args, { profile: agent.profile, timeoutMs: 240_000 });
  const output = cleanHermesOutput(r.stdout, r.stderr);
  emitCuratorChanged(agent.id);
  return {
    ok: r.code === 0,
    output: output || (r.code === 0 ? 'Curator finished with no output.' : `Curator exited with code ${r.code}.`),
    snapshot: getAgentCuratorSnapshot(agent),
  };
}

export async function backupAgentSkills(
  agent: CuratorAgentRef,
  reason?: string,
): Promise<CuratorActionResult> {
  if (!hermesInstalled()) {
    throw new Error('Hermes is not installed. Install Hermes first to create a backup.');
  }
  const args = ['curator', 'backup'];
  const cleanReason = (reason ?? '').replace(/[\r\n]/g, ' ').trim().slice(0, 80);
  if (cleanReason && !cleanReason.startsWith('-')) args.push('--reason', cleanReason);
  const r = await hermes(args, { profile: agent.profile, timeoutMs: 120_000 });
  const output = cleanHermesOutput(r.stdout, r.stderr);
  emitCuratorChanged(agent.id);
  return {
    ok: r.code === 0,
    output: output || (r.code === 0 ? 'Snapshot created.' : `Backup failed (code ${r.code}).`),
    snapshot: getAgentCuratorSnapshot(agent),
  };
}

export async function rollbackAgentCurator(
  agent: CuratorAgentRef,
  opts: { backupId?: string; entryId?: string },
): Promise<CuratorActionResult> {
  if (!hermesInstalled()) {
    throw new Error('Hermes is not installed. Install Hermes first to roll back.');
  }
  const args = ['curator', 'rollback', '-y'];
  if (opts.entryId) {
    if (!isValidLedgerEntryId(opts.entryId)) throw new Error('Invalid ledger entry id.');
    args.push(opts.entryId);
  } else if (opts.backupId) {
    if (!isValidBackupId(opts.backupId)) throw new Error('Invalid backup snapshot id.');
    args.push('--id', opts.backupId);
  } else {
    throw new Error('Provide either a backupId or an entryId to roll back.');
  }
  log.info('curator', `rollback ${args.join(' ')} for ${agent.profile}`);
  const r = await hermes(args, { profile: agent.profile, timeoutMs: 120_000 });
  const output = cleanHermesOutput(r.stdout, r.stderr);
  emitCuratorChanged(agent.id);
  return {
    ok: r.code === 0,
    output: output || (r.code === 0 ? 'Rollback complete.' : `Rollback failed (code ${r.code}).`),
    snapshot: getAgentCuratorSnapshot(agent),
  };
}

export async function runAgentSkillAction(
  agent: CuratorAgentRef,
  skill: string,
  action: CuratorSkillAction,
): Promise<CuratorActionResult> {
  if (!isValidSkillName(skill)) throw new Error('Invalid skill name.');
  if (!VALID_SKILL_ACTIONS.includes(action)) throw new Error(`Unsupported skill action: ${action}`);

  if (hermesInstalled()) {
    const r = await hermes(['curator', action, skill], { profile: agent.profile, timeoutMs: 60_000 });
    const output = cleanHermesOutput(r.stdout, r.stderr);
    emitCuratorChanged(agent.id);
    return {
      ok: r.code === 0,
      output: output || (r.code === 0 ? `${action} ${skill} succeeded.` : `curator ${action} failed (code ${r.code}).`),
      snapshot: getAgentCuratorSnapshot(agent),
    };
  }

  // Fallback for test mode without Hermes installed: update .usage.json directly for pin/lock/adopt.
  if (action === 'pin' || action === 'unpin' || action === 'lock' || action === 'unlock' || action === 'adopt') {
    const usagePath = path.join(skillsDir(agent.profile), '.usage.json');
    const usage = readJsonFile<Record<string, Record<string, any>>>(usagePath, {});
    const rec = { ...(usage[skill] ?? { state: 'active', use_count: 0, view_count: 0, patch_count: 0 }) };
    if (action === 'pin') rec.pinned = true;
    else if (action === 'unpin') rec.pinned = false;
    else if (action === 'lock') rec.locked = true;
    else if (action === 'unlock') rec.locked = false;
    else if (action === 'adopt') rec.created_by = 'agent';
    usage[skill] = rec;
    writeJsonAtomic(usagePath, usage);
    emitCuratorChanged(agent.id);
    return { ok: true, output: `${action} ${skill} updated.`, snapshot: getAgentCuratorSnapshot(agent) };
  }
  throw new Error('Hermes is not installed. Install Hermes first for archive/restore actions.');
}

export async function adoptAllUnmanagedSkills(
  agent: CuratorAgentRef,
): Promise<CuratorActionResult> {
  if (!hermesInstalled()) {
    throw new Error('Hermes is not installed.');
  }
  const r = await hermes(['curator', 'adopt', '--all-unmanaged', '--yes'], { profile: agent.profile, timeoutMs: 60_000 });
  const output = cleanHermesOutput(r.stdout, r.stderr);
  emitCuratorChanged(agent.id);
  return {
    ok: r.code === 0,
    output: output || (r.code === 0 ? 'Adopted all unmanaged skills.' : `Adopt failed (code ${r.code}).`),
    snapshot: getAgentCuratorSnapshot(agent),
  };
}
