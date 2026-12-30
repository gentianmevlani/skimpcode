/**
 * The Schedule maker (owner, 2026-11-15, wave 2): the week's shifts, built on the board. Days across, people down: the
 * business's own staff (its records, its store, the people it gave staff access) or names typed in, its opening hours
 * shaded, and its bookings as a light layer so the busy times show. Shifts are added with a click (or a drag across the
 * hours), moved and stretched by dragging, and every one of those has a key too. Each person's hours add up at the end of
 * the row, and two shifts at once or a shift when the business is closed are said plainly.
 *
 * The panel beside it: Ask Morf ("two people on Saturdays, Maria not on Mondays"), whose changes are shown on the grid
 * for the owner to keep or not; Copy last week, Clear week; the people and opening hours; and Export PDF into the
 * Schedules folder or Add to Calendar, each on the owner's press. Morf never messages staff, and a sample business never
 * adds Calendar events. The rules are in shifts.ts, schedule-words.ts and schedule-flow.ts.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactElement } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';

import { records as businessRecords } from '../../business/businesses';
import { useMakerAsks } from '../maker-talk';
import { StylePicker, TalkBox } from '../maker-kit';
import { makerOf, registerMaker, type MakerContext, type MakerViewProps } from '../makers';
import { addToCalendar, bookingsOfWeek, calendarPlan, exportSchedulePdf, hoursFromRecords, isSampleBusiness, nativeMac, rowsOf, type BusyBlock, type CalendarEvent } from './schedule-flow';
import { brandTone } from '../../lib/business-brand';
import { schedulePageHtml, scheduleLandscape, type SchedulePage } from './schedule-page';
import { announceStaffBoard, postedLine, postedState, postedWhen, staffUpload, withoutPosted, withPosted } from './schedule-post';
import { bookOf, changeBook, setView, useBook, useKnownPeople, useView, viewNow } from './schedule-state';
import { isScheduleStyle, loadScheduleStyle, saveScheduleStyle, SCHEDULE_STYLES, scheduleStyleName, scheduleStyleTick } from './schedule-styles';
import { readScheduleTalk } from './schedule-talk';
import { proposeTalk } from './schedule-real-talk';
import { ASK_EXAMPLES, joinNames, proposalDiff } from './schedule-words';
import {
  addDays, availableOn, breakOf, breakText, clockText, closedOn, copiedWeek, DAY_MINUTES, DAY_NAMES, dayLabel, dayLong, DEFAULT_WEEKLY_LIMIT, displayRange, endOnDay, endsNextDay,
  fieldTime, fromField, holidayClosedDays, hoursOn, hoursText, inWeek, laborForecast, lanesOf, MAX_BREAK, minutesByPerson, minutesOf, overtimeRisk, moneyText, mondayOf, movedShift, newShiftId, newTimeOffId,
  repeatedWeekly, replaceWeek, resizedShift, sameName, shiftProblem, shiftSpanText, shortClock, snap, STEP, TIME_OFF_KINDS, TIME_OFF_WORDS, timeOffOn, timeOffText, todayOf,
  warningsOf, weekdayOf, weekDays, weekLabel, withAvailability, withClosedDays, type DayHours, type Shift, type ScheduleBook, type TimeOffKind, type WeekHours,
} from './shifts';
import { payrollRates, subscribeRates } from './schedule-rates';
import type { ScheduleAct } from './schedule-talk';
import { RoutineShelf } from '../../routines/RoutineShelf';
import { routineInWords, type Act, type Executor } from '../../routines/routines';
import { useRoutines } from '../../routines/use-routines';
import './schedule-maker.css';

/** How wide the week is on the board. */
export const SCHEDULE_DOCUMENT_WIDTH = 1120;
/** One lane of shifts in a cell, in board points. */
const LANE = 28;
const DEFAULT_SHIFT: readonly [number, number] = [9 * 60, 17 * 60];

// ── The week in hand, as both the grid and the panel read it ──────────────────────────────────────────────────────────

function useWeek(ctx: MakerContext) {
  const sample = isSampleBusiness(ctx.sample, ctx.scope);
  const book = useBook(ctx.scope);
  const view = useView(ctx.scope);
  const rec = useSyncExternalStore(businessRecords.subscribe, businessRecords.get, businessRecords.get);
  const known = useKnownPeople(ctx.scope, ctx.store, sample);
  const week = useMemo(() => inWeek(book.shifts, view.monday), [book.shifts, view.monday]);
  const fromRecords = useMemo(() => hoursFromRecords(rec), [rec]);
  const hours: WeekHours | null = book.hours ?? fromRecords;
  const people = useMemo(() => rowsOf(known, book.people, [...week, ...(view.proposal?.shifts ?? [])]), [known, book.people, week, view.proposal]);
  const busy = useMemo(() => bookingsOfWeek(rec, view.monday), [rec, view.monday]);
  const limit = book.weeklyLimit ?? DEFAULT_WEEKLY_LIMIT;
  return { sample, book, view, week, hours, fromRecords, people, known, busy, limit };
}

/** What a week's warnings read from the book besides its shifts: time off, closed days, availability, the weekly limit. */
const warnContext = (book: ScheduleBook, limit: number) => ({ timeOff: book.timeOff, closed: book.closed, availability: book.availability, weeklyLimit: limit });

/** "10p–6a next day", "9a–5p". */
const shortSpan = (s: Shift): string => `${shortClock(s.start)}–${shortClock(s.end)}${endsNextDay(s) ? ' next day' : ''}`;

/** The default shift for a person's day: the opening hours, or 9 to 5. */
const defaultSpan = (hours: WeekHours | null, day: string): readonly [number, number] => {
  const open = hoursOn(hours, day);
  return open ?? DEFAULT_SHIFT;
};

function putShift(scope: string, shift: Shift): boolean {
  if (shiftProblem(shift)) return false;
  return changeBook(scope, (b) => ({ ...b, shifts: [...b.shifts.filter((s) => s.id !== shift.id), shift] }));
}

function removeShift(scope: string, shift: Shift): boolean {
  const before = bookOf(scope).shifts;
  const ok = changeBook(scope, (b) => ({ ...b, shifts: b.shifts.filter((s) => s.id !== shift.id) }));
  if (ok) setView(scope, { selected: null, undo: { label: `${shift.person}'s ${DAY_NAMES[weekdayOf(shift.day)]} shift taken off.`, shifts: before } });
  return ok;
}

// ── The grid on the board ─────────────────────────────────────────────────────────────────────────────────────────────

type Gesture =
  | { readonly kind: 'create'; readonly pointer: number; readonly x: number; readonly y: number; readonly width: number; readonly person: string; readonly day: string; readonly anchor: number; moved: boolean }
  /** `grab`: how far into the shift it was picked up, in minutes, so it keeps that spot under the pointer in any day. */
  | { readonly kind: 'move'; readonly pointer: number; readonly x: number; readonly y: number; readonly width: number; readonly from: Shift; readonly cell: Element; readonly grab: number; moved: boolean }
  | { readonly kind: 'resize'; readonly pointer: number; readonly x: number; readonly y: number; readonly width: number; readonly from: Shift; readonly edge: 'start' | 'end'; moved: boolean };

function ScheduleDocument({ ctx }: MakerViewProps): ReactElement {
  const { book, view, week, hours, people, busy, limit } = useWeek(ctx);
  const ratesTick = useSyncExternalStore(subscribeRates, () => 0, () => 0);
  void ratesTick;
  const root = useRef<HTMLDivElement | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const [draft, setDraft] = useState<Shift | null>(null);
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    if (!focusNext.current) return;
    root.current?.querySelector<HTMLElement>(`[data-shift="${focusNext.current}"]`)?.focus();
    focusNext.current = null;
  });

  const proposal = view.proposal;
  const shown = proposal ? proposal.shifts : week;
  const diff = proposal ? proposalDiff(week, proposal) : null;
  const added = new Set(diff?.added.map((s) => s.id) ?? []);
  const days = weekDays(view.monday);
  const [r0, r1] = displayRange(shown, hours, days);
  const pct = (m: number) => ((Math.max(r0, Math.min(r1, m)) - r0) / (r1 - r0)) * 100;
  const warnings = useMemo(() => warningsOf(shown, hours, warnContext(book, limit)), [shown, hours, book, limit]);
  const rates = payrollRates(ctx.scope);
  const cost = laborForecast(shown, rates.rateOf, { weeklyLimit: limit, overtimeTimes: rates.overtimeTimes });
  const warned = new Set(warnings.flatMap((w) => w.ids));
  const totals = minutesByPerson(shown);
  const live = draft ? [...shown.filter((s) => s.id !== draft.id), draft] : shown;
  const all = [...totals.values()].reduce((a, b) => a + b, 0);
  const name = ctx.businessName || ctx.brand?.name || '';
  const editable = !proposal;

  const select = (id: string | null) => { if (view.selected !== id) setView(ctx.scope, { selected: id }); };
  const commit = (shift: Shift, focus = true) => {
    if (putShift(ctx.scope, shift)) { setView(ctx.scope, { selected: shift.id }); if (focus) focusNext.current = shift.id; }
  };
  const addDefault = (person: string, day: string) => {
    const [start, end] = defaultSpan(hours, day);
    commit({ id: newShiftId(), person, day, start, end, role: '' });
  };

  // Pointer: a click on an empty cell adds a shift; a drag across a cell adds one that long; a shift drags to another
  // time, day or person; its edges stretch it. The pinned document keeps its own pointer: the board neither pans nor
  // selects under it.
  const begin = (e: ReactPointerEvent<HTMLElement>, g: Gesture) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    gesture.current = g;
    // The grid holds the pointer, not the shift: a shift dragged to another day is drawn in that day's cell instead.
    try { root.current?.setPointerCapture?.(e.pointerId); } catch { /* not a live pointer (tests) */ }
  };
  /** The time under the pointer in a day's cell. */
  const timeIn = (cell: Element, clientX: number) => {
    const rect = cell.getBoundingClientRect();
    return r0 + ((clientX - rect.left) / Math.max(1, rect.width)) * (r1 - r0);
  };
  const onCellDown = (e: ReactPointerEvent<HTMLElement>, person: string, day: string) => {
    if (!editable || (e.target as Element).closest('[data-shift], [data-add-shift]')) return;
    const width = Math.max(1, e.currentTarget.getBoundingClientRect().width);
    begin(e, { kind: 'create', pointer: e.pointerId, x: e.clientX, y: e.clientY, width, person, day, anchor: snap(timeIn(e.currentTarget, e.clientX)), moved: false });
  };
  const onShiftDown = (e: ReactPointerEvent<HTMLElement>, s: Shift) => {
    if (!editable) return;
    const edge = (e.target as Element).closest('[data-edge]')?.getAttribute('data-edge');
    const cell = e.currentTarget.closest('[data-cell]') ?? e.currentTarget;
    const common = { pointer: e.pointerId, x: e.clientX, y: e.clientY, width: Math.max(1, cell.getBoundingClientRect().width), from: s, moved: false };
    begin(e, edge === 'start' || edge === 'end' ? { kind: 'resize', edge, ...common } : { kind: 'move', ...common, cell, grab: timeIn(cell, e.clientX) - s.start });
  };
  const onMove = (e: ReactPointerEvent<HTMLElement>) => {
    const g = gesture.current;
    if (!g || e.pointerId !== g.pointer) return;
    const dx = e.clientX - g.x;
    if (!g.moved && Math.abs(dx) < 4 && Math.abs(e.clientY - g.y) < 4) return;
    g.moved = true;
    const delta = snap((dx / g.width) * (r1 - r0));
    if (g.kind === 'create') {
      const other = Math.max(0, Math.min(DAY_MINUTES, g.anchor + delta));
      const start = Math.min(g.anchor, other);
      const end = Math.max(g.anchor, other);
      setDraft({ id: draft?.id ?? newShiftId(), person: g.person, day: g.day, start, end: Math.min(DAY_MINUTES, Math.max(end, start + 2 * STEP)), role: '' });
    } else if (g.kind === 'move') {
      // The day and person under the pointer (the shift's own cell when it is off the grid), at the time under it.
      const hit = document.elementFromPoint?.(e.clientX, e.clientY)?.closest<HTMLElement>('[data-cell]');
      const over = hit && root.current?.contains(hit) ? hit : null;
      const start = snap(timeIn(over ?? g.cell, e.clientX) - g.grab);
      setDraft(movedShift(g.from, start - g.from.start, over ? { person: over.dataset.person, day: over.dataset.day } : {}));
    } else setDraft(resizedShift(g.from, g.edge, delta));
  };
  const onUp = (e: ReactPointerEvent<HTMLElement>, cancel = false) => {
    const g = gesture.current;
    if (!g || e.pointerId !== g.pointer) return;
    gesture.current = null;
    const made = draft;
    setDraft(null);
    if (cancel) return;
    if (g.moved && made) commit(made);
    else if (g.kind === 'create') addDefault(g.person, g.day);
    else { select(g.from.id); focusNext.current = g.from.id; }
  };

  // Keys on a focused shift: the same moves as the pointer.
  const onKey = (e: ReactKeyboardEvent<HTMLElement>, s: Shift) => {
    if (!editable) return;
    const step = e.shiftKey ? 60 : STEP;
    let next: Shift | null = null;
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && e.altKey) {
      const day = addDays(s.day, e.key === 'ArrowLeft' ? -1 : 1);
      if (days.includes(day)) next = { ...s, day };
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') next = movedShift(s, e.key === 'ArrowLeft' ? -step : step);
    else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.altKey) {
      const i = people.findIndex((p) => sameName(p, s.person));
      const person = people[i + (e.key === 'ArrowUp' ? -1 : 1)];
      if (i >= 0 && person) next = { ...s, person };
    } else if (e.key === '-' || e.key === '_') next = resizedShift(s, 'end', -step);
    else if (e.key === '=' || e.key === '+') next = resizedShift(s, 'end', step);
    else if (e.key === 'Delete' || e.key === 'Backspace') removeShift(ctx.scope, s);
    else if (e.key === 'Enter') { select(s.id); setTimeout(() => document.querySelector<HTMLElement>('[data-schedule-edit="start"]')?.focus(), 0); }
    else if (e.key === 'Escape') { select(null); (e.currentTarget as HTMLElement).blur(); }
    else return;
    e.preventDefault();
    e.stopPropagation();
    if (next && (next.start !== s.start || next.end !== s.end || next.day !== s.day || next.person !== s.person)) commit(next);
  };

  const busyOf = (person: string | null, day: string): BusyBlock[] => busy.filter((b) => b.day === day && (person === null || (b.person !== null && sameName(b.person, person))));

  return (
    <div ref={root} className="wssch" data-schedule-document={view.monday} data-proposal={proposal ? '' : undefined} onPointerMove={onMove} onPointerUp={(e) => onUp(e)} onPointerCancel={(e) => onUp(e, true)}>
      <header className="wssch__head">
        <div className="wssch__brand">
          {ctx.brand?.logo ? <img className="wssch__logo" src={ctx.brand.logo} alt={name ? `${name} logo` : 'Logo'} /> : null}
          <div>
            <h2 className="wssch__title">Schedule</h2>
            {name ? <p className="wssch__name">{name}</p> : null}
          </div>
        </div>
        <nav className="wssch__nav" aria-label="Week">
          <button type="button" className="wssch__navbtn" aria-label="Last week" data-step="prev-week" onClick={() => setView(ctx.scope, { monday: addDays(view.monday, -7), selected: null, proposal: null })}><ChevronLeft size={16} aria-hidden="true" /></button>
          <strong className="wssch__week" aria-live="polite">{weekLabel(view.monday)}</strong>
          <button type="button" className="wssch__navbtn" aria-label="Next week" data-step="next-week" onClick={() => setView(ctx.scope, { monday: addDays(view.monday, 7), selected: null, proposal: null })}><ChevronRight size={16} aria-hidden="true" /></button>
          {view.monday !== mondayOf(todayOf()) ? <button type="button" className="wssch__today" data-step="this-week" onClick={() => setView(ctx.scope, { monday: mondayOf(todayOf()), selected: null, proposal: null })}>This week</button> : null}
        </nav>
        <div className="wssch__mode" role="group" aria-label="Show">
          <button type="button" className="wssch__modebtn" aria-pressed={!view.preview} data-step="edit-week" onClick={() => setView(ctx.scope, { preview: false })}>Edit week</button>
          <button type="button" className="wssch__modebtn" aria-pressed={!!view.preview} data-step="preview" onClick={() => setView(ctx.scope, { preview: true, selected: null })}>Preview</button>
        </div>
      </header>
      {view.preview ? <SchedulePreview ctx={ctx} page={{ businessName: name, brand: ctx.brand, monday: view.monday, people, shifts: shown, hours, timeOff: book.timeOff, closed: book.closed }} /> : null}
      {proposal ? <p className="wssch__banner" role="status">SkimpCode’s changes are shown in outline. Keep them or not on the right.</p> : null}

      <div className="wssch__table" hidden={!!view.preview} role="table" aria-label={`Shifts for the week of ${weekLabel(view.monday)}`}>
        <div className="wssch__row wssch__row--head" role="row">
          <span role="columnheader" className="wssch__corner">Staff</span>
          {days.map((d) => {
            const open = hoursOn(hours, d);
            const shut = closedOn(book.closed, d);
            return (
              <span key={d} role="columnheader" className="wssch__day" data-day={d} data-today={d === todayOf() ? '' : undefined} data-closed-day={shut ? shut.name : undefined}>
                <strong>{dayLabel(d)}</strong>
                <small data-opening={d}>{shut ? `Closed: ${shut.name}` : open === null ? 'Closed' : open ? `${shortClock(open[0])}–${shortClock(open[1])}` : ''}</small>
              </span>
            );
          })}
          <span role="columnheader" className="wssch__total">Hours</span>
        </div>

        {busy.length ? (
          <div className="wssch__row wssch__row--busy" role="row" data-bookings="">
            <span role="rowheader" className="wssch__person">Bookings</span>
            {days.map((d) => {
              const mine = busyOf(null, d);
              return (
                <span key={d} role="cell" className="wssch__cell wssch__cell--busy" title={mine.length ? `${mine.length} booking${mine.length === 1 ? '' : 's'}` : undefined}>
                  {mine.map((b, i) => <span key={i} className="wssch__busy" style={{ left: `${pct(b.start)}%`, width: `${Math.max(0.8, pct(b.end) - pct(b.start))}%` }} aria-hidden="true" />)}
                  {mine.length ? <small className="wssch__count">{mine.length}</small> : null}
                </span>
              );
            })}
            <span role="cell" className="wssch__total" />
          </div>
        ) : null}

        {people.map((person) => (
          <div key={person} className="wssch__row" role="row" data-row={person}>
            <span role="rowheader" className="wssch__person" data-person-name={person}>{person}</span>
            {days.map((d) => {
              const open = hoursOn(hours, d);
              const cellShifts = live.filter((s) => s.day === d && sameName(s.person, person));
              const removed = diff ? diff.removed.filter((s) => s.day === d && sameName(s.person, person)) : [];
              const { lanes, count } = lanesOf([...cellShifts, ...removed]);
              const off = timeOffOn(book.timeOff, person, d);
              const can = availableOn(book.availability, person, d);
              return (
                <div
                  key={d}
                  role="cell"
                  className="wssch__cell"
                  data-cell=""
                  data-person={person}
                  data-day={d}
                  data-closed={open === null || closedOn(book.closed, d) ? '' : undefined}
                  data-time-off={off ? off.kind : undefined}
                  data-unavailable={can === null ? '' : undefined}
                  style={{ minHeight: count * LANE + 8 }}
                  onPointerDown={(e) => onCellDown(e, person, d)}
                >
                  {open ? <span className="wssch__open" style={{ left: `${pct(open[0])}%`, width: `${pct(open[1]) - pct(open[0])}%` }} aria-hidden="true" /> : null}
                  {off ? <span className="wssch__off" data-off-label={off.kind}>{TIME_OFF_WORDS[off.kind]}{off.hours ? `, ${hoursText(off.hours * 60)}` : ''}</span> : null}
                  {can === null && !off ? <span className="wssch__off wssch__off--na">Can’t work</span> : null}
                  {busyOf(person, d).map((b, i) => <span key={i} className="wssch__busy wssch__busy--mine" style={{ left: `${pct(b.start)}%`, width: `${Math.max(0.8, pct(b.end) - pct(b.start))}%` }} aria-hidden="true" />)}
                  {removed.map((s) => (
                    <span key={s.id} className="wssch__shift" data-proposed="removed" style={{ left: `${pct(s.start)}%`, width: `${pct(endOnDay(s)) - pct(s.start)}%`, top: 4 + (lanes.get(s.id) ?? 0) * LANE }} aria-label={`Would come off: ${s.person}, ${shiftSpanText(s)}`}>
                      <span className="wssch__time">{shortSpan(s)}</span>
                    </span>
                  ))}
                  {cellShifts.map((s) => {
                    const style = { left: `${pct(s.start)}%`, width: `${Math.max(2, pct(endOnDay(s)) - pct(s.start))}%`, top: 4 + (lanes.get(s.id) ?? 0) * LANE };
                    const pause = breakOf(s) ? breakText(breakOf(s)) : '';
                    const label = `${s.person}, ${dayLong(s.day)}, ${shiftSpanText(s)}${s.role ? `, ${s.role}` : ''}${pause ? `, ${pause}` : ''}`;
                    const inner = (
                      <>
                        <span className="wssch__time">{shortSpan(s)}</span>
                        {s.role || pause ? <span className="wssch__role" data-break={pause || undefined}>{[s.role, pause].filter(Boolean).join(' · ')}</span> : null}
                      </>
                    );
                    if (!editable) return <span key={s.id} className="wssch__shift" data-proposed={added.has(s.id) ? 'added' : 'kept'} data-warn={warned.has(s.id) ? '' : undefined} style={style} aria-label={added.has(s.id) ? `New: ${label}` : label}>{inner}</span>;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        className="wssch__shift"
                        data-shift={s.id}
                        data-selected={view.selected === s.id ? '' : undefined}
                        data-warn={warned.has(s.id) ? '' : undefined}
                        data-dragging={draft?.id === s.id ? '' : undefined}
                        style={style}
                        aria-label={label}
                        aria-pressed={view.selected === s.id}
                        title={`${shiftSpanText(s)}${s.role ? ` · ${s.role}` : ''}${pause ? ` · ${pause}` : ''}`}
                        onPointerDown={(e) => onShiftDown(e, s)}
                        onKeyDown={(e) => onKey(e, s)}
                        onFocus={() => select(s.id)}
                      >
                        <span className="wssch__grip" data-edge="start" aria-hidden="true" />
                        {inner}
                        <span className="wssch__grip wssch__grip--end" data-edge="end" aria-hidden="true" />
                      </button>
                    );
                  })}
                  {editable ? (
                    <button type="button" className="wssch__add" data-add-shift="" aria-label={`Add a shift for ${person} on ${DAY_NAMES[weekdayOf(d)]}`} onClick={() => addDefault(person, d)}>+</button>
                  ) : null}
                </div>
              );
            })}
            <span role="cell" className="wssch__total" data-hours-total={person}>{hoursText(totals.get(person) ?? 0)}</span>
          </div>
        ))}
        {!people.length ? (
          <p className="wssch__empty">No one is on the schedule yet. Add the people who work for you on the right, then click a day to give them a shift.</p>
        ) : null}
      </div>

      <footer className="wssch__foot" hidden={!!view.preview}>
        <p className="wssch__sum">{people.length} {people.length === 1 ? 'person' : 'people'} · {hoursText(all)} this week</p>
        {rates.any && shown.length ? (
          <p className="wssch__cost" data-labor-cost={cost.cents}>
            Labor: <b>{moneyText(cost.cents)}</b> for {hoursText(cost.minutes)}{cost.unknown.length ? ` (no pay rate for ${cost.unknown.join(', ')})` : ''}{cost.byPerson.some((p) => p.overtimeMinutes) ? ', overtime included' : ''}. {days.filter((d) => cost.byDay[d]).map((d) => `${dayLabel(d)} ${moneyText(cost.byDay[d]!.cents)}`).join(' · ')}
          </p>
        ) : null}
        {warnings.length ? (
          <ul className="wssch__warnings" aria-label="Needs a look">
            {warnings.slice(0, 8).map((w, i) => <li key={i} data-warning={w.kind}>{w.say}</li>)}
            {warnings.length > 8 ? <li>And {warnings.length - 8} more.</li> : null}
          </ul>
        ) : null}
      </footer>
    </div>
  );
}

// ── The panel beside the board ────────────────────────────────────────────────────────────────────────────────────────

type Confirm =
  | { readonly kind: 'clear'; readonly count: number }
  | { readonly kind: 'copy'; readonly count: number }
  | { readonly kind: 'calendar'; readonly events: readonly CalendarEvent[] }
  /** A kept routine reached its Post step: it waits for the owner's press. */
  | { readonly kind: 'routine-post'; readonly monday: string };

/** What one step did: whether it worked and what to say; the week it moved to, or that Morf laid out changes. */
type Done = { readonly ok: boolean; readonly say: string; readonly monday?: string; readonly proposed?: boolean };

const SCHEDULE_ACT_KINDS: readonly ScheduleAct['kind'][] = ['week', 'propose', 'keep', 'discard', 'copy', 'style', 'pdf', 'post', 'unpost', 'calendar', 'addHolidays', 'cost', 'overtime', 'open'];
/** A routine's step is one the Schedule maker knows (a routine is data: anything else does not run). */
function isScheduleAct(act: Act): act is Act & ScheduleAct {
  if (!SCHEDULE_ACT_KINDS.includes(act.kind as ScheduleAct['kind'])) return false;
  if (act.kind === 'propose') return typeof act.said === 'string';
  if (act.kind === 'style') return typeof act.style === 'string' && isScheduleStyle(act.style);
  if (act.kind === 'week') return act.which === 'this' || act.which === 'next' || act.which === 'last';
  if (act.kind === 'overtime') return act.hours === null || typeof act.hours === 'number';
  return true;
}

/** The week as it prints, on the board: the business's style, drawn by the page Export PDF prints (schedule-page.ts). */
function SchedulePreview({ ctx, page }: { ctx: MakerContext; page: Omit<SchedulePage, 'style'> }): ReactElement {
  const tick = useSyncExternalStore(scheduleStyleTick.subscribe, scheduleStyleTick.get, scheduleStyleTick.get);
  const style = useMemo(() => loadScheduleStyle(ctx.scope), [ctx.scope, tick]);
  const html = useMemo(() => schedulePageHtml({ ...page, style }), [page, style]);
  return (
    <div className="wssch__preview" data-preview={style} data-landscape={scheduleLandscape(style) ? '' : undefined}>
      <iframe className="wssch__page" title={`The week as it prints, ${scheduleStyleName(style)} style`} sandbox="" srcDoc={html} />
    </div>
  );
}

/** Names the owner said that the schedule doesn't know yet ("Maria 9 to 5 on weekdays"): written with a capital. */
const NOT_NAMES = new Set(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'mon', 'tue', 'tues', 'wed', 'thu', 'thur', 'thurs', 'fri', 'sat', 'sun', 'mondays', 'tuesdays', 'wednesdays', 'thursdays', 'fridays', 'saturdays', 'sundays', 'weekdays', 'weekends', 'weekday', 'weekend', 'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december', 'i', 'morf', 'make', 'build', 'post', 'put', 'add', 'schedule', 'staff', 'next', 'this', 'last', 'week', 'everyone', 'everybody', 'nobody', 'noon', 'am', 'pm', 'and', 'then', 'the', 'please', 'copy', 'keep', 'plan', 'set', 'give', 'have', 'only', 'just', 'two', 'three', 'four', 'one', 'off', 'not', 'on', 'from', 'to', 'at', 'ok', 'okay', 'yes']);
export function namesSaid(words: string, known: readonly string[]): string[] {
  const out: string[] = [];
  for (const m of words.matchAll(/\b([A-Z][a-z'’-]+(?:\s+[A-Z][a-z'’-]+)?)\b/g)) {
    const parts = m[1]!.replace(/['’]s\b/g, '').split(/\s+/).filter((w) => !NOT_NAMES.has(w.toLowerCase()));
    if (!parts.length) continue;
    const name = parts.join(' ');
    const first = parts[0]!.toLowerCase();
    if ([...known, ...out].some((k) => sameName(k, name) || k.toLowerCase().split(/\s+/)[0] === first)) continue;
    out.push(name);
  }
  return out;
}

const SCHEDULE_EXAMPLES = ['Ana 9 to 5 on weekdays', 'Maya’s off Friday', 'give everyone a 30 minute break', 'what does this week cost?', 'copy last week', 'post it to the staff board'];
const DIDNT_FOLLOW_TALK = 'I didn’t follow that. Try “Ana 9 to 5 on weekdays”, “two people on Saturdays”, “copy last week”, “use the poster style” or “post it to the staff board”.';

function SchedulePanel({ ctx }: MakerViewProps): ReactElement {
  const w = useWeek(ctx);
  const { sample, book, view, week, hours, people } = w;
  const [said, setSaid] = useState<string | null>(null);
  const [morf, setMorf] = useState<string | null>(null);
  const [talking, setTalking] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const styleTick = useSyncExternalStore(scheduleStyleTick.subscribe, scheduleStyleTick.get, scheduleStyleTick.get);
  const style = useMemo(() => loadScheduleStyle(ctx.scope), [ctx.scope, styleTick]);
  const selected = view.selected ? week.find((s) => s.id === view.selected) ?? null : null;
  const totals = minutesByPerson(week);
  const posted = postedState(book, view.monday, week);
  const upload = useSyncExternalStore(staffUpload.subscribe, staffUpload.get, staffUpload.get);
  // What Morf's words read at each step: the book and the view as they are then, not as this render had them.
  const known = useRef(w.known);
  known.current = w.known;
  const fromRecords = useRef(w.fromRecords);
  fromRecords.current = w.fromRecords;
  const pageOf = (monday: string): SchedulePage => {
    const b = bookOf(ctx.scope);
    const shifts = inWeek(b.shifts, monday);
    return { businessName: ctx.businessName || ctx.brand?.name || '', brand: ctx.brand, monday, people: rowsOf(known.current, b.people, shifts), shifts, hours: b.hours ?? fromRecords.current, style: loadScheduleStyle(ctx.scope), timeOff: b.timeOff, closed: b.closed };
  };

  // Watch once, then do it (src/routines): the owner's steps on a week, offered back as a routine for the next week.
  const actRef = useRef<(a: ScheduleAct) => Promise<Done>>(async () => ({ ok: false, say: '' }));
  const postAsk = useRef<((go: boolean) => void) | null>(null);
  const executor = useMemo<Executor>(() => ({
    run: (act: Act) => (isScheduleAct(act) ? actRef.current(act) : Promise.resolve({ ok: false, say: 'SkimpCode doesn’t know that step.' })),
    confirm: (act: Act) => new Promise<boolean>((resolve) => {
      if (act.kind !== 'post') { resolve(true); return; }
      postAsk.current?.(false);
      postAsk.current = (go) => { postAsk.current = null; setConfirm(null); resolve(go); };
      setConfirm({ kind: 'routine-post', monday: viewNow(ctx.scope).monday });
    }),
  }), [ctx.scope]);
  const routines = useRoutines(ctx.scope, 'schedule', executor);
  const { begin, saw } = routines;
  /** A week opened: what the owner does on it now is watched afresh. */
  const opened = useRef<string | null>(null);
  useEffect(() => { if (opened.current !== view.monday) { opened.current = view.monday; begin({ inputs: {} }); } }, [view.monday, begin]);
  const did = (act: ScheduleAct) => saw(act as Act);

  const keep = (label: string, change: () => boolean) => {
    const before = bookOf(ctx.scope).shifts;
    if (!change()) { setSaid("That couldn't be kept on this Mac. Try again."); return false; }
    setView(ctx.scope, { undo: { label, shifts: before } });
    setSaid(label);
    return true;
  };

  const keepProposal = (): string | null => {
    const { proposal: p, monday } = viewNow(ctx.scope);
    if (!p) return null;
    const line = p.added || p.removed ? `Kept SkimpCode's changes: ${p.added} added, ${p.removed} taken off.` : `Kept: ${p.lines[0] ?? 'SkimpCode’s changes.'}`;
    const later = p.later ?? [];
    if (!keep(line, () => changeBook(ctx.scope, (b) => ({
      ...b,
      shifts: [...replaceWeek(b.shifts, monday, p.shifts), ...later.filter((x) => !b.shifts.some((s) => s.id === x.id))],
      ...(p.book?.timeOff ? { timeOff: p.book.timeOff } : {}),
      ...(p.book?.availability ? { availability: p.book.availability } : {}),
    })))) return "That couldn't be kept on this Mac. Try again.";
    setView(ctx.scope, { proposal: null });
    return line;
  };

  const copy = (force = false): Done => {
    const { monday } = viewNow(ctx.scope);
    const lastWeek = addDays(monday, -7);
    const all = bookOf(ctx.scope).shifts;
    const from = inWeek(all, lastWeek);
    const now = inWeek(all, monday);
    if (!from.length) { setSaid('Last week has no shifts to copy.'); return { ok: false, say: 'Last week has no shifts to copy.' }; }
    if (now.length && !force) { setConfirm({ kind: 'copy', count: now.length }); return { ok: false, say: `This week already has ${now.length} shift${now.length === 1 ? '' : 's'}. Press Copy last week to put last week's in their place.` }; }
    setConfirm(null);
    const line = `Copied ${from.length} shift${from.length === 1 ? '' : 's'} from last week.`;
    const ok = keep(line, () => changeBook(ctx.scope, (b) => ({ ...b, shifts: replaceWeek(b.shifts, monday, copiedWeek(b.shifts, lastWeek, monday)) })));
    return { ok, say: ok ? line : "That couldn't be kept on this Mac. Try again." };
  };
  const clear = (force = false) => {
    if (!week.length) { setSaid('This week has no shifts.'); return; }
    if (!force) { setConfirm({ kind: 'clear', count: week.length }); return; }
    setConfirm(null);
    if (keep(`Cleared ${week.length} shift${week.length === 1 ? '' : 's'} from this week.`, () => changeBook(ctx.scope, (b) => ({ ...b, shifts: replaceWeek(b.shifts, view.monday, []) })))) setView(ctx.scope, { selected: null });
  };
  const undo = () => {
    const u = view.undo;
    if (!u || !changeBook(ctx.scope, (b) => ({ ...b, shifts: [...u.shifts] }))) return;
    setView(ctx.scope, { undo: null, selected: null });
    setSaid('Undone.');
  };

  const exportPdf = async (monday = view.monday): Promise<Done> => {
    if (busy) return { ok: false, say: '' };
    setBusy('pdf');
    setSaid(null);
    const r = await exportSchedulePdf(ctx.scope, pageOf(monday));
    setBusy(null);
    const line = r.ok ? `Saved ${r.name} in your Schedules folder.` : r.say;
    setSaid(line);
    return { ok: r.ok, say: line };
  };
  const askCalendar = (monday = view.monday): Done => {
    setConfirm(null);
    const plan = calendarPlan(inWeek(bookOf(ctx.scope).shifts, monday), ctx.businessName, sample, nativeMac());
    if (!plan.ok) { setSaid(plan.say); return { ok: false, say: plan.say }; }
    setSaid(null);
    setConfirm({ kind: 'calendar', events: plan.events });
    return { ok: true, say: `Press Add to put ${plan.events.length} shift${plan.events.length === 1 ? '' : 's'} on your Calendar.` };
  };
  const addCalendar = async (events: readonly CalendarEvent[]) => {
    if (busy) return;
    setBusy('calendar');
    setConfirm(null);
    const r = await addToCalendar(events, sample, nativeMac());
    setBusy(null);
    setSaid(r.say);
    if (r.added) { ctx.say(r.say); did({ kind: 'calendar' }); }
  };

  // The staff board: the week as it is now, posted for the staff (schedule-post.ts).
  const post = (monday = view.monday): Done => {
    if (sample) return { ok: false, say: 'This is a sample business, so its schedule isn’t posted to a staff board.' };
    const shifts = inWeek(bookOf(ctx.scope).shifts, monday);
    if (!shifts.length) return { ok: false, say: 'Put someone on the week first, then post it.' };
    if (!changeBook(ctx.scope, (b) => withPosted(b, monday, shifts))) return { ok: false, say: "That couldn't be kept on this Mac. Try again." };
    announceStaffBoard();
    // Sent a moment later (staff/staff-sync.ts), so not "your staff see it" yet: the panel's posted line follows the send.
    return { ok: true, say: `Posted the week of ${weekLabel(monday)} to the staff board. It goes to your staff page and their phones in a moment.` };
  };
  const takeDown = (monday = view.monday): Done => {
    if (!bookOf(ctx.scope).posted?.[monday]) return { ok: false, say: `The week of ${weekLabel(monday)} isn’t on the staff board.` };
    if (!changeBook(ctx.scope, (b) => withoutPosted(b, monday))) return { ok: false, say: "That couldn't be kept on this Mac. Try again." };
    announceStaffBoard();
    return { ok: true, say: `Took the week of ${weekLabel(monday)} off the staff board.` };
  };
  /** Closed on the US federal holidays of the open week's year (the days already closed keep their names). */
  const addHolidays = (monday = view.monday): Done => {
    const year = Number(monday.slice(0, 4));
    const before = bookOf(ctx.scope).closed?.length ?? 0;
    if (!changeBook(ctx.scope, (b) => ({ ...b, closed: withClosedDays(b.closed, holidayClosedDays(year)) }))) return { ok: false, say: "That couldn't be kept on this Mac. Try again." };
    const added = (bookOf(ctx.scope).closed?.length ?? 0) - before;
    return { ok: true, say: added ? `Added ${added} US holiday${added === 1 ? '' : 's'} for ${year} as closed days.` : `The ${year} US holidays are already closed days.` };
  };

  /** "This week costs about $3,540 for 212 h." — from Payroll's rates, or what it would take to say. */
  const costWords = (monday: string): string => {
    const b = bookOf(ctx.scope);
    const shifts = inWeek(b.shifts, monday);
    const rates = payrollRates(ctx.scope);
    const f = laborForecast(shifts, rates.rateOf, { weeklyLimit: b.weeklyLimit ?? DEFAULT_WEEKLY_LIMIT, overtimeTimes: rates.overtimeTimes });
    if (!shifts.length) return 'This week has no shifts yet, so it costs nothing.';
    if (!rates.any) return `This week has ${hoursText(f.minutes)} on it. Add pay rates in Payroll and I’ll tell you what it costs.`;
    const ot = f.byPerson.some((p) => p.overtimeMinutes) ? ', overtime included' : '';
    return `This week costs about ${moneyText(f.cents)} for ${hoursText(f.minutes)}${ot}.${f.unknown.length ? ` ${joinNames(f.unknown)} ${f.unknown.length === 1 ? 'has' : 'have'} no pay rate yet.` : ''}`;
  };
  /** "Maria's down for 45 h, over 40." */
  const overtimeWords = (monday: string, hours: number | null): string => {
    const b = bookOf(ctx.scope);
    const limit = hours ?? b.weeklyLimit ?? DEFAULT_WEEKLY_LIMIT;
    const over = overtimeRisk(inWeek(b.shifts, monday), limit);
    if (!over.length) return `Nobody is over ${limit} h this week.`;
    return `${joinNames(over.map((o) => `${o.person} (${hoursText(o.minutes)})`))} ${over.length === 1 ? 'is' : 'are'} over ${limit} h this week.`;
  };

  /** One step, on the week open now (or `monday`), as the owner's words or buttons do it. Routines run through this too. */
  const runAct = async (a: ScheduleAct, monday: string = viewNow(ctx.scope).monday, words = ''): Promise<Done> => {
    switch (a.kind) {
      case 'open': return { ok: true, say: '' };
      case 'week': {
        const base = mondayOf(todayOf());
        const next = a.which === 'this' ? base : addDays(base, a.which === 'next' ? 7 : -7);
        setView(ctx.scope, { monday: next, selected: null, proposal: null });
        return { ok: true, say: `The week of ${weekLabel(next)}.`, monday: next };
      }
      case 'copy': return copy();
      case 'propose': {
        const page = pageOf(monday);
        const names = [...page.people, ...namesSaid(words || a.said, page.people)];
        const b = bookOf(ctx.scope);
        const r = proposeTalk(a.said, { monday, shifts: page.shifts, people: names, hours: page.hours, timeOff: b.timeOff, availability: b.availability, all: b.shifts });
        if (!r.ok) return { ok: false, say: r.say };
        setConfirm(null);
        setView(ctx.scope, { proposal: r.proposal, selected: null, preview: false });
        return { ok: true, say: `${r.proposal.lines.slice(0, 4).join(' ')}${r.proposal.lines.length > 4 ? ` And ${r.proposal.lines.length - 4} more.` : ''}`, proposed: true };
      }
      case 'keep': { const k = keepProposal(); return k ? { ok: !k.startsWith('That'), say: k } : { ok: false, say: 'There are no changes waiting to keep.' }; }
      case 'discard': setView(ctx.scope, { proposal: null }); return { ok: true, say: 'Nothing changed.' };
      case 'style': saveScheduleStyle(ctx.scope, a.style); setView(ctx.scope, { preview: true, selected: null }); return { ok: true, say: `Here it is in the ${scheduleStyleName(a.style)} style. Export PDF prints it this way.` };
      case 'pdf': return exportPdf(monday);
      case 'calendar': return askCalendar(monday);
      case 'addHolidays': return addHolidays(monday);
      case 'cost': return { ok: true, say: costWords(monday) };
      case 'overtime': return { ok: true, say: overtimeWords(monday, a.hours) };
      case 'post': {
        // Told to post what Morf just laid out: his changes are kept first, and can be undone.
        const k = viewNow(ctx.scope).proposal ? keepProposal() : null;
        const r = post(monday);
        return { ok: r.ok, say: k ? `${k} ${r.say}` : r.say };
      }
      case 'unpost': return takeDown(monday);
    }
  };
  actRef.current = (a) => runAct(a);

  /** Morf's words, step by step: the week, the changes (shown to keep), the style, the PDF, the staff board. */
  const talk = async (words: string): Promise<boolean> => {
    // A kept routine, by name or "like last time": run on the week the words name, or the one open.
    const hit = routineInWords(words, routines.routines, 'schedule');
    if (hit) {
      const wk = readScheduleTalk(words).find((a) => a.kind === 'week');
      if (wk) await runAct(wk);
      const report = await routines.run(hit.routine, hit.values);
      const line = [...report.said, ...(report.stopped ? [report.stopped] : [])].join(' ') || (report.ok ? 'Done.' : 'That didn’t run.');
      setMorf(line);
      ctx.say(line);
      return report.ok;
    }
    const acts = readScheduleTalk(words);
    if (!acts.length) { setMorf(DIDNT_FOLLOW_TALK); return false; }
    setTalking(true);
    const lines: string[] = [];
    let monday = viewNow(ctx.scope).monday;
    let proposed = false;
    try {
      for (const a of acts) {
        if (a.kind === 'open') continue;
        const r = await runAct(a, monday, words);
        if (r.monday) { monday = r.monday; begin({ inputs: {} }); opened.current = monday; }
        if (r.proposed) proposed = true;
        if (r.say) lines.push(r.say);
        if (r.ok && a.kind !== 'week' && a.kind !== 'cost' && a.kind !== 'overtime') did(a);
      }
      if (proposed && !acts.some((a) => a.kind === 'keep' || a.kind === 'post')) lines.push('Keep them or not on the right.');
    } finally {
      setTalking(false);
    }
    const line = lines.join(' ');
    setMorf(line);
    if (line) ctx.say(line);
    // The words stay in the box while Morf's changes wait, so they can be asked again.
    return !proposed;
  };
  useMakerAsks('schedule', (words) => void talk(words));

  return (
    <div className="wsmk wssch-panel" data-maker-panel="schedule">
      <header className="wsmk__head">
        <h2 className="wsmk__title">Schedule</h2>
        <p className="wsmk__hint">Week of {weekLabel(view.monday)} · {week.length} shift{week.length === 1 ? '' : 's'}</p>
        {sample ? <p className="wsmk__note">A sample business with made-up staff: you can build and save a schedule here, but nothing is added to your Calendar or posted for staff.</p> : null}
      </header>

      <RoutineShelf api={routines} />

      <TalkBox placeholder="“Ana 9 to 5 on weekdays, Maria not on Mondays”" examples={SCHEDULE_EXAMPLES} said={morf} busy={talking} onTalk={talk} />

      {/* Keep / Don't keep put away SkimpCode's "Keep them or not on the right." too; what was done shows below (real app, 2026-11-17). */}
      {view.proposal ? (
        <section className="wsmk__confirm" aria-labelledby="wssch-proposal" data-proposal-panel="">
          <p id="wssch-proposal"><strong>SkimpCode’s changes</strong> for “{view.proposal.said}”</p>
          <ul className="wssch-panel__lines">{view.proposal.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
          <div className="wsmk__confirm-actions">
            <button type="button" className="wsmk__button wsmk__button--primary" data-step="keep" onClick={() => { if (keepProposal()) did({ kind: 'keep' }); setMorf(null); }}>Keep these changes</button>
            <button type="button" className="wsmk__button" data-step="discard" onClick={() => { setView(ctx.scope, { proposal: null }); setSaid('Nothing changed.'); setMorf(null); }}>Don’t keep</button>
          </div>
        </section>
      ) : null}

      <section className="wsmk__section wssch-post" aria-labelledby="wssch-post" data-posted={posted.state}>
        <h3 id="wssch-post" className="wsmk__label">Staff board</h3>
        <p className="wsmk__hint">
          {posted.state === 'none' ? 'Not posted. Post it and your staff see this week on the staff page and in SkimpCode on their phones.'
            : posted.state === 'posted' ? postedLine(posted.at!, upload)
              : `${postedWhen(posted.at!)}, and changed since. Your staff still see the week as it was then.`}
        </p>
        <div className="wsmk__steps">
          <button type="button" className="wsmk__button wsmk__button--primary" data-step="post" disabled={sample || !!view.proposal || !week.length || posted.state === 'posted'} onClick={() => { const r = post(); setSaid(r.say); ctx.say(r.say); if (r.ok) did({ kind: 'post' }); }}>
            {posted.state === 'changed' ? 'Post the changes' : posted.state === 'posted' ? 'Posted' : 'Post to staff board'}
          </button>
          {posted.state !== 'none' ? <button type="button" className="wsmk__link" data-step="unpost" onClick={() => { const r = takeDown(); setSaid(r.say); if (r.ok) did({ kind: 'unpost' }); }}>Take it down</button> : null}
        </div>
      </section>

      {!view.proposal ? (selected ? <ShiftEditor key={`${selected.id}:${selected.person}:${selected.day}:${selected.start}:${selected.end}:${selected.role}:${breakOf(selected)}`} ctx={ctx} shift={selected} people={people} days={weekDays(view.monday)} /> : <AddShift ctx={ctx} people={people} days={weekDays(view.monday)} hours={hours} />) : null}

      <PeopleSection ctx={ctx} people={people} typed={book.people} totals={totals} />

      <section className="wsmk__section" aria-labelledby="wssch-week">
        <h3 id="wssch-week" className="wsmk__label">This week</h3>
        <div className="wsmk__steps">
          <button type="button" className="wsmk__button" data-step="copy" disabled={!!view.proposal} onClick={() => { if (copy().ok) did({ kind: 'copy' }); }}>Copy last week</button>
          <button type="button" className="wsmk__button" data-step="clear" disabled={!!view.proposal} onClick={() => clear()}>Clear week</button>
        </div>
      </section>

      {/* Talk first: these show only once there is something in them (said to SkimpCode, or kept), never as empty forms. */}
      {book.timeOff?.length ? <TimeOffSection ctx={ctx} people={people} book={book} monday={view.monday} /> : null}
      {book.closed?.length ? <ClosedDaysSection ctx={ctx} book={book} monday={view.monday} onHolidays={() => { const r = addHolidays(); setSaid(r.say); if (r.ok) did({ kind: 'addHolidays' }); }} /> : null}
      {book.availability?.length ? <AvailabilitySection ctx={ctx} people={people} book={book} /> : null}
      {payrollRates(ctx.scope).any ? <CostSection ctx={ctx} limit={w.limit} setByOwner={book.weeklyLimit !== undefined} /> : null}

      <StylePicker title="Printed style" kind="schedule" styles={SCHEDULE_STYLES} value={style} accent={ctx.brand?.accent ? brandTone(ctx.brand.accent, 'light').fill : null} onPick={(id) => { if (isScheduleStyle(id)) { saveScheduleStyle(ctx.scope, id); setView(ctx.scope, { preview: true, selected: null }); did({ kind: 'style', style: id }); } }} />

      <HoursSection ctx={ctx} hours={hours} fromRecords={w.fromRecords} setByOwner={book.hours !== null} />

      <section className="wsmk__section" aria-labelledby="wssch-share">
        <h3 id="wssch-share" className="wsmk__label">Share</h3>
        <div className="wsmk__steps">
          <button type="button" className="wsmk__button" data-step="pdf" disabled={busy !== null} onClick={() => void exportPdf().then((r) => { if (r.ok) did({ kind: 'pdf' }); })}>{busy === 'pdf' ? 'Saving…' : 'Export PDF'}</button>
          <button type="button" className="wsmk__button" data-step="calendar" disabled={busy !== null || !!view.proposal} onClick={() => askCalendar()}>
            <CalendarDays size={13} aria-hidden="true" /> {busy === 'calendar' ? 'Adding…' : 'Add to Calendar…'}
          </button>
        </div>
        <p className="wsmk__hint">The PDF goes in this business’s Schedules folder, in the {scheduleStyleName(style)} style.</p>
      </section>

      {confirm ? (
        <div className="wsmk__confirm" role="alertdialog" aria-modal="false" aria-labelledby="wssch-confirm" data-confirm={confirm.kind}>
          <p id="wssch-confirm">
            {confirm.kind === 'clear' ? `Take all ${confirm.count} shifts off this week?`
              : confirm.kind === 'copy' ? `This week already has ${confirm.count} shift${confirm.count === 1 ? '' : 's'}. Copying last week puts its shifts in their place.`
                : confirm.kind === 'routine-post' ? `Post the week of ${weekLabel(confirm.monday)} to the staff board? Your staff will see it.`
                  : `Add ${confirm.events.length} shift${confirm.events.length === 1 ? '' : 's'} to your Calendar? Your Mac asks you about each one before it is added.`}
          </p>
          <div className="wsmk__confirm-actions">
            <button
              type="button"
              className="wsmk__button wsmk__button--primary"
              data-step="confirm"
              disabled={busy !== null}
              onClick={() => (confirm.kind === 'clear' ? clear(true) : confirm.kind === 'copy' ? void (copy(true).ok && did({ kind: 'copy' })) : confirm.kind === 'routine-post' ? postAsk.current?.(true) : void addCalendar(confirm.events))}
            >
              {confirm.kind === 'clear' ? 'Clear week' : confirm.kind === 'copy' ? 'Copy last week' : confirm.kind === 'routine-post' ? 'Post to staff board' : `Add ${confirm.events.length} to Calendar`}
            </button>
            <button type="button" className="wsmk__button" data-step="cancel" onClick={() => { if (confirm.kind === 'routine-post') postAsk.current?.(false); else setConfirm(null); }}>Cancel</button>
          </div>
        </div>
      ) : null}

      {said || view.undo ? (
        <p className="wsmk__said" role="status">
          {said ?? view.undo?.label}
          {view.undo ? <> <button type="button" className="wsmk__link" data-step="undo" onClick={undo}>Undo</button></> : null}
        </p>
      ) : null}
    </div>
  );
}

/** A shift with the form's times: the end before the start ends the next day; the break as picked. */
function timedShift(shift: Shift, f: { readonly person?: string; readonly day?: string; readonly start: number | null; readonly end: number | null; readonly role: string; readonly breakMinutes: number }): Shift {
  const { overnight: _o, breakMinutes: _b, ...rest } = shift;
  const start = f.start ?? -1;
  const end = f.end ?? -1;
  return {
    ...rest, person: f.person ?? shift.person, day: f.day ?? shift.day, start, end, role: f.role.trim().slice(0, 80),
    ...(end >= 0 && start >= 0 && end < start ? { overnight: true as const } : {}),
    ...(f.breakMinutes > 0 ? { breakMinutes: f.breakMinutes } : {}),
  };
}

const BREAKS = [0, 15, 30, 45, 60, 90, 120];
/** The unpaid break: none, or 15 minutes to 2 hours (a break kept at another length stays a choice). */
function BreakField({ value, onChange }: { value: number; onChange: (v: number) => void }): ReactElement {
  const options = BREAKS.includes(value) || value > MAX_BREAK ? BREAKS : [...BREAKS, value].sort((a, b) => a - b);
  return (
    <label className="wsmk__field"><span>Unpaid break</span>
      <select className="wsmk__input" data-schedule-edit="break" value={value} onChange={(e) => onChange(Number(e.target.value))}>
        {options.map((m) => <option key={m} value={m}>{m ? breakText(m).replace(' break', '') : 'No break'}</option>)}
      </select>
    </label>
  );
}

const KEYS_HINT = 'On the week: ← → move it 15 minutes (with ⇧, an hour); ⌥← ⌥→ another day; ⌥↑ ⌥↓ another person; − and = shorter or longer; Delete takes it off.';

function ShiftEditor({ ctx, shift, people, days }: { ctx: MakerContext; shift: Shift; people: readonly string[]; days: readonly string[] }): ReactElement {
  const [person, setPerson] = useState(shift.person);
  const [day, setDay] = useState(shift.day);
  const [start, setStart] = useState(fieldTime(shift.start));
  const [end, setEnd] = useState(fieldTime(shift.end));
  const [role, setRole] = useState(shift.role);
  const [pause, setPause] = useState(breakOf(shift));
  const [problem, setProblem] = useState<string | null>(null);
  const [repeating, setRepeating] = useState(false);
  const [until, setUntil] = useState(() => addDays(shift.day, 28));
  const repeatIt = () => {
    if (!until || until <= shift.day) { setProblem('Pick a day after this one.'); return; }
    const all = bookOf(ctx.scope).shifts;
    const copies = repeatedWeekly(shift, until).slice(1).filter((c) => !all.some((x) => x.day === c.day && sameName(x.person, c.person) && x.start === c.start));
    if (!copies.length) { setProblem('Those weeks already have this shift.'); return; }
    if (!changeBook(ctx.scope, (b) => ({ ...b, shifts: [...b.shifts, ...copies] }))) { setProblem("That couldn't be kept on this Mac."); return; }
    setRepeating(false);
    setProblem(`Repeats every week through ${dayLong(copies[copies.length - 1]!.day)}: ${copies.length} more.`);
  };
  const a0 = fromField(start);
  const b0 = fromField(end, true);
  const save = (e: FormEvent) => {
    e.preventDefault();
    const a = fromField(start);
    const b = fromField(end, true);
    const next = timedShift(shift, { person, day, start: a, end: b, role, breakMinutes: pause });
    const why = a === null || b === null ? 'Give it a start and an end.' : shiftProblem(next);
    if (why) { setProblem(why); return; }
    if (!putShift(ctx.scope, next)) { setProblem("That couldn't be kept on this Mac."); return; }
    setProblem(null);
  };
  return (
    <section className="wsmk__section" aria-labelledby="wssch-edit" data-shift-editor={shift.id}>
      <h3 id="wssch-edit" className="wsmk__label">This shift</h3>
      <form className="wssch-panel__form" onSubmit={save}>
        <label className="wsmk__field"><span>Who</span>
          <select className="wsmk__input" value={person} onChange={(e) => setPerson(e.target.value)}>{people.map((p) => <option key={p} value={p}>{p}</option>)}</select>
        </label>
        <label className="wsmk__field"><span>Day</span>
          <select className="wsmk__input" value={day} onChange={(e) => setDay(e.target.value)}>{days.map((d) => <option key={d} value={d}>{dayLong(d)}</option>)}</select>
        </label>
        <div className="wssch-panel__times">
          <label className="wsmk__field"><span>Starts</span><input className="wsmk__input" type="time" step={STEP * 60} data-schedule-edit="start" value={start} onChange={(e) => setStart(e.target.value)} /></label>
          <label className="wsmk__field"><span>Ends</span><input className="wsmk__input" type="time" step={STEP * 60} data-schedule-edit="end" value={end} onChange={(e) => setEnd(e.target.value)} /></label>
        </div>
        {a0 !== null && b0 !== null && b0 < a0 ? <p className="wsmk__hint" data-overnight="">Ends the next day.</p> : null}
        <BreakField value={pause} onChange={setPause} />
        <label className="wsmk__field"><span>Role or note</span><input className="wsmk__input" data-schedule-edit="role" value={role} maxLength={80} placeholder="Front counter, opens…" onChange={(e) => setRole(e.target.value)} /></label>
        <div className="wsmk__steps">
          <button type="submit" className="wsmk__button wsmk__button--primary" data-step="save-shift">Save</button>
          <button type="button" className="wsmk__button" data-step="delete-shift" onClick={() => removeShift(ctx.scope, shift)}>Take off</button>
          {!repeating ? <button type="button" className="wsmk__link" data-step="repeat-shift" onClick={() => setRepeating(true)}>Repeat weekly…</button> : null}
          <button type="button" className="wsmk__link" data-step="done" onClick={() => setView(ctx.scope, { selected: null })}>Done</button>
        </div>
        {repeating ? (
          <div className="wssch-panel__times" data-repeat-form="">
            <label className="wsmk__field"><span>Every week until</span><input className="wsmk__input" type="date" aria-label="Repeat until" value={until} min={shift.day} onChange={(e) => setUntil(e.target.value)} /></label>
            <button type="button" className="wsmk__button" data-step="repeat-confirm" onClick={repeatIt}>Repeat</button>
          </div>
        ) : null}
        {problem ? <p className="wsmk__said" role="status">{problem}</p> : null}
        <p className="wsmk__hint">{shiftSpanText(shift)}{breakOf(shift) ? `, ${breakText(breakOf(shift))}` : ''}: {hoursText(minutesOf(shift))} paid. {KEYS_HINT}</p>
      </form>
    </section>
  );
}

function AddShift({ ctx, people, days, hours }: { ctx: MakerContext; people: readonly string[]; days: readonly string[]; hours: WeekHours | null }): ReactElement {
  const [person, setPerson] = useState('');
  const [day, setDay] = useState(days[0]!);
  const span = defaultSpan(hours, day);
  const [times, setTimes] = useState<{ start: string; end: string } | null>(null);
  const [role, setRole] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => { if (!days.includes(day)) setDay(days[0]!); }, [days, day]);
  const who = person || people[0] || '';
  const start = times?.start ?? fieldTime(span[0]);
  const end = times?.end ?? fieldTime(span[1]);
  const add = (e: FormEvent) => {
    e.preventDefault();
    const a = fromField(start);
    const b = fromField(end, true);
    const shift = timedShift({ id: newShiftId(), person: who, day, start: 0, end: 0, role: '' }, { start: a, end: b, role, breakMinutes: 0 });
    const why = !who ? 'Add a person first.' : a === null || b === null ? 'Give it a start and an end.' : shiftProblem(shift);
    if (why) { setProblem(why); return; }
    if (!putShift(ctx.scope, shift)) { setProblem("That couldn't be kept on this Mac."); return; }
    setProblem(null);
    setRole('');
    setView(ctx.scope, { selected: shift.id });
  };
  return (
    <section className="wsmk__section" aria-labelledby="wssch-add">
      <h3 id="wssch-add" className="wsmk__label">Add a shift</h3>
      <form className="wssch-panel__form" onSubmit={add} data-add-form="">
        <div className="wssch-panel__times">
          <label className="wsmk__field"><span>Who</span>
            <select className="wsmk__input" value={who} disabled={!people.length} onChange={(e) => setPerson(e.target.value)}>
              {people.length ? people.map((p) => <option key={p} value={p}>{p}</option>) : <option value="">Add people below</option>}
            </select>
          </label>
          <label className="wsmk__field"><span>Day</span>
            <select className="wsmk__input" value={day} onChange={(e) => { setDay(e.target.value); setTimes(null); }}>{days.map((d) => <option key={d} value={d}>{DAY_NAMES[weekdayOf(d)]}</option>)}</select>
          </label>
        </div>
        <div className="wssch-panel__times">
          <label className="wsmk__field"><span>Starts</span><input className="wsmk__input" type="time" step={STEP * 60} aria-label="Starts" value={start} onChange={(e) => setTimes({ start: e.target.value, end })} /></label>
          <label className="wsmk__field"><span>Ends</span><input className="wsmk__input" type="time" step={STEP * 60} aria-label="Ends" value={end} onChange={(e) => setTimes({ start, end: e.target.value })} /></label>
        </div>
        {fromField(start) !== null && fromField(end, true) !== null && fromField(end, true)! < fromField(start)! ? <p className="wsmk__hint" data-overnight="">Ends the next day.</p> : null}
        <label className="wsmk__field"><span>Role or note</span><input className="wsmk__input" value={role} maxLength={80} placeholder="Optional" onChange={(e) => setRole(e.target.value)} /></label>
        <div className="wsmk__steps"><button type="submit" className="wsmk__button" data-step="add-shift" disabled={!people.length}>Add shift</button></div>
        {problem ? <p className="wsmk__said" role="status">{problem}</p> : null}
        <p className="wsmk__hint">Or click a day on the week to add one, and drag it to change it.</p>
      </form>
    </section>
  );
}

function PeopleSection({ ctx, people, typed, totals }: { ctx: MakerContext; people: readonly string[]; typed: readonly string[]; totals: ReadonlyMap<string, number> }): ReactElement {
  const [name, setName] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const add = (e: FormEvent) => {
    e.preventDefault();
    const n = name.trim().replace(/\s+/g, ' ').slice(0, 80);
    if (!n) return;
    if (people.some((p) => sameName(p, n))) { setProblem(`${n} is already on the schedule.`); return; }
    if (!changeBook(ctx.scope, (b) => ({ ...b, people: [...b.people, n] }))) { setProblem("That couldn't be kept on this Mac."); return; }
    setName('');
    setProblem(null);
  };
  return (
    <section className="wsmk__section" aria-labelledby="wssch-people">
      <h3 id="wssch-people" className="wsmk__label">People</h3>
      {people.length ? (
        <ul className="wsmk__lines" aria-label="People on the schedule">
          {people.map((p) => (
            <li key={p} className="wsmk__typed-line" data-person-line={p}>
              <span>{p}</span>
              <b>{hoursText(totals.get(p) ?? 0)}</b>
              {typed.some((t) => sameName(t, p)) ? <button type="button" className="wsmk__link" aria-label={`Take ${p} off the list`} onClick={() => changeBook(ctx.scope, (b) => ({ ...b, people: b.people.filter((t) => !sameName(t, p)) }))}>Remove</button> : <span />}
            </li>
          ))}
        </ul>
      ) : <p className="wsmk__hint">No staff in your records yet. Type the people who work for you.</p>}
      <form className="wsmk__add" onSubmit={add}>
        <input className="wsmk__input" aria-label="Add a person" placeholder="Add a person by name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="wsmk__button" data-step="add-person" disabled={!name.trim()}>Add</button>
      </form>
      {problem ? <p className="wsmk__said" role="status">{problem}</p> : null}
    </section>
  );
}

/** Opening hours: from the staff's working hours in the records, or set here. Monday first, as the week is. */
function HoursSection({ ctx, hours, fromRecords, setByOwner }: { ctx: MakerContext; hours: WeekHours | null; fromRecords: WeekHours | null; setByOwner: boolean }): ReactElement {
  const order = [1, 2, 3, 4, 5, 6, 0];
  const start = (h: WeekHours | null) => Object.fromEntries(order.map((d) => {
    const v = h?.[d];
    return [d, { open: !!v, from: fieldTime(v ? v[0] : DEFAULT_SHIFT[0]), to: fieldTime(v ? v[1] : DEFAULT_SHIFT[1]) }];
  })) as Record<number, { open: boolean; from: string; to: string }>;
  const [rows, setRows] = useState(() => start(hours));
  const [problem, setProblem] = useState<string | null>(null);
  // Hours that change elsewhere (the records read, or saved here) are shown again.
  const shown = JSON.stringify(hours);
  useEffect(() => { setRows(start(JSON.parse(shown) as WeekHours | null)); }, [shown]); // eslint-disable-line react-hooks/exhaustive-deps
  const source = setByOwner ? 'Set here.' : fromRecords ? 'From your staff’s working hours.' : 'Not set yet. Set them, and SkimpCode says when a shift is outside them.';
  const save = (e: FormEvent) => {
    e.preventDefault();
    const out: Record<number, DayHours> = {};
    for (const d of order) {
      const r = rows[d]!;
      if (!r.open) { out[d] = null; continue; }
      const a = fromField(r.from);
      const b = fromField(r.to, true);
      if (a === null || b === null || b <= a) { setProblem(`${DAY_NAMES[d]} needs an opening time before its closing time.`); return; }
      out[d] = [a, b];
    }
    setProblem(changeBook(ctx.scope, (bk) => ({ ...bk, hours: out })) ? 'Opening hours saved.' : "That couldn't be kept on this Mac.");
  };
  return (
    <details className="wsmk__section wssch-panel__hours">
      <summary className="wsmk__label">Opening hours</summary>
      <p className="wsmk__hint">{source}</p>
      <form className="wssch-panel__form" onSubmit={save} data-hours-form="">
        {order.map((d) => {
          const r = rows[d]!;
          const set = (patch: Partial<typeof r>) => setRows((now) => ({ ...now, [d]: { ...now[d]!, ...patch } }));
          return (
            <div key={d} className="wssch-panel__hour">
              <label className="wsmk__check"><input type="checkbox" checked={r.open} onChange={(e) => set({ open: e.target.checked })} /><span>{DAY_NAMES[d]}</span><span /></label>
              <input className="wsmk__input" type="time" aria-label={`${DAY_NAMES[d]} opens`} disabled={!r.open} value={r.from} onChange={(e) => set({ from: e.target.value })} />
              <input className="wsmk__input" type="time" aria-label={`${DAY_NAMES[d]} closes`} disabled={!r.open} value={r.to} onChange={(e) => set({ to: e.target.value })} />
            </div>
          );
        })}
        <div className="wsmk__steps">
          <button type="submit" className="wsmk__button" data-step="save-hours">Save hours</button>
          {setByOwner && fromRecords ? <button type="button" className="wsmk__link" onClick={() => { changeBook(ctx.scope, (bk) => ({ ...bk, hours: null })); setRows(start(fromRecords)); setProblem(null); }}>Use your staff’s hours</button> : null}
        </div>
        {problem ? <p className="wsmk__said" role="status">{problem}</p> : null}
      </form>
    </details>
  );
}

/** Time off: who is away, when, and why. A shift on someone's time off is said under the week. */
function TimeOffSection({ ctx, people, book, monday }: { ctx: MakerContext; people: readonly string[]; book: ScheduleBook; monday: string }): ReactElement {
  const [person, setPerson] = useState('');
  const [kind, setKind] = useState<TimeOffKind>('vacation');
  const [from, setFrom] = useState(monday);
  const [to, setTo] = useState(monday);
  const [part, setPart] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const who = person || people[0] || '';
  const list = [...(book.timeOff ?? [])].sort((a, b) => b.from.localeCompare(a.from)).slice(0, 30);
  const add = (e: FormEvent) => {
    e.preventDefault();
    const hours = part.trim() ? Number(part) : null;
    if (!who) { setProblem('Add a person first.'); return; }
    if (!from || !to || to < from) { setProblem('Pick the first and last day off, the last on or after the first.'); return; }
    if (hours !== null && (!Number.isFinite(hours) || hours <= 0 || hours > 24)) { setProblem('A part day is 1 to 24 hours. Leave it empty for whole days.'); return; }
    const entry = { id: newTimeOffId(), person: who, from, to, kind, ...(hours ? { hours } : {}), ...(note.trim() ? { note: note.trim().slice(0, 200) } : {}) };
    if (!changeBook(ctx.scope, (b) => ({ ...b, timeOff: [...(b.timeOff ?? []), entry] }))) { setProblem("That couldn't be kept on this Mac."); return; }
    setProblem(`${who}: ${timeOffText(entry)}.`);
    setNote('');
    setPart('');
  };
  return (
    <details className="wsmk__section" data-time-off-section="">
      <summary className="wsmk__label">Time off</summary>
      {list.length ? (
        <ul className="wsmk__lines" aria-label="Time off">
          {list.map((t) => (
            <li key={t.id} className="wsmk__typed-line" data-time-off-line={t.id}>
              <span>{t.person}</span>
              <b>{timeOffText(t)}</b>
              <button type="button" className="wsmk__link" aria-label={`Take off ${t.person}'s time off`} onClick={() => changeBook(ctx.scope, (b) => ({ ...b, timeOff: (b.timeOff ?? []).filter((x) => x.id !== t.id) }))}>Remove</button>
            </li>
          ))}
        </ul>
      ) : <p className="wsmk__hint">No time off yet.</p>}
      <form className="wssch-panel__form" onSubmit={add} data-time-off-form="">
        <div className="wssch-panel__times">
          <label className="wsmk__field"><span>Who</span>
            <select className="wsmk__input" value={who} disabled={!people.length} onChange={(e) => setPerson(e.target.value)}>
              {people.length ? people.map((p) => <option key={p} value={p}>{p}</option>) : <option value="">Add people first</option>}
            </select>
          </label>
          <label className="wsmk__field"><span>Kind</span>
            <select className="wsmk__input" aria-label="Kind of time off" value={kind} onChange={(e) => setKind(e.target.value as TimeOffKind)}>{TIME_OFF_KINDS.map((k) => <option key={k} value={k}>{TIME_OFF_WORDS[k]}</option>)}</select>
          </label>
        </div>
        <div className="wssch-panel__times">
          <label className="wsmk__field"><span>From</span><input className="wsmk__input" type="date" aria-label="Time off from" value={from} onChange={(e) => { setFrom(e.target.value); if (e.target.value > to) setTo(e.target.value); }} /></label>
          <label className="wsmk__field"><span>To</span><input className="wsmk__input" type="date" aria-label="Time off to" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
        </div>
        <div className="wssch-panel__times">
          <label className="wsmk__field"><span>Part day (hours)</span><input className="wsmk__input" inputMode="decimal" aria-label="Hours off each day" placeholder="Whole day" value={part} onChange={(e) => setPart(e.target.value)} /></label>
          <label className="wsmk__field"><span>Note</span><input className="wsmk__input" value={note} maxLength={200} placeholder="Optional" onChange={(e) => setNote(e.target.value)} /></label>
        </div>
        <div className="wsmk__steps"><button type="submit" className="wsmk__button" data-step="add-time-off" disabled={!people.length}>Add time off</button></div>
        {problem ? <p className="wsmk__said" role="status">{problem}</p> : null}
      </form>
    </details>
  );
}

/** Days the business is closed: holidays, or the owner's own. A shift on one is said under the week. */
function ClosedDaysSection({ ctx, book, monday, onHolidays }: { ctx: MakerContext; book: ScheduleBook; monday: string; onHolidays: () => void }): ReactElement {
  const [date, setDate] = useState(monday);
  const [name, setName] = useState('');
  const year = Number(monday.slice(0, 4));
  const list = (book.closed ?? []).filter((c) => c.date >= `${year - 1}-12-01`).slice(0, 40);
  const add = (e: FormEvent) => {
    e.preventDefault();
    if (!date) return;
    changeBook(ctx.scope, (b) => ({ ...b, closed: withClosedDays((b.closed ?? []).filter((c) => c.date !== date), [{ date, name: name.trim().slice(0, 80) || 'Closed' }]) }));
    setName('');
  };
  return (
    <details className="wsmk__section" data-closed-days-section="">
      <summary className="wsmk__label">Closed days</summary>
      <div className="wsmk__steps"><button type="button" className="wsmk__button" data-step="add-holidays" onClick={onHolidays}>Add US holidays ({year})</button></div>
      {list.length ? (
        <ul className="wsmk__lines" aria-label="Closed days">
          {list.map((c) => (
            <li key={c.date} className="wsmk__typed-line" data-closed-line={c.date}>
              <span>{dayLong(c.date)}</span>
              <b>{c.name}</b>
              <button type="button" className="wsmk__link" aria-label={`Open on ${c.name}`} onClick={() => changeBook(ctx.scope, (b) => ({ ...b, closed: (b.closed ?? []).filter((x) => x.date !== c.date) }))}>Remove</button>
            </li>
          ))}
        </ul>
      ) : <p className="wsmk__hint">No closed days yet. Time off on a closed day doesn’t count as hours off.</p>}
      <form className="wsmk__add" onSubmit={add}>
        <input className="wsmk__input" type="date" aria-label="Closed on" value={date} onChange={(e) => setDate(e.target.value)} />
        <input className="wsmk__input" aria-label="Why closed" placeholder="Why (optional)" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="wsmk__button" data-step="add-closed">Add</button>
      </form>
    </details>
  );
}

type AvailRow = { mode: 'any' | 'set' | 'off'; from: string; to: string };
/** When each person can work, by weekday. A shift outside it is said under the week. */
function AvailabilitySection({ ctx, people, book }: { ctx: MakerContext; people: readonly string[]; book: ScheduleBook }): ReactElement {
  const order = [1, 2, 3, 4, 5, 6, 0];
  const [person, setPerson] = useState('');
  const who = person || people[0] || '';
  const rowsOf = (p: string): Record<number, AvailRow> => Object.fromEntries(order.map((d) => {
    const v = book.availability?.find((a) => sameName(a.person, p))?.days[d];
    return [d, v === null ? { mode: 'off', from: '09:00', to: '17:00' } : v ? { mode: 'set', from: fieldTime(v[0]), to: fieldTime(v[1]) } : { mode: 'any', from: '09:00', to: '17:00' }];
  })) as Record<number, AvailRow>;
  const [rows, setRows] = useState<Record<number, AvailRow>>(() => rowsOf(who));
  const [problem, setProblem] = useState<string | null>(null);
  const shown = `${who}|${JSON.stringify(book.availability?.find((a) => sameName(a.person, who)) ?? null)}`;
  useEffect(() => { setRows(rowsOf(who)); setProblem(null); }, [shown]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!who) return;
    const days: Record<number, DayHours> = {};
    for (const d of order) {
      const r = rows[d]!;
      if (r.mode === 'any') continue;
      if (r.mode === 'off') { days[d] = null; continue; }
      const a = fromField(r.from);
      const b = fromField(r.to, true);
      if (a === null || b === null || b <= a) { setProblem(`${DAY_NAMES[d]} needs a start before its end.`); return; }
      days[d] = [a, b];
    }
    setProblem(changeBook(ctx.scope, (bk) => ({ ...bk, availability: withAvailability(bk.availability, who, days) })) ? `Saved when ${who} can work.` : "That couldn't be kept on this Mac.");
  };
  return (
    <details className="wsmk__section" data-availability-section="">
      <summary className="wsmk__label">Availability</summary>
      {!people.length ? <p className="wsmk__hint">Add people first.</p> : (
        <form className="wssch-panel__form" onSubmit={save} data-availability-form="">
          <label className="wsmk__field"><span>Who</span>
            <select className="wsmk__input" aria-label="Whose availability" value={who} onChange={(e) => setPerson(e.target.value)}>{people.map((p) => <option key={p} value={p}>{p}</option>)}</select>
          </label>
          {order.map((d) => {
            const r = rows[d]!;
            const set = (patch: Partial<AvailRow>) => setRows((now) => ({ ...now, [d]: { ...now[d]!, ...patch } }));
            return (
              <div key={d} className="wssch-panel__hour">
                <select className="wsmk__input" aria-label={`${DAY_NAMES[d]} availability`} value={r.mode} onChange={(e) => set({ mode: e.target.value as AvailRow['mode'] })}>
                  <option value="any">{DAY_NAMES[d]}: any time</option>
                  <option value="set">{DAY_NAMES[d]}: from…</option>
                  <option value="off">{DAY_NAMES[d]}: can’t work</option>
                </select>
                <input className="wsmk__input" type="time" aria-label={`${DAY_NAMES[d]} from`} disabled={r.mode !== 'set'} value={r.from} onChange={(e) => set({ from: e.target.value })} />
                <input className="wsmk__input" type="time" aria-label={`${DAY_NAMES[d]} to`} disabled={r.mode !== 'set'} value={r.to} onChange={(e) => set({ to: e.target.value })} />
              </div>
            );
          })}
          <div className="wsmk__steps"><button type="submit" className="wsmk__button" data-step="save-availability">Save</button></div>
          {problem ? <p className="wsmk__said" role="status">{problem}</p> : null}
        </form>
      )}
    </details>
  );
}

/** The weekly hours past which someone's week warns of overtime. The cost line under the week reads Payroll's rates. */
function CostSection({ ctx, limit, setByOwner }: { ctx: MakerContext; limit: number; setByOwner: boolean }): ReactElement {
  const [value, setValue] = useState(String(limit));
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => { setValue(String(limit)); }, [limit]);
  const save = (e: FormEvent) => {
    e.preventDefault();
    const n = Number(value);
    if (!Number.isFinite(n) || n < 1 || n > 168) { setProblem('Use a number of hours from 1 to 168.'); return; }
    setProblem(changeBook(ctx.scope, (b) => ({ ...b, weeklyLimit: Math.round(n * 4) / 4 })) ? 'Saved.' : "That couldn't be kept on this Mac.");
  };
  return (
    <details className="wsmk__section" data-cost-section="">
      <summary className="wsmk__label">Labor cost and overtime</summary>
      <p className="wsmk__hint">The cost under the week uses the pay rates in Payroll. SkimpCode warns when someone is down for more than this many hours in a week{setByOwner ? '' : ' (40 unless you change it)'}.</p>
      <form className="wsmk__add" onSubmit={save}>
        <input className="wsmk__input" inputMode="decimal" aria-label="Overtime after hours a week" value={value} onChange={(e) => setValue(e.target.value)} />
        <button type="submit" className="wsmk__button" data-step="save-limit">Save</button>
      </form>
      {problem ? <p className="wsmk__said" role="status">{problem}</p> : null}
    </details>
  );
}

registerMaker({
  ...makerOf('schedule'),
  icon: CalendarDays,
  reads: ['staff', 'bookings', 'brand'],
  outputs: ['save', 'pdf'],
  Panel: SchedulePanel,
  Document: ScheduleDocument,
  documentWidth: SCHEDULE_DOCUMENT_WIDTH,
});
