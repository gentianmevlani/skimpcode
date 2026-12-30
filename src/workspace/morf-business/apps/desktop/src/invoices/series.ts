/**
 * Invoices made from other invoices: the next one of a repeating invoice, and a credit note that takes back an issued
 * one. Pure: they take the business's invoices and return new records; the runtime saves them.
 */
import { balance, credited, newId, nextInvoiceNumber, paid, totals, ymd, type Invoice, type Repeat } from './model';
import type { Numbering } from './numbering';
import { plusDays, termsDue } from './terms';

// ── Repeating invoices ───────────────────────────────────────────────────────────────────────────────────────────────

const MONTHS: Readonly<Record<Repeat['every'], number>> = { month: 1, quarter: 3, year: 12 };

/** The date `months` months on, the day clamped to the month's last (Jan 31 + 1 month → Feb 28 or 29). */
export function addMonths(day: string, months: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const first = new Date(Date.UTC(y!, m! - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return `${first.getUTCFullYear()}-${String(first.getUTCMonth() + 1).padStart(2, '0')}-${String(Math.min(d!, last)).padStart(2, '0')}`;
}

const daysBetween = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** The first invoice of a series and every copy made of it so far. */
function seriesOf(invoice: Invoice, existing: readonly Invoice[]): { first: Invoice; members: Invoice[] } {
  const firstId = invoice.repeatOf ?? invoice.id;
  const first = existing.find((i) => i.id === firstId) ?? invoice;
  const members = [first, ...existing.filter((i) => i.repeatOf === firstId && i.id !== first.id)];
  if (!members.some((i) => i.id === invoice.id)) members.push(invoice);
  return { first, members };
}

/** When the series' next invoice is dated: the first's date plus one period per invoice made, so days never drift. */
export function nextRepeatDate(invoice: Invoice, existing: readonly Invoice[] = []): string | null {
  const { first, members } = seriesOf(invoice, existing);
  const repeat = first.repeat ?? invoice.repeat;
  if (!repeat) return null;
  const next = addMonths(first.issued, MONTHS[repeat.every] * members.length);
  return repeat.until && next > repeat.until ? null : next;
}

/**
 * The next invoice of a repeating one: a draft copy dated one period on, with a new number, no payments, linked to the
 * first of the series. Null when it doesn't repeat, or the next date is past `until`.
 */
export function nextRecurring(invoice: Invoice, today: Date | string, existing: readonly Invoice[] = [], numbering: Numbering | null = null): Invoice | null {
  const { first } = seriesOf(invoice, existing);
  const issued = nextRepeatDate(invoice, existing);
  if (!issued || invoice.kind === 'credit') return null;
  const now = typeof today === 'string' ? new Date(`${today}T12:00:00`) : today;
  const [y, m, d] = issued.split('-').map(Number);
  const issuedAt = new Date(y!, m! - 1, d!, 12);
  const due = first.terms ? termsDue(first.terms, issued) : plusDays(issued, Math.max(0, daysBetween(first.issued, first.due)));
  const { sentTo: _sentTo, credits: _credits, ...rest } = first;
  return {
    ...rest,
    id: newId(now),
    number: nextInvoiceNumber(existing.length ? existing : [invoice], numbering, issuedAt),
    issued,
    due,
    lines: first.lines.map((l) => ({ ...l, id: newId(now) })),
    status: 'draft',
    done: false,
    payments: [],
    savedAt: null,
    sentAt: null,
    rev: 0,
    hand: {},
    repeatOf: first.id,
  };
}

/** Repeating invoices whose next one is due by today and not made yet: the newest of each series. */
export function repeatsDue(all: readonly Invoice[], today: string): Invoice[] {
  const firsts = all.filter((i) => i.repeat && !i.repeatOf && i.status !== 'void' && i.kind !== 'credit');
  return firsts.filter((first) => { const next = nextRepeatDate(first, all); return next !== null && next <= today; });
}

// ── Credit notes ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** The next credit note number: CN-0001 counting up. */
export function nextCreditNumber(existing: readonly Invoice[]): string {
  const highest = existing.filter((i) => i.kind === 'credit').reduce((n, i) => { const m = /^CN-(\d+)$/.exec(i.number); return m ? Math.max(n, Number(m[1])) : n; }, 0);
  return `CN-${String(highest + 1).padStart(4, '0')}`;
}

/** Why an invoice can't be credited, or null. */
export function cannotCredit(invoice: Invoice): string | null {
  if (invoice.kind === 'credit') return `${invoice.number} is a credit note.`;
  if (invoice.status !== 'issued') return `${invoice.number} isn't issued, so there is nothing to credit.`;
  if (balance(invoice) <= 0) return `${invoice.number} is settled, so there is nothing left to credit.`;
  return null;
}

/**
 * A credit note for an invoice: its lines negated, the same tax and discount, its own CN- number, linked to the
 * invoice. Issued on the day it is made; `applyCredit` takes it off what the invoice owes.
 */
export function createCreditNote(invoice: Invoice, existing: readonly Invoice[] = [], now: Date = new Date()): Invoice {
  const { terms: _t, repeat: _r, repeatOf: _o, credits: _c, sentTo: _s, ...rest } = invoice;
  return {
    ...rest,
    id: newId(now),
    kind: 'credit',
    creditFor: invoice.id,
    number: nextCreditNumber(existing),
    issued: ymd(now),
    due: ymd(now),
    lines: invoice.lines.map((l) => ({ ...l, id: newId(now), rate: l.rate === 0 ? 0 : -Math.abs(l.rate) })),
    note: `Credit for ${invoice.number}.`,
    status: 'issued',
    done: true,
    payments: [],
    savedAt: now.toISOString(),
    sentAt: null,
    rev: 0,
    hand: {},
  };
}

/** The invoice with the credit note taken off what it owes (never more than it still owes). */
export function applyCredit(invoice: Invoice, note: Invoice, now: Date = new Date()): Invoice {
  const owed = Math.max(0, totals(invoice).total - paid(invoice) - credited(invoice));
  const amount = Math.min(owed, Math.abs(totals(note).total));
  if (amount <= 0 || (invoice.credits ?? []).some((c) => c.id === note.id)) return invoice;
  return { ...invoice, credits: [...(invoice.credits ?? []), { id: note.id, amount, date: ymd(now) }], rev: invoice.rev + 1 };
}
