/**
 * The numbers of a business that sells things: a food truck, a studio that ships online orders, a garage, a shop on the
 * corner (owner, 2026-11-12). Read with SQL from the same store and contract as every other answer: products, sales
 * orders and their lines, inventory with reorder points (materials), customers (clients) and work orders. Nothing is
 * estimated: an empty store gives an empty answer.
 *
 * Money is dollars, dates are YYYY-MM-DD civil dates, `today` is passed in. A sale counts unless it was refunded or
 * voided; an open sale (a wholesale invoice on terms) is a sale that is still owed.
 */
import type { LocalStore } from '../data/local-store';
import { monthPeriod, periodBefore, previousMonth, type Period } from './period';
import { ymd } from './sample/plumbline';
import type { EntityRef } from './understand';

type Store = Pick<LocalStore, 'query' | 'tenantId'>;

const at = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const parse = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y!, m! - 1, d!); };
const n = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const COUNTS = `o.status IN ('paid','open')`;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

async function rows<T>(store: Store, sql: string, params: unknown[] = []): Promise<T[]> {
  return store.query<T>(sql, [store.tenantId, ...params]);
}

// ---------------------------------------------------------------------------------------------------------------------
// Which kind of business this is.

/**
 * `sales`: the business keeps sales and no pay applications (a shop, a truck, a studio, a garage). `billing`: a
 * contractor billing by pay application, which keeps every contractor answer exactly as it was.
 */
export type Basis = 'billing' | 'sales';

export async function basisOf(store: Store): Promise<Basis> {
  const [r] = await rows<{ sales: boolean; billing: boolean }>(store,
    `SELECT EXISTS (SELECT 1 FROM sales_orders WHERE organization_id = $1) AS sales, EXISTS (SELECT 1 FROM pay_applications WHERE organization_id = $1) AS billing`);
  return r?.sales && !r.billing ? 'sales' : 'billing';
}

// ---------------------------------------------------------------------------------------------------------------------
// Periods as a seller reads them.

/** Sales happen in the week that holds today: at the weekend "this week" is the one ending, not the one ahead. */
export function sellingPeriod(p: Period, today: string): Period {
  if (p.unit !== 'week' || p.from <= today) return p;
  const from = at(parse(p.from), -7);
  return { from: ymd(from), to: ymd(at(from, 6)), unit: 'week', label: 'this week' };
}

/**
 * What a period is set against. A period still running (this week, this month) is compared with the same days of the
 * one before, never with a whole one; a finished one with the whole one before it.
 */
export function sameSpanBefore(p: Period, today: string, now: Date): Period {
  const running = p.from <= today && today < p.to;
  const span = (from: Date, days: number, label: string, unit: Period['unit'] = 'span'): Period => ({ from: ymd(from), to: ymd(at(from, days - 1)), unit, label });
  const elapsed = Math.round((parse(today).getTime() - parse(p.from).getTime()) / 86_400_000) + 1;
  if (p.unit === 'day') {
    const d = parse(p.from);
    return span(at(d, -7), 1, `last ${d.toLocaleDateString('en-US', { weekday: 'long' })}`, 'day');
  }
  if (p.unit === 'week') return running ? span(at(parse(p.from), -7), elapsed, 'the same days last week') : { ...span(at(parse(p.from), -7), 7, p.label === 'this week' ? 'last week' : 'the week before'), unit: 'week' };
  if (p.unit === 'month') {
    const before = previousMonth(p, now);
    if (!running) return before;
    const days = Math.min(elapsed, Math.round((parse(before.to).getTime() - parse(before.from).getTime()) / 86_400_000) + 1);
    return span(parse(before.from), days, `the same days of ${MONTHS[parse(before.from).getMonth()]}`);
  }
  return periodBefore(p, now);
}

/**
 * A like-for-like comparison: while today is still trading, its half-day is set against a whole one a week ago, so the
 * days compared are the finished ones (through yesterday) on both sides. The figures shown still include today.
 */
export function likeFor(p: Period, today: string, now: Date): { now: Period; before: Period } {
  const running = p.from < today && today <= p.to;
  const until = running ? ymd(at(parse(today), -1)) : p.to < today ? p.to : today;
  return { now: { ...p, to: until }, before: sameSpanBefore(p, until, now) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Shapes.

export interface DaySales { readonly date: string; readonly total: number; readonly orders: number }
export interface ItemSales {
  readonly id: string; readonly name: string; readonly category: string;
  readonly units: number; readonly revenue: number;
  /** The same item in the period it is compared with, and in the finished days of this one that are set against it. */
  readonly prevUnits: number; readonly prevRevenue: number;
  readonly likeUnits: number; readonly likeRevenue: number;
}

/** What a selling business's overview and sales answers carry beside the figures every business has. */
export interface ShopFigures {
  readonly orders: number;
  /** Average sale. */
  readonly average: number;
  /** What it is compared with (`total`, `orders`), and the finished days of this period set against it (`now`). */
  readonly compare: { readonly label: string; readonly total: number; readonly orders: number; readonly now: number };
  /** Every day of the period, up to today. */
  readonly days: readonly DaySales[];
  readonly channels: readonly { readonly channel: string; readonly total: number; readonly orders: number }[];
  /** The best sellers of the period, by money. */
  readonly top: readonly ItemSales[];
  /** Inventory at or below its reorder point. */
  readonly low: number;
  /** Orders due out today (or late) and not yet shipped. */
  readonly toShip: number;
  /** Work orders not yet picked up, and of those ready for pickup. */
  readonly inShop: number;
  readonly ready: number;
  /** Appointments on the book today (not cancelled, not a no-show), where the business keeps a book. */
  readonly booked?: number;
}

export interface TopItemsData {
  readonly kind: 'top_items';
  readonly period: Period;
  readonly compare: Period;
  readonly total: number;
  /** Everything sold in the period it is compared with, and in the finished days of this one set against it. */
  readonly before: number;
  readonly likeNow: number;
  readonly units: number;
  /** Every item sold in the period, the best first. */
  readonly items: readonly ItemSales[];
}

export interface OrderRow {
  readonly id: string; readonly number: string; readonly customer: string; readonly date: string;
  readonly items: number;
  /** What is in it, the biggest line first ("Fig Leaf Candle, 8 oz ×2, Ring Dish"). */
  readonly summary: string;
  readonly channel: string; readonly shipBy: string | null; readonly fulfillment: string; readonly total: number;
}
export interface OrdersData {
  readonly kind: 'orders';
  /** The ship-by days read. */
  readonly period: Period;
  /** Due out in the period and not shipped yet. */
  readonly due: readonly OrderRow[];
  /** Due out before the period and still not shipped (only when the period holds today). */
  readonly late: readonly OrderRow[];
  /** Shipped already, of those due in the period. */
  readonly shipped: number;
  /** The next day after the period with orders to ship, and how many. */
  readonly next: { readonly date: string; readonly count: number } | null;
}

export type StockState = 'out' | 'low' | 'ok';
export interface StockRow { readonly id: string; readonly name: string; readonly sku: string; readonly unit: string; readonly onHand: number; readonly reorderAt: number | null; readonly unitCost: number; readonly state: StockState }
export interface StockData { readonly kind: 'stock'; readonly items: readonly StockRow[] }

export type WorkStatus = 'scheduled' | 'waiting' | 'in_bay' | 'waiting_parts' | 'ready' | 'picked_up';
export interface WorkOrderRow {
  readonly id: string; readonly number: string; readonly subject: string; readonly concern: string;
  readonly customer: string; readonly customerId: string | null; readonly phone: string;
  readonly bay: string | null; readonly tech: string | null; readonly status: WorkStatus;
  readonly opened: string | null; readonly promised: string | null; readonly amount: number;
}
export interface WorkOrdersData { readonly kind: 'work_orders'; readonly today: string; readonly items: readonly WorkOrderRow[] }

export type ApptStatus = 'booked' | 'confirmed' | 'arrived' | 'completed' | 'no_show' | 'cancelled';
export interface AppointmentRow {
  readonly id: string; readonly date: string;
  /** "14:30" on a 24-hour clock, or null when only the day was kept. */
  readonly time: string | null;
  readonly minutes: number; readonly service: string; readonly staff: string | null;
  readonly customer: string; readonly customerId: string | null; readonly phone: string;
  readonly price: number; readonly status: ApptStatus; readonly notes: string;
}
/** One person's share of the book: how many they have, the time it takes and what it is worth. */
export interface StaffBook { readonly name: string; readonly count: number; readonly minutes: number; readonly value: number }
/**
 * The book of a business that works by appointment (a salon, a clinic, a studio's classes, a cleaner's visits): who is
 * coming in, when, for what and with whom, for the day or the days asked.
 */
export interface AppointmentsData {
  readonly kind: 'appointments';
  readonly period: Period;
  readonly today: string;
  /** Every appointment in the period, in the order of the day. Cancelled ones and no-shows are kept, marked. */
  readonly items: readonly AppointmentRow[];
  /** Still on the book or done (not cancelled, not a no-show), and what they come to. */
  readonly kept: number;
  readonly value: number;
  readonly noShows: number;
  readonly cancelled: number;
  readonly staff: readonly StaffBook[];
  /** Each day of the period that has appointments (kept ones only). */
  readonly days: readonly { readonly date: string; readonly count: number; readonly value: number }[];
  /** The next day after the period with something on the book, and how many. */
  readonly next: { readonly date: string; readonly count: number } | null;
}

/** A selling business's customer: what they bought over the last year. */
export interface ShopCustomerFigures {
  readonly first: string | null; readonly last: string | null; readonly wholesale: boolean;
  /** Orders in each of the last six months, oldest first (this month so far last). */
  readonly monthly: readonly number[];
}

// ---------------------------------------------------------------------------------------------------------------------
// Reads.

export async function salesIn(store: Store, from: string, to: string, focus?: EntityRef): Promise<{ total: number; paid: number; open: number; orders: number }> {
  const f = focus?.type === 'client' ? { sql: ' AND o.client_id = $4', params: [focus.id] } : { sql: '', params: [] };
  const [r] = await rows<{ total: number; paid: number; open: number; orders: number }>(store,
    `SELECT coalesce(sum(o.total_amount), 0)::float8 AS total, coalesce(sum(o.total_amount) FILTER (WHERE o.status = 'paid'), 0)::float8 AS paid,
            coalesce(sum(o.total_amount) FILTER (WHERE o.status = 'open'), 0)::float8 AS open, count(*)::int AS orders
     FROM sales_orders o WHERE o.organization_id = $1 AND ${COUNTS} AND o.order_date BETWEEN $2 AND $3${f.sql}`, [from, to, ...f.params]);
  return { total: n(r?.total), paid: n(r?.paid), open: n(r?.open), orders: n(r?.orders) };
}

/** Every day of `p` up to today, with what sold. */
export async function daysIn(store: Store, p: Period, today: string): Promise<DaySales[]> {
  const to = p.to < today ? p.to : today;
  if (to < p.from) return [];
  const got = await rows<{ date: string; total: number; orders: number }>(store,
    `SELECT o.order_date::text AS date, sum(o.total_amount)::float8 AS total, count(*)::int AS orders FROM sales_orders o
     WHERE o.organization_id = $1 AND ${COUNTS} AND o.order_date BETWEEN $2 AND $3 GROUP BY 1`, [p.from, to]);
  const by = new Map(got.map((g) => [g.date, g]));
  const span = Math.round((parse(to).getTime() - parse(p.from).getTime()) / 86_400_000) + 1;
  return Array.from({ length: span }, (_, i) => {
    const date = ymd(at(parse(p.from), i));
    const g = by.get(date);
    return { date, total: n(g?.total), orders: n(g?.orders) };
  });
}

/** Twelve months of sales to the month `now` is in (the paid part as "collected"), for the year's chart. */
export async function salesMonths(store: Store, now: Date): Promise<{ month: string; billed: number; collected: number }[]> {
  const first = new Date(now.getFullYear(), now.getMonth() - 11, 1);
  const got = await rows<{ month: string; total: number; paid: number }>(store,
    `SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM-01') AS month, sum(o.total_amount)::float8 AS total,
            coalesce(sum(o.total_amount) FILTER (WHERE o.status = 'paid'), 0)::float8 AS paid
     FROM sales_orders o WHERE o.organization_id = $1 AND ${COUNTS} AND o.order_date >= $2 GROUP BY 1`, [ymd(first)]);
  const by = new Map(got.map((g) => [g.month, g]));
  return Array.from({ length: 12 }, (_, i) => {
    const month = ymd(new Date(first.getFullYear(), first.getMonth() + i, 1));
    return { month, billed: n(by.get(month)?.total), collected: n(by.get(month)?.paid) };
  });
}

export async function itemsIn(store: Store, p: Period, before: Period, like: Period = p): Promise<ItemSales[]> {
  const read = (from: string, to: string) => rows<{ id: string; name: string; category: string; units: number; revenue: number }>(store,
    `SELECT coalesce(p.id::text, l.description) AS id, coalesce(p.name, l.description) AS name, coalesce(p.category, '') AS category,
            sum(l.quantity)::float8 AS units, sum(l.line_amount)::float8 AS revenue
     FROM order_lines l JOIN sales_orders o ON o.id = l.order_id LEFT JOIN products p ON p.id = l.product_id
     WHERE l.organization_id = $1 AND ${COUNTS} AND o.order_date BETWEEN $2 AND $3 GROUP BY 1, 2, 3`, [from, to]);
  const [now, then, same] = await Promise.all([read(p.from, p.to), read(before.from, before.to), like === p ? Promise.resolve(null) : read(like.from, like.to)]);
  const prev = new Map(then.map((t) => [t.id, t]));
  const likeOf = new Map((same ?? now).map((t) => [t.id, t]));
  return now
    .map((i) => ({
      id: i.id, name: i.name, category: i.category, units: n(i.units), revenue: n(i.revenue), prevUnits: n(prev.get(i.id)?.units), prevRevenue: n(prev.get(i.id)?.revenue),
      likeUnits: n(likeOf.get(i.id)?.units), likeRevenue: n(likeOf.get(i.id)?.revenue),
    }))
    .sort((a, b) => b.revenue - a.revenue || b.units - a.units || a.name.localeCompare(b.name));
}

async function channelsIn(store: Store, p: Period): Promise<ShopFigures['channels']> {
  const got = await rows<{ channel: string; total: number; orders: number }>(store,
    `SELECT coalesce(o.channel, '') AS channel, sum(o.total_amount)::float8 AS total, count(*)::int AS orders FROM sales_orders o
     WHERE o.organization_id = $1 AND ${COUNTS} AND o.order_date BETWEEN $2 AND $3 GROUP BY 1 ORDER BY 2 DESC`, [p.from, p.to]);
  return got.map((g) => ({ channel: g.channel, total: n(g.total), orders: n(g.orders) }));
}

/** The figures a selling business's overview and sales answers both stand on. */
export async function shopFigures(store: Store, p: Period, today: string, now: Date): Promise<ShopFigures & { total: number; paid: number; open: number }> {
  const like = likeFor(p, today, now);
  const before = like.before;
  const [current, prior, sameNow, days, channels, top, stock, ship, shop, book] = await Promise.all([
    salesIn(store, p.from, p.to),
    salesIn(store, before.from, before.to),
    like.now.to === p.to ? Promise.resolve(null) : salesIn(store, like.now.from, like.now.to),
    daysIn(store, p, today),
    channelsIn(store, p),
    itemsIn(store, p, before, like.now),
    stockOf(store),
    orders(store, { from: today, to: today, unit: 'day', label: 'today' }, today),
    workOrders(store, today),
    appointments(store, undefined, today),
  ]);
  return {
    total: current.total, paid: current.paid, open: current.open,
    orders: current.orders, average: current.orders ? current.total / current.orders : 0,
    compare: { label: before.label, total: prior.total, orders: prior.orders, now: (sameNow ?? current).total },
    days, channels, top: top.slice(0, 3),
    low: stock.items.filter((s) => s.state !== 'ok').length,
    toShip: ship.due.length + ship.late.length,
    inShop: shop.items.length, ready: shop.items.filter((w) => w.status === 'ready').length,
    ...(book.kept ? { booked: book.kept } : {}),
  };
}

export async function topItems(store: Store, asked: Period | undefined, today: string, now: Date): Promise<TopItemsData> {
  const period = sellingPeriod(asked ?? { ...weekHolding(today), label: 'this week' }, today);
  const like = likeFor(period, today, now);
  const compare = like.before;
  const [items, before, sameNow] = await Promise.all([itemsIn(store, period, compare, like.now), salesIn(store, compare.from, compare.to), salesIn(store, like.now.from, like.now.to)]);
  return { kind: 'top_items', period, compare, total: items.reduce((s, i) => s + i.revenue, 0), before: before.total, likeNow: sameNow.total, units: items.reduce((s, i) => s + i.units, 0), items };
}

/** The Monday-to-Sunday week that holds `today`. */
export function weekHolding(today: string): Period {
  const d = parse(today);
  const monday = at(d, -((d.getDay() + 6) % 7));
  return { from: ymd(monday), to: ymd(at(monday, 6)), unit: 'week', label: 'this week' };
}

/** The days a business that ships reads: what is due out today, unless another day was asked. */
export async function orders(store: Store, asked: Period | undefined, today: string): Promise<OrdersData> {
  const period = asked ?? { from: today, to: today, unit: 'day' as const, label: 'today' };
  const list = await rows<OrderRow & { open: boolean }>(store,
    `SELECT o.id::text, o.order_number AS number, coalesce(c.name, initcap(coalesce(o.channel, 'walk-in'))) AS customer, o.order_date::text AS date,
            coalesce((SELECT sum(l.quantity) FROM order_lines l WHERE l.order_id = o.id), 0)::int AS items,
            coalesce((SELECT string_agg(l.description || CASE WHEN l.quantity > 1 THEN ' ×' || (l.quantity::int)::text ELSE '' END, ', ' ORDER BY l.line_amount DESC)
                      FROM order_lines l WHERE l.order_id = o.id), '') AS summary,
            coalesce(o.channel, '') AS channel, o.ship_by_date::text AS "shipBy", o.fulfillment, o.total_amount::float8 AS total,
            o.fulfillment IN ('unfulfilled', 'packed') AS open
     FROM sales_orders o LEFT JOIN clients c ON c.id = o.client_id
     WHERE o.organization_id = $1 AND o.ship_by_date IS NOT NULL AND o.status IN ('paid', 'open')
       AND ((o.ship_by_date BETWEEN $2 AND $3) OR (o.ship_by_date < $2 AND o.fulfillment IN ('unfulfilled', 'packed')) OR (o.ship_by_date > $3 AND o.fulfillment IN ('unfulfilled', 'packed')))
     ORDER BY o.ship_by_date, CASE o.fulfillment WHEN 'packed' THEN 1 ELSE 0 END, o.order_number`, [period.from, period.to]);
  const shape = (o: OrderRow & { open: boolean }): OrderRow => ({ id: o.id, number: o.number, customer: o.customer, date: o.date, items: n(o.items), summary: o.summary, channel: o.channel, shipBy: o.shipBy, fulfillment: o.fulfillment, total: n(o.total) });
  const inPeriod = list.filter((o) => o.shipBy! >= period.from && o.shipBy! <= period.to);
  const after = list.filter((o) => o.shipBy! > period.to && o.open);
  const nextDate = after[0]?.shipBy ?? null;
  return {
    kind: 'orders', period,
    due: inPeriod.filter((o) => o.open).map(shape),
    late: period.from <= today ? list.filter((o) => o.shipBy! < period.from && o.shipBy! < today && o.open).map(shape) : [],
    shipped: inPeriod.filter((o) => !o.open && o.fulfillment !== 'cancelled').length,
    next: nextDate ? { date: nextDate, count: after.filter((o) => o.shipBy === nextDate).length } : null,
  };
}

const STATE_ORDER: Record<StockState, number> = { out: 0, low: 1, ok: 2 };

export async function stockOf(store: Store): Promise<StockData> {
  const got = await rows<{ id: string; name: string; sku: string; unit: string; on_hand: number; reorder: number | null; cost: number }>(store,
    `SELECT id::text, name, coalesce(sku, '') AS sku, coalesce(unit, '') AS unit, coalesce(quantity_on_hand, 0)::float8 AS on_hand,
            reorder_point::float8 AS reorder, coalesce(unit_cost, 0)::float8 AS cost
     FROM materials WHERE organization_id = $1`);
  const items = got.map((m): StockRow => {
    const onHand = n(m.on_hand);
    const reorderAt = m.reorder === null ? null : n(m.reorder);
    const state: StockState = onHand <= 0 ? 'out' : reorderAt !== null && onHand <= reorderAt ? 'low' : 'ok';
    return { id: m.id, name: m.name, sku: m.sku, unit: m.unit, onHand, reorderAt, unitCost: n(m.cost), state };
  });
  // Out first, then the lowest against its own reorder point, then the rest by name.
  const ratio = (s: StockRow) => (s.reorderAt ? s.onHand / s.reorderAt : Number.POSITIVE_INFINITY);
  return { kind: 'stock', items: items.sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || ratio(a) - ratio(b) || a.name.localeCompare(b.name)) };
}

const WORK_ORDER: Record<WorkStatus, number> = { in_bay: 0, waiting_parts: 1, ready: 2, waiting: 3, scheduled: 4, picked_up: 5 };

/** The board: every work order not yet picked up, the cars being worked on first. */
export async function workOrders(store: Store, today: string, focus?: EntityRef): Promise<WorkOrdersData> {
  const f = focus?.type === 'client' ? { sql: ' AND w.client_id = $2', params: [focus.id] } : { sql: '', params: [] };
  const got = await rows<WorkOrderRow>(store,
    `SELECT w.id::text, w.work_order_number AS number, w.subject, coalesce(w.concern, '') AS concern, coalesce(c.name, '') AS customer,
            w.client_id::text AS "customerId", coalesce(c.phone_number, '') AS phone, w.bay, w.technician AS tech, w.status,
            w.opened_date::text AS opened, w.promised_date::text AS promised, coalesce(w.estimate_amount, 0)::float8 AS amount
     FROM work_orders w LEFT JOIN clients c ON c.id = w.client_id
     WHERE w.organization_id = $1 AND w.status <> 'picked_up'${f.sql}`, f.params);
  return {
    kind: 'work_orders', today,
    items: got.map((w) => ({ ...w, amount: n(w.amount) })).sort((a, b) => WORK_ORDER[a.status] - WORK_ORDER[b.status] || (a.bay ?? 'z').localeCompare(b.bay ?? 'z') || a.number.localeCompare(b.number)),
  };
}

const OFF_THE_BOOK: ReadonlySet<ApptStatus> = new Set<ApptStatus>(['cancelled', 'no_show']);

/** The book for today, or for the days asked (of one customer, when one was asked about). */
export async function appointments(store: Store, asked: Period | undefined, today: string, focus?: EntityRef): Promise<AppointmentsData> {
  const period = asked ?? { from: today, to: today, unit: 'day' as const, label: 'today' };
  const f = focus?.type === 'client' ? { sql: ' AND a.client_id = $4', params: [focus.id] } : { sql: '', params: [] };
  const [got, [after]] = await Promise.all([
    rows<AppointmentRow>(store,
      `SELECT a.id::text, a.appointment_date::text AS date, a.start_time AS time, coalesce(a.duration_minutes, 0)::int AS minutes, a.service,
              a.staff_name AS staff, coalesce(c.name, '') AS customer, a.client_id::text AS "customerId", coalesce(c.phone_number, '') AS phone,
              coalesce(a.price, 0)::float8 AS price, a.status, coalesce(a.notes, '') AS notes
       FROM appointments a LEFT JOIN clients c ON c.id = a.client_id
       WHERE a.organization_id = $1 AND a.appointment_date BETWEEN $2 AND $3${f.sql}
       ORDER BY a.appointment_date, a.start_time NULLS LAST, a.staff_name NULLS LAST, a.service`, [period.from, period.to, ...f.params]),
    rows<{ date: string; count: number }>(store,
      `SELECT a.appointment_date::text AS date, count(*)::int AS count FROM appointments a
       WHERE a.organization_id = $1 AND a.appointment_date > $2 AND a.status NOT IN ('cancelled', 'no_show')${f.sql.replace('$4', '$3')}
       GROUP BY a.appointment_date ORDER BY a.appointment_date LIMIT 1`, [period.to, ...f.params]),
  ]);
  const items = got.map((a) => ({ ...a, minutes: n(a.minutes), price: n(a.price) }));
  const kept = items.filter((a) => !OFF_THE_BOOK.has(a.status));
  const staff = new Map<string, { count: number; minutes: number; value: number }>();
  const days = new Map<string, { count: number; value: number }>();
  for (const a of kept) {
    const who = staff.get(a.staff ?? '') ?? { count: 0, minutes: 0, value: 0 };
    staff.set(a.staff ?? '', { count: who.count + 1, minutes: who.minutes + a.minutes, value: who.value + a.price });
    const day = days.get(a.date) ?? { count: 0, value: 0 };
    days.set(a.date, { count: day.count + 1, value: day.value + a.price });
  }
  return {
    kind: 'appointments', period, today, items,
    kept: kept.length, value: kept.reduce((s, a) => s + a.price, 0),
    noShows: items.filter((a) => a.status === 'no_show').length, cancelled: items.filter((a) => a.status === 'cancelled').length,
    // Whoever has the fullest book first; appointments with nobody named are left out of the split.
    staff: [...staff].filter(([name]) => name).map(([name, v]) => ({ name, ...v })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    days: [...days].map(([date, v]) => ({ date, ...v })),
    next: after ? { date: after.date, count: n(after.count) } : null,
  };
}

/** A selling business's customers, by what they spent over the last year. */
export async function shopCustomers(store: Store, today: string, focus?: EntityRef): Promise<{ rows: (ShopCustomerFigures & { id: string; name: string; contact: string; phone: string; email: string; jobs: number; active: number; value: number; owed: number })[]; total: number }> {
  const f = focus?.type === 'client' ? { sql: ' AND c.id = $3', params: [focus.id] } : { sql: '', params: [] };
  const [got, all] = await Promise.all([
    rows<{ id: string; name: string; contact: string; phone: string; email: string; jobs: number; active: number; value: number; owed: number; first: string | null; last: string | null; wholesale: boolean }>(store,
      `SELECT c.id::text, c.name, coalesce(c.contact_name, '') AS contact, coalesce(c.phone_number, '') AS phone, coalesce(c.email_address, '') AS email,
              count(o.id)::int AS jobs, (count(o.id) FILTER (WHERE o.order_date > $2::date - 30))::int AS active,
              coalesce(sum(o.total_amount), 0)::float8 AS value, coalesce(sum(o.total_amount) FILTER (WHERE o.status = 'open'), 0)::float8 AS owed,
              min(o.order_date)::text AS first, max(o.order_date)::text AS last, coalesce(bool_or(o.channel = 'wholesale'), false) AS wholesale
       FROM clients c JOIN sales_orders o ON o.client_id = c.id AND ${COUNTS} AND o.order_date > $2::date - 365
       WHERE c.organization_id = $1${f.sql} GROUP BY c.id, c.name, c.contact_name, c.phone_number, c.email_address
       ORDER BY value DESC, c.name LIMIT 25`, [today, ...f.params]),
    salesIn(store, ymd(at(parse(today), -364)), today),
  ]);
  // Each one's orders a month, for the last six months.
  const from = (() => { const d = parse(today); return ymd(new Date(d.getFullYear(), d.getMonth() - 5, 1)); })();
  const months = Array.from({ length: 6 }, (_, i) => { const d = parse(from); return ymd(new Date(d.getFullYear(), d.getMonth() + i, 1)).slice(0, 7); });
  const per = got.length ? await rows<{ id: string; month: string; orders: number }>(store,
    `SELECT o.client_id::text AS id, to_char(o.order_date, 'YYYY-MM') AS month, count(*)::int AS orders FROM sales_orders o
     WHERE o.organization_id = $1 AND ${COUNTS} AND o.order_date >= $2 AND o.client_id = ANY($3::uuid[]) GROUP BY 1, 2`, [from, got.map((c) => c.id)]) : [];
  const monthly = (id: string) => months.map((m) => n(per.find((p) => p.id === id && p.month === m)?.orders));
  return { rows: got.map((c) => ({ ...c, jobs: n(c.jobs), active: n(c.active), value: n(c.value), owed: n(c.owed), monthly: monthly(c.id) })), total: all.total };
}

/** This month, as the overview reads it with no period asked. */
export const thisMonth = (now: Date): Period => monthPeriod(now.getFullYear(), now.getMonth(), now);
