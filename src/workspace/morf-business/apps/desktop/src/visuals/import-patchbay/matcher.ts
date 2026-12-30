/**
 * The patchbay's matcher, pure: what kind of values a column holds (read from samples, not the header), how well a
 * column fits a field (header words + value kinds), and which pairs to propose. Ported with the logic of the owner's
 * example "Import patchbay" intact.
 */

/** What a column's values look like, inferred from the samples rather than the header. */
export type ValueKind = 'email' | 'phone' | 'url' | 'date' | 'number' | 'currency' | 'boolean' | 'id' | 'text';

export interface PatchColumn {
  /** Stable id. Use the file's column index when headers repeat. */
  id: string;
  /** Header exactly as it appears in the file. */
  name: string;
  /** A few real values from that column. Two to four is enough to infer the kind. */
  samples?: string[];
  /** Rows the caller already knows will not import, shown as a warning. */
  issues?: number;
}

export interface PatchField {
  /** Field id in your schema; the key in the mapping object. */
  id: string;
  /** Label shown on the jack. */
  label: string;
  /** Blocks `onConfirm` until a cable is patched into it. */
  required?: boolean;
  /** What this field expects. Used to read the values, and to veto impossible pairs. */
  kind?: ValueKind;
  /** One short line under the label. */
  hint?: string;
  /** Extra header spellings that mean this field ("e-mail", "mobile", "org"). */
  synonyms?: string[];
}

/** `{ [fieldId]: columnId }`. One cable per jack unless columns may be reused. */
export type PatchMapping = { [fieldId: string]: string };

export interface ColumnInfo {
  column: PatchColumn;
  kind: ValueKind;
  filled: number;
}

export interface Proposal {
  columnId: string;
  fieldId: string;
  score: number;
  margin: number;
}

export const KIND_LABEL: { [kind in ValueKind]: string } = {
  email: 'email', phone: 'phone', url: 'url', date: 'date', number: 'number', currency: 'amount', boolean: 'yes/no', id: 'id', text: 'text',
};

/** Narrow boards keep the evidence but shorten it. */
export const KIND_SHORT: { [kind in ValueKind]: string } = {
  email: '@', phone: 'tel', url: 'link', date: 'date', number: '123', currency: '$', boolean: 'y/n', id: 'id', text: 'abc',
};

const MONTHS = 'jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec';
const RE_EMAIL = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;
const RE_URL = /^(https?:\/\/|www\.)\S+\.\S+$/i;
const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RE_ISO = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?)?/;
const RE_SLASH = /^\d{1,2}[/.]\d{1,2}[/.]\d{2,4}$/;
const RE_MDY = new RegExp(`^(${MONTHS})[a-z]*\\.?\\s+\\d{1,2},?\\s+\\d{4}$`, 'i');
const RE_DMY = new RegExp(`^\\d{1,2}\\s+(${MONTHS})[a-z]*\\.?\\s+\\d{4}$`, 'i');
const RE_CUR_PRE = /^[-+]?[$€£¥₹]\s?[\d,]+(\.\d+)?$/;
const RE_CUR_POST = /^[-+]?[\d,]+(\.\d+)?\s?(usd|eur|gbp|inr|chf)$/i;
const RE_BOOL = /^(true|false|yes|no|y|n|t|f)$/i;
const RE_PHONE = /^\+?[\d(][\d\s().-]{5,}$/;
const RE_GROUPED = /^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/;
const RE_PLAIN = /^[-+]?\d*\.?\d+$/;

/** One value → one kind. Order matters: the narrow patterns are tried first. */
export function sniffValue(raw: string): ValueKind {
  const v = raw.trim();
  if (!v) return 'text';
  if (RE_EMAIL.test(v)) return 'email';
  if (RE_URL.test(v)) return 'url';
  if (RE_UUID.test(v)) return 'id';
  if (RE_ISO.test(v) || RE_SLASH.test(v) || RE_MDY.test(v) || RE_DMY.test(v)) return 'date';
  if (RE_CUR_PRE.test(v) || RE_CUR_POST.test(v)) return 'currency';
  if (RE_BOOL.test(v)) return 'boolean';
  // A phone needs a separator or a leading +; bare digits stay a number, which is the honest read.
  const digits = v.replace(/\D/g, '');
  if (RE_PHONE.test(v) && /[\s().+-]/.test(v) && digits.length >= 7 && digits.length <= 15) return 'phone';
  if (RE_GROUPED.test(v) || RE_PLAIN.test(v)) return 'number';
  return 'text';
}

/** A column takes the kind at least 60% of its non-empty samples agree on, else "text". */
export function sniffColumn(samples: readonly string[]): { kind: ValueKind; filled: number } {
  const values = samples.map((s) => (s ?? '').trim());
  const present = values.filter(Boolean);
  if (present.length === 0) return { kind: 'text', filled: 0 };
  const counts = new Map<ValueKind, number>();
  for (const v of present) {
    const k = sniffValue(v);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  let best: ValueKind = 'text';
  let bestN = 0;
  for (const [k, n] of counts) {
    if (n > bestN) {
      best = k;
      bestN = n;
    }
  }
  return { kind: bestN / present.length >= 0.6 ? best : 'text', filled: present.length / values.length };
}

/** Header tokens that mean the same thing. Matching happens on the group, not the word. */
const TOKEN_GROUPS: readonly (readonly string[])[] = [
  ['email', 'emails', 'mail', 'e'],
  ['phone', 'tel', 'telephone', 'mobile', 'cell', 'cellphone', 'msisdn'],
  ['company', 'org', 'organisation', 'organization', 'employer', 'business', 'account'],
  ['first', 'given', 'forename', 'fname'],
  ['last', 'surname', 'family', 'lname'],
  ['full', 'contact', 'person', 'customer', 'user'],
  ['date', 'on', 'when', 'time', 'timestamp', 'ts'],
  ['signed', 'signup', 'registered', 'created', 'joined', 'since', 'start'],
  ['zip', 'postcode', 'postal'],
  ['street', 'addr', 'line'],
  ['city', 'town', 'locality'],
  ['country', 'nation'],
  ['state', 'province', 'region'],
  ['id', 'identifier', 'uuid', 'key', 'ref', 'reference', 'external'],
  ['amount', 'total', 'price', 'cost', 'revenue', 'mrr', 'spend'],
  ['title', 'role', 'position', 'job'],
  ['website', 'site', 'url', 'link', 'homepage', 'domain'],
  ['notes', 'note', 'comment', 'comments', 'description', 'remarks'],
  ['status', 'stage', 'lifecycle'],
  ['plan', 'tier', 'subscription', 'package', 'product'],
  ['source', 'channel', 'origin', 'campaign', 'utm'],
];

const GROUP_OF = new Map<string, string>();
TOKEN_GROUPS.forEach((group, g) => {
  for (const t of group) GROUP_OF.set(t, `g${g}`);
});

/** Tokens that carry almost no meaning on their own; they count for a third of a real one. */
const WEAK = new Set(['address', 'name', 'no', 'num', 'number', 'field', 'col', 'column', 'data', 'info', 'value', 'the', 'of', '1', '2', '3']);

function tokenize(s: string): string[] {
  return s.replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

const canon = (t: string): string => GROUP_OF.get(t) ?? t;
const weightOf = (t: string): number => (WEAK.has(t) ? 0.35 : 1);
const clamp01 = (n: number): number => (n < 0 ? 0 : n > 1 ? 1 : n);
const compact = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');

function trigrams(s: string): Set<string> {
  const out = new Set<string>();
  const padded = `  ${s} `;
  for (let i = 0; i < padded.length - 2; i++) out.add(padded.slice(i, i + 3));
  return out;
}

/** Dice coefficient: catches abbreviations and typos that token matching misses ("emal", "phn"). */
function dice(a: string, b: string): number {
  if (!a || !b) return 0;
  const A = trigrams(a);
  const B = trigrams(b);
  let shared = 0;
  for (const t of A) if (B.has(t)) shared++;
  return (2 * shared) / (A.size + B.size);
}

/** Header-name evidence, 0–1, taken against the field's label, id and synonyms. */
export function nameScore(columnName: string, field: PatchField): number {
  const cols = tokenize(columnName);
  if (cols.length === 0) return 0;
  const colSet = new Set(cols.map(canon));
  let best = 0;
  for (const target of [field.label, field.id, ...(field.synonyms ?? [])]) {
    const want = tokenize(target);
    if (want.length === 0) continue;
    const wantSet = new Set(want.map(canon));
    let matched = 0;
    let wanted = 0;
    for (const t of want) {
      wanted += weightOf(t);
      if (colSet.has(canon(t))) matched += weightOf(t);
    }
    let extra = 0;
    for (const t of cols) if (!wantSet.has(canon(t))) extra += weightOf(t);
    const recall = wanted > 0 ? matched / wanted : 0;
    const precision = matched > 0 ? matched / (matched + extra) : 0;
    const byToken = recall * 0.75 + precision * 0.25;
    const byShape = dice(compact(columnName), compact(target)) * 0.85;
    best = Math.max(best, byToken, byShape);
  }
  return clamp01(best);
}

/** Kinds that are not equal but not nonsense either. Anything unlisted is a veto. */
const AFFINITY: { [a in ValueKind]?: { [b in ValueKind]?: number } } = {
  number: { currency: 0.7, id: 0.3, boolean: 0.25 },
  currency: { number: 0.7 },
  phone: { number: 0.35 },
  id: { number: 0.35, text: 0.25 },
  url: { text: 0.2 },
  date: { number: 0.15 },
};

/** Kind score when there is no kind evidence: neutral, so the header name decides. */
export const NO_EVIDENCE_KIND = 0.55;

/** What a pair keeps when the values veto it: only a near-perfect header clears the 0.4 floor, and never "sure". */
export const VETOED_WEIGHT = 0.44;

/** Value evidence, −1 to 1. −1 means the values contradict the field. */
export function kindScore(column: ValueKind, field?: ValueKind): number {
  if (!field) return NO_EVIDENCE_KIND;
  if (field === 'text' && column === 'text') return 0.5;
  if (field === column) return 1;
  if (field === 'text') return 0.35; // a text field takes anything, weakly
  if (column === 'text') return 0.1; // nothing legible in the values: no evidence either way
  return AFFINITY[field]?.[column] ?? -1;
}

export function columnInfos(columns: PatchColumn[]): ColumnInfo[] {
  return columns.map((c) => ({ column: c, ...sniffColumn(c.samples ?? []) }));
}

/** Every column/field pair, scored once. Key: `${columnId}|${fieldId}`. */
export function scoreTable(infos: ColumnInfo[], fields: PatchField[]): Map<string, number> {
  // Process of elimination: one column of a kind and one field wanting it is real evidence.
  const columnKinds = new Map<ValueKind, number>();
  for (const i of infos) columnKinds.set(i.kind, (columnKinds.get(i.kind) ?? 0) + 1);
  const fieldKinds = new Map<ValueKind, number>();
  for (const f of fields) if (f.kind) fieldKinds.set(f.kind, (fieldKinds.get(f.kind) ?? 0) + 1);

  const table = new Map<string, number>();
  for (const info of infos) {
    for (const field of fields) {
      // A column with no values at all is silence: judge it on its header alone.
      const hasValues = info.filled > 0;
      const k = hasValues ? kindScore(info.kind, field.kind) : NO_EVIDENCE_KIND;
      const n = nameScore(info.column.name, field);
      if (k < 0) {
        // Contradicted by its values: never proposed on their strength, and at most a guess.
        table.set(`${info.column.id}|${field.id}`, clamp01(VETOED_WEIGHT * n));
        continue;
      }
      let s = 0.55 * n + 0.45 * k;
      if (n > 0.25 && k >= 0.7) s += 0.12; // name and values agree
      if (info.kind !== 'text' && field.kind === info.kind && columnKinds.get(info.kind) === 1 && fieldKinds.get(info.kind) === 1) s += 0.25;
      if (hasValues && info.filled < 0.5) s *= 0.85; // a mostly empty column is weaker evidence
      table.set(`${info.column.id}|${field.id}`, clamp01(s));
    }
  }
  return table;
}

/**
 * Strongest pair first, one cable per jack, existing patches left alone. Greedy on purpose: it is explainable and the
 * owner can always re-patch. Exact ties (same score and margin) propose neither, rather than flip a coin.
 */
export function proposePatches(infos: ColumnInfo[], fields: PatchField[], scores: Map<string, number>, mapping: PatchMapping, threshold: number): Proposal[] {
  const scoreOf = (c: string, f: string) => scores.get(`${c}|${f}`) ?? 0;
  const takenFields = new Set(Object.keys(mapping).filter((f) => mapping[f]));
  const takenColumns = new Set(Object.values(mapping));
  const pairs: Proposal[] = [];
  for (const info of infos) {
    if (takenColumns.has(info.column.id)) continue;
    for (const field of fields) {
      if (takenFields.has(field.id)) continue;
      const s = scoreOf(info.column.id, field.id);
      if (s < threshold) continue;
      let elsewhere = 0;
      for (const other of fields) {
        if (other.id === field.id) continue;
        const s2 = scoreOf(info.column.id, other.id);
        if (s2 > elsewhere) elsewhere = s2;
      }
      pairs.push({ columnId: info.column.id, fieldId: field.id, score: s, margin: s - elsewhere });
    }
  }
  pairs.sort((a, b) => b.score - a.score || b.margin - a.margin);
  const outColumns = new Set<string>();
  const outFields = new Set<string>();
  const picked: Proposal[] = [];
  for (const p of pairs) {
    if (outColumns.has(p.columnId) || outFields.has(p.fieldId)) continue;
    const rival = pairs.some(
      (q) => q.fieldId === p.fieldId && q.columnId !== p.columnId && !outColumns.has(q.columnId) && Math.abs(q.score - p.score) < 1e-9 && Math.abs(q.margin - p.margin) < 1e-9,
    );
    if (rival) continue;
    outColumns.add(p.columnId);
    outFields.add(p.fieldId);
    picked.push(p);
  }
  return picked;
}

export interface PatchSummary {
  /** Fields with a cable in them. */
  patched: number;
  /** Fields on the board. */
  fields: number;
  /** Patched by inference below `sureThreshold`; these hang dashed. */
  review: number;
  /** Ids of required fields still empty. */
  missingRequired: string[];
  /** Columns in the file that no field takes. */
  unusedColumns: number;
  /** No required field is empty. */
  complete: boolean;
}

export function summarize(mapping: PatchMapping, columns: PatchColumn[], fields: PatchField[], guesses: ReadonlySet<string>): PatchSummary {
  const used = new Set(Object.values(mapping));
  const missingRequired = fields.filter((f) => f.required && !mapping[f.id]).map((f) => f.id);
  return {
    patched: fields.filter((f) => mapping[f.id]).length,
    fields: fields.length,
    review: fields.filter((f) => mapping[f.id] && guesses.has(f.id)).length,
    missingRequired,
    unusedColumns: columns.filter((c) => !used.has(c.id)).length,
    complete: missingRequired.length === 0,
  };
}
