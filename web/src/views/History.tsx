import { Choices } from '../components/Choices';
import { useState } from 'react';
import { Filter, History as HistoryIcon, Undo2 } from 'lucide-react';
import type { Change, ChangeDetail } from '@shared/types';
import { api, qs } from '../lib/api';
import { dateTime } from '../lib/format';
import { useAction, useLoad } from '../lib/hooks';
import { Async, Badge, Button, Empty, Notice, Page } from '../components/ui';

interface PreviewItem { change: Change; canRestore: boolean; conflict: boolean; note: string }
const ACTION: Record<Change['action'], string> = { create: 'created', update: 'changed', delete: 'deleted', send: 'sent', run: 'ran' };
const TYPES: [string, string][] = [['', 'Everything'], ['document', 'Documents'], ['file', 'Files'], ['task', 'Tasks'], ['goal', 'Goals'], ['fact', 'Memory'], ['agent', 'Agents'], ['rule', 'Rules'], ['setting', 'Settings'], ['routine', 'Routines'], ['external', 'Outside actions']];

/**
 * Change history: who changed what, when and why. Changes Kanto Bot made to its
 * own data and files can be put back. Things that left this Mac, such as a
 * sent email or a shell command, are listed but cannot be reversed here.
 */
export function HistoryView({ onBack }: { onBack?: () => void }) {
  const [type, setType] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const list = useLoad(() => api.get<Change[]>(`/history${qs({ targetType: type, limit: 150 })}`), [type], ['history']);
  const [picked, setPicked] = useState<string[]>([]);
  const [preview, setPreview] = useState<PreviewItem[] | null>(null);
  const [exclude, setExclude] = useState<string[]>([]);
  const [overwrite, setOverwrite] = useState<string[]>([]);
  const [results, setResults] = useState<{ id: string; ok: boolean; message: string }[] | null>(null);
  const [detail, setDetail] = useState<ChangeDetail | null>(null);
  const act = useAction();

  const toggle = (id: string) => { setPreview(null); setResults(null); setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id])); };
  const doPreview = () => act.run(async () => { setResults(null); setExclude([]); setOverwrite([]); setPreview(await api.post<PreviewItem[]>('/history/preview-undo', { ids: picked })); });
  const doUndo = () => act.run(async () => {
    setResults(await api.post('/history/undo', { ids: picked, exclude, overwriteLater: overwrite }));
    setPreview(null); setPicked([]); list.reload();
  });
  const showDetail = (c: Change) => act.run(async () => { setDetail(detail?.id === c.id ? null : await api.get<ChangeDetail>(`/history/${c.id}`)); });
  const flip = (arr: string[], set: (v: string[]) => void, id: string) => set(arr.includes(id) ? arr.filter((x) => x !== id) : [...arr, id]);
  const activeLabel = TYPES.find(([v]) => v === type)?.[1] ?? 'Everything';

  return (
    <Page
      title="History"
      subtitle="Every change, who made it, and what can be put back"
      onBack={onBack}
      actions={
        <Button
          size="sm"
          variant={type ? 'primary' : 'secondary'}
          icon={<Filter size={13} />}
          onClick={() => setShowFilters((v) => !v)}
        >
          {type ? `Filter: ${activeLabel}` : 'Filter'}
        </Button>
      }
    >
      {showFilters && (
        <div className="clean-composer" style={{ marginBottom: 14 }}>
          <Choices
            value={type}
            onChange={(e) => { setType(e.target.value); setPicked([]); setPreview(null); }}
            aria-label="Kind of change"
          >
            {TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </Choices>
        </div>
      )}
      {results && (
        <Notice tone={results.every((r) => r.ok) ? 'ok' : 'warn'}>
          {results.filter((r) => r.ok).length} put back{results.some((r) => !r.ok) ? `, ${results.filter((r) => !r.ok).length} left as they were` : ''}.
          <ul className="plain">{results.filter((r) => !r.ok).map((r) => <li key={r.id}>{r.message}</li>)}</ul>
        </Notice>
      )}
      {picked.length > 0 && !preview && (
        <div className="selection-bar"><span>{picked.length} selected</span><Button size="sm" variant="primary" icon={<Undo2 size={14} />} busy={act.busy} onClick={doPreview}>Preview undo</Button><Button size="sm" variant="ghost" onClick={() => setPicked([])}>Clear</Button></div>
      )}
      {preview && (
        <div className="form form--card">
          <b>Before anything is put back</b>
          <ul className="rows">
            {preview.map((p) => (
              <li key={p.change.id} className="rowitem rowitem--stack">
                <div className="rowitem__line"><div className="rowitem__main"><b>{p.change.targetLabel}</b><span>{p.note}</span></div>
                  {!p.canRestore ? <Badge>Cannot be reversed</Badge> : p.conflict ? <Badge tone="warn">Edited since</Badge> : <Badge tone="ok">Will be restored</Badge>}</div>
                {p.canRestore && (
                  <div className="rowitem__actions">
                    <label className="check"><input type="checkbox" checked={!exclude.includes(p.change.id)} onChange={() => flip(exclude, setExclude, p.change.id)} /> Include</label>
                    {p.conflict && !exclude.includes(p.change.id) && <label className="check"><input type="checkbox" checked={overwrite.includes(p.change.id)} onChange={() => flip(overwrite, setOverwrite, p.change.id)} /> Restore anyway and discard the later edit</label>}
                    {p.conflict && !overwrite.includes(p.change.id) && !exclude.includes(p.change.id) && <span className="muted">Left alone unless you tick the box, so the later edit is kept.</span>}
                  </div>
                )}
              </li>
            ))}
          </ul>
          <div className="form__row"><Button variant="primary" busy={act.busy} disabled={!preview.some((p) => p.canRestore && !exclude.includes(p.change.id))} onClick={doUndo}>Put these back</Button><Button variant="ghost" onClick={() => setPreview(null)}>Cancel</Button></div>
        </div>
      )}
      <Async state={list}>{(changes) => changes.length === 0 ? <Empty icon={<HistoryIcon size={28} />} title="No changes recorded yet">When you or an agent creates, edits or deletes something, it is listed here.</Empty> : (
        <ul className="history">
          {changes.map((c) => (
            <li key={c.id} className={`change${c.undoneAt ? ' is-undone' : ''}`}>
              <input type="checkbox" checked={picked.includes(c.id)} onChange={() => toggle(c.id)} disabled={!c.restorable || !!c.undoneAt} aria-label={`Select ${c.targetLabel}`} title={c.restorable ? undefined : c.restoreNote ?? 'Cannot be reversed'} />
              <div className="change__main">
                <div className="change__line"><b>{c.actor.name}</b> {ACTION[c.action]} <span className="change__target">{c.targetLabel}</span></div>
                <div className="change__sub">{dateTime(c.at)}{c.reason ? ` · ${c.reason}` : ''}{c.undoneAt ? ` · undone ${dateTime(c.undoneAt)}` : ''}{!c.restorable && c.restoreNote ? ` · ${c.restoreNote}` : ''}</div>
                {detail?.id === c.id && (
                  <div className="diff">
                    <div><span className="diff__label">Before</span><pre className="code code--tall">{detail.before ?? '(did not exist)'}</pre></div>
                    <div><span className="diff__label">After</span><pre className="code code--tall">{detail.after ?? '(removed)'}</pre></div>
                  </div>
                )}
              </div>
              {c.hasDiff && <button type="button" className="link-btn" onClick={() => showDetail(c)}>{detail?.id === c.id ? 'Hide' : 'Compare'}</button>}
              {!c.restorable && <Badge>Not reversible</Badge>}
            </li>
          ))}
        </ul>
      )}</Async>
    </Page>
  );
}
