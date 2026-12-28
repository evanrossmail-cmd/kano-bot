// Small shared building blocks. Kept plain on purpose: one look for buttons,
// fields, notices and empty states across the whole app.
import { FieldLabel } from './Choices';
import { createContext, useContext, useId, useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { AlertTriangle, CircleAlert, Info, LoaderCircle, X, type LucideIcon } from 'lucide-react';
import type { Loaded } from '../lib/hooks';

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'agent'; size?: 'sm' | 'md'; busy?: boolean; icon?: ReactNode };
export function Button({ variant = 'secondary', size = 'md', busy, icon, children, className, disabled, ...rest }: BtnProps) {
  return (
    <button type="button" {...rest} disabled={disabled || busy} className={`btn btn--${variant}${size === 'sm' ? ' btn--sm' : ''} ${className ?? ''}`}>
      {busy ? <Spinner size={14} /> : icon}
      {children}
    </button>
  );
}

export function IconButton({ label, children, className, plain, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; plain?: boolean }) {
  return <button type="button" {...rest} aria-label={label} title={label} className={`icon-btn${plain ? ' icon-btn--plain' : ''} ${className ?? ''}`}>{children}</button>;
}

export function Spinner({ size = 16 }: { size?: number }) {
  return <LoaderCircle size={size} className="spin" aria-label="Loading" />;
}

export function Notice({ tone = 'info', children, action }: { tone?: 'info' | 'warn' | 'error' | 'ok'; children: ReactNode; action?: ReactNode }) {
  const Icon = tone === 'error' ? CircleAlert : tone === 'warn' ? AlertTriangle : Info;
  return (
    <div className={`note is-${tone}`} role={tone === 'error' ? 'alert' : undefined}>
      <Icon size={15} className="note__icon" />
      <div className="note__text">{children}</div>
      {action}
    </div>
  );
}

export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      {icon && <div className="empty__icon">{icon}</div>}
      <div className="empty__title">{title}</div>
      {children && <div className="empty__text">{children}</div>}
      {action && <div className="empty__action">{action}</div>}
    </div>
  );
}

/** Shows the loading, failed and loaded states of something fetched with useLoad. */
export function Async<T>({ state, children, loadingLabel = 'Loading…' }: { state: Loaded<T>; children: (data: T) => ReactNode; loadingLabel?: string }) {
  if (state.data === undefined && state.loading) return <div className="loading"><Spinner /> {loadingLabel}</div>;
  if (state.data === undefined) return <Notice tone="error" action={<Button size="sm" onClick={state.reload}>Try again</Button>}>{state.error ?? 'Could not load this.'}</Notice>;
  return <>{state.error && <Notice tone="warn" action={<Button size="sm" onClick={state.reload}>Retry</Button>}>Showing what was loaded before. {state.error}</Notice>}{children(state.data)}</>;
}

export function Modal({ title, onClose, children, footer, wide, className }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const key = (event: KeyboardEvent) => {
      const dialogs = document.querySelectorAll('.modal-layer .modal');
      if (dialogs[dialogs.length - 1] !== dialog) return;
      if (event.key === 'Escape') {
        if (event.defaultPrevented) return;
        event.stopImmediatePropagation();
        close.current();
      }
      if (event.key !== 'Tab') return;
      const focusable = [...dialog.querySelectorAll<HTMLElement>(
        'a[href], button, input, select, textarea, [tabindex], [contenteditable="true"]'
      )].filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && el.getClientRects().length > 0);
      const first = focusable[0], last = focusable.at(-1);
      const active = document.activeElement;
      if (!first || !dialog.contains(active) || (event.shiftKey ? active === first || active === dialog : active === last)) {
        event.preventDefault();
        ((event.shiftKey ? last : first) ?? dialog).focus();
      }
    };
    window.addEventListener('keydown', key);
    if (!dialog.contains(document.activeElement)) dialog.focus({ preventScroll: true });
    return () => {
      window.removeEventListener('keydown', key);
      if (opener?.isConnected && (document.activeElement === document.body || dialog.contains(document.activeElement))) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [opener]);
  return (
    <div className="modal-layer" role="presentation">
      <div className="modal-scrim" onClick={onClose} />
      <div ref={ref} tabIndex={-1} className={`modal${wide ? ' modal--wide' : ''} ${className ?? ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="modal__head">
          <div id={titleId} className="modal__title">{title}</div>
          <IconButton label="Close" plain onClick={onClose}><X size={18} /></IconButton>
        </div>
        <div className="modal__body">{children}</div>
        {footer && <div className="modal__foot">{footer}</div>}
      </div>
    </div>
  );
}

export function Field({ label, hint, children, error, group }: { label: string; hint?: ReactNode; children: ReactNode; error?: string | null; /** Holds more than one control, so clicking its name must not press the first. */ group?: boolean }) {
  const Wrap = group ? 'div' : 'label';
  // The hint sits outside the <label> so the field's accessible name is just its label.
  return (
    <div className="field">
      <Wrap className="field__wrap"><span className="field__label">{label}</span><FieldLabel.Provider value={label}>{children}</FieldLabel.Provider></Wrap>
      {error ? <span className="field__error">{error}</span> : hint ? <span className="field__hint">{hint}</span> : null}
    </div>
  );
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} className={`toggle${checked ? ' is-on' : ''}`} onClick={() => onChange(!checked)}>
      <span className="toggle__knob" />
    </button>
  );
}

/** Brings the chosen item of a row that scrolls sideways into sight, without moving the page. */
export function useChosenInSight<E extends HTMLElement = HTMLDivElement>(value: unknown) {
  const box = useRef<E>(null);
  useEffect(() => {
    const on = box.current?.querySelector<HTMLElement>('.is-on');
    let row = on?.parentElement;
    while (row && row !== box.current && row.scrollWidth <= row.clientWidth) row = row.parentElement;
    if (!row || !on) return;
    const a = row.getBoundingClientRect(), b = on.getBoundingClientRect();
    if (b.left < a.left) row.scrollLeft -= a.left - b.left + 12;
    else if (b.right > a.right) row.scrollLeft += b.right - a.right + 12;
  }, [value]);
  return box;
}

export function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { value: T; label: ReactNode; title?: string; icon?: LucideIcon }[]; label: string }) {
  const box = useChosenInSight(value);
  return (
    <div className="seg" role="tablist" aria-label={label} ref={box}>
      {options.map((o) => (
        <button key={o.value} type="button" role="tab" aria-selected={o.value === value} title={o.title} className={`seg__item${o.value === value ? ' is-on' : ''}`} onClick={() => onChange(o.value)}>
          {o.icon && <o.icon size={14} aria-hidden />}{o.label}
        </button>
      ))}
    </div>
  );
}

export function Badge({ tone = 'neutral', children, title }: { tone?: 'neutral' | 'ok' | 'warn' | 'error' | 'agent'; children: ReactNode; title?: string }) {
  return <span className={`badge is-${tone}`} title={title}>{children}</span>;
}

export function Section({ title, icon: Icon, hint, action, children }: { title: ReactNode; icon?: LucideIcon; hint?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="section">
      <div className="section__head">
        <div><h3 className="section__title">{Icon && <Icon size={16} aria-hidden />}{title}</h3>{hint && <p className="section__hint">{hint}</p>}</div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** A button that asks once more before doing something that cannot be taken back. */
export function ConfirmButton({ children, confirm, onConfirm, variant = 'secondary', size = 'sm', busy, icon, disabled, 'aria-label': ariaLabel, title }: { children: ReactNode; confirm: string; onConfirm: () => void; variant?: BtnProps['variant']; size?: 'sm' | 'md'; busy?: boolean; icon?: ReactNode; disabled?: boolean; 'aria-label'?: string; title?: string }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => { if (!armed) return; const t = setTimeout(() => setArmed(false), 5000); return () => clearTimeout(t); }, [armed]);
  if (!armed) return <Button variant={variant} size={size} busy={busy} icon={icon} disabled={disabled} aria-label={ariaLabel} title={title} onClick={() => setArmed(true)}>{children}</Button>;
  return (
    <span className="confirm">
      <Button variant="danger" size={size} busy={busy} onClick={() => { setArmed(false); onConfirm(); }}>{confirm}</Button>
      <Button variant="ghost" size={size} onClick={() => setArmed(false)}>Cancel</Button>
    </span>
  );
}

/** Set by a parent that shows a page inside itself (Settings shows Related and History this way): the page then drops its own title bar and scrolling. */
export const EmbeddedPage = createContext(false);

/** A page inside the main area (Feed, Goals, Settings…): a title bar and a scrolling body. */
export function Page({ title, subtitle, actions, children, onBack }: { title: string; subtitle?: ReactNode; actions?: ReactNode; children: ReactNode; onBack?: () => void }) {
  const embedded = useContext(EmbeddedPage);
  if (embedded) {
    return (
      <div className="embedded">
        <div className="embedded__head"><p className="section__hint">{subtitle}</p>{actions && <div className="page__actions">{actions}</div>}</div>
        {children}
      </div>
    );
  }
  return (
    <div className="page">
      <header className="page__head">
        {onBack && <button type="button" className="page__back" onClick={onBack} aria-label="Back to agents">‹</button>}
        <div className="page__titles"><h1 className="page__title">{title}</h1>{subtitle && <p className="page__sub">{subtitle}</p>}</div>
        {actions && <div className="page__actions">{actions}</div>}
      </header>
      <div className="page__body"><div className="page__col">{children}</div></div>
    </div>
  );
}
