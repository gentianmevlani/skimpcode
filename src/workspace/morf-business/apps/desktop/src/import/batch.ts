/**
 * The import's own bookkeeping: one batch per file brought in, one row kept per row of the sheet (as the owner sees it),
 * and what each row did. This is how any imported record can say "I came from customers.csv, row 14", and how a
 * disagreement between a file and what the owner already had is kept instead of lost.
 *
 * Local SQL tables made by RECORD_LOG_SQL (src/data/record-log.ts). Nothing here may import node:*, it runs in the renderer.
 */
import { sameValue, type Image, type TxStore } from '../data/record-log';
import type { LocalStore } from '../data/local-store';
import type { Table } from './csv';

type Reader = Pick<LocalStore, 'query'>;

export type RowOutcome = 'added' | 'changed' | 'unchanged' | 'conflict' | 'skipped';

/** What the sheet row did to one record: the record's table name and its id. */
export interface RecordRef { readonly entity: string; readonly recordId: string }

export interface Conflict { readonly field: string; readonly kept: unknown; readonly file: unknown }

/** The content, so the same sheet saved as CSV or xlsx hashes the same. */
export async function tableHash(table: Table): Promise<string> {
  const bytes = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([table.headers, table.rows])));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The row of the owner's file that the data row at `index` came from, as they count it. A table read from a file knows
 * (blank lines and title rows above the header are not data rows, but they are rows). Without that, the header is row 1,
 * so the first data row is row 2.
 */
export const sheetRow = (index: number, table?: Pick<Table, 'lineNumbers'>): number => table?.lineNumbers?.[index] ?? index + 2;

const isEmpty = (v: unknown): boolean => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');

/**
 * The rule for a record that is already kept. An empty cell never erases (it stays empty here, and the SQL's coalesce
 * keeps what is there). A value that differs from a kept one is a conflict when the kept one is the owner's, an app's or
 * the phone's (`protect`): the kept value stays and the file's is only noted. Otherwise the newer file wins over what an
 * earlier file (or an unknown source) put there.
 */
export function reconcileFields(kept: Image | undefined, incoming: Readonly<Record<string, unknown>>, protect: boolean): { values: Record<string, unknown>; conflicts: Conflict[] } {
  const values: Record<string, unknown> = { ...incoming };
  const conflicts: Conflict[] = [];
  if (!kept) return { values, conflicts };
  for (const [field, file] of Object.entries(incoming)) {
    const was = kept[field];
    if (isEmpty(file) || isEmpty(was) || sameValue(was, file)) continue;
    if (protect) { values[field] = was; conflicts.push({ field, kept: was, file }); }
  }
  return { values, conflicts };
}

export async function startBatch(tx: TxStore, b: { id: string; fileName: string; contentHash: string; target: string; headers: readonly string[]; mapping: Readonly<Record<string, string>>; rowCount: number }): Promise<void> {
  await tx.query(
    `INSERT INTO morf_import_batches (id, file_name, content_hash, target, headers, mapping, row_count) VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)`,
    [b.id, b.fileName, b.contentHash, b.target, JSON.stringify(b.headers), JSON.stringify(b.mapping), b.rowCount],
  );
}

export interface KeptRow { readonly row: number; readonly cells: readonly string[]; readonly outcome: RowOutcome; readonly records: readonly RecordRef[]; readonly note: string | null }

export async function keepRows(tx: TxStore, batchId: string, rows: readonly KeptRow[]): Promise<void> {
  for (let i = 0; i < rows.length; i += 300) {
    const params: unknown[] = [batchId];
    const values = rows.slice(i, i + 300).map((r) => {
      params.push(r.row, JSON.stringify(r.cells), r.outcome, JSON.stringify(r.records), r.note);
      const n = params.length;
      return `($1, $${n - 4}, $${n - 3}::jsonb, $${n - 2}, $${n - 1}::jsonb, $${n})`;
    });
    await tx.query(`INSERT INTO morf_import_rows (batch_id, row_number, cells, outcome, records, note) VALUES ${values.join(', ')}`, params);
  }
}

export async function finishBatch(tx: TxStore, batchId: string, counts: { added: number; changed: number; unchanged: number; conflicts: number; skipped: number }): Promise<void> {
  await tx.query(
    `UPDATE morf_import_batches SET added = $2, changed = $3, unchanged = $4, conflicts = $5, skipped = $6, finished_at = now() WHERE id = $1`,
    [batchId, counts.added, counts.changed, counts.unchanged, counts.conflicts, counts.skipped],
  );
}

export interface ImportBatch {
  readonly id: string;
  readonly fileName: string;
  readonly contentHash: string;
  readonly target: string;
  readonly headers: string[];
  readonly mapping: Record<string, string>;
  readonly rowCount: number;
  readonly added: number;
  readonly changed: number;
  readonly unchanged: number;
  readonly conflicts: number;
  readonly skipped: number;
  readonly startedAt: string;
  readonly finishedAt: string | null;
}

interface BatchRow {
  id: string; file_name: string; content_hash: string; target: string; headers: string[]; mapping: Record<string, string>; row_count: number;
  added: number; changed: number; unchanged: number; conflicts: number; skipped: number; started_at: Date | string; finished_at: Date | string | null;
}

const BATCH_COLUMNS = 'b.id, b.file_name, b.content_hash, b.target, b.headers, b.mapping, b.row_count, b.added, b.changed, b.unchanged, b.conflicts, b.skipped, b.started_at, b.finished_at';
const iso = (v: Date | string): string => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());

function batchOf(r: BatchRow): ImportBatch {
  return {
    id: r.id, fileName: r.file_name, contentHash: r.content_hash, target: r.target, headers: r.headers ?? [], mapping: r.mapping ?? {},
    rowCount: Number(r.row_count), added: Number(r.added), changed: Number(r.changed), unchanged: Number(r.unchanged), conflicts: Number(r.conflicts), skipped: Number(r.skipped),
    startedAt: iso(r.started_at), finishedAt: r.finished_at ? iso(r.finished_at) : null,
  };
}

/** Newest first. */
export async function readBatches(q: Reader, limit = 20): Promise<ImportBatch[]> {
  return (await q.query<BatchRow>(`SELECT ${BATCH_COLUMNS} FROM morf_import_batches b ORDER BY b.started_at DESC, b.id DESC LIMIT $1`, [limit])).map(batchOf);
}

export async function readBatch(q: Reader, id: string): Promise<ImportBatch | null> {
  const [r] = await q.query<BatchRow>(`SELECT ${BATCH_COLUMNS} FROM morf_import_batches b WHERE b.id = $1`, [id]);
  return r ? batchOf(r) : null;
}

export interface ImportRow {
  readonly batchId: string;
  readonly row: number;
  readonly cells: string[];
  readonly outcome: RowOutcome;
  readonly records: RecordRef[];
  readonly note: string | null;
}

interface RowRow { batch_id: string; row_number: number; cells: string[]; outcome: RowOutcome; records: RecordRef[]; note: string | null }
const rowOf = (r: RowRow): ImportRow => ({ batchId: r.batch_id, row: Number(r.row_number), cells: r.cells ?? [], outcome: r.outcome, records: r.records ?? [], note: r.note });

export async function readBatchRows(q: Reader, batchId: string, options: { outcome?: RowOutcome } = {}): Promise<ImportRow[]> {
  const rows = options.outcome
    ? await q.query<RowRow>(`SELECT batch_id, row_number, cells, outcome, records, note FROM morf_import_rows WHERE batch_id = $1 AND outcome = $2 ORDER BY row_number`, [batchId, options.outcome])
    : await q.query<RowRow>(`SELECT batch_id, row_number, cells, outcome, records, note FROM morf_import_rows WHERE batch_id = $1 ORDER BY row_number`, [batchId]);
  return rows.map(rowOf);
}

/** The latest file row that touched this record: which file and which row it came from. */
export async function importRowOf(q: Reader, entity: string, recordId: string): Promise<{ batch: ImportBatch; row: ImportRow } | null> {
  const [r] = await q.query<RowRow & BatchRow>(
    `SELECT ${BATCH_COLUMNS}, r.batch_id, r.row_number, r.cells, r.outcome, r.records, r.note
       FROM morf_import_rows r JOIN morf_import_batches b ON b.id = r.batch_id
      WHERE r.records @> $1::jsonb
      ORDER BY b.started_at DESC, b.id DESC, r.row_number DESC LIMIT 1`,
    [JSON.stringify([{ entity, recordId }])],
  );
  return r ? { batch: batchOf(r), row: rowOf(r) } : null;
}
