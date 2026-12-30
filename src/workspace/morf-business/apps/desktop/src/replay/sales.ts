/**
 * Replay for a business that sells rather than bills jobs: a shop, a food truck, a salon, a garage, and every store filled
 * from a connected app (Square, QuickBooks, Shopify, Stripe write sales_orders and order_lines, src/square/apply.ts).
 *
 * The year is read once into a "book" (paid and open sales with their lines, invoices, receipts, item costs and the pay the
 * owner told Morf), a rule makes a changed copy of it by removing or adding rows, and the same `monthly` function reads both.
 * The source store is only read. Everything after the read is plain arithmetic, so a night run of many rules costs nothing.
 *
 * Honesty: every result says what it is based on and what it assumes, a rule that needs a guess about customers is never
 * marked exact and comes with a range, and money out is only ever what the records (or the owner's own words) hold.
 */
import { readFacts, type BusinessFacts } from '../data/business-facts';
import type { LocalStore } from '../data/local-store';
import { ymd } from '../answers/sample/plumbline';
import { basisText, cents, firstDay, lowestOf, MONTHS, monthIndex, monthKey, monthWords, runningTotals, type Line, type Window } from './months';
import type { RangePoint, ReplayBasis, ReplayChange, ReplayJob, ReplayRule } from './types';

type Source = Pick<LocalStore, 'query' | 'tenantId'>;

/** Which sales rules fit: an appointment book gets no-show deposits; food and retail get item and price rules. */
export type BusinessType = 'appointments' | 'food' | 'retail';

interface SaleLine { readonly id: string; readonly key: string; readonly name: string; readonly qty: number; readonly amount: number }
interface Sale {
  readonly id: string;
  readonly number: string;
  readonly date: string;
  readonly status: 'paid' | 'open';
  readonly total: number;
  readonly lines: readonly SaleLine[];
  readonly entity: 'sales_orders' | 'invoices';
}
interface Item { readonly key: string; readonly name: string; readonly sku: string; readonly category: string; readonly unitCost: number | null }
/** A row of money outside the sales: a receipt (out), a deposit (in), or what a rule saved or added. */
interface Extra { readonly id: string; readonly label: string; readonly date: string; readonly amount: number; readonly entity: string }
interface Labor { readonly perMonth: number; readonly perSale: number; readonly byTime: boolean; readonly words: string }

export interface Book {
  readonly sales: readonly Sale[];
  /** Voided or cancelled sales in the window: the records' own count of bookings that did not happen. */
  readonly voided: number;
  readonly items: ReadonlyMap<string, Item>;
  /** Money out that is not a sale's own cost: receipts, and rows rules add (negative: stock not bought, wages saved). */
  readonly out: readonly Extra[];
  /** Money in that is not a paid sale: deposits a rule adds. */
  readonly in: readonly Extra[];
  /** The window has receipts: money out reads them, and item costs only adjust for stock a rule stops selling. */
  readonly receipts: boolean;
  readonly labor: Labor | null;
  readonly notes: readonly string[];
  readonly type: BusinessType;
  /** First month index in the window with any record, or null. */
  readonly since: number | null;
}

// ── Reading ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const num = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

async function factsOf(store: Source): Promise<BusinessFacts> {
  const [has] = await store.query<{ ok: boolean }>(`SELECT to_regclass('public.morf_business_facts') IS NOT NULL AS ok`);
  return has?.ok ? readFacts(store) : {};
}

const FOOD = /\b(?:food|truck|restaurant|cafe|café|coffee|bakery|bar|taco|pizza|kitchen|catering|deli|diner|grill|bistro|brewery|juice)\b/i;

export function businessTypeOf(facts: BusinessFacts): BusinessType {
  const kind = facts.business_kind?.value;
  if (kind?.noun === 'appointments') return 'appointments';
  return kind && FOOD.test(kind.text) ? 'food' : 'retail';
}

const HOURS_A_MONTH = (40 * 52) / 12;
const DAYS_A_MONTH = (5 * 52) / 12;
const WEEKS_A_MONTH = 52 / 12;

/** Wages from the owner's own pay_rate and team_size facts, or null with nothing said when they gave no pay. */
export function laborOf(facts: BusinessFacts): { labor: Labor | null; note: string | null } {
  const rate = facts.pay_rate?.value;
  if (!rate) return { labor: null, note: null };
  const team = facts.team_size?.value;
  if (team === 0) return { labor: null, note: 'You told SkimpCode nobody works for you, so no wages are counted.' };
  const people = team ?? 1;
  const who = `${people} ${people === 1 ? 'person' : 'people'}${team === undefined ? ' (you have not said how many work for you, so 1)' : ''}`;
  const dollars = rate.cents / 100;
  const pay = `$${dollars.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  const month = (n: number) => `about $${Math.round(n).toLocaleString('en-US')} a month`;
  switch (rate.per) {
    case 'hour': { const m = dollars * HOURS_A_MONTH * people; return { labor: { perMonth: m, perSale: 0, byTime: true, words: `Wages from what you told SkimpCode: ${who} at ${pay} an hour, counted as 40 hours a week (${month(m)}).` }, note: null }; }
    case 'day': { const m = dollars * DAYS_A_MONTH * people; return { labor: { perMonth: m, perSale: 0, byTime: true, words: `Wages from what you told SkimpCode: ${who} at ${pay} a day, counted as 5 days a week (${month(m)}).` }, note: null }; }
    case 'week': { const m = dollars * WEEKS_A_MONTH * people; return { labor: { perMonth: m, perSale: 0, byTime: false, words: `Wages from what you told SkimpCode: ${who} at ${pay} a week (${month(m)}).` }, note: null }; }
    case 'month': { const m = dollars * people; return { labor: { perMonth: m, perSale: 0, byTime: false, words: `Wages from what you told SkimpCode: ${who} at ${pay} a month.` }, note: null }; }
    case 'year': { const m = (dollars * people) / 12; return { labor: { perMonth: m, perSale: 0, byTime: false, words: `Wages from what you told SkimpCode: ${who} at ${pay} a year (${month(m)}).` }, note: null }; }
    case 'job': return { labor: { perMonth: 0, perSale: dollars, byTime: false, words: `Wages from what you told SkimpCode: ${pay} paid for each sale.` }, note: null };
  }
}

/** Reads the window's sales, invoices and receipts, the item costs and the owner's facts. Only reads. */
export async function readBook(store: Source, now: Date, win: Window): Promise<Book> {
  const from = firstDay(win.first);
  const to = ymd(now);
  const org = store.tenantId;
  const orders = await store.query<{ id: string; order_number: string | null; order_date: string; status: string; fulfillment: string | null; total: number | string | null }>(
    `SELECT id::text AS id, order_number, order_date::text AS order_date, status, fulfillment, total_amount::float8 AS total
     FROM sales_orders WHERE organization_id = $1 AND order_date BETWEEN $2::date AND $3::date ORDER BY order_date, order_number`, [org, from, to]);
  const lineRows = await store.query<{ id: string; order_id: string; product_id: string | null; description: string | null; quantity: number | string | null; amount: number | string | null }>(
    `SELECT l.id::text AS id, l.order_id::text AS order_id, l.product_id::text AS product_id, l.description, l.quantity::float8 AS quantity, l.line_amount::float8 AS amount
     FROM order_lines l JOIN sales_orders o ON o.id = l.order_id
     WHERE o.organization_id = $1 AND o.order_date BETWEEN $2::date AND $3::date`, [org, from, to]);
  const productRows = await store.query<{ id: string; name: string; sku: string | null; category: string | null; unit_cost: number | string | null }>(
    `SELECT id::text AS id, name, sku, category, unit_cost::float8 AS unit_cost FROM products WHERE organization_id = $1`, [org]);
  const invoiceRows = await store.query<{ id: string; invoice_number: string | null; customer_name: string; amount: number | string | null; invoice_date: string; status: string }>(
    `SELECT id::text AS id, invoice_number, customer_name, amount::float8 AS amount, invoice_date::text AS invoice_date, status
     FROM invoices WHERE organization_id = $1 AND invoice_date BETWEEN $2::date AND $3::date`, [org, from, to]);
  const expenseRows = await store.query<{ id: string; vendor_name: string; amount: number | string | null; spent_date: string; description: string | null }>(
    `SELECT id::text AS id, vendor_name, amount::float8 AS amount, spent_date::text AS spent_date, description
     FROM expenses WHERE organization_id = $1 AND spent_date BETWEEN $2::date AND $3::date`, [org, from, to]);
  const facts = await factsOf(store);

  const items = new Map<string, Item>();
  for (const p of productRows) {
    const cost = p.unit_cost === null ? null : num(p.unit_cost);
    items.set(p.id, { key: p.id, name: p.name, sku: p.sku ?? '', category: p.category ?? '', unitCost: cost !== null && cost >= 0 ? cost : null });
  }
  const linesOf = new Map<string, SaleLine[]>();
  for (const l of lineRows) {
    const name = (l.product_id && items.get(l.product_id)?.name) || l.description?.trim() || 'Item';
    // A line with no item is grouped by what it says, so "Labor" on every ticket is one item.
    const key = l.product_id && items.has(l.product_id) ? l.product_id : `line:${name.toLowerCase()}`;
    if (!items.has(key)) items.set(key, { key, name, sku: '', category: '', unitCost: null });
    const list = linesOf.get(l.order_id) ?? [];
    list.push({ id: l.id, key, name, qty: num(l.quantity), amount: num(l.amount) });
    linesOf.set(l.order_id, list);
  }

  const sales: Sale[] = [];
  let voided = 0;
  for (const o of orders) {
    if (o.status === 'voided' || o.fulfillment === 'cancelled') { voided++; continue; }
    if (o.status !== 'paid' && o.status !== 'open') continue; // refunded in full: not a sale
    sales.push({ id: o.id, number: o.order_number ?? 'Sale', date: o.order_date, status: o.status, total: num(o.total), lines: linesOf.get(o.id) ?? [], entity: 'sales_orders' });
  }
  for (const i of invoiceRows) {
    sales.push({ id: i.id, number: i.invoice_number ?? `Invoice for ${i.customer_name}`, date: i.invoice_date, status: i.status === 'paid' ? 'paid' : 'open', total: num(i.amount), lines: [], entity: 'invoices' });
  }
  const out: Extra[] = expenseRows.filter((e) => num(e.amount) !== 0).map((e) => ({
    id: e.id, label: [e.vendor_name, e.description].filter(Boolean).join(': '), date: e.spent_date, amount: num(e.amount), entity: 'expenses',
  }));

  const { labor, note } = laborOf(facts);
  const dates = [...sales.map((s) => s.date), ...out.map((e) => e.date)];
  const since = dates.length ? Math.min(...dates.map(monthIndex)) : null;
  return { sales, voided, items, out, in: [], receipts: out.length > 0, labor, notes: note ? [note] : [], type: businessTypeOf(facts), since };
}

// ── The one function both books are read with ─────────────────────────────────────────────────────────────────────────

/** What a sale's items cost, from the item costs Morf has (unknown costs count as nothing). */
function goodsCost(book: Book, sale: Sale): number {
  let total = 0;
  for (const l of sale.lines) total += (book.items.get(l.key)?.unitCost ?? 0) * l.qty;
  return total;
}

/**
 * Month by month money in and out. In: paid sales and paid invoices on their date, plus deposits a rule adds. Out: receipts
 * when there are any, else what the items sold cost; wages from the owner's facts from the first month with records on (this
 * month only for the part that has gone by); and what a rule saved.
 */
export function monthly(book: Book, now: Date, win: Window): Line[] {
  const lines = Array.from({ length: MONTHS }, () => ({ in: 0, out: 0 }));
  const at = (date: string): { in: number; out: number } | undefined => lines[monthIndex(date) - win.first];
  for (const s of book.sales) {
    const m = at(s.date);
    if (!m) continue;
    if (s.status === 'paid') m.in += s.total;
    if (!book.receipts) m.out += goodsCost(book, s);
    if (book.labor?.perSale) m.out += book.labor.perSale;
  }
  for (const e of book.out) { const m = at(e.date); if (m) m.out += e.amount; }
  for (const e of book.in) { const m = at(e.date); if (m) m.in += e.amount; }
  if (book.labor?.perMonth && book.since !== null) {
    const daysThisMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    for (let i = Math.max(book.since, win.first); i <= win.last; i++) {
      lines[i - win.first]!.out += book.labor.perMonth * (i === win.last ? now.getDate() / daysThisMonth : 1);
    }
  }
  return lines.map((l) => ({ in: cents(l.in), out: cents(l.out) }));
}

// ── Changing a copy ───────────────────────────────────────────────────────────────────────────────────────────────────

interface Taken { readonly sale: Sale; readonly line: SaleLine | null; readonly amount: number; readonly cost: number }

/**
 * A copy without what `take` picks: a line (or a whole sale with no lines, passed as null). A sale left with no lines goes.
 * With receipts, the stock a taken line needed is taken off money out in its month (its item cost), since receipts already
 * paid for it; without receipts its item cost simply goes with it.
 */
function without(book: Book, take: (s: Sale, l: SaleLine | null) => boolean): { book: Book; taken: Taken[] } {
  const taken: Taken[] = [];
  const sales: Sale[] = [];
  for (const s of book.sales) {
    if (!s.lines.length) {
      if (take(s, null)) taken.push({ sale: s, line: null, amount: s.total, cost: 0 });
      else sales.push(s);
      continue;
    }
    const kept: SaleLine[] = [];
    let removed = 0;
    for (const l of s.lines) {
      if (take(s, l)) { taken.push({ sale: s, line: l, amount: l.amount, cost: (book.items.get(l.key)?.unitCost ?? 0) * l.qty }); removed += l.amount; }
      else kept.push(l);
    }
    if (kept.length === s.lines.length) sales.push(s);
    else if (kept.length) sales.push({ ...s, lines: kept, total: cents(Math.max(0, s.total - removed)) });
  }
  const saved = new Map<string, number>();
  if (book.receipts) for (const t of taken) if (t.cost) saved.set(t.sale.date.slice(0, 7), (saved.get(t.sale.date.slice(0, 7)) ?? 0) + t.cost);
  const out = [...book.out, ...[...saved].map(([month, cost]): Extra => ({ id: `stock-${month}`, label: 'Stock you would not have bought', date: `${month}-01`, amount: -cents(cost), entity: 'products' }))];
  return { book: { ...book, sales, out }, taken };
}

/** At most this many rows per group on the card, then one row for the rest. */
const ROWS_SHOWN = 40;

function changesFor(groupId: string, taken: readonly Taken[], label: (t: Taken) => string): ReplayChange[] {
  const sorted = [...taken].sort((a, b) => b.sale.date.localeCompare(a.sale.date) || b.amount - a.amount);
  const shown = sorted.slice(0, ROWS_SHOWN).map((t): ReplayChange => ({
    entity: t.line ? 'order_lines' : t.sale.entity, id: t.line?.id ?? t.sale.id, label: label(t), projectId: groupId,
    date: t.sale.date, amount: t.sale.status === 'paid' ? -cents(t.amount) : null, effect: 'removed',
  }));
  const rest = sorted.slice(ROWS_SHOWN);
  if (rest.length) {
    const paid = rest.filter((t) => t.sale.status === 'paid').reduce((s, t) => s + t.amount, 0);
    shown.push({ entity: 'order_lines', id: `${groupId}:more`, label: `${rest.length.toLocaleString('en-US')} more`, projectId: groupId, date: rest[0]!.sale.date, amount: paid ? -cents(paid) : null, effect: 'removed' });
  }
  return shown;
}

// ── Ranking ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Every item sold in the window with what it made (sales less its item cost), least first. */
export function itemsByMargin(book: Book): ReplayJob[] {
  const made = new Map<string, { billed: number; cost: number }>();
  for (const s of book.sales) for (const l of s.lines) {
    const m = made.get(l.key) ?? { billed: 0, cost: 0 };
    m.billed += l.amount;
    m.cost += (book.items.get(l.key)?.unitCost ?? 0) * l.qty;
    made.set(l.key, m);
  }
  return [...made].map(([key, m]): ReplayJob => {
    const item = book.items.get(key)!;
    return { id: key, name: item.name, jobNumber: item.sku, billed: cents(m.billed), cost: cents(m.cost), margin: cents(m.billed - m.cost) };
  }).sort((a, b) => a.margin - b.margin || a.name.localeCompare(b.name));
}

const WEEKDAYS = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
const weekday = (date: string): number => new Date(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))).getDay();

/** The weekdays the business sold on, least money made first. */
function daysByMargin(book: Book): (ReplayJob & { day: number })[] {
  const made = new Map<number, { billed: number; cost: number; n: number }>();
  for (const s of book.sales) {
    if (s.entity !== 'sales_orders') continue;
    const d = weekday(s.date);
    const m = made.get(d) ?? { billed: 0, cost: 0, n: 0 };
    m.billed += s.total; m.cost += goodsCost(book, s); m.n++;
    made.set(d, m);
  }
  return [...made].map(([day, m]) => ({ day, id: `day-${day}`, name: WEEKDAYS[day]!, jobNumber: `${m.n.toLocaleString('en-US')} sales`, billed: cents(m.billed), cost: cents(m.cost), margin: cents(m.billed - m.cost) }))
    .sort((a, b) => a.margin - b.margin || a.day - b.day);
}

// ── Notes ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

export const SALES_NOUN: readonly [string, string] = ['sale', 'sales'];

export function basisOf(book: Book): ReplayBasis {
  const months = new Set(book.sales.map((s) => s.date.slice(0, 7)));
  const since = book.since === null ? null : monthKey(book.since);
  const invoices = book.sales.some((s) => s.entity === 'invoices');
  const noun: readonly [string, string] = invoices ? ['sale or invoice', 'sales and invoices'] : SALES_NOUN;
  return { kind: 'sales', records: book.sales.length, months: months.size, since, text: basisText(book.sales.length, noun, months.size, since) };
}

const PAID_NOTE = 'A paid sale counts as money in on the day it was made. Open sales and invoices (not paid yet) are not counted as money in.';

/** What the numbers rest on, in plain words, shared by every sales rule. */
function bookNotes(book: Book, win: Window): string[] {
  const notes = [PAID_NOTE];
  const sold = itemsByMargin(book);
  const withCost = sold.filter((i) => book.items.get(i.id)?.unitCost !== null).length;
  const wages = book.labor ? ' and the wages below' : '';
  if (book.receipts) {
    const total = book.out.filter((e) => e.entity === 'expenses').reduce((s, e) => s + e.amount, 0);
    notes.push(`Money out is your receipts (${book.out.filter((e) => e.entity === 'expenses').length}, $${Math.round(total).toLocaleString('en-US')})${wages}. Item costs only take out the stock a sale the change removes would have used.`);
  } else if (withCost) {
    notes.push(`Money out is what the items sold cost${wages}, from the item costs SkimpCode has (${withCost} of ${sold.length} items). There are no receipts, so rent, fuel and other bills are not in it.`);
    if (withCost < sold.length) notes.push(`${sold.length - withCost} of the items sold have no cost in SkimpCode, so they count as all profit.`);
  } else if (book.labor) {
    notes.push('Money out is only the wages below: SkimpCode has no item costs or receipts for these sales.');
  } else {
    notes.push('SkimpCode has no costs for these sales yet: no item costs, receipts or pay. Money out is $0, so this compares money in only. Add item costs or receipts, or tell SkimpCode what you pay, to count them.');
  }
  if (book.labor) notes.push(book.labor.words);
  notes.push(...book.notes);
  if (book.since !== null && book.since > win.first) {
    notes.push(`SkimpCode has your records from ${monthWords(monthKey(book.since))} on. The months before show nothing because there are no records for them, not because they were quiet.`);
  }
  return notes;
}

// ── Rules ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface SalesRun {
  readonly rule: ReplayRule;
  readonly title: string;
  readonly replay: Line[];
  readonly dropped: ReplayJob[];
  readonly changes: ReplayChange[];
  readonly assumptions: string[];
  readonly exact: boolean;
  readonly range?: RangePoint[];
  readonly noun?: { readonly one: string; readonly many: string };
  readonly rangeLabel?: string;
}

export interface SalesContext { readonly book: Book; readonly now: Date; readonly win: Window }

const pct = (n: number): string => String(Math.round(n * 100) / 100);
const plural = (n: number, one: string, many: string): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const ITEMS = { one: 'item', many: 'items' } as const;

/** Points a guess is re-run at: none, half, the guess, double (capped at 1). */
const guessPoints = (g: number): number[] => [...new Set([0, g / 2, g, Math.min(1, g * 2)].map((v) => Math.round(v * 10000) / 10000))].sort((a, b) => a - b);
/** Where the lowest point is looked for: the first month with records (the empty months before cannot be "low"). */
export const lowFrom = (book: Book, win: Window): number => (book.since === null ? 0 : Math.max(0, book.since - win.first));
const pointOf = (book: Book) => (lines: Line[], win: Window, lose: number): RangePoint => {
  const running = runningTotals(lines);
  return { lose, lowest: lowestOf(running, win, lowFrom(book, win)), net: running[running.length - 1] ?? 0 };
};

function dropSlowItems(ctx: SalesContext, count: number): SalesRun {
  const ranked = itemsByMargin(ctx.book);
  const n = Math.max(0, Math.min(Math.max(1, Math.floor(count)), ranked.length - 1));
  // One item leaves nothing to take out and still compare: the rule is not applied, and says why.
  if (n === 0) {
    return {
      rule: { id: 'drop_slow_items', count: 0 }, title: 'Your last 12 months', replay: monthly(ctx.book, ctx.now, ctx.win), dropped: [], changes: [], exact: true, noun: ITEMS,
      assumptions: [...bookNotes(ctx.book, ctx.win), 'Only one item was sold in these months, so there is no item to take out and still have a year to compare.'],
    };
  }
  const dropped = ranked.slice(0, n);
  const ids = new Set(dropped.map((d) => d.id));
  const { book, taken } = without(ctx.book, (_s, l) => !!l && ids.has(l.key));
  const changes = dropped.flatMap((d) => changesFor(d.id, taken.filter((t) => t.line?.key === d.id), (t) => `${t.sale.number}: ${t.line!.qty} × ${d.name}`));
  return {
    rule: { id: 'drop_slow_items', count: n },
    title: `Your last 12 months without your ${n === 1 ? 'slowest item' : `${n} slowest items`}`,
    replay: monthly(book, ctx.now, ctx.win), dropped, changes, exact: true, noun: ITEMS,
    assumptions: [
      ...bookNotes(ctx.book, ctx.win),
      `"Slowest" is the ${n === 1 ? 'item that' : 'items that'} made the least money: what ${n === 1 ? 'it' : 'they'} sold for, less ${n === 1 ? 'its' : 'their'} item cost.`,
      'Every sale of them is taken out with its stock. The rest of each ticket still sells, and nobody buys something else instead: SkimpCode cannot know that from your records.',
    ],
  };
}

/** Does a line belong to the item asked about (its name, sku or category contains the words)? */
function matcher(book: Book, item: string | undefined): ((l: SaleLine) => boolean) | null {
  const words = item?.trim().toLowerCase();
  if (!words) return null;
  const hit = (i: Item) => [i.name, i.sku, i.category].some((t) => t.toLowerCase().includes(words) || (words.endsWith('s') && t.toLowerCase().includes(words.slice(0, -1))));
  const keys = new Set([...book.items.values()].filter(hit).map((i) => i.key));
  return keys.size ? (l) => keys.has(l.key) : null;
}

/** A copy with prices `percent` higher on what `match` picks (every price when null); open sales go up too. */
function raised(book: Book, percent: number, match: ((l: SaleLine) => boolean) | null): Book {
  const k = percent / 100;
  return {
    ...book,
    sales: book.sales.map((s) => {
      if (!s.lines.length) return match ? s : { ...s, total: cents(s.total * (1 + k)) };
      let extra = 0;
      const lines = s.lines.map((l) => { if (match && !match(l)) return l; extra += l.amount * k; return { ...l, amount: cents(l.amount * (1 + k)) }; });
      return extra ? { ...s, lines, total: cents(s.total + extra) } : s;
    }),
  };
}

function raisePrices(ctx: SalesContext, rule: Extract<ReplayRule, { id: 'raise_prices' }>): SalesRun {
  const percent = Math.max(0, Number.isFinite(rule.percent) ? rule.percent : 0);
  const lose = Math.max(0, Math.min(1, Number.isFinite(rule.lose) ? Math.round(rule.lose * 10000) / 10000 : 0));
  const match = matcher(ctx.book, rule.item);
  const what = match && rule.item ? rule.item.trim() : null;
  const point = pointOf(ctx.book);
  // What the rise touches, smallest first: the guess loses those first (like the jobs replay loses the smallest contracts).
  // Every price: whole sales (tickets). One item: each time it was sold (its lines).
  const units: { id: string; amount: number; date: string }[] = match
    ? ctx.book.sales.flatMap((s) => s.lines.filter(match).map((l) => ({ id: l.id, amount: l.amount, date: s.date })))
    : ctx.book.sales.map((s) => ({ id: s.id, amount: s.total, date: s.date }));
  units.sort((a, b) => a.amount - b.amount || a.date.localeCompare(b.date));
  const lostAt = (p: number) => {
    const n = Math.min(units.length, Math.round(p * units.length));
    const gone = new Set(units.slice(0, n).map((u) => u.id));
    return without(ctx.book, (s, l) => gone.has(match ? l?.id ?? '' : s.id));
  };
  let own: Line[] = [];
  let lostTaken: Taken[] = [];
  const range = guessPoints(lose).map((p) => {
    const { book, taken } = lostAt(p);
    const lines = monthly(raised(book, percent, match), ctx.now, ctx.win);
    if (p === lose) { own = lines; lostTaken = taken; }
    return point(lines, ctx.win, p);
  });
  // The rows behind it: what each item brought in more, and the sales the guess loses.
  const kept = lostAt(lose).book;
  const extraBy = new Map<string, number>();
  for (const s of kept.sales) {
    if (s.status !== 'paid') continue;
    if (!s.lines.length) { if (!match) extraBy.set('invoices', (extraBy.get('invoices') ?? 0) + s.total * percent / 100); continue; }
    for (const l of s.lines) if (!match || match(l)) extraBy.set(l.key, (extraBy.get(l.key) ?? 0) + l.amount * percent / 100);
  }
  const changes: ReplayChange[] = [...extraBy].sort((a, b) => b[1] - a[1]).map(([key, extra]) => ({
    entity: key === 'invoices' ? 'invoices' : 'products', id: key, label: key === 'invoices' ? 'Invoices' : ctx.book.items.get(key)?.name ?? 'Item',
    projectId: key, date: null, amount: cents(extra), effect: 'moved',
  }));
  const lostBy = new Map<string, Taken[]>();
  for (const t of lostTaken) { const k = t.line?.key ?? 'invoices'; const list = lostBy.get(k) ?? []; list.push(t); lostBy.set(k, list); }
  for (const [k, list] of lostBy) changes.push(...changesFor(k, list, (x) => `${x.sale.number}: lost`));
  const total = units.length;
  const lostN = Math.min(total, Math.round(lose * total));
  const thing = what ? `${what} prices` : 'prices';
  return {
    rule: { id: 'raise_prices', percent, lose, ...(what ? { item: what } : {}) },
    title: `Your last 12 months with ${thing} ${pct(percent)}% higher${lose > 0 ? `, losing ${pct(lose * 100)}% of those sales` : ''}`,
    replay: own, dropped: [], changes, exact: false, range, noun: ITEMS, rangeLabel: "Sales you'd lose",
    assumptions: [
      ...bookNotes(ctx.book, ctx.win),
      what ? `Only ${what} (sold ${plural(total, 'time', 'times')}) costs ${pct(percent)}% more; every other price stays.` : `Every sale brings in ${pct(percent)}% more. ${rule.item ? `SkimpCode found no item called "${rule.item}", so every price goes up. ` : ''}Item costs do not change.`,
      lose > 0
        ? `How many sales you would lose is your guess, not something in your records: ${lostN.toLocaleString('en-US')} of ${plural(total, what ? `${what} sale` : 'sale', what ? `${what} sales` : 'sales')} (${pct(lose * 100)}%), the smallest first. The range shows other guesses.`
        : 'This assumes you keep the same number of sales after the price rise. That is a guess; the range shows what losing some would do.',
    ],
  };
}

/** Deposits on what was sold but not paid yet: `percent` of each open sale or invoice arrives on its date. */
function depositsOnOpen(ctx: SalesContext, percent: number): SalesRun {
  const open = ctx.book.sales.filter((s) => s.status === 'open');
  const add: Extra[] = open.map((s) => ({ id: s.id, label: `${s.number} deposit`, date: s.date, amount: cents(s.total * percent / 100), entity: s.entity })).filter((e) => e.amount > 0);
  const replay = monthly({ ...ctx.book, in: [...ctx.book.in, ...add] }, ctx.now, ctx.win);
  const changes = add.slice(0, ROWS_SHOWN).map((e): ReplayChange => ({ entity: e.entity, id: e.id, label: e.label, projectId: 'deposits', date: e.date, amount: e.amount, effect: 'moved' }));
  if (add.length > ROWS_SHOWN) {
    const rest = add.slice(ROWS_SHOWN);
    changes.push({ entity: 'sales_orders', id: 'deposits:more', label: `${rest.length} more deposits`, projectId: 'deposits', date: rest[0]!.date, amount: cents(rest.reduce((s, e) => s + e.amount, 0)), effect: 'moved' });
  }
  return {
    rule: { id: 'deposits', percent },
    title: `Your last 12 months taking ${pct(percent)}% deposits`,
    replay, dropped: [], changes, exact: true, noun: { one: 'sale', many: 'sales' },
    assumptions: [
      ...bookNotes(ctx.book, ctx.win),
      add.length
        ? `${plural(add.length, 'open sale or invoice', 'open sales and invoices')} would have paid ${pct(percent)}% up front, on the day ${add.length === 1 ? 'it was' : 'each was'} made. Nothing else changes.`
        : 'Every sale in these months was paid when it was made, so a deposit would not have changed when money came in.',
      'This assumes your customers accept a deposit.',
    ],
  };
}

const DEFAULT_NO_SHOWS = 0.1;

/**
 * No-show deposits: for every booking that happened, `noShows / (1 - noShows)` more were booked and missed; each missed one
 * would have left `percent`% of the usual sale behind. The records' own cancelled sales set the share when there are any.
 */
function noShowDeposits(ctx: SalesContext, rule: Extract<ReplayRule, { id: 'no_show_deposits' }>): SalesRun {
  const percent = Math.max(0, Math.min(100, Number.isFinite(rule.percent) ? rule.percent : 0));
  const sales = ctx.book.sales.filter((s) => s.entity === 'sales_orders');
  const fromRecords = rule.noShows === undefined && ctx.book.voided > 0 && sales.length > 0;
  const noShows = Math.max(0, Math.min(0.9, rule.noShows ?? (fromRecords ? ctx.book.voided / (ctx.book.voided + sales.length) : DEFAULT_NO_SHOWS)));
  const usual = sales.length ? sales.reduce((s, x) => s + x.total, 0) / sales.length : 0;
  const perMonth = new Map<string, number>();
  for (const s of sales) perMonth.set(s.date.slice(0, 7), (perMonth.get(s.date.slice(0, 7)) ?? 0) + 1);
  const depositsAt = (r: number): Extra[] => [...perMonth].map(([month, booked]) => {
    const missed = (booked * r) / (1 - r);
    return { id: `no-shows-${month}`, label: `About ${Math.round(missed).toLocaleString('en-US')} no-shows' deposits`, date: `${month}-01`, amount: cents(missed * usual * percent / 100), entity: 'sales_orders' };
  }).filter((e) => e.amount > 0);
  const linesAt = (r: number) => monthly({ ...ctx.book, in: [...ctx.book.in, ...depositsAt(r)] }, ctx.now, ctx.win);
  const point = pointOf(ctx.book);
  const range = guessPoints(noShows).filter((p) => p < 1).map((p) => point(linesAt(p), ctx.win, p));
  const own = depositsAt(noShows);
  const share = `${pct(noShows * 100)}%`;
  return {
    rule: { id: 'no_show_deposits', percent, ...(rule.noShows !== undefined ? { noShows } : {}) },
    title: `Your last 12 months with ${pct(percent)}% no-show deposits`,
    replay: linesAt(noShows), dropped: [], exact: false, range, rangeLabel: 'Bookings that are no-shows', noun: { one: 'month', many: 'months' },
    changes: own.map((e): ReplayChange => ({ entity: e.entity, id: e.id, label: e.label, projectId: e.id, date: e.date, amount: e.amount, effect: 'moved' })),
    assumptions: [
      ...bookNotes(ctx.book, ctx.win),
      fromRecords
        ? `Your records have ${plural(ctx.book.voided, 'cancelled sale', 'cancelled sales')} beside ${plural(sales.length, 'sale', 'sales')}, so ${share} of bookings are counted as no-shows.`
        : rule.noShows !== undefined
          ? `No-shows are your guess: ${share} of bookings. Your records do not say who did not come.`
          : `Your records do not say who did not come, so this guesses ${share} of bookings (1 in 10). The range shows other guesses.`,
      `Each no-show leaves ${pct(percent)}% of your usual sale ($${usual.toFixed(2)}) behind. Nobody who did come is charged anything more, and nobody books less because of the deposit.`,
    ],
  };
}

function closeSlowDays(ctx: SalesContext, rule: Extract<ReplayRule, { id: 'close_slow_day' }>): SalesRun {
  const days = daysByMargin(ctx.book);
  const n = Math.max(0, Math.min(Math.max(1, Math.floor(rule.count)), days.length - 1));
  const lose = Math.max(0, Math.min(1, Number.isFinite(rule.lose) ? Math.round(rule.lose * 10000) / 10000 : 1));
  const closed = days.slice(0, n);
  const which = new Set(closed.map((d) => d.day));
  const onThose = ctx.book.sales.filter((s) => s.entity === 'sales_orders' && which.has(weekday(s.date))).sort((a, b) => a.total - b.total || a.date.localeCompare(b.date));
  const labor = ctx.book.labor;
  const saves = labor?.byTime && labor.perMonth && ctx.book.since !== null ? (labor.perMonth * n) / days.length : 0;
  const wagesSaved: Extra[] = [];
  if (saves && ctx.book.since !== null) {
    const daysThisMonth = new Date(ctx.now.getFullYear(), ctx.now.getMonth() + 1, 0).getDate();
    for (let i = Math.max(ctx.book.since, ctx.win.first); i <= ctx.win.last; i++) {
      wagesSaved.push({ id: `wages-${monthKey(i)}`, label: 'Wages for the closed days', date: firstDay(i), amount: -cents(saves * (i === ctx.win.last ? ctx.now.getDate() / daysThisMonth : 1)), entity: 'payroll_entries' });
    }
  }
  const at = (p: number) => {
    const gone = new Set(onThose.slice(0, Math.round(p * onThose.length)).map((s) => s.id));
    const { book, taken } = without(ctx.book, (s) => gone.has(s.id));
    return { book: { ...book, out: [...book.out, ...wagesSaved] }, taken };
  };
  const points = [...new Set([0.25, 0.5, 0.75, 1, lose])].sort((a, b) => a - b);
  const point = pointOf(ctx.book);
  let own: Line[] = [];
  let ownTaken: Taken[] = [];
  const range = points.map((p) => {
    const { book, taken } = at(p);
    const lines = monthly(book, ctx.now, ctx.win);
    if (p === lose) { own = lines; ownTaken = taken; }
    return point(lines, ctx.win, p);
  });
  const changes = closed.flatMap((d) => changesFor(d.id, ownTaken.filter((t) => weekday(t.sale.date) === d.day), (t) => `${t.sale.number} on ${t.sale.date}`));
  if (saves) changes.push(...wagesSaved.map((e): ReplayChange => ({ entity: e.entity, id: e.id, label: e.label, projectId: closed[0]?.id ?? null, date: e.date, amount: -e.amount, effect: 'removed' })));
  const names = closed.map((d) => d.name).join(' and ');
  return {
    rule: { id: 'close_slow_day', count: n, lose },
    title: n ? `Your last 12 months closed on ${names}` : 'Your last 12 months with a day closed',
    replay: own, dropped: closed.map(({ day: _d, ...j }) => j), changes, exact: false, range, rangeLabel: "Those days' sales you'd lose", noun: { one: 'day', many: 'days' },
    assumptions: [
      ...bookNotes(ctx.book, ctx.win),
      'Your records keep the day of each sale but not the hour, so the slowest day is the finest slot SkimpCode can close. It is the weekday that made the least money.',
      lose >= 1
        ? `Every sale on ${names || 'that day'} is lost: nobody comes on another day instead. That is the worst case; the range shows customers coming back another day.`
        : `${pct(lose * 100)}% of the sales on ${names || 'that day'} are lost and the rest come on another day. That share is a guess.`,
      saves ? `Wages for ${n === 1 ? 'that day' : 'those days'} are saved: ${n} of your ${days.length} open days.` : labor ? 'Your pay is not by the hour or day, so closing a day saves no wages here.' : 'No wages are counted, so closing saves nothing but the stock those sales used.',
    ],
  };
}

/** Runs one rule on the sales book. Contractor rules are read as their nearest sales rule. */
export function salesReplay(ctx: SalesContext, rule: ReplayRule): SalesRun {
  switch (rule.id) {
    case 'drop_worst_jobs':
    case 'drop_slow_items': return dropSlowItems(ctx, rule.count);
    case 'raise_prices': return raisePrices(ctx, rule);
    case 'deposits': return ctx.book.type === 'appointments' ? noShowDeposits(ctx, { id: 'no_show_deposits', percent: rule.percent }) : depositsOnOpen(ctx, Math.max(0, Math.min(100, rule.percent)));
    case 'no_show_deposits': return noShowDeposits(ctx, rule);
    case 'close_slow_day': return closeSlowDays(ctx, rule);
  }
}

/** The exact rules a night run tries on sales: drop the 1 to 5 slowest items (not offered when there is no item to drop), and (when anything is sold on account) deposits. */
export function salesNightVariants(book: Book): readonly ReplayRule[] {
  const open = book.sales.some((s) => s.status === 'open');
  return [
    ...(itemsByMargin(book).length < 2 ? [] : [1, 2, 3, 4, 5]).map((count): ReplayRule => ({ id: 'drop_slow_items', count })),
    ...(open && book.type !== 'appointments' ? [10, 20, 30, 40, 50].map((percent): ReplayRule => ({ id: 'deposits', percent })) : []),
  ];
}
