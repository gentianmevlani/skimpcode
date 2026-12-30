/** The business's front page: four figures, twelve months of money, what needs the owner, and what is coming. */
import { useEffect, useMemo, useState } from 'react';

import { findUnbilled } from './apps/desktop/src/billing/unbilled';
import { createNativeInvoiceRuntime } from './apps/desktop/src/data/native-invoice-runtime';
import type { WriteAuthorizer } from './apps/desktop/src/data/local-writer';
import { useLocalStore, useStoreRevision } from './apps/desktop/src/data/StoreProvider';
import { readPersistedFindings } from './apps/desktop/src/os/money-finder';
import { readDashboard, ymd, type Dashboard as Data, type Month } from './figures';
import type { SuiteItem } from './suite';

const whole = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const short = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 });
export const money = (cents: number): string => whole.format(cents / 100);
const at = (day: string) => new Date(`${day}T12:00:00`);
const dayWords = (day: string): string => at(day).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const monthWords = (month: string, long = false): string => at(`${month}-01`).toLocaleDateString('en-US', long ? { month: 'long', year: 'numeric' } : { month: 'short' });

interface Need { readonly key: string; readonly label: string; readonly note: string; readonly cents: number; readonly go: SuiteItem }

function MoneyChart({ months }: { months: readonly Month[] }) {
  const [on, setOn] = useState<number | null>(null);
  const top = Math.max(...months.flatMap((m) => [m.inCents, m.outCents]), 1);
  const shown = on === null ? null : months[on]!;
  return (
    <section className="biz-card biz-chart" aria-labelledby="biz-chart-title">
      <header>
        <h2 id="biz-chart-title">Twelve months</h2>
        <p className="biz-legend" aria-live="polite">
          {shown ? <b>{monthWords(shown.month, true)}</b> : null}
          <span><i data-way="in" />Money in{shown ? ` ${money(shown.inCents)}` : ''}</span>
          <span><i data-way="out" />Spent{shown ? ` ${money(shown.outCents)}` : ''}</span>
        </p>
      </header>
      <div className="biz-plot">
        <span className="biz-top" aria-hidden="true">{short.format(top / 100)}</span>
        <ol onPointerLeave={() => setOn(null)}>
          {months.map((m, i) => (
            <li key={m.month}>
              <button type="button" aria-label={`${monthWords(m.month, true)}: ${money(m.inCents)} in, ${money(m.outCents)} spent`} data-on={on === i ? '' : undefined} onPointerEnter={() => setOn(i)} onFocus={() => setOn(i)} onBlur={() => setOn(null)}>
                <span className="biz-bars"><i data-way="in" style={{ height: `${(Math.max(0, m.inCents) / top) * 100}%` }} /><i data-way="out" style={{ height: `${(Math.max(0, m.outCents) / top) * 100}%` }} /></span>
                <small>{monthWords(m.month)}</small>
              </button>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

/** What this month's figure says beside the same days of last month. */
function versus(now: number, before: number | null): string {
  if (!before) return 'This month so far';
  const change = Math.round(((now - before) / before) * 100);
  return change === 0 ? 'Level with this time last month' : `${Math.abs(change)}% ${change > 0 ? 'more' : 'less'} than this time last month`;
}

export function Dashboard({ go, authorizer }: { go(item: SuiteItem): void; authorizer: WriteAuthorizer }) {
  const store = useLocalStore();
  const revision = useStoreRevision();
  const [read, setRead] = useState<{ readonly data: Data; readonly needs: readonly Need[] } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const runtime = useMemo(() => (store ? createNativeInvoiceRuntime(store, authorizer) : null), [store, authorizer]);

  useEffect(() => {
    if (!store || !runtime) return undefined;
    let live = true;
    void (async () => {
      // The figures must be complete, so a ledger that cannot be read is said, never left out of a total.
      const data = await readDashboard(store, await runtime.settlements.read());
      const [unbilled, findings] = await Promise.all([findUnbilled(store, ymd(new Date())), readPersistedFindings(store)]);
      const late = ymd(new Date(Date.now() - 30 * 86_400_000));
      const needs: Need[] = [
        ...unbilled.map((u): Need => ({ key: `u:${u.project.id}:${u.kind}`, label: `Bill ${u.project.name}`, note: 'Finished and not billed', cents: u.dueCents ?? 0, go: 'bill' })),
        ...findings.filter((f) => f.verificationState === 'discovered' && f.category !== 'unbilled_completed_work').map((f): Need => ({ key: `f:${f.id}`, label: f.title, note: 'Found by Money leak', cents: f.amountCents, go: 'os' })),
        ...data.owed.filter((o) => o.date < late).map((o): Need => ({ key: `o:${o.id}`, label: o.label, note: `Unpaid since ${dayWords(o.date)}`, cents: o.cents, go: 'text' })),
      ];
      if (live) { setRead({ data, needs: needs.sort((a, b) => b.cents - a.cents).slice(0, 6) }); setFailed(null); }
    })().catch((e: unknown) => { if (live) setFailed(e instanceof Error ? e.message : 'Your records could not be read.'); });
    return () => { live = false; };
  }, [store, runtime, revision]);

  if (failed) return <p className="biz-quiet" role="alert">{failed}</p>;
  if (!read) return <p className="biz-quiet" role="status">Reading your records…</p>;
  const { data: d, needs } = read;
  if (d.empty) {
    return (
      <div className="biz-first">
        <h1>Bring in your books</h1>
        <p>Your sales, customers and expenses land in a database on this Mac. SkimpCode only reads from the apps you connect.</p>
        <div className="biz-first__ways">
          <button type="button" onClick={() => go('connect')}><strong>QuickBooks</strong><span>Sales, customers and expenses</span></button>
          <button type="button" onClick={() => go('connect')}><strong>Stripe, Square or Shopify</strong><span>Sales as they come in</span></button>
          <button type="button" onClick={() => go('import')}><strong>A spreadsheet</strong><span>Customers, items or sales, CSV or Excel</span></button>
          <button type="button" onClick={() => go('customers')}><strong>Start by hand</strong><span>Add your first customer</span></button>
        </div>
      </div>
    );
  }
  const figures: readonly (readonly [string, string | null, string, SuiteItem])[] = [
    ['Money in', d.inCents === null ? null : money(d.inCents), d.inCents === null ? 'No sales or payments yet' : versus(d.inCents, d.lastInCents), 'money'],
    ['Owed to you', d.owedCents === null ? null : money(d.owedCents), d.owedCents === null ? 'Nothing billed yet' : d.owedCount ? `${d.owedCount} unpaid` : 'All paid', 'invoices'],
    ['Spent', d.outCents === null ? null : money(d.outCents), d.outCents === null ? 'No expenses yet' : 'This month so far', 'money'],
    ['Open jobs', d.openJobs === null ? null : String(d.openJobs), d.openJobs === null ? 'No jobs yet' : d.openJobs === 1 ? 'One under way' : 'Awarded or under way', 'jobs'],
  ];
  return (
    <div className="biz-dash">
      <dl className="biz-figures">
        {figures.map(([label, value, note, to]) => (
          <button key={label} type="button" onClick={() => go(to)}><dt>{label}</dt><dd>{value ?? '–'}</dd><small>{note}</small></button>
        ))}
      </dl>
      <MoneyChart months={d.months} />
      <section className="biz-card" aria-labelledby="biz-needs">
        <header><h2 id="biz-needs">Needs you</h2></header>
        {needs.length ? <ul className="biz-rows">{needs.map((n) => (
          <li key={n.key}><button type="button" onClick={() => go(n.go)}><span><strong>{n.label}</strong><small>{n.note}</small></span>{n.cents ? <b>{money(n.cents)}</b> : null}</button></li>
        ))}</ul> : <p className="biz-quiet">Nothing is waiting on you.</p>}
      </section>
      <section className="biz-card" aria-labelledby="biz-next">
        <header><h2 id="biz-next">Coming up</h2></header>
        {d.coming.length ? <ul className="biz-rows">{d.coming.map((c) => (
          <li key={c.id}><span><strong>{c.label}</strong>{c.note ? <small>{c.note}</small> : null}</span><time dateTime={c.date}>{dayWords(c.date)}</time></li>
        ))}</ul> : <p className="biz-quiet">Nothing scheduled.</p>}
      </section>
      <section className="biz-card" aria-labelledby="biz-latest">
        <header><h2 id="biz-latest">Latest</h2></header>
        {d.latest.length ? <ul className="biz-rows">{d.latest.map((e) => (
          <li key={e.id}><span><strong>{e.label}</strong><small>{dayWords(e.date)}</small></span><b data-out={e.cents < 0 ? '' : undefined}>{e.cents > 0 ? '+' : ''}{money(e.cents)}</b></li>
        ))}</ul> : <p className="biz-quiet">No money recorded yet.</p>}
      </section>
      {d.otherCurrency ? <p className="biz-quiet biz-foot">{d.otherCurrency} {d.otherCurrency === 1 ? 'record is' : 'records are'} in another currency and not in these totals.</p> : null}
    </div>
  );
}
