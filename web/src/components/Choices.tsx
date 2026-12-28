// Every choice in Kanto is visible on the page: there are no dropdown menus. This takes the same value, onChange and
// <option> children as a <select>. A few options sit side by side; a longer list scrolls in place and can be searched.
import { Children, Fragment, createContext, isValidElement, useContext, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

/** The name of the Field around a control, for controls a <label> cannot name. */
export const FieldLabel = createContext<string | undefined>(undefined);

interface Option { value: string; label: string; disabled: boolean; index: number }

const textOf = (node: ReactNode): string => Children.toArray(node).map((n) => (typeof n === 'string' || typeof n === 'number' ? String(n) : '')).join('');

function optionsOf(children: ReactNode): Option[] {
  return Children.toArray(children).flatMap((child): Option[] => {
    if (!isValidElement(child)) return [];
    const props = child.props as { value?: string | number; disabled?: boolean; children?: ReactNode };
    if (child.type === Fragment) return optionsOf(props.children);
    const label = textOf(props.children);
    return [{ value: String(props.value ?? label), label, disabled: !!props.disabled, index: 0 }];
  });
}

/** More options than this, or more text than a few rows hold, becomes a list that scrolls in place. */
const MOST = 12, MOST_TEXT = 240;

export function Choices({ value, onChange, children, icon, disabled, required, small, searchable = true, 'aria-label': ariaLabel }: {
  value: string | number; onChange: (e: { target: { value: string } }) => void; children: ReactNode;
  icon?: (value: string) => ReactNode;
  disabled?: boolean; required?: boolean; small?: boolean; searchable?: boolean; 'aria-label'?: string;
}) {
  const field = useContext(FieldLabel);
  const name = ariaLabel ?? field;
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const current = String(value);
  // A blank option that has to be replaced is only a prompt, so it is not offered as a choice.
  const all = optionsOf(children).filter((o) => !(required && o.value === '')).map((o, index) => ({ ...o, index }));
  // Two options can share a value. As in a <select>, only the first of them is the one chosen.
  const chosen = all.find((o) => o.value === current)?.index ?? -1;
  const long = all.length > MOST || all.reduce((n, o) => n + o.label.length, 0) > MOST_TEXT;
  const search = searchable && all.length > MOST;
  const q = query.trim().toLowerCase();
  const shown = search && q ? all.filter((o) => o.label.toLowerCase().includes(q)) : all;
  const usable = shown.filter((o) => !o.disabled);
  const stop = (usable.find((o) => o.index === chosen) ?? usable[0])?.index;

  // Bring the current choice into view inside its own list, without scrolling the page.
  useEffect(() => {
    const box = list.current, on = box?.querySelector<HTMLElement>('[aria-checked="true"]');
    if (box && on && long) box.scrollTop = on.offsetTop - box.offsetTop - (box.clientHeight - on.offsetHeight) / 2;
  }, [long, current]);

  const choose = (o: Option | undefined) => { if (o && !o.disabled && !disabled && o.value !== current) onChange({ target: { value: o.value } }); };
  const key = (e: KeyboardEvent<HTMLElement>, o: Option) => {
    if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); choose(o); return; }
    const step = ['ArrowRight', 'ArrowDown'].includes(e.key) ? 1 : ['ArrowLeft', 'ArrowUp'].includes(e.key) ? -1 : 0;
    if (!step && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const at = usable.findIndex((x) => x.index === o.index);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? usable.length - 1 : (at + step + usable.length) % usable.length;
    // Moving only moves the focus. Some choices save straight away, so choosing takes Space or Enter.
    list.current?.querySelector<HTMLElement>(`[data-index="${usable[next]?.index}"]`)?.focus();
  };

  return (
    <div className={`optionset${long ? ' optionset--list' : ''}${small ? ' optionset--small' : ''}${disabled ? ' is-disabled' : ''}`}>
      {search && <input type="search" className="optionset__search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={`Search ${all.length} options`} aria-label={`Search ${name ?? 'options'}`} disabled={disabled} autoComplete="off" spellCheck={false}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (usable.length === 1) choose(usable[0]); } }} />}
      <div ref={list} className="optionset__options" role="radiogroup" aria-label={name} aria-required={required || undefined} aria-disabled={disabled || undefined}>
        {/* Not <button>: a <label> around this would pass clicks on its text to the first button and change the choice. */}
        {shown.map((o) => (
          <div
            key={o.index} role="radio" data-index={o.index} data-value={o.value} className="optionset__option" aria-checked={o.index === chosen} aria-disabled={o.disabled || disabled || undefined}
            tabIndex={!disabled && o.index === stop ? 0 : -1} onKeyDown={(e) => key(e, o)} onClick={(e) => { e.preventDefault(); choose(o); }}
          >{icon?.(o.value)}{o.label}</div>
        ))}
        {shown.length === 0 && <div className="optionset__none">{all.length ? 'Nothing matches' : 'Nothing to choose from yet'}</div>}
      </div>
      {required && <input className="optionset__required" required value={current} onChange={() => {}} tabIndex={-1} aria-hidden="true" />}
    </div>
  );
}
