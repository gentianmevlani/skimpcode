/**
 * The steps an invoice goes through once the owner taps "Prepare the invoice": drafted -> approved -> (handed to Mail, any number of times) ->
 * submitted -> confirmed. Each step is a record and an event; Morf never sends anything, the owner's finger is on every one.
 *
 * Idempotent on purpose: the action id is made from the job, the kind and what the bill covers (actionIdFor), and the pay application's id
 * is made from the action id, so a double tap or a retry makes exactly one pay application, one action row and no extra events. Each step
 * checks the step before it, and its UPDATE says WHERE state = <previous>, so two taps cannot both win. A step that touches a pay application
 * writes it first and the action second; both halves are idempotent, so a retry repairs a crash between them.
 * Events come from trackWrites (what was really written), source 'typed' because the owner did it. Inside trackWrites only tx is used.
 */
import { ymd } from '../answers/sample/plumbline';
import { BILLING_ACTIONS_TABLE } from '../data/billing-actions';
import type { WriteDelta, WriteMeta } from '../data/local-writer';
import { trackWrites, uuidFrom } from '../data/record-log';
import type { LocalStore } from '../data/store-plan';
import { registerInvoiceOutcome } from '../outcomes/ledger';
import { draftInvoice } from './invoice-draft';
import type { BillingAction, BillingState, InvoiceDraft, UnbilledItem, UnbilledKind } from './types';

export type ActionStore = Pick<LocalStore, 'query' | 'tenantId' | 'transaction'>;
export type Writer = (delta: WriteDelta, meta?: WriteMeta) => Promise<{ id: string; again?: boolean }>;
export type StepResult = { ok: true; action: BillingAction; again: boolean } | { ok: false; reason: string };

/** The idempotency key of the whole loop for one bill. */
export function actionIdFor(tenantId: string, item: Pick<UnbilledItem, 'kind' | 'cover' | 'project'>): Promise<string> {
  return uuidFrom(tenantId, 'billing', item.project.id, item.kind, item.cover);
}

interface ActionRow {
  id: string; kind: UnbilledKind; project_id: string; client_id: string | null; pay_application_id: string; state: BillingState; due_cents: number;
  draft: InvoiceDraft | string; drafted_at: Date | string; approved_at: Date | string | null; handed_at: Date | string | null; handed_count: number;
  submitted_at: Date | string | null; confirmed_at: Date | string | null;
}

const COLUMNS = 'id::text AS id, kind, project_id::text AS project_id, client_id::text AS client_id, pay_application_id::text AS pay_application_id, state, due_cents::float8 AS due_cents, draft, drafted_at, approved_at, handed_at, handed_count, submitted_at, confirmed_at';

const iso = (v: Date | string): string => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());
const isoOrNull = (v: Date | string | null): string | null => (v === null ? null : iso(v));

function actionOf(r: ActionRow): BillingAction {
  return {
    id: r.id, kind: r.kind, projectId: r.project_id, clientId: r.client_id, payApplicationId: r.pay_application_id, state: r.state,
    dueCents: Number(r.due_cents), draft: typeof r.draft === 'string' ? (JSON.parse(r.draft) as InvoiceDraft) : r.draft,
    draftedAt: iso(r.drafted_at), approvedAt: isoOrNull(r.approved_at), handedAt: isoOrNull(r.handed_at), handedCount: Number(r.handed_count),
    submittedAt: isoOrNull(r.submitted_at), confirmedAt: isoOrNull(r.confirmed_at),
  };
}

export async function readAction(store: Pick<LocalStore, 'query' | 'tenantId'>, id: string): Promise<BillingAction | null> {
  const rows = await store.query<ActionRow>(`SELECT ${COLUMNS} FROM ${BILLING_ACTIONS_TABLE} WHERE id = $1 AND organization_id = $2`, [id, store.tenantId]);
  return rows[0] ? actionOf(rows[0]) : null;
}

/** Everything not yet closed, oldest first. */
export async function openActions(store: Pick<LocalStore, 'query' | 'tenantId'>): Promise<BillingAction[]> {
  const rows = await store.query<ActionRow>(`SELECT ${COLUMNS} FROM ${BILLING_ACTIONS_TABLE} WHERE organization_id = $1 AND state <> 'confirmed' ORDER BY drafted_at, id`, [store.tenantId]);
  return rows.map(actionOf);
}

/** Every pay application a billing action holds, in any state, so detection never lists our own new invoice again. */
export async function claimedPayApps(store: Pick<LocalStore, 'query' | 'tenantId'>): Promise<Set<string>> {
  const rows = await store.query<{ id: string }>(`SELECT pay_application_id::text AS id FROM ${BILLING_ACTIONS_TABLE} WHERE organization_id = $1`, [store.tenantId]);
  return new Set(rows.map((r) => r.id));
}

const nothing = (): StepResult => ({ ok: false, reason: "SkimpCode can't find that invoice." });
const FIRST = 'Approve the invoice first.';
const ORDER: readonly BillingState[] = ['drafted', 'approved', 'submitted', 'confirmed'];
const past = (state: BillingState, step: BillingState): boolean => ORDER.indexOf(state) >= ORDER.indexOf(step);

/**
 * Move one action from `from` to `to` (setting its time column) inside trackWrites, so the change is an event. WHERE state = from means a
 * second tap changes nothing; with zero rows the action is re-read and, when it is already past `to`, that is a success the caller sees as again.
 */
async function advance(store: ActionStore, id: string, from: BillingState, to: BillingState, column: string, now: Date): Promise<StepResult> {
  const sql = `UPDATE ${BILLING_ACTIONS_TABLE} SET state = $4, ${column} = $5::timestamptz WHERE id = $1 AND organization_id = $2 AND state = $3 RETURNING id`;
  const { result } = await trackWrites(store, [{ table: BILLING_ACTIONS_TABLE, ids: [id] }], { origin: () => ({ source: 'typed', ref: { requestId: id } }), scope: `${id}:${to}` },
    (tx) => tx.query<{ id: string }>(sql, [id, store.tenantId, from, to, now.toISOString()]));
  const action = await readAction(store, id);
  if (!action) return nothing();
  if (result.length > 0) return { ok: true, action, again: false };
  return past(action.state, to) ? { ok: true, action, again: true } : { ok: false, reason: 'That invoice changed. Look at it again.' };
}

/**
 * The owner tapped "Prepare the invoice". For a 'final' bill a new pay application is written (status draft, id made from the action id); for
 * 'draft_ended' the pay application the owner already recorded is adopted and not touched. Then the action row is recorded.
 */
export async function prepareInvoice(store: ActionStore, write: Writer, item: UnbilledItem, now: Date): Promise<StepResult> {
  const draft = draftInvoice(item, ymd(now));
  if (draft.blocked) return { ok: false, reason: draft.blocked };
  const id = await actionIdFor(store.tenantId, item);
  const existing = await readAction(store, id);
  if (existing) return { ok: true, action: existing, again: true };

  if (item.kind === 'final') {
    const open = await store.query<{ draft: InvoiceDraft | string }>(`SELECT draft FROM ${BILLING_ACTIONS_TABLE} WHERE organization_id = $1 AND project_id = $2 AND kind = 'final' AND state <> 'confirmed' LIMIT 1`, [store.tenantId, item.project.id]);
    if (open[0]) {
      const other = typeof open[0].draft === 'string' ? (JSON.parse(open[0].draft) as InvoiceDraft) : open[0].draft;
      return { ok: false, reason: `An invoice for ${item.project.name} is already waiting: ${other.number}.` };
    }
  }

  // The pay application first, then the action: a retry repairs a crash between them because both are idempotent (same ids from the same key).
  let payApplicationId: string;
  if (item.kind === 'final') {
    const made = await write({
      entity: 'PayApplication', op: 'insert',
      values: {
        period_end_date: draft.periodEnd, application_number: draft.number, work_completed_amount: (draft.workCents ?? 0) / 100 + 0, stored_materials_amount: 0,
        retainage_amount: (draft.retainageCents ?? 0) / 100 + 0, amount_due: (draft.dueCents ?? 0) / 100 + 0, project_id: item.project.id, status: 'draft', currency: 'USD',
      },
    }, { source: 'typed', requestId: id });
    payApplicationId = made.id;
  } else {
    payApplicationId = item.draft!.id;
  }

  const sql = `INSERT INTO ${BILLING_ACTIONS_TABLE} (id, organization_id, kind, project_id, client_id, pay_application_id, state, due_cents, draft, drafted_at) VALUES ($1, $2, $3, $4, $5, $6, 'drafted', $7, $8::jsonb, $9::timestamptz) ON CONFLICT (id) DO NOTHING`;
  await trackWrites(store, [{ table: BILLING_ACTIONS_TABLE, ids: [id] }], { origin: () => ({ source: 'typed', ref: { requestId: id } }), scope: `${id}:drafted` },
    async (tx) => { await tx.query(sql, [id, store.tenantId, item.kind, item.project.id, item.client?.id ?? null, payApplicationId, draft.dueCents, JSON.stringify(draft), now.toISOString()]); return true; });
  const action = await readAction(store, id);
  return action ? { ok: true, action, again: false } : nothing();
}

/**
 * The owner read the invoice and tapped Approve. Only the action changes. Then Morf notes what it now expects (src/outcomes/ledger.ts): this
 * pay application marked paid within 30 days. That note never fails the approval; refreshOutcomes registers any approval that has none.
 */
export async function approveInvoice(store: ActionStore, id: string, now: Date): Promise<StepResult> {
  const action = await readAction(store, id);
  if (!action) return nothing();
  if (past(action.state, 'approved')) return { ok: true, action, again: true };
  const res = await advance(store, id, 'drafted', 'approved', 'approved_at', now);
  if (res.ok && !res.again) await registerInvoiceOutcome(store, res.action, now).catch(() => undefined);
  return res;
}

/** Morf opened the email in the owner's own Mail. The state does not change: the owner may open it again; handed_count says how many times. */
export async function recordHandedToMail(store: ActionStore, id: string, now: Date): Promise<StepResult> {
  const action = await readAction(store, id);
  if (!action) return nothing();
  if (action.state === 'drafted') return { ok: false, reason: FIRST };
  if (action.state !== 'approved') return { ok: true, action, again: true };
  const sql = `UPDATE ${BILLING_ACTIONS_TABLE} SET handed_at = $3::timestamptz, handed_count = handed_count + 1 WHERE id = $1 AND organization_id = $2 AND state = 'approved' RETURNING id`;
  const { result } = await trackWrites(store, [{ table: BILLING_ACTIONS_TABLE, ids: [id] }], { origin: () => ({ source: 'typed', ref: { requestId: id } }), scope: `${id}:handed` },
    (tx) => tx.query<{ id: string }>(sql, [id, store.tenantId, now.toISOString()]));
  const after = await readAction(store, id);
  if (!after) return nothing();
  return { ok: true, action: after, again: result.length === 0 };
}

/** The owner tapped "It went out". The pay application becomes submitted (so money owed moves), then the action. */
export async function markSubmitted(store: ActionStore, write: Writer, id: string, now: Date): Promise<StepResult> {
  const action = await readAction(store, id);
  if (!action) return nothing();
  if (action.state === 'drafted') return { ok: false, reason: FIRST };
  if (past(action.state, 'submitted')) return { ok: true, action, again: true };
  await write({ entity: 'PayApplication', op: 'update', match: { id: action.payApplicationId }, values: { status: 'submitted' } }, { source: 'typed', requestId: `${id}:submitted` });
  return advance(store, id, 'approved', 'submitted', 'submitted_at', now);
}
