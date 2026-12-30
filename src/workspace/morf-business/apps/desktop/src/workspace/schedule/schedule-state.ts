/**
 * The Schedule maker's state in hand, per business: the book (kept on this Mac, shifts.ts), the week the grid is on, the
 * shift picked, Morf's proposal waiting to be kept, the last change that can be undone, and the people the business's
 * records and staff name. The grid on the board and the panel beside it read the same.
 */
import { useEffect, useSyncExternalStore } from 'react';

import type { LocalStore } from '../../data/local-store';
import { createStore } from '../../widget-runtime/registry';
import { bridgeClient } from '../../staff/staff-sync';
import { readPeople } from './schedule-flow';
import type { Proposal } from './schedule-words';
import { loadBook, mondayOf, saveBook, todayOf, type ScheduleBook, type Shift } from './shifts';

// ── The book ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const books = new Map<string, ScheduleBook>();
const bookTick = createStore(0);

export function bookOf(scope: string): ScheduleBook {
  let book = books.get(scope);
  if (!book) { book = loadBook(scope); books.set(scope, book); }
  return book;
}

/** Changes the business's book and keeps it. False when it could not be kept on this Mac (nothing changes then). */
export function changeBook(scope: string, change: (book: ScheduleBook) => ScheduleBook): boolean {
  const next = change(bookOf(scope));
  if (!saveBook(scope, next)) return false;
  books.set(scope, next);
  bookTick.set((n) => n + 1);
  return true;
}

export function useBook(scope: string): ScheduleBook {
  return useSyncExternalStore(bookTick.subscribe, () => bookOf(scope), () => bookOf(scope));
}

// ── The view: week, pick, proposal, undo ────────────────────────────────────────────────────────────────────────────

export interface ScheduleView {
  /** The Monday of the week on the grid. */
  readonly monday: string;
  readonly selected: string | null;
  readonly proposal: Proposal | null;
  /** The book's shifts before the last big change (copy, clear, keep, delete), and what that change was. */
  readonly undo: { readonly label: string; readonly shifts: readonly Shift[] } | null;
  /** The board shows the week as it prints, in the business's style, instead of the grid it is edited on. */
  readonly preview?: boolean;
}

const views = createStore<Readonly<Record<string, ScheduleView>>>({});
/** A business's view before anything was changed in it: this week, kept so every read gets the same one. */
const FRESH = new Map<string, ScheduleView>();
const remember = (scope: string): ScheduleView => {
  const v: ScheduleView = { monday: mondayOf(todayOf()), selected: null, proposal: null, undo: null };
  FRESH.set(scope, v);
  return v;
};
const viewOf = (scope: string): ScheduleView => views.get()[scope] ?? FRESH.get(scope) ?? remember(scope);

export function setView(scope: string, patch: Partial<ScheduleView> | ((v: ScheduleView) => Partial<ScheduleView>)): void {
  views.set((all) => {
    const now = viewOf(scope);
    return { ...all, [scope]: { ...now, ...(typeof patch === 'function' ? patch(now) : patch) } };
  });
}

/** The view as it is now, outside a render (Morf's words change it step by step). */
export const viewNow = (scope: string): ScheduleView => viewOf(scope);

export function useView(scope: string): ScheduleView {
  return useSyncExternalStore(views.subscribe, () => viewOf(scope), () => viewOf(scope));
}

// ── The people the business names ───────────────────────────────────────────────────────────────────────────────────

const known = createStore<Readonly<Record<string, readonly string[]>>>({});
const asked = new Set<string>();
const NONE: readonly string[] = [];

/** Reads the business's people once per business and store; both the grid and the panel call it. */
export function useKnownPeople(scope: string, store: LocalStore | null, sample: boolean): readonly string[] {
  const all = useSyncExternalStore(known.subscribe, known.get, known.get);
  useEffect(() => {
    const key = `${scope}|${store ? store.tenantId : ''}|${sample ? 1 : 0}`;
    if (asked.has(key)) return;
    asked.add(key);
    void readPeople({ store, staff: sample ? null : bridgeClient(), sample }).then(
      (people) => known.set((now) => ({ ...now, [scope]: people })),
      () => known.set((now) => ({ ...now, [scope]: now[scope] ?? NONE })),
    );
  }, [scope, store, sample]);
  return all[scope] ?? NONE;
}

/** Tests only: forget what is in hand, as a relaunch would. */
export function resetScheduleState(): void {
  books.clear();
  FRESH.clear();
  asked.clear();
  views.set({});
  known.set({});
  bookTick.set((n) => n + 1);
}
