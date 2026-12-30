/**
 * Plumbline's invoices through the same runtime as every other widget (owner, 2026-11-11: "Route Plumbline's invoice
 * experience through the same mechanism"). The business rules stay in src/invoices (the model, the plain-English reader,
 * the edits and their authority in draft.ts); this file is only how the runtime reaches them. The invoice card on the
 * desktop is the invoice: Morf's words and the owner's typing both become `Edit`s applied by `applyEdits`, and the record
 * is saved whether or not its card is open.
 *
 * Prompts 9 and 17 (owner, 2026-11-11): "Prepare an invoice for this job" carries the job and its customer from the
 * business's records; creating, saving, issuing, sending and recording a payment are separate actions with accurate
 * states. Saving keeps a draft (it completes no job and records no payment); issuing checks the invoice can be asked for;
 * sending needs an explicit ask and a connection Morf does not have yet, so it says so and changes nothing; a payment is
 * recorded only against an issued invoice and never more than is owed.
 */
import { changedLine, DID_NOT_CATCH, finishLine, startInvoice } from '../invoices/converse';
import { applyEdits, editable, isRevision, laborAt, spokenEdits, type Edit, type LinePatch } from '../invoices/draft';
import { hear as hearWords, invoiceRequest, moneyIn } from '../invoices/hear';
import { addDays, balance, displayDate, invoiceIdOf, invoiceWidgetId, legacyInvoiceWritesAllowed, loadInvoices, loadSettings, money, NATIVE_FINANCE_REQUIRED, newId, newInvoice, reportedInvoiceSource, requestNativeInvoiceReview, saveInvoice, saveSettings, stateOf, totals, ymd, type CustomerLink, type Invoice, type InvoiceLine, type JobLink } from '../invoices/model';
import { findJob, jobDetail } from '../plumbline/records';
import { sampleBusiness } from '../answers/sample/mode';
import { invoiceMailOf, type InvoiceLook } from '../invoices/mail';
import { currentUnmappedBusiness } from '../plumbline/business-context';
import { loadInvoiceDetails, loadInvoiceStyle, newInvoiceOptions } from '../invoices/invoice-styles';
import { applyCredit, cannotCredit, createCreditNote, nextRecurring } from '../invoices/series';
import { cleanTerms, termsDue, type PaymentTerms } from '../invoices/terms';
import { cleanRounding, type CashRounding } from '../invoices/rounding';
import { loadBrand } from '../lib/business-brand';
import { loadPayLine } from '../messages/state';
import type { CanvasBridge, InvoiceMail, InvoiceMailResult } from '../../shared/desktop-canvas';
import { business, clock, directory, ledger, onBusinessChange, scope, selectedJob } from '../plumbline/source';
import { latestResult, noteSelection, pick, referenceIn } from './context';
import { fields, register, text, type ActionResult, type HearContext, type Operation, type Question, type Validated, type WidgetCapability } from './registry';
import { cancelRunning } from './runtime';

const storage = (): Storage | null => ledger.storage();

/** What an invoice is made out from: the business's name, set by the desktop once the records are read. */
export const invoiceContext = { from: '' };
/** How a sent invoice is dressed: the brand showing now (a sample never shows the owner's) and the business's pay line. */
export const invoiceLook = (): InvoiceLook => ({ brand: currentUnmappedBusiness() ? null : loadBrand(), payLine: loadPayLine(scope()), style: loadInvoiceStyle(scope()), details: loadInvoiceDetails(scope()) });
const invoiceFrom = (): string => currentUnmappedBusiness()?.name ?? invoiceContext.from;
/** The invoice Morf and the owner are on. */
let session: string | null = null;
export const invoiceSession = { get: () => session, set: (id: string | null) => { session = id; } };
/** Hours of labor waiting on the owner to say what labor is billed at, per invoice. */
const pendingLabor = new Map<string, number>();
onBusinessChange(() => { cancelRunning('invoice'); session = null; pendingLabor.clear(); });

export const allInvoices = (): Invoice[] => loadInvoices(storage(), scope());
/** What this business's own settings give a new invoice: its numbering, terms and cash rounding. */
const startsWith = () => newInvoiceOptions(loadInvoiceDetails(scope()));
export const findInvoice = (id: string | null): Invoice | null => (id ? allInvoices().find((i) => i.id === id) ?? null : null);
/** Writes the record; false when this Mac would not keep it (storage full or blocked). */
const keep = (inv: Invoice): boolean => saveInvoice(storage(), inv, scope());
/**
 * What Morf says when the record could not be written. Nothing was saved, so the card still shows the record as it was;
 * what the owner typed stays in the field they typed it in (InvoiceView.tsx) to try again.
 */
const notSaved = (inv: Invoice, origin: 'hand' | 'morf'): ActionResult => ({
  ok: false,
  say: origin === 'hand'
    ? `Couldn't save ${inv.number} on this Mac (original records need review or storage is unavailable) — what you typed is still in the field; try again.`
    : `Couldn't save ${inv.number} on this Mac (original records need review or storage is unavailable), so nothing changed — try again.`,
});

/** A raw change, outside the edit rules (tests and migrations). Counts as a revision. */
export function changeInvoice(id: string, change: (inv: Invoice) => Invoice): Invoice | null {
  const originalBusiness = business.get();
  if (!legacyInvoiceWritesAllowed(scope())) { requestNativeInvoiceReview(); return null; }
  const now = findInvoice(id);
  if (!now) return null;
  const next = { ...change(now), rev: now.rev + 1 };
  if (business.get() !== originalBusiness) return null;
  return keep(next) ? next : null;
}

/** The owner's own hands on a draft: applied with the same checks as Morf's words, and recorded as theirs. */
function byHand(id: string, edits: readonly Edit[]): Invoice | null {
  if (!legacyInvoiceWritesAllowed(scope())) { requestNativeInvoiceReview(); return null; }
  const inv = findInvoice(id);
  if (!inv) return null;
  const done = applyEdits(inv, edits, { origin: 'hand' });
  if (done.applied.length && !keep(done.invoice)) return null;
  return done.invoice;
}
export const setLine = (id: string, lineId: string, patch: LinePatch) => byHand(id, [{ kind: 'line', lineId, patch }]);
export const removeLine = (id: string, lineId: string) => byHand(id, [{ kind: 'removeLine', lineId }]);
export const addLine = (id: string) => byHand(id, [{ kind: 'addLine', line: { description: 'Work', quantity: 1, unit: null, rate: 0 } }]);

const ABOUT_INVOICE = /\$|\b(?:hours?|hrs?|each|dollars?|bucks|tax|due|net \d+|discount|% ?off|materials?|labou?r|charge[sd]?)\b/i;
/** Asked for a new invoice even though one for the same customer is open. */
const SEPARATE = /\b(?:another|a second|second|separate|new)\b/i;
/** "prepare an invoice for this job", "invoice the Riverside job". */
const FOR_JOB = /\b(?:prepare|make|create|build|start|draft|write|do)\s+(?:me\s+)?(?:an?\s+|the\s+)?invoice\s+(?:for|on|from)\s+(?:(this|that|the|current)\s+job|the\s+(.+?)\s+job)\b|^invoice\s+(?:(this|that)\s+job|the\s+(.+?)\s+job)\b/i;
const SAVE = /^(?:ok(?:ay)?[,\s]+)?(?:please\s+)?save(?:\s+(?:it|this|that|the invoice|the draft))?(?:\s+as\s+(?:a\s+)?draft)?(?:\s+for now)?[.!]*$/i;
const ISSUE = /^(?:ok(?:ay)?[,\s]+)?(?:please\s+)?(?:issue|finali[sz]e|mark)(?:\s+(?:it|this|that|the invoice))?(?:\s+(?:as\s+)?issued)?[.!]*$/i;
/** [1] the verb, [2] who it was said to go to ("send it to my accountant"), when anyone was named. */
const SEND = /^(?:ok(?:ay)?[,\s]+)?(?:(?:let'?s|go ahead and)\s+)?(?:please\s+)?(send|email|e-mail|text|message)(?:\s+(?:it|this|that|the invoice))(?:\s+to\s+(.+?))?[.!]*$/i;
/** "…to the customer", "…to them": the one place an invoice goes, so no question is needed. */
const TO_CUSTOMER = /^(?:the\s+|my\s+|our\s+)?(?:customer|client)$|^(?:them|him|her)$/i;
/**
 * An invoice goes one way only: by email, to the customer's address on file. Words that name somewhere else ("send it to
 * my accountant", "email it to Bob") or another way ("text it to Dana") used to send it to the customer anyway, with the
 * rest of the sentence dropped. Null when the words mean exactly that one way; otherwise what Morf asks instead of sending.
 */
function sendElsewhere(inv: Invoice, verb: string, to: string | undefined): string | null {
  const who = inv.customer?.name || inv.billTo || 'the customer';
  const dest = to?.trim().toLowerCase();
  const names = [inv.billTo, inv.customer?.name, inv.customer?.contact, inv.customer?.email].map((n) => n?.trim().toLowerCase()).filter((n): n is string => !!n);
  if (/^(?:text|message)$/i.test(verb)) return `I can't text an invoice — I can only email ${inv.number} as a PDF to ${who}'s address on file. Say "email it" to do that.`;
  if (dest && !TO_CUSTOMER.test(dest) && !names.includes(dest)) return `I can only email ${inv.number} to ${who}'s address on file, not to ${to!.trim()}. Say "send it to the customer" to do that; nothing was sent.`;
  return null;
}
const PAYMENT = /\b(?:record(?:ed)?|log(?:ged)?|add)\b.*\bpayment\b|\b(?:they|he|she|it was|customer|we got|we were)\s+paid\b|^(?:mark(?:\s+it|\s+this)?(?:\s+as)?\s+paid|paid in full)\b|\bgot paid\b/i;
const OPEN = /^(?:please\s+)?(?:open|show(?:\s+me)?|pull up|bring up|go (?:back )?to)\s+(?:the\s+)?(?:invoice\s+(?:for\s+)?(.+)|(inv-\d+)|(.+?)(?:'s)?\s+invoice)[.!?]*$/i;

const idInput = (v: unknown) => (typeof v === 'string' && /^[a-z0-9]{1,40}$/.test(v) ? { ok: true as const, value: v } : { ok: false as const, say: "That invoice isn't in this business's records." });
const lineIdInput = (v: unknown) => (typeof v === 'string' && v.length > 0 && v.length <= 40 ? { ok: true as const, value: v } : { ok: false as const, say: "That line isn't on the invoice." });
const amount = (name: string) => (v: unknown) => (v === undefined ? { ok: true as const, value: undefined } : typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1e9 ? { ok: true as const, value: v } : { ok: false as const, say: `The ${name} must be a number of zero or more.` });
const linePatch = (raw: unknown): Validated<LinePatch> => {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (r.description !== undefined) { if (typeof r.description !== 'string' || r.description.length > 200) return { ok: false, say: 'The description is too long.' }; out.description = r.description; }
  for (const k of ['quantity', 'rate'] as const) { if (r[k] !== undefined) { const c = amount(k)(r[k]); if (!c.ok) return c; out[k] = k === 'rate' ? Math.round(c.value!) : c.value; } }
  if (r.unit !== undefined) { if (r.unit !== null && (typeof r.unit !== 'string' || r.unit.length > 20)) return { ok: false, say: 'The unit is too long.' }; out.unit = r.unit; }
  if (r.discountPercent !== undefined) { if (typeof r.discountPercent !== 'number' || !Number.isFinite(r.discountPercent) || r.discountPercent < 0 || r.discountPercent > 100) return { ok: false, say: 'A line discount is a percent from 0 to 100.' }; out.discountPercent = r.discountPercent; }
  return { ok: true, value: out as LinePatch };
};
const optionalRev = (v: unknown): Validated<number | null> => (v === undefined || v === null ? { ok: true, value: null } : typeof v === 'number' && Number.isInteger(v) && v >= 0 ? { ok: true, value: v } : { ok: false, say: 'That change was for another version of the invoice.' });
const uuidInput = (v: unknown): Validated<string> => (typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v) ? { ok: true, value: v } : { ok: false, say: "That job isn't in this business's records." });
const cents = (v: unknown): Validated<number | null> => (v === undefined || v === null ? { ok: true, value: null } : typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 1e11 ? { ok: true, value: v } : { ok: false, say: 'A payment must be an amount above zero.' });

/** A line the Workspace's Invoice maker brings: typed in, or work done and not billed, in cents. */
export interface MadeLine { readonly description: string; readonly quantity: number; readonly unit: string | null; readonly rate: number }
const shortText = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length <= max && !v.includes('\0') ? v : null);
const madeLines = (raw: unknown): Validated<MadeLine[]> => {
  if (raw === undefined || raw === null) return { ok: true, value: [] };
  if (!Array.isArray(raw) || raw.length > 60) return { ok: false, say: 'That is too many lines for one invoice.' };
  const out: MadeLine[] = [];
  for (const r of raw) {
    const l = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
    const description = shortText(l.description, 200)?.trim();
    const quantity = typeof l.quantity === 'number' && Number.isFinite(l.quantity) && l.quantity > 0 && l.quantity <= 1e6 ? l.quantity : null;
    const rate = typeof l.rate === 'number' && Number.isInteger(l.rate) && l.rate >= 0 && l.rate <= 1e11 ? l.rate : null;
    const unit = l.unit === undefined || l.unit === null ? null : shortText(l.unit, 20);
    if (!description || quantity === null || rate === null || (l.unit !== undefined && l.unit !== null && unit === null)) return { ok: false, say: 'Each line needs words, a quantity above zero and a price.' };
    out.push({ description, quantity, unit, rate });
  }
  return { ok: true, value: out };
};
const customerLink = (raw: unknown): Validated<CustomerLink | null> => {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  const c = (typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const id = shortText(c.id, 64), name = shortText(c.name, 200)?.trim();
  if (!id || !name) return { ok: false, say: "That customer isn't in this business's records." };
  const contact = c.contact === undefined || c.contact === null ? null : shortText(c.contact, 200);
  const email = c.email === undefined || c.email === null ? null : shortText(c.email, 320)?.trim() || null;
  return { ok: true, value: { id, name, contact, email } };
};
const jobLink = (raw: unknown): Validated<JobLink | null> => {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  const j = (typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const id = shortText(j.id, 64), number = shortText(j.number, 40), name = shortText(j.name, 200);
  if (!id || number === null || name === null) return { ok: false, say: "That job isn't in this business's records." };
  return { ok: true, value: { id, number, name, address: j.address === undefined || j.address === null ? null : shortText(j.address, 200) } };
};

const termsInput = (raw: unknown): Validated<PaymentTerms | null> => {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  const terms = cleanTerms(raw);
  return terms ? { ok: true, value: terms } : { ok: false, say: "Those terms don't add up. Check the parts." };
};
const everyInput = (v: unknown): Validated<'month' | 'quarter' | 'year' | null> => (v === null || v === undefined ? { ok: true, value: null } : v === 'month' || v === 'quarter' || v === 'year' ? { ok: true, value: v } : { ok: false, say: 'An invoice repeats every month, quarter or year.' });
const untilInput = (v: unknown): Validated<string | null> => (v === null || v === undefined || v === '' ? { ok: true, value: null } : typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? { ok: true, value: v } : { ok: false, say: "That isn't a date." });
const roundingInput = (v: unknown): Validated<CashRounding | null> => (v === null || v === undefined ? { ok: true, value: null } : cleanRounding(v) ? { ok: true, value: cleanRounding(v) } : { ok: false, say: 'Totals round to 5¢, 10¢ or a dollar.' });
const missingInvoice: ActionResult = { ok: false, say: "That invoice isn't in this business's records any more." };
const m = (inv: Invoice, c: number) => money(c, inv.currency);

/** Mail, through Morf's desktop app (electron/invoice-mail.ts); null where there is none (the browser preview, tests). */
/** Addresses nobody can own (RFC 2606 and 6761): every sample customer has one. */
const MADE_UP_ADDRESS = /@(?:[a-z0-9-]+\.)*(?:example\.(?:com|net|org)|example|test|invalid|localhost)$/i;
export const SAMPLE_NOT_SENT = 'This is a sample business with made-up customers, so nothing is sent. Open your own business to send for real.';

/**
 * Every email Morf sends for the owner goes through here. With a sample business open, or to a made-up address, it does
 * not reach Mail at all: a try-out must never send real mail from the owner's own account.
 */
export const mailer: { send(mail: InvoiceMail): Promise<InvoiceMailResult | null> } = {
  send: async (mail) => {
    if (!legacyInvoiceWritesAllowed(scope())) { requestNativeInvoiceReview(); return { ok: false, reason: 'invalid', message: NATIVE_FINANCE_REQUIRED }; }
    const canvas = (globalThis as { morfCanvas?: CanvasBridge }).morfCanvas;
    // No desktop app to send through: nothing can go out, and the caller says so.
    if (!canvas?.sendInvoiceMail) return null;
    if (business.get().demo || sampleBusiness() !== null || MADE_UP_ADDRESS.test(mail.to.trim())) return { ok: false, reason: 'invalid', message: SAMPLE_NOT_SENT };
    return (await canvas.sendInvoiceMail(mail)) ?? null;
  },
};

/**
 * Where a sent invoice is kept as a file (owner, 2026-11-12: the business's own folders, Invoices among them): the
 * business's Invoices folder (shared/business-files.ts), through Morf's desktop app; null where there is none.
 */
export const filer: { keep(scope: string, fileName: string, html: string): Promise<string | null> } = {
  keep: async (scope, fileName, html) => (await globalThis.window?.morfBusinessFiles?.save(scope, 'invoices', fileName, html).catch(() => null)) ?? null,
};

/** Why an invoice can't be asked for yet, or null when it can: the end of "I can't issue INV-0001 yet — …". */
export function cannotIssue(inv: Invoice): string | null {
  if (!inv.billTo.trim()) return 'it needs who it is made out to.';
  if (!inv.lines.length) return 'it has no lines yet; tell me what to bill.';
  const free = inv.lines.find((l) => l.rate <= 0 || l.quantity <= 0);
  if (free) return `${free.description || 'a line'} has no ${free.rate <= 0 ? 'price' : 'quantity'} yet.`;
  if (totals(inv).total <= 0) return 'its total is nothing.';
  return null;
}

/** The invoice the owner means by "it": the one just used, or the only one open. */
function inHand(open: readonly string[], last: string | null): Invoice | null {
  if (last === 'invoice' && session) return findInvoice(session);
  const ids = open.map(invoiceIdOf).filter((id): id is string => id !== null);
  return ids.length === 1 ? findInvoice(ids[0]!) : null;
}

/** "Add that to the invoice (as materials)": the newest result with a value, as one line. */
const ADD_THAT = /\badd (?:that|this|it)(?: (?:amount|number|total|figure|result))? to (?:the |this |that |my )?invoice\b(?:\s+(?:as|for)\s+(.+?))?[.!?]*$/i;

/**
 * The owner's words with what they point at put in by name (owner, 2026-11-11: "Use the same customer", "Add that to the
 * invoice"): "this customer" is the customer selected on the card in focus, or the only one selected; "that" is the
 * newest result with a value. A question when two cards have different customers selected, or when nothing is.
 */
function resolved(words: string, ctx: HearContext): string | Question {
  const ref = referenceIn(words);
  if (ref?.kind === 'customer' && /\binvoice\b/i.test(words)) {
    const picked = pick(ctx.context, 'customer');
    if (!picked) return { question: 'Which customer is it for?' };
    if ('question' in picked) return picked;
    return words.replace(ref.words, picked.selection.label);
  }
  const add = ADD_THAT.exec(words.trim());
  if (add) {
    const that = latestResult(ctx.context, (r) => typeof (r.data as { value?: unknown } | undefined)?.value === 'number');
    if (!that) return { question: 'Add what to the invoice? I have no figure from just now.' };
    const value = (that.data as { value: number }).value;
    return `$${value}${add[1] ? ` for ${add[1]}` : ''}`;
  }
  return words;
}

/** Who an invoice is for, as a selection on its card: the customer "the same customer" means next. */
const customerOf = (widgetId: string, inv: Invoice | null) => {
  if (inv?.billTo.trim()) noteSelection(widgetId, { kind: 'customer', id: inv.billTo.trim().toLowerCase(), label: inv.billTo.trim() });
};

export const invoiceCapability: WidgetCapability = {
  id: 'invoice',
  title: 'Invoice',
  shows: 'An invoice: who it is for, the job it bills, its lines, tax, discount, due date, total, status and payments.',
  actions: {
    start: { describe: 'Start an invoice made out to someone.', input: fields<{ id: string; said: string }>({ id: idInput, said: text('words', 2000) }) },
    startForJob: { describe: 'Prepare an invoice for a job, made out to its customer.', input: fields<{ id: string; jobId: string }>({ id: idInput, jobId: uuidInput }) },
    make: { describe: 'Start an invoice for a customer from the records, with its lines (the Workspace\'s Invoice maker).', input: fields<{ id: string; billTo: string; customer: CustomerLink | null; job: JobLink | null; lines: MadeLine[] }>({ id: idInput, billTo: text('name', 200), customer: customerLink, job: jobLink, lines: madeLines }) },
    change: { describe: 'Add or remove lines, change a line, add labor hours, set tax, a discount, the due date or a note, from plain English.', input: fields<{ id: string; said: string; rev: number | null }>({ id: idInput, said: text('words', 2000), rev: optionalRev }) },
    setBillTo: { describe: 'Change who it is made out to.', input: fields<{ id: string; name: string }>({ id: idInput, name: text('name', 200) }) },
    setLine: { describe: 'Change one line: its description, quantity, unit or rate.', input: fields<{ id: string; lineId: string; patch: LinePatch }>({ id: idInput, lineId: lineIdInput, patch: linePatch }) },
    addLine: { describe: 'Add a line.', input: fields<{ id: string }>({ id: idInput }) },
    removeLine: { describe: 'Remove a line.', input: fields<{ id: string; lineId: string }>({ id: idInput, lineId: lineIdInput }) },
    save: { describe: 'Save it as a draft.', input: fields<{ id: string }>({ id: idInput }) },
    issue: { describe: 'Issue it, so it is owed.', input: fields<{ id: string }>({ id: idInput }) },
    send: { describe: 'Send it to the customer.', input: fields<{ id: string }>({ id: idInput }), external: true },
    recordPayment: { describe: 'Record a payment against it.', input: fields<{ id: string; amount: number | null }>({ id: idInput, amount: cents }) },
    open: { describe: 'Show an invoice already made.', input: fields<{ id: string }>({ id: idInput }) },
    setTerms: { describe: 'Set its payment terms: when it is due, in one payment or several, and any early-payment discount.', input: fields<{ id: string; terms: PaymentTerms | null }>({ id: idInput, terms: termsInput }) },
    setRepeat: { describe: 'Make it repeat every month, quarter or year (until a date), or stop it repeating.', input: fields<{ id: string; every: 'month' | 'quarter' | 'year' | null; until: string | null }>({ id: idInput, every: everyInput, until: untilInput }) },
    makeNext: { describe: 'Make the next invoice of a repeating one, as a draft.', input: fields<{ id: string }>({ id: idInput }) },
    setRounding: { describe: 'Round a draft\'s cash total to 5¢, 10¢ or a dollar, or stop rounding it.', input: fields<{ id: string; rounding: CashRounding | null }>({ id: idInput, rounding: roundingInput }) },
    creditNote: { describe: 'Make a credit note that takes back an issued invoice.', input: fields<{ id: string }>({ id: idInput }) },
  },
  editable: ['bill to', 'lines', 'tax', 'discount', 'due date', 'note'],
  needs: ['Mail on this Mac with an account, to send an invoice'],
  succeeds: 'The invoice is saved with the change, its total is the sum of its lines, and its status says exactly what happened to it.',
  lifecycle: {
    opens: 'One card per invoice (invoice:<id>); asking for one for a customer whose unfinished invoice is open reuses it.',
    updates: 'Typing in the card and SkimpCode\'s words become the same edits, checked the same way, on the same record; what the owner typed wins over a later change SkimpCode heard before it.',
    resumes: 'Invoices are kept on this Mac per business; a card reopened after a relaunch shows the record as saved and carries on.',
    closes: 'Closing the card keeps the invoice; SkimpCode carries on with it only when it is asked for again.',
  },
  coverage: 'partial',
  missing: ['Payment links (an invoice is sent as a PDF from Mail)', 'Voiding an issued invoice'],
  owns: (widgetId) => invoiceIdOf(widgetId) !== null,
  contextOf: (widgetId) => ({ invoice: invoiceIdOf(widgetId) ?? '' }),
  state: () => findInvoice(session),
  hear(said, ctx) {
    const words = resolved(said, ctx);
    if (typeof words !== 'string') return words;
    const openIds = ctx.open.map(invoiceIdOf).filter((id): id is string => id !== null);
    // "prepare an invoice for this job": the job open in Morf's hands, or the one named.
    const forJob = FOR_JOB.exec(words.trim());
    if (forJob) {
      const named = forJob[2] ?? forJob[4];
      const jobId = named ? findJob(directory.get(), named)?.id ?? null : selectedJob.get();
      if (!jobId) return { question: named ? `I can't find a job called ${named}. Which job?` : 'Which job? Open it first, or say its name.' };
      const id = newId(ctx.now);
      return { widgetId: invoiceWidgetId(id), size: { w: 560, h: 640 }, say: 'An invoice for the job.', action: 'startForJob', input: { id, jobId } };
    }
    const request = invoiceRequest(words);
    if (request) {
      // The same customer's unfinished draft is the one in hand, unless a new one was asked for: the one on the desktop
      // first, then the one Morf is on, then the newest kept (its card may have been closed; asking again carries on).
      const drafts = allInvoices().filter((inv) => inv.status === 'draft' && !inv.done && inv.billTo.trim().toLowerCase() === request.billTo.toLowerCase());
      const same = drafts.find((inv) => openIds.includes(inv.id)) ?? drafts.find((inv) => inv.id === session) ?? drafts[0];
      if (same && !SEPARATE.test(words)) {
        return { widgetId: invoiceWidgetId(same.id), size: { w: 560, h: 620 }, say: `${same.number} for ${same.billTo}.`, action: request.rest ? 'change' : 'open', input: request.rest ? { id: same.id, said: request.rest, rev: same.rev } : { id: same.id } };
      }
      // Its id is chosen now, so the card placed and the record saved are the same invoice.
      const id = newId(ctx.now);
      return { widgetId: invoiceWidgetId(id), size: { w: 560, h: 620 }, say: 'An invoice.', action: 'start', input: { id, said: words } };
    }
    // "open INV-0003", "show me the Harbor Lofts invoice".
    const open = OPEN.exec(words.trim());
    if (open) {
      const want = (open[1] ?? open[2] ?? open[3] ?? '').trim().toLowerCase().replace(/^the\s+/, '');
      const all = allInvoices();
      const hit = all.find((i) => i.number.toLowerCase() === want) ?? all.find((i) => want.length >= 3 && (i.billTo.toLowerCase().includes(want) || (i.job?.name.toLowerCase().includes(want) ?? false)));
      if (hit) return { widgetId: invoiceWidgetId(hit.id), say: `Invoice ${hit.number}.`, action: 'open', input: { id: hit.id } };
    }
    const invoice = inHand(ctx.open, ctx.last);
    if (invoice) {
      const t = words.trim();
      const w = invoiceWidgetId(invoice.id);
      const followUp = ctx.last !== 'invoice';
      if (SAVE.test(t)) return { widgetId: w, say: 'Saving it.', action: 'save', input: { id: invoice.id }, followUp };
      if (ISSUE.test(t)) return { widgetId: w, say: 'Issuing it.', action: 'issue', input: { id: invoice.id }, followUp };
      const sendAsk = SEND.exec(t);
      if (sendAsk) {
        const elsewhere = sendElsewhere(invoice, sendAsk[1]!, sendAsk[2]);
        if (elsewhere) return { question: elsewhere };
        return { widgetId: w, say: 'Sending it.', action: 'send', input: { id: invoice.id }, followUp };
      }
      if (PAYMENT.test(t)) {
        const said = moneyIn(` ${t.toLowerCase()} `);
        return { widgetId: w, say: 'Recording the payment.', action: 'recordPayment', input: { id: invoice.id, amount: said ? said.cents : null }, followUp };
      }
    }
    // Follow-ups go to the invoice in hand: the one just used, or the only one open on the desktop.
    const about = ABOUT_INVOICE.test(words);
    if (!invoice && about && openIds.length > 1 && ctx.last !== 'invoice') {
      const names = openIds.map(findInvoice).filter((i): i is Invoice => i !== null).map((i) => i.billTo);
      if (names.length > 1) return { question: `Which invoice: ${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}?` };
    }
    if (!invoice) return null;
    const pending = pendingLabor.has(invoice.id) && moneyIn(` ${words.toLowerCase()} `);
    const heard = hearWords(words, ctx.now);
    const reads = pending || isRevision(words) || heard.done || heard.add.length || heard.remove.length || heard.taxRate !== undefined || heard.discount || heard.due || heard.note !== undefined;
    if (!reads && !(ctx.last === 'invoice' && about)) return null;
    return { widgetId: invoiceWidgetId(invoice.id), say: 'The invoice.', action: 'change', input: { id: invoice.id, said: words, rev: invoice.rev }, followUp: ctx.last !== 'invoice' };
  },
  async perform(action, input, op) {
    if (action !== 'open' && !legacyInvoiceWritesAllowed(scope())) {
      requestNativeInvoiceReview();
      return { ok: false, status: 'unsupported', say: NATIVE_FINANCE_REQUIRED };
    }
    const now = clock.now();
    if (action === 'start') {
      const { id, said: words } = input as { id: string; said: string };
      const started = startInvoice(words, invoiceFrom(), allInvoices(), now, startsWith());
      if (!started) return { ok: false, needs: 'answer', say: 'Who is the invoice for?' };
      const known = directory.get().customers.find((c) => c.name.toLowerCase() === started.invoice.billTo.toLowerCase()) ?? null;
      const made = { ...started.invoice, id, customer: known ? { id: known.id, name: known.name, contact: null, email: null } : null };
      if (!keep(made)) return { ok: false, say: `Couldn't save a new invoice for ${made.billTo} on this Mac (original records need review or storage is unavailable) — ask again once there is room.` };
      session = id;
      customerOf(invoiceWidgetId(id), findInvoice(id));
      return { ok: true, say: started.line };
    }
    if (action === 'startForJob') return startForJob(input as { id: string; jobId: string }, op, now);
    if (action === 'make') return make(input as { id: string; billTo: string; customer: CustomerLink | null; job: JobLink | null; lines: MadeLine[] }, now);
    const { id } = input as { id: string };
    const inv = findInvoice(id);
    if (!inv) return missingInvoice;
    session = id;
    switch (action) {
      case 'open': customerOf(invoiceWidgetId(id), inv); return { ok: true, say: reportedInvoiceSource(scope()) ? `Business invoice source record. ${openSaid(inv)} Reported payments remain separate from native recorded cash.` : openSaid(inv) };
      case 'change': return change(inv, input as { said: string; rev: number | null }, op, now);
      case 'setBillTo': { const done = edited(inv, [{ kind: 'billTo', name: (input as { name: string }).name }], op); customerOf(invoiceWidgetId(id), findInvoice(id)); return done; }
      case 'setLine': return edited(inv, [{ kind: 'line', lineId: (input as { lineId: string }).lineId, patch: (input as { patch: LinePatch }).patch }], op);
      case 'addLine': return edited(inv, [{ kind: 'addLine', line: { description: 'Work', quantity: 1, unit: null, rate: 0 } }], op);
      case 'removeLine': return edited(inv, [{ kind: 'removeLine', lineId: (input as { lineId: string }).lineId }], op);
      case 'save': return save(inv, now);
      case 'issue': return issue(inv, now);
      case 'send': return send(inv, now);
      case 'recordPayment': return recordPayment(inv, (input as { amount: number | null }).amount, now);
      case 'setTerms': return edited(inv, [{ kind: 'terms', terms: (input as { terms: PaymentTerms | null }).terms }], op);
      case 'setRepeat': return setRepeat(inv, input as { every: 'month' | 'quarter' | 'year' | null; until: string | null });
      case 'makeNext': return makeNext(inv, now);
      case 'creditNote': return creditNote(inv, now);
      case 'setRounding': {
        const locked = editable(inv);
        if (locked) return { ok: false, say: locked };
        const { cashRounding: _old, ...rest } = inv;
        const rounding = (input as { rounding: CashRounding | null }).rounding;
        const next: Invoice = rounding ? { ...rest, cashRounding: rounding, rev: inv.rev + 1 } : { ...rest, rev: inv.rev + 1 };
        if (!keep(next)) return notSaved(inv, op.origin);
        return { ok: true, say: `Draft total ${m(next, totals(next).total)}.` };
      }
      default: return { ok: false, status: 'unsupported', say: `The invoice can't ${action}.` };
    }
  },
};

async function startForJob({ id, jobId }: { id: string; jobId: string }, op: Operation, now: Date): Promise<ActionResult> {
  const originalBusiness = business.get();
  const store = originalBusiness.store;
  if (!store) return { ok: false, say: "The business's records aren't open yet, so I can't read the job." };
  op.progress('Reading the job…');
  const job = await jobDetail(store, jobId, ymd(now));
  if (!op.alive() || business.get() !== originalBusiness) return { ok: false, status: 'stale', say: 'That invoice or business changed before the job was read, so I left it.' };
  if (!job) return { ok: false, say: "That job isn't in this business's records." };
  const customer = job.customer;
  const base = newInvoice(customer?.name || job.name, invoiceFrom(), allInvoices(), now, startsWith());
  const made: Invoice = {
    ...base, id, currency: job.currency,
    job: { id: job.id, number: job.number, name: job.name, address: job.address },
    customer: customer ? { id: customer.id, name: customer.name, contact: customer.contact, email: customer.email } : null,
  };
  if (!keep(made)) return { ok: false, say: `Couldn't save an invoice for job ${job.number} on this Mac (original records need review or storage is unavailable) — try again once there is room.` };
  session = id;
  selectedJob.set(job.id);
  customerOf(invoiceWidgetId(id), findInvoice(id));
  // The job's records hold no rates to bill at: Morf says so rather than inventing any.
  return {
    ok: true,
    say: customer
      ? `Draft for job ${job.number}, ${customer.name} — no billable rates on record; tell me what to bill.`
      : `Draft for job ${job.number} — no customer or billable rates on record; tell me who and what to bill.`,
  };
}

/** The Invoice maker's start: a draft made out to a customer from the records, with the lines picked or typed. */
function make({ id, billTo, customer, job, lines }: { id: string; billTo: string; customer: CustomerLink | null; job: JobLink | null; lines: MadeLine[] }, now: Date): ActionResult {
  if (findInvoice(id)) return { ok: false, say: 'That invoice is already started.' };
  const name = billTo.trim() || customer?.name || '';
  if (!name) return { ok: false, needs: 'answer', say: 'Who is the invoice for?' };
  const base = newInvoice(name, invoiceFrom(), allInvoices(), now, startsWith());
  const made: Invoice = { ...base, id, customer, job, lines: lines.map((l) => ({ id: newId(now), ...l })) };
  if (!keep(made)) return { ok: false, say: `Couldn't save a new invoice for ${name} on this Mac (original records need review or storage is unavailable) — try again once there is room.` };
  session = id;
  customerOf(invoiceWidgetId(id), findInvoice(id));
  return { ok: true, say: made.lines.length ? `${made.number} for ${name}: draft total ${m(made, totals(made).total)}.` : `${made.number} for ${name}. Add what you're billing.` };
}

/** One line about an invoice: which one, for whom, and what its state means for money. */
function openSaid(inv: Invoice): string {
  const state = stateOf(inv);
  const figure = state === 'draft' ? `, ${m(inv, totals(inv).total)} draft total` : state === 'issued' || state === 'part paid' ? `, ${m(inv, balance(inv))} owed` : '';
  return `${inv.number} for ${inv.billTo}: ${state}${figure}.`;
}

function edited(inv: Invoice, edits: readonly Edit[], op: Operation): ActionResult {
  const done = applyEdits(inv, edits, { origin: op.origin });
  if (done.refused) return { ok: false, say: done.refused };
  if (done.applied.length && !keep(done.invoice)) return notSaved(inv, op.origin);
  return { ok: true, say: `Draft total ${m(done.invoice, totals(done.invoice).total)}.` };
}

function change(inv: Invoice, { said, rev }: { said: string; rev: number | null }, op: Operation, now: Date): ActionResult {
  const locked = editable(inv);
  if (locked) return { ok: false, say: locked };
  const settings = loadSettings(storage(), scope());
  const waiting = pendingLabor.get(inv.id);
  const rate = waiting !== undefined ? moneyIn(` ${said.toLowerCase()} `) : null;
  let spoken;
  let finished = false;
  if (waiting !== undefined && rate) {
    pendingLabor.delete(inv.id);
    spoken = laborAt(inv, waiting, rate.cents, settings);
  } else {
    const heard = hearWords(said, now);
    spoken = spokenEdits(inv, said, heard, settings);
    finished = heard.done;
  }
  if (spoken.ask) {
    pendingLabor.set(inv.id, spoken.ask.laborHours);
    return { ok: false, needs: 'answer', say: spoken.ask.question };
  }
  if (spoken.learned?.laborRate) saveSettings(storage(), { ...settings, laborRate: spoken.learned.laborRate }, scope());
  if (!spoken.edits.length) {
    if (!finished) return { ok: false, needs: 'answer', say: DID_NOT_CATCH };
    if (!keep({ ...inv, done: true })) return notSaved(inv, 'morf');
    session = null;
    return { ok: true, say: finishLine(inv) };
  }
  const done = applyEdits(inv, spoken.edits, { origin: op.origin, baseRev: rev ?? inv.rev });
  if (done.refused) return { ok: false, say: done.refused };
  if (!done.applied.length) return { ok: false, say: 'You changed that by hand since I heard it, so I left yours as it is.' };
  if (!keep(finished ? { ...done.invoice, done: true } : done.invoice)) return notSaved(inv, 'morf');
  if (finished) session = null;
  if (done.held.length) return { ok: true, say: `Kept what you changed by hand since I heard it; the rest is in — draft total ${m(done.invoice, totals(done.invoice).total)}.` };
  return { ok: true, say: finished ? finishLine(done.invoice) : changedLine(done.invoice, spoken.changed) };
}

function save(inv: Invoice, now: Date): ActionResult {
  // Saved is said only once the record is written.
  if (!keep({ ...inv, savedAt: now.toISOString() })) return notSaved(inv, 'morf');
  if (inv.status !== 'draft') return { ok: true, say: `${inv.number} is saved; it's ${stateOf(inv)}.` };
  return { ok: true, say: `Saved ${inv.number} as a draft (${m(inv, totals(inv).total)}) — it isn't issued or sent.` };
}

function issue(inv: Invoice, now: Date): ActionResult {
  if (inv.status === 'issued') return { ok: true, say: `${inv.number} is already issued.` };
  if (inv.status === 'void') return { ok: false, say: `${inv.number} is void.` };
  const why = cannotIssue(inv);
  if (why) return { ok: false, needs: 'answer', say: `I can't issue ${inv.number} yet — ${why}` };
  const issued = ymd(now);
  // Terms count from the day it is issued; without them, a due date already past gives 30 days, as before.
  const due = inv.terms ? termsDue(inv.terms, issued) : inv.due < issued ? ymd(addDays(now, 30)) : inv.due;
  if (!keep({ ...inv, status: 'issued', issued, due, savedAt: now.toISOString(), rev: inv.rev + 1 })) return notSaved(inv, 'morf');
  return { ok: true, say: `Issued ${inv.number} to ${inv.billTo}: ${m(inv, totals(inv).total)} due ${displayDate(due)} — not sent.` };
}

/**
 * Sent through the Mac's Mail, as a PDF, to the customer's email on file (owner, 2026-11-11). A draft is issued first.
 * Sent is said, and kept, only when Mail answers that it sent it; one already sent is never sent again.
 */
const sending = new Set<string>();
async function send(inv: Invoice, now: Date): Promise<ActionResult> {
  // `sentAt` is written only after Mail answers, so a double click or the same words twice would both pass the check
  // below and mail the customer twice. One send per invoice (per business: ids can repeat across businesses) at a time.
  const flight = `${business.get().scope}\n${inv.id}`;
  if (sending.has(flight)) return { ok: false, needs: 'answer', say: `${inv.number} is being sent now — it goes out once.` };
  sending.add(flight);
  try { return await sendOnce(inv, now); } finally { sending.delete(flight); }
}
async function sendOnce(inv: Invoice, now: Date): Promise<ActionResult> {
  const originalBusiness = business.get();
  const originalScope = originalBusiness.scope;
  if (inv.status === 'void') return { ok: false, say: `${inv.number} is void.` };
  if (inv.sentAt) return { ok: true, say: `${inv.number} was already sent${inv.sentTo ? ` to ${inv.sentTo}` : ''}.` };
  let current = inv;
  if (inv.status === 'draft') {
    const issued = issue(inv, now);
    if (!issued.ok) return issued;
    current = findInvoice(inv.id) ?? inv;
  }
  const mail = invoiceMailOf(current, invoiceLook());
  if ('problem' in mail) return { ok: false, needs: 'answer', say: mail.problem };
  const result = await mailer.send(mail);
  if (business.get() !== originalBusiness) return { ok: false, status: 'stale', say: 'Mail answered for the previous business. Its sent status was not written here; review the original business before sending again.' };
  if (!result) return { ok: false, needs: 'connection', say: `${current.number} is issued but not sent: sending goes through Mail, from SkimpCode's desktop app.` };
  if (!result.ok) return { ok: false, say: `${current.number} is issued but not sent. ${result.message}` };
  if (!keep({ ...current, sentAt: result.sentAt, sentTo: mail.to, rev: current.rev + 1 })) return { ok: true, say: `Sent ${current.number} to ${mail.to} from Mail, but it couldn't be marked sent here.` };
  const kept = await filer.keep(originalScope, `${current.number}${current.billTo ? ` ${current.billTo}` : ''}.html`, mail.html);
  if (business.get() !== originalBusiness) return { ok: false, status: 'stale', say: 'The send belongs to the previous business. Open that business to review its invoice and saved copy.' };
  return { ok: true, say: `Sent ${current.number} to ${mail.to}: ${m(current, balance(current))} due ${displayDate(current.due)}.${kept ? ' A copy is in your Invoices folder.' : ''}` };
}

function recordPayment(inv: Invoice, amount: number | null, now: Date): ActionResult {
  if (inv.status !== 'issued') return { ok: false, say: `${inv.number} is ${inv.status === 'void' ? 'void' : 'a draft'}, so nothing is owed on it — issue it first.` };
  const owed = balance(inv);
  if (owed <= 0) return { ok: false, say: `${inv.number} is paid in full already.` };
  const pay = amount ?? owed;
  if (pay > owed) return { ok: false, needs: 'answer', say: `Only ${m(inv, owed)} is owed on ${inv.number} — how much was paid?` };
  const next: Invoice = { ...inv, payments: [...inv.payments, { id: newId(now), amount: pay, date: ymd(now) }], rev: inv.rev + 1 };
  if (!keep(next)) return { ok: false, say: `Couldn't record the payment on ${inv.number} on this Mac (original records need review or storage is unavailable) — nothing was recorded; try again.` };
  const left = balance(next);
  if (reportedInvoiceSource(scope())) return { ok: true, say: `Reported payment ${m(inv, pay)} saved on ${inv.number}; reported balance ${m(inv, left)}. Native recorded cash is unchanged.` };
  return { ok: true, say: left ? `Recorded ${m(inv, pay)} on ${inv.number} — ${m(inv, left)} is still owed.` : `Recorded ${m(inv, pay)} on ${inv.number} — paid in full.` };
}

function setRepeat(inv: Invoice, { every, until }: { every: 'month' | 'quarter' | 'year' | null; until: string | null }): ActionResult {
  if (inv.kind === 'credit' || inv.status === 'void') return { ok: false, say: `${inv.number} can't repeat.` };
  if (inv.repeatOf) return { ok: false, say: `${inv.number} is a copy of a repeating invoice; change the repeat on the first one.` };
  const { repeat: _old, ...rest } = inv;
  const next: Invoice = every ? { ...rest, repeat: { every, ...(until ? { until } : {}) }, rev: inv.rev + 1 } : { ...rest, rev: inv.rev + 1 };
  if (!keep(next)) return notSaved(inv, 'morf');
  return { ok: true, say: every ? `${inv.number} repeats every ${every}${until ? ` until ${displayDate(until)}` : ''}.` : `${inv.number} doesn't repeat any more.` };
}

/** The next invoice of a repeating one, made as a draft for the owner to check and issue. */
function makeNext(inv: Invoice, now: Date): ActionResult {
  const all = allInvoices();
  const next = nextRecurring(inv, now, all, loadInvoiceDetails(scope()).numbering ?? null);
  if (!next) return { ok: false, say: inv.repeat || inv.repeatOf ? 'This invoice has stopped repeating, so there is no next one.' : `${inv.number} doesn't repeat.` };
  if (!keep(next)) return notSaved(inv, 'morf');
  session = next.id;
  return { ok: true, say: `${next.number} for ${next.billTo}, dated ${displayDate(next.issued)}: a draft for ${m(next, totals(next).total)}. Check it, then issue it.` };
}

/** A credit note for an issued invoice, issued and taken off what the invoice owes. */
function creditNote(inv: Invoice, now: Date): ActionResult {
  const why = cannotCredit(inv);
  if (why) return { ok: false, say: why };
  const note = createCreditNote(inv, allInvoices(), now);
  if (!keep(note)) return notSaved(inv, 'morf');
  const after = applyCredit(inv, note, now);
  if (!keep(after)) return { ok: false, say: `${note.number} was made, but it couldn't be taken off ${inv.number} on this Mac. Try again.` };
  session = note.id;
  return { ok: true, say: `${note.number} credits ${m(inv, Math.abs(totals(note).total))} on ${inv.number}. ${balance(after) ? `${m(inv, balance(after))} is still owed.` : 'Nothing is owed on it now.'}` };
}

export type { InvoiceLine };
register(invoiceCapability);
