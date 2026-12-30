/**
 * The Payroll & money maker's own records, one book per business (`account:<id>` or `demo:<sample>`): who is on the pay
 * list and at what rate, the overtime rule, the pay period, the typed timesheet, and the periods the owner marked paid.
 * Kept on this Mac (localStorage, as the invoice ledger is), so a sample business never shares the owner's book.
 *
 * "Mark paid" is a record only: it notes the day the owner paid a period through their payroll service or bank. Nothing
 * here pays anyone or moves money.
 *
 * The first time the book opens, the pay list is filled from the business's records: the people its payroll records
 * name (with their latest hourly rate), its staff, or the people its bookings are kept for, with the pay rate the owner
 * told Morf where a person has none of their own. A sample business is filled only from its own records.
 */
import { readFacts, type BusinessFacts, type FactValues } from '../../data/business-facts';
import type { LocalStore } from '../../data/local-store';
import { createStore } from '../../widget-runtime/registry';
import {
  DEFAULT_OVERTIME, isClock, isDay, localDay, NO_EXTRAS, PERIOD_KINDS, ptoStartBalance, SALARY_PERS, weekdayOnOrBefore, type DailyRule, type OvertimeRule, type Origin,
  type PaidPersonRow, type Pay, type PayPeriod, type PaySheet, type PeriodExtras, type PeriodRule, type Person, type PtoPolicy, type RoleRate, type TimeEntry,
} from './pay-model';
import type { HoursFrom } from './hours-source';

/** A period the owner said they paid, and when. A record only. */
export interface PaidMark {
  readonly from: string;
  readonly to: string;
  /** The day they paid it, as they said. */
  readonly on: string;
  /** The sheet's total then, in cents, and how many people were on it. */
  readonly total: number;
  readonly people: number;
}

export interface PayrollBook {
  readonly version: 1;
  /** The pay list was filled from the records once; it is never filled over the owner's own list again. */
  readonly seeded: boolean;
  readonly period: PeriodRule;
  readonly overtime: OvertimeRule;
  readonly hoursFrom: HoursFrom;
  readonly people: readonly Person[];
  readonly entries: readonly TimeEntry[];
  readonly paid: readonly PaidMark[];
  /** Periods the owner approved: their hours and extras are locked until they reopen it. */
  readonly approved: readonly ApprovedMark[];
  /** Per person extras (tips, bonus, commission, reimbursements, deductions, PTO taken), per period. */
  readonly extras: readonly PeriodExtras[];
  /** What each person was paid in each period marked paid: hours, PTO and gross, so PTO and the year add up again. */
  readonly paidPeople: readonly PaidPersonRow[];
}

/** A period the owner approved, and when. */
export interface ApprovedMark { readonly from: string; readonly to: string; readonly on: string }

export type PeriodStatus = 'draft' | 'approved' | 'paid';
const samePeriod = (a: { from: string; to: string }, b: { from: string; to: string }) => a.from === b.from && a.to === b.to;

/** draft → approved → paid. Marking paid also counts as approved. */
export function periodStatus(book: PayrollBook, p: { from: string; to: string }): PeriodStatus {
  if (book.paid.some((m) => samePeriod(m, p))) return 'paid';
  return book.approved.some((m) => samePeriod(m, p)) ? 'approved' : 'draft';
}
/** A day inside an approved or paid period: its hours can't change until the period is reopened. */
export const dayLocked = (book: PayrollBook, day: string): boolean =>
  [...book.paid, ...book.approved].some((m) => day >= m.from && day <= m.to);
const periodLocked = (book: PayrollBook, p: { from: string; to: string }) => periodStatus(book, p) !== 'draft';

/**
 * The change, unless it touches hours on a locked day or extras of a locked period: then the book as it was.
 * (Approving, reopening and marking paid change only the marks, so they always go through.)
 */
export function respectLocks(before: PayrollBook, next: PayrollBook): PayrollBook {
  if (next === before) return next;
  const json = (v: unknown) => JSON.stringify(v);
  const locked = (e: TimeEntry) => dayLocked(before, e.date);
  const was = new Map(before.entries.map((e) => [e.id, json(e)]));
  const now = new Map(next.entries.map((e) => [e.id, json(e)]));
  for (const e of before.entries) if (locked(e) && now.get(e.id) !== was.get(e.id)) return before;
  for (const e of next.entries) if (locked(e) && now.get(e.id) !== was.get(e.id)) return before;
  const key = (x: PeriodExtras) => `${x.from}|${x.to}|${x.personId}`;
  const ex0 = new Map(before.extras.map((x) => [key(x), json(x)]));
  const ex1 = new Map(next.extras.map((x) => [key(x), json(x)]));
  for (const x of [...before.extras, ...next.extras]) if (periodLocked(before, x) && ex0.get(key(x)) !== ex1.get(key(x))) return before;
  return next;
}

/** The period's extras, by person. */
export function extrasFor(book: PayrollBook, p: { from: string; to: string }): Record<string, Omit<PeriodExtras, 'from' | 'to' | 'personId'>> {
  const out: Record<string, Omit<PeriodExtras, 'from' | 'to' | 'personId'>> = {};
  for (const x of book.extras) if (samePeriod(x, p)) { const { from: _f, to: _t, personId, ...rest } = x; out[personId] = rest; }
  return out;
}
/** Sets one person's extras for a period (all zero removes the line). */
export function setExtras(book: PayrollBook, p: { from: string; to: string }, personId: string, patch: Partial<Omit<PeriodExtras, 'from' | 'to' | 'personId'>>): PayrollBook {
  const old = extrasFor(book, p)[personId] ?? NO_EXTRAS;
  const line: PeriodExtras = { ...NO_EXTRAS, ...old, ...patch, from: p.from, to: p.to, personId };
  const rest = book.extras.filter((x) => !(samePeriod(x, p) && x.personId === personId));
  const empty = Object.entries(NO_EXTRAS).every(([k, v]) => line[k as keyof typeof NO_EXTRAS] === v);
  return { ...book, extras: empty ? rest : [...rest, line] };
}

/** Each PTO balance at the start of the period, by person, from the periods marked paid before it. */
export function ptoStartOf(book: PayrollBook, p: { from: string }): Record<string, number> {
  const out: Record<string, number> = {};
  for (const person of book.people) if (person.pto) out[person.id] = ptoStartBalance(person.pto, book.paidPeople.filter((r) => r.personId === person.id), p.from);
  return out;
}

/** Gross pay for the year the period is paid in, up to and including this period's sheet. */
export function yearToDate(book: PayrollBook, p: PayPeriod, sheet: PaySheet): Record<string, number> {
  const mark = book.paid.find((m) => samePeriod(m, p));
  const year = (mark?.on ?? p.to).slice(0, 4);
  const out: Record<string, number> = {};
  for (const r of sheet.rows) {
    const before = book.paidPeople
      .filter((x) => x.personId === r.personId && !samePeriod(x, p) && (book.paid.find((m) => samePeriod(m, x))?.on ?? x.to).slice(0, 4) === year)
      .reduce((s, x) => s + x.gross, 0);
    out[r.personId] = before + (r.gross ?? 0);
  }
  return out;
}

/** Approve the period: its hours and extras lock. */
export const approve = (book: PayrollBook, p: { from: string; to: string }, on: string): PayrollBook =>
  periodStatus(book, p) !== 'draft' ? book : { ...book, approved: [...book.approved, { from: p.from, to: p.to, on }] };
/** Reopen an approved (not paid) period for changes. */
export const reopen = (book: PayrollBook, p: { from: string; to: string }): PayrollBook =>
  periodStatus(book, p) !== 'approved' ? book : { ...book, approved: book.approved.filter((m) => !samePeriod(m, p)) };
/** Mark paid: a record only, with what each person was paid then. Nothing pays anyone. */
export function markPaid(book: PayrollBook, sheet: PaySheet, on: string): PayrollBook {
  const p = sheet.period;
  const rows: PaidPersonRow[] = sheet.rows.map((r) => ({ from: p.from, to: p.to, personId: r.personId, workedMinutes: r.regularMinutes + r.overtimeMinutes + r.doubleMinutes, ptoMinutes: r.ptoMinutes, gross: r.gross ?? 0 }));
  return {
    ...book,
    paid: [...book.paid.filter((m) => !samePeriod(m, p)), { from: p.from, to: p.to, on, total: sheet.total, people: sheet.rows.length }],
    paidPeople: [...book.paidPeople.filter((x) => !samePeriod(x, p)), ...rows],
  };
}
/** Not paid after all: back to approved if it was approved, else draft. */
export const unmarkPaid = (book: PayrollBook, p: { from: string; to: string }): PayrollBook =>
  ({ ...book, paid: book.paid.filter((m) => !samePeriod(m, p)), paidPeople: book.paidPeople.filter((x) => !samePeriod(x, p)) });

export const PAYROLL_KEY = 'morf.workspace.payroll.v1';
export const payrollKey = (scope: string): string => `${PAYROLL_KEY}:${scope}`;

/** What the book reads from outside: tests put their own here. */
export const payrollDeps: {
  storage: () => Storage | null;
  now: () => Date;
  /** The owner's staff, by name, from Morf's staff list (src/staff); [] when it can't be read. */
  staffNames: () => Promise<readonly string[]>;
} = {
  storage: () => { try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; } },
  now: () => new Date(),
  staffNames: async () => {
    const { bridgeClient } = await import('../../staff/staff-sync');
    const client = bridgeClient();
    if (!client) return [];
    const r = await client.members().catch(() => null);
    return r?.ok ? r.value.map((m) => m.name) : [];
  },
};

export const today = (): string => localDay(payrollDeps.now());

/** A new book: weekly, weeks starting Monday, overtime past 40 hours at 1.5 times, hours from the timesheet. */
export const emptyBook = (day: string): PayrollBook => ({
  version: 1,
  seeded: false,
  period: { kind: 'weekly', anchor: weekdayOnOrBefore(day, 1) },
  overtime: DEFAULT_OVERTIME,
  hoursFrom: 'timesheet',
  people: [],
  entries: [],
  paid: [],
  approved: [],
  extras: [],
  paidPeople: [],
});

let counter = 0;
export function newPayrollId(prefix: 'p' | 't', now: Date = payrollDeps.now()): string {
  counter = (counter + 1) % 1_000_000;
  return `${prefix}${now.getTime().toString(36)}${counter.toString(36)}`;
}

// ── Reading a kept book, whatever is in storage ──────────────────────────────────────────────────────────────────────

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const ID = /^[a-z0-9]{1,40}$/;
const ORIGINS: readonly Origin[] = ['typed', 'payroll-records', 'staff', 'records', 'told'];
const cents = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 100_000_000_00 ? v : null);
export const cleanName = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 60) : '');

type Per = Extract<Pay, { kind: 'salary' }>['per'];
function parsePay(v: unknown): Pay {
  if (isRecord(v) && v.kind === 'salary') return { kind: 'salary', cents: cents(v.cents), per: (SALARY_PERS as readonly unknown[]).includes(v.per) ? (v.per as Per) : 'year' };
  return { kind: 'hourly', cents: isRecord(v) ? cents(v.cents) : null };
}

const hoursNum = (v: unknown, max: number): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? v : null);
function parseDaily(v: unknown, maxTimes: number): DailyRule | null {
  if (!isRecord(v)) return null;
  const after = hoursNum(v.after, 24);
  const times = typeof v.times === 'number' && v.times >= 1 && v.times <= maxTimes ? v.times : null;
  return after === null || times === null ? null : { after, times };
}
function parseRates(v: unknown): RoleRate[] {
  const out: RoleRate[] = [];
  for (const r of Array.isArray(v) ? v : []) {
    if (!isRecord(r)) continue;
    const role = cleanName(r.role).slice(0, 40);
    const c = cents(r.cents);
    if (role && c !== null && !out.some((x) => x.role.toLowerCase() === role.toLowerCase())) out.push({ role, cents: c });
  }
  return out.slice(0, 20);
}
function parsePto(v: unknown): PtoPolicy | null {
  if (!isRecord(v) || !isRecord(v.accrue)) return null;
  const a = v.accrue;
  const accrue: PtoPolicy['accrue'] | null = a.kind === 'per-period'
    ? (hoursNum(a.hours, 200) === null ? null : { kind: 'per-period', hours: a.hours as number })
    : a.kind === 'per-hours' && hoursNum(a.earn, 100) !== null && typeof a.every === 'number' && a.every > 0 && a.every <= 1000
      ? { kind: 'per-hours', earn: a.earn as number, every: a.every } : null;
  if (!accrue) return null;
  const carryover = v.carryover === 'none' ? 'none' : hoursNum(v.carryover, 10_000) ?? 'all';
  return { accrue, cap: hoursNum(v.cap, 10_000), carryover, ...(v.allowNegative === true ? { allowNegative: true } : {}) };
}

export function parseBook(raw: unknown, day: string): PayrollBook {
  const base = emptyBook(day);
  if (!isRecord(raw) || raw.version !== 1) return base;
  const period = isRecord(raw.period) && (PERIOD_KINDS as readonly unknown[]).includes(raw.period.kind) && isDay(raw.period.anchor)
    ? { kind: raw.period.kind as PeriodRule['kind'], anchor: raw.period.anchor }
    : base.period;
  const ot = isRecord(raw.overtime) ? raw.overtime : {};
  const overtime: OvertimeRule = {
    on: typeof ot.on === 'boolean' ? ot.on : DEFAULT_OVERTIME.on,
    after: typeof ot.after === 'number' && ot.after >= 0 && ot.after <= 168 ? ot.after : DEFAULT_OVERTIME.after,
    times: typeof ot.times === 'number' && ot.times >= 1 && ot.times <= 5 ? ot.times : DEFAULT_OVERTIME.times,
  };
  // Newer rules: kept only when there, so an older book reads exactly as it did.
  const daily = parseDaily(ot.daily, 5);
  const doubleDaily = parseDaily(ot.doubleDaily, 5);
  const fullOvertime: OvertimeRule = {
    ...overtime,
    ...(ot.weekly === false ? { weekly: false } : {}),
    ...(daily ? { daily } : {}),
    ...(doubleDaily ? { doubleDaily } : {}),
    ...(ot.seventhDay === true ? { seventhDay: true } : {}),
  };
  const people: Person[] = [];
  for (const p of Array.isArray(raw.people) ? raw.people : []) {
    if (!isRecord(p) || typeof p.id !== 'string' || !ID.test(p.id) || people.some((x) => x.id === p.id)) continue;
    const name = cleanName(p.name);
    if (!name) continue;
    const pay = parsePay(p.pay);
    const rates = parseRates(p.rates);
    const pto = parsePto(p.pto);
    people.push({
      id: p.id, name, pay,
      overtime: typeof p.overtime === 'boolean' ? p.overtime : pay.kind === 'hourly',
      from: (ORIGINS as readonly unknown[]).includes(p.from) ? (p.from as Origin) : 'typed',
      rateFrom: (ORIGINS as readonly unknown[]).includes(p.rateFrom) ? (p.rateFrom as Origin) : null,
      ...(rates.length ? { rates } : {}),
      ...(pto ? { pto } : {}),
    });
  }
  const entries: TimeEntry[] = [];
  for (const e of Array.isArray(raw.entries) ? raw.entries : []) {
    if (!isRecord(e) || typeof e.id !== 'string' || !ID.test(e.id) || typeof e.personId !== 'string' || !isDay(e.date) || !isClock(e.start) || !isClock(e.end)) continue;
    const breakMinutes = typeof e.breakMinutes === 'number' && e.breakMinutes >= 0 && e.breakMinutes <= 1440 ? Math.round(e.breakMinutes) : 0;
    const role = typeof e.role === 'string' ? cleanName(e.role).slice(0, 40) : '';
    entries.push({ id: e.id, personId: e.personId, date: e.date, start: e.start, end: e.end, breakMinutes, ...(role ? { role } : {}) });
  }
  const paid: PaidMark[] = [];
  for (const m of Array.isArray(raw.paid) ? raw.paid : []) {
    if (!isRecord(m) || !isDay(m.from) || !isDay(m.to) || !isDay(m.on) || cents(m.total) === null) continue;
    paid.push({ from: m.from, to: m.to, on: m.on, total: m.total as number, people: typeof m.people === 'number' && m.people >= 0 ? Math.round(m.people) : 0 });
  }
  const approved: ApprovedMark[] = [];
  for (const m of Array.isArray(raw.approved) ? raw.approved : []) {
    if (isRecord(m) && isDay(m.from) && isDay(m.to) && isDay(m.on)) approved.push({ from: m.from, to: m.to, on: m.on });
  }
  const amount = (v: unknown) => cents(v) ?? 0;
  const extras: PeriodExtras[] = [];
  for (const x of Array.isArray(raw.extras) ? raw.extras : []) {
    if (!isRecord(x) || !isDay(x.from) || !isDay(x.to) || typeof x.personId !== 'string' || !ID.test(x.personId)) continue;
    extras.push({
      from: x.from, to: x.to, personId: x.personId,
      tipsCash: amount(x.tipsCash), tipsCard: amount(x.tipsCard), bonus: amount(x.bonus), commission: amount(x.commission),
      reimbursement: amount(x.reimbursement), deduction: amount(x.deduction),
      deductionNote: typeof x.deductionNote === 'string' ? x.deductionNote.replace(/\s+/g, ' ').trim().slice(0, 60) : '',
      ptoMinutes: typeof x.ptoMinutes === 'number' && Number.isInteger(x.ptoMinutes) && x.ptoMinutes >= 0 && x.ptoMinutes <= 100_000 ? x.ptoMinutes : 0,
    });
  }
  const paidPeople: PaidPersonRow[] = [];
  for (const r of Array.isArray(raw.paidPeople) ? raw.paidPeople : []) {
    if (!isRecord(r) || !isDay(r.from) || !isDay(r.to) || typeof r.personId !== 'string' || !ID.test(r.personId)) continue;
    const mins = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1_000_000 ? v : 0);
    paidPeople.push({ from: r.from, to: r.to, personId: r.personId, workedMinutes: mins(r.workedMinutes), ptoMinutes: mins(r.ptoMinutes), gross: amount(r.gross) });
  }
  return {
    version: 1,
    seeded: raw.seeded === true,
    period,
    overtime: fullOvertime,
    hoursFrom: raw.hoursFrom === 'schedule' ? 'schedule' : 'timesheet',
    people: people.slice(0, 500),
    entries: entries.slice(-5000),
    paid: paid.slice(-500),
    approved: approved.slice(-500),
    extras: extras.slice(-20_000),
    paidPeople: paidPeople.slice(-20_000),
  };
}

export function loadBook(storage: Pick<Storage, 'getItem'> | null, scope: string, day: string): PayrollBook {
  try { return parseBook(JSON.parse(storage?.getItem(payrollKey(scope)) ?? 'null'), day); } catch { return emptyBook(day); }
}

/** False when it could not be kept (no storage, or storage full): nothing may then say it was saved. */
export function saveBook(storage: Pick<Storage, 'setItem'> | null, scope: string, book: PayrollBook): boolean {
  if (!storage) return false;
  try { storage.setItem(payrollKey(scope), JSON.stringify(book)); return true; } catch { return false; }
}

// ── The book in hand, per business: the panel and the document read the same one ───────────────────────────────────

const cache = new Map<string, PayrollBook>();
const revision = createStore(0);
/** Subscribed to by the panel and the document: any book changed. */
export const subscribeBooks = revision.subscribe;

/** This business's book, read once from storage and then kept in hand (the same object until it changes). */
export function bookOf(scope: string): PayrollBook {
  let book = cache.get(scope);
  if (!book) { book = loadBook(payrollDeps.storage(), scope, today()); cache.set(scope, book); }
  return book;
}

/** Changes this business's book and keeps it. Returns whether it was kept. */
export function changeBook(scope: string, change: (book: PayrollBook) => PayrollBook): boolean {
  const before = bookOf(scope);
  const next = respectLocks(before, change(before));
  if (next === before) return true;
  const kept = saveBook(payrollDeps.storage(), scope, next);
  cache.set(scope, next);
  revision.set((n) => n + 1);
  return kept;
}

/** The day whose pay period is showing, per business (today's until the owner moves it). */
const viewDays = createStore<Readonly<Record<string, string>>>({});
export const subscribeViewDays = viewDays.subscribe;
export const viewDayOf = (scope: string): string => viewDays.get()[scope] ?? today();
export const setViewDay = (scope: string, day: string): void => { if (isDay(day)) viewDays.set((all) => ({ ...all, [scope]: day })); };

/** Tests only: forget the books in hand (what is kept in storage stays) and the periods showing. */
export function forgetBooks(): void {
  cache.clear();
  viewDays.set({});
  revision.set((n) => n + 1);
}

// ── Filling the pay list from the records ───────────────────────────────────────────────────────────────────────────

/** Someone the records name, and their pay where the records (or the owner's words) give it. */
export interface Found {
  readonly name: string;
  readonly pay: Pay;
  readonly from: Origin;
  readonly rateFrom: Origin | null;
}

type Store = Pick<LocalStore, 'query' | 'tenantId'>;

/** The owner's pay rate, as they told Morf, as a starting pay: per hour, or a salary a week, month or year. */
export function payFromFact(rate: FactValues['pay_rate'] | undefined): Pay | null {
  if (!rate) return null;
  if (rate.per === 'hour') return { kind: 'hourly', cents: rate.cents };
  if (rate.per === 'week' || rate.per === 'month' || rate.per === 'year') return { kind: 'salary', cents: rate.cents, per: rate.per };
  return null;
}

/** The people the payroll records name, with the hourly rate on their latest entry. */
export async function payrollWorkers(store: Store): Promise<{ readonly name: string; readonly cents: number | null }[]> {
  const rows = await store.query<{ name: string; rate: number | null }>(
    `SELECT DISTINCT ON (lower(worker_name)) worker_name AS name, hourly_rate::float8 AS rate
     FROM payroll_entries WHERE organization_id = $1 AND worker_name IS NOT NULL
     ORDER BY lower(worker_name), period_end_date DESC NULLS LAST`,
    [store.tenantId],
  );
  return rows.map((r) => ({ name: cleanName(r.name), cents: typeof r.rate === 'number' && r.rate > 0 ? Math.round(r.rate * 100) : null })).filter((r) => r.name);
}

/**
 * Everyone the business's records name, once each, in this order: its payroll records (with their own rate), its staff
 * list, then the people its bookings are kept for. A sample business reads its own records only, never the owner's staff.
 */
export async function peopleInRecords(input: {
  readonly store: Store | null;
  readonly sample: boolean;
  readonly facts: BusinessFacts | null;
  /** The people a business kept in Morf has bookings for (business/records.ts `resources`), when it has no store. */
  readonly resources: readonly string[];
}): Promise<Found[]> {
  const told = payFromFact(input.facts?.pay_rate?.value);
  const fromTold = (): Pick<Found, 'pay' | 'rateFrom'> => (told ? { pay: told, rateFrom: 'told' } : { pay: { kind: 'hourly', cents: null }, rateFrom: null });
  const found: Found[] = [];
  const add = (f: Found) => { if (f.name && !found.some((x) => x.name.toLowerCase() === f.name.toLowerCase())) found.push(f); };
  if (input.store) {
    const workers = await payrollWorkers(input.store).catch(() => []);
    for (const w of workers) add(w.cents !== null ? { name: w.name, pay: { kind: 'hourly', cents: w.cents }, from: 'payroll-records', rateFrom: 'payroll-records' } : { name: w.name, from: 'payroll-records', ...fromTold() });
  }
  if (!input.sample) {
    const staff = await payrollDeps.staffNames().catch(() => [] as readonly string[]);
    for (const name of staff) add({ name: cleanName(name), from: 'staff', ...fromTold() });
  }
  if (!input.store) for (const name of input.resources) add({ name: cleanName(name), from: 'records', ...fromTold() });
  return found;
}

/** The facts the owner told Morf, or null where they can't be read (a sample store keeps none). */
export const factsOf = (store: Store | null): Promise<BusinessFacts | null> => (store ? readFacts(store).catch(() => null) : Promise.resolve(null));

export const personFrom = (f: Found): Person => ({ id: newPayrollId('p'), name: f.name, pay: f.pay, overtime: f.pay.kind === 'hourly', from: f.from, rateFrom: f.rateFrom });
