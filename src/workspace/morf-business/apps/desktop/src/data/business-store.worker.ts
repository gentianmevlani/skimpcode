/**
 * The one database engine behind an account's on-device store (store-plan.ts, idb:// directories).
 *
 * Every Morf window (the desktop on each monitor, the Morf window's Workspace) starts this worker. PGlite's worker
 * elects one of them leader with a Web Lock; only the leader runs Postgres over the IndexedDB files, and every other
 * window's queries and transactions go to it over a BroadcastChannel. Two engines never sync their own copies over
 * each other, and no window waits for another to close before it can read. When the leader's window goes, another
 * worker takes over from what is saved.
 */
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { worker } from '@electric-sql/pglite/worker';

/** What the window's opener listens for: an engine that cannot start must fail the open, not leave it waiting. */
export const STORE_ENGINE_FAILED = 'morf-store-engine-failed';

const fail = (error: unknown) => postMessage({ type: STORE_ENGINE_FAILED, message: error instanceof Error ? error.message : String(error) });
addEventListener('unhandledrejection', (event) => fail((event as PromiseRejectionEvent).reason));

void worker({
  init: async (options) => {
    try {
      // Every query otherwise waits for a walk over all database files in IndexedDB: opening took 22 s and a page 15 s.
      // The save now follows each query, so only a crash within that moment can lose the last change.
      const db = new PGlite({ dataDir: options.dataDir, extensions: { pgcrypto }, relaxedDurability: true });
      await db.waitReady;
      return db;
    } catch (error) {
      fail(error);
      throw error;
    }
  },
}).catch(fail);
