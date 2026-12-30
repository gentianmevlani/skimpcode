/**
 * The outcome ledger: what Morf expects to happen after an action the owner approved, and whether it did. Morf counts only what it can
 * show was resolved AFTER its help, never what it caused: it cannot know the invoice is why the customer paid, so every word here says
 * "resolved after", never "caused by".
 *
 * An outcome is one expectation on one record ("pay application X's status becomes 'paid'"), with a deadline. It is checked against the
 * record log (t1, morf_events) and becomes:
 * - verified, only when the matching change came from OUTSIDE Morf's own steps: a connected app, a photo the owner confirmed on the iPhone,
 *   or the owner's own hand (typing it, or tapping "Paid"). Morf's own steps (prepared, approved, handed to Mail, sent) never verify anything.
 * - failed, when the deadline passed with no such change. Verifying is checked first, by the event's own time, so a Mac that slept past the
 *   deadline never fails an outcome whose change landed before it. Both are final.
 * - waiting, otherwise.
 * One event verifies at most one outcome (a unique index in morf_outcomes, and a skip list here), so nothing is counted twice.
 * Numbers come from the records (the invoice's own amount in whole cents); the model is never involved. Nothing here may import node:*.
 */
import { BILLING_ACTIONS_TABLE } from '../data/billing-actions';
import { OUTCOMES_TABLE } from '../data/outcomes-table';
import { recordHistory, sameValue, uuidFrom, type RecordEvent } from '../data/record-log';
import type { LocalStore } from '../data/store-plan';
import type { BillingAction } from '../billing/types';

export type OutcomeState = 'waiting' | 'verified' | 'failed';
export type VerifiedBy = 'app' | 'phone' | 'owner';
export type ActionKind = 'invoice';

/** What will show the outcome came true: this record's field changes to this value. `entity` is the TABLE name, as in the record log. */
export interface Expectation { readonly entity: string; readonly recordId: string; readonly field: string; readonly to: string }

export interface Outcome {
  readonly id: string;
  readonly actionKind: ActionKind;
  readonly actionId: string;
  readonly label: string;
  readonly expect: Expectation;
  readonly amountCents: number;
  readonly registeredAt: string;
  /** The record log's newest event when the outcome was registered: only later events can verify it. */
  readonly registeredCursor: number;
  readonly dueBy: string;
  readonly state: OutcomeState;
  readonly verifiedEventId: number | null;
  /** The verifying event's own time (when the change happened), not when Morf noticed it. */
  readonly verifiedAt: string | null;
  readonly verifiedBy: VerifiedBy | null;
  readonly verifiedApp: string | null;
  /** The deadline it missed. */
  readonly failedAt: string | null;
}

export type OutcomeStore = Pick<LocalStore, 'query' | 'tenantId'>;

/** How long a customer has to pay an invoice the owner approved before Morf stops waiting. The contract has no payment terms field. */
export const PAY_WITHIN_DAYS = 30;

/** The same local wall-clock time n calendar days later, stepped by calendar day so a change of clocks never moves it an hour. */
export function addLocalDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds());
}

/**
 * Who a change came from, for verifying. 'morf' (Morf's own billing steps) and 'other' (a spreadsheet, or a change of unknown origin) never
 * verify. A typed change whose request id is one of the billing loop's (`<actionId>` or `<actionId>:<step>`, t3) is Morf's own step, except
 * `:paid`, which is the owner tapping "Paid": the owner's own word that the money came in. Any other typed change is the owner's hand.
 */
export function originOf(e: Pick<RecordEvent, 'origin'>, billingActionIds: ReadonlySet<string>): VerifiedBy | 'morf' | 'other' {
  const { source, ref } = e.origin;
  if (source === 'app') return 'app';
  if (source === 'phone') return 'phone';
  if (source !== 'typed') return 'other';
  const request = typeof ref.requestId === 'string' ? ref.requestId : '';
  const at = request.indexOf(':');
  const head = at < 0 ? request : request.slice(0, at);
  if (head && billingActionIds.has(head)) return at >= 0 && request.slice(at + 1) === 'paid' ? 'owner' : 'morf';
  return 'owner';
}

/** The event is a change of the expected record whose field now holds the expected value. A removed record verifies nothing. */
export function matchesExpectation(expect: Expectation, e: Pick<RecordEvent, 'entity' | 'recordId' | 'kind' | 'changes'>): boolean {
  if (e.kind === 'removed' || e.entity !== expect.entity || e.recordId !== expect.recordId) return false;
  const change = e.changes[expect.field];
  return change !== undefined && sameValue(change.to, expect.to);
}

export interface OutcomeRow {
  id: string; action_kind: ActionKind; action_id: string; label: string; expect: Expectation | string; amount_cents: number | string;
  registered_at: Date | string; registered_cursor: number | string; due_by: Date | string; state: OutcomeState; verified_event_id: number | string | null;
  verified_at: Date | string | null; verified_by: VerifiedBy | null; verified_app: string | null; failed_at: Date | string | null;
}

const iso = (v: Date | string): string => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());
const isoOrNull = (v: Date | string | null): string | null => (v === null ? null : iso(v));

/** The ledger as it is stored. Exported so the week's proof can name the lookup it re-reads (week-proof.ts). */
export const OUTCOME_COLUMNS = `id::text AS id, action_kind, action_id, label, expect, amount_cents::float8 AS amount_cents, registered_at, registered_cursor::float8 AS registered_cursor, due_by, state, verified_event_id::float8 AS verified_event_id, verified_at, verified_by, verified_app, failed_at`;

/** A stored row as an Outcome, every time an ISO string. */
export function outcomeOf(r: OutcomeRow): Outcome {
  return {
    id: r.id, actionKind: r.action_kind, actionId: r.action_id, label: r.label,
    expect: typeof r.expect === 'string' ? (JSON.parse(r.expect) as Expectation) : r.expect,
    amountCents: Number(r.amount_cents), registeredAt: iso(r.registered_at), registeredCursor: Number(r.registered_cursor), dueBy: iso(r.due_by),
    state: r.state, verifiedEventId: r.verified_event_id === null ? null : Number(r.verified_event_id), verifiedAt: isoOrNull(r.verified_at),
    verifiedBy: r.verified_by, verifiedApp: r.verified_app, failedAt: isoOrNull(r.failed_at),
  };
}

export async function readOutcomes(store: OutcomeStore): Promise<Outcome[]> {
  const rows = await store.query<OutcomeRow>(`SELECT ${OUTCOME_COLUMNS} FROM ${OUTCOMES_TABLE} WHERE organization_id = $1 ORDER BY registered_at, id`, [store.tenantId]);
  return rows.map(outcomeOf);
}

/** The record log's newest event id now (0 for an empty log). */
async function logHead(store: OutcomeStore): Promise<number> {
  const [r] = await store.query<{ id: number | string | null }>(`SELECT coalesce(max(id), 0)::float8 AS id FROM morf_events`);
  return Number(r?.id ?? 0);
}

export interface OutcomeInput {
  readonly actionKind: ActionKind;
  readonly actionId: string;
  readonly label: string;
  readonly expect: Expectation;
  readonly amountCents: number;
  readonly registeredAt: Date;
  readonly dueBy: Date;
  /** Only events after this one can verify it; the log's head now when not given. */
  readonly cursor?: number;
}

/**
 * Register what an approved action expects. The id is made from the action and the expectation, and the insert is ON CONFLICT DO NOTHING,
 * so a double tap, a retry or the backfill below all land on one row (`again` says it was already there). This is the hook a later
 * owner-approved action (a reminder) uses too.
 */
export async function registerOutcome(store: OutcomeStore, input: OutcomeInput): Promise<{ id: string; again: boolean }> {
  const { expect } = input;
  const id = await uuidFrom(store.tenantId, 'outcome', input.actionKind, input.actionId, expect.entity, expect.recordId, expect.field, expect.to);
  const cursor = input.cursor ?? await logHead(store);
  const rows = await store.query<{ id: string }>(
    `INSERT INTO ${OUTCOMES_TABLE} (id, organization_id, action_kind, action_id, label, expect, amount_cents, registered_at, registered_cursor, due_by, state)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8::timestamptz, $9, $10::timestamptz, 'waiting') ON CONFLICT (id) DO NOTHING RETURNING id::text AS id`,
    [id, store.tenantId, input.actionKind, input.actionId, input.label, JSON.stringify(expect), Math.round(input.amountCents), input.registeredAt.toISOString(), cursor, input.dueBy.toISOString()],
  );
  return { id, again: rows.length === 0 };
}

const invoiceExpectation = (payApplicationId: string): Expectation => ({ entity: 'pay_applications', recordId: payApplicationId, field: 'status', to: 'paid' });
const invoiceLabel = (number: string): string => `Invoice ${number} paid`;

/** The owner approved an invoice (t3): Morf now expects its pay application to be marked paid within PAY_WITHIN_DAYS. */
export function registerInvoiceOutcome(store: OutcomeStore, action: Pick<BillingAction, 'id' | 'payApplicationId' | 'dueCents' | 'draft'>, now: Date, cursor?: number): Promise<{ id: string; again: boolean }> {
  return registerOutcome(store, {
    actionKind: 'invoice', actionId: action.id, label: invoiceLabel(action.draft.number), expect: invoiceExpectation(action.payApplicationId),
    amountCents: action.dueCents, registeredAt: now, dueBy: addLocalDays(now, PAY_WITHIN_DAYS), ...(cursor === undefined ? {} : { cursor }),
  });
}

/**
 * Repairs a registration that never happened (an approval from before this ledger, or one whose registration failed): every invoice that is
 * approved or sent and has no outcome gets one, dated from its approval and counting only events after its 'approved' event. An invoice
 * already marked paid before the ledger knew it is never counted: Morf did not watch it happen. Returns how many it registered.
 */
export async function backfillInvoiceOutcomes(store: OutcomeStore, now: Date): Promise<number> {
  const missing = await store.query<{ id: string; pay_application_id: string; due_cents: number | string; number: string | null; approved_at: Date | string | null; drafted_at: Date | string }>(
    `SELECT a.id::text AS id, a.pay_application_id::text AS pay_application_id, a.due_cents::float8 AS due_cents, a.draft->>'number' AS number, a.approved_at, a.drafted_at
       FROM ${BILLING_ACTIONS_TABLE} a
      WHERE a.organization_id = $1 AND a.state IN ('approved', 'submitted')
        AND NOT EXISTS (SELECT 1 FROM pay_applications p WHERE p.organization_id = a.organization_id AND p.id = a.pay_application_id AND p.status = 'paid')
        AND NOT EXISTS (SELECT 1 FROM ${OUTCOMES_TABLE} o WHERE o.organization_id = a.organization_id AND o.action_kind = 'invoice' AND o.action_id = a.id::text)
      ORDER BY a.drafted_at, a.id`,
    [store.tenantId],
  );
  let made = 0;
  for (const a of missing) {
    const approvedAt = new Date(a.approved_at ?? a.drafted_at);
    const at = Number.isNaN(approvedAt.getTime()) ? now : approvedAt;
    // The approval's own event is where watching starts; a store whose log lost it falls back to the last event before the approval.
    const [byEvent] = await store.query<{ id: number | string }>(
      `SELECT id::float8 AS id FROM morf_events WHERE entity = $1 AND record_id = $2 AND changes->'state'->>'to' = 'approved' ORDER BY id LIMIT 1`, [BILLING_ACTIONS_TABLE, a.id]);
    const [byTime] = byEvent ? [byEvent] : await store.query<{ id: number | string }>(`SELECT coalesce(max(id), 0)::float8 AS id FROM morf_events WHERE at <= $1::timestamptz`, [at.toISOString()]);
    const res = await registerInvoiceOutcome(store, { id: a.id, payApplicationId: a.pay_application_id, dueCents: Number(a.due_cents), draft: { number: a.number ?? '' } as BillingAction['draft'] }, at, Number(byTime?.id ?? 0));
    if (!res.again) made += 1;
  }
  return made;
}

/** True for Postgres' unique violation (another outcome already holds this event). */
const isUniqueViolation = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === '23505' || /unique|duplicate key/i.test(String((error as Error | null)?.message ?? ''));

/**
 * Look at every waiting outcome, oldest first, against the record log. Verified needs a matching change from outside Morf, made after the
 * outcome was registered and no later than its deadline; an event already used by another outcome is skipped. With none, an outcome whose
 * deadline is behind `now` fails. Every UPDATE says WHERE state = 'waiting', so two refreshes at once settle each outcome once.
 */
export async function settleOutcomes(store: OutcomeStore, now: Date): Promise<{ verified: number; failed: number }> {
  const waiting = (await store.query<OutcomeRow>(
    `SELECT ${OUTCOME_COLUMNS} FROM ${OUTCOMES_TABLE} WHERE organization_id = $1 AND state = 'waiting' ORDER BY registered_at, id`, [store.tenantId])).map(outcomeOf);
  let verified = 0;
  let failed = 0;
  if (!waiting.length) return { verified, failed };
  const billing = new Set((await store.query<{ id: string }>(`SELECT id::text AS id FROM ${BILLING_ACTIONS_TABLE} WHERE organization_id = $1`, [store.tenantId])).map((r) => r.id));
  const used = new Set((await store.query<{ id: number | string }>(`SELECT verified_event_id::float8 AS id FROM ${OUTCOMES_TABLE} WHERE verified_event_id IS NOT NULL`)).map((r) => Number(r.id)));
  const nowIso = now.toISOString();

  for (const o of waiting) {
    const due = Date.parse(o.dueBy);
    let done = false;
    for (const e of await recordHistory(store, o.expect.entity, o.expect.recordId)) {
      if (e.id <= o.registeredCursor || Date.parse(e.at) > due || used.has(e.id) || !matchesExpectation(o.expect, e)) continue;
      const by = originOf(e, billing);
      if (by === 'morf' || by === 'other') continue;
      try {
        const rows = await store.query<{ id: string }>(
          `UPDATE ${OUTCOMES_TABLE} SET state = 'verified', verified_event_id = $3, verified_at = $4::timestamptz, verified_by = $5, verified_app = $6, settled_at = $7::timestamptz
            WHERE id = $1 AND organization_id = $2 AND state = 'waiting' RETURNING id::text AS id`,
          [o.id, store.tenantId, e.id, e.at, by, by === 'app' && typeof e.origin.ref.app === 'string' ? e.origin.ref.app : null, nowIso],
        );
        used.add(e.id);
        if (rows.length) verified += 1;
        done = true;
        break;
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        used.add(e.id);
      }
    }
    if (done || now.getTime() <= due) continue;
    const rows = await store.query<{ id: string }>(
      `UPDATE ${OUTCOMES_TABLE} SET state = 'failed', failed_at = due_by, settled_at = $3::timestamptz WHERE id = $1 AND organization_id = $2 AND state = 'waiting' RETURNING id::text AS id`,
      [o.id, store.tenantId, nowIso],
    );
    if (rows.length) failed += 1;
  }
  return { verified, failed };
}

/** Repair missing registrations, settle what can be settled, and read the ledger. What the card and the weekly count run. */
export async function refreshOutcomes(store: OutcomeStore, now: Date): Promise<Outcome[]> {
  await backfillInvoiceOutcomes(store, now);
  await settleOutcomes(store, now);
  return readOutcomes(store);
}

const APP_NAMES: Readonly<Record<string, string>> = { square: 'Square', shopify: 'Shopify', quickbooks: 'QuickBooks', stripe: 'Stripe' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
/** 'Nov 14', read in local time. A fixed list, not Intl: the same words on every Mac and in every test. */
export const shortDate = (isoTime: string): string => {
  const d = new Date(isoTime);
  return Number.isNaN(d.getTime()) ? '' : `${MONTHS[d.getMonth()]} ${d.getDate()}`;
};

/** What showed it came true, in owner words: "You marked it paid on Nov 14." Empty for an outcome that is not verified. */
export function verifiedWords(o: Outcome): string {
  if (o.state !== 'verified' || !o.verifiedAt) return '';
  const day = shortDate(o.verifiedAt);
  if (o.verifiedBy === 'app') {
    const app = o.verifiedApp ? APP_NAMES[o.verifiedApp] ?? o.verifiedApp : 'a connected app';
    return `Marked paid in ${app} on ${day}.`;
  }
  if (o.verifiedBy === 'phone') return `From a photo you confirmed on your iPhone, ${day}.`;
  return `You marked it paid on ${day}.`;
}
