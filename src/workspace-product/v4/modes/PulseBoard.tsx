/** Pulse on Home › Analytics: the apps that moved this week, every app's numbers, one app's details, and the latest sales and downloads. */
import { useEffect, useState } from 'react';
import { movers, type Change } from '../../../../shared/analytics-links';
import type { FeedData, FeedItem, PulseApp } from '../../../../shared/feeds/integration-feeds';
import { islxDesktop } from '../desktop';
import { formatValue, relTime } from '../home/service-widgets';

type Pulse = NonNullable<FeedData['pulse']>;
type Column = Exclude<keyof PulseApp, 'id' | 'name' | 'site'>;
const COLUMNS: readonly (readonly [Column, string])[] = [
  ['views', 'Views'], ['visitors', 'Visitors'], ['cli', 'CLI'], ['mcp', 'MCP'], ['desktop', 'Desktop'], ['subscriptions', 'Subscribers'], ['mrr', 'Monthly'], ['revenue', 'Revenue'],
];
const MONEY: readonly Column[] = ['mrr', 'revenue'];
const activity = (a: PulseApp) => a.revenue * 1000 + a.views + a.cli + a.mcp + a.desktop;

/** ▲ 18%, ▼ 6%, +3, New or Flat. `format` writes a count change in the figure's own unit. */
export function Delta({ change, format = (v) => formatValue(v, 'count') }: { readonly change: Change; readonly format?: (v: number) => string }) {
  const sign = change.kind === 'pct' ? change.pct : change.kind === 'count' ? change.diff : change.kind === 'new' ? 1 : 0;
  const text = change.kind === 'pct' ? `${sign > 0 ? '▲' : '▼'} ${Math.abs(Math.round(change.pct))}%`
    : change.kind === 'count' ? `${sign > 0 ? '+' : '−'}${format(Math.abs(change.diff))}` : change.kind === 'new' ? 'New' : 'Flat';
  return <span className="ck-delta" data-dir={sign > 0 ? 'up' : sign < 0 ? 'down' : 'flat'}>{text}</span>;
}

/** Each app this week against its usual week: a 7-day read beside the page's 30-day one. */
function WhatMoved({ month, one, tick }: { readonly month: readonly PulseApp[]; readonly one: string | null; readonly tick: number }) {
  const [week, setWeek] = useState<{ readonly apps?: readonly PulseApp[]; readonly failed?: string }>({});
  useEffect(() => {
    let live = true;
    setWeek({});
    void islxDesktop()?.feedsRead?.('pulse', { range: '7d', view: one ?? '' }, tick > 0).then(
      (r) => { if (live) setWeek(r.ok ? { apps: r.pulse?.apps ?? [] } : { failed: r.message }); },
      () => { if (live) setWeek({ failed: 'Could not read this week. Try again.' }); },
    );
    return () => { live = false; };
  }, [one, tick]);
  const moved = week.apps ? movers(week.apps.filter((a) => !one || a.id === one), month) : null;
  return (
    <section className="hp-card pu-moved" aria-label="What moved">
      <header><h2>What moved</h2><p>This week vs usual week</p></header>
      {!moved ? <p className="hp-none" role="status">{week.failed ?? 'Reading…'}</p>
        : !moved.up.length && !moved.down.length ? <p className="hp-none">Nothing moved much this week.</p>
        : (
          <div className="pu-moved-cols">
            {([['Up', moved.up], ['Down', moved.down]] as const).map(([title, list]) => (
              <section key={title} aria-label={title}>
                <h3>{title}</h3>
                {list.length ? <ul>{list.map((m) => (
                  <li key={`${m.id}:${m.metric}`}><span><strong>{m.name}</strong><small>{m.metric}</small></span><b>{formatValue(m.now, 'count')}</b><Delta change={m.change} /></li>
                ))}</ul> : <p className="hp-none">Nothing</p>}
              </section>
            ))}
          </div>
        )}
    </section>
  );
}

function Detail({ sections }: { readonly sections: Pulse['detail'] }) {
  if (!sections.length) return <p className="hp-none">Nothing recorded for this app in this period.</p>;
  return (
    <div className="pu-detail">
      {sections.map((s) => <section key={s.title}><h3>{s.title}</h3><ul>{s.items.map((i) => <li key={i.id}><span title={i.title}>{i.title}</span><b>{i.value}</b></li>)}</ul></section>)}
    </div>
  );
}

/** Reads one app when its row is opened. */
function AppDetail({ app }: { readonly app: string }) {
  const [read, setRead] = useState<{ readonly sections?: Pulse['detail']; readonly failed?: string }>({});
  useEffect(() => {
    let live = true;
    void islxDesktop()?.feedsRead?.('pulse', { range: '30d', view: app }).then(
      (r) => { if (live) setRead(r.ok ? { sections: r.pulse?.detail ?? [] } : { failed: r.message }); },
      () => { if (live) setRead({ failed: 'Could not read this app. Try again.' }); },
    );
    return () => { live = false; };
  }, [app]);
  return read.sections ? <Detail sections={read.sections} /> : <p className="hp-none" role="status">{read.failed ?? 'Reading…'}</p>;
}

const Latest = ({ title, items, none }: { readonly title: string; readonly items: readonly FeedItem[]; readonly none: string }) => (
  <section className="hp-card pu-latest" aria-label={title}>
    <header><h2>{title}</h2></header>
    {items.length ? <ul>{items.map((i) => (
      <li key={i.id}><span><strong title={i.title}>{i.title}</strong><small>{i.subtitle}</small></span>{i.value ? <b>{i.value}</b> : null}{i.at ? <time dateTime={i.at}>{relTime(i.at)}</time> : null}</li>
    ))}</ul> : <p className="hp-none">{none}</p>}
  </section>
);

export function PulseBoard({ pulse, one, tick }: { readonly pulse: Pulse; /** The app the page is narrowed to. */ readonly one: string | null; /** Bumped by Refresh. */ readonly tick: number }) {
  const [sort, setSort] = useState<Column | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const apps = [...pulse.apps].filter((a) => !one || a.id === one).sort((a, b) => (sort ? b[sort] - a[sort] : 0) || activity(b) - activity(a));
  // A figure no app has is not shown: Pulse on the account measures visits only.
  const columns = COLUMNS.filter(([key]) => key === 'views' || key === 'visitors' || pulse.apps.some((app) => app[key]));
  return (
    <>
      <WhatMoved month={apps} one={one} tick={tick} />
      {/* Narrowed to one app, its pages, referrers and installers stay in sight; only the full table folds away. */}
      {one ? <section className="hp-card pu-apps" aria-label="Details"><Detail sections={pulse.detail} /></section> : null}
      <details className="hp-card pu-apps" aria-label="All numbers">
        <summary><h2>All numbers</h2><span>{one ? apps[0]?.name ?? 'App' : `${apps.length} ${apps.length === 1 ? 'app' : 'apps'}, last 30 days`}</span></summary>
        <div className="pu-scroll">
          <table>
            <thead><tr>
              <th scope="col">App</th>
              {columns.map(([key, label]) => <th key={key} scope="col" aria-sort={sort === key ? 'descending' : undefined}><button type="button" onClick={() => setSort(sort === key ? null : key)}>{label}</button></th>)}
            </tr></thead>
            {apps.map((a) => (
              <tbody key={a.id}>
                <tr data-open={open === a.id || undefined}>
                  <th scope="row">{one || a.id.startsWith('__') ? <span>{a.name}<small>{a.site}</small></span>
                    : <button type="button" aria-expanded={open === a.id} onClick={() => setOpen(open === a.id ? null : a.id)}>{a.name}<small>{a.site}</small></button>}</th>
                  {columns.map(([key]) => <td key={key} data-none={!a[key] || undefined}>{a[key] ? formatValue(a[key], MONEY.includes(key) ? 'money' : 'count', 'usd') : '–'}</td>)}
                </tr>
                {open === a.id ? <tr><td colSpan={columns.length + 1}><AppDetail app={a.id} /></td></tr> : null}
              </tbody>
            ))}
          </table>
        </div>
      </details>
      {pulse.sales.length || pulse.downloads.length || columns.length > 2 ? (
      <div className="pu-pair">
        <Latest title="Latest sales" items={pulse.sales} none="No sales yet." />
        <Latest title="Latest downloads" items={pulse.downloads} none="No downloads yet." />
      </div>
      ) : null}
    </>
  );
}
