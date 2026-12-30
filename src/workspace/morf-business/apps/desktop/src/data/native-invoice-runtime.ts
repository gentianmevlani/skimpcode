import type { LocalStore } from './store-plan';
import type { WriteAuthorizer } from './local-writer';
import type { Sql } from './native-invoice-contract';
import { createNativeInvoices, depositPortionsInTransaction, targetsInTransaction, validateNativeInvoices } from './native-invoices';
import { createInvoiceSettlements, validateInvoiceSettlementsInTransaction } from './invoice-settlements';

const invoiceSources = { targetsInTransaction, depositPortionsInTransaction };

/** One real document/cash pair; callers cannot replace financial checks with an empty adapter. */
export function createNativeInvoiceRuntime(store: LocalStore, authorize: WriteAuthorizer, options: { now?: () => Date } = {}) {
  const settlements = createInvoiceSettlements(store, authorize, invoiceSources, options);
  const invoices = createNativeInvoices(store, authorize, { funds: settlements.invoiceFundsPort, ...options });
  return { invoices, settlements };
}

/** Historical integrity, independent of whether current work needs another owner decision. */
export async function validateNativeInvoiceRecordsInTransaction(store: LocalStore, tx: Sql): Promise<void> {
  await validateNativeInvoices(tx, store.tenantId);
  await validateInvoiceSettlementsInTransaction(store, tx, invoiceSources);
}
