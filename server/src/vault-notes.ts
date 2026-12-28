import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
import YAML from 'yaml';
import { paths } from './config.js';
import { db, now } from './db.js';
import { getHindsightSettings } from './hindsight/service.js';
import { recordChange, type Actor } from './history.js';
import { hub } from './lib/hub.js';
import { newId } from './lib/ids.js';
import { log } from './lib/log.js';
import { fitName } from './lib/slug.js';
import { hindsightProvider } from './memory/hindsight-provider.js';
import { invalidateRecallCache, logMemoryActivity, dropQueuedDocument, queueDocumentDeletion } from './memory/orchestrator.js';
import { bankIdForScope } from './memory/policies.js';
import { scrubForMemory } from './memory/scrub.js';
import { buildUnicodeFtsQuery } from './memory/sqlite-fallback.js';
import type { VaultNote, VaultNoteMeta } from './types.js';

/**
 * Obsidian-compatible local Markdown Knowledge Vault.
 *
 * Plain .md files on disk are the source of truth—openable directly in Obsidian
 * or any Markdown editor, or pointed at an existing external Obsidian vault via
 * Settings. Changes are tracked incrementally via chokidar (FSEvents) with
 * SHA-256 loop prevention, SQLite FTS5 indexing, version history, and Hindsight
 * document synchronization.
 */

export const VAULT_FOLDERS = [
  'Inbox',
  'Personal',
  'Projects',
  'Knowledge',
  'Research',
  'Decisions',
  'Agents',
  'Daily Notes',
  'Workflows',
  'Resources',
  'Archive',
  'Attachments',
] as const;

const MAX_NOTE_BYTES = 1024 * 1024; // 1 MB per Markdown note
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024; // 20 MB per attachment
const SKIP_DIRS = new Set(['.obsidian', '.git', '.trash', 'node_modules', '.DS_Store']);

const STARTER_README = `---
title: Kanto Knowledge Vault
type: guide
tags: [vault, obsidian, second-brain]
summary: Local Obsidian-compatible Markdown knowledge base shared across Kanto Bot.
epistemic: user_explicit
---

# Kanto Knowledge Vault

This folder is your Obsidian-compatible Markdown knowledge base. Open it directly in **Obsidian** or edit notes natively inside Kanto's **Second Brain → Knowledge** view.

## Suggested Structure

- **Inbox/** — quick captures and unfiled notes
- **Personal/** — preferences, routines, goals, and personal reference
- **Projects/** — project briefs, specs, milestones, and status summaries
- **Knowledge/** — evergreen concepts, architecture notes, and technical references
- **Research/** — investigations, literature notes, and findings
- **Decisions/** — architectural and strategic decision records (ADRs)
- **Agents/** — agent profiles, SOPs, and specialist manuals
- **Daily Notes/** — dated logs and journal entries
- **Workflows/** — repeatable checklists and processes
- **Resources/** — curated links, hardware specs, and tools
- **Archive/** — completed or superseded reference material
- **Attachments/** — embedded images and files referenced via \`![[filename]]\`

## Linking Notes

Use standard Obsidian wikilinks like \`[[Projects/My Project]]\` or \`[[Decisions/Memory Engine|ADR-001]]\`. Kanto automatically tracks backlinks, related documents, version history, and incremental Hindsight indexing.
`;

export interface VaultVersion {
  id: string;
  path: string;
  content: string;
  contentSha256: string;
  actor: string;
  summary: string;
  createdAt: number;
}

export interface VaultAttachmentMeta {
  name: string;
  path: string;
  sizeBytes: number;
  updatedAt: number;
}

export function vaultRoot(): string {
  try {
    const custom = getHindsightSettings().vaultPath.trim();
    if (custom) {
      const resolved = path.resolve(custom.replace(/^~(?=\/|$)/, process.env.HOME ?? ''));
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) return resolved;
    }
  } catch { /* fall back to default */ }
  return paths.vault;
}

export function isExternalVault(): boolean {
  return path.resolve(vaultRoot()) !== path.resolve(paths.vault);
}

/** Ensure the vault folder and starter structure exist on first boot (non-destructive for external vaults). */
export function ensureVaultInitialized(): void {
  const root = vaultRoot();
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  if (!isExternalVault()) {
    for (const dir of VAULT_FOLDERS) fs.mkdirSync(path.join(root, dir), { recursive: true });
    const existing = walkMarkdownFiles(root);
    if (existing.length === 0) {
      const readme = path.join(root, 'README.md');
      if (!fs.existsSync(readme)) fs.writeFileSync(readme, STARTER_README, 'utf8');
    }
  }
}

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function resolveExistingRealpath(p: string): string {
  const abs = path.resolve(p);
  const parts: string[] = [];
  let cur = abs;
  while (true) {
    if (fs.existsSync(cur)) {
      const real = fs.realpathSync(cur);
      return parts.length ? path.join(real, ...parts.reverse()) : real;
    }
    const parent = path.dirname(cur);
    if (parent === cur) return abs;
    parts.push(path.basename(cur));
    cur = parent;
  }
}

function realVaultRoot(): string {
  const root = path.resolve(vaultRoot());
  return fs.existsSync(root) ? fs.realpathSync(root) : root;
}

/** Normalize and validate a vault-relative Markdown path. Throws on invalid/unsafe paths or symlinks escaping the vault. */
export function normalizeVaultPath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('\0')) throw new Error('A vault note path is required.');
  if (/^([/\\]|[a-zA-Z]:)/.test(trimmed)) throw new Error('Vault note path must be relative to the vault folder.');
  let clean = trimmed.replace(/\\/g, '/');
  if (!clean.toLowerCase().endsWith('.md')) clean += '.md';
  const parts = clean.split('/').filter(Boolean);
  if (!parts.length) throw new Error('A vault note path is required.');
  for (const p of parts) {
    if (p === '.' || p === '..' || p.startsWith('.')) throw new Error(`Invalid vault path segment: "${p}".`);
  }
  const rel = parts.join('/');
  const root = path.resolve(vaultRoot());
  const abs = path.resolve(root, rel);
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error('Vault path escapes the vault folder.');
  const realRoot = realVaultRoot();
  const realAbs = resolveExistingRealpath(abs);
  if (realAbs !== realRoot && !realAbs.startsWith(realRoot + path.sep)) {
    throw new Error('Vault path escapes the vault folder.');
  }
  return rel;
}

function normalizeAttachmentName(raw: string): string {
  const base = path.basename(raw.trim().replace(/\\/g, '/'));
  if (!base || base === '.' || base === '..' || base.startsWith('.') || base.includes('\0')) {
    throw new Error('Invalid attachment filename.');
  }
  const clean = base.normalize('NFC').replace(/[^\p{L}\p{M}\p{N}_.\- ()]/gu, '_');
  const ext = path.extname(clean).length <= 20 ? path.extname(clean) : '';
  return fitName(clean.slice(0, clean.length - ext.length), 140) + ext;
}

function absVaultPath(rel: string): string {
  return path.resolve(vaultRoot(), normalizeVaultPath(rel));
}

function walkMarkdownFiles(root: string, prefix = ''): string[] {
  const out: string[] = [];
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(prefix ? path.join(root, prefix) : root, { withFileTypes: true }); }
  catch { return out; }
  for (const e of entries) {
    if (e.name.startsWith('.') || SKIP_DIRS.has(e.name) || e.isSymbolicLink()) continue;
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walkMarkdownFiles(root, rel));
    else if (e.isFile() && e.name.toLowerCase().endsWith('.md')) out.push(rel);
  }
  return out;
}

function stripFrontmatter(raw: string): { frontmatter: Record<string, unknown>; body: string } {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!m) return { frontmatter: {}, body: raw };
  try {
    const parsed = YAML.parse(m[1]);
    return {
      frontmatter: parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {},
      body: raw.slice(m[0].length),
    };
  } catch {
    return { frontmatter: {}, body: raw.slice(m[0].length) };
  }
}

function toStringArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  if (typeof v === 'string') return v.split(',').map((x) => x.trim()).filter(Boolean);
  return [];
}

function extractInlineTags(body: string): string[] {
  const cleaned = body.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`]*`/g, ' ');
  const out = new Set<string>();
  const re = /(^|[\s(])#([a-zA-Z][a-zA-Z0-9_/-]{1,48})/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cleaned)) !== null) out.add(m[2].toLowerCase());
  return [...out];
}

function extractLinks(body: string): { wikilinks: string[]; embeds: string[]; markdownLinks: string[] } {
  const cleaned = body.replace(/```[\s\S]*?```/g, ' ');
  const wikilinks = new Set<string>();
  const embeds = new Set<string>();
  const markdownLinks = new Set<string>();

  const embedRe = /!\[\[([^\]]+)\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = embedRe.exec(cleaned)) !== null) {
    const target = m[1].split('|')[0].split('#')[0].trim();
    if (target) embeds.add(target);
  }

  const wikiRe = /(?<!!)\[\[([^\]]+)\]\]/g;
  while ((m = wikiRe.exec(cleaned)) !== null) {
    const target = m[1].split('|')[0].split('#')[0].trim();
    if (target) wikilinks.add(target);
  }

  const mdRe = /(?<!!)\[[^\]]+\]\(([^)#]+\.md)(?:#[^)]+)?\)/gi;
  while ((m = mdRe.exec(cleaned)) !== null) {
    let target = m[1];
    try { target = decodeURIComponent(target); } catch { /* a plain % in the file name */ }
    target = target.trim().replace(/^\.\//, '');
    if (target && !/^https?:/i.test(target)) markdownLinks.add(target);
  }

  return { wikilinks: [...wikilinks], embeds: [...embeds], markdownLinks: [...markdownLinks] };
}

function firstHeading(body: string): string | null {
  const m = body.match(/^#\s+(.+)$/m);
  return m ? m[1].trim() : null;
}

function firstSummary(body: string): string {
  const lines = body
    .replace(/```[\s\S]*?```/g, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && !l.startsWith('---'));
  return (lines[0] ?? '').slice(0, 260);
}

function parseNote(rel: string, raw: string, stat: fs.Stats): VaultNote & { frontmatter: Record<string, unknown>; embeds: string[]; markdownLinks: string[] } {
  const { frontmatter, body } = stripFrontmatter(raw);
  const basename = path.basename(rel, '.md');
  const folder = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
  const title = (typeof frontmatter.title === 'string' && frontmatter.title.trim())
    || firstHeading(body)
    || basename;
  const noteType = (typeof frontmatter.type === 'string' && frontmatter.type.trim())
    || (typeof frontmatter.kind === 'string' && frontmatter.kind.trim())
    || (folder ? folder.split('/')[0].toLowerCase() : 'note');
  const summary = (typeof frontmatter.summary === 'string' && frontmatter.summary.trim())
    || (typeof frontmatter.description === 'string' && frontmatter.description.trim())
    || firstSummary(body);
  const fmTags = toStringArray(frontmatter.tags).map((t) => t.replace(/^#/, '').toLowerCase());
  const tags = [...new Set([...fmTags, ...extractInlineTags(body)])];
  const aliases = [...new Set(toStringArray(frontmatter.aliases))];
  const { wikilinks, embeds, markdownLinks } = extractLinks(body);
  const words = body.trim() ? body.trim().split(/\s+/).length : 0;
  return {
    path: rel,
    folder,
    title,
    kind: noteType,
    noteType,
    summary,
    tags,
    aliases,
    wikilinks: [...new Set([...wikilinks, ...markdownLinks])],
    backlinks: [],
    wordCount: words,
    size: stat.size,
    sizeBytes: stat.size,
    updatedAt: Math.round(stat.mtimeMs),
    content: raw,
    frontmatter,
    embeds,
    markdownLinks,
  };
}

// ---------- Caching & Incremental SQLite + Hindsight Indexing ----------

interface CachedNote {
  mtimeMs: number;
  size: number;
  note: VaultNote & { frontmatter: Record<string, unknown>; embeds: string[]; markdownLinks: string[] };
}

const noteCache = new Map<string, CachedNote>();
let lastVaultFingerprint = '';

function buildTargetIndex(notes: VaultNote[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  const add = (key: string, p: string) => {
    const k = key.trim().toLowerCase().replace(/\.md$/, '');
    if (!k) return;
    const list = map.get(k) ?? [];
    if (!list.includes(p)) list.push(p);
    map.set(k, list);
  };
  for (const n of notes) {
    add(n.path, n.path);
    add(path.basename(n.path, '.md'), n.path);
    add(n.title, n.path);
    for (const a of n.aliases) add(a, n.path);
  }
  return map;
}

function loadAllVaultNotes(): {
  notes: Array<VaultNote & { frontmatter: Record<string, unknown>; embeds: string[]; markdownLinks: string[] }>;
  backlinkMap: Map<string, string[]>;
  targetIndex: Map<string, string[]>;
  fingerprint: string;
} {
  const root = path.resolve(vaultRoot());
  if (!fs.existsSync(root)) return { notes: [], backlinkMap: new Map(), targetIndex: new Map(), fingerprint: '' };
  const files = walkMarkdownFiles(root);
  const parsed: Array<VaultNote & { frontmatter: Record<string, unknown>; embeds: string[]; markdownLinks: string[] }> = [];
  const seenKeys = new Set<string>();
  const fpParts: string[] = [];

  for (const rel of files) {
    try {
      const abs = path.join(root, rel);
      const stat = fs.lstatSync(abs);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_NOTE_BYTES) continue;
      const cacheKey = `${root}\0${rel}`;
      seenKeys.add(cacheKey);
      fpParts.push(`${rel}:${Math.round(stat.mtimeMs)}:${stat.size}`);
      const cached = noteCache.get(cacheKey);
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        parsed.push(cached.note);
      } else {
        const content = fs.readFileSync(abs, 'utf8');
        const note = parseNote(rel, content, stat);
        noteCache.set(cacheKey, { mtimeMs: stat.mtimeMs, size: stat.size, note });
        parsed.push(note);
      }
    } catch { /* skip unreadable file */ }
  }

  const prefix = `${root}\0`;
  for (const key of noteCache.keys()) {
    if (key.startsWith(prefix) && !seenKeys.has(key)) noteCache.delete(key);
  }

  const targetIndex = buildTargetIndex(parsed);
  const backlinkMap = new Map<string, string[]>();
  for (const src of parsed) {
    for (const wl of src.wikilinks) {
      const key = wl.trim().toLowerCase().replace(/\.md$/, '');
      const candidates = targetIndex.get(key);
      if (!candidates) continue;
      const hitPath = candidates.find((p) => p !== src.path);
      if (hitPath) {
        const list = backlinkMap.get(hitPath) ?? [];
        if (!list.includes(src.path)) list.push(src.path);
        backlinkMap.set(hitPath, list);
      }
    }
  }
  return { notes: parsed, backlinkMap, targetIndex, fingerprint: fpParts.join('|') };
}

function resolveProjectIdForNote(rel: string, fm: Record<string, unknown>): string | null {
  if (typeof fm.project_id === 'string' && fm.project_id.trim()) return fm.project_id.trim();
  const projectRef = typeof fm.project === 'string' ? fm.project.trim() : '';
  if (projectRef) {
    const p = db.prepare('SELECT id FROM projects WHERE id=? OR lower(slug)=lower(?) OR lower(name)=lower(?) LIMIT 1')
      .get(projectRef, projectRef, projectRef) as { id: string } | undefined;
    if (p) return p.id;
  }
  if (rel.startsWith('Projects/')) {
    const seg = rel.split('/')[1]?.replace(/\.md$/i, '') ?? '';
    if (seg) {
      const p = db.prepare('SELECT id FROM projects WHERE lower(slug)=lower(?) OR lower(name)=lower(?) OR vault_folder=? LIMIT 1')
        .get(seg, seg, `Projects/${seg}`) as { id: string } | undefined;
      if (p) return p.id;
    }
  }
  return null;
}

function buildTargetIndexFromDb(): Map<string, string[]> {
  const rows = db.prepare('SELECT path, title, aliases_json FROM vault_index').all() as { path: string; title: string; aliases_json: string }[];
  if (!rows.length) return buildTargetIndex(loadAllVaultNotes().notes);
  const map = new Map<string, string[]>();
  const add = (key: string, p: string) => {
    const k = key.trim().toLowerCase().replace(/\.md$/, '');
    if (!k) return;
    const list = map.get(k) ?? [];
    if (!list.includes(p)) list.push(p);
    map.set(k, list);
  };
  for (const r of rows) {
    add(r.path, r.path);
    add(path.basename(r.path, '.md'), r.path);
    add(r.title, r.path);
    try {
      const aliases = JSON.parse(r.aliases_json || '[]');
      if (Array.isArray(aliases)) for (const a of aliases) if (typeof a === 'string') add(a, r.path);
    } catch { /* ignore */ }
  }
  return map;
}

/**
 * Incrementally index one vault file into SQLite (vault_index, vault_links, vault_fts)
 * and queue loop-free Hindsight document indexing when its SHA-256 changed.
 */
export async function indexSingleVaultFile(relPath: string, opts: { syncHindsight?: boolean; targetIndex?: Map<string, string[]> } = {}): Promise<boolean> {
  let rel: string;
  try { rel = normalizeVaultPath(relPath); } catch { return false; }
  const abs = absVaultPath(rel);
  if (!fs.existsSync(abs)) {
    await removeVaultFileFromIndex(rel);
    return true;
  }
  const stat = fs.lstatSync(abs);
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_NOTE_BYTES) return false;

  const content = fs.readFileSync(abs, 'utf8');
  const hash = sha256(content);
  const existing = db.prepare('SELECT content_sha256, last_indexed_sha256, hindsight_bank FROM vault_index WHERE path=?').get(rel) as any;

  if (existing && existing.content_sha256 === hash && existing.last_indexed_sha256 === hash) {
    return false; // Already indexed with identical content (loop prevention!)
  }
  // Only the Hindsight copy is missing, and it cannot be made now: indexing the same text again would change nothing.
  if (existing?.content_sha256 === hash && (opts.syncHindsight === false || !(await hindsightProvider.isAvailable()))) return false;

  const note = parseNote(rel, content, stat);
  const fm = note.frontmatter;
  const projectId = resolveProjectIdForNote(rel, fm);
  const agentId = typeof fm.agent_id === 'string' ? fm.agent_id.trim() : null;
  const scope = typeof fm.scope === 'string' && ['global', 'agent', 'project'].includes(fm.scope)
    ? fm.scope
    : projectId ? 'project' : agentId ? 'agent' : 'global';
  const epistemic = typeof fm.epistemic === 'string' && ['user_explicit', 'verified_external', 'agent_observed', 'inferred', 'unconfirmed'].includes(fm.epistemic)
    ? fm.epistemic
    : 'user_explicit';
  const bankId = scope === 'project' && projectId
    ? bankIdForScope('project', { projectId })
    : scope === 'agent' && agentId
      ? bankIdForScope('agent', { agentId })
      : 'kano-global';
  const hindsightDocId = `vault:${rel}`;

  db.prepare(`
    INSERT INTO vault_index(
      path, title, folder, note_type, scope, project_id, agent_id, epistemic_type,
      tags_json, aliases_json, links_json, frontmatter_json, excerpt,
      word_count, size_bytes, mtime_ms, content_sha256, hindsight_doc_id, hindsight_bank, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(path) DO UPDATE SET
      title=excluded.title, folder=excluded.folder, note_type=excluded.note_type,
      scope=excluded.scope, project_id=excluded.project_id, agent_id=excluded.agent_id,
      epistemic_type=excluded.epistemic_type, tags_json=excluded.tags_json,
      aliases_json=excluded.aliases_json, links_json=excluded.links_json,
      frontmatter_json=excluded.frontmatter_json, excerpt=excluded.excerpt,
      word_count=excluded.word_count, size_bytes=excluded.size_bytes,
      mtime_ms=excluded.mtime_ms, content_sha256=excluded.content_sha256,
      hindsight_doc_id=excluded.hindsight_doc_id, hindsight_bank=excluded.hindsight_bank,
      updated_at=excluded.updated_at
  `).run(
    rel, note.title, note.folder, note.noteType, scope, projectId, agentId, epistemic,
    JSON.stringify(note.tags), JSON.stringify(note.aliases), JSON.stringify(note.wikilinks),
    JSON.stringify(fm), note.summary, note.wordCount, note.sizeBytes, Math.round(stat.mtimeMs),
    hash, hindsightDocId, bankId, now(),
  );

  // Update vault_fts incrementally (only this single document!)
  db.prepare('DELETE FROM vault_fts WHERE path=?').run(rel);
  db.prepare('INSERT INTO vault_fts(title, body, tags, path, folder) VALUES (?,?,?,?,?)')
    .run(note.title, content, note.tags.join(' '), rel, note.folder);

  // Update vault_links incrementally without rescanning the entire vault disk tree
  db.prepare('DELETE FROM vault_links WHERE from_path=?').run(rel);
  const targetIndex = opts.targetIndex ?? buildTargetIndexFromDb();
  const linkStmt = db.prepare('INSERT OR IGNORE INTO vault_links(from_path, to_target, resolved_path, kind) VALUES (?,?,?,?)');
  for (const wl of note.wikilinks) {
    const key = wl.trim().toLowerCase().replace(/\.md$/, '');
    const resolved = targetIndex.get(key)?.find((p) => p !== rel) ?? null;
    linkStmt.run(rel, wl, resolved, 'wikilink');
  }
  for (const emb of note.embeds) {
    linkStmt.run(rel, emb, `Attachments/${path.basename(emb)}`, 'embed');
  }

  // Resolve any previously-dangling incoming wikilinks that now point to this note
  const selfKeys = new Set<string>();
  const addSelfKey = (k: string) => {
    const norm = k.trim().toLowerCase().replace(/\.md$/, '');
    if (!norm) return;
    selfKeys.add(norm);
    selfKeys.add(`${norm}.md`);
  };
  addSelfKey(rel);
  addSelfKey(path.basename(rel, '.md'));
  addSelfKey(note.title);
  for (const a of note.aliases) addSelfKey(a);
  if (selfKeys.size > 0) {
    db.prepare(`
      UPDATE vault_links SET resolved_path = ?
      WHERE resolved_path IS NULL AND kind = 'wikilink' AND from_path != ?
        AND lower(trim(to_target)) IN (SELECT value FROM json_each(?))
    `).run(rel, rel, JSON.stringify([...selfKeys]));
  }

  invalidateRecallCache();

  // Loop-free incremental Hindsight sync
  if (opts.syncHindsight !== false && (!existing || existing.last_indexed_sha256 !== hash)) {
    const settings = getHindsightSettings();
    const scrubbed = scrubForMemory(content, settings.exclusions);
    const prevBank = existing?.last_indexed_sha256 ? existing.hindsight_bank : null;
    if (scrubbed.blocked || !scrubbed.text.trim()) {
      // Nothing of this note may be kept, including what was sent before it was excluded or emptied.
      if (prevBank) queueDocumentDeletion(prevBank, hindsightDocId);
      db.prepare('UPDATE vault_index SET last_indexed_sha256=? WHERE path=?').run(hash, rel);
    } else {
      if (prevBank && prevBank !== bankId) queueDocumentDeletion(prevBank, hindsightDocId);
      if (await hindsightProvider.isAvailable()) {
        try {
          dropQueuedDocument(bankId, hindsightDocId); // e.g. the note was deleted and put back
          await hindsightProvider.retain({
            bankId,
            content: `# ${note.title}\nPath: ${rel}\n\n${scrubbed.text.slice(0, 12_000)}`,
            documentId: hindsightDocId,
            tags: [...note.tags, 'source:vault_doc', `scope:${scope}`, `epistemic:${epistemic}`],
            context: `Obsidian Knowledge Vault document (${rel})`,
            metadata: {
              source: 'vault_doc',
              vault_path: rel,
              scope,
              epistemic_type: epistemic,
              ...(projectId ? { project_id: projectId } : {}),
            },
            timestamp: new Date(stat.mtimeMs).toISOString(),
            updateMode: 'replace',
            async: true,
          });
          db.prepare('UPDATE vault_index SET last_indexed_sha256=? WHERE path=?').run(hash, rel);
          logMemoryActivity({
            kind: 'vault_index',
            actor: 'vault-watcher',
            scope,
            projectId,
            summary: `Indexed vault note into Hindsight: ${rel}`,
            detail: { path: rel, bankId },
          });
        } catch (e: any) {
          log.warn('vault', `Hindsight index failed for ${rel}: ${String(e?.message ?? e).slice(0, 160)}`);
        }
      }
    }
  }

  return true;
}

export async function removeVaultFileFromIndex(rel: string): Promise<void> {
  const existing = db.prepare('SELECT hindsight_doc_id, hindsight_bank, last_indexed_sha256 FROM vault_index WHERE path=?').get(rel) as any;
  db.prepare('DELETE FROM vault_index WHERE path=?').run(rel);
  db.prepare('DELETE FROM vault_fts WHERE path=?').run(rel);
  db.prepare('DELETE FROM vault_links WHERE from_path=?').run(rel);
  db.prepare('UPDATE vault_links SET resolved_path=NULL WHERE resolved_path=?').run(rel);
  invalidateRecallCache();

  // Queued, so it also happens when Hindsight is down right now.
  if (existing?.hindsight_doc_id && existing.hindsight_bank && existing.last_indexed_sha256) {
    queueDocumentDeletion(existing.hindsight_bank, existing.hindsight_doc_id);
  }
}

/**
 * Full incremental reconciliation of vault on startup or manual reindex.
 * Only processes files whose content hash changed, and cleans up deleted files.
 */
export async function syncVaultIndex(opts: { syncHindsight?: boolean } = {}): Promise<{ indexed: number; removed: number; total: number }> {
  const root = path.resolve(vaultRoot());
  if (!fs.existsSync(root)) return { indexed: 0, removed: 0, total: 0 };
  const files = walkMarkdownFiles(root);
  const diskSet = new Set(files);
  const dbRows = db.prepare('SELECT path FROM vault_index').all() as { path: string }[];

  let removed = 0;
  for (const r of dbRows) {
    if (!diskSet.has(r.path)) {
      await removeVaultFileFromIndex(r.path);
      removed += 1;
    }
  }

  const { targetIndex } = loadAllVaultNotes();
  let indexed = 0;
  for (const rel of files) {
    const changed = await indexSingleVaultFile(rel, { ...opts, targetIndex });
    if (changed) indexed += 1;
  }

  markVaultIndexed();
  return { indexed, removed, total: files.length };
}

// ---------- Chokidar FSEvents Watcher ----------

let watcher: FSWatcher | null = null;
const debounceTimers = new Map<string, NodeJS.Timeout>();

export function startVaultWatcher(): void {
  stopVaultWatcher();
  const root = path.resolve(vaultRoot());
  if (!fs.existsSync(root)) return;

  watcher = chokidar.watch(root, {
    ignoreInitial: true,
    ignored: (p: string) => {
      const rel = path.relative(root, p);
      if (!rel) return false;
      const segs = rel.split(path.sep);
      return segs.some((s) => s.startsWith('.') || SKIP_DIRS.has(s) || s.endsWith('.tmp'));
    },
    awaitWriteFinish: { stabilityThreshold: 300, pollInterval: 100 },
  });

  const schedule = (absPath: string, removed = false) => {
    if (!absPath.toLowerCase().endsWith('.md')) return;
    const rel = path.relative(root, absPath).replace(/\\/g, '/');
    if (!rel || rel.startsWith('..')) return;
    const prev = debounceTimers.get(rel);
    if (prev) clearTimeout(prev);
    const t = setTimeout(async () => {
      debounceTimers.delete(rel);
      noteCache.delete(`${root}\0${rel}`);
      try {
        if (removed) await removeVaultFileFromIndex(rel);
        else {
          // Kanto indexes its own edits as it writes them, so a different text here was written in Obsidian or by another program.
          const known = db.prepare('SELECT content_sha256 FROM vault_index WHERE path=?');
          const before = (known.get(rel) as { content_sha256: string } | undefined)?.content_sha256;
          await indexSingleVaultFile(rel, { syncHindsight: true });
          const after = (known.get(rel) as { content_sha256: string } | undefined)?.content_sha256;
          const note = after && after !== before ? readVaultNote(rel) : null;
          if (note) announceVaultChange(note, !!before);
        }
        hub.emit({ type: 'changed', what: 'brain' });
      } catch (e: any) {
        log.warn('vault', `watcher sync(${rel}): ${e?.message ?? e}`);
      }
    }, 400);
    t.unref();
    debounceTimers.set(rel, t);
  };

  watcher.on('add', (p) => schedule(p, false));
  watcher.on('change', (p) => schedule(p, false));
  watcher.on('unlink', (p) => schedule(p, true));
  watcher.on('error', (err) => log.warn('vault', `watcher error: ${String(err)}`));
  log.info('vault', `watching Obsidian vault at ${root}`);
}

export function stopVaultWatcher(): void {
  for (const t of debounceTimers.values()) clearTimeout(t);
  debounceTimers.clear();
  if (watcher) {
    void watcher.close();
    watcher = null;
  }
}

export function restartVaultWatcher(): void {
  ensureVaultInitialized();
  startVaultWatcher();
  void syncVaultIndex({ syncHindsight: true });
}

// ---------- Existing Public API (Preserved + Upgraded) ----------

export function hasVaultChangedOnDisk(): boolean {
  const root = path.resolve(vaultRoot());
  if (!fs.existsSync(root)) return lastVaultFingerprint !== '';
  const files = walkMarkdownFiles(root);
  const fpParts: string[] = [];
  for (const rel of files) {
    try {
      const stat = fs.lstatSync(path.join(root, rel));
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_NOTE_BYTES) continue;
      fpParts.push(`${rel}:${Math.round(stat.mtimeMs)}:${stat.size}`);
    } catch { /* skip */ }
  }
  return fpParts.join('|') !== lastVaultFingerprint;
}

export function markVaultIndexed(): void {
  const { fingerprint } = loadAllVaultNotes();
  lastVaultFingerprint = fingerprint;
}

export function listVaultNotesWithContent(): VaultNote[] {
  const { notes, backlinkMap } = loadAllVaultNotes();
  return notes
    .map((n) => ({ ...n, backlinks: backlinkMap.get(n.path) ?? [] }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function listVaultNotes(opts: { folder?: string; tag?: string; projectId?: string } = {}): VaultNoteMeta[] {
  const { notes, backlinkMap } = loadAllVaultNotes();
  const wantFolder = opts.folder?.trim().toLowerCase();
  const wantTag = opts.tag?.trim().replace(/^#/, '').toLowerCase();
  const projectPaths = opts.projectId
    ? new Set((db.prepare('SELECT path FROM vault_index WHERE project_id=?').all(opts.projectId) as { path: string }[]).map((r) => r.path))
    : null;
  return notes
    .map(({ content: _c, frontmatter: _f, embeds: _e, markdownLinks: _m, ...meta }) => ({ ...meta, backlinks: backlinkMap.get(meta.path) ?? [] }))
    .filter((n) => (!wantFolder || n.folder.toLowerCase() === wantFolder || n.folder.toLowerCase().startsWith(`${wantFolder}/`)))
    .filter((n) => (!wantTag || n.tags.includes(wantTag)))
    .filter((n) => (!projectPaths || projectPaths.has(n.path)))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function readVaultNote(relPath: string): VaultNote | null {
  let rel: string;
  try { rel = normalizeVaultPath(relPath); } catch { return null; }
  const root = path.resolve(vaultRoot());
  const abs = absVaultPath(rel);
  if (!fs.existsSync(abs)) return null;
  const stat = fs.lstatSync(abs);
  if (stat.isSymbolicLink() || !stat.isFile()) return null;
  if (stat.size > MAX_NOTE_BYTES) throw new Error('Vault note is too large to open (over 1 MB).');

  const cacheKey = `${root}\0${rel}`;
  const cached = noteCache.get(cacheKey);
  let parsed: VaultNote & { frontmatter: Record<string, unknown>; embeds: string[]; markdownLinks: string[] };
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    parsed = cached.note;
  } else {
    const content = fs.readFileSync(abs, 'utf8');
    parsed = parseNote(rel, content, stat);
    noteCache.set(cacheKey, { mtimeMs: stat.mtimeMs, size: stat.size, note: parsed });
  }

  const indexedCount = Number((db.prepare('SELECT COUNT(*) AS n FROM vault_index').get() as any)?.n ?? 0);
  if (indexedCount > 0) {
    const backlinks = (db.prepare("SELECT DISTINCT from_path FROM vault_links WHERE resolved_path=? AND kind='wikilink' ORDER BY from_path").all(rel) as { from_path: string }[]).map((r) => r.from_path);
    return { ...parsed, backlinks };
  }
  const { backlinkMap } = loadAllVaultNotes();
  return { ...parsed, backlinks: backlinkMap.get(rel) ?? [] };
}

export function resolveVaultNotePath(ref: string): string | null {
  const targetIndex = buildTargetIndexFromDb();
  const key = ref.trim().toLowerCase().replace(/\.md$/, '');
  return targetIndex.get(key)?.[0] ?? null;
}

function saveVaultVersion(rel: string, content: string, actorLabel: string, summary: string) {
  const hash = sha256(content);
  const latest = db.prepare('SELECT content_sha256 FROM vault_versions WHERE path=? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(rel) as { content_sha256: string } | undefined;
  if (latest?.content_sha256 === hash) return;
  db.prepare('INSERT INTO vault_versions(id, path, content, content_sha256, actor, summary, created_at) VALUES (?,?,?,?,?,?,?)')
    .run(newId('vver'), rel, content, hash, actorLabel, summary.slice(0, 200), now());
  // Keep latest 40 versions per note
  db.prepare('DELETE FROM vault_versions WHERE path=? AND id NOT IN (SELECT id FROM vault_versions WHERE path=? ORDER BY created_at DESC, rowid DESC LIMIT 40)').run(rel, rel);
}

export function listVaultVersions(relPath: string): VaultVersion[] {
  const rel = normalizeVaultPath(relPath);
  const rows = db.prepare('SELECT * FROM vault_versions WHERE path=? ORDER BY created_at DESC, rowid DESC LIMIT 40').all(rel) as any[];
  return rows.map((r) => ({
    id: r.id,
    path: r.path,
    content: r.content,
    contentSha256: r.content_sha256,
    actor: r.actor,
    summary: r.summary,
    createdAt: Number(r.created_at),
  }));
}

export function restoreVaultVersion(relPath: string, versionId: string, actor: Actor): VaultNote | null {
  const rel = normalizeVaultPath(relPath);
  const ver = db.prepare('SELECT * FROM vault_versions WHERE id=? AND path=?').get(versionId, rel) as any;
  if (!ver) return null;
  return writeVaultNote(rel, ver.content, actor, { reason: `Restored version from ${new Date(Number(ver.created_at)).toISOString()}` });
}

/** The path itself, or with a number after it when a note is already there, so a new note never replaces one. */
export function unusedVaultPath(relPath: string): string {
  const base = normalizeVaultPath(relPath).replace(/\.md$/i, '');
  for (let n = 1; ; n++) {
    const rel = `${base}${n > 1 ? ` ${n}` : ''}.md`;
    if (!fs.existsSync(absVaultPath(rel))) return rel;
  }
}

export function writeVaultNote(
  relPath: string,
  content: string,
  actor: Actor,
  opts: { reason?: string; runId?: string | null; chatId?: string | null } = {},
): VaultNote {
  if (Buffer.byteLength(content, 'utf8') > MAX_NOTE_BYTES) throw new Error('Vault note exceeds 1 MB limit.');
  const rel = normalizeVaultPath(relPath);
  const abs = absVaultPath(rel);
  const existed = fs.existsSync(abs);
  if (existed && fs.lstatSync(abs).isSymbolicLink()) throw new Error('Refusing to overwrite a symbolic link in the vault.');
  const before = existed ? fs.readFileSync(abs, 'utf8') : null;

  // Snapshot previous version before overwriting
  if (before !== null && before !== content) {
    saveVaultVersion(rel, before, actor.name || actor.id || 'owner', opts.reason ?? 'Previous revision');
  }

  fs.mkdirSync(path.dirname(abs), { recursive: true });
  normalizeVaultPath(rel);

  const tmp = `${abs}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, abs);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }

  noteCache.delete(`${path.resolve(vaultRoot())}\0${rel}`);
  const writtenHash = sha256(content);
  saveVaultVersion(rel, content, actor.name || actor.id || 'owner', opts.reason ?? (existed ? 'Updated vault note' : 'Created vault note'));

  // Update SQLite index synchronously & Hindsight async (marking written hash for loop prevention)
  void indexSingleVaultFile(rel, { syncHindsight: true }).then(() => {
    db.prepare('UPDATE vault_index SET last_written_by_kano_sha256=? WHERE path=?').run(writtenHash, rel);
  }).catch((e: any) => log.warn('vault', `index ${rel}: ${e?.message ?? e}`));

  recordChange({
    actor,
    targetType: 'file',
    targetId: `vault:${rel}`,
    targetLabel: `Vault: ${rel}`,
    action: existed ? 'update' : 'create',
    reason: opts.reason ?? (existed ? 'Updated vault note' : 'Created vault note'),
    runId: opts.runId ?? null,
    chatId: opts.chatId ?? null,
    before: before?.slice(0, 8000) ?? null,
    after: content.slice(0, 8000),
    restorable: false,
    restoreNote: 'Open the note and choose Versions to restore an earlier one.',
  });

  logMemoryActivity({
    kind: 'vault_write',
    actor: actor.name || actor.id || 'owner',
    summary: `${existed ? 'Updated' : 'Created'} vault note: ${rel}`,
    detail: { path: rel, reason: opts.reason },
  });

  hub.emit({ type: 'changed', what: 'brain' });
  const saved = readVaultNote(rel)!;
  announceVaultChange(saved, existed);
  return saved;
}

/** Tells the routines that start when a vault note changes. */
function announceVaultChange(note: VaultNote, existed: boolean) {
  void import('./event-routines.js').then(({ emitRoutineEvent }) => {
    emitRoutineEvent('vault_change', {
      summary: `${existed ? 'Updated' : 'Created'} vault note: ${note.path}`,
      fields: { path: note.path, pathPrefix: note.path, title: note.title, tags: note.tags.join(',') },
      payload: { path: note.path, title: note.title, action: existed ? 'update' : 'create', summary: note.summary, tags: note.tags },
    });
  }).catch(() => {});
}

export function deleteVaultNote(relPath: string, actor: Actor, opts: { runId?: string | null; chatId?: string | null } = {}): boolean {
  const rel = normalizeVaultPath(relPath);
  const abs = absVaultPath(rel);
  if (!fs.existsSync(abs)) return false;
  if (fs.lstatSync(abs).isSymbolicLink()) throw new Error('Refusing to delete a symbolic link in the vault.');
  const before = fs.readFileSync(abs, 'utf8');
  saveVaultVersion(rel, before, actor.name || actor.id || 'owner', 'Snapshot before deletion');
  fs.unlinkSync(abs);
  noteCache.delete(`${path.resolve(vaultRoot())}\0${rel}`);
  db.prepare("DELETE FROM links WHERE (from_type='vault' AND from_id=?) OR (to_type='vault' AND to_id=?)").run(rel, rel);
  void removeVaultFileFromIndex(rel);

  recordChange({
    actor,
    targetType: 'file',
    targetId: `vault:${rel}`,
    targetLabel: `Vault: ${rel}`,
    action: 'delete',
    reason: 'Deleted vault note',
    runId: opts.runId ?? null,
    chatId: opts.chatId ?? null,
    before: before.slice(0, 8000),
    restorable: false,
    restoreNote: 'A final snapshot was preserved in version history.',
  });

  logMemoryActivity({
    kind: 'vault_write',
    actor: actor.name || actor.id || 'owner',
    summary: `Deleted vault note: ${rel}`,
    detail: { path: rel },
  });

  hub.emit({ type: 'changed', what: 'brain' });
  return true;
}

export function listVaultFolders(): string[] {
  const found = new Set<string>(VAULT_FOLDERS);
  const root = path.resolve(vaultRoot());
  if (fs.existsSync(root)) {
    try {
      for (const e of fs.readdirSync(root, { withFileTypes: true })) {
        if (e.isDirectory() && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name)) found.add(e.name);
      }
    } catch { /* ignore */ }
  }
  for (const n of listVaultNotes()) if (n.folder) found.add(n.folder);
  return [...found].sort((a, b) => a.localeCompare(b));
}

export function relatedVaultNotes(relPath: string, limit = 8): Array<{ path: string; title: string; reason: string; score: number }> {
  const { notes, backlinkMap, targetIndex } = loadAllVaultNotes();
  let rel: string;
  try { rel = normalizeVaultPath(relPath); } catch { return []; }
  const note = notes.find((n) => n.path === rel);
  if (!note) return [];
  const byPath = new Map(notes.map((n) => [n.path, n]));
  const out = new Map<string, { path: string; title: string; reason: string; score: number }>();

  for (const bl of backlinkMap.get(rel) ?? []) {
    const target = byPath.get(bl);
    if (target) out.set(bl, { path: bl, title: target.title, reason: 'Backlink', score: 3 });
  }
  for (const wl of note.wikilinks) {
    const key = wl.trim().toLowerCase().replace(/\.md$/, '');
    const resolved = targetIndex.get(key)?.[0] ?? null;
    if (!resolved || resolved === note.path) continue;
    const target = byPath.get(resolved);
    if (target) {
      const prev = out.get(resolved);
      out.set(resolved, { path: resolved, title: target.title, reason: prev ? 'Mutual link' : 'Wikilink', score: (prev?.score ?? 0) + 3 });
    }
  }
  const tagSet = new Set(note.tags);
  for (const other of notes) {
    if (other.path === note.path) continue;
    const sharedTags = other.tags.filter((t) => tagSet.has(t));
    const sameFolder = note.folder && other.folder === note.folder;
    const score = sharedTags.length * 1.5 + (sameFolder ? 0.8 : 0);
    if (score <= 0) continue;
    const prev = out.get(other.path);
    out.set(other.path, {
      path: other.path,
      title: other.title,
      reason: prev ? prev.reason : sharedTags.length ? `Shared tags: #${sharedTags.slice(0, 2).join(', #')}` : `Same folder (${other.folder})`,
      score: (prev?.score ?? 0) + score,
    });
  }
  return [...out.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}

// ---------- Attachments & Import / Export ----------

export function listVaultAttachments(): VaultAttachmentMeta[] {
  const dir = path.join(vaultRoot(), 'Attachments');
  if (!fs.existsSync(dir)) return [];
  const out: VaultAttachmentMeta[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!e.isFile() || e.name.startsWith('.') || e.isSymbolicLink()) continue;
    const st = fs.statSync(path.join(dir, e.name));
    out.push({ name: e.name, path: `Attachments/${e.name}`, sizeBytes: st.size, updatedAt: Math.round(st.mtimeMs) });
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function saveVaultAttachment(filename: string, data: Buffer): VaultAttachmentMeta {
  if (data.byteLength > MAX_ATTACHMENT_BYTES) throw new Error('Attachment exceeds 20 MB limit.');
  const dir = path.join(vaultRoot(), 'Attachments');
  fs.mkdirSync(dir, { recursive: true });
  const wanted = normalizeAttachmentName(filename);
  const ext = path.extname(wanted);
  // Notes link to attachments by name, so a different file must never take the place of one that is there.
  let clean = wanted;
  for (let n = 1; fs.existsSync(path.join(dir, clean)) && !fs.readFileSync(path.join(dir, clean)).equals(data); n++) clean = `${wanted.slice(0, wanted.length - ext.length)} ${n}${ext}`;
  const abs = path.join(dir, clean);
  fs.writeFileSync(abs, data);
  const st = fs.statSync(abs);
  hub.emit({ type: 'changed', what: 'brain' });
  return { name: clean, path: `Attachments/${clean}`, sizeBytes: st.size, updatedAt: Math.round(st.mtimeMs) };
}

export function resolveVaultAttachmentPath(filename: string): { rel: string; abs: string } | null {
  const clean = normalizeAttachmentName(filename);
  // Files put there by Obsidian keep names Kanto would not give ("Año & plan, v2.png"), so the name as it stands comes first.
  const own = path.basename(filename.trim().replace(/\\/g, '/'));
  for (const name of new Set([own, own.normalize('NFD'), own.normalize('NFC'), clean])) {
    const abs = path.join(vaultRoot(), 'Attachments', name);
    if (fs.existsSync(abs) && fs.lstatSync(abs).isFile()) return { rel: `Attachments/${name}`, abs };
  }
  return null;
}

export function readVaultAttachment(filename: string): { path: string; data: Buffer } | null {
  const hit = resolveVaultAttachmentPath(filename);
  if (!hit) return null;
  return { path: hit.rel, data: fs.readFileSync(hit.abs) };
}

export function exportVaultBundle(folder?: string): { exportedAt: string; root: string; notes: Array<{ path: string; content: string; updatedAt: number }> } {
  const want = folder?.trim().toLowerCase();
  const notes = listVaultNotesWithContent()
    .filter((n) => !want || n.folder.toLowerCase() === want || n.folder.toLowerCase().startsWith(`${want}/`))
    .map((n) => ({ path: n.path, content: n.content, updatedAt: n.updatedAt }));
  return { exportedAt: new Date().toISOString(), root: vaultRoot(), notes };
}

export function importVaultNotes(
  items: Array<{ path: string; content: string }>,
  actor: Actor,
): { imported: number; skipped: number; paths: string[] } {
  let imported = 0;
  let skipped = 0;
  const importedPaths: string[] = [];
  for (const item of items.slice(0, 200)) {
    try {
      const rel = normalizeVaultPath(item.path);
      writeVaultNote(rel, item.content, actor, { reason: 'Imported Markdown note' });
      imported += 1;
      importedPaths.push(rel);
    } catch {
      skipped += 1;
    }
  }
  return { imported, skipped, paths: importedPaths };
}

/** Fast FTS5-backed vault search (falls back cleanly to in-memory scan if vault_fts hasn't been populated yet). */
export function searchVaultNotes(query: string, limit = 15): { path: string; title: string; summary: string; tags: string[]; excerpt: string; score: number }[] {
  const q = query.trim();
  if (!q) {
    return listVaultNotes().slice(0, limit).map((n) => ({
      path: n.path, title: n.title, summary: n.summary, tags: n.tags, excerpt: n.summary, score: 1,
    }));
  }

  const ftsCount = Number((db.prepare('SELECT COUNT(*) AS n FROM vault_index').get() as any)?.n ?? 0);
  const ftsQ = buildUnicodeFtsQuery(q);

  if (ftsCount > 0 && ftsQ) {
    try {
      const rows = db.prepare(`
        SELECT v.path, v.title, v.excerpt, v.tags_json,
               snippet(vault_fts, 1, '', '', '…', 28) AS snip,
               bm25(vault_fts, 4.0, 1.5, 2.5) AS rank
        FROM vault_fts f
        JOIN vault_index v ON v.path = f.path
        WHERE vault_fts MATCH ?
        ORDER BY rank ASC
        LIMIT ?
      `).all(ftsQ, limit) as any[];
      return rows.map((r) => {
        let tags: string[] = [];
        try { tags = JSON.parse(r.tags_json || '[]'); } catch { tags = []; }
        return {
          path: r.path,
          title: r.title,
          summary: r.excerpt ?? '',
          tags,
          excerpt: String(r.snip || r.excerpt || '').replace(/\s+/g, ' ').trim(),
          score: Number((10 * (1 - 1 / (1.2 + Math.max(0, -Number(r.rank ?? 0)) * 0.1))).toFixed(2)), // bm25 is negative, and lower is better
        };
      });
    } catch { /* fallback below */ }
  }

  // Fallback for brand-new unindexed test vaults
  const notes = listVaultNotesWithContent();
  const ql = q.toLowerCase();
  const terms = ql.split(/\s+/).filter((t) => t.length >= 2).slice(0, 8);
  const out: { path: string; title: string; summary: string; tags: string[]; excerpt: string; score: number }[] = [];
  for (const note of notes) {
    const lowerTitle = note.title.toLowerCase();
    const lowerBody = note.content.toLowerCase();
    const lowerTags = note.tags.join(' ').toLowerCase();
    let score = 0;
    if (lowerTitle.includes(ql)) score += 10;
    if (lowerBody.includes(ql)) score += 5;
    for (const t of terms) {
      if (lowerTitle.includes(t)) score += 4;
      if (lowerTags.includes(t)) score += 3;
      if (lowerBody.includes(t)) score += 1.5;
    }
    if (score <= 0) continue;
    const idx = terms.map((t) => lowerBody.indexOf(t)).filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? 0;
    const start = Math.max(0, idx - 80);
    const excerpt = note.content.slice(start, start + 260).replace(/\s+/g, ' ').trim();
    out.push({ path: note.path, title: note.title, summary: note.summary, tags: note.tags, excerpt, score });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}
