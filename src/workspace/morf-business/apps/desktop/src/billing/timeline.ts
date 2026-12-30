/**
 * What happened on one customer's bills, in plain words, newest first, read from the record book (morf_events). The loop's own pay
 * application writes carry a requestId made from the action id; they are left out here because the action's own events already say it.
 */
import { BILLING_ACTIONS_TABLE } from '../data/billing-actions';
import type { FieldChanges } from '../data/record-log';
import type { LocalStore } from '../data/store-plan';
import { dollars } from './invoice-draft';
import type { InvoiceDraft } from './types';

export interface TimelineEntry { readonly at: string; readonly words: string; readonly entity: string; readonly recordId: string }

interface Row { id: number | string; at: Date | string; kind: string; entity: string; record_id: string; changes: FieldChanges }

const iso = (v: Date | string): string => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());
const to = (c: FieldChanges, key: string): unknown => c[key]?.to;

export async function billingTimeline(store: Pick<LocalStore, 'query' | 'tenantId'>, clientId: string, limit = 20): Promise<TimelineEntry[]> {
  const t = store.tenantId;
  const actions = await store.query<{ id: string; draft: InvoiceDraft | string }>(`SELECT id::text AS id, draft FROM ${BILLING_ACTIONS_TABLE} WHERE client_id = $1 AND organization_id = $2`, [clientId, t]);
  const actionIds = actions.map((a) => a.id);
  const numberOfAction = new Map(actions.map((a) => [a.id, (typeof a.draft === 'string' ? (JSON.parse(a.draft) as InvoiceDraft) : a.draft).number]));
  const apps = await store.query<{ id: string; number: string | null }>(
    `SELECT pa.id::text AS id, pa.application_number AS number FROM pay_applications pa JOIN projects p ON p.id = pa.project_id WHERE p.client_id = $1 AND pa.organization_id = $2 AND p.organization_id = $2`, [clientId, t]);
  const numberOfApp = new Map(apps.map((a) => [a.id, a.number]));
  const rows = await store.query<Row>(
    `SELECT id, at, kind, entity, record_id, changes FROM morf_events WHERE ((entity = 'pay_applications' AND record_id = ANY($1::text[]) AND split_part(COALESCE(source_ref->>'requestId', ''), ':', 1) <> ALL($2::text[])) OR (entity = '${BILLING_ACTIONS_TABLE}' AND record_id = ANY($2::text[]))) ORDER BY id DESC LIMIT $3`,
    [[...numberOfApp.keys()], actionIds, limit]);

  const out: TimelineEntry[] = [];
  for (const r of rows) {
    const base = { at: iso(r.at), entity: r.entity, recordId: r.record_id };
    if (r.entity === BILLING_ACTIONS_TABLE) {
      const n = numberOfAction.get(r.record_id) ?? 'with no number';
      if (r.kind === 'added') { out.push({ ...base, words: `Invoice ${n} prepared, ${dollars(Number(to(r.changes, 'due_cents') ?? 0))}.` }); continue; }
      const state = to(r.changes, 'state');
      const words = state === 'approved' ? `You approved invoice ${n}.` : state === 'submitted' ? `You marked invoice ${n} as sent.` : state === 'confirmed' ? `You marked invoice ${n} as paid.` : r.changes.handed_count ? `Invoice ${n} opened in Mail.` : null;
      if (words) out.push({ ...base, words });
      continue;
    }
    const n = numberOfApp.get(r.record_id) ?? 'with no number';
    if (r.kind === 'added') { out.push({ ...base, words: `Pay application ${n} added.` }); continue; }
    const status = to(r.changes, 'status');
    out.push({ ...base, words: status === 'submitted' ? `Pay application ${n} sent.` : status === 'approved' ? `Pay application ${n} approved by the customer.` : status === 'paid' ? `Pay application ${n} paid.` : `Pay application ${n} changed.` });
  }
  return out;
}
