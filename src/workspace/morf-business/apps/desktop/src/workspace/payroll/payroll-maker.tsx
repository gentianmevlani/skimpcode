/**
 * The Payroll & money maker (owner-approved default, 2026-11-15): Morf works out who is owed what for a pay period and
 * gives a sheet for the owner's payroll service or bank. It never pays anyone, never moves money, and does no tax
 * withholding or tax filing; the page says so plainly.
 *
 * On the board: the pay sheet (per person regular and overtime hours, rate and gross pay, and the period's total) with
 * the period's money under it (money in, owed to the business, payroll cost, and what is left after payroll; only real
 * figures, "No data yet" where there are none). Beside it, the panel: the pay period, the people and their rates, the
 * overtime rule, the hours (typed, or the Schedule's shifts once wired), Export PDF and CSV into the Documents folder,
 * "Mark paid" (a record only), and Ask Morf (a number explained, or a what-if worked out here and saved only when kept).
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type ReactElement } from 'react';
import { ChevronLeft, ChevronRight, Wallet } from 'lucide-react';

import { records as businessRecords } from '../../business/businesses';
import type { BusinessFacts } from '../../data/business-facts';
import { INVOICES_CHANGED, loadInvoices } from '../../invoices/model';
import { ledger } from '../../plumbline/source';
import { makerOf, registerMaker, type MakerContext, type MakerViewProps } from '../makers';
import { useMakerAsks } from '../maker-talk';
import { spokenDecimal, useMakerVoiceField } from '../maker-voice-target';
import { routineInWords, type Act, type Executor } from '../../routines/routines';
import { RoutineShelf } from '../../routines/RoutineShelf';
import { useRoutines } from '../../routines/use-routines';
import { scheduleShifts, shiftsToWorked, workedToEntries, type ShiftsFor } from './hours-source';
import {
  beyondWeekly, explainRow, explainTotal, GROSS_LABEL, hours, hoursRange, isDay, nextPeriod, OVERTIME_PRESETS, overtimeWords, PAY_PROMISE, paySheet,
  PERIOD_KINDS, PERIOD_WORDS, periodOf, personNamed, presetOf, rateWords, readAsk, SALARY_PERS, SALARY_WORDS, showDay, showMoney, showWeekday,
  timesheetWorked, weekdayOf, weekdayOnOrBefore, WEEKDAYS, whatIf, workedMinutes, type OvertimePreset, type PayPeriod, type PaySheet, type Person,
  type PeriodExtras, type PeriodKind, type PtoPolicy, type SalaryPer, type WhatIf, type WorkedTime,
} from './pay-model';
import {
  approve, bookOf, changeBook, cleanName, extrasFor, factsOf, markPaid, newPayrollId, peopleInRecords, periodStatus, personFrom, ptoStartOf, reopen,
  respectLocks, setExtras, setViewDay, subscribeBooks, subscribeViewDays, today, unmarkPaid, viewDayOf, yearToDate, type Found, type PaidMark,
  type PayrollBook, type PeriodStatus,
} from './payroll-book';
import { moneySummary, NO_DATA, readStoreMoney, type MoneyFigure, type MoneySummary } from './money-summary';
import { exportSheetCsv, exportSheetPdf, exportStubsPdf } from './pay-sheet-export';
import { asPayrollAct, PERSONAL_ACTS, readPayrollTalk, type PayrollAct } from './payroll-talk';
import './schedule-adapter';
import './payroll-maker.css';

/** How wide the sheet is on the board. */
export const PAYROLL_DOCUMENT_WIDTH = 680;

// ── The book, the period and the sheet: what the panel and the document both read ────────────────────────────────

function useBook(scope: string): PayrollBook {
  return useSyncExternalStore(subscribeBooks, () => bookOf(scope), () => bookOf(scope));
}

interface SheetView {
  readonly book: PayrollBook;
  readonly period: PayPeriod;
  readonly sheet: PaySheet;
  /** The hours read for it (whole overtime weeks around the period). */
  readonly worked: readonly WorkedTime[];
  /** The Schedule is wired in and chosen. */
  readonly fromSchedule: boolean;
  readonly scheduleWired: boolean;
  readonly reading: boolean;
}

function useSheet(scope: string): SheetView {
  const book = useBook(scope);
  const day = useSyncExternalStore(subscribeViewDays, () => viewDayOf(scope), () => viewDayOf(scope));
  const period = useMemo(() => periodOf(book.period, day), [book.period, day]);
  const range = useMemo(() => hoursRange(book.period, period), [book.period, period]);
  const fn = useSyncExternalStore(scheduleShifts.subscribe, scheduleShifts.get, scheduleShifts.get);
  const fromSchedule = book.hoursFrom === 'schedule' && fn !== null;
  const typed = useMemo(() => timesheetWorked(book.entries, book.people, range.from, range.to), [book.entries, book.people, range]);
  const peopleKey = book.people.map((p) => `${p.id}:${p.name}`).join('|');
  const key = `${scope}|${range.from}|${range.to}|${peopleKey}`;
  const [shifts, setShifts] = useState<{ readonly key: string; readonly worked: readonly WorkedTime[] } | null>(null);
  useEffect(() => {
    if (!fromSchedule || !fn) return undefined;
    let live = true;
    const people = bookOf(scope).people;
    Promise.resolve()
      .then(() => (fn as ShiftsFor)(scope, range.from, range.to))
      .then((s) => shiftsToWorked(s, people, range.from, range.to), () => [])
      .then((worked) => { if (live) setShifts({ key, worked }); });
    return () => { live = false; };
  }, [fromSchedule, fn, key, scope, range]);
  const worked = fromSchedule ? (shifts?.key === key ? shifts.worked : []) : typed;
  const sheet = useMemo(() => paySheet(sheetInput(book, period, worked)), [book, period, worked]);
  return { book, period, sheet, worked, fromSchedule, scheduleWired: fn !== null, reading: fromSchedule && shifts?.key !== key };
}

/** What the sheet is worked out from: the book's people, rule and this period's extras and PTO balances. */
const sheetInput = (book: PayrollBook, period: PayPeriod, worked: readonly WorkedTime[]) =>
  ({ rule: book.period, period, people: book.people, overtime: book.overtime, worked, extras: extrasFor(book, period), ptoStart: ptoStartOf(book, period) });

const title = (s: string) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());

const STATUS_WORDS: Readonly<Record<PeriodStatus, string>> = { draft: 'Draft', approved: 'Approved', paid: 'Paid' };

const markOf = (book: PayrollBook, p: PayPeriod): PaidMark | null => book.paid.find((m) => m.from === p.from && m.to === p.to) ?? null;
const ORIGIN_WORDS: Readonly<Record<string, string>> = {
  'payroll-records': 'Rate from your payroll records',
  told: 'Rate from what you told SkimpCode',
};

/** "$22.50", "22.5", "1,200" as cents; null for nothing; undefined when it isn't an amount. */
export function centsOf(text: string): number | null | undefined {
  const t = text.replace(/[$,\s]/g, '');
  if (!t) return null;
  if (!/^\d+(?:\.\d{0,2})?$/.test(t)) return undefined;
  const cents = Math.round(Number(t) * 100);
  return cents <= 100_000_000_00 ? cents : undefined;
}

/** A text box that keeps what is being typed and hands it over on leaving it (or Return). */
function Draft({ value, label, onCommit, className = 'wspay__input', inputMode, placeholder, maxLength = 60, disabled = false, spoken = false }: {
  value: string; label: string; onCommit(text: string): void | boolean; spoken?: boolean; className?: string; inputMode?: 'decimal' | 'numeric'; placeholder?: string; maxLength?: number; disabled?: boolean;
}): ReactElement {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => { if (text !== value) onCommit(text); };
  const voiceField = useMakerVoiceField(label, value, (words) => {
    const next = spokenDecimal(words);
    if (next === null || next.length > maxLength) return false;
    return onCommit(next);
  }, !spoken || disabled || text !== value);
  return (
    <input {...voiceField} className={className} aria-label={label} value={text} inputMode={inputMode} placeholder={placeholder} maxLength={maxLength} disabled={disabled}
      onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }} />
  );
}

const moneyText = (cents: number | null): string => (cents === null ? '' : (cents / 100).toFixed(2));

// ── The document on the board: the pay sheet, and the period's money under it ───────────────────────────────────

function useMoney(ctx: MakerContext, period: PayPeriod, sheet: PaySheet): MoneySummary | null {
  const [rev, setRev] = useState(0);
  useEffect(() => {
    const changed = () => setRev((n) => n + 1);
    window.addEventListener(INVOICES_CHANGED, changed);
    return () => window.removeEventListener(INVOICES_CHANGED, changed);
  }, []);
  const invoices = useMemo(() => loadInvoices(ledger.storage(), ctx.scope), [ctx.scope, rev]); // eslint-disable-line react-hooks/exhaustive-deps
  const [store, setStore] = useState<{ readonly key: string; readonly data: Awaited<ReturnType<typeof readStoreMoney>> } | null>(null);
  const key = `${period.from}|${period.to}`;
  useEffect(() => {
    let live = true;
    void readStoreMoney(ctx.store, period, today()).then((data) => { if (live) setStore({ key, data }); });
    return () => { live = false; };
  }, [ctx.store, key]); // eslint-disable-line react-hooks/exhaustive-deps
  return useMemo(() => (store?.key === key ? moneySummary({ period, today: today(), invoices, store: store.data, sheet }) : null), [store, key, period, invoices, sheet]);
}

function Figure({ id, label, figure, extra }: { id: string; label: string; figure: MoneyFigure; extra?: ReactElement | null }): ReactElement {
  return (
    <div className="wspay-money__figure" data-money={id}>
      <span className="wspay-money__label">{label}</span>
      <strong className="wspay-money__value" data-empty={figure.cents === null ? '' : undefined}>{figure.cents === null ? NO_DATA : showMoney(figure.cents)}</strong>
      {figure.parts.length ? (
        <ul className="wspay-money__parts">
          {figure.parts.map((p) => <li key={p.label}><span>{p.label}{p.count ? ` (${p.count})` : ''}</span><b>{showMoney(p.cents)}</b></li>)}
        </ul>
      ) : null}
      {extra ?? null}
      <small className="wspay-money__note">{figure.note}</small>
    </div>
  );
}

function PayrollDocument({ ctx }: MakerViewProps): ReactElement {
  const { book, period, sheet, reading, fromSchedule } = useSheet(ctx.scope);
  const mark = markOf(book, period);
  const status = periodStatus(book, period);
  // Columns appear only when they say something: double time when someone has it, net when extras change it.
  const doubles = sheet.rows.some((r) => r.doubleMinutes > 0);
  const nets = sheet.rows.some((r) => r.net !== null && r.net !== r.gross);
  const money = useMoney(ctx, period, sheet);
  const name = ctx.businessName || ctx.brand?.name || '';
  return (
    <div className="wspay-doc" data-payroll-document={period.from}>
      <article className="wspay-sheet" aria-label="Pay sheet">
        {ctx.brand?.logo || name ? (
          <div className="wspay-sheet__brand">
            {ctx.brand?.logo ? <img className="wspay-sheet__logo" src={ctx.brand.logo} alt={name ? `${name} logo` : 'Logo'} /> : null}
            {name ? <strong>{name}</strong> : null}
          </div>
        ) : null}
        <header className="wspay-sheet__head">
          <h2>Pay sheet</h2>
          <span data-period-label>{period.label}</span>
          {status !== 'draft' ? <span className="wspay-sheet__status" data-status={status}>{STATUS_WORDS[status]}</span> : null}
        </header>
        <p className="wspay-sheet__promise">{PAY_PROMISE}</p>
        {sheet.rows.length ? (
          <table className="wspay-sheet__table">
            <thead><tr><th>Name</th><th className="n">Regular hours</th><th className="n">Overtime hours</th>{doubles ? <th className="n">Double hours</th> : null}<th>Rate</th><th className="n">Gross pay</th>{nets ? <th className="n">Net before taxes</th> : null}</tr></thead>
            <tbody>
              {sheet.rows.map((r) => (
                <tr key={r.personId} data-row={r.personId}>
                  <td>{r.name}</td>
                  <td className="n">{hours(r.regularMinutes)}</td>
                  <td className="n">{hours(r.overtimeMinutes)}</td>
                  {doubles ? <td className="n">{hours(r.doubleMinutes)}</td> : null}
                  <td>{rateWords(r)}{r.byRole.some((b) => b.role) ? <small className="wspay-sheet__roles">{r.byRole.filter((b) => b.role).map((b) => `${b.role} ${hours(b.minutes)} h`).join(' · ')}</small> : null}</td>
                  <td className="n" data-gross>{r.gross === null ? <span className="wspay-sheet__missing">{r.missing}</span> : showMoney(r.gross)}</td>
                  {nets ? <td className="n" data-net>{r.net === null ? '' : showMoney(r.net)}</td> : null}
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p className="wspay-sheet__empty">No one is on the pay list yet. Add people on the right, with their rate.</p>}
        <div className="wspay-sheet__total"><span>Total gross pay</span><strong data-total>{showMoney(sheet.total)}</strong></div>
        <p className="wspay-sheet__gross">
          {GROSS_LABEL}.{sheet.overtime.on ? (beyondWeekly(sheet.overtime) ? ` ${overtimeWords(sheet.overtime)}.` : ` Overtime past ${sheet.overtime.after} hours a week, at ${sheet.overtime.times} times the rate.`) : ' No overtime.'}
          {nets ? ' Net is before any taxes your payroll service takes.' : ''}
          {sheet.complete ? '' : ' People with no rate yet aren’t counted.'}
        </p>
        {reading ? <p className="wspay-sheet__gross">Reading the Schedule…</p> : fromSchedule ? <p className="wspay-sheet__gross">Hours from the Schedule.</p> : null}
        {mark ? <p className="wspay-sheet__paid" data-paid={mark.on}>Marked paid on {showDay(mark.on)}. A record only.</p> : null}
      </article>
      <section className="wspay-money" aria-label="Money this period">
        <h3>Money, {period.label}</h3>
        {money ? (
          <div className="wspay-money__grid">
            <Figure id="in" label="Money in" figure={money.moneyIn} />
            <Figure id="owed" label="Owed to you" figure={money.owed} extra={money.owed.overdue.count ? <p className="wspay-money__late" data-overdue={money.owed.overdue.count}>{money.owed.overdue.count} overdue: {showMoney(money.owed.overdue.cents)}</p> : null} />
            <Figure id="payroll" label="Payroll cost" figure={money.payroll} />
            <Figure id="left" label="Left after payroll" figure={money.left} />
          </div>
        ) : <p className="wspay-money__note">Reading your records…</p>}
      </section>
    </div>
  );
}

// ── The panel beside the board ──────────────────────────────────────────────────────────────────────────────────────

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function PayrollPanel({ ctx }: MakerViewProps): ReactElement {
  const view = useSheet(ctx.scope);
  const { book, period, sheet } = view;
  const [found, setFound] = useState<readonly Found[] | null>(null);
  const [facts, setFacts] = useState<BusinessFacts | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const change: Change = (f) => {
    const result = keepChange(ctx.scope, f);
    if (result !== 'ok') setSaid(result);
    return result === 'ok';
  };
  const look = { businessName: ctx.businessName, brand: ctx.brand };

  // Acts: what the owner presses or says, done on the period that is open. The routine watcher records them and runs them.
  const latest = useRef({ view, look });
  latest.current = { view, look };
  const doAct = useCallback(async (act: PayrollAct): Promise<{ ok: boolean; say: string }> => {
    const { view: v, look: lk } = latest.current;
    const scope = ctx.scope;
    const p = v.period;
    const kept = (f: (b: PayrollBook) => PayrollBook, say: string) => { const r = keepChange(scope, f); return r === 'ok' ? { ok: true, say } : { ok: false, say: r }; };
    switch (act.kind) {
      case 'period': {
        const day = act.which === 'this' ? today() : nextPeriod(v.book.period, p, act.which === 'last' ? -1 : 1).from;
        setViewDay(scope, day);
        return { ok: true, say: `Showing ${periodOf(v.book.period, day).label}.` };
      }
      case 'hoursFrom':
        return kept((b) => ({ ...b, hoursFrom: act.from }), act.from === 'schedule' ? 'Hours from the Schedule.' : 'Hours typed here.');
      case 'overtime':
        return kept((b) => ({ ...b, overtime: OVERTIME_PRESETS[act.preset].rule }), `Overtime: ${OVERTIME_PRESETS[act.preset].label}.`);
      case 'extra': {
        const who = personNamed(act.person, bookOf(scope).people);
        if (!who) return { ok: false, say: `${title(act.person)} isn’t on the pay list.` };
        const field = act.what === 'tips' ? 'tipsCash' : act.what;
        const had = extrasFor(bookOf(scope), p)[who.id]?.[field] ?? 0;
        const patch: Partial<PeriodExtras> = { [field]: had + act.cents, ...(act.what === 'deduction' && act.note ? { deductionNote: act.note } : {}) };
        const r = keepChange(scope, (b) => setExtras(b, p, who.id, patch));
        if (r !== 'ok') return { ok: false, say: r };
        const row = paySheet(sheetInput(bookOf(scope), p, v.worked)).rows.find((x) => x.personId === who.id);
        const words = { tips: 'in tips added', bonus: 'bonus added', commission: 'commission added', reimbursement: `paid back${act.note ? ` for ${act.note}` : ''}`, deduction: `taken off${act.note ? ` for the ${act.note}` : ''}` }[act.what];
        const after = row?.net === null || row === undefined ? '' : act.what === 'reimbursement' || act.what === 'deduction'
          ? ` They get ${showMoney(row.net!)} before taxes.` : ` Pay is now ${showMoney(row.gross!)} before taxes.`;
        return { ok: true, say: `${who.name}: ${showMoney(act.cents)} ${words}.${after}` };
      }
      case 'rates': {
        const who = personNamed(act.person, bookOf(scope).people);
        if (!who) return { ok: false, say: `${title(act.person)} isn’t on the pay list.` };
        if (who.pay.kind !== 'hourly') return { ok: false, say: `${who.name} is on a salary, so rates by the hour don’t apply.` };
        const kept2 = keepChange(scope, (b) => ({ ...b, people: b.people.map((x) => {
          if (x.id !== who.id) return x;
          const rest = (x.rates ?? []).filter((r) => !act.rates.some((n) => n.role.toLowerCase() === r.role.toLowerCase()));
          return { ...x, rates: [...rest, ...act.rates], pay: x.pay.kind === 'hourly' && x.pay.cents === null ? { kind: 'hourly', cents: act.rates[0]!.cents } : x.pay };
        }) }));
        if (kept2 !== 'ok') return { ok: false, say: kept2 };
        return { ok: true, say: `${who.name}: ${act.rates.map((r) => `${showMoney(r.cents)} an hour ${r.role.toLowerCase()}`).join(', ')}. Pick the work on each shift’s hours.` };
      }
      case 'pto': {
        const all = bookOf(scope).people;
        const who = act.person === 'everyone' ? all.filter((x) => x.pay.kind === 'hourly' || x.pay.kind === 'salary') : [personNamed(act.person, all)].filter((x): x is Person => !!x);
        if (!who.length) return { ok: false, say: act.person === 'everyone' ? 'Add people to the pay list first.' : `${title(act.person)} isn’t on the pay list.` };
        const policy: PtoPolicy = { accrue: { kind: 'per-hours', earn: act.earn, every: act.every }, cap: act.cap, carryover: 'all' };
        const r = keepChange(scope, (b) => ({ ...b, people: b.people.map((x) => (who.some((w) => w.id === x.id) ? { ...x, pto: policy } : x)) }));
        if (r !== 'ok') return { ok: false, say: r };
        return { ok: true, say: `${act.person === 'everyone' ? 'Everyone' : who[0]!.name} earns ${hoursText(act.earn)} hour${act.earn === 1 ? '' : 's'} off for every ${hoursText(act.every)} worked${act.cap === null ? '' : `, up to ${hoursText(act.cap)}`}.` };
      }
      case 'ptoAsk': {
        const who = personNamed(act.person, bookOf(scope).people);
        if (!who) return { ok: false, say: `${title(act.person)} isn’t on the pay list.` };
        const row = v.sheet.rows.find((x) => x.personId === who.id);
        if (!who.pto || !row?.pto) return { ok: true, say: `${who.name} has no paid time off set up. Say “${who.name.split(' ')[0]} earns an hour off every 30 they work”.` };
        return { ok: true, say: `${who.name} has ${hours(row.pto.balance)} hours of paid time off after this period.` };
      }
      case 'approve': {
        if (!v.sheet.rows.length) return { ok: false, say: 'Add people to the pay list first.' };
        if (periodStatus(bookOf(scope), p) !== 'draft') return { ok: true, say: `${p.label} is already approved.` };
        return kept((b) => approve(b, p, today()), `Approved ${p.label}. Its hours are locked until you reopen it.`);
      }
      case 'reopen':
        if (periodStatus(bookOf(scope), p) === 'paid') return { ok: false, say: 'It’s marked paid. Say it wasn’t paid first.' };
        return kept((b) => reopen(b, p), `Reopened ${p.label} for changes.`);
      case 'stubs': {
        const book = bookOf(scope);
        const r = await exportStubsPdf(v.sheet, lk, scope, { ytd: yearToDate(book, p, v.sheet), mark: markOf(book, p) });
        return r.ok ? { ok: true, say: `Saved ${r.name} in your Documents folder: a page for each person.` } : { ok: false, say: r.say };
      }
      case 'csv': {
        const r = await exportSheetCsv(v.sheet, scope);
        return r.ok ? { ok: true, say: `Saved ${r.name} in your Documents folder, ready for your payroll service.` } : { ok: false, say: r.say };
      }
      case 'pdf': {
        const r = await exportSheetPdf(v.sheet, lk, scope, markOf(bookOf(scope), p));
        return r.ok ? { ok: true, say: `Saved ${r.name} in your Documents folder.` } : { ok: false, say: r.say };
      }
      case 'paid':
        // A record only: it notes the period as paid. Nothing here pays anyone or moves money.
        if (!v.sheet.rows.length) return { ok: false, say: 'Add people to the pay list first.' };
        return kept((b) => markPaid(b, v.sheet, today()), `Marked ${p.label} paid. A record only.`);
    }
  }, [ctx.scope]);
  const executor = useMemo<Executor>(() => ({
    run: async (a: Act) => { const act = asPayrollAct(a); return act ? doAct(act) : { ok: false, say: 'Payroll doesn’t know that step.' }; },
    // Nothing payroll does reaches other people.
    confirm: async () => true,
  }), [doAct]);
  const routines = useRoutines(ctx.scope, 'payroll', executor);
  const { begin, saw } = routines;
  useEffect(() => { begin({ inputs: {} }); }, [begin, ctx.scope, period.from, period.to]);
  /** An owner's act: done, then watched. Per-person extras are not watched: they change every period. */
  const act = async (a: PayrollAct): Promise<string> => {
    const r = await doAct(a);
    // Per-person acts (extras, rates, PTO) change every period: done, never kept in a routine.
    if (r.ok && !PERSONAL_ACTS.has(a.kind)) saw(a);
    return r.say;
  };

  // Talk: a kept routine first ("pay run like last time", "do <its name>"), then a payroll step, then a question.
  const talk = async (words: string): Promise<{ readonly say: string; readonly keep: WhatIf | null }> => {
    const routine = routineInWords(words, routines.routines, 'payroll');
    if (routine) {
      const r = await routines.run(routine.routine, routine.values);
      return { say: [...r.said, r.ok ? '' : r.stopped ?? ''].filter(Boolean).join(' ') || 'Done.', keep: null };
    }
    const step = readPayrollTalk(words);
    if (step) return { say: await act(step), keep: null };
    const { view: v } = latest.current;
    if (/\brun (?:the )?payroll\b|\bwho'?s owed\b|\bpay ?checks?\b/i.test(words)) return { say: `${explainTotal(v.sheet)} Say “approve it” when it looks right.`, keep: null };
    return askAbout(words, v);
  };
  useMakerAsks('payroll', (words) => { void talk(words).then((r) => ctx.say(r.say)); });


  // The pay list, filled from the records the first time (once the business's records are open).
  useEffect(() => {
    let live = true;
    void (async () => {
      const told = await factsOf(ctx.store);
      const resources = ctx.sample ? [] : businessRecords.get().resources.map((r) => r.name);
      const list = await peopleInRecords({ store: ctx.store, sample: ctx.sample, facts: told, resources }).catch(() => [] as Found[]);
      if (!live) return;
      setFacts(told);
      setFound(list);
      if (ctx.store && !bookOf(ctx.scope).seeded) {
        changeBook(ctx.scope, (b) => (b.seeded ? b : { ...b, seeded: true, people: [...b.people, ...list.filter((f) => !b.people.some((p) => sameName(p.name, f.name))).map(personFrom)] }));
      }
    })();
    return () => { live = false; };
  }, [ctx.scope, ctx.store, ctx.sample]);

  const step = async (name: string, work: () => Promise<string>) => {
    if (busy) return;
    setBusy(name);
    setSaid(null);
    try { setSaid(await work()); } finally { setBusy(null); }
  };
  const mark = markOf(book, period);
  const status = periodStatus(book, period);
  const missing = (found ?? []).filter((f) => !book.people.some((p) => sameName(p.name, f.name)));
  const teamSize = facts?.team_size?.value ?? null;

  return (
    <div className="wspay" data-maker-panel="payroll">
      <header className="wspay__head">
        <h2 className="wspay__title"><Wallet size={16} aria-hidden="true" /> Payroll &amp; money</h2>
        <p className="wspay__promise" data-promise>{PAY_PROMISE}</p>
        {ctx.sample ? <p className="wspay__note">A sample business: its pay list and hours are kept apart from yours.</p> : null}
      </header>

      <RoutineShelf api={routines} />

      <PeriodControls scope={ctx.scope} book={book} period={period} change={change} />

      <section className="wspay__section" aria-labelledby="wspay-people">
        <h3 id="wspay-people" className="wspay__label">People and pay</h3>
        {book.people.length ? (
          <ul className="wspay__people" aria-label="People on the pay list">
            {book.people.map((p) => <PersonRow key={p.id} person={p} change={change} />)}
          </ul>
        ) : <p className="wspay__hint">{found === null && ctx.store ? 'Looking for your people in your records…' : 'No one on the pay list yet.'}</p>}
        {missing.length && book.seeded ? (
          <p className="wspay__hint" data-found={missing.length}>
            In your records and not on this list: {missing.map((m) => m.name).join(', ')}.{' '}
            <button type="button" className="wspay__link" onClick={() => change((b) => ({ ...b, people: [...b.people, ...missing.filter((f) => !b.people.some((p) => sameName(p.name, f.name))).map(personFrom)] }))}>Add them</button>
          </p>
        ) : null}
        {teamSize !== null && teamSize > book.people.length ? <p className="wspay__hint">You told SkimpCode {teamSize} {teamSize === 1 ? 'person works' : 'people work'} here.</p> : null}
        <AddPerson onAdd={(name) => change((b) => ({ ...b, people: [...b.people, { id: newPayrollId('p'), name, pay: { kind: 'hourly', cents: null }, overtime: true, from: 'typed', rateFrom: null }] }))} />
      </section>

      <section className="wspay__section" aria-labelledby="wspay-ot">
        <h3 id="wspay-ot" className="wspay__label">Overtime</h3>
        <label className="wspay__field">
          <span>Overtime rule</span>
          <select className="wspay__input" aria-label="Overtime rule" data-overtime-preset value={presetOf(book.overtime)}
            onChange={(e) => { if (e.target.value !== 'custom') void act({ kind: 'overtime', preset: e.target.value as OvertimePreset }).then(setSaid); }}>
            {(Object.keys(OVERTIME_PRESETS) as OvertimePreset[]).map((k) => <option key={k} value={k}>{OVERTIME_PRESETS[k].label}</option>)}
            {presetOf(book.overtime) === 'custom' ? <option value="custom">Your own</option> : null}
          </select>
        </label>
        <label className="wspay__check">
          <input type="checkbox" data-overtime checked={book.overtime.on} onChange={(e) => change((b) => ({ ...b, overtime: { ...b.overtime, on: e.target.checked } }))} />
          <span>Pay overtime</span>
        </label>
        {book.overtime.on && beyondWeekly(book.overtime) ? <p className="wspay__hint" data-overtime-words>{overtimeWords(book.overtime)}.</p> : null}
        {book.overtime.on && book.overtime.weekly !== false ? (
          <div className="wspay__row wspay__row--wrap">
            <span>Past</span>
            <Draft className="wspay__input wspay__input--num" label="Overtime starts past this many hours a week" inputMode="decimal" value={String(book.overtime.after)}
              onCommit={(t) => { const v = Number(t); if (Number.isFinite(v) && v >= 0 && v <= 168) change((b) => ({ ...b, overtime: { ...b.overtime, after: v } })); else setSaid('Overtime starts past 0 to 168 hours a week.'); }} />
            <span>hours a week, at</span>
            <Draft className="wspay__input wspay__input--num" label="Overtime pays this many times the rate" inputMode="decimal" value={String(book.overtime.times)}
              onCommit={(t) => { const v = Number(t); if (Number.isFinite(v) && v >= 1 && v <= 5) change((b) => ({ ...b, overtime: { ...b.overtime, times: v } })); else setSaid('Overtime pays 1 to 5 times the rate.'); }} />
            <span>times the rate</span>
          </div>
        ) : null}
        <p className="wspay__hint">Your choice: set it to the rules where you are.</p>
      </section>

      <Hours ctx={ctx} view={view} change={change} onFrom={(from) => void act({ kind: 'hoursFrom', from }).then(setSaid)} />

      <Extras book={book} period={period} sheet={sheet} change={change} />

      <section className="wspay__section" aria-labelledby="wspay-sheet">
        <h3 id="wspay-sheet" className="wspay__label">The pay sheet</h3>
        <p className="wspay__hint">{sheet.rows.length} {sheet.rows.length === 1 ? 'person' : 'people'} · {showMoney(sheet.total)} gross pay, before taxes and deductions.</p>
        <div className="wspay__row">
          <span className="wspay__status" data-period-status={status}>{STATUS_WORDS[status]}</span>
          {status === 'draft' ? (
            <button type="button" className="wspay__button" data-step="approve" disabled={!sheet.rows.length} onClick={() => void act({ kind: 'approve' }).then(setSaid)}>Approve</button>
          ) : status === 'approved' ? (
            <button type="button" className="wspay__link" data-step="reopen" onClick={() => void act({ kind: 'reopen' }).then(setSaid)}>Reopen</button>
          ) : null}
        </div>
        <p className="wspay__hint">{status === 'draft' ? 'Approve when the hours are right: they lock until you reopen it.' : status === 'approved' ? 'Approved: hours and extras are locked.' : 'Paid: hours and extras are locked.'}</p>
        <div className="wspay__steps">
          <button type="button" className="wspay__button" data-step="pdf" disabled={busy !== null} onClick={() => void step('pdf', () => act({ kind: 'pdf' }))}>
            {busy === 'pdf' ? 'Saving…' : 'Export PDF'}
          </button>
          <button type="button" className="wspay__button" data-step="csv" disabled={busy !== null} onClick={() => void step('csv', () => act({ kind: 'csv' }))}>
            {busy === 'csv' ? 'Saving…' : 'Export CSV'}
          </button>
          <button type="button" className="wspay__button" data-step="stubs" disabled={busy !== null} onClick={() => void step('stubs', () => act({ kind: 'stubs' }))}>
            {busy === 'stubs' ? 'Saving…' : 'Pay stubs'}
          </button>
        </div>
        <MarkPaid key={`${period.from}|${period.to}`} book={book} period={period} sheet={sheet} change={change}
          onPaid={(on) => { change((b) => markPaid(b, sheet, on)); saw({ kind: 'paid' }); }} />
      </section>

      <AskMorf ctx={ctx} view={view} change={change} talk={talk} />

      {said ? <p className="wspay__said" role="status">{said}</p> : null}
    </div>
  );
}

type Change = (f: (b: PayrollBook) => PayrollBook) => boolean;

/** Keeps a change, unless it touches a locked period's hours or extras. 'ok', or what to tell the owner. */
function keepChange(scope: string, f: (b: PayrollBook) => PayrollBook): string {
  const before = bookOf(scope);
  const next = f(before);
  if (next !== before && respectLocks(before, next) === before) return 'This period is approved. Reopen it to change its hours or extras.';
  return changeBook(scope, () => next) ? 'ok' : "That couldn't be kept on this Mac. Try again.";
}

function PeriodControls({ scope, book, period, change }: { scope: string; book: PayrollBook; period: PayPeriod; change: Change }): ReactElement {
  const move = (by: -1 | 1) => setViewDay(scope, nextPeriod(book.period, period, by).from);
  return (
    <section className="wspay__section" aria-labelledby="wspay-period">
      <h3 id="wspay-period" className="wspay__label">Pay period</h3>
      <div className="wspay__period">
        <button type="button" className="wspay__icon" aria-label="Previous pay period" data-step="prev" onClick={() => move(-1)}><ChevronLeft size={16} aria-hidden="true" /></button>
        <strong data-period={period.from}>{period.label}</strong>
        <button type="button" className="wspay__icon" aria-label="Next pay period" data-step="next" onClick={() => move(1)}><ChevronRight size={16} aria-hidden="true" /></button>
      </div>
      <label className="wspay__field">
        <span>How often you pay</span>
        <select className="wspay__input" aria-label="How often you pay" value={book.period.kind} onChange={(e) => change((b) => ({ ...b, period: { ...b.period, kind: e.target.value as PeriodKind } }))}>
          {PERIOD_KINDS.map((k) => <option key={k} value={k}>{PERIOD_WORDS[k]}</option>)}
        </select>
      </label>
      {book.period.kind === 'biweekly' ? (
        <label className="wspay__field">
          <span>A pay period started on</span>
          <input className="wspay__input" type="date" aria-label="A pay period started on" value={book.period.anchor} onChange={(e) => { const day = e.target.value; if (isDay(day)) { change((b) => ({ ...b, period: { ...b.period, anchor: day } })); setViewDay(scope, day); } }} />
        </label>
      ) : (
        <label className="wspay__field">
          <span>{book.period.kind === 'weekly' ? 'Weeks start on' : 'Overtime weeks start on'}</span>
          <select className="wspay__input" aria-label="Weeks start on" value={weekdayOf(book.period.anchor)} onChange={(e) => change((b) => ({ ...b, period: { ...b.period, anchor: weekdayOnOrBefore(today(), Number(e.target.value)) } }))}>
            {WEEKDAYS.map((w, i) => <option key={w} value={i}>{w}</option>)}
          </select>
        </label>
      )}
    </section>
  );
}

function PersonRow({ person: p, change }: { person: Person; change: Change }): ReactElement {
  const set = (f: (p: Person) => Person) => change((b) => ({ ...b, people: b.people.map((x) => (x.id === p.id ? f(x) : x)) }));
  const [bad, setBad] = useState(false);
  return (
    <li className="wspay__person" data-person={p.id}>
      <div className="wspay__row">
        <Draft label="Name" value={p.name} onCommit={(t) => { const name = cleanName(t); if (name) set((x) => ({ ...x, name })); }} />
        <button type="button" className="wspay__link" aria-label={`Remove ${p.name}`} onClick={() => change((b) => ({ ...b, people: b.people.filter((x) => x.id !== p.id) }))}>Remove</button>
      </div>
      <div className="wspay__row">
        <select className="wspay__input wspay__input--kind" aria-label={`How ${p.name} is paid`} value={p.pay.kind}
          onChange={(e) => set((x) => ({ ...x, pay: e.target.value === 'salary' ? { kind: 'salary', cents: null, per: 'year' } : { kind: 'hourly', cents: null }, overtime: e.target.value === 'hourly', rateFrom: null }))}>
          <option value="hourly">Hourly</option>
          <option value="salary">Salary</option>
        </select>
        <Draft className="wspay__input wspay__input--num" label={p.pay.kind === 'hourly' ? `${p.name}'s hourly rate` : `${p.name}'s salary`} inputMode="decimal" placeholder="$0.00" value={moneyText(p.pay.cents)} spoken
          onCommit={(t) => { const cents = centsOf(t); if (cents === undefined) { setBad(true); return false; } setBad(false); return set((x) => ({ ...x, pay: { ...x.pay, cents }, rateFrom: 'typed' })); }} />
        {p.pay.kind === 'salary' ? (
          <select className="wspay__input" aria-label={`${p.name}'s salary is per`} value={p.pay.per} onChange={(e) => set((x) => (x.pay.kind === 'salary' ? { ...x, pay: { ...x.pay, per: e.target.value as SalaryPer } } : x))}>
            {SALARY_PERS.map((s) => <option key={s} value={s}>{SALARY_WORDS[s]}</option>)}
          </select>
        ) : <span className="wspay__unit">an hour</span>}
      </div>
      {p.pay.kind === 'hourly' ? (
        <label className="wspay__check">
          <input type="checkbox" checked={p.overtime} onChange={(e) => set((x) => ({ ...x, overtime: e.target.checked }))} />
          <span>Gets overtime</span>
        </label>
      ) : null}
      {/* Shown once they're said ("Maya is $18 an hour on the register…", "everyone earns an hour off every 30…"). */}
      {p.pay.kind === 'hourly' && p.rates?.length ? <RoleRates person={p} set={set} /> : null}
      {p.pto ? <PtoEditor person={p} set={set} /> : null}
      {bad ? <small className="wspay__hint">Type an amount, like 22.50.</small> : p.rateFrom && ORIGIN_WORDS[p.rateFrom] ? <small className="wspay__hint">{ORIGIN_WORDS[p.rateFrom]}</small> : null}
    </li>
  );
}

const hoursText = (n: number) => String(Math.round(n * 100) / 100);
const hoursOf = (t: string): number | null => { const v = Number(t.trim()); return t.trim() && Number.isFinite(v) && v >= 0 && v <= 10_000 ? v : null; };

/** Other rates for other kinds of work: hours marked with that role are paid at it. */
function RoleRates({ person: p, set }: { person: Person; set(f: (p: Person) => Person): void }): ReactElement {
  const rates = p.rates ?? [];
  const put = (next: Person['rates']) => set((x) => { const { rates: _r, ...rest } = x; return next && next.length ? { ...rest, rates: next } : rest; });
  const add = () => {
    let n = rates.length + 1;
    while (rates.some((r) => r.role.toLowerCase() === `role ${n}`)) n += 1;
    put([...rates, { role: `Role ${n}`, cents: p.pay.cents ?? 0 }]);
  };
  return (
    <div className="wspay__rates" data-rates={p.id}>
      {rates.map((r, i) => (
        <div className="wspay__row" key={`${r.role}-${i}`}>
          <Draft label={`${p.name}'s role ${i + 1}`} value={r.role} maxLength={40}
            onCommit={(t) => { const role = cleanName(t).slice(0, 40); if (role && !rates.some((x, j) => j !== i && x.role.toLowerCase() === role.toLowerCase())) put(rates.map((x, j) => (j === i ? { ...x, role } : x))); }} />
          <Draft className="wspay__input wspay__input--num" label={`${p.name}'s rate as ${r.role}`} inputMode="decimal" value={moneyText(r.cents)}
            onCommit={(t) => { const c = centsOf(t); if (typeof c === 'number') put(rates.map((x, j) => (j === i ? { ...x, cents: c } : x))); }} />
          <span className="wspay__unit">an hour</span>
          <button type="button" className="wspay__link" aria-label={`Remove ${r.role} rate`} onClick={() => put(rates.filter((_, j) => j !== i))}>Remove</button>
        </div>
      ))}
      <button type="button" className="wspay__link" data-step="add-rate" onClick={add}>Add a rate for other work</button>
    </div>
  );
}

const PTO_START: Readonly<Record<'per-hours' | 'per-period', PtoPolicy>> = {
  'per-hours': { accrue: { kind: 'per-hours', earn: 1, every: 30 }, cap: 40, carryover: 'all' },
  'per-period': { accrue: { kind: 'per-period', hours: 4 }, cap: 40, carryover: 'all' },
};

/** Paid time off: how it builds up, the most it holds, and what carries into a new year. */
function PtoEditor({ person: p, set }: { person: Person; set(f: (p: Person) => Person): void }): ReactElement {
  const pto = p.pto;
  const put = (next: PtoPolicy | null) => set((x) => { const { pto: _p, ...rest } = x; return next ? { ...rest, pto: next } : rest; });
  const carry = pto ? (typeof pto.carryover === 'number' ? 'up-to' : pto.carryover) : 'all';
  return (
    <div className="wspay__pto" data-pto={p.id}>
      <label className="wspay__field">
        <span>Paid time off</span>
        <select className="wspay__input" aria-label={`${p.name}'s paid time off`} value={pto?.accrue.kind ?? 'none'}
          onChange={(e) => put(e.target.value === 'none' ? null : PTO_START[e.target.value as 'per-hours' | 'per-period'])}>
          <option value="none">None</option>
          <option value="per-hours">Earned by hours worked</option>
          <option value="per-period">Hours each pay period</option>
        </select>
      </label>
      {pto ? (
        <>
          <div className="wspay__row wspay__row--wrap">
            {pto.accrue.kind === 'per-hours' ? (
              <>
                <Draft className="wspay__input wspay__input--num" label={`${p.name}'s PTO hours earned`} inputMode="decimal" value={hoursText(pto.accrue.earn)}
                  onCommit={(t) => { const v = hoursOf(t); if (v !== null && pto.accrue.kind === 'per-hours') put({ ...pto, accrue: { ...pto.accrue, earn: v } }); }} />
                <span>hour for every</span>
                <Draft className="wspay__input wspay__input--num" label={`${p.name}'s hours worked per PTO hour`} inputMode="decimal" value={hoursText(pto.accrue.every)}
                  onCommit={(t) => { const v = hoursOf(t); if (v && pto.accrue.kind === 'per-hours') put({ ...pto, accrue: { ...pto.accrue, every: v } }); }} />
                <span>worked</span>
              </>
            ) : (
              <>
                <Draft className="wspay__input wspay__input--num" label={`${p.name}'s PTO hours each period`} inputMode="decimal" value={hoursText(pto.accrue.hours)}
                  onCommit={(t) => { const v = hoursOf(t); if (v !== null) put({ ...pto, accrue: { kind: 'per-period', hours: v } }); }} />
                <span>hours each pay period</span>
              </>
            )}
          </div>
          <div className="wspay__row wspay__row--wrap">
            <span>Up to</span>
            <Draft className="wspay__input wspay__input--num" label={`${p.name}'s PTO cap`} inputMode="decimal" placeholder="No cap" value={pto.cap === null ? '' : hoursText(pto.cap)}
              onCommit={(t) => put({ ...pto, cap: t.trim() ? hoursOf(t) ?? pto.cap : null })} />
            <span>hours</span>
          </div>
          <div className="wspay__row wspay__row--wrap">
            <span>New year:</span>
            <select className="wspay__input" aria-label={`${p.name}'s PTO at the new year`} value={carry}
              onChange={(e) => put({ ...pto, carryover: e.target.value === 'up-to' ? 40 : (e.target.value as 'all' | 'none') })}>
              <option value="all">Keeps it all</option>
              <option value="none">Starts from 0</option>
              <option value="up-to">Keeps up to…</option>
            </select>
            {typeof pto.carryover === 'number' ? (
              <>
                <Draft className="wspay__input wspay__input--num" label={`${p.name}'s PTO hours kept at the new year`} inputMode="decimal" value={hoursText(pto.carryover)}
                  onCommit={(t) => { const v = hoursOf(t); if (v !== null) put({ ...pto, carryover: v }); }} />
                <span>hours</span>
              </>
            ) : null}
          </div>
          <label className="wspay__check">
            <input type="checkbox" checked={!!pto.allowNegative} onChange={(e) => { const { allowNegative: _a, ...rest } = pto; put(e.target.checked ? { ...rest, allowNegative: true } : rest); }} />
            <span>Can take more than they have</span>
          </label>
        </>
      ) : null}
    </div>
  );
}

const EXTRA_FIELDS: readonly { readonly key: 'tipsCash' | 'tipsCard' | 'bonus' | 'commission' | 'reimbursement' | 'deduction'; readonly words: string }[] = [
  { key: 'tipsCash', words: 'Cash tips' },
  { key: 'tipsCard', words: 'Card tips' },
  { key: 'bonus', words: 'Bonus' },
  { key: 'commission', words: 'Commission' },
  { key: 'reimbursement', words: 'Paid back (not taxable)' },
  { key: 'deduction', words: 'Take off' },
];

/** This period's extras, per person: tips, bonus, commission, money paid back, something taken off, and PTO taken. */
function Extras({ book, period, sheet, change }: { book: PayrollBook; period: PayPeriod; sheet: PaySheet; change: Change }): ReactElement | null {
  const locked = periodStatus(book, period) !== 'draft';
  const all = extrasFor(book, period);
  // Only people with something extra this period, or paid time off: no form for everyone.
  const shown = book.people.filter((p) => all[p.id] || p.pto);
  if (!shown.length) return null;
  return (
    <section className="wspay__section" aria-labelledby="wspay-extras">
      <h3 id="wspay-extras" className="wspay__label">Extras this period</h3>
      <ul className="wspay__people" aria-label="Extras this period">
        {shown.map((p) => {
          const e = all[p.id];
          const r = sheet.rows.find((x) => x.personId === p.id);
          const put = (patch: Partial<PeriodExtras>) => change((b) => setExtras(b, period, p.id, patch));
          return (
            <li key={p.id} className="wspay__person" data-extras={p.id}>
              <strong>{p.name}</strong>
              <div className="wspay__extras">
                {EXTRA_FIELDS.filter((f) => e?.[f.key]).map((f) => (
                  <label key={f.key} className="wspay__field">
                    <span>{f.words}</span>
                    <Draft className="wspay__input wspay__input--num" label={`${p.name} ${f.words.toLowerCase()}`} inputMode="decimal" placeholder="$0.00" disabled={locked}
                      value={e?.[f.key] ? moneyText(e[f.key]) : ''} onCommit={(t) => { const c = centsOf(t); if (c !== undefined) put({ [f.key]: c ?? 0 }); }} />
                  </label>
                ))}
                {e?.deduction ? (
                  <label className="wspay__field">
                    <span>Taken off for</span>
                    <Draft label={`${p.name} taken off for`} placeholder="Uniform, advance…" disabled={locked} value={e.deductionNote}
                      onCommit={(t) => put({ deductionNote: t.replace(/\s+/g, ' ').trim().slice(0, 60) })} />
                  </label>
                ) : null}
                {p.pto ? (
                  <label className="wspay__field">
                    <span>PTO hours taken</span>
                    <Draft className="wspay__input wspay__input--num" label={`${p.name} PTO hours taken`} inputMode="decimal" disabled={locked} value={e?.ptoMinutes ? hoursText(e.ptoMinutes / 60) : ''}
                      onCommit={(t) => { const v = t.trim() ? hoursOf(t) : 0; if (v !== null) put({ ptoMinutes: Math.round(v * 60) }); }} />
                  </label>
                ) : null}
              </div>
              {r?.pto ? <small className="wspay__hint" data-pto-balance={r.pto.balance}>PTO: {hours(r.pto.start)} h at the start, {hours(r.pto.accrued)} earned, {hours(r.pto.taken)} taken, {hours(r.pto.balance)} left.</small> : null}
              {r && r.net !== null && (e || r.pto) ? <small className="wspay__hint">Gross {showMoney(r.gross ?? 0)} · net before taxes {showMoney(r.net)}</small> : null}
            </li>
          );
        })}
      </ul>
      <p className="wspay__hint">{locked ? 'Locked while the period is approved or paid.' : 'Add more by saying it: “Sam made $40 in tips”. Paid back money isn’t pay; your payroll service takes any taxes.'}</p>
    </section>
  );
}

function AddPerson({ onAdd }: { onAdd(name: string): void }): ReactElement {
  const [name, setName] = useState('');
  const add = (e: FormEvent) => { e.preventDefault(); const clean = cleanName(name); if (clean) { onAdd(clean); setName(''); } };
  return (
    <form className="wspay__row" onSubmit={add}>
      <input className="wspay__input" aria-label="Add someone by name" placeholder="Add someone by name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
      <button type="submit" className="wspay__button" data-step="add-person" disabled={!cleanName(name)}>Add</button>
    </form>
  );
}

function Hours({ ctx, view, change, onFrom }: { ctx: MakerContext; view: SheetView; change: Change; onFrom(from: 'timesheet' | 'schedule'): void }): ReactElement {
  const { book, period, sheet, worked, fromSchedule, scheduleWired } = view;
  const locked = periodStatus(book, period) !== 'draft';
  // Removing someone keeps their typed hours in the book (nothing typed is thrown away), but they are neither shown nor paid.
  const shown = book.entries.filter((e) => e.date >= period.from && e.date <= period.to && book.people.some((p) => p.id === e.personId)).sort((a, b) => (a.date === b.date ? a.start.localeCompare(b.start) : a.date < b.date ? -1 : 1));
  const range = hoursRange(book.period, period);
  const editAsTimesheet = () => change((b) => ({
    ...b,
    hoursFrom: 'timesheet',
    entries: [...b.entries.filter((e) => e.date < range.from || e.date > range.to), ...workedToEntries(worked, () => newPayrollId('t'))],
  }));
  return (
    <section className="wspay__section" aria-labelledby="wspay-hours">
      <h3 id="wspay-hours" className="wspay__label">Hours</h3>
      {scheduleWired ? (
        <div className="wspay__choice" role="radiogroup" aria-label="Where the hours come from">
          <label><input type="radio" name={`wspay-from-${ctx.scope}`} checked={!fromSchedule} onChange={() => onFrom('timesheet')} /> Typed here</label>
          <label><input type="radio" name={`wspay-from-${ctx.scope}`} data-from="schedule" checked={fromSchedule} onChange={() => onFrom('schedule')} /> From the Schedule</label>
        </div>
      ) : null}
      {fromSchedule ? (
        <>
          <ul className="wspay__entries" aria-label="Shifts from the Schedule">
            {worked.filter((w) => w.date >= period.from && w.date <= period.to).map((w, i) => (
              <li key={`${w.name}-${w.date}-${w.startMinute}-${i}`} className="wspay__shift">{w.name} · {showWeekday(w.date)} · {hours(w.minutes)} h</li>
            ))}
          </ul>
          {view.reading ? <p className="wspay__hint">Reading the Schedule…</p> : null}
          {locked ? null : (
            <>
              <button type="button" className="wspay__link" data-step="edit-shifts" onClick={editAsTimesheet}>Change these hours by hand</button>
              <p className="wspay__hint">Copies the Schedule’s shifts into hours you can change. Hours typed for these days are replaced.</p>
            </>
          )}
        </>
      ) : (
        <>
          {shown.length ? (
            <ul className="wspay__entries" aria-label="Hours typed for this period">
              {shown.map((e) => <EntryRow key={e.id} entryId={e.id} book={book} period={period} change={change} locked={locked} />)}
            </ul>
          ) : <p className="wspay__hint">No hours for this period yet.</p>}
          {locked ? <p className="wspay__hint" data-locked>This period is {periodStatus(book, period)}: its hours are locked.</p>
            : book.people.length ? <AddEntry book={book} period={period} change={change} /> : <p className="wspay__hint">Add someone to the pay list first.</p>}
          {range.from !== period.from || range.to !== period.to ? <p className="wspay__hint">Hours in the days just around this period count toward overtime for their week.</p> : null}
        </>
      )}
      {sheet.unlisted.length ? (
        <p className="wspay__hint" data-unlisted>
          Not on the pay list: {sheet.unlisted.map((u) => `${u.name} (${hours(u.minutes)} h)`).join(', ')}.{' '}
          <button type="button" className="wspay__link" onClick={() => change((b) => ({ ...b, people: [...b.people, ...sheet.unlisted.filter((u) => !b.people.some((p) => sameName(p.name, u.name))).map((u) => ({ id: newPayrollId('p'), name: cleanName(u.name), pay: { kind: 'hourly' as const, cents: null }, overtime: true, from: 'typed' as const, rateFrom: null }))] }))}>Add them</button>
        </p>
      ) : null}
    </section>
  );
}

function EntryRow({ entryId, book, period, change, locked }: { entryId: string; book: PayrollBook; period: PayPeriod; change: Change; locked: boolean }): ReactElement | null {
  const e = book.entries.find((x) => x.id === entryId);
  if (!e) return null;
  const roles = book.people.find((p) => p.id === e.personId)?.rates ?? [];
  const set = (patch: Partial<typeof e>) => change((b) => ({ ...b, entries: b.entries.map((x) => (x.id === e.id ? { ...x, ...patch } : x)) }));
  const minutes = workedMinutes(e.start, e.end, e.breakMinutes);
  const who = book.people.find((p) => p.id === e.personId)?.name ?? 'Someone';
  return (
    <li className="wspay__entry" data-entry={e.id}>
      <div className="wspay__row">
        <select className="wspay__input" aria-label="Who worked" value={e.personId} disabled={locked} onChange={(ev) => set({ personId: ev.target.value })}>
          {book.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <input className="wspay__input" type="date" aria-label={`Day ${who} worked`} value={e.date} min={period.from} max={period.to} disabled={locked} onChange={(ev) => { if (isDay(ev.target.value)) set({ date: ev.target.value }); }} />
      </div>
      <div className="wspay__row">
        <input className="wspay__input wspay__input--time" type="time" aria-label="Start" value={e.start} disabled={locked} onChange={(ev) => { if (ev.target.value) set({ start: ev.target.value }); }} />
        <span>to</span>
        <input className="wspay__input wspay__input--time" type="time" aria-label="End" value={e.end} disabled={locked} onChange={(ev) => { if (ev.target.value) set({ end: ev.target.value }); }} />
        <Draft className="wspay__input wspay__input--break" label="Break minutes" inputMode="numeric" disabled={locked} value={String(e.breakMinutes)} spoken onCommit={(t) => { const v = Number(t || '0'); return Number.isInteger(v) && v >= 0 && v <= 1440 && set({ breakMinutes: v }); }} />
        <span className="wspay__unit">min break</span>
      </div>
      {roles.length ? (
        <div className="wspay__row">
          <select className="wspay__input" aria-label={`Work ${who} did`} value={e.role ?? ''} disabled={locked}
            onChange={(ev) => change((b) => ({ ...b, entries: b.entries.map((x) => { if (x.id !== e.id) return x; const { role: _r, ...rest } = x; return ev.target.value ? { ...rest, role: ev.target.value } : rest; }) }))}>
            <option value="">Usual rate</option>
            {roles.map((r) => <option key={r.role} value={r.role}>{r.role} ({showMoney(r.cents)})</option>)}
          </select>
        </div>
      ) : null}
      <div className="wspay__row">
        <span className="wspay__worked" data-worked>{minutes === null ? 'Check the times' : `${hours(minutes)} h`}</span>
        <button type="button" className="wspay__link" aria-label="Remove these hours" disabled={locked} onClick={() => change((b) => ({ ...b, entries: b.entries.filter((x) => x.id !== e.id) }))}>Remove</button>
      </div>
    </li>
  );
}

function AddEntry({ book, period, change }: { book: PayrollBook; period: PayPeriod; change: Change }): ReactElement {
  const now = today();
  const [draft, setDraft] = useState({ personId: book.people[0]?.id ?? '', date: now >= period.from && now <= period.to ? now : period.from, start: '09:00', end: '17:00', breakMinutes: '30', role: '' });
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => { setDraft((d) => ({ ...d, date: d.date >= period.from && d.date <= period.to ? d.date : period.from })); }, [period.from, period.to]);
  const personId = book.people.some((p) => p.id === draft.personId) ? draft.personId : book.people[0]?.id ?? '';
  const roles = book.people.find((p) => p.id === personId)?.rates ?? [];
  const role = roles.some((r) => r.role === draft.role) ? draft.role : '';
  const add = (ev: FormEvent) => {
    ev.preventDefault();
    const breakMinutes = Number(draft.breakMinutes || '0');
    if (!personId || !isDay(draft.date) || !Number.isInteger(breakMinutes) || breakMinutes < 0 || workedMinutes(draft.start, draft.end, breakMinutes) === null) { setSaid('Check the day and the times.'); return; }
    setSaid(null);
    change((b) => ({ ...b, entries: [...b.entries, { id: newPayrollId('t'), personId, date: draft.date, start: draft.start, end: draft.end, breakMinutes, ...(role ? { role } : {}) }] }));
  };
  return (
    <form className="wspay__add" onSubmit={add} aria-label="Add hours">
      <div className="wspay__row">
        <select className="wspay__input" aria-label="Who worked (new hours)" value={personId} onChange={(e) => setDraft((d) => ({ ...d, personId: e.target.value }))}>
          {book.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <input className="wspay__input" type="date" aria-label="Day (new hours)" value={draft.date} onChange={(e) => setDraft((d) => ({ ...d, date: e.target.value }))} />
      </div>
      <div className="wspay__row">
        <input className="wspay__input wspay__input--time" type="time" aria-label="Start (new hours)" value={draft.start} onChange={(e) => setDraft((d) => ({ ...d, start: e.target.value }))} />
        <span>to</span>
        <input className="wspay__input wspay__input--time" type="time" aria-label="End (new hours)" value={draft.end} onChange={(e) => setDraft((d) => ({ ...d, end: e.target.value }))} />
        <input className="wspay__input wspay__input--break" aria-label="Break minutes (new hours)" inputMode="numeric" value={draft.breakMinutes} onChange={(e) => setDraft((d) => ({ ...d, breakMinutes: e.target.value }))} />
        <span className="wspay__unit">min break</span>
      </div>
      {roles.length ? (
        <div className="wspay__row">
          <select className="wspay__input" aria-label="Work done (new hours)" value={role} onChange={(e) => setDraft((d) => ({ ...d, role: e.target.value }))}>
            <option value="">Usual rate</option>
            {roles.map((r) => <option key={r.role} value={r.role}>{r.role} ({showMoney(r.cents)})</option>)}
          </select>
        </div>
      ) : null}
      <div className="wspay__row">
        <button type="submit" className="wspay__button" data-step="add-hours">Add hours</button>
        {said ? <small className="wspay__hint">{said}</small> : null}
      </div>
    </form>
  );
}

function MarkPaid({ book, period, sheet, change, onPaid }: { book: PayrollBook; period: PayPeriod; sheet: PaySheet; change: Change; onPaid(on: string): void }): ReactElement {
  const mark = markOf(book, period);
  const [on, setOn] = useState(today());
  if (mark) {
    return (
      <div className="wspay__paid" data-marked={mark.on}>
        <p>Marked paid on {showDay(mark.on)}.{mark.total !== sheet.total ? ` The pay has changed since: it was ${showMoney(mark.total)} then.` : ''}</p>
        <button type="button" className="wspay__link" data-step="unmark" onClick={() => change((b) => unmarkPaid(b, period))}>Not paid after all</button>
      </div>
    );
  }
  return (
    <div className="wspay__paid">
      <div className="wspay__row">
        <input className="wspay__input" type="date" aria-label="Paid on" value={on} onChange={(e) => setOn(e.target.value)} />
        <button type="button" className="wspay__button" data-step="mark-paid" disabled={!isDay(on) || !sheet.rows.length}
          onClick={() => onPaid(on)}>
          Mark paid
        </button>
      </div>
      <p className="wspay__hint">A record only, once you’ve paid through your payroll service or bank. SkimpCode doesn’t pay anyone or move money.</p>
    </div>
  );
}

/** A question about the numbers, or a what-if worked out here (kept only when the owner says so). */
function askAbout(words: string, view: SheetView): { readonly say: string; readonly keep: WhatIf | null } {
  const { book, period, sheet, worked } = view;
  const a = readAsk(words, book.people);
  if (a.kind === 'unknown') return { say: a.say, keep: null };
  if (a.kind === 'explain-total') return { say: explainTotal(sheet), keep: null };
  if (a.kind === 'explain') {
    const row = sheet.rows.find((r) => r.personId === a.personId);
    return { say: row ? explainRow(row, sheet) : 'That person isn’t on the pay list.', keep: null };
  }
  const r = whatIf(a, sheetInput(book, period, worked));
  return 'person' in r ? { say: r.say, keep: r.after !== null ? r : null } : { say: r.say, keep: null };
}

function AskMorf({ ctx, view, change, talk }: {
  ctx: MakerContext; view: SheetView; change: Change; talk(words: string): Promise<{ readonly say: string; readonly keep: WhatIf | null }>;
}): ReactElement {
  const { period } = view;
  const [words, setWords] = useState('');
  const [answer, setAnswer] = useState<{ readonly say: string; readonly keep: WhatIf | null } | null>(null);
  useEffect(() => setAnswer(null), [ctx.scope, period.from]);
  const ask = (e: FormEvent) => {
    e.preventDefault();
    void talk(words).then(setAnswer);
  };
  const keep = (w: WhatIf) => {
    change((b) => ({ ...b, people: b.people.map((p) => (p.id === w.person.id ? { ...p, pay: w.pay, rateFrom: 'typed' } : p)) }));
    setAnswer({ say: `Kept: ${w.person.name} is now on ${rateWords({ pay: w.pay, rate: w.pay.kind === 'hourly' ? w.pay.cents : null, salary: null })}.`, keep: null });
  };
  return (
    <section className="wspay__section" aria-labelledby="wspay-ask">
      <h3 id="wspay-ask" className="wspay__label">Ask SkimpCode</h3>
      <form className="wspay__row" onSubmit={ask}>
        <input className="wspay__input" aria-label="Ask about the pay" placeholder="“Maya made $140 in tips”, “Approve it”, “What if I give Maria a $2 raise?”" value={words} maxLength={300} onChange={(e) => setWords(e.target.value)} />
        <button type="submit" className="wspay__button" data-step="ask" disabled={!words.trim()}>Ask</button>
      </form>
      {answer ? (
        <div className="wspay__answer" data-answer>
          <p role="status">{answer.say}</p>
          {answer.keep ? (
            <>
              <p className="wspay__hint">Worked out here, not saved unless you keep it.</p>
              <div className="wspay__steps">
                <button type="button" className="wspay__button" data-step="keep" onClick={() => keep(answer.keep!)}>Keep it</button>
                <button type="button" className="wspay__button" data-step="forget" onClick={() => setAnswer(null)}>Forget it</button>
              </div>
            </>
          ) : null}
        </div>
      ) : <p className="wspay__hint">Ask why a number is what it is, or try a raise. Worked out on this Mac.</p>}
    </section>
  );
}

registerMaker({
  ...makerOf('payroll'),
  blurb: "Work out pay, see what's in and out",
  icon: Wallet,
  reads: ['staff', 'facts', 'money', 'invoices'],
  outputs: ['save', 'pdf'],
  Panel: PayrollPanel,
  Document: PayrollDocument,
  documentWidth: PAYROLL_DOCUMENT_WIDTH,
});
