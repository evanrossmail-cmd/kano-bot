// The actions for an agent, a conversation or a tab, as a panel in the middle of the window. Nothing drops down from
// a button. It closes on Escape, on a click outside and when an action is chosen. Arrow keys move between actions.
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Modal } from './ui';

export interface MenuItem { label: string; hint?: string; icon?: ReactNode; danger?: boolean; disabled?: boolean; onSelect: () => void }
export type MenuEntry = MenuItem | 'divider' | { heading: string };

export function ActionPanel({ items, onClose, label, anchor }: { items: MenuEntry[]; onClose: () => void; label: string; anchor?: DOMRect | null }) {
  const ref = useRef<HTMLDivElement>(null);
  const buttons = () => [...(ref.current?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? [])];
  useEffect(() => { buttons()[0]?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    if (!anchor) return;
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); onClose(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [anchor, onClose]);
  const key = (e: KeyboardEvent) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const list = buttons(), at = list.indexOf(document.activeElement as HTMLButtonElement);
    (e.key === 'Home' ? list[0] : e.key === 'End' ? list.at(-1) : list[(at + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length])?.focus();
  };
  const list = (
    <div ref={ref} className="action-panel__list" onKeyDown={key}>
      {items.map((it, i) =>
        it === 'divider' ? <div key={i} className="menu__divider" role="separator" />
          : 'heading' in it ? <div key={i} className="menu__heading">{it.heading}</div>
          : (
            <button key={i} type="button" className={`menu__item${it.danger ? ' is-danger' : ''}`} disabled={it.disabled} onClick={() => { onClose(); it.onSelect(); }}>
              {it.icon && <span className="menu__icon">{it.icon}</span>}
              <span className="menu__label">{it.label}</span>
              {it.hint && <span className="menu__hint">{it.hint}</span>}
            </button>
          ),
      )}
    </div>
  );
  if (anchor) {
    const width = 236;
    const left = Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8));
    const top = Math.min(anchor.bottom + 4, window.innerHeight - 240);
    return createPortal(
      <div className="action-panel-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        <div className="action-panel action-panel--anchored" role="dialog" aria-label={label} style={{ top, left, width }}>
          {list}
        </div>
      </div>,
      document.body,
    );
  }
  return createPortal(
    <Modal title={label} className="action-panel" onClose={onClose}>
      {list}
    </Modal>,
    document.body,
  );
}
