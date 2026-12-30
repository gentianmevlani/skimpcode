/**
 * Where Morf keeps the Replay rules the owner switched on (morf_replay_followed) and the last nights of overnight replays
 * (morf_replay_nights). Local tables, like morf_outcomes: not in the plan, so they never reach the iPhone copy. Created on first use,
 * idempotently (ensureReplayTables), so a store already on disk gains them in place and a sample store (in memory) keeps its own rows
 * inside itself. Times are ISO text, so they sort as written. No CHECK constraints: a new status needs no migration.
 */
import type { LocalStore } from './local-store';

export const REPLAY_FOLLOWED_TABLE = 'morf_replay_followed';
export const REPLAY_NIGHTS_TABLE = 'morf_replay_nights';
/** The nights kept; older ones are deleted when a new one is stored. */
export const NIGHTS_KEPT = 14;

export const REPLAY_TABLES_SQL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS ${REPLAY_FOLLOWED_TABLE} (id uuid PRIMARY KEY, organization_id uuid NOT NULL, rule jsonb NOT NULL, title text NOT NULL, started_at text NOT NULL, predicted_per_month double precision NOT NULL, status text NOT NULL, stopped_at text)`,
  `CREATE INDEX IF NOT EXISTS ${REPLAY_FOLLOWED_TABLE}_by_org ON ${REPLAY_FOLLOWED_TABLE} (organization_id, status)`,
  `CREATE TABLE IF NOT EXISTS ${REPLAY_NIGHTS_TABLE} (id uuid PRIMARY KEY, organization_id uuid NOT NULL, ran_at text NOT NULL, run jsonb NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS ${REPLAY_NIGHTS_TABLE}_by_org ON ${REPLAY_NIGHTS_TABLE} (organization_id, ran_at)`,
];

type TableStore = Pick<LocalStore, 'query' | 'tenantId'>;
const ready = new WeakSet<object>();

/** Makes the two tables if they are missing. Cheap after the first call per store object. */
export async function ensureReplayTables(store: TableStore): Promise<void> {
  if (ready.has(store)) return;
  for (const sql of REPLAY_TABLES_SQL) await store.query(sql);
  ready.add(store);
}
