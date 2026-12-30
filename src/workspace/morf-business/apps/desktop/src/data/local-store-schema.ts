import type { PGliteInterface } from '@electric-sql/pglite';
import { diffSchemaSql, schemaTableSignatures, type SchemaEvolutionReport } from '../../../../packages/codegen-postgres/src/schema-diff';
import { ANSWER_PROOFS_SQL } from './answer-proofs';
import { BILLING_ACTIONS_SQL } from './billing-actions';
import { FACTS_SQL } from './business-facts';
import type { StorePlan } from './store-plan';
import { MONEY_ENCODING } from './money';
import { OUTCOMES_SQL } from './outcomes-table';
import { RECORD_LOG_SQL } from './record-log';
import { REPLAY_TABLES_SQL } from './replay-tables';
import { SQUARE_SQL } from '../square/apply';
import { OS_RUNTIME_TABLES, OS_SCHEMA_SQL } from '../os/schema';

export const LOCAL_RUNTIME_TABLES = [
  'morf_store_schema_history',
  'morf_events',
  'morf_record_sources',
  'morf_import_batches',
  'morf_import_rows',
  'morf_answer_proofs',
  'morf_billing_actions',
  'morf_outcomes',
  ...OS_RUNTIME_TABLES,
  // Replay and connected-app bookkeeping (replay-tables.ts, square/apply.ts): outside the plan, made at every open below.
  'morf_replay_followed',
  'morf_replay_nights',
  'morf_square_gross',
  'morf_square_returns',
  'morf_connected_sync',
] as const;

/**
 * Side tables a feature makes on first use, outside the plan (Time warp: data/replay-tables.ts; Square and the connected
 * apps: square/apply.ts). The schema check ignores them like the runtime tables: counted in, the first Time warp night or
 * Square sync changed the catalog and every later open failed "differs from its checked history" (seen 2026-11-17 in the
 * real app, the desktop's business data could not open). New backups carry these tables (business-backup.ts).
 * tests/local-store-side-tables.test.ts fails when a new side table is made without being listed here.
 */
export const FEATURE_SIDE_TABLES = ['morf_replay_followed', 'morf_replay_nights', 'morf_square_gross', 'morf_square_returns', 'morf_connected_sync'] as const;

const IGNORED_SCHEMA_TABLES = ['morf_business_facts', ...LOCAL_RUNTIME_TABLES, ...FEATURE_SIDE_TABLES];

interface Sql { query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>; exec(sql: string): Promise<unknown> }
interface Revision { revision: number; parent_hash: string; entry_hash: string; contract_hash: string; schema_sql: string; views_sql: string | null; delta_sql: string; report_json: string; catalog_json: string; money_encoding: string }
interface PhysicalColumn { table_name: string; name: string; type: string; notNull: boolean; primaryKey: boolean }
export interface LocalSchemaStatus {
  revision: number;
  backfill: { table: string; column: string; missing: number }[];
  retained: string[];
}
const JOURNAL_SQL = `CREATE TABLE IF NOT EXISTS morf_store_schema_history (
  revision integer PRIMARY KEY, parent_hash text NOT NULL, entry_hash text NOT NULL,
  contract_hash text NOT NULL, schema_sql text NOT NULL, views_sql text,
  delta_sql text NOT NULL, report_json text NOT NULL, catalog_json text NOT NULL, money_encoding text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
);`;
const EMPTY_REPORT: SchemaEvolutionReport = { addedTables: [], addedColumns: [], backfill: [], rebuilt: [], dropped: [], retained: [], refused: [] };
const quote = (name: string) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error('The local schema contains an unsupported identifier.');
  return `"${name}"`;
};
async function hash(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
const digest = (row: Omit<Revision, 'entry_hash'>) => hash(JSON.stringify([row.revision, row.parent_hash, row.contract_hash, row.schema_sql, row.views_sql, row.delta_sql, row.report_json, row.catalog_json, row.money_encoding]));
async function history(tx: Sql): Promise<Revision[]> {
  const { rows } = await tx.query<Revision>(`SELECT revision, parent_hash, entry_hash, contract_hash, schema_sql, views_sql, delta_sql, report_json, catalog_json, money_encoding FROM morf_store_schema_history ORDER BY revision`);
  let previous = '';
  for (const [index, row] of rows.entries()) {
    if (row.revision !== index + 1 || row.parent_hash !== previous || row.entry_hash !== await digest(row)) throw new Error('The local schema history failed its integrity check. Restore a verified business backup.');
    if (row.money_encoding !== MONEY_ENCODING) throw new Error('The saved money encoding needs a reviewed migration. Existing amounts were preserved.');
    previous = row.entry_hash;
  }
  return rows;
}
async function physical(tx: Sql): Promise<PhysicalColumn[]> {
  return (await tx.query<PhysicalColumn>(`SELECT c.relname AS table_name, a.attname AS name,
    pg_catalog.format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS "notNull",
    EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.oid AND i.indisprimary AND a.attnum = ANY(i.indkey)) AS "primaryKey"
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
      AND c.relname <> ALL($1::text[]) ORDER BY c.relname, a.attnum`, [IGNORED_SCHEMA_TABLES])).rows;
}
/** Catalog definitions, not OIDs or row data: stable across restart and record edits. */
async function catalog(tx: Sql): Promise<string> {
  const { rows } = await tx.query<{ kind: string; name: string; body: string }>(`WITH business_tables AS (
    SELECT c.* FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      AND c.relname <> ALL($1::text[])
  )
  SELECT 'column' AS kind, c.relname || '.' || a.attname AS name,
    jsonb_build_object('type', format_type(a.atttypid, a.atttypmod), 'notNull', a.attnotnull,
      'default', pg_get_expr(d.adbin, d.adrelid), 'identity', a.attidentity, 'generated', a.attgenerated)::text AS body
    FROM business_tables c JOIN pg_attribute a ON a.attrelid = c.oid
    LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
    WHERE a.attnum > 0 AND NOT a.attisdropped
  UNION ALL SELECT 'table', c.relname, jsonb_build_object('rls', c.relrowsecurity, 'forceRls', c.relforcerowsecurity)::text FROM business_tables c
  UNION ALL SELECT 'constraint', c.relname || '.' || k.conname, jsonb_build_object('definition', pg_get_constraintdef(k.oid), 'validated', k.convalidated)::text
    FROM business_tables c JOIN pg_constraint k ON k.conrelid = c.oid
  UNION ALL SELECT 'index', c.relname || '.' || i.relname, pg_get_indexdef(i.oid)
    FROM business_tables c JOIN pg_index x ON x.indrelid = c.oid JOIN pg_class i ON i.oid = x.indexrelid
  UNION ALL SELECT 'policy', c.relname || '.' || p.polname,
    jsonb_build_object('command', p.polcmd, 'permissive', p.polpermissive, 'roles',
      (SELECT array_agg(CASE WHEN r = 0 THEN 'public' ELSE pg_get_userbyid(r)::text END ORDER BY r) FROM unnest(p.polroles) r),
      'using', pg_get_expr(p.polqual, p.polrelid), 'check', pg_get_expr(p.polwithcheck, p.polrelid))::text
    FROM business_tables c JOIN pg_policy p ON p.polrelid = c.oid
  UNION ALL SELECT 'trigger', c.relname || '.' || t.tgname, pg_get_triggerdef(t.oid)
    FROM business_tables c JOIN pg_trigger t ON t.tgrelid = c.oid WHERE NOT t.tgisinternal
  UNION ALL SELECT 'function', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_functiondef(p.oid)
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prokind IN ('f', 'p', 'w')
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
  ORDER BY kind, name`, [IGNORED_SCHEMA_TABLES]);
  return JSON.stringify(rows);
}
async function replaceViews(tx: Sql, previous: string | null, next: string | null) {
  if (previous === next) return;
  const names = [...(previous?.matchAll(/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+"public"\."(view_[a-z][a-z0-9_]*)"\s*\(/gi) ?? [])].map((match) => match[1]!);
  for (const name of new Set(names)) {
    const signatures = (await tx.query<{ identity: string }>(`SELECT p.oid::regprocedure::text AS identity FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = $1`, [name])).rows;
    if (signatures.length !== 1) throw new Error('A saved contract view is missing or ambiguous. Restore its checked definition before updating.');
    const identity = signatures[0]!.identity;
    if (!/^(?:public\.)?view_[a-z][a-z0-9_]*\([a-z ,]*\)$/.test(identity)) throw new Error('A saved contract view has an unsupported signature.');
    await tx.exec(`DROP FUNCTION ${identity};`);
  }
  if (next) await tx.exec(next);
}

async function appendRevision(tx: Sql, plan: Pick<StorePlan, 'schemaSql' | 'viewsSql' | 'contractHash'>, previous: Revision | undefined, delta: string, report: SchemaEvolutionReport): Promise<Revision> {
  const entry = {
    revision: (previous?.revision ?? 0) + 1, parent_hash: previous?.entry_hash ?? '',
    contract_hash: plan.contractHash, schema_sql: plan.schemaSql, views_sql: plan.viewsSql,
    delta_sql: delta, report_json: JSON.stringify(report), catalog_json: await catalog(tx), money_encoding: MONEY_ENCODING,
  };
  const entry_hash = await digest(entry);
  await tx.query(`INSERT INTO morf_store_schema_history (revision, parent_hash, entry_hash, contract_hash, schema_sql, views_sql, delta_sql, report_json, catalog_json, money_encoding) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`, [entry.revision, entry.parent_hash, entry_hash, entry.contract_hash, entry.schema_sql, entry.views_sql, entry.delta_sql, entry.report_json, entry.catalog_json, entry.money_encoding]);
  return { ...entry, entry_hash };
}

export async function localSchemaHealth(tx: Sql, plan: StorePlan, revision: number, tenantId: string): Promise<LocalSchemaStatus> {
  const actual = await physical(tx);
  const backfill: LocalSchemaStatus['backfill'] = [];
  const current = schemaTableSignatures(plan.schemaSql);
  for (const table of current) {
    const name = table.table.replace(/^public\./, '');
    const scoped = table.columns.some((column) => column.name === 'organization_id');
    for (const column of table.columns) {
      if (!column.notNull || actual.find((item) => item.table_name === name && item.name === column.name)?.notNull) continue;
      const result = await tx.query<{ missing: number }>(`SELECT count(*)::int AS missing FROM ${quote(name)} WHERE ${quote(column.name)} IS NULL${scoped ? ' AND organization_id = $1' : ''}`, scoped ? [tenantId] : []);
      if (result.rows[0]?.missing) backfill.push({ table: name, column: column.name, missing: result.rows[0].missing });
    }
  }
  const active = new Map(current.map((table) => [table.table.replace(/^public\./, ''), new Set(table.columns.map((column) => column.name))]));
  const retained = actual.filter((column) => !active.get(column.table_name)?.has(column.name)).map((column) => `${column.table_name}.${column.name}`);
  return { revision, backfill, retained };
}

/** The schema, views and history move together; failure leaves the prior version intact. */
export async function provisionLocalSchema(db: PGliteInterface, plan: StorePlan, tenantId: string): Promise<LocalSchemaStatus> {
  return db.transaction(async (tx) => {
    const existed = (await tx.query<{ present: boolean }>(`SELECT to_regclass('public.morf_store_schema_history') IS NOT NULL AS present`)).rows[0]!.present;
    await tx.exec(JOURNAL_SQL);
    const revisions = await history(tx);
    let previous = revisions.at(-1);
    if (!previous && (await physical(tx)).length) {
      if (existed) throw new Error('The local schema history is empty. Restore a verified business backup.');
      // Frozen compiler output from the supported pre-journal desktop contract.
      // Matching includes constraints, policies, views and indexes, not just table names.
      const legacy = (await import('./supported-legacy-schema.json')).default;
      if (await catalog(tx) !== JSON.stringify(legacy.catalog)) throw new Error('This pre-journal business store does not match a supported legacy schema. A reviewed migration is required. Existing records were preserved.');
      for (const table of legacy.moneyColumns) {
        const [amounts] = (await tx.query<{ present: boolean }>(`SELECT EXISTS(SELECT 1 FROM ${quote(table.table)} WHERE ${table.columns.map((column) => `${quote(column)} <> 0`).join(' OR ')}) AS present`)).rows;
        if (amounts?.present) throw new Error('This legacy business contains amounts without a verified money encoding. Reconcile the source amounts before migration. Existing amounts were preserved.');
      }
      previous = await appendRevision(tx, legacy.plan, undefined, '', EMPTY_REPORT);
    }
    let report = EMPTY_REPORT;
    let delta = plan.schemaSql;
    if (previous) {
      if (previous.catalog_json !== await catalog(tx)) throw new Error('The saved business schema differs from its checked history. A reviewed migration is required. Existing records were preserved.');
      const diff = diffSchemaSql(previous.schema_sql, plan.schemaSql);
      if (diff.report.refused.length) throw new Error(`Local schema evolution refused: ${diff.report.refused.join('; ')}`);
      report = diff.report; delta = diff.statements.join('\n\n');
    }
    const changed = !previous || previous.schema_sql !== plan.schemaSql || previous.views_sql !== plan.viewsSql || previous.contract_hash !== plan.contractHash;
    let revision = previous?.revision ?? 0;
    if (changed) {
      if (delta) await tx.exec(delta);
      await replaceViews(tx, previous?.views_sql ?? null, plan.viewsSql);
      revision = (await appendRevision(tx, plan, previous, delta, report)).revision;
    }
    await tx.exec(FACTS_SQL);
    await tx.exec(RECORD_LOG_SQL);
    await tx.exec(ANSWER_PROOFS_SQL);
    await tx.exec(BILLING_ACTIONS_SQL);
    await tx.exec(OUTCOMES_SQL);
    await tx.exec(OS_SCHEMA_SQL);
    for (const sql of [...REPLAY_TABLES_SQL, ...SQUARE_SQL]) await tx.exec(sql);
    await tx.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
    return localSchemaHealth(tx, plan, revision, tenantId);
  });
}
