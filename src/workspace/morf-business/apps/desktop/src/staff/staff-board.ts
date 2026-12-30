/**
 * The staff page (owner, 2026-11-12: "the pages that the whole staff can see for each business"). One screen the crew
 * works from, built from the business's own records: the garage's bay board, the studio's packing queue, the truck's prep
 * list, the shop's restock list, the contractor's day on site. It shows no money and no customer phone numbers: it is
 * for the people doing the work, on a screen anyone in the shop can read.
 *
 * A tap moves the work: a work order or an order changes in the store (so the owner's own cards show it), and work that
 * has no record of its own (prepped, restocked, done on site) is ticked for the day in the page's own list of ticks.
 * Which sections a page has comes from the trade and from what the store holds; a section with nothing in it is left out.
 */
import type { TradeId } from '../../shared/home-feeds';
import type { LocalStore } from '../data/local-store';
import { readAnswer, type WeekData } from '../answers/data';
import { basisOf, orders, stockOf, workOrders, type OrderRow, type StockRow, type WorkOrderRow, type WorkStatus } from '../answers/shop-data';
import { ymd } from '../answers/sample/plumbline';
import { staffScheduleOf, type StaffSchedule } from '../workspace/schedule/schedule-post';
import { loadBook } from '../workspace/schedule/shifts';

type Store = Pick<LocalStore, 'query' | 'tenantId'>;

export type StaffSectionKind = 'bays' | 'packing' | 'prep' | 'restock' | 'site';

/** A change to a record in the store, or a tick kept for the day. */
export type StaffAction =
  | { readonly type: 'record'; readonly label: string; readonly table: 'work_orders' | 'sales_orders'; readonly id: string; readonly to: string; /** What it was, so a wrong tap can be taken back. */ readonly from: string }
  | { readonly type: 'tick'; readonly label: string; readonly key: string };

export interface StaffTask {
  /** Stable for the day: the record's number, or the item's name. */
  readonly key: string;
  readonly title: string;
  readonly detail: string;
  /** A short fact beside the title: "Bay 1 · Dante", "Ship today", "12 lb left". */
  readonly meta: string;
  /** `late` is overdue or out, `now` is being worked on or due, `wait` is held up or ahead, `done` is finished. */
  readonly tone: 'late' | 'now' | 'wait' | 'done';
  /** The one number read from across the shop: the bay, how many to pack, how many usually sell, how much is left. */
  readonly badge: { readonly value: string; readonly label: string } | null;
  /** The column or group it sits in. */
  readonly lane: string;
  /** What the crew can tap, or null when there is nothing left to do to it here. */
  readonly action: StaffAction | null;
}

export interface StaffSection {
  readonly kind: StaffSectionKind;
  readonly title: string;
  /** One line under the title: "2 in the bay, 1 ready for pickup". */
  readonly summary: string;
  /** The lanes, in the order they are drawn. */
  readonly lanes: readonly string[];
  readonly tasks: readonly StaffTask[];
}

export interface StaffBoard {
  readonly trade: TradeId;
  readonly today: string;
  readonly sections: readonly StaffSection[];
  /** Tasks still to do, and all of them. */
  readonly open: number;
  readonly total: number;
  /**
   * The weeks the owner posted from the Schedule maker (workspace/schedule/schedule-post.ts), from this one on: names,
   * days, times and roles, no pay. Every person on staff sees it, whatever their grants.
   */
  readonly schedule?: StaffSchedule | null;
}

/** The board with the business's posted schedule on it, when there is one. */
export function withPostedSchedule(board: StaffBoard, scope: string, now: Date = new Date()): StaffBoard {
  const schedule = staffScheduleOf(loadBook(scope), ymd(now));
  return schedule ? { ...board, schedule } : board;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (parts: readonly (string | false | null)[]) => parts.filter(Boolean).join(', ');
const dayName = (date: string) => { const [y, m, d] = date.split('-').map(Number); return new Date(y!, m! - 1, d!).toLocaleDateString('en-US', { weekday: 'long' }); };
const at = (date: string, n: number) => { const [y, m, d] = date.split('-').map(Number); return ymd(new Date(y!, m! - 1, d! + n)); };

// ---------------------------------------------------------------------------------------------------------------------
// The bay board: work orders.

const BAY_LANES = ['In the bay', 'Waiting on parts', 'Up next', 'Ready for pickup'] as const;
const BAY_LANE: Record<WorkStatus, string> = { in_bay: 'In the bay', waiting_parts: 'Waiting on parts', waiting: 'Up next', scheduled: 'Up next', ready: 'Ready for pickup', picked_up: 'Ready for pickup' };
/** What a tap does to a work order: the next thing that happens to the car. */
const BAY_NEXT: Record<WorkStatus, { label: string; to: WorkStatus } | null> = {
  scheduled: { label: 'Checked in', to: 'waiting' },
  waiting: { label: 'Start', to: 'in_bay' },
  waiting_parts: { label: 'Parts are in', to: 'in_bay' },
  in_bay: { label: 'Ready', to: 'ready' },
  ready: { label: 'Picked up', to: 'picked_up' },
  picked_up: null,
};

function bayTask(w: WorkOrderRow, today: string): StaffTask {
  const next = BAY_NEXT[w.status];
  const late = w.promised !== null && w.promised < today && w.status !== 'ready';
  const promised = w.promised === null ? '' : w.promised === today ? 'Promised today' : w.promised < today ? 'Promised earlier' : `Promised ${dayName(w.promised)}`;
  return {
    key: w.number, title: w.subject, detail: w.concern, lane: BAY_LANE[w.status],
    badge: w.bay ? { value: w.bay.replace(/^bay\s*/i, ''), label: 'Bay' } : null,
    meta: list([w.number, w.tech, w.status === 'scheduled' ? 'Coming in' : promised]),
    tone: late ? 'late' : w.status === 'in_bay' ? 'now' : w.status === 'ready' ? 'done' : 'wait',
    action: next ? { type: 'record', label: next.label, table: 'work_orders', id: w.id, to: next.to, from: w.status } : null,
  };
}

async function bays(store: Store, today: string): Promise<StaffSection | null> {
  const { items } = await workOrders(store, today);
  if (!items.length) return null;
  const count = (s: WorkStatus) => items.filter((w) => w.status === s).length;
  return {
    kind: 'bays', title: 'Bay board', lanes: BAY_LANES, tasks: items.map((w) => bayTask(w, today)),
    summary: list([count('in_bay') > 0 && `${count('in_bay')} in the bay`, count('waiting_parts') > 0 && `${count('waiting_parts')} waiting on parts`, count('ready') > 0 && `${count('ready')} ready for pickup`]) || 'Nothing in the shop',
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The packing queue: orders with a ship-by date.

const PACK_LANES = ['To pack', 'Packed'] as const;

function packTask(o: OrderRow, today: string): StaffTask {
  const packed = o.fulfillment === 'packed';
  const late = o.shipBy !== null && o.shipBy < today;
  return {
    key: o.number, title: o.summary || plural(o.items, 'item'), detail: o.customer, lane: packed ? 'Packed' : 'To pack',
    badge: { value: String(o.items), label: o.items === 1 ? 'item' : 'items' },
    meta: list([o.number, late ? 'Late' : 'Ships today']),
    tone: late ? 'late' : packed ? 'wait' : 'now',
    action: { type: 'record', label: packed ? 'Shipped' : 'Packed', table: 'sales_orders', id: o.id, to: packed ? 'shipped' : 'packed', from: o.fulfillment },
  };
}

async function packing(store: Store, today: string): Promise<StaffSection | null> {
  const data = await orders(store, undefined, today);
  const open = [...data.late, ...data.due];
  if (!open.length && !data.shipped) return null;
  const toPack = open.filter((o) => o.fulfillment !== 'packed').length;
  return {
    kind: 'packing', title: 'Packing queue', lanes: PACK_LANES, tasks: open.map((o) => packTask(o, today)),
    summary: list([toPack > 0 && `${toPack} to pack`, open.length - toPack > 0 && `${open.length - toPack} packed`, data.late.length > 0 && `${data.late.length} late`, data.shipped > 0 && `${data.shipped} shipped today`]) || 'All shipped',
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The prep list: what this day of the week usually sells, from the last four of them, beside what has sold so far.

/** How many items the prep list carries: the ones that sell, not the whole menu. */
const PREP_ITEMS = 10;

async function prep(store: Store, today: string, ticks: ReadonlySet<string>): Promise<StaffSection | null> {
  const weeks = [7, 14, 21, 28].map((n) => at(today, -n));
  const got = await store.query<{ name: string; category: string; sold: number; before: number; days: number }>(
    `SELECT coalesce(p.name, l.description) AS name, coalesce(p.category, '') AS category,
            coalesce(sum(l.quantity) FILTER (WHERE o.order_date = $2), 0)::float8 AS sold,
            coalesce(sum(l.quantity) FILTER (WHERE o.order_date <> $2), 0)::float8 AS before,
            count(DISTINCT o.order_date) FILTER (WHERE o.order_date <> $2)::int AS days
     FROM order_lines l JOIN sales_orders o ON o.id = l.order_id LEFT JOIN products p ON p.id = l.product_id
     WHERE l.organization_id = $1 AND o.status IN ('paid', 'open') AND o.order_date IN ($2, $3, $4, $5, $6)
     GROUP BY 1, 2`, [store.tenantId, today, ...weeks]);
  // The days it traded, of those four: a truck closed one of them is averaged over the ones it was open.
  const traded = Math.max(0, ...got.map((g) => Number(g.days)));
  if (!traded) return null;
  const items = got.map((g) => ({ name: g.name, category: g.category, sold: Number(g.sold), usual: Math.round(Number(g.before) / traded) }))
    .filter((i) => i.usual > 0).sort((a, b) => b.usual - a.usual || a.name.localeCompare(b.name)).slice(0, PREP_ITEMS);
  if (!items.length) return null;
  const day = dayName(today);
  const tasks = items.map((i): StaffTask => {
    const key = `prep:${i.name}`;
    const done = ticks.has(key);
    const left = Math.max(0, i.usual - i.sold);
    return {
      key, title: i.name, detail: `About ${i.usual} on a ${day}`, lane: done ? 'Prepped' : 'To prep', badge: { value: String(i.usual), label: 'usual' },
      meta: i.sold > 0 ? `${i.sold} sold, about ${left} to go` : i.category,
      tone: done ? 'done' : 'now', action: { type: 'tick', label: done ? 'Undo' : 'Prepped', key },
    };
  });
  const done = tasks.filter((t) => t.tone === 'done').length;
  return { kind: 'prep', title: `${day} prep`, lanes: ['To prep', 'Prepped'], tasks, summary: done === tasks.length ? 'Everything is prepped' : `${done} of ${tasks.length} prepped` };
}

// ---------------------------------------------------------------------------------------------------------------------
// Running low: inventory at or below its reorder point.

function restockTask(s: StockRow, word: string, ticks: ReadonlySet<string>): StaffTask {
  const key = `stock:${s.sku || s.name}`;
  const done = ticks.has(key);
  const have = s.onHand <= 0 ? 'Out' : `${s.onHand} ${s.unit} left`.replace('  ', ' ');
  return {
    key, title: s.name, detail: s.reorderAt === null ? '' : `Keep ${s.reorderAt} ${s.unit}`.trim(), lane: done ? word : 'Running low',
    badge: { value: s.onHand <= 0 ? '0' : String(s.onHand), label: s.unit || 'left' },
    meta: have, tone: done ? 'done' : s.state === 'out' ? 'late' : 'now', action: { type: 'tick', label: done ? 'Undo' : word, key },
  };
}

async function restock(store: Store, trade: TradeId, ticks: ReadonlySet<string>): Promise<StaffSection | null> {
  const low = (await stockOf(store)).items.filter((s) => s.state !== 'ok');
  if (!low.length) return null;
  // A shop's crew fills the shelf from the back room; everyone else tells the owner it is on the order.
  const word = trade === 'retail' ? 'Restocked' : 'On the order';
  const tasks = low.map((s) => restockTask(s, word, ticks));
  const out = low.filter((s) => s.state === 'out').length;
  return {
    kind: 'restock', title: trade === 'retail' ? 'Restock' : 'Running low', lanes: ['Running low', word], tasks,
    summary: list([plural(low.length, 'item') + ' low', out > 0 && `${out} out`]),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The day on site: what the schedule holds today, job by job.

const SITE_TYPES: ReadonlySet<string> = new Set(['inspection', 'punch', 'start', 'finish']);

async function site(store: Store, today: string, now: Date, ticks: ReadonlySet<string>): Promise<StaffSection | null> {
  const week = (await readAnswer(store, { kind: 'week', period: { from: today, to: today, unit: 'day', label: 'today' } }, now)) as WeekData;
  const day = week.days.find((d) => d.date === today);
  const tasks: StaffTask[] = [];
  for (const i of day?.items ?? []) {
    // The crew's work, not the office's: bids, billing, insurance, payroll and paper to the architect stay with the owner.
    if (!SITE_TYPES.has(i.type)) continue;
    const key = `site:${i.id}`;
    const done = i.state === 'done' || ticks.has(key);
    tasks.push({
      key, title: i.title, detail: '', badge: null, lane: i.project ?? 'Office', meta: i.type === 'inspection' ? 'Inspection' : i.type === 'punch' ? 'Punch list' : 'Due today',
      tone: done ? 'done' : i.state === 'overdue' || i.state === 'failed' ? 'late' : 'now',
      action: i.state === 'done' ? null : { type: 'tick', label: ticks.has(key) ? 'Undo' : 'Done', key },
    });
  }
  for (const b of week.bands) {
    const key = `site:${b.id}`;
    const done = b.percent >= 100 || ticks.has(key);
    tasks.push({
      key, title: b.title, detail: '', badge: { value: `${Math.round(b.percent)}%`, label: 'done' }, lane: b.project, meta: b.to < today ? 'Was due earlier' : b.to === today ? 'Due today' : b.to <= at(today, 6) ? `Through ${dayName(b.to)}` : 'Under way',
      tone: done ? 'done' : b.to < today ? 'late' : 'now', action: b.percent >= 100 ? null : { type: 'tick', label: ticks.has(key) ? 'Undo' : 'Done for today', key },
    });
  }
  if (!tasks.length) return null;
  const lanes = [...new Set(tasks.map((t) => t.lane))];
  const crew = day?.crew ?? 0;
  return { kind: 'site', title: 'Today on site', lanes, tasks, summary: list([plural(lanes.length, 'job'), crew > 0 && `${crew} on site`]) };
}

// ---------------------------------------------------------------------------------------------------------------------
// The page.

const isOpen = (t: StaffTask) => t.tone !== 'done' && t.action !== null;

/**
 * The staff page of the business in `store`. The trade decides what leads (a truck leads with prep, a garage with its
 * bays); the records decide what is there at all.
 */
export async function readStaffBoard(store: Store, trade: TradeId, now: Date = new Date(), ticks: ReadonlySet<string> = new Set()): Promise<StaffBoard> {
  const today = ymd(now);
  const contractor = (await basisOf(store)) === 'billing';
  const food = trade === 'foodtruck' || trade === 'restaurant';
  const parts = contractor
    ? [await site(store, today, now, ticks)]
    : await Promise.all([bays(store, today), packing(store, today), food ? prep(store, today, ticks) : null, restock(store, trade, ticks)]);
  const sections = parts.filter((s): s is StaffSection => s !== null);
  const tasks = sections.flatMap((s) => s.tasks);
  return { trade, today, sections, open: tasks.filter(isOpen).length, total: tasks.length };
}

/** Writes a tap that changes a record. True when a row changed. */
export async function applyStaffRecord(store: Store, action: Extract<StaffAction, { type: 'record' }>): Promise<boolean> {
  const column = action.table === 'work_orders' ? 'status' : 'fulfillment';
  const changed = await store.query<{ id: string }>(`UPDATE ${action.table} SET ${column} = $3 WHERE organization_id = $1 AND id::text = $2 RETURNING id::text`, [store.tenantId, action.id, action.to]);
  return changed.length > 0;
}

// ---------------------------------------------------------------------------------------------------------------------
// The day's ticks: work with no record of its own, kept on this Mac per business and per day.

export const STAFF_TICKS_KEY = 'morf.staff-ticks.v1';
type Ticks = { readonly scope: string; readonly date: string; readonly keys: readonly string[] };

export function loadTicks(storage: Pick<Storage, 'getItem'> | null, scope: string, date: string): ReadonlySet<string> {
  try {
    const all = JSON.parse(storage?.getItem(STAFF_TICKS_KEY) ?? '[]') as unknown;
    if (!Array.isArray(all)) return new Set();
    const mine = (all as Partial<Ticks>[]).find((t) => t?.scope === scope && t.date === date);
    return new Set(Array.isArray(mine?.keys) ? mine.keys.filter((k): k is string => typeof k === 'string') : []);
  } catch { return new Set(); }
}

/** Ticks or unticks `key`, and drops every other day's ticks of this business. Returns the day's ticks after it. */
export function toggleTick(storage: Pick<Storage, 'getItem' | 'setItem'> | null, scope: string, date: string, key: string): ReadonlySet<string> {
  const next = new Set(loadTicks(storage, scope, date));
  if (!next.delete(key)) next.add(key);
  try {
    const all = JSON.parse(storage?.getItem(STAFF_TICKS_KEY) ?? '[]') as unknown;
    const others = Array.isArray(all) ? (all as Partial<Ticks>[]).filter((t) => t && typeof t.scope === 'string' && t.scope !== scope) : [];
    storage?.setItem(STAFF_TICKS_KEY, JSON.stringify([...others, { scope, date, keys: [...next] }]));
  } catch { /* no storage: the tick lasts while the page is open */ }
  return next;
}
