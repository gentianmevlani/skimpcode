/**
 * Anything Morf puts on the desktop by himself can be put away (owner, 2026-11-18: "any kind of popup morf does you
 * should be able to dismiss it"). A card that waits for the owner (work not billed, a photo from the iPhone) is put away
 * for today: it is off the screen at once and comes back tomorrow, because what it is about is still waiting. Nothing is
 * deleted or decided by closing it, and it stays where it lives (a bill on its job's Invoice stage).
 *
 * Kept on this Mac only (localStorage), per card, with the day it was put away; yesterday's list is dropped.
 */
import { useState, type ReactElement } from 'react';
import { X } from 'lucide-react';

const KEY = 'morf.put-away.v1';
/** More than any day brings; an older key falls off first. */
const MOST = 200;

type Kept = Pick<Storage, 'getItem' | 'setItem'>;
const storage = (): Kept | null => { try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; } };
const pad = (n: number) => String(n).padStart(2, '0');

/** The owner's own day, YYYY-MM-DD: a card put away at 11pm is back after midnight. */
export const dayOf = (at: Date = new Date()): string => `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;

function read(kept: Kept | null, day: string): string[] {
  try {
    const saved = JSON.parse(kept?.getItem(KEY) ?? 'null') as { day?: unknown; keys?: unknown } | null;
    if (!saved || saved.day !== day || !Array.isArray(saved.keys)) return [];
    return saved.keys.filter((k): k is string => typeof k === 'string');
  } catch {
    return [];
  }
}

export function isPutAway(key: string, day: string = dayOf(), kept: Kept | null = storage()): boolean {
  return read(kept, day).includes(key);
}

export function putAway(key: string, day: string = dayOf(), kept: Kept | null = storage()): void {
  const keys = read(kept, day).filter((k) => k !== key);
  keys.push(key);
  try { kept?.setItem(KEY, JSON.stringify({ day, keys: keys.slice(-MOST) })); } catch { /* the card just comes back */ }
}

/** For a layer of cards: which are put away today, and putting one away (the layer draws again without it). */
export function usePutAway(): { isAway(key: string): boolean; put(key: string): void } {
  const [, drawAgain] = useState(0);
  return {
    isAway: (key) => isPutAway(key),
    put: (key) => { putAway(key); drawAgain((n) => n + 1); },
  };
}

/** The corner button every such card carries. `className` places it; the card it sits in is `position: relative`. */
export function CloseForToday({ onClose, what }: { onClose(): void; /** What is being closed, for a screen reader: "Work done, not billed". */ what: string }): ReactElement {
  return (
    <button type="button" className="morf-card-close" onClick={onClose} aria-label={`Close ${what} for today`} title="Close for today. It comes back tomorrow.">
      <X size={14} aria-hidden />
    </button>
  );
}
