import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { extrasHash } from './extras-rules';
import { provisionLocalSchema, type LocalSchemaStatus } from './local-store-schema';
import { MONEY_ENCODING } from './money';
import type { LocalStore, StorePlan } from './store-plan';
import predecessorJson from './known-predecessor57.plan.json';
import binding from './known-predecessor57-recovery.json';

const predecessor = predecessorJson as StorePlan;
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const row = value as Record<string, unknown>;
    return `{${Object.keys(row).sort().map((key) => `${JSON.stringify(key)}:${canonical(row[key])}`).join(',')}}`;
  }
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new Error('The reviewed recovery plan contains an unsupported value.');
  return encoded;
}

/** This is an exact host-owned predecessor, never a plan or SQL supplied by a backup. */
export const isKnownPredecessor = (contractHash: unknown): boolean => contractHash === binding.predecessor.contractHash;

/** Private recovery staging. No data directory, delivery adapter, or caller-supplied predecessor SQL. */
export async function openKnownPredecessorStage(current: StorePlan, scope: { tenantId: string; accountId?: string }) {
  if (current.contractHash !== binding.successor.contractHash
    || Object.keys(current.entities).length !== binding.successor.entityCount
    || await extrasHash(canonical(current)) !== binding.successor.planDigest
    || predecessor.contractHash !== binding.predecessor.contractHash
    || Object.keys(predecessor.entities).length !== binding.predecessor.entityCount
    || await extrasHash(canonical(predecessor)) !== binding.predecessor.planDigest) {
    throw new Error('This backup needs its exact reviewed predecessor and successor recovery plans.');
  }
  let db: PGlite | undefined;
  let closed = false;
  let closing: Promise<void> | undefined;
  const close = () => closing ??= (async () => { closed = true; await db?.close(); })();
  const active = () => { if (closed || !db) throw new Error('The temporary recovery stage is closed.'); return db; };
  const storeFor = (plan: StorePlan, status: LocalSchemaStatus): LocalStore => ({
    tenantId: scope.tenantId,
    ...(scope.accountId === undefined ? {} : { accountId: scope.accountId }),
    manifest: plan.manifest, sqlHashes: plan.sqlHashes, contractHash: plan.contractHash,
    schemaStatus: status, moneyEncoding: MONEY_ENCODING,
    async query<T>(sql: string, params?: unknown[]) { return (await active().query<T>(sql, params)).rows; },
    transaction: (perform) => active().transaction((tx) => perform({
      tenantId: scope.tenantId,
      query: async <T>(sql: string, params?: unknown[]) => (await tx.query<T>(sql, params)).rows,
    })),
    close,
  });
  try {
    db = new PGlite({ extensions: { pgcrypto } });
    const status = await provisionLocalSchema(db, predecessor, scope.tenantId);
    return {
      predecessorPlan: predecessor,
      store: storeFor(predecessor, status),
      async migrate() {
        const next = await provisionLocalSchema(active(), current, scope.tenantId);
        return storeFor(current, next);
      },
      close,
    };
  } catch (error) {
    try { await close(); }
    catch (closeError) { throw new AggregateError([error, closeError], 'The temporary recovery stage failed and could not close cleanly.'); }
    throw error;
  }
}
