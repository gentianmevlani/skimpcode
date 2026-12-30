/**
 * The Payroll & money maker's arithmetic (owner-approved default, 2026-11-15: "it works out who's owed what and gives a
 * sheet for the owner's payroll service or bank"). Pure: no storage, no clock, no IPC.
 *
 * Morf works out gross pay only: hours (regular and overtime) times the rate, or a salary's share of the period. It never
 * pays anyone, never moves money, and does no tax withholding or tax filing; the sheet says so and goes to the owner's
 * payroll service or bank. Money is in cents, civil days are YYYY-MM-DD, clock times are HH:MM (24 hours).
 */
import { money } from '../../invoices/model';

/** Said on the page and printed on the sheet, word for word. */
export const PAY_PROMISE = 'SkimpCode works out pay. Pay through your payroll service or bank.';
export const GROSS_LABEL = 'Gross pay before taxes and deductions';

// ── Days ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
export const isDay = (v: unknown): v is string => {
  if (typeof v !== 'string') return false;
  const m = DAY_RE.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
};
/** Days since 1970-01-01 (UTC arithmetic, so no daylight-saving day is ever 23 or 25 hours). */
export const dayNumber = (day: string): number => {
  const [y, m, d] = day.split('-').map(Number);
  return Math.round(Date.UTC(y!, m! - 1, d!) / 86_400_000);
};
export const dayOf = (n: number): string => new Date(n * 86_400_000).toISOString().slice(0, 10);
export const addDays = (day: string, days: number): string => dayOf(dayNumber(day) + days);
/** 0 Sunday … 6 Saturday. 1970-01-01 was a Thursday. */
export const weekdayOf = (day: string): number => (((dayNumber(day) + 4) % 7) + 7) % 7;
/** The civil day of a local Date. */
export const localDay = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const lastOfMonth = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate();

const SHORT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const LONG = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const WEEKDAY = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const asDate = (day: string) => new Date(dayNumber(day) * 86_400_000);
export const showDay = (day: string): string => LONG.format(asDate(day));
export const showWeekday = (day: string): string => WEEKDAY.format(asDate(day));
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

// ── Pay periods ───────────────────────────────────────────────────────────────────────────────────────────────────────

export const PERIOD_KINDS = ['weekly', 'biweekly', 'semimonthly', 'monthly'] as const;
export type PeriodKind = (typeof PERIOD_KINDS)[number];
export const PERIOD_WORDS: Readonly<Record<PeriodKind, string>> = {
  weekly: 'Every week',
  biweekly: 'Every 2 weeks',
  semimonthly: 'Twice a month (1st–15th, 16th–end)',
  monthly: 'Every month',
};
export const PERIODS_PER_YEAR: Readonly<Record<PeriodKind, number>> = { weekly: 52, biweekly: 26, semimonthly: 24, monthly: 12 };

export interface PeriodRule {
  readonly kind: PeriodKind;
  /**
   * The first day of one pay period. Weekly and every-2-weeks periods start on its weekday (every 2 weeks counts from it),
   * and overtime weeks start on its weekday for every kind.
   */
  readonly anchor: string;
}

export interface PayPeriod { readonly kind: PeriodKind; readonly from: string; readonly to: string; readonly label: string }

const labelOf = (from: string, to: string): string =>
  from.slice(0, 4) === to.slice(0, 4) ? `${SHORT.format(asDate(from))} – ${LONG.format(asDate(to))}` : `${showDay(from)} – ${showDay(to)}`;

/** The pay period that `day` falls in. */
export function periodOf(rule: PeriodRule, day: string): PayPeriod {
  const make = (from: string, to: string): PayPeriod => ({ kind: rule.kind, from, to, label: labelOf(from, to) });
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const ym = `${y}-${String(m).padStart(2, '0')}`;
  switch (rule.kind) {
    case 'weekly': {
      const from = addDays(day, -((weekdayOf(day) - weekdayOf(rule.anchor) + 7) % 7));
      return make(from, addDays(from, 6));
    }
    case 'biweekly': {
      const k = Math.floor((dayNumber(day) - dayNumber(rule.anchor)) / 14);
      const from = addDays(rule.anchor, 14 * k);
      return make(from, addDays(from, 13));
    }
    case 'semimonthly':
      return d <= 15 ? make(`${ym}-01`, `${ym}-15`) : make(`${ym}-16`, `${ym}-${String(lastOfMonth(y, m)).padStart(2, '0')}`);
    case 'monthly':
      return make(`${ym}-01`, `${ym}-${String(lastOfMonth(y, m)).padStart(2, '0')}`);
  }
}

/** The period before (-1) or after (+1) this one. */
export const nextPeriod = (rule: PeriodRule, p: PayPeriod, by: -1 | 1): PayPeriod => periodOf(rule, by < 0 ? addDays(p.from, -1) : addDays(p.to, 1));

/**
 * The days whose hours are read to work out this period's pay: the period itself, widened to whole overtime weeks, so a
 * week that crosses the start or end of the period still counts all its hours toward overtime.
 */
export function hoursRange(rule: PeriodRule, p: PayPeriod): { readonly from: string; readonly to: string } {
  const start = weekdayOf(rule.anchor);
  const from = addDays(p.from, -((weekdayOf(p.from) - start + 7) % 7));
  const to = addDays(p.to, (start + 6 - weekdayOf(p.to) + 7) % 7);
  return { from, to };
}

/** The most recent `weekday` on or before `day`: a weekly anchor. */
export const weekdayOnOrBefore = (day: string, weekday: number): string => addDays(day, -((weekdayOf(day) - weekday + 7) % 7));

// ── People and pay ────────────────────────────────────────────────────────────────────────────────────────────────────

export type SalaryPer = 'period' | 'week' | 'month' | 'year';
export const SALARY_PERS: readonly SalaryPer[] = ['period', 'week', 'month', 'year'];
export const SALARY_WORDS: Readonly<Record<SalaryPer, string>> = { period: 'each pay period', week: 'a week', month: 'a month', year: 'a year' };
const PER_YEAR: Readonly<Record<Exclude<SalaryPer, 'period'>, number>> = { week: 52, month: 12, year: 1 };

/** Cents an hour, or a salary in cents per `per`; null until the owner gives it. */
export type Pay =
  | { readonly kind: 'hourly'; readonly cents: number | null }
  | { readonly kind: 'salary'; readonly cents: number | null; readonly per: SalaryPer };

/** Where a person, or their rate, came from: typed here, or the business's records, or what the owner told Morf. */
export type Origin = 'typed' | 'payroll-records' | 'staff' | 'records' | 'told';

export interface Person {
  readonly id: string;
  readonly name: string;
  readonly pay: Pay;
  /** Gets overtime (hourly people only; the business's rule says when and how much). */
  readonly overtime: boolean;
  readonly from: Origin;
  readonly rateFrom: Origin | null;
  /** Other rates for other kinds of work ("Cook" $18, "Server" $12): hours with that role are paid at it. */
  readonly rates?: readonly RoleRate[];
  /** Paid time off: how it builds up, its cap and what carries into a new year. None when absent. */
  readonly pto?: PtoPolicy;
}

export interface RoleRate { readonly role: string; readonly cents: number }

/** PTO builds up by hours worked ("1 hour for every 30 worked") or a set number of hours each paid period. */
export interface PtoPolicy {
  readonly accrue: { readonly kind: 'per-hours'; readonly earn: number; readonly every: number } | { readonly kind: 'per-period'; readonly hours: number };
  /** The most hours the balance holds; null for no cap. */
  readonly cap: number | null;
  /** At the start of a new year: keep it all, start from none, or keep up to this many hours. */
  readonly carryover: 'all' | 'none' | number;
  /** May take more than they have. */
  readonly allowNegative?: boolean;
}

export interface DailyRule { readonly after: number; readonly times: number }

export interface OvertimeRule {
  /** The owner's choice: off pays every hour at the rate. */
  readonly on: boolean;
  /** Hours in a week before overtime starts. */
  readonly after: number;
  /** Times the hourly rate. */
  readonly times: number;
  /** false: no weekly overtime (daily only). Absent means weekly overtime is on. */
  readonly weekly?: boolean;
  /** Overtime past this many hours in a day. */
  readonly daily?: DailyRule;
  /** Double time past this many hours in a day. */
  readonly doubleDaily?: DailyRule;
  /** The 7th day in a row worked in one workweek: its first 8 hours at 1.5 times, past 8 at 2 times. */
  readonly seventhDay?: boolean;
}
export const DEFAULT_OVERTIME: OvertimeRule = { on: true, after: 40, times: 1.5 };

export const OVERTIME_PRESETS = {
  federal: { label: 'Federal (over 40/week)', rule: { on: true, after: 40, times: 1.5 } },
  california: { label: 'California (daily 8/12, 7th day)', rule: { on: true, after: 40, times: 1.5, daily: { after: 8, times: 1.5 }, doubleDaily: { after: 12, times: 2 }, seventhDay: true } },
  daily: { label: 'Daily over 8', rule: { on: true, after: 40, times: 1.5, weekly: false, daily: { after: 8, times: 1.5 } } },
  none: { label: 'None', rule: { on: false, after: 40, times: 1.5 } },
} as const satisfies Record<string, { label: string; rule: OvertimeRule }>;
export type OvertimePreset = keyof typeof OVERTIME_PRESETS;

const sameDaily = (a: DailyRule | undefined, b: DailyRule | undefined) => (!a && !b) || (!!a && !!b && a.after === b.after && a.times === b.times);
/** Which preset the rule is, or 'custom' when the owner set their own numbers. */
export function presetOf(rule: OvertimeRule): OvertimePreset | 'custom' {
  if (!rule.on) return 'none';
  for (const id of ['federal', 'california', 'daily'] as const) {
    const p: OvertimeRule = OVERTIME_PRESETS[id].rule;
    if (rule.after === p.after && rule.times === p.times && (rule.weekly !== false) === (p.weekly !== false) && sameDaily(rule.daily, p.daily)
      && sameDaily(rule.doubleDaily, p.doubleDaily) && !!rule.seventhDay === !!p.seventhDay) return id;
  }
  return 'custom';
}
/** Uses more than the weekly rule. */
export const beyondWeekly = (rule: OvertimeRule): boolean => rule.weekly === false || !!rule.daily || !!rule.doubleDaily || !!rule.seventhDay;

/** One typed timesheet line. */
export interface TimeEntry {
  readonly id: string;
  readonly personId: string;
  readonly date: string;
  readonly start: string;
  readonly end: string;
  readonly breakMinutes: number;
  /** The kind of work, for a person with a rate for it. */
  readonly role?: string;
}

/** Extras for one person in one pay period, in cents (PTO taken in minutes). Kept per period in the book. */
export interface PeriodExtras {
  readonly from: string;
  readonly to: string;
  readonly personId: string;
  readonly tipsCash: number;
  readonly tipsCard: number;
  readonly bonus: number;
  readonly commission: number;
  /** Paid back for what they bought for the business: not pay, not taxable. */
  readonly reimbursement: number;
  /** Taken off what they're paid ("uniform", "advance"). */
  readonly deduction: number;
  readonly deductionNote: string;
  readonly ptoMinutes: number;
}
export const NO_EXTRAS: Omit<PeriodExtras, 'from' | 'to' | 'personId'> = { tipsCash: 0, tipsCard: 0, bonus: 0, commission: 0, reimbursement: 0, deduction: 0, deductionNote: '', ptoMinutes: 0 };
export const hasExtras = (e: Omit<PeriodExtras, 'from' | 'to' | 'personId'> | undefined): boolean =>
  !!e && ([e.tipsCash, e.tipsCard, e.bonus, e.commission, e.reimbursement, e.deduction, e.ptoMinutes].some((n) => n !== 0) || e.deductionNote !== '');

/** The rate for a kind of work: the person's rate for that role, else their base rate. */
export function rateFor(person: Person, role: string | null | undefined): number | null {
  if (person.pay.kind !== 'hourly') return null;
  const r = role ? person.rates?.find((x) => x.role.toLowerCase() === role.trim().toLowerCase()) : undefined;
  return r ? r.cents : person.pay.cents;
}
/** The role as kept for a person: only when they have a rate for it. */
export const roleOf = (person: Person, role: unknown): string | undefined => {
  if (typeof role !== 'string' || !role.trim()) return undefined;
  const r = person.rates?.find((x) => x.role.toLowerCase() === role.trim().toLowerCase());
  return r?.role;
};

/** A shift as the sheet reads it, whichever source it came from (the timesheet, or the Schedule). */
export interface WorkedTime {
  /** The person on the pay list, or null when the name isn't on it. */
  readonly personId: string | null;
  readonly name: string;
  readonly date: string;
  /** Minutes after midnight it started, to put a day's shifts in order. */
  readonly startMinute: number;
  /** Worked minutes, breaks taken out. */
  readonly minutes: number;
  /** The kind of work, when the person has a rate for it. */
  readonly role?: string;
}

const HM = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const isClock = (v: unknown): v is string => typeof v === 'string' && HM.test(v);
const minuteOf = (hm: string): number => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));

/**
 * Worked minutes from a start and end time, the break taken out. An end before the start runs past midnight; the same
 * time twice is not a shift (null), and neither is a time that isn't one.
 */
export function workedMinutes(start: string, end: string, breakMinutes: number): number | null {
  if (!isClock(start) || !isClock(end)) return null;
  let span = minuteOf(end) - minuteOf(start);
  if (span === 0) return null;
  if (span < 0) span += 1440;
  const rest = Number.isFinite(breakMinutes) ? Math.min(Math.max(0, Math.round(breakMinutes)), span) : 0;
  return span - rest;
}

/** The typed timesheet as the sheet reads it: only valid lines, named from the pay list. */
export function timesheetWorked(entries: readonly TimeEntry[], people: readonly Person[], from: string, to: string): WorkedTime[] {
  const out: WorkedTime[] = [];
  for (const e of entries) {
    if (!isDay(e.date) || e.date < from || e.date > to) continue;
    const minutes = workedMinutes(e.start, e.end, e.breakMinutes);
    const person = people.find((p) => p.id === e.personId);
    if (minutes === null || !person) continue;
    const role = roleOf(person, e.role);
    out.push({ personId: person.id, name: person.name, date: e.date, startMinute: minuteOf(e.start), minutes, ...(role ? { role } : {}) });
  }
  return out;
}

/** A salary's share of one pay period, in cents. */
export function salaryForPeriod(cents: number, per: SalaryPer, kind: PeriodKind): number {
  return per === 'period' ? cents : Math.round((cents * PER_YEAR[per]) / PERIODS_PER_YEAR[kind]);
}

// ── Paid time off ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** PTO earned for hours worked in one period, in minutes. */
export function ptoAccrual(policy: PtoPolicy, workedMinutes: number): number {
  const a = policy.accrue;
  if (a.kind === 'per-period') return Math.max(0, Math.round(a.hours * 60));
  return a.every > 0 && a.earn > 0 ? Math.floor((Math.max(0, workedMinutes) * a.earn) / a.every) : 0;
}

export interface PtoStep {
  /** Minutes at the start of the period, earned this period, taken this period, and left after it. */
  readonly start: number;
  readonly accrued: number;
  readonly taken: number;
  readonly balance: number;
}

/** One period of PTO: it builds up to the cap, then what was taken comes off (never below 0 unless allowed). */
export function ptoStep(policy: PtoPolicy, start: number, workedMinutes: number, asked: number): PtoStep {
  const cap = policy.cap === null ? Infinity : Math.round(policy.cap * 60);
  const raw = start + ptoAccrual(policy, workedMinutes);
  const afterAccrual = start >= cap ? start : Math.min(cap, raw);
  const want = Math.max(0, Math.round(asked));
  const taken = policy.allowNegative ? want : Math.min(want, Math.max(0, afterAccrual));
  return { start, accrued: afterAccrual - start, taken, balance: afterAccrual - taken };
}

/** What carries into a new year. */
export function carryInto(policy: PtoPolicy, balance: number): number {
  if (policy.carryover === 'all') return balance;
  if (policy.carryover === 'none') return Math.min(balance, 0);
  return Math.min(balance, Math.round(policy.carryover * 60));
}

/** One paid period, as kept for a person: enough to replay their PTO and add up the year. */
export interface PaidPersonRow {
  readonly from: string;
  readonly to: string;
  readonly personId: string;
  /** Minutes worked in the period (PTO not counted). */
  readonly workedMinutes: number;
  /** PTO minutes taken. */
  readonly ptoMinutes: number;
  /** Gross pay then, in cents. */
  readonly gross: number;
}

/** The PTO balance at the start of a period, replayed from the paid periods before it (carryover at each new year). */
export function ptoStartBalance(policy: PtoPolicy, history: readonly Pick<PaidPersonRow, 'from' | 'workedMinutes' | 'ptoMinutes'>[], periodFrom: string): number {
  let balance = 0;
  let year: string | null = null;
  for (const h of [...history].filter((x) => x.from < periodFrom).sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0))) {
    const y = h.from.slice(0, 4);
    if (year !== null && y !== year) balance = carryInto(policy, balance);
    year = y;
    balance = ptoStep(policy, balance, h.workedMinutes, h.ptoMinutes).balance;
  }
  if (year !== null && periodFrom.slice(0, 4) !== year) balance = carryInto(policy, balance);
  return balance;
}

// ── The pay sheet ─────────────────────────────────────────────────────────────────────────────────────────────────────

export interface RoleHours { readonly role: string; readonly minutes: number; readonly rate: number | null }

export interface SheetRow {
  readonly personId: string;
  readonly name: string;
  readonly pay: Pay;
  readonly regularMinutes: number;
  /** Minutes at the overtime rate (1.5 times, or the owner's own). */
  readonly overtimeMinutes: number;
  /** Minutes at double time (past 12 in a day, or past 8 on a 7th day in a row). */
  readonly doubleMinutes: number;
  /** Cents an hour (hourly people). */
  readonly rate: number | null;
  /** Cents an hour for overtime hours, when they get overtime. */
  readonly overtimeRate: number | null;
  /** Cents an hour for double time, when the rule has it. */
  readonly doubleRate: number | null;
  /** Hours in the period by kind of work ('' is their base rate). */
  readonly byRole: readonly RoleHours[];
  /** This period's salary, in cents (salaried people). */
  readonly salary: number | null;
  /** Pay for hours and PTO, or the salary; null while there is no rate to work it out from. */
  readonly wages: number | null;
  /** PTO hours paid this period (minutes), and what they pay. */
  readonly ptoMinutes: number;
  readonly ptoPay: number;
  /** Their PTO this period, when they have a PTO policy. */
  readonly pto: PtoStep | null;
  readonly tipsCash: number;
  readonly tipsCard: number;
  readonly bonus: number;
  readonly commission: number;
  /** Paid back, not pay: not in gross. */
  readonly reimbursement: number;
  readonly deduction: number;
  readonly deductionNote: string;
  /** Gross pay before taxes and deductions, in cents (wages, tips, bonus, commission); null while there is no rate. */
  readonly gross: number | null;
  /** Gross plus reimbursements, minus deductions: before any taxes the owner's payroll service takes. */
  readonly net: number | null;
  /** What is missing to work it out, in plain words; null when nothing is. */
  readonly missing: string | null;
}

export interface PaySheet {
  readonly period: PayPeriod;
  readonly rows: readonly SheetRow[];
  /** The sum of the gross pay that could be worked out, in cents. */
  readonly total: number;
  /** Every row could be worked out. */
  readonly complete: boolean;
  /** Hours in the period for names that aren't on the pay list (from the Schedule). */
  readonly unlisted: readonly { readonly name: string; readonly minutes: number }[];
  readonly overtime: OvertimeRule;
  /** Uses more than hours, weekly overtime and a rate (daily rules, roles, extras or PTO): the sheet shows more. */
  readonly extended: boolean;
}

const weekOf = (day: string, weekStart: string): number => Math.floor((dayNumber(day) - dayNumber(weekStart)) / 7);

type HourKind = 'regular' | 'overtime' | 'double';
interface Piece {
  readonly week: number;
  readonly inPeriod: boolean;
  readonly minutes: number;
  readonly rate: number | null;
  readonly role: string;
  readonly mult: number;
  readonly kind: HourKind;
  /** Weekly overtime: which hours are the overtime ones is a convention, so its premium is on the week's average rate. */
  readonly weekly: boolean;
}
interface Band { readonly from: number; readonly mult: number; readonly kind: HourKind }

/** A day's minutes by band: regular, then daily overtime, then double time (or the 7th-day bands). */
function bandsFor(ot: OvertimeRule, seventh: boolean): Band[] {
  if (seventh) return [{ from: 0, mult: 1.5, kind: 'overtime' }, { from: 480, mult: 2, kind: 'double' }];
  const bands: Band[] = [{ from: 0, mult: 1, kind: 'regular' }];
  if (ot.daily) bands.push({ from: Math.max(0, Math.round(ot.daily.after * 60)), mult: ot.daily.times, kind: 'overtime' });
  if (ot.doubleDaily) bands.push({ from: Math.max(0, Math.round(ot.doubleDaily.after * 60)), mult: ot.doubleDaily.times, kind: 'double' });
  return bands.sort((a, b) => a.from - b.from);
}

/**
 * Works out the period's pay. `worked` covers `hoursRange(rule, period)`: hours on days outside the period count toward
 * that week's overtime, and are paid in the period they fall in. In a week, hours are counted in the order they were
 * worked. Each minute is paid once, at one multiplier: a day's hours past the daily limits are daily overtime or double
 * time and do not count toward the weekly limit; the weekly limit is for regular hours only. A 7th day in a row in one
 * workweek (when the rule has it) pays its first 8 hours at 1.5 times and the rest at 2 times.
 *
 * With more than one rate in a week, straight time is paid at each hour's own rate; the overtime premium is on the rate of
 * the work done for daily overtime, and on the week's average rate for weekly overtime (whose hours aren't any one job's).
 *
 * `extras` (by person) adds tips, bonus, commission, reimbursements, deductions and PTO taken; `ptoStart` (by person) is
 * each PTO balance at the start of the period, in minutes. Neither changes a sheet without them.
 */
export function paySheet(input: {
  readonly rule: PeriodRule;
  readonly period: PayPeriod;
  readonly people: readonly Person[];
  readonly overtime: OvertimeRule;
  readonly worked: readonly WorkedTime[];
  readonly extras?: Readonly<Record<string, Omit<PeriodExtras, 'from' | 'to' | 'personId'>>>;
  readonly ptoStart?: Readonly<Record<string, number>>;
}): PaySheet {
  const { rule, period, people, overtime } = input;
  const thresholdMin = Math.max(0, Math.round(overtime.after * 60));
  const weeklyOn = overtime.weekly !== false;
  const inPeriod = (day: string) => day >= period.from && day <= period.to;
  const sorted = [...input.worked].filter((w) => w.minutes > 0).sort((a, b) => (a.date === b.date ? a.startMinute - b.startMinute : a.date < b.date ? -1 : 1));
  const weeks = new Map<string, { regular: number; days: Map<string, number> }>();
  const pieces = new Map<string, Piece[]>();
  const unlisted = new Map<string, number>();
  for (const w of sorted) {
    const person = w.personId ? people.find((p) => p.id === w.personId) : undefined;
    if (!person) {
      if (inPeriod(w.date)) unlisted.set(w.name, (unlisted.get(w.name) ?? 0) + w.minutes);
      continue;
    }
    const gets = overtime.on && person.overtime && person.pay.kind === 'hourly';
    const week = weekOf(w.date, rule.anchor);
    const key = `${person.id}|${week}`;
    const st = weeks.get(key) ?? { regular: 0, days: new Map<string, number>() };
    weeks.set(key, st);
    const dayBefore = st.days.get(w.date) ?? 0;
    st.days.set(w.date, dayBefore + w.minutes);
    const weekStart = addDays(rule.anchor, 7 * week);
    const seventh = gets && !!overtime.seventhDay && dayNumber(w.date) - dayNumber(weekStart) === 6
      && [0, 1, 2, 3, 4, 5].every((i) => (st.days.get(addDays(weekStart, i)) ?? 0) > 0);
    const bands = gets ? bandsFor(overtime, seventh) : [{ from: 0, mult: 1, kind: 'regular' as const }];
    const rate = rateFor(person, w.role);
    const role = w.role ?? '';
    const paid = inPeriod(w.date);
    const list = pieces.get(person.id) ?? [];
    pieces.set(person.id, list);
    const push = (minutes: number, mult: number, kind: HourKind, weekly: boolean) => { if (minutes > 0) list.push({ week, inPeriod: paid, minutes, rate, role, mult, kind, weekly }); };
    const start = dayBefore;
    const end = dayBefore + w.minutes;
    bands.forEach((band, i) => {
      const to = bands[i + 1]?.from ?? Infinity;
      const seg = Math.max(0, Math.min(end, to) - Math.max(start, band.from));
      if (!seg) return;
      if (band.kind === 'regular' && gets && weeklyOn) {
        const reg = Math.max(0, Math.min(seg, thresholdMin - st.regular));
        st.regular += reg;
        push(reg, 1, 'regular', false);
        push(seg - reg, overtime.times, 'overtime', true);
      } else {
        if (band.kind === 'regular') st.regular += seg;
        push(seg, band.mult, band.kind, false);
      }
    });
  }
  const rows = people.map((p): SheetRow => {
    const e = input.extras?.[p.id] ?? NO_EXTRAS;
    const mine = pieces.get(p.id) ?? [];
    const now = mine.filter((x) => x.inPeriod);
    const sum = (kind: HourKind) => now.filter((x) => x.kind === kind).reduce((s, x) => s + x.minutes, 0);
    const regularMinutes = sum('regular');
    const overtimeMinutes = sum('overtime');
    const doubleMinutes = sum('double');
    const byRole: RoleHours[] = [];
    for (const x of now) {
      const r = byRole.find((b) => b.role === x.role);
      if (r) (r as { minutes: number }).minutes += x.minutes; else byRole.push({ role: x.role, minutes: x.minutes, rate: x.rate });
    }
    const pto = p.pto ? ptoStep(p.pto, input.ptoStart?.[p.id] ?? 0, regularMinutes + overtimeMinutes + doubleMinutes, e.ptoMinutes) : null;
    const ptoMinutes = pto?.taken ?? 0;
    const extras = { tipsCash: e.tipsCash, tipsCard: e.tipsCard, bonus: e.bonus, commission: e.commission, reimbursement: e.reimbursement, deduction: e.deduction, deductionNote: e.deductionNote };
    const finish = (wages: number | null, ptoPay: number, base: Pick<SheetRow, 'rate' | 'overtimeRate' | 'doubleRate' | 'salary' | 'missing'>): SheetRow => {
      const gross = wages === null ? null : wages + e.tipsCash + e.tipsCard + e.bonus + e.commission;
      return {
        personId: p.id, name: p.name, pay: p.pay, regularMinutes, overtimeMinutes, doubleMinutes, byRole, ...base,
        wages, ptoMinutes, ptoPay, pto, ...extras, gross, net: gross === null ? null : gross + e.reimbursement - e.deduction,
      };
    };
    if (p.pay.kind === 'salary') {
      const salary = p.pay.cents === null ? null : salaryForPeriod(p.pay.cents, p.pay.per, period.kind);
      return finish(salary, 0, { rate: null, overtimeRate: null, doubleRate: null, salary, missing: salary === null ? 'Add their salary' : null });
    }
    const rate = p.pay.cents;
    const noRate = now.some((x) => x.rate === null) || (rate === null && (!now.length || ptoMinutes > 0));
    if (noRate) return finish(null, 0, { rate, overtimeRate: null, doubleRate: null, salary: null, missing: 'Add their hourly rate' });
    const gets = overtime.on && p.overtime;
    const byMult = new Map<number, number>();
    let premium = 0;
    for (const week of new Set(mine.map((x) => x.week))) {
      const all = mine.filter((x) => x.week === week);
      const paidNow = all.filter((x) => x.inPeriod);
      if (new Set(all.map((x) => x.rate)).size <= 1) {
        for (const x of paidNow) byMult.set(x.mult, (byMult.get(x.mult) ?? 0) + x.minutes * x.rate!);
        continue;
      }
      const totalMinutes = all.reduce((s, x) => s + x.minutes, 0);
      const average = all.reduce((s, x) => s + x.minutes * x.rate!, 0) / totalMinutes;
      for (const x of paidNow) {
        byMult.set(1, (byMult.get(1) ?? 0) + x.minutes * x.rate!);
        premium += x.minutes * (x.weekly ? average : x.rate!) * (x.mult - 1);
      }
    }
    const hourPay = Math.round(([...byMult].reduce((s, [mult, mc]) => s + mc * mult, 0) + premium) / 60);
    const ptoPay = rate === null ? 0 : Math.round((ptoMinutes * rate) / 60);
    const doubles = overtime.doubleDaily || overtime.seventhDay;
    return finish(hourPay + ptoPay, ptoPay, {
      rate,
      overtimeRate: gets && rate !== null ? Math.round(rate * overtime.times) : null,
      doubleRate: gets && doubles && rate !== null ? Math.round(rate * (overtime.doubleDaily?.times ?? 2)) : null,
      salary: null,
      missing: null,
    });
  });
  const extended = beyondWeekly(overtime) || people.some((p) => !!p.rates?.length || !!p.pto) || people.some((p) => hasExtras(input.extras?.[p.id]));
  return {
    period,
    rows,
    total: rows.reduce((s, r) => s + (r.gross ?? 0), 0),
    complete: rows.every((r) => r.gross !== null),
    unlisted: [...unlisted].map(([name, minutes]) => ({ name, minutes })),
    overtime,
    extended,
  };
}

// ── Showing it ────────────────────────────────────────────────────────────────────────────────────────────────────────

export const hours = (minutes: number): string => (minutes / 60).toFixed(2);
export const showMoney = (cents: number): string => money(cents);
export function rateWords(row: Pick<SheetRow, 'pay' | 'rate' | 'salary'>): string {
  if (row.pay.kind === 'salary') return row.pay.cents === null ? 'No salary yet' : `${money(row.pay.cents)} ${SALARY_WORDS[row.pay.per]}`;
  return row.rate === null ? 'No rate yet' : `${money(row.rate)} an hour`;
}
/** The overtime rule in a line: "Overtime past 8 hours a day and 40 a week at 1.5 times; double time past 12 a day". */
export function overtimeWords(ot: OvertimeRule): string {
  if (!ot.on) return 'No overtime';
  const parts: string[] = [];
  const when: string[] = [];
  if (ot.daily) when.push(`${ot.daily.after} hours a day`);
  if (ot.weekly !== false) when.push(`${ot.after} hours a week`);
  if (when.length) parts.push(`overtime past ${when.join(' or ')}`);
  if (ot.doubleDaily) parts.push(`double time past ${ot.doubleDaily.after} hours a day`);
  if (ot.seventhDay) parts.push('a 7th day in a row: first 8 hours at 1.5 times, then 2 times');
  const s = parts.join('; ');
  return s ? s[0]!.toUpperCase() + s.slice(1) : 'No overtime';
}
export const timesWords = (times: number): string => `${Number.isInteger(times) ? times : times.toFixed(2).replace(/0$/, '')} times`;

// ── For the payroll service: a CSV ────────────────────────────────────────────────────────────────────────────────────

export const CSV_COLUMNS = [
  'Name',
  'Pay type',
  'Regular hours',
  'Overtime hours',
  'Hourly rate',
  'Overtime rate',
  'Salary this period',
  'Gross pay (before taxes and deductions)',
  'Period start',
  'Period end',
] as const;

/**
 * Appended after CSV_COLUMNS, in this order, when the sheet uses more than hours and weekly overtime (daily rules, roles,
 * extras or PTO). A sheet without them keeps exactly the columns above.
 */
export const CSV_MORE_COLUMNS = [
  'Double time hours',
  'Double time rate',
  'Wages',
  'Tips (cash)',
  'Tips (card)',
  'Bonus',
  'Commission',
  'Reimbursements (not taxable)',
  'Deductions',
  'Deduction note',
  'PTO hours',
  'Net before taxes',
] as const;

/** One CSV cell: quoted when it must be, and never read as a formula by a spreadsheet. */
export function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
const plainMoney = (cents: number | null): string => (cents === null ? '' : (cents / 100).toFixed(2));

/** The sheet as a CSV a payroll service imports: one row a person, amounts as plain numbers, no total row. */
export function paySheetCsv(sheet: PaySheet): string {
  const lines = [[...CSV_COLUMNS, ...(sheet.extended ? CSV_MORE_COLUMNS : [])].map(csvCell).join(',')];
  for (const r of sheet.rows) {
    const more = sheet.extended
      ? [hours(r.doubleMinutes), plainMoney(r.doubleRate), plainMoney(r.wages), plainMoney(r.tipsCash), plainMoney(r.tipsCard), plainMoney(r.bonus), plainMoney(r.commission),
        plainMoney(r.reimbursement), plainMoney(r.deduction), r.deductionNote, hours(r.ptoMinutes), plainMoney(r.net)]
      : [];
    lines.push([
      r.name,
      r.pay.kind === 'salary' ? 'Salary' : 'Hourly',
      hours(r.regularMinutes),
      hours(r.overtimeMinutes),
      plainMoney(r.rate),
      plainMoney(r.overtimeRate),
      plainMoney(r.salary),
      plainMoney(r.gross),
      sheet.period.from,
      sheet.period.to,
      ...more,
    ].map(csvCell).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

/** "Payroll 2026-11-09 to 2026-11-15" (the PDF and CSV take their own ending). */
export const sheetFileStem = (p: PayPeriod): string => `Payroll ${p.from} to ${p.to}`;
export const stubsFileStem = (p: PayPeriod): string => `Pay stubs ${p.from} to ${p.to}`;

// ── Ask Morf: a number explained, or a what-if worked out here and kept only when the owner says so ────────────────

export type Ask =
  | { readonly kind: 'explain'; readonly personId: string }
  | { readonly kind: 'explain-total' }
  | { readonly kind: 'what-if'; readonly personId: string; readonly by: number | null; readonly to: number | null }
  | { readonly kind: 'unknown'; readonly say: string };

const norm = (s: string) => s.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The person the words name: their whole name, else their first name when it is only theirs. */
export function personNamed(words: string, people: readonly Person[]): Person | null {
  const said = norm(words);
  const has = (name: string) => name.length > 1 && new RegExp(`(^|[^a-z0-9])${escapeRe(name)}('s)?([^a-z0-9]|$)`).test(said);
  const whole = people.filter((p) => has(norm(p.name)));
  if (whole.length === 1) return whole[0]!;
  if (whole.length > 1) return whole.sort((a, b) => b.name.length - a.name.length)[0]!;
  const first = people.filter((p) => has(norm(p.name).split(' ')[0]!));
  return first.length === 1 ? first[0]! : null;
}

/** Reads what the owner asked: "explain Maria's pay", "what if I give Maria a $2 raise", "what if Sam made $25 an hour". */
export function readAsk(words: string, people: readonly Person[]): Ask {
  const said = norm(words);
  if (!said) return { kind: 'unknown', say: 'Ask about a number on the sheet, or try a what-if.' };
  const amount = /\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?/.exec(said) ?? /(?:^|\s)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s*(?:dollars?|bucks?|an hour|\/hr|per hour|more)\b/.exec(said);
  const person = personNamed(said, people);
  if (amount) {
    if (!person) return { kind: 'unknown', say: 'Say who it is for, by the name on the sheet.' };
    const cents = Number(amount[1]!.replace(/,/g, '')) * 100 + (amount[2] ? Number(amount[2].padEnd(2, '0')) : 0);
    const raise = /\b(raise|more|extra|bump|increase|on top)\b/.test(said) && !/\braise (?:\w+ )?to\b/.test(said);
    return raise ? { kind: 'what-if', personId: person.id, by: cents, to: null } : { kind: 'what-if', personId: person.id, by: null, to: cents };
  }
  if (/\b(total|everyone|altogether|all of it)\b/.test(said) && !person) return { kind: 'explain-total' };
  if (person) return { kind: 'explain', personId: person.id };
  if (/\b(why|how|explain|where|what)\b/.test(said)) return { kind: 'explain-total' };
  return { kind: 'unknown', say: 'Ask about someone on the sheet ("explain Maria’s pay"), or try a what-if ("what if I give Maria a $2 raise").' };
}

/** One row's number, in words. */
export function explainRow(row: SheetRow, sheet: PaySheet): string {
  if (row.gross === null) return `${row.name} has no ${row.pay.kind === 'salary' ? 'salary' : 'hourly rate'} yet, so SkimpCode can't work out their pay. Add it under People.`;
  if (row.pay.kind === 'salary' && row.pay.cents !== null) {
    const share = row.pay.per === 'period'
      ? `${money(row.gross)} each pay period`
      : `${money(row.pay.cents)} ${SALARY_WORDS[row.pay.per]}, which is ${money(row.gross)} for each of ${PERIODS_PER_YEAR[sheet.period.kind]} pay periods a year`;
    return `${row.name} is on a salary of ${share}. Hours don't change it. ${GROSS_LABEL}: ${money(row.gross)}.`;
  }
  const rate = row.rate ?? 0;
  if (!row.regularMinutes && !row.overtimeMinutes) return `${row.name} has no hours in ${sheet.period.label}, so their pay is ${money(0)}.`;
  const parts = [`${hours(row.regularMinutes)} regular hours × ${money(rate)} = ${money(Math.round((row.regularMinutes * rate) / 60))}`];
  if (row.overtimeMinutes) {
    parts.push(`${hours(row.overtimeMinutes)} overtime hours × ${money(Math.round(rate * sheet.overtime.times))} (${timesWords(sheet.overtime.times)} the rate, ${beyondWeekly(sheet.overtime) ? overtimeWords(sheet.overtime) : `past ${sheet.overtime.after} hours a week`}) = ${money(Math.round((row.overtimeMinutes * rate * sheet.overtime.times) / 60))}`);
  }
  if (row.doubleMinutes) parts.push(`${hours(row.doubleMinutes)} double time hours × ${money(row.doubleRate ?? rate * 2)}`);
  if (row.ptoMinutes) parts.push(`${hours(row.ptoMinutes)} paid time off hours = ${money(row.ptoPay)}`);
  const extra = row.tipsCash + row.tipsCard + row.bonus + row.commission;
  if (extra) parts.push(`${money(extra)} in tips, bonus and commission`);
  return `${row.name}: ${parts.join(', and ')}. ${GROSS_LABEL}: ${money(row.gross)}.`;
}

export function explainTotal(sheet: PaySheet): string {
  if (!sheet.rows.length) return 'There is no one on the pay list yet. Add people under People.';
  const known = sheet.rows.filter((r) => r.gross !== null);
  const missing = sheet.rows.length - known.length;
  return `The total is the gross pay of ${known.length} ${known.length === 1 ? 'person' : 'people'} for ${sheet.period.label}: ${known.map((r) => `${r.name} ${money(r.gross!)}`).join(', ') || 'none yet'}. ${money(sheet.total)} in all, before taxes and deductions.${missing ? ` ${missing} more ${missing === 1 ? 'person has' : 'people have'} no rate yet and ${missing === 1 ? 'isn’t' : 'aren’t'} counted.` : ''}`;
}

export interface WhatIf {
  readonly person: Person;
  /** Their pay with the change. */
  readonly pay: Pay;
  readonly before: number | null;
  readonly after: number | null;
  /** After minus before, this period. */
  readonly perPeriod: number | null;
  /** The same change over a year of periods like this one. */
  readonly perYear: number | null;
  readonly say: string;
}

/** Works out a what-if on a copy: nothing is saved here. */
export function whatIf(ask: Extract<Ask, { kind: 'what-if' }>, input: Parameters<typeof paySheet>[0]): WhatIf | { readonly say: string } {
  const person = input.people.find((p) => p.id === ask.personId);
  if (!person) return { say: 'That person isn’t on the pay list.' };
  const now = person.pay.cents;
  if (ask.by !== null && now === null) return { say: `${person.name} has no ${person.pay.kind === 'salary' ? 'salary' : 'rate'} yet to raise. Try “what if ${person.name} made $20 an hour”.` };
  const cents = ask.to ?? (now ?? 0) + (ask.by ?? 0);
  const pay: Pay = person.pay.kind === 'salary' ? { ...person.pay, cents } : { kind: 'hourly', cents };
  const before = paySheet(input).rows.find((r) => r.personId === person.id)?.gross ?? null;
  const after = paySheet({ ...input, people: input.people.map((p) => (p.id === person.id ? { ...p, pay } : p)) }).rows.find((r) => r.personId === person.id)?.gross ?? null;
  const perPeriod = before !== null && after !== null ? after - before : null;
  const perYear = perPeriod === null ? null : perPeriod * PERIODS_PER_YEAR[input.period.kind];
  const rate = pay.kind === 'salary' ? `${money(cents)} ${SALARY_WORDS[pay.per]}` : `${money(cents)} an hour`;
  const say = after === null
    ? `At ${rate}, SkimpCode still can't work out ${person.name}'s pay.`
    : perPeriod === null
      ? `At ${rate}, ${person.name}'s gross pay for ${input.period.label} would be ${money(after)}.`
      : `At ${rate}, ${person.name}'s gross pay for ${input.period.label} would be ${money(after)}, ${perPeriod >= 0 ? `${money(perPeriod)} more` : `${money(-perPeriod)} less`} than now. With hours like these, that is about ${money(Math.abs(perYear!))} ${perYear! >= 0 ? 'more' : 'less'} a year.`;
  return { person, pay, before, after, perPeriod, perYear, say };
}
