/**
 * The records behind the answers of a business that sells things (a food truck, a candle studio, a garage, a shop on the
 * corner). One basis per answer kind: it runs its OWN records query, apart from the reader in shop-data.ts and
 * price-memory.ts, and lists the rows its headline figure is made of. The figure value itself is taken from the answer's
 * data, never from these rows, so the proof (proof.ts) can add the rows up again and set the two routes side by side. If
 * they disagree the status says so; nothing here ever changes a number.
 *
 * Every records query takes the tenant as $1 and returns id::text, label, date::text (or null) and amount::float8 (or
 * null). The SQL text is the exact text that runs, so the proof can hash it. A gap is a separate count(*) over records in
 * scope that the figure leaves out because a field is blank, said in plain words and only when there are some.
 */
import type { BasisContext, ProofBasis, ProofGap, ProofRow } from './proof';

type Store = BasisContext['store'];

/** A sale counts unless it was refunded or voided; an open sale (a wholesale invoice on terms) is still a sale (shop-data COUNTS). */
const COUNTS = `o.status IN ('paid','open')`;
/** What a sold line is called, and the price it was sold at: the same two readings price-memory.ts makes, written out here on purpose. */
const ITEM = `coalesce(p.id::text, lower(l.description))`;
const UNIT = `round(coalesce(l.unit_price, l.line_amount / nullif(l.quantity, 0))::numeric, 2)`;
/** "Fig Leaf Candle ×2": a line's words, with how many only when it is more than one. */
const WITH_QTY = `CASE WHEN l.quantity > 1 THEN ' ×' || (l.quantity::float8)::text ELSE '' END`;
/** Who an order was for: the customer, else the channel it came in through, else a walk-in. */
const WHO = `coalesce(c.name, nullif(initcap(o.channel), ''), 'Walk-in')`;

interface Raw { id: string; label: string; date: string | null; amount: number | string | null }

const read = (store: Store, sql: string, params: unknown[] = []): Promise<Raw[]> => store.query<Raw>(sql, [store.tenantId, ...params]);

const asRows = (entity: string, got: readonly Raw[]): ProofRow[] =>
  got.map((r) => ({ entity, id: r.id, label: r.label, date: r.date ?? null, amount: r.amount === null || r.amount === undefined ? null : Number(r.amount) }));

/** How many records fit: a gap is added only when this is above 0. */
async function count(store: Store, sql: string, params: unknown[] = []): Promise<number> {
  const [r] = await store.query<{ n: number | string }>(sql, [store.tenantId, ...params]);
  return Number(r?.n ?? 0);
}

async function gap(store: Store, sql: string, params: unknown[], reason: (n: number) => string): Promise<ProofGap[]> {
  const n = await count(store, sql, params);
  return n > 0 ? [{ count: n, reason: reason(n) }] : [];
}

const some = (n: number, one: string, many: string) => (n === 1 ? one : many);

// ---------------------------------------------------------------------------------------------------------------------
// Sales and the overview: every counted sale in the days read.

const SALES_SQL = `SELECT o.id::text AS id, '#' || coalesce(o.order_number, '') || ' · ' || ${WHO} AS label, o.order_date::text AS date, o.total_amount::float8 AS amount
FROM sales_orders o LEFT JOIN clients c ON c.id = o.client_id
WHERE o.organization_id = $1 AND ${COUNTS} AND o.order_date BETWEEN $2 AND $3
ORDER BY o.order_date, o.order_number`;

async function salesBasis(store: Store, queryId: string, label: string, value: number, from: string, to: string): Promise<ProofBasis> {
  const rows = asRows('sales_orders', await read(store, SALES_SQL, [from, to]));
  const gaps = [
    ...(await gap(store, `SELECT count(*)::int AS n FROM sales_orders o WHERE o.organization_id = $1 AND ${COUNTS} AND o.order_date IS NULL`, [],
      (n) => `${n} ${some(n, 'sale has', 'sales have')} no date, so no period counts ${some(n, 'it', 'them')}.`)),
    ...(await gap(store, `SELECT count(*)::int AS n FROM sales_orders o WHERE o.organization_id = $1 AND ${COUNTS} AND o.order_date BETWEEN $2 AND $3 AND o.total_amount IS NULL`, [from, to],
      (n) => `${n} ${some(n, 'sale here has', 'sales here have')} no total, so ${some(n, 'it adds', 'they add')} nothing to the figure.`)),
  ];
  return { queryId, sql: SALES_SQL, entities: ['sales_orders', 'clients'], figure: { label, value, unit: 'money' }, rows, gaps };
}

// ---------------------------------------------------------------------------------------------------------------------
// The best customer: the first one on the card, over the same last year the reader looks at.

const CUSTOMER_SQL = `SELECT o.id::text AS id, '#' || coalesce(o.order_number, '') || ' · ' || coalesce(nullif(initcap(o.channel), ''), 'Sale') AS label, o.order_date::text AS date, o.total_amount::float8 AS amount
FROM sales_orders o JOIN clients c ON c.id = o.client_id
WHERE c.organization_id = $1 AND c.id::text = $2 AND ${COUNTS} AND o.order_date > $3::date - 365
ORDER BY o.order_date, o.order_number`;

async function customersBasis(ctx: BasisContext, data: Extract<BasisContext['data'], { kind: 'customers' }>): Promise<ProofBasis> {
  const best = data.clients[0];
  if (!best) return { queryId: 'proof.customers.shop', sql: null, entities: ['sales_orders', 'clients'], figure: { label: 'Best customer', value: 0, unit: 'money' }, rows: [], missing: 'No sales to a named customer in the last year.' };
  const rows = asRows('sales_orders', await read(ctx.store, CUSTOMER_SQL, [best.id, ctx.today]));
  const gaps = await gap(ctx.store,
    `SELECT count(*)::int AS n FROM sales_orders o JOIN clients c ON c.id = o.client_id WHERE c.organization_id = $1 AND c.id::text = $2 AND ${COUNTS} AND o.order_date > $3::date - 365 AND o.total_amount IS NULL`, [best.id, ctx.today],
    (n) => `${n} ${some(n, 'sale to this customer has', 'sales to this customer have')} no total, so ${some(n, 'it adds', 'they add')} nothing to the figure.`);
  return { queryId: 'proof.customers.shop', sql: CUSTOMER_SQL, entities: ['sales_orders', 'clients'], figure: { label: `${best.name}, this past year`, value: best.value, unit: 'money' }, rows, gaps };
}

// ---------------------------------------------------------------------------------------------------------------------
// Best sellers: the sold lines of the days read.

const TOP_ITEMS_SQL = `SELECT l.id::text AS id, coalesce(l.description, p.name, 'Item') || ${WITH_QTY} || ' · #' || coalesce(o.order_number, '') AS label, o.order_date::text AS date, l.line_amount::float8 AS amount
FROM order_lines l JOIN sales_orders o ON o.id = l.order_id LEFT JOIN products p ON p.id = l.product_id
WHERE l.organization_id = $1 AND ${COUNTS} AND o.order_date BETWEEN $2 AND $3
ORDER BY o.order_date, o.order_number, l.line_amount DESC`;

async function topItemsBasis(store: Store, data: Extract<BasisContext['data'], { kind: 'top_items' }>): Promise<ProofBasis> {
  const { from, to } = data.period;
  const rows = asRows('order_lines', await read(store, TOP_ITEMS_SQL, [from, to]));
  const gaps = await gap(store,
    `SELECT count(*)::int AS n FROM order_lines l JOIN sales_orders o ON o.id = l.order_id WHERE l.organization_id = $1 AND ${COUNTS} AND o.order_date BETWEEN $2 AND $3 AND l.line_amount IS NULL`, [from, to],
    (n) => `${n} ${some(n, 'line sold here has', 'lines sold here have')} no amount, so ${some(n, 'it adds', 'they add')} nothing to the figure.`);
  return { queryId: 'proof.top_items', sql: TOP_ITEMS_SQL, entities: ['order_lines', 'sales_orders', 'products'], figure: { label: `Sold ${data.period.label}`, value: data.total, unit: 'money' }, rows, gaps };
}

// ---------------------------------------------------------------------------------------------------------------------
// Orders to ship: due in the days read and not shipped yet.

const OPEN_SHIP = `o.fulfillment IN ('unfulfilled', 'packed')`;
const ORDERS_SQL = `SELECT o.id::text AS id, '#' || coalesce(o.order_number, '') || ' · ' || ${WHO} AS label, o.ship_by_date::text AS date, o.total_amount::float8 AS amount
FROM sales_orders o LEFT JOIN clients c ON c.id = o.client_id
WHERE o.organization_id = $1 AND ${COUNTS} AND ${OPEN_SHIP} AND o.ship_by_date BETWEEN $2 AND $3
ORDER BY o.ship_by_date, o.order_number`;

async function ordersBasis(store: Store, data: Extract<BasisContext['data'], { kind: 'orders' }>): Promise<ProofBasis> {
  const { from, to } = data.period;
  const rows = asRows('sales_orders', await read(store, ORDERS_SQL, [from, to]));
  const gaps = await gap(store, `SELECT count(*)::int AS n FROM sales_orders o WHERE o.organization_id = $1 AND ${COUNTS} AND ${OPEN_SHIP} AND o.ship_by_date IS NULL`, [],
    (n) => `${n} open ${some(n, 'order has', 'orders have')} no ship-by day, so SkimpCode can't say when ${some(n, 'it ships', 'they ship')}.`);
  return { queryId: 'proof.orders.due', sql: ORDERS_SQL, entities: ['sales_orders', 'clients'], figure: { label: `To ship ${data.period.label}`, value: data.due.length, unit: 'count' }, rows, gaps };
}

// ---------------------------------------------------------------------------------------------------------------------
// Money owed: open sales dated up to today, the same rule the card reads (a sale dated later is not owed yet).

const OWED_SQL = `SELECT o.id::text AS id, '#' || coalesce(o.order_number, '') || ' · ' || ${WHO} AS label, o.order_date::text AS date, o.total_amount::float8 AS amount
FROM sales_orders o LEFT JOIN clients c ON c.id = o.client_id
WHERE o.organization_id = $1 AND o.status = 'open' AND o.order_date <= $2::date
ORDER BY o.order_date, o.order_number`;
const OWED_CLIENT_SQL = `SELECT o.id::text AS id, '#' || coalesce(o.order_number, '') || ' · ' || ${WHO} AS label, o.order_date::text AS date, o.total_amount::float8 AS amount
FROM sales_orders o LEFT JOIN clients c ON c.id = o.client_id
WHERE o.organization_id = $1 AND o.status = 'open' AND o.order_date <= $2::date AND o.client_id::text = $3
ORDER BY o.order_date, o.order_number`;

async function owedBasis(ctx: BasisContext, data: Extract<BasisContext['data'], { kind: 'money_owed' }>): Promise<ProofBasis> {
  const focus = ctx.plan.focus?.type === 'client' ? ctx.plan.focus : undefined;
  const sql = focus ? OWED_CLIENT_SQL : OWED_SQL;
  const params = focus ? [ctx.today, focus.id] : [ctx.today];
  const rows = asRows('sales_orders', await read(ctx.store, sql, params));
  const gaps = await gap(ctx.store,
    `SELECT count(*)::int AS n FROM sales_orders o WHERE o.organization_id = $1 AND o.status = 'open' AND o.order_date <= $2::date AND o.total_amount IS NULL${focus ? ' AND o.client_id::text = $3' : ''}`, params,
    (n) => `${n} open ${some(n, 'sale has', 'sales have')} no total, so ${some(n, 'it adds', 'they add')} nothing to the figure.`);
  return { queryId: 'proof.money_owed.shop', sql, entities: ['sales_orders', 'clients'], figure: { label: 'Owed to you', value: data.total, unit: 'money' }, rows, gaps };
}

// ---------------------------------------------------------------------------------------------------------------------
// Stock: what is out or at its reorder point.

const STOCK_SQL = `SELECT m.id::text AS id, m.name AS label, NULL::text AS date, coalesce(m.quantity_on_hand, 0)::float8 AS amount
FROM materials m
WHERE m.organization_id = $1 AND (coalesce(m.quantity_on_hand, 0) <= 0 OR (m.reorder_point IS NOT NULL AND coalesce(m.quantity_on_hand, 0) <= m.reorder_point))
ORDER BY m.name`;

async function stockBasis(store: Store, data: Extract<BasisContext['data'], { kind: 'stock' }>): Promise<ProofBasis> {
  const rows = asRows('materials', await read(store, STOCK_SQL));
  const gaps = await gap(store, `SELECT count(*)::int AS n FROM materials m WHERE m.organization_id = $1 AND m.reorder_point IS NULL AND coalesce(m.quantity_on_hand, 0) > 0`, [],
    (n) => `${n} ${some(n, 'item has', 'items have')} no reorder point, so SkimpCode can't say if ${some(n, 'it is', 'they are')} low.`);
  return { queryId: 'proof.stock.low', sql: STOCK_SQL, entities: ['materials'], figure: { label: 'At or below reorder point', value: data.items.filter((i) => i.state !== 'ok').length, unit: 'count' }, rows, gaps };
}

// ---------------------------------------------------------------------------------------------------------------------
// The shop's board: every work order not yet picked up (of one customer, when one was asked about).

async function workOrdersBasis(ctx: BasisContext, data: Extract<BasisContext['data'], { kind: 'work_orders' }>): Promise<ProofBasis> {
  const focus = ctx.plan.focus?.type === 'client' ? ctx.plan.focus : undefined;
  const sql = `SELECT w.id::text AS id, coalesce(w.work_order_number, '') || ' · ' || coalesce(w.subject, '') AS label, w.opened_date::text AS date, NULL::float8 AS amount
FROM work_orders w LEFT JOIN clients c ON c.id = w.client_id
WHERE w.organization_id = $1 AND w.status <> 'picked_up'${focus ? ' AND w.client_id::text = $2' : ''}
ORDER BY w.work_order_number`;
  const rows = asRows('work_orders', await read(ctx.store, sql, focus ? [focus.id] : []));
  return { queryId: 'proof.work_orders', sql, entities: ['work_orders', 'clients'], figure: { label: 'In the shop', value: data.items.length, unit: 'count' }, rows };
}

// ---------------------------------------------------------------------------------------------------------------------
// The book: every appointment in the days read that is still on it or done (of one customer, when one was asked about).

async function appointmentsBasis(ctx: BasisContext, data: Extract<BasisContext['data'], { kind: 'appointments' }>): Promise<ProofBasis> {
  const focus = ctx.plan.focus?.type === 'client' ? ctx.plan.focus : undefined;
  const sql = `SELECT a.id::text AS id, coalesce(a.start_time || ' ', '') || coalesce(c.name || ' · ', '') || a.service AS label, a.appointment_date::text AS date, coalesce(a.price, 0)::float8 AS amount
FROM appointments a LEFT JOIN clients c ON c.id = a.client_id
WHERE a.organization_id = $1 AND a.appointment_date BETWEEN $2 AND $3 AND a.status NOT IN ('cancelled', 'no_show')${focus ? ' AND a.client_id::text = $4' : ''}
ORDER BY a.appointment_date, a.start_time NULLS LAST`;
  const params = [data.period.from, data.period.to, ...(focus ? [focus.id] : [])];
  const rows = asRows('appointments', await read(ctx.store, sql, params));
  const gaps = await gap(ctx.store, `SELECT count(*)::int AS n FROM appointments a WHERE a.organization_id = $1 AND a.appointment_date BETWEEN $2 AND $3 AND a.status NOT IN ('cancelled', 'no_show') AND a.price IS NULL${focus ? ' AND a.client_id::text = $4' : ''}`, params,
    (n) => `${n} ${some(n, 'appointment has', 'appointments have')} no price, so ${some(n, 'it adds', 'they add')} nothing to what the book is worth.`);
  return { queryId: 'proof.appointments', sql, entities: ['appointments', 'clients'], figure: { label: `On the book ${data.period.label}`, value: data.value, unit: 'money' }, rows, gaps };
}

// ---------------------------------------------------------------------------------------------------------------------
// What a customer was charged. ChargedTime.id is a sales_orders id (source 'sale') or a work_orders id (source 'quote').

const SALE_TIME_SQL = `SELECT o.id::text AS id, '#' || coalesce(o.order_number, '') || ' · ' || coalesce(nullif(initcap(o.channel), ''), 'Sale') AS label, o.order_date::text AS date, coalesce(o.total_amount, 0)::float8 AS amount
FROM sales_orders o
WHERE o.organization_id = $1 AND o.client_id::text = $2 AND o.id::text = $3 AND ${COUNTS}`;

const QUOTE_TIME_SQL = `SELECT w.id::text AS id, coalesce(w.work_order_number, '') || ' · ' || coalesce(w.subject, '') AS label, coalesce(w.opened_date, w.promised_date)::text AS date, w.estimate_amount::float8 AS amount
FROM work_orders w
WHERE w.organization_id = $1 AND w.client_id::text = $2 AND w.id::text = $3 AND w.estimate_amount IS NOT NULL`;

/** The one line of that sale the card names: its item, at its price; the biggest such line when two match. */
const SALE_LINE_SQL = `SELECT l.id::text AS id, coalesce(p.name, l.description) || ${WITH_QTY} || ' · #' || coalesce(o.order_number, '') AS label, o.order_date::text AS date, ${UNIT}::float8 AS amount
FROM order_lines l JOIN sales_orders o ON o.id = l.order_id LEFT JOIN products p ON p.id = l.product_id
WHERE l.organization_id = $1 AND o.client_id::text = $2 AND o.id::text = $3 AND ${COUNTS} AND coalesce(p.name, l.description) = $4 AND ${UNIT} = round($5::numeric, 2)
ORDER BY coalesce(l.line_amount, 0) DESC, l.id LIMIT 1`;

async function customerPricesBasis(store: Store, data: Extract<BasisContext['data'], { kind: 'customer_prices' }>): Promise<ProofBasis> {
  const customer = data.customer;
  const none = { sql: null, entities: [] as string[], rows: [] as ProofRow[] };
  if (!customer) return { queryId: 'proof.customer_prices.last', ...none, figure: { label: 'Charged', value: 0, unit: 'money' }, missing: "I can't tell which customer you mean." };
  const last = data.times[0];
  if (!last) return { queryId: 'proof.customer_prices.last', ...none, entities: ['sales_orders', 'work_orders'], figure: { label: `Charged ${customer.name}`, value: 0, unit: 'money' } };

  const sale = last.source === 'sale';
  const line = data.items.length ? last.lines[0] : undefined;
  if (line) {
    // One thing they bought: that line of that sale, or the work order's estimate, at the price the card says.
    const sql = sale ? SALE_LINE_SQL : QUOTE_TIME_SQL;
    const got = await read(store, sql, sale ? [customer.id, last.id, line.item, line.unitPrice] : [customer.id, last.id]);
    return {
      queryId: 'proof.customer_prices.line', sql, entities: sale ? ['order_lines', 'sales_orders', 'products'] : ['work_orders'],
      figure: { label: `${line.item} for ${customer.name}, last time`, value: line.unitPrice, unit: 'each' }, rows: asRows(sale ? 'order_lines' : 'work_orders', got),
    };
  }
  const sql = sale ? SALE_TIME_SQL : QUOTE_TIME_SQL;
  const got = await read(store, sql, [customer.id, last.id]);
  return {
    queryId: 'proof.customer_prices.last', sql, entities: sale ? ['sales_orders', 'order_lines'] : ['work_orders'],
    figure: { label: `Charged ${customer.name} last time`, value: last.total, unit: 'money' }, rows: asRows(sale ? 'sales_orders' : 'work_orders', got),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// What a thing sold for: its price now, from the lines sold at that price (the last span of its busiest lane).

const ITEM_PRICE_SQL = `SELECT l.id::text AS id, coalesce(p.name, l.description) || ${WITH_QTY} || ' · #' || coalesce(o.order_number, '') AS label, o.order_date::text AS date, ${UNIT}::float8 AS amount
FROM order_lines l JOIN sales_orders o ON o.id = l.order_id LEFT JOIN products p ON p.id = l.product_id
WHERE l.organization_id = $1 AND ${COUNTS} AND ${ITEM} = $2 AND ${UNIT} = round($3::numeric, 2) AND o.order_date BETWEEN $4 AND $5
ORDER BY o.order_date, o.order_number, l.id`;

async function itemPricesBasis(store: Store, data: Extract<BasisContext['data'], { kind: 'item_prices' }>): Promise<ProofBasis> {
  if (!data.items.length) {
    return { queryId: 'proof.item_prices.list', sql: null, entities: ['order_lines'], figure: { label: 'Things you sell', value: 0, unit: 'count' }, rows: [], missing: data.asked ? "I can't find that among what you've sold." : 'No sales on file yet.' };
  }
  if (data.items.length === 1) {
    const item = data.items[0]!;
    const now = item.lanes[0]!.spans.at(-1)!;
    const rows = asRows('order_lines', await read(store, ITEM_PRICE_SQL, [item.id, now.price, now.from, now.to]));
    return { queryId: 'proof.item_prices.one', sql: ITEM_PRICE_SQL, entities: ['order_lines', 'sales_orders', 'products'], figure: { label: `${item.name} now`, value: now.price, unit: 'each' }, rows };
  }
  // Several things: no records query, the list is the answer's own items.
  return {
    queryId: 'proof.item_prices.list', sql: null, entities: ['products', 'order_lines'],
    figure: { label: data.asked ? 'Things that fit' : 'Things you sell', value: data.items.length, unit: 'count' },
    rows: data.items.map((i) => ({ entity: 'products', id: i.id, label: i.name, date: null, amount: null })),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// What a thing costs today: the cost on file (inventory first, else the product). No history is kept.

const COST_SQL = {
  stock: `SELECT m.id::text AS id, m.name AS label, NULL::text AS date, m.unit_cost::float8 AS amount FROM materials m WHERE m.organization_id = $1 AND m.id::text = $2 AND m.unit_cost IS NOT NULL`,
  product: `SELECT p.id::text AS id, p.name AS label, NULL::text AS date, p.unit_cost::float8 AS amount FROM products p WHERE p.organization_id = $1 AND p.id::text = $2 AND p.unit_cost IS NOT NULL`,
} as const;
const COST_TABLE = { stock: 'materials', product: 'products' } as const;

async function itemCostsBasis(store: Store, data: Extract<BasisContext['data'], { kind: 'item_costs' }>): Promise<ProofBasis> {
  if (!data.items.length) {
    return { queryId: 'proof.item_costs.list', sql: null, entities: ['materials', 'products'], figure: { label: 'Things you buy', value: 0, unit: 'count' }, rows: [],
      missing: data.asked ? "I can't find that among the things you buy, and SkimpCode keeps no record of past purchases." : 'No costs on file yet.' };
  }
  if (data.items.length === 1) {
    const item = data.items[0]!;
    const rows = asRows(COST_TABLE[item.from], await read(store, COST_SQL[item.from], [item.id]));
    return { queryId: 'proof.item_costs.one', sql: COST_SQL[item.from], entities: [COST_TABLE[item.from]], figure: { label: `${item.name} costs you`, value: item.cost, unit: 'each' }, rows };
  }
  return {
    queryId: 'proof.item_costs.list', sql: null, entities: ['materials', 'products'],
    figure: { label: data.asked ? 'Things that fit' : 'Things with a cost on file', value: data.items.length, unit: 'count' },
    rows: data.items.map((i) => ({ entity: COST_TABLE[i.from], id: i.id, label: i.name, date: null, amount: i.cost })),
  };
}

// ---------------------------------------------------------------------------------------------------------------------

/**
 * The basis for a selling business's answer, or null for every other kind (and for sales, the overview and customers on a
 * business that bills by pay application: the contractor bases take those).
 */
export async function shopBasis(ctx: BasisContext): Promise<ProofBasis | null> {
  const { store, data } = ctx;
  switch (data.kind) {
    case 'sales': return data.basis === 'sales' ? salesBasis(store, 'proof.sales.shop', `Sales ${data.period.label}`, data.billed, data.period.from, data.period.to) : null;
    case 'pulse': return data.basis === 'sales' ? salesBasis(store, 'proof.pulse.shop', `Sales ${data.period.label}`, data.billed, data.period.from, data.period.to) : null;
    case 'customers': return data.basis === 'sales' ? customersBasis(ctx, data) : null;
    case 'money_owed': return data.basis === 'sales' ? owedBasis(ctx, data) : null;
    case 'top_items': return topItemsBasis(store, data);
    case 'orders': return ordersBasis(store, data);
    case 'stock': return stockBasis(store, data);
    case 'work_orders': return workOrdersBasis(ctx, data);
    case 'appointments': return appointmentsBasis(ctx, data);
    case 'customer_prices': return customerPricesBasis(store, data);
    case 'item_prices': return itemPricesBasis(store, data);
    case 'item_costs': return itemCostsBasis(store, data);
    default: return null;
  }
}
