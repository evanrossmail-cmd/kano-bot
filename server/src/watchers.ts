import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
import { getAgent, listAgents } from './agents.js';
import { browserStatus, fetchRenderedText, isValidBrowserUrl } from './browser.js';
import { deliverRoutine, routineOutcome } from './routine-output.js';
import { db, now } from './db.js';
import { hub } from './lib/hub.js';
import { newId } from './lib/ids.js';
import { log } from './lib/log.js';
import { ensureMainChat } from './chats.js';
import { startPlaybookRun } from './playbooks.js';
import { startRun } from './runs.js';
import type { WatcherConditionType, WatcherEventRecord, WatcherKind, WatcherRecord } from './types.js';

const CONDITION_TYPES: WatcherConditionType[] = ['any_change', 'contains', 'not_contains', 'regex', 'price_below'];

const toWatcher = (r: any): WatcherRecord => ({
  id: r.id,
  name: r.name,
  kind: (r.kind === 'folder' ? 'folder' : 'web') as WatcherKind,
  target: r.target,
  selector: r.selector ?? '',
  conditionType: (CONDITION_TYPES.includes(r.condition_type) ? r.condition_type : 'any_change') as WatcherConditionType,
  conditionValue: r.condition_value ?? '',
  intervalSec: Number(r.interval_sec ?? 900),
  agentId: r.agent_id,
  playbookId: r.playbook_id ?? null,
  prompt: r.prompt ?? '',
  enabled: Boolean(r.enabled),
  lastHash: r.last_hash ?? '',
  lastSnapshot: r.last_snapshot ?? '',
  lastCheckedAt: r.last_checked_at ?? null,
  lastChangedAt: r.last_changed_at ?? null,
  lastStatus: r.last_status ?? 'idle',
  lastError: r.last_error ?? null,
  changeCount: Number(r.change_count ?? 0),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const toEvent = (r: any): WatcherEventRecord => ({
  id: r.id,
  watcherId: r.watcher_id,
  summary: r.summary,
  diffText: r.diff_text ?? '',
  payload: (() => { try { return JSON.parse(r.payload_json || '{}'); } catch { return {}; } })(),
  createdAt: r.created_at,
});

const emitWatchers = () => hub.emit({ type: 'changed', what: 'watchers' });

function resolveHomeFolder(raw: string): string {
  const home = os.homedir();
  const expanded = raw.startsWith('~/') ? path.join(home, raw.slice(2)) : raw === '~' ? home : raw;
  const resolved = path.resolve(expanded);
  const homeReal = fs.realpathSync(home);
  let targetCheck = resolved;
  try { targetCheck = fs.realpathSync(resolved); } catch { /* ignore */ }
  if (targetCheck !== homeReal && !targetCheck.startsWith(homeReal + path.sep)) {
    throw new Error(`Folder watcher target "${raw}" must be inside your home directory (${home}).`);
  }
  return resolved;
}

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

export function normalizeSnapshot(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 12_000);
}

/** Compute a concise readable before/after line diff between two snapshots. */
export function computeLineDiff(before: string, after: string, maxLines = 24): string {
  const prevLines = before.split('\n').map((l) => l.trim()).filter(Boolean);
  const nextLines = after.split('\n').map((l) => l.trim()).filter(Boolean);
  const prevSet = new Set(prevLines);
  const nextSet = new Set(nextLines);
  const removed = prevLines.filter((l) => !nextSet.has(l)).slice(0, Math.floor(maxLines / 2));
  const added = nextLines.filter((l) => !prevSet.has(l)).slice(0, Math.floor(maxLines / 2));
  const out: string[] = [];
  for (const r of removed) out.push(`- ${r.slice(0, 180)}`);
  for (const a of added) out.push(`+ ${a.slice(0, 180)}`);
  return out.join('\n') || '(content updated)';
}

const CURRENCY_ENTITIES: [RegExp, string][] = [[/&pound;|&#163;|&#xa3;/gi, '£'], [/&euro;|&#8364;|&#x20ac;/gi, '€'], [/&#36;|&#x24;|&dollar;/gi, '$'], [/&nbsp;|&#160;|\u00a0/gi, ' ']];

/** Extract numeric prices (e.g. $199.99, £49, €1,250.00, €1.250,00) from text. */
export function extractPrices(text: string): number[] {
  for (const [from, to] of CURRENCY_ENTITIES) text = text.replace(from, to);
  const nums: number[] = [];
  // Whole groups of three are tried first, then a plain number: "$1250" is not "$125".
  for (const m of text.matchAll(/(?:[$£]|USD|GBP)\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)/gi)) nums.push(Number(m[1]!.replace(/,/g, '')));
  for (const m of text.matchAll(/(?:€|EUR)\s*(\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?(?!\d)|\d+(?:[.,]\d{1,2})?)/gi)) {
    // Euro prices are written both ways round, so the cents are the one or two digits after the last mark.
    const [, whole, cents] = m[1]!.match(/^(.*?)(?:[.,](\d{1,2}))?$/)!;
    nums.push(Number(`${whole!.replace(/[.,]/g, '')}.${cents ?? 0}`));
  }
  return nums.filter((n) => Number.isFinite(n) && n > 0);
}

export function evaluateWatcherCondition(
  conditionType: WatcherConditionType,
  conditionValue: string,
  prevText: string,
  nextText: string,
): { matched: boolean; reason: string } {
  const val = conditionValue.trim();
  if (conditionType === 'any_change') {
    return { matched: true, reason: 'Content changed' };
  }
  if (conditionType === 'contains') {
    if (!val) return { matched: false, reason: 'Empty contains pattern' };
    const hit = nextText.toLowerCase().includes(val.toLowerCase());
    const hadBefore = prevText.toLowerCase().includes(val.toLowerCase());
    return hit && !hadBefore
      ? { matched: true, reason: `Page now contains "${val}"` }
      : { matched: false, reason: hit ? 'Already matched previously' : `Does not contain "${val}"` };
  }
  if (conditionType === 'not_contains') {
    if (!val) return { matched: false, reason: 'Empty not_contains pattern' };
    const hasNow = nextText.toLowerCase().includes(val.toLowerCase());
    const hadBefore = prevText.toLowerCase().includes(val.toLowerCase());
    return !hasNow && (hadBefore || !prevText)
      ? { matched: true, reason: `"${val}" is no longer present` }
      : { matched: false, reason: hasNow ? `Still contains "${val}"` : 'Already absent previously' };
  }
  if (conditionType === 'regex') {
    if (!val) return { matched: false, reason: 'Empty regex' };
    try {
      const re = new RegExp(val, 'i');
      const hit = nextText.match(re)?.[0];
      if (hit === undefined) return { matched: false, reason: `Did not match /${val}/i` };
      // The same match as before is old news, however much the rest of the page has changed.
      return hit !== prevText.match(re)?.[0]
        ? { matched: true, reason: `Matched /${val}/i` }
        : { matched: false, reason: 'Already matched previously' };
    } catch {
      return { matched: false, reason: 'Invalid regex' };
    }
  }
  if (conditionType === 'price_below') {
    const threshold = Number(val.replace(/[^0-9.]/g, ''));
    if (!Number.isFinite(threshold) || threshold <= 0) {
      return { matched: false, reason: 'Invalid price threshold' };
    }
    const prices = extractPrices(nextText);
    if (!prices.length) return { matched: false, reason: 'No price detected on page' };
    const lowest = Math.min(...prices);
    if (lowest > threshold) return { matched: false, reason: `Lowest price ${lowest} > ${threshold}` };
    const before = Math.min(...extractPrices(prevText)); // Infinity when there was none
    return lowest < before || before > threshold
      ? { matched: true, reason: `Detected price ${lowest} ≤ ${threshold}` }
      : { matched: false, reason: `Already at or below ${threshold}` };
  }
  return { matched: false, reason: 'Unknown condition' };
}

function stripHtmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<\/(p|div|li|tr|h[1-6]|br|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

async function fetchWebSnapshot(url: string, selector: string): Promise<{ title: string; text: string }> {
  const checked = isValidBrowserUrl(url);
  if (!checked.ok) throw new Error(checked.error);

  if (selector.trim() && browserStatus().available) {
    const rendered = await fetchRenderedText(checked.url, selector.trim(), 12_000);
    return { title: rendered.title, text: normalizeSnapshot(rendered.content) };
  }

  const res = await fetch(checked.url, {
    headers: { 'user-agent': 'KantoBot-Watcher/1.0 (+https://kanobot.local)' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${checked.url}`);
  const html = await res.text();
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? titleMatch[1]!.replace(/\s+/g, ' ').trim() : checked.url;
  const text = normalizeSnapshot(stripHtmlToText(html));

  // If the page looks like an empty JS shell and Chrome CDP is available, render it.
  if (text.length < 140 && browserStatus().available) {
    try {
      const rendered = await fetchRenderedText(checked.url, selector.trim() || undefined, 12_000);
      if (rendered.content.length > text.length) {
        return { title: rendered.title || title, text: normalizeSnapshot(rendered.content) };
      }
    } catch { /* fall back to static text */ }
  }
  return { title, text };
}

// ---------- CRUD ----------
export function listWatchers(): WatcherRecord[] {
  return (db.prepare('SELECT * FROM watchers ORDER BY updated_at DESC').all() as any[]).map(toWatcher);
}

export function getWatcher(id: string): WatcherRecord | null {
  const row = db.prepare('SELECT * FROM watchers WHERE id=?').get(id);
  return row ? toWatcher(row) : null;
}

export function listWatcherEvents(watcherId?: string, limit = 30): WatcherEventRecord[] {
  const lim = Math.max(1, Math.min(100, limit));
  const rows = watcherId
    ? db.prepare('SELECT * FROM watcher_events WHERE watcher_id=? ORDER BY created_at DESC LIMIT ?').all(watcherId, lim)
    : db.prepare('SELECT * FROM watcher_events ORDER BY created_at DESC LIMIT ?').all(lim);
  return (rows as any[]).map(toEvent);
}

export function createWatcher(input: {
  name: string;
  kind: WatcherKind;
  target: string;
  selector?: string;
  conditionType?: WatcherConditionType;
  conditionValue?: string;
  intervalSec?: number;
  agentId?: string;
  playbookId?: string | null;
  prompt?: string;
  enabled?: boolean;
}): WatcherRecord {
  const name = input.name.trim();
  if (!name) throw new Error('Watcher name is required.');
  const kind: WatcherKind = input.kind === 'folder' ? 'folder' : 'web';
  let target = input.target.trim();
  if (!target) throw new Error(kind === 'web' ? 'URL is required.' : 'Folder path is required.');

  if (kind === 'web') {
    const checked = isValidBrowserUrl(target);
    if (!checked.ok) throw new Error(checked.error);
    target = checked.url;
  } else {
    target = resolveHomeFolder(target);
    if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
      throw new Error(`Folder does not exist: ${target}`);
    }
  }

  const agent = (input.agentId ? getAgent(input.agentId) : null) ?? listAgents().find((a) => a.isMain) ?? listAgents()[0];
  if (!agent) throw new Error('No agent available to assign this watcher to.');

  const conditionType: WatcherConditionType = CONDITION_TYPES.includes(input.conditionType as any)
    ? (input.conditionType as WatcherConditionType)
    : 'any_change';
  const intervalSec = Math.max(60, Math.min(86_400, Math.round(input.intervalSec ?? 900)));
  const id = newId('wat');
  const ts = now();

  db.prepare(
    `INSERT INTO watchers(id,name,kind,target,selector,condition_type,condition_value,interval_sec,agent_id,playbook_id,prompt,enabled,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    name.slice(0, 120),
    kind,
    target,
    (input.selector ?? '').trim().slice(0, 300),
    conditionType,
    (input.conditionValue ?? '').trim().slice(0, 300),
    intervalSec,
    agent.id,
    input.playbookId?.trim() || null,
    (input.prompt ?? '').trim().slice(0, 4000),
    input.enabled === false ? 0 : 1,
    ts,
    ts,
  );

  const created = getWatcher(id)!;
  if (created.enabled && created.kind === 'folder') syncFolderWatchers();
  emitWatchers();
  return created;
}

export function updateWatcher(id: string, patch: Partial<{
  name: string;
  target: string;
  selector: string;
  conditionType: WatcherConditionType;
  conditionValue: string;
  intervalSec: number;
  agentId: string;
  playbookId: string | null;
  prompt: string;
  enabled: boolean;
}>): WatcherRecord | null {
  const cur = getWatcher(id);
  if (!cur) return null;

  let target = patch.target !== undefined ? patch.target.trim() : cur.target;
  if (cur.kind === 'web') {
    const checked = isValidBrowserUrl(target);
    if (!checked.ok) throw new Error(checked.error);
    target = checked.url;
  } else {
    target = resolveHomeFolder(target);
  }

  const next = {
    name: patch.name?.trim().slice(0, 120) || cur.name,
    target,
    selector: patch.selector !== undefined ? patch.selector.trim().slice(0, 300) : cur.selector,
    conditionType: patch.conditionType && CONDITION_TYPES.includes(patch.conditionType) ? patch.conditionType : cur.conditionType,
    conditionValue: patch.conditionValue !== undefined ? patch.conditionValue.trim().slice(0, 300) : cur.conditionValue,
    intervalSec: patch.intervalSec !== undefined ? Math.max(60, Math.min(86_400, Math.round(patch.intervalSec))) : cur.intervalSec,
    agentId: patch.agentId && getAgent(patch.agentId) ? patch.agentId : cur.agentId,
    playbookId: patch.playbookId !== undefined ? (patch.playbookId?.trim() || null) : cur.playbookId,
    prompt: patch.prompt !== undefined ? patch.prompt.trim().slice(0, 4000) : cur.prompt,
    enabled: patch.enabled !== undefined ? patch.enabled : cur.enabled,
  };

  db.prepare(
    `UPDATE watchers SET name=?, target=?, selector=?, condition_type=?, condition_value=?, interval_sec=?, agent_id=?, playbook_id=?, prompt=?, enabled=?, updated_at=? WHERE id=?`,
  ).run(
    next.name,
    next.target,
    next.selector,
    next.conditionType,
    next.conditionValue,
    next.intervalSec,
    next.agentId,
    next.playbookId,
    next.prompt,
    next.enabled ? 1 : 0,
    now(),
    id,
  );

  // What was read from another page, or another part of it, says nothing about this one: start from a new baseline.
  if (next.target !== cur.target || next.selector !== cur.selector) {
    db.prepare("UPDATE watchers SET last_hash='', last_snapshot='', last_checked_at=NULL, last_error=NULL WHERE id=?").run(id);
  }

  syncFolderWatchers();
  emitWatchers();
  return getWatcher(id);
}

export function deleteWatcher(id: string) {
  db.prepare('DELETE FROM watchers WHERE id=?').run(id);
  syncFolderWatchers();
  emitWatchers();
}

// ---------- Action dispatch when a watcher triggers ----------
function fireWatcherTrigger(watcher: WatcherRecord, summary: string, diffText: string, payload: Record<string, unknown>) {
  const ts = now();
  const evId = newId('wev');
  db.prepare('INSERT INTO watcher_events(id,watcher_id,summary,diff_text,payload_json,created_at) VALUES (?,?,?,?,?,?)')
    .run(evId, watcher.id, summary, diffText.slice(0, 8000), JSON.stringify(payload), ts);
  db.prepare('UPDATE watchers SET last_changed_at=?, change_count=change_count+1, last_status=?, last_error=NULL, updated_at=? WHERE id=?')
    .run(ts, 'triggered', ts, watcher.id);

  const agent = getAgent(watcher.agentId);
  // A watcher with an action waits for that action's result. With no action,
  // the actual detected change is itself the report.
  if (agent && !watcher.prompt && !watcher.playbookId) {
    const change = [routineOutcome(summary), routineOutcome(diffText.slice(0, 1200))].filter(Boolean).join('\n\n');
    deliverRoutine(agent.id, watcher.id, watcher.name, evId, change);
  }

  const contextBlock = [
    `[WATCHER TRIGGERED: ${watcher.name}]`,
    `Kind: ${watcher.kind}`,
    `Target: ${watcher.target}`,
    `Summary: ${summary}`,
    diffText ? `Details / Diff:\n${diffText.slice(0, 4000)}` : '',
  ].filter(Boolean).join('\n');

  if (watcher.playbookId) {
    try {
      startPlaybookRun(watcher.playbookId, { input: contextBlock });
    } catch (e: any) {
      log.warn('watchers', `failed starting playbook ${watcher.playbookId}: ${e?.message ?? e}`);
    }
  } else if (watcher.prompt && agent) {
    try {
      startRun({
        chatId: ensureMainChat(agent.id).id,
        agentId: agent.id,
        input: `${watcher.prompt}\n\n${contextBlock}`,
        origin: 'routine',
        from: { kind: 'routine', id: watcher.id, name: watcher.name },
        showInput: false,
      });
    } catch (e: any) {
      log.warn('watchers', `failed starting agent run for watcher ${watcher.id}: ${e?.message ?? e}`);
    }
  }

  emitWatchers();
}

// ---------- Web watcher check ----------
const checkingIds = new Set<string>();

export async function checkWatcherNow(id: string): Promise<{
  ok: boolean;
  changed: boolean;
  seeded?: boolean;
  summary: string;
  error?: string;
  diff?: string;
  watcher: WatcherRecord | null;
}> {
  const watcher = getWatcher(id);
  if (!watcher) throw new Error('Watcher not found.');
  if (watcher.kind === 'folder') {
    const files = fs.existsSync(watcher.target)
      ? fs.readdirSync(watcher.target).filter((f) => !f.startsWith('.'))
      : [];
    const ts = now();
    db.prepare('UPDATE watchers SET last_checked_at=?, last_status=?, last_error=NULL, updated_at=? WHERE id=?')
      .run(ts, 'watching', ts, watcher.id);
    emitWatchers();
    return {
      ok: true,
      changed: false,
      summary: `Watching ${watcher.target} (${files.length} items currently in folder).`,
      watcher: getWatcher(id),
    };
  }

  if (checkingIds.has(id)) {
    return { ok: true, changed: false, summary: 'Check already in progress.', watcher };
  }
  checkingIds.add(id);
  try {
    const snap = await fetchWebSnapshot(watcher.target, watcher.selector);
    const latest = getWatcher(id);
    if (!latest || latest.target !== watcher.target || latest.selector !== watcher.selector) {
      return { ok: true, changed: false, summary: 'This watcher was changed during the check.', watcher: latest };
    }
    const hash = sha256(snap.text);
    const ts = now();

    // First-time baseline seed
    if (!watcher.lastHash) {
      db.prepare('UPDATE watchers SET last_hash=?, last_snapshot=?, last_checked_at=?, last_status=?, last_error=NULL, updated_at=? WHERE id=?')
        .run(hash, snap.text, ts, 'ok', ts, watcher.id);
      // Changes need something to compare with, but a price that is already low enough is what was asked for.
      const already = watcher.conditionType === 'price_below'
        ? evaluateWatcherCondition('price_below', watcher.conditionValue, '', snap.text)
        : null;
      if (already?.matched) {
        const summary = `${already.reason} on ${snap.title || watcher.target}`;
        fireWatcherTrigger(watcher, summary, '', { url: watcher.target, title: snap.title, reason: already.reason });
        return { ok: true, changed: true, seeded: true, summary, watcher: getWatcher(id) };
      }
      emitWatchers();
      return {
        ok: true,
        changed: false,
        seeded: true,
        summary: `Baseline saved for "${snap.title}" (${snap.text.length} chars). Future changes will trigger alerts.`,
        watcher: getWatcher(id),
      };
    }

    if (hash === watcher.lastHash) {
      db.prepare('UPDATE watchers SET last_checked_at=?, last_status=?, last_error=NULL, updated_at=? WHERE id=?')
        .run(ts, 'ok', ts, watcher.id);
      emitWatchers();
      return { ok: true, changed: false, summary: 'No changes detected.', watcher: getWatcher(id) };
    }

    const diff = computeLineDiff(watcher.lastSnapshot, snap.text);
    const cond = evaluateWatcherCondition(watcher.conditionType, watcher.conditionValue, watcher.lastSnapshot, snap.text);

    db.prepare('UPDATE watchers SET last_hash=?, last_snapshot=?, last_checked_at=?, last_status=?, last_error=NULL, updated_at=? WHERE id=?')
      .run(hash, snap.text, ts, 'ok', ts, watcher.id);

    if (cond.matched) {
      const summary = `${cond.reason} on ${snap.title || watcher.target}`;
      fireWatcherTrigger(watcher, summary, diff, { url: watcher.target, title: snap.title, reason: cond.reason });
      return { ok: true, changed: true, summary, diff, watcher: getWatcher(id) };
    }

    emitWatchers();
    return {
      ok: true,
      changed: false,
      summary: `Page updated, condition not met (${cond.reason}).`,
      diff,
      watcher: getWatcher(id),
    };
  } catch (e: any) {
    const ts = now();
    const err = String(e?.message ?? e).slice(0, 400);
    db.prepare('UPDATE watchers SET last_checked_at=?, last_status=?, last_error=?, updated_at=? WHERE id=?')
      .run(ts, 'error', err, ts, watcher.id);
    emitWatchers();
    return { ok: false, changed: false, summary: err, error: err, watcher: getWatcher(id) };
  } finally {
    checkingIds.delete(id);
  }
}

// ---------- Background engine (web poller + chokidar folder watchers) ----------
let pollTimer: NodeJS.Timeout | null = null;
const folderWatchers = new Map<string, { target: string; fw: FSWatcher }>();
const recentFolderFiles = new Map<string, number>();

function matchesFolderFilter(filePath: string, selector: string): boolean {
  const base = path.basename(filePath);
  if (base.startsWith('.') || base.endsWith('.crdownload') || base.endsWith('.part') || base.endsWith('.tmp')) return false;
  const raw = selector.trim();
  if (!raw || raw === '*') return true;
  const tokens = raw.split(/[,\s]+/).map((t) => t.trim().toLowerCase()).filter(Boolean);
  const lower = base.toLowerCase();
  return tokens.some((tok) => {
    if (tok.startsWith('*.')) return lower.endsWith(tok.slice(1));
    if (tok.startsWith('.')) return lower.endsWith(tok);
    return lower.includes(tok);
  });
}

function syncFolderWatchers() {
  if (!pollTimer) return; // Engine not started (e.g. unit tests)
  const wanted = new Map<string, WatcherRecord>();
  for (const w of listWatchers()) {
    if (w.enabled && w.kind === 'folder' && fs.existsSync(w.target)) wanted.set(w.id, w);
  }

  for (const [id, { target, fw }] of folderWatchers.entries()) {
    if (wanted.get(id)?.target !== target) {
      void fw.close();
      folderWatchers.delete(id);
    }
  }

  for (const [id, w] of wanted.entries()) {
    if (folderWatchers.has(id)) continue;
    try {
      const fw = chokidar.watch(w.target, {
        ignoreInitial: true,
        depth: 1,
        awaitWriteFinish: { stabilityThreshold: 700, pollInterval: 150 },
      });
      fw.on('add', (filePath) => {
        const latest = getWatcher(id);
        if (!latest || !latest.enabled) return;
        if (!matchesFolderFilter(filePath, latest.selector)) return;
        const dedupKey = `${id}:${filePath}`;
        const prev = recentFolderFiles.get(dedupKey) ?? 0;
        if (Date.now() - prev < 5000) return;
        recentFolderFiles.set(dedupKey, Date.now());
        if (recentFolderFiles.size > 300) recentFolderFiles.clear();

        let size = 0;
        try { size = fs.statSync(filePath).size; } catch { /* ignore */ }
        const base = path.basename(filePath);
        const summary = `New file "${base}" (${Math.round(size / 1024)} KB) landed in ${latest.target}`;
        fireWatcherTrigger(latest, summary, `File path: ${filePath}`, { filePath, fileName: base, size });
      });
      fw.on('error', (err: any) => {
        log.warn('watchers', `folder watcher ${w.name} error: ${err?.message ?? err}`);
      });
      folderWatchers.set(id, { target: w.target, fw });
    } catch (e: any) {
      log.warn('watchers', `could not watch folder ${w.target}: ${e?.message ?? e}`);
    }
  }
}

export function startWatcherEngine() {
  if (pollTimer) return;
  pollTimer = setInterval(() => {
    const current = now();
    const dueRows = db.prepare(
      "SELECT id, name FROM watchers WHERE enabled=1 AND kind='web' AND (last_checked_at IS NULL OR (? - last_checked_at) >= interval_sec * 1000)",
    ).all(current) as { id: string; name: string }[];
    for (const w of dueRows) {
      void checkWatcherNow(w.id).catch((e) => log.warn('watchers', `check ${w.name} failed: ${e?.message ?? e}`));
    }
  }, 30_000);
  pollTimer.unref?.();
  syncFolderWatchers();
}

export function stopWatcherEngine() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  for (const { fw } of folderWatchers.values()) {
    void fw.close();
  }
  folderWatchers.clear();
}
