/**
 * Where each answer's proof of its number is kept (src/answers/proof.ts reads and writes it). Kept here, beside the record log, so the
 * store opens without importing the answers code. Run on every open (db.exec), like RECORD_LOG_SQL: a store already on an owner's disk
 * gains the empty table in place. No CHECK constraints, so a new status or kind needs no migration; a later column is added with
 * ADD COLUMN IF NOT EXISTS. records_hash lets a kept card that is worked out again over the same records keep its stored rows instead of
 * writing a second copy of them (a big card's rows are hundreds of kilobytes, and PGlite never vacuums on its own).
 */
export const ANSWER_PROOFS_SQL = `
CREATE TABLE IF NOT EXISTS morf_answer_proofs (key text PRIMARY KEY, question text NOT NULL DEFAULT '', kind text NOT NULL, plan jsonb NOT NULL, query_id text NOT NULL, sql_hash text, view_hash text, contract_hash text NOT NULL DEFAULT '', entities jsonb NOT NULL, figure jsonb NOT NULL, record_ids jsonb NOT NULL, record_count int NOT NULL, records jsonb NOT NULL, records_hash text NOT NULL DEFAULT '', readded double precision NOT NULL DEFAULT 0, status text NOT NULL, status_reasons jsonb NOT NULL DEFAULT '[]'::jsonb, event_cursor bigint NOT NULL DEFAULT 0, computed_at timestamptz NOT NULL);
CREATE INDEX IF NOT EXISTS morf_answer_proofs_at ON morf_answer_proofs (computed_at);
`;
