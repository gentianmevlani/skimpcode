import { Fragment, useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { ICON_PATHS } from './icons';
import skimpcodeMark from '../../assets/skimpcode-mark.png';

export function Icon({ name }: { readonly name: string }) {
  return (
    <span className="icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" dangerouslySetInnerHTML={{ __html: ICON_PATHS[name] ?? ICON_PATHS.box ?? '' }} />
    </span>
  );
}

/** Copies text to the clipboard and shows a check for a moment. With children, they are the button's label. */
/** Closes an open popover on a click outside `ref` or on Escape. */
export function useDismiss(open: boolean, ref: RefObject<HTMLElement | null>, close: () => void): void {
  const closeNow = useRef(close);
  closeNow.current = close;
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) closeNow.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      closeNow.current();
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, ref]);
}

export function CopyButton({ text, label, className, children }: { readonly text: () => string; readonly label: string; readonly className: string; readonly children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const t = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(t);
  }, [copied]);
  return (
    <button
      type="button"
      className={`${className}${copied ? ' copied' : ''}`}
      aria-label={copied ? 'Copied' : label}
      title={copied ? 'Copied' : label}
      onClick={() => void navigator.clipboard.writeText(text()).then(() => setCopied(true), () => undefined)}
    >
      <Icon name={copied ? 'check' : 'copy'} />
      {children ? <span>{copied ? 'Copied' : children}</span> : null}
    </button>
  );
}

export function Mark() {
  return (
    <span className="mark">
      <img src={skimpcodeMark} alt="" />
    </span>
  );
}

export function Tag({ children, tone = '' }: { readonly children: ReactNode; readonly tone?: string }) {
  return <span className={`tag ${tone}`}>{children}</span>;
}

export function Btn({
  children,
  icon,
  cls = '',
  onClick,
  disabled,
  title,
  testId,
}: {
  readonly children?: ReactNode;
  readonly icon?: string;
  readonly cls?: string;
  readonly onClick?: () => void;
  readonly disabled?: boolean;
  readonly title?: string;
  readonly testId?: string;
}) {
  return (
    <button type="button" className={`btn ${cls}`} onClick={onClick} disabled={disabled} title={title} data-testid={testId}>
      {icon ? <Icon name={icon} /> : null}
      {children}
    </button>
  );
}

export function Metric({
  name,
  value,
  foot,
  icon = 'chart',
  cls = '',
}: {
  readonly name: string;
  readonly value: string;
  readonly foot: ReactNode;
  readonly icon?: string;
  readonly cls?: string;
}) {
  return (
    <div className="panel metric">
      <div className="metric-label">
        {name}
        <Icon name={icon} />
      </div>
      <div className={`metric-value ${cls}`}>{value}</div>
      <small>{foot}</small>
    </div>
  );
}

export function PageHead({
  label,
  title,
  desc,
  actions,
}: {
  readonly label: string;
  readonly title: string;
  readonly desc: string;
  readonly actions?: ReactNode;
}) {
  return (
    <header className="page-head">
      <div>
        <div className="eyebrow">{label}</div>
        <h1>{title}</h1>
        <p>{desc}</p>
      </div>
      <div className="actions">{actions}</div>
    </header>
  );
}

export function PanelHead({ title, children }: { readonly title: string; readonly children?: ReactNode }) {
  return (
    <div className="panel-head">
      <h2>{title}</h2>
      {children}
    </div>
  );
}

export function Kv({ k, children }: { readonly k: string; readonly children: ReactNode }) {
  return (
    <div className="kv">
      <span>{k}</span>
      <span>{children}</span>
    </div>
  );
}

/** One setting: its name and explanation, and the control. */
export function Row({ label, desc, children }: { readonly label: string; readonly desc?: ReactNode; readonly children?: ReactNode }) {
  return (
    <div className="v4-set-row">
      <div className="v4-set-label">
        <b>{label}</b>
        {desc ? <small>{desc}</small> : null}
      </div>
      <div className="v4-set-control">{children}</div>
    </div>
  );
}

export function LogItem({
  title,
  desc,
  time,
  kind = '',
}: {
  readonly title: string;
  readonly desc: string;
  readonly time: string;
  readonly kind?: string;
}) {
  return (
    <div className="logitem">
      <span className={`dot ${kind}`} />
      <div>
        <b>{title}</b>
        <p>{desc}</p>
      </div>
      <time>{time}</time>
    </div>
  );
}

export function Switch({ on, label, onToggle, disabled }: { readonly on: boolean; readonly label: string; readonly onToggle: () => void; readonly disabled?: boolean }) {
  return (
    <button
      type="button"
      className={`switch ${on ? 'on' : ''}`}
      role="switch"
      aria-label={label}
      aria-checked={on}
      disabled={disabled}
      onClick={onToggle}
    />
  );
}

export const clock = (iso: string | null | undefined): string =>
  iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—';

export function ago(iso: string | null | undefined): string {
  if (!iso) return '';
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

export const short = (hash: string | null | undefined, n = 4): string =>
  hash ? (hash.length > n * 2 + 1 ? `${hash.slice(0, n)}…${hash.slice(-n)}` : hash) : '—';

export const pct = (ratio: number): string => `${(Math.max(0, Math.min(1, ratio || 0)) * 100).toFixed(1)}%`;

/** Home's scrolling, clipped wallpaper must not cut off menus. React still owns dismissal. */
export function showComposerMenu(menu: HTMLDivElement | null) {
  if (!menu?.closest('.home-hero__ask') || menu.matches(':popover-open')) return;
  menu.popover = 'manual';
  menu.showPopover();
}

export interface ComposerSelectOption {
  readonly id: string;
  readonly label: string;
  readonly short?: string;
  readonly lead?: ReactNode;
  readonly detail?: string;
  readonly badge?: string;
  readonly group?: string;
  readonly disabled?: boolean;
  /** Pickable but dimmed: outside the plan, costs extra. */
  readonly faded?: boolean;
  /** Not in the person's plan: shown greyed out, and picking it does this instead. */
  readonly onUpgrade?: () => void;
}

/** Finds the next non-disabled index in `[0, length)` moving in `step` (+1 or -1) with wraparound. */
export function nextEnabledIndex(length: number, start: number, step: 1 | -1, isDisabled?: (i: number) => boolean): number {
  if (length <= 0) return -1;
  for (let n = 0; n < length; n++) {
    const idx = (start + step * (n + 1) + length * 2) % length;
    if (!isDisabled?.(idx)) return idx;
  }
  return -1;
}

/** Shared keyboard navigation (ArrowUp/Down/Home/End/Enter/Escape) for popover listboxes and palettes.
 * Rows use onMouseMove, not onMouseEnter: a list scrolling under a resting pointer must not take the choice from the arrow keys. */
export function useListNav({
  count,
  open,
  initialIndex = 0,
  isDisabled,
  onSelect,
  onClose,
}: {
  readonly count: number;
  readonly open: boolean;
  readonly initialIndex?: number;
  readonly isDisabled?: (i: number) => boolean;
  readonly onSelect: (i: number) => void;
  readonly onClose?: () => void;
}) {
  const [active, setActive] = useState(initialIndex);
  const itemRefs = useRef<(HTMLElement | null)[]>([]);

  useEffect(() => {
    if (!open) return;
    const clamped = Math.max(0, Math.min(count - 1, initialIndex));
    const first = count > 0 && !isDisabled?.(clamped)
      ? clamped
      : nextEnabledIndex(count, -1, 1, isDisabled);
    setActive(first);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, count, initialIndex]);

  useEffect(() => {
    if (!open || active < 0) return;
    itemRefs.current[active]?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active]);

  const setItemRef = useCallback((i: number) => (el: HTMLElement | null) => {
    itemRefs.current[i] = el;
  }, []);

  const onKeyDown = useCallback((e: KeyboardEvent | ReactKeyboardEvent) => {
    if (!open || ('nativeEvent' in e ? e.nativeEvent.isComposing : e.isComposing)) return;
    // A modal owns Escape when the list has no dismiss handler.
    if (e.key === 'Escape' && onClose) {
      e.preventDefault();
      e.stopPropagation();
      onClose?.();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((cur) => nextEnabledIndex(count, cur < 0 ? -1 : cur, 1, isDisabled));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((cur) => nextEnabledIndex(count, cur < 0 ? 0 : cur, -1, isDisabled));
      return;
    }
    if (e.key === 'Home') {
      e.preventDefault();
      setActive(nextEnabledIndex(count, -1, 1, isDisabled));
      return;
    }
    if (e.key === 'End') {
      e.preventDefault();
      setActive(nextEnabledIndex(count, 0, -1, isDisabled));
      return;
    }
    if (e.key === 'Enter' && active >= 0 && active < count && !isDisabled?.(active)) {
      e.preventDefault();
      onSelect(active);
    }
  }, [open, count, active, isDisabled, onSelect, onClose]);

  return { active, setActive, setItemRef, onKeyDown };
}

export function ComposerSelect({
  testId,
  ariaLabel,
  title,
  value,
  disabled,
  options,
  onChange,
  onOpen,
  face,
  footer,
}: {
  readonly testId?: string;
  readonly ariaLabel: string;
  readonly title: string;
  readonly value: string;
  readonly disabled?: boolean;
  readonly options: readonly ComposerSelectOption[];
  readonly onOpen?: () => void;
  readonly onChange: (value: string) => void;
  /** What the closed button shows instead of the label (a logo or icon + text). */
  readonly face?: ReactNode;
  readonly footer?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const current = options.find((o) => o.id === value);
  const selectedIdx = Math.max(0, options.findIndex((o) => o.id === value && !o.disabled));

  const closeAndFocus = useCallback(() => {
    setOpen(false);
    requestAnimationFrame(() => triggerRef.current?.focus());
  }, []);

  const pickIndex = useCallback((idx: number) => {
    const o = options[idx];
    if (!o || o.disabled) return;
    setOpen(false);
    if (o.onUpgrade) o.onUpgrade();
    else if (o.id !== value) onChange(o.id);
    requestAnimationFrame(() => triggerRef.current?.focus());
  }, [options, value, onChange]);

  const isDisabled = useCallback((i: number) => Boolean(options[i]?.disabled), [options]);
  const nav = useListNav({
    count: options.length,
    open,
    initialIndex: selectedIdx,
    isDisabled,
    onSelect: pickIndex,
    onClose: closeAndFocus,
  });

  useEffect(() => {
    if (!open) return undefined;
    const close = (e: MouseEvent) => {
      if (!anchor.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (['Escape', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter'].includes(e.key)) {
        nav.onKeyDown(e);
      }
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, nav]);

  let lastGroup: string | undefined;

  return (
    <div className="v4-pop-anchor v4-csel" ref={anchor}>
      <button
        ref={triggerRef}
        type="button"
        className="v4-model-btn"
        title={title}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => { if (!open) onOpen?.(); setOpen(v => !v); }}
        onKeyDown={(e) => {
          if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            onOpen?.();
            setOpen(true);
          }
        }}
      >
        {face ?? <span>{current?.short ?? current?.label ?? value}</span>}
        <Icon name="down" />
      </button>
      <select
        className="v4-csel-native"
        data-testid={testId}
        aria-hidden="true"
        tabIndex={-1}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      >
        {options.map((o) => (
          <option disabled={o.disabled || Boolean(o.onUpgrade)} key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
      {open ? (
        <div ref={showComposerMenu} className="v4-pop v4-csel-pop" style={onOpen ? { width: 'min(320px, 78vw)', overflowY: 'auto' } : undefined} role="listbox" aria-label={ariaLabel}>
          {options.map((o, idx) => {
            const showGroup = o.group && o.group !== lastGroup;
            if (o.group) lastGroup = o.group;
            const isHighlighted = idx === nav.active && !o.disabled;
            return (
              <Fragment key={o.id}>
                {showGroup ? <div className="v4-pop-label">{o.group}</div> : null}
                <button
                  ref={nav.setItemRef(idx)}
                  type="button"
                  role="option"
                  disabled={o.disabled}
                  title={o.detail ? o.label + ' · ' + o.detail : o.label}
                  aria-selected={o.id === value}
                  data-highlighted={isHighlighted || undefined}
                  className={`v4-model-row ${o.id === value ? 'active' : ''}${isHighlighted ? ' highlighted' : ''}${o.faded ? ' faded' : ''}${o.onUpgrade ? ' locked' : ''}`}
                  onMouseMove={() => { if (!o.disabled) nav.setActive(idx); }}
                  onClick={() => pickIndex(idx)}
                >
                  {o.lead ? <span className="v4-csel-lead">{o.lead}</span> : null}
                  <span className="stretch">
                    <b>{o.label}</b>
                    {o.detail ? <small>{o.detail}</small> : null}
                  </span>
                  {o.badge ? <span className="v4-model-badge">{o.badge}</span> : null}
                  {o.onUpgrade ? <span className="upgrade-key">Upgrade</span> : o.id === value ? <Icon name="check" /> : null}
                </button>
              </Fragment>
            );
          })}
          {footer ? <div className="v4-csel-foot" onClick={() => setOpen(false)}>{footer}</div> : null}
        </div>
      ) : null}
    </div>
  );
}

export function downloadText(filename: string, text: string, mime = 'application/json'): void {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
