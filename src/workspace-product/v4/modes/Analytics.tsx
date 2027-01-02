/** Home › Analytics: whether things are up or down this week, from every service that measures your projects, for all of them or for one. */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ANALYTICS_IDS, changeOf, headlines, matchView, weekly, type AnalyticsId, type Headline, type View } from '../../../../shared/analytics-links';
import type { FeedData, FeedRange, FeedResult } from '../../../../shared/feeds/integration-feeds';
import { cloudAccount, islxDesktop, useCloudAccount } from '../desktop';
import { Bars, Spark } from '../home/charts';
import { BrandTile, formatValue, KeyForm, relTime, useFeedCatalog } from '../home/service-widgets';
import { errText, type V4Ctx } from '../model';
import { knownProjects } from '../projects';
import { Delta, PulseBoard } from './PulseBoard';
import { PulseSites } from './PulseSites';
import { PostHogPage } from './PostHogPage';
import { useKept } from './use-kept';
import './pages.css';

/** Always a month: enough for this week, last week and each app's usual week. */
const RANGE: FeedRange = '30d';
/** One Stripe account has no projects inside it, so its numbers are always the whole account's. */
const WHOLE: readonly AnalyticsId[] = ['stripe'];
const OFF = 'off';
/** PostHog's own dashboards vary; this page needs its page views and people. */
const everything = (id: AnalyticsId) => (id === 'posthog' ? 'events:0' : '');

type Reads = Readonly<Partial<Record<AnalyticsId, FeedResult>>>;

/** Reads each source for the view asked. A source mapped to null is not read. */
function useReads(wanted: Readonly<Partial<Record<AnalyticsId, string>>>, range: FeedRange, tick: number): { readonly reads: Reads; readonly busy: boolean } {
  const [reads, setReads] = useState<Reads>({});
  const [left, setLeft] = useState(0);
  const key = JSON.stringify(wanted);
  useEffect(() => {
    const ask = islxDesktop()?.feedsRead;
    const list = Object.entries(JSON.parse(key) as Record<string, string>) as [AnalyticsId, string][];
    setReads({});
    if (!ask || !list.length) return setLeft(0);
    let live = true;
    setLeft(list.length);
    for (const [id, view] of list) {
      void ask(id, { range, view }, tick > 0)
        .catch((e: unknown): FeedResult => ({ ok: false, id, reason: 'error', message: errText(e) }))
        .then((r) => { if (live) { setReads((all) => ({ ...all, [id]: r })); setLeft((n) => n - 1); } });
    }
    return () => { live = false; };
  }, [key, range, tick]);
  return { reads, busy: left > 0 };
}

// Midday, so a day stamped at midnight UTC (Pulse) or at local midnight (the rest) is named as the same day.
const day = (t: number) => new Date(t + 43_200_000).toLocaleDateString([], { month: 'short', day: 'numeric' });
/** What a figure without a day-by-day series counts, since it cannot say this week. */
const SPAN: Readonly<Record<string, string>> = { mrr: 'Current', installs: 'Since launch' };
const fmt = (f: Headline, v: number) => formatValue(v, f.format, f.currency);

/** Two weeks of made-up numbers, last week then this one, so the empty page shows what it is for. Always labelled as an example. */
const EXAMPLE = [
  { label: 'Visitors', days: [212, 236, 228, 251, 243, 168, 149, 238, 264, 281, 276, 312, 205, 187] },
  { label: 'Page views', days: [540, 604, 571, 655, 622, 401, 366, 618, 702, 731, 716, 829, 512, 468] },
  { label: 'Sign-ups', days: [9, 11, 8, 14, 12, 6, 5, 12, 15, 13, 17, 19, 9, 8] },
  { label: 'Revenue', days: [180, 240, 120, 300, 260, 90, 60, 220, 280, 340, 300, 420, 160, 140], money: true },
] as const;
const sum = (list: readonly number[]) => list.reduce((n, v) => n + v, 0);

function ExampleBoard({ ctx, signedIn, sites, onOpenPostHog }: { readonly ctx: V4Ctx; readonly signedIn: boolean | undefined; /** The form to add a site is on this page. */ readonly sites: boolean; readonly onOpenPostHog: () => void }) {
  const [at, setAt] = useState(0);
  const picked = EXAMPLE[at]!;
  const show = (e: (typeof EXAMPLE)[number], v: number) => formatValue(v, 'money' in e ? 'money' : 'count', 'USD');
  const today = new Date().setHours(0, 0, 0, 0);
  return (
    <section className="hp-card an-main an-example" aria-label="Example numbers" data-testid="analytics-example">
      <header>
        <h2>See if your sites are up or down this week</h2>
        <p>{signedIn === false ? 'Connect your own PostHog, Stripe, or Search Console, or sign in to Pulse for cookie-free visits.' : sites ? 'Add your site below, or connect PostHog to see your own numbers here.' : 'Connect PostHog or another source and your own numbers take the place of these.'}</p>
        <div className="an-example__acts">
          <button type="button" className="hp-btn" data-testid="example-connect-posthog" onClick={onOpenPostHog}>Connect PostHog</button>
          {signedIn === false && sites ? <button type="button" className="hp-btn is-main" onClick={() => void cloudAccount({ type: 'signIn' }).then((v) => { if (v.error) ctx.toast(v.error, 'error'); }, (e: unknown) => ctx.toast(errText(e), 'error'))}>Sign in to Pulse</button> : null}
        </div>
      </header>
      <div className="an-figures">
        {EXAMPLE.map((e, i) => {
          const [before, now] = [sum(e.days.slice(0, 7)), sum(e.days.slice(7))];
          return (
            <button key={e.label} type="button" aria-pressed={i === at} onClick={() => setAt(i)}>
              <span>{e.label}</span>
              <strong>{show(e, now)}</strong>
              <small><Delta change={changeOf(now, before)} format={(v) => show(e, v)} /> vs {show(e, before)} last week</small>
              <Spark values={e.days} />
            </button>
          );
        })}
      </div>
      <div className="an-chart">
        <p><span data-tone="muted">Last week</span><span data-tone="c1">This week</span><em>Example numbers</em></p>
        <Bars key={picked.label} height={200} label={`Example: ${picked.label.toLowerCase()} by day, last week and this week`} format={(v) => show(picked, v)}
          data={picked.days.map((v, i) => ({ label: day(today - (13 - i) * 86_400_000), v, tone: i < 7 ? 'muted' as const : 'c1' as const }))} />
      </div>
    </section>
  );
}

export function Analytics({ ctx }: { readonly ctx: V4Ctx }) {
  const [catalog, publish] = useFeedCatalog();
  const signedIn = undefined as boolean | undefined;
  const [kept, keep] = useKept<{ project: string; tab?: 'overview' | 'pulse' | 'posthog' }>('islx.v4.analytics', { project: '', tab: 'overview' });
  const tab = kept.tab === 'pulse' || kept.tab === 'posthog' ? kept.tab : 'overview';
  const setTab = (next: 'overview' | 'pulse' | 'posthog') => keep({ ...kept, tab: next });
  const [links, setLinks] = useKept<Record<string, Partial<Record<AnalyticsId, string>>>>('islx.v4.analytics.links', {});
  const [tick, setTick] = useState(0);
  const [chart, setChart] = useState('');
  const [editing, setEditing] = useState<AnalyticsId | null>(null);
  const range = RANGE;

  const here = ctx.snap.project;
  const projects = useMemo(() => {
    const all = knownProjects();
    return all.some((p) => p.repoPath === here.repoPath) || !here.repoPath || here.repoPath === '.' ? all : [{ ...here, lastOpened: here.openedAt }, ...all];
  }, [here]);
  const project = projects.find((p) => p.repoPath === kept.project) ?? null;

  const entries = ANALYTICS_IDS.map((id) => catalog?.find((c) => c.id === id)).filter((e) => e !== undefined);
  const connected = entries.filter((e) => e.connected).map((e) => e.id as AnalyticsId);
  const rest = entries.filter((e) => !e.connected);
  // Beside the connected cards Stripe waits as a card of its own, ready to connect, instead of in the list below.
  const stripe = connected.length ? rest.find((e) => e.id === 'stripe') : undefined;
  // Pulse has its own card, Your sites.
  const listed = rest.filter((e) => e !== stripe && e.id !== 'pulse');
  const helpOf = (e: (typeof rest)[number]) => e.fields.map((f) => f.help).filter(Boolean).join(' ') || null;

  // Reading everything first also lists what a project can be linked to.
  const all = useReads(Object.fromEntries(connected.map((id) => [id, everything(id)])), range, tick);
  const viewsOf = (id: AnalyticsId): readonly View[] => { const r = all.reads[id]; return r?.ok ? r.views ?? [] : []; };
  const linkOf = (id: AnalyticsId): string => (project ? links[project.repoPath]?.[id] ?? (matchView(project.name, viewsOf(id)) || OFF) : '');
  const linked = connected.filter((id) => !WHOLE.includes(id) && project && linkOf(id) !== OFF);
  const own = useReads(Object.fromEntries(linked.map((id) => [id, linkOf(id)])), range, tick);
  const shown: Reads = project ? { ...Object.fromEntries(WHOLE.map((id) => [id, all.reads[id]])), ...own.reads } : all.reads;

  const good = Object.fromEntries(Object.entries(shown).filter(([, r]) => r?.ok)) as Partial<Record<AnalyticsId, FeedData>>;
  const now = Date.now();
  const figures = headlines(good).map((f) => ({ f, week: weekly(f.series, now) }));
  const charted = figures.find((x) => x.f.key === chart && x.week) ?? figures.find((x) => x.week && x.week.now > 0) ?? figures.find((x) => x.week);
  const thisWeek = charted?.week?.days.slice(7);
  const busy = all.busy || own.busy;
  const link = useCallback((id: AnalyticsId, view: string) => {
    if (project) setLinks({ ...links, [project.repoPath]: { ...links[project.repoPath], [id]: view } });
  }, [links, project, setLinks]);
  const pulse = good.pulse?.pulse;
  const posthogEntry = entries.find((e) => e.id === 'posthog');
  const drop = (id: AnalyticsId) => void islxDesktop()?.feedsDisconnect?.(id).then(publish, (e: unknown) => ctx.toast(errText(e), 'error'));

  return (
    <div className="hp an" data-testid="home-analytics">
      <div className="hp-bar">
        <select aria-label="Project" value={project?.repoPath ?? ''} onChange={(e) => keep({ ...kept, project: e.target.value })}>
          <option value="">All projects</option>
          {projects.map((p) => <option key={p.repoPath} value={p.repoPath}>{p.name}</option>)}
        </select>
        <div className="mc-switch an-tabs" role="group" aria-label="Analytics view">
          <button type="button" aria-pressed={tab === 'overview'} data-testid="analytics-tab-overview" onClick={() => setTab('overview')}>Overview</button>
          <button type="button" aria-pressed={tab === 'pulse'} data-testid="analytics-tab-pulse" onClick={() => setTab('pulse')}>Pulse</button>
          <button type="button" aria-pressed={tab === 'posthog'} data-testid="analytics-tab-posthog" onClick={() => setTab('posthog')}>
            PostHog{posthogEntry?.connected ? ' · Live' : ''}
          </button>
        </div>
        <p className="an-week">This week{thisWeek?.length ? ` · ${day(thisWeek[0]!.t)} – ${day(thisWeek.at(-1)!.t)}` : ''}</p>
        {connected.length ? <button type="button" className="mc-quiet" disabled={busy} onClick={() => setTick((n) => n + 1)}>{busy ? 'Reading…' : 'Refresh'}</button> : null}
      </div>

      {tab === 'posthog' ? (
        <PostHogPage
          ctx={ctx}
          entry={posthogEntry}
          publish={publish}
          tick={tick}
          onChanged={() => setTick((n) => n + 1)}
        />
      ) : tab === 'pulse' ? (
        <>
          {pulse ? <PulseBoard key={good.pulse!.view ?? ''} pulse={pulse} one={good.pulse!.view || null} tick={tick} /> : null}
          {catalog && !good.pulse?.sample ? <PulseSites ctx={ctx} publish={publish} onChange={() => setTick((n) => n + 1)} /> : null}
          <section className="hp-card ph-bridge" aria-label="PostHog integration">
            <BrandTile id="posthog" size={28} />
            <div>
              <h2>{posthogEntry?.connected ? 'Your PostHog dashboard is live' : 'Prefer PostHog instead of Pulse?'}</h2>
              <p>{posthogEntry?.connected ? 'Open your custom PostHog page for 24h/7d/30d trends, HogQL events, and your own PostHog dashboards.' : 'Bring your own PostHog Personal API key (US, EU, or self-hosted) for a full custom PostHog dashboard right here.'}</p>
            </div>
            <button type="button" className="hp-btn is-main" onClick={() => setTab('posthog')}>
              {posthogEntry?.connected ? 'Open PostHog page' : 'Integrate PostHog'}
            </button>
          </section>
        </>
      ) : (
        <>
          {figures.length ? (
            <section className="hp-card an-main" aria-label="Headline numbers">
              <div className="an-figures">
                {figures.map(({ f, week }) => (
                  <button key={f.key} type="button" aria-pressed={charted?.f.key === f.key} disabled={!week} onClick={() => setChart(f.key)}>
                    <span>{f.label}</span>
                    <strong>{fmt(f, week ? week.now : f.value)}</strong>
                    {week ? <small><Delta change={week.change} format={(v) => fmt(f, v)} /> vs {fmt(f, week.before)} last week</small>
                      : <small>{SPAN[f.key] ?? 'Last 30 days'} · no history</small>}
                    {week ? <Spark values={week.days.map((p) => p.v)} /> : null}
                  </button>
                ))}
              </div>
              {charted?.week ? (
                <div className="an-chart">
                  <p><span data-tone="muted">Last week</span><span data-tone="c1">This week</span></p>
                  <Bars key={charted.f.key} height={200} label={`${charted.f.label} by day, last week and this week`} format={(v) => fmt(charted.f, v)}
                    data={charted.week.days.map((p, i) => ({ label: day(p.t), v: p.v, tone: i < 7 ? 'muted' as const : 'c1' as const }))} />
                </div>
              ) : null}
            </section>
          ) : null}

          {pulse ? <PulseBoard key={good.pulse!.view ?? ''} pulse={pulse} one={good.pulse!.view || null} tick={tick} /> : null}

          {!connected.length && (catalog || !islxDesktop()?.feedsCatalog) ? <ExampleBoard ctx={ctx} signedIn={signedIn} sites={Boolean(islxDesktop()?.pulseSites)} onOpenPostHog={() => setTab('posthog')} /> : null}

          {/* Signed out with nothing connected, the example above already carries the way in. */}
          {catalog && !good.pulse?.sample && !(signedIn === false && !connected.length) ? <PulseSites ctx={ctx} publish={publish} onChange={() => setTick((n) => n + 1)} /> : null}

          {connected.length ? (
            <div className="an-sources">
              {connected.map((id) => {
                const entry = entries.find((e) => e.id === id)!;
                const r = shown[id];
                const off = project !== null && !WHOLE.includes(id) && linkOf(id) === OFF;
                const views = viewsOf(id);
                return (
                  <section key={id} className="hp-card an-source" aria-label={entry.name}>
                    <header>
                      <BrandTile id={id} size={24} />
                      <h2>{entry.name}</h2>
                      {project && !WHOLE.includes(id) && views.length ? (
                        <select aria-label={`${entry.name} for ${project.name}`} value={linkOf(id)} onChange={(e) => link(id, e.target.value)}>
                          <option value={OFF}>Not linked</option>
                          {views.map((v) => <option key={v.value} value={v.value}>{v.label}</option>)}
                        </select>
                      ) : <p>{project && WHOLE.includes(id) ? 'Whole account' : r?.ok ? r.account : ''}</p>}
                    </header>
                    {editing === id ? <KeyForm entry={entry} note={null} onDone={(next) => { publish(next); setEditing(null); setTick((n) => n + 1); }} onCancel={() => setEditing(null)} />
                      : off ? <p className="hp-none">{all.reads[id] ? `Pick what belongs to ${project.name}.` : 'Reading…'}</p>
                      : !r ? <p className="hp-none" role="status">Reading…</p>
                      : !r.ok ? <p className="hp-none">{r.message}</p>
                      : (
                        <>
                          <dl>{r.metrics.slice(...(id === 'pulse' && !entry.account ? [3, 6] : [0, 4])).map((m) => <div key={m.key}><dt>{m.label}</dt><dd>{formatValue(m.value, m.format, m.currency)}</dd></div>)}</dl>
                          {r.items.length ? (
                            <>
                              <h3>{r.itemsLabel}</h3>
                              <ul>{r.items.slice(0, 5).map((i) => (
                                <li key={i.id}>
                                  {i.url ? <button type="button" onClick={() => void islxDesktop()?.feedsOpen?.(id, i.url!).catch(() => undefined)}>{i.title}</button> : <span>{i.title}</span>}
                                  <b>{i.value ?? i.badge ?? ''}</b>
                                </li>
                              ))}</ul>
                            </>
                          ) : null}
                          {r.partial ? <p className="an-partial">{r.partial}</p> : null}
                        </>
                      )}
                    <footer>
                      <span>{r?.ok ? (r.sample ? 'Sample data' : `Read ${relTime(r.fetchedAt)}`) : ''}</span>
                      {id === 'posthog' ? <button type="button" className="mc-quiet" onClick={() => setTab('posthog')}>Full view</button> : null}
                      {r?.ok && r.dashboardUrl ? <button type="button" className="mc-quiet" onClick={() => void islxDesktop()?.feedsOpen?.(id, r.dashboardUrl).catch(() => undefined)}>Open</button> : null}
                      {entry.account ? null : (
                        <>
                          <button type="button" className="mc-quiet" onClick={() => setEditing(editing === id ? null : id)}>Change</button>
                          <button type="button" className="mc-quiet" onClick={() => drop(id)}>Disconnect</button>
                        </>
                      )}
                    </footer>
                  </section>
                );
              })}
              {stripe ? (
                <section className="hp-card an-source an-invite" aria-label={stripe.name}>
                  <header><BrandTile id="stripe" size={24} /><h2>{stripe.name}</h2><p>Not connected</p></header>
                  {editing === 'stripe' ? <KeyForm entry={stripe} note={helpOf(stripe)} onDone={(next) => { publish(next); setEditing(null); }} onCancel={() => setEditing(null)} />
                    : <><p className="an-invite-text">{stripe.description}. Read only.</p><button type="button" className="hp-btn" onClick={() => setEditing('stripe')}>Connect Stripe</button></>}
                </section>
              ) : null}
            </div>
          ) : null}

          {!catalog ? <p className="hp-none" role="status">{islxDesktop()?.feedsCatalog ? 'Reading your connections…' : 'Analytics need the SkimpCode desktop app.'}</p> : listed.length ? (
            <section className="hp-card an-connect" aria-label="Connect a service">
              <header>
                <h2>{connected.length ? 'Add a source' : 'Connect what measures your projects'}</h2>
                <p>Read only. Keys stay in your Keychain.</p>
              </header>
              <ul>{listed.map((e) => {
                const id = e.id as AnalyticsId;
                return (
                  <li key={id} data-open={editing === id || undefined}>
                    <BrandTile id={id} size={32} />
                    <span><strong>{e.name}</strong><small>{e.description}</small></span>
                    {editing === id ? null : <button type="button" className="hp-btn" onClick={() => (id === 'posthog' ? setTab('posthog') : setEditing(id))}>Connect</button>}
                    {editing === id ? <KeyForm entry={e} note={helpOf(e)} onDone={(next) => { publish(next); setEditing(null); }} onCancel={() => setEditing(null)} /> : null}
                  </li>
                );
              })}</ul>
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}
