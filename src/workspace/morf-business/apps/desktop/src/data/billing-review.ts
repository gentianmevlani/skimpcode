import type { StripeChargeReview } from '../../shared/connected-apps';
import { STRIPE_CHARGE_ID } from '../../shared/connected-apps';
import type { InvoiceSettlementState, InvoiceSettlements } from './invoice-settlements';
import { majorToCents } from './money';
import type { LocalStore } from './store-plan';

type Sql = Pick<LocalStore, 'query' | 'tenantId'>;
export interface SyncedStripeCharge { id: string; date: string; amountCents: number }
export type VerifiedStripeCharge = Extract<StripeChargeReview, { ok: true }>;
export interface OpenBillingInvoice {
  id: string;
  number: string;
  customerId: string;
  customer: string;
  email: string | null;
  dueOn: string;
  outstandingCents: number;
  projects: { id: string; name: string; availableCents: number }[];
}

/** Only existing, source-attributed Stripe records can enter payment review. */
export async function readSyncedStripeCharges(store: Sql, limit: number): Promise<SyncedStripeCharge[]> {
  const rows = await store.query<{ charge_id: string; date: string; amount: string }>(`
    SELECT source.charge_id, o.order_date::text AS date, o.total_amount::text AS amount
    FROM sales_orders o
    CROSS JOIN LATERAL (
      SELECT e.source_ref->>'externalId' AS charge_id
      FROM morf_events e
      WHERE e.entity = 'sales_orders' AND e.record_id = o.id::text AND e.source = 'app'
        AND e.source_ref->>'app' = 'stripe' AND e.source_ref->>'externalId' ~ '^ch_[a-zA-Z0-9]{1,100}$'
      ORDER BY e.id DESC LIMIT 1
    ) source
    WHERE o.organization_id = $1 AND o.channel = 'stripe' AND o.currency = 'USD' AND o.status = 'paid' AND o.total_amount > 0
      AND NOT EXISTS (
        SELECT 1 FROM financial_transaction_identities f WHERE f.organization_id = o.organization_id
          AND f.source = 'stripe' AND f.transaction_reference = source.charge_id
      )
    ORDER BY o.order_date DESC, source.charge_id LIMIT $2
  `, [store.tenantId, limit]);
  return rows.filter((row) => STRIPE_CHARGE_ID.test(row.charge_id))
    .map((row) => ({ id: row.charge_id, date: row.date, amountCents: majorToCents(row.amount) }));
}

export async function readOpenBillingInvoices(store: Sql, state: InvoiceSettlementState): Promise<OpenBillingInvoice[]> {
  const open = state.invoices.filter((item) => item.outstandingCents > 0);
  if (!open.length) return [];
  const [documents, projects] = await Promise.all([
    store.query<{ id: string; number: string; customer: string; email: string | null; due_on: string }>(`
      SELECT v.id, d.document_number AS number, c.name AS customer, c.email_address AS email, v.payload_json::jsonb->>'dueOn' AS due_on
      FROM invoice_versions v JOIN invoice_documents d ON d.id = v.invoice_document_id AND d.organization_id = v.organization_id
      JOIN clients c ON c.id = d.client_id AND c.organization_id = d.organization_id
      WHERE v.organization_id = $1 AND v.id = ANY($2::uuid[])
    `, [store.tenantId, open.map((entry) => entry.versionId)]),
    store.query<{ id: string; name: string }>('SELECT id, name FROM projects WHERE organization_id = $1', [store.tenantId]),
  ]);
  const documentById = new Map(documents.map((row) => [row.id, row]));
  const projectById = new Map(projects.map((row) => [row.id, row.name]));
  const applied = new Map<string, number>();
  for (const entry of state.allocations) {
    const key = `${entry.invoiceVersionId}:${entry.projectId}`;
    applied.set(key, (applied.get(key) ?? 0) + entry.activeCents);
  }
  return open.flatMap((item) => {
    const document = documentById.get(item.versionId);
    if (!document) return [];
    const gross = new Map<string, number>();
    if (item.eligible && !item.hold) for (const part of item.projectPortions) {
      gross.set(part.projectId, (gross.get(part.projectId) ?? 0) + part.activeGrossCents);
    }
    return [{
      id: item.versionId, number: document.number, customerId: item.customerId, customer: document.customer, email: document.email,
      dueOn: document.due_on, outstandingCents: item.outstandingCents,
      projects: [...gross].flatMap(([id, cents]) => {
        const availableCents = cents - (applied.get(`${item.versionId}:${id}`) ?? 0);
        return availableCents > 0 ? [{ id, name: projectById.get(id) ?? id, availableCents }] : [];
      }).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    }];
  }).sort((a, b) => a.customer.localeCompare(b.customer) || a.number.localeCompare(b.number));
}

const emailKey = (value: string | null) => value?.trim().toLowerCase() || null;
export function suggestStripeInvoice(charge: VerifiedStripeCharge, invoices: readonly OpenBillingInvoice[]): string {
  const email = emailKey(charge.email);
  if (!email) return '';
  const matches = invoices.filter((invoice) => invoice.projects.length && emailKey(invoice.email) === email);
  const exact = matches.filter((invoice) => invoice.outstandingCents === charge.amountCents);
  return exact.length === 1 ? exact[0]!.id : matches.length === 1 ? matches[0]!.id : '';
}

export function planStripeAllocation(charge: VerifiedStripeCharge, invoice: OpenBillingInvoice) {
  let remaining = Math.min(charge.amountCents, invoice.outstandingCents);
  const evidenceReference = `Stripe charge ${charge.id}`;
  const allocations = invoice.projects.flatMap((project) => {
    const amountCents = Math.min(remaining, project.availableCents);
    remaining -= amountCents;
    return amountCents > 0 ? [{ invoiceVersionId: invoice.id, projectId: project.id, amountCents, evidenceReference }] : [];
  });
  return { allocations, unappliedCents: charge.amountCents - allocations.reduce((sum, item) => sum + item.amountCents, 0), evidenceReference };
}

export async function confirmStripeAllocation(
  settlements: InvoiceSettlements, verify: (id: string) => Promise<StripeChargeReview>,
  review: { charge: VerifiedStripeCharge; invoice: OpenBillingInvoice; receivedOn: string; stateHash: string; requestId: string },
) {
  const { charge, invoice } = review;
  const current = await verify(charge.id);
  if (!current.ok) throw new Error(current.message);
  if (current.id !== charge.id || current.amountCents !== charge.amountCents || current.email !== charge.email || current.date !== charge.date) {
    throw new Error('Stripe changed this charge. Reopen it and review the current payment.');
  }
  const { allocations, unappliedCents, evidenceReference } = planStripeAllocation(charge, invoice);
  if (!allocations.length) throw new Error('Choose an open invoice before applying this payment.');
  return settlements.recordReceipt(invoice.customerId, {
    amountCents: charge.amountCents, source: 'stripe', transactionReference: charge.id, evidenceReference, date: review.receivedOn, confirmed: true,
  }, allocations, unappliedCents, review.stateHash, review.requestId);
}
