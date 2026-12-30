/**
 * Payment terms: when an invoice is due, in one payment or several, and an early-payment discount. Pure: dates are
 * YYYY-MM-DD strings, amounts integer cents. Nothing here reads storage.
 *
 * Rules: lines are taken in order; a percent line is round(total × pct / 100) cents, a fixed line its value in cents,
 * and the last line always takes what is left, so the installments add up to the total exactly. Each line's date counts
 * from the issue date; the invoice is due on the latest one. An early discount ("pay within 10 days, take 2% off") only
 * goes with terms of one payment for the whole amount.
 */

export type TermsLineKind = 'percent' | 'fixed' | 'balance';
export type TermsDelay = 'days_after' | 'end_of_month_plus' | 'end_of_next_month_plus' | 'day_of_next_month';

export interface TermsLine {
  readonly kind: TermsLineKind;
  /** Percent (0–100) for `percent`, cents for `fixed`; ignored for `balance`. */
  readonly value: number;
  readonly delay: TermsDelay;
  readonly days: number;
  /** For `day_of_next_month`: the day to pay on; 0 or less is the last day of that month. */
  readonly dayOfMonth?: number;
}

export interface PaymentTerms {
  readonly lines: readonly TermsLine[];
  readonly earlyDiscount?: { readonly percent: number; readonly days: number };
}

export interface Installment { readonly due: string; readonly amount: number }

// ── Dates ────────────────────────────────────────────────────────────────────────────────────────────────────────────

const parts = (day: string): [number, number, number] => { const [y, m, d] = day.split('-').map(Number); return [y!, m! - 1, d!]; };
const fmt = (date: Date): string => `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
const at = (y: number, m: number, d: number): string => fmt(new Date(Date.UTC(y, m, d)));
const lastDay = (y: number, m: number): number => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();

export const plusDays = (day: string, n: number): string => { const [y, m, d] = parts(day); return at(y, m, d + n); };

/** The date one terms line falls due, counted from the issue date. */
export function lineDue(issued: string, line: Pick<TermsLine, 'delay' | 'days' | 'dayOfMonth'>): string {
  const [y, m] = parts(issued);
  switch (line.delay) {
    case 'days_after': return plusDays(issued, line.days);
    // Day 0 of the month after is the last day of the month wanted.
    case 'end_of_month_plus': return plusDays(fmt(new Date(Date.UTC(y, m + 1, 0))), line.days);
    case 'end_of_next_month_plus': return plusDays(fmt(new Date(Date.UTC(y, m + 2, 0))), line.days);
    case 'day_of_next_month': {
      const [ay, am] = parts(plusDays(issued, line.days));
      const ny = am === 11 ? ay + 1 : ay, nm = (am + 1) % 12;
      const want = line.dayOfMonth ?? 0;
      return at(ny, nm, want <= 0 ? lastDay(ny, nm) : Math.min(want, lastDay(ny, nm)));
    }
  }
}

// ── Amounts ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The installments for a total: one per line, in order, the last taking the remainder. */
export function installments(terms: PaymentTerms, total: number, issued: string): Installment[] {
  let left = total;
  return terms.lines.map((line, i) => {
    const last = i === terms.lines.length - 1;
    const amount = last || line.kind === 'balance' ? left : line.kind === 'percent' ? Math.round((total * line.value) / 100) : line.value;
    left -= amount;
    return { due: lineDue(issued, line), amount };
  });
}

/** The invoice's due date under these terms: the latest installment. */
export function termsDue(terms: PaymentTerms, issued: string): string {
  return terms.lines.map((l) => lineDue(issued, l)).reduce((a, b) => (b > a ? b : a), issued);
}

/** Whether these terms are one payment of the whole amount, the only terms an early discount goes with. */
export const singleFull = (terms: Pick<PaymentTerms, 'lines'>): boolean =>
  terms.lines.length === 1 && (terms.lines[0]!.kind === 'balance' || (terms.lines[0]!.kind === 'percent' && terms.lines[0]!.value === 100));

/** "Pay by <date>, take X% off": the date and what is paid then, or null when the terms carry no valid discount. */
export function earlyDiscountOf(terms: PaymentTerms, total: number, issued: string): { readonly by: string; readonly percent: number; readonly amount: number } | null {
  const e = terms.earlyDiscount;
  if (!e || !singleFull(terms) || e.percent <= 0) return null;
  return { by: plusDays(issued, e.days), percent: e.percent, amount: total - Math.round((total * e.percent) / 100) };
}

// ── Checking what was kept or typed ──────────────────────────────────────────────────────────────────────────────────

const DELAYS: readonly TermsDelay[] = ['days_after', 'end_of_month_plus', 'end_of_next_month_plus', 'day_of_next_month'];
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const intIn = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;

/** Terms as stored or typed, or null when they are not terms Morf can keep (the parser then drops them). */
export function cleanTerms(raw: unknown): PaymentTerms | null {
  if (!isRecord(raw) || !Array.isArray(raw.lines) || raw.lines.length < 1 || raw.lines.length > 12) return null;
  const lines: TermsLine[] = [];
  let percent = 0;
  for (const [i, l] of raw.lines.entries()) {
    if (!isRecord(l) || !['percent', 'fixed', 'balance'].includes(String(l.kind)) || !DELAYS.includes(l.delay as TermsDelay) || !intIn(l.days, 0, 3650)) return null;
    const kind = l.kind as TermsLineKind;
    if (kind === 'balance' && i !== raw.lines.length - 1) return null;
    let value = 0;
    if (kind === 'percent') { if (typeof l.value !== 'number' || !Number.isFinite(l.value) || l.value <= 0 || l.value > 100) return null; value = l.value; percent += value; }
    if (kind === 'fixed') { if (!intIn(l.value, 0, 100_000_000_000)) return null; value = l.value; }
    const dom = l.delay === 'day_of_next_month' ? (intIn(l.dayOfMonth, -31, 31) ? l.dayOfMonth : 0) : undefined;
    lines.push({ kind, value, delay: l.delay as TermsDelay, days: l.days, ...(dom !== undefined ? { dayOfMonth: dom } : {}) });
  }
  if (percent > 100) return null;
  const terms: PaymentTerms = { lines };
  const e = raw.earlyDiscount;
  if (isRecord(e) && typeof e.percent === 'number' && e.percent > 0 && e.percent < 100 && intIn(e.days, 0, 365) && singleFull(terms)) {
    return { lines, earlyDiscount: { percent: e.percent, days: e.days } };
  }
  return terms;
}

// ── The presets owners pick from ─────────────────────────────────────────────────────────────────────────────────────

const whole = (delay: TermsDelay, days: number): TermsLine => ({ kind: 'balance', value: 0, delay, days });
export const netTerms = (days: number): PaymentTerms => ({ lines: [whole('days_after', days)] });

export const TERMS_PRESETS = [
  { id: 'receipt', name: 'Due on receipt', terms: netTerms(0) },
  { id: 'net7', name: 'Net 7', terms: netTerms(7) },
  { id: 'net14', name: 'Net 14', terms: netTerms(14) },
  { id: 'net15', name: 'Net 15', terms: netTerms(15) },
  { id: 'net30', name: 'Net 30', terms: netTerms(30) },
  { id: 'net45', name: 'Net 45', terms: netTerms(45) },
  { id: 'net60', name: 'Net 60', terms: netTerms(60) },
  { id: 'eonm', name: 'End of next month', terms: { lines: [whole('end_of_next_month_plus', 0)] } },
  { id: 'half', name: '50% now, 50% in 30 days', terms: { lines: [{ kind: 'percent', value: 50, delay: 'days_after', days: 0 }, whole('days_after', 30)] } },
  { id: '2-10-net30', name: '2% off in 10 days, Net 30', terms: { lines: [whole('days_after', 30)], earlyDiscount: { percent: 2, days: 10 } } },
] as const satisfies readonly { id: string; name: string; terms: PaymentTerms }[];

export type TermsPresetId = (typeof TERMS_PRESETS)[number]['id'];
export const termsPreset = (id: string): PaymentTerms | null => TERMS_PRESETS.find((p) => p.id === id)?.terms ?? null;
/** The preset these terms are, or 'custom'. */
export function presetOf(terms: PaymentTerms): TermsPresetId | 'custom' {
  const key = JSON.stringify(cleanTerms(terms));
  return TERMS_PRESETS.find((p) => JSON.stringify(cleanTerms(p.terms)) === key)?.id ?? 'custom';
}
/** "Net 30", "50% now, 50% in 30 days", or "2 payments" for terms the owner made. */
export function termsLabel(terms: PaymentTerms): string {
  const id = presetOf(terms);
  if (id !== 'custom') return TERMS_PRESETS.find((p) => p.id === id)!.name;
  return terms.lines.length === 1 ? 'One payment' : `${terms.lines.length} payments`;
}
