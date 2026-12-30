/**
 * Four sample businesses beside Plumbline (owner, 2026-11-12: a montage of five owners): a food truck, a candle and
 * ceramics studio that sells online and at markets, a two-bay garage and a neighborhood hardware and gift shop. They are
 * kept in the same contract and store as an owner's own records (products, sales and their lines, inventory with reorder
 * points, customers, work orders), so every answer reads them with the same SQL it reads a real business with.
 *
 * Like Plumbline: every date is placed around `now`, the same `now` always gives the same business, and nothing here is
 * ever written into an owner's own store. Sales are ticket by ticket, as a point of sale records them; today has only the
 * part of the day that has gone by.
 */
import type { LocalStore } from '../../data/local-store';
import { insertRows, mulberry32, ymd, type Row, type SampleTables } from './plumbline';

export type GeneralSampleId =
  | 'rosas-cocina' | 'kiln-and-wick' | 'dantes-auto' | 'main-street-goods'
  // Businesses that work by appointment, and one that bills its clients (owner, 2026-11-16: "more universal for all businesses").
  | 'fern-and-finch' | 'harbor-physio' | 'northside-yoga' | 'tidy-nest' | 'slate-studio';

export interface SampleInfo { readonly id: string; readonly name: string; readonly kind: string }

export const GENERAL_SAMPLES: Readonly<Record<GeneralSampleId, SampleInfo>> = {
  'rosas-cocina': { id: 'rosas-cocina', name: "Rosa's Cocina", kind: 'Food truck' },
  'kiln-and-wick': { id: 'kiln-and-wick', name: 'Kiln & Wick', kind: 'Candles and ceramics, sold online and at markets' },
  'dantes-auto': { id: 'dantes-auto', name: "Dante's Auto", kind: 'Two-bay auto repair garage' },
  'main-street-goods': { id: 'main-street-goods', name: 'Main Street Goods', kind: 'Neighborhood hardware and gift shop' },
  'fern-and-finch': { id: 'fern-and-finch', name: 'Fern & Finch', kind: 'Hair salon with three chairs' },
  'harbor-physio': { id: 'harbor-physio', name: 'Harbor Physio', kind: 'Physical therapy clinic' },
  'northside-yoga': { id: 'northside-yoga', name: 'Northside Yoga', kind: 'Yoga studio with classes every day' },
  'tidy-nest': { id: 'tidy-nest', name: 'Tidy Nest', kind: 'Home and office cleaning, three crews' },
  'slate-studio': { id: 'slate-studio', name: 'Slate Studio', kind: 'Brand and web design studio' },
};

/** The four shops of the montage: the samples that keep stock and sell it over a counter, a window or a web store. */
export const SHOP_SAMPLE_IDS = ['rosas-cocina', 'kiln-and-wick', 'dantes-auto', 'main-street-goods'] as const satisfies readonly GeneralSampleId[];

/** Tables in the order they can be filled (parents first). */
export const GENERAL_TABLE_ORDER = ['clients', 'products', 'materials', 'sales_orders', 'order_lines', 'work_orders', 'appointments'] as const;

// ---------------------------------------------------------------------------------------------------------------------
// Shared machinery.

const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const cents = (n: number) => Math.round(n * 100) / 100;
const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

interface Ctx {
  readonly rand: () => number;
  readonly uuid: () => string;
  readonly org: { readonly organization_id: string };
  readonly now: Date;
  readonly today: Date;
}

function context(seed: number, now: Date, tenantId: string): Ctx {
  const rand = mulberry32(seed);
  const uuid = (): string => {
    const hex = Array.from({ length: 32 }, () => Math.floor(rand() * 16).toString(16)).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  };
  return { rand, uuid, org: { organization_id: tenantId }, now, today: startOfDay(now) };
}

/** How much of today's trading has happened by `now`, for a business open from `open` to `close` o'clock. */
const shareOfToday = (now: Date, open: number, close: number) => clamp01((now.getHours() + now.getMinutes() / 60 - open) / (close - open));

function pick<T>(rand: () => number, items: readonly T[], weight: (t: T) => number): T {
  const total = items.reduce((s, t) => s + weight(t), 0);
  let r = rand() * total;
  for (const t of items) { r -= weight(t); if (r <= 0) return t; }
  return items[items.length - 1]!;
}

const between = (rand: () => number, lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));

interface ProductDef {
  readonly key: string;
  readonly name: string;
  readonly sku: string;
  readonly category: string;
  readonly price: number;
  readonly cost: number;
  /** How often it is on a ticket, relative to the others. */
  readonly weight: number;
  /** How many of it a ticket takes. */
  readonly qty: readonly [number, number];
}

/** [name, sku, unit, on hand, reorder at, unit cost]. */
type StockDef = readonly [string, string, string, number, number, number];

interface ClientDef { readonly key: string; readonly name: string; readonly contact?: string; readonly phone: string; readonly email?: string; readonly weight: number }

interface Built {
  clients: Row[];
  products: Row[];
  materials: Row[];
  sales_orders: Row[];
  order_lines: Row[];
  work_orders: Row[];
  appointments?: Row[];
}

function base(c: Ctx, clients: readonly ClientDef[], products: readonly ProductDef[], stock: readonly StockDef[]) {
  const clientId = new Map<string, string>();
  const clientRows: Row[] = clients.map((k) => {
    const id = c.uuid();
    clientId.set(k.key, id);
    return { id, name: k.name, contact_name: k.contact ?? null, email_address: k.email ?? null, phone_number: k.phone, ...c.org };
  });
  const productId = new Map<string, string>();
  const productRows: Row[] = products.map((p) => {
    const id = c.uuid();
    productId.set(p.key, id);
    return { id, name: p.name, sku: p.sku, category: p.category, unit_price: p.price, unit_cost: p.cost, currency: 'USD', ...c.org };
  });
  const materialRows: Row[] = stock.map(([name, sku, unit, onHand, reorder, cost]) => ({
    id: c.uuid(), name, sku, unit, quantity_on_hand: onHand, unit_cost: cost, reorder_point: reorder, currency: 'USD', ...c.org,
  }));
  return { clientId, clientRows, productId, productRows, materialRows };
}

/** One sale: its order row and its lines, priced from the products. */
function sale(c: Ctx, out: Built, productId: Map<string, string>, o: {
  number: string; date: Date; channel: string; client: string | null; lines: readonly { p: ProductDef; qty: number }[];
  shipBy?: Date | null; fulfillment?: string; status?: string;
}): void {
  const id = c.uuid();
  let total = 0;
  for (const { p, qty } of o.lines) {
    const amount = cents(p.price * qty);
    total += amount;
    out.order_lines.push({ id: c.uuid(), description: p.name, quantity: qty, unit_price: p.price, line_amount: amount, order_id: id, product_id: productId.get(p.key)!, currency: 'USD', ...c.org });
  }
  out.sales_orders.push({
    id, order_number: o.number, order_date: ymd(o.date), channel: o.channel, ship_by_date: o.shipBy ? ymd(o.shipBy) : null,
    total_amount: cents(total), client_id: o.client, fulfillment: o.fulfillment ?? 'picked_up', status: o.status ?? 'paid', currency: 'USD', ...c.org,
  });
}

/** A ticket's lines: `n` different products picked by weight, each in its own usual quantity. */
function lines(c: Ctx, products: readonly ProductDef[], n: number, weight: (p: ProductDef) => number): { p: ProductDef; qty: number }[] {
  const chosen: ProductDef[] = [];
  for (let i = 0; i < n * 3 && chosen.length < n; i++) {
    const p = pick(c.rand, products, weight);
    if (!chosen.includes(p)) chosen.push(p);
  }
  return chosen.map((p) => ({ p, qty: between(c.rand, p.qty[0], p.qty[1]) }));
}

const FIRST = ['Dana', 'Marcus', 'Ana', 'Kevin', 'Priya', 'Tom', 'Grace', 'Luis', 'Jenna', 'Omar', 'Hannah', 'Eli', 'Sofia', 'Ben', 'Nora', 'Caleb', 'Maya', 'Jake', 'Lena', 'Andre', 'Rachel', 'Sam', 'Tessa', 'Victor', 'Iris', 'Wes', 'Mila', 'Owen', 'Chloe', 'Ruben', 'Hazel', 'Dev', 'Paige', 'Nico', 'Alma', 'Reggie', 'June', 'Felix', 'Bea', 'Theo'];
const LAST = ['Whitfield', 'Bell', 'Torres', 'Nguyen', 'Shah', 'Becker', 'Morales', 'Kim', 'Okafor', 'Patel', 'Brooks', 'Reyes', 'Holt', 'Larsen', 'Duarte', 'Hayes', 'Ito', 'Fischer', 'Abara', 'Lund', 'Castro', 'Pruitt', 'Varga', 'Sato', 'Monroe', 'Quinn', 'Adler', 'Bishop', 'Cruz', 'Delaney'];

/**
 * A pool of people, a few of whom come back often: the weights fall off like real repeat business, steeply for a shop's
 * regulars (`fall` near 1), gently where most buy once or twice (an online store, `fall` near 0.3).
 */
function people(c: Ctx, n: number, area: string, prefix: string, fall = 0.85): ClientDef[] {
  const used = new Set<string>();
  const out: ClientDef[] = [];
  for (let i = 0; out.length < n && i < n * 6; i++) {
    const name = `${FIRST[Math.floor(c.rand() * FIRST.length)]} ${LAST[Math.floor(c.rand() * LAST.length)]}`;
    if (used.has(name)) continue;
    used.add(name);
    const [first, last] = name.toLowerCase().split(' ');
    out.push({ key: `${prefix}${out.length}`, name, phone: `(${area}) 555-${String(1000 + Math.floor(c.rand() * 8999))}`, email: `${first}.${last}@example.com`, weight: 1 / Math.pow(out.length + 1, fall) });
  }
  return out;
}

const rowsOf = (b: Built): SampleTables => ({ ...b });

// ---------------------------------------------------------------------------------------------------------------------
// Rosa's Cocina: a taco truck, closed Mondays, open 11 to 9. Smoked brisket is new this fall and it is taking over.

const ROSA_PRODUCTS: readonly ProductDef[] = [
  { key: 'brisket-taco', name: 'Brisket Taco', sku: 'TAC-BRS', category: 'Tacos', price: 5.25, cost: 1.7, weight: 30, qty: [2, 4] },
  { key: 'pastor-taco', name: 'Al Pastor Taco', sku: 'TAC-PAS', category: 'Tacos', price: 4.5, cost: 1.05, weight: 26, qty: [2, 4] },
  { key: 'asada-taco', name: 'Carne Asada Taco', sku: 'TAC-ASA', category: 'Tacos', price: 4.75, cost: 1.4, weight: 20, qty: [2, 3] },
  { key: 'pollo-taco', name: 'Pollo Asado Taco', sku: 'TAC-POL', category: 'Tacos', price: 4.25, cost: 0.95, weight: 12, qty: [2, 3] },
  { key: 'brisket-burrito', name: 'Brisket Burrito', sku: 'BUR-BRS', category: 'Burritos', price: 14, cost: 4.4, weight: 13, qty: [1, 1] },
  { key: 'asada-burrito', name: 'Carne Asada Burrito', sku: 'BUR-ASA', category: 'Burritos', price: 13, cost: 3.9, weight: 10, qty: [1, 1] },
  { key: 'veggie-burrito', name: 'Veggie Burrito', sku: 'BUR-VEG', category: 'Burritos', price: 11.5, cost: 2.3, weight: 5, qty: [1, 1] },
  { key: 'quesabirria', name: 'Quesabirria (3)', sku: 'QBR-3', category: 'Plates', price: 15, cost: 4.6, weight: 9, qty: [1, 1] },
  { key: 'elote', name: 'Elote', sku: 'SID-ELO', category: 'Sides', price: 6, cost: 1.2, weight: 9, qty: [1, 2] },
  { key: 'chips', name: 'Chips & Salsa', sku: 'SID-CHP', category: 'Sides', price: 4, cost: 0.7, weight: 11, qty: [1, 1] },
  { key: 'horchata', name: 'Horchata', sku: 'DRK-HOR', category: 'Drinks', price: 5, cost: 0.9, weight: 18, qty: [1, 2] },
  { key: 'jamaica', name: 'Agua de Jamaica', sku: 'DRK-JAM', category: 'Drinks', price: 4.5, cost: 0.6, weight: 8, qty: [1, 2] },
  { key: 'coke', name: 'Mexican Coke', sku: 'DRK-COK', category: 'Drinks', price: 3.75, cost: 1.4, weight: 9, qty: [1, 2] },
  { key: 'churros', name: 'Churros', sku: 'DES-CHU', category: 'Desserts', price: 5.5, cost: 1.1, weight: 6, qty: [1, 1] },
];

const ROSA_STOCK: readonly StockDef[] = [
  ['Brisket, packer cut', 'MEAT-BRS', 'lb', 12, 40, 5.85],
  ['Pork shoulder', 'MEAT-PRK', 'lb', 46, 30, 2.95],
  ['Skirt steak', 'MEAT-SKT', 'lb', 34, 30, 9.4],
  ['Chicken thighs', 'MEAT-CHK', 'lb', 14, 25, 2.4],
  ['Corn tortillas', 'TORT-CRN', 'case', 1, 3, 38],
  ['Flour tortillas, 14 in', 'TORT-FLR', 'case', 3, 2, 42],
  ['Oaxaca cheese', 'DAIRY-OAX', 'lb', 15, 10, 6.1],
  ['Cotija', 'DAIRY-COT', 'lb', 8, 5, 7.25],
  ['Rice', 'DRY-RCE', 'lb', 50, 25, 0.85],
  ['Pinto beans', 'DRY-PNT', 'lb', 40, 25, 1.1],
  ['Limes', 'PROD-LIM', 'case', 2, 1, 34],
  ['Horchata base', 'BEV-HOR', 'gal', 4, 6, 11.5],
  ['Hibiscus flowers', 'BEV-JAM', 'lb', 5, 3, 9.8],
  ['Propane, 30 lb tank', 'FUEL-PRO', 'tank', 1, 2, 32],
  ['To-go clamshells', 'PKG-CLM', 'case', 4, 3, 46],
  ['16 oz cups', 'PKG-CUP', 'case', 3, 2, 58],
];

const ROSA_CATERING: readonly ClientDef[] = [
  { key: 'brightline', name: 'Brightline Brewing Co.', contact: 'Josh Amari', phone: '(512) 555-0182', email: 'events@brightline.example.com', weight: 5 },
  { key: 'harlow', name: 'Harlow Tech', contact: 'Mina Cole', phone: '(512) 555-0147', email: 'office@harlow.example.com', weight: 3 },
  { key: 'stmarks', name: "St. Mark's Parish", contact: 'Father Ruiz', phone: '(512) 555-0121', email: 'hall@stmarks.example.com', weight: 2 },
  { key: 'littleleague', name: 'Eastside Little League', contact: 'Carla Boone', phone: '(512) 555-0166', email: 'board@eastsidell.example.com', weight: 1.5 },
  { key: 'mesaverde', name: 'Mesa Verde Apartments', contact: 'Lyle Dorsey', phone: '(512) 555-0195', email: 'leasing@mesaverde.example.com', weight: 1 },
];

export function rosasRows(now: Date, tenantId: string): SampleTables {
  const c = context(0x7a3c01, now, tenantId);
  const regulars = people(c, 36, '512', 'reg');
  const { clientId, clientRows, productId, productRows, materialRows } = base(c, [...ROSA_CATERING, ...regulars], ROSA_PRODUCTS, ROSA_STOCK);
  const out: Built = { clients: clientRows, products: productRows, materials: materialRows, sales_orders: [], order_lines: [], work_orders: [] };
  // Tickets per open day, Sunday first; Monday the truck is closed.
  const PER_DAY = [92, 0, 70, 78, 88, 122, 130];
  let n = 1;
  for (let back = 100; back >= 0; back--) {
    const date = addDays(c.today, -back);
    const dow = date.getDay();
    const share = back === 0 ? shareOfToday(now, 11, 21) : 1;
    // Busier every month since the brisket went on: about a tenth more a month.
    const growth = 1 - 0.0035 * back;
    const tickets = Math.round(PER_DAY[dow]! * growth * share * (0.94 + c.rand() * 0.12));
    // Brisket went on the menu in late summer and has been the hit since.
    const weight = (p: ProductDef) => (p.key.startsWith('brisket') ? p.weight * (back > 70 ? 0.35 : back > 35 ? 0.85 : 1.15) : p.weight);
    for (let t = 0; t < tickets; t++) {
      const loyal = c.rand() < 0.07 ? clientId.get(pick(c.rand, regulars, (r) => r.weight).key)! : null;
      sale(c, out, productId, { number: `R-${String(n++).padStart(5, '0')}`, date, channel: 'truck', client: loyal, lines: lines(c, ROSA_PRODUCTS, between(c.rand, 1, 3), weight) });
    }
    // Catering: a taco bar a couple of times a week, booked by the same few customers.
    if (dow !== 1 && share >= 1 && c.rand() < 0.3) {
      const who = pick(c.rand, ROSA_CATERING, (r) => r.weight);
      const heads = between(c.rand, 25, 70);
      const byKey = (k: string) => ROSA_PRODUCTS.find((p) => p.key === k)!;
      sale(c, out, productId, {
        number: `C-${String(n++).padStart(5, '0')}`, date, channel: 'catering', client: clientId.get(who.key)!,
        lines: [{ p: byKey('brisket-taco'), qty: heads }, { p: byKey('pastor-taco'), qty: heads }, { p: byKey('chips'), qty: Math.ceil(heads / 4) }, { p: byKey('horchata'), qty: Math.ceil(heads / 2) }],
      });
    }
  }
  return rowsOf(out);
}

// ---------------------------------------------------------------------------------------------------------------------
// Kiln & Wick: candles and stoneware made in a small studio. Online orders ship the next day (never on Sunday), the
// studio sells at the Saturday market, and three gift shops buy wholesale.

const KILN_PRODUCTS: readonly ProductDef[] = [
  { key: 'cedar', name: 'Cedar & Smoke Candle, 8 oz', sku: 'CDL-CED-8', category: 'Candles', price: 28, cost: 6.9, weight: 18, qty: [1, 2] },
  { key: 'fig', name: 'Fig Leaf Candle, 8 oz', sku: 'CDL-FIG-8', category: 'Candles', price: 28, cost: 6.9, weight: 14, qty: [1, 2] },
  { key: 'seasalt', name: 'Sea Salt & Sage Candle, 12 oz', sku: 'CDL-SSG-12', category: 'Candles', price: 36, cost: 8.8, weight: 11, qty: [1, 2] },
  { key: 'balsam', name: 'Balsam & Ember Candle, 12 oz', sku: 'CDL-BAL-12', category: 'Candles', price: 36, cost: 8.8, weight: 12, qty: [1, 2] },
  { key: 'tin', name: 'Travel Tin Candle', sku: 'CDL-TIN', category: 'Candles', price: 16, cost: 3.6, weight: 10, qty: [1, 3] },
  { key: 'melts', name: 'Wax Melts, 6 pack', sku: 'WAX-MLT-6', category: 'Candles', price: 12, cost: 2.4, weight: 7, qty: [1, 2] },
  { key: 'mug', name: 'Speckled Mug', sku: 'CER-MUG', category: 'Ceramics', price: 34, cost: 9.5, weight: 12, qty: [1, 2] },
  { key: 'vase', name: 'Bud Vase', sku: 'CER-VAS', category: 'Ceramics', price: 42, cost: 11, weight: 6, qty: [1, 1] },
  { key: 'dish', name: 'Ring Dish', sku: 'CER-DSH', category: 'Ceramics', price: 22, cost: 5.5, weight: 8, qty: [1, 2] },
  { key: 'planter', name: 'Small Planter', sku: 'CER-PLT', category: 'Ceramics', price: 38, cost: 10, weight: 5, qty: [1, 1] },
  { key: 'pourover', name: 'Pour-Over Set', sku: 'CER-POS', category: 'Ceramics', price: 68, cost: 19, weight: 3, qty: [1, 1] },
  { key: 'giftset', name: 'Gift Set: Candle & Mug', sku: 'GFT-CM', category: 'Gift sets', price: 58, cost: 16, weight: 6, qty: [1, 1] },
];

const KILN_STOCK: readonly StockDef[] = [
  ['Soy wax', 'WAX-SOY', 'lb', 38, 100, 2.1],
  ['Cotton wicks, CD-12', 'WCK-CD12', 'box', 1, 3, 14],
  ['Amber jars, 8 oz', 'JAR-AMB-8', 'case', 2, 4, 31],
  ['Amber jars, 12 oz', 'JAR-AMB-12', 'case', 5, 3, 24],
  ['Fragrance oil, Cedar & Smoke', 'FRG-CED', 'bottle', 3, 2, 29],
  ['Fragrance oil, Fig Leaf', 'FRG-FIG', 'bottle', 1, 2, 29],
  ['Fragrance oil, Balsam', 'FRG-BAL', 'bottle', 4, 2, 29],
  ['Stoneware clay, speckled', 'CLY-SPK', 'box', 2, 4, 28],
  ['Speckled white glaze', 'GLZ-SPW', 'pint', 4, 2, 19],
  ['Shipping boxes, small', 'SHP-SM', 'each', 140, 100, 0.62],
  ['Shipping boxes, medium', 'SHP-MD', 'each', 46, 60, 0.95],
  ['Kraft tissue', 'SHP-TIS', 'ream', 3, 1, 12],
  ['Tin lids', 'TIN-LID', 'case', 2, 1, 18],
];

const KILN_SHOPS: readonly ClientDef[] = [
  { key: 'fern', name: 'Fern & Fable Gift Shop', contact: 'Ivy Marsh', phone: '(503) 555-0139', email: 'orders@fernandfable.example.com', weight: 3 },
  { key: 'holloway', name: 'Holloway Home Goods', contact: 'Dean Holloway', phone: '(503) 555-0171', email: 'buying@holloway.example.com', weight: 2 },
  { key: 'tinroof', name: 'The Tin Roof Market', contact: 'Sasha Park', phone: '(503) 555-0108', email: 'hello@tinroof.example.com', weight: 1.5 },
];

export function kilnRows(now: Date, tenantId: string): SampleTables {
  const c = context(0x41c0de, now, tenantId);
  const buyers = people(c, 260, '503', 'buy', 0.3);
  const { clientId, clientRows, productId, productRows, materialRows } = base(c, [...KILN_SHOPS, ...buyers], KILN_PRODUCTS, KILN_STOCK);
  const out: Built = { clients: clientRows, products: productRows, materials: materialRows, sales_orders: [], order_lines: [], work_orders: [] };
  /** The next day the studio ships on (Monday to Saturday). */
  const shipDay = (d: Date) => { let s = addDays(d, 1); if (s.getDay() === 0) s = addDays(s, 1); return s; };
  const today = c.today;
  const lastShip = (() => { let s = addDays(today, -1); if (s.getDay() === 0) s = addDays(s, -1); return s; })();
  const fulfilled = (shipBy: Date): string => {
    const days = Math.round((today.getTime() - shipBy.getTime()) / 86_400_000);
    return days > 4 ? 'delivered' : days > 0 ? 'shipped' : 'unfulfilled';
  };
  // Online orders a day, Sunday first: Monday catches the weekend's browsing.
  const PER_DAY = [8, 12, 9, 9, 10, 11, 9];
  let n = 1041;
  for (let back = 110; back >= 0; back--) {
    const date = addDays(today, -back);
    const dow = date.getDay();
    const share = back === 0 ? clamp01((now.getHours() + now.getMinutes() / 60) / 24) : 1;
    // Holiday shopping builds through the autumn.
    const growth = 1 - 0.0045 * back;
    // The holiday candle takes off as the season comes in.
    const weight = (p: ProductDef) => (p.key === 'balsam' ? p.weight * (back > 45 ? 0.3 : back > 20 ? 1 : 1.9) : p.key === 'giftset' ? p.weight * (back > 30 ? 0.6 : 1.5) : p.weight);
    const online = Math.round(PER_DAY[dow]! * growth * share * (0.85 + c.rand() * 0.3));
    for (let t = 0; t < online; t++) {
      const shipBy = shipDay(date);
      sale(c, out, productId, {
        number: `#${n++}`, date, channel: 'online', client: clientId.get(pick(c.rand, buyers, (b) => b.weight).key)!,
        lines: lines(c, KILN_PRODUCTS, between(c.rand, 1, 3), weight), shipBy, fulfillment: fulfilled(shipBy),
      });
    }
    // Saturday market, in person.
    if (dow === 6 && share >= 1) {
      for (let t = 0, k = between(c.rand, 26, 42); t < k; t++) {
        sale(c, out, productId, { number: `M-${n++}`, date, channel: 'market', client: null, lines: lines(c, KILN_PRODUCTS, between(c.rand, 1, 2), weight) });
      }
    }
    // A gift shop restocks every week or two: net 30, so the last month's are still open.
    if (back % 9 === 4) {
      const shop = KILN_SHOPS[(back / 9) % KILN_SHOPS.length | 0]!;
      const shipBy = back === 4 ? today : addDays(date, 3);
      const restock = ['cedar', 'fig', 'seasalt', 'balsam', 'tin', 'mug'].map((k) => ({ p: KILN_PRODUCTS.find((p) => p.key === k)!, qty: between(c.rand, 6, 12) }));
      sale(c, out, productId, {
        number: `W-${n++}`, date, channel: 'wholesale', client: clientId.get(shop.key)!, lines: restock.map((l) => ({ ...l, p: { ...l.p, price: cents(l.p.price * 0.5) } })),
        shipBy, fulfillment: back === 4 ? 'unfulfilled' : fulfilled(shipBy), status: back <= 30 ? 'open' : 'paid',
      });
    }
  }
  // What ships today: about two in five are boxed already. Two of the last shipping day's are still waiting: late.
  const due = out.sales_orders.filter((o) => o.ship_by_date === ymd(today) && o.channel === 'online');
  due.forEach((o, i) => { if (i % 5 < 2) o.fulfillment = 'packed'; });
  out.sales_orders.filter((o) => o.ship_by_date === ymd(lastShip) && o.channel === 'online').slice(-2).forEach((o) => { o.fulfillment = 'unfulfilled'; });
  return rowsOf(out);
}

// ---------------------------------------------------------------------------------------------------------------------
// Dante's Auto: a two-bay garage, Dante and Marco on the tools. Work orders are the day's board; every finished repair is
// a paid ticket with its lines.

const DANTE_PRODUCTS: readonly ProductDef[] = [
  { key: 'oil', name: 'Synthetic oil change', sku: 'SVC-OIL', category: 'Maintenance', price: 79.99, cost: 31, weight: 30, qty: [1, 1] },
  { key: 'rotate', name: 'Tire rotation', sku: 'SVC-ROT', category: 'Maintenance', price: 29.99, cost: 0, weight: 16, qty: [1, 1] },
  { key: 'brakes-full', name: 'Front brakes, pads & rotors', sku: 'SVC-BRK-F', category: 'Brakes', price: 389, cost: 150, weight: 8, qty: [1, 1] },
  { key: 'brakes-pads', name: 'Front brake pads', sku: 'SVC-BRK-P', category: 'Brakes', price: 219, cost: 72, weight: 7, qty: [1, 1] },
  { key: 'diag', name: 'Check engine diagnostic', sku: 'SVC-DIAG', category: 'Diagnostics', price: 129, cost: 0, weight: 10, qty: [1, 1] },
  { key: 'battery', name: 'Battery replacement', sku: 'SVC-BAT', category: 'Electrical', price: 219, cost: 118, weight: 6, qty: [1, 1] },
  { key: 'sixty', name: '60K mile service', sku: 'SVC-60K', category: 'Maintenance', price: 449, cost: 120, weight: 3, qty: [1, 1] },
  { key: 'coolant', name: 'Coolant flush', sku: 'SVC-CLT', category: 'Maintenance', price: 139, cost: 28, weight: 4, qty: [1, 1] },
  { key: 'align', name: 'Wheel alignment', sku: 'SVC-ALN', category: 'Tires', price: 119, cost: 0, weight: 7, qty: [1, 1] },
  { key: 'cabin', name: 'Cabin air filter', sku: 'PRT-CAB', category: 'Parts', price: 49, cost: 12, weight: 8, qty: [1, 1] },
  { key: 'wipers', name: 'Wiper blades, pair', sku: 'PRT-WIP', category: 'Parts', price: 39, cost: 14, weight: 7, qty: [1, 1] },
  { key: 'labor', name: 'Labor', sku: 'LAB-HR', category: 'Labor', price: 135, cost: 0, weight: 9, qty: [1, 3] },
];

const DANTE_STOCK: readonly StockDef[] = [
  ['5W-30 synthetic oil', 'OIL-530', 'qt', 22, 36, 6.25],
  ['0W-20 synthetic oil', 'OIL-020', 'qt', 48, 36, 6.4],
  ['Oil filter PH7317', 'FLT-7317', 'each', 4, 6, 4.9],
  ['Oil filter PH3614', 'FLT-3614', 'each', 9, 6, 4.9],
  ['Cabin air filter, Honda', 'FLT-CAB-H', 'each', 0, 2, 11.8],
  ['Ceramic brake pads, front', 'BRK-PAD-F', 'set', 1, 2, 46],
  ['Brake rotors, front', 'BRK-ROT-F', 'pair', 2, 2, 88],
  ['Wiper blades, 22 in', 'WIP-22', 'each', 7, 4, 7.2],
  ['Coolant, 50/50', 'FLD-CLT', 'gal', 3, 4, 14.5],
  ['Brake fluid, DOT 3', 'FLD-BRK', 'qt', 6, 3, 8.9],
  ['Spark plugs, iridium', 'IGN-IRD', 'each', 12, 8, 9.75],
  ['Shop towels', 'SHP-TWL', 'box', 1, 1, 22],
];

/** The board today: [number, vehicle, concern, bay, tech, status, days opened ago, promised in days, estimate, customer]. */
const DANTE_BOARD: readonly (readonly [string, string, string, string | null, string | null, string, number, number | null, number, string])[] = [
  ['WO-2291', '2019 Chevy Silverado 1500', 'Front brakes grinding: pads and rotors', 'Bay 1', 'Dante', 'in_bay', 0, 0, 389, 'ruiz'],
  ['WO-2292', '2014 Honda Civic', 'Check engine light, misfire on cylinder 3', 'Bay 2', 'Marco', 'in_bay', 0, 0, 129, 'shah'],
  ['WO-2289', '2016 Honda CR-V', '60K service, cabin filter and wipers', null, 'Dante', 'ready', 1, 0, 486.2, 'lee'],
  ['WO-2287', '2012 Ford F-150', 'Water pump leaking: pump and thermostat, part due tomorrow', null, 'Marco', 'waiting_parts', 2, 1, 612, 'whitman'],
  ['WO-2293', '2018 Toyota Camry', 'Oil change and tire rotation', null, null, 'waiting', 0, 0, 109.98, 'cole'],
  ['WO-2294', '2021 Subaru Outback', 'Pulling right: alignment, 2 pm drop-off', null, null, 'scheduled', 0, 0, 119, 'hartley'],
  ['WO-2288', '2015 Nissan Altima', 'Battery and terminals', null, 'Marco', 'picked_up', 1, 0, 219, 'brooks'],
  ['WO-2286', '2017 Jeep Wrangler', 'Coolant flush', null, 'Dante', 'picked_up', 2, 1, 139, 'okafor'],
];

const DANTE_NAMED: readonly ClientDef[] = [
  { key: 'lee', name: 'Margaret Lee', phone: '(702) 555-0134', email: 'mlee@example.com', weight: 0.6 },
  { key: 'ruiz', name: 'Tony Ruiz', phone: '(702) 555-0177', email: 'truiz@example.com', weight: 0.7 },
  { key: 'shah', name: 'Priya Shah', phone: '(702) 555-0156', email: 'priya.shah@example.com', weight: 0.4 },
  { key: 'whitman', name: 'Gary Whitman', phone: '(702) 555-0119', email: 'gwhitman@example.com', weight: 0.6 },
  { key: 'cole', name: 'Jasmine Cole', phone: '(702) 555-0190', email: 'jcole@example.com', weight: 0.4 },
  { key: 'hartley', name: 'Ben Hartley', phone: '(702) 555-0143', email: 'ben.hartley@example.com', weight: 0.3 },
  { key: 'brooks', name: 'Eli Brooks', phone: '(702) 555-0128', email: 'eli.brooks@example.com', weight: 0.3 },
  { key: 'okafor', name: 'Grace Okafor', phone: '(702) 555-0161', email: 'grace.okafor@example.com', weight: 0.3 },
  { key: 'desert', name: 'Desert Sun Plumbing (fleet)', contact: 'Rita Gomez', phone: '(702) 555-0102', email: 'fleet@desertsun.example.com', weight: 1.6 },
];

export function dantesRows(now: Date, tenantId: string): SampleTables {
  const c = context(0xda7e5, now, tenantId);
  const regulars = people(c, 140, '702', 'cust', 0.45).filter((p) => !DANTE_NAMED.some((d) => d.name === p.name));
  const all = [...DANTE_NAMED, ...regulars];
  const { clientId, clientRows, productId, productRows, materialRows } = base(c, all, DANTE_PRODUCTS, DANTE_STOCK);
  const out: Built = { clients: clientRows, products: productRows, materials: materialRows, sales_orders: [], order_lines: [], work_orders: [] };
  // Finished repairs a day, Sunday first: closed Sundays, a short Saturday.
  const PER_DAY = [0, 9, 8, 8, 9, 10, 5];
  let n = 5120;
  for (let back = 100; back >= 1; back--) {
    const date = addDays(c.today, -back);
    const tickets = Math.round(PER_DAY[date.getDay()]! * (0.85 + c.rand() * 0.3));
    for (let t = 0; t < tickets; t++) {
      const who = pick(c.rand, all, (p) => p.weight);
      sale(c, out, productId, { number: `INV-${n++}`, date, channel: 'shop', client: clientId.get(who.key)!, lines: lines(c, DANTE_PRODUCTS, between(c.rand, 1, 3), (p) => p.weight) });
    }
  }
  for (const [number, subject, concern, bay, tech, status, opened, promised, estimate, who] of DANTE_BOARD) {
    out.work_orders.push({
      id: c.uuid(), work_order_number: number, subject, concern, bay, technician: tech, opened_date: ymd(addDays(c.today, -opened)),
      promised_date: promised === null ? null : ymd(addDays(c.today, promised)), estimate_amount: estimate, client_id: clientId.get(who)!, status, currency: 'USD', ...c.org,
    });
  }
  return rowsOf(out);
}

// ---------------------------------------------------------------------------------------------------------------------
// Main Street Goods: hardware and gifts on the corner, open every day. November: furnace filters and ice melt are moving.

const SHOP_PRODUCTS: readonly ProductDef[] = [
  { key: 'filter1625', name: 'Furnace filter 16x25x1', sku: 'HVF-1625', category: 'Hardware', price: 12.99, cost: 5.2, weight: 7, qty: [1, 2] },
  { key: 'filter2025', name: 'Furnace filter 20x25x1', sku: 'HVF-2025', category: 'Hardware', price: 13.99, cost: 5.6, weight: 5, qty: [1, 2] },
  { key: 'icemelt', name: 'Ice melt, 20 lb', sku: 'SNW-ICE20', category: 'Seasonal', price: 16.99, cost: 7.4, weight: 5, qty: [1, 2] },
  { key: 'shovel', name: 'Snow shovel, 24 in', sku: 'SNW-SHV24', category: 'Seasonal', price: 29.99, cost: 13, weight: 2, qty: [1, 1] },
  { key: 'weather', name: 'Weatherstrip foam tape', sku: 'HWD-WST', category: 'Hardware', price: 7.49, cost: 2.6, weight: 4, qty: [1, 3] },
  { key: 'led', name: 'LED bulbs, A19 4-pack', sku: 'ELC-A19-4', category: 'Hardware', price: 11.99, cost: 4.8, weight: 9, qty: [1, 2] },
  { key: 'tape', name: "Painter's tape, 1.5 in", sku: 'PNT-TAPE', category: 'Hardware', price: 6.49, cost: 2.2, weight: 7, qty: [1, 3] },
  { key: 'duct', name: 'Duct tape', sku: 'HWD-DUCT', category: 'Hardware', price: 7.49, cost: 2.7, weight: 6, qty: [1, 2] },
  { key: 'cord', name: 'Extension cord, 25 ft', sku: 'ELC-CRD25', category: 'Hardware', price: 18.99, cost: 7.9, weight: 4, qty: [1, 1] },
  { key: 'wd40', name: 'WD-40, 12 oz', sku: 'HWD-WD40', category: 'Hardware', price: 6.99, cost: 3.1, weight: 5, qty: [1, 2] },
  { key: 'keys', name: 'Key cut', sku: 'SVC-KEY', category: 'Services', price: 3.5, cost: 0.6, weight: 9, qty: [1, 3] },
  { key: 'roller', name: 'Paint roller kit', sku: 'PNT-ROLL', category: 'Hardware', price: 14.99, cost: 6, weight: 3, qty: [1, 1] },
  { key: 'honey', name: 'Local honey, 12 oz', sku: 'GFT-HNY', category: 'Gifts', price: 12, cost: 6.5, weight: 5, qty: [1, 2] },
  { key: 'candle', name: 'Soy candle, Balsam', sku: 'GFT-CDL', category: 'Gifts', price: 22, cost: 9, weight: 4, qty: [1, 2] },
  { key: 'cocoa', name: 'Hot cocoa mix', sku: 'GFT-COC', category: 'Gifts', price: 9, cost: 3.8, weight: 4, qty: [1, 2] },
  { key: 'puzzle', name: 'Puzzle, 1000 pieces', sku: 'GFT-PZL', category: 'Gifts', price: 24, cost: 11, weight: 3, qty: [1, 1] },
  { key: 'card', name: 'Greeting card', sku: 'GFT-CRD', category: 'Gifts', price: 5.5, cost: 1.9, weight: 8, qty: [1, 3] },
  { key: 'towels', name: 'Kitchen towel set', sku: 'GFT-TWL', category: 'Gifts', price: 18, cost: 7, weight: 3, qty: [1, 1] },
  { key: 'seeds', name: 'Seed packet', sku: 'GDN-SEED', category: 'Garden', price: 3.49, cost: 1.1, weight: 4, qty: [1, 4] },
  { key: 'potting', name: 'Potting mix, 8 qt', sku: 'GDN-POT8', category: 'Garden', price: 8.99, cost: 3.9, weight: 2, qty: [1, 2] },
];

const SHOP_STOCK: readonly StockDef[] = [
  ['Ice melt, 20 lb', 'SNW-ICE20', 'bag', 6, 20, 7.4],
  ['Furnace filter 16x25x1', 'HVF-1625', 'each', 4, 12, 5.2],
  ['Furnace filter 20x25x1', 'HVF-2025', 'each', 9, 12, 5.6],
  ['Snow shovel, 24 in', 'SNW-SHV24', 'each', 3, 4, 13],
  ['Weatherstrip foam tape', 'HWD-WST', 'roll', 3, 8, 2.6],
  ['WD-40, 12 oz', 'HWD-WD40', 'can', 2, 6, 3.1],
  ['LED bulbs, A19 4-pack', 'ELC-A19-4', 'pack', 15, 12, 4.8],
  ["Painter's tape, 1.5 in", 'PNT-TAPE', 'roll', 22, 12, 2.2],
  ['Duct tape', 'HWD-DUCT', 'roll', 14, 10, 2.7],
  ['Extension cord, 25 ft', 'ELC-CRD25', 'each', 5, 4, 7.9],
  ['Local honey, 12 oz', 'GFT-HNY', 'jar', 8, 6, 6.5],
  ['Soy candle, Balsam', 'GFT-CDL', 'each', 4, 6, 9],
  ['Hot cocoa mix', 'GFT-COC', 'tin', 12, 8, 3.8],
  ['Puzzle, 1000 pieces', 'GFT-PZL', 'each', 7, 4, 11],
  ['Greeting card', 'GFT-CRD', 'each', 140, 60, 1.9],
  ['Seed packets, assorted', 'GDN-SEED', 'case', 1, 2, 38],
  ['Potting mix, 8 qt', 'GDN-POT8', 'bag', 18, 10, 3.9],
];

const SHOP_ACCOUNTS: readonly ClientDef[] = [
  { key: 'haverford', name: 'Haverford Property Management', contact: 'Leah Haverford', phone: '(614) 555-0115', email: 'maintenance@haverford.example.com', weight: 6 },
  { key: 'greenway', name: 'Greenway Landscaping', contact: 'Pete Alvarez', phone: '(614) 555-0153', email: 'office@greenway.example.com', weight: 4 },
  { key: 'stbrendan', name: "St. Brendan's School", contact: 'Sister Anne', phone: '(614) 555-0181', email: 'facilities@stbrendan.example.com', weight: 2.5 },
  { key: 'bobk', name: 'Bob Kowalczyk', phone: '(614) 555-0126', email: 'bobk.handyman@example.com', weight: 3 },
  { key: 'ellen', name: 'Ellen Whitaker', phone: '(614) 555-0168', email: 'ellen.whitaker@example.com', weight: 2 },
];

const WINTER = new Set(['filter1625', 'filter2025', 'icemelt', 'shovel', 'weather', 'cocoa']);

export function mainStreetRows(now: Date, tenantId: string): SampleTables {
  const c = context(0x5a1e5, now, tenantId);
  const members = people(c, 60, '614', 'mem');
  const { clientId, clientRows, productId, productRows, materialRows } = base(c, [...SHOP_ACCOUNTS, ...members], SHOP_PRODUCTS, SHOP_STOCK);
  const out: Built = { clients: clientRows, products: productRows, materials: materialRows, sales_orders: [], order_lines: [], work_orders: [] };
  // Sales a day, Sunday first (Sunday is short).
  const PER_DAY = [42, 64, 60, 62, 66, 78, 92];
  let n = 30411;
  for (let back = 110; back >= 0; back--) {
    const date = addDays(c.today, -back);
    const share = back === 0 ? shareOfToday(now, 8, 19) : 1;
    const growth = 1 - 0.0025 * back;
    // Winter comes in through November: the cold-weather lines climb over the last two months.
    const winter = 1 + 4 * clamp01((70 - back) / 70);
    const weight = (p: ProductDef) => (WINTER.has(p.key) ? p.weight * winter * (p.key === 'filter1625' ? 1.3 : 1) : p.weight);
    const tickets = Math.round(PER_DAY[date.getDay()]! * growth * share * (0.88 + c.rand() * 0.24));
    for (let t = 0; t < tickets; t++) {
      const r = c.rand();
      const who = r < 0.025 ? clientId.get(pick(c.rand, SHOP_ACCOUNTS, (a) => a.weight).key)! : r < 0.11 ? clientId.get(pick(c.rand, members, (m) => m.weight).key)! : null;
      // A house account buys in bulk.
      const many = r < 0.025 ? 2 : 1;
      sale(c, out, productId, { number: `${n++}`, date, channel: 'counter', client: who, lines: lines(c, SHOP_PRODUCTS, between(c.rand, 1, 2) + (many > 1 ? 2 : 0), weight).map((l) => ({ ...l, qty: l.qty * many })) });
    }
  }
  return rowsOf(out);
}

// ---------------------------------------------------------------------------------------------------------------------
// Businesses that work by appointment (2026-11-16): a salon, a clinic, a cleaning company. The book is the day's work:
// every appointment that was kept is a paid ticket with its lines, as a chair-side register or a card reader records it.

/** A service on the menu: its ticket line, and how long it takes. */
interface ServiceDef extends ProductDef { readonly minutes: number }
/** Someone who takes appointments: what they do, and the weekdays they work (Sunday is 0). */
interface StaffDef { readonly name: string; readonly does: readonly string[]; readonly days: readonly number[] }
/** A customer billed on terms: always the same service, owed for `owedDays` after the visit. */
interface AccountDef extends ClientDef { readonly service: string; readonly owedDays: number }

interface BookedDef {
  readonly seed: number;
  readonly area: string;
  /** Where a ticket is rung up ("salon", "clinic", "homes"); an account's tickets are `accountChannel`. */
  readonly channel: string;
  readonly accountChannel?: string;
  readonly prefix: string;
  /** Opening and closing, o'clock. */
  readonly open: number;
  readonly close: number;
  readonly services: readonly ServiceDef[];
  readonly retail: readonly ProductDef[];
  readonly stock: readonly StockDef[];
  readonly staff: readonly StaffDef[];
  readonly named: readonly ClientDef[];
  readonly accounts?: readonly AccountDef[];
  readonly regulars: number;
  /** How steeply the regulars come back (see `people`). */
  readonly fall: number;
  /** How full a day's book is (0 to 1), the share who never turn up, and the share of tickets with something off the shelf. */
  readonly fill: number;
  readonly noShow: number;
  readonly addOn: number;
}

const clockOf = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const minuteOf = (now: Date) => now.getHours() * 60 + now.getMinutes();

/** How an appointment stands: past days are settled, today follows the clock, the days ahead are still only booked. */
function bookStatus(rand: () => number, back: number, start: number, end: number, nowMinute: number, noShow: number): string {
  const r = rand();
  if (back > 0) return r < noShow ? 'no_show' : r < noShow + 0.04 ? 'cancelled' : 'completed';
  if (back === 0) return end <= nowMinute ? (r < noShow ? 'no_show' : 'completed') : start <= nowMinute ? 'arrived' : r < 0.7 ? 'confirmed' : 'booked';
  return r < 0.03 ? 'cancelled' : r < 0.55 ? 'confirmed' : 'booked';
}

function bookedRows(def: BookedDef, now: Date, tenantId: string): SampleTables {
  const c = context(def.seed, now, tenantId);
  const accounts = def.accounts ?? [];
  const taken = new Set([...def.named, ...accounts].map((p) => p.name));
  const all: readonly ClientDef[] = [...def.named, ...accounts, ...people(c, def.regulars, def.area, 'cust', def.fall).filter((p) => !taken.has(p.name))];
  const { clientId, clientRows, productId, productRows, materialRows } = base(c, all, [...def.services, ...def.retail], def.stock);
  const out: Built = { clients: clientRows, products: productRows, materials: materialRows, sales_orders: [], order_lines: [], work_orders: [], appointments: [] };
  const nowMinute = minuteOf(now);
  let n = 4001;
  for (let back = 100; back >= -14; back--) {
    const date = addDays(c.today, -back);
    // The book thins out the further ahead it is: tomorrow is nearly as full as today, two weeks out is a few regulars.
    const fill = back >= 0 ? def.fill : def.fill * Math.max(0.25, 1 + back / 18);
    for (const person of def.staff) {
      if (!person.days.includes(date.getDay())) continue;
      const menu = def.services.filter((s) => person.does.includes(s.key));
      let t = def.open * 60 + (c.rand() < 0.3 ? 30 : 0);
      while (t < def.close * 60) {
        const who = pick(c.rand, all, (p) => p.weight);
        const account = accounts.find((a) => a.key === who.key);
        const s = (account && menu.find((m) => m.key === account.service)) || pick(c.rand, menu, (m) => m.weight);
        if (t + s.minutes > def.close * 60) break;
        const start = t;
        // Starts fall on the quarter hour.
        t = Math.ceil((start + s.minutes) / 15) * 15;
        // An open slot.
        if (c.rand() > fill) { t = start + 30; continue; }
        const status = bookStatus(c.rand, back, start, start + s.minutes, nowMinute, def.noShow);
        out.appointments!.push({
          id: c.uuid(), service: s.name, appointment_date: ymd(date), start_time: clockOf(start), duration_minutes: s.minutes, staff_name: person.name,
          price: s.price, notes: null, client_id: clientId.get(who.key)!, status, currency: 'USD', ...c.org,
        });
        if (status !== 'completed') continue;
        const extra = def.retail.length && c.rand() < def.addOn ? [{ p: pick(c.rand, def.retail, (p) => p.weight), qty: 1 }] : [];
        sale(c, out, productId, {
          number: `${def.prefix}-${n++}`, date, channel: account ? def.accountChannel ?? def.channel : def.channel, client: clientId.get(who.key)!,
          lines: [{ p: s, qty: 1 }, ...extra], status: account && back <= account.owedDays ? 'open' : 'paid',
        });
      }
    }
  }
  return rowsOf(out);
}

// Fern & Finch: three chairs, closed Sunday and Monday. Maria does the colour, Dev the cuts and beards, Lena both.

const FERN: BookedDef = {
  seed: 0xfe2f1c, area: '503', channel: 'salon', prefix: 'FF', open: 9, close: 18, regulars: 240, fall: 0.5, fill: 0.82, noShow: 0.03, addOn: 0.22,
  services: [
    { key: 'cut', name: 'Haircut', sku: 'SVC-CUT', category: 'Cuts', price: 65, cost: 0, weight: 30, qty: [1, 1], minutes: 45 },
    { key: 'kids', name: 'Kids cut', sku: 'SVC-KID', category: 'Cuts', price: 35, cost: 0, weight: 8, qty: [1, 1], minutes: 30 },
    { key: 'beard', name: 'Beard trim', sku: 'SVC-BRD', category: 'Cuts', price: 25, cost: 0, weight: 9, qty: [1, 1], minutes: 20 },
    { key: 'blowout', name: 'Blowout', sku: 'SVC-BLO', category: 'Styling', price: 45, cost: 0, weight: 12, qty: [1, 1], minutes: 40 },
    { key: 'updo', name: 'Event updo', sku: 'SVC-UPD', category: 'Styling', price: 150, cost: 0, weight: 2, qty: [1, 1], minutes: 75 },
    { key: 'color', name: 'Single-process color', sku: 'SVC-COL', category: 'Color', price: 120, cost: 14, weight: 14, qty: [1, 1], minutes: 90 },
    { key: 'balayage', name: 'Balayage', sku: 'SVC-BAL', category: 'Color', price: 220, cost: 26, weight: 7, qty: [1, 1], minutes: 180 },
    { key: 'gloss', name: 'Gloss & tone', sku: 'SVC-GLS', category: 'Color', price: 60, cost: 6, weight: 8, qty: [1, 1], minutes: 30 },
    { key: 'treat', name: 'Deep conditioning', sku: 'SVC-TRT', category: 'Treatments', price: 40, cost: 5, weight: 6, qty: [1, 1], minutes: 30 },
  ],
  retail: [
    { key: 'shampoo', name: 'Hydrating shampoo', sku: 'RTL-SHA', category: 'Retail', price: 28, cost: 13, weight: 10, qty: [1, 1] },
    { key: 'conditioner', name: 'Hydrating conditioner', sku: 'RTL-CON', category: 'Retail', price: 28, cost: 13, weight: 8, qty: [1, 1] },
    { key: 'oil', name: 'Finishing oil', sku: 'RTL-OIL', category: 'Retail', price: 34, cost: 15, weight: 7, qty: [1, 1] },
    { key: 'spray', name: 'Texture spray', sku: 'RTL-SPR', category: 'Retail', price: 26, cost: 11, weight: 6, qty: [1, 1] },
  ],
  stock: [
    ['Developer, 20 volume', 'COL-DEV20', 'liter', 1, 3, 9.5],
    ['Lightener powder', 'COL-LIGHT', 'tub', 1, 2, 31],
    ['Foils, pre-cut', 'COL-FOIL', 'box', 2, 3, 14],
    ['Color tubes, natural series', 'COL-TUBE-N', 'each', 22, 12, 7.4],
    ['Backbar shampoo', 'BB-SHA', 'gal', 2, 1, 38],
    ['Nitrile gloves', 'SUP-GLV', 'box', 4, 2, 11],
    ['Neck strips', 'SUP-NCK', 'pack', 6, 3, 4.2],
    ['Finishing oil, retail', 'RTL-OIL', 'each', 0, 4, 15],
    ['Hydrating shampoo, retail', 'RTL-SHA', 'each', 9, 6, 13],
    ['Texture spray, retail', 'RTL-SPR', 'each', 7, 4, 11],
  ],
  staff: [
    { name: 'Maria', does: ['color', 'balayage', 'gloss', 'treat', 'blowout', 'cut'], days: [2, 3, 4, 5, 6] },
    { name: 'Dev', does: ['cut', 'kids', 'beard'], days: [2, 3, 4, 5, 6] },
    { name: 'Lena', does: ['cut', 'blowout', 'updo', 'gloss', 'treat', 'kids'], days: [3, 4, 5, 6] },
  ],
  named: [
    { key: 'whitaker', name: 'Joan Whitaker', phone: '(503) 555-0142', email: 'joan.whitaker@example.com', weight: 1.4 },
    { key: 'amari', name: 'Leila Amari', phone: '(503) 555-0178', email: 'leila.amari@example.com', weight: 1.2 },
    { key: 'pratt', name: 'Owen Pratt', phone: '(503) 555-0116', email: 'owen.pratt@example.com', weight: 1.1 },
  ],
};

// Harbor Physio: two therapists and an assistant, weekdays. A missed session is the clinic's worry: about one in fifteen.

const HARBOR: BookedDef = {
  seed: 0x4a2b07, area: '207', channel: 'clinic', prefix: 'HP', open: 8, close: 18, regulars: 180, fall: 0.6, fill: 0.78, noShow: 0.065, addOn: 0.12,
  services: [
    { key: 'eval', name: 'Initial evaluation', sku: 'PT-EVAL', category: 'Evaluations', price: 160, cost: 0, weight: 9, qty: [1, 1], minutes: 60 },
    { key: 'follow', name: 'Follow-up session', sku: 'PT-FUP', category: 'Sessions', price: 110, cost: 0, weight: 44, qty: [1, 1], minutes: 45 },
    { key: 'massage', name: 'Sports massage', sku: 'PT-MSG', category: 'Sessions', price: 95, cost: 0, weight: 12, qty: [1, 1], minutes: 50 },
    { key: 'needling', name: 'Dry needling', sku: 'PT-DRY', category: 'Sessions', price: 70, cost: 4, weight: 9, qty: [1, 1], minutes: 30 },
    { key: 'gait', name: 'Running gait analysis', sku: 'PT-GAIT', category: 'Evaluations', price: 130, cost: 0, weight: 4, qty: [1, 1], minutes: 45 },
    { key: 'tele', name: 'Video check-in', sku: 'PT-TELE', category: 'Sessions', price: 60, cost: 0, weight: 7, qty: [1, 1], minutes: 20 },
  ],
  retail: [
    { key: 'bands', name: 'Resistance band set', sku: 'RTL-BND', category: 'Retail', price: 18, cost: 6, weight: 10, qty: [1, 1] },
    { key: 'roller', name: 'Foam roller', sku: 'RTL-ROL', category: 'Retail', price: 32, cost: 12, weight: 6, qty: [1, 1] },
    { key: 'tape', name: 'Kinesiology tape', sku: 'RTL-TAP', category: 'Retail', price: 14, cost: 5, weight: 8, qty: [1, 1] },
  ],
  stock: [
    ['Electrode pads', 'SUP-ELC', 'pack', 2, 6, 8.5],
    ['Massage lotion', 'SUP-LOT', 'gal', 1, 2, 42],
    ['Resistance band sets, retail', 'RTL-BND', 'each', 3, 8, 6],
    ['Kinesiology tape, retail', 'RTL-TAP', 'roll', 14, 10, 5],
    ['Table paper', 'SUP-PPR', 'roll', 9, 6, 6.8],
    ['Needles, 0.25 x 40 mm', 'SUP-NDL', 'box', 5, 3, 13],
    ['Disinfectant wipes', 'SUP-WIP', 'tub', 7, 4, 9],
    ['Foam rollers, retail', 'RTL-ROL', 'each', 6, 4, 12],
  ],
  staff: [
    { name: 'Dr. Okoye', does: ['eval', 'follow', 'needling', 'gait', 'tele'], days: [1, 2, 3, 4, 5] },
    { name: 'Jon', does: ['eval', 'follow', 'massage', 'gait'], days: [1, 2, 3, 4, 5] },
    { name: 'Tessa', does: ['follow', 'massage', 'tele'], days: [1, 3, 4, 5] },
  ],
  named: [
    { key: 'lindqvist', name: 'Marta Lindqvist', phone: '(207) 555-0133', email: 'marta.lindqvist@example.com', weight: 1.6 },
    { key: 'obrien', name: 'Sean O\'Brien', phone: '(207) 555-0159', email: 'sean.obrien@example.com', weight: 1.3 },
    { key: 'hale', name: 'Ruth Hale', phone: '(207) 555-0187', email: 'ruth.hale@example.com', weight: 1.2 },
  ],
};

// Tidy Nest: three crews out six days a week. Homes pay on the day; four offices are cleaned on account, net 30, and one
// of them is more than two months behind.

const TIDY: BookedDef = {
  seed: 0x71d9e5, area: '919', channel: 'homes', accountChannel: 'offices', prefix: 'TN', open: 8, close: 17, regulars: 150, fall: 0.75, fill: 0.86, noShow: 0.02, addOn: 0.3,
  services: [
    { key: 'standard', name: 'Standard clean', sku: 'CLN-STD', category: 'Homes', price: 145, cost: 9, weight: 46, qty: [1, 1], minutes: 120 },
    { key: 'deep', name: 'Deep clean', sku: 'CLN-DEEP', category: 'Homes', price: 260, cost: 16, weight: 12, qty: [1, 1], minutes: 210 },
    { key: 'moveout', name: 'Move-out clean', sku: 'CLN-MOVE', category: 'Homes', price: 340, cost: 20, weight: 5, qty: [1, 1], minutes: 270 },
    { key: 'office', name: 'Office clean', sku: 'CLN-OFF', category: 'Offices', price: 180, cost: 11, weight: 0, qty: [1, 1], minutes: 120 },
  ],
  retail: [
    { key: 'windows', name: 'Inside windows', sku: 'ADD-WIN', category: 'Add-ons', price: 60, cost: 2, weight: 8, qty: [1, 1] },
    { key: 'oven', name: 'Fridge & oven', sku: 'ADD-OVN', category: 'Add-ons', price: 55, cost: 3, weight: 10, qty: [1, 1] },
    { key: 'laundry', name: 'Laundry & linens', sku: 'ADD-LND', category: 'Add-ons', price: 35, cost: 1, weight: 7, qty: [1, 1] },
  ],
  stock: [
    ['All-purpose concentrate', 'CHM-APC', 'gal', 1, 3, 24],
    ['Vacuum bags', 'SUP-VAC', 'pack', 1, 4, 12.5],
    ['Trash liners, 13 gal', 'SUP-LNR', 'case', 1, 2, 29],
    ['Microfiber cloths', 'SUP-MFC', 'pack', 8, 5, 16],
    ['Glass cleaner', 'CHM-GLS', 'gal', 4, 2, 13],
    ['Mop heads', 'SUP-MOP', 'each', 9, 6, 7.5],
    ['Disinfectant', 'CHM-DIS', 'gal', 5, 3, 19],
    ['Nitrile gloves', 'SUP-GLV', 'box', 6, 4, 11],
  ],
  staff: [
    { name: 'Team Maya', does: ['standard', 'deep', 'office'], days: [1, 2, 3, 4, 5] },
    { name: 'Team Luis', does: ['standard', 'deep', 'moveout', 'office'], days: [1, 2, 3, 4, 5, 6] },
    { name: 'Team Anh', does: ['standard', 'moveout', 'office'], days: [2, 3, 4, 5, 6] },
  ],
  named: [
    { key: 'castellano', name: 'Nora Castellano', phone: '(919) 555-0125', email: 'nora.castellano@example.com', weight: 1.5 },
    { key: 'greer', name: 'The Greer household', contact: 'Paul Greer', phone: '(919) 555-0168', email: 'paul.greer@example.com', weight: 1.3 },
  ],
  accounts: [
    { key: 'larkspur', name: 'Larkspur Dental', contact: 'Dr. Imani Larkspur', phone: '(919) 555-0104', email: 'office@larkspurdental.example.com', weight: 0.5, service: 'office', owedDays: 30 },
    { key: 'ridgeline', name: 'Ridgeline Realty', contact: 'Carl Ostrowski', phone: '(919) 555-0139', email: 'ap@ridgelinerealty.example.com', weight: 0.45, service: 'office', owedDays: 75 },
    { key: 'cedar', name: 'Cedar & Co. Architects', contact: 'June Park', phone: '(919) 555-0151', email: 'studio@cedarco.example.com', weight: 0.35, service: 'office', owedDays: 30 },
    { key: 'brightstart', name: 'Bright Start Daycare', contact: 'Felicia Moore', phone: '(919) 555-0193', email: 'director@brightstart.example.com', weight: 0.4, service: 'office', owedDays: 30 },
  ],
};

// ---------------------------------------------------------------------------------------------------------------------
// Northside Yoga: classes every day, four teachers. A class is one line on the book (who came is the studio's sign-in
// sheet, not kept here); what sells is memberships, class packs and drop-ins, at the desk and through the booking page.

const YOGA_PRODUCTS: readonly ProductDef[] = [
  { key: 'unlimited', name: 'Monthly unlimited', sku: 'MEM-UNL', category: 'Memberships', price: 129, cost: 0, weight: 16, qty: [1, 1] },
  { key: 'pack10', name: '10-class pack', sku: 'PCK-10', category: 'Class packs', price: 180, cost: 0, weight: 9, qty: [1, 1] },
  { key: 'pack5', name: '5-class pack', sku: 'PCK-5', category: 'Class packs', price: 100, cost: 0, weight: 8, qty: [1, 1] },
  { key: 'dropin', name: 'Drop-in class', sku: 'CLS-DRP', category: 'Classes', price: 24, cost: 0, weight: 40, qty: [1, 2] },
  { key: 'intro', name: 'Intro month', sku: 'MEM-INT', category: 'Memberships', price: 49, cost: 0, weight: 7, qty: [1, 1] },
  { key: 'private', name: 'Private session', sku: 'CLS-PRV', category: 'Classes', price: 90, cost: 0, weight: 3, qty: [1, 1] },
  { key: 'rental', name: 'Mat rental', sku: 'RNT-MAT', category: 'Rentals', price: 3, cost: 0, weight: 14, qty: [1, 1] },
  { key: 'mat', name: 'Cork yoga mat', sku: 'RTL-MAT', category: 'Retail', price: 78, cost: 36, weight: 2, qty: [1, 1] },
  { key: 'blocks', name: 'Cork blocks, pair', sku: 'RTL-BLK', category: 'Retail', price: 22, cost: 9, weight: 3, qty: [1, 1] },
  { key: 'bottle', name: 'Steel water bottle', sku: 'RTL-BTL', category: 'Retail', price: 28, cost: 11, weight: 4, qty: [1, 1] },
];

const YOGA_STOCK: readonly StockDef[] = [
  ['Mat cleaner', 'SUP-MCL', 'gal', 1, 2, 21],
  ['Studio towels', 'SUP-TWL', 'each', 14, 24, 3.2],
  ['Straps', 'SUP-STR', 'each', 9, 12, 4.5],
  ['Cork mats, retail', 'RTL-MAT', 'each', 5, 3, 36],
  ['Cork blocks, retail', 'RTL-BLK', 'pair', 8, 4, 9],
  ['Water bottles, retail', 'RTL-BTL', 'each', 11, 6, 11],
  ['Bolsters', 'SUP-BOL', 'each', 16, 12, 18],
  ['Tea, loose leaf', 'SUP-TEA', 'lb', 3, 2, 14],
];

/** The timetable: [weekdays (Sunday 0), start, class, teacher, minutes, how full it usually is]. The room holds 22. */
const YOGA_CLASSES: readonly (readonly [readonly number[], string, string, string, number, number])[] = [
  [[1, 2, 3, 4, 5], '06:30', 'Sunrise Flow', 'Priya', 60, 0.55],
  [[1, 2, 3, 4, 5, 6], '09:00', 'Vinyasa Flow', 'Elena', 75, 0.8],
  [[1, 2, 3, 4, 5], '12:00', 'Lunch Express', 'Sam', 45, 0.5],
  [[1, 3, 5], '16:30', 'Gentle Yoga', 'Marcus', 60, 0.45],
  [[1, 2, 3, 4, 5], '18:00', 'Power Flow', 'Priya', 60, 0.95],
  [[1, 2, 3, 4], '19:30', 'Yin & Restore', 'Elena', 75, 0.7],
  [[0, 6], '08:00', 'Weekend Flow', 'Sam', 75, 0.9],
  [[0], '10:00', 'Slow Flow', 'Marcus', 60, 0.75],
  [[0], '17:00', 'Candlelight Yin', 'Elena', 75, 0.85],
];
const YOGA_ROOM = 22;

export function northsideRows(now: Date, tenantId: string): SampleTables {
  const c = context(0x90a51d, now, tenantId);
  const members = people(c, 320, '612', 'mem', 0.55);
  const { clientId, clientRows, productId, productRows, materialRows } = base(c, members, YOGA_PRODUCTS, YOGA_STOCK);
  const out: Built = { clients: clientRows, products: productRows, materials: materialRows, sales_orders: [], order_lines: [], work_orders: [], appointments: [] };
  const nowMinute = minuteOf(now);
  // Sales a day, Sunday first; the first days of a month run high, when memberships renew.
  const PER_DAY = [26, 30, 28, 29, 27, 22, 30];
  let n = 7001;
  for (let back = 100; back >= -14; back--) {
    const date = addDays(c.today, -back);
    for (const [days, time, name, teacher, minutes, usual] of YOGA_CLASSES) {
      if (!days.includes(date.getDay())) continue;
      const [h, m] = time.split(':').map(Number);
      const start = h! * 60 + m!;
      // Spots fill up as the class gets close: two weeks out only the regulars have signed up.
      const spots = Math.max(2, Math.min(YOGA_ROOM, Math.round(YOGA_ROOM * usual * (0.8 + c.rand() * 0.35) * (back >= 0 ? 1 : Math.max(0.2, 1 + back / 12)))));
      const cancelled = back > 0 && c.rand() < 0.015;
      const status = cancelled ? 'cancelled' : back > 0 || (back === 0 && start + minutes <= nowMinute) ? 'completed' : back === 0 && start <= nowMinute ? 'arrived' : 'booked';
      out.appointments!.push({
        id: c.uuid(), service: name, appointment_date: ymd(date), start_time: time, duration_minutes: minutes, staff_name: teacher,
        price: null, notes: `${spots} of ${YOGA_ROOM} spots`, client_id: null, status, currency: 'USD', ...c.org,
      });
    }
    if (back < 0) continue;
    const share = back === 0 ? shareOfToday(now, 6, 21) : 1;
    const renewals = date.getDate() <= 3 ? 1.9 : 1;
    const tickets = Math.round(PER_DAY[date.getDay()]! * share * renewals * (0.85 + c.rand() * 0.3));
    for (let t = 0; t < tickets; t++) {
      const who = pick(c.rand, members, (p) => p.weight);
      const weight = (p: ProductDef) => (p.key === 'unlimited' ? p.weight * renewals * 1.5 : p.weight);
      sale(c, out, productId, { number: `NY-${n++}`, date, channel: c.rand() < 0.3 ? 'online' : 'studio', client: clientId.get(who.key)!, lines: lines(c, YOGA_PRODUCTS, c.rand() < 0.18 ? 2 : 1, weight) });
    }
  }
  return rowsOf(out);
}

// ---------------------------------------------------------------------------------------------------------------------
// Slate Studio: two designers and a developer. Nothing sits on a shelf and nobody books a chair: the studio sells its
// time. Five clients are on a monthly retainer, billed on the 1st; projects are billed half up front and half on
// delivery, net 30. Most pay inside the month; one is ten weeks behind.

const SLATE_PRODUCTS: readonly ProductDef[] = [
  { key: 'retainer', name: 'Monthly retainer', sku: 'RET-MO', category: 'Retainers', price: 2400, cost: 0, weight: 0, qty: [1, 1] },
  { key: 'brand', name: 'Brand identity', sku: 'PRJ-BRD', category: 'Projects', price: 3250, cost: 0, weight: 6, qty: [1, 1] },
  { key: 'site', name: 'Website design & build', sku: 'PRJ-WEB', category: 'Projects', price: 4900, cost: 0, weight: 7, qty: [1, 1] },
  { key: 'landing', name: 'Landing page', sku: 'PRJ-LND', category: 'Projects', price: 900, cost: 0, weight: 8, qty: [1, 1] },
  { key: 'shoot', name: 'Photo shoot day', sku: 'PRJ-PHO', category: 'Projects', price: 1600, cost: 420, weight: 4, qty: [1, 1] },
  { key: 'workshop', name: 'Strategy workshop', sku: 'PRJ-WRK', category: 'Projects', price: 1200, cost: 0, weight: 4, qty: [1, 1] },
  { key: 'hours', name: 'Design hours', sku: 'HRS-DSN', category: 'Hourly', price: 150, cost: 0, weight: 9, qty: [2, 10] },
];

const SLATE_CLIENTS: readonly (ClientDef & { readonly retainer?: boolean })[] = [
  { key: 'tallgrass', name: 'Tallgrass Outfitters', contact: 'Reid Calloway', phone: '(406) 555-0117', email: 'reid@tallgrass.example.com', weight: 5, retainer: true },
  { key: 'pinecrest', name: 'Pinecrest Credit Union', contact: 'Dolores Vance', phone: '(406) 555-0149', email: 'marketing@pinecrestcu.example.com', weight: 4, retainer: true },
  { key: 'honeybee', name: 'Honeybee Montessori', contact: 'Asha Menon', phone: '(406) 555-0172', email: 'office@honeybeeschool.example.com', weight: 3, retainer: true },
  { key: 'wren', name: 'Wren & Rye Bakery', contact: 'Tomas Wren', phone: '(406) 555-0128', email: 'tomas@wrenandrye.example.com', weight: 3, retainer: true },
  { key: 'summitpt', name: 'Summit Trail Physical Therapy', contact: 'Dr. Lila Hart', phone: '(406) 555-0190', email: 'lila@summittrailpt.example.com', weight: 2.5, retainer: true },
  { key: 'ironbridge', name: 'Ironbridge Cycles', contact: 'Gus Adeyemi', phone: '(406) 555-0155', email: 'gus@ironbridgecycles.example.com', weight: 2 },
  { key: 'marlowe', name: 'Marlowe Law Office', contact: 'Evelyn Marlowe', phone: '(406) 555-0163', email: 'evelyn@marlowelaw.example.com', weight: 2 },
  { key: 'northfork', name: 'North Fork Roasters', contact: 'Ines Duarte', phone: '(406) 555-0136', email: 'ines@northforkroasters.example.com', weight: 1.8 },
  { key: 'glacier', name: 'Glacier Dental Group', contact: 'Dr. Ben Sato', phone: '(406) 555-0184', email: 'admin@glacierdental.example.com', weight: 1.5 },
  { key: 'juniper', name: 'Juniper Home Staging', contact: 'Kay Brooks', phone: '(406) 555-0109', email: 'kay@juniperstaging.example.com', weight: 1.2 },
  { key: 'bitterroot', name: 'Bitterroot Farm Stand', contact: 'Hank Olsen', phone: '(406) 555-0141', email: 'hank@bitterrootfarm.example.com', weight: 1 },
  { key: 'lumen', name: 'Lumen Electric', contact: 'Rosa Ibarra', phone: '(406) 555-0198', email: 'rosa@lumenelectric.example.com', weight: 1 },
];
/** The one behind on its bills: everything billed to it in the last ten weeks is still owed. */
const SLATE_SLOW = 'ironbridge';

export function slateRows(now: Date, tenantId: string): SampleTables {
  const c = context(0x51a7e0, now, tenantId);
  const { clientId, clientRows, productId, productRows } = base(c, SLATE_CLIENTS, SLATE_PRODUCTS, []);
  const out: Built = { clients: clientRows, products: productRows, materials: [], sales_orders: [], order_lines: [], work_orders: [] };
  const byKey = (k: string) => SLATE_PRODUCTS.find((p) => p.key === k)!;
  const projects = SLATE_PRODUCTS.filter((p) => p.weight > 0);
  let n = 1201;
  for (let back = 200; back >= 0; back--) {
    const date = addDays(c.today, -back);
    const dow = date.getDay();
    // Paid inside three weeks, as a rule; the slow one has paid nothing for ten.
    const status = (who: string) => (back <= (who === SLATE_SLOW ? 75 : 18 + Math.floor(c.rand() * 8)) ? 'open' : 'paid');
    if (date.getDate() === 1) {
      for (const k of SLATE_CLIENTS.filter((x) => x.retainer)) sale(c, out, productId, { number: `S-${n++}`, date, channel: 'retainer', client: clientId.get(k.key)!, lines: [{ p: byKey('retainer'), qty: 1 }], status: status(k.key) });
    }
    // A project invoice two or three times a week, never at the weekend.
    const slow = back === 72 || back === 44;
    if (!slow && (dow === 0 || dow === 6 || c.rand() > 0.42)) continue;
    const who = slow ? SLATE_CLIENTS.find((x) => x.key === SLATE_SLOW)! : pick(c.rand, SLATE_CLIENTS, (x) => x.weight);
    sale(c, out, productId, { number: `S-${n++}`, date, channel: 'project', client: clientId.get(who.key)!, lines: lines(c, projects, c.rand() < 0.3 ? 2 : 1, (p) => p.weight), status: status(who.key) });
  }
  return rowsOf(out);
}

// ---------------------------------------------------------------------------------------------------------------------

const ROWS: Readonly<Record<GeneralSampleId, (now: Date, tenantId: string) => SampleTables>> = {
  'rosas-cocina': rosasRows,
  'kiln-and-wick': kilnRows,
  'dantes-auto': dantesRows,
  'main-street-goods': mainStreetRows,
  'fern-and-finch': (now, tenantId) => bookedRows(FERN, now, tenantId),
  'harbor-physio': (now, tenantId) => bookedRows(HARBOR, now, tenantId),
  'northside-yoga': northsideRows,
  'tidy-nest': (now, tenantId) => bookedRows(TIDY, now, tenantId),
  'slate-studio': slateRows,
};

export const generalRows = (id: GeneralSampleId, now: Date, tenantId: string): SampleTables => ROWS[id](now, tenantId);

/** Fills an empty store with one of them. Refuses a store that already has sales or projects in it. */
export async function seedGeneral(store: Pick<LocalStore, 'query' | 'tenantId'>, id: GeneralSampleId, now: Date = new Date()): Promise<void> {
  const [existing] = await store.query<{ n: number }>(`SELECT (SELECT count(*) FROM "public"."projects") + (SELECT count(*) FROM "public"."sales_orders") AS n`);
  if (Number(existing?.n ?? 0) > 0) throw new Error('seedGeneral: this store already has work in it; the sample only fills an empty store');
  const tables = generalRows(id, now, store.tenantId);
  for (const table of GENERAL_TABLE_ORDER) await insertRows(store, table, tables[table] ?? [], 600);
  // Thousands of sales lines arrive at once: the planner is told what is there, or it joins them row by row.
  await store.query(`ANALYZE "public"."sales_orders", "public"."order_lines", "public"."products", "public"."clients", "public"."materials", "public"."work_orders", "public"."appointments"`);
}
