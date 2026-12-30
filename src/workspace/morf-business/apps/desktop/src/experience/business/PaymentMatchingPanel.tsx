import { useEffect, useRef, useState } from 'react';
import { connectedBridge, syncConnected } from '../../connected/sync';
import {
  confirmStripeAllocation, planStripeAllocation, readOpenBillingInvoices, readSyncedStripeCharges, suggestStripeInvoice,
  type OpenBillingInvoice, type SyncedStripeCharge, type VerifiedStripeCharge,
} from '../../data/billing-review';
import { useRefreshStore, useStoreRevision } from '../../data/StoreProvider';
import type { InvoiceSettlements } from '../../data/invoice-settlements';
import { formatUsdCents as usd } from '../../data/money-format';
import type { LocalStore } from '../../data/store-plan';
import { localCalendarDay } from './JobFollowups';

type Review = { charge: VerifiedStripeCharge; invoices: OpenBillingInvoice[]; stateHash: string; requestId: string };

export function PaymentMatchingPanel({ store, settlements, expanded }: { store: LocalStore; settlements: InvoiceSettlements; expanded?: boolean }) {
  const refresh = useRefreshStore(), revision = useStoreRevision();
  const [charges, setCharges] = useState<SyncedStripeCharge[] | null>(null);
  const [limit, setLimit] = useState(25);
  const [review, setReview] = useState<Review | null>(null);
  const [selected, setSelected] = useState('');
  const [receivedOn, setReceivedOn] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const details = useRef<HTMLDetailsElement>(null);
  const lock = useRef(false);
  useEffect(() => {
    if (expanded && details.current) { details.current.open = true; details.current.scrollIntoView?.({ block: 'nearest' }); }
  }, [expanded]);
  useEffect(() => {
    let active = true;
    void readSyncedStripeCharges(store, limit + 1).then(
      (rows) => { if (active) setCharges(rows); },
      () => { if (active) setError('Stripe payment records could not be read. Sync Stripe to try again.'); },
    );
    return () => { active = false; };
  }, [store, revision, limit]);

  async function run(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError(''); setNotice('');
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Payment review could not be completed.'); }
    finally { lock.current = false; setBusy(false); }
  }

  async function openCharge(id: string) {
    setReview(null);
    const verify = connectedBridge()?.stripeCharge;
    if (!verify) throw new Error('Open the SkimpCode Mac app with Stripe connected to review this charge.');
    const charge = await verify(id);
    if (!charge.ok) throw new Error(charge.message);
    const state = await settlements.read();
    const invoices = (await readOpenBillingInvoices(store, state)).filter((invoice) => invoice.projects.length);
    setSelected(suggestStripeInvoice(charge, invoices));
    setReceivedOn('');
    setReview({ charge, invoices, stateHash: state.stateHash, requestId: crypto.randomUUID() });
  }

  const invoice = review?.invoices.find((item) => item.id === selected);
  const plan = review && invoice ? planStripeAllocation(review.charge, invoice) : null;
  return <details className="extras__panel" ref={details} aria-label="Match Stripe payments">
    <summary>Match Stripe payments{charges?.length ? ` · ${Math.min(charges.length, limit)}${charges.length > limit ? '+' : ''} to review` : ''}</summary>
    <p>Review synced Stripe charges and apply them to an open invoice.</p>
    <button type="button" className="morf__btn" disabled={busy} onClick={() => void run(async () => {
      const result = await syncConnected('stripe', store);
      if (!result.ok) throw new Error(result.say);
      setNotice(result.say); refresh();
    })}>Sync Stripe</button>
    {notice ? <p role="status">{notice}</p> : null}
    {error ? <p role="alert">{error}</p> : null}
    {busy ? <p role="status">Checking payment records…</p> : null}
    {review ? <form className="extras__preview" onSubmit={(event) => {
      event.preventDefault();
      const verify = connectedBridge()?.stripeCharge;
      if (!verify || !invoice || !plan?.allocations.length || !receivedOn) return;
      void run(async () => {
        await confirmStripeAllocation(settlements, verify, { ...review, invoice, receivedOn });
        setCharges((rows) => rows?.filter((row) => row.id !== review.charge.id) ?? null);
        setReview(null); setNotice(`Payment recorded for invoice ${invoice.number}.`); refresh();
      });
    }}>
      <h3>{usd(review.charge.amountCents)} captured in Stripe</h3>
      <p>{review.charge.id} · Charge created {review.charge.date}{review.charge.email ? ` · ${review.charge.email}` : ''}</p>
      {review.invoices.length ? <>
        <label>Apply to invoice<select required value={selected} disabled={busy} onChange={(event) => {
          setSelected(event.target.value);
          setReview({ ...review, requestId: crypto.randomUUID() });
        }}>
          <option value="">Choose an invoice</option>
          {review.invoices.map((item) => <option key={item.id} value={item.id}>{item.number} · {item.customer} · {usd(item.outstandingCents)} outstanding</option>)}
        </select></label>
        {invoice && plan ? <>
          <p>Apply payment to {invoice.customer}.</p>
          <ul>{plan.allocations.map((entry) => <li key={entry.projectId}>{invoice.projects.find((project) => project.id === entry.projectId)?.name} · {usd(entry.amountCents)}</li>)}</ul>
          {plan.unappliedCents > 0 ? <p>{usd(plan.unappliedCents)} will remain as unapplied credit for {invoice.customer}.</p> : null}
          {review.charge.amountCents < invoice.outstandingCents ? <p>{usd(invoice.outstandingCents - review.charge.amountCents)} will remain due on this invoice.</p> : null}
          <label>Date funds were received<input type="date" required max={localCalendarDay()} value={receivedOn} disabled={busy} onChange={(event) => {
            setReceivedOn(event.target.value);
            setReview({ ...review, requestId: crypto.randomUUID() });
          }} /></label>
          <button type="submit" className="morf__btn morf__btn--primary" disabled={busy || !receivedOn || !plan.allocations.length}>Confirm and apply payment</button>
        </> : null}
      </> : <p>There are no open invoices eligible to receive this payment.</p>}
      <button type="button" className="morf__btn" disabled={busy} onClick={() => { setReview(null); setError(''); }}>Close payment review</button>
    </form> : charges?.length ? <>
      <ul>{charges.slice(0, limit).map((charge) => <li key={charge.id}>
        {charge.date} · {usd(charge.amountCents)} synced · {charge.id}{' '}
        <button type="button" className="morf__btn" disabled={busy} onClick={() => void run(() => openCharge(charge.id))}>Review</button>
      </li>)}</ul>
      {charges.length > limit ? <button type="button" className="morf__btn" disabled={busy} onClick={() => setLimit((count) => count + 25)}>Show more payments</button> : null}
    </> : charges ? <p>There are no unmatched Stripe charges in the synced records.</p> : null}
  </details>;
}
