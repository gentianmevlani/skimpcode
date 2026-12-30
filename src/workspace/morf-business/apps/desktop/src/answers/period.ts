/**
 * The period a question is about, as real dates. Morph's range grammar names most periods ("last month", "Q3", "this
 * year"); this adds the ones a week planner needs (next week, last week, the weekend, a weekday) and turns every answer
 * into inclusive civil dates the queries can use.
 */
import { extractRange, type DateRange } from '../../../../packages/morph/src/index.js';
import { anchorMonday, ymd } from './sample/plumbline';

export type PeriodUnit = 'day' | 'week' | 'month' | 'quarter' | 'year' | 'span';

export interface Period {
  /** Inclusive civil dates, YYYY-MM-DD. */
  readonly from: string;
  readonly to: string;
  readonly unit: PeriodUnit;
  /** What the answer calls it: "this week", "October", "the next 30 days". */
  readonly label: string;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const;

const at = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const parse = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y!, m! - 1, d!); };

export function weekOf(monday: Date, label: string): Period {
  return { from: ymd(monday), to: ymd(at(monday, 6)), unit: 'week', label };
}

/** The planned week (anchorMonday): this one on a weekday, the coming one at the weekend. */
export function plannedWeek(now: Date): Period {
  const dow = now.getDay();
  return weekOf(anchorMonday(now), dow === 0 || dow === 6 ? 'the week ahead' : 'this week');
}

/** A calendar month; `m` may run past either end of the year (-1 is last December). */
export function monthPeriod(year: number, month: number, now: Date): Period {
  const first = new Date(year, month, 1);
  const y = first.getFullYear();
  const m = first.getMonth();
  const last = new Date(y, m + 1, 0);
  const current = now.getFullYear() === y && now.getMonth() === m;
  const label = current ? 'this month' : y === now.getFullYear() ? MONTHS[m]! : `${MONTHS[m]} ${y}`;
  return { from: ymd(first), to: ymd(last), unit: 'month', label };
}

function day(d: Date, now: Date): Period {
  const diff = Math.round((startOfDay(d).getTime() - startOfDay(now).getTime()) / 86_400_000);
  const label = diff === 0 ? 'today' : diff === 1 ? 'tomorrow' : diff === -1 ? 'yesterday' : d.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
  return { from: ymd(d), to: ymd(d), unit: 'day', label };
}

/** Morph's range, as dates. */
export function fromRange(range: DateRange, now: Date): Period {
  const today = startOfDay(now);
  if (typeof range === 'object') {
    const from = parse(range.from);
    const to = parse(range.to);
    if (range.from === range.to) return day(from, now);
    const sameMonth = from.getDate() === 1 && at(to, 1).getDate() === 1 && from.getMonth() === to.getMonth();
    if (sameMonth) return monthPeriod(from.getFullYear(), from.getMonth(), now);
    if (from.getMonth() === 0 && from.getDate() === 1 && to.getMonth() === 11 && to.getDate() === 31) {
      return { from: range.from, to: range.to, unit: 'year', label: from.getFullYear() === now.getFullYear() - 1 ? 'last year' : String(from.getFullYear()) };
    }
    const q = Math.floor(from.getMonth() / 3) + 1;
    if (from.getDate() === 1 && from.getMonth() % 3 === 0 && to.getMonth() === from.getMonth() + 2) {
      return { from: range.from, to: range.to, unit: 'quarter', label: `Q${q} ${from.getFullYear()}` };
    }
    return { from: range.from, to: range.to, unit: 'span', label: `${from.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – ${to.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` };
  }
  switch (range) {
    case 'today': return day(today, now);
    case 'week': return plannedWeek(now);
    case 'month': return monthPeriod(now.getFullYear(), now.getMonth(), now);
    case 'quarter': {
      const q0 = Math.floor(now.getMonth() / 3) * 3;
      return { from: ymd(new Date(now.getFullYear(), q0, 1)), to: ymd(new Date(now.getFullYear(), q0 + 3, 0)), unit: 'quarter', label: 'this quarter' };
    }
    case 'ytd': return { from: ymd(new Date(now.getFullYear(), 0, 1)), to: ymd(today), unit: 'year', label: 'this year' };
    case 'last_30d': return { from: ymd(at(today, -29)), to: ymd(today), unit: 'span', label: 'the last 30 days' };
    case 'next_30d': return { from: ymd(today), to: ymd(at(today, 29)), unit: 'span', label: 'the next 30 days' };
  }
}

export interface PeriodFound {
  period?: Period;
  /** The text with the period words taken out. */
  rest: string;
}

/** Find the period a (normalized) question names, if any. */
export function findPeriod(normalized: string, now: Date): PeriodFound {
  const monday = anchorMonday(now);
  const weekend = now.getDay() === 0 || now.getDay() === 6;
  const own: [RegExp, () => Period][] = [
    // At the weekend the planned week already is the coming one, so "next week" is that week, and "last week" the one ending.
    [/\b(?:next|coming|upcoming|following) week\b|\bweek after this\b/, () => weekOf(weekend ? monday : at(monday, 7), 'next week')],
    [/\b(?:last|past|previous|prior) week\b/, () => weekOf(at(monday, -7), 'last week')],
    [/\b(?:this |the )?weekend\b/, () => { const sat = at(now.getDay() === 0 ? at(startOfDay(now), -6) : monday, 5); return { from: ymd(sat), to: ymd(at(sat, 1)), unit: 'span', label: 'the weekend' }; }],
    [/\bmy day\b/, () => day(startOfDay(now), now)],
    [/\b(?:the )?(?:next|coming) (\d{1,2}|two|three|five|seven|ten|fourteen) days\b/, () => {
      const m = normalized.match(/\b(?:next|coming) (\d{1,2}|two|three|five|seven|ten|fourteen) days\b/)!;
      const words: Record<string, number> = { two: 2, three: 3, five: 5, seven: 7, ten: 10, fourteen: 14 };
      const n = Math.max(1, Math.min(60, Number(m[1]) || words[m[1]!] || 7));
      return { from: ymd(startOfDay(now)), to: ymd(at(startOfDay(now), n - 1)), unit: 'span', label: `the next ${n} days` };
    }],
    [/\b(?:the )?next (?:few|couple(?: of)?) days\b/, () => ({ from: ymd(startOfDay(now)), to: ymd(at(startOfDay(now), 3)), unit: 'span', label: 'the next few days' })],
    [/\bnext month\b/, () => monthPeriod(now.getFullYear(), now.getMonth() + 1, now)],
    [/\b(?:this|current) year\b|\bso far this year\b|\byear to date\b|\bytd\b/, () => fromRange('ytd', now)],
  ];
  for (const [re, make] of own) {
    const m = normalized.match(re);
    if (m) return { period: make(), rest: normalized.replace(m[0], ' ').replace(/\s+/g, ' ').trim() };
  }
  const named = normalized.match(new RegExp(`\\b(?:on |for |this )?(${WEEKDAYS.join('|')})\\b`));
  if (named) {
    const d = at(monday, WEEKDAYS.indexOf(named[1] as (typeof WEEKDAYS)[number]));
    return { period: day(d, now), rest: normalized.replace(named[0], ' ').replace(/\s+/g, ' ').trim() };
  }
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const found = extractRange(normalized, now, tz);
  return found.range ? { period: fromRange(found.range, now), rest: found.rest } : { rest: normalized };
}

/**
 * What a longer period is compared with: the quarter before a quarter, the same stretch a year earlier for a year (so a
 * year so far is set against the same part of last year), and the same number of days just before anything else.
 */
export function periodBefore(p: Period, now: Date): Period {
  if (p.unit === 'month') return previousMonth(p, now);
  const from = parse(p.from);
  const to = parse(p.to);
  if (p.unit === 'quarter') {
    return { from: ymd(new Date(from.getFullYear(), from.getMonth() - 3, 1)), to: ymd(new Date(from.getFullYear(), from.getMonth(), 0)), unit: 'quarter', label: 'the quarter before' };
  }
  if (p.unit === 'year') {
    const whole = to.getMonth() === 11 && to.getDate() === 31;
    return { from: ymd(new Date(from.getFullYear() - 1, from.getMonth(), from.getDate())), to: ymd(new Date(to.getFullYear() - 1, to.getMonth(), to.getDate())), unit: 'year', label: whole ? 'the year before' : 'the same point last year' };
  }
  const days = Math.round((to.getTime() - from.getTime()) / 86_400_000) + 1;
  return { from: ymd(at(from, -days)), to: ymd(at(from, -1)), unit: 'span', label: `the ${days} days before` };
}

/** The month before a month period, for "vs last month". */
export function previousMonth(p: Period, now: Date): Period {
  const from = parse(p.from);
  return monthPeriod(from.getFullYear(), from.getMonth() - 1, now);
}
