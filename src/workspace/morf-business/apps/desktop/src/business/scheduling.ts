/**
 * Appointments: the one authority on whether a booking can exist (owner, 2026-11-11: "Validate duration, availability,
 * timezone handling, and conflicting bookings through authoritative scheduling logic"). A booking takes its service's
 * duration, sits inside its staff member's working hours on that local day, never overlaps another live booking of the
 * same staff member, and moves only between allowed states. Working hours are local to the business's time zone; bookings
 * are stored as UTC instants, so a daylight-saving change never moves one.
 */
import { findById, newRecordId, replaceById, type Booking, type BookingStatus, type BusinessRecords, type Resource, type Service } from './records';

export type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly say: string };

const parts = (instant: number, timeZone: string) => {
  const f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' });
  const p = Object.fromEntries(f.formatToParts(new Date(instant)).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour), mi: Number(p.minute), s: Number(p.second), weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday ?? '') };
};
/** Milliseconds the zone is ahead of UTC at an instant. */
const offsetAt = (instant: number, timeZone: string): number => {
  const p = parts(instant, timeZone);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(instant / 1000) * 1000;
};

/** The UTC instant of a local wall-clock time on a civil day in a zone. */
export function zonedInstant(day: string, minutes: number, timeZone: string): number {
  const [y, m, d] = day.split('-').map(Number);
  const wall = Date.UTC(y!, m! - 1, d!, Math.floor(minutes / 60), minutes % 60);
  let guess = wall - offsetAt(wall, timeZone);
  guess = wall - offsetAt(guess, timeZone);
  return guess;
}

/** The civil day, weekday and minutes after midnight of an instant, in a zone. */
export function localOf(instant: number, timeZone: string): { day: string; weekday: number; minutes: number } {
  const p = parts(instant, timeZone);
  return { day: `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`, weekday: p.weekday, minutes: p.h * 60 + p.mi };
}

const live = (b: Booking) => b.status === 'booked';
const overlaps = (aStart: number, aEnd: number, bStart: number, bEnd: number) => aStart < bEnd && bStart < aEnd;

function fits(rec: BusinessRecords, resource: Resource, service: Service, start: number, timeZone: string, except?: string): Result<null> {
  if (!resource.services.includes(service.id)) return { ok: false, say: `${resource.name} doesn't do ${service.name}.` };
  if (!Number.isInteger(service.minutes) || service.minutes <= 0) return { ok: false, say: `${service.name} has no duration set.` };
  const end = start + service.minutes * 60_000;
  const from = localOf(start, timeZone);
  const to = localOf(end - 1, timeZone);
  if (from.day !== to.day) return { ok: false, say: 'That runs past midnight.' };
  const spans = resource.hours[from.weekday] ?? [];
  const endMinutes = from.minutes + service.minutes;
  if (!spans.some(([a, b]) => from.minutes >= a && endMinutes <= b)) return { ok: false, say: `${resource.name} isn't working then.` };
  const clash = rec.bookings.find((b) => b.id !== except && b.resourceId === resource.id && live(b) && overlaps(start, end, Date.parse(b.start), Date.parse(b.end)));
  if (clash) return { ok: false, say: `${resource.name} already has a booking from ${clock(Date.parse(clash.start), timeZone)} to ${clock(Date.parse(clash.end), timeZone)}.` };
  return { ok: true, value: null };
}

export const clock = (instant: number, timeZone: string): string =>
  new Date(instant).toLocaleTimeString('en-US', { timeZone, hour: 'numeric', minute: '2-digit' });

export interface Slot { readonly resourceId: string; readonly start: string; readonly end: string }

/**
 * Open times for a service on a local day: every start on a `step`-minute grid inside a working span that fits the
 * service and clashes with no live booking. Times before `now` are left out.
 */
export function availableSlots(rec: BusinessRecords, serviceId: string, day: string, timeZone: string, opts: { resourceId?: string; step?: number; now?: number } = {}): Slot[] {
  const service = findById(rec.services, serviceId);
  if (!service) return [];
  const step = opts.step ?? 15;
  const out: Slot[] = [];
  for (const resource of rec.resources) {
    if (opts.resourceId && resource.id !== opts.resourceId) continue;
    if (!resource.services.includes(serviceId)) continue;
    const weekday = localOf(zonedInstant(day, 12 * 60, timeZone), timeZone).weekday;
    for (const [a, b] of resource.hours[weekday] ?? []) {
      for (let m = a; m + service.minutes <= b; m += step) {
        const start = zonedInstant(day, m, timeZone);
        if (opts.now !== undefined && start < opts.now) continue;
        if (fits(rec, resource, service, start, timeZone).ok) out.push({ resourceId: resource.id, start: new Date(start).toISOString(), end: new Date(start + service.minutes * 60_000).toISOString() });
      }
    }
  }
  return out.sort((x, y) => x.start.localeCompare(y.start) || x.resourceId.localeCompare(y.resourceId));
}

export function book(rec: BusinessRecords, input: { serviceId: string; resourceId: string; customerId: string; start: string }, timeZone: string, by: 'hand' | 'morf', now: Date = new Date()): Result<{ records: BusinessRecords; booking: Booking }> {
  const service = findById(rec.services, input.serviceId);
  const resource = findById(rec.resources, input.resourceId);
  if (!service) return { ok: false, say: 'That service is not on the list.' };
  if (!resource) return { ok: false, say: 'That staff member is not on the list.' };
  if (!findById(rec.customers, input.customerId)) return { ok: false, say: 'That customer is not on the list.' };
  const start = Date.parse(input.start);
  if (Number.isNaN(start)) return { ok: false, say: 'That time is not a time.' };
  const ok = fits(rec, resource, service, start, timeZone);
  if (!ok.ok) return ok;
  const booking: Booking = {
    id: newRecordId('bk', now), serviceId: service.id, resourceId: resource.id, customerId: input.customerId,
    start: new Date(start).toISOString(), end: new Date(start + service.minutes * 60_000).toISOString(), status: 'booked', late: false,
    history: [{ at: now.toISOString(), what: 'booked', by }],
  };
  return { ok: true, value: { records: { ...rec, bookings: [...rec.bookings, booking] }, booking } };
}

/** A new time (and optionally another staff member or service) for a live booking, checked like a new one. */
export function reschedule(rec: BusinessRecords, id: string, change: { start?: string; resourceId?: string; serviceId?: string }, timeZone: string, by: 'hand' | 'morf', now: Date = new Date()): Result<{ records: BusinessRecords; booking: Booking }> {
  const b = findById(rec.bookings, id);
  if (!b) return { ok: false, say: 'That booking is not on the list.' };
  if (b.status !== 'booked') return { ok: false, say: `It is ${b.status}, so it can't be moved.` };
  const service = findById(rec.services, change.serviceId ?? b.serviceId);
  const resource = findById(rec.resources, change.resourceId ?? b.resourceId);
  if (!service || !resource) return { ok: false, say: 'That service or staff member is not on the list.' };
  const start = change.start ? Date.parse(change.start) : Date.parse(b.start);
  if (Number.isNaN(start)) return { ok: false, say: 'That time is not a time.' };
  const ok = fits(rec, resource, service, start, timeZone, b.id);
  if (!ok.ok) return ok;
  const what = [change.start ? `moved to ${new Date(start).toISOString()}` : '', change.resourceId ? `with ${resource.name}` : '', change.serviceId ? `as ${service.name}` : ''].filter(Boolean).join(', ');
  const next: Booking = { ...b, serviceId: service.id, resourceId: resource.id, start: new Date(start).toISOString(), end: new Date(start + service.minutes * 60_000).toISOString(), history: [...b.history, { at: now.toISOString(), what: what || 'unchanged', by }] };
  return { ok: true, value: { records: { ...rec, bookings: replaceById(rec.bookings, next) }, booking: next } };
}

const ALLOWED: Readonly<Record<BookingStatus, readonly BookingStatus[]>> = {
  booked: ['completed', 'cancelled', 'no-show'],
  completed: [],
  cancelled: [],
  'no-show': [],
};

/**
 * A booking's state moves only forward from `booked`. Cancelling inside the business's cancellation window marks it
 * late, and only when the business set a window: Morf has no policy of its own.
 */
export function setBookingStatus(rec: BusinessRecords, id: string, status: BookingStatus, cancellationHours: number | null, by: 'hand' | 'morf', now: Date = new Date()): Result<{ records: BusinessRecords; booking: Booking }> {
  const b = findById(rec.bookings, id);
  if (!b) return { ok: false, say: 'That booking is not on the list.' };
  if (!ALLOWED[b.status].includes(status)) return { ok: false, say: `A ${b.status} booking can't become ${status}.` };
  const late = status === 'cancelled' && cancellationHours !== null && Date.parse(b.start) - now.getTime() < cancellationHours * 3_600_000;
  const next: Booking = { ...b, status, late, history: [...b.history, { at: now.toISOString(), what: late ? 'cancelled late' : status, by }] };
  return { ok: true, value: { records: { ...rec, bookings: replaceById(rec.bookings, next) }, booking: next } };
}
