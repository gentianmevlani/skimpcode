/**
 * Persistent Adaptive Business OS runtime tables (PGlite / PostgreSQL) and deterministic
 * cryptographic helpers (Web Crypto, zero node:* imports so this runs cleanly in both
 * Electron main, renderer workers, and Node Vitest).
 *
 * Every table is strictly scoped by `organization_id` (`tenantId`) to enforce tenant isolation.
 */
import type { LocalStore } from '../data/store-plan';

export const OS_RUNTIME_TABLES = [
  'morf_os_entities',
  'morf_os_relationships',
  'morf_os_conflicts',
  'morf_os_sync_runs',
  'morf_os_findings',
  'morf_os_policies',
  'morf_os_approvals',
  'morf_os_receipts',
  'morf_os_roi_attributions',
] as const;

export const OS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS morf_os_entities (
  id text NOT NULL,
  organization_id text NOT NULL,
  kind text NOT NULL,
  canonical_key text NOT NULL,
  source_system text NOT NULL,
  source_id text NOT NULL,
  source_timestamp timestamptz NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  authority_rank text NOT NULL,
  sync_status text NOT NULL DEFAULT 'synced',
  content_hash text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  provenance_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, source_system, kind, source_id)
);
CREATE INDEX IF NOT EXISTS morf_os_entities_kind_idx ON morf_os_entities (organization_id, kind, sync_status);

CREATE TABLE IF NOT EXISTS morf_os_relationships (
  id text NOT NULL,
  organization_id text NOT NULL,
  from_entity_id text NOT NULL,
  to_entity_id text NOT NULL,
  relation_type text NOT NULL,
  relationship_kind text NOT NULL,
  confidence double precision NOT NULL,
  evidence_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  source_system text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, from_entity_id, to_entity_id, relation_type, relationship_kind)
);
CREATE INDEX IF NOT EXISTS morf_os_relationships_from_idx ON morf_os_relationships (organization_id, from_entity_id);
CREATE INDEX IF NOT EXISTS morf_os_relationships_to_idx ON morf_os_relationships (organization_id, to_entity_id);

CREATE TABLE IF NOT EXISTS morf_os_conflicts (
  id text NOT NULL,
  organization_id text NOT NULL,
  entity_id text NOT NULL,
  entity_kind text NOT NULL,
  field text NOT NULL,
  authoritative_value jsonb NOT NULL,
  authoritative_source text NOT NULL,
  incoming_value jsonb NOT NULL,
  incoming_source text NOT NULL,
  incoming_source_id text NOT NULL,
  incoming_provenance jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'open',
  detected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  resolved_at timestamptz,
  resolved_by text,
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, entity_id, field, incoming_source, incoming_source_id)
);
CREATE INDEX IF NOT EXISTS morf_os_conflicts_status_idx ON morf_os_conflicts (organization_id, status);

CREATE TABLE IF NOT EXISTS morf_os_sync_runs (
  id text NOT NULL,
  organization_id text NOT NULL,
  source_system text NOT NULL,
  batch_hash text NOT NULL,
  status text NOT NULL,
  added_count integer NOT NULL DEFAULT 0,
  updated_count integer NOT NULL DEFAULT 0,
  unchanged_count integer NOT NULL DEFAULT 0,
  conflict_count integer NOT NULL DEFAULT 0,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (organization_id, id)
);

CREATE TABLE IF NOT EXISTS morf_os_findings (
  id text NOT NULL,
  organization_id text NOT NULL,
  dedupe_key text NOT NULL,
  category text NOT NULL,
  status text NOT NULL,
  verification_state text NOT NULL DEFAULT 'discovered',
  title text NOT NULL,
  summary text NOT NULL,
  amount_cents bigint NOT NULL,
  currency text NOT NULL DEFAULT 'USD',
  confidence double precision NOT NULL,
  primary_entity_id text NOT NULL,
  provenance_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  evidence_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  assumptions_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  recommended_action_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  first_detected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_detected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  verified_at timestamptz,
  verified_by text,
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, dedupe_key)
);
CREATE INDEX IF NOT EXISTS morf_os_findings_cat_idx ON morf_os_findings (organization_id, category, status);

CREATE TABLE IF NOT EXISTS morf_os_policies (
  id text NOT NULL,
  organization_id text NOT NULL,
  version integer NOT NULL,
  policy_hash text NOT NULL,
  isl_source text NOT NULL,
  rules_json jsonb NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, policy_hash)
);

CREATE TABLE IF NOT EXISTS morf_os_approvals (
  id text NOT NULL,
  organization_id text NOT NULL,
  action_type text NOT NULL,
  target_entity_id text NOT NULL,
  action_digest text NOT NULL,
  policy_hash text NOT NULL,
  requested_by text NOT NULL,
  approved_by text NOT NULL,
  approver_role text NOT NULL,
  nonce text NOT NULL,
  signature text NOT NULL,
  status text NOT NULL DEFAULT 'approved',
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  consumed_at timestamptz,
  consumed_by_receipt_id text,
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, nonce)
);

CREATE TABLE IF NOT EXISTS morf_os_receipts (
  id text NOT NULL,
  organization_id text NOT NULL,
  sequence_no integer NOT NULL,
  prev_receipt_hash text NOT NULL,
  receipt_hash text NOT NULL,
  action_type text NOT NULL,
  target_entity_id text NOT NULL,
  finding_id text,
  approval_id text,
  outcome_status text NOT NULL,
  original_request_json jsonb NOT NULL,
  supporting_evidence_json jsonb NOT NULL,
  proposed_action_json jsonb NOT NULL,
  applicable_rules_json jsonb NOT NULL,
  authorization_identity_json jsonb NOT NULL,
  exact_execution_params_json jsonb NOT NULL,
  before_state_json jsonb,
  after_state_json jsonb,
  observed_outcome_json jsonb NOT NULL,
  recovery_options_json jsonb NOT NULL,
  executed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, sequence_no)
);
CREATE INDEX IF NOT EXISTS morf_os_receipts_finding_idx ON morf_os_receipts (organization_id, finding_id);

CREATE TABLE IF NOT EXISTS morf_os_roi_attributions (
  id text NOT NULL,
  organization_id text NOT NULL,
  finding_id text NOT NULL,
  receipt_id text NOT NULL,
  authoritative_entity_id text NOT NULL,
  authoritative_source text NOT NULL,
  authoritative_reference text NOT NULL,
  attribution_kind text NOT NULL,
  settled_at timestamptz NOT NULL,
  settled_amount_cents bigint NOT NULL,
  attributed_cents bigint NOT NULL,
  estimated_time_saved_minutes integer NOT NULL DEFAULT 0,
  reconciled_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  notes text NOT NULL DEFAULT '',
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, authoritative_entity_id, attribution_kind),
  UNIQUE (organization_id, finding_id, authoritative_entity_id)
);
CREATE INDEX IF NOT EXISTS morf_os_roi_month_idx ON morf_os_roi_attributions (organization_id, settled_at);
`;

export type OsSql = Pick<LocalStore, 'query' | 'tenantId'>;
export type OsStore = Pick<LocalStore, 'query' | 'tenantId' | 'transaction'>;

/** Canonical JSON with deterministically sorted object keys so hashes and signatures are tamper-proof. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function deterministicId(prefix: string, ...parts: readonly (string | number)[]): Promise<string> {
  const digest = await sha256Hex(canonicalJson([prefix, ...parts]));
  return `${prefix}_${digest.slice(0, 24)}`;
}

export async function hmacSign(secret: string, message: string): Promise<string> {
  if (!secret || secret.length < 16) throw new Error('Signing secret must be at least 16 characters.');
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function hmacVerify(secret: string, message: string, signatureHex: string): Promise<boolean> {
  if (!/^[a-f0-9]{64}$/.test(signatureHex)) return false;
  const expected = await hmacSign(secret, message);
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ signatureHex.charCodeAt(i);
  }
  return diff === 0;
}

/** Strict integer-cent validation: refuses floats, NaN, Infinity, or unsafe integers. */
export function assertSafeCents(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new Error(`${label} must be a safe integer in cents.`);
  }
  return value;
}

export async function ensureOsSchema(store: Pick<LocalStore, 'query'>): Promise<void> {
  for (const statement of OS_SCHEMA_SQL.split(';').map((s) => s.trim()).filter(Boolean)) {
    await store.query(`${statement};`);
  }
}

export async function inOsTx<T>(store: OsStore, fn: (tx: OsSql) => Promise<T>): Promise<T> {
  if (typeof store.transaction === 'function') return store.transaction(fn);
  return fn(store);
}
