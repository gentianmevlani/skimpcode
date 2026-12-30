/**
 * The money beside the pay sheet, for the same pay period (owner-approved default, 2026-11-15): money in, money owed to
 * the business, the period's payroll cost, and what is left after payroll. Read only, and only real figures: Morf's
 * invoice ledger (invoices/model.ts) and the business's store (sales from Square, QuickBooks, Shopify, Stripe or a sheet
 * the owner brought in; a contractor's pay applications). Where a business has no records of a kind, it says "No data
 * yet" and never puts a number of its own in its place.
 *
 * The same definitions as the named metrics (business/metrics.ts) and Morf's answers (answers/data.ts): money in is
 * payments recorded against invoices in the period plus paid sales dated in it; owed is what issued invoices still have
 * owing, open sales up to today, and pay applications sent and not paid.
 */
import type { LocalStore } from '../../data/local-store';
import { balance, type Invoice } from '../../invoices/model';
import type { PayPeriod, PaySheet } from './pay-model';

type Store = Pick<LocalStore, 'query' | 'tenantId'>;

export interface MoneyPart {
  readonly label: string;
  readonly cents: number;
  readonly count: number;
}

export interface MoneyFigure {
  /** Cents, or null when there is no data to work it out from. */
  readonly cents: number | null;
  readonly parts: readonly MoneyPart[];
  /** A plain line under it: what it counts, or what is missing. */
  readonly note: string;
}

export interface MoneySummary {
  readonly period: PayPeriod;
  readonly moneyIn: MoneyFigure;
  readonly owed: MoneyFigure & { readonly overdue: { readonly count: number; readonly cents: number } };
  readonly payroll: MoneyFigure;
  readonly left: MoneyFigure;
}

export const NO_DATA = 'No data yet';

const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : 0);
const toCents = (dollars: unknown): number => Math.round(n(dollars) * 100);

interface StoreMoney {
  readonly sales: boolean;
  readonly billing: boolean;
  readonly paidSales: { readonly cents: number; readonly count: number };
  readonly openSales: { readonly cents: number; readonly count: number };
  readonly payApps: { readonly cents: number; readonly count: number };
}

const NONE = { cents: 0, count: 0 } as const;

/** The store's sales and pay applications for the period; nothing when it has none, or none can be read. */
export async function readStoreMoney(store: Store | null, period: PayPeriod, today: string): Promise<StoreMoney> {
  const empty: StoreMoney = { sales: false, billing: false, paidSales: NONE, openSales: NONE, payApps: NONE };
  if (!store) return empty;
  const t = store.tenantId;
  try {
    const [has] = await store.query<{ sales: boolean; billing: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM sales_orders WHERE organization_id = $1) AS sales, EXISTS (SELECT 1 FROM pay_applications WHERE organization_id = $1) AS billing`, [t]);
    const sales = has?.sales === true;
    const billing = has?.billing === true;
    const [paid, open, apps] = await Promise.all([
      sales
        ? store.query<{ total: number; count: number }>(
          `SELECT coalesce(sum(total_amount), 0)::float8 AS total, count(*)::int AS count FROM sales_orders
           WHERE organization_id = $1 AND status = 'paid' AND order_date BETWEEN $2::date AND $3::date`, [t, period.from, period.to])
        : Promise.resolve([]),
      sales
        ? store.query<{ total: number; count: number }>(
          `SELECT coalesce(sum(total_amount), 0)::float8 AS total, count(*)::int AS count FROM sales_orders
           WHERE organization_id = $1 AND status = 'open' AND order_date <= $2::date`, [t, today])
        : Promise.resolve([]),
      billing
        ? store.query<{ total: number; count: number }>(
          `SELECT coalesce(sum(amount_due), 0)::float8 AS total, count(*)::int AS count FROM pay_applications
           WHERE organization_id = $1 AND status IN ('submitted', 'approved')`, [t])
        : Promise.resolve([]),
    ]);
    const of = (r: readonly { total: number; count: number }[]) => (r[0] ? { cents: toCents(r[0].total), count: Math.round(n(r[0].count)) } : NONE);
    return { sales, billing, paidSales: of(paid), openSales: of(open), payApps: of(apps) };
  } catch {
    return empty;
  }
}

/** Adds up what the business has for this period. Nothing is made up: a figure with no records under it is null. */
export function moneySummary(input: {
  readonly period: PayPeriod;
  readonly today: string;
  readonly invoices: readonly Invoice[];
  readonly store: StoreMoney;
  readonly sheet: PaySheet | null;
}): MoneySummary {
  const { period, today, invoices, store, sheet } = input;
  const ledger = invoices.some((i) => i.status !== 'draft');
  const inPeriod = (day: string) => day >= period.from && day <= period.to;

  const payments = invoices.filter((i) => i.status !== 'draft').flatMap((i) => i.payments).filter((p) => inPeriod(p.date));
  const inParts: MoneyPart[] = [];
  if (ledger) inParts.push({ label: 'Paid invoices', cents: payments.reduce((s, p) => s + p.amount, 0), count: payments.length });
  if (store.sales) inParts.push({ label: 'Paid sales', cents: store.paidSales.cents, count: store.paidSales.count });
  const moneyIn: MoneyFigure = inParts.length
    ? { cents: inParts.reduce((s, p) => s + p.cents, 0), parts: inParts, note: `Payments and paid sales dated ${period.label}.` }
    : { cents: null, parts: [], note: 'No invoices or sales in your records yet.' };

  const open = invoices.filter((i) => balance(i) > 0);
  const late = open.filter((i) => i.due < today);
  const owedParts: MoneyPart[] = [];
  if (ledger) owedParts.push({ label: 'Open invoices', cents: open.reduce((s, i) => s + balance(i), 0), count: open.length });
  if (store.sales) owedParts.push({ label: 'Sales not paid yet', cents: store.openSales.cents, count: store.openSales.count });
  if (store.billing) owedParts.push({ label: 'Pay applications not paid', cents: store.payApps.cents, count: store.payApps.count });
  const owed = owedParts.length
    ? { cents: owedParts.reduce((s, p) => s + p.cents, 0), parts: owedParts, note: 'Owed to you as of today.', overdue: { count: late.length, cents: late.reduce((s, i) => s + balance(i), 0) } }
    : { cents: null, parts: [], note: 'No invoices, sales or pay applications in your records yet.', overdue: { count: 0, cents: 0 } };

  const listed = sheet?.rows.length ?? 0;
  const unknown = sheet ? sheet.rows.filter((r) => r.gross === null).length : 0;
  const payroll: MoneyFigure = sheet && listed > unknown
    ? { cents: sheet.total, parts: [], note: unknown ? `${unknown} ${unknown === 1 ? 'person has' : 'people have'} no rate yet and ${unknown === 1 ? 'isn’t' : 'aren’t'} counted.` : 'Gross pay on this sheet, before taxes and deductions.' }
    : { cents: null, parts: [], note: listed ? 'Add pay rates to work out payroll.' : 'Add people to the pay list to work out payroll.' };

  const left: MoneyFigure = moneyIn.cents !== null && payroll.cents !== null
    ? { cents: moneyIn.cents - payroll.cents, parts: [], note: 'Money in minus payroll, this period. Other costs aren’t taken out.' }
    : { cents: null, parts: [], note: moneyIn.cents === null ? 'Needs money in from your invoices or sales.' : 'Needs the payroll worked out.' };

  return { period, moneyIn, owed, payroll, left };
}
