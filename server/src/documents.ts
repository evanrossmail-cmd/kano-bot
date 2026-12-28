import { db, now } from './db.js';
import { recordChange, registerCurrentRev, registerRestorer, type Actor } from './history.js';
import { hub } from './lib/hub.js';
import { newId } from './lib/ids.js';
import type { DocumentKind, DocumentMeta, DocumentVersion } from './types.js';

/** Pages and documents: versioned text kept by Kanto. Every save is a new version; nothing is overwritten. */
const toMeta = (r: any): DocumentMeta => ({ id: r.id, agentId: r.agent_id, title: r.title, kind: r.kind, mime: r.mime, version: r.version, size: r.size, createdAt: r.created_at, updatedAt: r.updated_at, updatedBy: r.updated_by });

export class VersionConflict extends Error {
  constructor(public current: number) { super(`This document is now at version ${current}. Read the latest version before saving so the newer edit is not lost.`); }
}

export const listDocuments = (agentId?: string): DocumentMeta[] =>
  (db.prepare(`SELECT * FROM documents WHERE deleted_at IS NULL ${agentId ? 'AND (agent_id=? OR agent_id IS NULL)' : ''} ORDER BY updated_at DESC`).all(...(agentId ? [agentId] : [])) as any[]).map(toMeta);

export function getDocument(id: string, version?: number): (DocumentMeta & { content: string; shownVersion: number }) | null {
  const r = db.prepare('SELECT * FROM documents WHERE id=? AND deleted_at IS NULL').get(id) as any;
  if (!r) return null;
  const v = db.prepare('SELECT * FROM document_versions WHERE document_id=? AND version=?').get(id, version ?? r.version) as any;
  if (!v) return null;
  return { ...toMeta(r), content: v.content, shownVersion: v.version };
}
export const findDocumentByTitle = (title: string, agentId?: string) => listDocuments(agentId).find((d) => d.title.toLowerCase() === title.trim().toLowerCase()) ?? null;
export const documentVersions = (id: string): DocumentVersion[] =>
  (db.prepare('SELECT version, actor, reason, run_id, created_at, length(content) size FROM document_versions WHERE document_id=? ORDER BY version DESC').all(id) as any[]).map((v) => ({ version: v.version, actor: v.actor, reason: v.reason, runId: v.run_id, createdAt: v.created_at, size: v.size }));

interface Save { title: string; content: string; kind?: DocumentKind; agentId?: string | null; actor: Actor; reason?: string; runId?: string | null; chatId?: string | null }

export function createDocument(s: Save): DocumentMeta {
  const id = newId('doc');
  const t = now();
  db.transaction(() => {
    db.prepare('INSERT INTO documents(id,agent_id,title,kind,version,size,updated_by,created_at,updated_at) VALUES (?,?,?,?,1,?,?,?,?)').run(id, s.agentId ?? null, s.title.trim().slice(0, 160) || 'Untitled', s.kind ?? 'page', s.content.length, s.actor.name, t, t);
    db.prepare('INSERT INTO document_versions(document_id,version,content,actor,reason,run_id,created_at) VALUES (?,1,?,?,?,?,?)').run(id, s.content, s.actor.name, s.reason ?? 'Created', s.runId ?? null, t);
  })();
  recordChange({ actor: s.actor, targetType: 'document', targetId: id, targetLabel: s.title, action: 'create', reason: s.reason ?? 'Created', runId: s.runId, chatId: s.chatId, before: null, after: s.content, revBefore: 0, revAfter: 1, restorable: true });
  hub.emit({ type: 'changed', what: 'documents' });
  return toMeta(db.prepare('SELECT * FROM documents WHERE id=?').get(id));
}

/** Save a new version. `baseVersion` is the version the editor started from; a mismatch means someone saved in between. */
export function updateDocument(id: string, s: Partial<Save> & { content: string; actor: Actor; baseVersion?: number | null }): DocumentMeta {
  const result = db.transaction(() => {
    const r = db.prepare('SELECT * FROM documents WHERE id=? AND deleted_at IS NULL').get(id) as any;
    if (!r) throw new Error('document not found');
    if (s.baseVersion != null && s.baseVersion !== r.version) throw new VersionConflict(r.version);
    const prev = db.prepare('SELECT content FROM document_versions WHERE document_id=? AND version=?').get(id, r.version) as any;
    const prevContent: string = prev?.content ?? '';
    const title = s.title?.trim().slice(0, 160) || r.title;
    if (prev && prevContent === s.content && title === r.title) return { unchanged: true as const, meta: toMeta(r) };
    const next = r.version + 1;
    const t = now();
    db.prepare('UPDATE documents SET title=?, version=?, size=?, updated_by=?, updated_at=? WHERE id=?').run(title, next, s.content.length, s.actor.name, t, id);
    db.prepare('INSERT INTO document_versions(document_id,version,content,actor,reason,run_id,created_at) VALUES (?,?,?,?,?,?,?)').run(id, next, s.content, s.actor.name, s.reason ?? 'Edited', s.runId ?? null, t);
    return { unchanged: false as const, title, prevContent, revBefore: r.version, revAfter: next, meta: toMeta(db.prepare('SELECT * FROM documents WHERE id=?').get(id)) };
  })();
  if (result.unchanged) return result.meta;
  recordChange({ actor: s.actor, targetType: 'document', targetId: id, targetLabel: result.title, action: 'update', reason: s.reason ?? 'Edited', runId: s.runId, chatId: s.chatId, before: result.prevContent, after: s.content, revBefore: result.revBefore, revAfter: result.revAfter, restorable: true });
  hub.emit({ type: 'changed', what: 'documents' });
  return result.meta;
}

export function deleteDocument(id: string, actor: Actor) {
  const r = db.prepare('SELECT * FROM documents WHERE id=? AND deleted_at IS NULL').get(id) as any;
  if (!r) return;
  db.prepare('UPDATE documents SET deleted_at=? WHERE id=?').run(now(), id);
  recordChange({ actor, targetType: 'document', targetId: id, targetLabel: r.title, action: 'delete', reason: 'Deleted', revBefore: r.version, revAfter: r.version, restorable: true });
  hub.emit({ type: 'changed', what: 'documents' });
}

/** Bring back an earlier version as a new version (later versions stay in the history). */
export function restoreDocumentVersion(id: string, version: number, expectedCurrent: number | null, actor: Actor): DocumentMeta {
  const v = db.prepare('SELECT content FROM document_versions WHERE document_id=? AND version=?').get(id, version) as any;
  if (!v) throw new Error('version not found');
  return updateDocument(id, { content: v.content, actor, baseVersion: expectedCurrent, reason: `Restored version ${version}` });
}

registerCurrentRev('document', (id) => (db.prepare('SELECT version FROM documents WHERE id=?').get(id) as any)?.version ?? null);
registerRestorer('document', (c, opts) => {
  const r = db.prepare('SELECT * FROM documents WHERE id=?').get(c.target_id) as any;
  if (!r) return { ok: false, conflict: false, message: 'The document no longer exists.' };
  if (c.action === 'delete') {
    db.prepare('UPDATE documents SET deleted_at=NULL, updated_at=? WHERE id=?').run(now(), r.id);
    hub.emit({ type: 'changed', what: 'documents' });
    return { ok: true, note: 'Document restored.' };
  }
  if (r.version !== c.rev_after && !opts.overwriteLater) return { ok: false, conflict: true, message: `"${r.title}" was edited again (now version ${r.version}). Nothing was changed.` };
  if (c.action === 'create') {
    db.prepare('UPDATE documents SET deleted_at=? WHERE id=?').run(now(), r.id);
    hub.emit({ type: 'changed', what: 'documents' });
    return { ok: true, note: 'Document removed (it can be restored from history).' };
  }
  // A restore is itself a new version, so the edits being undone stay in the version list.
  updateDocument(r.id, { content: c.before ?? '', actor: opts.actor, reason: `Undid change from ${new Date(c.at).toISOString().slice(0, 16).replace('T', ' ')}` });
  return { ok: true, note: `Restored as version ${r.version + 1}; later versions are kept in the document's history.` };
});
