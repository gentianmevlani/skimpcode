/**
 * Opens the owner's local embedded Postgres (PGlite) from a plan: the contractor-os ISL compiled ahead of time.
 *
 * The compiler needs Node and the renderer is a sandboxed window with no fs, so compiling lives in local-store.ts (Node
 * only) and its result is checked in as contractor-os.plan.json. tests/store-plan.test.ts fails if that file drifts from
 * the ISL, so the ISL stays the single source of truth. Nothing in this file may need Node.
 */
import { PGlite, type PGliteInterface } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

import { acquireDatabaseOwnership } from './database-ownership';
import type { EntityWriteSchema } from './entity-schema';
import { localSchemaHealth, provisionLocalSchema, type LocalSchemaStatus } from './local-store-schema';
import { MONEY_ENCODING } from './money';
import type { ManifestViewLike } from './view-args';

/** The owner's single tenant on this device. */
const DEFAULT_TENANT_ID = '00000000-0000-0000-0000-00000000a000';

export interface LocalStore {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  readonly tenantId: string;
  /** Signed-in account binding for portable recovery; injected memory stores may omit it. */
  readonly accountId?: string;
  /**
   * Run fn as one transaction: its writes commit together or not at all, and a query from outside waits until it ends.
   * Inside fn use ONLY tx; the outer store's query waits for the transaction and would deadlock.
   */
  transaction?<T>(fn: (tx: Pick<LocalStore, 'query' | 'tenantId'>) => Promise<T>): Promise<T>;
  /** The emitted view manifest (per-view params) the fetcher maps args from. */
  readonly manifest: { views: ManifestViewLike[] };
  /** Per-view SQL hash, for ViewResult provenance. */
  readonly sqlHashes: Record<string, string>;
  /** The canonical contract hash, for ViewResult provenance. */
  readonly contractHash: string;
  /** Checked local schema revision and unresolved historical values at open. */
  readonly schemaStatus?: LocalSchemaStatus;
  readonly moneyEncoding?: typeof MONEY_ENCODING;
  /** Refresh the unresolved-value counts after records change. */
  schemaHealth?(): Promise<LocalSchemaStatus>;
  close(): Promise<void>;
}

export interface StorePlan {
  /** The base tables (and RLS/guards). */
  schemaSql: string;
  /** The tenant-scoped `view_<id>` functions the kit reads through. */
  viewsSql: string | null;
  manifest: { views: ManifestViewLike[] };
  sqlHashes: Record<string, string>;
  contractHash: string;
  /** Per entity, the write allowlist (EntityWriteSchema, with `columns` as a list so it survives JSON). */
  entities: Record<string, { table: string; columns: string[]; required: string[]; moneyColumns?: string[] }>;
  /** Compiler-owned transition histories bind through their original business record. */
  historyTables?: Record<string, { parentTable: string; column: 'entity_id' }>;
}

export async function loadBundledPlan(): Promise<StorePlan> {
  return (await import('./contractor-os.plan.json')).default as StorePlan;
}

export function entitySchemaFromPlan(plan: StorePlan): Map<string, EntityWriteSchema> {
  return new Map(Object.entries(plan.entities).map(([name, entity]) => [name, { ...entity, columns: new Set(entity.columns) }]));
}

/** Each account's business data, kept in this Mac's profile. Every account shares one tenant id, so only this keeps two people apart. */
export function businessDataDir(account: string): string {
  return `idb://morf-business-${encodeURIComponent(account)}`;
}

const holders = new Map<string, Promise<void>>();

/** An on-device store in the app's windows: every window shares one engine (business-store.worker.ts). */
function sharedStore(dataDir: string): boolean {
  return dataDir.startsWith('idb://') && typeof Worker !== 'undefined' && Boolean(globalThis.navigator?.locks);
}

/**
 * One engine per data directory, held from open until close: two would each sync their own copy back over the other's
 * writes. React's StrictMode opens twice, and a Mac that locks and unlocks reopens while the last close is still running.
 * Across processes a file directory is held by an OS lock (database-ownership.ts). A shared idb:// store needs neither
 * across windows: its worker elects the single engine, so no window waits for another to close.
 */
async function takeTurn(dataDir: string): Promise<() => void> {
  const before = holders.get(dataDir);
  let release!: () => void;
  holders.set(dataDir, new Promise((resolve) => { release = resolve; }));
  await before;
  if (sharedStore(dataDir)) return release;
  try {
    const releaseOwnership = await acquireDatabaseOwnership(dataDir);
    return () => { releaseOwnership(); release(); };
  } catch (error) {
    release();
    throw error;
  }
}

async function openEngine(dataDir: string | undefined): Promise<PGliteInterface> {
  if (dataDir && sharedStore(dataDir)) {
    const { PGliteWorker } = await import('@electric-sql/pglite/worker');
    const engine = new Worker(new URL('./business-store.worker.ts', import.meta.url), { type: 'module', name: `morf-store ${dataDir}` });
    // An engine that cannot start (missing wasm, broken IndexedDB) reports it; the open fails instead of waiting forever.
    let stop = () => undefined as void;
    const failed = new Promise<never>((_, reject) => {
      const onMessage = (event: MessageEvent) => { if (event.data?.type === 'morf-store-engine-failed') reject(new Error(`The business store could not start: ${event.data.message}`)); };
      const onError = (event: ErrorEvent) => reject(new Error(`The business store could not start: ${event.message || 'its engine failed to load'}`));
      engine.addEventListener('message', onMessage);
      engine.addEventListener('error', onError);
      stop = () => { engine.removeEventListener('message', onMessage); engine.removeEventListener('error', onError); };
    });
    try {
      return await Promise.race([PGliteWorker.create(engine, { dataDir, id: `morf-business-store:${dataDir}` }), failed]);
    } catch (error) {
      engine.terminate();
      throw error;
    } finally {
      stop();
      failed.catch(() => undefined);
    }
  }
  return new PGlite({ dataDir, extensions: { pgcrypto } });
}

/** What a query on a store that is closing (or closed) fails with, instead of reaching the database. */
export const STORE_CLOSED = 'This business store was closed.';

/** Without a dataDir the store lives in memory and is gone when closed. */
export async function openStoreFromPlan(plan: StorePlan, options: { tenantId?: string; dataDir?: string } = {}): Promise<LocalStore> {
  const { dataDir } = options;
  const release = dataDir ? await takeTurn(dataDir) : () => undefined;
  let db: PGliteInterface;
  try { db = await openEngine(dataDir); }
  catch (error) { release(); throw error; }
  const tenantId = options.tenantId ?? DEFAULT_TENANT_ID;
  let schemaStatus: LocalSchemaStatus;
  try {
    schemaStatus = await provisionLocalSchema(db, plan, tenantId);
  } catch (error) {
    let failure = error;
    try { await db.close(); }
    catch (closeError) { failure = new AggregateError([error, closeError], 'Opening the business store failed, and its database could not close cleanly.'); }
    finally { release(); }
    throw failure;
  }
  // PGlite's close() does not wait for queries already queued on the database: one that runs after it spins forever
  // inside Postgres and freezes the page (seen 2026-11-11: switching to the DEMO sample closed the account's store while
  // a directory read was waiting). So the store closes only once every query/transaction it took has finished, and takes no new ones.
  const active = new Set<Promise<unknown>>();
  let closing: Promise<void> | null = null;
  const admit = <T,>(perform: () => Promise<T>): Promise<T> => {
    if (closing) return Promise.reject(new Error(STORE_CLOSED));
    const operation = Promise.resolve().then(perform);
    active.add(operation);
    void operation.then(() => active.delete(operation), () => active.delete(operation));
    return operation;
  };
  return {
    tenantId,
    manifest: plan.manifest,
    sqlHashes: plan.sqlHashes,
    contractHash: plan.contractHash,
    schemaStatus,
    moneyEncoding: MONEY_ENCODING,
    schemaHealth: () => admit(() => localSchemaHealth(db, plan, schemaStatus.revision, tenantId)),
    query<T>(sql: string, params?: unknown[]): Promise<T[]> {
      return admit(async () => (await db.query<T>(sql, params as unknown[] | undefined)).rows);
    },
    transaction<T>(fn: (tx: Pick<LocalStore, 'query' | 'tenantId'>) => Promise<T>): Promise<T> {
      return admit(() => db.transaction((t) =>
        fn({ tenantId, query: async (sql: string, params?: unknown[]) => (await t.query(sql, params as unknown[] | undefined)).rows as never }),
      ));
    },
    close(): Promise<void> {
      closing ??= (async () => {
        // An admitted transaction may still be between queries. Finish it before terminating its runtime.
        await Promise.allSettled([...active]);
        try {
          await db.close();
        } finally {
          release();
        }
      })();
      return closing;
    },
  };
}

/** The store the canvas runs on: this account's, on disk. */
export async function openBusinessStore(account: string): Promise<LocalStore> {
  const store = await openStoreFromPlan(await loadBundledPlan(), { dataDir: businessDataDir(account) });
  return { ...store, accountId: account };
}
