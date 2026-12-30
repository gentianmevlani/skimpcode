import { useEffect, useMemo, useState } from 'react';
import { useLocalStore, useStoreRevision } from '../../data/StoreProvider';
import type { FinancialWorkspaceIntent } from '../../data/financial-workspace-intent';
import type { WriteAuthorizer } from '../../data/local-writer';
import type { InvoiceSettlements, LegacyPaymentClaim } from '../../data/invoice-settlements';
import { createNativeInvoiceReports, nativeInvoiceMonthRange, type NativeInvoiceMoneyRange, type NativeInvoiceMoneyReport } from '../../data/native-invoice-reports';
import { formatUsdCents as usd } from '../../data/money-format';
import { localCalendarDay } from './JobFollowups';
import { BillingWatchPanel } from './BillingWatchPanel';
import { PaymentMatchingPanel } from './PaymentMatchingPanel';
import './extras-tool.css';
import './native-money.css';

const monthLabel = (month: string) => new Date(`${month}-15T12:00:00.000Z`).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
function claimStatus(claim: LegacyPaymentClaim): string {
  if (!claim.review?.current || claim.review.decision === 'unverified') return 'Unverified reported payment';
  if (claim.review.decision === 'linked_funds') return 'Reviewed link to existing recorded funds';
  return claim.review.decision === 'duplicate_claim' ? 'Reviewed duplicate claim' : 'Reviewed entry recorded in error';
}

/** Actual owner-recorded cash dates and current balances, from the coupled settlements kernel. */
export function NativeMoneyWorkspace({ settlements, initialRange, billingRule, moneyPanel, authorize }: {
  settlements: InvoiceSettlements; initialRange?: NativeInvoiceMoneyRange; authorize?: WriteAuthorizer;
} & Pick<FinancialWorkspaceIntent, 'billingRule' | 'moneyPanel'>) {
  const store = useLocalStore();
  const service = useMemo(() => createNativeInvoiceReports(settlements), [settlements]), revision = useStoreRevision();
  const [initial] = useState(() => {
    const range = { ...(initialRange ?? nativeInvoiceMonthRange(localCalendarDay().slice(0, 7))) }, month = range.from.slice(0, 7);
    let mode: 'month' | 'range' = 'range';
    try { const wholeMonth = nativeInvoiceMonthRange(month); if (wholeMonth.from === range.from && wholeMonth.through === range.through) mode = 'month'; } catch { /* The report read presents invalid supplied dates as an error. */ }
    return { range, month, mode };
  });
  const [month, setMonth] = useState(initial.month), [mode, setMode] = useState<'month' | 'range'>(initial.mode);
  const [range, setRange] = useState(initial.range);
  const [from, setFrom] = useState(range.from), [through, setThrough] = useState(range.through), [reload, setReload] = useState(0);
  const [report, setReport] = useState<NativeInvoiceMoneyReport | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), [limit, setLimit] = useState(100);
  useEffect(() => {
    let active = true; setBusy(true); setError(''); setReport(null); setLimit(100);
    void service.read(range).then((next) => { if (active) setReport(next); }, (cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : 'Recorded money could not be read.'); }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [service, range, revision, reload]);
  return <section className="extras native-money" aria-label="Money">
    <header className="extras__header"><div><h1>Money</h1><p>Actual received and returned funds, with current invoice and customer balances.</p></div><button className="morf__btn" type="button" disabled={busy} onClick={() => setReload((value) => value + 1)}>Refresh money</button></header>
    {store ? <>
      <BillingWatchPanel store={store} settlements={settlements} authorize={authorize} proposal={billingRule} expanded={moneyPanel === 'rules'} />
      <PaymentMatchingPanel store={store} settlements={settlements} expanded={moneyPanel === 'matching'} />
    </> : null}
    <p className="extras__quiet">Owner-recorded evidence · USD · Cash dates follow the effective receipt or return, including reviewed entry corrections. These figures do not establish provider confirmation or accounting revenue.</p>
    <form className="extras__panel native-money__range" aria-label="Money report date range" onSubmit={(event) => {
      event.preventDefault();
      try { const next = mode === 'month' ? nativeInvoiceMonthRange(month) : { from, through }; setError(''); setRange(next); }
      catch (cause) { setError(cause instanceof Error ? cause.message : 'Choose valid report dates.'); }
    }}>
      <label>Report period<select aria-label="Money report period" value={mode} disabled={busy} onChange={(event) => setMode(event.target.value === 'range' ? 'range' : 'month')}><option value="month">One month</option><option value="range">Date range</option></select></label>
      {mode === 'month' ? <label>Month<input aria-label="Money report month" type="month" value={month} required disabled={busy} onChange={(event) => setMonth(event.target.value)} /></label> : <><label>From<input aria-label="Money report from" type="date" value={from} required disabled={busy} onChange={(event) => setFrom(event.target.value)} /></label><label>Through<input aria-label="Money report through" type="date" value={through} required disabled={busy} onChange={(event) => setThrough(event.target.value)} /></label></>}
      <button className="morf__btn" type="submit" disabled={busy}>Show recorded money</button>
    </form>
    {error ? <p role="alert">{error}</p> : null}{busy ? <p role="status">Reading actual funds and current balances…</p> : null}
    {report ? <>
      <section className="extras__panel" aria-label="Cash in selected period"><h2>Cash from {report.range.from} through {report.range.through}</h2><dl className="native-money__totals"><div><dt>Received</dt><dd>{usd(report.cash.receivedCents)}</dd></div><div><dt>Returned</dt><dd>{usd(report.cash.returnedCents)}</dd></div><div><dt>Net cash</dt><dd>{usd(report.cash.netCents)}</dd></div></dl>
        <p className="extras__quiet">Includes original project deposits and ordinary customer receipts once each. Applying funds to an invoice adds no receipt; credits and older reported payments add no cash.</p>
        <div className="native-money__table" role="region" aria-label="Monthly actual funds" tabIndex={0}><table><caption>Actual receipt and return dates by month</caption><thead><tr><th scope="col">Month</th><th scope="col">Received</th><th scope="col">Returned</th><th scope="col">Net cash</th></tr></thead><tbody>{report.months.map((point) => <tr key={point.month}><th scope="row">{monthLabel(point.month)}</th><td>{usd(point.receivedCents)}</td><td>{usd(point.returnedCents)}</td><td>{usd(point.netCents)}</td></tr>)}</tbody></table></div>
      </section>
      <section className="extras__panel" aria-label="Current all-time balances"><h2>Current balances · all periods</h2><dl className="native-money__totals"><div><dt>Issued invoices outstanding</dt><dd>{usd(report.current.outstandingCents)}</dd></div><div><dt>Unapplied customer credit</dt><dd>{usd(report.current.unappliedCustomerCreditCents)}</dd></div><div><dt>Unapplied restricted project deposits</dt><dd>{usd(report.current.restrictedProjectFundsCents)}</dd></div></dl><p>These current balances use all retained periods. Review individual invoices, applications and customer evidence in Invoices. Project deposits remain restricted to their original project.</p></section>
      <details className="extras__panel"><summary>Entries in this cash period · {report.entries.length}</summary><p>Showing {Math.min(limit, report.entries.length)} of {report.entries.length} original funds entries.</p>
        <div className="native-money__table" role="region" aria-label="Actual funds entries" tabIndex={0}><table><caption>Effective recorded entries in the selected range</caption><thead><tr><th scope="col">Actual date</th><th scope="col">Entry</th><th scope="col">Recorded source and transaction</th><th scope="col">Amount</th><th scope="col">Evidence</th></tr></thead><tbody>{report.entries.slice(0, limit).map((entry) => <tr key={`${entry.kind}:${entry.id}`}><td>{entry.date}</td><td>{entry.kind === 'customer_receipt' ? 'Customer receipt' : entry.kind === 'job_deposit' ? 'Project deposit' : 'Actual returned funds'}{entry.corrections.length ? ' · corrected' : ''}</td><td>{entry.source}<br />{entry.transactionReference}</td><td>{usd(entry.amountCents)}</td><td>{entry.evidenceReference}</td></tr>)}</tbody></table></div>
        {limit < report.entries.length ? <button className="morf__btn" type="button" onClick={() => setLimit((value) => value + 100)}>Show more recorded entries</button> : null}
      </details>
      <details className="extras__panel"><summary>Retained entry corrections · all periods</summary><p>Totals use the current effective amount and actual date. Original facts and each correction remain below.</p>{report.correctedEntries.map((entry) => <section className="native-money__history" key={`${entry.kind}:${entry.id}`}><h3>{entry.source} · {entry.transactionReference}</h3><p>Current: {usd(entry.amountCents)} on {entry.date}<br />Originally recorded: {usd(entry.original.amountCents)} on {entry.original.date} · {entry.original.source} · {entry.original.transactionReference}<br />Original evidence: {entry.original.evidenceReference}</p><ol>{entry.corrections.map((correction) => <li key={correction.id}>{correction.mode === 'void' ? 'Voided as an entry error' : 'Corrected entry'} · {usd(correction.value.amountCents)} on {correction.value.date}<br />{correction.reasonEvidence}<br />Evidence: {correction.value.evidenceReference}</li>)}</ol></section>)}</details>
      <details className="extras__panel" aria-label="Legacy reported payments"><summary>Older reported payments · separate from cash</summary><p>These reported paid statuses stay outside cash totals. An owner review may link existing funds or record a duplicate or error; the review creates no cash. Review original customer and evidence in Invoices.</p>{report.legacyClaims.map((claim, index) => <section className="native-money__history" key={claim.id}><h3>{claim.number || `Older claim ${index + 1}`}</h3><p>{claim.currency === 'USD' && claim.amountCents !== null ? usd(claim.amountCents) : 'Reported amount needs review'} · Reported period {claim.periodEndDate}<br />{claimStatus(claim)}{claim.review ? <><br />Evidence: {claim.review.evidenceReference}</> : null}</p></section>)}{!report.legacyClaims.length ? <p>No older paid-status claims recorded.</p> : null}</details>
    </> : null}
  </section>;
}
