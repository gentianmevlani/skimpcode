/**
 * The proof behind "work done, not billed": the records the amount is made of, worked out by this file's own per-record SQL (a second
 * route that does not reuse the item's sums), so the rows can be added up again and checked against the figure the card shows.
 * Stored with the other answer proofs, under a key the card knows (unbilledProofKey).
 */
import { buildProof, saveProof, type Proof, type ProofBasis, type ProofRow, type ProofStore } from '../answers/proof';
import type { BillingStore } from './unbilled';
import type { BillingAction, UnbilledItem, UnbilledKind } from './types';

export const unbilledProofKey = (projectId: string, kind: UnbilledKind, payAppId?: string): string =>
  kind === 'final' ? `billing:${projectId}:final` : `billing:${projectId}:${payAppId ?? ''}`;

const toCents = (v: number | string | null | undefined): number => Math.round(Number(v ?? 0) * 100);

const SQL = {
  bid: `SELECT b.id::text AS id, b.title, b.due_date::text AS date, b.bid_amount::float8 AS amount FROM bids b WHERE b.organization_id = $1 AND b.id = $2`,
  contract: `SELECT p.id::text AS id, p.name AS title, p.start_date::text AS date, p.contract_value::float8 AS amount FROM projects p WHERE p.organization_id = $1 AND p.id = $2`,
  changes: `SELECT o.id::text AS id, o.title, o.amount::float8 AS amount FROM change_orders o WHERE o.organization_id = $1 AND o.project_id = $2 AND o.status = 'approved' ORDER BY o.title, o.id`,
  // $3 is the invoice's own pay application once Morf has prepared it (null before): it is what the rows are the proof for, not part of them.
  billed: `SELECT a.id::text AS id, a.application_number AS title, a.period_end_date::text AS date, a.work_completed_amount::float8 AS work, a.retainage_amount::float8 AS retainage
     FROM pay_applications a WHERE a.organization_id = $1 AND a.project_id = $2 AND ($3::uuid IS NULL OR a.id <> $3::uuid) ORDER BY a.period_end_date, a.application_number, a.id`,
  draft: `SELECT a.id::text AS id, a.application_number AS title, a.period_end_date::text AS date, a.amount_due::float8 AS amount FROM pay_applications a WHERE a.organization_id = $1 AND a.id = $2`,
} as const;

interface Raw { id: string; title: string | null; date: string | null; amount: number | null }
interface BilledRaw { id: string; title: string | null; date: string | null; work: number | null; retainage: number | null }

/** What a proof is worked out from: a bill Morf found, or the invoice it prepared from one (whose own pay application is then left out). */
interface BasisSource {
  readonly kind: UnbilledKind;
  readonly project: { readonly id: string; readonly name: string };
  readonly base: { readonly from: 'bid' | 'contract'; readonly id: string } | null;
  readonly draftId: string | null;
  readonly dueCents: number | null;
  readonly missing: readonly string[];
  readonly own: string | null;
}

export function unbilledBasis(store: BillingStore, item: UnbilledItem): Promise<ProofBasis> {
  return basisOf(store, { kind: item.kind, project: item.project, base: item.base, draftId: item.draft?.id ?? null, dueCents: item.dueCents, missing: item.missing, own: null });
}

/**
 * The proof behind an invoice Morf already prepared, worked out again from the records as they are now: the same rows as when the bill was
 * found, less the invoice's own pay application, so the loop's own steps never make its proof look out of date, and a real change to the job
 * (another pay application, a new change order) shows as rows that no longer add up to what the invoice asks for.
 */
export function invoiceBasis(store: BillingStore, action: BillingAction): Promise<ProofBasis> {
  const line = action.draft.lines.find((l) => l.id !== null && (l.entity === 'bids' || l.entity === 'projects'));
  const base = action.kind === 'final' && line ? { from: line.entity === 'bids' ? 'bid' as const : 'contract' as const, id: line.id! } : null;
  return basisOf(store, {
    kind: action.kind, project: { id: action.projectId, name: action.draft.project.name }, base,
    draftId: action.kind === 'draft_ended' ? action.payApplicationId : null, dueCents: action.dueCents, missing: action.draft.missing,
    own: action.kind === 'final' ? action.payApplicationId : null,
  });
}

async function basisOf(store: BillingStore, item: BasisSource): Promise<ProofBasis> {
  const tenant = store.tenantId;
  const entities = ['projects', 'bids', 'change_orders', 'pay_applications', 'clients'];
  const dueCents = item.dueCents;
  const figure = { label: 'Not billed yet', value: (dueCents ?? 0) / 100, unit: 'money' as const };
  const missing = dueCents === null ? item.missing[0] ?? `SkimpCode can't work out the amount for ${item.project.name}.` : undefined;
  const rows: ProofRow[] = [];

  if (item.kind === 'draft_ended') {
    const [r] = await store.query<Raw>(SQL.draft, [tenant, item.draftId!]);
    if (r) rows.push({ entity: 'pay_applications', id: r.id, label: `Pay application ${r.title ?? 'with no number'}, work to ${r.date}`, date: r.date, amount: r.amount });
    return { queryId: 'proof.billing.draft', sql: SQL.draft, entities, figure, rows, ...(missing ? { missing } : {}) };
  }

  if (item.base?.from === 'bid') {
    const [r] = await store.query<Raw>(SQL.bid, [tenant, item.base.id]);
    if (r) rows.push({ entity: 'bids', id: r.id, label: `Won bid: ${r.title}`, date: r.date, amount: r.amount });
  } else if (item.base) {
    const [r] = await store.query<Raw>(SQL.contract, [tenant, item.project.id]);
    if (r) rows.push({ entity: 'projects', id: r.id, label: `Contract value: ${r.title}`, date: r.date, amount: r.amount });
  }
  for (const r of await store.query<Raw>(SQL.changes, [tenant, item.project.id])) {
    rows.push({ entity: 'change_orders', id: r.id, label: `Change order: ${r.title}`, date: null, amount: r.amount });
  }
  // What was billed counts against the amount, less the retainage held back on it: the final bill releases that retainage.
  for (const r of await store.query<BilledRaw>(SQL.billed, [tenant, item.project.id, item.own])) {
    rows.push({ entity: 'pay_applications', id: r.id, label: `Billed: ${r.title ?? 'no number'}`, date: r.date, amount: -(toCents(r.work) - toCents(r.retainage)) / 100 });
  }
  return {
    queryId: 'proof.billing.final', sql: `${SQL.bid}\n${SQL.contract}\n${SQL.changes}\n${SQL.billed}`, entities, figure, rows, ...(missing ? { missing } : {}),
  };
}

/** Works the proof out, stores it, and returns it. `cursor` is the record log's newest event from before the items were read. */
export async function proveUnbilled(store: ProofStore, item: UnbilledItem, now: Date, cursor?: number): Promise<Proof> {
  const basis = await unbilledBasis(store, item);
  const proof = await buildProof(store, {
    key: unbilledProofKey(item.project.id, item.kind, item.draft?.id),
    question: `Work done, not billed: ${item.project.name}`,
    plan: { kind: 'jobs', focus: { type: 'project', id: item.project.id, name: item.project.name } },
    now, empty: false, emptyReason: 'No records for this job.', basis, ...(cursor === undefined ? {} : { cursor }),
  });
  await saveProof(store, proof);
  return proof;
}

/** The invoice's proof, worked out now from the records (invoiceBasis) and stored under the same key as the bill it came from. */
export async function proveInvoice(store: ProofStore, action: BillingAction, now: Date): Promise<Proof> {
  const basis = await invoiceBasis(store, action);
  const proof = await buildProof(store, {
    key: unbilledProofKey(action.projectId, action.kind, action.kind === 'draft_ended' ? action.payApplicationId : undefined),
    question: `Invoice ${action.draft.number}: ${action.draft.project.name}`,
    plan: { kind: 'jobs', focus: { type: 'project', id: action.projectId, name: action.draft.project.name } },
    now, empty: false, emptyReason: 'No records for this job.', basis,
  });
  await saveProof(store, proof);
  return proof;
}
