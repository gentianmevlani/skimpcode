/**
 * The empty, unavailable and "nothing yet" state every Home widget shares: a faint
 * outline of what the widget will hold, one line that says why it is empty, one
 * line on what fills it, and at most one action. Nothing in it pretends to be data.
 */
import type { ReactNode } from 'react';

export type GhostKind = 'area' | 'bars' | 'ring' | 'gauges' | 'tiles' | 'check' | 'scan' | 'cloud';

export function WidgetEmpty({
  ghost,
  illustration,
  title,
  body,
  action,
  tone = 'empty',
  compact = false,
}: {
  ghost: GhostKind;
  /** A service's own identity can replace the generic outline. */
  illustration?: ReactNode;
  title: string;
  body?: ReactNode;
  action?: { label: string; onClick: () => void };
  /** `unavailable` reads a little firmer: something is out of reach, not merely empty. */
  tone?: 'empty' | 'unavailable';
  compact?: boolean;
}) {
  return (
    <div className={`wempty is-${tone} ${compact ? 'is-compact' : ''}`}>
      {illustration ?? <Ghost kind={ghost} />}
      <div className="wempty__copy">
        <strong>{title}</strong>
        {body ? <span>{body}</span> : null}
        {action ? (
          <button type="button" className="wempty__action" onClick={action.onClick}>
            {action.label}
            <span aria-hidden="true">→</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}

function Ghost({ kind }: { kind: GhostKind }) {
  const common = { className: `wempty__ghost wempty__ghost--${kind}`, 'aria-hidden': true } as const;
  switch (kind) {
    case 'area':
      return (
        <svg viewBox="0 0 120 40" preserveAspectRatio="none" {...common}>
          <path d="M0,34 C14,32 20,24 34,25 C48,26 54,14 68,15 C82,16 88,8 102,9 C110,9.5 116,6 120,5 L120,40 L0,40 Z" className="wempty__fill" />
          <path d="M0,34 C14,32 20,24 34,25 C48,26 54,14 68,15 C82,16 88,8 102,9 C110,9.5 116,6 120,5" vectorEffect="non-scaling-stroke" />
        </svg>
      );
    case 'bars':
      return (
        <svg viewBox="0 0 64 36" {...common}>
          {[30, 22, 15, 9].map((w, i) => (
            <rect key={i} x="0" y={i * 9 + 1} width={w + 30} height="4" rx="2" />
          ))}
        </svg>
      );
    case 'ring':
      return (
        <svg viewBox="0 0 42 42" {...common}>
          <circle cx="21" cy="21" r="15.9155" vectorEffect="non-scaling-stroke" />
          <circle cx="21" cy="21" r="15.9155" className="wempty__arc" pathLength={100} vectorEffect="non-scaling-stroke" />
        </svg>
      );
    case 'gauges':
      return (
        <svg viewBox="0 0 96 30" {...common}>
          {[15, 48, 81].map((cx) => (
            <path key={cx} d={`M${cx - 11},${23} A12,12 0 1 1 ${cx + 11},${23}`} vectorEffect="non-scaling-stroke" />
          ))}
        </svg>
      );
    case 'tiles':
      return (
        <svg viewBox="0 0 88 26" {...common}>
          {[0, 31, 62].map((x) => (
            <rect key={x} x={x + 1} y="1" width="24" height="24" rx="7" vectorEffect="non-scaling-stroke" />
          ))}
        </svg>
      );
    case 'check':
      return (
        <svg viewBox="0 0 32 32" {...common}>
          <circle cx="16" cy="16" r="13" vectorEffect="non-scaling-stroke" />
          <path d="M10.5,16.5 L14.2,20 L21.5,12.5" className="wempty__mark" vectorEffect="non-scaling-stroke" />
        </svg>
      );
    case 'scan':
      return (
        <svg viewBox="0 0 96 22" {...common}>
          <rect x="1" y="1" width="94" height="6" rx="3" vectorEffect="non-scaling-stroke" />
          {[0, 26, 52].map((x) => (
            <rect key={x} x={x + 1} y="14" width="18" height="4" rx="2" className="wempty__faint" />
          ))}
        </svg>
      );
    case 'cloud':
      return (
        <svg viewBox="0 0 40 28" {...common}>
          <path d="M11,24 C5.5,24 3,20.5 3,17 C3,13 6.5,10.5 10,11 C11,6.5 15,3.5 19.5,3.5 C25,3.5 28.5,7.5 29,12 C33.5,12 37,15 37,18.5 C37,21.5 34.5,24 31,24 Z" vectorEffect="non-scaling-stroke" />
          <path d="M14,17 L26,17" className="wempty__faint" vectorEffect="non-scaling-stroke" />
        </svg>
      );
  }
}

/** A small "this is partial" line under a widget's header: a hollow dot and what is missing. */
export function PartialNote({ children }: { children: ReactNode }) {
  return (
    <p className="wpartial">
      <i aria-hidden="true" />
      {children}
    </p>
  );
}
