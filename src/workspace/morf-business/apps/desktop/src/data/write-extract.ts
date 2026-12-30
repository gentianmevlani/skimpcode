/**
 * Turn an utterance into a WriteDelta for the narrowed Morf. Grammar-first and
 * deterministic (free, offline): the common shapes a service owner actually says —
 * "add a customer Rivera Residence", "add an estimate Panel upgrade $4,200",
 * "add a job Panel upgrade Tuesday" — resolve here. Invoice and funds changes
 * require the evidenced Invoices operations. Money phrases parse to integer cents
 * and are written as exact dollar strings for the store's numeric columns. A voice
 * correction ("no, it was $4,500") updates the row shown by the loop.
 *
 * Anything the grammar can't place goes to the injectable FieldExtractor (the
 * hosted fast model at runtime) or reports a miss — Morf never guesses a write.
 * Confidence rides along so the loop asks instead of writing on a low score.
 */
import type { EntityWriteSchema } from './entity-schema';
import type { WriteDelta } from './local-writer';
import { centsToMajor, majorToCents } from './money';
import { resolveFinancialWorkspaceIntent } from './financial-workspace-intent';

export type ExtractResult =
  | { ok: true; delta: WriteDelta; confidence: number }
  | { ok: false; reason: 'no_entity' | 'ambiguous' | 'financial_review' };

/** Model extractor for utterances the grammar can't place (injectable; Cerebras at runtime). */
export type FieldExtractor = (utterance: string, schema: Map<string, EntityWriteSchema>) => Promise<ExtractResult>;

/** Single-word words that name an entity the loop writes to. Multi-word / money phrases parse below or go to the model. */
const ENTITY_WORDS: Record<string, string> = {
  customer: 'Client',
  customers: 'Client',
  client: 'Client',
  clients: 'Client',
  estimate: 'Bid',
  estimates: 'Bid',
  quote: 'Bid',
  quotes: 'Bid',
  bid: 'Bid',
  job: 'ScheduleTask',
  jobs: 'ScheduleTask',
  task: 'ScheduleTask',
  appointment: 'ScheduleTask',
  material: 'Material',
  materials: 'Material',
  supply: 'Material',
  supplies: 'Material',
  worker: 'PayrollEntry',
  item: 'PriceItem',
  'change order': 'ChangeOrder',
  'change orders': 'ChangeOrder',
};

/** Tomorrow in local calendar time as YYYY-MM-DD; used for schedule defaults. */
function dayAfterToday(now: Date): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Parse a money phrase to integer cents. "$4,200" → 420000; "4200" → 420000;
 * "$4,200.50" → 420050; "4.2k" → 420000. Returns null when there is no amount.
 * Never a float — the store and the renderers carry cents.
 */
export function parseMoneyCents(text: string): number | null {
  const m = /\$\s?([\d,]+(?:\.\d+)?)\s?(k\b)?|(\b[\d,]+(?:\.\d+)?)\s?dollars?\b/i.exec(text);
  const raw = m?.[1] ?? m?.[3];
  if (!raw) return null;
  try {
    const cents = majorToCents(raw.replace(/,/g, ''));
    const scaled = Number(BigInt(cents) * (m?.[2] ? 1000n : 1n));
    return Number.isSafeInteger(scaled) ? scaled : null;
  } catch {
    return null;
  }
}

/** "no, it was $4,500" / "actually $4,500" / "make that $4,500" → the new amount in cents, else null. */
export function correctionCents(text: string): number | null {
  if (!/\b(?:no|actually|make that|it was|it's|its|sorry|meant)\b/i.test(text)) return null;
  return parseMoneyCents(text);
}

/**
 * Integer cents as the exact dollar string a `numeric` money column takes: 420000 -> "4200.00". The store, the sample
 * businesses and every answer keep these columns in dollars; writing cents there made a $4,200 invoice read as $420,000.
 */
export function storeDollars(cents: number): string {
  return centsToMajor(cents);
}

function labelColumn(entity: EntityWriteSchema): string | null {
  if (entity.columns.has('name')) return 'name';
  if (entity.columns.has('title')) return 'title';
  if (entity.columns.has('description')) return 'description';
  return entity.required.find((c) => entity.columns.has(c)) ?? null;
}

/** The amount column an entity uses, if it has one (bids/invoices/payments carry money). */
function amountColumn(entity: EntityWriteSchema): string | null {
  for (const col of ['bid_amount', 'amount_due', 'amount', 'unit_price', 'gross_pay']) {
    if (entity.columns.has(col)) return col;
  }
  return null;
}

/** "add a customer Rivera Residence", "log a change order Extra outlets $850": the verb, the kind of record, the rest. */
const ADD_RECORD = /\b(?:add|create|new|record|make|log)\s+(?:a|an|the)\s+(change orders?|[a-z]+)\s+(?:named\s+|called\s+|for\s+)?(.+)$/i;

/** True when the words plainly add a record of a kind Morf writes: a tool on screen lets these through to the write loop. */
export function isRecordAdd(utterance: string): boolean {
  const m = ADD_RECORD.exec(utterance.trim());
  return Boolean(m && ENTITY_WORDS[m[1]!.toLowerCase().replace(/\s+/g, ' ')]);
}

export interface ExtractOptions {
  extract?: FieldExtractor;
  /** Correction target: the row the loop is showing a receipt for. */
  correctionTarget?: { entity: string; id: string; amountField?: string };
  now?: Date;
}

export async function extractWrite(
  utterance: string,
  schema: Map<string, EntityWriteSchema>,
  opts: ExtractOptions = {},
): Promise<ExtractResult> {
  const text = utterance.trim();
  const now = opts.now ?? new Date();

  // Neither a billing status nor a guessed generic row establishes an invoice or received funds.
  if (opts.correctionTarget?.entity === 'PayApplication' || opts.correctionTarget?.entity === 'Invoice' || resolveFinancialWorkspaceIntent(text, { now, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone })?.reviewRequired) return { ok: false, reason: 'financial_review' };

  // Voice correction against the receipt on screen → an update to that exact row.
  if (opts.correctionTarget) {
    const cents = correctionCents(text);
    const field = opts.correctionTarget.amountField;
    if (cents != null && field) {
      return {
        ok: true,
        delta: { entity: opts.correctionTarget.entity, op: 'update', match: { id: opts.correctionTarget.id }, values: { [field]: storeDollars(cents) } },
        confidence: 0.95,
      };
    }
  }

  const m = ADD_RECORD.exec(text);
  if (m) {
    const word = m[1]!.toLowerCase().replace(/\s+/g, ' ');
    let rest = m[2]!.trim().replace(/^["']|["']$/g, '');
    const entityName = ENTITY_WORDS[word];
    const entity = entityName ? schema.get(entityName) : undefined;
    if (entity && entityName && rest) {
      const label = labelColumn(entity);
      const values: Record<string, unknown> = {};
      // Money: strip the amount out of the label and carry it as exact dollars, parsed through integer cents.
      const cents = parseMoneyCents(rest);
      const amount = amountColumn(entity);
      if (amount && cents === null && /\$|\bdollars?\b/i.test(rest)) return { ok: false, reason: 'ambiguous' };
      if (cents != null && amount) {
        values[amount] = storeDollars(cents);
        rest = rest.replace(/\$\s?[\d,]+(?:\.\d+)?\s?k?\b|\b[\d,]+(?:\.\d+)?\s?dollars?\b/gi, '').replace(/\s{2,}/g, ' ').replace(/\s+(?:for|on|at)\s*$/i, '').trim();
      }
      if (label && rest) values[label] = rest;
      // Schedule defaults: a job lands tomorrow with an empty percent-complete, so the insert is complete.
      if (entityName === 'ScheduleTask') {
        const day = dayAfterToday(now);
        if (entity.columns.has('start_date')) values.start_date = day;
        if (entity.columns.has('finish_date')) values.finish_date = day;
        if (entity.columns.has('percent_complete')) values.percent_complete = 0;
      }
      if (Object.keys(values).length > 0) {
        return { ok: true, delta: { entity: entityName, op: 'insert', values }, confidence: 0.9 };
      }
    }
  }

  if (opts.extract) return opts.extract(text, schema);
  return { ok: false, reason: 'no_entity' };
}
