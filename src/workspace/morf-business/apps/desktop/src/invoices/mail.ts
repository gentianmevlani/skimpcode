/**
 * The invoice as an email and a printable page (owner, 2026-11-11: "okay let's send it to the email we have on file"):
 * the words of the email, and a plain, self-contained HTML invoice that main prints to the attached PDF. Pure.
 *
 * In the owner's brand and chosen style (owner, 2026-11-15 and 2026-11-16, the Workspace's Invoice maker): InvoicePage.tsx.
 */
import type { InvoiceMail } from '../../shared/desktop-canvas';
import type { InvoicePageLook } from './InvoicePage';
import { invoicePageHtml } from './invoice-print';
import { balance, displayDate, money, totals, type Invoice } from './model';

/**
 * What dresses the printed invoice: the owner's brand (logo, colour, name), how customers pay them, and the business's
 * invoice style and details (address, phone, terms…).
 */
export type InvoiceLook = InvoicePageLook;

/** The email for an issued invoice, to the customer's address on file; a reason instead when there is none. */
export function invoiceMailOf(inv: Invoice, look: InvoiceLook = {}): InvoiceMail | { readonly problem: string } {
  const to = inv.customer?.email?.trim() ?? '';
  if (!to) return { problem: `There's no email on file for ${inv.billTo || 'this customer'}. Who should it go to?` };
  const m = (c: number) => money(c, inv.currency);
  const from = inv.from || look.brand?.name || 'us';
  const contact = inv.customer?.contact ? inv.customer.contact.split(' ')[0] : null;
  const pay = look.payLine?.trim();
  const body = [
    contact ? `Hi ${contact},` : 'Hello,',
    '',
    inv.kind === 'credit'
      ? `Attached is credit note ${inv.number}: ${m(Math.abs(totals(inv).total))} off what you owe.`
      : `Attached is invoice ${inv.number}${inv.job ? ` for ${inv.job.number} ${inv.job.name}` : ''}: ${m(balance(inv))} due ${displayDate(inv.due)}.`,
    ...(pay ? ['', `You can pay here: ${pay}`] : []),
    '',
    'Thank you,',
    from,
  ].join('\n');
  return { to, subject: `${inv.kind === 'credit' ? 'Credit note' : 'Invoice'} ${inv.number} from ${from}`, body, html: invoiceDocument(inv, look), fileName: invoiceFileName(inv) };
}

/** The PDF's name: "INV-0001.pdf". */
export const invoiceFileName = (inv: Pick<Invoice, 'number'>): string => `${inv.number.replace(/[^A-Za-z0-9._-]/g, '-')}.pdf`;

/**
 * The invoice as a standalone printable page (no script): what Mail attaches and what Export PDF keeps. The business's
 * chosen style and details (invoice-styles.ts), drawn by the same page the Workspace board shows (InvoicePage.tsx).
 */
export function invoiceDocument(inv: Invoice, look: InvoiceLook = {}): string {
  return invoicePageHtml(inv, look);
}
