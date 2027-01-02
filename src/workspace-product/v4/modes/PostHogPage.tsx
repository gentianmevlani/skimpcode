/**
 * Custom PostHog analytics page inside Home › Analytics / Pulse:
 * gives every user full first-class PostHog product analytics (Pageviews, Unique Users, Top Pages,
 * custom events, and live PostHog Dashboards) without needing Pulse.
 */
import { useEffect, useMemo, useState } from 'react';
import type { FeedCatalogEntry } from '../../../../electron/feeds/feeds-host';
import { weekly } from '../../../../shared/analytics-links';
import type { FeedData, FeedRange, FeedResult } from '../../../../shared/feeds/integration-feeds';
import { islxDesktop } from '../desktop';
import { Bars, Spark } from '../home/charts';
import { BrandTile, formatValue, KeyForm, relTime } from '../home/service-widgets';
import { errText, type V4Ctx } from '../model';
import { Delta } from './PulseBoard';

const RANGES: readonly (readonly [FeedRange, string])[] = [
  ['24h', '24 hours'],
  ['7d', '7 days'],
  ['30d', '30 days'],
];

const QUICK_EVENTS = [
  ['$pageview', 'Pageviews'],
  ['$autocapture', 'Clicks & forms'],
  ['$pageleave', 'Page leaves'],
] as const;

const dayLabel = (t: number, hourly: boolean) =>
  hourly
    ? new Date(t).toLocaleTimeString([], { hour: 'numeric' })
    : new Date(t + 43_200_000).toLocaleDateString([], { month: 'short', day: 'numeric' });

export function PostHogPage({
  ctx,
  entry,
  publish,
  tick,
  onChanged,
}: {
  readonly ctx: V4Ctx;
  readonly entry: FeedCatalogEntry | undefined;
  readonly publish: (next: FeedCatalogEntry[]) => void;
  readonly tick: number;
  readonly onChanged: () => void;
}) {
  const [range, setRange] = useState<FeedRange>('30d');
  const [view, setView] = useState<string>('events:0');
  const [eventFilter, setEventFilter] = useState<string>('$pageview');
  const [customEvent, setCustomEvent] = useState('');
  const [editingKey, setEditingKey] = useState(false);
  const [read, setRead] = useState<FeedResult | null>(null);
  const [dashViews, setDashViews] = useState<readonly { readonly value: string; readonly label: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [localTick, setLocalTick] = useState(0);

  const connected = Boolean(entry?.connected);
  const isEventsView = view === 'events' || view.startsWith('events:');

  // Load both the active view and the available dashboards list whenever connected or refreshed.
  useEffect(() => {
    const ask = islxDesktop()?.feedsRead;
    if (!connected || !ask) {
      setRead(null);
      return;
    }
    let live = true;
    setBusy(true);
    const force = tick > 0 || localTick > 0;
    const activeEvent = customEvent.trim() || eventFilter;
    void ask('posthog', { range, view, filter: isEventsView ? activeEvent : '' }, force)
      .catch((e: unknown): FeedResult => ({ ok: false, id: 'posthog', reason: 'error', message: errText(e) }))
      .then((res) => {
        if (live) {
          setRead(res);
          setBusy(false);
        }
      });
    // Also fetch PostHog's saved dashboards list so users can switch between Events and any Dashboard.
    void ask('posthog', { range, view: '' }, false)
      .then((res) => {
        if (live && res.ok && res.views?.length) {
          setDashViews(res.views);
        }
      })
      .catch(() => undefined);
    return () => { live = false; };
  }, [connected, range, view, eventFilter, customEvent, isEventsView, tick, localTick]);

  const data: FeedData | null = read?.ok ? read : null;
  const allViews = useMemo(() => {
    const merged = new Map<string, string>();
    merged.set('events:0', 'Pageviews & Events (Default project)');
    for (const v of data?.views ?? []) merged.set(v.value, v.label);
    for (const v of dashViews) merged.set(v.value, v.label);
    return [...merged.entries()].map(([value, label]) => ({ value, label }));
  }, [data?.views, dashViews]);

  const week = useMemo(() => (range === '30d' && data?.series ? weekly(data.series, Date.now()) : null), [range, data?.series]);
  const maxItemCount = useMemo(() => {
    if (!data?.items.length) return 1;
    return Math.max(1, ...data.items.map((i) => Number(String(i.value ?? '').replace(/,/g, '')) || 0));
  }, [data?.items]);

  const disconnect = () =>
    void islxDesktop()?.feedsDisconnect?.('posthog').then((next) => {
      publish(next);
      onChanged();
    }, (e: unknown) => ctx.toast(errText(e), 'error'));

  const helpNote = entry?.fields.map((f) => f.help).filter(Boolean).join(' ')
    || 'Create a Personal API Key in PostHog with project:read, query:read, and dashboard:read scopes. Keys stay encrypted in your Mac Keychain.';

  if (!connected || editingKey) {
    return (
      <section className="hp-card ph-setup" aria-label="Connect PostHog" data-testid="analytics-posthog-page">
        <header className="ph-setup__head">
          <BrandTile id="posthog" size={38} />
          <div>
            <h2>{connected ? 'Update your PostHog connection' : 'Connect your PostHog analytics'}</h2>
            <p>See live pageviews, unique visitors, top pages, custom events, and your own PostHog dashboards right inside SkimpCode — works with PostHog US Cloud, EU Cloud, or self-hosted.</p>
          </div>
          <a className="hp-btn" href="https://us.posthog.com/settings/user-api-keys" target="_blank" rel="noreferrer">
            Get PostHog key ↗
          </a>
        </header>
        <div className="ph-setup__grid">
          <div className="ph-setup__form">
            {entry ? (
              <KeyForm
                entry={entry}
                note={helpNote}
                onDone={(next) => {
                  publish(next);
                  setEditingKey(false);
                  setLocalTick((n) => n + 1);
                  onChanged();
                }}
                onCancel={connected ? () => setEditingKey(false) : undefined}
              />
            ) : (
              <p className="hp-none">PostHog integration requires the SkimpCode desktop app.</p>
            )}
          </div>
          <div className="ph-setup__perks">
            <h3>What shows up here</h3>
            <ul>
              <li><strong>Pageviews &amp; unique visitors</strong> with 24h, 7d, and 30d trend bars</li>
              <li><strong>Top pages &amp; custom events</strong> queried live with HogQL</li>
              <li><strong>Your PostHog dashboards</strong> — pick any dashboard &amp; jump straight to insights</li>
              <li><strong>100% read-only</strong> — personal key stored encrypted in macOS Keychain</li>
            </ul>
          </div>
        </div>
      </section>
    );
  }

  const points = data?.series?.points ?? [];
  const hourly = data?.series?.bucket === 'hour';

  return (
    <div className="ph-page" data-testid="analytics-posthog-page">
      <section className="hp-card ph-toolbar" aria-label="PostHog controls">
        <div className="ph-toolbar__id">
          <BrandTile id="posthog" size={28} />
          <div>
            <h2>PostHog</h2>
            <p>{data?.account ?? 'Reading your PostHog workspace…'}</p>
          </div>
        </div>
        <div className="ph-toolbar__controls">
          <select aria-label="PostHog view" value={view} onChange={(e) => setView(e.target.value)}>
            {allViews.map((v) => <option key={v.value} value={v.value}>{v.label}</option>)}
          </select>
          <div className="mc-switch" role="group" aria-label="PostHog range">
            {RANGES.map(([id, label]) => (
              <button key={id} type="button" aria-pressed={range === id} onClick={() => setRange(id)}>{label}</button>
            ))}
          </div>
          <button type="button" className="mc-quiet" disabled={busy} onClick={() => setLocalTick((n) => n + 1)}>
            {busy ? 'Reading…' : 'Refresh'}
          </button>
          {data?.dashboardUrl ? (
            <button type="button" className="mc-quiet" onClick={() => void islxDesktop()?.feedsOpen?.('posthog', data.dashboardUrl).catch(() => undefined)}>
              Open in PostHog ↗
            </button>
          ) : null}
          <button type="button" className="mc-quiet" onClick={() => setEditingKey(true)}>Key</button>
          <button type="button" className="mc-quiet" onClick={disconnect}>Disconnect</button>
        </div>
      </section>

      {isEventsView ? (
        <div className="ph-events-bar">
          <div className="mc-switch" role="group" aria-label="PostHog event">
            {QUICK_EVENTS.map(([ev, label]) => (
              <button
                key={ev}
                type="button"
                aria-pressed={!customEvent.trim() && eventFilter === ev}
                onClick={() => { setCustomEvent(''); setEventFilter(ev); }}
              >
                {label}
              </button>
            ))}
          </div>
          <input
            type="text"
            aria-label="Custom PostHog event name"
            placeholder="Custom event (e.g. signup_completed)"
            value={customEvent}
            onChange={(e) => setCustomEvent(e.target.value)}
          />
        </div>
      ) : null}

      {read && !read.ok ? (
        <section className="hp-card ph-empty">
          <p className="hp-none" role="alert">
            {read.message}{' '}
            <button type="button" onClick={() => setLocalTick((n) => n + 1)}>Try again</button>
          </p>
        </section>
      ) : !data ? (
        <section className="hp-card ph-empty">
          <p className="hp-none" role="status">Reading live PostHog analytics…</p>
        </section>
      ) : (
        <>
          <section className="hp-card an-main" aria-label="PostHog metrics">
            <div className="an-figures">
              {data.metrics.slice(0, 6).map((m, idx) => (
                <button key={m.key} type="button" aria-pressed={idx === 0} disabled>
                  <span>{m.label}</span>
                  <strong>{formatValue(m.value, m.format, m.currency)}</strong>
                  {idx === 0 && week ? (
                    <small>
                      <Delta change={week.change} format={(v) => formatValue(v, m.format, m.currency)} /> vs {formatValue(week.before, m.format, m.currency)} last week
                    </small>
                  ) : m.note ? (
                    <small>{m.note}</small>
                  ) : (
                    <small>{RANGES.find(([r]) => r === range)?.[1]}</small>
                  )}
                  {idx === 0 && points.length > 1 ? <Spark values={points.slice(-14).map((p) => p.v)} /> : null}
                </button>
              ))}
            </div>
            {points.length ? (
              <div className="an-chart">
                <p>
                  {week ? <><span data-tone="muted">Last week</span><span data-tone="c1">This week</span></> : <span data-tone="c1">{data.series?.label ?? 'Activity'}</span>}
                  <em>Updated {relTime(data.fetchedAt)}</em>
                </p>
                <Bars
                  height={210}
                  label={`${data.series?.label ?? 'PostHog'} activity`}
                  format={(v) => formatValue(v, 'count')}
                  data={week
                    ? week.days.map((p, i) => ({ label: dayLabel(p.t, false), v: p.v, tone: i < 7 ? 'muted' as const : 'c1' as const }))
                    : points.map((p) => ({ label: dayLabel(p.t, hourly), v: p.v, tone: 'c1' as const }))}
                />
              </div>
            ) : null}
          </section>

          {data.partial ? (
            <p className="ph-note" role="status">{data.partial}</p>
          ) : null}

          <section className="hp-card ph-items" aria-label={data.itemsLabel}>
            <header>
              <h2>{data.itemsLabel}</h2>
              <p>{data.items.length} {data.items.length === 1 ? 'item' : 'items'}</p>
            </header>
            {data.items.length ? (
              <ol className="ph-rank">
                {data.items.map((item) => {
                  const val = Number(String(item.value ?? '').replace(/,/g, '')) || 0;
                  const pct = Math.max(4, Math.min(100, (val / maxItemCount) * 100));
                  return (
                    <li key={item.id}>
                      {item.url ? (
                        <button type="button" onClick={() => void islxDesktop()?.feedsOpen?.('posthog', item.url!).catch(() => undefined)}>
                          {item.title}
                        </button>
                      ) : (
                        <span>{item.title}</span>
                      )}
                      <i aria-hidden="true"><b style={{ width: `${pct}%` }} /></i>
                      <strong>{item.value ?? '—'}</strong>
                    </li>
                  );
                })}
              </ol>
            ) : (
              <p className="hp-none">No events recorded in this window yet.</p>
            )}
          </section>
        </>
      )}
    </div>
  );
}
