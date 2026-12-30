/** The replay's 12-month window and its month arithmetic, shared by the jobs engine (engine.ts) and the sales one (sales.ts). */
import type { CashTotals, LowPoint } from './types';

export const MONTHS = 12;
export const cents = (n: number): number => Math.round(n * 100) / 100;
const pad = (n: number): string => String(n).padStart(2, '0');
/** YYYY-MM for a month index (months since year 0). */
export const monthKey = (index: number): string => `${Math.floor(index / 12)}-${pad((index % 12) + 1)}`;
/** Months since year 0 for a YYYY-MM-DD (or YYYY-MM) string. */
export const monthIndex = (date: string): number => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
export const firstDay = (index: number): string => `${Math.floor(index / 12)}-${pad((index % 12) + 1)}-01`;

export interface Window { readonly first: number; readonly last: number }

export function windowFor(now: Date): Window {
  const last = now.getFullYear() * 12 + now.getMonth();
  return { first: last - (MONTHS - 1), last };
}

/** One month's money in and money out, dollars. */
export interface Line { readonly in: number; readonly out: number }

export function runningTotals(lines: readonly Line[]): number[] {
  const out: number[] = [];
  let total = 0;
  for (const line of lines) { total = cents(total + line.in - line.out); out.push(total); }
  return out;
}

export const totalsOf = (lines: readonly Line[]): CashTotals => {
  const moneyIn = cents(lines.reduce((s, l) => s + l.in, 0));
  const moneyOut = cents(lines.reduce((s, l) => s + l.out, 0));
  return { moneyIn, moneyOut, net: cents(moneyIn - moneyOut) };
};

/** The lowest running total, from month `start` of the window on (months before it have no records to be low in). */
export function lowestOf(points: readonly number[], win: Window, start = 0): LowPoint {
  let at = Math.max(0, Math.min(start, points.length - 1));
  points.forEach((v, i) => { if (i >= start && v < points[at]!) at = i; });
  return { month: monthKey(win.first + at), amount: points[at] ?? 0 };
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** "March 2026" for "2026-03". */
export const monthWords = (key: string): string => `${MONTH_NAMES[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`;

/** "Based on 1,204 sales over 4 months (since August 2026)". */
export function basisText(records: number, noun: readonly [one: string, many: string], months: number, since: string | null): string {
  if (!records) return `There are no ${noun[1]} in the last 12 months to replay.`;
  const span = `${months} ${months === 1 ? 'month' : 'months'}`;
  return `Based on ${records.toLocaleString('en-US')} ${records === 1 ? noun[0] : noun[1]} over ${span}${since && months < MONTHS ? ` (since ${monthWords(since)})` : ''}.`;
}
