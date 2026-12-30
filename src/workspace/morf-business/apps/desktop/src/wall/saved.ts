/**
 * The board readings Morf keeps, in localStorage `morf.wall.v1`, a list per business (the store's tenant id; a sample
 * business has its own), the last 30 days. Storage is passed in so the logic runs without a browser. The owner has
 * already corrected a reading before it comes here.
 */
import { sampleOf, sampleScope } from '../answers/sample/mode';
import type { LocalStore } from '../data/local-store';
import type { WeekItem } from '../living/business/personal/model';
import { addDays, type WallEntry } from './read';

export const WALL_KEY = 'morf.wall.v1';
export const KEEP_DAYS = 30;

export interface Reading { readonly day: string; readonly entries: readonly WallEntry[] }
type Book = Record<string, Reading[]>;
export type WallStorage = Pick<Storage, 'getItem' | 'setItem'>;

function browserStorage(): WallStorage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}

const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
function entryOf(v: unknown): WallEntry | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (typeof o.text !== 'string') return null;
  return { text: o.text, day: isDay(o.day) ? o.day : null, time: typeof o.time === 'string' ? o.time : null, who: typeof o.who === 'string' ? o.who : null, unclear: o.unclear === true };
}

function readBook(storage: WallStorage | null): Book {
  let raw: unknown;
  try { raw = JSON.parse(storage?.getItem(WALL_KEY) ?? 'null'); } catch { return {}; }
  if (!raw || typeof raw !== 'object') return {};
  const book: Book = {};
  for (const [scope, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue;
    book[scope] = list.flatMap((r): Reading[] => {
      if (!r || typeof r !== 'object' || !isDay((r as { day?: unknown }).day) || !Array.isArray((r as { entries?: unknown }).entries)) return [];
      return [{ day: (r as Reading).day, entries: (r as { entries: unknown[] }).entries.map(entryOf).filter((e): e is WallEntry => e !== null) }];
    });
  }
  return book;
}

/** A business's readings, oldest first. */
export function loadReadings(scope: string, storage: WallStorage | null = browserStorage()): readonly Reading[] {
  return (readBook(storage)[scope] ?? []).slice().sort((a, b) => a.day.localeCompare(b.day));
}

/** Keep a reading under its day (a second photo the same day replaces the first) and drop what is over 30 days old. */
export function trimReadings(readings: readonly Reading[], add: Reading, today: string): Reading[] {
  const oldest = addDays(today, -KEEP_DAYS);
  return [...readings.filter((r) => r.day !== add.day), add].filter((r) => r.day >= oldest).sort((a, b) => a.day.localeCompare(b.day));
}

/** False when the browser would not keep it (private window, full): the panel says so. */
export function saveReading(scope: string, reading: Reading, today: string, storage: WallStorage | null = browserStorage()): boolean {
  if (!storage) return false;
  const book = readBook(storage);
  book[scope] = trimReadings(book[scope] ?? [], reading, today);
  try { storage.setItem(WALL_KEY, JSON.stringify(book)); return true; } catch { return false; }
}

/** The reading to compare today's with: the newest from an earlier day. */
export const lastBefore = (readings: readonly Reading[], today: string): Reading | null => readings.filter((r) => r.day < today).at(-1) ?? null;

/** Whose board: the store's tenant, a sample business its own, "local" with no business open. */
export function wallScope(store: LocalStore | null): string {
  if (!store) return 'local';
  const sample = sampleOf(store);
  return sample ? sampleScope(sample) : store.tenantId;
}

/** The line as the owner reads it: who is added only when the words do not already name them ("Civic brakes - Tom"). */
export function entryWords(e: Pick<WallEntry, 'text' | 'who'>): string {
  const text = e.text.trim();
  return e.who && !text.toLowerCase().includes(e.who.trim().toLowerCase()) ? `${text} · ${e.who.trim()}` : text;
}

/**
 * The board's latest reading as the owner's week (living/business/personal): a line with a day in the week shows on that
 * day at its time; a line with no day written waits with the things that have none. Read only, like the calendar: the
 * board on the wall stays the source. Before, "what's on my board this week" said the week was clear right after a
 * board was kept (real app, 2026-11-17).
 */
export function boardWeekItems(scope: string, from: string, days: number, storage: WallStorage | null = browserStorage()): WeekItem[] {
  const latest = loadReadings(scope, storage).at(-1);
  if (!latest) return [];
  const last = addDays(from, days - 1);
  return latest.entries.flatMap((e): WeekItem[] => {
    const title = entryWords(e);
    if (!title || (e.day !== null && (e.day < from || e.day > last))) return [];
    return [{ id: `wall:${e.day ?? ''}:${title.toLowerCase()}`, kind: e.day ? 'event' : 'reminder', title, day: e.day, time: e.day ? e.time : null, priority: false, done: false }];
  });
}
