/**
 * The owner's own week: tasks, reminders, events and priorities kept on this Mac (localStorage, one list per business
 * scope, the way src/invoices/model.ts keeps invoices). Calendar events and Apple Reminders come from the sources Morf
 * already reads (source.ts); they stay theirs. What the owner moves or ticks off among them is remembered here, as an
 * override, so Morf never pretends to change a calendar it can only read.
 */
export type ItemKind = 'task' | 'event' | 'reminder';

export interface WeekItem {
  readonly id: string;
  readonly kind: ItemKind;
  readonly title: string;
  /** YYYY-MM-DD, or null for "no day yet". */
  readonly day: string | null;
  /** HH:MM (24 hour), or null. */
  readonly time: string | null;
  readonly priority: boolean;
  readonly done: boolean;
}

/** What the owner did to something that comes from a calendar or Reminders. */
export interface Override {
  readonly day?: string;
  readonly time?: string | null;
  readonly done?: boolean;
  readonly priority?: boolean;
  readonly hidden?: boolean;
}

export interface WeekData {
  readonly items: readonly WeekItem[];
  readonly overrides: Readonly<Record<string, Override>>;
}

export const EMPTY_WEEK: WeekData = { items: [], overrides: {} };
export const WEEK_CHANGED = 'morf:personal-week-changed';
const KEY = 'morf.personal-week.v1';
export const weekKey = (scope = ''): string => (scope ? `${KEY}:${scope}` : KEY);

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const KINDS: readonly ItemKind[] = ['task', 'event', 'reminder'];

/** Storage is the owner's disk, not a trusted source: anything that is not a list reads as an empty one. */
export function parseWeek(raw: unknown): WeekData {
  if (typeof raw !== 'object' || raw === null) return EMPTY_WEEK;
  const { items, overrides } = raw as { items?: unknown; overrides?: unknown };
  const list: WeekItem[] = [];
  if (Array.isArray(items)) {
    for (const r of items) {
      if (typeof r !== 'object' || r === null) continue;
      const i = r as Record<string, unknown>;
      if (typeof i.id !== 'string' || typeof i.title !== 'string' || !i.title.trim() || !KINDS.includes(i.kind as ItemKind)) continue;
      list.push({
        id: i.id,
        kind: i.kind as ItemKind,
        title: i.title.trim().slice(0, 200),
        day: typeof i.day === 'string' && DAY.test(i.day) ? i.day : null,
        time: typeof i.time === 'string' && TIME.test(i.time) ? i.time : null,
        priority: i.priority === true,
        done: i.done === true,
      });
    }
  }
  const kept: Record<string, Override> = {};
  if (typeof overrides === 'object' && overrides !== null && !Array.isArray(overrides)) {
    for (const [id, v] of Object.entries(overrides)) {
      if (typeof v !== 'object' || v === null) continue;
      const o = v as Record<string, unknown>;
      kept[id] = {
        ...(typeof o.day === 'string' && DAY.test(o.day) ? { day: o.day } : {}),
        ...(o.time === null || (typeof o.time === 'string' && TIME.test(o.time)) ? { time: o.time as string | null } : {}),
        ...(typeof o.done === 'boolean' ? { done: o.done } : {}),
        ...(typeof o.priority === 'boolean' ? { priority: o.priority } : {}),
        ...(o.hidden === true ? { hidden: true } : {}),
      };
    }
  }
  return { items: list.slice(0, 500), overrides: kept };
}

type Store = Pick<Storage, 'getItem' | 'setItem'>;
export const defaultStorage = (): Store | null => { try { return globalThis.localStorage ?? null; } catch { return null; } };

export function loadWeek(storage: Store | null, scope = ''): WeekData {
  try { return parseWeek(JSON.parse(storage?.getItem(weekKey(scope)) ?? 'null')); } catch { return EMPTY_WEEK; }
}

/** False when it could not be written: nothing may then say it was kept. */
export function saveWeek(storage: Store | null, data: WeekData, scope = ''): boolean {
  if (!storage) return false;
  let kept = true;
  try { storage.setItem(weekKey(scope), JSON.stringify(data)); } catch { kept = false; }
  try { if (typeof window !== 'undefined') window.dispatchEvent(new Event(WEEK_CHANGED)); } catch { /* nothing is listening */ }
  return kept;
}

// ---------------------------------------------------------------------------------------------------------------------
// Days. Local calendar days as YYYY-MM-DD strings, so a day never shifts with the time zone.

export const isoDay = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const dayDate = (s: string): Date => { const [y, m, d] = s.split('-').map(Number); return new Date(y!, m! - 1, d!); };
export const addDays = (s: string, n: number): string => { const d = dayDate(s); return isoDay(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)); };
export const weekDays = (from: string, n = 7): string[] => Array.from({ length: n }, (_, i) => addDays(from, i));
export const dayName = (s: string, today: string): string => {
  if (s === today) return 'Today';
  if (s === addDays(today, 1)) return 'Tomorrow';
  return dayDate(s).toLocaleDateString('en-US', { weekday: 'long' });
};
export const dayShort = (s: string): string => dayDate(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
/** "3 PM", "9:30 AM". */
export function timeWords(t: string): string {
  const [h, m] = t.split(':').map(Number);
  return `${h! % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h! < 12 ? 'AM' : 'PM'}`;
}

let counter = 0;
export const newId = (): string => `p${Date.now().toString(36)}${(counter++).toString(36)}`;

// ---------------------------------------------------------------------------------------------------------------------
// Changes. Each returns the new data; the caller saves it.

export const addItem = (data: WeekData, item: Omit<WeekItem, 'id' | 'done'> & { id?: string }): WeekData => ({
  ...data,
  items: [{ ...item, id: item.id ?? newId(), done: false }, ...data.items],
});

/** A change to something that is the owner's own, or (by id) to something a calendar or Reminders holds. */
export function changeItem(data: WeekData, id: string, patch: Override): WeekData {
  if (data.items.some((i) => i.id === id)) {
    const { hidden, ...rest } = patch;
    if (hidden) return { ...data, items: data.items.filter((i) => i.id !== id) };
    return { ...data, items: data.items.map((i) => (i.id === id ? { ...i, ...(rest.day !== undefined ? { day: rest.day } : {}), ...(rest.time !== undefined ? { time: rest.time } : {}), ...(rest.done !== undefined ? { done: rest.done } : {}), ...(rest.priority !== undefined ? { priority: rest.priority } : {}) } : i)) };
  }
  return { ...data, overrides: { ...data.overrides, [id]: { ...data.overrides[id], ...patch } } };
}

export const clearDone = (data: WeekData): WeekData => ({ ...data, items: data.items.filter((i) => !i.done) });

/** Everything on the owner's list with overrides applied to what came from outside. */
export function merged(data: WeekData, external: readonly WeekItem[]): WeekItem[] {
  const outside = external.flatMap((e) => {
    const o = data.overrides[e.id];
    if (o?.hidden) return [];
    return [{ ...e, day: o?.day ?? e.day, time: o?.time !== undefined ? o.time : e.time, done: o?.done ?? e.done, priority: o?.priority ?? e.priority }];
  });
  return [...data.items, ...outside];
}

export interface WeekView {
  /** The days shown, each with that day's items in time order (untimed last). */
  readonly days: readonly { readonly day: string; readonly items: readonly WeekItem[] }[];
  /** Not done, dated before the first day shown. */
  readonly carried: readonly WeekItem[];
  /** Tasks and reminders with no day yet. */
  readonly someday: readonly WeekItem[];
  readonly priorities: readonly WeekItem[];
  readonly open: number;
  readonly done: number;
}

const byTime = (a: WeekItem, b: WeekItem) => (a.time ?? '99:99').localeCompare(b.time ?? '99:99') || Number(a.done) - Number(b.done);

export function layoutWeek(items: readonly WeekItem[], from: string, n = 7): WeekView {
  const days = weekDays(from, n);
  const last = days[days.length - 1]!;
  const inWeek = items.filter((i) => i.day !== null && i.day >= from && i.day <= last);
  return {
    days: days.map((day) => ({ day, items: inWeek.filter((i) => i.day === day).sort(byTime) })),
    carried: items.filter((i) => i.day !== null && i.day < from && !i.done && i.kind !== 'event').sort((a, b) => a.day!.localeCompare(b.day!)),
    someday: items.filter((i) => i.day === null && i.kind !== 'event'),
    priorities: items.filter((i) => i.priority && !i.done && (i.day === null || i.day <= last)),
    open: inWeek.filter((i) => !i.done).length,
    done: inWeek.filter((i) => i.done).length,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Finding what the owner means ("the dentist", "call the bank").

const STOP = new Set(['the', 'a', 'an', 'my', 'to', 'for', 'with', 'at', 'on', 'of', 'and', 'that', 'this', 'appointment', 'meeting', 'task', 'reminder', 'event', 'thing']);
const stem = (w: string) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w);
const tokens = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s']/g, ' ').split(/\s+/).map((w) => stem(w.replace(/'s$/, ''))).filter((w) => w && !STOP.has(w));

/** The one item the words name: every word of them is in its title. Not done wins over done; a tie is not guessed. */
export function findItem(items: readonly WeekItem[], words: string): WeekItem | 'many' | null {
  const want = tokens(words);
  if (!want.length) return null;
  const hits = items.filter((i) => { const have = tokens(i.title); return want.every((w) => have.some((h) => h === w || (w.length > 3 && h.startsWith(w)))); });
  const pool = hits.some((i) => !i.done) ? hits.filter((i) => !i.done) : hits;
  if (pool.length === 1) return pool[0]!;
  if (!pool.length) return null;
  // Same title twice (an event that repeats): the soonest.
  const same = pool.every((i) => i.title.toLowerCase() === pool[0]!.title.toLowerCase());
  return same ? [...pool].sort((a, b) => (a.day ?? '9').localeCompare(b.day ?? '9'))[0]! : 'many';
}
