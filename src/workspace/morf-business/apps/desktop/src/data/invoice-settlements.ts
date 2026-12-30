import type { LocalStore } from './store-plan';
import type { WriteAuthorizer } from './local-writer';
import type { InvoiceDepositFundsTarget, InvoiceFundsAdjustmentPlan, InvoiceFundsChange, InvoiceFundsPort, IssuedFundsTarget, Sql } from './native-invoice-contract';
import { extrasHash } from './extras-rules';
import { centsToMajor, majorToCents } from './money';
import { lockFinancialBusinessContextInTransaction } from './financial-locks';
import { lockJobProjectionRowsInTransaction } from './invoice-write-guards';
import {
  adoptLegacyFinancialReferencesInTransaction, financialText, findFinancialReferenceInTransaction,
  normalizeFinancialReference, readEffectiveFinancialFactsInTransaction, reserveFinancialReferenceInTransaction,
  validateFinancialReferencesInTransaction, type EffectiveFinancialFact, type FinancialFactValue, type FinancialTransactionKind,
} from './funds-references';

type Row = Record<string, unknown> & { id: string };
type FactTable = 'customer_funds_receipts' | 'customer_funds_refunds' | 'job_deposit_refunds' | 'customer_funds_corrections' | 'invoice_funds_allocations' | 'invoice_funds_allocation_reversals' | 'legacy_payment_reconciliations';
type PlannedFact = { table: FactTable; row: Row };
interface BoundOperation { prior: SettlementResult | null; id: string; recordedAt: string; key: string; operation: string; payloadJson: string; payloadHash: string }
export type FundsRef = { kind: 'receipt' | 'job_deposit'; id: string };
export interface RecordedInvoiceFunds { amountCents: number; source: string; transactionReference: string; evidenceReference: string; date: string; confirmed: boolean }
export interface InvoiceSettlementSources {
  targetsInTransaction(tx: Sql, tenant: string): Promise<IssuedFundsTarget[]>;
  depositPortionsInTransaction(tx: Sql, tenant: string): Promise<InvoiceDepositFundsTarget[]>;
}
export interface FundsAllocation {
  id: string; invoiceVersionId: string; projectId: string; receiptId: string | null; depositId: string | null; depositPortionId: string | null;
  amountCents: number; activeCents: number; evidenceReference: string; recordedAt: string; operationId: string;
}
export interface FundsReversal { id: string; allocationId: string; amountCents: number; reason: 'returned_funds' | 'invoice_credit' | 'replacement' | 'reallocation'; evidenceReference: string; recordedAt: string; operationId: string; receiptRefundId: string | null; depositRefundId: string | null; invoiceChangeReference: string | null }
export interface FundsBalance {
  ref: FundsRef; fact: EffectiveFinancialFact; returnedCents: number; netCents: number; appliedCents: number; unappliedCents: number;
}
export interface InvoiceFundsBalance extends IssuedFundsTarget { appliedCents: number; outstandingCents: number }
export type LegacyFundsLink = { kind: 'receipt' | 'job_deposit'; id: string; amountCents: number; stateHash: string };
export interface LegacyPaymentReview { id: string; payApplicationId: string; customerId: string; currency: 'USD'; sourceSnapshotHash: string; decision: 'unverified' | 'linked_funds' | 'duplicate_claim' | 'recorded_in_error'; evidenceReference: string; fundsLinks: LegacyFundsLink[]; supersedesReviewId: string | null; current: boolean; recordedAt: string }
export interface LegacyPaymentClaim { id: string; number: string; amountCents: number | null; currency: string | null; periodEndDate: string; projectId: string | null; snapshotHash: string; review: LegacyPaymentReview | null }
export interface InvoiceSettlementState {
  facts: EffectiveFinancialFact[]; funds: FundsBalance[]; allocations: FundsAllocation[]; reversals: FundsReversal[];
  invoices: InvoiceFundsBalance[]; depositPortions: InvoiceDepositFundsTarget[]; legacyReviews: LegacyPaymentReview[]; legacyClaims: LegacyPaymentClaim[]; stateHash: string;
}
export interface SettlementResult { receiptIds: string[]; refundIds: string[]; correctionIds: string[]; allocationIds: string[]; reversalIds: string[]; legacyReviewIds: string[]; effectHashes: Record<string, string> }
export interface AvailableFundsPlan extends InvoiceFundsAdjustmentPlan { unappliedAfter: { funds: FundsRef; amountCents: number }[] }
export type FundsEntryTarget = { kind: FinancialTransactionKind; id: string };
const HASH = /^[a-f0-9]{64}$/;
const emptyResult = (): SettlementResult => ({ receiptIds: [], refundIds: [], correctionIds: [], allocationIds: [], reversalIds: [], legacyReviewIds: [], effectHashes: {} });
const receiptKind = (ref: FundsRef): 'customer_receipt' | 'job_deposit' => ref.kind === 'receipt' ? 'customer_receipt' : 'job_deposit';
const refFor = (fact: EffectiveFinancialFact): FundsRef => ({ kind: fact.kind === 'job_deposit' ? 'job_deposit' : 'receipt', id: fact.id });
const refKey = (ref: FundsRef) => `${ref.kind}:${ref.id}`;
const sum = (values: readonly number[]): number => { const result = Number(values.reduce((total, value) => total + BigInt(value), 0n)); if (!Number.isSafeInteger(result) || result < 0) throw new Error('The funds total exceeds supported exact precision.'); return result; };
const cents = (value: unknown, allowZero = false): number => { if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || !allowZero && value === 0) throw new Error('Use exact positive integer USD cents.'); return value; };
const money = (value: unknown, allowZero = false) => cents(majorToCents(value), allowZero);
const stamp = (value: unknown): string => { const result = value instanceof Date ? value : new Date(String(value)); if (!Number.isFinite(result.getTime())) throw new Error('A financial checkpoint timestamp is invalid.'); return result.toISOString(); };
const EXACT_RECORDED = `to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS recorded_at_exact`;
const micros = (value: unknown): string => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(value) && Number.isFinite(Date.parse(value)) ? value : stamp(value).replace(/(\.\d{3})Z$/, (_match, fraction: string) => `${fraction}000Z`);
const recorded = (row: Row) => micros(row.recorded_at_exact ?? row.recorded_at);
const day = (value: unknown) => value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
const text = (value: unknown, max = 500) => financialText(value, max);
const json = <T>(value: unknown): T => { if (typeof value !== 'string' || value.length > 500_000) throw new Error('A saved financial payload is invalid.'); try { return JSON.parse(value) as T; } catch { throw new Error('A saved financial payload is not readable.'); } };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const requestKey = (value: string) => `invoice-settlement:${text(value, 120)}`;
const OPERATIONS = new Set(['record-receipt', 'allocate-funds', 'reallocate-funds', 'record-returned-funds', 'correct-funds-entry', 'reconcile-legacy-payment', 'invoice-change']);

async function normalizeFunds(input: RecordedInvoiceFunds, now: Date): Promise<FinancialFactValue> {
  const fields = ['amountCents', 'source', 'transactionReference', 'evidenceReference', 'date', 'confirmed'];
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== fields.length || fields.some((key) => !Object.hasOwn(input, key)) || input.confirmed !== true) throw new Error('Confirm exact USD funds with their actual amount, source, transaction reference, evidence and date.');
  const normalized = await normalizeFinancialReference(input), date = input.date;
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date || date > today) throw new Error('Record the actual valid funds date, no later than today.');
  return { amountCents: cents(input.amountCents), source: normalized.source, transactionReference: normalized.transactionReference, evidenceReference: text(input.evidenceReference), date };
}
function normalizePlan(plan: InvoiceFundsAdjustmentPlan): InvoiceFundsAdjustmentPlan {
  if (!plan || !Array.isArray(plan.reversals) || !Array.isArray(plan.allocations) || plan.reversals.length + plan.allocations.length > 500) throw new Error('Review a bounded funds allocation and reversal plan.');
  const reversals = plan.reversals.map((entry) => ({ allocationId: text(entry.allocationId, 80), amountCents: cents(entry.amountCents), evidenceReference: text(entry.evidenceReference) }));
  const allocations = plan.allocations.map((entry): InvoiceFundsAdjustmentPlan['allocations'][number] => {
    if ((entry.receiptId == null) === (entry.depositId == null) || entry.receiptId != null && entry.depositPortionId != null) throw new Error('Each allocation needs one original receipt or deposit.');
    return { invoiceVersionId: text(entry.invoiceVersionId, 80), projectId: text(entry.projectId, 80), ...(entry.receiptId != null ? { receiptId: text(entry.receiptId, 80) } : { depositId: text(entry.depositId, 80) }), ...(entry.depositPortionId != null ? { depositPortionId: text(entry.depositPortionId, 80) } : {}), amountCents: cents(entry.amountCents), evidenceReference: text(entry.evidenceReference) };
  });
  if (new Set(reversals.map((entry) => entry.allocationId)).size !== reversals.length || new Set(allocations.map((entry) => [entry.invoiceVersionId, entry.projectId, entry.receiptId, entry.depositId, entry.depositPortionId].join(':'))).size !== allocations.length) throw new Error('Duplicate allocation or reversal targets need one explicit amount.');
  return { reversals, allocations };
}
function normalizeRemainders(entries: AvailableFundsPlan['unappliedAfter']): AvailableFundsPlan['unappliedAfter'] {
  if (!Array.isArray(entries) || entries.length > 500) throw new Error('Review the remaining unapplied funds for every affected source.');
  const result = entries.map((entry) => { if (entry.funds.kind !== 'receipt' && entry.funds.kind !== 'job_deposit') throw new Error('Identify the original funds source.'); return { funds: { kind: entry.funds.kind, id: text(entry.funds.id, 80) }, amountCents: cents(entry.amountCents, true) }; });
  if (new Set(result.map((entry) => refKey(entry.funds))).size !== result.length) throw new Error('Review one remaining balance per original funds source.');
  return result;
}
function resultFrom(value: unknown): SettlementResult {
  const parsed = json<Record<string, unknown>>(value), keys = Object.keys(emptyResult()), listKeys = keys.filter((key) => key !== 'effectHashes');
  if (!parsed || Array.isArray(parsed) || Object.keys(parsed).length !== keys.length || listKeys.some((key) => !Array.isArray(parsed[key]) || !(parsed[key] as unknown[]).every((id) => typeof id === 'string' && id.length > 0)) || !parsed.effectHashes || typeof parsed.effectHashes !== 'object' || Array.isArray(parsed.effectHashes) || !Object.values(parsed.effectHashes).every((hash) => typeof hash === 'string' && HASH.test(hash))) throw new Error('A settlement result has an invalid durable identity binding.');
  return parsed as unknown as SettlementResult;
}

function assertLegacyFundsProject(fund: FundsBalance, originalProjectId: unknown): void {
  if (fund.ref.kind === 'job_deposit' && (typeof originalProjectId !== 'string' || fund.fact.projectId !== originalProjectId)) throw new Error('A project-restricted deposit can support only its original Project claim. Review the original legacy Project evidence.');
}

async function effectHash(row: Row): Promise<string> {
  const normalized = Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'recorded_at_exact').sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => [key, value == null ? null : key === 'amount' || key === 'corrected_amount' ? majorToCents(value) : key === 'recorded_at' ? recorded(row) : key.endsWith('_at') ? stamp(value) : ['received_on', 'returned_on', 'corrected_on'].includes(key) ? day(value) : value]));
  return extrasHash(JSON.stringify(normalized));
}

async function readState(store: LocalStore, tx: Sql, sources: InvoiceSettlementSources, supplied?: { targets: IssuedFundsTarget[]; portions: InvoiceDepositFundsTarget[] }): Promise<InvoiceSettlementState> {
  const facts = await readEffectiveFinancialFactsInTransaction(tx, store.tenantId);
  await validateFinancialReferencesInTransaction(tx, store.tenantId, { allowUnregisteredLegacy: !facts.some((fact) => fact.corrections.length || fact.kind === 'customer_receipt' || fact.kind === 'customer_refund') });
  const targets = supplied?.targets ?? await sources.targetsInTransaction(tx, store.tenantId), depositPortions = supplied?.portions ?? await sources.depositPortionsInTransaction(tx, store.tenantId);
  const allocationRows = await tx.query<Row>(`SELECT *, ${EXACT_RECORDED} FROM invoice_funds_allocations WHERE organization_id = $1 ORDER BY recorded_at, id`, [store.tenantId]);
  const reversalRows = await tx.query<Row>(`SELECT *, ${EXACT_RECORDED} FROM invoice_funds_allocation_reversals WHERE organization_id = $1 ORDER BY recorded_at, id`, [store.tenantId]);
  const operations = await tx.query<Row>(`SELECT *, ${EXACT_RECORDED} FROM invoice_settlement_operation_receipts WHERE organization_id = $1 ORDER BY recorded_at, id`, [store.tenantId]);
  const reviewRows = await tx.query<Row>(`SELECT *, ${EXACT_RECORDED} FROM legacy_payment_reconciliations WHERE organization_id = $1 ORDER BY recorded_at, id`, [store.tenantId]);
  const revisions = await tx.query<Row>('SELECT * FROM customer_funds_corrections WHERE organization_id = $1', [store.tenantId]);
  for (const operation of operations) {
    if (!OPERATIONS.has(String(operation.operation)) || !String(operation.request_key).startsWith('invoice-settlement:') || !HASH.test(String(operation.payload_hash)) || await extrasHash(String(operation.payload_json)) !== operation.payload_hash) throw new Error('A settlement operation lost its exact request binding.');
    json(operation.payload_json); resultFrom(operation.result_json); stamp(operation.recorded_at);
  }
  const owner = (id: unknown) => { const found = operations.find((row) => row.id === id); if (!found) throw new Error('A funds fact has no durable authorized operation receipt.'); return found; };
  const reversals: FundsReversal[] = reversalRows.map((row) => {
    if (!['returned_funds', 'invoice_credit', 'replacement', 'reallocation'].includes(String(row.reason))) throw new Error('A funds allocation reversal has an invalid reason.');
    owner(row.operation_receipt_id);
    return { id: row.id, allocationId: String(row.allocation_id), amountCents: money(row.amount), reason: row.reason as FundsReversal['reason'], evidenceReference: text(row.evidence_reference), recordedAt: recorded(row), operationId: String(row.operation_receipt_id), receiptRefundId: row.receipt_refund_id == null ? null : String(row.receipt_refund_id), depositRefundId: row.deposit_refund_id == null ? null : String(row.deposit_refund_id), invoiceChangeReference: row.invoice_change_reference == null ? null : text(row.invoice_change_reference, 120) };
  });
  const allocations: FundsAllocation[] = allocationRows.map((row) => {
    const amountCents = money(row.amount), reversed = sum(reversals.filter((entry) => entry.allocationId === row.id).map((entry) => entry.amountCents));
    if (reversed > amountCents || row.currency !== 'USD' || (row.receipt_id == null) === (row.deposit_id == null) || row.receipt_id != null && row.deposit_portion_id != null) throw new Error('An allocation exceeds its original amount or has conflicting funds identity.');
    owner(row.operation_receipt_id);
    return { id: row.id, invoiceVersionId: String(row.invoice_version_id), projectId: String(row.project_id), receiptId: row.receipt_id == null ? null : String(row.receipt_id), depositId: row.deposit_id == null ? null : String(row.deposit_id), depositPortionId: row.deposit_portion_id == null ? null : String(row.deposit_portion_id), amountCents, activeCents: amountCents - reversed, evidenceReference: text(row.evidence_reference), recordedAt: recorded(row), operationId: String(row.operation_receipt_id) };
  });
  for (const reversal of reversals) {
    const allocation = allocations.find((entry) => entry.id === reversal.allocationId);
    if (!allocation || reversal.recordedAt < allocation.recordedAt) throw new Error('An allocation reversal has no prior original allocation.');
    const returns = [reversal.receiptRefundId, reversal.depositRefundId].filter((id) => id !== null);
    if (reversal.reason === 'returned_funds') {
      if (returns.length !== 1 || reversal.invoiceChangeReference !== null) throw new Error('A returned-funds reversal needs one actual original return fact.');
      const historical = await readEffectiveFinancialFactsInTransaction(tx, store.tenantId, reversal.recordedAt);
      const returned = historical.find((fact) => reversal.receiptRefundId ? fact.kind === 'customer_refund' && fact.id === reversal.receiptRefundId : fact.kind === 'job_deposit_refund' && fact.id === reversal.depositRefundId);
      if (!returned || returned.parentId !== (allocation.receiptId ?? allocation.depositId) || returned.parentKind !== (allocation.receiptId ? 'customer_receipt' : 'job_deposit')) throw new Error('A funds reversal does not match its original actual return.');
      const atReturn = reversals.filter((entry) => entry.operationId === reversal.operationId && entry.reason === 'returned_funds' && entry.receiptRefundId === reversal.receiptRefundId && entry.depositRefundId === reversal.depositRefundId);
      if (sum(atReturn.map((entry) => entry.amountCents)) > returned.amountCents) throw new Error('A recorded return released more allocations than its original return amount.');
    } else if (returns.length || (reversal.reason === 'invoice_credit' || reversal.reason === 'replacement') !== (reversal.invoiceChangeReference !== null)) throw new Error('A document or reallocation reversal has an invalid cash-return binding.');
  }
  const funds: FundsBalance[] = facts.filter((fact) => fact.parentId === null).map((fact) => {
    const returnedCents = sum(facts.filter((entry) => entry.parentKind === fact.kind && entry.parentId === fact.id).map((entry) => entry.amountCents));
    const appliedCents = sum(allocations.filter((entry) => fact.kind === 'job_deposit' ? entry.depositId === fact.id : entry.receiptId === fact.id).map((entry) => entry.activeCents));
    const netCents = fact.amountCents - returnedCents;
    if (appliedCents > netCents) throw new Error('Allocations exceed the effective remaining original funds. Review an explicit unwind or correction plan.');
    return { ref: refFor(fact), fact, returnedCents, netCents, appliedCents, unappliedCents: netCents - appliedCents };
  });
  if (new Set(targets.map((target) => target.versionId)).size !== targets.length) throw new Error('An issued invoice funds target is duplicated.');
  for (const allocation of allocations) {
    const target = targets.find((entry) => entry.versionId === allocation.invoiceVersionId), source = funds.find((entry) => allocation.depositId ? entry.ref.kind === 'job_deposit' && entry.ref.id === allocation.depositId : entry.ref.kind === 'receipt' && entry.ref.id === allocation.receiptId);
    if (!target || !source || target.customerId !== source.fact.customerId || target.currency !== source.fact.currency || source.fact.projectId !== null && source.fact.projectId !== allocation.projectId) throw new Error('An allocation lost its original invoice, customer, currency or Project binding.');
    // Historical fully reversed portions may outlive all current collectible coverage.
    if (allocation.activeCents > 0 && !target.projectPortions.some((part) => part.projectId === allocation.projectId)) throw new Error('An active allocation has no current invoice Project portion.');
    if (allocation.depositPortionId) {
      const portion = depositPortions.find((entry) => entry.portionId === allocation.depositPortionId);
      if (!portion || portion.invoiceVersionId !== allocation.invoiceVersionId || portion.depositId !== allocation.depositId || portion.projectId !== allocation.projectId || sum(allocations.filter((entry) => entry.depositPortionId === portion.portionId).map((entry) => entry.activeCents)) > cents(portion.amountCents, true)) throw new Error('An initial deposit allocation exceeds or differs from its reviewed printed deposit portion.');
    }
  }
  const invoices = targets.map((target): InvoiceFundsBalance => {
    cents(target.obligationGrossCentsBeforeFunds, true);
    if (target.currency !== 'USD' || !HASH.test(target.documentHash) || !HASH.test(target.stateHash) || sum(target.projectPortions.map((portion) => cents(portion.activeGrossCents, true))) !== target.obligationGrossCentsBeforeFunds) throw new Error('An invoice funds target failed its immutable obligation binding.');
    const appliedCents = sum(allocations.filter((entry) => entry.invoiceVersionId === target.versionId).map((entry) => entry.activeCents));
    if (appliedCents > target.obligationGrossCentsBeforeFunds) throw new Error('Allocations exceed the invoice obligation after its issued documents.');
    for (const projectId of new Set(target.projectPortions.map((part) => part.projectId))) {
      if (sum(allocations.filter((entry) => entry.invoiceVersionId === target.versionId && entry.projectId === projectId).map((entry) => entry.activeCents)) > sum(target.projectPortions.filter((part) => part.projectId === projectId).map((part) => part.activeGrossCents))) throw new Error('Funds allocations exceed the invoice’s current Project portion.');
    }
    return { ...target, appliedCents, outstandingCents: target.obligationGrossCentsBeforeFunds - appliedCents };
  });
  const legacyRows = await tx.query<Row>('SELECT * FROM pay_applications WHERE organization_id = $1 ORDER BY id', [store.tenantId]);
  const legacyReviews: LegacyPaymentReview[] = [];
  for (const row of reviewRows) {
    owner(row.operation_receipt_id);
    if (!['unverified', 'linked_funds', 'duplicate_claim', 'recorded_in_error'].includes(String(row.decision)) || row.currency !== 'USD' || !HASH.test(String(row.source_snapshot_hash)) || await extrasHash(String(row.source_snapshot_json)) !== row.source_snapshot_hash) throw new Error('A legacy payment review lost its original snapshot or decision binding.');
    const originalClaim = json<Record<string, unknown>>(row.source_snapshot_json);
    if (!originalClaim || Array.isArray(originalClaim) || originalClaim.id !== row.pay_application_id || originalClaim.status !== 'paid' || originalClaim.currency !== row.currency) throw new Error('A legacy payment review has an invalid original claim snapshot.');
    const links = json<LegacyFundsLink[]>(row.funds_links_json);
    if (!Array.isArray(links) || new Set(links.map((link) => `${link.kind}:${link.id}`)).size !== links.length) throw new Error('A legacy payment review has conflicting funds links.');
    for (const link of links) {
      cents(link.amountCents);
      const fund = funds.find((entry) => refKey(entry.ref) === `${link.kind}:${link.id}` && entry.fact.customerId === row.client_id);
      if (!HASH.test(link.stateHash) || !fund) throw new Error('A legacy payment link has no original customer funds.');
      assertLegacyFundsProject(fund, originalClaim.projectId);
    }
    if (row.decision !== 'linked_funds' && links.length || row.decision === 'linked_funds' && !links.length) throw new Error('Legacy evidence links do not match the explicit review decision.');
    const original = legacyRows.find((entry) => entry.id === row.pay_application_id);
    if (!original) throw new Error('A legacy payment review has no original PayApplication.');
    const supersedesReviewId = row.supersedes_review_id == null ? null : String(row.supersedes_review_id);
    if (supersedesReviewId && !legacyReviews.some((entry) => entry.id === supersedesReviewId && entry.payApplicationId === row.pay_application_id) || reviewRows.filter((entry) => entry.pay_application_id === row.pay_application_id && (entry.supersedes_review_id ?? null) === supersedesReviewId).length !== 1) throw new Error('A legacy payment review is forked or has unresolved previous evidence.');
    const current = !reviewRows.some((entry) => entry.supersedes_review_id === row.id) && await legacySnapshotHash(original) === row.source_snapshot_hash && links.every((link) => funds.some((entry) => refKey(entry.ref) === `${link.kind}:${link.id}` && entry.fact.stateHash === link.stateHash));
    legacyReviews.push({ id: row.id, payApplicationId: String(row.pay_application_id), customerId: String(row.client_id), currency: 'USD', sourceSnapshotHash: String(row.source_snapshot_hash), decision: row.decision as LegacyPaymentReview['decision'], evidenceReference: text(row.evidence_reference), fundsLinks: links, supersedesReviewId, current, recordedAt: recorded(row) });
  }
  const factGroups: [Exclude<keyof SettlementResult, 'effectHashes'>, { id: string; operationId: string }[]][] = [
    ['receiptIds', facts.filter((entry) => entry.kind === 'customer_receipt').map((entry) => ({ id: entry.id, operationId: '' }))],
    ['refundIds', facts.filter((entry) => entry.kind === 'customer_refund').map((entry) => ({ id: entry.id, operationId: '' }))],
    ['correctionIds', revisions.map((entry) => ({ id: entry.id, operationId: String(entry.operation_receipt_id) }))],
    ['allocationIds', allocations], ['reversalIds', reversals], ['legacyReviewIds', reviewRows.map((entry) => ({ id: entry.id, operationId: String(entry.operation_receipt_id) }))],
  ];
  for (const [table, key] of [['customer_funds_receipts', 'receiptIds'], ['customer_funds_refunds', 'refundIds']] as const) {
    const rows = await tx.query<Row>(`SELECT id, operation_receipt_id FROM ${table} WHERE organization_id = $1`, [store.tenantId]);
    const group = factGroups.find(([name]) => name === key)![1];
    for (const row of rows) { owner(row.operation_receipt_id); group.find((entry) => entry.id === row.id)!.operationId = String(row.operation_receipt_id); }
  }
  for (const operation of operations) {
    const result = resultFrom(operation.result_json);
    for (const [key, group] of factGroups) {
      const actual = group.filter((entry) => entry.operationId === operation.id).map((entry) => entry.id).sort();
      // A legacy JobDepositRefund is returned in result IDs but remains owned by the old recorded-funds table.
      const extra = key === 'refundIds' ? result.refundIds.filter((id) => facts.some((entry) => entry.id === id && entry.kind === 'job_deposit_refund')) : [];
      if (!same([...result[key]].filter((id) => !extra.includes(id)).sort(), actual)) throw new Error('A settlement operation result differs from its durable financial effects.');
    }
    const effects = Object.entries(result).filter(([key]) => key !== 'effectHashes').flatMap(([, ids]) => ids as string[]);
    if (new Set(effects).size !== effects.length || Object.keys(result.effectHashes).length !== effects.length) throw new Error('A settlement result has duplicate or missing immutable effect hashes.');
    for (const id of effects) {
      const bound = await effectRow(tx, store.tenantId, id);
      if (!bound || await effectHash(bound) !== result.effectHashes[id]) throw new Error('An immutable settlement fact differs from its original committed evidence.');
      if (recorded(bound) !== recorded(operation)) throw new Error('A settlement fact lost its original recording checkpoint.');
    }
    await validateOperationIntent(tx, store.tenantId, operation, result, facts);
  }
  const legacyClaims = await Promise.all(legacyRows.filter((row) => row.status === 'paid').map(async (row): Promise<LegacyPaymentClaim> => ({ id: row.id, number: String(row.application_number ?? ''), amountCents: row.amount_due == null ? null : majorToCents(row.amount_due), currency: row.currency == null ? null : String(row.currency), periodEndDate: day(row.period_end_date), projectId: row.project_id == null ? null : String(row.project_id), snapshotHash: await legacySnapshotHash(row), review: legacyReviews.find((review) => review.payApplicationId === row.id && review.current) ?? null })));
  const stable = { facts, funds, allocations, reversals, invoices, depositPortions, legacyReviews, legacyClaims };
  return { ...stable, stateHash: await extrasHash(JSON.stringify(stable)) };
}

async function effectRow(tx: Sql, tenant: string, id: string): Promise<Row | undefined> {
  for (const table of ['customer_funds_receipts', 'customer_funds_refunds', 'customer_funds_corrections', 'invoice_funds_allocations', 'invoice_funds_allocation_reversals', 'legacy_payment_reconciliations', 'job_deposit_refunds']) {
    const [row] = await tx.query<Row>(`SELECT *, ${EXACT_RECORDED} FROM ${table} WHERE organization_id = $1 AND id = $2`, [tenant, id]);
    if (row) return row;
  }
  return undefined;
}

async function validateOperationIntent(tx: Sql, tenant: string, operation: Row, result: SettlementResult, facts: EffectiveFinancialFact[]): Promise<void> {
  const body = json<{ operation: string; payload: Record<string, unknown> }>(operation.payload_json);
  if (body.operation !== operation.operation || !body.payload || typeof body.payload !== 'object') throw new Error('A settlement intent has a conflicting named operation.');
  const input = (operation.operation === 'invoice-change' ? body.payload : body.payload.input) as Record<string, unknown>;
  if (!input || typeof input !== 'object') throw new Error('A settlement intent is missing its exact reviewed input.');
  const expectedCounts = { receiptIds: operation.operation === 'record-receipt' ? 1 : 0, refundIds: operation.operation === 'record-returned-funds' ? 1 : 0, correctionIds: operation.operation === 'correct-funds-entry' ? 1 : 0, legacyReviewIds: operation.operation === 'reconcile-legacy-payment' ? 1 : 0 };
  for (const [key, count] of Object.entries(expectedCounts)) if (result[key as keyof typeof expectedCounts].length !== count) throw new Error('A settlement intent has unexpected financial effects.');
  const sameFunds = (row: Row, value: FinancialFactValue, dateField: string) => row.source === value.source && row.transaction_reference === value.transactionReference && row.evidence_reference === value.evidenceReference && money(row.amount) === value.amountCents && day(row[dateField]) === value.date;
  if (operation.operation === 'record-receipt') {
    const row = (await effectRow(tx, tenant, result.receiptIds[0]!))!, value = input.funds as FinancialFactValue;
    if (row.client_id !== input.customerId || !sameFunds(row, value, 'received_on')) throw new Error('A receipt differs from the owner’s original recorded-funds intent.');
  }
  if (operation.operation === 'record-returned-funds') {
    const row = (await effectRow(tx, tenant, result.refundIds[0]!))!, ref = input.ref as FundsRef;
    if ((ref.kind === 'receipt' ? row.receipt_id : row.deposit_id) !== ref.id || !sameFunds(row, input.funds as FinancialFactValue, 'returned_on')) throw new Error('Returned funds differ from their original receipt and owner evidence.');
  }
  if (operation.operation === 'correct-funds-entry') {
    const row = (await effectRow(tx, tenant, result.correctionIds[0]!))!, target = input.target as FundsEntryTarget;
    const fact = facts.find((fact) => fact.kind === target.kind && fact.id === target.id), index = fact?.corrections.findIndex((entry) => entry.id === row.id) ?? -1;
    const value = input.replacement as FinancialFactValue | null, prior = index > 0 ? fact!.corrections[index - 1]!.value : fact?.original;
    const intended = value ?? (prior ? { ...prior, amountCents: 0 } : null);
    if (!intended || row.funds_kind !== target.kind || row.funds_id !== target.id || (row.supersedes_correction_id ?? null) !== input.expectedRevision || row.mode !== (value ? 'replace' : 'void') || row.corrected_source !== intended.source || row.corrected_transaction_reference !== intended.transactionReference || row.corrected_evidence_reference !== intended.evidenceReference || money(row.corrected_amount, true) !== intended.amountCents || day(row.corrected_on) !== intended.date || row.reason_evidence !== input.reasonEvidence) throw new Error('A correction differs from its original revision-bound owner intent.');
  }
  const rawPlan = operation.operation === 'record-receipt' ? { reversals: [], allocations: (input.allocations as ReceiptAllocationInput[]).map((entry) => ({ ...entry, receiptId: result.receiptIds[0]! })) } : input.plan ?? { reversals: [], allocations: [] };
  const plan = normalizePlan(rawPlan as InvoiceFundsAdjustmentPlan);
  if (plan.allocations.length !== result.allocationIds.length || plan.reversals.length !== result.reversalIds.length || operation.operation === 'allocate-funds' && plan.reversals.length) throw new Error('A settlement allocation plan differs from its durable results.');
  for (let index = 0; index < plan.allocations.length; index++) {
    const intended = plan.allocations[index]!, row = (await effectRow(tx, tenant, result.allocationIds[index]!))!;
    if (row.invoice_version_id !== intended.invoiceVersionId || row.project_id !== intended.projectId || (row.receipt_id ?? undefined) !== intended.receiptId || (row.deposit_id ?? undefined) !== intended.depositId || (row.deposit_portion_id ?? undefined) !== intended.depositPortionId || money(row.amount) !== intended.amountCents || row.evidence_reference !== intended.evidenceReference) throw new Error('An invoice application differs from the owner’s exact original allocation plan.');
  }
  const cause = operation.operation === 'record-returned-funds' ? 'returned_funds' : operation.operation === 'invoice-change' && input.kind === 'credit' ? 'invoice_credit' : operation.operation === 'invoice-change' && input.kind === 'replacement' ? 'replacement' : 'reallocation';
  for (let index = 0; index < plan.reversals.length; index++) {
    const intended = plan.reversals[index]!, row = (await effectRow(tx, tenant, result.reversalIds[index]!))!;
    const ref = input.ref as FundsRef | undefined;
    if (row.allocation_id !== intended.allocationId || money(row.amount) !== intended.amountCents || row.evidence_reference !== intended.evidenceReference || row.reason !== cause || (row.receipt_refund_id ?? null) !== (cause === 'returned_funds' && ref?.kind === 'receipt' ? result.refundIds[0] : null) || (row.deposit_refund_id ?? null) !== (cause === 'returned_funds' && ref?.kind === 'job_deposit' ? result.refundIds[0] : null) || (row.invoice_change_reference ?? null) !== (cause === 'invoice_credit' || cause === 'replacement' ? input.operationId : null)) throw new Error('An allocation reversal differs from its explicit original reason or cash-return evidence.');
  }
  if (operation.operation === 'reconcile-legacy-payment') {
    const row = (await effectRow(tx, tenant, result.legacyReviewIds[0]!))!;
    if (row.pay_application_id !== input.payApplicationId || row.client_id !== input.customerId || row.source_snapshot_hash !== input.expectedSnapshotHash || row.decision !== input.decision || row.evidence_reference !== input.evidenceReference || !same(json(row.funds_links_json), input.fundsLinks) || (row.supersedes_review_id ?? null) !== input.supersedesReviewId) throw new Error('A legacy payment review differs from its original owner decision.');
  }
}

function legacySnapshot(row: Row) { return { id: row.id, status: row.status, projectId: row.project_id ?? null, applicationNumber: row.application_number ?? null, periodEndDate: day(row.period_end_date), currency: row.currency ?? null, amountDueCents: row.amount_due == null ? null : majorToCents(row.amount_due), workCents: row.work_completed_amount == null ? null : majorToCents(row.work_completed_amount), storedCents: row.stored_materials_amount == null ? null : majorToCents(row.stored_materials_amount), retainageCents: row.retainage_amount == null ? null : majorToCents(row.retainage_amount) }; }
const legacySnapshotHash = (row: Row) => extrasHash(JSON.stringify(legacySnapshot(row)));

export async function validateInvoiceSettlementsInTransaction(store: LocalStore, tx: Sql, sources: InvoiceSettlementSources): Promise<void> { await readState(store, tx, sources); }

async function appendPlan(tenant: string, plan: InvoiceFundsAdjustmentPlan, before: InvoiceSettlementState, targets: IssuedFundsTarget[], portions: InvoiceDepositFundsTarget[], operationId: string, recordedAt: string, result: SettlementResult, writes: PlannedFact[], cause: { reason: FundsReversal['reason']; receiptRefundId?: string; depositRefundId?: string; invoiceChangeReference?: string } = { reason: 'reallocation' }, addedReceipt?: { id: string; customerId: string }): Promise<void> {
  for (const input of plan.reversals) {
    const allocation = before.allocations.find((entry) => entry.id === input.allocationId);
    if (!allocation || input.amountCents > allocation.activeCents) throw new Error('A reversal exceeds its original remaining allocation.');
    const id = crypto.randomUUID();
    writes.push({ table: 'invoice_funds_allocation_reversals', row: { id, allocation_id: allocation.id, amount: centsToMajor(input.amountCents), reason: cause.reason, evidence_reference: input.evidenceReference, receipt_refund_id: cause.receiptRefundId ?? null, deposit_refund_id: cause.depositRefundId ?? null, invoice_change_reference: cause.invoiceChangeReference ?? null, recorded_at: recordedAt, operation_receipt_id: operationId, organization_id: tenant } });
    result.reversalIds.push(id);
  }
  for (const input of plan.allocations) {
    const target = targets.find((entry) => entry.versionId === input.invoiceVersionId);
    const source = addedReceipt && input.receiptId === addedReceipt.id ? { customerId: addedReceipt.customerId, projectId: null, currency: 'USD' } : before.facts.find((entry) => input.receiptId != null ? entry.kind === 'customer_receipt' && entry.id === input.receiptId : entry.kind === 'job_deposit' && entry.id === input.depositId);
    if (!target || !source || !target.eligible || target.hold || target.customerId !== source.customerId || target.currency !== source.currency || source.projectId !== null && source.projectId !== input.projectId || !target.projectPortions.some((part) => part.projectId === input.projectId && part.activeGrossCents > 0)) throw new Error('These original funds cannot be applied to the selected current invoice and Project. Refresh and review its eligibility.');
    if (input.depositPortionId != null && !portions.some((entry) => entry.portionId === input.depositPortionId && entry.depositId === input.depositId && entry.projectId === input.projectId && entry.invoiceVersionId === input.invoiceVersionId)) throw new Error('The initial deposit portion does not match the original receipt and invoice.');
    const id = crypto.randomUUID();
    writes.push({ table: 'invoice_funds_allocations', row: { id, invoice_version_id: input.invoiceVersionId, project_id: input.projectId, receipt_id: input.receiptId ?? null, deposit_id: input.depositId ?? null, deposit_portion_id: input.depositPortionId ?? null, amount: centsToMajor(input.amountCents), currency: 'USD', evidence_reference: input.evidenceReference, recorded_at: recordedAt, operation_receipt_id: operationId, organization_id: tenant } });
    result.allocationIds.push(id);
  }
}

async function persistOperation(tx: Sql, tenant: string, bound: BoundOperation, result: SettlementResult, writes: PlannedFact[]): Promise<void> {
  const ids = [...result.receiptIds, ...result.refundIds, ...result.correctionIds, ...result.allocationIds, ...result.reversalIds, ...result.legacyReviewIds];
  if (new Set(ids).size !== ids.length || ids.length !== writes.length) throw new Error('The planned settlement result differs from its exact financial facts.');
  for (const id of ids) {
    const row = writes.find((entry) => entry.row.id === id)?.row;
    if (!row) throw new Error('A settlement effect could not be reopened before commit.');
    result.effectHashes[id] = await effectHash(row);
  }
  await tx.query(`INSERT INTO invoice_settlement_operation_receipts (id, request_key, operation, payload_hash, payload_json, result_json, recorded_at, organization_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [bound.id, bound.key, bound.operation, bound.payloadHash, bound.payloadJson, JSON.stringify(result), bound.recordedAt, tenant]);
  for (const { table, row } of writes) {
    const columns = Object.keys(row);
    if (columns.some((column) => !/^[a-z_]+$/.test(column))) throw new Error('The settlement fact contains an unsupported storage column.');
    // Tables and column names come only from the planned literal fact objects in this module.
    await tx.query(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map((_, index) => `$${index + 1}`).join(',')})`, columns.map((column) => row[column]));
  }
}

async function lockLedger(tx: Sql, tenant: string): Promise<void> {
  await lockFinancialBusinessContextInTransaction(tx, tenant);
  for (const table of ['job_deposits', 'job_deposit_refunds']) await tx.query(`SELECT id FROM ${table} WHERE organization_id = $1 ORDER BY id FOR UPDATE`, [tenant]);
  await lockJobProjectionRowsInTransaction(tx, tenant);
}

/** Exact owner-reviewed financial history; metadata index adoption and invoice document decoration are excluded. */
export async function invoiceFundsReviewHashInTransaction(tx: Sql, tenant: string): Promise<string> {
  const facts = (await readEffectiveFinancialFactsInTransaction(tx, tenant)).sort((a, b) => `${a.kind}:${a.id}`.localeCompare(`${b.kind}:${b.id}`));
  const history: { table: string; facts: { id: string; hash: string }[] }[] = [];
  for (const table of ['invoice_funds_allocations', 'invoice_funds_allocation_reversals', 'legacy_payment_reconciliations']) {
    const rows = await tx.query<Row>(`SELECT *, ${EXACT_RECORDED} FROM ${table} WHERE organization_id=$1 ORDER BY id`, [tenant]);
    history.push({ table, facts: await Promise.all(rows.map(async (row) => ({ id: row.id, hash: await effectHash(row) }))) });
  }
  return extrasHash(JSON.stringify({ facts: facts.map((fact) => ({ id: fact.id, kind: fact.kind, stateHash: fact.stateHash })), history }));
}

function affectedFunds(before: InvoiceSettlementState, plan: InvoiceFundsAdjustmentPlan, extra: FundsRef[] = []): Set<string> {
  const keys = new Set(extra.map(refKey));
  for (const entry of plan.allocations) keys.add(entry.receiptId ? `receipt:${entry.receiptId}` : `job_deposit:${entry.depositId}`);
  for (const entry of plan.reversals) {
    const allocation = before.allocations.find((allocation) => allocation.id === entry.allocationId);
    if (!allocation) throw new Error('The original allocation is no longer available.');
    keys.add(allocation.receiptId ? `receipt:${allocation.receiptId}` : `job_deposit:${allocation.depositId}`);
  }
  return keys;
}
function assertRemainders(state: InvoiceSettlementState, affected: Set<string>, reviewed: AvailableFundsPlan['unappliedAfter']): void {
  if (affected.size !== reviewed.length || reviewed.some((entry) => !affected.has(refKey(entry.funds)) || !state.funds.some((fund) => refKey(fund.ref) === refKey(entry.funds) && fund.unappliedCents === entry.amountCents))) throw new Error('The reviewed unapplied credit differs from the actual remaining original funds. Nothing was recorded.');
}

export interface FundsEntryCorrection { replacement?: RecordedInvoiceFunds; void?: true; reasonEvidence: string }
export interface LegacyPaymentReviewInput {
  payApplicationId: string; customerId: string; expectedSnapshotHash: string; decision: LegacyPaymentReview['decision'];
  evidenceReference: string; fundsLinks: LegacyFundsLink[]; supersedesReviewId: string | null; confirmed: boolean;
}
export type ReceiptAllocationInput = Omit<InvoiceFundsAdjustmentPlan['allocations'][number], 'receiptId' | 'depositId' | 'depositPortionId'>;

export function createInvoiceSettlements(store: LocalStore, authorize: WriteAuthorizer, sources: InvoiceSettlementSources, options: { now?: () => Date } = {}) {
  const now = options.now ?? (() => new Date());
  const atomic = <T>(perform: (tx: Sql) => Promise<T>) => { if (!store.transaction) throw new Error('Invoice settlement needs the shared atomic business store.'); return store.transaction(perform); };
  const read = () => atomic((tx) => readState(store, tx, sources));
  async function permitted(operation: string, values: Record<string, unknown>) {
    const decision = await authorize({ entity: 'InvoiceSettlementOperation', op: 'insert', values: { operation, ...values } }, { tenantId: store.tenantId });
    if (!decision.allowed) throw new Error(decision.reason ?? 'This owner-recorded settlement operation was denied.');
  }
  async function begin(tx: Sql, operation: string, payload: unknown, requestId: string): Promise<BoundOperation> {
    const key = requestKey(requestId), payloadJson = JSON.stringify({ operation, payload });
    if (payloadJson.length > 500_000) throw new Error('This reviewed settlement operation is too large.');
    const payloadHash = await extrasHash(payloadJson), [prior] = await tx.query<Row>(`SELECT *, ${EXACT_RECORDED} FROM invoice_settlement_operation_receipts WHERE organization_id = $1 AND request_key = $2`, [store.tenantId, key]);
    if (prior) {
      if (prior.operation !== operation || prior.payload_hash !== payloadHash || prior.payload_json !== payloadJson) throw new Error('This request ID belongs to different recorded funds or an allocation plan.');
      return { prior: resultFrom(prior.result_json), id: prior.id, recordedAt: recorded(prior), key, operation, payloadJson, payloadHash };
    }
    const clock = now(); if (!Number.isFinite(clock.getTime())) throw new Error('A valid financial recording clock is required.');
    // A later funds fact must not enter a booking or draft's already-saved historical cutoff.
    const [next] = await tx.query<{ at: string }>(`SELECT to_char(GREATEST($2::timestamptz, COALESCE(MAX(recorded_at) + interval '1 microsecond', $2::timestamptz)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at FROM (
      SELECT recorded_at FROM job_deposits WHERE organization_id=$1 UNION ALL SELECT recorded_at FROM job_deposit_refunds WHERE organization_id=$1
      UNION ALL SELECT recorded_at FROM customer_funds_receipts WHERE organization_id=$1 UNION ALL SELECT recorded_at FROM customer_funds_refunds WHERE organization_id=$1
      UNION ALL SELECT recorded_at FROM customer_funds_corrections WHERE organization_id=$1 UNION ALL SELECT recorded_at FROM invoice_settlement_operation_receipts WHERE organization_id=$1
      UNION ALL SELECT created_at FROM job_bookings WHERE organization_id=$1 UNION ALL SELECT created_at FROM job_invoice_drafts WHERE organization_id=$1
    ) history`, [store.tenantId, clock.toISOString()]);
    const id = crypto.randomUUID(), recordedAt = micros(next?.at);
    return { prior: null, id, recordedAt, key, operation, payloadJson, payloadHash };
  }
  async function run(operation: string, payload: unknown, expectedLedgerHash: string, requestId: string, perform: (tx: Sql, before: InvoiceSettlementState, operationId: string, recordedAt: string, result: SettlementResult, writes: PlannedFact[], checks: ((state: InvoiceSettlementState) => void)[]) => Promise<void>) {
    await permitted(operation, { requestKey: requestKey(requestId), expectedLedgerHash });
    return atomic(async (tx) => {
      await lockLedger(tx, store.tenantId);
      const bound = await begin(tx, operation, { input: payload, expectedLedgerHash }, requestId);
      if (bound.prior) return bound.prior;
      await adoptLegacyFinancialReferencesInTransaction(tx, store.tenantId);
      const before = await readState(store, tx, sources);
      if (!HASH.test(expectedLedgerHash) || before.stateHash !== expectedLedgerHash) throw new Error('The customer funds or invoice state changed. Refresh and review the exact allocation plan.');
      const result = emptyResult(), writes: PlannedFact[] = [], checks: ((state: InvoiceSettlementState) => void)[] = [];
      await perform(tx, before, bound.id, bound.recordedAt, result, writes, checks);
      await persistOperation(tx, store.tenantId, bound, result, writes);
      const completed = await readState(store, tx, sources);
      for (const check of checks) check(completed);
      return result;
    });
  }
  async function recordReceipt(customerId: string, input: RecordedInvoiceFunds, inputAllocations: ReceiptAllocationInput[], unappliedAfterCents: number, expectedLedgerHash: string, requestId: string): Promise<SettlementResult> {
    const funds = await normalizeFunds(input, now()), customer = text(customerId, 80), unapplied = cents(unappliedAfterCents, true);
    const allocations = normalizePlan({ reversals: [], allocations: inputAllocations.map((entry) => ({ invoiceVersionId: entry.invoiceVersionId, projectId: entry.projectId, amountCents: entry.amountCents, evidenceReference: entry.evidenceReference, receiptId: 'pending' })) }).allocations;
    if (sum([...allocations.map((entry) => entry.amountCents), unapplied]) !== funds.amountCents) throw new Error('The received amount must equal reviewed allocations plus explicit unapplied customer credit.');
    return run('record-receipt', { customerId: customer, funds, allocations: allocations.map(({ receiptId: _pending, ...entry }) => entry), unappliedAfterCents: unapplied }, expectedLedgerHash, requestId, async (tx, before, operationId, recordedAt, result, writes, checks) => {
      if (!(await tx.query('SELECT id FROM clients WHERE id = $1 AND organization_id = $2', [customer, store.tenantId])).length) throw new Error('This customer is not available in this business.');
      if (await findFinancialReferenceInTransaction(tx, store.tenantId, funds)) throw new Error('These external funds are already recorded. Use their original receipt or deposit for allocation.');
      const id = crypto.randomUUID(), reference = await reserveFinancialReferenceInTransaction(tx, store.tenantId, 'customer_receipt', id, funds, recordedAt);
      writes.push({ table: 'customer_funds_receipts', row: { id, transaction_key: reference.transactionKey, client_id: customer, source: funds.source, transaction_reference: funds.transactionReference, evidence_reference: funds.evidenceReference, evidence_kind: 'owner_recorded', amount: centsToMajor(funds.amountCents), currency: 'USD', received_on: funds.date, recorded_at: recordedAt, operation_receipt_id: operationId, organization_id: store.tenantId } });
      result.receiptIds.push(id);
      const plan = { reversals: [], allocations: allocations.map((entry) => ({ ...entry, receiptId: id })) };
      await appendPlan(store.tenantId, plan, before, before.invoices, before.depositPortions, operationId, recordedAt, result, writes, { reason: 'reallocation' }, { id, customerId: customer });
      checks.push((state) => assertRemainders(state, new Set([`receipt:${id}`]), [{ funds: { kind: 'receipt', id }, amountCents: unapplied }]));
    });
  }
  async function applyFunds(operation: 'allocate-funds' | 'reallocate-funds', input: AvailableFundsPlan, expectedLedgerHash: string, requestId: string): Promise<SettlementResult> {
    const plan = normalizePlan(input), remainders = normalizeRemainders(input.unappliedAfter);
    if (operation === 'allocate-funds' && plan.reversals.length || !plan.allocations.length && !plan.reversals.length) throw new Error('Review explicit available-funds applications or allocation reversals.');
    return run(operation, { plan, unappliedAfter: remainders }, expectedLedgerHash, requestId, async (_tx, before, operationId, recordedAt, result, writes, checks) => {
      const affected = affectedFunds(before, plan);
      const customers = new Set(before.funds.filter((fund) => affected.has(refKey(fund.ref))).map((fund) => fund.fact.customerId));
      if (customers.size !== 1) throw new Error('An allocation plan must use original funds belonging to one customer and currency.');
      await appendPlan(store.tenantId, plan, before, before.invoices, before.depositPortions, operationId, recordedAt, result, writes);
      checks.push((state) => assertRemainders(state, affected, remainders));
    });
  }
  async function recordReturnedFunds(ref: FundsRef, input: RecordedInvoiceFunds, inputPlan: AvailableFundsPlan, expectedLedgerHash: string, requestId: string): Promise<SettlementResult> {
    if (ref.kind !== 'receipt' && ref.kind !== 'job_deposit') throw new Error('Identify the original received funds before recording their return.');
    const funds = await normalizeFunds(input, now()), sourceRef = { kind: ref.kind, id: text(ref.id, 80) }, plan = normalizePlan(inputPlan), remainders = normalizeRemainders(inputPlan.unappliedAfter);
    return run('record-returned-funds', { ref: sourceRef, funds, plan, unappliedAfter: remainders }, expectedLedgerHash, requestId, async (tx, before, operationId, recordedAt, result, writes, checks) => {
      const source = before.funds.find((entry) => refKey(entry.ref) === refKey(sourceRef));
      if (!source || funds.date < source.fact.date || funds.amountCents > source.netCents) throw new Error('This actual return exceeds or predates its original received funds.');
      const affected = affectedFunds(before, plan, [sourceRef]);
      if (affected.size !== 1 || !affected.has(refKey(sourceRef)) || sum(plan.reversals.map((entry) => entry.amountCents)) > funds.amountCents) throw new Error('A return plan can release only bounded applications of its original receipt.');
      if (await findFinancialReferenceInTransaction(tx, store.tenantId, funds)) throw new Error('This external return transaction is already recorded or reserved to other funds.');
      const id = crypto.randomUUID(), kind = sourceRef.kind === 'receipt' ? 'customer_refund' : 'job_deposit_refund', reference = await reserveFinancialReferenceInTransaction(tx, store.tenantId, kind, id, funds, recordedAt);
      const common = { id, transaction_key: reference.transactionKey, source: funds.source, transaction_reference: funds.transactionReference, evidence_reference: funds.evidenceReference, amount: centsToMajor(funds.amountCents), currency: 'USD', returned_on: funds.date, recorded_at: recordedAt, organization_id: store.tenantId };
      if (sourceRef.kind === 'receipt') writes.push({ table: 'customer_funds_refunds', row: { ...common, receipt_id: sourceRef.id, evidence_kind: 'owner_recorded', operation_receipt_id: operationId } });
      else writes.push({ table: 'job_deposit_refunds', row: { ...common, deposit_id: sourceRef.id } });
      result.refundIds.push(id);
      await appendPlan(store.tenantId, plan, before, before.invoices, before.depositPortions, operationId, recordedAt, result, writes, { reason: 'returned_funds', ...(sourceRef.kind === 'receipt' ? { receiptRefundId: id } : { depositRefundId: id }) });
      checks.push((state) => assertRemainders(state, affected, remainders));
    });
  }
  async function correctFundsEntry(target: FundsEntryTarget, expectedRevision: string | null, correction: FundsEntryCorrection, inputPlan: AvailableFundsPlan, expectedLedgerHash: string, requestId: string): Promise<SettlementResult> {
    const targetId = text(target.id, 80), reasonEvidence = text(correction.reasonEvidence), plan = normalizePlan(inputPlan), remainders = normalizeRemainders(inputPlan.unappliedAfter);
    if ((correction.replacement == null) === (correction.void !== true)) throw new Error('Review either corrected original facts or an explicit void-in-error.');
    const replacement = correction.replacement ? await normalizeFunds(correction.replacement, now()) : null;
    return run('correct-funds-entry', { target: { kind: target.kind, id: targetId }, expectedRevision, replacement, void: correction.void === true, reasonEvidence, plan, unappliedAfter: remainders }, expectedLedgerHash, requestId, async (tx, before, operationId, recordedAt, result, writes, checks) => {
      const original = before.facts.find((entry) => entry.kind === target.kind && entry.id === targetId);
      if (!original || original.revisionId !== expectedRevision) throw new Error('The original funds entry revision changed. Review its complete evidence again.');
      const originalReceipt = original.parentId === null ? original : before.facts.find((entry) => entry.kind === original.parentKind && entry.id === original.parentId)!;
      const sourceRef = refFor(originalReceipt), affected = affectedFunds(before, plan, [sourceRef]);
      if (before.funds.filter((fund) => affected.has(refKey(fund.ref))).some((fund) => fund.fact.customerId !== original.customerId)) throw new Error('A correction cannot silently transfer funds between customers.');
      const value: FinancialFactValue = replacement ?? { source: original.source, transactionReference: original.transactionReference, evidenceReference: original.evidenceReference, date: original.date, amountCents: 0 };
      await reserveFinancialReferenceInTransaction(tx, store.tenantId, original.kind, original.id, value, recordedAt);
      const id = crypto.randomUUID();
      writes.push({ table: 'customer_funds_corrections', row: { id, funds_kind: original.kind, funds_id: original.id, supersedes_correction_id: expectedRevision, mode: replacement ? 'replace' : 'void', corrected_source: value.source, corrected_transaction_reference: value.transactionReference, corrected_evidence_reference: value.evidenceReference, corrected_amount: centsToMajor(value.amountCents), corrected_on: value.date, reason_evidence: reasonEvidence, recorded_at: recordedAt, operation_receipt_id: operationId, organization_id: store.tenantId } });
      result.correctionIds.push(id);
      await appendPlan(store.tenantId, plan, before, before.invoices, before.depositPortions, operationId, recordedAt, result, writes);
      checks.push((state) => assertRemainders(state, affected, remainders));
    });
  }
  async function reconcileLegacyPayment(input: LegacyPaymentReviewInput, expectedLedgerHash: string, requestId: string): Promise<SettlementResult> {
    if (input.confirmed !== true || !['unverified', 'linked_funds', 'duplicate_claim', 'recorded_in_error'].includes(input.decision)) throw new Error('Confirm an explicit legacy payment review with its original evidence.');
    const clean = { ...input, payApplicationId: text(input.payApplicationId, 80), customerId: text(input.customerId, 80), evidenceReference: text(input.evidenceReference), fundsLinks: input.fundsLinks.map((link) => ({ kind: link.kind, id: text(link.id, 80), amountCents: cents(link.amountCents), stateHash: text(link.stateHash, 64) })) };
    return run('reconcile-legacy-payment', clean, expectedLedgerHash, requestId, async (tx, before, operationId, recordedAt, result, writes) => {
      const [row] = await tx.query<Row>('SELECT * FROM pay_applications WHERE id = $1 AND organization_id = $2', [clean.payApplicationId, store.tenantId]);
      if (!row || row.status !== 'paid' || row.currency !== 'USD' || await legacySnapshotHash(row) !== clean.expectedSnapshotHash) throw new Error('The original legacy paid claim changed or has no supported evidence snapshot.');
      if (!(await tx.query('SELECT id FROM clients WHERE id = $1 AND organization_id = $2', [clean.customerId, store.tenantId])).length) throw new Error('Review the original customer identity for this legacy claim.');
      const reviews = before.legacyReviews.filter((review) => review.payApplicationId === row.id), tip = reviews.find((review) => !reviews.some((other) => other.supersedesReviewId === review.id));
      if ((tip?.id ?? null) !== clean.supersedesReviewId) throw new Error('The latest legacy review changed. Review the original claim again.');
      if (clean.decision === 'linked_funds') {
        if (!clean.fundsLinks.length || new Set(clean.fundsLinks.map((link) => `${link.kind}:${link.id}`)).size !== clean.fundsLinks.length || sum(clean.fundsLinks.map((link) => link.amountCents)) !== money(row.amount_due)) throw new Error('Link exact original funds portions matching the historical claim amount.');
        for (const link of clean.fundsLinks) {
          const fund = before.funds.find((entry) => refKey(entry.ref) === `${link.kind}:${link.id}`);
          const alreadyLinked = sum(before.legacyReviews.filter((review) => review.current && review.id !== tip?.id).flatMap((review) => review.fundsLinks.filter((entry) => entry.kind === link.kind && entry.id === link.id).map((entry) => entry.amountCents)));
          if (!fund || fund.fact.customerId !== clean.customerId || fund.fact.stateHash !== link.stateHash || alreadyLinked + link.amountCents > fund.fact.amountCents) throw new Error('The legacy claim exceeds or conflicts with its identified original funds. Review duplicate claims separately.');
          assertLegacyFundsProject(fund, row.project_id);
        }
      } else if (clean.fundsLinks.length) throw new Error('An unverified, duplicate or erroneous claim creates no financial evidence links.');
      const id = crypto.randomUUID(), snapshot = JSON.stringify(legacySnapshot(row));
      writes.push({ table: 'legacy_payment_reconciliations', row: { id, pay_application_id: row.id, client_id: clean.customerId, currency: 'USD', source_snapshot_hash: clean.expectedSnapshotHash, source_snapshot_json: snapshot, decision: clean.decision, evidence_reference: clean.evidenceReference, funds_links_json: JSON.stringify(clean.fundsLinks), supersedes_review_id: clean.supersedesReviewId, recorded_at: recordedAt, operation_receipt_id: operationId, organization_id: store.tenantId } });
      result.legacyReviewIds.push(id);
    });
  }
  const invoiceFundsPort: InvoiceFundsPort = {
    async reviewStateHashInTransaction(tx, tenant) {
      if (tenant !== store.tenantId) throw new Error('The funds review belongs to another business.');
      return invoiceFundsReviewHashInTransaction(tx, tenant);
    },
    async depositStateInTransaction(tx, tenant) {
      if (tenant !== store.tenantId) throw new Error('The invoice funds transaction belongs to another business.');
      const facts = await readEffectiveFinancialFactsInTransaction(tx, tenant);
      return Promise.all(facts.filter((entry) => entry.kind === 'job_deposit').map(async (fact) => {
        const returns = facts.filter((entry) => entry.parentKind === 'job_deposit' && entry.parentId === fact.id);
        return { depositId: fact.id, projectId: fact.projectId!, customerId: fact.customerId, currency: 'USD' as const, netCents: fact.amountCents - sum(returns.map((entry) => entry.amountCents)), stateHash: await extrasHash(JSON.stringify([fact.stateHash, returns.map((entry) => entry.stateHash)])) };
      }));
    },
    async commitInvoiceChange(tx, tenant, change: InvoiceFundsChange) {
      if (tenant !== store.tenantId) throw new Error('The invoice change belongs to another business.');
      await lockLedger(tx, tenant);
      const plan = normalizePlan(change.plan), bound = await begin(tx, 'invoice-change', { ...change, plan }, `document:${text(change.operationId, 100)}`);
      if (bound.prior) return;
      if (!HASH.test(change.expectedFundsStateHash) || await invoiceFundsReviewHashInTransaction(tx, tenant) !== change.expectedFundsStateHash) throw new Error('The reviewed original funds or allocation history changed. Review the exact invoice and funds plan again.');
      await adoptLegacyFinancialReferencesInTransaction(tx, tenant);
      const before = await readState(store, tx, sources, { targets: change.beforeTargets, portions: change.beforeDepositPortions });
      const result = emptyResult(), writes: PlannedFact[] = [], reason = change.kind === 'credit' ? 'invoice_credit' : change.kind === 'replacement' ? 'replacement' : 'reallocation';
      await appendPlan(tenant, plan, before, change.afterTargets, change.afterDepositPortions, bound.id, bound.recordedAt, result, writes, { reason, ...((reason === 'invoice_credit' || reason === 'replacement') ? { invoiceChangeReference: change.operationId } : {}) });
      await persistOperation(tx, tenant, bound, result, writes);
      const completed = await readState(store, tx, sources, { targets: change.afterTargets, portions: change.afterDepositPortions });
      if (change.kind === 'issue' || change.kind === 'replacement') {
        const newIds = new Set(change.afterTargets.filter((target) => !change.beforeTargets.some((old) => old.versionId === target.versionId)).map((target) => target.versionId));
        for (const portion of change.afterDepositPortions.filter((entry) => newIds.has(entry.invoiceVersionId))) {
          if (sum(completed.allocations.filter((entry) => entry.depositPortionId === portion.portionId).map((entry) => entry.activeCents)) !== portion.amountCents) throw new Error('Issued printed deposits must apply their exact original funds in the same transaction.');
        }
      }
    },
  };
  return {
    read, recordReceipt,
    allocateAvailableFunds: (plan: AvailableFundsPlan, expectedLedgerHash: string, requestId: string) => applyFunds('allocate-funds', plan, expectedLedgerHash, requestId),
    reallocateFunds: (plan: AvailableFundsPlan, expectedLedgerHash: string, requestId: string) => applyFunds('reallocate-funds', plan, expectedLedgerHash, requestId),
    recordReturnedFunds, correctFundsEntry, reconcileLegacyPayment, invoiceFundsPort,
    readCustomerFunds: async (customerId: string) => {
      const state = await read(), funds = state.funds.filter((fund) => fund.fact.customerId === customerId), invoices = state.invoices.filter((invoice) => invoice.customerId === customerId);
      const allocations = state.allocations.filter((allocation) => invoices.some((invoice) => invoice.versionId === allocation.invoiceVersionId));
      return { ...state, funds, invoices, allocations, reversals: state.reversals.filter((reversal) => allocations.some((allocation) => allocation.id === reversal.allocationId)), depositPortions: state.depositPortions.filter((portion) => invoices.some((invoice) => invoice.versionId === portion.invoiceVersionId)), facts: state.facts.filter((fact) => fact.customerId === customerId), legacyReviews: state.legacyReviews.filter((review) => review.customerId === customerId), legacyClaims: state.legacyClaims.filter((claim) => claim.review?.customerId === customerId) };
    },
    legacySnapshot: async (payApplicationId: string) => { const [row] = await store.query<Row>('SELECT * FROM pay_applications WHERE id = $1 AND organization_id = $2', [payApplicationId, store.tenantId]); if (!row) throw new Error('This original legacy claim is unavailable.'); return { snapshot: legacySnapshot(row), hash: await legacySnapshotHash(row) }; },
  };
}
export type InvoiceSettlements = ReturnType<typeof createInvoiceSettlements>;
