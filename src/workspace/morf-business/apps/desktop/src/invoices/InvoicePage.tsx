/**
 * The invoice as a professional page (owner, 2026-11-16: "lets do a way more proffesional invoice generator ... lets
 * have different style templates to choose from"): letterhead (logo, name, address, phone, email, website), the bill-to,
 * the invoice's number, dates and terms, the amount due up front, the itemized lines, the totals, how to pay, the notes,
 * and a foot with the thank-you and the tax ID. Paid and void invoices carry a stamp.
 *
 * One page, two places: on the Workspace board, where the owner types on it (`edit`), and printed, where the same
 * markup is rendered to static HTML (invoice-print.tsx `invoicePageHtml`) for Export PDF and for the copy Mail attaches. The five styles are
 * one stylesheet (invoice-page-css.ts) over this markup.
 */
import { useState, type CSSProperties, type ReactElement } from 'react';

import { brandTone, type BusinessBrand } from '../lib/business-brand';
import { Field, per, qty, toNumber, type InvoiceEdits } from './invoice-fields';
import { DEFAULT_INVOICE_STYLE, EMPTY_DETAILS, termsText, type InvoiceDetails, type InvoiceStyleId } from './invoice-styles';
import { balance, credited, displayDate, lineAmount, money, paid, stateOf, totals, type Invoice } from './model';
import { earlyDiscountOf, installments, termsLabel } from './terms';
import { centsToMajor, majorToCents } from '../data/money';

/** What dresses a business's invoices: its brand, how it is paid, its details and its chosen style. */
export interface InvoicePageLook {
  readonly brand?: BusinessBrand | null;
  readonly payLine?: string;
  readonly details?: InvoiceDetails | null;
  readonly style?: InvoiceStyleId | null;
  /** The business's name when the invoice has none of its own. */
  readonly businessName?: string;
}

/** The brand's colour toned for white paper, as the page's three colour variables. */
export function paperColours(brand: BusinessBrand | null | undefined): CSSProperties | undefined {
  const tone = brand?.accent ? brandTone(brand.accent, 'light') : null;
  return tone ? ({ '--ipg-accent': tone.fill, '--ipg-ink': tone.ink, '--ipg-on': tone.on } as CSSProperties) : undefined;
}

const contactLines = (d: InvoiceDetails): string => [d.address, [d.phone, d.email].filter(Boolean).join('  ·  '), d.website].filter(Boolean).join('\n');

export interface InvoicePageProps {
  /** Null: not started yet (the board only), drawn as the page it will be. */
  readonly invoice: Invoice | null;
  readonly look: InvoicePageLook;
  /** The owner's hands on a draft, on the board. Absent when printed or once issued. */
  readonly edit?: InvoiceEdits;
  /** For a credit note: the number of the invoice it credits. */
  readonly creditForNumber?: string;
}

export function InvoicePage({ invoice, look, edit, creditForNumber }: InvoicePageProps): ReactElement {
  const style = look.style ?? DEFAULT_INVOICE_STYLE;
  const details = look.details ?? EMPTY_DETAILS;
  const brand = look.brand ?? null;
  const name = invoice?.from || look.businessName || brand?.name || '';
  const contact = contactLines(details);
  const hands = invoice?.status === 'draft' ? edit : undefined;
  const m = (c: number) => money(c, invoice?.currency ?? 'USD');
  const t = invoice ? totals(invoice) : null;
  const state = invoice ? stateOf(invoice) : 'draft';
  const issued = invoice?.status === 'issued';
  const due = invoice ? (issued ? balance(invoice) : t!.total) : 0;
  const pay = look.payLine?.trim() ?? '';
  const stamp = state === 'paid' ? 'paid' : state === 'void' ? 'void' : state === 'credited' ? 'credited' : null;
  const credit = invoice?.kind === 'credit';
  const creditedOn = invoice ? credited(invoice) : 0;
  // A Discount % column only when a line has one, or the owner asked for it on a draft.
  const [discountColumn, setDiscountColumn] = useState(false);
  const discounts = !!invoice?.lines.some((l) => l.discountPercent) || (!!hands && discountColumn);
  const schedule = invoice?.terms && invoice.terms.lines.length > 1 && t ? installments(invoice.terms, t.total, invoice.issued) : null;
  const early = invoice?.terms && t && !credit ? earlyDiscountOf(invoice.terms, t.total, invoice.issued) : null;

  return (
    <article className="ipg" data-style={style} data-state={state} style={paperColours(brand)} aria-label={invoice ? `Invoice ${invoice.number} for ${invoice.billTo}` : 'A new invoice'}>
      <header className="ipg__top">
        <div className="ipg__from">
          {brand?.logo ? <img className="ipg__logo" src={brand.logo} alt={name ? `${name} logo` : 'Logo'} /> : null}
          {name ? <p className="ipg__biz">{name}</p> : <p className="ipg__biz ipg__ghost">Your business</p>}
          {contact ? <address className="ipg__contact">{contact}</address> : null}
        </div>
        <div className="ipg__title">
          <h1>{credit ? 'Credit note' : 'Invoice'}</h1>
          <p className="ipg__no">{invoice ? invoice.number : 'Not started'}</p>
        </div>
      </header>

      <section className="ipg__band" aria-label="Who, when and how much">
        <div className="ipg__billto">
          <span className="ipg__label">Bill to</span>
          {invoice ? (
            <>
              <p className="ipg__who">{hands ? <Field className="ipg__in" label="Bill to" value={invoice.billTo} keep={(v) => hands.billTo(v)} /> : invoice.billTo}</p>
              {invoice.customer?.contact && invoice.customer.contact !== invoice.billTo ? <p>{invoice.customer.contact}</p> : null}
              {invoice.customer?.email ? <p>{invoice.customer.email}</p> : null}
              {invoice.job?.address ? <p>{invoice.job.address}</p> : null}
            </>
          ) : <p className="ipg__who ipg__ghost">Pick who it’s for</p>}
        </div>
        <dl className="ipg__facts">
          <div><dt>{credit ? 'Credit no.' : 'Invoice no.'}</dt><dd>{invoice?.number ?? '—'}</dd></div>
          {credit && creditForNumber ? <div><dt>For invoice</dt><dd>{creditForNumber}</dd></div> : null}
          <div><dt>{issued ? 'Issued' : 'Date'}</dt><dd>{invoice ? displayDate(invoice.issued) : '—'}</dd></div>
          {credit ? null : <div><dt>Due</dt><dd>{invoice ? (invoice.due === invoice.issued ? 'On receipt' : displayDate(invoice.due)) : '—'}</dd></div>}
          {credit ? null : <div><dt>Terms</dt><dd>{invoice ? (invoice.terms ? termsLabel(invoice.terms) : termsText(invoice.issued, invoice.due)) : '—'}</dd></div>}
          {invoice?.repeat ? <div><dt>Repeats</dt><dd>Every {invoice.repeat.every}</dd></div> : null}
          {invoice?.job ? <div><dt>Job</dt><dd>{invoice.job.number || invoice.job.name}</dd></div> : null}
        </dl>
        <div className="ipg__due">
          <span className="ipg__label">{credit ? 'Credit' : state === 'paid' ? 'Paid in full' : state === 'credited' ? 'Credited in full' : 'Amount due'}</span>
          <strong>{m(credit ? t!.total : due)}</strong>
          {invoice && !credit && state !== 'paid' && state !== 'credited' && state !== 'void' ? <small>{invoice.due === invoice.issued ? 'Due on receipt' : `Due ${displayDate(invoice.due)}`}</small> : null}
        </div>
      </section>

      <table className="ipg__lines">
        <thead>
          <tr><th scope="col">Description</th><th scope="col" className="n">Qty</th><th scope="col" className="n">Rate</th>{discounts ? <th scope="col" className="n">Disc. %</th> : null}<th scope="col" className="n">Amount</th></tr>
        </thead>
        <tbody>
          {invoice?.lines.length ? invoice.lines.map((l) => (
            hands ? (
              <tr key={l.id}>
                <td className="d"><Field className="ipg__in" label={`Description of ${l.description || 'line'}`} value={l.description} keep={(v) => hands.line(l.id, { description: v })} /></td>
                <td className="n"><Field className="ipg__in ipg__in--num ipg__in--qty" numeric label={`Quantity of ${l.description}`} value={qty(l.quantity)} keep={(v) => hands.line(l.id, { quantity: toNumber(v) })} /></td>
                <td className="n"><Field className="ipg__in ipg__in--num" numeric label={`Rate for ${l.description}`} value={centsToMajor(l.rate)} keep={(v) => { try { return hands.line(l.id, { rate: majorToCents(v.replace(/[$,\s]/g, '').replace(/^\./, '0.').replace(/\.$/, '')) }); } catch { return false; } }} /></td>
                {discounts ? <td className="n"><Field className="ipg__in ipg__in--num ipg__in--qty" numeric label={`Discount percent on ${l.description}`} value={l.discountPercent ? qty(l.discountPercent) : '0'} keep={(v) => { const n = toNumber(v); return n <= 100 ? hands.line(l.id, { discountPercent: n }) : false; }} /></td> : null}
                <td className="n amt">{m(lineAmount(l))}<button type="button" className="ipg__rm" aria-label={`Remove ${l.description}`} onClick={() => void hands.removeLine(l.id)}>×</button></td>
              </tr>
            ) : (
              <tr key={l.id}>
                <td className="d">{l.description}</td>
                <td className="n">{qty(l.quantity)}{l.unit && l.unit !== 'item' ? ` ${l.unit}${l.quantity === 1 || l.unit === 'sq ft' ? '' : 's'}` : ''}</td>
                <td className="n">{m(l.rate)}{per(l.unit)}</td>
                {discounts ? <td className="n">{l.discountPercent ? `${qty(l.discountPercent)}%` : ''}</td> : null}
                <td className="n amt">{m(lineAmount(l))}</td>
              </tr>
            )
          )) : (
            <tr><td colSpan={discounts ? 5 : 4} className="ipg__empty">{invoice ? 'No lines yet. Tell SkimpCode what you charged, and for what.' : 'Pick a customer and what you’re billing, or tell SkimpCode.'}</td></tr>
          )}
        </tbody>
      </table>
      {hands ? <button type="button" className="ipg__add" onClick={() => void hands.addLine()}>+ Add a line</button> : null}
      {hands && !discounts && invoice?.lines.length ? <button type="button" className="ipg__add" onClick={() => setDiscountColumn(true)}>+ Discount on a line</button> : null}

      <div className="ipg__sum">
        <div className="ipg__notes">
          {pay ? <div><span className="ipg__label">How to pay</span><p>{pay}</p></div> : null}
          {schedule ? (
            <div data-schedule>
              <span className="ipg__label">Payment schedule</span>
              <table className="ipg__schedule"><tbody>
                {schedule.map((s, i) => <tr key={i}><td>{s.due === invoice!.issued ? 'On receipt' : displayDate(s.due)}</td><td className="n">{m(s.amount)}</td></tr>)}
              </tbody></table>
            </div>
          ) : null}
          {early ? <div data-early><span className="ipg__label">Pay early</span><p>Pay by {displayDate(early.by)} and take {early.percent}% off: {m(early.amount)}.</p></div> : null}
          {invoice?.note ? <div><span className="ipg__label">Notes</span><p className="ipg__muted">{invoice.note}</p></div> : null}
          {invoice && !credit && !pay && !invoice.note && invoice.status !== 'void' ? <div><span className="ipg__label">Payment</span><p className="ipg__muted">Please pay by {invoice.due === invoice.issued ? 'return' : displayDate(invoice.due)}, quoting {invoice.number}.</p></div> : null}
        </div>
        <dl className="ipg__totals">
          <div><dt>Subtotal</dt><dd>{m(t?.subtotal ?? 0)}</dd></div>
          {t?.discount ? <div><dt>Discount</dt><dd>−{m(t.discount)}</dd></div> : null}
          {invoice?.taxRate ? <div><dt>Tax ({invoice.taxRate}%)</dt><dd>{m(t!.tax)}</dd></div> : null}
          {t?.rounding ? <div data-rounding><dt>Rounding</dt><dd>{m(t.rounding)}</dd></div> : null}
          {invoice && issued && !credit && (invoice.payments.length || creditedOn) ? <div><dt>Total</dt><dd>{m(t!.total)}</dd></div> : null}
          {invoice && issued && !credit && invoice.payments.length ? <div><dt>Paid</dt><dd>−{m(paid(invoice))}</dd></div> : null}
          {invoice && issued && !credit && creditedOn ? <div><dt>Credited</dt><dd>−{m(creditedOn)}</dd></div> : null}
          <div className="ipg__grand"><dt>{credit ? 'Credit total' : issued ? 'Balance due' : 'Total'}</dt><dd>{m(credit ? t!.total : due)}</dd></div>
        </dl>
      </div>

      <footer className="ipg__foot">
        <p className="ipg__thanks">{details.thanks || 'Thank you for your business.'}</p>
        <p>{[name, details.taxId].filter(Boolean).join('  ·  ')}</p>
      </footer>
      {stamp ? <span className="ipg__stamp" data-stamp={stamp} aria-hidden="true">{stamp}</span> : null}
    </article>
  );
}
