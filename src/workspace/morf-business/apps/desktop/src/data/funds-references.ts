import type { LocalStore } from './store-plan';
import { extrasHash } from './extras-rules';
import { majorToCents } from './money';

type Sql = Pick<LocalStore, 'query'>;
type Row = Record<string, unknown> & { id: string };
export type FinancialTransactionKind = 'job_deposit' | 'job_deposit_refund' | 'customer_receipt' | 'customer_refund';
export interface FinancialReferenceInput { source: string; transactionReference: string }
export interface FinancialReference extends FinancialReferenceInput { transactionKey: string }
export interface FinancialIdentity extends FinancialReference { id: string; kind: FinancialTransactionKind; fundsId: string }
export interface FinancialFactValue extends FinancialReferenceInput { amountCents: number; evidenceReference: string; date: string }
export interface EffectiveFinancialFact extends FinancialFactValue {
  id: string; kind: FinancialTransactionKind; customerId: string; projectId: string | null; currency: 'USD';
  parentKind: FinancialTransactionKind | null; parentId: string | null; recordedAt: string; revisionId: string | null;
  original: FinancialFactValue;
  corrections: { id: string; mode: 'replace' | 'void'; recordedAt: string; reasonEvidence: string; value: FinancialFactValue }[];
  stateHash: string;
}
const KINDS: readonly FinancialTransactionKind[] = ['job_deposit', 'job_deposit_refund', 'customer_receipt', 'customer_refund'];

/** Same byte normalization as Jobs. Changing it would release an already-reserved external identity. */
export function financialText(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\p{Cc}\p{Cf}]/u.test(value)) throw new Error('A valid financial source, reference and evidence are required.');
  const normalized = value.trim().normalize('NFKC');
  if (normalized.length > max) throw new Error('A financial reference exceeds its supported length.');
  return normalized;
}

export async function normalizeFinancialReference(input: FinancialReferenceInput): Promise<FinancialReference> {
  const source = financialText(financialText(input.source, 120).toLocaleLowerCase('en-US'), 120);
  const transactionReference = financialText(input.transactionReference, 200);
  return { source, transactionReference, transactionKey: await extrasHash(JSON.stringify([source, transactionReference])) };
}

function identity(row: Row): FinancialIdentity {
  if (!KINDS.includes(row.funds_kind as FinancialTransactionKind)) throw new Error('A reserved financial identity has an invalid fact kind.');
  return { id: row.id, kind: row.funds_kind as FinancialTransactionKind, fundsId: String(row.funds_id), source: String(row.source), transactionReference: String(row.transaction_reference), transactionKey: String(row.transaction_key) };
}

export async function findFinancialReferenceInTransaction(tx: Sql, tenantId: string, input: FinancialReferenceInput): Promise<FinancialIdentity | null> {
  const reference = await normalizeFinancialReference(input);
  const rows = await tx.query<Row>('SELECT * FROM financial_transaction_identities WHERE organization_id = $1 AND transaction_key = $2', [tenantId, reference.transactionKey]);
  if (rows.length > 1) throw new Error('A financial identity was reserved more than once.');
  if (!rows[0]) return null;
  const found = identity(rows[0]);
  if (found.source !== reference.source || found.transactionReference !== reference.transactionReference) throw new Error('A financial identity failed its original reference binding.');
  return found;
}

/** Must share the same transaction as its original fact/correction. SQL uniqueness is the final collision guard. */
export async function reserveFinancialReferenceInTransaction(tx: Sql, tenantId: string, kind: FinancialTransactionKind, fundsId: string, input: FinancialReferenceInput, recordedAt = new Date().toISOString()): Promise<FinancialIdentity> {
  if (!KINDS.includes(kind) || !fundsId) throw new Error('A financial reference needs its original fact identity.');
  const reference = await normalizeFinancialReference(input), found = await findFinancialReferenceInTransaction(tx, tenantId, reference);
  if (found) {
    if (found.kind !== kind || found.fundsId !== fundsId) throw new Error('This external transaction is already reserved to different recorded funds. Use the original funds record.');
    return found;
  }
  const [row] = await tx.query<Row>(`INSERT INTO financial_transaction_identities (id, transaction_key, funds_kind, funds_id, source, transaction_reference, recorded_at, organization_id)
    VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7) ON CONFLICT (organization_id, transaction_key) DO NOTHING RETURNING *`, [reference.transactionKey, kind, fundsId, reference.source, reference.transactionReference, recordedAt, tenantId]);
  const reserved = row ? identity(row) : await findFinancialReferenceInTransaction(tx, tenantId, reference);
  if (!reserved || reserved.kind !== kind || reserved.fundsId !== fundsId) throw new Error('This external transaction is already reserved to different recorded funds.');
  return reserved;
}

async function aliases(tx: Sql, tenantId: string): Promise<{ kind: FinancialTransactionKind; fundsId: string; reference: FinancialReference }[]> {
  const tables = [
    ['job_deposits', 'job_deposit'], ['job_deposit_refunds', 'job_deposit_refund'],
    ['customer_funds_receipts', 'customer_receipt'], ['customer_funds_refunds', 'customer_refund'],
  ] as const;
  const originals = new Map<string, FinancialTransactionKind>(), result: { kind: FinancialTransactionKind; fundsId: string; reference: FinancialReference }[] = [];
  const seen = new Map<string, string>();
  async function add(kind: FinancialTransactionKind, fundsId: string, source: unknown, transactionReference: unknown, storedKey?: unknown) {
    const reference = await normalizeFinancialReference({ source: financialText(source, 120), transactionReference: financialText(transactionReference, 200) });
    if (reference.source !== source || reference.transactionReference !== transactionReference || storedKey !== undefined && reference.transactionKey !== storedKey) throw new Error('A recorded financial identity differs from its canonical source and reference.');
    const owner = `${kind}:${fundsId}`, prior = seen.get(reference.transactionKey);
    if (prior && prior !== owner) throw new Error('The same external transaction was recorded as different receipt or refund facts. Reconcile the original history.');
    if (!prior) { seen.set(reference.transactionKey, owner); result.push({ kind, fundsId, reference }); }
  }
  for (const [table, kind] of tables) {
    // Both identifiers are fixed in the module, never supplied by the owner or model.
    for (const row of await tx.query<Row>(`SELECT * FROM ${table} WHERE organization_id = $1`, [tenantId])) {
      originals.set(`${kind}:${row.id}`, kind);
      await add(kind, row.id, row.source, row.transaction_reference, row.transaction_key);
    }
  }
  for (const row of await tx.query<Row>('SELECT * FROM customer_funds_corrections WHERE organization_id = $1', [tenantId])) {
    const kind = row.funds_kind as FinancialTransactionKind, fundsId = String(row.funds_id);
    if (!KINDS.includes(kind)) throw new Error('A funds correction must identify one original receipt or refund.');
    if (!originals.has(`${kind}:${fundsId}`)) throw new Error('A funds correction has no original financial identity.');
    await add(kind, fundsId, row.corrected_source, row.corrected_transaction_reference);
  }
  return result;
}

const asDay = (value: unknown): string => value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
const asTime = (value: unknown): string => { const result = value instanceof Date ? value : new Date(String(value)); if (!Number.isFinite(result.getTime())) throw new Error('A saved funds timestamp is invalid.'); return result.toISOString(); };
const EXACT_TIME = `to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS recorded_at_exact`;
const exactTime = (row: Row) => { const value = String(row.recorded_at_exact); if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(value) || !Number.isFinite(Date.parse(value))) throw new Error('An exact financial checkpoint timestamp is invalid.'); return value; };
const savedAmount = (value: unknown, allowZero = false): number => { const amount = majorToCents(value); if (amount < 0 || !allowZero && amount === 0) throw new Error('A saved funds amount must be positive, or explicitly corrected to zero.'); return amount; };
const sumMoney = (values: number[]) => { const total = Number(values.reduce((total, value) => total + BigInt(value), 0n)); if (!Number.isSafeInteger(total) || total < 0) throw new Error('The recorded funds exceed supported precision.'); return total; };

/** Original rows remain unchanged. A recorded-at cutoff replays only the revisions known at that historical instant. */
export async function readEffectiveFinancialFactsInTransaction(tx: Sql, tenantId: string, recordedAtCutoff?: string): Promise<EffectiveFinancialFact[]> {
  const tables = [
    ['job_deposits', 'job_deposit', 'received_on'], ['customer_funds_receipts', 'customer_receipt', 'received_on'],
    ['job_deposit_refunds', 'job_deposit_refund', 'returned_on'], ['customer_funds_refunds', 'customer_refund', 'returned_on'],
  ] as const;
  if (recordedAtCutoff !== undefined) asTime(recordedAtCutoff);
  const bound = recordedAtCutoff === undefined ? '' : ' AND recorded_at <= $2::timestamptz', params = recordedAtCutoff === undefined ? [tenantId] : [tenantId, recordedAtCutoff];
  const corrections = await tx.query<Row>(`SELECT *, ${EXACT_TIME} FROM customer_funds_corrections WHERE organization_id = $1${bound} ORDER BY recorded_at, id`, params);
  const clients = new Set((await tx.query<{ id: string }>('SELECT id FROM clients WHERE organization_id = $1', [tenantId])).map((row) => row.id));
  const projects = new Set((await tx.query<{ id: string }>('SELECT id FROM projects WHERE organization_id = $1', [tenantId])).map((row) => row.id));
  const result: EffectiveFinancialFact[] = [];
  for (const [table, kind, dateColumn] of tables) {
    for (const row of await tx.query<Row>(`SELECT *, ${EXACT_TIME} FROM ${table} WHERE organization_id = $1${bound} ORDER BY recorded_at, id`, params)) {
      if (row.currency !== 'USD' || (kind === 'customer_receipt' || kind === 'customer_refund') && row.evidence_kind !== 'owner_recorded') throw new Error('Saved funds have unsupported currency or provenance.');
      const original: FinancialFactValue = { amountCents: savedAmount(row.amount), source: financialText(row.source, 120), transactionReference: financialText(row.transaction_reference, 200), evidenceReference: financialText(row.evidence_reference, 500), date: asDay(row[dateColumn]) };
      const reference = await normalizeFinancialReference(original);
      if (original.source !== reference.source || original.transactionReference !== reference.transactionReference || row.transaction_key !== reference.transactionKey) throw new Error('An original funds fact lost its transaction identity.');
      const parentKind: FinancialTransactionKind | null = kind === 'job_deposit_refund' ? 'job_deposit' : kind === 'customer_refund' ? 'customer_receipt' : null;
      const parentId = parentKind ? String(kind === 'job_deposit_refund' ? row.deposit_id : row.receipt_id) : null;
      const parent = parentKind ? result.find((fact) => fact.kind === parentKind && fact.id === parentId) : null;
      if (parentKind && !parent) throw new Error('Returned funds have no original received-funds fact.');
      const customerId = parent?.customerId ?? String(row.client_id), projectId = parent ? parent.projectId : kind === 'job_deposit' ? String(row.project_id) : null;
      if (!clients.has(customerId) || projectId !== null && !projects.has(projectId)) throw new Error('Recorded funds have an unresolved customer or Project identity.');
      const recordedAt = exactTime(row), history: EffectiveFinancialFact['corrections'] = [];
      let value = original, revisionId: string | null = null, revisionAt = recordedAt;
      const related = corrections.filter((entry) => entry.funds_kind === kind && entry.funds_id === row.id);
      const used = new Set<string>();
      while (used.size < related.length) {
        const next = related.filter((entry) => (entry.supersedes_correction_id ?? null) === revisionId);
        if (next.length !== 1 || used.has(next[0]!.id)) throw new Error('A funds correction history is forked, cyclic or unresolved.');
        const entry = next[0]!, time = exactTime(entry), mode = String(entry.mode);
        if (!['replace', 'void'].includes(mode) || time <= revisionAt) throw new Error('A funds correction has an invalid revision checkpoint.');
        const corrected: FinancialFactValue = { source: financialText(entry.corrected_source, 120), transactionReference: financialText(entry.corrected_transaction_reference, 200), evidenceReference: financialText(entry.corrected_evidence_reference, 500), amountCents: savedAmount(entry.corrected_amount, true), date: asDay(entry.corrected_on) };
        if (mode === 'void' ? corrected.amountCents !== 0 || corrected.source !== value.source || corrected.transactionReference !== value.transactionReference || corrected.date !== value.date : corrected.amountCents === 0) throw new Error('An entry void or replacement has invalid original-funds evidence.');
        const normalized = await normalizeFinancialReference(corrected);
        if (corrected.source !== normalized.source || corrected.transactionReference !== normalized.transactionReference) throw new Error('A corrected funds reference is not canonical.');
        const reasonEvidence = financialText(entry.reason_evidence, 500);
        history.push({ id: entry.id, mode: mode as 'replace' | 'void', recordedAt: time, reasonEvidence, value: corrected });
        used.add(entry.id); value = corrected; revisionId = entry.id; revisionAt = time;
      }
      const validDay = /^\d{4}-\d{2}-\d{2}$/.test(value.date) && Number.isFinite(Date.parse(value.date)) && new Date(value.date).toISOString().slice(0, 10) === value.date;
      if (!validDay || parent && value.amountCents > 0 && value.date < parent.date) throw new Error('A saved receipt or return date is invalid or precedes the original receipt.');
      const fact = { id: row.id, kind, customerId, projectId, currency: 'USD' as const, parentKind, parentId, recordedAt, revisionId, original, corrections: history, ...value };
      result.push({ ...fact, stateHash: await extrasHash(JSON.stringify(fact)) });
    }
  }
  if (corrections.some((row) => !result.some((fact) => fact.kind === row.funds_kind && fact.id === row.funds_id))) throw new Error('A funds correction has an unresolved original identity.');
  for (const receipt of result.filter((fact) => fact.parentId === null)) {
    if (sumMoney(result.filter((fact) => fact.parentKind === receipt.kind && fact.parentId === receipt.id).map((fact) => fact.amountCents)) > receipt.amountCents) throw new Error('Actual recorded returns exceed their effective original receipt. A reviewed correction plan is required.');
  }
  return result;
}

/** Metadata adoption reserves original existing facts; it creates no receipt or returned-funds fact. */
export async function adoptLegacyFinancialReferencesInTransaction(tx: Sql, tenantId: string): Promise<void> {
  const expected = await aliases(tx, tenantId);
  for (const entry of expected) await reserveFinancialReferenceInTransaction(tx, tenantId, entry.kind, entry.fundsId, entry.reference);
  await validateFinancialReferencesInTransaction(tx, tenantId);
}

export async function validateFinancialReferencesInTransaction(tx: Sql, tenantId: string, options: { allowUnregisteredLegacy?: boolean } = {}): Promise<void> {
  const expected = await aliases(tx, tenantId), rows = await tx.query<Row>('SELECT * FROM financial_transaction_identities WHERE organization_id = $1', [tenantId]);
  const required = options.allowUnregisteredLegacy ? expected.filter((entry) => entry.kind === 'customer_receipt' || entry.kind === 'customer_refund') : expected;
  if (rows.length > expected.length || required.some((entry) => !rows.some((row) => row.transaction_key === entry.reference.transactionKey))) throw new Error('The financial reference registry does not match the original and corrected facts. Reconcile its adoption before recording more funds.');
  for (const row of rows) {
    const found = identity(row), entry = expected.find((item) => item.reference.transactionKey === found.transactionKey);
    if (!entry || entry.kind !== found.kind || entry.fundsId !== found.fundsId || found.source !== entry.reference.source || found.transactionReference !== entry.reference.transactionReference || !Number.isFinite(Date.parse(String(row.recorded_at)))) throw new Error('A financial reference reservation lost its original fact binding.');
  }
}
