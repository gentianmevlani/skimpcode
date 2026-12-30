/**
 * Formatting. Money is integer cents end to end: parsed into BigInt, grouped as
 * text, never divided as a float. A value that is not integer cents renders as
 * an explicit "invalid amount", never as a guessed number.
 */
import type { ViewField } from './types.js';

const CURRENCY_SYMBOL: Record<string, string> = { USD: '$', CAD: 'CA$', AUD: 'A$', EUR: '€', GBP: '£' };

export function toCents(value: unknown): bigint | null {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') return Number.isSafeInteger(value) ? BigInt(value) : null;
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return BigInt(value.trim());
  return null;
}

function group(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** 123456 → "$1,234.56". Returns null when the value is not integer cents. */
export function formatCents(value: unknown, currency = 'USD'): string | null {
  const cents = toCents(value);
  if (cents === null) return null;
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const whole = (abs / 100n).toString();
  const frac = (abs % 100n).toString().padStart(2, '0');
  const symbol = CURRENCY_SYMBOL[currency.toUpperCase()] ?? `${currency.toUpperCase()} `;
  return `${negative ? '-' : ''}${symbol}${group(whole)}.${frac}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-11-01" → "Nov 1, 2026"; "2026-11" → "Nov 2026". Calendar text, no time zone shift. */
export function formatDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(value);
  if (!m) return null;
  const month = MONTHS[Number(m[2]) - 1];
  if (!month) return null;
  return m[3] ? `${month} ${Number(m[3])}, ${m[1]}` : `${month} ${m[1]}`;
}

/** ISO timestamp → "2026-11-01 14:05 UTC". Deterministic, locale-free. */
export function formatAsOf(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
}

function formatNumber(value: unknown): string | null {
  if (typeof value === 'bigint') return group(value.toString());
  if (typeof value === 'number' && Number.isFinite(value)) {
    const [i, f] = String(value).split('.');
    return f ? `${group(i!)}.${f}` : group(i!);
  }
  if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value)) return formatNumber(Number(value));
  return null;
}

export const INVALID = 'invalid amount';

/** Format one cell by its view field type. Unknown fields render as text. */
export function formatValue(value: unknown, field: ViewField | undefined, currency?: string): string {
  if (value === null || value === undefined || value === '') return '—';
  switch (field?.type) {
    case 'Money':
      return formatCents(value, currency) ?? INVALID;
    case 'Int':
    case 'Decimal': {
      const n = formatNumber(value);
      if (n === null) return INVALID;
      if (field.unit === 'percent') return `${n}%`;
      if (field.unit === 'days') return `${n} ${n === '1' ? 'day' : 'days'}`;
      return n;
    }
    case 'Date':
      return formatDate(value) ?? String(value);
    case 'Timestamp':
      return typeof value === 'string' ? formatAsOf(value) : String(value);
    case 'Status':
      return statusLabel(value);
    default:
      return String(value);
  }
}

/** "change_requested" → "Change requested". */
export function statusLabel(value: unknown): string {
  const s = String(value ?? '').replace(/[_-]+/g, ' ').trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : 'Unknown';
}

/** "billed_by_month" → "Billed by month". */
export function viewLabel(viewId: string): string {
  return statusLabel(viewId);
}
