import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { applyConnectedBatch } from '../src/workspace/morf-business/apps/desktop/src/square/apply';
import { loadBundledPlan, openStoreFromPlan } from '../src/workspace/morf-business/apps/desktop/src/data/store-plan';
import { MadeDocuments, pageIn } from '../src/workspace/morf-business/documents';
import { readDashboard } from '../src/workspace/morf-business/figures';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const NOW = new Date(2026, 11, 21, 12);

it('the dashboard reads what a QuickBooks sync brought in, and a figure without records stays empty', async () => {
  const store = await openStoreFromPlan(await loadBundledPlan());
  const none = await readDashboard(store, null, NOW);
  expect(none).toMatchObject({ empty: true, inCents: null, owedCents: null, outCents: null });
  await store.query('BEGIN'); await store.query(`INSERT INTO clients (id, organization_id, name) VALUES ($1, $2, 'Rosa')`, [id(7), store.tenantId]);
  expect((await readDashboard(store, null, NOW)).empty).toBe(false);
  await store.query('ROLLBACK');
  const order = (n: number, order_date: string, status: 'paid' | 'open', gross: number) => ({
    id: id(n), order_number: `QB-${n}`, order_date, channel: 'QuickBooks', ship_by_date: null, fulfillment: 'delivered', status, gross, client_id: null, currency: 'USD', updated_at: NOW.toISOString(),
  });
  await applyConnectedBatch(store, 'quickbooks', {
    merchant: 'm', full: true, syncedAt: NOW.toISOString(), clients: [], products: [], lines: [], returns: [], stock: [],
    orders: [order(1, '2026-12-03', 'paid', 100), order(2, '2026-12-05', 'open', 40.5), order(3, '2026-11-10', 'paid', 70), order(4, '2026-11-28', 'paid', 9)],
    expenses: [{ external_id: 'e', id: id(9), vendor_name: 'Supply House', amount: 25, spent_date: '2026-12-04', description: null, currency: 'USD' }],
  });
  const d = await readDashboard(store, null, NOW);
  // Last month is compared up to the same day, so November 28 is not in it.
  expect(d).toMatchObject({ empty: false, inCents: 10_000, lastInCents: 7000, owedCents: 4050, owedCount: 1, outCents: 2500 });
  expect(d.months.at(-2)).toEqual({ month: '2026-11', inCents: 7900, outCents: 0 });
  await store.close();
}, 60_000);

it('a change that fails keeps the page it was changing', async () => {
  expect(pageIn('Here:\n<!doctype html><html><body>x</body></html>\nDone')).toBe('<!doctype html><html><body>x</body></html>');
  expect(pageIn('I cannot do that.')).toBeNull();
  let answer = '<html><title>Sign</title></html>';
  let settled = () => undefined as void;
  const dir = mkdtempSync(join(tmpdir(), 'made-'));
  const docs = new MadeDocuments({ dir, ask: async () => answer, changed: () => settled() });
  const next = () => new Promise<void>((done) => { settled = done; });
  const made = docs.draft('A sign'); await next();
  expect(docs.read(made)?.title).toBe('Sign');
  answer = 'Sorry';
  docs.draft('Bigger', made); await next();
  expect(docs.read(made)?.html).toBe('<html><title>Sign</title></html>');
  expect(new MadeDocuments({ dir, ask: async () => '', changed: () => undefined }).read(made)?.title).toBe('Sign');
});
