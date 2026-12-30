/**
 * Writes what a Square pull brought back (shared/square.ts) into the owner's own store, on the same contract every
 * answer reads: products, clients, materials, sales_orders and order_lines. Nothing here needs Node.
 *
 * Every row's id comes from Square's id, so a write is an upsert and the same batch twice changes nothing. A refund is
 * kept as its own row (morf_square_returns), and each sale's total and lines are worked out again from what Square sold
 * (morf_square_gross) less every refund kept for it: a refund that arrives in a later sync still comes off its sale,
 * and none is taken off twice. The cursor is written last, so a sync that stops halfway is simply read again.
 *
 * Like the business facts, these bookkeeping tables are not contract entities and live outside the ISL plan on purpose.
 */
import type { LocalStore } from '../data/local-store';
import { trackWrites } from '../data/record-log';
import type { ConnectedExpenseRow } from '../../shared/connected-apps';
import type { SquareBatch } from '../../shared/square';

type Store = Pick<LocalStore, 'query' | 'tenantId'>;

/** One statement each: the store's `query` runs one at a time. */
export const SQUARE_SQL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS morf_square_gross (
    id uuid PRIMARY KEY,
    kind text NOT NULL CHECK (kind IN ('order', 'line')),
    amount numeric NOT NULL,
    quantity numeric NOT NULL DEFAULT 0,
    status text
  )`,
  `CREATE TABLE IF NOT EXISTS morf_square_returns (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL,
    line_id uuid,
    amount numeric NOT NULL,
    quantity numeric NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS morf_connected_sync (
    source text PRIMARY KEY,
    cursor text NOT NULL,
    merchant text,
    synced_at timestamptz NOT NULL DEFAULT now(),
    counts jsonb NOT NULL DEFAULT '{}'::jsonb
  )`,
];

const ready = new WeakSet<object>();
async function ensure(store: Pick<LocalStore, 'query'>): Promise<void> {
  if (ready.has(store)) return;
  for (const sql of SQUARE_SQL) await store.query(sql);
  ready.add(store);
}

export interface SquareSyncState {
  /** When the last pull started: the next one reads what changed from here. */
  readonly cursor: string;
  /** The Square seller this store holds. */
  readonly merchant: string | null;
  readonly syncedAt: string;
  readonly counts: SquareCounts;
}
export interface SquareCounts { readonly orders: number; readonly customers: number; readonly items: number; readonly stock: number; readonly refunds: number }

export async function readSquareSync(store: Pick<LocalStore, 'query'>): Promise<SquareSyncState | null> {
  return readConnectedSync(store, 'square');
}

/**
 * The same bookkeeping for every app Morf reads sales from (src/connected: QuickBooks, Shopify, Stripe): one
 * morf_connected_sync row per source, keyed by its name. Their rows share the gross and refund tables: every id is
 * made from the source's own name, so two apps never write the same row.
 */
export async function readConnectedSync(store: Pick<LocalStore, 'query'>, source: string): Promise<SquareSyncState | null> {
  // A store that never synced Square is left exactly as it is: the tables come with the first sync.
  const [has] = await store.query<{ ok: boolean }>(`SELECT to_regclass('public.morf_connected_sync') IS NOT NULL AS ok`);
  if (!has?.ok) return null;
  const [r] = await store.query<{ cursor: string; merchant: string | null; synced_at: string | Date; counts: SquareCounts }>(`SELECT cursor, merchant, synced_at, counts FROM morf_connected_sync WHERE source = $1`, [source]);
  if (!r) return null;
  const syncedAt = r.synced_at instanceof Date ? r.synced_at.toISOString() : new Date(r.synced_at).toISOString();
  return { cursor: r.cursor, merchant: r.merchant, syncedAt, counts: r.counts };
}

interface Col { readonly name: string; readonly expr?: (param: string) => string }

/**
 * Rows into a table in chunks, each with `tail` (its ON CONFLICT clause). A column may wrap its parameter. Table and
 * column names are this file's own constants; every value goes in as a parameter.
 */
async function insert(store: Pick<LocalStore, 'query'>, table: string, cols: readonly Col[], rows: readonly (readonly unknown[])[], tail: string, chunk = 200): Promise<void> {
  for (let i = 0; i < rows.length; i += chunk) {
    const params: unknown[] = [];
    const values = rows.slice(i, i + chunk).map((row) => `(${cols.map((c, k) => { params.push(row[k] ?? null); const p = `$${params.length}`; return c.expr ? c.expr(p) : p; }).join(', ')})`);
    await store.query(`INSERT INTO ${table} (${cols.map((c) => `"${c.name}"`).join(', ')}) VALUES ${values.join(', ')} ${tail}`, params);
  }
}

const set = (cols: readonly string[]) => cols.map((c) => `"${c}" = EXCLUDED."${c}"`).join(', ');
/** A reference kept only when the row it points at is there (a customer Square no longer lists, an item deleted). */
const ifThere = (table: string) => (p: string) => `(SELECT id FROM "public"."${table}" WHERE id = ${p}::uuid)`;

/** Applies one batch. Returns what it holds now, for the freshness line. */
export async function applySquareBatch(store: Store, batch: SquareBatch): Promise<SquareSyncState> {
  return applyConnectedBatch(store, 'square', batch);
}

/** A batch from any connected app, in Square's row shapes (shared/connected-apps.ts ConnectedBatch), plus its bills and expenses. */
export type ConnectedRows = Omit<SquareBatch, 'locations'> & { readonly expenses?: readonly ConnectedExpenseRow[] };

/** Applies one batch from `source`. Returns what it holds now, for the freshness line. */
export async function applyConnectedBatch(store: Store, source: string, batch: ConnectedRows): Promise<SquareSyncState> {
  await ensure(store);
  const org = store.tenantId;

  // Where each record came from in the app's own words, so its history can say which Square, Shopify, QuickBooks or Stripe record it is.
  const ext = new Map<string, string>();
  const expenses = batch.expenses ?? [];
  for (const r of [...batch.clients, ...batch.products, ...batch.orders, ...expenses]) if (r.external_id) ext.set(r.id, r.external_id);
  const orderIds = batch.orders.map((o) => o.id);
  // Each sale this batch touched, worked out again below: its own and the ones a refund names.
  const touched = [...new Set([...orderIds, ...batch.returns.map((r) => r.order_id)])];

  // The whole apply is one transaction: the records and their history land together, and a sync that stops halfway
  // leaves neither (the cursor is written last, so it is simply read again). The bookkeeping tables are not records and are not tracked.
  const { result } = await trackWrites(store,
    [
      { table: 'clients', ids: batch.clients.map((c) => c.id) },
      { table: 'products', ids: batch.products.map((p) => p.id) },
      { table: 'materials', ids: batch.stock.map((s) => s.id) },
      { table: 'sales_orders', ids: touched },
      { table: 'order_lines', column: 'order_id', ids: touched },
      { table: 'expenses', ids: expenses.map((e) => e.id) },
    ],
    { origin: (entity, id) => ({ source: 'app', ref: { app: source, ...(ext.get(id) ? { externalId: ext.get(id) } : {}) } }), scope: `${source}:${batch.syncedAt}` },
    async (tx) => {

    await insert(tx, '"public"."clients"', [{ name: 'id' }, { name: 'name' }, { name: 'contact_name' }, { name: 'email_address' }, { name: 'phone_number' }, { name: 'organization_id' }],
      batch.clients.map((c) => [c.id, c.name, c.contact_name, c.email_address, c.phone_number, org]),
      `ON CONFLICT (id) DO UPDATE SET ${set(['name', 'contact_name', 'email_address', 'phone_number'])}`);

    // An item this sync did not see by name keeps the name it has (or is named for now until it is seen).
    // A cost only the app knows (QuickBooks' purchase cost) is kept; an app that sends none leaves the one Morf has.
    await insert(tx, '"public"."products"', [{ name: 'id' }, { name: 'name', expr: (p) => `coalesce(${p}::text, 'Square item')` }, { name: 'sku' }, { name: 'category' }, { name: 'unit_price' }, { name: 'unit_cost' }, { name: 'currency' }, { name: 'organization_id' }],
      batch.products.map((p) => [p.id, p.name, p.sku, p.category, p.unit_price, p.unit_cost ?? null, p.currency, org]),
      `ON CONFLICT (id) DO UPDATE SET "name" = CASE WHEN EXCLUDED."name" = 'Square item' THEN "products"."name" ELSE EXCLUDED."name" END, ${set(['sku', 'category', 'unit_price', 'currency'])}, "unit_cost" = coalesce(EXCLUDED."unit_cost", "products"."unit_cost")`);

    // Stock that was counted: its count, and its name and reorder point when this sync knows them.
    for (const s of batch.stock.filter((x) => x.quantity !== null)) {
      const knowsReorder = s.reorder_point !== undefined;
      await tx.query(
        `INSERT INTO "public"."materials" (id, name, sku, unit, quantity_on_hand, unit_cost, reorder_point, currency, organization_id)
         SELECT $1::uuid, coalesce($2::text, p.name, 'Square item'), coalesce($3::text, p.sku), NULL, $4::numeric, NULL, $5::numeric, $6, $7::uuid
         FROM (SELECT 1) one LEFT JOIN "public"."products" p ON p.id = $8::uuid
         ON CONFLICT (id) DO UPDATE SET quantity_on_hand = EXCLUDED.quantity_on_hand,
           name = coalesce($2::text, "materials".name), sku = coalesce($3::text, "materials".sku),
           reorder_point = CASE WHEN $9::boolean THEN EXCLUDED.reorder_point ELSE "materials".reorder_point END`,
        [s.id, s.name, s.sku, s.quantity, knowsReorder ? s.reorder_point ?? null : null, s.currency, org, s.product_id, knowsReorder],
      );
    }
    // Stock whose settings changed but not its count: only what is already kept is updated.
    const settings = batch.stock.filter((x) => x.quantity === null);
    for (let i = 0; i < settings.length; i += 200) {
      const part = settings.slice(i, i + 200);
      const params: unknown[] = [];
      const values = part.map((s) => { params.push(s.id, s.name, s.reorder_point ?? null); const n = params.length; return `($${n - 2}::uuid, $${n - 1}::text, $${n}::numeric)`; });
      await tx.query(`UPDATE "public"."materials" m SET name = coalesce(v.name, m.name), reorder_point = v.reorder FROM (VALUES ${values.join(', ')}) AS v(id, name, reorder) WHERE m.id = v.id`, params);
    }

    // Sales: what Square sold, kept beside the row so refunds can always be taken off again from the start.
    await insert(tx, '"public"."sales_orders"', [
      { name: 'id' }, { name: 'order_number' }, { name: 'order_date' }, { name: 'channel' }, { name: 'ship_by_date' }, { name: 'total_amount' },
      { name: 'client_id', expr: ifThere('clients') }, { name: 'fulfillment' }, { name: 'status' }, { name: 'currency' }, { name: 'organization_id' },
    ], batch.orders.map((o) => [o.id, o.order_number, o.order_date, o.channel, o.ship_by_date, o.gross, o.client_id, o.fulfillment, o.status, o.currency, org]),
    `ON CONFLICT (id) DO UPDATE SET ${set(['order_number', 'order_date', 'channel', 'ship_by_date', 'total_amount', 'client_id', 'fulfillment', 'status', 'currency'])}`);
    await insert(tx, 'morf_square_gross', [{ name: 'id' }, { name: 'kind' }, { name: 'amount' }, { name: 'quantity' }, { name: 'status' }],
      batch.orders.map((o) => [o.id, 'order', o.gross, 0, o.status]), `ON CONFLICT (id) DO UPDATE SET ${set(['amount', 'status'])}`);

    // A sale Square changed may have lost a line: what it no longer has goes.
    if (orderIds.length) {
      await tx.query(`DELETE FROM "public"."order_lines" WHERE order_id = ANY($1::uuid[]) AND NOT (id = ANY($2::uuid[]))`, [orderIds, batch.lines.map((l) => l.id)]);
    }
    await insert(tx, '"public"."order_lines"', [
      { name: 'id' }, { name: 'description' }, { name: 'quantity' }, { name: 'unit_price' }, { name: 'line_amount' }, { name: 'order_id' },
      { name: 'product_id', expr: ifThere('products') }, { name: 'currency' }, { name: 'organization_id' },
    ], batch.lines.map((l) => [l.id, l.description, l.quantity, l.unit_price, l.gross, l.order_id, l.product_id, l.currency, org]),
    `ON CONFLICT (id) DO UPDATE SET ${set(['description', 'quantity', 'unit_price', 'line_amount', 'order_id', 'product_id', 'currency'])}`);
    await insert(tx, 'morf_square_gross', [{ name: 'id' }, { name: 'kind' }, { name: 'amount' }, { name: 'quantity' }, { name: 'status' }],
      batch.lines.map((l) => [l.id, 'line', l.gross, l.quantity, null]), `ON CONFLICT (id) DO UPDATE SET ${set(['amount', 'quantity'])}`);

    await insert(tx, 'morf_square_returns', [{ name: 'id' }, { name: 'order_id' }, { name: 'line_id' }, { name: 'amount' }, { name: 'quantity' }],
      batch.returns.map((r) => [r.id, r.order_id, r.line_id, r.amount, r.quantity]), `ON CONFLICT (id) DO UPDATE SET ${set(['order_id', 'line_id', 'amount', 'quantity'])}`);

    // Each sale this batch touched, worked out again: what Square sold less every refund kept for it. A sale refunded in
    // full is `refunded`, which no answer counts as a sale.
    if (touched.length) {
      await tx.query(
        `UPDATE "public"."sales_orders" o SET
           total_amount = greatest(0, g.amount - coalesce(r.amount, 0)),
           status = CASE WHEN g.status IN ('paid', 'open') AND coalesce(r.amount, 0) > 0 AND g.amount - coalesce(r.amount, 0) <= 0.005 THEN 'refunded' ELSE g.status END
         FROM morf_square_gross g LEFT JOIN (SELECT order_id, sum(amount) AS amount FROM morf_square_returns GROUP BY order_id) r ON r.order_id = g.id
         WHERE o.id = g.id AND g.kind = 'order' AND g.id = ANY($1::uuid[])`, [touched]);
      await tx.query(
        `UPDATE "public"."order_lines" l SET
           line_amount = greatest(0, g.amount - coalesce(r.amount, 0)),
           quantity = greatest(0, g.quantity - coalesce(r.quantity, 0))
         FROM morf_square_gross g LEFT JOIN (SELECT line_id, sum(amount) AS amount, sum(quantity) AS quantity FROM morf_square_returns WHERE line_id IS NOT NULL GROUP BY line_id) r ON r.line_id = g.id
         WHERE l.id = g.id AND g.kind = 'line' AND l.order_id = ANY($1::uuid[])`, [touched]);
    }

    // Bills and expenses (QuickBooks): Morf's receipts, read by Time Warp as money out.
    await insert(tx, '"public"."expenses"', [{ name: 'id' }, { name: 'vendor_name' }, { name: 'amount' }, { name: 'spent_date' }, { name: 'description' }, { name: 'currency' }, { name: 'organization_id' }],
      expenses.map((e) => [e.id, e.vendor_name, e.amount, e.spent_date, e.description, e.currency, org]),
      `ON CONFLICT (id) DO UPDATE SET ${set(['vendor_name', 'amount', 'spent_date', 'description', 'currency'])}`);

    // Thousands of rows may have arrived at once: the planner is told what is there.
    if (batch.full) await tx.query(`ANALYZE "public"."sales_orders", "public"."order_lines", "public"."products", "public"."clients", "public"."materials"`);

    const [c] = await tx.query<{ orders: number; customers: number; items: number; stock: number; refunds: number }>(
      `SELECT (SELECT count(*) FROM "public"."sales_orders" o JOIN morf_square_gross g ON g.id = o.id WHERE o.status IN ('paid', 'open'))::int AS orders,
              (SELECT count(*) FROM "public"."clients" WHERE organization_id = $1)::int AS customers,
              (SELECT count(*) FROM "public"."products" WHERE organization_id = $1)::int AS items,
              (SELECT count(*) FROM "public"."materials" WHERE organization_id = $1)::int AS stock,
              (SELECT count(*) FROM morf_square_returns)::int AS refunds`, [org]);
    const counts: SquareCounts = { orders: Number(c?.orders ?? 0), customers: Number(c?.customers ?? 0), items: Number(c?.items ?? 0), stock: Number(c?.stock ?? 0), refunds: Number(c?.refunds ?? 0) };
    await tx.query(
      `INSERT INTO morf_connected_sync (source, cursor, merchant, synced_at, counts) VALUES ($4, $1, $2, now(), $3::jsonb)
       ON CONFLICT (source) DO UPDATE SET cursor = EXCLUDED.cursor, merchant = coalesce(EXCLUDED.merchant, morf_connected_sync.merchant), synced_at = now(), counts = EXCLUDED.counts`,
      [batch.syncedAt, batch.merchant, JSON.stringify(counts), source]);
    return (await readConnectedSync(tx, source))!;
    });
  return result;
}
