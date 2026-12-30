/**
 * Invoices Morf builds by talking (owner, 2026-11-11: "morf build an invoice for peter tran, it makes the widget of an
 * invoice with peter trans name, and then morf asks, okay what did you charge peter and for what type of work? he says it
 * in plain english and morf builds it, adds up all the invoice lines, and puts a total").
 *
 * Plumbline as one workflow (owner, 2026-11-11, prompts 9 and 17): an invoice prepared from a job carries the job and its
 * customer; creating, saving, issuing, sending and recording a payment are distinct steps with accurate states (a saved
 * draft is not issued, saving completes no job and records no payment); manual changes stay authoritative over later
 * agent operations (`rev` and `hand`, applied in draft.ts).
 *
 * Kept on this Mac (localStorage), one ledger per business: the owner's account and the DEMO business never share a list
 * (`ledgerKey`). Mapped account entries are retained source history. Their new financial writes use the native invoice/funds
 * kernels. An unmapped business keeps its own scoped writer until an explicit migration exists. Its amounts use integer cents.
 */
import { centsToMajor } from '../data/money';
import { formatUsdCents } from '../data/money-format';
import { business, currentUnmappedBusiness } from '../plumbline/business-context';
import { nextNumber, type Numbering } from './numbering';
import { cashRound, cleanRounding, type CashRounding } from './rounding';
import { cleanTerms, termsDue, type PaymentTerms } from './terms';

export interface InvoiceLine {
  readonly id: string;
  readonly description: string;
  readonly quantity: number;
  /** "hour", "item"…; null for a flat charge. */
  readonly unit: string | null;
  /** Cents per unit. Negative only on a credit note's lines. */
  readonly rate: number;
  /** Percent off this line (0–100); absent for none. */
  readonly discountPercent?: number;
}

/** `draft` until the owner issues it; `void` when cancelled after issuing. Paid and part-paid follow from `payments`. */
export type InvoiceStatus = 'draft' | 'issued' | 'void';
/** What the owner sees: the record's status, with what the payments recorded against it say. */
export type InvoiceState = 'draft' | 'issued' | 'part paid' | 'paid' | 'credited' | 'void';

/** A credit note applied against an invoice: what it took off what the invoice owes. */
export interface CreditApplied {
  /** The credit note's id. */
  readonly id: string;
  /** Cents taken off. */
  readonly amount: number;
  /** YYYY-MM-DD. */
  readonly date: string;
}

/** How often an invoice repeats, and until when. */
export interface Repeat { readonly every: 'month' | 'quarter' | 'year'; readonly until?: string }

export interface Payment {
  readonly id: string;
  /** Cents. */
  readonly amount: number;
  /** YYYY-MM-DD. */
  readonly date: string;
}

/** The job an invoice was prepared from, as the business's records had it then. */
export interface JobLink { readonly id: string; readonly number: string; readonly name: string; readonly address: string | null }
/**
 * What else an invoice bills, for businesses beyond field jobs (business/: a project's milestone, an order, a booking).
 * Optional: Plumbline's invoices carry `job` and no subject.
 */
export interface SubjectLink { readonly kind: 'milestone' | 'order' | 'booking'; readonly id: string; readonly label: string; readonly parentId: string | null }
/** The customer it is made out to, from the business's records. */
export interface CustomerLink { readonly id: string; readonly name: string; readonly contact: string | null; readonly email: string | null }

export interface Invoice {
  readonly id: string;
  /** INV-0001, counting up in this business's ledger. */
  readonly number: string;
  readonly from: string;
  readonly billTo: string;
  /** YYYY-MM-DD. */
  readonly issued: string;
  readonly due: string;
  readonly lines: readonly InvoiceLine[];
  /** Percent, e.g. 8.25; 0 for none. */
  readonly taxRate: number;
  /** Cents off the subtotal. */
  readonly discount: number;
  readonly note: string;
  /** The owner said the conversation about it is over ("that's it"). Not a status: a finished draft is still a draft. */
  readonly done: boolean;
  readonly status: InvoiceStatus;
  /** ISO 4217, from the job when it came from one. */
  readonly currency: string;
  readonly job: JobLink | null;
  readonly customer: CustomerLink | null;
  /** The milestone, order or booking it bills, when it came from one. */
  readonly subject?: SubjectLink | null;
  readonly payments: readonly Payment[];
  /** When the owner last saved it on purpose (ISO). Changes are kept as they happen; this says it was saved as a draft. */
  readonly savedAt: string | null;
  /** When a provider confirmed it was sent (ISO). Null: never sent. */
  readonly sentAt: string | null;
  /** Where it was sent, once it was. */
  readonly sentTo?: string | null;
  /** Counts every change. */
  readonly rev: number;
  /** The `rev` of the owner's last change by hand to each field (`billTo`, `taxRate`, `line:<id>:rate`, …). */
  readonly hand: Readonly<Record<string, number>>;
  /** Payment terms: when it is due, in one payment or several. Absent: due on `due`, as before. */
  readonly terms?: PaymentTerms;
  /** It repeats: a new invoice like it every month, quarter or year. */
  readonly repeat?: Repeat;
  /** The first invoice of the series this one repeats. */
  readonly repeatOf?: string;
  /** 'credit' for a credit note; absent for an invoice. */
  readonly kind?: 'invoice' | 'credit';
  /** For a credit note: the invoice it credits. */
  readonly creditFor?: string;
  /** Credit notes applied against this invoice. */
  readonly credits?: readonly CreditApplied[];
  /** Cash rounding of the total, as the business had it when the invoice was made. */
  readonly cashRounding?: CashRounding;
}

export const INVOICES_KEY = 'morf.invoices.v1';
export const INVOICES_CHANGED = 'morf:invoices-changed';
export const UNASSIGNED_INVOICE_SOURCE_NOTICE = 'Unassigned invoice source data remains on this Mac. It has no verified business assignment and has not been moved into this business or counted in its invoices, balances or recorded cash. Review the original source before any assignment.';
export const NATIVE_FINANCE_REVIEW_EVENT = 'morf:review-native-finance';
export const NATIVE_FINANCE_REQUIRED = 'Open Invoices to review original work and record financial changes with their evidence. Older invoice history is read-only; no invoice or payment was changed.';
export const legacyInvoiceWritesAllowed = (scope: string): boolean => {
  if (scope.startsWith('demo:')) return true;
  const active = business.get();
  return scope.startsWith('business:') && active.scope === scope && active.store === null && currentUnmappedBusiness() !== null;
};
export const reportedInvoiceSource = (scope: string): boolean => !scope.startsWith('demo:') && !(business.get().scope === scope && business.get().demo);
export function requestNativeInvoiceReview(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(NATIVE_FINANCE_REVIEW_EVENT));
}
const SETTINGS_KEY = 'morf.invoice-settings.v1';
const PREFIX = 'invoice:';
const DEFAULT_DUE_DAYS = 30;

/**
 * The ledger a business's invoices are kept in. '' holds the original unassigned source from before per-business ledgers;
 * opening a business never assigns that source. The DEMO business has a ledger of its own.
 */
export const ledgerKey = (scope = ''): string => (scope ? `${INVOICES_KEY}:${scope}` : INVOICES_KEY);

/** Presence only: unscoped records never acquire the identity of whichever business happens to open. */
export function hasUnassignedInvoiceSource(storage: Pick<Storage, 'getItem'> | null): boolean {
  if (!storage) return false;
  let raw: string | null;
  try { raw = storage.getItem(INVOICES_KEY); } catch { return false; }
  if (raw === null) return false;
  try { const value: unknown = JSON.parse(raw); return !Array.isArray(value) || value.length > 0; }
  catch { return true; }
}

/**
 * A line's amount: quantity × rate, less its discount percent, rounded to the cent per line. Rounded away from zero
 * the same on both sides, so a credit note's negative line is exactly its invoice line negated.
 */
export const lineAmount = (l: InvoiceLine): number => {
  const raw = l.quantity * l.rate * (l.discountPercent ? 1 - l.discountPercent / 100 : 1);
  const cents = Math.round(Math.abs(raw));
  return raw < 0 ? -cents : cents;
};

export interface Totals { subtotal: number; discount: number; tax: number; total: number; rounding?: number }
type Totalled = Pick<Invoice, 'lines' | 'taxRate' | 'discount'> & Partial<Pick<Invoice, 'kind' | 'cashRounding'>>;
const negate = (n: number) => (n === 0 ? 0 : -n);

export function totals(inv: Totalled): Totals {
  // A credit note is its invoice's figures, negated: worked out on the positive lines so every cent mirrors.
  if (inv.kind === 'credit') {
    const t = totals({ lines: inv.lines.map((l) => ({ ...l, rate: Math.abs(l.rate) })), taxRate: inv.taxRate, discount: inv.discount, ...(inv.cashRounding ? { cashRounding: inv.cashRounding } : {}) });
    return { subtotal: negate(t.subtotal), discount: negate(t.discount), tax: negate(t.tax), ...(t.rounding !== undefined ? { rounding: negate(t.rounding) } : {}), total: negate(t.total) };
  }
  const subtotal = inv.lines.reduce((sum, l) => sum + lineAmount(l), 0);
  const discount = Math.min(inv.discount, subtotal);
  const tax = Math.round(((subtotal - discount) * inv.taxRate) / 100);
  const total = subtotal - discount + tax;
  if (!inv.cashRounding) return { subtotal, discount, tax, total };
  const rounded = cashRound(total, inv.cashRounding);
  return { subtotal, discount, tax, rounding: rounded - total, total: rounded };
}

export const paid = (inv: Pick<Invoice, 'payments'>): number => (inv.payments ?? []).reduce((s, p) => s + p.amount, 0);
/** What credit notes have taken off it. */
export const credited = (inv: Pick<Invoice, 'credits'>): number => (inv.credits ?? []).reduce((s, c) => s + c.amount, 0);
/** What is still owed on it. A draft, a void invoice or a credit note is owed nothing. */
export const balance = (inv: Invoice): number => (inv.status === 'issued' && inv.kind !== 'credit' ? Math.max(0, totals(inv).total - paid(inv) - credited(inv)) : 0);

export function stateOf(inv: Invoice): InvoiceState {
  if (inv.status !== 'issued') return inv.status;
  if (inv.kind === 'credit') return 'issued';
  const p = paid(inv), c = credited(inv);
  if (p + c <= 0) return 'issued';
  if (p + c < totals(inv).total) return 'part paid';
  return p <= 0 ? 'credited' : 'paid';
}

const FORMATS = new Map<string, Intl.NumberFormat>();
export const money = (cents: number, currency = 'USD'): string => {
  if (currency === 'USD') return formatUsdCents(cents);
  const exact = centsToMajor(cents), negative = exact.startsWith('-');
  const [whole, fraction] = (negative ? exact.slice(1) : exact).split('.');
  const major = BigInt(whole!);
  let f = FORMATS.get(currency);
  if (!f) {
    try { f = new Intl.NumberFormat('en-US', { style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }); } catch { return formatUsdCents(cents); }
    FORMATS.set(currency, f);
  }
  return f.formatToParts(negative ? -(major || 1n) : major).map(part => part.type === 'fraction' ? fraction
    : part.type === 'integer' && major === 0n ? '0' : part.value).join('');
};

export const ymd = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const addDays = (d: Date, days: number): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);

export function displayDate(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y!, m! - 1, d!).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

let counter = 0;
export function newId(now: Date = new Date()): string {
  counter = (counter + 1) % 1_000_000;
  return `${now.getTime().toString(36)}${counter.toString(36)}`;
}

/** What a business's own settings give a new invoice (invoice-styles.ts `newInvoiceOptions`). */
export interface NewInvoiceOptions {
  readonly numbering?: Numbering | null;
  readonly terms?: PaymentTerms | null;
  readonly cashRounding?: CashRounding | null;
}

/** The next invoice number: the business's format, or INV-0001 counting up when it has none. Credit notes don't count. */
export function nextInvoiceNumber(existing: readonly Invoice[], numbering: Numbering | null | undefined, now: Date): string {
  const invoices = existing.filter((inv) => inv.kind !== 'credit');
  if (numbering) return nextNumber(invoices.map((inv) => inv.number), numbering, now);
  const highest = invoices.reduce((n, inv) => Math.max(n, Number(inv.number.replace(/\D/g, '')) || 0), 0);
  return `INV-${String(highest + 1).padStart(4, '0')}`;
}

export function newInvoice(billTo: string, from: string, existing: readonly Invoice[], now: Date = new Date(), options: NewInvoiceOptions = {}): Invoice {
  const issued = ymd(now);
  return {
    id: newId(now),
    number: nextInvoiceNumber(existing, options.numbering, now),
    from,
    billTo,
    issued,
    due: options.terms ? termsDue(options.terms, issued) : ymd(addDays(now, DEFAULT_DUE_DAYS)),
    lines: [],
    taxRate: 0,
    discount: 0,
    note: '',
    done: false,
    status: 'draft',
    currency: 'USD',
    job: null,
    customer: null,
    payments: [],
    savedAt: null,
    sentAt: null,
    rev: 0,
    hand: {},
    ...(options.terms ? { terms: options.terms } : {}),
    ...(options.cashRounding ? { cashRounding: options.cashRounding } : {}),
  };
}

export const invoiceWidgetId = (id: string): string => `${PREFIX}${id}`;
export const invoiceIdOf = (widgetId: string): string | null => (widgetId.startsWith(PREFIX) && /^[a-z0-9]+$/.test(widgetId.slice(PREFIX.length)) ? widgetId.slice(PREFIX.length) : null);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown, max = 200): string => (typeof v === 'string' ? v.slice(0, max) : '');
const maybe = (v: unknown, max = 200): string | null => (typeof v === 'string' && v ? v.slice(0, max) : null);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

const safeCents = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const sourceId = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max;
const sourceReference = (value: unknown): boolean => value === undefined || value === null || (isRecord(value) && sourceId(value.id, 64));
function supportedInvoiceMoney(value: unknown): boolean {
  return isRecord(value) && safeCents(value.discount) && typeof value.taxRate === 'number' && Number.isFinite(value.taxRate) && value.taxRate >= 0 && value.taxRate <= 100
    && sourceId(value.id, 40) && /^[a-z0-9]+$/.test(value.id)
    && typeof value.currency === 'string' && /^[A-Z]{3}$/.test(value.currency)
    && sourceReference(value.job) && sourceReference(value.customer) && sourceReference(value.subject)
    && (!isRecord(value.subject) || value.subject.parentId === undefined || value.subject.parentId === null || sourceId(value.subject.parentId, 64))
    && Array.isArray(value.lines) && value.lines.every(line => isRecord(line) && sourceId(line.id, 40) && (safeCents(line.rate) || (value.kind === 'credit' && signedCents(line.rate))) && typeof line.quantity === 'number' && Number.isFinite(line.quantity) && line.quantity > 0
      && (line.discountPercent === undefined || (typeof line.discountPercent === 'number' && Number.isFinite(line.discountPercent) && line.discountPercent >= 0 && line.discountPercent <= 100)))
    && (value.credits === undefined || (Array.isArray(value.credits) && value.credits.every(credit => isRecord(credit) && sourceId(credit.id, 40) && safeCents(credit.amount))))
    && new Set(value.lines.map(line => line.id)).size === value.lines.length
    && Array.isArray(value.payments) && value.payments.every(payment => isRecord(payment) && sourceId(payment.id, 40) && safeCents(payment.amount))
    && new Set(value.payments.map(payment => payment.id)).size === value.payments.length;
}
const requiredCents = (value: unknown): number => { if (!safeCents(value)) throw new Error('Unsupported invoice cents.'); return value; };
const signedCents = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && !Object.is(value, -0);
const requiredSignedCents = (value: unknown): number => { if (!signedCents(value)) throw new Error('Unsupported invoice cents.'); return value; };

function preciseJson(value: unknown): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value) && !Object.is(value, -0) && (!Number.isInteger(value) || Number.isSafeInteger(value));
  if (Array.isArray(value)) return value.every(preciseJson);
  return isRecord(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) && Object.values(value).every(preciseJson);
}

/** Compare decimal JSON values without first rounding their source token through Number. */
function decimalToken(value: string): string {
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(value);
  if (!match || value.length > 128) throw new Error('Unsupported JSON number.');
  const fraction = match[3] ?? '';
  const digits = `${match[2]}${fraction}`.replace(/^0+/, '');
  if (!digits) return match[1] ? '-0' : '0';
  const significant = digits.replace(/0+$/, '');
  return `${match[1]}${significant}e${BigInt(match[4] ?? '0') - BigInt(fraction.length) + BigInt(digits.length - significant.length)}`;
}

/** Reject lossy number parsing and duplicate object keys before any ledger can be rewritten. */
function exactLedgerJson(raw: string): unknown {
  const parsed: unknown = JSON.parse(raw);
  const objects: (Set<string> | null)[] = [];
  const tokens = [...raw.matchAll(/"(?:\\.|[^"\\])*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}\[\]:,]|true|false|null/g)];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]![0];
    if (token === '{') objects.push(new Set());
    else if (token === '[') objects.push(null);
    else if (token === '}' || token === ']') objects.pop();
    else if (token.startsWith('"') && tokens[index + 1]?.[0] === ':') {
      const keys = objects.at(-1), key: string = JSON.parse(token);
      if (!keys || keys.has(key)) throw new Error('Ambiguous JSON object.');
      keys.add(key);
    } else if (/^-?\d/.test(token)) {
      const value = Number(token);
      if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)) || decimalToken(token) !== decimalToken(JSON.stringify(value))) throw new Error('Unsupported JSON number precision.');
    }
  }
  return parsed;
}
const day = (v: unknown, fallback: string): string => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : fallback);
const iso = (v: unknown): string | null => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : null);

function parseJob(v: unknown): JobLink | null {
  if (!isRecord(v) || typeof v.id !== 'string' || !v.id) return null;
  return { id: v.id.slice(0, 64), number: text(v.number, 40), name: text(v.name), address: maybe(v.address) };
}
function parseSubject(v: unknown): SubjectLink | null {
  if (!isRecord(v) || typeof v.id !== 'string' || !v.id || !['milestone', 'order', 'booking'].includes(String(v.kind))) return null;
  return { kind: v.kind as SubjectLink['kind'], id: v.id.slice(0, 64), label: text(v.label), parentId: maybe(v.parentId, 64) };
}
function parseRepeat(v: unknown): Repeat | null {
  if (!isRecord(v) || (v.every !== 'month' && v.every !== 'quarter' && v.every !== 'year')) return null;
  return { every: v.every, ...(typeof v.until === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.until) ? { until: v.until } : {}) };
}
function parseCustomer(v: unknown): CustomerLink | null {
  if (!isRecord(v) || typeof v.id !== 'string' || !v.id) return null;
  return { id: v.id.slice(0, 64), name: text(v.name), contact: maybe(v.contact), email: maybe(v.email) };
}

export function parseInvoices(raw: unknown): Invoice[] {
  if (!Array.isArray(raw)) return [];
  const out: Invoice[] = [];
  for (const r of raw) {
    if (!isRecord(r) || typeof r.id !== 'string' || !/^[a-z0-9]+$/.test(r.id) || out.some((i) => i.id === r.id)) continue;
    if (!supportedInvoiceMoney(r)) continue;
    const today = ymd(new Date());
    const credit = r.kind === 'credit';
    const lines = (Array.isArray(r.lines) ? r.lines : []).filter(isRecord).map((l): InvoiceLine => ({
      id: text(l.id, 40) || newId(),
      description: text(l.description) || 'Work',
      quantity: Math.max(0, num(l.quantity)) || 1,
      unit: typeof l.unit === 'string' ? l.unit.slice(0, 20) : null,
      rate: credit ? requiredSignedCents(l.rate) : requiredCents(l.rate),
      ...(typeof l.discountPercent === 'number' && l.discountPercent > 0 && l.discountPercent <= 100 ? { discountPercent: l.discountPercent } : {}),
    }));
    const terms = cleanTerms(r.terms);
    const repeat = parseRepeat(r.repeat);
    const rounding = cleanRounding(r.cashRounding);
    const credits = (Array.isArray(r.credits) ? r.credits : []).filter(isRecord).map((c) => ({ id: text(c.id, 40), amount: requiredCents(c.amount), date: day(c.date, today) }));
    const payments = (Array.isArray(r.payments) ? r.payments : []).filter(isRecord).map((p) => ({
      id: text(p.id, 40) || newId(), amount: requiredCents(p.amount), date: day(p.date, today),
    }));
    const hand: Record<string, number> = {};
    if (isRecord(r.hand)) for (const [k, v] of Object.entries(r.hand)) if (typeof v === 'number' && Number.isFinite(v) && k.length <= 80) hand[k] = v;
    const invoice: Invoice = {
      id: r.id, number: text(r.number, 20) || 'INV-0000', from: text(r.from), billTo: text(r.billTo) || 'Customer',
      issued: day(r.issued, today), due: day(r.due, today), lines, taxRate: Math.min(100, Math.max(0, num(r.taxRate))),
      discount: requiredCents(r.discount), note: text(r.note, 500), done: r.done === true,
      status: r.status === 'issued' || r.status === 'void' ? r.status : 'draft',
      currency: typeof r.currency === 'string' && /^[A-Z]{3}$/.test(r.currency) ? r.currency : 'USD',
      job: parseJob(r.job), customer: parseCustomer(r.customer), ...(parseSubject(r.subject) ? { subject: parseSubject(r.subject) } : {}), payments,
      savedAt: iso(r.savedAt), sentAt: iso(r.sentAt), ...(typeof r.sentTo === 'string' && r.sentTo ? { sentTo: r.sentTo.slice(0, 320) } : {}), rev: Math.max(0, Math.round(num(r.rev))), hand,
      // Newer fields, each only when kept: an invoice saved before them reads back exactly as it did.
      ...(terms ? { terms } : {}),
      ...(repeat ? { repeat } : {}),
      ...(typeof r.repeatOf === 'string' && /^[a-z0-9]{1,40}$/.test(r.repeatOf) ? { repeatOf: r.repeatOf } : {}),
      ...(credit ? { kind: 'credit' as const } : {}),
      ...(typeof r.creditFor === 'string' && /^[a-z0-9]{1,40}$/.test(r.creditFor) ? { creditFor: r.creditFor } : {}),
      ...(credits.length ? { credits } : {}),
      ...(rounding ? { cashRounding: rounding } : {}),
    };
    const figures = totals(invoice);
    if ([figures.subtotal, figures.discount, figures.tax, figures.total, paid(invoice), balance(invoice), ...invoice.lines.map(lineAmount)].some(value => !Number.isSafeInteger(value))) continue;
    out.push(invoice);
  }
  return out;
}

export function loadInvoices(storage: Pick<Storage, 'getItem'> | null, scope = ''): Invoice[] {
  return readInvoiceLedger(storage, scope).invoices;
}

export function readInvoiceLedger(storage: Pick<Storage, 'getItem'> | null, scope: string): { invoices: Invoice[]; requiresReview: boolean } {
  try {
    if (!storage) return { invoices: [], requiresReview: true };
    const raw = exactLedgerJson(storage.getItem(ledgerKey(scope)) ?? '[]');
    if (!Array.isArray(raw)) return { invoices: [], requiresReview: true };
    const invoices = parseInvoices(raw);
    return { invoices, requiresReview: invoices.length !== raw.length };
  } catch { return { invoices: [], requiresReview: true }; }
}

function retainSourceFields(before: unknown, after: unknown, decoded?: unknown): unknown {
  if (JSON.stringify(after) === JSON.stringify(decoded) && before !== undefined) return before;
  if (!isRecord(before) || !isRecord(after) || before.id !== after.id) return after;
  const original = isRecord(decoded) ? decoded : {};
  return { ...before, ...Object.fromEntries(Object.entries(after).map(([key, value]) => [key,
    Object.hasOwn(before, key) && JSON.stringify(value) === JSON.stringify(original[key]) ? before[key] : value,
  ])) };
}

/**
 * Keeps an invoice in its business's ledger. False when it could not be written (no storage, or storage full or
 * blocked, or ambiguous source values): nothing may then say it was saved, and the card keeps showing the record as it last was.
 */
export function saveInvoice(storage: Pick<Storage, 'getItem' | 'setItem'> | null, inv: Invoice, scope = ''): boolean {
  if (!legacyInvoiceWritesAllowed(scope)) { requestNativeInvoiceReview(); return false; }
  if (!storage) return false;
  try {
    const raw = exactLedgerJson(storage.getItem(ledgerKey(scope)) ?? '[]');
    if (!Array.isArray(raw) || parseInvoices(raw).length !== raw.length || !preciseJson(inv) || !supportedInvoiceMoney(inv)) return false;
    const figures = totals(inv);
    if ([figures.subtotal, figures.discount, figures.tax, figures.total, paid(inv), balance(inv), ...inv.lines.map(lineAmount)].some(value => !Number.isSafeInteger(value))) return false;
    const previous = raw.find(value => isRecord(value) && value.id === inv.id);
    const prior = isRecord(previous) ? previous : {};
    const decoded = previous ? parseInvoices([previous])[0] : undefined;
    const priorLines = Array.isArray(prior.lines) ? prior.lines : [];
    const priorPayments = Array.isArray(prior.payments) ? prior.payments : [];
    const next = {
      ...prior, ...Object.fromEntries(Object.entries(inv).map(([key, value]) => [key,
        Object.hasOwn(prior, key) && decoded && JSON.stringify(value) === JSON.stringify(Reflect.get(decoded, key)) ? prior[key] : value,
      ])),
      lines: inv.lines.map(line => retainSourceFields(priorLines.find(value => isRecord(value) && value.id === line.id), { ...line }, decoded?.lines.find(value => value.id === line.id))),
      payments: inv.payments.map(payment => retainSourceFields(priorPayments.find(value => isRecord(value) && value.id === payment.id), { ...payment }, decoded?.payments.find(value => value.id === payment.id))),
      customer: retainSourceFields(prior.customer, inv.customer, decoded?.customer),
      job: retainSourceFields(prior.job, inv.job, decoded?.job),
      ...(inv.subject !== undefined ? { subject: retainSourceFields(prior.subject, inv.subject, decoded?.subject) } : {}),
      hand: { ...(isRecord(prior.hand) ? prior.hand : {}), ...inv.hand },
    };
    if (!legacyInvoiceWritesAllowed(scope)) return false;
    storage.setItem(ledgerKey(scope), JSON.stringify([next, ...raw.filter(value => !isRecord(value) || value.id !== inv.id)]));
  } catch { return false; }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(INVOICES_CHANGED));
  return true;
}

/** @deprecated Unassigned source has no verified business identity; automatic assignment is refused. */
export function adoptLegacy(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null, _scope: string): number {
  if (!hasUnassignedInvoiceSource(storage)) return 0;
  throw new Error('Unassigned invoice source requires an explicit reviewed assignment. Nothing was copied or removed.');
}

/** Business facts an invoice needs that the records do not hold (what an hour of labor is billed at), as the owner said them. */
export interface InvoiceSettings {
  /** Cents an hour, or null until the owner says. */
  readonly laborRate: number | null;
}

const settingsKey = (scope: string) => (scope ? `${SETTINGS_KEY}:${scope}` : SETTINGS_KEY);

export function loadSettings(storage: Pick<Storage, 'getItem'> | null, scope = ''): InvoiceSettings {
  try {
    const raw: unknown = JSON.parse(storage?.getItem(settingsKey(scope)) ?? '{}');
    const rate = isRecord(raw) ? raw.laborRate : null;
    return { laborRate: typeof rate === 'number' && Number.isFinite(rate) && rate > 0 ? Math.round(rate) : null };
  } catch { return { laborRate: null }; }
}

export function saveSettings(storage: Pick<Storage, 'setItem'> | null, settings: InvoiceSettings, scope = ''): void {
  try { storage?.setItem(settingsKey(scope), JSON.stringify(settings)); } catch { /* the owner is asked again */ }
}
