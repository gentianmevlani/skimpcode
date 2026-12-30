/**
 * Numbers on the records come from code, never from the model. The model is asked only to copy the photo's writing line
 * by line and to point at the lines holding the shop or customer, the total and the date. This file finds the amount and
 * the date in that copied text. Anything it cannot read stays empty for the owner to fill in. It never guesses: no
 * "biggest number on the slip", and no photo day standing in for a date it could not find.
 */
import type { DraftFields, DraftKind } from './photo-drafts.js';

const ASK_TAIL =
  'Answer with only this JSON, nothing else: {"lines": [string], "party": number|null, "total": number|null, "date": number|null, "about": string, "number": string}.';

/** The question sent with the photo. The model copies; it never adds up or works anything out. */
export const SLIP_ASK: Readonly<Record<DraftKind, string>> = {
  receipt:
    'This is a photo of a receipt: money the business paid. Copy every line of writing you can read, top to bottom, exactly as written, into "lines". Do not add up or work anything out. ' +
    'Then answer "party": the index in lines of the shop or business that was paid; "total": the index of the line with the total paid; "date": the index of the line with the date. ' +
    'Each is null when you cannot see it. "about": up to 8 words from the photo for what was bought, or "". "number": "". ' +
    ASK_TAIL,
  invoice:
    'This is a photo of an invoice: money a customer owes the business. Copy every line of writing you can read, top to bottom, exactly as written, into "lines". Do not add up or work anything out. ' +
    'Then answer "party": the index in lines of the customer the invoice is to (billed to); "total": the index of the line with the amount due; "date": the index of the line with the invoice date. ' +
    'Each is null when you cannot see it. "about": up to 8 words from the photo for what the work or goods were, or "". "number": the invoice number exactly as written, or "". ' +
    ASK_TAIL,
};

export interface SlipReading {
  readonly lines: readonly string[];
  /** Index into lines, or null. */
  readonly party: number | null;
  readonly total: number | null;
  readonly date: number | null;
  readonly about: string;
  readonly number: string;
}

const CONTROL = /[\u0000-\u001f\u007f]/g;
const clean = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(CONTROL, ' ').trim().slice(0, max).trim() : '');

/** The model's answer to SLIP_ASK, or null when it is not an object with a lines list. Models wrap JSON in code fences, so only the braces count. */
export function parseSlipAnswer(text: string): SlipReading | null {
  if (typeof text !== 'string') return null;
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(a, b + 1));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (!Array.isArray(o.lines)) return null;
  // Indexes mean positions in the model's own list, so map them to the kept list (empty lines are dropped) rather than reuse them.
  const kept: string[] = [];
  const newIndex = new Map<number, number>();
  o.lines.forEach((l, i) => {
    if (kept.length >= 80) return;
    const s = clean(l, 160);
    if (!s) return;
    newIndex.set(i, kept.length);
    kept.push(s);
  });
  const index = (v: unknown): number | null => {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v >= (o.lines as unknown[]).length) return null;
    return newIndex.get(v) ?? null;
  };
  return { lines: kept, party: index(o.party), total: index(o.total), date: index(o.date), about: clean(o.about, 120), number: clean(o.number, 40) };
}

const MAX_MONEY = 9_999_999.99;

/** Money text to a number. Takes '$1,234.50', '1234.5', 'USD 84.12'. Refuses anything that is not exactly one positive figure. */
export function parseAmount(text: string): number | null {
  if (typeof text !== 'string') return null;
  const t = text.trim().replace(/^(?:USD|US\$|\$)\s*/i, '').replace(/\s*USD$/i, '').trim();
  if (!/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?$/.test(t)) return null;
  const n = Math.round(Number(t.replace(/,/g, '')) * 100) / 100;
  return Number.isFinite(n) && n > 0 && n <= MAX_MONEY ? n : null;
}

/** The money figure on one copied line: skips masked card numbers, reference numbers, percentages, dates and times. */
export function amountOnLine(line: string): number | null {
  const found: { text: string; cents: boolean; value: number }[] = [];
  const re = /\$?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) {
    const before = line.slice(0, m.index);
    const after = line.slice(m.index + m[0].length);
    if (/[*xX#/:]$/.test(before) || /^[%/:]/.test(after)) continue;
    if (/\d-$/.test(before) || /^-\d/.test(after)) continue;
    const value = parseAmount(m[0]);
    if (value === null) continue;
    found.push({ text: m[0], cents: /\.\d\d$/.test(m[0]), value });
  }
  const withCents = found.filter((f) => f.cents);
  const pick = withCents.length ? withCents[withCents.length - 1] : found[found.length - 1];
  return pick ? pick.value : null;
}

/** The local YYYY-MM-DD of an ISO time, '' when it is not a time. */
export function localDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const MONTHS = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const monthNumber = (s: string): number => ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(s.slice(0, 3).toLowerCase()) + 1;
const fullYear = (s: string): number => (s.length === 2 ? 2000 + Number(s) : Number(s));

/** Date patterns, each giving [year, month, day]. A date with dots is day first; with slashes or dashes it is month first (US). */
const DATE_FORMS: readonly { re: RegExp; pick: (m: RegExpExecArray) => [number, number, number] }[] = [
  { re: /\b(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?![\d:])/g, pick: (m) => [Number(m[1]), Number(m[2]), Number(m[3])] },
  { re: /\b(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})(?![\d:])/g, pick: (m) => [fullYear(m[3]), Number(m[1]), Number(m[2])] },
  { re: /\b(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})(?![\d:])/g, pick: (m) => [fullYear(m[3]), Number(m[2]), Number(m[1])] },
  { re: new RegExp(`\\b(${MONTHS})\\.?\\s*(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4}|\\d{2})(?![\\d:])`, 'gi'), pick: (m) => [fullYear(m[3]), monthNumber(m[1]), Number(m[2])] },
  { re: new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTHS})\\.?,?\\s+(\\d{4}|\\d{2})(?![\\d:])`, 'gi'), pick: (m) => [fullYear(m[3]), monthNumber(m[2]), Number(m[1])] },
];

const pad2 = (n: number) => String(n).padStart(2, '0');

/** The first date in the text as YYYY-MM-DD. Must be a real day, in 2000 or later, and no later than the day after the photo was taken. */
export function parseSlipDate(text: string, takenAt: string): string | null {
  if (typeof text !== 'string') return null;
  const taken = localDay(takenAt);
  let latest = '';
  if (taken) {
    const [y, m, d] = taken.split('-').map(Number);
    const next = new Date(Date.UTC(y, m - 1, d + 1));
    latest = `${next.getUTCFullYear()}-${pad2(next.getUTCMonth() + 1)}-${pad2(next.getUTCDate())}`;
  }
  const hits: { at: number; ymd: [number, number, number] }[] = [];
  for (const form of DATE_FORMS) {
    form.re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = form.re.exec(text))) hits.push({ at: m.index, ymd: form.pick(m) });
  }
  hits.sort((a, b) => a.at - b.at);
  for (const { ymd: [y, mo, d] } of hits) {
    const probe = new Date(Date.UTC(y, mo - 1, d));
    if (mo < 1 || mo > 12 || probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) continue;
    const day = `${y}-${pad2(mo)}-${pad2(d)}`;
    if (day < '2000-01-01' || (latest && day > latest)) continue;
    return day;
  }
  return null;
}

const TOTAL_LINE = /\b(grand total|total due|amount due|balance due|total)\b/i;
/** Total words that leave no doubt, even on a line that also names tax ('Total due incl. tax 51.70'). */
const FIRM_TOTAL = /\b(grand total|total due|amount due|balance due)\b/i;
/** A figure on these lines is not what was paid or owed: the tax, a subtotal, the cash handed over, the change, a discount, a tip. */
const NOT_THE_TOTAL = /\b(tax|vat|gst|hst|sub-?\s?total|change|cash|tender(?:ed)?|discount|savings?|tip|gratuity)\b/i;
/** The model can point at the wrong line, like 'TAX 3.94' just above 'TOTAL $51.70' (tests/capture-acceptance.test.ts). */
const notTheTotal = (line: string): boolean => NOT_THE_TOTAL.test(line) && !FIRM_TOTAL.test(line);
const isTotalLine = (line: string): boolean => FIRM_TOTAL.test(line) || (TOTAL_LINE.test(line) && !notTheTotal(line));

/** The fields the card starts with. Only what code could read; everything else stays '' for the owner. */
export function fieldsFromReading(kind: DraftKind, reading: SlipReading, takenAt: string): DraftFields {
  const { lines } = reading;
  const at = (i: number | null): string | null => (i !== null && i >= 0 && i < lines.length ? lines[i] : null);
  const party = (at(reading.party) ?? '').trim().slice(0, 120);

  let amount: number | null = null;
  // The pointed line counts unless it plainly holds tax, a subtotal, cash, change, a discount or a tip; then (or when it
  // has no figure) the last real total line is used. Neither found: the amount stays empty for the owner.
  const totalLine = at(reading.total);
  if (totalLine !== null && !notTheTotal(totalLine)) amount = amountOnLine(totalLine);
  if (amount === null) {
    for (let i = lines.length - 1; i >= 0 && amount === null; i--) {
      if (isTotalLine(lines[i])) amount = amountOnLine(lines[i]);
    }
  }

  let date: string | null = null;
  const dateLine = at(reading.date);
  if (dateLine !== null) date = parseSlipDate(dateLine, takenAt);
  if (date === null) {
    for (const l of lines) {
      date = parseSlipDate(l, takenAt);
      if (date !== null) break;
    }
  }

  return {
    party,
    amount: amount === null ? '' : amount.toFixed(2),
    date: date ?? '',
    about: reading.about,
    number: kind === 'invoice' ? reading.number : '',
  };
}
