/**
 * The one place a talk-driven change touches the store. Every write:
 *   1. passes a WriteAuthorizer (Volition) first — any error or `false` denies it
 *      (fail closed); the store is never touched on a denial;
 *   2. is checked against the ISL column allowlist (entity-schema) — an unknown
 *      entity or column is rejected before any SQL (table/column identifiers come
 *      only from the schema, never from the delta string);
 *   3. is tenant-forced — organization_id is set by the writer to the store's
 *      tenant, never read from the delta; updates are scoped by tenant in the WHERE.
 *   4. appends what it actually changed to the record book (data/record-log.ts) in the same transaction as the data:
 *      both commit, or neither does. A write that changes nothing makes no event.
 * Values are always parameterized.
 */
import type { EntityWriteSchema } from './entity-schema';
import type { LocalStore } from './local-store';
import { centsToMajor, majorToCents } from './money';
import { trackWrites, uuidFrom, type RecordOrigin, type RecordSource, type SourceRef } from './record-log';
import { evidencedJobProjectionDeniedReasonInTransaction, genericInvoiceWriteDeniedReason, isJobProjectionUpdate } from './invoice-write-guards';

export interface WriteDelta {
  entity: string;
  op: 'insert' | 'update';
  values: Record<string, unknown>;
  match?: { id: string };
}

/** Who is writing, kept out of WriteDelta because the delta crosses IPC to the authorizer. A requestId makes a retry safe. */
export interface WriteMeta {
  readonly source?: RecordSource;
  readonly ref?: SourceRef;
  readonly requestId?: string;
  /** Set 'cents' when values on Money columns are passed as minor integer cents instead of canonical major units. */
  readonly moneyUnit?: 'major' | 'cents';
}

export interface WriteVerdict {
  allowed: boolean;
  reason?: string;
}

export type WriteAuthorizer = (delta: WriteDelta, ctx: { tenantId: string }) => Promise<WriteVerdict>;

export class WriteDeniedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WriteDeniedError';
  }
}

/** Physical stock and its declared unit must use the evidenced inventory ledger. */
export function genericStockWriteDeniedReason(delta: WriteDelta): string | null {
  return delta.entity === 'Material' && ['quantity_on_hand', 'unit'].some((key) => Object.hasOwn(delta.values, key))
    ? 'Stock quantities and units require an evidenced Inventory operation. Open Inventory to record this change.'
    : null;
}

/** Quote a SQL identifier. Identifiers here always come from the allowlist, never the delta. */
function q(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

export function createLocalWriter(
  store: LocalStore,
  schema: Map<string, EntityWriteSchema>,
  authorize: WriteAuthorizer,
): (delta: WriteDelta, meta?: WriteMeta) => Promise<{ id: string; again?: boolean }> {
  return async (incoming, incomingMeta) => {
    let delta: WriteDelta;
    let meta: WriteMeta | undefined;
    try {
      delta = structuredClone(incoming);
      meta = incomingMeta === undefined ? undefined : structuredClone(incomingMeta);
    } catch {
      throw new WriteDeniedError('The requested record change contains unsupported values.');
    }
    Object.freeze(delta.values);
    if (delta.match) Object.freeze(delta.match);
    Object.freeze(delta);
    const stockRestriction = genericStockWriteDeniedReason(delta);
    if (stockRestriction) throw new WriteDeniedError(stockRestriction);
    const invoiceRestriction = genericInvoiceWriteDeniedReason(delta);
    if (invoiceRestriction) throw new WriteDeniedError(invoiceRestriction);

    // 1. Volition — fail closed.
    let verdict: WriteVerdict;
    try {
      verdict = await authorize(delta, { tenantId: store.tenantId });
    } catch (error) {
      throw new WriteDeniedError(`authorization failed: ${(error as Error).message}`);
    }
    if (!verdict.allowed) throw new WriteDeniedError(verdict.reason ?? 'denied by Volition');

    // 2. Allowlist — table + every column come from the ISL schema only.
    const entity = schema.get(delta.entity);
    if (!entity) throw new WriteDeniedError(`unknown entity "${delta.entity}"`);
    const keys = Object.keys(delta.values);
    for (const key of keys) {
      if (!entity.columns.has(key)) {
        throw new WriteDeniedError(`entity "${delta.entity}" has no writable column "${key}"`);
      }
    }
    const value = (key: string) => {
      const raw = delta.values[key];
      if (!entity.moneyColumns?.includes(key) || raw === null || raw === undefined) return raw;
      if (meta?.moneyUnit === 'cents') return centsToMajor(raw);
      if (typeof raw === 'string') return centsToMajor(majorToCents(raw));
      // A bare number is major units (e.g. 4200.5); canonicalize it so bad precision is rejected, not stored.
      if (typeof raw === 'number') return centsToMajor(majorToCents(String(raw)));
      return raw;
    };

    // 3. Tenant-forced, parameterized mutation, with its events in the same transaction.
    const origin: RecordOrigin = {
      source: meta?.source ?? 'typed',
      ref: { ...(meta?.ref ?? {}), ...(meta?.requestId ? { requestId: meta.requestId } : {}) },
    };
    const scope = meta?.requestId ?? globalThis.crypto.randomUUID();
    const how = { origin: () => origin, scope };

    if (delta.op === 'insert') {
      // With a requestId the row id is derived from it, so a double-confirmed insert lands on the same row and is a no-op.
      const id = meta?.requestId ? await uuidFrom(store.tenantId, delta.entity, meta.requestId) : globalThis.crypto.randomUUID();
      const cols = [...keys, 'organization_id', 'id'];
      const vals = [...keys.map(value), store.tenantId, id];
      const valueSql = [...keys.map((_, i) => `$${i + 1}`), `$${keys.length + 1}`, `$${keys.length + 2}::uuid`].join(', ');
      const sql = `INSERT INTO ${q(entity.table)} (${cols.map(q).join(', ')}) VALUES (${valueSql}) ON CONFLICT (id) DO NOTHING RETURNING id`;
      const { result } = await trackWrites(store, [{ table: entity.table, ids: [id] }], how, async (tx) => {
        const rows = await tx.query<{ id: string }>(sql, vals);
        if (rows.length > 0) return { id: String(rows[0]!.id) };
        const kept = await tx.query<{ id: string }>(`SELECT id FROM ${q(entity.table)} WHERE id = $1 AND organization_id = $2`, [id, store.tenantId]);
        if (kept.length === 0) throw new WriteDeniedError('no matching row for this tenant');
        const matches = keys.map((key, index) => `${q(key)} IS NOT DISTINCT FROM $${index + 3}`);
        const same = await tx.query<{ id: string }>(`SELECT id FROM ${q(entity.table)} WHERE id = $1 AND organization_id = $2${matches.length ? ` AND ${matches.join(' AND ')}` : ''}`, [id, store.tenantId, ...keys.map(value)]);
        if (!same.length) throw new WriteDeniedError('This request was already used with different record values. Review the saved record before making another change.');
        return { id, again: true as const };
      });
      return result;
    }

    if (!delta.match?.id) throw new WriteDeniedError('an update needs match.id');
    if (keys.length === 0) throw new WriteDeniedError('an update needs at least one column');
    if (isJobProjectionUpdate(delta) && !store.transaction) throw new WriteDeniedError('Projection updates require an atomic checked business store.');
    const sets = keys.map((k, i) => `${q(k)} = $${i + 1}`).join(', ');
    const vals = [...keys.map(value), delta.match.id, store.tenantId];
    const sql = `UPDATE ${q(entity.table)} SET ${sets} WHERE ${q('id')} = $${keys.length + 1} AND ${q('organization_id')} = $${keys.length + 2} RETURNING id`;
    // Zero rows throws inside the transaction, which rolls it back, so no event is written.
    const { result: rows } = await trackWrites(store, [{ table: entity.table, ids: [delta.match.id] }], how, async (tx) => {
      const reason = await evidencedJobProjectionDeniedReasonInTransaction(tx, store.tenantId, delta, entity.table);
      if (reason) throw new WriteDeniedError(reason);
      const r = await tx.query<{ id: string }>(sql, vals);
      if (r.length === 0) throw new WriteDeniedError('no matching row for this tenant');
      return r;
    });
    return { id: String(rows[0]!.id) };
  };
}
