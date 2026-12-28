// Kanto-styled action menu: drops down directly from its trigger button (or cursor on right-click)
// with crisp square edges, keyboard navigation, Escape/outside-click dismissal, and viewport clamping.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent as RMouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Modal } from './ui';

export interface MenuItem { label: string; hint?: string; icon?: ReactNode; danger?: boolean; disabled?: boolean; onSelect: () => void }
export type MenuEntry = MenuItem | 'divider' | { heading: string };
export interface AnchorRect { left: number; right: number; top: number; bottom: number }

export function anchorFromEvent(e: RMouseEvent<HTMLElement>): AnchorRect {
  if (e.type === 'contextmenu') {
    return { left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY };
  }
  const r = e.currentTarget.getBoundingClientRect();
  return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
}

export function ActionPanel({
  items,
  onClose,
  label,
  anchor,
  align,
}: {
  items: MenuEntry[];
  onClose: () => void;
  label: string;
  anchor?: AnchorRect | null;
  align?: 'left' | 'right';
}) {
  const ref = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const width = 236;

  const buttons = () => [...(ref.current?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? [])];
  useEffect(() => { buttons()[0]?.focus({ preventScroll: true }); }, []);
  // The anchored panel gives focus back to what opened it, unless the chosen action moved it. (Modal does its own.)
  const anchored = !!anchor;
  useEffect(() => {
    if (!anchored) return;
    return () => { if (opener?.isConnected && document.activeElement === document.body) opener.focus({ preventScroll: true }); };
  }, [anchored, opener]);
  useEffect(() => {
    if (!anchor) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); onClose(); }
    };
    const onResize = () => onClose();
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onResize);
    };
  }, [anchor, onClose]);

  useLayoutEffect(() => {
    if (!anchor) return;
    const h = panelRef.current?.offsetHeight ?? 200;
    const w = panelRef.current?.offsetWidth ?? width;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const useRight = align === 'right' || (align !== 'left' && anchor.left + w > vw - 8);
    const rawLeft = useRight ? anchor.right - w : anchor.left;
    const left = Math.max(8, Math.min(rawLeft, vw - w - 8));
    const below = anchor.bottom + 4;
    const top = below + h <= vh - 8 ? below : Math.max(8, anchor.top - h - 4);
    setPos({ top, left });
  }, [anchor, align, items.length]);

  const key = (e: KeyboardEvent) => {
    const tab = anchored && e.key === 'Tab';
    if (!tab && !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const list = buttons(), at = list.indexOf(document.activeElement as HTMLButtonElement);
    (e.key === 'Home' ? list[0] : e.key === 'End' ? list.at(-1) : list[(at + (e.key === 'ArrowDown' || (tab && !e.shiftKey) ? 1 : -1) + list.length) % list.length])?.focus();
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
    const fallbackLeft = Math.max(8, Math.min(align === 'right' ? anchor.right - width : anchor.left, window.innerWidth - width - 8));
    const fallbackTop = Math.max(8, Math.min(anchor.bottom + 4, window.innerHeight - 180));
    return createPortal(
      <div className="action-panel-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        <div
          ref={panelRef}
          className="action-panel action-panel--anchored"
          role="dialog"
          aria-label={label}
          style={{ top: pos?.top ?? fallbackTop, left: pos?.left ?? fallbackLeft, width }}
        >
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
