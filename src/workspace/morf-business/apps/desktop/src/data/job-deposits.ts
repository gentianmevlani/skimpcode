import type { LocalStore } from './store-plan';
import { extrasHash } from './extras-rules';
import { centsToMajor, majorToCents } from './money';
import { adoptLegacyFinancialReferencesInTransaction, findFinancialReferenceInTransaction, readEffectiveFinancialFactsInTransaction, reserveFinancialReferenceInTransaction, validateFinancialReferencesInTransaction } from './funds-references';
import { lockFinancialBusinessContextInTransaction } from './financial-locks';

type Sql = Pick<LocalStore, 'query'>;
type Row = Record<string, unknown> & { id: string };
export interface RecordedFunds {
  amountCents: number; source: string; transactionReference: string; evidenceReference: string; date: string; confirmed: boolean;
}
export interface DepositRefund {
  id: string; amountCents: number; source: string; transactionReference: string; evidenceReference: string; date: string;
}
export interface DepositReceipt extends DepositRefund {
  projectId: string; customerId: string; refundedCents: number; netCents: number; refunds: DepositRefund[];
}
export interface JobDeposits { receipts: DepositReceipt[]; totalCents: number; customerMatches: boolean }
export interface DepositAllocation {
  id: string; draftId: string; projectId: string; customerId: string; receiptId: string; amountCents: number;
  source: string; transactionReference: string; evidenceReference: string;
}
const text = (value: unknown, max: number): string => {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\p{Cc}\p{Cf}]/u.test(value)) throw new Error('A valid transaction source, reference and evidence reference are required.');
  const normalized = value.trim().normalize('NFKC');
  if (normalized.length > max) throw new Error('A valid transaction source, reference and evidence reference are required.');
  return normalized;
};
const day = (value: unknown) => value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
const positive = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) throw new Error('Record a positive amount in exact integer USD cents.');
  return value;
};
const storedPositive = (value: unknown) => positive(majorToCents(value));
const sum = (values: number[]) => {
  const total = values.reduce((prior, value) => prior + BigInt(value), 0n);
  const result = Number(total);
  if (!Number.isSafeInteger(result) || result < 0) throw new Error('The recorded deposit balance is outside supported precision.');
  return result;
};
export const schedulingDepositRequired = (amountCents: number, percent: number) => {
  if (!Number.isSafeInteger(amountCents) || amountCents < 0 || !Number.isInteger(percent) || percent < 0 || percent > 100) throw new Error('The scheduling deposit requirement is invalid.');
  return Number((BigInt(amountCents) * BigInt(percent) + 99n) / 100n);
};
export function normalizeRecordedFunds(input: RecordedFunds): RecordedFunds {
  const fields = ['amountCents', 'source', 'transactionReference', 'evidenceReference', 'date', 'confirmed'];
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== fields.length || !fields.every((key) => Object.hasOwn(input, key))) throw new Error('Recorded funds need an exact USD amount, source, transaction reference, evidence, date and confirmation.');
  if (input.confirmed !== true) throw new Error('Confirm that these funds were actually received or returned before recording them.');
  const date = input.date;
  const now = new Date(), today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date || date > today) throw new Error('Choose the actual receipt or refund date, no later than today.');
  return { amountCents: positive(input.amountCents), source: text(text(input.source, 120).toLocaleLowerCase('en-US'), 120), transactionReference: text(input.transactionReference, 200), evidenceReference: text(input.evidenceReference, 500), date, confirmed: true };
}
const transactionKey = (source: string, reference: string) => extrasHash(JSON.stringify([source, reference]));

const NATIVE_FUNDS_TABLES = ['invoice_sources', 'invoice_source_bindings', 'invoice_source_deposit_budgets', 'invoice_source_reviews', 'invoice_documents', 'invoice_versions', 'invoice_items', 'invoice_deposit_portions', 'invoice_credit_portions', 'invoice_deposit_releases', 'invoice_debit_portions', 'invoice_issues', 'invoice_replacements', 'invoice_lifecycle_events', 'invoice_operation_receipts', 'financial_transaction_identities', 'customer_funds_corrections', 'customer_funds_receipts', 'customer_funds_refunds', 'invoice_funds_allocations', 'invoice_funds_allocation_reversals', 'legacy_payment_reconciliations', 'invoice_settlement_operation_receipts'];
async function hasJobDepositTables(tx: Sql): Promise<boolean> {
  const tables = ['job_deposits', 'job_deposit_refunds', 'job_deposit_allocations'];
  const rows = await tx.query<{ table_name: string }>("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' AND table_name=ANY($1::text[])", [tables]);
  if (!rows.length) return false;
  if (rows.length !== tables.length) throw new Error('The saved deposit catalog is incomplete. Open a reviewed business schema before continuing.');
  return true;
}
/** An actual old catalog remains usable; a partially installed financial schema never silently falls back. */
export async function hasNativeJobFunds(tx: Sql): Promise<boolean> {
  const rows = await tx.query<{ table_name: string }>('SELECT table_name FROM information_schema.tables WHERE table_schema=\'public\' AND table_type=\'BASE TABLE\' AND table_name=ANY($1::text[])', [NATIVE_FUNDS_TABLES]);
  if (!rows.length) return false;
  if (rows.length !== NATIVE_FUNDS_TABLES.length) throw new Error('The native funds catalog is incomplete. Open a reviewed business schema before continuing.');
  return true;
}
/** Same order as native invoice/cash writes; the following projection locks protect evidenced source rows. */
export async function lockJobFundsInTransaction(tx: Sql, tenant: string): Promise<void> {
  await lockFinancialBusinessContextInTransaction(tx, tenant);
  const native = await hasNativeJobFunds(tx);
  const deposits = await hasJobDepositTables(tx);
  if (native && !deposits) throw new Error('The native funds catalog is missing its original deposit ledger.');
  const tables = deposits ? ['job_deposits', 'job_deposit_refunds'] : [];
  for (const table of [...tables, 'bids', 'pay_applications', 'schedule_tasks']) await tx.query(`SELECT id FROM ${table} WHERE organization_id=$1 ORDER BY id FOR UPDATE`, [tenant]);
}
/** Later funds must follow every saved fact and historical cutoff, even when a reviewed clock was ahead of wall time. */
export async function jobFundsCheckpointInTransaction(tx: Sql, tenant: string): Promise<string> {
  if (!await hasJobDepositTables(tx)) throw new Error('Deposit recording needs a reviewed schema upgrade.');
  const native = await hasNativeJobFunds(tx), tables = native ? ['job_deposits', 'job_deposit_refunds', 'customer_funds_receipts', 'customer_funds_refunds', 'customer_funds_corrections', 'invoice_settlement_operation_receipts'] : ['job_deposits', 'job_deposit_refunds'];
  const history = [...tables.map((table) => `SELECT recorded_at FROM ${table} WHERE organization_id=$1`), ...['job_bookings', 'job_invoice_drafts'].map((table) => `SELECT created_at AS recorded_at FROM ${table} WHERE organization_id=$1`)].join(' UNION ALL ');
  const [row] = await tx.query<{ checkpoint: string }>(`SELECT GREATEST(clock_timestamp(),COALESCE(MAX(recorded_at)+interval '1 microsecond',clock_timestamp()))::text AS checkpoint FROM (${history}) facts`, [tenant]);
  if (!row?.checkpoint || !Number.isFinite(Date.parse(row.checkpoint))) throw new Error('The financial recording checkpoint is invalid.');
  return row.checkpoint;
}

/** Receipt and refund references share one namespace, checked inside the serialized business transaction. */
async function financialReference(tx: Sql, tenant: string, input: RecordedFunds) {
  if (!await hasJobDepositTables(tx)) throw new Error('Deposit recording needs a reviewed schema upgrade.');
  const native = await hasNativeJobFunds(tx);
  if (native) await adoptLegacyFinancialReferencesInTransaction(tx, tenant);
  const key = await transactionKey(input.source, input.transactionReference);
  const deposits = await tx.query<Row>('SELECT * FROM job_deposits WHERE organization_id = $1 AND transaction_key = $2', [tenant, key]);
  const refunds = await tx.query<Row>('SELECT * FROM job_deposit_refunds WHERE organization_id = $1 AND transaction_key = $2', [tenant, key]);
  if (deposits.length && refunds.length) throw new Error('A transaction reference was recorded as both receipt and refund. Review its original evidence.');
  const reserved = native ? await findFinancialReferenceInTransaction(tx, tenant, input) : null;
  return { key, deposit: deposits[0], refund: refunds[0], reserved, native };
}
const sameFunds = (row: Row, input: RecordedFunds, dateColumn: string) => row.source === input.source && row.transaction_reference === input.transactionReference
  && row.evidence_reference === input.evidenceReference && storedPositive(row.amount) === input.amountCents && row.currency === 'USD' && day(row[dateColumn]) === input.date;

export async function insertJobDeposit(tx: Sql, tenant: string, projectId: string, customerId: string | null, input: RecordedFunds, eligible: boolean, availableCents: number): Promise<string> {
  const found = await financialReference(tx, tenant, input);
  if (found.reserved && (found.reserved.kind !== 'job_deposit' || !found.deposit || found.reserved.fundsId !== found.deposit.id)) throw new Error('This transaction reference is permanently reserved to original recorded funds. Use that entry or its explicit correction.');
  if (found.refund || found.deposit && !(found.deposit.project_id === projectId && found.deposit.client_id === customerId && sameFunds(found.deposit, input, 'received_on'))) throw new Error('This transaction reference belongs to different funds or work.');
  if (found.deposit) {
    if (found.native && (await readEffectiveFinancialFactsInTransaction(tx, tenant)).find((fact) => fact.kind === 'job_deposit' && fact.id === found.deposit!.id)?.revisionId) throw new Error('This original funds entry has corrections. Only its exact original operation can be replayed; use the current corrected entry for any new action.');
    return found.deposit.id;
  }
  if (!eligible || !customerId) throw new Error('New deposits need a current accepted quote, matching customer and no existing invoice draft.');
  if (input.amountCents > availableCents) throw new Error('This deposit exceeds the current quote balance. Review overpayments separately.');
  const depositId = crypto.randomUUID(), checkpoint = await jobFundsCheckpointInTransaction(tx, tenant);
  if (found.native) await reserveFinancialReferenceInTransaction(tx, tenant, 'job_deposit', depositId, input, checkpoint);
  await tx.query(`INSERT INTO job_deposits (id, transaction_key, project_id, client_id, source, transaction_reference, evidence_reference, amount, currency, received_on, recorded_at, organization_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'USD',$9,$10::timestamptz,$11)`, [depositId, found.key, projectId, customerId, input.source, input.transactionReference, input.evidenceReference, centsToMajor(input.amountCents), input.date, checkpoint, tenant]);
  return depositId;
}
export async function insertJobDepositRefund(tx: Sql, tenant: string, deposit: DepositReceipt | undefined, input: RecordedFunds): Promise<string> {
  if (!deposit) throw new Error('This deposit is not available for this job.');
  const found = await financialReference(tx, tenant, input);
  if (found.reserved && (found.reserved.kind !== 'job_deposit_refund' || !found.refund || found.reserved.fundsId !== found.refund.id)) throw new Error('This transaction reference is permanently reserved to original recorded funds. Use that entry or its explicit correction.');
  if (found.deposit || found.refund && !(found.refund.deposit_id === deposit.id && sameFunds(found.refund, input, 'returned_on'))) throw new Error('This transaction reference belongs to different funds or work.');
  if (found.refund) {
    if (found.native && (await readEffectiveFinancialFactsInTransaction(tx, tenant)).find((fact) => fact.kind === 'job_deposit_refund' && fact.id === found.refund!.id)?.revisionId) throw new Error('This original return has corrections. Only its exact original operation can be replayed; use the current corrected entry for any new action.');
    return found.refund.id;
  }
  if (input.date < deposit.date) throw new Error('A refund cannot precede its original receipt date.');
  if (input.amountCents > deposit.netCents) throw new Error('This refund exceeds the original deposit’s remaining funds.');
  if (found.native) {
    const [row] = await tx.query<{ amount: unknown }>(`SELECT COALESCE(SUM(a.amount-COALESCE((SELECT SUM(r.amount) FROM invoice_funds_allocation_reversals r WHERE r.allocation_id=a.id AND r.organization_id=a.organization_id),0)),0) AS amount FROM invoice_funds_allocations a WHERE a.deposit_id=$1 AND a.organization_id=$2`, [deposit.id, tenant]);
    const applied = majorToCents(row?.amount ?? '0');
    if (applied < 0 || input.amountCents > deposit.netCents - applied) throw new Error('These funds are applied to issued invoices. Use an explicit reviewed funds return and allocation reversal; Jobs will not reverse them automatically.');
  }
  const refundId = crypto.randomUUID(), checkpoint = await jobFundsCheckpointInTransaction(tx, tenant);
  if (found.native) await reserveFinancialReferenceInTransaction(tx, tenant, 'job_deposit_refund', refundId, input, checkpoint);
  await tx.query(`INSERT INTO job_deposit_refunds (id, transaction_key, deposit_id, source, transaction_reference, evidence_reference, amount, currency, returned_on, recorded_at, organization_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,'USD',$8,$9::timestamptz,$10)`, [refundId, found.key, deposit.id, input.source, input.transactionReference, input.evidenceReference, centsToMajor(input.amountCents), input.date, checkpoint, tenant]);
  return refundId;
}

/** Validate ledger semantics on ordinary reads and before restored data commits. */
export async function readJobDepositLedger(tx: Sql, tenant: string, recordedAtCutoff?: string): Promise<DepositReceipt[]> {
  if (recordedAtCutoff !== undefined && (typeof recordedAtCutoff !== 'string' || !Number.isFinite(Date.parse(recordedAtCutoff)))) throw new Error('The original deposit checkpoint is invalid.');
  const native = await hasNativeJobFunds(tx), depositsPresent = await hasJobDepositTables(tx);
  if (!depositsPresent) { if (native) throw new Error('The native funds catalog is missing its original deposit ledger.'); return []; }
  if (native) {
    const facts = await readEffectiveFinancialFactsInTransaction(tx, tenant, recordedAtCutoff);
    if (recordedAtCutoff === undefined) await validateFinancialReferencesInTransaction(tx, tenant, { allowUnregisteredLegacy: !facts.some((fact) => fact.corrections.length || fact.kind === 'customer_receipt' || fact.kind === 'customer_refund') });
    return facts.filter((fact) => fact.kind === 'job_deposit').map((fact) => {
      const refunds = facts.filter((refund) => refund.parentKind === 'job_deposit' && refund.parentId === fact.id).map((refund): DepositRefund => ({ id: refund.id, amountCents: refund.amountCents, source: refund.source, transactionReference: refund.transactionReference, evidenceReference: refund.evidenceReference, date: refund.date }));
      const refundedCents = sum(refunds.map((refund) => refund.amountCents));
      if (refundedCents > fact.amountCents) throw new Error('Saved deposit returns exceed current effective original funds.');
      return { id: fact.id, projectId: fact.projectId!, customerId: fact.customerId, amountCents: fact.amountCents, source: fact.source, transactionReference: fact.transactionReference, evidenceReference: fact.evidenceReference, date: fact.date, refundedCents, netCents: fact.amountCents - refundedCents, refunds };
    });
  }
  const bound = recordedAtCutoff === undefined ? '' : ' AND recorded_at<=$2::timestamptz', params = recordedAtCutoff === undefined ? [tenant] : [tenant, recordedAtCutoff];
  const deposits = await tx.query<Row>(`SELECT * FROM job_deposits WHERE organization_id=$1${bound} ORDER BY recorded_at,id`, params);
  const refunds = await tx.query<Row>(`SELECT * FROM job_deposit_refunds WHERE organization_id=$1${bound} ORDER BY recorded_at,id`, params);
  const depositIds = new Set(deposits.map((row) => row.id)), refundsByDeposit = new Map<string, Row[]>();
  for (const refund of refunds) {
    const id = String(refund.deposit_id), group = refundsByDeposit.get(id) ?? [];
    group.push(refund); refundsByDeposit.set(id, group);
  }
  const seen = new Set<string>();
  for (const row of [...deposits, ...refunds]) {
    const source = text(row.source, 120).toLocaleLowerCase('en-US'), reference = text(row.transaction_reference, 200);
    if (source !== row.source || reference !== row.transaction_reference || row.currency !== 'USD' || row.transaction_key !== await transactionKey(source, reference) || seen.has(String(row.transaction_key))) throw new Error('The saved deposit ledger has conflicting transaction identity or currency. Restore reviewed records.');
    text(row.evidence_reference, 500); storedPositive(row.amount); seen.add(String(row.transaction_key));
    if (Object.hasOwn(row, 'deposit_id') && !depositIds.has(String(row.deposit_id))) throw new Error('A deposit refund has an unresolved receipt identity.');
  }
  return deposits.map((row) => {
    const returned = (refundsByDeposit.get(row.id) ?? []).map((refund): DepositRefund => ({ id: refund.id, amountCents: storedPositive(refund.amount), source: String(refund.source), transactionReference: String(refund.transaction_reference), evidenceReference: String(refund.evidence_reference), date: day(refund.returned_on) }));
    if (returned.some((refund) => refund.date < day(row.received_on))) throw new Error('A saved refund precedes its original receipt date.');
    const amountCents = storedPositive(row.amount), refundedCents = sum(returned.map((refund) => refund.amountCents));
    if (refundedCents > amountCents) throw new Error('Saved deposit refunds exceed the original receipt. Restore reviewed records.');
    return { id: row.id, projectId: String(row.project_id), customerId: String(row.client_id), amountCents, refundedCents, netCents: amountCents - refundedCents, source: String(row.source), transactionReference: String(row.transaction_reference), evidenceReference: String(row.evidence_reference), date: day(row.received_on), refunds: returned };
  });
}
export function depositsForJob(ledger: DepositReceipt[], projectId: string, customerId: string | null): JobDeposits {
  const receipts = ledger.filter((row) => row.projectId === projectId);
  return { receipts, totalCents: sum(receipts.map((row) => row.netCents)), customerMatches: receipts.every((row) => row.netCents === 0 || row.customerId === customerId) };
}

export async function readDepositAllocations(tx: Sql, tenant: string): Promise<DepositAllocation[]> {
  const native = await hasNativeJobFunds(tx);
  if (!await hasJobDepositTables(tx)) { if (native) throw new Error('The native funds catalog is missing its original deposit ledger.'); return []; }
  if (native) await readJobDepositLedger(tx, tenant);
  const rows = await tx.query<Row>(`SELECT a.*, d.project_id AS draft_project, d.created_at::text AS draft_created_at_exact, r.project_id AS receipt_project, r.client_id, r.source, r.transaction_reference, r.evidence_reference,
    r.amount AS received_amount, r.currency, r.recorded_at <= d.created_at AS receipt_precedes_draft,
    (SELECT COALESCE(SUM(f.amount), 0) FROM job_deposit_refunds f WHERE f.organization_id = a.organization_id AND f.deposit_id = r.id AND f.recorded_at <= d.created_at) AS refunded_before_draft
    FROM job_deposit_allocations a LEFT JOIN job_deposits r ON r.id = a.deposit_id AND r.organization_id = a.organization_id
    LEFT JOIN job_invoice_drafts d ON d.id = a.draft_id AND d.organization_id = a.organization_id WHERE a.organization_id = $1 ORDER BY a.id`, [tenant]);
  const checkpoints = new Map<string, Promise<DepositReceipt[]>>();
  return Promise.all(rows.map(async (row) => {
    if (native) {
      const checkpoint = String(row.draft_created_at_exact);
      let history = checkpoints.get(checkpoint);
      if (!history) { history = readJobDepositLedger(tx, tenant, checkpoint); checkpoints.set(checkpoint, history); }
      const receipt = (await history).find((candidate) => candidate.id === row.deposit_id), amount = storedPositive(row.amount);
      if (!row.receipt_precedes_draft || !receipt || receipt.projectId !== row.draft_project || receipt.customerId !== row.client_id || row.currency !== 'USD' || receipt.netCents !== amount) throw new Error('A saved deposit allocation does not match its original effective receipt and refund history at draft creation.');
      return { id: row.id, draftId: String(row.draft_id), projectId: receipt.projectId, customerId: receipt.customerId, receiptId: receipt.id, amountCents: amount, source: receipt.source, transactionReference: receipt.transactionReference, evidenceReference: receipt.evidenceReference };
    }
    const amount = storedPositive(row.amount), received = storedPositive(row.received_amount), refunded = majorToCents(row.refunded_before_draft);
    if (!row.receipt_precedes_draft || row.draft_project !== row.receipt_project || row.currency !== 'USD' || refunded < 0 || amount !== received - refunded) throw new Error('A saved deposit allocation does not match its original receipt and refund history.');
    return { id: row.id, draftId: String(row.draft_id), projectId: String(row.draft_project), customerId: String(row.client_id), receiptId: String(row.deposit_id), amountCents: amount, source: String(row.source), transactionReference: String(row.transaction_reference), evidenceReference: String(row.evidence_reference) };
  }));
}
export function originalDepositAllocations(all: DepositAllocation[], draftId: string, projectId: string, customerId: string, appliedCents: number): DepositAllocation[] {
  const rows = all.filter((row) => row.draftId === draftId);
  if (rows.some((row) => row.projectId !== projectId || row.customerId !== customerId) || sum(rows.map((row) => row.amountCents)) !== appliedCents) throw new Error('The saved invoice deposit total does not match its original allocations.');
  return rows;
}
export async function allocateJobDeposits(tx: Sql, tenant: string, draftId: string, deposits: JobDeposits) {
  for (const receipt of deposits.receipts.filter((row) => row.netCents > 0)) {
    await tx.query('INSERT INTO job_deposit_allocations (id, deposit_id, draft_id, amount, organization_id) VALUES (gen_random_uuid(), $1, $2, $3, $4)', [receipt.id, draftId, centsToMajor(receipt.netCents), tenant]);
  }
}
