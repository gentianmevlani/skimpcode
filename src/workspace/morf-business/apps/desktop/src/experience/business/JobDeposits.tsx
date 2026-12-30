import { useState } from 'react';
import type { JobItem, JobsTool } from '../../data/jobs-tool';
import type { DepositReceipt, RecordedFunds } from '../../data/job-deposits';
import type { JobsRequest, JobsRun } from './JobsWorkspace';
import { localCalendarDay } from './JobFollowups';
import { formatUsdCents as usd } from '../../data/money-format';

function cents(value: string): number {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value.trim())) throw new Error('Enter a positive USD amount with at most two decimal places.');
  const [whole, fraction = ''] = value.trim().split('.');
  const result = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(result) || result <= 0) throw new Error('Enter a positive, exact USD amount.');
  return result;
}

export function JobDeposits({ job, tool, busy, run, request }: { job: JobItem; tool: JobsTool; busy: boolean; run: JobsRun; request: JobsRequest }) {
  if (!job.quote && !job.deposits.receipts.length) return null;
  return <details className="jobs__deposits"><summary>Deposits · {usd(job.deposits.totalCents)} held</summary>
    <p>Required for a new booking: <strong>{usd(job.depositRequiredCents)}</strong> · Held after recorded refunds: <strong>{usd(job.deposits.totalCents)}</strong></p>
    <p className="extras__quiet">Record money already received or returned, with its original transaction and evidence references. These controls do not take payments, send refunds or verify a provider.</p>
    {!job.deposits.customerMatches ? <p role="alert">Some held funds belong to a different customer. Review the receipt and job identity before continuing.</p> : null}
    {job.booking ? <p className="extras__quiet">At the saved booking: {usd(job.booking.depositRequiredCents)} required · {usd(job.booking.depositReceivedCents)} held. Rescheduling checks the current requirement.</p> : null}
    {job.canRecordDeposit ? <FundsForm label={`Deposit for ${job.number}`} kind="received" busy={busy} run={run} save={(funds) => tool.recordDeposit(job.id, funds, request(`${job.id}:deposit`, [funds, job.fingerprint]), job.fingerprint)} /> : <p className="extras__quiet">New deposits require the current accepted quote and a remaining quote balance. Recording new payments after invoice preparation is not available here.</p>}
    {job.deposits.receipts.length ? <div className="jobs__receipts">{job.deposits.receipts.map((receipt) => <Receipt key={receipt.id} receipt={receipt} job={job} tool={tool} busy={busy} run={run} request={request} />)}</div> : <p>No received deposits recorded.</p>}
  </details>;
}

function FundsForm({ label, kind, busy, run, save }: { label: string; kind: 'received' | 'returned'; busy: boolean; run: JobsRun; save: (funds: RecordedFunds) => Promise<unknown> }) {
  const [amount, setAmount] = useState(''), [source, setSource] = useState(''), [reference, setReference] = useState(''), [evidence, setEvidence] = useState(''), [date, setDate] = useState(''), [confirmed, setConfirmed] = useState(false);
  const received = kind === 'received';
  return <form aria-label={label} onSubmit={(event) => {
    event.preventDefault();
    void (async () => {
      if (await run(async () => save({ amountCents: cents(amount), source, transactionReference: reference, evidenceReference: evidence, date, confirmed }), received ? 'Received deposit recorded once. No payment was initiated.' : 'Returned funds recorded. No refund was sent. Review any existing invoice draft.')) {
        setAmount(''); setReference(''); setEvidence(''); setConfirmed(false);
      }
    })();
  }}>
    <h3>{received ? 'Record received deposit' : 'Record returned funds'}</h3>
    <label>Amount in USD<input aria-label={`Amount for ${label}`} inputMode="decimal" value={amount} required disabled={busy} onChange={(event) => setAmount(event.target.value)} /></label>
    <label>Source<input aria-label={`Source for ${label}`} value={source} maxLength={120} placeholder="Bank or payment service" required disabled={busy} onChange={(event) => setSource(event.target.value)} /></label>
    <label>Transaction reference<input aria-label={`Transaction reference for ${label}`} value={reference} maxLength={200} required disabled={busy} onChange={(event) => setReference(event.target.value)} /></label>
    <label>{received ? 'Received on' : 'Returned on'}<input aria-label={`Date for ${label}`} type="date" value={date} max={localCalendarDay()} required disabled={busy} onChange={(event) => setDate(event.target.value)} /></label>
    <label>Evidence reference<input aria-label={`Evidence reference for ${label}`} value={evidence} maxLength={500} placeholder="Bank statement, receipt or payment record" required disabled={busy} onChange={(event) => setEvidence(event.target.value)} /></label>
    <label className="extras__check"><input aria-label={`Confirm funds ${kind} for ${label}`} type="checkbox" checked={confirmed} disabled={busy} onChange={(event) => setConfirmed(event.target.checked)} />I checked the evidence: these funds were actually {kind}.</label>
    <button type="submit" className="morf__btn" disabled={busy || !confirmed}>{received ? 'Record received deposit' : 'Record deposit refund'}</button>
  </form>;
}

function Receipt({ receipt, job, tool, busy, run, request }: { receipt: DepositReceipt; job: JobItem; tool: JobsTool; busy: boolean; run: JobsRun; request: JobsRequest }) {
  return <section className="jobs__receipt" aria-label={`Deposit receipt ${receipt.transactionReference}`}>
    <h3>{receipt.source} · {receipt.transactionReference}</h3>
    <p>{usd(receipt.amountCents)} received on {receipt.date} · {usd(receipt.refundedCents)} returned · {usd(receipt.netCents)} held</p>
    <p>Evidence: {receipt.evidenceReference}</p>
    {receipt.refunds.length ? <ul>{receipt.refunds.map((refund) => <li key={refund.id}>{usd(refund.amountCents)} returned on {refund.date} · {refund.source} · {refund.transactionReference}<br />Evidence: {refund.evidenceReference}</li>)}</ul> : null}
    {receipt.netCents > 0 ? <details><summary>Record refund for {receipt.transactionReference}</summary><FundsForm label={`Refund for ${job.number} ${receipt.source} ${receipt.transactionReference}`} kind="returned" busy={busy} run={run} save={(funds) => tool.recordDepositRefund(job.id, receipt.id, funds, request(`${receipt.id}:refund`, funds))} /></details> : null}
  </section>;
}
