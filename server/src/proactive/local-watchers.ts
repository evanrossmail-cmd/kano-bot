import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendRow, ensureMainChat } from '../chats.js';
import { config } from '../config.js';
import { getSetting, now, setSetting } from '../db.js';
import { hub } from '../lib/hub.js';
import { newId } from '../lib/ids.js';
import { log } from '../lib/log.js';
import { notify } from '../notifications.js';
import { pauseState } from '../policy.js';
import { assessAttentionState, decideDelivery, getProactivePreferences, hasSignal, recordProactiveSignal } from './attention.js';
import { selectSpecialistAgent } from './router.js';
import type { LocalWatchConfig } from './types.js';

const SETTING_KEY = 'proactive.localWatchers';
const activeWatchers = new Map<string, fs.FSWatcher>();
const debounceTimers = new Map<string, NodeJS.Timeout>();
const pendingFiles = new Map<string, Set<string>>();
const inFlightWatches = new Set<string>();

function resolveHomeScopedPath(rawPath: string): string {
  const home = os.homedir();
  const expanded = rawPath.startsWith('~/') ? path.join(home, rawPath.slice(2)) : rawPath === '~' ? home : rawPath;
  const resolved = path.resolve(expanded);
  const homeReal = fs.realpathSync(home);
  const check = fs.existsSync(resolved) ? fs.realpathSync(resolved) : resolved;
  if (check !== homeReal && !check.startsWith(homeReal + path.sep)) {
    throw new Error(`Watch path "${rawPath}" must be inside your home directory.`);
  }
  return check;
}

function resolveGitWatchDir(repoPath: string): string | null {
  const dotGit = path.join(repoPath, '.git');
  if (!fs.existsSync(dotGit)) return null;
  try {
    const stat = fs.statSync(dotGit);
    if (stat.isDirectory()) return dotGit;
    if (stat.isFile()) {
      const raw = fs.readFileSync(dotGit, 'utf8').trim();
      const match = raw.match(/^gitdir:\s*(.+)$/im);
      if (match) {
        const candidate = path.resolve(repoPath, match[1].trim());
        const safe = resolveHomeScopedPath(candidate);
        if (fs.existsSync(safe) && fs.statSync(safe).isDirectory()) return safe;
      }
    }
  } catch { /* fallback to repoPath */ }
  return null;
}

export function listLocalWatches(): LocalWatchConfig[] {
  const stored = getSetting<LocalWatchConfig[]>(SETTING_KEY, []);
  return Array.isArray(stored) ? stored : [];
}

function saveLocalWatches(list: LocalWatchConfig[]) {
  setSetting(SETTING_KEY, list);
  hub.emit({ type: 'changed', what: 'proactive' });
}

export function addLocalWatch(input: {
  path: string;
  kind?: 'folder' | 'git';
  label?: string;
  agentId?: string | null;
}): LocalWatchConfig {
  const resolved = resolveHomeScopedPath(input.path);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(`Directory not found: ${resolved}`);
  }
  const isGit = input.kind === 'git' || fs.existsSync(path.join(resolved, '.git'));
  const kind: 'folder' | 'git' = input.kind ?? (isGit ? 'git' : 'folder');
  const existing = listLocalWatches();
  const dup = existing.find((w) => w.path === resolved && w.kind === kind);
  if (dup) {
    if (!dup.enabled) {
      dup.enabled = true;
      saveLocalWatches(existing);
      syncWatchers();
    }
    return dup;
  }

  const entry: LocalWatchConfig = {
    id: newId('lw'),
    path: resolved,
    kind,
    label: (input.label || path.basename(resolved) || resolved).slice(0, 80),
    agentId: input.agentId ?? null,
    enabled: true,
    createdAt: now(),
    lastEventAt: null,
  };
  saveLocalWatches([...existing, entry]);
  syncWatchers();
  return entry;
}

export function removeLocalWatch(idOrPath: string): boolean {
  const existing = listLocalWatches();
  let canonicalPath: string | null = null;
  if (idOrPath.includes('/') || idOrPath.startsWith('~') || idOrPath.startsWith('.')) {
    try {
      const home = os.homedir();
      const expanded = idOrPath.startsWith('~/') ? path.join(home, idOrPath.slice(2)) : idOrPath === '~' ? home : idOrPath;
      const resolved = path.resolve(expanded);
      canonicalPath = fs.existsSync(resolved) ? fs.realpathSync(resolved) : resolved;
    } catch {
      canonicalPath = null;
    }
  }
  const next = existing.filter((w) => w.id !== idOrPath && w.path !== idOrPath && (!canonicalPath || w.path !== canonicalPath));
  if (next.length === existing.length) return false;
  saveLocalWatches(next);
  syncWatchers();
  return true;
}

function isIgnoredFilename(name: string): boolean {
  if (!name) return true;
  if (name === '.DS_Store' || name.startsWith('~$') || name.endsWith('.tmp') || name.endsWith('.crdownload') || name.endsWith('.part')) return true;
  if (name.includes('node_modules') || name.startsWith('.git/objects')) return true;
  return false;
}

async function handleWatchBatch(watch: LocalWatchConfig, files: string[]) {
  if (inFlightWatches.has(watch.id)) return;
  inFlightWatches.add(watch.id);
  try {
    const prefs = getProactivePreferences();
    if (!prefs.enabled || pauseState().paused || !files.length) return;
    const current = listLocalWatches().find((w) => w.id === watch.id && w.enabled);
    if (!current) return;

    const ts = now();
    const dedupeKey = `local_watch:${watch.id}:${Math.floor(ts / (5 * 60_000))}`;
    if (hasSignal(dedupeKey)) return;

    const sample = files.slice(0, 4).join(', ');
    const summaryText = watch.kind === 'git'
      ? `Git activity in ${watch.label}: ${sample}`
      : `${files.length === 1 ? 'New/updated file' : `${files.length} files updated`} in ${watch.label}: ${sample}`;

    const routed = selectSpecialistAgent({
      category: 'local_watch',
      text: `${watch.kind} ${watch.label} ${sample}`,
      fallbackAgentId: watch.agentId,
    });
    const agent = routed.agent;
    if (!agent) return;

    const attention = await assessAttentionState({ nowMs: ts, probeSystem: !config.testMode });
    // Re-check enabled and dedupe after async probe
    if (!listLocalWatches().some((w) => w.id === watch.id && w.enabled) || hasSignal(dedupeKey)) return;

    const decision = decideDelivery('local_watch', 'low', attention, prefs, ts);
    if (decision.delivery === 'silent') return;

    const chat = ensureMainChat(agent.id);
    const row = appendRow(
      chat.id,
      'notice',
      { type: 'notice', text: `Watcher (${watch.label}): ${summaryText}`, tone: 'info' },
      { unread: true },
    );

    let notificationId: string | null = null;
    if (decision.delivery === 'notification') {
      const n = notify({
        kind: 'agent',
        title: `Activity in ${watch.label}`,
        text: summaryText.slice(0, 240),
        priority: 'low',
        agentId: agent.id,
        chatId: chat.id,
        category: 'kano.loop',
        metadata: { proactiveCategory: 'local_watch', watchId: watch.id },
      });
      notificationId = n.id;
    }

    recordProactiveSignal({
      category: 'local_watch',
      dedupeKey,
      title: `Watch: ${watch.label}`,
      summary: summaryText,
      chatId: chat.id,
      rowSeq: row.seq,
      notificationId,
      deliveredVia: decision.delivery,
      metadata: { watchId: watch.id, kind: watch.kind, files: files.slice(0, 8), routedAgent: agent.name },
      createdAt: ts,
    });

    // Update lastEventAt
    const all = listLocalWatches();
    const target = all.find((w) => w.id === watch.id);
    if (target) {
      target.lastEventAt = ts;
      saveLocalWatches(all);
    }
  } finally {
    inFlightWatches.delete(watch.id);
  }
}

function clearPendingWatch(id: string) {
  const timer = debounceTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    debounceTimers.delete(id);
  }
  pendingFiles.delete(id);
}

function attachWatcher(watch: LocalWatchConfig) {
  if (config.testMode || !watch.enabled || activeWatchers.has(watch.id)) return;
  const targetDir = watch.kind === 'git'
    ? (resolveGitWatchDir(watch.path) ?? watch.path)
    : watch.path;
  if (!fs.existsSync(targetDir)) return;

  try {
    const watcher = fs.watch(targetDir, { persistent: false }, (_eventType, filename) => {
      const name = String(filename || '').trim();
      if (isIgnoredFilename(name)) return;
      if (watch.kind === 'git' && !['HEAD', 'ORIG_HEAD', 'MERGE_HEAD', 'COMMIT_EDITMSG', 'index'].includes(name)) return;

      let bucket = pendingFiles.get(watch.id);
      if (!bucket) {
        bucket = new Set();
        pendingFiles.set(watch.id, bucket);
      }
      bucket.add(name);

      const prevTimer = debounceTimers.get(watch.id);
      if (prevTimer) clearTimeout(prevTimer);
      const timer = setTimeout(() => {
        debounceTimers.delete(watch.id);
        const batch = [...(pendingFiles.get(watch.id) ?? [])];
        pendingFiles.delete(watch.id);
        void handleWatchBatch(watch, batch).catch((err) => {
          log.warn('proactive', `local watch batch failed for ${watch.label}: ${err?.message ?? err}`);
        });
      }, 2500);
      timer.unref?.();
      debounceTimers.set(watch.id, timer);
    });
    watcher.on('error', (err) => {
      log.warn('proactive', `local watcher error for ${watch.label}: ${err?.message ?? err}`);
      try { watcher.close(); } catch { /* ignore */ }
      activeWatchers.delete(watch.id);
      clearPendingWatch(watch.id);
    });
    activeWatchers.set(watch.id, watcher);
  } catch (e: any) {
    log.warn('proactive', `failed watching ${watch.path}: ${e?.message ?? e}`);
  }
}

function syncWatchers() {
  if (config.testMode) return;
  const desired = listLocalWatches().filter((w) => w.enabled);
  const desiredIds = new Set(desired.map((w) => w.id));
  for (const [id, watcher] of activeWatchers.entries()) {
    if (!desiredIds.has(id)) {
      try { watcher.close(); } catch { /* ignore */ }
      activeWatchers.delete(id);
      clearPendingWatch(id);
    }
  }
  for (const id of [...debounceTimers.keys()]) {
    if (!desiredIds.has(id)) clearPendingWatch(id);
  }
  for (const w of desired) {
    attachWatcher(w);
  }
}

export function startLocalWatchers() {
  if (config.testMode) return;
  syncWatchers();
}

export function stopLocalWatchers() {
  for (const timer of debounceTimers.values()) clearTimeout(timer);
  debounceTimers.clear();
  pendingFiles.clear();
  for (const watcher of activeWatchers.values()) {
    try { watcher.close(); } catch { /* ignore */ }
  }
  activeWatchers.clear();
}
