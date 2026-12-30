/**
 * The proof behind an answer: the records its main number was added up from, worked out in a second route that does not
 * go through the answer's own reader. If the two disagree the status says so in plain words; nothing here ever changes
 * the number. Stored in morf_answer_proofs (local SQL, like the record log: not a contract entity, so not in the plan,
 * the views or the iPhone copy). Nothing here needs Node: it runs in the renderer and on the phone.
 */
import { recordSources, type RecordSource } from '../data/record-log';
import type { LocalStore } from '../data/store-plan';
import { importRowOf } from '../import/batch';
import { readConnectedSync } from '../square/apply';
import type { AnswerData, AskPlan } from './data';
import type { AnswerKind } from './kinds';
import { moneyExact } from './say';

export type ProofUnit = 'money' | 'count' | 'quantity' | 'each';
export interface ProofFigure { readonly label: string; readonly value: number; readonly unit: ProofUnit }
export interface ProofRow { readonly entity: string; readonly id: string; readonly label: string; readonly date: string | null; readonly amount: number | null }
export interface ProofGap { readonly count: number; readonly reason: string }
export interface ProofBasis {
  readonly queryId: string;
  readonly sql: string | null;
  readonly view?: string;
  readonly entities: readonly string[];
  readonly figure: ProofFigure;
  readonly rows: readonly ProofRow[];
  readonly gaps?: readonly ProofGap[];
  readonly missing?: string;
}
export type ProofLevel = 'verified' | 'partial' | 'unknown';
export interface ProofStatus { readonly level: ProofLevel; readonly reasons: readonly string[] }
export interface Proof {
  readonly key: string;
  readonly question: string;
  readonly kind: AnswerKind;
  readonly plan: AskPlan;
  readonly queryId: string;
  readonly sqlHash: string | null;
  readonly viewHash: string | null;
  readonly contractHash: string;
  readonly entities: readonly string[];
  readonly figure: ProofFigure;
  readonly recordCount: number;
  readonly rows: readonly ProofRow[];
  readonly readded: number;
  readonly status: ProofStatus;
  readonly eventCursor: number;
  readonly computedAt: string;
}
export type ProofStore = Pick<LocalStore, 'query' | 'tenantId'> & { readonly contractHash?: string; readonly sqlHashes?: Readonly<Record<string, string>> };
export interface BasisContext { readonly store: ProofStore; readonly plan: AskPlan; readonly data: AnswerData; readonly today: string; readonly now: Date }
export type BasisBuilder = (ctx: BasisContext) => Promise<ProofBasis | null>;

// ---------------------------------------------------------------------------------------------------------------------
// Adding the rows up again.

const cents = (v: number): number => Math.round(v * 100);

/** The figure as the listed rows say it. Money is added in whole cents so 0.1 + 0.2 is 0.3, not 0.30000000000000004. */
export function readdFigure(rows: readonly ProofRow[], unit: ProofUnit): number {
  if (unit === 'count') return rows.length;
  if (unit === 'money') return rows.reduce((sum, r) => sum + cents(r.amount ?? 0), 0) / 100;
  if (unit === 'quantity') return Math.round(rows.reduce((sum, r) => sum + (r.amount ?? 0), 0) * 100) / 100;
  // each: one price carried by every row; rows that disagree (or no rows) have no common figure.
  if (!rows.length || rows.some((r) => r.amount === null)) return NaN;
  const first = cents(rows[0]!.amount!);
  return rows.every((r) => cents(r.amount!) === first) ? first / 100 : NaN;
}

export function figureMatches(figure: ProofFigure, rows: readonly ProofRow[]): boolean {
  const { value, unit } = figure;
  if (unit === 'count') return rows.length === value;
  if (unit === 'quantity') return Math.abs(readdFigure(rows, 'quantity') - value) < 0.005;
  if (unit === 'money') return cents(value) === rows.reduce((sum, r) => sum + cents(r.amount ?? 0), 0);
  return rows.length >= 1 && rows.every((r) => r.amount !== null && cents(r.amount) === cents(value));
}

export function formatFigure(value: number, unit: ProofUnit): string {
  if (unit === 'money' || unit === 'each') return moneyExact(value);
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100);
}

/** SHA-256 of the text, hex, with the prefix the contract hashes carry. Web Crypto only: no node:crypto in src. */
export async function sqlHashOf(sql: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(sql));
  return `sha256:${Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** The newest event in the record log now. A store with no log, a fake store, or any failure reads as 0: never throws. */
export async function eventCursor(q: Pick<LocalStore, 'query'>): Promise<number> {
  try {
    const [r] = await q.query<{ id: number | string | null }>(`SELECT coalesce(max(id), 0)::float8 AS id FROM morf_events`);
    const n = Number(r?.id ?? 0);
    return Number.isFinite(n) ? n : 0;
  } catch {
    return 0;
  }
}

const ENTITY_WORDS: Readonly<Record<string, string>> = {
  pay_applications: 'pay applications', sales_orders: 'sales', order_lines: 'items sold', clients: 'customers', projects: 'jobs',
  budget_lines: 'budget lines', bids: 'bids', change_orders: 'change orders', payroll_entries: 'payroll entries', daily_logs: 'daily logs',
  rfis: 'RFIs', submittals: 'submittals', subcontractors: 'subcontractors', safety_incidents: 'safety incidents', inspections: 'inspections',
  materials: 'inventory items', products: 'products', work_orders: 'work orders', appointments: 'appointments', schedule_tasks: 'schedule tasks', punch_items: 'punch items',
  subcontracts: 'subcontracts',
};
export const entityWords = (table: string): string => ENTITY_WORDS[table] ?? table.replace(/_/g, ' ');

/** A key for an answer that is not on the board. Only the newest 100 of these are kept (saveProof). */
export function newAskKey(): string {
  return `ask:${globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`}`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Where the records came from.

const APP_NAMES: Readonly<Record<string, string>> = { square: 'Square', shopify: 'Shopify', quickbooks: 'QuickBooks', stripe: 'Stripe' };
const appName = (app: string): string => APP_NAMES[app] ?? (app.charAt(0).toUpperCase() + app.slice(1));
const DAY = 86_400_000;
const STALE_AFTER = DAY;
const MAX_STALE_IDS = 1000;
const MAX_DESCRIBED = 200;

const groupByEntity = (rows: readonly ProofRow[]): Map<string, string[]> => {
  const by = new Map<string, string[]>();
  for (const r of rows) {
    const ids = by.get(r.entity);
    if (ids) ids.push(r.id); else by.set(r.entity, [r.id]);
  }
  return by;
};

/**
 * One sentence per connected app whose records here were last changed by that app and last brought in over a day ago.
 * A store with no record sources or no connected-app table says nothing. Never throws.
 */
export async function appStaleness(store: Pick<LocalStore, 'query'>, rows: readonly ProofRow[], now: Date): Promise<string[]> {
  try {
    const apps = new Set<string>();
    let left = MAX_STALE_IDS;
    for (const [entity, ids] of groupByEntity(rows)) {
      if (left <= 0) break;
      const part = ids.slice(0, left);
      left -= part.length;
      for (const info of (await recordSources(store, entity, part)).values()) {
        if (info.last.source === 'app' && typeof info.last.ref.app === 'string' && info.last.ref.app) apps.add(info.last.ref.app);
      }
    }
    const out: string[] = [];
    for (const app of apps) {
      const sync = await readConnectedSync(store, app);
      if (!sync) continue;
      const age = now.getTime() - new Date(sync.syncedAt).getTime();
      if (age <= STALE_AFTER) continue;
      const days = Math.max(1, Math.floor(age / DAY));
      out.push(`Records from ${appName(app)} were last brought in ${days} ${days === 1 ? 'day' : 'days'} ago.`);
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Where each listed record came from, in owner words, keyed `${entity}:${id}`. Only the first 200 rows; a record whose
 * origin is not known is left out rather than guessed. Any failure gives an empty map.
 */
export async function describeSources(store: Pick<LocalStore, 'query'>, rows: readonly ProofRow[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  try {
    const shown = rows.slice(0, MAX_DESCRIBED);
    for (const [entity, ids] of groupByEntity(shown)) {
      const infos = await recordSources(store, entity, ids);
      for (const id of ids) {
        const source: RecordSource | undefined = infos.get(id)?.last.source;
        const ref = infos.get(id)?.last.ref;
        let words: string | null = null;
        if (source === 'spreadsheet') {
          const found = await importRowOf(store, entity, id);
          words = found ? `${found.batch.fileName}, row ${found.row.row}` : null;
        } else if (source === 'typed') words = 'Typed in SkimpCode';
        else if (source === 'app') words = typeof ref?.app === 'string' && ref.app ? `From ${appName(ref.app)}` : null;
        else if (source === 'phone') words = 'From your iPhone';
        if (words) out.set(`${entity}:${id}`, words);
      }
    }
    return out;
  } catch {
    return new Map();
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Building and re-checking.

export interface ProofInput {
  readonly key: string;
  readonly question: string;
  readonly plan: AskPlan;
  readonly now: Date;
  readonly empty: boolean;
  readonly emptyReason: string;
  readonly basis: ProofBasis | null;
  /** The record log's newest event from before the answer was read (eventCursor); read here when not given. */
  readonly cursor?: number;
}

export async function buildProof(store: ProofStore, input: ProofInput): Promise<Proof> {
  const { basis } = input;
  const figure: ProofFigure = basis?.figure ?? { label: '', value: 0, unit: 'count' };
  const rows = basis?.rows ?? [];
  const readded = readdFigure(rows, figure.unit);
  const eventsAt = input.cursor ?? await eventCursor(store);

  let status: ProofStatus;
  if (input.empty) status = { level: 'unknown', reasons: [input.emptyReason] };
  else if (!basis || basis.missing) status = { level: 'unknown', reasons: [basis?.missing ?? input.emptyReason] };
  else {
    const reasons: string[] = [];
    for (const gap of basis.gaps ?? []) if (gap.count > 0) reasons.push(gap.reason);
    if (!figureMatches(figure, rows)) {
      reasons.push(figure.unit === 'each'
        ? 'These records do not all show the same price.'
        : `These records add up to ${formatFigure(readded, figure.unit)}, not ${formatFigure(figure.value, figure.unit)}.`);
    }
    reasons.push(...(await appStaleness(store, rows, input.now)));
    status = { level: reasons.length ? 'partial' : 'verified', reasons };
  }

  return {
    key: input.key, question: input.question, kind: input.plan.kind, plan: input.plan,
    queryId: basis?.queryId ?? 'proof.none',
    sqlHash: basis?.sql ? await sqlHashOf(basis.sql) : null,
    viewHash: basis?.view ? store.sqlHashes?.[basis.view] ?? null : null,
    contractHash: store.contractHash ?? '',
    entities: basis?.entities ?? [], figure, recordCount: rows.length, rows,
    readded: Number.isFinite(readded) ? readded : 0,
    status, eventCursor: eventsAt, computedAt: input.now.toISOString(),
  };
}

/**
 * A stored proof, looked at again: every change to its records since it was worked out is a reason it may be out of date.
 * Unknown stays unknown. A query that fails leaves the stored status as it was.
 */
export async function proofStatus(store: Pick<LocalStore, 'query'>, proof: Proof): Promise<ProofStatus> {
  if (proof.status.level === 'unknown') return proof.status;
  try {
    const changed = await store.query<{ entity: string; n: number | string }>(
      `SELECT entity, count(*)::int AS n FROM morf_events WHERE id > $1 AND entity = ANY($2::text[]) GROUP BY entity ORDER BY entity`,
      [proof.eventCursor, [...proof.entities]],
    );
    const reasons = [...proof.status.reasons];
    for (const c of changed) {
      const n = Number(c.n);
      if (n > 0) reasons.push(`${n} change${n === 1 ? '' : 's'} to ${entityWords(c.entity)} since this was worked out.`);
    }
    return { level: reasons.length ? 'partial' : 'verified', reasons };
  } catch {
    return proof.status;
  }
}

export function statusWords(status: ProofStatus): { title: string; detail: string } {
  if (status.level === 'verified') return { title: 'Verified', detail: 'Every record behind this number is here and up to date.' };
  if (status.level === 'partial') return { title: 'From incomplete or out-of-date records', detail: status.reasons.join(' ') };
  return { title: 'Not known', detail: status.reasons.join(' ') || 'The records this needs are missing.' };
}

// ---------------------------------------------------------------------------------------------------------------------
// Storage.

/** The table's SQL lives beside the record log (src/data/answer-proofs.ts) so the store opens without the answers code. */
export { ANSWER_PROOFS_SQL } from '../data/answer-proofs';

/** One-off answers (ask:<uuid>) are kept for a while, not forever: the newest this many (a big shop's month of sales is ~250 KB a proof). */
const KEEP_ASKED = 50;

/** Every this many saves on one store, the table is vacuumed so the space old rows leave behind is used again (PGlite has no autovacuum). */
const VACUUM_EVERY = 25;
const saves = new WeakMap<object, number>();

export async function saveProof(q: Pick<LocalStore, 'query'>, proof: Proof): Promise<void> {
  const records = JSON.stringify(proof.rows);
  // A kept card worked out again over the same records keeps the rows it already stored: only the small columns get a new version.
  const same = (col: string): string => `${col} = CASE WHEN morf_answer_proofs.records_hash = EXCLUDED.records_hash THEN morf_answer_proofs.${col} ELSE EXCLUDED.${col} END`;
  await q.query(
    `INSERT INTO morf_answer_proofs (key, question, kind, plan, query_id, sql_hash, view_hash, contract_hash, entities, figure, record_ids, record_count, records, records_hash, readded, status, status_reasons, event_cursor, computed_at)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11::jsonb, $12, $13::jsonb, $14, $15, $16, $17::jsonb, $18, $19::timestamptz)
     ON CONFLICT (key) DO UPDATE SET question = EXCLUDED.question, kind = EXCLUDED.kind, plan = EXCLUDED.plan, query_id = EXCLUDED.query_id, sql_hash = EXCLUDED.sql_hash, view_hash = EXCLUDED.view_hash, contract_hash = EXCLUDED.contract_hash, entities = EXCLUDED.entities, figure = EXCLUDED.figure, ${same('record_ids')}, record_count = EXCLUDED.record_count, ${same('records')}, records_hash = EXCLUDED.records_hash, readded = EXCLUDED.readded, status = EXCLUDED.status, status_reasons = EXCLUDED.status_reasons, event_cursor = EXCLUDED.event_cursor, computed_at = EXCLUDED.computed_at`,
    [
      proof.key, proof.question, proof.kind, JSON.stringify(proof.plan), proof.queryId, proof.sqlHash, proof.viewHash, proof.contractHash,
      JSON.stringify(proof.entities), JSON.stringify(proof.figure), JSON.stringify(proof.rows.map((r) => ({ entity: r.entity, id: r.id }))), proof.recordCount,
      records, await sqlHashOf(records), proof.readded, proof.status.level, JSON.stringify(proof.status.reasons), proof.eventCursor, proof.computedAt,
    ],
  );
  if (proof.key.startsWith('ask:')) {
    await q.query(
      `DELETE FROM morf_answer_proofs WHERE key LIKE 'ask:%' AND key NOT IN (SELECT key FROM morf_answer_proofs WHERE key LIKE 'ask:%' ORDER BY computed_at DESC, key DESC LIMIT ${KEEP_ASKED})`,
    );
  }
  const n = (saves.get(q) ?? 0) + 1;
  saves.set(q, n);
  if (n % VACUUM_EVERY === 0) await q.query('VACUUM morf_answer_proofs').catch(() => undefined);
}

interface ProofRecord {
  key: string; question: string; kind: AnswerKind; plan: AskPlan; query_id: string; sql_hash: string | null; view_hash: string | null; contract_hash: string;
  entities: string[]; figure: ProofFigure; record_count: number | string; records: ProofRow[]; readded: number | string; status: ProofLevel;
  status_reasons: string[]; event_cursor: number | string; computed_at: Date | string;
}

export async function readProof(q: Pick<LocalStore, 'query'>, key: string): Promise<Proof | null> {
  const [r] = await q.query<ProofRecord>(`SELECT * FROM morf_answer_proofs WHERE key = $1`, [key]);
  if (!r) return null;
  return {
    key: r.key, question: r.question, kind: r.kind, plan: r.plan, queryId: r.query_id, sqlHash: r.sql_hash, viewHash: r.view_hash,
    contractHash: r.contract_hash, entities: r.entities, figure: { ...r.figure, value: Number(r.figure.value) }, recordCount: Number(r.record_count),
    rows: r.records, readded: Number(r.readded), status: { level: r.status, reasons: r.status_reasons },
    eventCursor: Number(r.event_cursor), computedAt: (r.computed_at instanceof Date ? r.computed_at : new Date(r.computed_at)).toISOString(),
  };
}
