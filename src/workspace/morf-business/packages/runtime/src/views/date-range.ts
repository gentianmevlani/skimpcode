/**
 * DateRange grammar for view params.
 *
 *   preset := today | week | month | quarter | ytd | last_30d | next_30d
 *   custom := { from: 'YYYY-MM-DD', to: 'YYYY-MM-DD' }   (both INCLUSIVE civil dates)
 *   query  := preset | 'YYYY-MM-DD..YYYY-MM-DD' | '{"from":"…","to":"…"}'   (HTTP spellings)
 *
 * Every range resolves to a half-open civil-date interval `[from, toExclusive)`
 * in an IANA time zone, so "today" for a tenant in Denver at 23:30 local is the
 * Denver date, not the UTC date. `week` is the ISO week (Monday start). `quarter`
 * is the calendar quarter. `ytd` ends tomorrow (exclusive) so today is included.
 * `last_30d` is the 30 days ending today; `next_30d` is the 30 days starting
 * today (needed by `subcontractor_insurance_expiring`, a forward-looking view).
 *
 * Pure: the clock and the zone are inputs. No IO.
 */
export const DATE_RANGE_PRESETS = ['today', 'week', 'month', 'quarter', 'ytd', 'last_30d', 'next_30d'] as const;
export type DateRangePreset = (typeof DATE_RANGE_PRESETS)[number];
export type DateRangeInput = DateRangePreset | { from: string; to: string };

export interface ResolvedDateRange {
  /** The preset name, or 'custom'. */
  preset: DateRangePreset | 'custom';
  /** First civil date in range, inclusive. */
  from: string;
  /** Last civil date in range, inclusive (what an owner reads). */
  to: string;
  /** Day after `to`; the SQL upper bound (`col < toExclusive`). */
  toExclusive: string;
  /** IANA zone the civil dates were computed in. */
  timeZone: string;
}

/** Longest custom range accepted (≈5 years). Bounds scan size; a widget never needs more. */
export const MAX_CUSTOM_RANGE_DAYS = 1827;

const DAY_MS = 86_400_000;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export class DateRangeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DateRangeError';
  }
}

/** Civil date → days since 1970-01-01 (UTC arithmetic on a civil date; no zone). */
function toDays(y: number, m: number, d: number): number {
  return Math.floor(Date.UTC(y, m - 1, d) / DAY_MS);
}

function fromDays(days: number): string {
  return new Date(days * DAY_MS).toISOString().slice(0, 10);
}

/** Strict YYYY-MM-DD → day number; rejects 2026-02-30 and friends. */
export function parseCivilDate(value: string): number {
  const m = ISO_DATE.exec(value);
  if (!m) throw new DateRangeError(`expected a YYYY-MM-DD date, got ${JSON.stringify(value)}`);
  const days = toDays(Number(m[1]), Number(m[2]), Number(m[3]));
  if (fromDays(days) !== value) throw new DateRangeError(`not a calendar date: ${value}`);
  return days;
}

export function isValidTimeZone(timeZone: string): boolean {
  if (typeof timeZone !== 'string' || timeZone.length === 0 || timeZone.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** The civil date of instant `now` in `timeZone`, as a day number. */
export function civilToday(now: Date, timeZone: string): number {
  if (!isValidTimeZone(timeZone)) throw new DateRangeError(`unknown time zone: ${timeZone}`);
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return toDays(get('year'), get('month'), get('day'));
}

function ymd(days: number): { y: number; m: number; d: number } {
  const dt = new Date(days * DAY_MS);
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
}

function interval(preset: ResolvedDateRange['preset'], fromDay: number, toExclusiveDay: number, timeZone: string): ResolvedDateRange {
  return { preset, from: fromDays(fromDay), to: fromDays(toExclusiveDay - 1), toExclusive: fromDays(toExclusiveDay), timeZone };
}

/** Parse the HTTP spelling (`month`, `2026-10-01..2026-10-31`, or JSON `{"from":…,"to":…}`) into a DateRangeInput. */
export function parseDateRangeQuery(raw: string): DateRangeInput {
  if ((DATE_RANGE_PRESETS as readonly string[]).includes(raw)) return raw as DateRangePreset;
  if (raw.startsWith('{') && raw.length <= 256) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new DateRangeError('range JSON is not valid');
    }
    const o = parsed as { from?: unknown; to?: unknown };
    if (o && typeof o === 'object' && !Array.isArray(o) && typeof o.from === 'string' && typeof o.to === 'string' && Object.keys(o).length === 2) {
      return { from: o.from, to: o.to };
    }
    throw new DateRangeError('range JSON must be exactly { from, to }');
  }
  const parts = raw.split('..');
  if (parts.length === 2) return { from: parts[0]!, to: parts[1]! };
  throw new DateRangeError(`range must be one of ${DATE_RANGE_PRESETS.join('|')} or YYYY-MM-DD..YYYY-MM-DD`);
}

export function resolveDateRange(input: DateRangeInput, opts: { now: Date; timeZone: string }): ResolvedDateRange {
  const { timeZone } = opts;
  if (typeof input === 'object' && input !== null) {
    const keys = Object.keys(input).sort().join(',');
    if (keys !== 'from,to') throw new DateRangeError('custom range must have exactly { from, to }');
    if (typeof input.from !== 'string' || typeof input.to !== 'string') throw new DateRangeError('custom range from/to must be YYYY-MM-DD strings');
    if (!isValidTimeZone(timeZone)) throw new DateRangeError(`unknown time zone: ${timeZone}`);
    const from = parseCivilDate(input.from);
    const to = parseCivilDate(input.to);
    if (to < from) throw new DateRangeError(`range ends (${input.to}) before it starts (${input.from})`);
    if (to - from + 1 > MAX_CUSTOM_RANGE_DAYS) throw new DateRangeError(`range longer than ${MAX_CUSTOM_RANGE_DAYS} days`);
    return interval('custom', from, to + 1, timeZone);
  }
  const today = civilToday(opts.now, timeZone);
  const { y, m } = ymd(today);
  switch (input) {
    case 'today':
      return interval('today', today, today + 1, timeZone);
    case 'week': {
      // 1970-01-01 was a Thursday; ISO weekday Monday=0.
      const isoWeekday = (((today + 3) % 7) + 7) % 7;
      const monday = today - isoWeekday;
      return interval('week', monday, monday + 7, timeZone);
    }
    case 'month':
      return interval('month', toDays(y, m, 1), toDays(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1, 1), timeZone);
    case 'quarter': {
      const qStart = Math.floor((m - 1) / 3) * 3 + 1;
      const next = qStart + 3;
      return interval('quarter', toDays(y, qStart, 1), toDays(next > 12 ? y + 1 : y, next > 12 ? next - 12 : next, 1), timeZone);
    }
    case 'ytd':
      return interval('ytd', toDays(y, 1, 1), today + 1, timeZone);
    case 'last_30d':
      return interval('last_30d', today - 29, today + 1, timeZone);
    case 'next_30d':
      return interval('next_30d', today, today + 30, timeZone);
    default:
      throw new DateRangeError(`range must be one of ${DATE_RANGE_PRESETS.join('|')} or { from, to }`);
  }
}
