import { loadBundledPlan, type LocalStore, type StorePlan } from './store-plan';
import { FEATURE_SIDE_TABLES, LOCAL_RUNTIME_TABLES } from './local-store-schema';
import type { WriteAuthorizer } from './local-writer';
import { extrasHash } from './extras-rules';
import { createExtrasTool } from './extras-tool';
import { createJobsTool } from './jobs-tool';
import { validateBusinessSourceBindings } from './business-import';
import { MONEY_ENCODING, majorToCents } from './money';
import { createInventoryTool } from './inventory-tool';
import { validateBusinessRoutineRecords } from './business-routines';
import { validateJobHandoffRecords } from './job-handoffs';
import { holdRestoredCustomerUpdates, validateCustomerUpdates } from './customer-updates';
import { validateExtraInvoiceRecords } from './extra-invoice-ledger';
import { validateNativeInvoiceRecordsInTransaction } from './native-invoice-runtime';
import { isKnownPredecessor, openKnownPredecessorStage } from './known-predecessor-recovery';

type Sql = Pick<LocalStore, 'query'>;
type Row = Record<string, unknown>;
interface Column { name: string; type: string; nullable: string; generated: string; money?: true }
interface Reference { name: string; table: string; column: string; target: string; targetColumn: string }
interface TableShape { name: string; columns: Column[]; parent?: { table: string; column: string } }
interface Schema { tables: TableShape[]; references: Reference[] }
interface Payload { contractHash: string; tenantId: string; accountBinding: string | null; moneyEncoding: typeof MONEY_ENCODING; createdAt: string; schema: Schema; tables: Record<string, Row[]> }
interface Backup { format: 'morf-business-backup'; version: 2; checksum: string; payload: Payload }
export interface BackupSummary { records: number; tables: { name: string; count: number }[] }
const MAX_BYTES = 25 * 1024 * 1024;
const MAX_ROWS = 100_000;
const RUNTIME_KEYS: Readonly<Record<string, readonly string[]>> = {
  morf_events: ['id'],
  morf_record_sources: ['entity', 'record_id'],
  morf_import_batches: ['id'],
  morf_import_rows: ['batch_id', 'row_number'],
  morf_answer_proofs: ['key'],
  morf_billing_actions: ['id'],
  morf_outcomes: ['id'],
  morf_replay_followed: ['id'],
  morf_replay_nights: ['id'],
  morf_square_gross: ['id'],
  morf_square_returns: ['id'],
  morf_connected_sync: ['source'],
};
/**
 * Time Warp and connected apps made these tables on first use in older versions.
 * New backups carry them; older backups have the same shape except for these tables.
 */
const isFeatureSideTable = (name: string) => FEATURE_SIDE_TABLES.some((table) => table === name);
const recordKeys = (table: TableShape): readonly string[] => RUNTIME_KEYS[table.name] ?? [table.columns.some((column) => column.name === 'organization_id') || table.parent ? 'id' : 'key'];
function preciseJson(value: unknown): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value));
  if (Array.isArray(value)) return value.every(preciseJson);
  return object(value) && Object.values(value).every(preciseJson);
}
const object = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value);
const exact = (value: Row, keys: string[]) => Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const quote = (name: string): string => {
  if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error('The business schema contains an unsupported identifier.');
  return `"${name}"`;
};

/** Stable JSON bytes for corruption detection. This checksum does not authenticate the file's author. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (object(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new Error('The backup contains an unsupported value.');
  return encoded;
}
function summary(payload: Payload): BackupSummary {
  const tables = Object.entries(payload.tables).map(([name, rows]) => ({ name, count: rows.length })).sort((a, b) => a.name.localeCompare(b.name));
  return { records: tables.reduce((total, table) => total + table.count, 0), tables };
}

/** Append-only revision chains must be inserted parent first, regardless of their UUID order. */
function orderedRows(table: string, rows: Row[], references: Reference[]): Row[] {
  const groups = new Map<string, Reference[]>();
  for (const reference of references.filter((entry) => entry.table === table && entry.target === table)) {
    groups.set(reference.name, [...(groups.get(reference.name) ?? []), reference]);
  }
  if (!groups.size || rows.length < 2) return rows;
  const parents = rows.map(() => new Set<number>());
  const children = rows.map(() => new Set<number>());
  for (const group of groups.values()) {
    const identities = new Map(rows.map((row, index) => [canonical(group.map((reference) => row[reference.targetColumn])), index]));
    rows.forEach((row, index) => {
      const values = group.map((reference) => row[reference.column]);
      if (values.some((value) => value === null)) return;
      const parent = identities.get(canonical(values));
      if (parent === undefined) throw new Error(`The backup has an unresolved relationship in ${table}.`);
      // PostgreSQL permits a row to reference itself within its own INSERT.
      if (parent !== index) { parents[index]!.add(parent); children[parent]!.add(index); }
    });
  }
  const ready = parents.flatMap((entries, index) => entries.size ? [] : [index]);
  const result: Row[] = [];
  for (let cursor = 0; cursor < ready.length; cursor++) {
    const index = ready[cursor]!;
    result.push(rows[index]!);
    for (const child of children[index]!) {
      parents[child]!.delete(index);
      if (!parents[child]!.size) ready.push(child);
    }
  }
  if (result.length !== rows.length) throw new Error(`The backup has a cyclic revision history in ${table}.`);
  return result;
}

/** The explicit plan is private and used only for a reviewed, volatile predecessor stage. */
function createRecoveryCore(store: LocalStore, authorize: WriteAuthorizer, trustedPlan?: StorePlan) {
  const accountBinding = () => store.accountId ? extrasHash(`morf-business-account:${store.accountId}`) : Promise.resolve(null);
  async function permitted(operation: 'export-backup' | 'restore-backup', checksum?: string) {
    const verdict = await authorize({ entity: 'BusinessRecovery', op: 'insert', values: { operation, ...(checksum ? { checksum } : {}) } }, { tenantId: store.tenantId });
    if (!verdict.allowed) throw new Error(verdict.reason ?? 'Business recovery was denied.');
    if (!store.transaction) throw new Error('Business recovery needs an atomic business store.');
  }
  async function schema(tx: Sql): Promise<Schema> {
    const plan = trustedPlan ?? await loadBundledPlan();
    if (plan.contractHash !== store.contractHash) throw new Error('The open business store does not match this backup format.');
    if (store.moneyEncoding !== MONEY_ENCODING) throw new Error('Business recovery requires a verified money encoding. Existing amounts were preserved.');
    // The immutable predecessor file predates these side tables. Its exact reader
    // stays unchanged; current backups preserve the record book and saved work.
    const runtimeNames = isKnownPredecessor(plan.contractHash) ? [] : Object.keys(RUNTIME_KEYS);
    const names = [...Object.values(plan.entities).map((entity) => entity.table), ...Object.keys(plan.historyTables ?? {}), 'morf_business_facts', ...runtimeNames].sort();
    const retained = await tx.query<{ name: string }>(`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND NOT (table_name = ANY($2::text[])) AND NOT (table_name = ANY($1::text[])) ORDER BY table_name`, [names, [...LOCAL_RUNTIME_TABLES, ...FEATURE_SIDE_TABLES]]);
    if (retained.length) throw new Error('Earlier business tables need a reviewed recovery migration. Nothing was omitted from a backup.');
    const columns = await tx.query<Column & { table_name: string }>(`SELECT table_name, column_name AS name, data_type AS type, is_nullable AS nullable, is_generated AS generated
      FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ANY($1::text[]) ORDER BY table_name, ordinal_position`, [names]);
    const references = await tx.query<Reference>(`SELECT c.conname AS name, t.relname AS table, a.attname AS column, p.relname AS target, b.attname AS "targetColumn"
      FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace
      JOIN pg_class p ON p.oid = c.confrelid
      JOIN LATERAL unnest(c.conkey) WITH ORDINALITY child(attnum, position) ON true
      JOIN LATERAL unnest(c.confkey) WITH ORDINALITY parent(attnum, position) ON parent.position = child.position
      JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = child.attnum
      JOIN pg_attribute b ON b.attrelid = p.oid AND b.attnum = parent.attnum
      WHERE c.contype = 'f' AND n.nspname = 'public' AND t.relname = ANY($1::text[])
      ORDER BY t.relname, c.conname, child.position`, [names]);
    for (const [name, history] of Object.entries(plan.historyTables ?? {})) {
      if (!Object.values(plan.entities).some((entity) => entity.table === history.parentTable)) throw new Error('A history table has an unsupported parent identity.');
      const [orphan] = await tx.query<{ present: boolean }>(`SELECT EXISTS(SELECT 1 FROM ${quote(name)} h WHERE NOT EXISTS(SELECT 1 FROM ${quote(history.parentTable)} p WHERE p.id = h.${quote(history.column)})) AS present`);
      if (orphan?.present) throw new Error('Saved business history has an unresolved parent identity. Existing records were preserved.');
      references.push({ name: 'morf_history_parent', table: name, column: history.column, target: history.parentTable, targetColumn: 'id' });
    }
    const tables = names.map((name) => {
      const money = Object.values(plan.entities).find((entity) => entity.table === name)?.moneyColumns ?? [];
      const fields = columns.filter((column) => column.table_name === name).map(({ table_name: _, ...column }) => money.includes(column.name) ? { ...column, money: true as const } : column);
      if (!fields.length || fields.some((column) => column.generated !== 'NEVER')) throw new Error('This business schema needs a newer recovery format.');
      const parent = plan.historyTables?.[name];
      return { name, columns: fields, ...(parent ? { parent: { table: parent.parentTable, column: parent.column } } : {}) };
    });
    return { tables, references };
  }
  async function collect(tx: Sql, shape: Schema): Promise<Record<string, Row[]>> {
    const tables: Record<string, Row[]> = {};
    for (const table of shape.tables) {
      const scoped = table.columns.some((column) => column.name === 'organization_id');
      // Text preserves date types and timestamp microseconds; JS Date would lose evidence ordering.
      const fields = table.columns.map((column) => {
        const name = quote(column.name);
        if (column.type === 'timestamp with time zone') return `to_char(${name} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS ${name}`;
        if (column.type === 'timestamp without time zone') return `to_char(${name}, 'YYYY-MM-DD"T"HH24:MI:SS.US') AS ${name}`;
        if (column.type === 'date') return `to_char(${name}, 'YYYY-MM-DD') AS ${name}`;
        if (RUNTIME_KEYS[table.name] && column.type === 'bigint') return `${name}::text AS ${name}`;
        return name;
      });
      const where = scoped ? ' WHERE organization_id = $1' : table.parent ? ` WHERE EXISTS(SELECT 1 FROM ${quote(table.parent.table)} p WHERE p.id = ${quote(table.name)}.${quote(table.parent.column)} AND p.organization_id = $1)` : '';
      const rows = await tx.query<Row>(`SELECT ${fields.join(', ')} FROM ${quote(table.name)}${where} ORDER BY ${recordKeys(table).map(quote).join(', ')} LIMIT ${MAX_ROWS + 1}`, scoped || table.parent ? [store.tenantId] : []);
      if (rows.length > MAX_ROWS) throw new Error('This business exceeds the 100,000-record recovery limit per table.');
      tables[table.name] = JSON.parse(JSON.stringify(rows, (_key, value) => typeof value === 'bigint' ? String(value) : value));
    }
    return tables;
  }
  function checkRows(payload: Payload, shape: Schema) {
    if (canonical(payload.schema) !== canonical(shape) || !exact(payload.tables, shape.tables.map((table) => table.name))) throw new Error('The backup schema differs from this version of SkimpCode.');
    let count = 0;
    for (const table of shape.tables) {
      const rows = payload.tables[table.name];
      if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new Error('The backup record count is invalid.');
      count += rows.length;
      if (count > MAX_ROWS) throw new Error('The backup exceeds the 100,000-record recovery limit.');
      const seen = new Set<string>();
      for (const row of rows) {
        if (!object(row) || !exact(row, table.columns.map((column) => column.name))) throw new Error('A backup record has unexpected or missing columns.');
        if (Object.hasOwn(row, 'organization_id') && row.organization_id !== store.tenantId) throw new Error('The backup contains records from another business.');
        const identities = recordKeys(table).map((key) => row[key]);
        if (identities.some((value) => typeof value !== 'string' && typeof value !== 'number' || value === '' || typeof value === 'number' && !Number.isSafeInteger(value))) throw new Error('The backup contains missing or repeated record identities.');
        const id = canonical(identities);
        if (seen.has(id)) throw new Error('The backup contains missing or repeated record identities.');
        seen.add(id);
        for (const [key, value] of Object.entries(row)) {
          if (key === 'value' && table.name === 'morf_business_facts') continue;
          const column = table.columns.find((column) => column.name === key);
          if (RUNTIME_KEYS[table.name] && (column?.type === 'jsonb' || column?.type === 'json')) {
            if (!preciseJson(value)) throw new Error('A backup record has an unsupported or imprecise value.');
            continue;
          }
          if (value !== null && !['string', 'number', 'boolean'].includes(typeof value) || typeof value === 'number' && (!Number.isFinite(value) || Number.isInteger(value) && !Number.isSafeInteger(value))) throw new Error('A backup record has an unsupported or imprecise value.');
          if (value !== null && table.columns.find((column) => column.name === key)?.money) majorToCents(value);
        }
      }
    }
    const constraints = new Map<string, Reference[]>();
    for (const reference of shape.references) {
      const key = `${reference.table}:${reference.name}`;
      constraints.set(key, [...(constraints.get(key) ?? []), reference]);
    }
    for (const references of constraints.values()) {
      const first = references[0]!;
      const parents = payload.tables[first.target];
      if (!parents) throw new Error('The backup references a table outside this business format.');
      const parentKeys = new Set(parents.map((row) => canonical(references.map((reference) => row[reference.targetColumn]))));
      for (const row of payload.tables[first.table]!) {
        const values = references.map((reference) => row[reference.column]);
        if (values.some((value) => value === null)) continue;
        if (!parentKeys.has(canonical(values))) throw new Error(`The backup has an unresolved relationship in ${first.table}.`);
      }
    }
  }
  async function parseFile(text: string, tx: Sql): Promise<Backup> {
    if (typeof text !== 'string' || new TextEncoder().encode(text).length > MAX_BYTES) throw new Error('Choose a business backup no larger than 25 MB.');
    let raw: unknown;
    try { raw = JSON.parse(text); } catch { throw new Error('This file is not a readable SkimpCode business backup.'); }
    if (!object(raw) || !exact(raw, ['format', 'version', 'checksum', 'payload']) || raw.format !== 'morf-business-backup' || raw.version !== 2 || typeof raw.checksum !== 'string' || !object(raw.payload)) throw new Error('This file is not a supported SkimpCode business backup. Older amounts need a reviewed encoding migration.');
    const payload = raw.payload;
    if (!exact(payload, ['contractHash', 'tenantId', 'accountBinding', 'moneyEncoding', 'createdAt', 'schema', 'tables']) || payload.contractHash !== store.contractHash) throw new Error('This backup needs the matching SkimpCode business contract.');
    if (payload.moneyEncoding !== MONEY_ENCODING) throw new Error('The backup money encoding needs a reviewed migration.');
    if (payload.tenantId !== store.tenantId) throw new Error('This backup belongs to another business.');
    if (payload.accountBinding !== await accountBinding()) throw new Error('This backup belongs to another account. Sign in with the account that created it.');
    if (typeof payload.createdAt !== 'string' || !Number.isFinite(Date.parse(payload.createdAt)) || !object(payload.schema) || !object(payload.tables)) throw new Error('The backup metadata is invalid.');
    if (await extrasHash(canonical(payload)) !== raw.checksum) throw new Error('The backup checksum does not match. Choose an intact backup.');
    const shape = await schema(tx);
    // Match the exact earlier shape before adding empty tables, so a destination with
    // existing Replay or sync records still cannot be overwritten.
    const legacy = FEATURE_SIDE_TABLES.every((name) => !Object.hasOwn(payload.tables as Row, name));
    const fileShape = legacy ? {
      tables: shape.tables.filter(({ name }) => !isFeatureSideTable(name)),
      references: shape.references.filter(({ table, target }) => !isFeatureSideTable(table) && !isFeatureSideTable(target)),
    } : shape;
    // Runtime shape is now checked against the host catalog before any value reaches SQL.
    const checked: Payload = { contractHash: store.contractHash, tenantId: store.tenantId, accountBinding: await accountBinding(), moneyEncoding: MONEY_ENCODING, createdAt: payload.createdAt, schema: shape, tables: {} };
    for (const name of Object.keys(payload.tables)) {
      const rows: unknown = payload.tables[name];
      if (!Array.isArray(rows) || !rows.every(object)) throw new Error('The backup records are invalid.');
      checked.tables[name] = rows;
    }
    if (canonical(payload.schema) !== canonical(fileShape)) throw new Error('The backup schema differs from this version of SkimpCode.');
    checkRows({ ...checked, schema: fileShape }, fileShape);
    for (const { name } of shape.tables) {
      if (legacy && isFeatureSideTable(name)) checked.tables[name] = [];
    }
    return { format: 'morf-business-backup', version: 2, checksum: raw.checksum, payload: checked };
  }
  async function ensureEmpty(tx: Sql, shape: Schema) {
    const records = await collect(tx, shape);
    if (Object.values(records).some((rows) => rows.length)) throw new Error('Restore requires an empty business store. Existing records were preserved.');
  }
  async function snapshot(tx: Sql, createdAt = new Date().toISOString()): Promise<Backup> {
    const shape = await schema(tx);
    await validateBusinessSourceBindings(tx, store.tenantId);
    await validateExtraInvoiceRecords(tx, store.tenantId);
    if (shape.tables.some((table) => table.name === 'invoice_sources')) await validateNativeInvoiceRecordsInTransaction(store, tx);
    const payload: Payload = { contractHash: store.contractHash, tenantId: store.tenantId, accountBinding: await accountBinding(), moneyEncoding: MONEY_ENCODING, createdAt, schema: shape, tables: await collect(tx, shape) };
    checkRows(payload, shape);
    return { format: 'morf-business-backup', version: 2, checksum: await extrasHash(canonical(payload)), payload };
  }
  async function exportBackup() {
    await permitted('export-backup');
    return store.transaction!(async (tx) => {
      const backup = await snapshot(tx);
      const text = JSON.stringify(backup, null, 2);
      if (new TextEncoder().encode(text).length > MAX_BYTES) throw new Error('This business exceeds the 25 MB recovery format limit.');
      return { text, checksum: backup.checksum, summary: summary(backup.payload) };
    });
  }
  async function validateRestoredRecords(tx: Sql, shape: Schema): Promise<void> {
    await validateExtraInvoiceRecords(tx, store.tenantId);
    if (shape.tables.some((table) => table.name === 'invoice_sources')) await validateNativeInvoiceRecordsInTransaction(store, tx);
    await createExtrasTool({ ...store, query: tx.query, transaction: undefined }, async () => ({ allowed: false })).read();
    await createJobsTool({ ...store, query: tx.query, transaction: undefined }, async () => ({ allowed: false })).read();
    await createInventoryTool({ ...store, query: tx.query, transaction: undefined }, async () => ({ allowed: false })).validateIntegrity();
    await validateBusinessRoutineRecords(tx, store.tenantId);
    await validateJobHandoffRecords(tx, store.tenantId);
    await validateCustomerUpdates(store, tx);
    await validateBusinessSourceBindings(tx, store.tenantId);
  }
  async function restoreRecords(tx: Sql, backup: Backup, deliveryChecksum: string | null) {
    const shape = backup.payload.schema;
    await ensureEmpty(tx, shape);
    const remaining = new Set(shape.tables.map((table) => table.name));
    while (remaining.size) {
      const next = [...remaining].find((name) => !shape.references.some((reference) => reference.table === name && reference.target !== name && remaining.has(reference.target)));
      if (!next) throw new Error('This business schema has a dependency cycle. Restore needs a newer format.');
      const table = shape.tables.find((candidate) => candidate.name === next)!;
      const columns = table.columns.map((column) => column.name);
      for (const row of orderedRows(next, backup.payload.tables[next]!, shape.references)) {
        await tx.query(`INSERT INTO ${quote(next)} (${columns.map(quote).join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`, table.columns.map((column) => column.type === 'jsonb' || column.type === 'json' ? JSON.stringify(row[column.name]) : row[column.name]));
      }
      remaining.delete(next);
    }
    if (shape.tables.some((table) => table.name === 'morf_events')) {
      // Explicit event IDs preserve cursors; the next real event must advance past them.
      await tx.query("SELECT setval(pg_get_serial_sequence('morf_events', 'id'), GREATEST(COALESCE(MAX(id), 1), 1), MAX(id) IS NOT NULL) FROM morf_events");
    }
    const actual = await collect(tx, shape);
    if (canonical(actual) !== canonical(backup.payload.tables)) throw new Error('Restored records did not reconcile with the backup. Nothing was restored.');
    await validateRestoredRecords(tx, shape);
    // Only the final real destination may change delivery state. Bind its epoch to the original selected file.
    const delivery = deliveryChecksum === null ? { held: 0 } : await holdRestoredCustomerUpdates(store, tx, deliveryChecksum);
    await validateCustomerUpdates(store, tx);
    return { ...summary(backup.payload), deliveryHolds: delivery.held };
  }
  async function prepareRestore(text: string): Promise<{ text: string; sourceChecksum: string | null }> {
    if (typeof text !== 'string' || new TextEncoder().encode(text).length > MAX_BYTES) return { text, sourceChecksum: null };
    let raw: unknown;
    try { raw = JSON.parse(text); } catch { return { text, sourceChecksum: null }; }
    if (!object(raw) || raw.format !== 'morf-business-backup' || raw.version !== 2 || !object(raw.payload) || !isKnownPredecessor(raw.payload.contractHash)) return { text, sourceChecksum: null };
    const currentPlan = trustedPlan ?? await loadBundledPlan();
    if (currentPlan.contractHash !== store.contractHash || store.moneyEncoding !== MONEY_ENCODING) throw new Error('The open business store does not match this backup format.');
    const stage = await openKnownPredecessorStage(currentPlan, { tenantId: store.tenantId, accountId: store.accountId });
    let failure: unknown;
    try {
      const legacy = createRecoveryCore(stage.store, async () => ({ allowed: false }), stage.predecessorPlan);
      const before = await stage.store.transaction!(async (tx) => {
        const backup = await legacy.parseFile(text, tx);
        await legacy.restoreRecords(tx, backup, null);
        return backup;
      });
      const migrated = await stage.migrate();
      const next = createRecoveryCore(migrated, async () => ({ allowed: false }), currentPlan);
      const after = await migrated.transaction!(async (tx) => {
        await next.validateRestoredRecords(tx, await next.schema(tx));
        return next.snapshot(tx, before.payload.createdAt);
      });
      for (const [name, rows] of Object.entries(before.payload.tables)) {
        if (!Object.hasOwn(after.payload.tables, name) || canonical(rows) !== canonical(after.payload.tables[name])) throw new Error('The reviewed recovery migration changed original business records. Nothing was restored.');
      }
      for (const [name, rows] of Object.entries(after.payload.tables)) {
        if (!Object.hasOwn(before.payload.tables, name) && rows.length) throw new Error('The reviewed recovery migration introduced unexpected business records. Nothing was restored.');
      }
      const prepared = JSON.stringify(after);
      if (new TextEncoder().encode(prepared).length > MAX_BYTES) throw new Error('This business exceeds the 25 MB recovery format limit.');
      return { text: prepared, sourceChecksum: before.checksum };
    } catch (error) { failure = error; throw error; }
    finally {
      try { await stage.close(); }
      catch (closeError) {
        if (failure !== undefined) throw new AggregateError([failure, closeError], 'The temporary recovery migration failed and could not close cleanly.');
        throw closeError;
      }
    }
  }
  async function previewRestore(text: string) {
    if (!store.transaction) throw new Error('Business recovery needs an atomic business store.');
    const prepared = await prepareRestore(text);
    return store.transaction(async (tx) => {
      const backup = await parseFile(prepared.text, tx);
      await ensureEmpty(tx, backup.payload.schema);
      return { checksum: prepared.sourceChecksum ?? backup.checksum, createdAt: backup.payload.createdAt, summary: summary(backup.payload) };
    });
  }
  async function restore(text: string, expectedChecksum: string) {
    await permitted('restore-backup', expectedChecksum);
    const prepared = await prepareRestore(text);
    return store.transaction!(async (tx) => {
      const backup = await parseFile(prepared.text, tx);
      const sourceChecksum = prepared.sourceChecksum ?? backup.checksum;
      if (sourceChecksum !== expectedChecksum) throw new Error('The selected backup changed. Preview it again.');
      return restoreRecords(tx, backup, sourceChecksum);
    });
  }
  return { exportBackup, previewRestore, restore, parseFile, schema, snapshot, restoreRecords, validateRestoredRecords };
}

/** Data-only recovery. The public API accepts backup data, never plans or SQL. */
export function createBusinessRecovery(store: LocalStore, authorize: WriteAuthorizer) {
  const core = createRecoveryCore(store, authorize);
  return { exportBackup: core.exportBackup, previewRestore: core.previewRestore, restore: core.restore };
}
export type BusinessRecovery = ReturnType<typeof createBusinessRecovery>;
