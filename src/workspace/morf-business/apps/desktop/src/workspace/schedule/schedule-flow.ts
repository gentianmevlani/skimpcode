/**
 * The Schedule maker's reads and side effects, without its look (owner, 2026-11-15): who can be put on the schedule (the
 * business's records, its store, the people the owner gave staff access, or names typed in), its opening hours and the
 * week's bookings from the records, and the three ways a week leaves the grid, each only on the owner's press:
 *
 *  - Export PDF: the week printed into the business's Schedules folder, through the same path the invoice maker prints
 *    with (business-files `savePdf`).
 *  - Add to Calendar: each shift through the Mac's own Calendar path (`createCalendarEvent`, the `add_event` tool's), which
 *    asks the owner on the Mac for every event. Morf asks once first, for the batch. A sample business never adds one.
 *  - The staff board: Post (schedule-post.ts) keeps the week as posted, and the staff see it on the staff page and in
 *    staff mode on their phones.
 */
import type { NativeMacBridge } from '../../../shared/native-mac-api';
import { sampleBusiness } from '../../answers/sample/mode';
import { active, records as businessRecords } from '../../business/businesses';
import type { BusinessRecords } from '../../business/records';
import { localOf } from '../../business/scheduling';
import type { LocalStore } from '../../data/local-store';
import { brandTone, type BusinessBrand } from '../../lib/business-brand';
import type { OwnerStaffClient } from '../../staff/staff-api-client';
import { schedulePageHtml, type SchedulePage } from './schedule-page';
import { breakOf, breakText, clockText, dayLabel, DAY_MINUTES, endsNextDay, shiftSpanText, hoursOn, hoursText, minutesByPerson, sameName, sorted, weekDays, weekLabel, type DayHours, type Shift, type WeekHours } from './shifts';

export const SAMPLE_NO_CALENDAR = 'This is a sample business, so nothing is added to your Calendar. Open your own business to add shifts for real.';

/** A sample business: by the Workspace's word, by the scope it is kept under, or by the sample Morf has open. */
export const isSampleBusiness = (sample: boolean, scope: string): boolean => sample || scope.startsWith('demo:') || sampleBusiness() !== null;

// ── Who can be on the schedule ───────────────────────────────────────────────────────────────────────────────────────

type Store = Pick<LocalStore, 'query' | 'tenantId'>;
const name = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ').slice(0, 80) : null);

function addNames(into: string[], names: readonly (string | null)[]): void {
  for (const n of names) if (n && !into.some((x) => sameName(x, n))) into.push(n);
}

/** People the store knows by name: the crew on payroll, the techs on work orders. Tables a business lacks read nothing. */
async function storePeople(store: Store): Promise<string[]> {
  const out: string[] = [];
  const read = async (sql: string) => {
    try { addNames(out, (await store.query<{ name: string | null }>(sql, [store.tenantId])).map((r) => name(r.name))); } catch { /* not this kind of business */ }
  };
  await read(`SELECT DISTINCT worker_name AS name FROM payroll_entries WHERE organization_id = $1 AND worker_name IS NOT NULL ORDER BY 1 LIMIT 60`);
  await read(`SELECT DISTINCT technician AS name FROM work_orders WHERE organization_id = $1 AND technician IS NOT NULL ORDER BY 1 LIMIT 60`);
  return out;
}

/**
 * Everyone who can be put on the schedule, in order: the staff in the business's records, the people its store knows,
 * then the people the owner gave staff access (never for a sample: those are the owner's real staff). Typed names are
 * the book's own and are added by the caller.
 */
export async function readPeople(opts: { readonly store: Store | null; readonly records?: BusinessRecords; readonly staff?: Pick<OwnerStaffClient, 'members'> | null; readonly sample: boolean }): Promise<string[]> {
  const out: string[] = [];
  addNames(out, (opts.records ?? businessRecords.get()).resources.map((r) => name(r.name)));
  if (opts.store) addNames(out, await storePeople(opts.store));
  if (!opts.sample && opts.staff) {
    try { const r = await opts.staff.members(); if (r.ok) addNames(out, r.value.map((m) => name(m.name))); } catch { /* signed out, or offline */ }
  }
  return out;
}

/** The people on a week's schedule: everyone known, then anyone with a shift that week who isn't. */
export function rowsOf(known: readonly string[], typed: readonly string[], week: readonly Shift[]): string[] {
  const out: string[] = [];
  addNames(out, known);
  addNames(out, typed);
  addNames(out, sorted(week).map((s) => s.person));
  return out;
}

// ── Opening hours and bookings, from the records ─────────────────────────────────────────────────────────────────────

/**
 * Opening hours from the staff's working hours in the records: each weekday from the first start to the last finish of
 * anyone working it, closed when nobody does. Null when no one has working hours set.
 */
export function hoursFromRecords(rec: BusinessRecords): WeekHours | null {
  const withHours = rec.resources.filter((r) => Object.values(r.hours ?? {}).some((spans) => spans?.length));
  if (!withHours.length) return null;
  const out: Record<number, DayHours> = {};
  for (let d = 0; d < 7; d++) {
    const spans = withHours.flatMap((r) => r.hours[d] ?? []).filter(([a, b]) => Number.isInteger(a) && Number.isInteger(b) && a < b);
    out[d] = spans.length ? [Math.max(0, Math.min(...spans.map(([a]) => a))), Math.min(DAY_MINUTES, Math.max(...spans.map(([, b]) => b)))] : null;
  }
  return out;
}

/** A booking on the grid's light layer: who has it (null when the person isn't on the schedule), and when. */
export interface BusyBlock { readonly person: string | null; readonly day: string; readonly start: number; readonly end: number }

const zoneOf = (): string => { try { return active()?.policies.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return 'UTC'; } };

/** The week's live and done bookings from the records, in the business's time zone. */
export function bookingsOfWeek(rec: BusinessRecords, monday: string, timeZone: string = zoneOf()): BusyBlock[] {
  const days = new Set(weekDays(monday));
  const out: BusyBlock[] = [];
  for (const b of rec.bookings) {
    if (b.status !== 'booked' && b.status !== 'completed') continue;
    const from = Date.parse(b.start);
    const to = Date.parse(b.end);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) continue;
    const a = localOf(from, timeZone);
    if (!days.has(a.day)) continue;
    const z = localOf(to - 1, timeZone);
    const end = z.day === a.day ? z.minutes + 1 : DAY_MINUTES;
    out.push({ person: rec.resources.find((r) => r.id === b.resourceId)?.name ?? null, day: a.day, start: a.minutes, end: Math.min(DAY_MINUTES, Math.max(end, a.minutes + 1)) });
  }
  return out;
}

// ── Export PDF ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** The largest page the folder path prints (electron/ipc-policy.ts business-files:save-pdf). */
export const PDF_PAGE_MAX = 400_000;

export type { SchedulePage } from './schedule-page';

/** The week as a printed page, in the business's style (schedule-page.ts). No script. */
export function scheduleDocument(page: SchedulePage, withLogo = true): string {
  return schedulePageHtml(page, withLogo);
}

/** "Schedule week of 2026-11-16.pdf". */
export const scheduleFileName = (monday: string): string => `Schedule week of ${monday}.pdf`;

/** Export PDF: the week printed into the business's Schedules folder. The saved name, or why not. */
export async function exportSchedulePdf(scope: string, page: SchedulePage): Promise<{ readonly ok: true; readonly name: string } | { readonly ok: false; readonly say: string }> {
  const files = globalThis.window?.morfBusinessFiles;
  if (!files?.savePdf) return { ok: false, say: "Saving a PDF needs SkimpCode's desktop app." };
  if (!page.people.length) return { ok: false, say: 'Put someone on the schedule first.' };
  let html = scheduleDocument(page);
  // A large logo would make the page too big to print: it prints without it.
  if (html.length > PDF_PAGE_MAX) html = scheduleDocument(page, false);
  if (html.length > PDF_PAGE_MAX) return { ok: false, say: 'This week is too big to print in one page.' };
  const name = await files.savePdf(scope, 'schedules', scheduleFileName(page.monday), html).catch(() => null);
  return name ? { ok: true, name } : { ok: false, say: "The schedule couldn't be saved as a PDF. Try again." };
}

// ── Add to Calendar ──────────────────────────────────────────────────────────────────────────────────────────────────

export interface CalendarEvent { readonly title: string; readonly startIso: string; readonly endIso: string; readonly notes: string }
type Mac = Pick<NativeMacBridge, 'createCalendarEvent'>;

/** The Mac's own Calendar path, when this window has it. */
export const nativeMac = (): Mac | null => (typeof window === 'undefined' ? null : window.wholestackNativeMac ?? null);

/** A shift as a Calendar event, at its wall-clock time on this Mac. */
export function calendarEventOf(s: Shift, businessName: string): CalendarEvent {
  const [y, m, d] = s.day.split('-').map(Number);
  // A shift past midnight ends on the next day's date (Date rolls the day over).
  const at = (minutes: number, nextDay = false) => new Date(y!, m! - 1, d! + (nextDay ? 1 : 0), Math.floor(minutes / 60), minutes % 60).toISOString();
  const pause = breakOf(s) ? ` ${breakText(breakOf(s))}, unpaid.` : '';
  return {
    title: `Shift: ${s.person}${s.role ? `, ${s.role}` : ''}`,
    startIso: at(s.start),
    endIso: at(s.end, endsNextDay(s)),
    notes: `${shiftSpanText(s)}${businessName ? ` at ${businessName}` : ''}.${pause} From SkimpCode's schedule.`,
  };
}

export type CalendarPlan = { readonly ok: true; readonly events: readonly CalendarEvent[] } | { readonly ok: false; readonly say: string };

/** What the owner is asked before anything is added: how many events, or why none can be. */
export function calendarPlan(shifts: readonly Shift[], businessName: string, sample: boolean, mac: Mac | null): CalendarPlan {
  if (sample) return { ok: false, say: SAMPLE_NO_CALENDAR };
  if (!mac?.createCalendarEvent) return { ok: false, say: "Adding to Calendar needs SkimpCode's desktop app on your Mac." };
  if (!shifts.length) return { ok: false, say: 'There are no shifts this week to add.' };
  return { ok: true, events: sorted(shifts).map((s) => calendarEventOf(s, businessName)) };
}

/**
 * The owner pressed Add on the batch they were shown. Each event goes through the Mac's Calendar path, which asks again
 * on the Mac for each; the first one the owner says no to stops the rest.
 */
export async function addToCalendar(events: readonly CalendarEvent[], sample: boolean, mac: Mac | null): Promise<{ readonly added: number; readonly say: string }> {
  if (sample) return { added: 0, say: SAMPLE_NO_CALENDAR };
  if (!mac?.createCalendarEvent) return { added: 0, say: "Adding to Calendar needs SkimpCode's desktop app on your Mac." };
  let added = 0;
  for (const e of events) {
    let r: { ok: boolean; error?: string };
    try { r = await mac.createCalendarEvent({ title: e.title, startIso: e.startIso, endIso: e.endIso, notes: e.notes }); } catch { r = { ok: false }; }
    if (!r.ok) {
      const rest = events.length - added;
      return { added, say: added ? `Added ${added} of ${events.length} shifts to Calendar, then stopped: ${rest} not added.` : 'Nothing was added to Calendar.' };
    }
    added++;
  }
  return { added, say: `Added ${added} shift${added === 1 ? '' : 's'} to Calendar.` };
}
