import type { EffectiveFinancialFact } from './funds-references';
import type { InvoiceSettlements, InvoiceSettlementState, LegacyPaymentClaim } from './invoice-settlements';

export interface NativeInvoiceMoneyRange { from: string; through: string }
export interface NativeInvoiceCashTotals { receivedCents: number; returnedCents: number; netCents: number }
export interface NativeInvoiceMoneyReport {
  currency: 'USD';
  provenance: 'owner_recorded';
  range: NativeInvoiceMoneyRange;
  cash: NativeInvoiceCashTotals;
  months: (NativeInvoiceCashTotals & { month: string })[];
  current: { outstandingCents: number; unappliedCustomerCreditCents: number; restrictedProjectFundsCents: number; issuedInvoiceCount: number };
  entries: EffectiveFinancialFact[];
  correctedEntries: EffectiveFinancialFact[];
  legacyClaims: LegacyPaymentClaim[];
  stateHash: string;
}
const MAX = BigInt(Number.MAX_SAFE_INTEGER);
export const MAX_MONEY_REPORT_MONTHS = 1200;
function exact(value: bigint): number {
  if (value < -MAX || value > MAX) throw new Error('The money report exceeds supported exact integer precision.');
  return Number(value);
}
function nonnegative(value: number): bigint {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('The money report contains an invalid exact funds amount.');
  return BigInt(value);
}
function date(value: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Choose a valid report date range.');
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw new Error('Choose a valid report date range.');
  return value;
}
const monthIndex = (value: string) => Number(value.slice(0, 4)) * 12 + Number(value.slice(5, 7)) - 1;
const monthKey = (value: number) => `${String(Math.floor(value / 12)).padStart(4, '0')}-${String(value % 12 + 1).padStart(2, '0')}`;
export function nativeInvoiceMonthRange(month: string): NativeInvoiceMoneyRange {
  if (typeof month !== 'string' || !/^\d{4}-\d{2}$/.test(month)) throw new Error('Choose a valid report month.');
  const from = date(`${month}-01`), next = new Date(`${from}T12:00:00.000Z`);
  next.setUTCMonth(next.getUTCMonth() + 1); next.setUTCDate(0);
  return { from, through: next.toISOString().slice(0, 10) };
}
const received = (fact: EffectiveFinancialFact) => fact.kind === 'customer_receipt' || fact.kind === 'job_deposit';
const cashTotals = (receivedCents: bigint, returnedCents: bigint): NativeInvoiceCashTotals => ({ receivedCents: exact(receivedCents), returnedCents: exact(returnedCents), netCents: exact(receivedCents - returnedCents) });

/** Effective actual-date cash. Allocations, issued charges and legacy paid claims never create another receipt. */
export function buildNativeInvoiceMoneyReport(state: InvoiceSettlementState, input: NativeInvoiceMoneyRange): NativeInvoiceMoneyReport {
  const range = { from: date(input.from), through: date(input.through) };
  if (range.from > range.through) throw new Error('The report start date must not follow its end date.');
  const firstMonth = monthIndex(range.from), lastMonth = monthIndex(range.through);
  if (lastMonth - firstMonth + 1 > MAX_MONEY_REPORT_MONTHS) throw new Error('Choose a report range spanning at most 100 years.');
  const identities = new Set<string>();
  for (const fact of state.facts) {
    const key = `${fact.kind}:${fact.id}`;
    if (identities.has(key) || !['customer_receipt', 'customer_refund', 'job_deposit', 'job_deposit_refund'].includes(fact.kind) || fact.currency !== 'USD') throw new Error('The money report contains a repeated or unsupported original funds identity.');
    identities.add(key); nonnegative(fact.amountCents); date(fact.date);
  }
  const entries = state.facts.filter((fact) => fact.date >= range.from && fact.date <= range.through).sort((a, b) => a.date.localeCompare(b.date) || a.recordedAt.localeCompare(b.recordedAt) || `${a.kind}:${a.id}`.localeCompare(`${b.kind}:${b.id}`));
  const buckets = new Map<string, { received: bigint; returned: bigint }>();
  let receivedCents = 0n, returnedCents = 0n;
  for (const fact of entries) {
    const amount = nonnegative(fact.amountCents), key = fact.date.slice(0, 7), bucket = buckets.get(key) ?? { received: 0n, returned: 0n };
    if (received(fact)) { bucket.received += amount; receivedCents += amount; }
    else { bucket.returned += amount; returnedCents += amount; }
    buckets.set(key, bucket);
  }
  const months: NativeInvoiceMoneyReport['months'] = [];
  for (let value = firstMonth; value <= lastMonth; value++) {
    const month = monthKey(value), bucket = buckets.get(month) ?? { received: 0n, returned: 0n };
    months.push({ month, ...cashTotals(bucket.received, bucket.returned) });
  }
  let outstanding = 0n, credit = 0n, restricted = 0n;
  for (const invoice of state.invoices) outstanding += nonnegative(invoice.outstandingCents);
  for (const source of state.funds) {
    if (source.ref.kind === 'receipt') credit += nonnegative(source.unappliedCents);
    else if (source.ref.kind === 'job_deposit') restricted += nonnegative(source.unappliedCents);
    else throw new Error('The money report has an unsupported original funds source.');
  }
  return {
    currency: 'USD', provenance: 'owner_recorded', range, cash: cashTotals(receivedCents, returnedCents), months,
    current: { outstandingCents: exact(outstanding), unappliedCustomerCreditCents: exact(credit), restrictedProjectFundsCents: exact(restricted), issuedInvoiceCount: state.invoices.length },
    entries, correctedEntries: state.facts.filter((fact) => fact.corrections.length > 0), legacyClaims: state.legacyClaims, stateHash: state.stateHash,
  };
}

/** One read of the real settlements kernel provides a consistent report snapshot. */
export function createNativeInvoiceReports(settlements: InvoiceSettlements) {
  return { read: async (range: NativeInvoiceMoneyRange): Promise<NativeInvoiceMoneyReport> => buildNativeInvoiceMoneyReport(await settlements.read(), range) };
}
