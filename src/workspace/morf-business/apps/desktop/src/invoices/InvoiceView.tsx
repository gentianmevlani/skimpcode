/**
 * An invoice, drawn the one way everything Morf turns into is drawn (owner, 2026-11-11: "stick to the clean liquid glass
 * apple look for everything"): a frosted sheet, plain type, figures that line up. It reads the invoice from this
 * business's ledger and again whenever Morf changes it, so the sheet in Morf's hands and the card on the desktop are always
 * the same.
 *
 * The card's own controls run the same actions Morf's words do (widget-runtime/invoices): typing a line, Save, Issue,
 * Send, recording a payment, and the links to the job and the customer it was prepared for. A draft can be edited; an
 * issued invoice shows what is owed and takes payments.
 */
import { useEffect, useState, useSyncExternalStore, type ReactElement } from 'react';

import { CanvasCard, type CanvasCardProps } from '../desktop-canvas/CanvasCard';
import { Field, per, qty, toNumber, type InvoiceEdits } from './invoice-fields';
export { Field, per, qty, toNumber, type InvoiceEdits } from './invoice-fields';
import { NumberRoll } from '../components/ui/number-roll';
import { balance, displayDate, INVOICES_CHANGED, invoiceIdOf, ledgerKey, legacyInvoiceWritesAllowed, lineAmount, loadInvoices, money, paid, reportedInvoiceSource, requestNativeInvoiceReview, stateOf, totals, type Invoice } from './model';
import { setSampleBusiness } from '../answers/sample/mode';
import { business, scope } from '../plumbline/source';
import '../widget-runtime/invoices';
import { follow } from '../widget-runtime/plumbline';
import { invoke } from '../widget-runtime/runtime';
import '../widget-runtime/plumbline.css';
import './invoice.css';

export function useInvoice(storage: Storage | null, id: string | null): Invoice | null {
  const read = () => (id ? loadInvoices(storage, scope()).find((i) => i.id === id) ?? null : null);
  const [invoice, setInvoice] = useState(read);
  useEffect(() => {
    const reread = () => setInvoice(read());
    reread();
    const onStorage = (e: StorageEvent) => { if (e.key === ledgerKey(scope()) || e.key === null) reread(); };
    window.addEventListener(INVOICES_CHANGED, reread);
    window.addEventListener('storage', onStorage);
    const offBusiness = business.subscribe(reread);
    return () => { window.removeEventListener(INVOICES_CHANGED, reread); window.removeEventListener('storage', onStorage); offBusiness(); };
    // `read` closes over these two.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storage, id]);
  return invoice;
}

export function InvoiceSheet({ invoice, compact, edit, legacy = false, reported = legacy }: { invoice: Invoice; compact?: boolean; edit?: InvoiceEdits; legacy?: boolean; reported?: boolean }): ReactElement {
  const t = totals(invoice);
  const m = (c: number) => money(c, invoice.currency);
  // Only a draft is edited; an issued invoice is what the customer was asked for.
  const hands = !legacy && invoice.status === 'draft' ? edit : undefined;
  const state = stateOf(invoice);
  if ([t.subtotal, t.discount, t.tax, t.total, paid(invoice), balance(invoice), ...invoice.lines.map(lineAmount)].some(value => !Number.isSafeInteger(value))) {
    return <article className="inv" aria-label={`Invoice ${invoice.number} needs amount review`}><h2>{invoice.number} · {invoice.billTo}</h2><p role="note">Original amounts need review before this invoice can be displayed at cent precision. Saved source data remains unchanged.</p></article>;
  }
  return (
    <article className="inv" data-compact={compact || undefined} aria-label={`Invoice ${invoice.number} for ${invoice.billTo}`}>
      <header className="inv__head">
        <div>
          <h2 className="inv__title">{reported ? 'Business invoice source record' : 'Invoice'}</h2>
          <p className="inv__number">{invoice.number}</p>
        </div>
        {invoice.from ? <p className="inv__from">{invoice.from}</p> : null}
      </header>
      <div className="inv__status">
        <span className="inv__badge" data-state={state}>{reported ? `Reported ${state}` : state}</span>
        {/* Saved only once the record was written; Sent only on a provider's confirmation (sentAt). */}
        {invoice.status === 'draft' ? <span className="inv__said">{invoice.savedAt ? 'Saved as a draft · not issued' : 'Draft · not issued'}</span> : null}
        {invoice.status === 'issued' ? <span className="inv__said">{invoice.sentAt ? `Sent${invoice.sentTo ? ` to ${invoice.sentTo}` : ''}` : 'Not sent'} · {reported ? `${m(balance(invoice))} reported balance` : state === 'paid' ? 'paid in full' : `${m(balance(invoice))} owed`}</span> : null}
      </div>
      {reported ? <p className="inv__said" role="note">{legacy ? 'Original invoice and payment history, read-only.' : 'This business uses its own invoice ledger.'} Reported statuses and payments here are separate from native invoice balances and recorded funds.</p> : null}
      <dl className="inv__meta">
        <div><dt>Bill to</dt><dd className="inv__to">{hands ? <Field className="inv__input" label="Bill to" value={invoice.billTo} keep={(v) => hands.billTo(v)} /> : invoice.billTo}</dd></div>
        <div><dt>Issued</dt><dd>{invoice.status === 'draft' ? 'Not yet' : displayDate(invoice.issued)}</dd></div>
        <div><dt>Due</dt><dd>{invoice.due === invoice.issued ? 'On receipt' : displayDate(invoice.due)}</dd></div>
      </dl>
      {invoice.job || invoice.customer ? (
        <p className="inv__said">
          {invoice.job ? <>Job <button type="button" className="pl__link" onClick={() => void follow({ to: 'job', id: invoice.job!.id })}>{invoice.job.number} {invoice.job.name}</button>{invoice.job.address ? ` · ${invoice.job.address}` : ''}</> : null}
          {invoice.job && invoice.customer ? ' · ' : null}
          {invoice.customer ? <>Customer <button type="button" className="pl__link" onClick={() => void follow({ to: 'customer', id: invoice.customer!.id })}>{invoice.customer.name}</button></> : null}
        </p>
      ) : null}
      {invoice.lines.length ? (
        <table className="inv__lines">
          <thead>
            <tr><th scope="col">Description</th><th scope="col">Qty</th><th scope="col">Rate</th><th scope="col">Amount</th></tr>
          </thead>
          <tbody>
            {invoice.lines.map((l) => (
              hands ? (
                <tr key={l.id} className="inv__line">
                  <td><Field className="inv__input" label={`Description of ${l.description || 'line'}`} value={l.description} keep={(v) => hands.line(l.id, { description: v })} /></td>
                  <td><Field className="inv__input inv__input--num" numeric label={`Quantity of ${l.description}`} value={qty(l.quantity)} keep={(v) => hands.line(l.id, { quantity: toNumber(v) })} /></td>
                  <td><Field className="inv__input inv__input--num" numeric label={`Rate for ${l.description}`} value={(l.rate / 100).toFixed(2)} keep={(v) => hands.line(l.id, { rate: Math.round(toNumber(v) * 100) })} /></td>
                  <td>{m(lineAmount(l))} <button type="button" className="inv__remove" aria-label={`Remove ${l.description}`} onClick={() => void hands.removeLine(l.id)}>×</button></td>
                </tr>
              ) : (
              <tr key={l.id} className="inv__line">
                <td>{l.description}</td>
                <td>{qty(l.quantity)}{l.unit && l.unit !== 'item' ? ` ${l.unit}${l.quantity === 1 || l.unit === 'sq ft' ? '' : 's'}` : ''}</td>
                <td>{m(l.rate)}{per(l.unit)}</td>
                <td>{m(lineAmount(l))}</td>
              </tr>
              )
            ))}
          </tbody>
        </table>
      ) : (
        <p className="inv__empty">No lines yet. Tell SkimpCode what you charged, and for what.</p>
      )}
      {hands ? <button type="button" className="inv__add" onClick={() => void hands.addLine()}>Add a line</button> : null}
      <dl className="inv__totals">
        <div><dt>Subtotal</dt><dd>{m(t.subtotal)}</dd></div>
        {t.discount ? <div><dt>Discount</dt><dd>−{m(t.discount)}</dd></div> : null}
        {invoice.taxRate ? <div><dt>Tax ({invoice.taxRate}%)</dt><dd>{m(t.tax)}</dd></div> : null}
        {/* A draft's total is not owed; an issued invoice's payments and what is left keep their own names. */}
        {/* The total rolls to its new figure as lines, discount and tax change (the number roll, owner's component). */}
        <div className="inv__total"><dt>{invoice.status === 'draft' ? 'Draft total' : 'Total'}</dt><dd><NumberRoll value={t.total} format={m} /></dd></div>
        {invoice.status === 'issued' && invoice.payments.length ? <div><dt>{reported ? 'Reported payments' : 'Paid'}</dt><dd>−{m(paid(invoice))}</dd></div> : null}
        {invoice.status === 'issued' && invoice.payments.length ? <div className="inv__balance"><dt>{reported ? 'Reported balance' : 'Balance due'}</dt><dd>{m(balance(invoice))}</dd></div> : null}
      </dl>
      {invoice.note ? <p className="inv__note">{invoice.note}</p> : null}
    </article>
  );
}

/** The sheet in Morf's hands while he builds it, read live. */
export function LiveInvoice({ storage, id }: { storage: Storage | null; id: string }): ReactElement | null {
  const invoice = useInvoice(storage, id);
  return invoice ? <InvoiceSheet invoice={invoice} legacy={!legacyInvoiceWritesAllowed(scope())} reported={reportedInvoiceSource(scope())} /> : null;
}

export interface InvoiceCardProps extends Pick<CanvasCardProps, 'placement' | 'hover' | 'fresh' | 'editing' | 'onMove' | 'onRemove'> {
  /** `invoice:<id>`. */
  readonly id: string;
  readonly storage: Storage | null;
}

/** A finished (or unfinished) invoice, on the desktop. */
export function InvoiceCard({ id, storage, ...card }: InvoiceCardProps): ReactElement {
  const invoiceId = invoiceIdOf(id);
  const invoice = useInvoice(storage, invoiceId);
  const demo = useSyncExternalStore(business.subscribe, () => business.get().demo, () => false);
  const legacy = !legacyInvoiceWritesAllowed(scope());
  const reported = reportedInvoiceSource(scope());
  /** Morf's line about the last step, and how to try it again when it failed for a reason another try can fix. */
  const [said, setSaid] = useState<{ text: string; retry: (() => void) | null } | null>(null);
  /** A send waiting on Mail: the button is off until it answers, so a second click cannot mail the customer twice. */
  const [sendingNow, setSendingNow] = useState(false);
  const run = (action: string, input: Record<string, unknown> = {}): Promise<boolean> => {
    if (!invoiceId) return Promise.resolve(false);
    if (action === 'send') setSendingNow(true);
    return invoke('invoice', action, { id: invoiceId, ...input }, { origin: 'hand', widgetId: id }).finally(() => { if (action === 'send') setSendingNow(false); }).then((r) => {
      const fixable = !r.ok && !r.needs && r.status !== 'unsupported';
      // A typing change that was kept says nothing; a step (Save, Issue…) or a failure says what happened.
      if (!r.ok || !['setBillTo', 'setLine'].includes(action)) setSaid({ text: r.say, retry: fixable ? () => void run(action, input) : null });
      else setSaid(null);
      return r.ok;
    });
  };
  const edit: InvoiceEdits | undefined = invoiceId ? {
    // The same actions, with the same checks, that Morf's words run (widget-runtime/invoices).
    billTo: (name) => run('setBillTo', { name }),
    line: (lineId, patch) => run('setLine', { lineId, patch }),
    removeLine: (lineId) => run('removeLine', { lineId }),
    addLine: () => run('addLine'),
  } : undefined;
  return (
    <CanvasCard id={id} title={invoice ? `${legacy ? 'Legacy invoice' : 'Invoice'} ${invoice.number}` : 'Invoice'} {...card}>
      {invoice ? (
        <div className="inv-card">
          <InvoiceSheet invoice={invoice} compact edit={edit} legacy={legacy} reported={reported} />
          <div className="inv__steps inv__foot">
            {legacy ? <button type="button" className="inv__step" onClick={requestNativeInvoiceReview}>Open Invoices</button> : <>
              {invoice.status === 'draft' ? <button type="button" className="inv__step" onClick={() => void run('save')}>Save draft</button> : null}
              {invoice.status === 'draft' ? <button type="button" className="inv__step" onClick={() => void run('issue')}>Issue</button> : null}
              {invoice.status === 'issued' ? <button type="button" className="inv__step" disabled={sendingNow} onClick={() => void run('send')}>{sendingNow ? 'Sending…' : 'Send'}</button> : null}
              {invoice.status === 'issued' && balance(invoice) > 0 ? <button type="button" className="inv__step" onClick={() => void run('recordPayment', { amount: null })}>{reported ? 'Record reported payment' : 'Record full payment'} ({money(balance(invoice), invoice.currency)})</button> : null}
            </>}
          </div>
          {said ? (
            <p className="inv__said inv__foot" role="status">
              {said.text}
              {said.retry ? <> <button type="button" className="pl__link" onClick={said.retry}>Try again</button></> : null}
            </p>
          ) : null}
        </div>
      ) : demo ? (
        // Opening Plumbline closed the owner's own records: the invoice is still theirs, just not in Plumbline's.
        <div className="inv__empty">
          <p>This invoice is in another business. Plumbline is open now.</p>
          <button type="button" className="inv__step" onClick={() => setSampleBusiness(null)}>Leave Plumbline</button>
        </div>
      ) : <p className="inv__empty">This invoice isn't in the open business's records.</p>}
    </CanvasCard>
  );
}
