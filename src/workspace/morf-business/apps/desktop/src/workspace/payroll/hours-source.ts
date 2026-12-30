/**
 * Where a pay period's hours come from: the owner's typed timesheet, or the Schedule maker's shifts once it is wired in.
 * Both give the sheet the same thing (`WorkedTime`), so the pay arithmetic never knows which it read.
 *
 * The Schedule maker (src/workspace/schedule, built apart from this one) exports `shiftsFor(scope, from, to)`, returning
 * `{ person, start, end, minutes, role }[]`. It is wired in one of two ways, either is enough:
 *  - by hand, one line where both makers are loaded: `setScheduleShifts(shiftsFor)`;
 *  - or by schedule-adapter.ts, which picks `shiftsFor` up when src/workspace/schedule/shifts.ts is in the build.
 * Until then the Schedule is not offered, and the hours are the timesheet's.
 */
import { createStore } from '../../widget-runtime/registry';
import { isDay, localDay, roleOf, timesheetWorked, type Person, type TimeEntry, type WorkedTime } from './pay-model';

/** A shift as the Schedule maker gives it. `person` is the name on the schedule (or a staff id). */
export interface ScheduleShift {
  readonly person: string | { readonly id?: string; readonly name?: string };
  /** An ISO date-time, a local "YYYY-MM-DDTHH:MM", ms since the epoch, or a Date. */
  readonly start: string | number | Date;
  readonly end: string | number | Date;
  /** Worked minutes; when absent, end minus start. */
  readonly minutes?: number | null;
  readonly role?: string | null;
  /** Break minutes, when the Schedule keeps them: taken out when `minutes` is the whole span. */
  readonly breakMinutes?: number | null;
}

/** The Schedule maker's `shiftsFor`: civil days, `from` and `to` both included. */
export type ShiftsFor = (scope: string, from: string, to: string) => readonly ScheduleShift[] | Promise<readonly ScheduleShift[]>;

export type HoursFrom = 'timesheet' | 'schedule';

export interface HoursSource {
  readonly id: HoursFrom;
  /** The pay list's people's hours between two civil days, both included. */
  workedFor(scope: string, from: string, to: string, people: readonly Person[]): Promise<readonly WorkedTime[]>;
}

/** The owner's typed timesheet for this business. */
export const timesheetSource = (entries: readonly TimeEntry[]): HoursSource => ({
  id: 'timesheet',
  workedFor: async (_scope, from, to, people) => timesheetWorked(entries, people, from, to),
});

// ── The Schedule, once wired ─────────────────────────────────────────────────────────────────────────────────────────

const wired = createStore<ShiftsFor | null>(null);
/** Wires the Schedule maker's `shiftsFor` in (null unwires it). */
export const setScheduleShifts = (fn: ShiftsFor | null): void => wired.set(() => fn);
export const scheduleShifts = { get: wired.get, subscribe: wired.subscribe };

const toDate = (v: unknown): Date | null => {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v === 'number') return Number.isFinite(v) ? new Date(v) : null;
  if (typeof v !== 'string' || !v.trim()) return null;
  // A local date-time with no zone is the business's wall clock, as the Schedule shows it.
  const local = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/.exec(v.trim());
  const d = local ? new Date(Number(local[1]), Number(local[2]) - 1, Number(local[3]), Number(local[4]), Number(local[5])) : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};
const key = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * The Schedule's shifts as the sheet reads them: matched to the pay list by id, else by name; the ones that aren't on it
 * keep their name, so the sheet can say whose hours aren't paid. Anything that isn't a shift is left out.
 */
export function shiftsToWorked(shifts: unknown, people: readonly Person[], from: string, to: string): WorkedTime[] {
  if (!Array.isArray(shifts)) return [];
  const out: WorkedTime[] = [];
  for (const raw of shifts as unknown[]) {
    if (!raw || typeof raw !== 'object') continue;
    const s = raw as Partial<ScheduleShift>;
    const who = typeof s.person === 'string' ? { id: s.person, name: s.person } : s.person && typeof s.person === 'object' ? s.person : null;
    const name = (typeof who?.name === 'string' && who.name.trim()) || (typeof who?.id === 'string' && who.id.trim()) || '';
    const start = toDate(s.start);
    const end = toDate(s.end);
    if (!name || !start) continue;
    const span = end ? Math.round((end.getTime() - start.getTime()) / 60_000) : null;
    const given = typeof s.minutes === 'number' && Number.isFinite(s.minutes) && s.minutes >= 0 ? Math.round(s.minutes) : span;
    const rest = typeof s.breakMinutes === 'number' && Number.isFinite(s.breakMinutes) && s.breakMinutes > 0 ? Math.round(s.breakMinutes) : 0;
    const minutes = given !== null && rest && given === span ? given - rest : given;
    if (minutes === null || minutes <= 0 || minutes > 24 * 60) continue;
    const date = localDay(start);
    if (!isDay(date) || date < from || date > to) continue;
    const person = people.find((p) => typeof who?.id === 'string' && p.id === who.id) ?? people.find((p) => key(p.name) === key(name));
    const role = person ? roleOf(person, s.role) : undefined;
    out.push({ personId: person?.id ?? null, name: person?.name ?? name.slice(0, 60), date, startMinute: start.getHours() * 60 + start.getMinutes(), minutes, ...(role ? { role } : {}) });
  }
  return out;
}

export const scheduleSource = (fn: ShiftsFor): HoursSource => ({
  id: 'schedule',
  workedFor: async (scope, from, to, people) => shiftsToWorked(await fn(scope, from, to), people, from, to),
});

/** The source the owner chose, when it can be read: the Schedule only once it is wired. */
export function sourceFor(hoursFrom: HoursFrom, entries: readonly TimeEntry[]): HoursSource {
  const fn = wired.get();
  return hoursFrom === 'schedule' && fn ? scheduleSource(fn) : timesheetSource(entries);
}

const clockOf = (minute: number): string => `${String(Math.floor(minute / 60) % 24).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

/** The Schedule's shifts for people on the pay list, as timesheet lines the owner can then change. */
export function workedToEntries(worked: readonly WorkedTime[], newId: () => string): TimeEntry[] {
  return worked
    .filter((w): w is WorkedTime & { personId: string } => w.personId !== null && w.minutes > 0 && w.minutes < 24 * 60)
    .map((w) => ({ id: newId(), personId: w.personId, date: w.date, start: clockOf(w.startMinute), end: clockOf(w.startMinute + w.minutes), breakMinutes: 0, ...(w.role ? { role: w.role } : {}) }));
}
