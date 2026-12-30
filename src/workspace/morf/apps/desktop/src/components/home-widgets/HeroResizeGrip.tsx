// @ts-nocheck
/**
 * The grip on the bottom edge of Home's top card. Dragging it up pulls the card in, down lets it back out; it never
 * goes taller than the card's own height or narrower than the page (lib/hero-squeeze). Arrow keys step it, Home and
 * End jump to the ends, and a double-click restores the full card.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';

import { clampSqueeze, squeezeFor } from '../../lib/hero-squeeze';

const STEP = 0.1;

/** The card's height at full size and at its most compact, read in one synchronous layout pass. */
function bounds(card: HTMLElement): { full: number; compact: number } {
  const own = card.style.getPropertyValue('--hero-squeeze');
  card.style.setProperty('--hero-squeeze', '0');
  const full = card.offsetHeight;
  card.style.setProperty('--hero-squeeze', '1');
  const compact = card.offsetHeight;
  card.style.setProperty('--hero-squeeze', own);
  return { full, compact };
}

export function HeroResizeGrip({ card, value, onChange, onCommit }: {
  card: RefObject<HTMLElement | null>;
  value: number;
  /** Every step of a drag. */
  onChange: (squeeze: number) => void;
  /** Where the owner let go: the size to keep. */
  onCommit: (squeeze: number) => void;
}) {
  const [active, setActive] = useState(false);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  const set = (next: number) => {
    const v = clampSqueeze(next);
    onChange(v);
    onCommit(v);
  };

  const begin = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = card.current;
    if (!el || e.button !== 0 || !e.isPrimary || stop.current) return;
    e.preventDefault();
    const grip = e.currentTarget;
    const pointerId = e.pointerId;
    const startY = e.clientY;
    const startHeight = el.offsetHeight;
    const { full, compact } = bounds(el);
    const original = value;
    let current = value;
    try { grip.setPointerCapture(pointerId); } catch { /* Window listeners carry the drag either way. */ }
    grip.focus();
    setActive(true);

    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const next = squeezeFor(startHeight + ev.clientY - startY, full, compact);
      if (next === current) return;
      current = next;
      onChange(next);
    };
    const finish = (keep: boolean) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', escape);
      stop.current = null;
      try { grip.releasePointerCapture(pointerId); } catch { /* Capture may already have ended. */ }
      setActive(false);
      if (keep) onCommit(current);
      else onChange(original);
    };
    const up = (ev: PointerEvent) => { if (ev.pointerId === pointerId) { move(ev); finish(true); } };
    const cancel = (ev: PointerEvent) => { if (ev.pointerId === pointerId) finish(false); };
    const escape = (ev: globalThis.KeyboardEvent) => { if (ev.key === 'Escape') finish(false); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', escape);
    stop.current = () => finish(false);
  };

  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const next = e.key === 'ArrowUp' ? value + STEP : e.key === 'ArrowDown' ? value - STEP : e.key === 'End' ? 1 : e.key === 'Home' ? 0 : null;
    if (next === null) return;
    e.preventDefault();
    set(next);
  };

  // A window splitter (WAI-ARIA): the card above is the pane it sizes, so Up makes it shorter and lowers the value.
  const size = Math.round((1 - value) * 100);
  return (
    <div
      tabIndex={0}
      className={`home-hero-grip${active ? ' is-active' : ''}`}
      role="separator"
      aria-label="Top card height"
      aria-orientation="horizontal"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={size}
      aria-valuetext={size === 100 ? 'Full height' : size === 0 ? 'Most compact' : `${size}% of the way to full height`}
      title="Drag to make the top card shorter. Double-click to restore."
      onPointerDown={begin}
      onKeyDown={key}
      onDoubleClick={() => set(0)}
    />
  );
}
