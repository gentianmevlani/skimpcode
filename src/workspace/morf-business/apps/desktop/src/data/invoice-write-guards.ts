import type { WriteDelta } from './local-writer';
import type { LocalStore } from './store-plan';

/** Financial facts have reviewed, atomic operations; generic record edits cannot create that evidence. */
const FINANCIAL_ENTITIES = new Set([
  'InvoiceSource', 'InvoiceSourceBinding', 'InvoiceSourceDepositBudget', 'InvoiceSourceReview',
  'InvoiceDocument', 'InvoiceVersion', 'InvoiceItem', 'InvoiceDepositPortion', 'InvoiceCreditPortion',
  'InvoiceDepositRelease', 'InvoiceDebitPortion', 'InvoiceIssue', 'InvoiceReplacement',
  'InvoiceLifecycleEvent', 'InvoiceOperationReceipt', 'InvoiceSettlementOperationReceipt',
  'FinancialTransactionIdentity', 'CustomerFundsReceipt', 'CustomerFundsRefund', 'CustomerFundsCorrection',
  'InvoiceFundsAllocation', 'InvoiceFundsAllocationReversal', 'LegacyPaymentReconciliation',
]);

export function genericInvoiceWriteDeniedReason(delta: WriteDelta): string | null {
  if (FINANCIAL_ENTITIES.has(delta.entity)) return 'Invoice and funds records require their evidenced Invoices operation. Open Invoices to record this change.';
  if ((delta.entity === 'PayApplication' || delta.entity === 'Invoice') && delta.values.status === 'paid') return 'A paid status is not payment evidence. Open Invoices to record and allocate actual received funds.';
  return null;
}

type Sql = Pick<LocalStore, 'query'>;
const PROJECTIONS = {
  Bid: { table: 'bids', evidence: 'job_quote_versions', reference: 'bid_id' },
  PayApplication: { table: 'pay_applications', evidence: 'job_invoice_drafts', reference: 'pay_application_id' },
  ScheduleTask: { table: 'schedule_tasks', evidence: 'job_bookings', reference: 'schedule_task_id' },
} as const;
type Projection = keyof typeof PROJECTIONS;
const projectionFor = (delta: WriteDelta) => delta.op === 'update' && Object.hasOwn(PROJECTIONS, delta.entity) ? PROJECTIONS[delta.entity as Projection] : null;

export const isJobProjectionUpdate = (delta: WriteDelta): boolean => projectionFor(delta) !== null;

/** Native Jobs takes these after its common financial locks, before reading or creating evidence links. */
export async function lockJobProjectionRowsInTransaction(tx: Sql, tenant: string): Promise<void> {
  for (const { table } of Object.values(PROJECTIONS)) await tx.query(`SELECT id FROM ${table} WHERE organization_id=$1 ORDER BY id FOR UPDATE`, [tenant]);
}

async function evidenceCatalog(tx: Sql): Promise<'legacy' | 'jobs' | string> {
  const specs = Object.values(PROJECTIONS), names = specs.map((spec) => spec.evidence);
  const columns = await tx.query<{ table_name: string; table_kind: string; column_name: string | null; sql_type: string | null }>(`SELECT c.relname AS table_name,c.relkind AS table_kind,a.attname AS column_name,pg_catalog.format_type(a.atttypid,a.atttypmod) AS sql_type
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    LEFT JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
    WHERE n.nspname='public' AND c.relname=ANY($1::text[])`, [names]);
  const present = new Set(columns.map((column) => column.table_name));
  const [journal] = await tx.query<{ present: boolean }>("SELECT to_regclass('public.morf_store_schema_history') IS NOT NULL AS present");
  if (!journal?.present) return 'Projection updates require the checked business schema history.';
  const [checked] = await tx.query<{ schema_sql: string }>('SELECT schema_sql FROM morf_store_schema_history ORDER BY revision DESC LIMIT 1');
  if (!checked || typeof checked.schema_sql !== 'string') return 'Projection updates require the checked business schema history.';
  const declared = names.filter((name) => new RegExp(`\\bCREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(?:(?:"public"|public)\\.)?(?:"${name}"|${name})\\s*\\(`, 'i').test(checked.schema_sql));
  if (!present.size && !declared.length) return 'legacy';
  if (present.size !== specs.length || declared.length !== specs.length) return 'The evidenced Jobs schema is incomplete or differs from its checked history. Restore its reviewed schema before editing projections.';
  for (const spec of specs) {
    const own = columns.filter((column) => column.table_name === spec.evidence);
    if (own.some((column) => column.table_kind !== 'r' && column.table_kind !== 'p') || ['id', 'organization_id', spec.reference].some((name) => !own.some((column) => column.column_name === name && column.sql_type === 'uuid'))) return 'The evidenced Jobs projection schema has unsupported identity columns. Restore its reviewed schema before editing projections.';
  }
  return 'jobs';
}

/** The target row lock and evidence recheck must share the same transaction as the generic UPDATE. */
export async function evidencedJobProjectionDeniedReasonInTransaction(tx: Sql, tenant: string, delta: WriteDelta, storageTable: string): Promise<string | null> {
  const spec = projectionFor(delta);
  if (!spec) return null;
  if (storageTable !== spec.table || !delta.match?.id) return 'This projection update does not match its checked record identity.';
  const rows = await tx.query(`SELECT id FROM ${spec.table} WHERE id=$1 AND organization_id=$2 FOR UPDATE`, [delta.match.id, tenant]);
  if (!rows.length) return 'no matching row for this tenant';
  const catalog = await evidenceCatalog(tx);
  if (catalog === 'legacy') return null;
  if (catalog !== 'jobs') return catalog;
  const linked = await tx.query(`SELECT id FROM ${spec.evidence} WHERE ${spec.reference}=$1 AND organization_id=$2 LIMIT 1`, [delta.match.id, tenant]);
  return linked.length ? 'This record is an evidenced Jobs projection. Use its named Jobs or Invoices operation so the original quote, booking and billing history stay consistent.' : null;
}
