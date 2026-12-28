import fs from 'node:fs';
import path from 'node:path';
import { getAgentCore, listAgentsCore } from './agents.js';
import { db, getSetting, now, setSetting } from './db.js';
import { profileDir } from './hermes/client.js';
import { MEMORY_CHAR_LIMIT, USER_CHAR_LIMIT, memoryDir } from './hermes/profiles.js';
import { recordChange, registerRestorer, type Actor } from './history.js';
import { HonchoError, OWNER_PEER, honcho, honchoSettings } from './honcho.js';
import { hub } from './lib/hub.js';
import { newId } from './lib/ids.js';
import { log } from './lib/log.js';
import { getMemoryPolicy } from './memory/policies.js';
import { notify } from './notifications.js';
import type { Agent, Fact, FactScope, MemoryStatus } from './types.js';

/**
 * Memory, and which store is authoritative for what.
 *
 *   Fact ledger (this file, Kanto's database)
 *       Authoritative for every explicit fact: its text, its scope (shared, or
 *       private to one agent, optionally tagged with a project), whether you
 *       said it or an agent inferred it, and where it came from.
 *
 *   Hermes memory files (profiles/<agent>/memories/USER.md and MEMORY.md)
 *       A rendering of the ledger, so an agent has its facts in every session
 *       even when Honcho is down. Shared facts are written to every agent's
 *       USER.md; private facts to that agent's own files. Anything an agent
 *       writes there itself (Hermes's `memory` tool) is imported into the
 *       ledger as "inferred", so the files and the ledger never silently differ.
 *       Memories pinned as Core in the Second Brain (memory_records) come first in
 *       the same files. This is the only code that writes them.
 *
 *   Honcho
 *       Durable memory across sessions and authoritative for what it derives
 *       from conversations. Ledger facts are synced to it as conclusions; if
 *       Honcho is unreachable they stay "pending" and are retried, and nothing
 *       else stops working.
 */
const DELIM = '\n§\n';
const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

const toFact = (r: any): Fact => ({
  id: r.id, text: r.text, scope: r.scope, agentId: r.agent_id, projectId: r.project_id, basis: r.basis, source: JSON.parse(r.source || '{}'),
  sync: { honcho: r.honcho_state, files: r.files_state, ...(r.sync_error ? { error: r.sync_error } : {}) }, createdAt: r.created_at, updatedAt: r.updated_at,
});

export function listFacts(f: { agentId?: string; scope?: FactScope; q?: string; visibleTo?: string } = {}): Fact[] {
  const where = ['deleted_at IS NULL'];
  const args: any[] = [];
  if (f.scope) { where.push('scope=?'); args.push(f.scope); }
  if (f.agentId) { where.push('agent_id=?'); args.push(f.agentId); }
  if (f.visibleTo) { where.push("(scope='shared' OR agent_id=?)"); args.push(f.visibleTo); }
  if (f.q?.trim()) { for (const t of f.q.trim().split(/\s+/).slice(0, 6)) { where.push('text LIKE ?'); args.push(`%${t.replace(/[%_]/g, '')}%`); } }
  return (db.prepare(`SELECT * FROM facts WHERE ${where.join(' AND ')} ORDER BY updated_at DESC LIMIT 500`).all(...args) as any[]).map(toFact);
}
export const getFact = (id: string): Fact | null => { const r = db.prepare('SELECT * FROM facts WHERE id=? AND deleted_at IS NULL').get(id) as any; return r ? toFact(r) : null; };

const honchoInitial = () => (honchoSettings().enabled ? 'pending' : 'off');
const changed = () => hub.emit({ type: 'changed', what: 'memory' });

/** Called after a fact was corrected (`after` is the new fact) or forgotten (`after` is null). */
type FactListener = (change: { before: Fact; after: Fact | null }) => void;
const factListeners: FactListener[] = [];
export const onFactChanged = (fn: FactListener) => { factListeners.push(fn); };
function tellFactListeners(before: Fact, after: Fact | null) {
  for (const fn of factListeners) { try { fn({ before, after }); } catch (e: any) { log.warn('memory', `fact listener: ${e?.message ?? e}`); } }
}

export interface FactInput { text: string; scope: FactScope; agentId?: string | null; projectId?: string | null; basis: Fact['basis']; source: Fact['source'] }

export function addFact(f: FactInput, actor: Actor, runId?: string | null): Fact {
  const text = f.text.replace(/\s+/g, ' ').trim().slice(0, 600);
  if (!text) throw new Error('A fact needs some text.');
  if (f.scope !== 'shared' && !f.agentId) throw new Error('A private fact needs the agent it belongs to.');
  const dup = (db.prepare("SELECT * FROM facts WHERE deleted_at IS NULL AND scope=? AND COALESCE(agent_id,'')=?").all(f.scope, f.scope === 'shared' ? '' : f.agentId) as any[]).find((r) => norm(r.text) === norm(text));
  if (dup) return toFact(dup);
  const id = newId('fact');
  db.prepare('INSERT INTO facts(id,text,scope,agent_id,project_id,basis,source,honcho_state,files_state,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, text, f.scope, f.scope === 'shared' ? null : f.agentId, f.projectId ?? null, f.basis, JSON.stringify(f.source), honchoInitial(), 'pending', now(), now());
  recordChange({ actor, targetType: 'fact', targetId: id, targetLabel: text.slice(0, 80), action: 'create', reason: f.basis === 'stated' ? 'Saved something you said' : 'Saved an inference', runId, after: JSON.stringify({ text, scope: f.scope, agentId: f.agentId ?? null }), restorable: true });
  afterChange();
  return getFact(id)!;
}

/** Correct a fact's text or change who may see it. */
export function updateFact(id: string, p: { text?: string; scope?: FactScope; agentId?: string | null; basis?: Fact['basis'] }, actor: Actor): Fact | null {
  const r = db.prepare('SELECT * FROM facts WHERE id=? AND deleted_at IS NULL').get(id) as any;
  if (!r) return null;
  const text = p.text !== undefined ? p.text.replace(/\s+/g, ' ').trim().slice(0, 600) || r.text : r.text;
  const scope = p.scope ?? r.scope;
  const agentId = scope === 'shared' ? null : (p.agentId !== undefined ? p.agentId : r.agent_id);
  if (scope !== 'shared' && !agentId) throw new Error('Choose which agent this private fact belongs to.');
  const remote = text !== r.text || scope !== r.scope || agentId !== r.agent_id;
  db.prepare('UPDATE facts SET text=?, scope=?, agent_id=?, basis=?, files_state=?, honcho_state=?, sync_error=NULL, updated_at=? WHERE id=?')
    .run(text, scope, agentId, p.basis ?? r.basis, 'pending', remote ? honchoInitial() : r.honcho_state, now(), id);
  // The old Honcho conclusion describes the old text or audience: retire it, a new one is written by the sync.
  if (remote && r.honcho_id) { db.prepare('INSERT INTO facts(id,text,scope,agent_id,basis,source,honcho_id,honcho_state,files_state,created_at,updated_at,deleted_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(newId('tomb'), '', r.scope, r.agent_id, r.basis, '{}', r.honcho_id, 'pending', 'synced', now(), now(), now()); db.prepare('UPDATE facts SET honcho_id=NULL WHERE id=?').run(id); }
  recordChange({ actor, targetType: 'fact', targetId: id, targetLabel: text.slice(0, 80), action: 'update', reason: scope !== r.scope ? `Changed who can see it: ${r.scope} → ${scope}` : 'Corrected', before: JSON.stringify({ text: r.text, scope: r.scope, agentId: r.agent_id }), after: JSON.stringify({ text, scope, agentId }), restorable: true });
  afterChange();
  const next = getFact(id);
  tellFactListeners(toFact(r), next);
  return next;
}

/** Forget a fact everywhere: ledger, memory files, and Honcho. */
export function forgetFact(id: string, actor: Actor, runId?: string | null): boolean {
  const r = db.prepare('SELECT * FROM facts WHERE id=? AND deleted_at IS NULL').get(id) as any;
  if (!r) return false;
  // The row stays as a tombstone (text removed) only until Honcho confirms its copy is deleted.
  db.prepare('UPDATE facts SET deleted_at=?, text=?, honcho_state=?, files_state=?, updated_at=? WHERE id=?').run(now(), '', r.honcho_id ? 'pending' : 'off', 'pending', now(), id);
  recordChange({ actor, targetType: 'fact', targetId: id, targetLabel: 'A remembered fact', action: 'delete', reason: 'Forgotten', runId, restorable: false, restoreNote: 'Forgotten facts are erased, so there is nothing to restore. Add it again if you need it.' });
  afterChange();
  tellFactListeners(toFact(r), null);
  return true;
}

registerRestorer('fact', (c, opts) => {
  if (c.action === 'create') return forgetFact(c.target_id, opts.actor) ? { ok: true, note: 'Fact forgotten.' } : { ok: false, conflict: false, message: 'That fact is already gone.' };
  if (c.action === 'update' && c.before) {
    const b = JSON.parse(c.before);
    return updateFact(c.target_id, { text: b.text, scope: b.scope, agentId: b.agentId }, opts.actor) ? { ok: true } : { ok: false, conflict: false, message: 'That fact no longer exists.' };
  }
  return { ok: false, conflict: false, message: 'Nothing to restore.' };
});

let timer: NodeJS.Timeout | null = null;
function afterChange() {
  changed();
  timer ??= setTimeout(() => { timer = null; renderAllFiles(); void syncHoncho(); }, 150);
}

// ---------- Hermes memory files ----------
function readEntries(file: string): string[] {
  try { return fs.readFileSync(file, 'utf8').split(DELIM).map((e) => e.trim()).filter(Boolean); } catch { return []; }
}
const MORE = 'More saved facts exist than fit here. Use the recall_facts tool to search all of them.';

function fit(texts: string[], limit: number): { entries: string[]; dropped: number } {
  const entries: string[] = [];
  let used = 0;
  let dropped = 0;
  for (const t of texts) {
    const cost = t.length + DELIM.length;
    if (used + cost > limit - MORE.length - DELIM.length) { dropped++; continue; }
    entries.push(t); used += cost;
  }
  if (dropped) entries.push(MORE);
  return { entries, dropped };
}

/** What the owner pinned as Core in the Second Brain: about them (every agent), and for this agent only. */
function coreMemories(agentId: string): { user: string[]; memory: string[] } {
  const read = (where: string, ...args: string[]) => (db.prepare(`
    SELECT content FROM memory_records
    WHERE deleted_at IS NULL AND status='active' AND (scope='core' OR pinned_core=1) AND ${where}
    ORDER BY importance DESC, updated_at DESC LIMIT 40
  `).all(...args) as { content: string }[]).map((r) => r.content.replace(/\s+/g, ' ').trim()).filter(Boolean);
  return { user: read("scope IN ('global','core') AND agent_id IS NULL"), memory: read('agent_id=?', agentId) };
}

function writeEntries(file: string, entries: string[]) {
  const next = entries.join(DELIM) + (entries.length ? '\n' : '');
  let prev = '';
  try { prev = fs.readFileSync(file, 'utf8'); } catch { /* new */ }
  if (prev === next) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.kano-tmp`;
  fs.writeFileSync(tmp, next, { mode: 0o600 });
  fs.renameSync(tmp, file);
  return true;
}

/**
 * Two-way reconcile for one agent: first import anything the agent wrote into
 * its files that the ledger does not know, then write the files from the ledger.
 */
export function reconcileAgentFiles(agent: Agent) {
  if (!fs.existsSync(profileDir(agent.profile))) return;
  const dir = memoryDir(agent.profile);
  const files = { user: path.join(dir, 'USER.md'), memory: path.join(dir, 'MEMORY.md') } as const;
  const prevRenderedList = getSetting<string[]>(`memory.rendered:${agent.id}`, []);
  const rendered = new Set<string>(prevRenderedList);
  const existingFacts = listFacts({ visibleTo: agent.id });
  const core = coreMemories(agent.id);
  // Pinned memories are not the agent's own notes: importing them would make a private copy for every agent.
  const known = new Set([...existingFacts.map((f) => f.text), ...core.user, ...core.memory].map(norm));
  let imported = 0;
  for (const which of ['user', 'memory'] as const) {
    for (const entry of readEntries(files[which])) {
      const n = norm(entry);
      if (entry === MORE || known.has(n)) continue;
      // An entry Kanto rendered earlier that is no longer in the ledger was forgotten or re-scoped: do not resurrect it.
      if (rendered.has(n)) continue;
      db.prepare('INSERT INTO facts(id,text,scope,agent_id,basis,source,honcho_state,files_state,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .run(newId('fact'), entry.slice(0, 600), 'agent', agent.id, 'inferred', JSON.stringify({ kind: 'agent-memory', agentId: agent.id, file: which }), honchoInitial(), 'pending', now(), now());
      known.add(n);
      imported++;
    }
  }
  const mine = (imported > 0 ? listFacts({ visibleTo: agent.id }) : existingFacts).sort((a, b) => b.updatedAt - a.updatedAt);
  const readsShared = getMemoryPolicy('agent', agent.id).readGlobal;
  const seen = new Set<string>();
  const once = (texts: string[]) => texts.filter((t) => { const n = norm(t); if (seen.has(n)) return false; seen.add(n); return true; });
  const userTexts = once([
    ...(readsShared ? core.user : []),
    ...mine.filter((f) => (f.scope === 'shared' ? readsShared : (f.source as any).file === 'user')).map((f) => f.text),
  ]);
  const memTexts = once([...core.memory, ...mine.filter((f) => f.scope !== 'shared' && (f.source as any).file !== 'user').map((f) => f.text)]);
  const u = fit(userTexts, USER_CHAR_LIMIT), m = fit(memTexts, MEMORY_CHAR_LIMIT);
  try {
    const uChanged = writeEntries(files.user, u.entries);
    const mChanged = writeEntries(files.memory, m.entries);
    const nextRendered = [...u.entries, ...m.entries].map(norm);
    if (uChanged || mChanged || nextRendered.length !== prevRenderedList.length || nextRendered.some((x, i) => x !== prevRenderedList[i])) {
      setSetting(`memory.rendered:${agent.id}`, nextRendered);
    }
    if (imported > 0 || uChanged || mChanged || mine.some((f) => f.sync.files !== 'synced')) {
      db.prepare("UPDATE facts SET files_state='synced' WHERE deleted_at IS NULL AND (scope='shared' OR agent_id=?) AND files_state!='synced'").run(agent.id);
    }
  } catch (e: any) {
    log.warn('memory', `could not write memory files for ${agent.profile}: ${e?.message ?? e}`);
    db.prepare("UPDATE facts SET files_state='failed', sync_error=? WHERE deleted_at IS NULL AND (scope='shared' OR agent_id=?)").run(String(e?.message ?? e).slice(0, 200), agent.id);
  }
  if (imported) { changed(); void syncHoncho(); }
  return { imported, droppedFromFiles: u.dropped + m.dropped };
}

export function renderAllFiles() {
  for (const a of listAgentsCore()) reconcileAgentFiles(a);
  // Forgotten facts with no Honcho copy have nothing left to clean up.
  db.prepare("DELETE FROM facts WHERE deleted_at IS NOT NULL AND honcho_id IS NULL").run();
  db.prepare("UPDATE facts SET files_state='synced' WHERE deleted_at IS NOT NULL").run();
  changed();
}

// ---------- Honcho sync ----------
let syncing = false;
let lastError: string | null = null;
let lastSyncAt: number | null = null;
let reachable: boolean | null = null;
let retry: NodeJS.Timeout | null = null;
let outageNotified = false;

export async function syncHoncho(): Promise<void> {
  if (syncing || !honchoSettings().enabled) return;
  syncing = true;
  try {
    const pending = db.prepare("SELECT * FROM facts WHERE honcho_state IN ('pending','failed') ORDER BY updated_at ASC LIMIT 100").all() as any[];
    if (!pending.length) { return; }
    await honcho.ensure(listAgentsCore().map((a) => a.profile));
    reachable = true;
    for (const r of pending) {
      try {
        if (r.deleted_at) {
          if (r.honcho_id) await honcho.deleteConclusion(r.honcho_id);
          db.prepare('DELETE FROM facts WHERE id=?').run(r.id);
          continue;
        }
        const agent = r.agent_id ? getAgentCore(r.agent_id) : null;
        if (r.scope !== 'shared' && !agent) { db.prepare("UPDATE facts SET honcho_state='failed', sync_error='The agent this fact belonged to was deleted.' WHERE id=?").run(r.id); continue; }
        if (r.honcho_id) await honcho.deleteConclusion(r.honcho_id);
        const observer = r.scope === 'shared' ? OWNER_PEER : agent!.profile;
        const id = await honcho.createConclusion(r.text, observer, OWNER_PEER);
        db.prepare("UPDATE facts SET honcho_id=?, honcho_state='synced', sync_error=NULL WHERE id=?").run(id, r.id);
      } catch (e: any) {
        if (e instanceof HonchoError && e.status === 0) throw e; // outage: stop and retry the batch later
        db.prepare("UPDATE facts SET honcho_state='failed', sync_error=? WHERE id=?").run(String(e?.message ?? e).slice(0, 240), r.id);
      }
    }
    lastError = null;
    lastSyncAt = now();
    outageNotified = false;
  } catch (e: any) {
    lastError = String(e?.message ?? e).slice(0, 300);
    if (e instanceof HonchoError && e.status === 0) reachable = false;
    if (!outageNotified) { outageNotified = true; notify({ kind: 'memory', text: `Honcho sync is failing (${lastError}). Facts are kept locally and will sync when it recovers.` }); }
    log.warn('memory', `honcho sync: ${lastError}`);
  } finally {
    syncing = false;
    changed();
    const left = (db.prepare("SELECT COUNT(*) n FROM facts WHERE honcho_state IN ('pending','failed')").get() as any).n as number;
    if (left && honchoSettings().enabled) { if (retry) clearTimeout(retry); retry = setTimeout(() => void syncHoncho(), lastError ? 60_000 : 2_000); retry.unref?.(); }
  }
}

/** Turning Honcho on: queue every existing fact. Turning it off: stop syncing (Honcho's copies are left as they are). */
export function setHonchoEnabled(enabled: boolean) {
  setSetting('honcho.enabled', enabled);
  if (enabled) db.prepare("UPDATE facts SET honcho_state='pending' WHERE honcho_state='off'").run();
  else db.prepare("UPDATE facts SET honcho_state='off' WHERE honcho_state IN ('pending','failed') AND deleted_at IS NULL").run();
  changed();
  if (enabled) void syncHoncho();
}

export async function honchoHealth(): Promise<{ ok: boolean; detail: string }> {
  try { await honcho.ping(); reachable = true; return { ok: true, detail: `Workspace "${honchoSettings().workspace}" reachable` }; }
  catch (e: any) { reachable = e instanceof HonchoError && e.status !== 0 ? true : false; return { ok: false, detail: String(e?.message ?? e) }; }
}

export function memoryStatus(configured: boolean): MemoryStatus {
  const c = (q: string) => (db.prepare(q).get() as any).n as number;
  const s = honchoSettings();
  return {
    honcho: {
      configured: configured && s.enabled, reachable: s.enabled ? reachable : null, workspace: s.enabled ? s.workspace : null,
      pending: c("SELECT COUNT(*) n FROM facts WHERE honcho_state='pending'"), failed: c("SELECT COUNT(*) n FROM facts WHERE honcho_state='failed'"),
      lastError, lastSyncAt, pluginInstalled: getSetting('honcho.pluginInstalled', false),
    },
    files: { pending: c("SELECT COUNT(*) n FROM facts WHERE files_state!='synced' AND deleted_at IS NULL") },
  };
}

/** The honcho.json the official Hermes plugin reads for one profile. The API key is not in it: it comes from the Keychain. */
export function writeHonchoConfig(agent: Agent) {
  const s = honchoSettings();
  const file = path.join(profileDir(agent.profile), 'honcho.json');
  if (!s.enabled) { try { fs.unlinkSync(file); } catch { /* not there */ } return; }
  const doc = { workspace: s.workspace, peerName: OWNER_PEER, aiPeer: agent.profile, recallMode: 'hybrid', observationMode: 'directional', sessionStrategy: 'per-session', saveMessages: true, ...(s.baseUrl !== 'https://api.honcho.dev' ? { baseUrl: s.baseUrl } : {}) };
  fs.writeFileSync(file, JSON.stringify(doc, null, 2), { mode: 0o600 });
}
