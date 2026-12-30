/**
 * DateRange grammar for morph. Relative tokens match Lane 2's runtime grammar
 * (`today | week | month | quarter | ytd | last_30d | {from,to}`) and are passed
 * through unresolved: the runtime resolves them in the tenant's time zone. Phrases
 * that name a fixed period ("last month", "Q3", "October", "2025") become an
 * inclusive `{from, to}` of ISO dates, computed from `now` in `timeZone`.
 *
 * Matches packages/runtime/src/views/date-range.ts: presets incl. `next_30d`
 * (30 days starting today), custom `{from, to}` both INCLUSIVE civil dates.
 */
import { z } from 'zod';

export type RelativeRange = 'today' | 'week' | 'month' | 'quarter' | 'ytd' | 'last_30d' | 'next_30d';
export type DateRange = RelativeRange | { from: string; to: string };

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
export const DateRangeSchema = z.union([
  z.enum(['today', 'week', 'month', 'quarter', 'ytd', 'last_30d', 'next_30d']),
  z.object({ from: z.string().regex(ISO_DATE), to: z.string().regex(ISO_DATE) }).strict()
    .refine((r) => r.from <= r.to, 'from must not be after to'),
]);

interface Ymd { y: number; m: number; d: number }

export function todayIn(now: Date, timeZone: string): Ymd {
  const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(now).split('-').map(Number);
  return { y: y!, m: m!, d: d! };
}

const pad = (n: number) => String(n).padStart(2, '0');
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const monthRange = (y: number, m: number) => ({ from: iso(y, m, 1), to: iso(y, m, lastDay(y, m)) });
const quarterRange = (y: number, q: number) => ({ from: iso(y, q * 3 - 2, 1), to: iso(y, q * 3, lastDay(y, q * 3)) });
const yearRange = (y: number) => ({ from: iso(y, 1, 1), to: iso(y, 12, 31) });

const MONTHS: ReadonlyArray<readonly [RegExp, number]> = [
  [/january|jan/, 1], [/february|feb/, 2], [/march/, 3], [/april|apr/, 4], [/may/, 5], [/june/, 6], [/july/, 7],
  [/august|aug/, 8], [/september|sept|sep/, 9], [/october|oct/, 10], [/november|nov/, 11], [/december|dec/, 12],
];
const MONTH_ALT = 'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|apr|aug|sept|sep|oct|nov|dec';

export interface RangeExtraction {
  /** The range the utterance named, if any. */
  range?: DateRange;
  /** Concept for tie-breaking against widget tags: today | week | month | quarter | year. */
  concept?: string;
  /** The normalized text with the range phrase removed. */
  rest: string;
}

type Rule = { re: RegExp; make: (m: RegExpMatchArray, t: Ymd) => { range: DateRange; concept: string } };

const RULES: Rule[] = [
  { re: /\b(?:in the |over the |for the )?(?:last|past|previous|trailing) 30 days\b/, make: () => ({ range: 'last_30d', concept: 'month' }) },
  { re: /\b(?:in the |within the |over the )?(?:next|coming|upcoming) 30 days\b|\bwithin 30 days\b|\bnext month\b/, make: () => ({ range: 'next_30d', concept: 'month' }) },
  { re: /\b(?:last|previous|prior) month\b/, make: (_m, t) => ({ range: t.m === 1 ? monthRange(t.y - 1, 12) : monthRange(t.y, t.m - 1), concept: 'month' }) },
  { re: /\b(?:last|previous|prior) quarter\b/, make: (_m, t) => { const q = Math.ceil(t.m / 3); return { range: q === 1 ? quarterRange(t.y - 1, 4) : quarterRange(t.y, q - 1), concept: 'quarter' }; } },
  { re: /\b(?:this|current) quarter\b|\bquarter to date\b|\bqtd\b|\bquarterly\b/, make: () => ({ range: 'quarter', concept: 'quarter' }) },
  { re: /\bq([1-4])(?: (20\d\d))?\b/, make: (m, t) => {
      const q = Number(m[1]); const y = m[2] ? Number(m[2]) : q > Math.ceil(t.m / 3) ? t.y - 1 : t.y;
      return { range: quarterRange(y, q), concept: 'quarter' };
    } },
  { re: /\b(?:ytd|year to date|this year|so far this year)\b/, make: () => ({ range: 'ytd', concept: 'year' }) },
  { re: /\b(?:last|previous|prior) year\b/, make: (_m, t) => ({ range: yearRange(t.y - 1), concept: 'year' }) },
  { re: new RegExp(`\\b(?:(?:in|for|during|of|since) (${MONTH_ALT})(?: (20\\d\\d))?|(january|february|march|april|june|july|august|september|october|november|december|jan|feb|apr|aug|sept|sep|oct|nov|dec)(?: (20\\d\\d))?|(may) (20\\d\\d))\\b`), make: (m, t) => {
      const name = (m[1] ?? m[3] ?? m[5])!; const yr = m[2] ?? m[4] ?? m[6];
      const month = MONTHS.find(([re]) => new RegExp(`^(?:${re.source})$`).test(name))![1];
      const y = yr ? Number(yr) : month > t.m ? t.y - 1 : t.y;
      return { range: monthRange(y, month), concept: 'month' };
    } },
  { re: /\b(?:in |for |during )?(20\d\d)\b/, make: (m) => ({ range: yearRange(Number(m[1])), concept: 'year' }) },
  { re: /\b(?:this|current) month\b|\bmonth to date\b|\bmtd\b|\bmonthly\b|\bthis month\b/, make: () => ({ range: 'month', concept: 'month' }) },
  { re: /\b(?:this|current) week\b|\bweekly\b|\b(?:by |before |end of )?(?:the )?end of (?:the )?week\b/, make: () => ({ range: 'week', concept: 'week' }) },
  { re: /\byesterday\b/, make: (_m, t) => { const d = new Date(Date.UTC(t.y, t.m - 1, t.d - 1)); const s = iso(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()); return { range: { from: s, to: s }, concept: 'today' }; } },
  { re: /\btomorrow\b/, make: (_m, t) => { const d = new Date(Date.UTC(t.y, t.m - 1, t.d + 1)); const s = iso(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()); return { range: { from: s, to: s }, concept: 'today' }; } },
  { re: /\btoday\b|\btonight\b|\bthis morning\b|\bthis afternoon\b/, make: () => ({ range: 'today', concept: 'today' }) },
  { re: /\bweek\b/, make: () => ({ range: 'week', concept: 'week' }) },
  { re: /\bmonth\b/, make: () => ({ range: 'month', concept: 'month' }) },
];

/** Find the first (most specific) range phrase. One range per utterance. */
export function extractRange(normalized: string, now: Date, timeZone = 'UTC'): RangeExtraction {
  const t = todayIn(now, timeZone);
  for (const rule of RULES) {
    const m = normalized.match(rule.re);
    if (!m) continue;
    const { range, concept } = rule.make(m, t);
    return { range, concept, rest: normalized.replace(m[0], ' ').replace(/\s+/g, ' ').trim() };
  }
  return { rest: normalized };
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parseIso(s: string): Ymd {
  const [y, m, d] = s.split('-').map(Number);
  return { y: y!, m: m!, d: d! };
}

/** Owner-readable label for the explanation line: "Nov 2026", "Q3 2026", "this week", "Oct 3 – Oct 9, 2026". */
export function describeRange(range: DateRange, now: Date, timeZone = 'UTC'): string {
  const t = todayIn(now, timeZone);
  if (typeof range === 'string') {
    switch (range) {
      case 'today': return `today (${MONTH_NAMES[t.m - 1]} ${t.d}, ${t.y})`;
      case 'week': return 'this week';
      case 'month': return `${MONTH_NAMES[t.m - 1]} ${t.y}`;
      case 'quarter': return `Q${Math.ceil(t.m / 3)} ${t.y}`;
      case 'ytd': return `${t.y} to date`;
      case 'last_30d': return 'the last 30 days';
      case 'next_30d': return 'the next 30 days';
    }
  }
  const a = parseIso(range.from); const b = parseIso(range.to);
  if (range.from === range.to) return `${MONTH_NAMES[a.m - 1]} ${a.d}, ${a.y}`;
  if (a.y === b.y && a.d === 1 && a.m === b.m && b.d === lastDay(b.y, b.m)) return `${MONTH_NAMES[a.m - 1]} ${a.y}`;
  if (a.y === b.y && a.d === 1 && a.m % 3 === 1 && b.m === a.m + 2 && b.d === lastDay(b.y, b.m)) return `Q${(a.m + 2) / 3} ${a.y}`;
  if (a.y === b.y && a.m === 1 && a.d === 1 && b.m === 12 && b.d === 31) return String(a.y);
  return `${MONTH_NAMES[a.m - 1]} ${a.d}, ${a.y} – ${MONTH_NAMES[b.m - 1]} ${b.d}, ${b.y}`;
}

export function sameRange(a: DateRange, b: unknown): boolean {
  if (typeof a === 'string') return a === b;
  return typeof b === 'object' && b !== null && (b as { from?: unknown }).from === a.from && (b as { to?: unknown }).to === a.to;
}
