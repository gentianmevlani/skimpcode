/**
 * Square, read through Composio (owner, 2026-11-12: "Yes, start with Square"): the first app Morf reads into its
 * answers rather than sends through. A business on Square connects it once; main pulls its locations, catalog,
 * customers, orders (with their refunds) and stock through the owner's Composio key, and this file maps what Square
 * says onto the general business model every selling answer already reads (products, sales_orders, order_lines,
 * clients, materials). The renderer writes the rows into the owner's own store (src/square/apply.ts).
 *
 * Pure: no Node, no DOM, no key. Shapes are Composio's documented execute response (`{ data, error, successful }`,
 * https://docs.composio.dev/reference/api-reference/tools/postToolsExecuteByToolSlug) around Square's own documented
 * response bodies (developer.squareup.com: SearchOrders, SearchCatalogObjects, SearchCustomers, ListLocations,
 * BatchRetrieveInventoryCounts). Composio documents `data` only as an object, so the readers below look for Square's
 * body one level down too.
 *
 * Read only: the tool list is the whole of what Morf may run against Square, and every one of them only reads.
 */

export const SQUARE_CHANNELS = Object.freeze({
  status: 'square:status',
  connect: 'square:connect',
  pull: 'square:pull',
} as const);

/** Composio's toolkit slug. */
export const SQUARE_TOOLKIT = 'square';

/** The Composio tools Morf runs against Square (docs.composio.dev/toolkits/square), every one tagged readOnlyHint there. */
export const SQUARE_TOOLS = Object.freeze({
  locations: 'SQUARE_LIST_LOCATIONS',
  catalog: 'SQUARE_SEARCH_CATALOG_OBJECTS',
  customers: 'SQUARE_SEARCH_CUSTOMERS',
  orders: 'SQUARE_SEARCH_ORDERS',
  inventory: 'SQUARE_RETRIEVE_INVENTORY_COUNTS_BATCH',
} as const);
export const SQUARE_READ_TOOLS: ReadonlySet<string> = new Set(Object.values(SQUARE_TOOLS));

/** The Square OAuth scopes those tools name, and nothing that writes. */
export const SQUARE_SCOPES = ['MERCHANT_PROFILE_READ', 'ITEMS_READ', 'CUSTOMERS_READ', 'ORDERS_READ', 'INVENTORY_READ'] as const;

/** The first sync reads this far back; later ones read what changed since the last. */
export const FIRST_SYNC_DAYS = 120;
/** Each later sync starts this much before the last one did, so a clock a little off never loses a sale. */
export const SYNC_OVERLAP_MS = 10 * 60_000;

/** What the owner sees when Square is not connected, said the way the Slack composer says it. */
export const CONNECT_SQUARE = 'Connect Square to bring your own sales in. Nothing was changed.';
export const NEEDS_COMPOSIO = 'Square runs through Composio. Add your Composio key in Connections first, then connect Square.';
/** Without a Composio key of their own, an owner connects through Morf (electron/composio-proxy.ts): signed in first. */
export const SIGN_IN_FOR_SQUARE = 'Sign in to SkimpCode to connect Square.';

// ── Bridge ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * `needs-key`: no Composio key saved and no way through Morf. `signed-out`: no key saved, so Square goes through Morf,
 * which needs the Morf sign-in. `not-connected`: ready to sign in. `connected`: an active Square account.
 */
export type SquareState = 'needs-key' | 'signed-out' | 'not-connected' | 'connected' | 'unavailable';
export interface SquareStatus { readonly state: SquareState; readonly message?: string }

export type SquareConnectResult = { readonly ok: true } | { readonly ok: false; readonly state: SquareState; readonly message: string };

/** What the renderer asks for: changes since its last sync (null = the first sync), for the Square seller it holds. */
export interface SquarePullRequest { readonly since: string | null; readonly merchant: string | null }
export type SquarePull =
  | { readonly ok: true; readonly batch: SquareBatch }
  | { readonly ok: false; readonly reason: 'needs-key' | 'signed-out' | 'not-connected' | 'other-merchant' | 'failed'; readonly message: string };

export interface SquareBridge {
  status(): Promise<SquareStatus>;
  /** Opens Square's sign-in (Composio's hosted page) in the browser and waits for the account to become active. */
  connect(): Promise<SquareConnectResult>;
  pull(request: SquarePullRequest): Promise<SquarePull>;
}
declare global { interface Window { morfSquare?: SquareBridge } }

/** Rebuilds a pull request from IPC input field by field. */
export function pullRequestFrom(raw: unknown): SquarePullRequest {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const since = typeof r.since === 'string' && !Number.isNaN(Date.parse(r.since)) ? new Date(r.since).toISOString() : null;
  const merchant = typeof r.merchant === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(r.merchant) ? r.merchant : null;
  return { since, merchant };
}

// ── Rows ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Money is in the currency's units (dollars), dates are the location's own civil dates (YYYY-MM-DD). */
/** The app's own id, so a record can say which app record it came from. */
export interface SquareClientRow { readonly external_id?: string | null; readonly id: string; readonly name: string; readonly contact_name: string | null; readonly email_address: string | null; readonly phone_number: string | null }
/** One per item variation ("Latte, 12 oz"): what an order line sells. `name` null = this sync did not see the item. */
/** The app's own id, so a record can say which app record it came from. */
export interface SquareProductRow {
  readonly external_id?: string | null; readonly id: string; readonly name: string | null; readonly sku: string | null; readonly category: string | null; readonly unit_price: number | null; readonly currency: string;
  /** What one costs the business, when the app keeps it (QuickBooks' purchase cost). Absent or null keeps what Morf has. */
  readonly unit_cost?: number | null;
}
export type SquareOrderStatus = 'paid' | 'open' | 'voided';
export interface SquareOrderRow {
  /** The app's own id, so a record can say which app record it came from. */
  readonly external_id?: string | null;
  readonly id: string; readonly order_number: string; readonly order_date: string; readonly channel: string;
  readonly ship_by_date: string | null; readonly fulfillment: string; readonly status: SquareOrderStatus;
  /** Sold, before refunds: lines after discounts, before tax and tips (Square's net sales). */
  readonly gross: number;
  readonly client_id: string | null; readonly currency: string;
  /** When Square last changed it (UTC). */
  readonly updated_at: string;
}
export interface SquareLineRow {
  readonly id: string; readonly order_id: string; readonly description: string; readonly quantity: number;
  readonly unit_price: number; readonly gross: number; readonly product_id: string | null; readonly currency: string;
}
/** A refund, from the return order Square makes for it: what comes off which sale (and line, when itemized). */
export interface SquareReturnRow { readonly id: string; readonly order_id: string; readonly line_id: string | null; readonly amount: number; readonly quantity: number }
/**
 * Stock of one variation at one location. `quantity` null: this sync saw the variation's settings change but not its
 * count, so only the name and reorder point are updated. `reorder_point` undefined: not known in this sync, kept.
 */
export interface SquareStockRow {
  readonly id: string; readonly product_id: string; readonly name: string | null; readonly sku: string | null;
  readonly quantity: number | null; readonly reorder_point?: number | null; readonly currency: string;
}
export interface SquareLocation { readonly id: string; readonly name: string; readonly timezone: string | null; readonly currency: string; readonly active: boolean }

export interface SquareBatch {
  readonly merchant: string | null;
  /** The first sync (everything from FIRST_SYNC_DAYS back), or only what changed. */
  readonly full: boolean;
  /** When this pull started (UTC): the next sync reads from here. */
  readonly syncedAt: string;
  readonly locations: readonly SquareLocation[];
  readonly clients: readonly SquareClientRow[];
  readonly products: readonly SquareProductRow[];
  readonly orders: readonly SquareOrderRow[];
  readonly lines: readonly SquareLineRow[];
  readonly returns: readonly SquareReturnRow[];
  readonly stock: readonly SquareStockRow[];
}

/** What a pull brought back from Square, as Square said it (Composio's `data`, unwrapped page by page). */
export interface SquareRaw {
  readonly locations: readonly unknown[];
  /** Catalog objects and related objects, every page. */
  readonly catalog: readonly unknown[];
  readonly customers: readonly unknown[];
  readonly orders: readonly unknown[];
  readonly counts: readonly unknown[];
}

// ── Reading Composio's data ───────────────────────────────────────────────────────────────────────────────────────────

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 300): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/**
 * Square's response body inside Composio's `data`: the object itself, or one wrapper down (`response_data`, a JSON
 * string). Square leaves a list out of an empty page altogether, so an empty object is an empty page.
 */
export function bodyOf(data: unknown, depth = 3): Obj {
  if (typeof data === 'string' && depth > 0 && /^\s*\{/.test(data)) {
    try { return bodyOf(JSON.parse(data), depth - 1); } catch { return {}; }
  }
  if (!isObj(data)) return {};
  const known = ['locations', 'objects', 'related_objects', 'customers', 'orders', 'counts', 'cursor'];
  if (known.some((k) => k in data)) return data;
  if (depth <= 0) return data;
  for (const v of Object.values(data)) {
    const inner = bodyOf(v, depth - 1);
    if (known.some((k) => k in inner)) return inner;
  }
  return data;
}
export const listIn = (body: Obj, key: string): unknown[] => (Array.isArray(body[key]) ? (body[key] as unknown[]) : []);
export const cursorIn = (body: Obj): string | null => str(body.cursor, 4_000);

// ── Ids, money and dates ──────────────────────────────────────────────────────────────────────────────────────────────

/** A 128-bit hash (cyrb128): the same Square id always gives the same row id, so every write is an upsert. */
function cyrb128(text: string): [number, number, number, number] {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < text.length; i++) {
    const k = text.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4; h2 ^= h1; h3 ^= h1; h4 ^= h1;
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
}

/** The row id Morf keeps for a Square object: a UUID (version 8, "custom") derived from the kind and Square's id. */
export function squareId(kind: 'customer' | 'variation' | 'order' | 'line' | 'return' | 'stock', id: string): string {
  return connectedId('square', kind, id);
}

/** The same for any connected app: a UUID made from the app's name, the row's kind and the app's own id. */
export function connectedId(source: string, kind: string, id: string): string {
  const hex = cyrb128(`${source}:${kind}:${id}`).map((h) => h.toString(16).padStart(8, '0')).join('');
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const DIGITS = new Map<string, number>();
/** Square's amounts are in the currency's smallest unit: cents for USD, yen for JPY (no minor unit). */
export function minorDigits(currency: string): number {
  const hit = DIGITS.get(currency);
  if (hit !== undefined) return hit;
  let digits = 2;
  try { digits = new Intl.NumberFormat('en-US', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2; } catch { /* unknown code: cents */ }
  DIGITS.set(currency, digits);
  return digits;
}
/** A Square amount (smallest unit) in the currency's units. */
export const toUnits = (minor: number, currency: string): number => {
  const d = minorDigits(currency);
  return Math.round(minor) / 10 ** d;
};
/** `{ amount, currency }` → its smallest-unit amount, or 0. */
const minorOf = (m: unknown): number => (isObj(m) && typeof m.amount === 'number' && Number.isFinite(m.amount) ? Math.round(m.amount) : 0);
const currencyOf = (m: unknown): string | null => (isObj(m) ? str(m.currency, 3) : null);
const qty = (v: unknown): number => { const n = typeof v === 'string' || typeof v === 'number' ? Number(v) : NaN; return Number.isFinite(n) ? n : 0; };

/** The civil date an instant falls on at a location (its own time zone, else this Mac's). */
export function localDate(iso: unknown, timeZone: string | null): string | null {
  if (typeof iso !== 'string') return null;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const parts = (zone: string | undefined) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at);
  let p: Intl.DateTimeFormatPart[];
  try { p = parts(timeZone ?? undefined); } catch { p = parts(undefined); }
  const get = (t: string) => p.find((x) => x.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

// ── Mapping ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export function mapLocations(raw: readonly unknown[]): { locations: SquareLocation[]; merchant: string | null } {
  const locations: SquareLocation[] = [];
  let merchant: string | null = null;
  for (const l of raw) {
    if (!isObj(l)) continue;
    const id = str(l.id, 64);
    if (!id) continue;
    merchant ??= str(l.merchant_id, 128);
    locations.push({ id, name: str(l.name, 120) ?? str(l.business_name, 120) ?? 'Square', timezone: str(l.timezone, 64), currency: str(l.currency, 3) ?? 'USD', active: l.status !== 'INACTIVE' });
  }
  return { locations, merchant };
}

/** What the catalog says about each variation: its product row, and what stock needs (reorder points per location). */
interface VariationInfo {
  readonly product: SquareProductRow;
  readonly alert: number | null;
  readonly overrides: ReadonlyMap<string, number | null>;
}

const alertOf = (type: unknown, threshold: unknown): number | null => (type === 'LOW_QUANTITY' && (typeof threshold === 'number' || typeof threshold === 'string') && Number.isFinite(Number(threshold)) ? Number(threshold) : null);

export function mapCatalog(raw: readonly unknown[], fallbackCurrency = 'USD'): Map<string, VariationInfo> {
  const byId = new Map<string, Obj>();
  for (const o of raw) if (isObj(o) && typeof o.id === 'string') byId.set(o.id, o);
  const categories = new Map<string, string>();
  const items = new Map<string, Obj>();
  const variations = new Map<string, Obj>();
  for (const o of byId.values()) {
    if (o.is_deleted === true) continue;
    if (o.type === 'CATEGORY' && isObj(o.category_data)) { const name = str(o.category_data.name, 120); if (name) categories.set(o.id as string, name); }
    if (o.type === 'ITEM' && isObj(o.item_data)) {
      items.set(o.id as string, o);
      for (const v of Array.isArray(o.item_data.variations) ? o.item_data.variations : []) if (isObj(v) && typeof v.id === 'string' && v.is_deleted !== true) variations.set(v.id, v);
    }
    if (o.type === 'ITEM_VARIATION') variations.set(o.id as string, o);
  }
  const out = new Map<string, VariationInfo>();
  for (const [vid, v] of variations) {
    const vd = isObj(v.item_variation_data) ? v.item_variation_data : {};
    const item = typeof vd.item_id === 'string' ? items.get(vd.item_id) : undefined;
    const idata = item && isObj(item.item_data) ? item.item_data : null;
    const itemName = idata ? str(idata.name, 160) : null;
    const vName = str(vd.name, 120);
    const plainVariation = !vName || /^regular$/i.test(vName) || vName === itemName;
    const name = itemName ? (plainVariation ? itemName : `${itemName}, ${vName}`) : plainVariation ? null : vName;
    const catId = idata
      ? (Array.isArray(idata.categories) && isObj(idata.categories[0]) ? str(idata.categories[0].id, 64) : null) ?? (isObj(idata.reporting_category) ? str(idata.reporting_category.id, 64) : null) ?? str(idata.category_id, 64)
      : null;
    const price = isObj(vd.price_money) ? vd.price_money : null;
    const currency = currencyOf(price) ?? fallbackCurrency;
    const overrides = new Map<string, number | null>();
    for (const o of Array.isArray(vd.location_overrides) ? vd.location_overrides : []) {
      if (!isObj(o) || typeof o.location_id !== 'string' || !('inventory_alert_type' in o)) continue;
      overrides.set(o.location_id, alertOf(o.inventory_alert_type, o.inventory_alert_threshold));
    }
    out.set(vid, {
      product: { external_id: vid, id: squareId('variation', vid), name, sku: str(vd.sku, 64), category: catId ? categories.get(catId) ?? null : null, unit_price: price ? toUnits(minorOf(price), currency) : null, currency },
      alert: alertOf(vd.inventory_alert_type, vd.inventory_alert_threshold),
      overrides,
    });
  }
  return out;
}

export function mapCustomers(raw: readonly unknown[]): SquareClientRow[] {
  const out = new Map<string, SquareClientRow>();
  for (const c of raw) {
    if (!isObj(c) || typeof c.id !== 'string') continue;
    const person = [str(c.given_name, 80), str(c.family_name, 80)].filter(Boolean).join(' ') || null;
    const company = str(c.company_name, 160);
    const email = str(c.email_address, 200);
    const phone = str(c.phone_number, 40);
    const name = company ?? person ?? str(c.nickname, 80) ?? email ?? phone ?? 'Square customer';
    out.set(c.id, { external_id: c.id, id: squareId('customer', c.id), name, contact_name: company && person ? person : null, email_address: email, phone_number: phone });
  }
  return [...out.values()];
}

/** Square's fulfillment, in Morf's words, with the day it is due out. */
function fulfillmentOf(order: Obj, timeZone: string | null): { fulfillment: string; shipBy: string | null; kind: string | null } {
  const f = Array.isArray(order.fulfillments) ? order.fulfillments.find(isObj) : undefined;
  if (!f) return { fulfillment: 'picked_up', shipBy: null, kind: null };
  const type = str(f.type, 20);
  const state = str(f.state, 20);
  const details = type === 'SHIPMENT' ? f.shipment_details : type === 'DELIVERY' ? f.delivery_details : f.pickup_details;
  const due = isObj(details) ? details.expected_shipped_at ?? details.deliver_at ?? details.pickup_at ?? details.deadline_at : null;
  const done = type === 'SHIPMENT' ? 'shipped' : type === 'DELIVERY' ? 'delivered' : 'picked_up';
  const fulfillment = state === 'COMPLETED' ? done : state === 'PREPARED' ? 'packed' : state === 'CANCELED' || state === 'FAILED' ? 'cancelled' : 'unfulfilled';
  return { fulfillment, shipBy: localDate(due, timeZone), kind: type };
}

function channelOf(order: Obj, location: SquareLocation | undefined, multi: boolean, kind: string | null): string {
  if (multi && location) return location.name;
  if (kind === 'SHIPMENT') return 'online';
  if (kind === 'DELIVERY') return 'delivery';
  if (kind === 'PICKUP') return 'pickup';
  const source = isObj(order.source) ? str(order.source.name, 80) ?? '' : '';
  return /online|ecom|website/i.test(source) ? 'online' : 'counter';
}

/** A line's sale after its own discounts, before tax: Square's net sales for that line, in the smallest unit. */
const lineMinor = (li: Obj): number => {
  const gross = 'gross_sales_money' in li ? minorOf(li.gross_sales_money) : minorOf(li.base_price_money) * qty(li.quantity);
  return gross - minorOf(li.total_discount_money);
};
const returnMinor = (rl: Obj): number => ('gross_return_money' in rl ? minorOf(rl.gross_return_money) - minorOf(rl.total_discount_money) : minorOf(rl.total_money) - minorOf(rl.total_tax_money));

export function mapOrders(raw: readonly unknown[], locations: readonly SquareLocation[]): { orders: SquareOrderRow[]; lines: SquareLineRow[]; returns: SquareReturnRow[] } {
  const byLocation = new Map(locations.map((l) => [l.id, l]));
  const multi = locations.length > 1;
  const orders = new Map<string, SquareOrderRow>();
  const lines = new Map<string, SquareLineRow>();
  const returns = new Map<string, SquareReturnRow>();
  for (const o of raw) {
    if (!isObj(o) || typeof o.id !== 'string' || o.state === 'DRAFT') continue;
    const sqId = o.id;
    const location = typeof o.location_id === 'string' ? byLocation.get(o.location_id) : undefined;
    const tz = location?.timezone ?? null;
    const currency = currencyOf(o.total_money) ?? location?.currency ?? 'USD';

    // A refund: Square makes a return order for it, naming the sale it comes off. A refund that was turned down or
    // failed takes nothing off.
    const refunds = Array.isArray(o.refunds) ? o.refunds.filter(isObj) : [];
    const refused = refunds.length > 0 && refunds.every((r) => r.status === 'REJECTED' || r.status === 'FAILED');
    if (!refused) {
      for (const ret of Array.isArray(o.returns) ? o.returns : []) {
        if (!isObj(ret)) continue;
        const source = str(ret.source_order_id, 128);
        if (!source) continue;
        (Array.isArray(ret.return_line_items) ? ret.return_line_items : []).forEach((rl, i) => {
          if (!isObj(rl)) return;
          const sourceLine = str(rl.source_line_item_uid, 128);
          const id = squareId('return', `${sqId}:${str(rl.uid, 128) ?? i}`);
          returns.set(id, {
            id, order_id: squareId('order', source), line_id: sourceLine ? squareId('line', `${source}:${sourceLine}`) : null,
            amount: toUnits(returnMinor(rl), currencyOf(rl.total_money) ?? currency), quantity: sourceLine ? qty(rl.quantity) : 0,
          });
        });
      }
    }

    // The sale. An open ticket or invoice not paid yet is not a sale; a sale paid and waiting to go out is.
    const items = (Array.isArray(o.line_items) ? o.line_items : []).filter(isObj);
    if (!items.length) continue;
    const due = minorOf(o.net_amount_due_money);
    if (o.state === 'OPEN' && due > 0) continue;
    const status: SquareOrderStatus = o.state === 'CANCELED' ? 'voided' : 'paid';
    const orderId = squareId('order', sqId);
    let total = 0;
    items.forEach((li, i) => {
      const minor = lineMinor(li);
      total += minor;
      const quantity = qty(li.quantity);
      const name = str(li.name, 160);
      const variation = str(li.variation_name, 120);
      const description = name ? (variation && !/^regular$/i.test(variation) && !name.includes(variation) ? `${name}, ${variation}` : name) : li.item_type === 'CUSTOM_AMOUNT' ? 'Custom amount' : variation ?? 'Item';
      const id = squareId('line', `${sqId}:${str(li.uid, 128) ?? i}`);
      lines.set(id, {
        id, order_id: orderId, description, quantity,
        unit_price: toUnits(minorOf(li.base_price_money), currency), gross: toUnits(minor, currency),
        product_id: typeof li.catalog_object_id === 'string' ? squareId('variation', li.catalog_object_id) : null, currency,
      });
    });
    const { fulfillment, shipBy, kind } = fulfillmentOf(o, tz);
    const date = localDate(o.closed_at ?? o.created_at, tz);
    if (!date) continue;
    orders.set(orderId, {
      external_id: sqId, id: orderId,
      order_number: str(o.reference_id, 40) ?? sqId.slice(0, 8).toUpperCase(),
      order_date: date, channel: channelOf(o, location, multi, kind), ship_by_date: shipBy, fulfillment, status,
      gross: toUnits(total, currency), client_id: typeof o.customer_id === 'string' ? squareId('customer', o.customer_id) : null, currency,
      updated_at: str(o.updated_at, 40) ?? str(o.created_at, 40) ?? '',
    });
  }
  return { orders: [...orders.values()], lines: [...lines.values()].filter((l) => orders.has(l.order_id)), returns: [...returns.values()] };
}

/**
 * Stock at each location, per variation: what is in stock now and, where Square has a low-stock alert set, the point it
 * should be reordered at (else none). Shops with more than one location see the location in the name.
 */
export function mapStock(raw: readonly unknown[], catalog: ReadonlyMap<string, VariationInfo>, locations: readonly SquareLocation[], settingsOnly = true): SquareStockRow[] {
  const byLocation = new Map(locations.map((l) => [l.id, l]));
  const multi = locations.length > 1;
  const out = new Map<string, SquareStockRow>();
  const counted = new Set<string>();
  const nameAt = (base: string | null, location: string) => (base && multi && byLocation.get(location) ? `${base} (${byLocation.get(location)!.name})` : base);
  const reorderAt = (info: VariationInfo | undefined, location: string): number | null | undefined => (info ? (info.overrides.has(location) ? info.overrides.get(location)! : info.alert) : undefined);
  for (const c of raw) {
    if (!isObj(c) || c.state !== 'IN_STOCK' || typeof c.catalog_object_id !== 'string' || typeof c.location_id !== 'string') continue;
    if (c.catalog_object_type !== undefined && c.catalog_object_type !== 'ITEM_VARIATION') continue;
    const info = catalog.get(c.catalog_object_id);
    const id = squareId('stock', `${c.catalog_object_id}:${c.location_id}`);
    counted.add(`${c.catalog_object_id}:${c.location_id}`);
    const reorder = reorderAt(info, c.location_id);
    out.set(id, {
      id, product_id: squareId('variation', c.catalog_object_id), name: nameAt(info?.product.name ?? null, c.location_id), sku: info?.product.sku ?? null,
      quantity: qty(c.quantity), ...(reorder === undefined ? {} : { reorder_point: reorder }), currency: info?.product.currency ?? byLocation.get(c.location_id)?.currency ?? 'USD',
    });
  }
  // A variation whose settings changed (a new reorder point) while its count did not: update what is kept, add nothing.
  // The first sync reads every count, so it has none of these.
  if (!settingsOnly) return [...out.values()];
  for (const [vid, info] of catalog) {
    for (const l of locations) {
      if (counted.has(`${vid}:${l.id}`)) continue;
      const id = squareId('stock', `${vid}:${l.id}`);
      out.set(id, { id, product_id: info.product.id, name: nameAt(info.product.name, l.id), sku: info.product.sku, quantity: null, reorder_point: reorderAt(info, l.id) ?? null, currency: info.product.currency });
    }
  }
  return [...out.values()];
}

/** Everything a pull brought back, as rows for the owner's store. */
export function mapSquare(raw: SquareRaw, opts: { full: boolean; syncedAt: string }): SquareBatch {
  const { locations, merchant } = mapLocations(raw.locations);
  const catalog = mapCatalog(raw.catalog, locations[0]?.currency ?? 'USD');
  const { orders, lines, returns } = mapOrders(raw.orders, locations);
  return {
    merchant, full: opts.full, syncedAt: opts.syncedAt, locations,
    clients: mapCustomers(raw.customers),
    products: [...catalog.values()].map((v) => v.product),
    orders, lines, returns,
    stock: mapStock(raw.counts, catalog, locations, !opts.full),
  };
}

/** "synced just now", "synced 2 min ago", "synced 3 h ago", "synced Nov 3". */
export function freshness(syncedAt: string | null, now: Date = new Date()): string {
  const at = syncedAt ? Date.parse(syncedAt) : NaN;
  if (Number.isNaN(at)) return 'not synced yet';
  const min = Math.floor((now.getTime() - at) / 60_000);
  if (min < 1) return 'synced just now';
  if (min < 60) return `synced ${min} min ago`;
  if (min < 24 * 60) return `synced ${Math.floor(min / 60)} h ago`;
  return `synced ${new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
}
