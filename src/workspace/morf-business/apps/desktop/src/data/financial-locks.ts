import type { LocalStore } from './store-plan';

/**
 * Every admitted invoice or funds claim belongs to an existing customer. Lock
 * the mutable customer rows before reading financial state so independent
 * connections serialize without requesting UPDATE rights on immutable facts.
 * The tenant predicate and the table's real RLS policy both remain in force.
 */
export async function lockFinancialBusinessContextInTransaction(tx: Pick<LocalStore, 'query'>, tenant: string): Promise<void> {
  await tx.query('SELECT id FROM clients WHERE organization_id=$1 ORDER BY id FOR UPDATE', [tenant]);
}
