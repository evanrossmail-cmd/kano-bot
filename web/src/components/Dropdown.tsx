// Square, searchable collapsible selector for providers and models.
import { useContext, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Check, ChevronDown, ChevronUp, Pencil, Search, X } from 'lucide-react';
import { FieldLabel } from './Choices';

export interface DropdownOption {
  value: string;
  label: string;
  badge?: string;
  badgeTone?: 'ok' | 'muted';
  disabled?: boolean;
}

export function Dropdown({
  value,
  onChange,
  options,
  placeholder = 'Choose…',
  icon,
  disabled,
  footerAction,
  'aria-label': ariaLabel,
}: {
  value: string;
  onChange: (value: string) => void;
  options: DropdownOption[];
  placeholder?: string;
  icon?: (value: string) => ReactNode;
  disabled?: boolean;
  footerAction?: { label: string; onSelect: () => void };
  'aria-label'?: string;
}) {
  const field = useContext(FieldLabel);
  const name = ariaLabel ?? field;
  const wrapRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  const selectedIndex = options.findIndex((o) => o.value === value);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : null;
  const q = query.trim().toLowerCase();
  const searchable = options.length > 6;
  const shown = searchable && q
    ? options.filter((o) => o.label.toLowerCase().includes(q) || (o.badge ?? '').toLowerCase().includes(q))
    : options;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
        setQuery('');
      }
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        setQuery('');
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (searchable) searchRef.current?.focus({ preventScroll: true });
    const box = listRef.current;
    const on = box?.querySelector<HTMLElement>('[aria-checked="true"]');
    if (box && on) box.scrollTop = on.offsetTop - box.offsetTop - (box.clientHeight - on.offsetHeight) / 2;
  }, [open, searchable]);

  const choose = (opt: DropdownOption | undefined) => {
    if (!opt || opt.disabled || disabled) return;
    onChange(opt.value);
    setOpen(false);
    setQuery('');
  };

  const onOptionKey = (e: KeyboardEvent<HTMLElement>, opt: DropdownOption) => {
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      choose(opt);
      return;
    }
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!step && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const usable = shown.filter((x) => !x.disabled);
    const at = usable.findIndex((x) => x.value === opt.value);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? usable.length - 1 : (at + step + usable.length) % usable.length;
    const targetVal = usable[next]?.value;
    if (targetVal !== undefined) {
      const els = [...(listRef.current?.querySelectorAll<HTMLElement>('[role="radio"]') ?? [])];
      els.find((el) => el.dataset.value === targetVal)?.focus();
    }
  };

  return (
    <div ref={wrapRef} className={`dropdown${open ? ' is-open' : ''}${disabled ? ' is-disabled' : ''}`}>
      <button
        type="button"
        className="dropdown__trigger"
        disabled={disabled}
        aria-expanded={open}
        aria-label={name ? `${name}: ${selected?.label ?? placeholder}` : undefined}
        onClick={() => {
          setOpen((v) => !v);
          if (open) setQuery('');
        }}
      >
        <span className="dropdown__value">
          {selected && icon?.(selected.value)}
          <span className={selected ? 'dropdown__text' : 'dropdown__placeholder'}>{selected?.label ?? placeholder}</span>
          {selected?.badge && (
            <span className={`dropdown__badge${selected.badgeTone === 'ok' ? ' is-ok' : ''}`}>{selected.badge}</span>
          )}
        </span>
        <span className="dropdown__chev" aria-hidden="true">
          {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </span>
      </button>

      {open && (
        <div className="dropdown__panel">
          {searchable && (
            <div className="dropdown__search-wrap">
              <Search size={12} className="dropdown__search-icon" aria-hidden="true" />
              <input
                ref={searchRef}
                type="search"
                className="dropdown__search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`Search ${options.length} options…`}
                aria-label={`Search ${name ?? 'options'}`}
                autoComplete="off"
                spellCheck={false}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    const usable = shown.filter((o) => !o.disabled);
                    if (usable.length === 1) choose(usable[0]);
                  }
                }}
              />
              {query && (
                <button type="button" className="dropdown__search-clear" onClick={() => setQuery('')} aria-label="Clear search">
                  <X size={12} />
                </button>
              )}
            </div>
          )}

          <div ref={listRef} className="dropdown__list" role="radiogroup" aria-label={name}>
            {shown.map((opt) => {
              const isSelected = opt.value === value;
              return (
                <div
                  key={opt.value}
                  role="radio"
                  data-value={opt.value}
                  className="dropdown__item"
                  aria-checked={isSelected}
                  aria-disabled={opt.disabled || undefined}
                  tabIndex={opt.disabled ? -1 : 0}
                  onKeyDown={(e) => onOptionKey(e, opt)}
                  onClick={(e) => {
                    e.preventDefault();
                    choose(opt);
                  }}
                >
                  <span className="dropdown__item-main">
                    {icon?.(opt.value)}
                    <span className="dropdown__item-label">{opt.label}</span>
                  </span>
                  <span className="dropdown__item-right">
                    {opt.badge && <span className={`dropdown__badge${opt.badgeTone === 'ok' ? ' is-ok' : ''}`}>{opt.badge}</span>}
                    {isSelected && <Check size={12} aria-hidden="true" />}
                  </span>
                </div>
              );
            })}
            {shown.length === 0 && (
              <div className="dropdown__none">{options.length ? `No matches for "${query}"` : 'Nothing to choose from yet'}</div>
            )}
          </div>

          {footerAction && (
            <button
              type="button"
              className="dropdown__footer"
              onClick={() => {
                setOpen(false);
                setQuery('');
                footerAction.onSelect();
              }}
            >
              <Pencil size={12} aria-hidden="true" />
              <span>{footerAction.label}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
