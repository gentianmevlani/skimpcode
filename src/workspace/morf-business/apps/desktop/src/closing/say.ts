/**
 * What Morf says once the day is saved, built only from the confirmed lines: "$412 today across 9 items. Carnitas is
 * out. Jim owes $80." A figure the owner gave as "about" stays "about"; the owner's own total is said back as theirs.
 */
import type { Closing } from './apply';

/** Dollars as written on a receipt: "$412", "$1,248.50". Never rounded to "$1.2K": these are the owner's own numbers. */
export function dollars(n: number): string {
  const whole = Math.abs(n % 1) < 0.005;
  return `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 })}`;
}

/** "a", "a and b", "a, b and c". */
export function andList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

const capital = (s: string) => s.replace(/^[a-z]/, (c) => c.toUpperCase());
const about = (approx: boolean) => (approx ? 'about ' : '');

export function closingLine(closing: Closing): string {
  const parts: string[] = [];
  if (closing.sales.length) {
    const approx = closing.sales.some((s) => s.approx);
    const n = closing.sales.length;
    parts.push(capital(`${about(approx)}${dollars(closing.total)} today across ${n} ${n === 1 ? 'item' : 'items'}.`));
  }
  if (closing.out.length) {
    const names = closing.out.map((o) => o.item);
    parts.push(`${capital(andList(names))} ${names.length === 1 ? 'is' : 'are'} out.`);
  }
  if (closing.tabs.length) {
    const [first, ...rest] = closing.tabs;
    const owed = [`${first!.name} owes ${about(first!.approx)}${dollars(first!.amount)}`, ...rest.map((t) => `${t.name} ${about(t.approx)}${dollars(t.amount)}`)];
    parts.push(`${andList(owed)}.`);
  }
  if (closing.took.length) {
    const said = closing.took.map((t) => `${about(t.approx)}${dollars(t.amount)}${t.label ? ` ${t.label}` : ''}`);
    parts.push(`You said ${andList(said)}.`);
  }
  return parts.join(' ') || 'Nothing to save.';
}
