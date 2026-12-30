/**
 * Where Morf keeps what it expects to happen after an action the owner approved (src/outcomes/ledger.ts reads and writes it): one row per
 * expectation ("invoice P-2402-12 is marked paid within 30 days"), and whether it came true. Kept here, beside the record log, so the store
 * opens without importing the outcomes code. Run on every open (db.exec), like BILLING_ACTIONS_SQL: a store already on an owner's disk gains
 * the empty table in place. No CHECK constraints, so a new state or action kind needs no migration; a later column is added with
 * ALTER TABLE morf_outcomes ADD COLUMN IF NOT EXISTS. Local only: it is not in the plan, so it never reaches the iPhone copy.
 *
 * The unique index on verified_event_id is the "no double counting" rule in the database itself: one event in the record log can verify
 * at most one outcome, whatever the code above it does.
 */
export const OUTCOMES_TABLE = 'morf_outcomes';

export const OUTCOMES_SQL = `
CREATE TABLE IF NOT EXISTS morf_outcomes (id uuid PRIMARY KEY, organization_id uuid NOT NULL, action_kind text NOT NULL, action_id text NOT NULL, label text NOT NULL, expect jsonb NOT NULL, amount_cents bigint NOT NULL DEFAULT 0, registered_at timestamptz NOT NULL, registered_cursor bigint NOT NULL, due_by timestamptz NOT NULL, state text NOT NULL, verified_event_id bigint, verified_at timestamptz, verified_by text, verified_app text, failed_at timestamptz, settled_at timestamptz);
CREATE UNIQUE INDEX IF NOT EXISTS morf_outcomes_one_event ON morf_outcomes (verified_event_id) WHERE verified_event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS morf_outcomes_by_state ON morf_outcomes (state, due_by);
`;
