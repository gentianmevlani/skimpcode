/**
 * How a business's invoices look and what they carry (owner, 2026-11-16: "lets do a way more proffesional invoice
 * generator ... lets have different style templates to choose from as well"). Two things, kept per business on this Mac:
 *
 *  - the style: one of five templates (InvoicePage.tsx draws them, on the board and in the PDF, from the same markup);
 *  - the details printed on every invoice: the business's address, phone, email, website and tax ID, the terms and tax
 *    new invoices start with, and the thank-you line at the foot.
 *
 * Morf changes either from the owner's words ("use the classic style", "net 15 by default"); the Invoice maker's panel
 * changes them by hand. Pure apart from the storage it is given.
 */
import { createStore } from '../widget-runtime/registry';
import type { NewInvoiceOptions } from './model';
import { cleanNumbering, type Numbering } from './numbering';
import { cleanRounding, type CashRounding } from './rounding';
import { cleanTerms, netTerms, type PaymentTerms } from './terms';

export const INVOICE_STYLES = [
  { id: 'modern', name: 'Modern', blurb: 'Clean type and a soft band in your colour' },
  { id: 'classic', name: 'Classic', blurb: 'Serif letterhead and fine rules' },
  { id: 'bold', name: 'Bold', blurb: 'A full header in your colour, the total up front' },
  { id: 'minimal', name: 'Minimal', blurb: 'Hairlines and white space' },
  { id: 'ledger', name: 'Ledger', blurb: 'Boxed and compact, for itemized work' },
] as const;

export type InvoiceStyleId = (typeof INVOICE_STYLES)[number]['id'];
export const DEFAULT_INVOICE_STYLE: InvoiceStyleId = 'modern';
export const isInvoiceStyle = (v: unknown): v is InvoiceStyleId => typeof v === 'string' && INVOICE_STYLES.some((s) => s.id === v);
export const invoiceStyleName = (id: InvoiceStyleId): string => INVOICE_STYLES.find((s) => s.id === id)!.name;

/** The words that name a style, with the plain words owners use for them. */
const STYLE_WORDS: Readonly<Record<string, InvoiceStyleId>> = {
  modern: 'modern', clean: 'modern', fresh: 'modern',
  classic: 'classic', formal: 'classic', traditional: 'classic', serif: 'classic', elegant: 'classic',
  bold: 'bold', colorful: 'bold', colourful: 'bold', loud: 'bold', branded: 'bold',
  minimal: 'minimal', minimalist: 'minimal', simple: 'minimal', plain: 'minimal',
  ledger: 'ledger', boxed: 'ledger', compact: 'ledger', itemized: 'ledger', itemised: 'ledger', contractor: 'ledger',
};
const NAME = Object.keys(STYLE_WORDS).join('|');
const AS_STYLE = new RegExp(`\\b(?:in|use|using|with|switch(?:ed)?(?: it)? to|change(?: it)? to|make it|try|go with|pick|choose|set(?: it)? to)?\\s*(?:the\\s+|a\\s+)?(${NAME})\\s+(?:style|template|look|layout|design|one|version)\\b`, 'i');
const STYLE_AS = new RegExp(`\\b(?:style|template|look|layout|design)\\s*(?:to|:|=|as)?\\s*(?:the\\s+)?(${NAME})\\b`, 'i');
const USE_NAME = new RegExp(`\\b(?:use|switch(?: it)? to|change(?: it)? to|try|go with|make it)\\s+(?:the\\s+)?(modern|classic|bold|minimal|ledger)\\b`, 'i');

/** The style the words ask for, and the words that asked; null when they name none. */
export function styleInWords(words: string): { readonly style: InvoiceStyleId; readonly said: string } | null {
  const m = AS_STYLE.exec(words) ?? STYLE_AS.exec(words) ?? USE_NAME.exec(words);
  if (!m) return null;
  return { style: STYLE_WORDS[m[1]!.toLowerCase()]!, said: m[0] };
}

// ── Kept per business ────────────────────────────────────────────────────────────────────────────────────────────────

type Store = Pick<Storage, 'getItem' | 'setItem'> | null;
type Reads = Pick<Storage, 'getItem'> | null;
const STYLE_KEY = 'morf.invoice-style.v1';
const DETAILS_KEY = 'morf.invoice-details.v1';
const keyOf = (base: string, scope: string) => `${base}:${scope}`;
const local = (): Storage | null => { try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; } };

/** Bumped on every change, so the board and the panel read the same. */
export const invoiceLookTick = createStore(0);

export function loadInvoiceStyle(scope: string, storage: Reads = local()): InvoiceStyleId {
  try { const v = storage?.getItem(keyOf(STYLE_KEY, scope)); return isInvoiceStyle(v) ? v : DEFAULT_INVOICE_STYLE; } catch { return DEFAULT_INVOICE_STYLE; }
}

export function saveInvoiceStyle(scope: string, style: InvoiceStyleId, storage: Store = local()): boolean {
  try { storage?.setItem(keyOf(STYLE_KEY, scope), style); } catch { return false; }
  invoiceLookTick.set((n) => n + 1);
  return storage !== null;
}

/** What every invoice of the business prints besides its lines, and what a new one starts with. */
export interface InvoiceDetails {
  /** Street, city, as many lines as typed. */
  readonly address: string;
  readonly phone: string;
  readonly email: string;
  readonly website: string;
  /** A tax or business number ("EIN 12-3456789", "ABN …"). */
  readonly taxId: string;
  /** Days a new invoice gives to pay: 0 is on receipt; null leaves Morf's 30. */
  readonly termsDays: number | null;
  /** Percent a new invoice starts with; null for none. */
  readonly taxRate: number | null;
  /** The line at the foot ("Thank you for your business"). */
  readonly thanks: string;
  /** The terms a new invoice starts with; wins over `termsDays` when set. */
  readonly terms?: PaymentTerms;
  /** How new invoices are numbered; absent keeps INV-0001 counting up. */
  readonly numbering?: Numbering;
  /** Cash rounding of totals; absent for none. */
  readonly cashRounding?: CashRounding;
}

export const EMPTY_DETAILS: InvoiceDetails = { address: '', phone: '', email: '', website: '', taxId: '', termsDays: null, taxRate: null, thanks: '' };
export const TERMS_CHOICES: readonly number[] = [0, 7, 14, 15, 30, 45, 60];

const line = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\0/g, '').slice(0, max).trim() : '');
const days = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 365 ? v : null);
const rate = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 50 ? Math.round(v * 1000) / 1000 : null);

export function cleanDetails(raw: unknown): InvoiceDetails {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    address: line(r.address, 300), phone: line(r.phone, 40), email: line(r.email, 120), website: line(r.website, 120),
    taxId: line(r.taxId, 60), termsDays: days(r.termsDays), taxRate: rate(r.taxRate), thanks: line(r.thanks, 160),
    ...optional('terms', cleanTerms(r.terms)), ...optional('numbering', cleanNumbering(r.numbering)), ...optional('cashRounding', cleanRounding(r.cashRounding)),
  };
}
const optional = <K extends string, V>(key: K, value: V | null): { [k in K]?: V } => (value ? ({ [key]: value } as { [k in K]?: V }) : {});

/** The terms a new invoice starts with: the business's terms, else its old "Net N" days, else none (Morf's 30 days). */
export const defaultTermsOf = (d: InvoiceDetails): PaymentTerms | null => d.terms ?? (d.termsDays !== null ? netTerms(d.termsDays) : null);

/** What the business's details give a new invoice: its numbering, its terms and its cash rounding. */
export const newInvoiceOptions = (d: InvoiceDetails): NewInvoiceOptions => ({ numbering: d.numbering ?? null, terms: defaultTermsOf(d), cashRounding: d.cashRounding ?? null });

export function loadInvoiceDetails(scope: string, storage: Reads = local()): InvoiceDetails {
  try { return cleanDetails(JSON.parse(storage?.getItem(keyOf(DETAILS_KEY, scope)) ?? 'null')); } catch { return EMPTY_DETAILS; }
}

export function saveInvoiceDetails(scope: string, details: InvoiceDetails, storage: Store = local()): boolean {
  try { storage?.setItem(keyOf(DETAILS_KEY, scope), JSON.stringify(cleanDetails(details))); } catch { return false; }
  invoiceLookTick.set((n) => n + 1);
  return storage !== null;
}

/** "Net 30", "Due on receipt": the terms an invoice's dates say. */
export function termsText(issued: string, due: string): string {
  const d = Math.round((Date.parse(`${due}T00:00:00Z`) - Date.parse(`${issued}T00:00:00Z`)) / 86_400_000);
  return !Number.isFinite(d) || d <= 0 ? 'Due on receipt' : `Net ${d}`;
}
