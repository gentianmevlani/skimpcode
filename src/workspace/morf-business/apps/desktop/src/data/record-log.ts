/**
 * The record book: an append-only log of every change to the owner's records. It says what changed, when, from where,
 * and where each record came from ("this client came from the March sales file, row 14").
 *
 * Local SQL on purpose, like FACTS_SQL: these are not contract entities, so they are not in the ISL plan, the views or
 * the iPhone copy (snapshot.ts copies plan tables plus facts only), and no plan file needs regenerating. A store opened
 * from an older build gains the empty tables in place, and a record with no side row reads as "source unknown".
 *
 * Events come from what was actually written (before and after images of the touched rows, diffed), never from what the
 * code meant to write, and are appended in the same transaction as the data: both commit, or neither does.
 * Nothing here may import node:*, it runs in the renderer too.
 */
import type { LocalStore } from './store-plan';

export type RecordSource = 'spreadsheet' | 'typed' | 'app' | 'phone' | 'unknown';
export const RECORD_SOURCES: readonly RecordSource[] = ['spreadsheet', 'typed', 'app', 'phone', 'unknown'];

/** A spreadsheet never overwrites a value last set by these: the owner's own hand, a connected app, or the phone. */
export const OWNER_KEPT_SOURCES: readonly RecordSource[] = ['typed', 'app', 'phone'];

export interface SourceRef {
  readonly batchId?: string;
  readonly row?: number;
  readonly app?: string;
  readonly externalId?: string;
  readonly requestId?: string;
  readonly item?: string;
  /** phone: the photo in the business's folders the record was confirmed from ('Receipts/Receipt 2026-11-13.jpg'). */
  readonly file?: string;
}

export interface RecordOrigin {
  readonly source: RecordSource;
  readonly ref: SourceRef;
}

export const UNKNOWN_ORIGIN: RecordOrigin = { source: 'unknown', ref: {} };

export type EventKind = 'added' | 'changed' | 'removed';
const EVENT_KINDS: readonly EventKind[] = ['added', 'changed', 'removed'];

export interface FieldChange {
  readonly from: unknown;
  readonly to: unknown;
}
export type FieldChanges = Readonly<Record<string, FieldChange>>;

/** `entity` is the TABLE name, e.g. 'clients'. */
export interface ChangeDraft {
  readonly kind: EventKind;
  readonly entity: string;
  readonly recordId: string;
  readonly changes: FieldChanges;
}

/** `scope` is what a replay is judged within: the same change in the same scope is recorded once. */
export interface NewEvent extends ChangeDraft {
  readonly origin: RecordOrigin;
  readonly scope: string;
  readonly key?: string;
}

export interface RecordEvent extends ChangeDraft {
  readonly id: number;
  readonly at: string;
  readonly origin: RecordOrigin;
  readonly key: string;
}

export interface RecordSourceInfo {
  readonly origin: RecordOrigin;
  readonly last: RecordOrigin;
  readonly firstAt: string | null;
  readonly lastAt: string | null;
}

export type Image = Readonly<Record<string, unknown>>;
export interface Touch {
  readonly table: string;
  readonly column?: string;
  readonly ids: readonly string[];
}

type Queryable = Pick<LocalStore, 'query'>;
export type TxStore = Pick<LocalStore, 'query' | 'tenantId'>;

/**
 * Run on every open (db.exec), so stores already on owners' disks gain the empty tables. No CHECK constraints on source,
 * outcome or kind: a new kind needs no constraint migration (TypeScript validates them). A later column is added with
 * ALTER TABLE ... ADD COLUMN IF NOT EXISTS.
 */
export const RECORD_LOG_SQL = `
CREATE TABLE IF NOT EXISTS morf_events (id bigserial PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), kind text NOT NULL, entity text NOT NULL, record_id text NOT NULL, changes jsonb NOT NULL DEFAULT '{}'::jsonb, source text NOT NULL, source_ref jsonb NOT NULL DEFAULT '{}'::jsonb, idempotency_key text NOT NULL UNIQUE);
CREATE INDEX IF NOT EXISTS morf_events_by_record ON morf_events (entity, record_id, id);
CREATE TABLE IF NOT EXISTS morf_record_sources (entity text NOT NULL, record_id text NOT NULL, source text NOT NULL, source_ref jsonb NOT NULL DEFAULT '{}'::jsonb, first_at timestamptz NOT NULL DEFAULT now(), last_source text NOT NULL, last_ref jsonb NOT NULL DEFAULT '{}'::jsonb, last_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (entity, record_id));
CREATE TABLE IF NOT EXISTS morf_import_batches (id text PRIMARY KEY, file_name text NOT NULL, content_hash text NOT NULL, target text NOT NULL, headers jsonb NOT NULL DEFAULT '[]'::jsonb, mapping jsonb NOT NULL DEFAULT '{}'::jsonb, row_count integer NOT NULL DEFAULT 0, added integer NOT NULL DEFAULT 0, changed integer NOT NULL DEFAULT 0, unchanged integer NOT NULL DEFAULT 0, conflicts integer NOT NULL DEFAULT 0, skipped integer NOT NULL DEFAULT 0, started_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz);
CREATE TABLE IF NOT EXISTS morf_import_rows (batch_id text NOT NULL REFERENCES morf_import_batches (id) ON DELETE CASCADE, row_number integer NOT NULL, cells jsonb NOT NULL, outcome text NOT NULL, records jsonb NOT NULL DEFAULT '[]'::jsonb, note text, PRIMARY KEY (batch_id, row_number));
CREATE INDEX IF NOT EXISTS morf_import_rows_records ON morf_import_rows USING gin (records jsonb_path_ops);
`;

type TxCapable = TxStore & { transaction?: LocalStore['transaction'] };

/**
 * Run fn in one transaction when the store can. Inside fn use ONLY tx: the outer store's query waits for the transaction
 * and would deadlock. A store without transaction() (a test fake, or a tx handle already inside one) just runs fn on it.
 */
export async function inRecordTx<T>(store: TxCapable, fn: (tx: TxStore) => Promise<T>): Promise<T> {
  if (typeof store.transaction === 'function') return store.transaction(fn);
  return fn(store);
}

const IDENT = /^[a-z_][a-z0-9_]*$/;
const CHUNK = 500;

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** The rows as they are right now, as JSON, by id (or by another uuid column such as order_id). */
export async function readImages(q: Queryable, table: string, by: { column?: string; ids: readonly string[] }): Promise<Map<string, Image>> {
  const column = by.column ?? 'id';
  if (!IDENT.test(table) || !IDENT.test(column)) throw new Error(`not a table or column name: ${table}.${column}`);
  const out = new Map<string, Image>();
  const ids = [...new Set(by.ids)];
  if (ids.length === 0) return out;
  for (const part of chunks(ids, CHUNK)) {
    const rows = await q.query<{ id: string; row: Image }>(
      `SELECT t.id::text AS id, to_jsonb(t) AS row FROM "public"."${table}" t WHERE t."${column}" = ANY($1::uuid[])`,
      [part],
    );
    for (const r of rows) out.set(String(r.id), r.row);
  }
  return out;
}

function normal(value: unknown): unknown {
  if (value === undefined || value === '') return null;
  if (value instanceof Date) return value.toISOString();
  return value;
}

/** to_jsonb gives numbers, code may give strings: 86 and '86.00' are the same value. */
export function sameValue(a: unknown, b: unknown): boolean {
  const x = normal(a);
  const y = normal(b);
  const numeric = (v: unknown): number | null => {
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
    return null;
  };
  // A string matching a number only counts when the other side is a number too, so '007' and '7' stay different text.
  if ((typeof x === 'number' || typeof y === 'number')) {
    const nx = numeric(x);
    const ny = numeric(y);
    if (nx !== null && ny !== null) return nx === ny;
  }
  return JSON.stringify(x) === JSON.stringify(y);
}

const IGNORED = new Set(['id', 'organization_id', 'created_at', 'updated_at']);

/** What changed between two sets of images, one draft per record, sorted by record id. */
export function diffImages(table: string, before: ReadonlyMap<string, Image>, after: ReadonlyMap<string, Image>): ChangeDraft[] {
  const drafts: ChangeDraft[] = [];
  const ids = [...new Set([...before.keys(), ...after.keys()])].sort();
  for (const recordId of ids) {
    const was = before.get(recordId);
    const now = after.get(recordId);
    const changes: Record<string, FieldChange> = {};
    if (!was && now) {
      for (const [k, v] of Object.entries(now)) if (!IGNORED.has(k) && normal(v) !== null) changes[k] = { from: null, to: v };
      drafts.push({ kind: 'added', entity: table, recordId, changes });
    } else if (was && !now) {
      for (const [k, v] of Object.entries(was)) if (!IGNORED.has(k) && normal(v) !== null) changes[k] = { from: v, to: null };
      drafts.push({ kind: 'removed', entity: table, recordId, changes });
    } else if (was && now) {
      for (const k of new Set([...Object.keys(was), ...Object.keys(now)])) {
        if (IGNORED.has(k)) continue;
        if (!sameValue(was[k], now[k])) changes[k] = { from: normal(was[k]), to: normal(now[k]) };
      }
      if (Object.keys(changes).length > 0) drafts.push({ kind: 'changed', entity: table, recordId, changes });
    }
  }
  return drafts;
}

async function sha256Hex(text: string): Promise<string> {
  const bytes = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The same change in the same scope hashes to the same key, so a replay is recorded once. */
export async function eventKey(e: NewEvent): Promise<string> {
  if (e.key) return e.key;
  const canonical = Object.keys(e.changes).sort().map((k) => [k, e.changes[k]]);
  return 'ev:' + (await sha256Hex(JSON.stringify([e.origin.source, e.scope, e.entity, e.recordId, e.kind, canonical])));
}

interface Appended {
  kind: string;
  entity: string;
  record_id: string;
  source: string;
  source_ref: SourceRef;
}

export async function appendEvents(q: Queryable, events: readonly NewEvent[]): Promise<number> {
  for (const e of events) {
    if (!RECORD_SOURCES.includes(e.origin.source)) throw new Error(`unknown record source "${e.origin.source}"`);
    if (!EVENT_KINDS.includes(e.kind)) throw new Error(`unknown event kind "${e.kind}"`);
  }
  let recorded = 0;
  for (const part of chunks(events, 200)) {
    const params: unknown[] = [];
    const values: string[] = [];
    for (const e of part) {
      const n = params.length;
      params.push(e.kind, e.entity, e.recordId, JSON.stringify(e.changes), e.origin.source, JSON.stringify(e.origin.ref), await eventKey(e));
      values.push(`($${n + 1}, $${n + 2}, $${n + 3}, $${n + 4}::jsonb, $${n + 5}, $${n + 6}::jsonb, $${n + 7})`);
    }
    const rows = await q.query<Appended>(
      `INSERT INTO morf_events (kind, entity, record_id, changes, source, source_ref, idempotency_key) VALUES ${values.join(', ')} ON CONFLICT (idempotency_key) DO NOTHING RETURNING kind, entity, record_id, source, source_ref`,
      params,
    );
    recorded += rows.length;
    if (rows.length === 0) continue;

    // One row per record: Postgres refuses to update the same row twice in one statement. The last event says who changed
    // it last; an 'added' event says where it came from. Anything else existed before logging began, so it is unknown.
    const byRecord = new Map<string, { source: string; ref: SourceRef; lastSource: string; lastRef: SourceRef; entity: string; recordId: string }>();
    for (const r of rows) {
      const k = `${r.entity}\u001f${r.record_id}`;
      const ref = r.source_ref ?? {};
      const cur = byRecord.get(k) ?? { source: 'unknown', ref: {}, lastSource: r.source, lastRef: ref, entity: r.entity, recordId: r.record_id };
      if (r.kind === 'added') { cur.source = r.source; cur.ref = ref; }
      cur.lastSource = r.source;
      cur.lastRef = ref;
      byRecord.set(k, cur);
    }
    const sp: unknown[] = [];
    const sv: string[] = [];
    for (const s of byRecord.values()) {
      const n = sp.length;
      sp.push(s.entity, s.recordId, s.source, JSON.stringify(s.ref), s.lastSource, JSON.stringify(s.lastRef));
      sv.push(`($${n + 1}, $${n + 2}, $${n + 3}, $${n + 4}::jsonb, $${n + 5}, $${n + 6}::jsonb)`);
    }
    await q.query(
      `INSERT INTO morf_record_sources (entity, record_id, source, source_ref, last_source, last_ref) VALUES ${sv.join(', ')} ON CONFLICT (entity, record_id) DO UPDATE SET last_source = EXCLUDED.last_source, last_ref = EXCLUDED.last_ref, last_at = now()`,
      sp,
    );
  }
  return recorded;
}

interface EventRow {
  id: number | string | bigint;
  at: Date | string;
  kind: EventKind;
  entity: string;
  record_id: string;
  changes: FieldChanges;
  source: RecordSource;
  source_ref: SourceRef;
  idempotency_key: string;
}

const iso = (v: Date | string): string => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());

function eventOf(r: EventRow): RecordEvent {
  return {
    id: Number(r.id),
    at: iso(r.at),
    kind: r.kind,
    entity: r.entity,
    recordId: r.record_id,
    changes: r.changes ?? {},
    origin: { source: r.source, ref: r.source_ref ?? {} },
    key: r.idempotency_key,
  };
}

const EVENT_COLUMNS = 'id, at, kind, entity, record_id, changes, source, source_ref, idempotency_key';

export async function recordHistory(q: Queryable, entity: string, recordId: string): Promise<RecordEvent[]> {
  const rows = await q.query<EventRow>(`SELECT ${EVENT_COLUMNS} FROM morf_events WHERE entity = $1 AND record_id = $2 ORDER BY id`, [entity, recordId]);
  return rows.map(eventOf);
}

/** Ids follow commit order because the store has one connection and writes run in transactions, so a cursor never skips an event. */
export async function eventsAfter(q: Queryable, cursor: number, limit = 500): Promise<{ events: RecordEvent[]; cursor: number }> {
  const rows = await q.query<EventRow>(`SELECT ${EVENT_COLUMNS} FROM morf_events WHERE id > $1 ORDER BY id LIMIT $2`, [cursor, limit]);
  const events = rows.map(eventOf);
  return { events, cursor: events.length ? events[events.length - 1]!.id : cursor };
}

export async function recordSources(q: Queryable, entity: string, ids: readonly string[]): Promise<Map<string, RecordSourceInfo>> {
  const out = new Map<string, RecordSourceInfo>();
  for (const id of ids) out.set(id, { origin: UNKNOWN_ORIGIN, last: UNKNOWN_ORIGIN, firstAt: null, lastAt: null });
  for (const part of chunks([...new Set(ids)], CHUNK)) {
    const rows = await q.query<{ record_id: string; source: RecordSource; source_ref: SourceRef; first_at: Date | string; last_source: RecordSource; last_ref: SourceRef; last_at: Date | string }>(
      `SELECT record_id, source, source_ref, first_at, last_source, last_ref, last_at FROM morf_record_sources WHERE entity = $1 AND record_id = ANY($2::text[])`,
      [entity, part],
    );
    for (const r of rows) {
      out.set(r.record_id, {
        origin: { source: r.source, ref: r.source_ref ?? {} },
        last: { source: r.last_source, ref: r.last_ref ?? {} },
        firstAt: iso(r.first_at),
        lastAt: iso(r.last_at),
      });
    }
  }
  return out;
}

export async function recordSource(q: Queryable, entity: string, recordId: string): Promise<RecordSourceInfo> {
  return (await recordSources(q, entity, [recordId])).get(recordId)!;
}

/**
 * Write inside one transaction with before and after images of the touched rows, and append the diff as events.
 * Rows created during the write appear only if their ids were in the touches, so list the ids you will create.
 */
export async function trackWrites<T>(
  store: TxCapable,
  touches: readonly Touch[],
  how: { origin: (entity: string, recordId: string) => RecordOrigin; scope: string },
  write: (tx: TxStore, before: ReadonlyMap<string, ReadonlyMap<string, Image>>) => Promise<T>,
): Promise<{ result: T; drafts: ChangeDraft[]; recorded: number }> {
  return inRecordTx(store, async (tx) => {
    const read = async (): Promise<Map<string, Map<string, Image>>> => {
      const byTable = new Map<string, Map<string, Image>>();
      for (const t of touches) {
        const merged = byTable.get(t.table) ?? new Map<string, Image>();
        for (const [id, row] of await readImages(tx, t.table, { column: t.column, ids: t.ids })) merged.set(id, row);
        byTable.set(t.table, merged);
      }
      return byTable;
    };
    const before = await read();
    const result = await write(tx, before);
    const after = await read();
    const drafts: ChangeDraft[] = [];
    for (const [table, images] of after) drafts.push(...diffImages(table, before.get(table) ?? new Map(), images));
    const recorded = await appendEvents(tx, drafts.map((d) => ({ ...d, origin: how.origin(d.entity, d.recordId), scope: how.scope })));
    return { result, drafts, recorded };
  });
}

/** A stable uuid from some text, so the same request makes the same row id. Version 8, variant 10. */
export async function uuidFrom(...parts: string[]): Promise<string> {
  const hex = (await sha256Hex(parts.join('\u001f'))).slice(0, 32).split('');
  hex[12] = '8';
  hex[16] = ['8', '9', 'a', 'b'][parseInt(hex[16]!, 16) & 3]!;
  const h = hex.join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}
