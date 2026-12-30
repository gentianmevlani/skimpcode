/**
 * Saving the day, on the same contract every answer reads (clients, products, materials, sales_orders, order_lines), once
 * the owner presses Save:
 *
 * - what sold is one paid sale for the day, a line per item at its price ("DAY-2026-11-12");
 * - each tab is an open sale for that customer, which the answers read as owed ("TAB-2026-11-12");
 * - what ran out has its stock count set to 0, when it is a stock row.
 *
 * Every id comes from the day and the record (import/values.ts `idFor`), so the same report saved twice adds nothing
 * twice: saving the day again puts its sales and tabs in place of the first ones. A report with no sales leaves the day's
 * sales alone ("Jim owes me 80" at noon does not wipe the morning). New customers and new items are added under the same
 * ids an import would give them. The owner's own total ("made about 600") has no column to go in: it is said back, not
 * kept.
 *
 * Products and stock are separate records with no link between them (the samples: a truck's tacos and its brisket and
 * tortillas, a studio's candles and its wax and wicks, a garage's services and its parts; only the corner shop keeps the
 * same things under both, by the same name and SKU). So a sale never changes a stock count: how much brisket 40 tacos
 * take is not known. Only "ran out" does, and only on the stock row the owner confirmed.
 *
 * Each confirmed save also appends its changes to the record book (data/record-log.ts) as typed by the owner.
 */
import type { LocalStore } from '../data/local-store';
import { trackWrites } from '../data/record-log';
import { idFor } from '../import/values';
import { clientOf, itemisedTotal, lineAmount, materialOf, NEW, productOf, unfinished, unitPrice, type Catalog, type Draft } from './match';

type Store = Pick<LocalStore, 'query' | 'tenantId'>;

const lower = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
const cents = (n: number) => Math.round(n * 100) / 100;
/** "carnitas" → "Carnitas": a new item or customer, named as said. */
export const asName = (s: string) => s.trim().replace(/^[a-z]/, (c) => c.toUpperCase());

export interface ClosedDay { readonly total: number; readonly items: number }

/** The records a report is matched against, and what today already has saved. */
export async function readCatalog(store: Store, today: string): Promise<{ catalog: Catalog; closed: ClosedDay | null }> {
  const org = store.tenantId;
  const [products, materials, clients, closed] = await Promise.all([
    store.query<{ id: string; name: string; price: number | null }>(`SELECT id::text, name, unit_price::float8 AS price FROM products WHERE organization_id = $1 ORDER BY name`, [org]),
    store.query<{ id: string; name: string; on_hand: number | null }>(`SELECT id::text, name, quantity_on_hand::float8 AS on_hand FROM materials WHERE organization_id = $1 ORDER BY name`, [org]),
    // What each already owes, leaving out today's own tabs (saving again replaces those).
    store.query<{ id: string; name: string; owed: number }>(
      `SELECT c.id::text, c.name, coalesce(sum(o.total_amount) FILTER (WHERE o.status = 'open' AND o.order_number <> $2), 0)::float8 AS owed
       FROM clients c LEFT JOIN sales_orders o ON o.client_id = c.id AND o.organization_id = c.organization_id
       WHERE c.organization_id = $1 GROUP BY c.id, c.name ORDER BY c.name`, [org, `TAB-${today}`]),
    store.query<{ total: number; items: number }>(
      `SELECT o.total_amount::float8 AS total, (SELECT count(*) FROM order_lines l WHERE l.order_id = o.id)::int AS items FROM sales_orders o WHERE o.id = $1::uuid`, [dayId(org, today)]),
  ]);
  return {
    catalog: {
      products: products.map((p) => ({ id: p.id, name: p.name, price: p.price === null ? null : Number(p.price) })),
      materials: materials.map((m) => ({ id: m.id, name: m.name, onHand: m.on_hand === null ? null : Number(m.on_hand) })),
      clients: clients.map((c) => ({ id: c.id, name: c.name, owed: Number(c.owed) })),
    },
    closed: closed[0] ? { total: Number(closed[0].total), items: Number(closed[0].items) } : null,
  };
}

const dayId = (org: string, today: string) => idFor(org, 'closing', today);

// ---------------------------------------------------------------------------------------------------------------------

export interface ClosingSale { readonly productId: string | null; readonly name: string; readonly quantity: number; readonly unitPrice: number; readonly amount: number; readonly approx: boolean }
export interface ClosingOut { readonly materialId: string | null; readonly item: string }
export interface ClosingTab { readonly clientId: string | null; readonly name: string; readonly amount: number; readonly approx: boolean }

/** The day as confirmed: only finished lines, the same item or customer said twice made one. */
export interface Closing {
  readonly sales: readonly ClosingSale[];
  readonly total: number;
  readonly out: readonly ClosingOut[];
  readonly tabs: readonly ClosingTab[];
  readonly took: Draft['took'];
}

/** The day to save, or null while any line still needs something. */
export function closingOf(draft: Draft): Closing | null {
  if (unfinished(draft)) return null;
  const sales = new Map<string, ClosingSale>();
  for (const line of draft.sold) {
    const product = productOf(line);
    const price = unitPrice(line)!;
    // "2 cases of coke" is its own line at the case price.
    const name = line.pick === NEW ? asName(line.item) : `${product!.name}${line.unit && line.price !== null ? ` (${line.unit})` : ''}`;
    const key = `${product?.id ?? ''}|${lower(name)}|${price}`;
    const had = sales.get(key);
    const quantity = (had?.quantity ?? 0) + line.quantity!;
    sales.set(key, { productId: product?.id ?? null, name, quantity, unitPrice: price, amount: cents(quantity * price), approx: Boolean(had?.approx) || line.approx });
  }
  const out = new Map<string, ClosingOut>();
  for (const line of draft.out) {
    const material = materialOf(line);
    out.set(material ? material.id : `said:${lower(line.item)}`, { materialId: material?.id ?? null, item: line.item });
  }
  const tabs = new Map<string, ClosingTab>();
  for (const line of draft.owes) {
    const client = clientOf(line);
    const name = client ? client.name : asName(line.name);
    const key = client ? client.id : `new:${lower(name)}`;
    const had = tabs.get(key);
    tabs.set(key, { clientId: client?.id ?? null, name, amount: cents((had?.amount ?? 0) + line.amount!), approx: Boolean(had?.approx) || line.approx });
  }
  const list = [...sales.values()];
  return { sales: list, total: itemisedTotal(draft), out: [...out.values()], tabs: [...tabs.values()], took: draft.took };
}

/** What saving changed, for the panel and for tests. */
export interface Saved { readonly orderId: string | null; readonly tabIds: readonly string[]; readonly newClients: number; readonly newProducts: number; readonly zeroed: number }

export async function writeClosing(store: Store, closing: Closing, today: string): Promise<Saved> {
  const org = store.tenantId;

  // Every id this save can touch, worked out first: the record book reads those rows before and after the write, so what it logs is what really changed.
  const newClientIds = closing.tabs.filter((t) => !t.clientId).map((t) => idFor(org, 'client', lower(t.name)));
  const newProductIds = closing.sales.filter((s) => !s.productId).map((s) => idFor(org, 'products', lower(s.name)));
  const dayOrder = closing.sales.length ? dayId(org, today) : null;
  const tabOrders = closing.tabs.map((t) => idFor(org, 'tab', today, t.clientId ?? idFor(org, 'client', lower(t.name))));
  const orderIds = [...(dayOrder ? [dayOrder] : []), ...tabOrders];
  const zero = closing.out.map((o) => o.materialId).filter((id): id is string => id !== null);

  const { result } = await trackWrites(store, [
    { table: 'clients', ids: newClientIds },
    { table: 'products', ids: newProductIds },
    { table: 'sales_orders', ids: orderIds },
    { table: 'order_lines', column: 'order_id', ids: orderIds },
    { table: 'materials', ids: zero },
  ], { origin: () => ({ source: 'typed', ref: {} }), scope: crypto.randomUUID() }, async (store): Promise<Saved> => {
    // New customers and items first, under the ids an import would give them.
    const clientIds = new Map<string, string>();
    let newClients = 0;
    for (const tab of closing.tabs) {
      if (tab.clientId) continue;
      const id = idFor(org, 'client', lower(tab.name));
      const added = await store.query(`INSERT INTO "public"."clients" (id, name, organization_id) VALUES ($1::uuid, $2, $3::uuid) ON CONFLICT (id) DO NOTHING RETURNING id`, [id, tab.name, org]);
      newClients += added.length;
      clientIds.set(tab.name, id);
    }
    const productIds = new Map<string, string>();
    let newProducts = 0;
    for (const sale of closing.sales) {
      if (sale.productId) continue;
      const id = idFor(org, 'products', lower(sale.name));
      const added = await store.query(`INSERT INTO "public"."products" (id, name, unit_price, organization_id) VALUES ($1::uuid, $2, $3::numeric, $4::uuid) ON CONFLICT (id) DO NOTHING RETURNING id`, [id, sale.name, sale.unitPrice, org]);
      newProducts += added.length;
      productIds.set(sale.name, id);
    }

    // The day's sales: one paid sale, its lines exactly these.
    let orderId: string | null = null;
    if (closing.sales.length) {
      orderId = dayId(org, today);
      await store.query(
        `INSERT INTO "public"."sales_orders" (id, order_number, order_date, channel, total_amount, fulfillment, status, organization_id)
         VALUES ($1::uuid, $2, $3::date, 'end of day', $4::numeric, 'picked_up', 'paid', $5::uuid)
         ON CONFLICT (id) DO UPDATE SET total_amount = EXCLUDED.total_amount, status = 'paid'`,
        [orderId, `DAY-${today}`, today, closing.total, org]);
      const lines = closing.sales.map((s) => {
        const productId = s.productId ?? productIds.get(s.name) ?? null;
        return [idFor(orderId!, 'line', productId ?? '', lower(s.name)), s.name, s.quantity, s.unitPrice, s.amount, orderId, productId, org];
      });
      await store.query(`DELETE FROM "public"."order_lines" WHERE order_id = $1::uuid AND NOT (id = ANY($2::uuid[]))`, [orderId, lines.map((l) => l[0])]);
      for (const line of lines) {
        await store.query(
          `INSERT INTO "public"."order_lines" (id, description, quantity, unit_price, line_amount, order_id, product_id, organization_id)
           VALUES ($1::uuid, $2, $3::numeric, $4::numeric, $5::numeric, $6::uuid, $7::uuid, $8::uuid)
           ON CONFLICT (id) DO UPDATE SET description = EXCLUDED.description, quantity = EXCLUDED.quantity, unit_price = EXCLUDED.unit_price, line_amount = EXCLUDED.line_amount, product_id = EXCLUDED.product_id`,
          line);
      }
    }

    // Tabs: an open sale per customer for the day; saving again sets the amount, never adds it twice.
    const tabIds: string[] = [];
    for (const tab of closing.tabs) {
      const clientId = tab.clientId ?? clientIds.get(tab.name)!;
      const id = idFor(org, 'tab', today, clientId);
      tabIds.push(id);
      await store.query(
        `INSERT INTO "public"."sales_orders" (id, order_number, order_date, total_amount, client_id, fulfillment, status, organization_id)
         VALUES ($1::uuid, $2, $3::date, $4::numeric, $5::uuid, 'picked_up', 'open', $6::uuid)
         ON CONFLICT (id) DO UPDATE SET total_amount = EXCLUDED.total_amount, status = 'open'`,
        [id, `TAB-${today}`, today, tab.amount, clientId, org]);
    }

    // What ran out: its stock count to 0.
    if (zero.length) await store.query(`UPDATE "public"."materials" SET quantity_on_hand = 0 WHERE organization_id = $1::uuid AND id = ANY($2::uuid[])`, [org, zero]);

    return { orderId, tabIds, newClients, newProducts, zeroed: zero.length };
  });
  return result;
}
