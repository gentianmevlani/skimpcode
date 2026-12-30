/**
 * How a business numbers its invoices: a prefix ("INV-"), how many digits, and whether the count starts again each
 * year ("INV-2026-0001"). A business with no setting keeps the numbers it always had (model.ts `newInvoice`). Pure.
 */
export interface Numbering {
  readonly prefix: string;
  readonly padding: number;
  readonly reset: 'never' | 'yearly';
}

export const DEFAULT_NUMBERING: Numbering = { prefix: 'INV-', padding: 4, reset: 'never' };

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function cleanNumbering(raw: unknown): Numbering | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const prefix = typeof r.prefix === 'string' ? r.prefix.replace(/[^A-Za-z0-9/_-]/g, '').slice(0, 8) : DEFAULT_NUMBERING.prefix;
  const padding = typeof r.padding === 'number' && Number.isInteger(r.padding) && r.padding >= 1 && r.padding <= 6 ? r.padding : DEFAULT_NUMBERING.padding;
  const reset = r.reset === 'yearly' ? 'yearly' : 'never';
  return { prefix, padding, reset };
}

/** The next number in this format, after the numbers already used. */
export function nextNumber(used: readonly string[], format: Numbering, now: Date): string {
  const year = now.getFullYear();
  const lead = format.reset === 'yearly' ? `${format.prefix}${year}-` : format.prefix;
  const pattern = new RegExp(`^${escape(lead)}(\\d+)$`);
  const highest = used.reduce((n, number) => { const m = pattern.exec(number); return m ? Math.max(n, Number(m[1])) : n; }, 0);
  return `${lead}${String(highest + 1).padStart(format.padding, '0')}`;
}
