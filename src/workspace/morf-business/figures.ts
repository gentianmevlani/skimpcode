/**
 * The business at a glance, read from the owner's own records. Money in is paid sales, paid invoices and money recorded
 * in Invoices; owed is what is still open on them, plus pay applications sent and not paid; spent is expenses. A figure
 * with no records under it is null, never zero. Dollars only: rows in another currency are counted and left out.
 */
import type { LocalStore } from './apps/desktop/src/data/store-plan';
import type { InvoiceSettlementState } from './apps/desktop/src/data/invoice-settlements';

type Store = Pick<LocalStore, 'query' | 'tenantId'>;
/** What the Invoices workspace holds: money recorded, and what issued invoices still have owing. */
export type Settled = Pick<InvoiceSettlementState, 'funds' | 'invoices'>;

export interface Month { readonly month: string; readonly inCents: number; readonly outCents: number }
export interface Entry { readonly id: string; readonly label: string; readonly date: string; readonly cents: number }
export interface Dashboard {
  /** No records of any kind yet. */
  readonly empty: boolean;
  readonly inCents: number | null;
  /** The same days of last month, to compare a month that is part way through. */
  readonly lastInCents: number | null;
  readonly owedCents: number | null;
  readonly owedCount: number;
  readonly outCents: number | null;
  readonly openJobs: number | null;
  /** The last 12 months, oldest first. */
  readonly months: readonly Month[];
  /** Open the longest first. */
  readonly owed: readonly Entry[];
  readonly coming: readonly { readonly id: string; readonly label: string; readonly date: string; readonly note: string }[];
  /** Newest first; money out is negative. */
  readonly latest: readonly Entry[];
  readonly otherCurrency: number;
}

const pad = (n: number) => String(n).padStart(2, '0');
export const ymd = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const cents = (v: unknown): number => Math.round(Number(v ?? 0) * 100) || 0;
const USD = `coalesce(currency, 'USD') = 'USD'`;

/** Every row that is money: what it is, when, and where it stands. */
const MONEY = `
  SELECT id::text AS id, 'in' AS way, status, order_date AS day, total_amount AS amount, currency, 'Sale ' || order_number AS label
    FROM sales_orders WHERE organization_id = $1 AND status IN ('open', 'paid') AND coalesce(fulfillment, '') <> 'cancelled'
  UNION ALL SELECT id::text, 'in', status, invoice_date, amount, currency, customer_name FROM invoices WHERE organization_id = $1
  UNION ALL SELECT id::text, 'out', 'paid', spent_date, amount, currency, vendor_name FROM expenses WHERE organization_id = $1`;

interface MoneyRow { id: string; day: string; cents: number; label: string }

/** Whether anything of the owner's is in the books yet: a customer added by hand counts as much as a synced sale. */
export async function hasRecords(store: Store): Promise<boolean> {
  const any = ['clients', 'products', 'sales_orders', 'invoices', 'expenses', 'projects', 'appointments'].map((table) => `EXISTS (SELECT 1 FROM ${table} WHERE organization_id = $1)`);
  return (await store.query<{ any: boolean }>(`SELECT ${any.join(' OR ')} AS any`, [store.tenantId]))[0]?.any === true;
}

export async function readDashboard(store: Store, settled: Settled | null, now = new Date()): Promise<Dashboard> {
  const t = store.tenantId;
  const today = ymd(now);
  const first = new Date(now.getFullYear(), now.getMonth() - 11, 1);
  const months = Array.from({ length: 12 }, (_, i) => ymd(new Date(first.getFullYear(), first.getMonth() + i, 1)).slice(0, 7));
  const lastMonth = months[10]!;
  // The 31st compared with a shorter month: its last day.
  const lastDay = `${lastMonth}-${pad(Math.min(now.getDate(), new Date(now.getFullYear(), now.getMonth(), 0).getDate()))}`;
  const [records, totals, byMonth, soFar, open, latest, apps, jobs, coming] = await Promise.all([
    hasRecords(store),
    store.query<{ sales: number; costs: number; other: number }>(`SELECT count(*) FILTER (WHERE way = 'in' AND ${USD})::int AS sales, count(*) FILTER (WHERE way = 'out' AND ${USD})::int AS costs, count(*) FILTER (WHERE NOT ${USD})::int AS other FROM (${MONEY}) m`, [t]),
    store.query<{ month: string; way: string; total: number }>(`SELECT to_char(day, 'YYYY-MM') AS month, way, sum(amount)::float8 AS total FROM (${MONEY}) m WHERE status = 'paid' AND ${USD} AND day BETWEEN $2::date AND $3::date GROUP BY 1, 2`, [t, `${months[0]}-01`, today]),
    store.query<{ total: number | null }>(`SELECT sum(amount)::float8 AS total FROM (${MONEY}) m WHERE way = 'in' AND status = 'paid' AND ${USD} AND day BETWEEN $2::date AND $3::date`, [t, `${lastMonth}-01`, lastDay]),
    store.query<{ id: string; day: string; amount: number; label: string }>(`SELECT id, day::text AS day, amount::float8 AS amount, label FROM (${MONEY}) m WHERE way = 'in' AND status = 'open' AND ${USD} AND day <= $2::date AND amount > 0 ORDER BY day`, [t, today]),
    store.query<{ id: string; day: string; amount: number; label: string; way: string }>(`SELECT id, day::text AS day, amount::float8 AS amount, label, way FROM (${MONEY}) m WHERE status = 'paid' AND ${USD} AND day <= $2::date AND amount IS NOT NULL ORDER BY day DESC, id LIMIT 6`, [t, today]),
    store.query<{ id: string; day: string; amount: number; label: string }>(`SELECT a.id::text AS id, a.period_end_date::text AS day, a.amount_due::float8 AS amount, coalesce(p.name, 'Pay application') AS label FROM pay_applications a LEFT JOIN projects p ON p.id = a.project_id AND p.organization_id = a.organization_id WHERE a.organization_id = $1 AND a.status IN ('submitted', 'approved') AND a.amount_due > 0 ORDER BY a.period_end_date`, [t]),
    store.query<{ all: number; open: number }>(`SELECT count(*)::int AS all, count(*) FILTER (WHERE status IN ('awarded', 'active', 'closeout'))::int AS open FROM projects WHERE organization_id = $1`, [t]),
    store.query<{ id: string; label: string; day: string; note: string }>(`SELECT * FROM (
        SELECT s.id::text AS id, s.name AS label, s.start_date::text AS day, coalesce(p.name, '') AS note FROM schedule_tasks s LEFT JOIN projects p ON p.id = s.project_id AND p.organization_id = s.organization_id
          WHERE s.organization_id = $1 AND s.start_date >= $2::date AND coalesce(s.percent_complete, 0) < 100
        UNION ALL SELECT id::text, service, appointment_date::text, coalesce(start_time, '') FROM appointments WHERE organization_id = $1 AND appointment_date >= $2::date AND status IN ('booked', 'confirmed')
      ) c ORDER BY day, note LIMIT 6`, [t, today]),
  ]);

  const kept = { sales: 0, costs: 0, other: 0, ...totals[0] };
  const funds = settled?.funds ?? [];
  const issued = settled?.invoices.filter((i) => i.outstandingCents > 0) ?? [];
  const add = (m: string, way: string) => cents(byMonth.find((r) => r.month === m && r.way === way)?.total) + (way === 'in' ? funds.filter((f) => f.fact.date.startsWith(m)).reduce((s, f) => s + f.netCents, 0) : 0);
  const line = months.map((month) => ({ month, inCents: add(month, 'in'), outCents: add(month, 'out') }));
  const sells = kept.sales > 0 || funds.length > 0;
  const waiting: MoneyRow[] = [...open, ...apps].map((r) => ({ id: r.id, day: r.day, cents: cents(r.amount), label: r.label }));
  const issuedCents = issued.reduce((s, i) => s + i.outstandingCents, 0);
  const owes = sells || apps.length > 0 || (settled?.invoices.length ?? 0) > 0;
  return {
    empty: !records && !funds.length && !settled?.invoices.length,
    inCents: sells ? line[11]!.inCents : null,
    lastInCents: sells ? cents(soFar[0]?.total) + funds.filter((f) => f.fact.date >= `${lastMonth}-01` && f.fact.date <= lastDay).reduce((s, f) => s + f.netCents, 0) : null,
    owedCents: owes ? waiting.reduce((s, r) => s + r.cents, 0) + issuedCents : null,
    owedCount: waiting.length + issued.length,
    outCents: kept.costs ? line[11]!.outCents : null,
    openJobs: jobs[0]?.all ? jobs[0].open : null,
    months: line,
    owed: waiting.sort((a, b) => a.day.localeCompare(b.day)).slice(0, 4).map((r) => ({ id: r.id, label: r.label, date: r.day, cents: r.cents })),
    coming: coming.map((c) => ({ id: c.id, label: c.label, date: c.day, note: c.note })),
    latest: [...latest.map((r) => ({ id: r.id, label: r.label, date: r.day, cents: cents(r.amount) * (r.way === 'out' ? -1 : 1) })),
      ...funds.map((f) => ({ id: f.ref.id, label: 'Payment received', date: f.fact.date, cents: f.netCents }))]
      .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 6),
    otherCurrency: kept.other,
  };
}
