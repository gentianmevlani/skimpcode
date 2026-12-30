/**
 * Price memory (2026-11-12). An owner who keeps no books cannot say what they charged the Hendersons last time, whether
 * the candle price went up this year, or whether propane costs more than it did in spring. Morf can, from what it already
 * holds: every sale's lines (what was charged, to whom, when) and work orders' estimates (what was quoted).
 *
 * What things cost is another matter. The records keep no purchases: no bills, receipts or supplier prices with a date,
 * only each thing's cost today (materials.unit_cost, products.unit_cost; price_items is an undated price list). So a
 * cost answer shows today's cost and says plainly that it cannot tell what it cost before.
 *
 * Every number comes from SQL; this file only groups the rows. A thing is found by the words of the question; when the
 * words fit several equally, every one is shown and Morf asks which, rather than picking one.
 */
import { normalizeText, singular, STOPWORDS, tokens } from '../../../../packages/morph/src/index.js';
import type { LocalStore } from '../data/local-store';
import type { AskPlan } from './data';
import type { AnswerKind } from './kinds';
import type { Period } from './period';

type Store = Pick<LocalStore, 'query' | 'tenantId'>;

const n = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const COUNTS = `o.status IN ('paid','open')`;
/** What a sold line is called: its product, or its own words when it has none. */
const ITEM = `coalesce(p.id::text, lower(l.description))`;
/** A line's price: its unit price, or what it came to over how many when only that was kept. */
const UNIT = `round(coalesce(l.unit_price, l.line_amount / nullif(l.quantity, 0))::numeric, 2)::float8`;

async function rows<T>(store: Store, sql: string, params: unknown[] = []): Promise<T[]> {
  return store.query<T>(sql, [store.tenantId, ...params]);
}

// ---------------------------------------------------------------------------------------------------------------------
// Finding a thing by the words of the question.

/** Words about prices, asking and when: never part of what a thing is called, so never "something not found". */
const ASKING = new Set((
  'charge charged charging quote quoted quoting price prices pricing priced pay paid paying cost costs costing sell sold ' +
  'selling buy bought raise raised raising lower lowered change changed usually normally always time times before ago ' +
  'expensive cheaper pricier get got gotten getting gone went run running each per customer customers same since ever ' +
  'long day days remind give gave much than again also they them their his her him she he wholesale retail menu list ' +
  'order orders ticket tickets bill bills invoice invoices receipt receipts visit supply supplies material materials ' +
  'ingredient ingredients inventory stock spring summer fall autumn winter january february march april may june july ' +
  'august september october november december monday tuesday wednesday thursday friday saturday sunday'
).split(' '));

/** A word as names are matched: singular, and "dishes" as "dish". */
const stem = (word: string) => singular(word).replace(/(sh|ch|x|s|z)e$/, '$1');
const keep = (w: string) => w.length >= 3 || /^\d+$/.test(w);
const wordsOf = (text: string) => tokens(normalizeText(text)).map(stem).filter(keep);

/** The words of a question that can name a thing: not asking words, and not the words of a name already settled. */
export function thingWords(question: string, settled: readonly string[] = []): string[] {
  const out = new Set(wordsOf(settled.join(' ')));
  const said = tokens(normalizeText(question)).filter((t) => !STOPWORDS.has(t) && !ASKING.has(t)).map(stem);
  return [...new Set(said)].filter((w) => keep(w) && !out.has(w));
}

/** Which things the words name: the ones with the most of the words in their name. None when no word fits any. */
export function namedBy<T>(words: readonly string[], things: readonly T[], nameOf: (t: T) => string): T[] {
  let best = 0;
  let out: T[] = [];
  for (const t of things) {
    const own = new Set(wordsOf(nameOf(t)));
    const hits = words.filter((w) => own.has(w)).length;
    if (hits > best) { best = hits; out = [t]; } else if (hits && hits === best) out.push(t);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Prices over time.

/** What an item sold for on one day, through one channel. */
export interface PricePoint { readonly date: string; readonly price: number; readonly channel: string; readonly sales: number; readonly units: number }
/** One price and the days it held. */
export interface PriceSpan { readonly price: number; readonly from: string; readonly to: string; readonly sales: number; readonly units: number }
/** An item's price over time: each span after the first is a change. */
export interface PriceLane { readonly spans: readonly PriceSpan[]; readonly channels: readonly string[]; readonly sales: number }

/**
 * An item's prices as lanes. A price that takes over once another has stopped is a change in that lane; the old one may
 * straggle on for a day, or for a twentieth of the new one's days (a regular kept at the old price). A price sold
 * alongside another for longer is a lane of its own (wholesale and retail on the same days), never a change. The lane
 * sold most often comes first.
 */
interface Level { price: number; days: Set<string>; dates: string[]; sales: number; units: number; channels: Map<string, number> }

export function priceLanes(points: readonly PricePoint[]): PriceLane[] {
  const levels = new Map<number, Level>();
  for (const p of points) {
    const l = levels.get(p.price) ?? { price: p.price, days: new Set<string>(), dates: [], sales: 0, units: 0, channels: new Map<string, number>() };
    l.days.add(p.date);
    l.sales += p.sales;
    l.units += p.units;
    if (p.channel) l.channels.set(p.channel, (l.channels.get(p.channel) ?? 0) + p.sales);
    levels.set(p.price, l);
  }
  const sorted = [...levels.values()].map((l) => ({ ...l, dates: [...l.days].sort() }))
    .sort((a, b) => a.dates[0]!.localeCompare(b.dates[0]!) || a.price - b.price);
  const lanes: Level[][] = [];
  for (const level of sorted) {
    const start = level.dates[0]!;
    const room = Math.max(1, Math.floor(level.dates.length / 20));
    const free = lanes.filter((lane) => lane.at(-1)!.dates.filter((d) => d >= start).length <= room);
    // Of the lanes it could follow, the one whose price is nearest.
    const gap = (lane: Level[]) => Math.abs(lane.at(-1)!.price - level.price) / Math.max(lane.at(-1)!.price, level.price, 0.01);
    const lane = free.sort((a, b) => gap(a) - gap(b))[0];
    if (lane) lane.push(level);
    else lanes.push([level]);
  }
  return lanes
    .map((lane) => {
      const channels = new Map<string, number>();
      for (const l of lane) for (const [c, k] of l.channels) channels.set(c, (channels.get(c) ?? 0) + k);
      return {
        spans: lane.map((l) => ({ price: l.price, from: l.dates[0]!, to: l.dates.at(-1)!, sales: l.sales, units: l.units })),
        channels: [...channels].sort((a, b) => b[1] - a[1]).map(([c]) => c),
        sales: lane.reduce((s, l) => s + l.sales, 0),
      };
    })
    .sort((a, b) => b.sales - a.sales);
}

export interface ItemPrices { readonly id: string; readonly name: string; readonly lanes: readonly PriceLane[] }

export interface ItemPricesData {
  readonly kind: 'item_prices';
  /** The question named something: `items` is what fits it (none: nothing sold fits; several: which one?). */
  readonly asked: boolean;
  /** The item asked about, the ones that fit equally, or with nothing named every item sold. By name. */
  readonly items: readonly ItemPrices[];
  /** The first sale on record, of anything: a price unchanged "since" then may be older than the records. */
  readonly recordsFrom: string | null;
  /** The period asked about ("have I raised it this year"), when there was one. */
  readonly period: Period | null;
}

interface Sold { readonly id: string; readonly name: string }

const soldItems = (store: Store) => rows<Sold>(store,
  `SELECT ${ITEM} AS id, coalesce(max(p.name), max(l.description)) AS name
   FROM order_lines l JOIN sales_orders o ON o.id = l.order_id LEFT JOIN products p ON p.id = l.product_id
   WHERE l.organization_id = $1 AND ${COUNTS} GROUP BY 1`);

export async function itemPrices(store: Store, plan: AskPlan): Promise<ItemPricesData> {
  const words = plan.words ? thingWords(plan.words) : [];
  const [all, [first]] = await Promise.all([
    soldItems(store),
    rows<{ from: string | null }>(store, `SELECT min(o.order_date)::text AS from FROM sales_orders o WHERE o.organization_id = $1 AND ${COUNTS}`),
  ]);
  const fit = words.length ? namedBy(words, all, (s) => s.name) : all;
  const points = fit.length ? await rows<PricePoint & { id: string }>(store,
    `SELECT ${ITEM} AS id, o.order_date::text AS date, ${UNIT} AS price, coalesce(o.channel, '') AS channel,
            count(*)::int AS sales, coalesce(sum(l.quantity), 0)::float8 AS units
     FROM order_lines l JOIN sales_orders o ON o.id = l.order_id LEFT JOIN products p ON p.id = l.product_id
     WHERE l.organization_id = $1 AND ${COUNTS} AND coalesce(l.unit_price, l.line_amount / nullif(l.quantity, 0)) IS NOT NULL
       AND ${ITEM} = ANY($2::text[])
     GROUP BY 1, 2, 3, 4`, [fit.map((s) => s.id)]) : [];
  const items = fit
    .map((s) => ({ id: s.id, name: s.name, lanes: priceLanes(points.filter((p) => p.id === s.id).map((p) => ({ ...p, price: n(p.price), sales: n(p.sales), units: n(p.units) }))) }))
    .filter((i) => i.lanes.length)
    .sort((a, b) => a.name.localeCompare(b.name));
  return { kind: 'item_prices', asked: words.length > 0, items, recordsFrom: first?.from ?? null, period: plan.period ?? null };
}

// ---------------------------------------------------------------------------------------------------------------------
// What a customer was charged.

export interface ChargedLine { readonly item: string; readonly quantity: number; readonly unitPrice: number; readonly amount: number }
export interface ChargedTime {
  readonly id: string;
  /** A sale (charged), or a work order's estimate (quoted). */
  readonly source: 'sale' | 'quote';
  readonly number: string;
  readonly date: string;
  /** A sale's paid or open (still owed); a work order's place on the board. */
  readonly status: string;
  readonly total: number;
  readonly lines: readonly ChargedLine[];
}

export interface CustomerPricesData {
  readonly kind: 'customer_prices';
  /** The customer the answer is about; null when the question did not settle one. */
  readonly customer: { readonly id: string; readonly name: string } | null;
  /** With no customer settled: the customers the words fit (which one?), or else the latest to buy. */
  readonly choices: readonly { readonly id: string; readonly name: string }[];
  /** The choices are the customers the words fit (not just the latest). */
  readonly fits: boolean;
  /** What the question named that they bought, as the records call it; the times are then only those with it. */
  readonly items: readonly string[];
  /** Every time on record, the last first. */
  readonly times: readonly ChargedTime[];
  readonly period: Period | null;
}

export async function customerPrices(store: Store, plan: AskPlan): Promise<CustomerPricesData> {
  const period = plan.period ?? null;
  const customer = plan.focus?.type === 'client' ? { id: plan.focus.id, name: plan.focus.name } : null;
  if (!customer) return { kind: 'customer_prices', customer: null, ...(await customerChoices(store, plan.words ?? '')), items: [], times: [], period };

  const within = period ? { sql: ' AND d BETWEEN $3 AND $4', params: [period.from, period.to] } : { sql: '', params: [] };
  const [sold, quoted] = await Promise.all([
    rows<{ id: string; number: string; date: string; status: string; total: number; item_id: string | null; item: string | null; quantity: number; unit_price: number | null; amount: number }>(store,
      `SELECT * FROM (
         SELECT o.id::text, o.order_number AS number, o.order_date AS d, o.order_date::text AS date, o.status, coalesce(o.total_amount, 0)::float8 AS total,
                ${ITEM} AS item_id, coalesce(p.name, l.description) AS item, coalesce(l.quantity, 0)::float8 AS quantity, ${UNIT} AS unit_price,
                coalesce(l.line_amount, 0)::float8 AS amount, coalesce(l.line_amount, 0) AS sort
         FROM sales_orders o LEFT JOIN order_lines l ON l.order_id = o.id LEFT JOIN products p ON p.id = l.product_id
         WHERE o.organization_id = $1 AND o.client_id = $2 AND ${COUNTS}) x
       WHERE true${within.sql} ORDER BY d DESC, number DESC, sort DESC`, [customer.id, ...within.params]),
    rows<{ id: string; number: string; date: string; status: string; total: number; subject: string; concern: string }>(store,
      `SELECT * FROM (
         SELECT w.id::text, w.work_order_number AS number, coalesce(w.opened_date, w.promised_date) AS d, coalesce(w.opened_date, w.promised_date)::text AS date,
                w.status, w.estimate_amount::float8 AS total, w.subject, coalesce(w.concern, '') AS concern
         FROM work_orders w WHERE w.organization_id = $1 AND w.client_id = $2 AND w.estimate_amount IS NOT NULL) x
       WHERE d IS NOT NULL${within.sql}`, [customer.id, ...within.params]),
  ]);

  // Each sale with its lines, and each estimate as one line: what the work order is for.
  const sales = new Map<string, ChargedTime & { lines: ChargedLine[]; ids: string[] }>();
  for (const r of sold) {
    const t = sales.get(r.id) ?? { id: r.id, source: 'sale' as const, number: r.number, date: r.date, status: r.status, total: n(r.total), lines: [], ids: [] };
    if (r.item !== null && r.unit_price !== null) {
      t.lines.push({ item: r.item, quantity: n(r.quantity), unitPrice: n(r.unit_price), amount: n(r.amount) });
      t.ids.push(r.item_id ?? r.item);
    }
    sales.set(r.id, t);
  }
  const quotes = quoted.map((w) => ({
    id: w.id, source: 'quote' as const, number: w.number, date: w.date, status: w.status, total: n(w.total),
    lines: [{ item: w.concern ? `${w.concern} (${w.subject})` : w.subject, quantity: 1, unitPrice: n(w.total), amount: n(w.total) }],
  }));

  // An item the question names, among what this customer bought or was quoted for.
  const words = thingWords(plan.words ?? '', [customer.name]);
  const things = [
    ...[...sales.values()].flatMap((t) => t.lines.map((l, i) => ({ key: `${t.id}:${i}`, name: l.item }))),
    ...quotes.map((q) => ({ key: `${q.id}:0`, name: q.lines[0]!.item })),
  ];
  const fit = words.length ? new Set(namedBy(words, things, (t) => t.name).map((t) => t.key)) : null;
  const named = fit?.size ? fit : null;
  const times: ChargedTime[] = [...[...sales.values()].map(({ ids: _ids, ...t }) => t), ...quotes]
    .map((t) => (named ? { ...t, lines: t.lines.filter((_, i) => named.has(`${t.id}:${i}`)) } : t))
    .filter((t) => !named || t.lines.length > 0)
    // The last first; on the same day, a sale before a work order still in the shop, then by number.
    .sort((a, b) => b.date.localeCompare(a.date) || (a.source === b.source ? b.number.localeCompare(a.number) : a.source === 'quote' ? 1 : -1));
  const items = named ? [...new Set(things.filter((t) => named.has(t.key)).map((t) => t.name))] : [];
  return { kind: 'customer_prices', customer, choices: [], fits: false, items, times, period };
}

/** Which customer the words may mean: every one they fit, or else the six who bought last. */
async function customerChoices(store: Store, question: string): Promise<{ choices: { id: string; name: string }[]; fits: boolean }> {
  const [clients, sold] = await Promise.all([
    rows<{ id: string; name: string; last: string | null }>(store,
      `SELECT c.id::text, c.name, max(o.order_date)::text AS last FROM clients c LEFT JOIN sales_orders o ON o.client_id = c.id AND ${COUNTS}
       WHERE c.organization_id = $1 GROUP BY 1, 2`),
    soldItems(store),
  ]);
  // A word that names something sold ("taco", "brake") is the item's, not a name's.
  const itemWords = new Set(sold.flatMap((s) => wordsOf(s.name)));
  const words = thingWords(question).filter((w) => !itemWords.has(w));
  const byLast = (a: { last: string | null; name: string }, b: { last: string | null; name: string }) => (b.last ?? '').localeCompare(a.last ?? '') || a.name.localeCompare(b.name);
  const fit = clients.filter((c) => { const own = new Set(wordsOf(c.name)); return words.some((w) => own.has(w)); });
  const shown = (fit.length ? fit : clients.filter((c) => c.last)).sort(byLast).slice(0, fit.length ? 12 : 6);
  return { choices: shown.map((c) => ({ id: c.id, name: c.name })), fits: fit.length > 0 };
}

// ---------------------------------------------------------------------------------------------------------------------
// What things cost.

export interface CostRow {
  readonly id: string; readonly name: string; readonly unit: string; readonly cost: number;
  /** Inventory (what is bought and kept) or a product (what one costs to make or buy). */
  readonly from: 'stock' | 'product';
}

export interface ItemCostsData {
  readonly kind: 'item_costs';
  /** The question named something: `items` is what fits it (none: nothing on file fits). */
  readonly asked: boolean;
  /** Today's cost of what was asked, or with nothing named of everything on file; inventory first, then by name. */
  readonly items: readonly CostRow[];
}

const costItems = async (store: Store): Promise<CostRow[]> => {
  const got = await rows<CostRow>(store,
    `SELECT id::text, name, coalesce(unit, '') AS unit, unit_cost::float8 AS cost, 'stock' AS "from" FROM materials WHERE organization_id = $1 AND unit_cost IS NOT NULL
     UNION ALL
     SELECT id::text, name, '' AS unit, unit_cost::float8 AS cost, 'product' AS "from" FROM products WHERE organization_id = $1 AND unit_cost IS NOT NULL`);
  // A thing kept both as stock and as a product is said once, as stock (it has a unit).
  const stock = new Set(got.filter((c) => c.from === 'stock').map((c) => c.name.toLowerCase()));
  return got.filter((c) => c.from === 'stock' || !stock.has(c.name.toLowerCase())).map((c) => ({ ...c, cost: n(c.cost) }))
    .sort((a, b) => (a.from === b.from ? a.name.localeCompare(b.name) : a.from === 'stock' ? -1 : 1));
};

export async function itemCosts(store: Store, plan: AskPlan): Promise<ItemCostsData> {
  const words = plan.words ? thingWords(plan.words) : [];
  const all = await costItems(store);
  if (!words.length) return { kind: 'item_costs', asked: false, items: all };
  return { kind: 'item_costs', asked: true, items: namedBy(words, all, (c) => c.name) };
}

/**
 * "Has the price of propane gone up?": a price asked of something the business buys and has never sold is what it
 * costs. Read from the records, like kindFor in ask.ts; anything else stays the answer it was.
 * Also "what does the pour-over kit cost me?": the words call that a job's cost, but a business that keeps no job budgets has
 * no job costs to show, so a cost question that names something it buys is that thing's cost. A contractor keeps job costs.
 */
export async function priceKindFor(store: Store, kind: AnswerKind, question: string): Promise<AnswerKind> {
  if (kind === 'job_costs') {
    const words = thingWords(question);
    if (!words.length) return kind;
    const [books] = await rows<{ any: boolean }>(store, `SELECT EXISTS (SELECT 1 FROM budget_lines WHERE organization_id = $1) AS any`);
    if (books?.any) return kind;
    return namedBy(words, await costItems(store), (c) => c.name).length ? 'item_costs' : kind;
  }
  if (kind !== 'item_prices') return kind;
  const words = thingWords(question);
  if (!words.length) return kind;
  const [sold, bought] = await Promise.all([soldItems(store), costItems(store)]);
  return !namedBy(words, sold, (s) => s.name).length && namedBy(words, bought, (c) => c.name).length ? 'item_costs' : kind;
}

/** The answers that find a thing in the records by the words of the question. */
export const PRICE_KINDS: ReadonlySet<AnswerKind> = new Set<AnswerKind>(['customer_prices', 'item_prices', 'item_costs']);
