import type { LocalStore } from './store-plan';
import type { WriteAuthorizer } from './local-writer';
import { extrasHash } from './extras-rules';
import { centsToMajor, majorToCents, moneyEvidenceKey } from './money';
import { BUSINESS_IMPORT_FIELDS, parseBusinessImport, type BusinessImportFile, type ImportEntity, type SourceRecord } from './business-import-format';
export { BUSINESS_IMPORT_FIELDS, businessCsvHeadings, type BusinessImportFile } from './business-import-format';

type Sql = Pick<LocalStore, 'query'>;
type DataRow = Record<string, string | number | null> & { id: string };
interface SourceLink { identity_key: string; target_id: string; content_hash: string; entity: string }
const INSERTS = {
  Client: 'INSERT INTO clients (id, organization_id, name, email_address) VALUES ($1, $2, $3, $4)',
  Project: 'INSERT INTO projects (id, organization_id, name, job_number, client_id) VALUES ($1, $2, $3, $4, $5)',
  ChangeOrder: 'INSERT INTO change_orders (id, organization_id, title, amount, currency, status, project_id) VALUES ($1, $2, $3, $4, $5, $6, $7)',
} as const;
const TARGET_READS = {
  Client: 'SELECT id FROM clients WHERE organization_id = $1 AND id = $2',
  Project: 'SELECT id FROM projects WHERE organization_id = $1 AND id = $2',
  ChangeOrder: 'SELECT id FROM change_orders WHERE organization_id = $1 AND id = $2',
} as const;
const FIELDS = { Client: ['name', 'email_address'], Project: ['name', 'job_number', 'client_id'], ChangeOrder: ['title', 'amount', 'currency', 'status', 'project_id'] } as const;
const hashAmount = (value: unknown, stored: boolean) => {
  if (!stored) return Number(value);
  try { return majorToCents(value); } catch { return moneyEvidenceKey(value); }
};
const valueHash = (entity: ImportEntity, values: Record<string, unknown>, stored = false) => extrasHash(JSON.stringify(FIELDS[entity].map((key) => [key, key === 'amount' ? hashAmount(values[key], stored) : values[key] ?? null])));
const uuidFromHash = (hash: string) => `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;

/** Reviewed, additive source import. No overwrites, no name-based identity merge, no model. */
export function createBusinessImport(store: LocalStore, authorize: WriteAuthorizer) {
  async function inspect(file: BusinessImportFile, tx: Sql) {
    const parsed = await parseBusinessImport(file);
    const clients = await tx.query<DataRow>('SELECT id, name, email_address FROM clients WHERE organization_id = $1 ORDER BY id', [store.tenantId]);
    const projects = await tx.query<DataRow>('SELECT id, name, job_number, client_id FROM projects WHERE organization_id = $1 ORDER BY id', [store.tenantId]);
    const extras = await tx.query<DataRow>('SELECT id, title, amount, currency, status, project_id FROM change_orders WHERE organization_id = $1 ORDER BY id', [store.tenantId]);
    const links = await tx.query<SourceLink>('SELECT identity_key, target_id, content_hash, entity FROM business_source_records WHERE organization_id = $1 ORDER BY identity_key', [store.tenantId]);
    const byEntity = { Client: clients, Project: projects, ChangeOrder: extras };
    const ids = new Map<string, string>();
    const plan: { record: SourceRecord; identity: string; targetId: string; hash: string; values: Record<string, string | number | null>; mode: 'insert' | 'link' | 'skip' }[] = [];
    const counts = { customers: 0, jobs: 0, extras: 0, skipped: 0, amountCents: 0 };
    const conflicts = [...parsed.conflicts];
    for (const record of parsed.records) {
      const identity = await extrasHash(JSON.stringify([parsed.source, record.entity, record.sourceId]));
      const previous = links.find((link) => link.identity_key === identity);
      const choice = file.choices?.[identity];
      const targetId = previous?.target_id ?? (choice && choice !== 'new' ? choice : uuidFromHash(await extrasHash(JSON.stringify(['morf-source-v1', store.tenantId, identity]))));
      ids.set(`${record.entity}:${record.sourceId}`, targetId);
      const values = { ...record.values };
      if (record.entity === 'Project') values.client_id = ids.get(`Client:${record.parentSourceId}`) ?? null;
      if (record.entity === 'ChangeOrder') values.project_id = ids.get(`Project:${record.parentSourceId}`) ?? null;
      if (record.entity !== 'Client' && !values[record.entity === 'Project' ? 'client_id' : 'project_id']) conflicts.push({ row: record.row, field: 'relationship', reason: 'The source record references an unresolved parent identity.' });
      const hash = await valueHash(record.entity, values);
      const existing = byEntity[record.entity].find((row) => row.id === targetId);
      let mode: 'insert' | 'link' | 'skip' = 'insert';
      if (previous) {
        mode = 'skip'; counts.skipped++;
        if (previous.entity !== record.entity || !existing || previous.content_hash !== hash || await valueHash(record.entity, existing, true) !== hash) conflicts.push({ row: record.row, field: 'identity', reason: 'This source record or its local counterpart changed. Review the difference; SkimpCode will not overwrite it.' });
      } else if (choice && choice !== 'new') {
        mode = 'link';
        if (!existing || await valueHash(record.entity, existing, true) !== hash) conflicts.push({ row: record.row, field: 'identity', reason: 'The selected existing record does not match the mapped source values.' });
      } else {
        const candidates = byEntity[record.entity].filter((row) => record.entity === 'Project' ? row.job_number === values.job_number : record.entity === 'Client' ? String(row.name).toLocaleLowerCase() === String(values.name).toLocaleLowerCase() || Boolean(values.email_address && row.email_address === values.email_address) : row.title === values.title && row.project_id === values.project_id);
        if (existing || candidates.length && choice !== 'new') conflicts.push({ row: record.row, field: 'identity', identity, reason: 'An existing record may be the same identity. Link an exact match or explicitly create a separate record.', candidates: candidates.map((row) => ({ id: row.id, label: String(row.name ?? row.title) })) });
        counts[record.entity === 'Client' ? 'customers' : record.entity === 'Project' ? 'jobs' : 'extras']++;
      }
      if (record.entity === 'ChangeOrder' && mode !== 'skip') counts.amountCents += Number(values.amount);
      if (!Number.isSafeInteger(counts.amountCents)) conflicts.push({ row: record.row, field: 'amount', reason: 'The source amount total exceeds the supported precision.' });
      plan.push({ record, identity, targetId, hash, values, mode });
    }
    const reviewHash = await extrasHash(JSON.stringify([parsed.importKey, clients, projects, extras, links]));
    return { ...parsed, plan, conflicts, counts, reviewHash };
  }
  async function preview(file: BusinessImportFile) {
    if (!store.transaction) throw new Error('Business import needs an atomic business store.');
    return store.transaction(async (tx) => {
      const review = await inspect(file, tx);
      return { reviewHash: review.reviewHash, fileHash: review.fileHash, counts: review.counts, conflicts: review.conflicts };
    });
  }
  async function apply(file: BusinessImportFile, expectedReviewHash: string) {
    const parsed = await parseBusinessImport(file);
    const verdict = await authorize({ entity: 'BusinessImport', op: 'insert', values: { operation: 'import-records', source: parsed.source, fileHash: parsed.fileHash, reviewHash: expectedReviewHash } }, { tenantId: store.tenantId });
    if (!verdict.allowed) throw new Error(verdict.reason ?? 'Business import was denied.');
    if (!store.transaction) throw new Error('Business import needs an atomic business store.');
    return store.transaction(async (tx) => {
      const [prior] = await tx.query<{ id: string; record_count: number }>('SELECT id, record_count FROM business_import_batches WHERE organization_id = $1 AND import_key = $2', [store.tenantId, parsed.importKey]);
      if (prior) return { batchId: prior.id, alreadyImported: true, records: prior.record_count };
      const review = await inspect(file, tx);
      if (review.reviewHash !== expectedReviewHash) throw new Error('The source or business records changed. Preview the import again.');
      if (review.conflicts.length) throw new Error('Resolve the import review queue before importing.');
      const changed = review.plan.filter((item) => item.mode !== 'skip');
      const mapping = Object.fromEntries(BUSINESS_IMPORT_FIELDS.filter((field) => file.mapping[field.key]).map((field) => [field.key, file.mapping[field.key]]));
      const [batch] = await tx.query<{ id: string }>(`INSERT INTO business_import_batches (id, import_key, source, file_name, file_hash, record_count, amount_total, imported_at, organization_id, unbilled_review_reference, column_mapping)
        VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, clock_timestamp(), $7, $8, $9) RETURNING id`, [parsed.importKey, parsed.source, file.name, parsed.fileHash, changed.length, centsToMajor(review.counts.amountCents), store.tenantId, file.unbilledReference.trim(), JSON.stringify(mapping)]);
      if (!batch) throw new Error('The import receipt was not persisted.');
      for (const item of changed) {
        if (item.mode === 'insert') {
          const columns = FIELDS[item.record.entity];
          await tx.query(INSERTS[item.record.entity], [item.targetId, store.tenantId, ...columns.map((column) => column === 'amount' ? centsToMajor(item.values[column]) : item.values[column])]);
        }
        await tx.query(`INSERT INTO business_source_records (id, identity_key, source, entity, source_id, target_id, content_hash, batch_id, organization_id)
          VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8)`, [item.identity, parsed.source, item.record.entity, item.record.sourceId, item.targetId, item.hash, batch.id, store.tenantId]);
      }
      // Read back each mapped record and binding before commit; a receipt alone is insufficient evidence.
      const after = await inspect(file, tx);
      if (after.conflicts.length || after.counts.skipped !== review.plan.length) throw new Error('Imported records did not reconcile with the source. Nothing was imported.');
      return { batchId: batch.id, alreadyImported: false, records: changed.length };
    });
  }
  async function history() {
    const rows = await store.query<{ id: string; source: string; file_name: string; file_hash: string; record_count: number; amount_total: string | number; imported_at: Date | string; unbilled_review_reference: string }>('SELECT id, source, file_name, file_hash, record_count, amount_total, imported_at, unbilled_review_reference FROM business_import_batches WHERE organization_id = $1 ORDER BY imported_at DESC, id DESC', [store.tenantId]);
    return rows.map(({ amount_total, ...row }) => ({ ...row, amountCents: majorToCents(amount_total) }));
  }
  async function mappingFor(source: string): Promise<BusinessImportFile['mapping'] | null> {
    const [batch] = await store.query<{ column_mapping: string }>('SELECT column_mapping FROM business_import_batches WHERE organization_id = $1 AND source = $2 ORDER BY imported_at DESC, id DESC LIMIT 1', [store.tenantId, source.trim()]);
    if (!batch) return null;
    let parsed: unknown;
    try { parsed = JSON.parse(batch.column_mapping); } catch { throw new Error('The saved import mapping could not be read. Map the new export explicitly.'); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('The saved import mapping is invalid.');
    const mapping: BusinessImportFile['mapping'] = {};
    for (const field of BUSINESS_IMPORT_FIELDS) {
      const value: unknown = Reflect.get(parsed, field.key);
      if (value === undefined) continue;
      if (typeof value !== 'string') throw new Error('The saved import mapping is invalid.');
      mapping[field.key] = value;
    }
    return Object.keys(mapping).length ? mapping : null;
  }
  return { preview, apply, history, mappingFor };
}
export type BusinessImport = ReturnType<typeof createBusinessImport>;

/** Polymorphic source bindings need a scope check beyond SQL's batch foreign key. */
export async function validateBusinessSourceBindings(tx: Sql, tenantId: string): Promise<void> {
  const links = await tx.query<{ identity_key: string; source: string; entity: string; source_id: string; target_id: string }>('SELECT identity_key, source, entity, source_id, target_id FROM business_source_records WHERE organization_id = $1', [tenantId]);
  for (const link of links) {
    if (link.entity !== 'Client' && link.entity !== 'Project' && link.entity !== 'ChangeOrder') throw new Error('The source history references an unsupported business entity.');
    if (link.identity_key !== await extrasHash(JSON.stringify([link.source, link.entity, link.source_id]))) throw new Error('The source history failed its identity check.');
    const [target] = await tx.query(TARGET_READS[link.entity], [tenantId, link.target_id]);
    if (!target) throw new Error('The source history has an unresolved business relationship.');
  }
}
