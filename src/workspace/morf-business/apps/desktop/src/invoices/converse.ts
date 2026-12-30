/**
 * Morf and the owner building an invoice, turn by turn (owner, 2026-11-11). Start: "build an invoice for peter tran" →
 * an invoice made out to Peter Tran, and Morf asks what was charged and for what. Each answer in plain English adds to it
 * (hear.ts); Morf says what changed and the new total. "That's it" finishes it, and it goes on the desktop.
 *
 * Every line Morf says here is one short sentence for the reply pill: what changed and the draft's total. The card shows
 * the lines themselves.
 */
import { applyHeard, hear, invoiceRequest } from './hear';
import { money, newInvoice, totals, type Invoice, type NewInvoiceOptions } from './model';

export interface InvoiceTurn {
  readonly invoice: Invoice;
  /** What Morf says. */
  readonly line: string;
  /** The owner said it is done: it goes on the desktop. */
  readonly finished: boolean;
}

const join = (parts: readonly string[]) => (parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "Added 3 hours at $120.00 — draft total $360.00." A draft's total is not owed until it is issued, so it says draft. */
export function changedLine(inv: Invoice, changed: readonly string[]): string {
  return `${cap(join(changed))} — draft total ${money(totals(inv).total, inv.currency)}.`;
}

/** "INV-0001 is ready as a draft: $405.00 for Peter Tran." */
export function finishLine(inv: Invoice): string {
  return `${inv.number} is ready as a draft: ${money(totals(inv).total, inv.currency)} for ${inv.billTo}.`;
}

/** A request for a new invoice, or null. Anything said after the name starts it ("…for 3 hours at $85 an hour"). */
export function startInvoice(said: string, from: string, existing: readonly Invoice[], now: Date = new Date(), options: NewInvoiceOptions = {}): InvoiceTurn | null {
  const req = invoiceRequest(said);
  if (!req) return null;
  let invoice = newInvoice(req.billTo, from, existing, now, options);
  if (req.rest) {
    const { invoice: next, changed } = applyHeard(invoice, hear(req.rest, now));
    invoice = next;
    if (changed.length) {
      const what = join(changed).replace(/^added /, '');
      return { invoice, finished: false, line: `New invoice for ${req.billTo}: ${what} — draft total ${money(totals(invoice).total, invoice.currency)}.` };
    }
  }
  return { invoice, finished: false, line: `New invoice for ${req.billTo} — what did you charge, and for what work?` };
}

/**
 * The owner's next words about the invoice open in Morf's hands. Null when they said nothing about it (a question for
 * something else), so the caller can pass them on.
 */
export function continueInvoice(invoice: Invoice, said: string, now: Date = new Date()): InvoiceTurn | null {
  const heard = hear(said, now);
  const { invoice: next, changed } = applyHeard(invoice, heard);
  if (heard.done) return { invoice: { ...next, done: true }, finished: true, line: finishLine(next) };
  if (!changed.length) return null;
  return { invoice: next, finished: false, line: changedLine(next, changed) };
}

/** When Morf did not catch anything in words that were meant for the invoice. */
export const DID_NOT_CATCH = 'I didn\'t catch an amount — try "3 hours of drywall repair at $85 an hour".';
