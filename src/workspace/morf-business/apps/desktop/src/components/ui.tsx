import { LiquidToggle } from './LiquidToggle';
import type { ReactNode } from 'react';

import type { Verdict } from '../../shared/hub-api';
import { VERDICT_LABEL } from '../lib/format';

export type Tone = 'neutral' | 'allow' | 'ask' | 'deny' | 'taint' | 'accent';

/**
 * Verdicts never rely on color. Allow is a solid dot, ask is a ring half filled,
 * and deny is a crossed void (an empty ring struck through). Every badge also
 * carries its label.
 */
export function VerdictGlyph({ verdict }: { verdict: Verdict }) {
  if (verdict === 'allow') {
    return (
      <svg className="glyph glyph--allow" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
        <circle cx="5" cy="5" r="3.25" fill="currentColor" />
      </svg>
    );
  }
  if (verdict === 'ask') {
    return (
      <svg className="glyph glyph--ask" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
        <circle cx="5" cy="5" r="3.6" fill="none" stroke="currentColor" strokeWidth="1.2" />
        <path d="M5 1.4a3.6 3.6 0 0 0 0 7.2Z" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg className="glyph glyph--deny" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
      <circle cx="5" cy="5" r="3.6" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M2.2 7.8 7.8 2.2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

/** States that are not verdicts: perception taint (dotted ring) and a tripped breaker (hatched disc). */
export function StateGlyph({ kind }: { kind: 'taint' | 'tripped' }) {
  if (kind === 'taint') {
    return (
      <svg className="glyph glyph--taint" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
        <circle cx="5" cy="5" r="3.7" fill="none" stroke="currentColor" strokeWidth="1.3" strokeDasharray="0.1 2.05" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg className="glyph glyph--tripped" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
      <circle cx="5" cy="5" r="4" fill="none" stroke="currentColor" strokeWidth="1" />
      <path d="M2.4 6.6 6.6 2.4M3.6 7.8 7.8 3.6M1.6 5.2 5.2 1.6" stroke="currentColor" strokeWidth="0.9" strokeLinecap="round" />
    </svg>
  );
}

export function VerdictBadge({ verdict, label }: { verdict: Verdict; label?: string }) {
  return (
    <span className={`verdict verdict--${verdict}`}>
      <VerdictGlyph verdict={verdict} />
      {label ?? VERDICT_LABEL[verdict]}
    </span>
  );
}

/** Marks a decision the owner made in the hub (not the guard's verdict). */
export function OwnerTag() {
  return (
    <span className="owner-tag" title="Decided by the owner in SkimpCode">
      Owner
    </span>
  );
}

export function Chip({ tone = 'neutral', title, children }: { tone?: Tone; title?: string; children: ReactNode }) {
  return (
    <span className={`chip chip--${tone}`} title={title}>
      {tone === 'taint' ? <StateGlyph kind="taint" /> : null}
      {children}
    </span>
  );
}

/** Loading: a line of light sweeping a hairline, not a spinning ring. */
export function Spinner({ label = 'Loading' }: { label?: string }) {
  return <span className="spinner" role="status" aria-label={label} />;
}

export function Switch({
  checked,
  onChange,
  label,
  disabled,
  title,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <span className="switch" title={title}>
      <LiquidToggle checked={checked} onCheckedChange={onChange} label={label} disabled={disabled} size={20} />
      <span className="switch__label" aria-hidden="true" onClick={() => { if (!disabled) onChange(!checked); }}>{label}</span>
    </span>
  );
}

/** Truncated monospace text with the full value in a tooltip. */
export function MonoText({ text, className = '' }: { text: string; className?: string }) {
  return (
    <span className={`mono truncate ${className}`} title={text}>
      {text || '—'}
    </span>
  );
}

type IconProps = { className?: string };

const stroke = { stroke: 'currentColor', strokeWidth: 1.25, strokeLinecap: 'round', strokeLinejoin: 'round', fill: 'none' } as const;

export function LockIcon({ className }: IconProps) {
  return (
    <svg className={className} width="12" height="12" viewBox="0 0 16 16" aria-hidden="true" {...stroke}>
      <rect x="3.5" y="7" width="9" height="6.5" rx="1.75" />
      <path d="M5.5 7V5.25a2.5 2.5 0 0 1 5 0V7" />
    </svg>
  );
}

export function PlusIcon({ className }: IconProps) {
  return (
    <svg className={className} width="12" height="12" viewBox="0 0 16 16" aria-hidden="true" {...stroke}>
      <path d="M8 3.25v9.5M3.25 8h9.5" />
    </svg>
  );
}

export function CloseIcon({ className }: IconProps) {
  return (
    <svg className={className} width="12" height="12" viewBox="0 0 16 16" aria-hidden="true" {...stroke}>
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

export function ArrowIcon({ className }: IconProps) {
  return (
    <svg className={className} width="12" height="12" viewBox="0 0 16 16" aria-hidden="true" {...stroke}>
      <path d="M5 11 11 5M6 5h5v5" />
    </svg>
  );
}

export function CheckIcon({ className }: IconProps) {
  return (
    <svg className={className} width="12" height="12" viewBox="0 0 16 16" aria-hidden="true" {...stroke}>
      <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
    </svg>
  );
}

export function ShieldIcon({ className }: IconProps) {
  return (
    <svg className={className} width="12" height="12" viewBox="0 0 16 16" aria-hidden="true" {...stroke}>
      <path d="M8 2.25 13 4.25v3.5c0 3.2-2.15 5.45-5 6.5-2.85-1.05-5-3.3-5-6.5v-3.5L8 2.25Z" />
    </svg>
  );
}

export function GlobeIcon({ className }: IconProps) {
  return (
    <svg className={className} width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" {...stroke}>
      <circle cx="8" cy="8" r="5.75" />
      <path d="M2.25 8h11.5M8 2.25c1.6 1.6 2.4 3.5 2.4 5.75S9.6 12.15 8 13.75C6.4 12.15 5.6 10.25 5.6 8S6.4 3.85 8 2.25Z" />
    </svg>
  );
}

export function MoreIcon({ className }: IconProps) {
  return (
    <svg className={className} width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <circle cx="3.75" cy="8" r="1.05" />
      <circle cx="8" cy="8" r="1.05" />
      <circle cx="12.25" cy="8" r="1.05" />
    </svg>
  );
}

export function StackIcon({ className }: IconProps) {
  return (
    <svg className={className} width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" {...stroke}>
      <path d="M8 2.75 13.75 5.6 8 8.45 2.25 5.6 8 2.75Z" />
      <path d="M2.25 8.6 8 11.45l5.75-2.85" />
    </svg>
  );
}

/** Six seats around a table: the Morf Council. */
export function CouncilIcon({ className }: IconProps) {
  return (
    <svg className={className} width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" {...stroke}>
      <circle cx="8" cy="8" r="2.1" />
      <circle cx="8" cy="2.9" r="1" />
      <circle cx="12.4" cy="5.4" r="1" />
      <circle cx="12.4" cy="10.6" r="1" />
      <circle cx="8" cy="13.1" r="1" />
      <circle cx="3.6" cy="10.6" r="1" />
      <circle cx="3.6" cy="5.4" r="1" />
    </svg>
  );
}

export function BranchIcon({ className }: IconProps) {
  return (
    <svg className={className} width="12" height="12" viewBox="0 0 16 16" aria-hidden="true" {...stroke}>
      <circle cx="4.5" cy="3.5" r="1.5" />
      <circle cx="4.5" cy="12.5" r="1.5" />
      <circle cx="11.5" cy="5" r="1.5" />
      <path d="M4.5 5v6M11.5 6.5c0 2.5-2 3.25-4.5 3.75L4.5 11" />
    </svg>
  );
}

/** Spatial build path: a canvas with a node on it. */
export function SpatialIcon({ className }: IconProps) {
  return (
    <svg className={className} width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" {...stroke}>
      <rect x="2" y="3" width="12" height="10" rx="1.75" />
      <path d="M2 7.5h4.5M9.5 7.5H14M8 3v3M8 10v3" />
      <circle cx="8" cy="7.5" r="1.6" />
    </svg>
  );
}

export function ChevronIcon({ className }: IconProps) {
  return (
    <svg className={className} width="10" height="10" viewBox="0 0 16 16" aria-hidden="true" {...stroke}>
      <path d="M6 3.5 10.5 8 6 12.5" />
    </svg>
  );
}

/** The Volition mark: a V whose right arm is a lightning bolt. Source of truth: assets/volition-mark.svg. */
export const VOLITION_MARK_PATHS = ['M0 0H27.1L47.4 79.4Z', 'M73.5 0H100L61.3 64.6L77.8 14.7L57.7 28.4Z'] as const;

export function Logo({ className, size = 16 }: IconProps & { size?: number }) {
  return (
    <svg className={`logo ${className ?? ''}`} width={size * 1.25} height={size} viewBox="0 0 100 80" fill="currentColor" aria-hidden="true">
      {VOLITION_MARK_PATHS.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
