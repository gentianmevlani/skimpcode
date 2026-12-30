/**
 * Lifetime ownership of a file data directory across OS processes, independent of PGlite SQL transactions.
 * idb:// stores are not held here: every window shares one elected engine (store-plan.ts, business-store.worker.ts),
 * so a second window reads and writes through it instead of waiting for the first to close.
 */
export async function acquireDatabaseOwnership(dataDir: string): Promise<() => void> {
  if (dataDir.startsWith('idb://')) throw new Error('idb:// stores share one engine through business-store.worker.ts; they take no ownership lock.');
  // Computed imports keep Node-only modules out of the renderer bundle.
  const load = (name: string) => import(/* @vite-ignore */ name);
  const fs = await load('node:fs/promises');
  const path = await load('node:path');
  const { DatabaseSync } = await load('node:sqlite');
  await fs.mkdir(path.resolve(dataDir), { recursive: true });
  const canonical = await fs.realpath(path.resolve(dataDir));
  const lock = new DatabaseSync(`${canonical}.ownership.sqlite`);
  const started = Date.now();
  try {
    for (;;) {
      try { lock.exec('BEGIN EXCLUSIVE'); break; }
      catch (error) {
        if (!String(error).includes('database is locked') || Date.now() - started > 60000) throw error;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
    }
  } catch (error) { lock.close(); throw error; }
  let released = false;
  return () => { if (!released) { released = true; try { lock.exec('ROLLBACK'); } finally { lock.close(); } } };
}
