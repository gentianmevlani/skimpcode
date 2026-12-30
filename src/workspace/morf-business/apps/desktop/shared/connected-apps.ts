/**
 * The business apps Morf reads sales from, beside Square (owner, 2026-11-12: "lets add in square, quickbooks, slack, and
 * any other major platform that we can integrate into"). Each one is read into the same records every selling answer
 * already reads (clients, products, materials, sales_orders, order_lines), in Square's row shapes (shared/square.ts), and
 * written by the same apply step (src/square/apply.ts applyConnectedBatch).
 *
 *  - QuickBooks Online, through Composio (Composio-managed sign-in, read-only tools): customers, items, invoices and
 *    sales receipts. An invoice is a sale: `open` while it has a balance (what "owed" counts), `paid` once settled.
 *  - Shopify, through Composio: orders (with refunds), customers and products. Composio has no managed Shopify sign-in,
 *    so the owner adds their own Shopify app in Composio once (composio.dev/auth/shopify).
 *  - Stripe, directly, with the restricted key already saved in Connections: charges are sales, refunds come off.
 *
 * Pure: no Node, no DOM, no key. Read only: the tool lists are the whole of what Morf may run, and each one only reads.
 * The shapes read are each app's own documented JSON (QuickBooks Online Accounting API entities, Shopify Admin REST
 * Order/Customer/Product, Stripe Charge/Refund/Customer); Composio wraps them in `data`, sometimes as a JSON string.
 */
import { connectedId, type SquareClientRow, type SquareLineRow, type SquareOrderRow, type SquareProductRow, type SquareReturnRow, type SquareStockRow } from './square';

export const CONNECTED_SOURCES = ['quickbooks', 'shopify', 'stripe'] as const;
export type ConnectedSource = (typeof CONNECTED_SOURCES)[number];
export const isConnectedSource = (v: unknown): v is ConnectedSource => typeof v === 'string' && (CONNECTED_SOURCES as readonly string[]).includes(v);

export const CONNECTED_CHANNELS = Object.freeze({
  status: 'connected-apps:status',
  connect: 'connected-apps:connect',
  pull: 'connected-apps:pull',
  stripeCharge: 'connected-apps:stripe-charge',
} as const);

export interface ConnectedSpec {
  readonly source: ConnectedSource;
  readonly name: string;
  /** How it signs in: through Composio (with or without a managed sign-in), or a key saved in Connections. */
  readonly via: 'composio' | 'composio-own-app' | 'key';
  /** What the owner gets, in one line. */
  readonly brings: string;
}

export const CONNECTED_SPECS: Readonly<Record<ConnectedSource, ConnectedSpec>> = {
  quickbooks: { source: 'quickbooks', name: 'QuickBooks', via: 'composio', brings: 'Invoices, sales receipts, bills, expenses, customers and items, read only.' },
  shopify: { source: 'shopify', name: 'Shopify', via: 'composio-own-app', brings: 'Orders, refunds, customers and products, read only.' },
  stripe: { source: 'stripe', name: 'Stripe', via: 'key', brings: 'Payments, refunds and customers, read only.' },
};

/** Composio toolkits and the read-only tools Morf runs on each (docs.composio.dev/toolkits/quickbooks, /shopify). */
export const QUICKBOOKS_TOOLKIT = 'quickbooks';
export const QUICKBOOKS_TOOLS = Object.freeze({ company: 'QUICKBOOKS_GET_COMPANY_INFO', query: 'QUICKBOOKS_QUERY_ENTITIES' } as const);
export const SHOPIFY_TOOLKIT = 'shopify';
export const SHOPIFY_TOOLS = Object.freeze({ orders: 'SHOPIFY_GET_ORDERS_WITH_FILTERS', customers: 'SHOPIFY_LIST_CUSTOMERS', products: 'SHOPIFY_GET_PRODUCTS_PAGINATED' } as const);
export const CONNECTED_READ_TOOLS: Readonly<Record<'quickbooks' | 'shopify', ReadonlySet<string>>> = {
  quickbooks: new Set(Object.values(QUICKBOOKS_TOOLS)),
  shopify: new Set(Object.values(SHOPIFY_TOOLS)),
};
/** The only QuickBooks entities Morf queries, and only with SELECT. Bill and Purchase are the money out (Time Warp's costs). */
export const QUICKBOOKS_ENTITIES = ['Customer', 'Item', 'Invoice', 'SalesReceipt', 'Bill', 'Purchase'] as const;

/** A first sync reads a full year back, so Time Warp ("your last 12 months") has the whole year to replay. */
export const FIRST_SYNC_DAYS = 365;
export const SYNC_OVERLAP_MS = 10 * 60_000;

// ── Bridge ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** `signed-out`: no Composio key saved, so the app goes through Morf (electron/composio-proxy.ts), which needs the sign-in. */
export type ConnectedState = 'needs-key' | 'needs-app' | 'signed-out' | 'not-connected' | 'connected' | 'unavailable';
export interface ConnectedStatus { readonly state: ConnectedState; readonly message?: string }
export type ConnectedConnectResult = { readonly ok: true } | { readonly ok: false; readonly state: ConnectedState; readonly message: string };
export interface ConnectedPullRequest { readonly since: string | null; readonly merchant: string | null }

/** Square's rows, without its locations. */
export interface ConnectedBatch {
  readonly merchant: string | null;
  readonly full: boolean;
  readonly syncedAt: string;
  readonly clients: readonly SquareClientRow[];
  readonly products: readonly SquareProductRow[];
  readonly orders: readonly SquareOrderRow[];
  readonly lines: readonly SquareLineRow[];
  readonly returns: readonly SquareReturnRow[];
  readonly stock: readonly SquareStockRow[];
  /** Money out the app keeps (QuickBooks bills and expenses), written as Morf receipts. */
  readonly expenses?: readonly ConnectedExpenseRow[];
}
/** One bill or expense: `amount` is money out; a refund or credit is negative. */
export interface ConnectedExpenseRow {
  readonly external_id: string; readonly id: string; readonly vendor_name: string; readonly amount: number;
  readonly spent_date: string; readonly description: string | null; readonly currency: string;
}
export type ConnectedPull =
  | { readonly ok: true; readonly batch: ConnectedBatch }
  | { readonly ok: false; readonly reason: 'needs-key' | 'needs-app' | 'signed-out' | 'not-connected' | 'other-merchant' | 'failed'; readonly message: string };

export interface ConnectedBridge {
  status(source: ConnectedSource): Promise<ConnectedStatus>;
  connect(source: ConnectedSource): Promise<ConnectedConnectResult>;
  pull(source: ConnectedSource, request: ConnectedPullRequest): Promise<ConnectedPull>;
  stripeCharge?(id: string): Promise<StripeChargeReview>;
}
export type StripeChargeReview =
  | { ok: true; id: string; amountCents: number; email: string | null; date: string }
  | { ok: false; message: string };

export const STRIPE_CHARGE_ID = /^ch_[a-zA-Z0-9]{1,100}$/;
declare global { interface Window { morfConnected?: ConnectedBridge } }

export function connectedPullFrom(raw: unknown): ConnectedPullRequest {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const since = typeof r.since === 'string' && !Number.isNaN(Date.parse(r.since)) ? new Date(r.since).toISOString() : null;
  const merchant = typeof r.merchant === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(r.merchant) ? r.merchant : null;
  return { since, merchant };
}

export const needsComposio = (name: string): string => `${name} runs through Composio. Add your Composio key in Connections first, then connect ${name}.`;
export const connectFirst = (name: string): string => `Connect ${name} to bring your own sales in. Nothing was changed.`;
export const signInFirst = (name: string): string => `Sign in to SkimpCode to connect ${name}.`;
export const SHOPIFY_OWN_APP = 'Shopify needs your own Shopify app in Composio first (composio.dev/auth/shopify). Add it there, then press Connect again.';
export const STRIPE_KEY_NEEDED = 'Add your Stripe key in Connections first. It needs Read on Charges (refunds come with it) and Customers.';
/**
 * The Stripe lists the sync reads, and the restricted-key permission each needs (docs.stripe.com/keys/permissions-reference:
 * GET /v1/refunds is covered by charge_read). Read only: Morf never writes to Stripe. The Connect button in
 * shared/integrations.ts must ask for every one of these.
 */
export const STRIPE_SYNC_PERMISSIONS = Object.freeze({ charges: 'rak_charge_read', refunds: 'rak_charge_read', customers: 'rak_customer_read' } as const);

// ── Reading what the apps said ────────────────────────────────────────────────────────────────────────────────────────

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : null);
const num = (v: unknown): number | null => { const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN; return Number.isFinite(n) ? n : null; };
const round = (n: number) => Math.round(n * 100) / 100;
const day = (v: unknown): string | null => { const s = str(v); if (!s) return null; const m = /^(\d{4}-\d{2}-\d{2})/.exec(s); if (m) return m[1]!; const t = Date.parse(s); return Number.isNaN(t) ? null : new Date(t).toISOString().slice(0, 10); };
const iso = (v: unknown, fallback: string): string => { const s = str(v); const t = s ? Date.parse(s) : NaN; return Number.isNaN(t) ? fallback : new Date(t).toISOString(); };
const nested = (o: unknown, ...keys: string[]): unknown => keys.reduce<unknown>((at, k) => (isObj(at) ? at[k] : undefined), o);

/** Composio's `data`, unwrapped: JSON strings parsed, up to a few levels down. */
export function unwrap(data: unknown, depth = 4): unknown {
  if (typeof data === 'string' && depth > 0 && /^\s*[[{]/.test(data)) {
    try { return unwrap(JSON.parse(data), depth - 1); } catch { return data; }
  }
  return data;
}

/** Every array under `key`, anywhere in the first few levels (QuickBooks' QueryResponse, Shopify's `orders`). */
export function listOf(data: unknown, key: string, depth = 4): Obj[] {
  const v = unwrap(data);
  if (!isObj(v) || depth < 0) return [];
  if (Array.isArray(v[key])) return (v[key] as unknown[]).filter(isObj);
  for (const inner of Object.values(v)) {
    const found = listOf(inner, key, depth - 1);
    if (found.length) return found;
  }
  return [];
}

/** Shopify's next page: `next_page_info` (or a `page_info` in a `next` link) anywhere near the top. */
export function nextPageInfo(data: unknown, depth = 3): string | null {
  const v = unwrap(data);
  if (!isObj(v) || depth < 0) return null;
  for (const k of ['next_page_info', 'nextPageInfo']) if (typeof v[k] === 'string' && v[k]) return v[k] as string;
  for (const k of ['next', 'next_link', 'link']) {
    const m = typeof v[k] === 'string' ? /[?&]page_info=([^&>]+)/.exec(v[k] as string) : null;
    if (m) return decodeURIComponent(m[1]!);
  }
  for (const inner of Object.values(v)) { const n = nextPageInfo(inner, depth - 1); if (n) return n; }
  return null;
}

const emptyBatch = (merchant: string | null, full: boolean, syncedAt: string) => ({
  merchant, full, syncedAt,
  clients: [] as SquareClientRow[], products: [] as SquareProductRow[], orders: [] as SquareOrderRow[],
  lines: [] as SquareLineRow[], returns: [] as SquareReturnRow[], stock: [] as SquareStockRow[], expenses: [] as ConnectedExpenseRow[],
});

// ── QuickBooks ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A QuickBooks query Morf may send: one SELECT on one of its entities, nothing else. */
export function quickbooksQuery(entity: (typeof QUICKBOOKS_ENTITIES)[number], since: string | null, sinceField: 'MetaData.LastUpdatedTime' | 'TxnDate', start: number, max = 1000): string {
  const where = since ? ` WHERE ${sinceField} >= '${sinceField === 'TxnDate' ? since.slice(0, 10) : since}'` : '';
  return `SELECT * FROM ${entity}${where} STARTPOSITION ${Math.max(1, Math.floor(start))} MAXRESULTS ${Math.min(1000, Math.max(1, Math.floor(max)))}`;
}

export interface QuickBooksRaw {
  readonly company: unknown;
  readonly customers: readonly unknown[];
  readonly items: readonly unknown[];
  readonly invoices: readonly unknown[];
  readonly receipts: readonly unknown[];
  /** Bills from vendors and money spent (checks, card, cash): read for costs only. */
  readonly bills?: readonly unknown[];
  readonly purchases?: readonly unknown[];
}

export function mapQuickBooks(raw: QuickBooksRaw, opts: { full: boolean; syncedAt: string }): ConnectedBatch {
  const company = listOf(raw.company, 'CompanyInfo')[0] ?? (isObj(unwrap(raw.company)) ? (nested(unwrap(raw.company), 'CompanyInfo') as Obj | undefined) : undefined);
  const merchant = str(company?.Id) ?? null;
  const home = str(nested(company, 'HomeCurrency', 'value')) ?? 'USD';
  const b = emptyBatch(merchant, opts.full, opts.syncedAt);
  const id = (kind: string, v: unknown) => connectedId('quickbooks', kind, String(v));

  for (const c of raw.customers.filter(isObj)) {
    const qid = str(c.Id); if (!qid) continue;
    const name = str(c.DisplayName) ?? str(c.CompanyName) ?? [str(c.GivenName), str(c.FamilyName)].filter(Boolean).join(' ');
    if (!name) continue;
    const contact = [str(c.GivenName), str(c.FamilyName)].filter(Boolean).join(' ') || null;
    b.clients.push({ external_id: qid, id: id('customer', qid), name, contact_name: contact, email_address: str(nested(c, 'PrimaryEmailAddr', 'Address')), phone_number: str(nested(c, 'PrimaryPhone', 'FreeFormNumber')) ?? str(nested(c, 'Mobile', 'FreeFormNumber')) });
  }
  for (const it of raw.items.filter(isObj)) {
    const qid = str(it.Id); const name = str(it.Name) ?? str(it.FullyQualifiedName); if (!qid || !name) continue;
    if (str(it.Type) === 'Category') continue;
    const productId = id('item', qid);
    const cost = num(it.PurchaseCost);
    b.products.push({ external_id: qid, id: productId, name, sku: str(it.Sku), category: str(nested(it, 'ParentRef', 'name')), unit_price: num(it.UnitPrice), currency: home, ...(cost !== null && cost > 0 ? { unit_cost: cost } : {}) });
    if (str(it.Type) === 'Inventory') {
      b.stock.push({ id: id('stock', qid), product_id: productId, name, sku: str(it.Sku), quantity: num(it.QtyOnHand), reorder_point: num(it.ReorderPoint), currency: home });
    }
  }
  const sale = (doc: Obj, kind: 'invoice' | 'receipt') => {
    const qid = str(doc.Id); const date = day(doc.TxnDate); if (!qid || !date) return;
    const currency = str(nested(doc, 'CurrencyRef', 'value')) ?? home;
    const total = num(doc.TotalAmt) ?? 0;
    const balance = kind === 'receipt' ? 0 : num(doc.Balance) ?? 0;
    const orderId = id(kind, qid);
    const customer = str(nested(doc, 'CustomerRef', 'value'));
    const lines = (Array.isArray(doc.Line) ? doc.Line : []).filter(isObj).filter((l) => str(l.DetailType) === 'SalesItemLineDetail');
    const linesTotal = round(lines.reduce((s, l) => s + (num(l.Amount) ?? 0), 0));
    b.orders.push({
      external_id: qid, id: orderId, order_number: str(doc.DocNumber) ?? `${kind === 'invoice' ? 'Invoice' : 'Receipt'} ${qid}`, order_date: date, channel: 'quickbooks',
      ship_by_date: null, fulfillment: 'delivered', status: balance > 0.005 ? 'open' : 'paid',
      // Sold, before tax: the lines when they are itemized, else the document's total.
      gross: lines.length ? linesTotal : round(total), client_id: customer ? id('customer', customer) : null, currency,
      updated_at: iso(nested(doc, 'MetaData', 'LastUpdatedTime'), opts.syncedAt),
    });
    lines.forEach((l, i) => {
      const detail = nested(l, 'SalesItemLineDetail');
      const item = str(nested(detail, 'ItemRef', 'value'));
      const qty = num(nested(detail, 'Qty')) ?? 1;
      const amount = round(num(l.Amount) ?? 0);
      b.lines.push({
        id: id(`${kind}-line`, `${qid}:${str(l.Id) ?? i}`), order_id: orderId,
        description: str(l.Description) ?? str(nested(detail, 'ItemRef', 'name')) ?? 'Item', quantity: qty,
        unit_price: num(nested(detail, 'UnitPrice')) ?? (qty ? round(amount / qty) : amount), gross: amount,
        product_id: item ? id('item', item) : null, currency,
      });
    });
  };
  raw.invoices.filter(isObj).forEach((d) => sale(d, 'invoice'));
  raw.receipts.filter(isObj).forEach((d) => sale(d, 'receipt'));
  // Money out: a vendor's bill on its date, and every purchase (a credit, Credit: true, comes back as negative).
  const spent = (doc: Obj, kind: 'bill' | 'purchase') => {
    const qid = str(doc.Id); const date = day(doc.TxnDate); const total = num(doc.TotalAmt); if (!qid || !date || total === null) return;
    const vendor = str(nested(doc, kind === 'bill' ? 'VendorRef' : 'EntityRef', 'name')) ?? str(nested(doc, 'AccountRef', 'name')) ?? (kind === 'bill' ? 'Bill' : 'Expense');
    const first = (Array.isArray(doc.Line) ? doc.Line : []).filter(isObj).map((l) => str(l.Description)).find(Boolean) ?? null;
    b.expenses.push({
      external_id: qid, id: id(kind, qid), vendor_name: vendor, amount: round(doc.Credit === true ? -total : total), spent_date: date,
      description: str(doc.PrivateNote) ?? first, currency: str(nested(doc, 'CurrencyRef', 'value')) ?? home,
    });
  };
  (raw.bills ?? []).filter(isObj).forEach((d) => spent(d, 'bill'));
  (raw.purchases ?? []).filter(isObj).forEach((d) => spent(d, 'purchase'));
  return b;
}

// ── Shopify ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ShopifyRaw { readonly orders: readonly unknown[]; readonly customers: readonly unknown[]; readonly products: readonly unknown[] }

const personName = (o: unknown): string | null => {
  const n = [str(nested(o, 'first_name')), str(nested(o, 'last_name'))].filter(Boolean).join(' ');
  return n || str(nested(o, 'email')) || null;
};

export function mapShopify(raw: ShopifyRaw, opts: { full: boolean; syncedAt: string; shop?: string | null }): ConnectedBatch {
  const b = emptyBatch(opts.shop ?? null, opts.full, opts.syncedAt);
  const id = (kind: string, v: unknown) => connectedId('shopify', kind, String(v));
  const client = (c: Obj) => {
    const sid = str(c.id); const name = personName(c); if (!sid || !name) return;
    if (b.clients.some((x) => x.id === id('customer', sid))) return;
    b.clients.push({ external_id: sid, id: id('customer', sid), name, contact_name: personName({ first_name: c.first_name, last_name: c.last_name }), email_address: str(c.email), phone_number: str(c.phone) });
  };
  raw.customers.filter(isObj).forEach(client);
  for (const p of raw.products.filter(isObj)) {
    const title = str(p.title); if (!title) continue;
    for (const v of (Array.isArray(p.variants) ? p.variants : []).filter(isObj)) {
      const vid = str(v.id); if (!vid) continue;
      const vt = str(v.title);
      const name = vt && vt !== 'Default Title' ? `${title}, ${vt}` : title;
      const productId = id('variant', vid);
      b.products.push({ external_id: vid, id: productId, name, sku: str(v.sku), category: str(p.product_type), unit_price: num(v.price), currency: 'USD' });
      const qty = num(v.inventory_quantity);
      if (qty !== null) b.stock.push({ id: id('stock', vid), product_id: productId, name, sku: str(v.sku), quantity: qty, currency: 'USD' });
    }
  }
  for (const o of raw.orders.filter(isObj)) {
    const sid = str(o.id); const date = day(o.processed_at ?? o.created_at); if (!sid || !date) continue;
    const currency = str(o.currency) ?? 'USD';
    const fin = str(o.financial_status) ?? '';
    const cancelled = !!str(o.cancelled_at);
    const status: SquareOrderRow['status'] = cancelled || fin === 'voided' ? 'voided' : ['pending', 'authorized', 'partially_paid'].includes(fin) ? 'open' : 'paid';
    const ful = str(o.fulfillment_status);
    const orderId = id('order', sid);
    if (isObj(o.customer)) client(o.customer);
    const items = (Array.isArray(o.line_items) ? o.line_items : []).filter(isObj);
    const lineGross = (l: Obj) => round((num(l.price) ?? 0) * (num(l.quantity) ?? 0) - (num(l.total_discount) ?? 0));
    b.orders.push({
      external_id: sid, id: orderId, order_number: str(o.name) ?? `#${str(o.order_number) ?? sid}`, order_date: date, channel: 'shopify', ship_by_date: null,
      fulfillment: cancelled ? 'cancelled' : ful === 'fulfilled' ? 'shipped' : 'unfulfilled', status,
      gross: num(o.current_subtotal_price) ?? num(o.subtotal_price) ?? round(items.reduce((s, l) => s + lineGross(l), 0)),
      client_id: isObj(o.customer) && str(o.customer.id) ? id('customer', str(o.customer.id)) : null, currency,
      updated_at: iso(o.updated_at, opts.syncedAt),
    });
    for (const l of items) {
      const lid = str(l.id); if (!lid) continue;
      const variant = str(l.variant_id);
      b.lines.push({
        id: id('line', lid), order_id: orderId, description: [str(l.title), str(l.variant_title)].filter(Boolean).join(', ') || 'Item',
        quantity: num(l.quantity) ?? 0, unit_price: num(l.price) ?? 0, gross: lineGross(l), product_id: variant ? id('variant', variant) : null, currency,
      });
    }
    for (const r of (Array.isArray(o.refunds) ? o.refunds : []).filter(isObj)) {
      const rid = str(r.id); if (!rid) continue;
      const refundLines = (Array.isArray(r.refund_line_items) ? r.refund_line_items : []).filter(isObj);
      if (refundLines.length) {
        refundLines.forEach((rl, i) => {
          const line = str(rl.line_item_id);
          b.returns.push({ id: id('return', `${rid}:${str(rl.id) ?? i}`), order_id: orderId, line_id: line ? id('line', line) : null, amount: round(num(rl.subtotal) ?? 0), quantity: num(rl.quantity) ?? 0 });
        });
      } else {
        const money = (Array.isArray(r.transactions) ? r.transactions : []).filter(isObj).filter((t) => str(t.kind) === 'refund' && str(t.status) !== 'failure');
        const amount = round(money.reduce((s, t) => s + (num(t.amount) ?? 0), 0));
        if (amount > 0) b.returns.push({ id: id('return', rid), order_id: orderId, line_id: null, amount, quantity: 0 });
      }
    }
  }
  return b;
}

// ── Stripe ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Currencies Stripe counts in whole units (docs.stripe.com/currencies#zero-decimal). */
const ZERO_DECIMAL = new Set(['bif', 'clp', 'djf', 'gnf', 'jpy', 'kmf', 'krw', 'mga', 'pyg', 'rwf', 'ugx', 'vnd', 'vuv', 'xaf', 'xof', 'xpf']);
export const stripeUnits = (amount: number, currency: string): number => (ZERO_DECIMAL.has(currency.toLowerCase()) ? amount : round(amount / 100));

export interface StripeRaw { readonly account: string | null; readonly charges: readonly unknown[]; readonly refunds: readonly unknown[]; readonly customers: readonly unknown[] }

export function reviewStripeCharge(raw: unknown, id: string): StripeChargeReview {
  if (!isObj(raw) || raw.id !== id || !STRIPE_CHARGE_ID.test(id)) return { ok: false, message: 'Stripe did not return the requested charge.' };
  if (raw.livemode !== true || raw.status !== 'succeeded' || raw.paid !== true || raw.captured !== true || raw.currency !== 'usd') {
    return { ok: false, message: 'Choose a captured, successful USD charge from your live Stripe account.' };
  }
  if (raw.disputed !== false || raw.refunded !== false || raw.amount_refunded !== 0) {
    return { ok: false, message: 'Review this refunded or disputed charge in Stripe before recording funds.' };
  }
  const amount = raw.amount_captured, created = raw.created;
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0 || typeof created !== 'number' || !Number.isSafeInteger(created) || created <= 0 || created >= 253402300800) {
    return { ok: false, message: 'Stripe did not supply a valid captured amount and charge date.' };
  }
  return { ok: true, id, amountCents: amount, email: str(nested(raw, 'billing_details', 'email')) ?? str(raw.receipt_email), date: new Date(created * 1000).toISOString().slice(0, 10) };
}

export function mapStripe(raw: StripeRaw, opts: { full: boolean; syncedAt: string }): ConnectedBatch {
  const b = emptyBatch(raw.account, opts.full, opts.syncedAt);
  const id = (kind: string, v: unknown) => connectedId('stripe', kind, String(v));
  const known = new Set<string>();
  const client = (sid: string, name: string | null, email: string | null, phone: string | null) => {
    if (known.has(sid) || !(name ?? email)) return;
    known.add(sid);
    b.clients.push({ external_id: sid, id: id('customer', sid), name: (name ?? email)!, contact_name: name, email_address: email, phone_number: phone });
  };
  for (const c of raw.customers.filter(isObj)) { const sid = str(c.id); if (sid && !c.deleted) client(sid, str(c.name), str(c.email), str(c.phone)); }
  for (const ch of raw.charges.filter(isObj)) {
    const sid = str(ch.id); const created = num(ch.created);
    if (!sid || created === null || str(ch.status) !== 'succeeded' || ch.paid === false) continue;
    const currency = (str(ch.currency) ?? 'usd').toUpperCase();
    const customer = str(ch.customer);
    if (customer) client(customer, str(nested(ch, 'billing_details', 'name')), str(nested(ch, 'billing_details', 'email')), str(nested(ch, 'billing_details', 'phone')));
    const gross = stripeUnits(num(ch.amount) ?? 0, currency);
    const orderId = id('charge', sid);
    const at = new Date(created * 1000).toISOString();
    b.orders.push({
      external_id: sid, id: orderId, order_number: str(ch.receipt_number) ?? sid.slice(-8), order_date: at.slice(0, 10), channel: 'stripe', ship_by_date: null,
      fulfillment: 'delivered', status: 'paid', gross, client_id: customer ? id('customer', customer) : null, currency, updated_at: at,
    });
    b.lines.push({ id: id('line', sid), order_id: orderId, description: str(ch.description) ?? str(ch.statement_descriptor) ?? 'Payment', quantity: 1, unit_price: gross, gross, product_id: null, currency });
  }
  for (const r of raw.refunds.filter(isObj)) {
    const rid = str(r.id); const charge = str(r.charge);
    if (!rid || !charge || !['succeeded', 'pending'].includes(str(r.status) ?? '')) continue;
    const currency = (str(r.currency) ?? 'usd').toUpperCase();
    b.returns.push({ id: id('refund', rid), order_id: id('charge', charge), line_id: id('line', charge), amount: stripeUnits(num(r.amount) ?? 0, currency), quantity: 0 });
  }
  return b;
}
