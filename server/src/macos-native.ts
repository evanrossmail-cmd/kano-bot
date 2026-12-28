import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { getSetting, setSetting } from './db.js';
import { hub } from './lib/hub.js';
import type { MacosNativeSettings } from './types.js';

const execFileAsync = promisify(execFile);

/**
 * Policy-gated native macOS integration.
 *
 * All scripts execute via `osascript -l JavaScript` (JXA) or native macOS CLI
 * tools (`shortcuts`, `pbpaste`, `pbcopy`, `mdfind`, `open`) using `execFile`
 * with `shell: false` and argument vectors — never shell string interpolation.
 */

export type MacosCapability =
  | 'calendar'
  | 'reminders'
  | 'notes'
  | 'contacts'
  | 'shortcuts'
  | 'clipboard'
  | 'finder'
  | 'mail';

const DEFAULT_MACOS_SETTINGS: Omit<MacosNativeSettings, 'supported'> = {
  enabled: true,
  calendar: true,
  reminders: true,
  notes: true,
  contacts: true,
  shortcuts: true,
  clipboard: true,
  finder: true,
  mail: true,
};

export function getMacosNativeSettings(): MacosNativeSettings {
  const supported = process.platform === 'darwin';
  const raw = getSetting<Partial<MacosNativeSettings>>('macos.native', {});
  return {
    supported,
    enabled: supported && (typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_MACOS_SETTINGS.enabled),
    calendar: typeof raw.calendar === 'boolean' ? raw.calendar : DEFAULT_MACOS_SETTINGS.calendar,
    reminders: typeof raw.reminders === 'boolean' ? raw.reminders : DEFAULT_MACOS_SETTINGS.reminders,
    notes: typeof raw.notes === 'boolean' ? raw.notes : DEFAULT_MACOS_SETTINGS.notes,
    contacts: typeof raw.contacts === 'boolean' ? raw.contacts : DEFAULT_MACOS_SETTINGS.contacts,
    shortcuts: typeof raw.shortcuts === 'boolean' ? raw.shortcuts : DEFAULT_MACOS_SETTINGS.shortcuts,
    clipboard: typeof raw.clipboard === 'boolean' ? raw.clipboard : DEFAULT_MACOS_SETTINGS.clipboard,
    finder: typeof raw.finder === 'boolean' ? raw.finder : DEFAULT_MACOS_SETTINGS.finder,
    mail: typeof raw.mail === 'boolean' ? raw.mail : DEFAULT_MACOS_SETTINGS.mail,
  };
}

export function setMacosNativeSettings(patch: Partial<Omit<MacosNativeSettings, 'supported'>>): MacosNativeSettings {
  const cur = getMacosNativeSettings();
  const next = {
    enabled: typeof patch.enabled === 'boolean' ? patch.enabled : cur.enabled,
    calendar: typeof patch.calendar === 'boolean' ? patch.calendar : cur.calendar,
    reminders: typeof patch.reminders === 'boolean' ? patch.reminders : cur.reminders,
    notes: typeof patch.notes === 'boolean' ? patch.notes : cur.notes,
    contacts: typeof patch.contacts === 'boolean' ? patch.contacts : cur.contacts,
    shortcuts: typeof patch.shortcuts === 'boolean' ? patch.shortcuts : cur.shortcuts,
    clipboard: typeof patch.clipboard === 'boolean' ? patch.clipboard : cur.clipboard,
    finder: typeof patch.finder === 'boolean' ? patch.finder : cur.finder,
    mail: typeof patch.mail === 'boolean' ? patch.mail : cur.mail,
  };
  setSetting('macos.native', next);
  hub.emit({ type: 'changed', what: 'macos_native' });
  return getMacosNativeSettings();
}

export function isMacosCapabilityEnabled(cap: MacosCapability): boolean {
  const s = getMacosNativeSettings();
  return s.supported && s.enabled && s[cap];
}

function assertCapability(cap: MacosCapability) {
  const s = getMacosNativeSettings();
  if (!s.supported) throw new Error('Native macOS integration is only available when Kanto Bot runs on macOS.');
  if (!s.enabled || !s[cap]) {
    throw new Error(`Native macOS "${cap}" integration is disabled. Enable it in Settings → Computer.`);
  }
}

async function runJxa<T = any>(script: string, args: string[] = [], timeoutMs = 20_000): Promise<T> {
  const { stdout } = await execFileAsync(
    '/usr/bin/osascript',
    ['-l', 'JavaScript', '-e', script, ...args],
    { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
  );
  const trimmed = String(stdout ?? '').trim();
  if (!trimmed) return null as T;
  return JSON.parse(trimmed) as T;
}

// ---------- Calendar ----------
export async function macCalendarList(daysAhead = 7): Promise<any[]> {
  assertCapability('calendar');
  const days = Math.max(1, Math.min(60, Math.round(daysAhead)));
  const script = `
function run(argv) {
  const days = parseInt(argv[0], 10) || 7;
  const app = Application('Calendar');
  const now = new Date();
  const start = new Date(now.getTime() - 2 * 3600 * 1000);
  const end = new Date(now.getTime() + days * 24 * 3600 * 1000);
  const out = [];
  const cals = app.calendars();
  for (let i = 0; i < cals.length; i++) {
    const cal = cals[i];
    const calName = cal.name();
    let evs = [];
    try {
      evs = cal.events.whose({ _and: [{ startDate: { _greaterThanEquals: start } }, { startDate: { _lessThanEquals: end } }] })();
    } catch (e) { continue; }
    for (let j = 0; j < evs.length && out.length < 80; j++) {
      const ev = evs[j];
      try {
        out.push({
          calendar: calName,
          title: ev.summary() || '',
          start: ev.startDate().toISOString(),
          end: ev.endDate().toISOString(),
          location: ev.location() || '',
          allDay: !!ev.alldayEvent(),
        });
      } catch (e) {}
    }
  }
  out.sort((a, b) => a.start.localeCompare(b.start));
  return JSON.stringify(out.slice(0, 60));
}`;
  return (await runJxa<any[]>(script, [String(days)])) ?? [];
}

export async function macCalendarCreate(opts: {
  title: string;
  startIso: string;
  endIso?: string;
  calendar?: string;
  location?: string;
  notes?: string;
}): Promise<{ created: boolean; calendar: string; title: string; start: string; end: string }> {
  assertCapability('calendar');
  const startMs = Date.parse(opts.startIso);
  if (!Number.isFinite(startMs)) throw new Error('start_iso must be a valid ISO-8601 date/time string.');
  const endMs = opts.endIso ? Date.parse(opts.endIso) : startMs + 3600_000;
  if (!Number.isFinite(endMs) || endMs <= startMs) throw new Error('end_iso must be after start_iso.');
  const script = `
function run(argv) {
  const [title, startIso, endIso, calName, loc, notes] = argv;
  const app = Application('Calendar');
  const cals = app.calendars();
  if (!cals.length) throw new Error('No calendars found in Apple Calendar.');
  let cal = cals[0];
  if (calName) {
    const found = cals.find((c) => String(c.name()).toLowerCase() === calName.toLowerCase());
    if (found) cal = found;
  }
  const ev = app.Event({
    summary: title,
    startDate: new Date(startIso),
    endDate: new Date(endIso),
    location: loc || '',
    description: notes || '',
  });
  cal.events.push(ev);
  return JSON.stringify({ created: true, calendar: cal.name(), title, start: startIso, end: endIso });
}`;
  return await runJxa(script, [
    opts.title.slice(0, 200),
    new Date(startMs).toISOString(),
    new Date(endMs).toISOString(),
    opts.calendar ?? '',
    opts.location ?? '',
    opts.notes ?? '',
  ]);
}

// ---------- Reminders ----------
/** The most one listing returns. A listing this long may leave some out. */
export const MAX_REMINDERS = 80;

export async function macRemindersList(opts: { listName?: string; includeCompleted?: boolean } = {}): Promise<any[]> {
  assertCapability('reminders');
  const script = `
function run(argv) {
  const [listName, incDone] = argv;
  const showDone = incDone === '1';
  const app = Application('Reminders');
  const lists = app.lists();
  const out = [];
  for (let i = 0; i < lists.length; i++) {
    const l = lists[i];
    const name = l.name();
    if (listName && name.toLowerCase() !== listName.toLowerCase()) continue;
    let items = [];
    try {
      items = showDone ? l.reminders() : l.reminders.whose({ completed: false })();
    } catch (e) { continue; }
    for (let j = 0; j < items.length && out.length < ${MAX_REMINDERS}; j++) {
      const r = items[j];
      try {
        const due = r.dueDate();
        out.push({
          list: name,
          title: r.name() || '',
          completed: !!r.completed(),
          due: due ? due.toISOString() : null,
          notes: String(r.body() || '').slice(0, 240),
        });
      } catch (e) {}
    }
  }
  return JSON.stringify(out);
}`;
  return (await runJxa<any[]>(script, [opts.listName ?? '', opts.includeCompleted ? '1' : '0'])) ?? [];
}

export async function macRemindersCreate(opts: { title: string; listName?: string; dueIso?: string; notes?: string }) {
  assertCapability('reminders');
  let dueIso = '';
  if (opts.dueIso) {
    const ms = Date.parse(opts.dueIso);
    if (!Number.isFinite(ms)) throw new Error('due_iso must be a valid ISO-8601 date/time string.');
    dueIso = new Date(ms).toISOString();
  }
  const script = `
function run(argv) {
  const [title, listName, dueIso, notes] = argv;
  const app = Application('Reminders');
  const lists = app.lists();
  if (!lists.length) throw new Error('No reminder lists found in Apple Reminders.');
  let target = lists[0];
  if (listName) {
    const found = lists.find((l) => String(l.name()).toLowerCase() === listName.toLowerCase());
    if (found) target = found;
  }
  const props = { name: title, body: notes || '' };
  if (dueIso) props.dueDate = new Date(dueIso);
  const rem = app.Reminder(props);
  target.reminders.push(rem);
  return JSON.stringify({ created: true, list: target.name(), title, due: dueIso || null });
}`;
  return await runJxa(script, [opts.title.slice(0, 200), opts.listName ?? '', dueIso, opts.notes ?? '']);
}

export async function macRemindersComplete(opts: { title: string; listName?: string }) {
  assertCapability('reminders');
  const script = `
function run(argv) {
  const [title, listName] = argv;
  const needle = title.trim().toLowerCase();
  const app = Application('Reminders');
  const lists = app.lists();
  for (let i = 0; i < lists.length; i++) {
    const l = lists[i];
    const name = l.name();
    if (listName && name.toLowerCase() !== listName.toLowerCase()) continue;
    const items = l.reminders.whose({ completed: false })();
    for (let j = 0; j < items.length; j++) {
      const r = items[j];
      const rName = String(r.name() || '');
      if (rName.toLowerCase() === needle || rName.toLowerCase().includes(needle)) {
        r.completed = true;
        return JSON.stringify({ completed: true, list: name, title: rName });
      }
    }
  }
  return JSON.stringify({ completed: false, error: 'No matching open reminder found.' });
}`;
  return await runJxa(script, [opts.title.slice(0, 200), opts.listName ?? '']);
}

// ---------- Apple Notes ----------
export async function macNotesSearch(query: string, limit = 15): Promise<any[]> {
  assertCapability('notes');
  const max = Math.max(1, Math.min(40, Math.round(limit)));
  const script = `
function run(argv) {
  const q = (argv[0] || '').trim().toLowerCase();
  const max = parseInt(argv[1], 10) || 15;
  const app = Application('Notes');
  const notes = app.notes();
  const out = [];
  for (let i = 0; i < notes.length && out.length < max; i++) {
    const n = notes[i];
    try {
      const title = String(n.name() || '');
      const plain = String(n.plaintext() || '');
      if (!q || title.toLowerCase().includes(q) || plain.toLowerCase().includes(q)) {
        out.push({
          title,
          excerpt: plain.replace(/\\s+/g, ' ').trim().slice(0, 500),
          modified: n.modificationDate() ? n.modificationDate().toISOString() : null,
        });
      }
    } catch (e) {}
  }
  return JSON.stringify(out);
}`;
  return (await runJxa<any[]>(script, [query.slice(0, 200), String(max)], 25_000)) ?? [];
}

export async function macNotesCreate(opts: { title: string; body: string; folder?: string }) {
  assertCapability('notes');
  const script = `
function run(argv) {
  const [title, body, folderName] = argv;
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\\n/g, '<br>');
  const app = Application('Notes');
  const html = '<h1>' + esc(title) + '</h1><div>' + esc(body) + '</div>';
  let folder = null;
  if (folderName) {
    const folders = app.folders();
    folder = folders.find((f) => String(f.name()).toLowerCase() === folderName.toLowerCase()) || null;
  }
  const note = app.Note({ body: html });
  if (folder) folder.notes.push(note);
  else app.defaultAccount().notes.push(note);
  return JSON.stringify({ created: true, title, folder: folder ? folder.name() : 'Default' });
}`;
  return await runJxa(script, [opts.title.slice(0, 200), opts.body.slice(0, 20_000), opts.folder ?? '']);
}

// ---------- Apple Contacts ----------
export async function macContactsSearch(query: string, limit = 15): Promise<any[]> {
  assertCapability('contacts');
  const max = Math.max(1, Math.min(30, Math.round(limit)));
  const script = `
function run(argv) {
  const q = (argv[0] || '').trim().toLowerCase();
  const max = parseInt(argv[1], 10) || 15;
  const app = Application('Contacts');
  const people = app.people();
  const out = [];
  for (let i = 0; i < people.length && out.length < max; i++) {
    const p = people[i];
    try {
      const name = String(p.name() || '');
      const org = String(p.organization() || '');
      const emails = p.emails().map((e) => String(e.value() || ''));
      const phones = p.phones().map((ph) => String(ph.value() || ''));
      const hay = (name + ' ' + org + ' ' + emails.join(' ') + ' ' + phones.join(' ')).toLowerCase();
      if (!q || hay.includes(q)) {
        out.push({ name, organization: org || null, emails, phones });
      }
    } catch (e) {}
  }
  return JSON.stringify(out);
}`;
  return (await runJxa<any[]>(script, [query.slice(0, 120), String(max)], 25_000)) ?? [];
}

// ---------- Apple Shortcuts ----------
export async function macListShortcuts(): Promise<string[]> {
  assertCapability('shortcuts');
  const { stdout } = await execFileAsync('/usr/bin/shortcuts', ['list'], { timeout: 15_000, maxBuffer: 1024 * 1024 });
  return String(stdout ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 200);
}

export async function macRunShortcut(name: string, input?: string): Promise<{ shortcut: string; output: string }> {
  assertCapability('shortcuts');
  const shortcut = name.trim();
  if (!shortcut) throw new Error('Shortcut name is required.');
  const args = ['run', shortcut];
  const child = execFileAsync('/usr/bin/shortcuts', args, { timeout: 60_000, maxBuffer: 4 * 1024 * 1024 });
  if (input && child.child.stdin) {
    child.child.stdin.on('error', () => { /* it ended first; the exit code says why */ });
    child.child.stdin.write(input);
    child.child.stdin.end();
  }
  const { stdout, stderr } = await child;
  return {
    shortcut,
    output: (String(stdout ?? '') || String(stderr ?? '')).trim().slice(0, 12_000),
  };
}

// ---------- Host Clipboard ----------
export async function macClipboardRead(): Promise<{ text: string; length: number }> {
  assertCapability('clipboard');
  const { stdout } = await execFileAsync('/usr/bin/pbpaste', [], { timeout: 5_000, maxBuffer: 2 * 1024 * 1024 });
  const text = String(stdout ?? '');
  return { text: text.slice(0, 16_000), length: text.length };
}

export async function macClipboardWrite(text: string): Promise<{ written: boolean; length: number }> {
  assertCapability('clipboard');
  const p = execFileAsync('/usr/bin/pbcopy', [], { timeout: 5_000 });
  if (p.child.stdin) {
    p.child.stdin.on('error', () => { /* it ended first; the exit code says why */ });
    p.child.stdin.write(text);
    p.child.stdin.end();
  }
  await p;
  return { written: true, length: text.length };
}

// ---------- Spotlight & Finder (scoped to user home directory) ----------
function resolveUserPath(rawPath: string): string {
  const home = os.homedir();
  const expanded = rawPath.startsWith('~/') ? path.join(home, rawPath.slice(2)) : rawPath === '~' ? home : rawPath;
  const resolved = path.resolve(expanded);
  const homeReal = fs.realpathSync(home);
  let targetCheck = resolved;
  try { targetCheck = fs.realpathSync(resolved); } catch {
    try { targetCheck = path.join(fs.realpathSync(path.dirname(resolved)), path.basename(resolved)); } catch { /* leave resolved */ }
  }
  if (targetCheck !== homeReal && !targetCheck.startsWith(homeReal + path.sep)) {
    throw new Error(`Path "${rawPath}" must be inside your home directory (${home}).`);
  }
  return resolved;
}

export async function macSpotlightSearch(opts: { query: string; folder?: string; nameOnly?: boolean; limit?: number }): Promise<{ path: string; name: string; size: number; modified: string }[]> {
  assertCapability('finder');
  const q = opts.query.trim();
  if (!q) throw new Error('Spotlight query is required.');
  const max = Math.max(1, Math.min(40, opts.limit ?? 20));
  const scope = resolveUserPath(opts.folder?.trim() || '~');
  const args = ['-onlyin', scope];
  if (opts.nameOnly) args.push('-name', q);
  else args.push(q);
  const { stdout } = await execFileAsync('/usr/bin/mdfind', args, { timeout: 15_000, maxBuffer: 4 * 1024 * 1024 });
  const hits = String(stdout ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, max);
  const out: { path: string; name: string; size: number; modified: string }[] = [];
  for (const p of hits) {
    try {
      const st = fs.statSync(p);
      out.push({ path: p, name: path.basename(p), size: st.size, modified: st.mtime.toISOString() });
    } catch { /* vanished */ }
  }
  return out;
}

export async function macFinderList(folder = '~/Downloads', limit = 40): Promise<{ folder: string; items: { name: string; path: string; isDir: boolean; size: number; modified: string }[] }> {
  assertCapability('finder');
  const dir = resolveUserPath(folder);
  const max = Math.max(1, Math.min(100, limit));
  const entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => !e.name.startsWith('.'));
  const items = entries.slice(0, max).map((e) => {
    const full = path.join(dir, e.name);
    let size = 0;
    let modified = '';
    try {
      const st = fs.statSync(full);
      size = st.size;
      modified = st.mtime.toISOString();
    } catch { /* ignore */ }
    return { name: e.name, path: full, isDir: e.isDirectory(), size, modified };
  });
  items.sort((a, b) => b.modified.localeCompare(a.modified));
  return { folder: dir, items };
}

export async function macFinderReveal(targetPath: string): Promise<{ revealed: boolean; path: string }> {
  assertCapability('finder');
  const resolved = resolveUserPath(targetPath);
  if (!fs.existsSync(resolved)) throw new Error(`File or folder not found: ${resolved}`);
  await execFileAsync('/usr/bin/open', ['-R', resolved], { timeout: 8_000 });
  return { revealed: true, path: resolved };
}

export async function macFinderMove(sourcePath: string, destinationPath: string): Promise<{ moved: boolean; from: string; to: string }> {
  assertCapability('finder');
  const src = resolveUserPath(sourcePath);
  let dst = resolveUserPath(destinationPath);
  if (!fs.existsSync(src)) throw new Error(`Source not found: ${src}`);
  if (fs.existsSync(dst) && fs.statSync(dst).isDirectory()) {
    dst = path.join(dst, path.basename(src));
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.renameSync(src, dst);
  return { moved: true, from: src, to: dst };
}

// ---------- Apple Mail (read-only search & inspect) ----------
export async function macMailSearch(opts: { query?: string; mailbox?: string; unreadOnly?: boolean; limit?: number } = {}): Promise<any[]> {
  assertCapability('mail');
  const max = Math.max(1, Math.min(30, opts.limit ?? 15));
  const script = `
function run(argv) {
  const [query, mailboxFilter, unreadFlag, limStr] = argv;
  const q = (query || '').trim().toLowerCase();
  const lim = parseInt(limStr, 10) || 15;
  const onlyUnread = unreadFlag === '1';
  const app = Application('Mail');
  const out = [];
  const mailboxes = [];
  try { mailboxes.push(app.inbox); } catch (e) {}
  if (mailboxFilter) {
    const accs = app.accounts();
    for (let i = 0; i < accs.length; i++) {
      try {
        const mbs = accs[i].mailboxes();
        for (let j = 0; j < mbs.length; j++) {
          if (String(mbs[j].name()).toLowerCase().includes(mailboxFilter.toLowerCase())) {
            mailboxes.push(mbs[j]);
          }
        }
      } catch (e) {}
    }
  }
  const seen = new Set();
  for (let m = 0; m < mailboxes.length && out.length < lim; m++) {
    let msgs = [];
    try {
      msgs = onlyUnread ? mailboxes[m].messages.whose({ readStatus: false })() : mailboxes[m].messages();
    } catch (e) { continue; }
    const cap = Math.min(msgs.length, 150);
    for (let i = 0; i < cap && out.length < lim; i++) {
      try {
        const msg = msgs[i];
        const id = String(msg.id());
        if (seen.has(id)) continue;
        const subject = String(msg.subject() || '');
        const sender = String(msg.sender() || '');
        const dateObj = msg.dateReceived();
        const date = dateObj ? dateObj.toISOString() : '';
        const read = !!msg.readStatus();
        if (q && !(subject.toLowerCase().includes(q) || sender.toLowerCase().includes(q))) continue;
        seen.add(id);
        out.push({ id, subject, sender, date, read });
      } catch (e) {}
    }
  }
  return JSON.stringify(out);
}`;
  return (await runJxa<any[]>(script, [opts.query?.slice(0, 120) ?? '', opts.mailbox?.slice(0, 80) ?? '', opts.unreadOnly ? '1' : '0', String(max)], 25_000)) ?? [];
}

export async function macMailRead(messageId: string): Promise<any> {
  assertCapability('mail');
  const needle = messageId.trim();
  if (!needle) throw new Error('message_id is required.');
  const script = `
function run(argv) {
  const targetId = argv[0];
  const app = Application('Mail');
  const inbox = app.inbox;
  const msgs = inbox.messages();
  const cap = Math.min(msgs.length, 250);
  for (let i = 0; i < cap; i++) {
    try {
      const m = msgs[i];
      if (String(m.id()) === targetId) {
        return JSON.stringify({
          id: targetId,
          subject: String(m.subject() || ''),
          sender: String(m.sender() || ''),
          date: m.dateReceived() ? m.dateReceived().toISOString() : '',
          read: !!m.readStatus(),
          content: String(m.content() || '').slice(0, 12000),
        });
      }
    } catch (e) {}
  }
  return JSON.stringify({ error: 'Message not found in Inbox.' });
}`;
  return await runJxa<any>(script, [needle], 25_000);
}

// ---------- Active Mac Context (frontmost app, active browser tab & text, clipboard) ----------
export async function macActiveContext(includePageText = false): Promise<{
  frontApp: string;
  browser: { app: string; title: string; url: string; text?: string } | null;
  clipboardPreview: string | null;
}> {
  const s = getMacosNativeSettings();
  if (!s.supported || !s.enabled) {
    throw new Error('Native macOS integration is disabled or unavailable.');
  }
  const script = `
function run(argv) {
  const wantText = argv[0] === '1';
  const se = Application('System Events');
  let frontApp = '';
  try {
    const procs = se.applicationProcesses.whose({ frontmost: true })();
    if (procs.length) frontApp = String(procs[0].name() || '');
  } catch (e) {}

  let browser = null;
  const candidates = [frontApp, 'Safari', 'Google Chrome', 'Arc', 'Brave Browser'];
  const tried = new Set();
  for (let i = 0; i < candidates.length; i++) {
    const b = candidates[i];
    if (!b || tried.has(b)) continue;
    tried.add(b);
    try {
      const running = se.applicationProcesses.whose({ name: b })();
      if (!running.length) continue;
      if (b === 'Safari') {
        const saf = Application('Safari');
        if (saf.windows().length > 0) {
          const tab = saf.windows[0].currentTab();
          const url = String(tab.url() || '');
          const title = String(tab.name() || '');
          let text = undefined;
          if (wantText) {
            try { text = String(tab.text() || '').slice(0, 8000); } catch (e) {}
          }
          browser = { app: b, title, url, text };
          break;
        }
      } else if (b === 'Google Chrome' || b === 'Brave Browser' || b === 'Arc') {
        const chr = Application(b);
        if (chr.windows().length > 0) {
          const tab = chr.windows[0].activeTab();
          const url = String(tab.url() || '');
          const title = String(tab.title() || '');
          let text = undefined;
          if (wantText) {
            try { text = String(tab.execute({ javascript: 'document.body ? document.body.innerText.slice(0, 8000) : ""' }) || ''); } catch (e) {}
          }
          browser = { app: b, title, url, text };
          break;
        }
      }
    } catch (e) {}
  }
  return JSON.stringify({ frontApp, browser });
}`;
  const res = (await runJxa<{ frontApp: string; browser: { app: string; title: string; url: string; text?: string } | null }>(script, [includePageText ? '1' : '0'], 15_000)) ?? { frontApp: '', browser: null };
  let clipboardPreview: string | null = null;
  if (s.clipboard) {
    try {
      const clip = await macClipboardRead();
      if (clip.text.trim()) clipboardPreview = clip.text.trim().slice(0, 800);
    } catch { /* ignore */ }
  }
  return { ...res, clipboardPreview };
}

