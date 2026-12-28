import { useEffect, useState } from 'react';
import { ChevronLeft, FilePlus2, FileText, History, Pencil, Trash2 } from 'lucide-react';
import type { Agent, DocumentMeta, DocumentVersion } from '@shared/types';
import { api, ApiError } from '../../lib/api';
import { ago, bytes, dateTime } from '../../lib/format';
import { useAction, useLoad } from '../../lib/hooks';
import { useStore } from '../../store';
import { Markdown } from '../Markdown';
import { FileMark } from '../ServiceMark';
import { Async, Badge, Button, ConfirmButton, Empty, Notice, Segmented } from '../ui';

type Doc = DocumentMeta & { content: string; shownVersion: number; versions: DocumentVersion[] };
const KIND: Record<DocumentMeta['kind'], string> = { page: 'Page', note: 'Note', file: 'File' };

/** The Documents tab: everything an agent has written (plus shared documents). Each one opens in a tab of its own. */
export function DocumentsPanel({ agent }: { agent: Agent }) {
  const show = useStore((s) => s.showDocument);
  const list = useLoad(() => api.get<DocumentMeta[]>(`/documents?agentId=${agent.id}`), [agent.id], ['documents']);
  const create = useAction();

  const add = () => create.run(async () => {
    const d = await api.post<DocumentMeta>('/documents', { title: 'Untitled note', content: '', kind: 'note', agentId: agent.id });
    show(agent.id, d.id, d.title);
  });

  return (
    <div className="panel">
      <div className="panel__head">
        <div className="panel__title">Pages and documents</div>
        <Button size="sm" icon={<FilePlus2 size={14} />} busy={create.busy} onClick={add}>New note</Button>
      </div>
      <div className="panel__scroll">
        <Async state={list}>{(docs) => docs.length === 0 ? (
          <Empty icon={<FileText size={26} />} title="Nothing written yet">When {agent.name} writes a page, a plan or a note, it is kept here with every earlier version.</Empty>
        ) : (
          <ul className="list">
            {docs.map((d) => (
              <li key={d.id}>
                <button type="button" className="list__row" onClick={() => show(agent.id, d.id, d.title)}>
                  <FileMark name={d.title} mime={d.mime} kind={d.kind} size={16} className="list__icon" />
                  <span className="list__main"><span className="list__title">{d.title}</span><span className="list__sub">{KIND[d.kind]} · version {d.version} · {ago(d.updatedAt)} by {d.updatedBy} · {bytes(d.size)}{d.agentId ? '' : ' · shared'}</span></span>
                </button>
              </li>
            ))}
          </ul>
        )}</Async>
      </div>
    </div>
  );
}

/** One document in its own workspace tab. The tab takes the document's title; deleting the document closes the tab. */
export function DocumentTab({ agent, id, tabId }: { agent: Agent; id: string; tabId: string }) {
  const { closeTab, openTab } = useStore.getState();
  const retitle = (title: string) => useStore.setState((s) => {
    const w = s.workspaces[agent.id];
    if (!w || !w.tabs.some((t) => t.id === tabId && t.title !== title)) return {};
    return { workspaces: { ...s.workspaces, [agent.id]: { ...w, tabs: w.tabs.map((t) => (t.id === tabId ? { ...t, title } : t)) } } };
  });
  return <DocumentView id={id} onTitle={retitle} onBack={() => openTab(agent.id, 'documents')} onGone={() => { closeTab(agent.id, tabId); openTab(agent.id, 'documents'); }} />;
}

/** Edits not saved yet, by document: opening another tab must not throw them away. */
const unsavedDocs = new Map<string, { text: string; title: string; base: number }>();

function DocumentView({ id, onBack, onGone, onTitle }: { id: string; onBack: () => void; onGone: () => void; onTitle: (title: string) => void }) {
  const [version, setVersion] = useState<number | null>(null); // null = the current version
  const doc = useLoad(() => api.get<Doc>(`/documents/${id}${version ? `?version=${version}` : ''}`), [id, version], ['documents']);
  const kept = unsavedDocs.get(id);
  const [mode, setMode] = useState<'view' | 'edit' | 'versions'>(kept ? 'edit' : 'view');
  const [text, setText] = useState(kept?.text ?? '');
  const [title, setTitle] = useState(kept?.title ?? '');
  const [base, setBase] = useState(kept?.base ?? 0);
  useEffect(() => { if (mode === 'edit') unsavedDocs.set(id, { text, title, base }); else unsavedDocs.delete(id); }, [id, mode, text, title, base]);
  const [conflict, setConflict] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const act = useAction();
  const d = doc.data;
  const viewingOld = !!d && d.shownVersion !== d.version;
  const shownTitle = d?.title;
  useEffect(() => { if (shownTitle) onTitle(shownTitle); }, [shownTitle]); // eslint-disable-line react-hooks/exhaustive-deps

  // Start editing from what is on screen; later server changes do not overwrite what you are typing.
  const startEdit = () => { if (!d) return; setText(d.content); setTitle(d.title); setBase(d.version); setConflict(null); setError(null); setMode('edit'); };
  useEffect(() => { if (mode !== 'edit') { setConflict(null); setError(null); } }, [mode]);

  const save = (force = false) => act.run(async () => {
    setError(null);
    await api.put(`/documents/${id}`, { content: text, title, baseVersion: force && d ? d.version : base, reason: force ? 'Edited by you (kept over a newer version)' : 'Edited by you' });
    setConflict(null); setMode('view'); doc.reload();
  }, (msg, e) => {
    if (e instanceof ApiError && e.status === 409) { setConflict(msg); doc.reload(); } else setError(msg);
  });
  const restore = (v: number) => act.run(async () => {
    if (!d) return;
    await api.post(`/documents/${id}/restore`, { version: v, expectedCurrent: d.version });
    setVersion(null); setMode('view'); doc.reload();
  }, (msg) => setError(msg));
  const remove = () => act.run(async () => { await api.del(`/documents/${id}`); onGone(); });

  return (
    <div className="panel">
      <div className="panel__head">
        <button type="button" className="panel__back" onClick={onBack} title="Show all documents"><ChevronLeft size={16} /> All</button>
        <div className="panel__title panel__title--grow">{d?.title ?? 'Document'}</div>
        {d && mode !== 'edit' && <Segmented label="View" value={mode} onChange={(m) => { setMode(m); if (m === 'view') setVersion(null); }} options={[{ value: 'view', label: 'Read' }, { value: 'versions', label: <><History size={13} /> {d.versions.length}</> }]} />}
        {d && mode === 'view' && !viewingOld && <Button size="sm" icon={<Pencil size={13} />} onClick={startEdit}>Edit</Button>}
      </div>
      <div className="panel__scroll">
        {doc.data === undefined && !doc.loading && <Empty icon={<FileText size={26} />} title="This document is not available" action={<Button onClick={onGone}>Close this tab</Button>}>It may have been deleted. Deleted documents can be put back from Settings → History.</Empty>}
        {(doc.data !== undefined || doc.loading) && <Async state={doc}>{(d) => (
          <>
            {error && <Notice tone="error">{error}</Notice>}
            {viewingOld && mode !== 'edit' && (
              <Notice tone="warn" action={<span className="confirm"><Button size="sm" variant="agent" busy={act.busy} onClick={() => restore(d.shownVersion)}>Restore this version</Button><Button size="sm" variant="ghost" onClick={() => setVersion(null)}>Back to current</Button></span>}>
                You are looking at version {d.shownVersion}. The current one is version {d.version}. Restoring makes a new version; nothing is lost.
              </Notice>
            )}
            {mode === 'edit' && (
              <div className="doc-edit">
                {conflict && (
                  <Notice tone="warn" action={<span className="confirm"><Button size="sm" busy={act.busy} onClick={() => save(true)}>Keep mine as the newest</Button><Button size="sm" variant="ghost" onClick={() => { setText(d.content); setTitle(d.title); setBase(d.version); setConflict(null); }}>Load the newer one</Button></span>}>
                    {conflict} Your text is still here. Nothing has been overwritten; both stay in the history whichever you choose.
                  </Notice>
                )}
                <input className="text-input" value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Title" />
                <textarea className="doc-edit__text" value={text} onChange={(e) => setText(e.target.value)} spellCheck={d.mime !== 'text/html'} aria-label="Content" />
                <div className="card__actions">
                  <Button variant="agent" busy={act.busy} onClick={() => save()}>Save as a new version</Button>
                  <Button variant="ghost" onClick={() => setMode('view')}>Cancel</Button>
                </div>
              </div>
            )}
            {mode === 'view' && (
              d.mime === 'text/html' || /^\s*(<!doctype html|<html[\s>])/i.test(d.content)
                ? <><iframe className="doc-frame" title={d.title} sandbox="" src={`/api/documents/${d.id}/render?version=${d.shownVersion}`} /><p className="card__fine">Shown in a locked frame: scripts in a page never run.</p></>
                : d.content.trim() ? <div className="doc-read"><Markdown text={d.content} /></div> : <Empty title="This note is empty" action={<Button onClick={startEdit}>Write something</Button>} />
            )}
            {mode === 'versions' && (
              <>
                <ul className="list">
                  {[...d.versions].reverse().map((v) => (
                    <li key={v.version}>
                      <button type="button" className={`list__row${v.version === d.shownVersion ? ' is-selected' : ''}`} onClick={() => { setVersion(v.version === d.version ? null : v.version); setMode('view'); }}>
                        <span className="list__main"><span className="list__title">Version {v.version}{v.version === d.version && <> <Badge tone="ok">current</Badge></>}</span><span className="list__sub">{dateTime(v.createdAt)} · {v.actor} · {v.reason || 'no note'} · {bytes(v.size)}</span></span>
                      </button>
                    </li>
                  ))}
                </ul>
                <div className="panel__danger"><ConfirmButton variant="ghost" icon={<Trash2 size={14} />} confirm="Delete this document" busy={act.busy} onConfirm={remove}>Delete document</ConfirmButton><span className="card__fine">Deleting can be undone from Settings → History.</span></div>
              </>
            )}
          </>
        )}</Async>}
      </div>
    </div>
  );
}
