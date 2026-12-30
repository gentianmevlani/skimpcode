/**
 * The numbers behind every answer, read from the business's own store with SQL. Nothing here is estimated or invented:
 * an answer shows what the records say, and an empty store gives an empty answer (the component says so in words).
 * Money is dollars; dates are YYYY-MM-DD civil dates; `today` is passed in, so tests pin the clock.
 */
import type { LocalStore } from '../data/local-store';
import { ymd } from './sample/plumbline';
import type { AnswerKind } from './kinds';
import { monthPeriod, periodBefore, plannedWeek, previousMonth, type Period } from './period';
import {
  appointments, basisOf, orders, salesIn, salesMonths, sellingPeriod, shopCustomers, shopFigures, stockOf, thisMonth as monthNow, topItems, workOrders,
  type AppointmentsData, type Basis, type OrdersData, type ShopCustomerFigures, type ShopFigures, type StockData, type TopItemsData, type WorkOrdersData,
} from './shop-data';
import type { EntityRef } from './understand';
import { DEFAULT_WORST_JOBS, type ReplayData, type ReplayRule } from '../replay/types';
import { customerPrices, itemCosts, itemPrices, type CustomerPricesData, type ItemCostsData, type ItemPricesData } from './price-memory';

export type { AppointmentsData, Basis, OrdersData, ShopFigures, StockData, TopItemsData, WorkOrdersData } from './shop-data';
export type { CustomerPricesData, ItemCostsData, ItemPricesData } from './price-memory';

type Store = Pick<LocalStore, 'query' | 'tenantId'>;

export interface AskPlan {
  readonly kind: AnswerKind;
  readonly period?: Period;
  readonly focus?: EntityRef;
  /** The question's own words, for the answers that find a thing in the records by name (price-memory.ts). */
  readonly words?: string;
  /** How many jobs a replay drops; the replay's default applies when absent. Kept for the drop-worst-jobs rule; `rule` wins. */
  readonly count?: number;
  /** The rule a replay reruns the year with; drop the worst jobs (`count`, else the default) when absent. */
  readonly rule?: ReplayRule;
}

// ---------------------------------------------------------------------------------------------------------------------
// Shapes.

export type ItemType = 'inspection' | 'bid' | 'rfi' | 'submittal' | 'punch' | 'start' | 'finish' | 'billing' | 'insurance' | 'payroll';
export type ItemState = 'done' | 'failed' | 'due' | 'overdue' | 'scheduled';

export interface WeekItem { readonly id: string; readonly date: string; readonly type: ItemType; readonly title: string; readonly project: string | null; readonly state: ItemState }
export interface WeekBand { readonly id: string; readonly title: string; readonly project: string; readonly from: string; readonly to: string; readonly percent: number }
export interface WeekDay { readonly date: string; readonly items: readonly WeekItem[]; readonly crew: number; readonly isToday: boolean; readonly isPast: boolean }
export interface WeekData { readonly kind: 'week'; readonly period: Period; readonly days: readonly WeekDay[]; readonly bands: readonly WeekBand[]; readonly total: number }

export interface MonthFigure { readonly month: string; readonly billed: number; readonly collected: number }
export interface SalesData {
  readonly kind: 'sales';
  /** `billing`: a contractor's pay applications. `sales`: a business that sells (`shop` holds what only it has). */
  readonly basis: Basis;
  readonly period: Period;
  readonly billed: number;
  readonly collected: number;
  readonly compare: { readonly label: string; readonly billed: number } | null;
  /** A month still being billed: its pay applications are drafts until they go out at month end. */
  readonly draft: { readonly label: string; readonly amount: number } | null;
  readonly months: readonly MonthFigure[];
  readonly backlog: number;
  readonly won: { readonly count: number; readonly value: number };
  readonly byProject: readonly { readonly name: string; readonly billed: number }[];
  readonly shop: ShopFigures | null;
}

export interface OwedItem { readonly id: string; readonly number: string; readonly project: string; readonly client: string; readonly amount: number; readonly age: number; readonly status: string }
export interface MoneyOwedData {
  readonly kind: 'money_owed';
  readonly total: number;
  readonly buckets: readonly { readonly label: string; readonly amount: number; readonly count: number }[];
  readonly items: readonly OwedItem[];
  readonly retainage: number;
  /** 'sales' = open sales of a business that sells; absent = unpaid pay applications (a contractor), which is also how cards kept before 2026-11-13 read. */
  readonly basis?: Basis;
}

export interface JobRow {
  readonly id: string; readonly name: string; readonly number: string; readonly client: string; readonly status: string;
  readonly percent: number; readonly contract: number; readonly billed: number;
  /** How much of the job's time has gone, or null when it has no start or no finish date to measure against. */
  readonly timePercent: number | null;
  /** Both optional in the contract: a job can be on the books before its dates are. */
  readonly start: string | null; readonly finish: string | null; readonly openRfis: number; readonly openPunch: number;
}
export interface JobDetail {
  readonly job: JobRow;
  readonly figures: { readonly contract: number; readonly changes: number; readonly revised: number; readonly budget: number; readonly committed: number; readonly cost: number; readonly margin: number; readonly collected: number; readonly retainage: number };
  readonly tasks: readonly { readonly name: string; readonly from: string; readonly to: string; readonly percent: number }[];
  readonly next: readonly WeekItem[];
}
export interface JobsData { readonly kind: 'jobs'; readonly jobs: readonly JobRow[]; readonly detail: JobDetail | null }

export interface CostLine { readonly code: string; readonly name: string; readonly budget: number; readonly committed: number; readonly actual: number }
export interface JobCost {
  readonly id: string; readonly name: string; readonly revised: number; readonly budget: number; readonly committed: number; readonly cost: number;
  readonly percent: number; readonly projectedCost: number; readonly lines: readonly CostLine[];
}
export interface JobCostsData { readonly kind: 'job_costs'; readonly jobs: readonly JobCost[] }

/** How far a cost code runs past its budget: the larger of what is spent and what is bought out. */
export const overrun = (l: CostLine): number => Math.max(0, Math.max(l.actual, l.committed) - l.budget);
/** An overrun worth saying: more than $2,500 and more than 2% of the line (the same rule "needs attention" uses). */
export const significantOverrun = (l: CostLine): boolean => overrun(l) > Math.max(2_500, l.budget * 0.02);

export interface BidRow { readonly id: string; readonly title: string; readonly client: string; readonly amount: number; readonly due: string; readonly status: string }
export interface BidsData {
  readonly kind: 'bids';
  /** The due dates that were asked for and read, or null for the usual pipeline. */
  readonly period: Period | null;
  readonly stages: readonly { readonly stage: 'drafting' | 'submitted' | 'won' | 'lost'; readonly count: number; readonly value: number }[];
  readonly winRate: number | null;
  readonly open: readonly BidRow[];
  readonly decided: readonly BidRow[];
}

export type Severity = 'critical' | 'serious' | 'warning';
export interface AttentionItem {
  readonly id: string; readonly severity: Severity; readonly type: string; readonly title: string; readonly detail: string; readonly project: string | null;
  /** The item as Morf says it in a sentence. */
  readonly say: string;
}
export interface AttentionData { readonly kind: 'attention'; readonly items: readonly AttentionItem[] }

export interface ChangeOrderRow { readonly id: string; readonly title: string; readonly reason: string; readonly project: string; readonly amount: number; readonly days: number; readonly status: string }
export interface ChangeOrdersData { readonly kind: 'change_orders'; readonly items: readonly ChangeOrderRow[] }

export interface CrewData {
  readonly kind: 'crew';
  /** The period that was asked for and read, or null for the usual recent weeks. */
  readonly period: Period | null;
  readonly days: readonly { readonly date: string; readonly total: number; readonly byProject: readonly { readonly project: string; readonly count: number }[] }[];
  readonly weeks: readonly { readonly end: string; readonly gross: number; readonly hours: number; readonly overtime: number; readonly people: number }[];
  readonly people: readonly { readonly name: string; readonly hours: number; readonly project: string }[];
}

export interface PaperworkData {
  readonly kind: 'paperwork';
  readonly rfis: readonly { readonly id: string; readonly subject: string; readonly project: string; readonly due: string; readonly status: string }[];
  readonly submittals: readonly { readonly id: string; readonly title: string; readonly spec: string; readonly project: string; readonly due: string; readonly status: string }[];
}

export interface SubRow { readonly id: string; readonly name: string; readonly trade: string; readonly expiry: string | null; readonly days: number | null; readonly amount: number; readonly projects: readonly string[] }
export interface SubsData { readonly kind: 'subs'; readonly subs: readonly SubRow[] }

/** On a selling business: `jobs` is orders, `active` orders in the last 30 days, `value` what they spent in a year. */
export interface ClientRow extends Partial<ShopCustomerFigures> { readonly id: string; readonly name: string; readonly contact: string; readonly phone: string; readonly email: string; readonly jobs: number; readonly active: number; readonly value: number; readonly owed: number }
export interface CustomersData {
  readonly kind: 'customers';
  readonly basis: Basis;
  readonly clients: readonly ClientRow[];
  /** On a selling business, everything sold over the same year (so a customer's share can be said). */
  readonly total: number;
}

export interface SafetyData { readonly kind: 'safety'; readonly incidents: readonly { readonly id: string; readonly title: string; readonly severity: string; readonly date: string; readonly project: string; readonly status: string; readonly description: string }[] }
export interface InspectionsData { readonly kind: 'inspections'; readonly items: readonly { readonly id: string; readonly type: string; readonly project: string; readonly date: string; readonly inspector: string; readonly status: string }[] }

export interface PulseData {
  readonly kind: 'pulse';
  /** `sales`: a business that sells; `billed` is then what it sold, `prevBilled` the same span before, `shop` the rest. */
  readonly basis: Basis;
  readonly period: Period;
  readonly billed: number;
  readonly prevBilled: number;
  readonly prevLabel: string;
  readonly owed: number;
  readonly owedLate: number;
  readonly pipeline: number;
  readonly backlog: number;
  readonly active: number;
  readonly behind: number;
  readonly months: readonly MonthFigure[];
  readonly attention: readonly AttentionItem[];
  readonly weekCount: number;
  readonly shop: ShopFigures | null;
}

export type AnswerData =
  | WeekData | SalesData | MoneyOwedData | JobsData | JobCostsData | BidsData | AttentionData | ChangeOrdersData | CrewData
  | PaperworkData | SubsData | CustomersData | SafetyData | InspectionsData | PulseData
  | TopItemsData | OrdersData | StockData | WorkOrdersData | AppointmentsData
  | CustomerPricesData | ItemPricesData | ItemCostsData | ReplayData;

export const LEGACY_FINANCIAL_NOTICE = 'These figures use legacy billing and sales status records. They exclude native invoice balances and recorded funds. Open Invoices or Money for those records.';
export function legacyFinancialNotice(data: AnswerData): string | null {
  return ['sales', 'money_owed', 'jobs', 'customers', 'pulse', 'attention', 'replay'].includes(data.kind)
    ? LEGACY_FINANCIAL_NOTICE : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Helpers.

const at = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const parse = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y!, m! - 1, d!); };
export const daysFrom = (from: string, to: string) => Math.round((parse(to).getTime() - parse(from).getTime()) / 86_400_000);
const n = (v: unknown): number => {
  if (v === null || v === undefined) return 0;
  const value = Number(v);
  // Above this magnitude binary64 cannot preserve every cent after legacy float8 queries.
  if (!Number.isFinite(value) || Math.abs(value) >= 2 ** 46) throw new Error('This legacy view cannot display the saved amount at cent precision. Original records are unchanged.');
  return value;
};

async function rows<T>(store: Store, sql: string, params: unknown[] = []): Promise<T[]> {
  return store.query<T>(sql, [store.tenantId, ...params]);
}

/** Restrict to one project, or to a client's projects, when the question named one. `$alias` is the projects table alias. */
function projectFilter(focus: EntityRef | undefined, alias: string, next: number): { sql: string; params: unknown[] } {
  if (focus?.type === 'project') return { sql: ` AND ${alias}.id = $${next}`, params: [focus.id] };
  if (focus?.type === 'client') return { sql: ` AND ${alias}.client_id = $${next}`, params: [focus.id] };
  return { sql: '', params: [] };
}

// ---------------------------------------------------------------------------------------------------------------------
// The business's names, for understanding questions.

export async function readEntities(store: Store): Promise<EntityRef[]> {
  const [projects, clients, subs] = await Promise.all([
    rows<{ id: string; name: string; job: string }>(store, `SELECT id::text, name, job_number AS job FROM projects WHERE organization_id = $1`),
    rows<{ id: string; name: string }>(store, `SELECT id::text, name FROM clients WHERE organization_id = $1`),
    rows<{ id: string; name: string }>(store, `SELECT id::text, company_name AS name FROM subcontractors WHERE organization_id = $1`),
  ]);
  const named = <T extends { name: unknown }>(r: T) => typeof r.name === 'string' && r.name.trim() !== '';
  return [
    ...projects.filter(named).map((p) => ({ type: 'project' as const, id: p.id, name: p.name, aliases: p.job ? [p.job] : [] })),
    ...clients.filter(named).map((c) => ({ type: 'client' as const, id: c.id, name: c.name })),
    ...subs.filter(named).map((s) => ({ type: 'sub' as const, id: s.id, name: s.name })),
  ];
}

// ---------------------------------------------------------------------------------------------------------------------
// Each answer.

async function week(store: Store, plan: AskPlan, today: string, now: Date): Promise<WeekData> {
  const period = plan.period ?? plannedWeek(now);
  const pf = projectFilter(plan.focus, 'p', 4);
  const range = [period.from, period.to, ...pf.params];
  const [inspections, bids, rfis, submittals, punch, tasks, crew, insurance] = await Promise.all([
    rows<{ id: string; date: string; title: string; project: string; status: string }>(store,
      `SELECT i.id::text, i.inspection_date::text AS date, i.type AS title, p.name AS project, i.status FROM inspections i JOIN projects p ON p.id = i.project_id
       WHERE i.organization_id = $1 AND i.inspection_date BETWEEN $2 AND $3${pf.sql} ORDER BY i.inspection_date, i.type`, range),
    plan.focus ? Promise.resolve([]) : rows<{ id: string; date: string; title: string; status: string }>(store,
      `SELECT id::text, due_date::text AS date, title, status FROM bids WHERE organization_id = $1 AND due_date BETWEEN $2 AND $3 AND status IN ('drafting','submitted') ORDER BY due_date`, [period.from, period.to]),
    rows<{ id: string; date: string; title: string; project: string; status: string }>(store,
      `SELECT r.id::text, r.due_date::text AS date, r.subject AS title, p.name AS project, r.status FROM rfis r JOIN projects p ON p.id = r.project_id
       WHERE r.organization_id = $1 AND r.due_date BETWEEN $2 AND $3 AND r.status = 'open'${pf.sql} ORDER BY r.due_date`, range),
    rows<{ id: string; date: string; title: string; project: string; status: string }>(store,
      `SELECT s.id::text, s.due_date::text AS date, s.title, p.name AS project, s.status FROM submittals s JOIN projects p ON p.id = s.project_id
       WHERE s.organization_id = $1 AND s.due_date BETWEEN $2 AND $3 AND s.status IN ('pending','submitted','revise')${pf.sql} ORDER BY s.due_date`, range),
    rows<{ date: string; project: string; open: number }>(store,
      `SELECT k.due_date::text AS date, p.name AS project, count(*)::int AS open FROM punch_items k JOIN projects p ON p.id = k.project_id
       WHERE k.organization_id = $1 AND k.due_date BETWEEN $2 AND $3 AND k.status = 'open'${pf.sql} GROUP BY 1, 2 ORDER BY 1`, range),
    rows<{ id: string; title: string; project: string; from: string; to: string; percent: number }>(store,
      `SELECT t.id::text, t.name AS title, p.name AS project, t.start_date::text AS from, t.finish_date::text AS to, coalesce(t.percent_complete, 0)::float8 AS percent
       FROM schedule_tasks t JOIN projects p ON p.id = t.project_id
       WHERE t.organization_id = $1 AND t.start_date <= $3 AND t.finish_date >= $2${pf.sql} ORDER BY t.start_date, t.name`, range),
    rows<{ date: string; crew: number }>(store,
      `SELECT d.log_date::text AS date, sum(d.crew_count)::int AS crew FROM daily_logs d JOIN projects p ON p.id = d.project_id
       WHERE d.organization_id = $1 AND d.log_date BETWEEN $2 AND $3${pf.sql} GROUP BY 1`, range),
    plan.focus ? Promise.resolve([]) : rows<{ id: string; date: string; title: string }>(store,
      `SELECT id::text, insurance_expiry_date::text AS date, company_name AS title FROM subcontractors WHERE organization_id = $1 AND insurance_expiry_date BETWEEN $2 AND $3`, [period.from, period.to]),
  ]);

  const stateOf = (date: string, done: boolean): ItemState => (done ? 'done' : date < today ? 'overdue' : 'due');
  const items: WeekItem[] = [
    ...inspections.map((i) => ({ id: `i-${i.id}`, date: i.date, type: 'inspection' as const, title: i.title, project: i.project, state: (i.status === 'passed' ? 'done' : i.status === 'failed' ? 'failed' : 'scheduled') as ItemState })),
    ...bids.map((b) => ({ id: `b-${b.id}`, date: b.date, type: 'bid' as const, title: `Bid due: ${b.title}`, project: null, state: b.status === 'submitted' ? 'done' as const : stateOf(b.date, false) })),
    ...rfis.map((r) => ({ id: `r-${r.id}`, date: r.date, type: 'rfi' as const, title: `RFI: ${r.title}`, project: r.project, state: stateOf(r.date, false) })),
    ...submittals.map((s) => ({ id: `s-${s.id}`, date: s.date, type: 'submittal' as const, title: s.status === 'revise' ? `Resubmit: ${s.title}` : `Submittal: ${s.title}`, project: s.project, state: s.status === 'submitted' ? 'done' as const : stateOf(s.date, false) })),
    ...punch.map((k) => ({ id: `k-${k.date}-${k.project}`, date: k.date, type: 'punch' as const, title: `${k.open} punch item${k.open === 1 ? '' : 's'} due`, project: k.project, state: stateOf(k.date, false) })),
    ...insurance.map((s) => ({ id: `n-${s.id}`, date: s.date, type: 'insurance' as const, title: `Insurance expires: ${s.title}`, project: null, state: stateOf(s.date, false) })),
    ...tasks.filter((t) => t.from >= period.from).map((t) => ({ id: `ts-${t.id}`, date: t.from, type: 'start' as const, title: `Starts: ${t.title}`, project: t.project, state: (t.from < today ? 'done' : 'scheduled') as ItemState })),
    ...tasks.filter((t) => t.to <= period.to && t.to >= period.from).map((t) => ({ id: `tf-${t.id}`, date: t.to, type: 'finish' as const, title: `Finish: ${t.title}`, project: t.project, state: (t.percent >= 100 ? 'done' : t.to < today ? 'overdue' : 'due') as ItemState })),
  ];
  const crewBy = new Map(crew.map((c) => [c.date, c.crew]));
  const span = daysFrom(period.from, period.to) + 1;
  // A week's grid already draws the work on site as bands: its days carry the dated things only (no starts, finishes or
  // routine punch items), most important first. A single day or a longer agenda keeps everything.
  const shown = period.unit === 'week' ? items.filter((it) => it.type !== 'start' && it.type !== 'finish' && it.type !== 'punch') : items;
  const order: ItemType[] = ['inspection', 'insurance', 'bid', 'rfi', 'submittal', 'billing', 'payroll', 'punch', 'start', 'finish'];
  shown.sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type));
  // Every day asked for: a longer agenda is drawn from the days that hold something, so a day left out here is a
  // deadline nobody sees.
  const days: WeekDay[] = Array.from({ length: span }, (_, i) => {
    const date = ymd(at(parse(period.from), i));
    return { date, items: shown.filter((it) => it.date === date), crew: crewBy.get(date) ?? 0, isToday: date === today, isPast: date < today };
  });
  const bands = tasks.map((t) => ({ id: t.id, title: t.title, project: t.project, from: t.from, to: t.to, percent: n(t.percent) }));
  return { kind: 'week', period, days, bands, total: shown.length };
}

async function monthsOf(store: Store, now: Date, focus?: EntityRef): Promise<MonthFigure[]> {
  const first = new Date(now.getFullYear(), now.getMonth() - 11, 1);
  const pf = projectFilter(focus, 'p', 3);
  const got = await rows<{ month: string; billed: number; collected: number }>(store,
    `SELECT to_char(date_trunc('month', a.period_end_date), 'YYYY-MM-01') AS month,
            coalesce(sum(a.work_completed_amount) FILTER (WHERE a.status <> 'draft'), 0)::float8 AS billed,
            coalesce(sum(a.amount_due) FILTER (WHERE a.status = 'paid'), 0)::float8 AS collected
     FROM pay_applications a JOIN projects p ON p.id = a.project_id
     WHERE a.organization_id = $1 AND a.period_end_date >= $2${pf.sql} GROUP BY 1 ORDER BY 1`, [ymd(first), ...pf.params]);
  const by = new Map(got.map((g) => [g.month, g]));
  return Array.from({ length: 12 }, (_, i) => {
    const d = new Date(first.getFullYear(), first.getMonth() + i, 1);
    const month = ymd(d);
    const g = by.get(month);
    return { month, billed: n(g?.billed), collected: n(g?.collected) };
  });
}

async function billedIn(store: Store, from: string, to: string, focus?: EntityRef): Promise<{ billed: number; collected: number; draft: number }> {
  const pf = projectFilter(focus, 'p', 4);
  const [r] = await rows<{ billed: number; collected: number; draft: number }>(store,
    `SELECT coalesce(sum(a.work_completed_amount) FILTER (WHERE a.status <> 'draft'), 0)::float8 AS billed,
            coalesce(sum(a.amount_due) FILTER (WHERE a.status = 'paid'), 0)::float8 AS collected,
            coalesce(sum(a.work_completed_amount) FILTER (WHERE a.status = 'draft'), 0)::float8 AS draft
     FROM pay_applications a JOIN projects p ON p.id = a.project_id
     WHERE a.organization_id = $1 AND a.period_end_date BETWEEN $2 AND $3${pf.sql}`, [from, to, ...pf.params]);
  return { billed: n(r?.billed), collected: n(r?.collected), draft: n(r?.draft) };
}

async function backlogOf(store: Store, focus?: EntityRef): Promise<number> {
  const pf = projectFilter(focus, 'p', 2);
  const [r] = await rows<{ backlog: number }>(store,
    `SELECT coalesce(sum(f.backlog), 0)::float8 / 100 AS backlog FROM view_project_figures($1, NULL) f JOIN projects p ON p.id = f.id
     WHERE p.status IN ('awarded','active','closeout')${pf.sql}`, pf.params);
  return n(r?.backlog);
}

/**
 * Billing runs by the month, so a day or a week is read as the month it falls in: "last week" on the 2nd is last month's
 * billing, not this month's. One that holds today is `thisMonth` itself (the very object, which callers test for).
 */
function monthHolding(p: Period, now: Date, thisMonth: Period): Period {
  const today = ymd(now);
  if (p.from <= today && today <= p.to) return thisMonth;
  const [year, month] = p.from.split('-').map(Number);
  return year === now.getFullYear() && month! - 1 === now.getMonth() ? thisMonth : monthPeriod(year!, month! - 1, now);
}

/** A selling business's sales: read for exactly the days asked (sales are daily), with no month asked this month so far. */
async function shopSales(store: Store, plan: AskPlan, today: string, now: Date): Promise<SalesData> {
  const period = sellingPeriod(plan.period ?? monthNow(now), today);
  const [figures, months] = await Promise.all([shopFigures(store, period, today, now), salesMonths(store, now)]);
  return {
    kind: 'sales', basis: 'sales', period, billed: figures.total, collected: figures.paid, compare: { label: figures.compare.label, billed: figures.compare.total },
    draft: null, months, backlog: 0, won: { count: 0, value: 0 }, byProject: [], shop: figures,
  };
}

async function sales(store: Store, plan: AskPlan, now: Date): Promise<SalesData> {
  if ((await basisOf(store)) === 'sales') return shopSales(store, plan, ymd(now), now);
  // Pay applications are monthly: a day or a week is read as its month, which the answer says. With no month asked for,
  // a month with nothing billed yet (its pay apps go out at month end) gives way to the last month that was billed.
  const asked = plan.period;
  const thisMonth = monthPeriod(now.getFullYear(), now.getMonth(), now);
  let period = !asked ? thisMonth : asked.unit === 'day' || asked.unit === 'week' ? monthHolding(asked, now, thisMonth) : asked;
  let draft: SalesData['draft'] = null;
  if (period === thisMonth) {
    const sofar = await billedIn(store, thisMonth.from, thisMonth.to, plan.focus);
    if (sofar.draft > 0) draft = { label: MONTH_NAMES[now.getMonth()]!, amount: sofar.draft };
    if (sofar.billed === 0 && sofar.draft > 0) period = previousMonth(thisMonth, now);
  }
  const prev = period.unit === 'month' ? previousMonth(period, now) : null;
  const pf = projectFilter(plan.focus, 'p', 4);
  // Bids won, for the same customer or job the rest of the answer is about (a bid names both).
  const wonFor = plan.focus?.type === 'client' ? { sql: ' AND client_id = $4', params: [plan.focus.id] }
    : plan.focus?.type === 'project' ? { sql: ' AND project_id = $4', params: [plan.focus.id] } : { sql: '', params: [] };
  const [current, before, months, backlog, won, byProject] = await Promise.all([
    billedIn(store, period.from, period.to, plan.focus),
    prev ? billedIn(store, prev.from, prev.to, plan.focus) : Promise.resolve(null),
    monthsOf(store, now, plan.focus),
    backlogOf(store, plan.focus),
    rows<{ count: number; value: number }>(store,
      `SELECT count(*)::int AS count, coalesce(sum(bid_amount), 0)::float8 AS value FROM bids WHERE organization_id = $1 AND status = 'won' AND due_date BETWEEN $2 AND $3${wonFor.sql}`,
      [`${now.getFullYear()}-01-01`, ymd(now), ...wonFor.params]),
    rows<{ name: string; billed: number }>(store,
      `SELECT p.name, sum(a.work_completed_amount)::float8 AS billed FROM pay_applications a JOIN projects p ON p.id = a.project_id
       WHERE a.organization_id = $1 AND a.period_end_date BETWEEN $2 AND $3 AND a.status <> 'draft'${pf.sql} GROUP BY p.name ORDER BY 2 DESC LIMIT 5`,
      [period.from, period.to, ...pf.params]),
  ]);
  return {
    kind: 'sales', basis: 'billing', period, billed: current.billed, collected: current.collected, draft, shop: null,
    compare: prev && before ? { label: prev.label, billed: before.billed } : null,
    months, backlog, won: { count: n(won[0]?.count), value: n(won[0]?.value) }, byProject: byProject.map((b) => ({ name: b.name, billed: n(b.billed) })),
  };
}

const BUCKETS = [['Current', 0, 30], ['31–60 days', 31, 60], ['61–90 days', 61, 90], ['Over 90', 91, 100_000]] as const;

const bucketsOf = (list: readonly OwedItem[]) => BUCKETS.map(([label, lo, hi]) => {
  const inside = list.filter((i) => i.age >= lo && i.age <= hi);
  return { label, amount: inside.reduce((s, i) => s + i.amount, 0), count: inside.length };
});

// An invoice typed with no job attached is still owed, so pay applications LEFT JOIN their job here (and in the proof);
// a job or customer focus still narrows through p.*, which is null for those rows.
async function billingOwed(store: Store, plan: AskPlan, today: string): Promise<MoneyOwedData> {
  const pf = projectFilter(plan.focus, 'p', 3);
  const [items, ret] = await Promise.all([
    rows<{ id: string; number: string; project: string; client: string; amount: number; age: number; status: string }>(store,
      `SELECT a.id::text, coalesce(a.application_number, '') AS number, coalesce(p.name, 'No job') AS project, coalesce(c.name, '') AS client, a.amount_due::float8 AS amount,
              ($2::date - a.period_end_date)::int AS age, a.status
       FROM pay_applications a LEFT JOIN projects p ON p.id = a.project_id LEFT JOIN clients c ON c.id = p.client_id
       WHERE a.organization_id = $1 AND a.status IN ('submitted','approved')${pf.sql} ORDER BY age DESC, amount DESC`, [today, ...pf.params]),
    rows<{ retainage: number }>(store,
      `SELECT coalesce(sum(a.retainage_amount), 0)::float8 AS retainage FROM pay_applications a JOIN projects p ON p.id = a.project_id
       WHERE a.organization_id = $1 AND a.status <> 'draft'${projectFilter(plan.focus, 'p', 2).sql}`, pf.params),
  ]);
  const list = items.map((i) => ({ ...i, amount: n(i.amount), age: Math.max(0, n(i.age)) }));
  return {
    kind: 'money_owed',
    total: list.reduce((s, i) => s + i.amount, 0),
    buckets: bucketsOf(list),
    items: list,
    retainage: n(ret[0]?.retainage),
  };
}

/**
 * What a shop is owed: an open sale is a wholesale invoice on terms or a tab, the same rule the shop overview uses for "owed"
 * (shopPulse -> salesIn(...).open over 1900-01-01..today), so the two cards agree. A sale dated after today is not owed yet,
 * and refunded or voided sales never count. A job focus is ignored (a shop has no jobs); a customer focus narrows it.
 */
async function salesOwed(store: Store, plan: AskPlan, today: string): Promise<MoneyOwedData> {
  const byClient = plan.focus?.type === 'client';
  const got = await rows<{ id: string; number: string; project: string; client: string; amount: number; age: number; status: string }>(store,
    `SELECT o.id::text AS id, coalesce(o.order_number, '') AS number, '' AS project, coalesce(c.name, nullif(initcap(o.channel), ''), 'Walk-in') AS client,
            o.total_amount::float8 AS amount, ($2::date - o.order_date)::int AS age, o.status
     FROM sales_orders o LEFT JOIN clients c ON c.id = o.client_id
     WHERE o.organization_id = $1 AND o.status = 'open' AND o.order_date <= $2::date${byClient ? ' AND o.client_id = $3' : ''}
     ORDER BY age DESC, amount DESC, number`, byClient ? [today, plan.focus!.id] : [today]);
  const items = got.map((i) => ({ ...i, amount: n(i.amount), age: Math.max(0, n(i.age)) }));
  return { kind: 'money_owed', basis: 'sales', total: items.reduce((s, i) => s + i.amount, 0), buckets: bucketsOf(items), items, retainage: 0 };
}

async function moneyOwed(store: Store, plan: AskPlan, today: string): Promise<MoneyOwedData> {
  return (await basisOf(store)) === 'sales' ? salesOwed(store, plan, today) : billingOwed(store, plan, today);
}

async function jobRows(store: Store, today: string, focus?: EntityRef): Promise<JobRow[]> {
  const pf = projectFilter(focus, 'p', 2);
  const got = await rows<JobRow & { billed_pct: number }>(store,
    `SELECT p.id::text, p.name, p.job_number AS number, coalesce(c.name, '') AS client, p.status,
            coalesce(f.percent_billed, 0)::float8 AS billed_pct, f.revised_contract::float8 / 100 AS contract, f.billed_to_date::float8 / 100 AS billed,
            p.start_date::text AS start, p.finish_date::text AS finish, f.open_rfis AS "openRfis", f.open_punch_items AS "openPunch"
     FROM projects p LEFT JOIN clients c ON c.id = p.client_id JOIN view_project_figures($1, NULL) f ON f.id = p.id
     WHERE p.organization_id = $1${focus?.type === 'project' ? '' : ` AND p.status IN ('awarded','active','closeout')`}${pf.sql}
     ORDER BY CASE p.status WHEN 'active' THEN 0 WHEN 'closeout' THEN 1 ELSE 2 END, f.revised_contract DESC`, pf.params);
  return got.map((j) => {
    // A job with no dates has no schedule to be ahead of or behind: its figures still stand.
    const elapsed = j.start && j.finish ? Math.min(1, Math.max(0, daysFrom(j.start, today) / Math.max(1, daysFrom(j.start, j.finish)))) : null;
    const pct = n(j.billed_pct);
    // percent_billed is the contract's own figure: billed to date over the revised contract, in percent.
    return { ...j, percent: Math.min(100, Math.max(0, pct)), timePercent: elapsed === null ? null : Math.round(elapsed * 100), contract: n(j.contract), billed: n(j.billed), openRfis: n(j.openRfis), openPunch: n(j.openPunch) };
  });
}

async function jobs(store: Store, plan: AskPlan, today: string, now: Date): Promise<JobsData> {
  const list = await jobRows(store, today, plan.focus?.type === 'client' ? plan.focus : undefined);
  if (plan.focus?.type !== 'project') return { kind: 'jobs', jobs: list, detail: null };
  // A job asked for by name is read whatever its status: a finished one is still that job, never everyone else's.
  const job = (await jobRows(store, today, plan.focus))[0] ?? null;
  if (!job) return { kind: 'jobs', jobs: [], detail: null };
  const [figures, tasks, next] = await Promise.all([
    rows<Record<string, number>>(store, `SELECT * FROM view_project_figures($1, $2)`, [plan.focus.id]),
    rows<{ name: string; from: string; to: string; percent: number }>(store,
      `SELECT name, start_date::text AS from, finish_date::text AS to, coalesce(percent_complete, 0)::float8 AS percent FROM schedule_tasks
       WHERE organization_id = $1 AND project_id = $2 ORDER BY start_date`, [plan.focus.id]),
    week(store, { kind: 'week', period: { from: today, to: ymd(at(parse(today), 13)), unit: 'span', label: 'the next two weeks' }, focus: plan.focus }, today, now),
  ]);
  const f = figures[0] ?? {};
  const d = (k: string) => n(f[k]) / 100;
  return {
    kind: 'jobs', jobs: list,
    detail: {
      job,
      figures: { contract: d('contract_value'), changes: d('approved_changes'), revised: d('revised_contract'), budget: d('budget'), committed: d('committed_cost'), cost: d('cost_to_date'), margin: d('margin_at_budget'), collected: d('collected'), retainage: d('retainage_held') },
      tasks: tasks.map((t) => ({ ...t, percent: n(t.percent) })),
      next: next.days.flatMap((day) => day.items).filter((i) => i.state !== 'done').slice(0, 6),
    },
  };
}

async function jobCosts(store: Store, plan: AskPlan, today: string): Promise<JobCostsData> {
  const list = (await jobRows(store, today, plan.focus)).filter((j) => j.status !== 'awarded');
  const lines = await rows<CostLine & { project: string }>(store,
    `SELECT project_id::text AS project, cost_code AS code, coalesce(description, '') AS name, coalesce(budget_amount, 0)::float8 AS budget,
            coalesce(committed_cost, 0)::float8 AS committed, coalesce(actual_cost, 0)::float8 AS actual
     FROM budget_lines WHERE organization_id = $1 ORDER BY cost_code`);
  return {
    kind: 'job_costs',
    jobs: list.map((j) => {
      const own = lines.filter((l) => l.project === j.id).map((l) => ({ code: l.code, name: l.name, budget: n(l.budget), committed: n(l.committed), actual: n(l.actual) }));
      const budget = own.reduce((s, l) => s + l.budget, 0);
      const committed = own.reduce((s, l) => s + l.committed, 0);
      const cost = own.reduce((s, l) => s + l.actual, 0);
      // Projected: what each line will cost if it lands at the larger of its budget, what is bought out, and what is spent.
      const projectedCost = own.reduce((s, l) => s + Math.max(l.budget, l.committed, l.actual), 0);
      return { id: j.id, name: j.name, revised: j.contract, budget, committed, cost, percent: j.percent, projectedCost, lines: own };
    }),
  };
}

async function bids(store: Store, plan: AskPlan, today: string): Promise<BidsData> {
  // "What bids are due tomorrow": a period asked for is the due dates read, for the list and the totals alike. With
  // none: every open bid, and the last twelve months of those decided.
  const asked = plan.period ?? null;
  const within = asked ? { sql: ' AND b.due_date BETWEEN $2 AND $3', params: [asked.from, asked.to] } : { sql: '', params: [] };
  const clientOnly = plan.focus?.type === 'client' ? { sql: ` AND b.client_id = $${2 + within.params.length}`, params: [plan.focus.id] } : { sql: '', params: [] };
  const all = await rows<BidRow>(store,
    `SELECT b.id::text, b.title, coalesce(c.name, '') AS client, coalesce(b.bid_amount, 0)::float8 AS amount, coalesce(b.due_date::text, '') AS due, b.status
     FROM bids b LEFT JOIN clients c ON c.id = b.client_id WHERE b.organization_id = $1${within.sql}${clientOnly.sql} ORDER BY b.due_date DESC`, [...within.params, ...clientOnly.params]);
  const yearAgo = asked ? '' : ymd(at(parse(today), -365));
  const stages = (['drafting', 'submitted', 'won', 'lost'] as const).map((stage) => {
    const inStage = all.filter((b) => b.status === stage && (stage === 'drafting' || stage === 'submitted' || b.due >= yearAgo));
    return { stage, count: inStage.length, value: inStage.reduce((s, b) => s + n(b.amount), 0) };
  });
  const won = stages[2]!.count;
  const lost = stages[3]!.count;
  return {
    kind: 'bids', period: asked, stages, winRate: won + lost ? won / (won + lost) : null,
    open: all.filter((b) => b.status === 'drafting' || b.status === 'submitted').sort((a, b) => a.due.localeCompare(b.due)).map((b) => ({ ...b, amount: n(b.amount) })),
    decided: all.filter((b) => (b.status === 'won' || b.status === 'lost') && b.due >= yearAgo).slice(0, 6).map((b) => ({ ...b, amount: n(b.amount) })),
  };
}

const money0 = (v: number) => `$${Math.round(v).toLocaleString('en-US')}`;
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

async function attention(store: Store, plan: AskPlan, today: string): Promise<AttentionData> {
  const soon = ymd(at(parse(today), 30));
  const pf = projectFilter(plan.focus, 'p', 3);
  const [failed, rfis, revise, insurance, owed, cos, safety, punch, overBudget, bidsDue] = await Promise.all([
    rows<{ id: string; title: string; project: string; date: string }>(store,
      `SELECT i.id::text, i.type AS title, p.name AS project, i.inspection_date::text AS date FROM inspections i JOIN projects p ON p.id = i.project_id
       WHERE i.organization_id = $1 AND i.status = 'failed' AND i.inspection_date >= ($2::date - 21)${pf.sql}`, [today, ...pf.params]),
    rows<{ id: string; title: string; project: string; late: number }>(store,
      `SELECT r.id::text, r.subject AS title, p.name AS project, ($2::date - r.due_date)::int AS late FROM rfis r JOIN projects p ON p.id = r.project_id
       WHERE r.organization_id = $1 AND r.status = 'open' AND r.due_date < $2${pf.sql} ORDER BY r.due_date`, [today, ...pf.params]),
    rows<{ id: string; title: string; project: string }>(store,
      `SELECT s.id::text, s.title, p.name AS project FROM submittals s JOIN projects p ON p.id = s.project_id WHERE s.organization_id = $1 AND s.status = 'revise'${projectFilter(plan.focus, 'p', 2).sql}`, pf.params),
    // Plumbline's rule: no certificate on file counts only for a sub under subcontract on a running job (null days).
    plan.focus ? Promise.resolve([]) : rows<{ id: string; name: string; days: number | null }>(store,
      `SELECT s.id::text, s.company_name AS name, (s.insurance_expiry_date - $2::date)::int AS days FROM subcontractors s
       WHERE s.organization_id = $1 AND (s.insurance_expiry_date <= $3 OR (s.insurance_expiry_date IS NULL AND EXISTS (
         SELECT 1 FROM subcontracts x JOIN projects p ON p.id = x.project_id
         WHERE x.subcontractor_id = s.id AND x.status <> 'draft' AND p.status IN ('active','closeout'))))
       ORDER BY s.insurance_expiry_date`, [today, soon]),
    rows<{ id: string; project: string; amount: number; age: number }>(store,
      `SELECT a.id::text, p.name AS project, a.amount_due::float8 AS amount, ($2::date - a.period_end_date)::int AS age FROM pay_applications a JOIN projects p ON p.id = a.project_id
       WHERE a.organization_id = $1 AND a.status IN ('submitted','approved') AND a.period_end_date < ($2::date - 60)${pf.sql} ORDER BY age DESC`, [today, ...pf.params]),
    rows<{ count: number; value: number }>(store,
      `SELECT count(*)::int AS count, coalesce(sum(c.amount), 0)::float8 AS value FROM change_orders c JOIN projects p ON p.id = c.project_id
       WHERE c.organization_id = $1 AND c.status = 'submitted'${projectFilter(plan.focus, 'p', 2).sql}`, pf.params),
    rows<{ id: string; title: string; project: string }>(store,
      `SELECT s.id::text, s.title, p.name AS project FROM safety_incidents s JOIN projects p ON p.id = s.project_id
       WHERE s.organization_id = $1 AND s.status IN ('reported','investigating')${projectFilter(plan.focus, 'p', 2).sql}`, pf.params),
    rows<{ project: string; count: number }>(store,
      `SELECT p.name AS project, count(*)::int AS count FROM punch_items k JOIN projects p ON p.id = k.project_id
       WHERE k.organization_id = $1 AND k.status = 'open' AND k.due_date < $2${pf.sql} GROUP BY p.name`, [today, ...pf.params]),
    rows<{ project: string; code: string; name: string; over: number; spent: boolean }>(store,
      `SELECT p.name AS project, b.cost_code AS code, coalesce(b.description, '') AS name,
              (greatest(coalesce(b.actual_cost, 0), coalesce(b.committed_cost, 0)) - b.budget_amount)::float8 AS over,
              coalesce(b.actual_cost, 0) > b.budget_amount AS spent
       FROM budget_lines b JOIN projects p ON p.id = b.project_id
       WHERE b.organization_id = $1 AND p.status IN ('active','closeout')
         AND greatest(coalesce(b.actual_cost, 0), coalesce(b.committed_cost, 0)) - b.budget_amount > greatest(2500, b.budget_amount * 0.02)${projectFilter(plan.focus, 'p', 2).sql}
       ORDER BY over DESC`, pf.params),
    plan.focus ? Promise.resolve([]) : rows<{ id: string; title: string; days: number }>(store,
      `SELECT id::text, title, (due_date - $2::date)::int AS days FROM bids WHERE organization_id = $1 AND status = 'drafting' AND due_date BETWEEN $2 AND ($2::date + 4)`, [today]),
  ]);
  const possessive = (name: string) => (name.endsWith('s') ? `${name}'` : `${name}'s`);
  const when = (days: number) => (days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`);
  const items: AttentionItem[] = [
    ...insurance.filter((s) => s.days === null).map((s) => ({ id: `ins-${s.id}`, severity: 'critical' as const, type: 'insurance', title: `${s.name}: no insurance certificate on file`, detail: 'Under subcontract on a running job. They should not be on site until a certificate is in.', project: null, say: `${s.name} has no insurance certificate on file` })),
    ...insurance.filter((s) => s.days !== null && n(s.days) < 0).map((s) => ({ id: `ins-${s.id}`, severity: 'critical' as const, type: 'insurance', title: `${s.name}: insurance expired`, detail: `Expired ${-n(s.days)} day${n(s.days) === -1 ? '' : 's'} ago. They should not be on site until a new certificate is in.`, project: null, say: `${possessive(s.name)} insurance has expired` })),
    ...failed.map((f) => ({ id: `fail-${f.id}`, severity: 'serious' as const, type: 'inspection', title: `Failed inspection: ${f.title}`, detail: 'Correct and book the re-inspection.', project: f.project, say: `${f.project} failed its ${f.title.toLowerCase()} inspection` })),
    ...safety.map((s) => ({ id: `saf-${s.id}`, severity: 'serious' as const, type: 'safety', title: s.title, detail: 'Safety incident still open.', project: s.project, say: `a safety incident is still open at ${s.project}` })),
    ...owed.map((o) => ({ id: `owe-${o.id}`, severity: 'serious' as const, type: 'invoice', title: `${money0(n(o.amount))} open in legacy billing for ${n(o.age)} days`, detail: 'Legacy pay application status past 60 days; review current balances in Invoices.', project: o.project, say: `${money0(n(o.amount))} is open in the legacy billing record for ${o.project}, dated ${n(o.age)} days ago` })),
    ...overBudget.slice(0, 3).map((b) => ({ id: `bud-${b.project}-${b.code}`, severity: 'serious' as const, type: 'budget', title: `${b.name} over budget by ${money0(n(b.over))}`, detail: `Cost code ${b.code}, ${b.spent ? 'spent' : 'bought out'} past budget.`, project: b.project, say: `${b.name.toLowerCase()} on ${b.project} is ${money0(n(b.over))} over budget` })),
    ...rfis.map((r) => ({ id: `rfi-${r.id}`, severity: (n(r.late) > 5 ? 'serious' : 'warning') as Severity, type: 'rfi', title: `RFI overdue: ${r.title}`, detail: `${n(r.late)} day${n(r.late) === 1 ? '' : 's'} past due.`, project: r.project, say: `an RFI on ${r.project} is ${n(r.late)} day${n(r.late) === 1 ? '' : 's'} overdue` })),
    ...revise.map((s) => ({ id: `sub-${s.id}`, severity: 'warning' as const, type: 'submittal', title: `Resubmit: ${s.title}`, detail: 'Returned for revision.', project: s.project, say: `the ${s.title.toLowerCase()} submittal needs resubmitting` })),
    ...bidsDue.map((b) => ({ id: `bid-${b.id}`, severity: 'warning' as const, type: 'bid', title: `Bid due ${when(n(b.days))}: ${b.title}`, detail: 'Still in draft.', project: null, say: `the ${b.title} bid is due ${when(n(b.days))}` })),
    ...(n(cos[0]?.count) ? [{ id: 'cos', severity: 'warning' as const, type: 'change_order', title: `${n(cos[0]?.count)} change orders waiting on approval`, detail: `${money0(n(cos[0]?.value))} not yet approved.`, project: null, say: `${n(cos[0]?.count)} change orders are waiting on approval` }] : []),
    ...insurance.filter((s) => s.days !== null && n(s.days) >= 0).map((s) => ({ id: `ins-${s.id}`, severity: 'warning' as const, type: 'insurance', title: `${s.name}: insurance expires in ${n(s.days)} days`, detail: 'Ask for a renewed certificate.', project: null, say: `${possessive(s.name)} insurance expires ${when(n(s.days))}` })),
    ...punch.map((k) => ({ id: `pun-${k.project}`, severity: 'warning' as const, type: 'punch', title: `${n(k.count)} punch item${n(k.count) === 1 ? '' : 's'} overdue`, detail: 'Past their due date.', project: k.project, say: `${n(k.count)} punch item${n(k.count) === 1 ? ' is' : 's are'} overdue on ${k.project}` })),
  ];
  return { kind: 'attention', items };
}

async function changeOrders(store: Store, plan: AskPlan): Promise<ChangeOrdersData> {
  const pf = projectFilter(plan.focus, 'p', 2);
  const items = await rows<ChangeOrderRow>(store,
    `SELECT c.id::text, c.title, coalesce(c.reason, '') AS reason, p.name AS project, coalesce(c.amount, 0)::float8 AS amount, coalesce(c.schedule_days, 0) AS days, c.status
     FROM change_orders c JOIN projects p ON p.id = c.project_id WHERE c.organization_id = $1${pf.sql}
     ORDER BY CASE c.status WHEN 'submitted' THEN 0 WHEN 'draft' THEN 1 WHEN 'approved' THEN 2 ELSE 3 END, c.amount DESC`, pf.params);
  return { kind: 'change_orders', items: items.map((i) => ({ ...i, amount: n(i.amount), days: n(i.days) })) };
}

async function crew(store: Store, plan: AskPlan, today: string): Promise<CrewData> {
  // A period asked for ("payroll last month") is the one read, for the logs, the payroll and the people alike. With
  // none: the last two weeks of logs, nine weeks of payroll, and the people of the last finished payroll week.
  const asked = plan.period ?? null;
  const pf = projectFilter(plan.focus, 'p', asked ? 4 : 3);
  // The last finished payroll week is looked up among the same job's or customer's entries the answer reads: the
  // newest week in the business may hold nothing for the job that was named.
  const latest = `SELECT max(e2.period_end_date) FROM payroll_entries e2 JOIN projects p2 ON p2.id = e2.project_id
                  WHERE e2.organization_id = $1 AND e2.period_end_date < $2${pf.sql.replace(/\bp\./g, 'p2.')}`;
  const logDates = asked ? 'd.log_date BETWEEN $2 AND $3' : 'd.log_date BETWEEN ($2::date - 13) AND $2';
  const payDates = asked ? 'e.period_end_date BETWEEN $2 AND $3' : 'e.period_end_date >= ($2::date - 63)';
  const params = asked ? [asked.from, asked.to, ...pf.params] : [today, ...pf.params];
  const [logs, weeks, people] = await Promise.all([
    rows<{ date: string; project: string; count: number }>(store,
      `SELECT d.log_date::text AS date, p.name AS project, sum(d.crew_count)::int AS count FROM daily_logs d JOIN projects p ON p.id = d.project_id
       WHERE d.organization_id = $1 AND ${logDates}${pf.sql} GROUP BY 1, 2 ORDER BY 1`, params),
    rows<{ end: string; gross: number; hours: number; overtime: number; people: number }>(store,
      // Overtime is a worker's week past 40 hours, whatever jobs the hours were on: each worker's entries for a week
      // are added up first, then the 40 comes off once.
      `SELECT w.period AS end, sum(w.gross)::float8 AS gross, sum(w.hours)::float8 AS hours,
              sum(greatest(w.hours - 40, 0))::float8 AS overtime, count(*)::int AS people
       FROM (SELECT e.period_end_date::text AS period, e.worker_name, sum(e.gross_pay) AS gross, sum(e.hours) AS hours
             FROM payroll_entries e JOIN projects p ON p.id = e.project_id WHERE e.organization_id = $1 AND ${payDates}${pf.sql}
             GROUP BY 1, 2) w
       GROUP BY 1 ORDER BY 1`, params),
    rows<{ name: string; hours: number; project: string }>(store,
      `SELECT e.worker_name AS name, sum(e.hours)::float8 AS hours, p.name AS project FROM payroll_entries e JOIN projects p ON p.id = e.project_id
       WHERE e.organization_id = $1 AND ${asked ? payDates : `e.period_end_date = (${latest})`}${pf.sql}
       GROUP BY e.worker_name, p.name ORDER BY 2 DESC`, params),
  ]);
  const dates = [...new Set(logs.map((l) => l.date))];
  return {
    kind: 'crew',
    period: asked,
    days: dates.map((date) => {
      const byProject = logs.filter((l) => l.date === date).map((l) => ({ project: l.project, count: n(l.count) }));
      return { date, total: byProject.reduce((s, b) => s + b.count, 0), byProject };
    }),
    weeks: weeks.map((w) => ({ end: w.end, gross: n(w.gross), hours: n(w.hours), overtime: n(w.overtime), people: n(w.people) })),
    people: people.map((p) => ({ ...p, hours: n(p.hours) })),
  };
}

async function paperwork(store: Store, plan: AskPlan): Promise<PaperworkData> {
  const pf = projectFilter(plan.focus, 'p', 2);
  const [rfis, submittals] = await Promise.all([
    rows<PaperworkData['rfis'][number]>(store,
      `SELECT r.id::text, r.subject, p.name AS project, coalesce(r.due_date::text, '') AS due, r.status FROM rfis r JOIN projects p ON p.id = r.project_id
       WHERE r.organization_id = $1 AND r.status = 'open'${pf.sql} ORDER BY r.due_date`, pf.params),
    rows<PaperworkData['submittals'][number]>(store,
      `SELECT s.id::text, s.title, coalesce(s.spec_section, '') AS spec, p.name AS project, coalesce(s.due_date::text, '') AS due, s.status FROM submittals s JOIN projects p ON p.id = s.project_id
       WHERE s.organization_id = $1 AND s.status IN ('pending','submitted','revise')${pf.sql} ORDER BY CASE s.status WHEN 'revise' THEN 0 ELSE 1 END, s.due_date`, pf.params),
  ]);
  return { kind: 'paperwork', rfis, submittals };
}

async function subs(store: Store, plan: AskPlan, today: string): Promise<SubsData> {
  const where = plan.focus?.type === 'sub' ? ' AND s.id = $3' : plan.focus?.type === 'project' ? ' AND EXISTS (SELECT 1 FROM subcontracts x WHERE x.subcontractor_id = s.id AND x.project_id = $3)' : '';
  const got = await rows<{ id: string; name: string; trade: string; expiry: string | null; days: number | null; amount: number; projects: string[] | null }>(store,
    `SELECT s.id::text, s.company_name AS name, coalesce(s.trade, '') AS trade, s.insurance_expiry_date::text AS expiry, (s.insurance_expiry_date - $2::date)::int AS days,
            coalesce((SELECT sum(x.amount) FROM subcontracts x WHERE x.subcontractor_id = s.id), 0)::float8 AS amount,
            (SELECT array_agg(DISTINCT p.name) FROM subcontracts x JOIN projects p ON p.id = x.project_id WHERE x.subcontractor_id = s.id AND p.status IN ('awarded','active','closeout')) AS projects
     FROM subcontractors s WHERE s.organization_id = $1${where} ORDER BY s.insurance_expiry_date NULLS LAST`, plan.focus && plan.focus.type !== 'client' ? [today, plan.focus.id] : [today]);
  return { kind: 'subs', subs: got.map((s) => ({ ...s, days: s.days === null ? null : n(s.days), amount: n(s.amount), projects: s.projects ?? [] })) };
}

async function customers(store: Store, plan: AskPlan, today: string): Promise<CustomersData> {
  if ((await basisOf(store)) === 'sales') {
    const { rows: list, total } = await shopCustomers(store, today, plan.focus?.type === 'client' ? plan.focus : undefined);
    return { kind: 'customers', basis: 'sales', clients: list, total };
  }
  const where = plan.focus?.type === 'client' ? ' AND c.id = $2' : '';
  const got = await rows<ClientRow>(store,
    `SELECT c.id::text, c.name, coalesce(c.contact_name, '') AS contact, coalesce(c.phone_number, '') AS phone, coalesce(c.email_address, '') AS email,
            (SELECT count(*) FROM projects p WHERE p.client_id = c.id)::int AS jobs,
            (SELECT count(*) FROM projects p WHERE p.client_id = c.id AND p.status IN ('awarded','active','closeout'))::int AS active,
            coalesce((SELECT sum(p.contract_value) FROM projects p WHERE p.client_id = c.id), 0)::float8 AS value,
            coalesce((SELECT sum(a.amount_due) FROM pay_applications a JOIN projects p ON p.id = a.project_id WHERE p.client_id = c.id AND a.status IN ('submitted','approved')), 0)::float8 AS owed
     FROM clients c WHERE c.organization_id = $1${where} ORDER BY value DESC, c.name`, plan.focus?.type === 'client' ? [plan.focus.id] : []);
  return { kind: 'customers', basis: 'billing', clients: got.map((c) => ({ ...c, jobs: n(c.jobs), active: n(c.active), value: n(c.value), owed: n(c.owed) })), total: 0 };
}

async function safety(store: Store, plan: AskPlan): Promise<SafetyData> {
  // A period asked for ("safety incidents this month") is the only one read: the card names that period, so an older
  // incident under it would be wrong. With none asked, every incident on file.
  const within = plan.period ? { sql: ' AND s.incident_date BETWEEN $2 AND $3', params: [plan.period.from, plan.period.to] } : { sql: '', params: [] };
  const pf = projectFilter(plan.focus, 'p', 2 + within.params.length);
  const incidents = await rows<SafetyData['incidents'][number]>(store,
    `SELECT s.id::text, s.title, coalesce(s.severity, '') AS severity, coalesce(s.incident_date::text, '') AS date, p.name AS project, s.status, coalesce(s.description, '') AS description
     FROM safety_incidents s JOIN projects p ON p.id = s.project_id WHERE s.organization_id = $1${within.sql}${pf.sql} ORDER BY s.incident_date DESC`, [...within.params, ...pf.params]);
  return { kind: 'safety', incidents };
}

async function inspections(store: Store, plan: AskPlan, today: string): Promise<InspectionsData> {
  const pf = projectFilter(plan.focus, 'p', 4);
  const from = plan.period?.from ?? ymd(at(parse(today), -21));
  const to = plan.period?.to ?? ymd(at(parse(today), 21));
  const items = await rows<InspectionsData['items'][number]>(store,
    `SELECT i.id::text, i.type, p.name AS project, i.inspection_date::text AS date, coalesce(i.inspector_name, '') AS inspector, i.status
     FROM inspections i JOIN projects p ON p.id = i.project_id WHERE i.organization_id = $1 AND i.inspection_date BETWEEN $2 AND $3${pf.sql}
     ORDER BY i.inspection_date`, [from, to, ...pf.params]);
  return { kind: 'inspections', items };
}

/** A selling business's overview: what sold against the same days before, the best sellers, and what needs doing. */
async function shopPulse(store: Store, plan: AskPlan, today: string, now: Date): Promise<PulseData> {
  const period = sellingPeriod(plan.period ?? monthNow(now), today);
  const [figures, months, owed] = await Promise.all([shopFigures(store, period, today, now), salesMonths(store, now), salesIn(store, '1900-01-01', today)]);
  return {
    kind: 'pulse', basis: 'sales', period, billed: figures.total, prevBilled: figures.compare.total, prevLabel: figures.compare.label,
    owed: owed.open, owedLate: 0, pipeline: 0, backlog: 0, active: 0, behind: 0,
    months: months.filter((m) => m.month <= period.to).slice(-6), attention: [], weekCount: 0, shop: figures,
  };
}

async function pulse(store: Store, plan: AskPlan, today: string, now: Date): Promise<PulseData> {
  if ((await basisOf(store)) === 'sales') return shopPulse(store, plan, today, now);
  // Like sales: with no month asked for, a month with nothing billed yet gives way to the last month that was billed.
  // A month, quarter, year or span that was asked for is the one read ("how did we do in Q3"), set against the stretch
  // before it. A day or a week is read as its month, as billing is monthly.
  const asked = plan.period;
  const thisMonth = monthPeriod(now.getFullYear(), now.getMonth(), now);
  let period = !asked ? thisMonth : asked.unit === 'day' || asked.unit === 'week' ? monthHolding(asked, now, thisMonth) : asked;
  if (period === thisMonth && (await billedIn(store, thisMonth.from, thisMonth.to)).billed === 0) period = previousMonth(thisMonth, now);
  const prev = periodBefore(period, now);
  const [current, before, owed, list, months, backlog, bidsData, need, thisWeek] = await Promise.all([
    billedIn(store, period.from, period.to),
    billedIn(store, prev.from, prev.to),
    billingOwed(store, { kind: 'money_owed' }, today),
    jobRows(store, today),
    monthsOf(store, now),
    backlogOf(store),
    bids(store, { kind: 'bids' }, today),
    attention(store, { kind: 'attention' }, today),
    week(store, { kind: 'week' }, today, now),
  ]);
  const active = list.filter((j) => j.status === 'active');
  return {
    kind: 'pulse', basis: 'billing', shop: null, period, billed: current.billed, prevBilled: before.billed, prevLabel: prev.label,
    owed: owed.total, owedLate: owed.items.filter((i) => i.age > 60).reduce((s, i) => s + i.amount, 0),
    pipeline: bidsData.stages.filter((s) => s.stage === 'drafting' || s.stage === 'submitted').reduce((s, b) => s + b.value, 0),
    backlog, active: active.length, behind: active.filter((j) => j.timePercent !== null && j.percent - j.timePercent < -5).length,
    months: months.filter((m) => m.month <= period.to).slice(-6), attention: need.items.slice(0, 4), weekCount: thisWeek.total,
  };
}

/** Read the answer a plan asks for. */
/**
 * The answers that are read for a period in the question. The others say how things stand now (who owes what, how the
 * jobs are doing): a period asked with one of those is not read, so the answer must not be shown under it (ask.ts).
 */
const READS_PERIOD: ReadonlySet<string> = new Set(['week', 'sales', 'bids', 'crew', 'safety', 'inspections', 'pulse', 'top_items', 'orders', 'appointments', 'customer_prices', 'item_prices']);
export const readsPeriod = (kind: AskPlan['kind']): boolean => READS_PERIOD.has(kind);

export async function readAnswer(store: Store, plan: AskPlan, now: Date = new Date()): Promise<AnswerData> {
  const today = ymd(now);
  switch (plan.kind) {
    case 'week': return week(store, plan, today, now);
    case 'sales': return sales(store, plan, now);
    case 'money_owed': return moneyOwed(store, plan, today);
    case 'jobs': return jobs(store, plan, today, now);
    case 'job_costs': return jobCosts(store, plan, today);
    case 'bids': return bids(store, plan, today);
    case 'attention': return attention(store, plan, today);
    case 'change_orders': return changeOrders(store, plan);
    case 'crew': return crew(store, plan, today);
    case 'paperwork': return paperwork(store, plan);
    case 'subs': return subs(store, plan, today);
    case 'customers': return customers(store, plan, today);
    case 'safety': return safety(store, plan);
    case 'inspections': return inspections(store, plan, today);
    case 'pulse': return pulse(store, plan, today, now);
    case 'top_items': return topItems(store, plan.period, today, now);
    case 'orders': return orders(store, plan.period, today);
    case 'stock': return stockOf(store);
    case 'work_orders': return workOrders(store, today, plan.focus);
    case 'appointments': return appointments(store, plan.period, today, plan.focus);
    case 'customer_prices': return customerPrices(store, plan);
    case 'item_prices': return itemPrices(store, plan);
    case 'item_costs': return itemCosts(store, plan);
    case 'replay': {
      // Lazy: the replay engine (a second in-memory store) is only loaded when someone asks for a replay.
      const { runReplay } = await import('../replay/engine');
      return runReplay(store, plan.rule ?? { id: 'drop_worst_jobs', count: plan.count ?? DEFAULT_WORST_JOBS }, now);
    }
  }
}

/** The records each answer is made from, and what to call them when there are none yet. */
export const SOURCES: Readonly<Record<AnswerKind, { readonly tables: readonly string[]; readonly name: string }>> = {
  pulse: { tables: ['projects', 'pay_applications', 'sales_orders'], name: 'sales, projects or invoices' },
  week: { tables: ['schedule_tasks', 'inspections', 'bids', 'rfis', 'submittals'], name: 'schedule, inspections or deadlines' },
  sales: { tables: ['pay_applications', 'sales_orders'], name: 'sales or invoices' },
  // A shop with sales and nothing open is "nobody owes you", not "not set yet", so sales count as records here too.
  money_owed: { tables: ['pay_applications', 'sales_orders'], name: 'invoices' },
  jobs: { tables: ['projects'], name: 'projects' },
  job_costs: { tables: ['budget_lines'], name: 'job budgets' },
  bids: { tables: ['bids'], name: 'bids' },
  attention: { tables: ['projects'], name: 'projects' },
  change_orders: { tables: ['change_orders'], name: 'change orders' },
  crew: { tables: ['daily_logs', 'payroll_entries'], name: 'daily logs or payroll' },
  paperwork: { tables: ['rfis', 'submittals'], name: 'RFIs or submittals' },
  subs: { tables: ['subcontractors'], name: 'subcontractors' },
  customers: { tables: ['clients'], name: 'clients' },
  safety: { tables: ['projects'], name: 'projects' },
  inspections: { tables: ['inspections'], name: 'inspections' },
  top_items: { tables: ['order_lines'], name: 'sales by item' },
  orders: { tables: ['sales_orders'], name: 'orders' },
  stock: { tables: ['materials'], name: 'inventory items' },
  work_orders: { tables: ['work_orders'], name: 'work orders' },
  appointments: { tables: ['appointments'], name: 'appointments' },
  customer_prices: { tables: ['sales_orders', 'work_orders'], name: 'sales to customers' },
  item_prices: { tables: ['order_lines'], name: 'past sales' },
  item_costs: { tables: ['materials', 'products'], name: 'costs of what you buy' },
  replay: { tables: ['pay_applications', 'budget_lines'], name: 'billed jobs with costs' },
};

/**
 * Whether the store has any records an answer is made from. None means "not set yet", which is not the same as zero:
 * a brand-new store has no pay applications, which says nothing about whether anyone owes the owner money.
 */
export async function hasRecords(store: Store, kind: AnswerKind): Promise<boolean> {
  for (const table of SOURCES[kind].tables) {
    const [row] = await store.query<{ any: boolean }>(`SELECT EXISTS (SELECT 1 FROM ${table} WHERE organization_id = $1) AS any`, [store.tenantId]);
    if (row?.any) return true;
  }
  return false;
}

/** True when an answer has nothing in it (kept for callers that only have the data). */
export function isEmptyAnswer(data: AnswerData): boolean {
  switch (data.kind) {
    case 'week': return data.total === 0 && data.bands.length === 0;
    case 'sales': return data.months.every((m) => m.billed === 0) && data.billed === 0;
    case 'money_owed': return data.items.length === 0;
    case 'jobs': return data.jobs.length === 0;
    case 'job_costs': return data.jobs.length === 0;
    case 'bids': return data.stages.every((s) => s.count === 0);
    case 'attention': return false;
    case 'change_orders': return data.items.length === 0;
    case 'crew': return data.days.length === 0 && data.weeks.length === 0;
    case 'paperwork': return data.rfis.length === 0 && data.submittals.length === 0;
    case 'subs': return data.subs.length === 0;
    case 'customers': return data.clients.length === 0;
    case 'safety': return false;
    case 'inspections': return data.items.length === 0;
    case 'pulse': return data.active === 0 && data.billed === 0 && data.owed === 0 && data.months.every((m) => m.billed === 0);
    case 'top_items': return data.items.length === 0;
    case 'orders': return data.due.length === 0 && data.late.length === 0 && data.shipped === 0 && data.next === null;
    case 'stock': return data.items.length === 0;
    case 'work_orders': return data.items.length === 0;
    case 'appointments': return data.items.length === 0 && data.next === null;
    case 'customer_prices': return data.customer ? data.times.length === 0 : data.choices.length === 0;
    case 'item_prices': return data.items.length === 0;
    case 'item_costs': return data.items.length === 0;
    case 'replay': return data.dropped.length === 0;
  }
}
