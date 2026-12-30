/**
 * What the owner tells Morf about their business, kept per account in the same local store as their data.
 * Nothing here may need Node: the renderer imports it.
 */
import { INTEGRATION_IDS } from '../../shared/integrations';
import type { LocalStore } from './store-plan';

export type FactKey = 'business_stage' | 'company_name' | 'business_kind' | 'tools_used' | 'customers' | 'team_size' | 'work_per_week' | 'pay_rate';
/** Whether they already run the business or are starting one: the first-run interview branches on it. */
export type BusinessStage = 'existing' | 'new';
export type WorkNoun = 'jobs' | 'appointments' | 'orders' | 'projects' | 'clients';
export type PayPer = 'hour' | 'day' | 'week' | 'month' | 'year' | 'job';

export interface FactValues {
  business_stage: BusinessStage;
  company_name: string;
  business_kind: { text: string; noun: WorkNoun; contractor: boolean };
  tools_used: string[];
  /** Who a new business will sell to, in the owner's words. */
  customers: string;
  team_size: number;
  work_per_week: number;
  pay_rate: { cents: number; per: PayPer };
}

export interface Fact<K extends FactKey = FactKey> {
  key: K;
  value: FactValues[K];
  source: 'told' | 'connected';
  tool: string | null;
}
export type BusinessFacts = { [K in FactKey]?: Fact<K> };
type Queryable = Pick<LocalStore, 'query'>;

export const FACT_KEYS: readonly FactKey[] = ['business_stage', 'company_name', 'business_kind', 'tools_used', 'customers', 'team_size', 'work_per_week', 'pay_rate'];

const NOUNS: readonly string[] = ['jobs', 'appointments', 'orders', 'projects', 'clients'];
const PERS: readonly string[] = ['hour', 'day', 'week', 'month', 'year', 'job'];

// Facts are not contract entities, so this table lives outside the ISL plan on purpose.
export const FACTS_SQL = `CREATE TABLE IF NOT EXISTS morf_business_facts (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  source text NOT NULL CHECK (source IN ('told', 'connected')),
  tool text,
  updated_at timestamptz NOT NULL DEFAULT now()
);`;

const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The single validator: returns the cleaned value, or null when it is not a valid answer for this key. */
export function parseFactValue<K extends FactKey>(key: K, raw: unknown): FactValues[K] | null {
  const ok = (v: unknown) => v as FactValues[K];
  switch (key) {
    case 'business_stage':
      return raw === 'existing' || raw === 'new' ? ok(raw) : null;
    case 'customers': {
      if (typeof raw !== 'string') return null;
      const text = raw.trim();
      return text.length >= 1 && text.length <= 200 ? ok(text) : null;
    }
    case 'company_name': {
      if (typeof raw !== 'string') return null;
      const text = raw.trim();
      return text.length >= 1 && text.length <= 80 ? ok(text) : null;
    }
    case 'business_kind': {
      if (!isObject(raw) || typeof raw.text !== 'string' || typeof raw.noun !== 'string' || typeof raw.contractor !== 'boolean') return null;
      const text = raw.text.trim();
      if (!text || !NOUNS.includes(raw.noun)) return null;
      return ok({ text, noun: raw.noun, contractor: raw.contractor });
    }
    case 'tools_used': {
      if (!Array.isArray(raw) || !raw.every((t) => typeof t === 'string' && (INTEGRATION_IDS as readonly string[]).includes(t))) return null;
      return ok([...new Set(raw as string[])]);
    }
    case 'team_size':
      return isInt(raw, 0, 10_000) ? ok(raw) : null;
    case 'work_per_week':
      return isInt(raw, 0, 100_000) ? ok(raw) : null;
    case 'pay_rate': {
      if (!isObject(raw) || !isInt(raw.cents, 1, 100_000_000) || typeof raw.per !== 'string' || !PERS.includes(raw.per)) return null;
      return ok({ cents: raw.cents, per: raw.per });
    }
    default:
      return null;
  }
}

interface FactRow { key: string; value: unknown; source: 'told' | 'connected'; tool: string | null }

export async function readFacts(store: Queryable): Promise<BusinessFacts> {
  const rows = await store.query<FactRow>(`SELECT key, value, source, tool FROM morf_business_facts`);
  const facts: Record<string, Fact> = {};
  for (const row of rows) {
    if (!(FACT_KEYS as readonly string[]).includes(row.key)) continue;
    const key = row.key as FactKey;
    const value = parseFactValue(key, row.value);
    if (value === null) continue;
    facts[key] = { key, value, source: row.source, tool: row.tool } as Fact;
  }
  return facts as BusinessFacts;
}

/** False means refused: the value is invalid, or a connected fact already holds the key. */
export async function writeToldFact<K extends FactKey>(store: Queryable, key: K, value: FactValues[K]): Promise<boolean> {
  const clean = parseFactValue(key, value);
  if (clean === null) return false;
  const written = await store.query(
    `INSERT INTO morf_business_facts (key, value, source) VALUES ($1, $2::jsonb, 'told')
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now() WHERE morf_business_facts.source = 'told'
     RETURNING key`,
    [key, JSON.stringify(clean)],
  );
  return written.length > 0;
}

/** Moves a guest's facts into an account store without overwriting what the account has. Returns how many were copied. */
export async function carryGuestFacts(guest: Queryable, account: Queryable): Promise<number> {
  const facts = await readFacts(guest);
  let copied = 0;
  for (const fact of Object.values(facts) as Fact[]) {
    const inserted = await account.query(
      `INSERT INTO morf_business_facts (key, value, source, tool) VALUES ($1, $2::jsonb, $3, $4)
       ON CONFLICT (key) DO NOTHING RETURNING key`,
      [fact.key, JSON.stringify(fact.value), fact.source, fact.tool],
    );
    copied += inserted.length;
  }
  await guest.query(`DELETE FROM morf_business_facts`);
  return copied;
}
