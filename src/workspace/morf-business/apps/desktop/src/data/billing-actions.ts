/**
 * Where the contractor billing loop keeps its place (src/billing/lifecycle.ts reads and writes it): one row per invoice the owner asked
 * Morf to prepare, with the step it has reached (drafted, approved, submitted, confirmed). Kept here, beside the record log, so the store
 * opens without importing the billing code. Run on every open (db.exec), like ANSWER_PROOFS_SQL: a store already on an owner's disk gains
 * the empty table in place. No CHECK constraints, so a new state needs no migration; a later column is added with ADD COLUMN IF NOT EXISTS.
 * Local only: it is not in the plan, so it never reaches the iPhone copy (the phone sees the pay application's status, which is what moves).
 */
export const BILLING_ACTIONS_TABLE = 'morf_billing_actions';

export const BILLING_ACTIONS_SQL = `
CREATE TABLE IF NOT EXISTS morf_billing_actions (id uuid PRIMARY KEY, organization_id uuid NOT NULL, kind text NOT NULL, project_id uuid NOT NULL, client_id uuid, pay_application_id uuid NOT NULL, state text NOT NULL, due_cents bigint NOT NULL, draft jsonb NOT NULL, drafted_at timestamptz NOT NULL, approved_at timestamptz, handed_at timestamptz, handed_count integer NOT NULL DEFAULT 0, submitted_at timestamptz, confirmed_at timestamptz);
CREATE INDEX IF NOT EXISTS morf_billing_actions_by_state ON morf_billing_actions (state, drafted_at);
`;
