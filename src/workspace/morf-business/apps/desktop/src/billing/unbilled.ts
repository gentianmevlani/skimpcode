/**
 * Finds the work that was done and not billed, from the records alone: deterministic SQL plus whole-cent arithmetic. The model is never
 * involved and nothing is estimated. Two kinds of item: a finished job whose contract is not fully billed ('final'), and a pay application
 * the owner recorded whose period has ended and that was never sent ('draft_ended').
 */
import type { LocalStore } from '../data/store-plan';
import { dollars, EMAIL_ADDRESS } from './invoice-draft';
import type { ApprovedChange, BillingClient, BillingProject, Cents, ContractBase, PayAppRef, UnbilledItem } from './types';

export type BillingStore = Pick<LocalStore, 'query' | 'tenantId'>;

const PROJECT_STATUSES = `('active','closeout','complete')`;

/** The SQL text run here, every query scoped to the business ($1). Money comes out as float8 dollars and is turned into cents in TS. */
export const UNBILLED_SQL = {
  projects: `SELECT p.id::text AS id, p.name, p.job_number, p.site_address, p.status, p.contract_value::float8 AS contract_value,
       c.id::text AS client_id, c.name AS client_name, c.contact_name, c.email_address
     FROM projects p LEFT JOIN clients c ON c.id = p.client_id AND c.organization_id = p.organization_id
     WHERE p.organization_id = $1 AND p.status IN ${PROJECT_STATUSES}`,
  payApps: `SELECT a.id::text AS id, a.project_id::text AS project_id, a.application_number, a.period_end_date::text AS period_end, a.status,
       a.work_completed_amount::float8 AS work, a.stored_materials_amount::float8 AS stored, a.retainage_amount::float8 AS retainage, a.amount_due::float8 AS due
     FROM pay_applications a JOIN projects p ON p.id = a.project_id AND p.organization_id = a.organization_id
     WHERE a.organization_id = $1 AND p.status IN ${PROJECT_STATUSES} ORDER BY a.period_end_date, a.application_number, a.id`,
  changes: `SELECT o.id::text AS id, o.project_id::text AS project_id, o.title, o.amount::float8 AS amount
     FROM change_orders o WHERE o.organization_id = $1 AND o.status = 'approved' AND o.project_id IS NOT NULL ORDER BY o.title, o.id`,
  wonBids: `SELECT b.id::text AS id, b.project_id::text AS project_id, b.title, b.bid_amount::float8 AS amount, b.due_date::text AS due_date
     FROM bids b WHERE b.organization_id = $1 AND b.status = 'won' AND b.project_id IS NOT NULL ORDER BY b.due_date, b.id`,
} as const;

const toCents = (v: number | string | null | undefined): Cents | null => (v === null || v === undefined ? null : Math.round(Number(v) * 100));
const sum = (values: readonly (Cents | null)[]): Cents => values.reduce<Cents>((s, v) => s + (v ?? 0), 0);

interface ProjectRow { id: string; name: string; job_number: string; site_address: string | null; status: string; contract_value: number | null; client_id: string | null; client_name: string | null; contact_name: string | null; email_address: string | null }
interface PayAppRow { id: string; project_id: string; application_number: string | null; period_end: string; status: string; work: number | null; stored: number | null; retainage: number | null; due: number | null }
interface ChangeRow { id: string; project_id: string; title: string; amount: number | null }
interface BidRow { id: string; project_id: string; title: string; amount: number | null; due_date: string | null }

function groupBy<T>(rows: readonly T[], key: (r: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const list = out.get(key(r));
    if (list) list.push(r); else out.set(key(r), [r]);
  }
  return out;
}

const refOf = (r: PayAppRow): PayAppRef => ({
  id: r.id, number: r.application_number, periodEnd: r.period_end, status: r.status,
  workCents: toCents(r.work), storedCents: toCents(r.stored), retainageCents: toCents(r.retainage), dueCents: toCents(r.due),
});

/** The customer as the item carries it: an email that is blank is missing, one that is not a single plain address is dropped (never guessed at). */
function clientOf(row: ProjectRow, missing: string[]): BillingClient | null {
  if (!row.client_id || !row.client_name) {
    missing.push('No customer on this job.');
    return null;
  }
  const raw = (row.email_address ?? '').trim();
  let email: string | null = raw;
  if (!raw) {
    missing.push(`No email for ${row.client_name} on record.`);
    email = null;
  } else if (!EMAIL_ADDRESS.test(raw)) {
    missing.push(`The email for ${row.client_name} doesn't look right: ${raw}.`);
    email = null;
  }
  return { id: row.client_id, name: row.client_name, contact: row.contact_name?.trim() || null, email };
}

export async function findUnbilled(store: BillingStore, today: string, options: { claimed?: ReadonlySet<string> } = {}): Promise<UnbilledItem[]> {
  const args = [store.tenantId];
  const [projects, payApps, changes, wonBids] = await Promise.all([
    store.query<ProjectRow>(UNBILLED_SQL.projects, args),
    store.query<PayAppRow>(UNBILLED_SQL.payApps, args),
    store.query<ChangeRow>(UNBILLED_SQL.changes, args),
    store.query<BidRow>(UNBILLED_SQL.wonBids, args),
  ]);
  const appsBy = groupBy(payApps, (r) => r.project_id);
  const changesBy = groupBy(changes, (r) => r.project_id);
  const bidsBy = groupBy(wonBids, (r) => r.project_id);
  const claimed = options.claimed ?? new Set<string>();
  const items: UnbilledItem[] = [];

  for (const row of projects) {
    const project: BillingProject = { id: row.id, name: row.name, number: row.job_number, status: row.status, address: row.site_address };
    const apps = (appsBy.get(row.id) ?? []).map(refOf);
    const heldOf = (list: readonly PayAppRef[]): Cents => sum(list.map((a) => a.retainageCents));

    // Progress the owner recorded and never sent. Morf never estimates progress: the invoice is that pay application as it stands.
    const settled = apps.filter((a) => a.status !== 'draft');
    for (const draft of apps) {
      if (draft.status !== 'draft' || draft.periodEnd > today || claimed.has(draft.id)) continue;
      const missing: string[] = [];
      if (draft.dueCents === null) missing.push(`Pay application ${draft.number ?? 'with no number'} has no amount due.`);
      items.push({
        kind: 'draft_ended', cover: `draft:${draft.id}`, project, client: clientOf(row, missing), base: null, changes: [], payApps: apps, draft,
        contractCents: null, billedCents: sum(settled.map((a) => a.workCents)), retainageHeldCents: heldOf(settled),
        workCents: draft.workCents, dueCents: draft.dueCents, missing, notes: [],
      });
    }

    if (row.status !== 'closeout' && row.status !== 'complete') continue;
    const missing: string[] = [];
    const notes: string[] = [];
    const bids = bidsBy.get(row.id) ?? [];
    const contractValue = toCents(row.contract_value);
    let base: ContractBase | null = null;
    if (bids.length === 1 && toCents(bids[0]!.amount) !== null) {
      const bid = bids[0]!;
      base = { from: 'bid', id: bid.id, label: bid.title, cents: toCents(bid.amount)! };
      if (contractValue !== null && contractValue !== base.cents) notes.push(`The won bid says ${dollars(base.cents)}; the job says ${dollars(contractValue)}. SkimpCode used the bid.`);
    } else if (bids.length >= 2) {
      missing.push(`${bids.length} won bids point at ${project.name}, so SkimpCode can't tell which one is the contract.`);
    } else if (bids.length === 1) {
      missing.push(`The won bid on ${project.name} has no amount, so SkimpCode can't tell what is left to bill.`);
    } else if (contractValue !== null) {
      base = { from: 'contract', id: project.id, label: project.name, cents: contractValue };
      notes.push('No won bid on record, so SkimpCode used the contract value on the job.');
    } else {
      missing.push(`${project.name} has no won bid and no contract value, so SkimpCode can't tell what is left to bill.`);
    }

    const approved: ApprovedChange[] = (changesBy.get(row.id) ?? []).map((c) => ({ id: c.id, title: c.title, cents: toCents(c.amount) ?? 0 }));
    const billedCents = sum(apps.map((a) => a.workCents));
    const retainageHeldCents = heldOf(apps);
    for (const a of apps) if (a.workCents === null) missing.push(`Pay application ${a.number ?? 'with no number'} has no amount of work completed.`);
    const complete = base !== null && !apps.some((a) => a.workCents === null);
    const contractCents = base ? base.cents + sum(approved.map((c) => c.cents)) : null;
    const workCents = complete && contractCents !== null ? contractCents - billedCents : null;
    // The final bill releases the retainage held back on the earlier ones, so it is added to what is left of the work.
    const dueCents = workCents === null ? null : workCents + retainageHeldCents;
    if (dueCents !== null && dueCents <= 0) continue;
    items.push({
      kind: 'final', cover: `final:${contractCents}:${billedCents}:${retainageHeldCents}`, project, client: clientOf(row, missing), base, changes: approved, payApps: apps,
      draft: null, contractCents, billedCents, retainageHeldCents, workCents, dueCents, missing, notes,
    });
  }

  return items.sort((a, b) => {
    if (a.dueCents === null || b.dueCents === null) {
      if (a.dueCents !== b.dueCents) return a.dueCents === null ? 1 : -1;
    } else if (a.dueCents !== b.dueCents) return b.dueCents - a.dueCents;
    return a.project.number.localeCompare(b.project.number) || a.cover.localeCompare(b.cover);
  });
}
