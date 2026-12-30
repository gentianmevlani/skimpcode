/**
 * The pieces every answer is built from. Numbers count up as Morf finishes turning into the card; every piece that
 * enters on its own takes `--i` (its place in the stagger) and the `ma-enter` class, which answers.css animates.
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  Briefcase, CirclePlay, ClipboardCheck, Clock, FileStack, Flag, ListChecks, MessageCircleQuestion, OctagonAlert, Receipt,
  ShieldAlert, TriangleAlert, Users, type LucideIcon,
} from 'lucide-react';

import type { ItemType, Severity } from '../data';

const reduced = () => typeof window !== 'undefined' && (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion === 'reduce');

/** Counts from zero to `value` once `run` turns true (ease-out, about 0.7s). Reduced motion shows the value at once. */
export function useCountUp(value: number, run: boolean, ms = 720): number {
  const [shown, setShown] = useState(run && !reduced() ? 0 : value);
  // What is on screen now, so an interrupted count starts from there and not from the last finished one.
  const from = useRef(run && !reduced() ? 0 : value);
  useEffect(() => {
    if (!run || reduced()) { from.current = value; setShown(value); return undefined; }
    let frame = 0;
    const start = performance.now();
    const begin = from.current;
    const tick = (t: number) => {
      const k = Math.min(1, (t - start) / ms);
      const eased = 1 - Math.pow(1 - k, 3);
      from.current = begin + (value - begin) * eased;
      setShown(from.current);
      if (k < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value, run, ms]);
  return shown;
}

export const enter = (i: number): CSSProperties => ({ '--i': i } as CSSProperties);

export function Figure({ value, format, run, className = '' }: { value: number; format: (v: number) => string; run: boolean; className?: string }) {
  const shown = useCountUp(value, run);
  return <span className={`ma-figure ${className}`} aria-label={format(value)}>{format(shown)}</span>;
}

/** A labelled number: the label above, the figure, and a quiet note under it. */
export function Kpi({ label, value, format, note, run, i, tone }: { label: string; value: number; format: (v: number) => string; note?: ReactNode; run: boolean; i: number; tone?: 'good' | 'bad' }) {
  return (
    <div className="ma-kpi ma-enter" style={enter(i)} data-tone={tone}>
      <span className="ma-kpi__label">{label}</span>
      <Figure value={value} format={format} run={run} className="ma-kpi__value" />
      {note ? <span className="ma-kpi__note">{note}</span> : null}
    </div>
  );
}

/** Up or down against a comparison, as text with an arrow (never colour alone). */
export function Delta({ now, before, label, invert = false }: { now: number; before: number; label: string; invert?: boolean }) {
  if (!before) return null;
  const change = (now - before) / before;
  const pct = Math.round(Math.abs(change) * 100);
  const up = change >= 0;
  const good = invert ? !up : up;
  return (
    <span className="ma-delta" data-good={pct < 2 ? undefined : good ? 'yes' : 'no'}>
      <span aria-hidden>{pct < 2 ? '→' : up ? '↑' : '↓'}</span> {pct < 2 ? 'level' : `${pct}%`} vs {label}
    </span>
  );
}

/** A thin progress track. `marker` (0–100) is where it should be by now. */
export function Meter({ value, marker, tone, label }: { value: number; marker?: number; tone?: 'good' | 'warn' | 'bad'; label: string }) {
  const clamped = Math.max(0, Math.min(100, value));
  return (
    <span className="ma-meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(clamped)} aria-label={label} data-tone={tone}>
      <span className="ma-meter__fill" style={{ '--w': `${clamped}%` } as CSSProperties} />
      {marker !== undefined ? <span className="ma-meter__marker" style={{ left: `${Math.max(0, Math.min(100, marker))}%` }} aria-hidden /> : null}
    </span>
  );
}

export type PillTone = 'neutral' | 'good' | 'warn' | 'serious' | 'critical' | 'info';
export function Pill({ tone = 'neutral', children }: { tone?: PillTone; children: ReactNode }) {
  return <span className="ma-pill" data-tone={tone}>{children}</span>;
}

export function Section({ title, aside, children, i = 0 }: { title: string; aside?: ReactNode; children: ReactNode; i?: number }) {
  return (
    <section className="ma-section ma-enter" style={enter(i)}>
      <header className="ma-section__head">
        <h3>{title}</h3>
        {aside ? <span className="ma-section__aside">{aside}</span> : null}
      </header>
      {children}
    </section>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="ma-empty ma-enter" style={enter(1)}>{children}</p>;
}

export const ITEM_ICON: Record<ItemType, LucideIcon> = {
  inspection: ClipboardCheck, bid: Briefcase, rfi: MessageCircleQuestion, submittal: FileStack, punch: ListChecks,
  start: CirclePlay, finish: Flag, billing: Receipt, insurance: ShieldAlert, payroll: Users,
};

export const SEVERITY_ICON: Record<Severity, LucideIcon> = { critical: OctagonAlert, serious: TriangleAlert, warning: Clock };
export const SEVERITY_LABEL: Record<Severity, string> = { critical: 'Now', serious: 'Soon', warning: 'Watch' };

export function shortDate(date: string, withDay = false): string {
  if (!date) return '';
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y!, m! - 1, d!).toLocaleDateString('en-US', withDay ? { weekday: 'short', month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric' });
}

export function relativeDays(date: string, today: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const [ty, tm, td] = today.split('-').map(Number);
  const diff = Math.round((new Date(y!, m! - 1, d!).getTime() - new Date(ty!, tm! - 1, td!).getTime()) / 86_400_000);
  if (diff === 0) return 'today';
  if (diff === 1) return 'tomorrow';
  if (diff === -1) return 'yesterday';
  return diff > 0 ? `in ${diff} days` : `${-diff} days ago`;
}
