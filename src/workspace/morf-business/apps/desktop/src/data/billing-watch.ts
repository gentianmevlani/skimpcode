import { localDay } from '../../shared/slip-read';
import { addLocalDays } from '../outcomes/ledger';
import { readOpenBillingInvoices } from './billing-review';
import type { InvoiceSettlements } from './invoice-settlements';
import type { WriteAuthorizer } from './local-writer';
import { trackWrites, uuidFrom } from './record-log';
import type { LocalStore } from './store-plan';

export const BILLING_WATCH_KINDS = ['completed_uninvoiced', 'overdue_invoice'] as const;
export type BillingWatchKind = typeof BILLING_WATCH_KINDS[number];
export interface BillingWatchInput { kind: BillingWatchKind; days: number }
export interface BillingWatchRule extends BillingWatchInput { enabled: boolean }
export interface BillingWatchAlert { id: string; kind: BillingWatchKind; label: string; date: string; evidence: string; amountCents?: number }

export const BILLING_WATCH_LABEL: Record<BillingWatchKind, string> = {
  completed_uninvoiced: 'Completed jobs without an issued invoice',
  overdue_invoice: 'Invoices still unpaid after the due date',
};

const NUMBERS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
export const validBillingDays = (days: number) => Number.isInteger(days) && days >= 1 && days <= 365;

export function parseBillingWatch(text: string): BillingWatchInput | null {
  const completion = /^(?:flag|watch for) (?:jobs? (?:completed|finished)|(?:completed|finished) jobs?) (?:after )?(\d{1,3}|[a-z]+) days?(?: ago)? (?:with no|without (?:an? )?)\s*invoice$/;
  const overdue = /^(?:flag|watch for) (?:unpaid |open )?invoices? (?:after |that are )?(\d{1,3}|[a-z]+) days? (?:past due|overdue|after (?:the )?due date)$/;
  const doneMatch = completion.exec(text);
  const match = doneMatch ?? overdue.exec(text);
  if (!match) return null;
  const token = match[1]!;
  const days = /^\d+$/.test(token) ? Number(token) : token === 'thirty' ? 30 : NUMBERS.indexOf(token);
  return validBillingDays(days) ? { kind: doneMatch ? 'completed_uninvoiced' : 'overdue_invoice', days } : null;
}

export async function readBillingWatchRules(store: LocalStore): Promise<BillingWatchRule[]> {
  return store.query<BillingWatchRule>('SELECT kind, days, enabled FROM billing_watch_rules WHERE organization_id = $1 ORDER BY kind', [store.tenantId]);
}

export async function saveBillingWatchRule(store: LocalStore, authorize: WriteAuthorizer, rule: BillingWatchRule): Promise<void> {
  if (!BILLING_WATCH_KINDS.includes(rule.kind) || !validBillingDays(rule.days) || typeof rule.enabled !== 'boolean') {
    throw new Error('Choose a billing rule and enter 1 to 365 days.');
  }
  const tenantId = store.tenantId;
  const verdict = await authorize({ entity: 'BusinessRoutineOperation', op: 'insert', values: { operation: 'save-billing-watch', ...rule } }, { tenantId });
  if (!verdict.allowed) throw new Error(verdict.reason ?? 'You do not have permission to save this billing rule.');
  const id = await uuidFrom(tenantId, 'billing-watch', rule.kind);
  await trackWrites(store, [{ table: 'billing_watch_rules', ids: [id] }], {
    origin: () => ({ source: 'typed', ref: {} }), scope: crypto.randomUUID(),
  }, (tx) => tx.query(`INSERT INTO billing_watch_rules (id, kind, days, enabled, organization_id)
    VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (id) DO UPDATE SET days = EXCLUDED.days, enabled = EXCLUDED.enabled
    WHERE billing_watch_rules.organization_id = EXCLUDED.organization_id`, [id, rule.kind, rule.days, rule.enabled, tenantId]));
}

async function completedWithoutInvoice(store: LocalStore, cutoff: string): Promise<BillingWatchAlert[]> {
  const rows = await store.query<{ id: string; name: string; job_number: string; completed_at: Date | string; evidence_reference: string }>(`
    SELECT p.id, p.name, p.job_number, c.completed_at, c.evidence_reference
    FROM job_completions c JOIN projects p ON p.id = c.project_id AND p.organization_id = c.organization_id
    WHERE c.organization_id = $1 AND p.status IN ('closeout', 'complete')
      AND NOT EXISTS (
        SELECT 1 FROM job_invoice_drafts d
        LEFT JOIN pay_applications a ON a.id = d.pay_application_id AND a.organization_id = d.organization_id
        WHERE d.completion_id = c.id AND d.organization_id = c.organization_id
        AND (a.status IN ('submitted', 'approved', 'paid') OR EXISTS (
          SELECT 1 FROM invoice_sources s
          JOIN invoice_items i ON i.invoice_source_id = s.id AND i.organization_id = s.organization_id
          JOIN invoice_issues issue ON issue.invoice_version_id = i.invoice_version_id AND issue.organization_id = i.organization_id
          WHERE s.source_kind = 'job' AND s.source_draft_id = d.id AND s.organization_id = d.organization_id
        ))
      )
    ORDER BY c.completed_at, p.id
  `, [store.tenantId]);
  return rows.flatMap((row) => {
    const date = localDay(row.completed_at instanceof Date ? row.completed_at.toISOString() : row.completed_at);
    return date && date <= cutoff
      ? [{ id: row.id, kind: 'completed_uninvoiced', label: `${row.job_number} · ${row.name}`, date, evidence: row.evidence_reference }]
      : [];
  });
}

export async function readBillingWatchAlerts(store: LocalStore, settlements: InvoiceSettlements, rules: readonly BillingWatchRule[], now = new Date()): Promise<BillingWatchAlert[]> {
  const groups = await Promise.all(rules.filter((rule) => rule.enabled && validBillingDays(rule.days)).map(async (rule): Promise<BillingWatchAlert[]> => {
    const cutoff = localDay(addLocalDays(now, -rule.days).toISOString());
    if (rule.kind === 'completed_uninvoiced') return completedWithoutInvoice(store, cutoff);
    const invoices = await readOpenBillingInvoices(store, await settlements.read());
    return invoices.filter((invoice) => invoice.dueOn && invoice.dueOn <= cutoff).map((invoice) => ({
      id: invoice.id, kind: rule.kind, label: `${invoice.number} · ${invoice.customer}`, date: invoice.dueOn,
      amountCents: invoice.outstandingCents, evidence: 'Issued invoice balance',
    }));
  }));
  return groups.flat().sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}
