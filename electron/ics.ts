/**
 * A small iCalendar reader: just what a calendar widget needs. It reads VEVENTs (title, start, end,
 * all-day, TZID, UTC), simple recurrence (daily, weekly with BYDAY, monthly, yearly; INTERVAL, COUNT,
 * UNTIL), EXDATE, and the edits and cancellations a feed carries for single occurrences.
 * Anything it does not understand is skipped, never thrown.
 */

export interface IcsEvent {
  readonly uid: string;
  readonly title: string;
  readonly start: Date;
  readonly end: Date | null;
  readonly allDay: boolean;
}

interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}

/** Joins folded lines and splits `NAME;PARAM=x:value`. */
function props(text: string): Prop[] {
  const lines = text.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  const out: Prop[] = [];
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon < 1) continue;
    const [name, ...paramParts] = line.slice(0, colon).split(';');
    const params: Record<string, string> = {};
    for (const p of paramParts) {
      const eq = p.indexOf('=');
      if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, '');
    }
    out.push({ name: name!.toUpperCase(), params, value: line.slice(colon + 1) });
  }
  return out;
}

const unescape = (v: string) => v.replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1').trim();

/** Wall-clock time in `zone` as a UTC Date. Intl does the offset, so daylight saving is right. */
function zoned(y: number, mo: number, d: number, h: number, mi: number, s: number, zone: string): Date {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  try {
    const fmt = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const at = (t: number) => {
      const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
      return Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!) - t;
    };
    const first = guess - at(guess);
    return new Date(guess - at(first));
  } catch {
    return new Date(guess);
  }
}

interface When {
  date: Date;
  allDay: boolean;
}

export function parseWhen(p: Prop): When | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(p.value.trim());
  if (!m) return null;
  const [y, mo, d] = [+m[1]!, +m[2]!, +m[3]!];
  if (m[4] === undefined || p.params.VALUE === 'DATE') return { date: new Date(y, mo - 1, d), allDay: true };
  const [h, mi, s] = [+m[4], +m[5]!, +(m[6] ?? 0)];
  if (m[7]) return { date: new Date(Date.UTC(y, mo - 1, d, h, mi, s)), allDay: false };
  if (p.params.TZID) return { date: zoned(y, mo, d, h, mi, s, p.params.TZID), allDay: false };
  return { date: new Date(y, mo - 1, d, h, mi, s), allDay: false };
}

interface Rule {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval: number;
  count: number | null;
  until: Date | null;
  byDay: number[];
}

const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

function rule(value: string): Rule | null {
  const kv = Object.fromEntries(value.split(';').map((x) => x.split('=') as [string, string]));
  const freq = kv.FREQ;
  if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY' && freq !== 'YEARLY') return null;
  const until = kv.UNTIL ? parseWhen({ name: 'UNTIL', params: {}, value: kv.UNTIL })?.date ?? null : null;
  return {
    freq,
    interval: Math.max(1, Number(kv.INTERVAL) || 1),
    count: kv.COUNT ? Number(kv.COUNT) || null : null,
    until,
    byDay: (kv.BYDAY ?? '')
      .split(',')
      .map((d) => DAYS.indexOf(d.replace(/^[+-]?\d+/, '')))
      .filter((i) => i >= 0),
  };
}

const MAX_OCCURRENCES = 800;

/** Start dates of a recurring event inside [from, to), in order. */
function occurrences(start: Date, r: Rule, from: Date, to: Date): Date[] {
  const out: Date[] = [];
  let produced = 0;
  const limit = r.until && r.until < to ? r.until : to;
  const push = (d: Date): boolean => {
    if (d < start) return true;
    if (r.until && d > r.until) return false;
    produced += 1;
    if (r.count !== null && produced > r.count) return false;
    if (d >= from && d < limit) out.push(d);
    return d < limit;
  };
  const withTime = (day: Date) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), start.getHours(), start.getMinutes(), start.getSeconds());

  if (r.freq === 'DAILY') {
    for (let i = 0; i < MAX_OCCURRENCES * r.interval; i += r.interval) {
      if (!push(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i, start.getHours(), start.getMinutes(), start.getSeconds()))) break;
    }
  } else if (r.freq === 'WEEKLY') {
    const days = r.byDay.length ? [...r.byDay].sort() : [start.getDay()];
    const weekStart = new Date(start.getFullYear(), start.getMonth(), start.getDate() - start.getDay());
    outer: for (let w = 0; w < MAX_OCCURRENCES; w += r.interval) {
      for (const dow of days) {
        const day = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + w * 7 + dow);
        if (!push(withTime(day))) break outer;
      }
    }
  } else if (r.freq === 'MONTHLY') {
    for (let m = 0; m < MAX_OCCURRENCES; m += r.interval) {
      const d = new Date(start.getFullYear(), start.getMonth() + m, start.getDate(), start.getHours(), start.getMinutes(), start.getSeconds());
      if (d.getDate() !== start.getDate()) continue; // a 31st that this month does not have
      if (!push(d)) break;
    }
  } else {
    for (let y = 0; y < 200; y += r.interval) {
      const d = new Date(start.getFullYear() + y, start.getMonth(), start.getDate(), start.getHours(), start.getMinutes(), start.getSeconds());
      if (d.getDate() !== start.getDate()) continue; // Feb 29 in a year without it
      if (!push(d)) break;
    }
  }
  return out;
}

/** Every occurrence that starts in [from, to), recurring events expanded, single edits applied. */
export function eventsBetween(ics: string, from: Date, to: Date): IcsEvent[] {
  const blocks = ics.replace(/\r\n/g, '\n').split(/^BEGIN:VEVENT$/m).slice(1);
  type Raw = { uid: string; title: string; when: When; endWhen: When | null; rule: Rule | null; exdates: number[]; recurrenceId: number | null; cancelled: boolean };
  const raws: Raw[] = [];
  for (const block of blocks) {
    const body = block.split(/^END:VEVENT$/m)[0] ?? '';
    const ps = props(body);
    const get = (n: string) => ps.find((p) => p.name === n);
    const startProp = get('DTSTART');
    const when = startProp ? parseWhen(startProp) : null;
    if (!when) continue;
    const endProp = get('DTEND');
    const rec = get('RECURRENCE-ID');
    raws.push({
      uid: get('UID')?.value ?? `${when.date.getTime()}`,
      title: unescape(get('SUMMARY')?.value ?? '') || 'Busy',
      when,
      endWhen: endProp ? parseWhen(endProp) : null,
      rule: get('RRULE') ? rule(get('RRULE')!.value) : null,
      exdates: ps.filter((p) => p.name === 'EXDATE').flatMap((p) => p.value.split(',').map((v) => parseWhen({ ...p, value: v })?.date.getTime() ?? NaN)).filter((n) => !Number.isNaN(n)),
      recurrenceId: rec ? (parseWhen(rec)?.date.getTime() ?? null) : null,
      cancelled: get('STATUS')?.value.toUpperCase() === 'CANCELLED',
    });
  }
  // Single occurrences edited or moved: the base series must skip the original time.
  const replaced = new Map<string, Set<number>>();
  for (const r of raws) if (r.recurrenceId !== null) (replaced.get(r.uid) ?? replaced.set(r.uid, new Set()).get(r.uid)!).add(r.recurrenceId);

  const out: IcsEvent[] = [];
  for (const r of raws) {
    if (r.cancelled) continue;
    const length = r.endWhen ? r.endWhen.date.getTime() - r.when.date.getTime() : null;
    const starts = r.rule && r.recurrenceId === null ? occurrences(r.when.date, r.rule, from, to) : r.when.date >= from && r.when.date < to ? [r.when.date] : [];
    for (const s of starts) {
      if (r.exdates.includes(s.getTime()) || replaced.get(r.uid)?.has(s.getTime())) continue;
      out.push({ uid: r.uid, title: r.title, start: s, end: length === null ? null : new Date(s.getTime() + length), allDay: r.when.allDay });
    }
  }
  return out.sort((a, b) => a.start.getTime() - b.start.getTime());
}
