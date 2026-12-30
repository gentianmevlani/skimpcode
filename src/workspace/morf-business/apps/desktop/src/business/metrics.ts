/**
 * Named business metrics (owner, 2026-11-11: "Use named metric definitions backed by available data. Keep these concepts
 * distinct: invoiced amount, collected cash, outstanding balance, booked work, order value, revenue under an explicitly
 * chosen definition. Show the relevant period, scope, and source."). Each metric says in one line what it counts, which
 * capabilities it needs, and computes from the business's records and its invoice ledger only. When it can't be worked
 * out it says what is missing and what would fix it, and never substitutes another figure.
 */
import { balance, totals, type Invoice } from '../invoices/model';
import { behind } from './projects';
import { lowStock, orderValue } from './orders';
import type { BusinessRecords } from './records';
import type { BusinessDefinition, CapabilityId } from './schema';
import { localOf } from './scheduling';

export interface Period { readonly from: string; readonly to: string; readonly label: string }

export interface MetricInput {
  readonly def: BusinessDefinition;
  readonly records: BusinessRecords;
  readonly invoices: readonly Invoice[];
  readonly period: Period;
  /** The civil day it is now, in the business's time zone. */
  readonly today: string;
  /**
   * Money owed that lives outside Morf's ledger (a field-service business's pay applications in its store), already read
   * by its adapter. Cents.
   */
  readonly externalOwed?: { readonly cents: number; readonly source: string } | null;
}

export type MetricValue =
  | { readonly ok: true; readonly id: string; readonly label: string; readonly means: string; readonly value: number; readonly unit: 'money' | 'count'; readonly period: string; readonly scope: string; readonly source: string; readonly detail?: string }
  | { readonly ok: false; readonly id: string; readonly label: string; readonly means: string; readonly missing: string; readonly next: string };

interface MetricDef {
  readonly id: string;
  readonly label: string;
  readonly means: string;
  readonly needs: readonly CapabilityId[];
  compute(input: MetricInput): Omit<Extract<MetricValue, { ok: true }>, 'ok' | 'id' | 'label' | 'means'> | { missing: string; next: string };
}

const inPeriod = (day: string, p: Period) => day >= p.from && day <= p.to;
const LEDGER = 'Invoices in SkimpCode';
const RECORDS = 'Records kept in SkimpCode';
const sourceOf = (input: MetricInput, base: string) => (input.records.demo ? `${base} · ${input.records.demo}` : base);

const DEFS: readonly MetricDef[] = [
  {
    id: 'invoiced', label: 'Invoiced', means: 'The total of invoices issued in the period (drafts and void invoices are not counted).', needs: ['invoicing'],
    compute: (i) => ({ value: i.invoices.filter((v) => v.status === 'issued' && inPeriod(v.issued, i.period)).reduce((s, v) => s + totals(v).total, 0), unit: 'money', period: i.period.label, scope: 'Issued invoices', source: LEDGER }),
  },
  {
    id: 'collected', label: 'Collected', means: 'Payments recorded against invoices with a payment date in the period.', needs: ['invoicing'],
    compute: (i) => ({ value: i.invoices.flatMap((v) => v.payments).filter((p) => inPeriod(p.date, i.period)).reduce((s, p) => s + p.amount, 0), unit: 'money', period: i.period.label, scope: 'Recorded payments', source: LEDGER }),
  },
  {
    id: 'outstanding', label: 'Outstanding', means: 'What issued invoices still have owing today, plus money owed that the business store records.', needs: ['receivables'],
    compute: (i) => {
      const own = i.invoices.reduce((s, v) => s + balance(v), 0);
      const ext = i.externalOwed?.cents ?? 0;
      return { value: own + ext, unit: 'money', period: `As of ${i.today}`, scope: 'Issued invoices with a balance', source: i.externalOwed ? `${LEDGER} + ${i.externalOwed.source}` : LEDGER };
    },
  },
  {
    id: 'booked-work', label: 'Booked work', means: 'The price of services booked in the period that were not cancelled or missed.', needs: ['scheduling'],
    compute: (i) => {
      const tz = i.def.policies.timeZone;
      const list = i.records.bookings.filter((b) => (b.status === 'booked' || b.status === 'completed') && inPeriod(localOf(Date.parse(b.start), tz).day, i.period));
      const unpriced = list.filter((b) => i.records.services.find((s) => s.id === b.serviceId)?.price == null).length;
      const value = list.reduce((s, b) => s + (i.records.services.find((x) => x.id === b.serviceId)?.price ?? 0), 0);
      return { value, unit: 'money', period: i.period.label, scope: `${list.length} bookings`, source: sourceOf(i, RECORDS), detail: unpriced ? `${unpriced} of them are for services with no price set, counted as nothing.` : undefined };
    },
  },
  {
    id: 'bookings-today', label: 'Bookings today', means: 'Live bookings that start today in the business\'s time zone.', needs: ['scheduling'],
    compute: (i) => {
      const tz = i.def.policies.timeZone;
      const n = i.records.bookings.filter((b) => b.status === 'booked' && localOf(Date.parse(b.start), tz).day === i.today).length;
      return { value: n, unit: 'count', period: i.today, scope: 'Live bookings', source: sourceOf(i, RECORDS) };
    },
  },
  {
    id: 'order-value', label: 'Order value', means: 'The value of orders placed in the period, at the prices they were ordered at, cancelled orders left out.', needs: ['orders'],
    compute: (i) => {
      const list = i.records.orders.filter((o) => o.fulfillment !== 'cancelled' && inPeriod(o.placedAt.slice(0, 10), i.period));
      return { value: list.reduce((s, o) => s + orderValue(o), 0), unit: 'money', period: i.period.label, scope: `${list.length} orders`, source: sourceOf(i, RECORDS) };
    },
  },
  {
    id: 'open-orders', label: 'Orders to fulfill', means: 'Orders not yet shipped and not cancelled.', needs: ['orders'],
    compute: (i) => ({ value: i.records.orders.filter((o) => o.fulfillment === 'unfulfilled' || o.fulfillment === 'packed').length, unit: 'count', period: `As of ${i.today}`, scope: 'Open orders', source: sourceOf(i, RECORDS) }),
  },
  {
    id: 'low-stock', label: 'Low stock', means: 'Product variants with three or fewer available after open orders.', needs: ['catalog'],
    compute: (i) => ({ value: lowStock(i.records).length, unit: 'count', period: `As of ${i.today}`, scope: 'Product variants', source: sourceOf(i, RECORDS) }),
  },
  {
    id: 'behind', label: 'Behind', means: 'Milestones of active projects past their due date and not done.', needs: ['projects'],
    compute: (i) => ({ value: behind(i.records, i.today).length, unit: 'count', period: `As of ${i.today}`, scope: 'Milestones', source: sourceOf(i, RECORDS) }),
  },
  {
    id: 'revenue', label: 'Revenue', means: 'Whichever of invoiced or collected the owner chose to call revenue.', needs: ['invoicing'],
    compute: (i) => {
      const means = i.def.policies.revenueMeans;
      if (!means) return { missing: 'This business hasn\'t said what "revenue" means: money invoiced, or money collected.', next: 'Say "revenue means collected" (or "invoiced"), or ask for either by name.' };
      const inner = DEFS.find((d) => d.id === means)!.compute(i);
      return 'missing' in inner ? inner : { ...inner, scope: `${inner.scope} (revenue means ${means})` };
    },
  },
];

export const METRIC_IDS: readonly string[] = DEFS.map((d) => d.id);
export const metricDef = (id: string): MetricDef | undefined => DEFS.find((d) => d.id === id);

export function compute(id: string, input: MetricInput): MetricValue {
  const d = metricDef(id);
  if (!d) return { ok: false, id, label: id, means: '', missing: `There is no metric called ${id}.`, next: '' };
  const off = d.needs.filter((c) => !input.def.capabilities.includes(c));
  if (off.length) return { ok: false, id, label: d.label, means: d.means, missing: `${d.label} needs ${off.join(', ')}, which this business doesn't use.`, next: 'Turn it on in the business settings if the business does that.' };
  const out = d.compute(input);
  return 'missing' in out ? { ok: false, id, label: d.label, means: d.means, ...out } : { ok: true, id, label: d.label, means: d.means, ...out };
}

/** This calendar month so far, in the business's time zone. */
export function thisMonth(now: Date, timeZone: string): Period {
  const today = localOf(now.getTime(), timeZone).day;
  const from = `${today.slice(0, 7)}-01`;
  const label = new Date(`${from}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return { from, to: today, label: `${label} to date` };
}


