/**
 * Posting the week to the staff board (owner, 2026-11-16: "yes they should be posted on the staff bard"). The owner
 * presses Post (or tells Morf "post it to the staff board"), and the week as it is then is kept as posted: the staff see
 * that copy on the staff page, on the shop's screen and on their own phones (staff mode), until the owner posts again or
 * takes it down. Changing the week afterwards does not change what the staff see; the panel says it changed since.
 *
 * The staff see names, days, times and roles: no pay, no phone numbers. The posted weeks ride on the staff board the Mac
 * already uploads (staff/staff-sync.ts), as its `schedule`, which trymorf.com passes to every person on staff.
 */
import { breakOf, breakText, DAY_NAMES, shiftSpanText, dayLabel, hoursText, minutesByPerson, mondayOf, sorted, todayOf, weekDays, weekLabel, type ScheduleBook, type Shift } from './shifts';
import { createStore } from '../../widget-runtime/registry';

export interface PostedWeek {
  readonly monday: string;
  /** When it was posted (ISO). */
  readonly at: string;
  readonly shifts: readonly Shift[];
}

/** Fired on window when what the staff should see changed: the staff board goes up again soon. */
export const STAFF_BOARD_CHANGED = 'morf:staff-board-changed';
const announce = () => { if (typeof window !== 'undefined') window.dispatchEvent(new Event(STAFF_BOARD_CHANGED)); };

/** How many posted weeks are kept, newest first: this week, what is ahead, and a little of what is past. */
const KEEP = 8;

function pruned(posted: Readonly<Record<string, PostedWeek>>): Record<string, PostedWeek> {
  const keep = Object.keys(posted).sort().reverse().slice(0, KEEP);
  return Object.fromEntries(keep.map((k) => [k, posted[k]!]));
}

/** The book with this week posted as it is now. */
export function withPosted(book: ScheduleBook, monday: string, week: readonly Shift[], now: Date = new Date()): ScheduleBook {
  return { ...book, posted: pruned({ ...(book.posted ?? {}), [monday]: { monday, at: now.toISOString(), shifts: sorted(week) } }) };
}

/** The book with this week taken down. */
export function withoutPosted(book: ScheduleBook, monday: string): ScheduleBook {
  const next = { ...(book.posted ?? {}) };
  delete next[monday];
  return { ...book, posted: next };
}

export { announce as announceStaffBoard };

const same = (a: readonly Shift[], b: readonly Shift[]): boolean => {
  const key = (s: readonly Shift[]) => sorted(s).map((x) => `${x.person.toLowerCase()}|${x.day}|${x.start}|${x.end}|${x.role}${breakOf(x) ? `|b${breakOf(x)}` : ''}`).join(';');
  return key(a) === key(b);
};

/** Whether the week on the grid is posted, and whether it changed since. */
export function postedState(book: ScheduleBook, monday: string, week: readonly Shift[]): { readonly state: 'none' | 'posted' | 'changed'; readonly at: string | null } {
  const p = book.posted?.[monday];
  if (!p) return { state: 'none', at: null };
  return { state: same(p.shifts, week) ? 'posted' : 'changed', at: p.at };
}

// ── What the staff see ───────────────────────────────────────────────────────────────────────────────────────────────

export interface StaffShift {
  readonly person: string;
  /** Minutes after midnight. */
  readonly start: number;
  readonly end: number;
  /** "9:00 AM to 5:00 PM". */
  readonly time: string;
  readonly role: string;
}
export interface StaffScheduleDay { readonly day: string; readonly label: string; readonly name: string; readonly shifts: readonly StaffShift[] }
export interface StaffScheduleWeek {
  readonly monday: string;
  /** "Nov 16 – 22, 2026". */
  readonly label: string;
  readonly postedAt: string;
  readonly days: readonly StaffScheduleDay[];
  /** Each person's hours that week, by name. */
  readonly hours: readonly { readonly person: string; readonly minutes: number; readonly text: string }[];
}
/** The staff board's schedule: the posted weeks from this one on, soonest first. */
export interface StaffSchedule { readonly weeks: readonly StaffScheduleWeek[] }

const MAX_WEEKS = 3;

export function staffWeek(p: PostedWeek): StaffScheduleWeek {
  const totals = minutesByPerson(p.shifts);
  return {
    monday: p.monday,
    label: weekLabel(p.monday),
    postedAt: p.at,
    days: weekDays(p.monday).map((day, i) => ({
      day,
      label: dayLabel(day),
      name: DAY_NAMES[(i + 1) % 7]!,
      shifts: sorted(p.shifts.filter((s) => s.day === day)).map((s) => ({ person: s.person, start: s.start, end: s.end, time: `${shiftSpanText(s)}${breakOf(s) ? `, ${breakText(breakOf(s))}` : ''}`.slice(0, 40), role: s.role })),
    })),
    hours: [...totals.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([person, minutes]) => ({ person, minutes, text: hoursText(minutes) })),
  };
}

/** The weeks the staff should see today: posted, from this week on. Null when none is. */
export function staffScheduleOf(book: ScheduleBook, today: string = todayOf()): StaffSchedule | null {
  const from = mondayOf(today);
  const weeks = Object.values(book.posted ?? {}).filter((p) => p.monday >= from).sort((a, b) => a.monday.localeCompare(b.monday)).slice(0, MAX_WEEKS).map(staffWeek);
  return weeks.length ? { weeks } : null;
}

/** A schedule as the staff board carries it, checked: what a device got from trymorf.com, or null. */
export function parseStaffSchedule(raw: unknown): StaffSchedule | null {
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { weeks?: unknown }).weeks)) return null;
  const str = (v: unknown, max = 120) => (typeof v === 'string' ? v.slice(0, max) : '');
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const weeks = ((raw as { weeks: unknown[] }).weeks).slice(0, MAX_WEEKS).flatMap((w): StaffScheduleWeek[] => {
    if (!w || typeof w !== 'object') return [];
    const r = w as Record<string, unknown>;
    const days = (Array.isArray(r.days) ? r.days : []).slice(0, 7).map((d) => {
      const x = (d ?? {}) as Record<string, unknown>;
      const shifts = (Array.isArray(x.shifts) ? x.shifts : []).slice(0, 200).map((s) => {
        const y = (s ?? {}) as Record<string, unknown>;
        return { person: str(y.person, 80), start: num(y.start), end: num(y.end), time: str(y.time, 40), role: str(y.role, 60) };
      }).filter((s) => s.person);
      return { day: str(x.day, 10), label: str(x.label, 20), name: str(x.name, 12), shifts };
    });
    const hours = (Array.isArray(r.hours) ? r.hours : []).slice(0, 200).map((h) => {
      const y = (h ?? {}) as Record<string, unknown>;
      return { person: str(y.person, 80), minutes: num(y.minutes), text: str(y.text, 20) };
    }).filter((h) => h.person);
    return [{ monday: str(r.monday, 10), label: str(r.label, 60), postedAt: str(r.postedAt, 40), days, hours }];
  });
  return weeks.length ? { weeks } : null;
}

/** "Posted Mon 9:41 AM". */
export function postedWhen(at: string): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return 'Posted';
  return `Posted ${d.toLocaleDateString('en-US', { weekday: 'short' })} ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
}

export type StaffUploadOutcome = 'sent' | 'unchanged' | 'sample' | 'signed-out' | 'failed';
/** The Mac's last send of the staff board (staff/staff-sync.ts sets it): whether the staff really have what was posted. */
export interface StaffUploadStatus {
  /** The sync runs in this window (a signed-in owner's own business). */
  readonly running: boolean;
  readonly outcome: StaffUploadOutcome | null;
  /** When that send finished (ms). */
  readonly at: number;
}
export const staffUpload = createStore<StaffUploadStatus>({ running: false, outcome: null, at: 0 });

/**
 * The Staff board line for a posted week, true to the last send. Posting only marks the week on this Mac; the board goes
 * up a moment later, and that can fail (real app, 2026-11-17: the panel said "Your staff see this week as it is now."
 * while every send of the board was refused).
 */
export function postedLine(at: string, upload: StaffUploadStatus): string {
  const when = postedWhen(at);
  if (!upload.running) return `${when} on this Mac. Your staff see it once SkimpCode sends it to your staff page.`;
  const since = upload.at >= Date.parse(at) ? upload.outcome : null;
  if (since === 'sent' || since === 'unchanged') return `${when}. Your staff see this week as it is now.`;
  if (since === 'failed') return `${when} on this Mac, but your staff page couldn’t be updated yet. SkimpCode keeps trying.`;
  if (since === 'signed-out') return `${when} on this Mac. Sign in to SkimpCode here so your staff see it.`;
  return `${when}. Sending it to your staff page now.`;
}
