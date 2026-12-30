/**
 * The Schedule maker's shifts (owner, 2026-11-15, wave 2: "scheduling"), without its look: who works when, per business
 * and per week, kept on this Mac under the business's scope (`account:<id>` or `demo:<sample>`), as the invoice maker
 * keeps the invoice it is on. Times are the business's own wall-clock times: a civil day (YYYY-MM-DD) and minutes after
 * midnight, so a daylight-saving change never moves a shift. A shift marked `overnight` ends the next day (22:00 to 06:00
 * is 8 hours); an old book's two shifts, one each side of midnight, stay as they were.
 *
 * Real-schedule pieces (2026-11-18), every one optional so an old book loads unchanged: an unpaid break on a shift, time
 * off, closed days (with the US federal holidays by rule), each person's weekly availability, a weekly limit for the
 * overtime-risk warning, and a labor cost forecast from pay rates the caller hands in.
 *
 * `shiftsFor` is the read other makers use (the Payroll & money maker reads hours from it). Everything here is pure over
 * the storage it is given; the default is the window's own storage, as the invoice ledger's is.
 */
import { ledger } from '../../plumbline/source';

export const SCHEDULE_KEY = 'morf.workspace.schedule.v1';
export const scheduleKey = (scope: string): string => `${SCHEDULE_KEY}:${scope}`;
/** The most shifts kept for one business: the oldest days go first. */
export const MAX_SHIFTS = 4000;
export const DAY_MINUTES = 24 * 60;
/** The grid's step: a drag or a key moves a shift by this much. */
export const STEP = 15;

/** One shift: a person on a day, from `start` to `end` minutes after midnight, with a role or a note. */
export interface Shift {
  readonly id: string;
  /** The person, by name, as the schedule shows them. */
  readonly person: string;
  /** The civil day, YYYY-MM-DD. */
  readonly day: string;
  /** Minutes after midnight, 0 ≤ start < end ≤ 1440; or, when `overnight`, 0 ≤ end < start (it ends the next day). */
  readonly start: number;
  readonly end: number;
  /** "Front counter", "Opens", or ''. */
  readonly role: string;
  /** Unpaid break in minutes, 1–240 and shorter than the shift; absent when there is none. */
  readonly breakMinutes?: number;
  /** The shift ends the next day, at `end`. Absent on a shift that ends the same day. */
  readonly overnight?: true;
}

/** Time off: a person away from `from` to `to` (both included). `hours` is a part day: that many hours off each day. */
export type TimeOffKind = 'vacation' | 'sick' | 'personal' | 'unpaid';
export const TIME_OFF_KINDS: readonly TimeOffKind[] = ['vacation', 'sick', 'personal', 'unpaid'];
export const TIME_OFF_WORDS: Readonly<Record<TimeOffKind, string>> = { vacation: 'Vacation', sick: 'Sick', personal: 'Personal', unpaid: 'Unpaid' };
export interface TimeOff {
  readonly id: string;
  readonly person: string;
  readonly from: string;
  readonly to: string;
  readonly kind: TimeOffKind;
  readonly hours?: number;
  readonly note?: string;
}

/** A day the business is closed: a holiday or the owner's own. */
export interface ClosedDay { readonly date: string; readonly name: string }

/** When a person can work, by weekday (0 Sunday … 6 Saturday): a window, null for not at all, absent for any time. */
export interface Availability { readonly person: string; readonly days: Readonly<Partial<Record<number, DayHours>>> }

/** The weekly hours past which a person's week is an overtime risk, unless the owner sets their own. */
export const DEFAULT_WEEKLY_LIMIT = 40;

/** Opening hours on one weekday: [open, close] in minutes after midnight, or null when closed. */
export type DayHours = readonly [number, number] | null;
/** By weekday, 0 Sunday … 6 Saturday. */
export type WeekHours = Readonly<Record<number, DayHours>>;

export interface ScheduleBook {
  readonly version: 1;
  /** Names the owner typed in (the rest come from the business's records and staff). */
  readonly people: readonly string[];
  readonly shifts: readonly Shift[];
  /** Opening hours the owner set here; null: read from the staff's working hours in the records. */
  readonly hours: WeekHours | null;
  /** Weeks posted to the staff board, by Monday, as they were when posted (schedule-post.ts). */
  readonly posted?: Readonly<Record<string, { readonly monday: string; readonly at: string; readonly shifts: readonly Shift[] }>>;
  readonly timeOff?: readonly TimeOff[];
  readonly closed?: readonly ClosedDay[];
  readonly availability?: readonly Availability[];
  /** Hours a week past which someone's week warns of overtime; absent: DEFAULT_WEEKLY_LIMIT. */
  readonly weeklyLimit?: number;
}

export const EMPTY_BOOK: ScheduleBook = { version: 1, people: [], shifts: [], hours: null };

// ── Days and weeks, as civil days (no time zone in them) ──────────────────────────────────────────────────────────────

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const isDay = (v: unknown): v is string => typeof v === 'string' && DAY_RE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const utc = (day: string): number => Date.parse(`${day}T00:00:00Z`);
const dayOfUtc = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export const addDays = (day: string, n: number): string => dayOfUtc(utc(day) + n * 86_400_000);
/** 0 Sunday … 6 Saturday. */
export const weekdayOf = (day: string): number => new Date(utc(day)).getUTCDay();
/** The Monday of the week holding `day` (weeks run Monday to Sunday, as Morf's other weeks do). */
export const mondayOf = (day: string): string => addDays(day, -((weekdayOf(day) + 6) % 7));
export const weekDays = (monday: string): string[] => Array.from({ length: 7 }, (_, i) => addDays(monday, i));
/** Today on this Mac, as a civil day. */
export const todayOf = (now: Date = new Date()): string =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const parts = (day: string) => { const [y, m, d] = day.split('-').map(Number); return { y: y!, m: m!, d: d! }; };

/** "Nov 16 – 22, 2026", or "Nov 30 – Dec 6, 2026". */
export function weekLabel(monday: string): string {
  const a = parts(monday);
  const b = parts(addDays(monday, 6));
  const end = a.m === b.m ? `${b.d}` : `${MONTHS[b.m - 1]} ${b.d}`;
  return `${MONTHS[a.m - 1]} ${a.d} – ${end}, ${b.y}`;
}
/** "Mon 16". */
export const dayLabel = (day: string): string => `${DAY_SHORT[weekdayOf(day)]} ${parts(day).d}`;
/** "Monday, Nov 16". */
export const dayLong = (day: string): string => `${DAY_NAMES[weekdayOf(day)]}, ${MONTHS[parts(day).m - 1]} ${parts(day).d}`;

// ── Times ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** "9:00 AM", "5:30 PM"; midnight at the end of a day is "12:00 AM". */
export function clockText(minutes: number): string {
  const m = ((minutes % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
  const h = Math.floor(m / 60);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
/** "9a", "5:30p": the grid's short form. */
export function shortClock(minutes: number): string {
  const m = ((minutes % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
  const h = Math.floor(m / 60);
  return `${h % 12 === 0 ? 12 : h % 12}${m % 60 ? `:${String(m % 60).padStart(2, '0')}` : ''}${h < 12 ? 'a' : 'p'}`;
}
export const spanText = (start: number, end: number): string => `${clockText(start)} to ${clockText(end)}`;
/** "09:30", as a time field holds it. 1440 is "24:00", which a time field can't hold: it shows "23:59". */
export const fieldTime = (minutes: number): string => {
  const m = Math.min(minutes, DAY_MINUTES - 1);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};
/** A time field's "HH:MM" as minutes, or null. `end` reads "00:00" as midnight at the end of the day. */
export function fromField(text: string, end = false): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  const v = h * 60 + mi;
  return end && v === 0 ? DAY_MINUTES : v;
}
export const snap = (minutes: number, step: number = STEP): number => Math.round(minutes / step) * step;
/** "37.5 h". */
export const hoursText = (minutes: number): string => `${Math.round((minutes / 60) * 100) / 100} h`;

// ── Shifts ────────────────────────────────────────────────────────────────────────────────────────────────────────────

let counter = 0;
export function newShiftId(now: number = Date.now()): string {
  counter = (counter + 1) % 1_000_000;
  return `sh_${now.toString(36)}${counter.toString(36)}`;
}

const cleanName = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ').slice(0, 80) : null);
export const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Why a shift can't be kept, in plain words; null when it can. */
/** The longest unpaid break a shift can have. */
export const MAX_BREAK = 240;
type Times = Pick<Shift, 'start' | 'end'> & { readonly overnight?: boolean; readonly breakMinutes?: number };

/** The shift ends the next day. */
export const endsNextDay = (s: Times): boolean => s.overnight === true && s.end < s.start;
/** Start to end in minutes, past midnight included; the break is not taken out. */
export const spanOf = (s: Times): number => (endsNextDay(s) ? s.end + DAY_MINUTES - s.start : s.end - s.start);
export const breakOf = (s: Times): number => (typeof s.breakMinutes === 'number' && s.breakMinutes > 0 ? s.breakMinutes : 0);
/** Paid minutes: start to end, less the unpaid break. */
export const minutesOf = (s: Times): number => spanOf(s) - breakOf(s);
/** Where the shift ends, in minutes after its own day's midnight (past 1440 when it ends the next day). */
export const endOnDay = (s: Times): number => s.start + spanOf(s);

/** "30m break", "1h break", "1h 30m break". */
export function breakText(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h ? `${h}h` : ''}${h && m ? ' ' : ''}${m || !h ? `${m}m` : ''} break`;
}

/** "10:00 PM to 6:00 AM the next day". */
export const shiftSpanText = (s: Times): string => `${spanText(s.start, s.end)}${endsNextDay(s) ? ' the next day' : ''}`;

export function shiftProblem(s: Pick<Shift, 'person' | 'day' | 'start' | 'end'> & { readonly overnight?: boolean; readonly breakMinutes?: number }): string | null {
  if (!cleanName(s.person)) return 'A shift needs a person.';
  if (!isDay(s.day)) return 'A shift needs a day.';
  if (!Number.isInteger(s.start) || !Number.isInteger(s.end) || s.start < 0 || s.start >= DAY_MINUTES || s.end < 0 || s.end > DAY_MINUTES) return 'A shift needs a start and an end.';
  if (s.end === s.start) return 'A shift has to end after it starts.';
  if (s.end < s.start && s.overnight !== true) return 'A shift has to end after it starts. If it runs past midnight, mark it as ending the next day.';
  const b = s.breakMinutes ?? 0;
  if (!Number.isInteger(b) || b < 0 || b > MAX_BREAK || (b > 0 && b >= spanOf(s))) return 'A break has to be shorter than the shift, and 4 hours at most.';
  return null;
}

/** A shift as it is kept: checked, its words trimmed; null when it is not one. A break that can't be is left off. */
export function cleanShift(raw: unknown): Shift | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const person = cleanName(r.person);
  const id = typeof r.id === 'string' && /^[A-Za-z0-9_-]{1,60}$/.test(r.id) ? r.id : null;
  if (!id || !person || typeof r.day !== 'string' || typeof r.start !== 'number' || typeof r.end !== 'number') return null;
  const overnight = r.overnight === true && r.end < r.start;
  const base: Shift = { id, person, day: r.day, start: r.start, end: r.end, role: typeof r.role === 'string' ? r.role.trim().slice(0, 80) : '', ...(overnight ? { overnight: true as const } : {}) };
  if (shiftProblem(base)) return null;
  const b = r.breakMinutes;
  return typeof b === 'number' && Number.isInteger(b) && b > 0 && b <= MAX_BREAK && b < spanOf(base) ? { ...base, breakMinutes: b } : base;
}

/** The shift with times from a form: ends the next day when the end is before the start; the break kept when it fits. */
export function withTimes(s: Shift, start: number, end: number, breakMinutes: number = breakOf(s)): Shift {
  const { overnight: _o, breakMinutes: _b, ...rest } = s;
  const next: Shift = { ...rest, start, end, ...(end < start ? { overnight: true as const } : {}) };
  return breakMinutes > 0 && breakMinutes < spanOf(next) ? { ...next, breakMinutes } : next;
}
export const inWeek = (shifts: readonly Shift[], monday: string): Shift[] => {
  const end = addDays(monday, 6);
  return shifts.filter((s) => s.day >= monday && s.day <= end);
};
const order = (a: Shift, b: Shift) => a.day.localeCompare(b.day) || a.start - b.start || a.person.localeCompare(b.person) || a.end - b.end;
export const sorted = (shifts: readonly Shift[]): Shift[] => [...shifts].sort(order);

/** Minutes each person works across `shifts`, by name. */
export function minutesByPerson(shifts: readonly Shift[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of shifts) out.set(s.person, (out.get(s.person) ?? 0) + minutesOf(s));
  return out;
}

/** This week's shifts in place of whatever the week had. */
export function replaceWeek(all: readonly Shift[], monday: string, week: readonly Shift[]): Shift[] {
  const end = addDays(monday, 6);
  return sorted([...all.filter((s) => s.day < monday || s.day > end), ...week.filter((s) => s.day >= monday && s.day <= end)]);
}

/** Last week's shifts, a week on: new ids, the same people, days and times. */
export function copiedWeek(all: readonly Shift[], fromMonday: string, toMonday: string, id: () => string = newShiftId): Shift[] {
  const shift = Math.round((utc(toMonday) - utc(fromMonday)) / 86_400_000);
  return inWeek(all, fromMonday).map((s) => ({ ...s, id: id(), day: addDays(s.day, shift) }));
}

/** The shift a drag or a key moved: the same length, `delta` minutes later (earlier when negative), kept on its day. */
export function movedShift(s: Shift, delta: number, to: { readonly person?: string; readonly day?: string } = {}): Shift {
  const length = spanOf(s);
  const moved = { ...s, person: to.person ?? s.person, day: to.day ?? s.day };
  if (!endsNextDay(s)) {
    const start = Math.max(0, Math.min(DAY_MINUTES - length, s.start + delta));
    return { ...moved, start, end: start + length };
  }
  // A shift past midnight keeps its length: it may come back inside the day, or start as late as the day's last step.
  const start = Math.max(0, Math.min(DAY_MINUTES - STEP, s.start + delta));
  const end = start + length;
  return withTimes(moved, start, end > DAY_MINUTES ? end - DAY_MINUTES : end);
}

/** The shift with one edge moved by `delta` minutes; it stays at least one step long (and on its day, unless it already ran past midnight). */
export function resizedShift(s: Shift, edge: 'start' | 'end', delta: number): Shift {
  if (!endsNextDay(s)) {
    if (edge === 'start') return withTimes(s, Math.max(0, Math.min(s.end - STEP, s.start + delta)), s.end);
    return withTimes(s, s.start, Math.min(DAY_MINUTES, Math.max(s.start + STEP, s.end + delta)));
  }
  const endAt = endOnDay(s);
  if (edge === 'start') {
    const start = Math.max(0, endAt - DAY_MINUTES + STEP, Math.min(DAY_MINUTES - STEP, endAt - STEP, s.start + delta));
    return withTimes(s, start, endAt - DAY_MINUTES);
  }
  const next = Math.max(s.start + STEP, Math.min(s.start + DAY_MINUTES - STEP, endAt + delta));
  return withTimes(s, s.start, next > DAY_MINUTES ? next - DAY_MINUTES : next);
}

/** The hours the grid shows for a week: its opening hours and its shifts, whole hours, at least eight of them. */
export function displayRange(shifts: readonly Shift[], hours: WeekHours | null, days: readonly string[]): readonly [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const d of days) { const h = hoursOn(hours, d); if (h) { lo = Math.min(lo, h[0]); hi = Math.max(hi, h[1]); } }
  // A shift past midnight shows up to the end of its day.
  for (const s of shifts) { lo = Math.min(lo, s.start); hi = Math.max(hi, Math.min(DAY_MINUTES, endOnDay(s))); }
  if (!Number.isFinite(lo)) { lo = 8 * 60; hi = 18 * 60; }
  lo = Math.floor(lo / 60) * 60;
  hi = Math.ceil(hi / 60) * 60;
  if (hi - lo < 8 * 60) { hi = Math.min(DAY_MINUTES, lo + 8 * 60); lo = Math.max(0, hi - 8 * 60); }
  return [lo, hi];
}

// ── Opening hours ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** Opening hours on a day: [open, close], null when closed, undefined when not known. */
export function hoursOn(hours: WeekHours | null, day: string): DayHours | undefined {
  if (!hours) return undefined;
  const h = hours[weekdayOf(day)];
  return h === undefined ? undefined : h;
}

export function cleanHours(raw: unknown): WeekHours | null {
  if (!raw || typeof raw !== 'object') return null;
  const out: Record<number, DayHours> = {};
  for (let d = 0; d < 7; d++) {
    const v = (raw as Record<string, unknown>)[d];
    if (v === null) out[d] = null;
    else if (Array.isArray(v) && v.length === 2 && Number.isInteger(v[0]) && Number.isInteger(v[1]) && v[0] >= 0 && v[1] <= DAY_MINUTES && v[0] < v[1]) out[d] = [v[0], v[1]];
    else return null;
  }
  return out;
}

// ── What needs a look: two shifts at once, a shift outside opening hours, on a closed day, on time off, outside when ──
// ── someone can work, or a week past the overtime limit ─────────────────────────────────────────────────────────────

export interface ShiftWarning {
  readonly kind: 'overlap' | 'early' | 'late' | 'closed' | 'holiday' | 'timeoff' | 'unavailable' | 'overtime';
  /** The shifts it is about. */
  readonly ids: readonly string[];
  readonly say: string;
}

/** What else a week's warnings read from the book. A book itself will do. `weeklyLimit` absent: no overtime warning. */
export interface WarnContext {
  readonly timeOff?: readonly TimeOff[];
  readonly closed?: readonly ClosedDay[];
  readonly availability?: readonly Availability[];
  readonly weeklyLimit?: number | null;
}

const dayNumber = (day: string): number => Math.round(utc(day) / 86_400_000);
/** Minutes since 1970-01-01 at the business's wall clock: start and end, so shifts on two days compare. */
const absStart = (s: Shift): number => dayNumber(s.day) * DAY_MINUTES + s.start;
const absEnd = (s: Shift): number => absStart(s) + spanOf(s);
const endClock = (s: Shift): string => `${clockText(s.end)}${endsNextDay(s) ? ' the next day' : ''}`;

/** The closed day on `day`, if the owner closed it. */
export const closedOn = (closed: readonly ClosedDay[] | undefined, day: string): ClosedDay | null => closed?.find((c) => c.date === day) ?? null;
/** The person's time off covering `day`, if any (the first one listed). */
export const timeOffOn = (timeOff: readonly TimeOff[] | undefined, person: string, day: string): TimeOff | null =>
  timeOff?.find((t) => sameName(t.person, person) && t.from <= day && day <= t.to) ?? null;
/** When the person can work on `day`: a window, null for not at all, undefined for any time. */
export function availableOn(availability: readonly Availability[] | undefined, person: string, day: string): DayHours | undefined {
  const a = availability?.find((x) => sameName(x.person, person));
  if (!a) return undefined;
  const w = a.days[weekdayOf(day)];
  return w === undefined ? undefined : w;
}

/** Plain warnings about a week's shifts: one person in two places, or a shift when the business isn't open. */
export function warningsOf(shifts: readonly Shift[], hours: WeekHours | null, more: WarnContext = {}): ShiftWarning[] {
  const out: ShiftWarning[] = [];
  const list = sorted(shifts);
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i]!;
      const b = list[j]!;
      // A shift is shorter than a day, so only the next day's shifts can still meet it.
      if (dayNumber(b.day) - dayNumber(a.day) > 1) break;
      if (!sameName(a.person, b.person) || absStart(b) >= absEnd(a) || absStart(a) >= absEnd(b)) continue;
      out.push({ kind: 'overlap', ids: [a.id, b.id], say: `${a.person} has two shifts at once on ${DAY_NAMES[weekdayOf(a.day)]}: ${shiftSpanText(a)} and ${shiftSpanText(b)}.` });
    }
  }
  for (const s of list) {
    const open = hoursOn(hours, s.day);
    const day = DAY_NAMES[weekdayOf(s.day)]!;
    const who = `${s.person}'s ${day} shift`;
    if (open === null) out.push({ kind: 'closed', ids: [s.id], say: `${who} is on a day you're closed.` });
    else if (open) {
      if (s.start < open[0]) out.push({ kind: 'early', ids: [s.id], say: `${who} starts at ${clockText(s.start)}, before you open at ${clockText(open[0])}.` });
      if (endOnDay(s) > open[1]) out.push({ kind: 'late', ids: [s.id], say: `${who} ends at ${endClock(s)}, after you close at ${clockText(open[1])}.` });
    }
    const shut = closedOn(more.closed, s.day);
    if (shut) out.push({ kind: 'holiday', ids: [s.id], say: `${who} is on ${shut.name}, a day you're closed.` });
    const off = timeOffOn(more.timeOff, s.person, s.day);
    if (off) {
      const what = TIME_OFF_WORDS[off.kind].toLowerCase();
      out.push({ kind: 'timeoff', ids: [s.id], say: off.hours ? `${s.person} has ${hoursText(off.hours * 60)} off (${what}) on ${day}, and a shift.` : `${who} is during their time off (${what}).` });
    }
    const can = availableOn(more.availability, s.person, s.day);
    if (can === null) out.push({ kind: 'unavailable', ids: [s.id], say: `${s.person} can't work on ${day}s.` });
    else if (can && (s.start < can[0] || endOnDay(s) > can[1])) out.push({ kind: 'unavailable', ids: [s.id], say: `${who} is outside when they can work (${clockText(can[0])} to ${clockText(can[1])}).` });
  }
  if (typeof more.weeklyLimit === 'number') {
    for (const o of overtimeRisk(list, more.weeklyLimit)) {
      out.push({ kind: 'overtime', ids: o.ids, say: `${o.person} is down for ${hoursText(o.minutes)} the week of ${weekLabel(o.monday)}, over ${o.limit} h: overtime risk.` });
    }
  }
  return out;
}

/** People down for more than `limit` paid hours in a week (Monday to Sunday, by the day each shift starts). */
export function overtimeRisk(shifts: readonly Shift[], limit: number = DEFAULT_WEEKLY_LIMIT): { readonly person: string; readonly monday: string; readonly minutes: number; readonly limit: number; readonly ids: readonly string[] }[] {
  const weeks = new Map<string, { person: string; monday: string; minutes: number; ids: string[] }>();
  for (const s of sorted(shifts)) {
    const monday = mondayOf(s.day);
    const key = `${s.person.toLowerCase()}|${monday}`;
    const w = weeks.get(key) ?? { person: s.person, monday, minutes: 0, ids: [] };
    w.minutes += minutesOf(s);
    w.ids.push(s.id);
    weeks.set(key, w);
  }
  return [...weeks.values()].filter((w) => w.minutes > limit * 60).map((w) => ({ ...w, limit }));
}

/** Side by side: overlapping shifts of one cell get their own lanes, top to bottom. By id. */
export function lanesOf(shifts: readonly Shift[]): { lanes: Map<string, number>; count: number } {
  const ends: number[] = [];
  const lanes = new Map<string, number>();
  for (const s of [...shifts].sort((a, b) => a.start - b.start || endOnDay(a) - endOnDay(b))) {
    let lane = ends.findIndex((e) => e <= s.start);
    if (lane < 0) { lane = ends.length; ends.push(endOnDay(s)); } else ends[lane] = endOnDay(s);
    lanes.set(s.id, lane);
  }
  return { lanes, count: Math.max(1, ends.length) };
}

// ── Time off ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export type TimeOffHours = Readonly<Record<TimeOffKind, number>> & { readonly total: number };

/**
 * A person's usual paid minutes on a weekday: the average of the days of that weekday they have shifts on, or null when
 * they have none.
 */
export function usualMinutes(shifts: readonly Shift[], person: string, weekday: number): number | null {
  const byDay = new Map<string, number>();
  for (const s of shifts) if (sameName(s.person, person) && weekdayOf(s.day) === weekday) byDay.set(s.day, (byDay.get(s.day) ?? 0) + minutesOf(s));
  if (!byDay.size) return null;
  return [...byDay.values()].reduce((a, b) => a + b, 0) / byDay.size;
}

/**
 * Hours of time off a person has from `from` to `to` (both included), by kind. A day counts the time off's own hours
 * (a part day), else the person's usual scheduled hours on that weekday, else 8. A closed day (the owner's list, or a
 * weekday the opening hours say is closed) counts nothing. A day two time offs cover counts once, the first listed.
 */
export function timeOffHours(book: Pick<ScheduleBook, 'shifts' | 'hours' | 'timeOff' | 'closed'>, person: string, from: string, to: string): TimeOffHours {
  const out: Record<TimeOffKind, number> = { vacation: 0, sick: 0, personal: 0, unpaid: 0 };
  if (isDay(from) && isDay(to) && from <= to) {
    const mine = (book.timeOff ?? []).filter((t) => sameName(t.person, person) && t.to >= from && t.from <= to);
    if (mine.length) {
      const first = mine.reduce((a, t) => (t.from < a ? t.from : a), to);
      const last = mine.reduce((a, t) => (t.to > a ? t.to : a), from);
      for (let d = first < from ? from : first; d <= (last > to ? to : last); d = addDays(d, 1)) {
        const t = timeOffOn(mine, person, d);
        if (!t || closedOn(book.closed, d) || hoursOn(book.hours, d) === null) continue;
        const usual = usualMinutes(book.shifts, person, weekdayOf(d));
        out[t.kind] += t.hours ?? (usual === null ? 8 : usual / 60);
      }
    }
  }
  const r = (n: number) => Math.round(n * 100) / 100;
  const kinds = { vacation: r(out.vacation), sick: r(out.sick), personal: r(out.personal), unpaid: r(out.unpaid) };
  return { ...kinds, total: r(kinds.vacation + kinds.sick + kinds.personal + kinds.unpaid) };
}

let offCounter = 0;
export function newTimeOffId(now: number = Date.now()): string {
  offCounter = (offCounter + 1) % 1_000_000;
  return `to_${now.toString(36)}${offCounter.toString(36)}`;
}

/** "Vacation, Nov 16 – 20" / "Sick, Nov 16, 4 h". */
export function timeOffText(t: TimeOff): string {
  const a = parts(t.from);
  const b = parts(t.to);
  const when = t.from === t.to ? `${MONTHS[a.m - 1]} ${a.d}` : `${MONTHS[a.m - 1]} ${a.d} – ${a.m === b.m ? b.d : `${MONTHS[b.m - 1]} ${b.d}`}`;
  return `${TIME_OFF_WORDS[t.kind]}, ${when}${t.hours ? `, ${hoursText(t.hours * 60)} a day` : ''}`;
}

function cleanTimeOff(raw: unknown): TimeOff | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' && /^[A-Za-z0-9_-]{1,60}$/.test(r.id) ? r.id : null;
  const person = cleanName(r.person);
  if (!id || !person || !isDay(r.from) || !isDay(r.to) || r.to < r.from) return null;
  const kind = TIME_OFF_KINDS.includes(r.kind as TimeOffKind) ? (r.kind as TimeOffKind) : 'personal';
  const hours = typeof r.hours === 'number' && Number.isFinite(r.hours) && r.hours > 0 && r.hours <= 24 ? Math.round(r.hours * 100) / 100 : null;
  const note = typeof r.note === 'string' && r.note.trim() ? r.note.trim().slice(0, 200) : null;
  return { id, person, from: r.from, to: r.to, kind, ...(hours ? { hours } : {}), ...(note ? { note } : {}) };
}

// ── Closed days and US federal holidays ───────────────────────────────────────────────────────────────────────────────

const civil = (y: number, m: number, d: number): string => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
/** The `n`th `weekday` (0 Sunday) of a month (1 January), as a civil day. */
function nthWeekday(y: number, m: number, weekday: number, n: number): string {
  const first = civil(y, m, 1);
  return addDays(first, ((weekday - weekdayOf(first) + 7) % 7) + (n - 1) * 7);
}
function lastWeekday(y: number, m: number, weekday: number): string {
  const last = addDays(civil(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1, 1), -1);
  return addDays(last, -((weekdayOf(last) - weekday + 7) % 7));
}
/** A fixed-date holiday on a Saturday is kept the Friday before; on a Sunday, the Monday after. */
const observedOf = (day: string): string => (weekdayOf(day) === 6 ? addDays(day, -1) : weekdayOf(day) === 0 ? addDays(day, 1) : day);

export interface Holiday { readonly name: string; readonly date: string; readonly observed: string }

/**
 * The eleven US federal holidays of `year`, worked out by rule: each with its own date and the day it is observed (the
 * Friday before a Saturday, the Monday after a Sunday). New Year's Day on a Saturday is observed on Dec 31 the year before.
 */
export function usFederalHolidays(year: number): Holiday[] {
  const fixed = (name: string, m: number, d: number): Holiday => { const date = civil(year, m, d); return { name, date, observed: observedOf(date) }; };
  const by = (name: string, date: string): Holiday => ({ name, date, observed: date });
  return [
    fixed("New Year's Day", 1, 1),
    by('Martin Luther King Jr. Day', nthWeekday(year, 1, 1, 3)),
    by("Presidents' Day", nthWeekday(year, 2, 1, 3)),
    by('Memorial Day', lastWeekday(year, 5, 1)),
    fixed('Juneteenth', 6, 19),
    fixed('Independence Day', 7, 4),
    by('Labor Day', nthWeekday(year, 9, 1, 1)),
    by('Columbus Day', nthWeekday(year, 10, 1, 2)),
    fixed('Veterans Day', 11, 11),
    by('Thanksgiving', nthWeekday(year, 11, 4, 4)),
    fixed('Christmas Day', 12, 25),
  ];
}

/** The year's federal holidays as closed days, on the days they are observed. */
export const holidayClosedDays = (year: number): ClosedDay[] =>
  usFederalHolidays(year).map((h) => ({ date: h.observed, name: h.observed === h.date ? h.name : `${h.name} (observed)` }));

/** `add` put into `closed`: a day already closed keeps its name. In date order. */
export function withClosedDays(closed: readonly ClosedDay[] | undefined, add: readonly ClosedDay[]): ClosedDay[] {
  const out = [...(closed ?? [])];
  for (const c of add) if (!out.some((x) => x.date === c.date)) out.push(c);
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

function cleanClosed(raw: unknown): ClosedDay[] {
  const out: ClosedDay[] = [];
  for (const c of Array.isArray(raw) ? raw : []) {
    if (!c || typeof c !== 'object') continue;
    const r = c as Record<string, unknown>;
    if (!isDay(r.date) || out.some((x) => x.date === r.date)) continue;
    out.push({ date: r.date, name: cleanName(r.name) ?? 'Closed' });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date)).slice(-400);
}

// ── Availability ──────────────────────────────────────────────────────────────────────────────────────────────────────

function cleanAvailability(raw: unknown): Availability[] {
  const out: Availability[] = [];
  for (const a of Array.isArray(raw) ? raw : []) {
    if (!a || typeof a !== 'object') continue;
    const r = a as Record<string, unknown>;
    const person = cleanName(r.person);
    if (!person || out.some((x) => sameName(x.person, person)) || !r.days || typeof r.days !== 'object') continue;
    const days: Record<number, DayHours> = {};
    for (let d = 0; d < 7; d++) {
      const v = (r.days as Record<string, unknown>)[d];
      if (v === null) days[d] = null;
      else if (Array.isArray(v) && v.length === 2 && Number.isInteger(v[0]) && Number.isInteger(v[1]) && v[0] >= 0 && v[1] <= DAY_MINUTES && v[0] < v[1]) days[d] = [v[0], v[1]];
    }
    if (Object.keys(days).length) out.push({ person, days });
  }
  return out.slice(0, 200);
}

/** The book with one person's availability set (no days: any time, so it is taken out). */
export function withAvailability(availability: readonly Availability[] | undefined, person: string, days: Readonly<Partial<Record<number, DayHours>>>): Availability[] {
  const rest = (availability ?? []).filter((a) => !sameName(a.person, person));
  return Object.keys(days).length ? [...rest, { person, days }] : rest;
}

// ── Repeat weekly ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** The most weeks a repeat makes, so a far-off "until" can't fill the book. */
export const MAX_REPEAT_WEEKS = 104;

/** The shift and its copies a week apart, through `until` (included): new ids, the same person, times and break. */
export function repeatedWeekly(s: Shift, until: string, id: () => string = newShiftId): Shift[] {
  const out: Shift[] = [s];
  if (!isDay(until)) return out;
  for (let day = addDays(s.day, 7), n = 1; day <= until && n < MAX_REPEAT_WEEKS; day = addDays(day, 7), n++) out.push({ ...s, id: id(), day });
  return out;
}

// ── Labor cost ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A person's hourly pay in cents, or null when it isn't known (salaried, or no rate yet). */
export type RateOf = (person: string) => number | null;

export interface LaborForecast {
  /** Paid minutes on the shifts, everyone's. */
  readonly minutes: number;
  /** Cost of the shifts of people with a rate, overtime at `overtimeTimes`, in cents. */
  readonly cents: number;
  readonly byDay: Readonly<Record<string, { readonly minutes: number; readonly cents: number }>>;
  readonly byPerson: readonly { readonly person: string; readonly minutes: number; readonly overtimeMinutes: number; readonly cents: number | null }[];
  /** People on the shifts with no rate: their hours count, their cost doesn't. */
  readonly unknown: readonly string[];
  readonly limit: number;
}

/**
 * What the shifts cost at the rates `rateOf` gives: per day, per person, in all. Minutes past `weeklyLimit` paid hours in
 * a person's week (Monday to Sunday) are paid `overtimeTimes` the rate, on the shifts that cross it.
 */
export function laborForecast(shifts: readonly Shift[], rateOf: RateOf, opts: { readonly weeklyLimit?: number; readonly overtimeTimes?: number } = {}): LaborForecast {
  const limit = opts.weeklyLimit ?? DEFAULT_WEEKLY_LIMIT;
  const times = opts.overtimeTimes ?? 1.5;
  const byDay: Record<string, { minutes: number; cents: number }> = {};
  const people = new Map<string, { person: string; minutes: number; overtimeMinutes: number; cents: number | null }>();
  const worked = new Map<string, number>();
  const rates = new Map<string, number | null>();
  let cents = 0;
  let minutes = 0;
  for (const s of [...shifts].sort((a, b) => absStart(a) - absStart(b) || a.person.localeCompare(b.person))) {
    const key = s.person.toLowerCase();
    if (!rates.has(key)) { const r = rateOf(s.person); rates.set(key, typeof r === 'number' && Number.isFinite(r) && r >= 0 ? r : null); }
    const rate = rates.get(key)!;
    const paid = minutesOf(s);
    const weekKey = `${key}|${mondayOf(s.day)}`;
    const before = worked.get(weekKey) ?? 0;
    worked.set(weekKey, before + paid);
    const overtime = Math.max(0, before + paid - Math.max(before, limit * 60));
    const cost = rate === null ? 0 : Math.round((rate * (paid - overtime + overtime * times)) / 60);
    const p = people.get(key) ?? { person: s.person, minutes: 0, overtimeMinutes: 0, cents: rate === null ? null : 0 };
    p.minutes += paid;
    p.overtimeMinutes += overtime;
    if (p.cents !== null) p.cents += cost;
    people.set(key, p);
    const d = byDay[s.day] ?? { minutes: 0, cents: 0 };
    d.minutes += paid;
    d.cents += cost;
    byDay[s.day] = d;
    minutes += paid;
    cents += cost;
  }
  const byPerson = [...people.values()];
  return { minutes, cents, byDay, byPerson, unknown: byPerson.filter((p) => p.cents === null).map((p) => p.person), limit };
}

/** "$1,234.50". */
export const moneyText = (cents: number): string => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// ── Kept on this Mac, per business ────────────────────────────────────────────────────────────────────────────────────

type Reads = Pick<Storage, 'getItem'> | null;
type Writes = Pick<Storage, 'setItem'> | null;
const defaultStorage = (): Storage | null => ledger.storage();

export function loadBook(scope: string, storage: Reads = defaultStorage()): ScheduleBook {
  let raw: unknown = null;
  try { raw = JSON.parse(storage?.getItem(scheduleKey(scope)) ?? 'null'); } catch { raw = null; }
  if (!raw || typeof raw !== 'object') return EMPTY_BOOK;
  const r = raw as Record<string, unknown>;
  const people: string[] = [];
  for (const p of Array.isArray(r.people) ? r.people : []) { const n = cleanName(p); if (n && !people.some((x) => sameName(x, n))) people.push(n); }
  const seen = new Set<string>();
  const shifts: Shift[] = [];
  for (const s of Array.isArray(r.shifts) ? r.shifts : []) { const c = cleanShift(s); if (c && !seen.has(c.id)) { seen.add(c.id); shifts.push(c); } }
  const posted: Record<string, { monday: string; at: string; shifts: Shift[] }> = {};
  const rawPosted = r.posted && typeof r.posted === 'object' && !Array.isArray(r.posted) ? (r.posted as Record<string, unknown>) : {};
  for (const [monday, p] of Object.entries(rawPosted).slice(0, 16)) {
    if (!isDay(monday) || !p || typeof p !== 'object') continue;
    const q = p as Record<string, unknown>;
    const at = typeof q.at === 'string' && !Number.isNaN(Date.parse(q.at)) ? q.at : null;
    if (!at) continue;
    const kept = (Array.isArray(q.shifts) ? q.shifts : []).map(cleanShift).filter((x): x is Shift => x !== null).slice(0, 500);
    posted[monday] = { monday, at, shifts: sorted(kept) };
  }
  // The real-schedule pieces are each optional: a book without them reads exactly as it did before them.
  const timeOff: TimeOff[] = [];
  for (const t of Array.isArray(r.timeOff) ? r.timeOff : []) { const c = cleanTimeOff(t); if (c && !timeOff.some((x) => x.id === c.id)) timeOff.push(c); }
  const closed = cleanClosed(r.closed);
  const availability = cleanAvailability(r.availability);
  const limit = typeof r.weeklyLimit === 'number' && Number.isFinite(r.weeklyLimit) && r.weeklyLimit >= 1 && r.weeklyLimit <= 168 ? Math.round(r.weeklyLimit * 4) / 4 : null;
  return {
    version: 1, people: people.slice(0, 200), shifts: sorted(shifts), hours: cleanHours(r.hours),
    ...(Object.keys(posted).length ? { posted } : {}),
    ...(timeOff.length ? { timeOff: timeOff.slice(-1000) } : {}),
    ...(closed.length ? { closed } : {}),
    ...(availability.length ? { availability } : {}),
    ...(limit !== null ? { weeklyLimit: limit } : {}),
  };
}

/** Keeps the book; the oldest days go first past MAX_SHIFTS. False when it could not be written. */
export function saveBook(scope: string, book: ScheduleBook, storage: Writes = defaultStorage()): boolean {
  const shifts = sorted(book.shifts);
  const kept = shifts.length > MAX_SHIFTS ? shifts.slice(shifts.length - MAX_SHIFTS) : shifts;
  try { storage?.setItem(scheduleKey(scope), JSON.stringify({ ...book, version: 1, shifts: kept })); return storage !== null; } catch { return false; }
}

// ── The read other makers use ─────────────────────────────────────────────────────────────────────────────────────────

/** One shift as Payroll reads it. `start` and `end` are the business's wall-clock times, "YYYY-MM-DDTHH:MM". */
export interface ShiftRow {
  readonly person: string;
  readonly day: string;
  readonly start: string;
  readonly end: string;
  /** Paid minutes: start to end, less the unpaid break. */
  readonly minutes: number;
  readonly role: string;
  /** The unpaid break already taken out of `minutes`; absent when there is none. */
  readonly breakMinutes?: number;
  /** The shift ends the next day (`end` is on the next day); absent otherwise. */
  readonly overnight?: true;
}

const wall = (day: string, minutes: number): string =>
  minutes >= DAY_MINUTES ? `${addDays(day, 1)}T00:00` : `${day}T${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/**
 * The business's shifts from `from` to `to` (civil days, both included), by day, then start, then person. `scope` is the
 * Workspace's (`account:<id>` or `demo:<sample>`). A day that isn't YYYY-MM-DD, or `to` before `from`, reads nothing.
 */
export function shiftsFor(scope: string, from: string, to: string, storage: Reads = defaultStorage()): ShiftRow[] {
  if (!isDay(from) || !isDay(to) || to < from) return [];
  return loadBook(scope, storage).shifts
    .filter((s) => s.day >= from && s.day <= to)
    .map((s): ShiftRow => ({
      person: s.person, day: s.day, start: wall(s.day, s.start), end: wall(endsNextDay(s) ? addDays(s.day, 1) : s.day, s.end), minutes: minutesOf(s), role: s.role,
      ...(breakOf(s) ? { breakMinutes: breakOf(s) } : {}),
      ...(endsNextDay(s) ? { overnight: true as const } : {}),
    }));
}

/** A person's time off from `from` to `to` as Payroll would read it: hours by kind (timeOffHours over the kept book). */
export function timeOffHoursFor(scope: string, person: string, from: string, to: string, storage: Reads = defaultStorage()): TimeOffHours {
  return timeOffHours(loadBook(scope, storage), person, from, to);
}
