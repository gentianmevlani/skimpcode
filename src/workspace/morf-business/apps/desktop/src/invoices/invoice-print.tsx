/**
 * The invoice page printed (InvoicePage.tsx rendered to static HTML with its stylesheet): what Export PDF keeps and what
 * Mail attaches. Its own file, so the phone, which only draws the page, never carries React's server renderer.
 */
// The browser build: the renderer prints from the window, and it pulls in no Node modules.
import { renderToStaticMarkup } from 'react-dom/server.browser';

import { InvoicePage, type InvoicePageLook } from './InvoicePage';
import { INVOICE_PAGE_CSS, INVOICE_PRINT_CSS } from './invoice-page-css';
import type { Invoice } from './model';

/** The page as a standalone printable document (no script): what Export PDF keeps and Mail attaches. */
export function invoicePageHtml(invoice: Invoice, look: InvoicePageLook): string {
  const body = renderToStaticMarkup(<InvoicePage invoice={invoice} look={look} />);
  const title = invoice.number.replace(/[<>&"']/g, '');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>${INVOICE_PRINT_CSS}${INVOICE_PAGE_CSS}</style></head><body>${body}</body></html>`;
}
