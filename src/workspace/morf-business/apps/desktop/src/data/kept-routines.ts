/**
 * "Keep doing it this way" for the makers, in the living-software engine. A routine Morf learned by watching the owner
 * once (src/routines/routines.ts) is kept as a LivingTool whose active LivingToolVersion holds its exact steps as
 * `contract_source` (hashed, versioned), and every keep, change, run and forget is a LivingToolEvent. So a kept tool
 * lives in the account's business store: it is backed up and restored with the business, its history answers "What
 * changed?", and it opens and runs with no model, because its steps are data the makers already execute.
 *
 * Keeping a tool grants nothing else: it never becomes a scheduled BusinessRoutine (a separate opt-in), and steps that
 * reach other people still stop for the owner inside the maker. Every write passes the business write authority.
 */
import { parseRoutines, type Routine, type RoutineTool } from '../routines/routines';
import { extrasHash } from './extras-hash';
import type { WriteAuthorizer } from './local-writer';
import type { LocalStore } from './store-plan';

type Sql = Pick<LocalStore, 'query'>;
export type KeptOperation = 'keep-routine' | 'change-routine' | 'run-routine' | 'forget-routine';
const SLUG = /^kept-[A-Za-z0-9_-]{1,64}$/;
export const keptSlug = (id: string): string => `kept-${id}`;

/** What a version holds: the routine without its use counters, so the same steps always hash the same. */
export function keptSource(routine: Routine): string {
  const { runs: _runs, lastRunAt: _last, ...definition } = routine;
  return JSON.stringify(definition);
}

export interface KeptChange { readonly at: string; readonly operation: string; readonly summary: string }

const SUMMARY: Record<KeptOperation, (name: string) => string> = {
  'keep-routine': (n) => `Kept “${n}” in Your tools`,
  'change-routine': (n) => `Changed how “${n}” works`,
  'run-routine': (n) => `Ran “${n}”`,
  'forget-routine': (n) => `Removed “${n}” from Your tools`,
};

export function createKeptRoutines(store: LocalStore, authorize: WriteAuthorizer) {
  const tenant = store.tenantId;

  async function write<T>(operation: KeptOperation, slug: string, name: string, perform: (tx: Sql) => Promise<{ result: T; hash: string }>, extra: Record<string, unknown> = {}): Promise<T> {
    if (!SLUG.test(slug)) throw new Error('That tool is not one SkimpCode kept.');
    const verdict = await authorize({ entity: 'KeptToolOperation', op: 'insert', values: { operation, slug, ...extra } }, { tenantId: tenant });
    if (!verdict.allowed) throw new Error(verdict.reason ?? 'Keeping this tool was not allowed.');
    if (!store.transaction) throw new Error('Kept tools need the business store.');
    return store.transaction(async (tx) => {
      const { result, hash } = await perform(tx);
      await tx.query(`INSERT INTO living_tool_events (id, tool_slug, operation, subject_id, summary, source_hash, created_at, organization_id)
        SELECT gen_random_uuid(), $1, $2, NULL, $3, $4,
          GREATEST(clock_timestamp(), COALESCE(MAX(created_at) + interval '1 microsecond', clock_timestamp())), $5
        FROM living_tool_events WHERE organization_id = $5 AND tool_slug = $1`, [slug, operation, SUMMARY[operation](name).slice(0, 300), hash, tenant]);
      return result;
    });
  }

  async function saveVersion(tx: Sql, routine: Routine, summary: string): Promise<{ id: string; hash: string }> {
    const source = keptSource(routine);
    if (!parseRoutines([JSON.parse(source)]).length) throw new Error('SkimpCode could not keep that: its steps did not check out.');
    const hash = await extrasHash(`morf-kept-routine-v1\n${tenant}\n${source}`);
    const [version] = await tx.query<{ id: string; source_hash: string; contract_source: string }>(`INSERT INTO living_tool_versions (source_hash, contract_source, summary, created_at, organization_id, id)
      VALUES ($1, $2, $3, now(), $4, gen_random_uuid()) ON CONFLICT (organization_id, source_hash) DO UPDATE SET source_hash = EXCLUDED.source_hash
      RETURNING id, source_hash, contract_source`, [hash, source, summary.slice(0, 300), tenant]);
    if (!version || version.source_hash !== hash || version.contract_source !== source) throw new Error('The kept tool failed its integrity check.');
    return { id: version.id, hash };
  }

  /** The kept tools, newest first, with how often each ran. Reads only: works with no model and no network. */
  async function list(tool?: RoutineTool): Promise<Routine[]> {
    const rows = await store.query<{ slug: string; name: string; contract_source: string; created_at: Date | string; runs: number | string; last_run: Date | string | null }>(`
      SELECT t.slug, t.name, v.contract_source, v.created_at,
        (SELECT count(*) FROM living_tool_events e WHERE e.organization_id = t.organization_id AND e.tool_slug = t.slug AND e.operation = 'run-routine') AS runs,
        (SELECT max(e.created_at) FROM living_tool_events e WHERE e.organization_id = t.organization_id AND e.tool_slug = t.slug AND e.operation = 'run-routine') AS last_run
      FROM living_tools t JOIN living_tool_versions v ON v.id = t.active_version_id AND v.organization_id = t.organization_id
      WHERE t.organization_id = $1 AND t.slug LIKE 'kept-%' ORDER BY v.created_at DESC`, [tenant]);
    const out: Routine[] = [];
    for (const row of rows) {
      let parsed: unknown;
      try { parsed = JSON.parse(row.contract_source); } catch { continue; }
      const [routine] = parseRoutines([{ ...(parsed as object), runs: Number(row.runs) || 0, ...(row.last_run ? { lastRunAt: new Date(row.last_run).getTime() } : {}) }]);
      if (!routine || keptSlug(routine.id) !== row.slug || (tool && routine.tool !== tool)) continue;
      out.push({ ...routine, name: row.name });
    }
    return out;
  }

  /** Keep a routine (or a new version of one already kept: the same id). */
  async function keep(routine: Routine): Promise<void> {
    const slug = keptSlug(routine.id);
    const existing = await store.query<{ slug: string }>('SELECT slug FROM living_tools WHERE organization_id = $1 AND slug = $2', [tenant, slug]);
    const operation: KeptOperation = existing.length ? 'change-routine' : 'keep-routine';
    await write(operation, slug, routine.name, async (tx) => {
      const version = await saveVersion(tx, routine, operation === 'keep-routine' ? `Kept after watching once: ${routine.name}` : `Changed: ${routine.name}`);
      await tx.query(`INSERT INTO living_tools (id, slug, name, active_version_id, organization_id) VALUES (gen_random_uuid(), $1, $2, $3, $4)
        ON CONFLICT (organization_id, slug) DO UPDATE SET name = EXCLUDED.name, active_version_id = EXCLUDED.active_version_id`, [slug, routine.name.slice(0, 120), version.id, tenant]);
      return { result: undefined, hash: version.hash };
    }, { tool: routine.tool });
  }

  /** Log one use. The steps themselves ran through their maker; this is the record that it happened. */
  async function ran(routine: Routine): Promise<void> {
    const slug = keptSlug(routine.id);
    await write('run-routine', slug, routine.name, async (tx) => {
      const [row] = await tx.query<{ source_hash: string }>(`SELECT v.source_hash FROM living_tools t JOIN living_tool_versions v ON v.id = t.active_version_id AND v.organization_id = t.organization_id
        WHERE t.organization_id = $1 AND t.slug = $2`, [tenant, slug]);
      if (!row) throw new Error('That tool is no longer kept.');
      return { result: undefined, hash: row.source_hash };
    });
  }

  /** Take it off Your tools. Its versions and history stay. */
  async function forget(routine: Routine): Promise<void> {
    const slug = keptSlug(routine.id);
    await write('forget-routine', slug, routine.name, async (tx) => {
      const [row] = await tx.query<{ source_hash: string }>(`SELECT v.source_hash FROM living_tools t JOIN living_tool_versions v ON v.id = t.active_version_id AND v.organization_id = t.organization_id
        WHERE t.organization_id = $1 AND t.slug = $2`, [tenant, slug]);
      if (!row) throw new Error('That tool is no longer kept.');
      await tx.query('DELETE FROM living_tools WHERE organization_id = $1 AND slug = $2', [tenant, slug]);
      return { result: undefined, hash: row.source_hash };
    });
  }

  /** What changed, newest first: keeps, changes, runs and removals. */
  async function history(routine: Pick<Routine, 'id'>): Promise<KeptChange[]> {
    const rows = await store.query<{ created_at: Date | string; operation: string; summary: string }>(`SELECT created_at, operation, summary FROM living_tool_events
      WHERE organization_id = $1 AND tool_slug = $2 ORDER BY created_at DESC, id DESC LIMIT 100`, [tenant, keptSlug(routine.id)]);
    return rows.map((r) => ({ at: new Date(r.created_at).toISOString(), operation: r.operation, summary: r.summary }));
  }

  return { list, keep, ran, forget, history };
}

export type KeptRoutines = ReturnType<typeof createKeptRoutines>;
