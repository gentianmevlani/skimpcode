/**
 * Home's public feeds (owner, 2026-11-02): startup news, Hacker News videos and live market charts, so Morf is a
 * place to stay. Data comes from main (window.morfHomeFeeds, electron/home-feeds.ts); links open in the browser only
 * when main served them. Monochrome: direction is told by an arrow and weight, never by red and green alone.
 */
import { usePreview, WidgetPreview } from './WidgetPreview';
import { useCallback, useEffect, useId, useRef, useState } from 'react';

import {
  HACKERTUBE_URL,
  matchesTopic,
  NEWS_SOURCES,
  VIDEO_TOPICS,
  type FeedRead,
  type Markets,
  type NewsItem,
  type NewsSourceId,
  type Quote,
  type VideoItem,
  type VideoOrder,
  type VideoTopicId,
} from '../../../../shared/feeds/home-feeds';
import type { WidgetSize } from './draggable-widget-grid';
import { WidgetEmpty } from './WidgetEmpty';
import './public-feeds.css';

export const bridge = () => (typeof window !== 'undefined' ? window.morfHomeFeeds ?? null : null);
const open = (url: string) => void bridge()?.open(url).catch(() => undefined);
const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Reads a feed, re-reads on `every` ms and when `key` changes; keeps the last good value while a refresh is out. */
export function useFeed<T>(read: ((force: boolean) => Promise<FeedRead<T>>) | null, key: string, every: number) {
  const [state, setState] = useState<{ value: T | null; error: string | null; loading: boolean }>({ value: null, error: null, loading: true });
  const readRef = useRef(read); readRef.current = read;
  // Each read is numbered: a slow one for an earlier tab never lands under the tab now showing.
  const run = useRef(0);
  const load = useCallback(async (force: boolean) => {
    const r = readRef.current;
    if (!r) { setState({ value: null, error: 'Feeds need the SkimpCode desktop app.', loading: false }); return; }
    const id = ++run.current;
    setState((s) => ({ ...s, loading: true }));
    const res = await r(force).catch(() => ({ ok: false as const, message: 'This feed could not be reached.' }));
    if (id !== run.current) return;
    setState((s) => (res.ok ? { value: res.value, error: null, loading: false } : { value: s.value, error: s.value ? null : res.message, loading: false }));
  }, []);
  useEffect(() => {
    setState({ value: null, error: null, loading: true });
    void load(false);
    const t = window.setInterval(() => void load(false), every);
    return () => { window.clearInterval(t); run.current++; };
  }, [key, every, load]);
  return { ...state, refresh: () => void load(true) };
}

/** A pill choice kept on this Mac, so a page swap (which remounts the card) or a relaunch keeps it. */
function useKeptChoice<T extends string>(key: string, fallback: T | (() => T), allowed: readonly T[]): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => {
    const first = typeof fallback === 'function' ? fallback() : fallback;
    try { const v = localStorage.getItem(key); return allowed.includes(v as T) ? (v as T) : first; } catch { return first; }
  });
  const set = useCallback((next: T) => {
    setValue(next);
    try { localStorage.setItem(key, next); } catch { /* the choice just does not persist */ }
  }, [key]);
  return [value, set];
}
/** The videos card's list: the open business's recommended channels, or one of Hacker News's orders. */
type VideoList = 'business' | 'top' | 'month' | 'recent';
const VIDEO_LISTS: readonly VideoList[] = ['business', 'top', 'month', 'recent'];
/** Topics that fit a list: building trades for the contractors' channels, tech for Hacker News, none for the other trades. */
const TOPICS_FOR: Readonly<Record<'contractors' | 'hn', readonly VideoTopicId[]>> = { contractors: ['all', 'framing', 'concrete', 'finish'], hn: ['all', 'ai', 'code', 'science'] };

function ago(at: number | null): string {
  if (!at) return '';
  const m = Math.max(0, Math.round((Date.now() - at) / 60_000));
  if (m < 60) return `${m || 1}m`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}

function Pills<T extends string>({ value, options, onChange, label }: { value: T; options: readonly { id: T; name: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="pf-pills" role="tablist" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" role="tab" aria-selected={o.id === value} className="pf-pill" onClick={() => onChange(o.id)}>{o.name}</button>
      ))}
    </div>
  );
}

function Skeleton({ rows }: { rows: number }) {
  return <ul className="pf-skeleton" aria-hidden="true">{Array.from({ length: rows }, (_, i) => <li key={i} />)}</ul>;
}

const domainOf = (url: string): string => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };

/** A story's picture when its feed had one, else a tile in the colour of its site, so every row has a visual. */
function Thumb({ item }: { item: NewsItem }) {
  if (item.image?.startsWith('data:image/')) return <span className="pf-story__thumb"><img src={item.image} alt="" loading="lazy" draggable={false} /></span>;
  const domain = item.site || domainOf(item.url);
  let hue = 0;
  for (const c of domain) hue = (hue * 31 + c.charCodeAt(0)) % 360;
  return <span className="pf-story__thumb pf-story__thumb--tile" style={{ ['--hue' as string]: hue }} aria-hidden="true">{(domain[0] ?? '?').toUpperCase()}</span>;
}

/** SkimpCode has no business: the News card reads the tech sources Morf keeps for whoever picks them, plus AI. */
const TECH = { news: 'Tech news', sources: ['hn', 'yc', 'techcrunch', 'startupfortune'] as NewsSourceId[] } as const;
type ChartStyle = 'area' | 'line' | 'bars';
type Market = 'crypto' | 'stocks';

const sourceName = (id: NewsSourceId): string => { const s = NEWS_SOURCES.find((x) => x.id === id); return s?.short ?? s?.name ?? id; };

/** `variant` 'ai' is the AI news card: the same card, opening on Hacker News's AI stories, its pick kept apart. */
export function NewsWidget({ size, variant = 'news' }: { readonly size: WidgetSize; readonly variant?: 'news' | 'ai' }) {
  const trade = variant === 'ai' ? { news: 'AI news', sources: ['ai', 'hn', 'techcrunch'] as NewsSourceId[] } : TECH;
  const [source, setSource] = useKeptChoice<NewsSourceId>(`skimpcode.feeds.${variant}.source`, trade.sources[0]!, NEWS_SOURCES.map((s) => s.id));
  const b = bridge();
  const feed = useFeed<readonly NewsItem[]>(b ? (force) => b.news(source, force) : null, source, 10 * 60_000);
  if (usePreview()) return <WidgetPreview value={feed.value?.[0]?.title || (feed.error ? 'Unavailable' : feed.value ? 'No stories' : 'Loading…')} text />;
  const rows = size === 'sm' ? 5 : size === 'xl' ? 14 : 9;
  // The trade's own sources, Hacker News one tap away, and whatever else Morf was asked to show.
  const pills: NewsSourceId[] = trade.sources.includes('hn') ? [...trade.sources] : [...trade.sources, 'hn'];
  if (!pills.includes(source)) pills.push(source);
  const title = trade.sources.includes(source) ? trade.news : 'News';
  return (
    <section className="home-panel home-panel--widget pf pf-news" aria-label={title}>
      <header className="home-panel__head pf-head">
        <h2 className="home-panel__title">{title}</h2>
        <Pills label="News source" value={source} onChange={setSource} options={pills.map((id) => ({ id, name: sourceName(id) }))} />
      </header>
      {feed.error ? <WidgetEmpty ghost="tiles" tone="unavailable" title="News is unavailable" body={feed.error} action={{ label: 'Try again', onClick: feed.refresh }} compact />
        : !feed.value ? <Skeleton rows={Math.min(rows, 6)} />
        : (
          <ol className="pf-list">
            {feed.value.slice(0, rows).map((item, i) => (
              <li key={item.id} className="pf-story" style={{ ['--i' as string]: i }}>
                <button type="button" className="pf-story__link" onClick={() => open(item.url)}>
                  <Thumb item={item} />
                  <span className="pf-story__text">
                    <span className="pf-story__title">{item.title}</span>
                    <span className="pf-story__meta">
                      {item.points !== undefined ? <span>{item.points} points</span> : <span>{item.publisher ?? NEWS_SOURCES.find((s) => s.id === item.source)?.name}</span>}
                      {item.site ? <span>{item.site}</span> : domainOf(item.url) ? <span>{domainOf(item.url)}</span> : null}
                      {item.at ? <span>{ago(item.at)}</span> : null}
                    </span>
                  </span>
                </button>
                {item.discussUrl ? (
                  <button type="button" className="pf-story__discuss" onClick={() => open(item.discussUrl!)} aria-label={`${item.comments ?? 0} comments on Hacker News`}>{item.comments ?? 0}</button>
                ) : null}
              </li>
            ))}
          </ol>
        )}
    </section>
  );
}

export function VideosWidget({ size }: { readonly size: WidgetSize }) {
  // SkimpCode has no business, so no business channels: Hacker News's orders only.
  const trade = { label: '', videos: 'top' as VideoOrder };
  const [list, setList] = useKeptChoice<VideoList>('skimpcode.feeds.videos.list', 'top', VIDEO_LISTS.filter((l) => l !== 'business'));
  const [topic, setTopic] = useKeptChoice<VideoTopicId>('skimpcode.feeds.videos.topic', 'all', VIDEO_TOPICS.map((t) => t.id));
  const order: VideoOrder = list === 'business' ? trade.videos : list;
  const ours = list === 'business';
  const topics = order === 'contractors' ? TOPICS_FOR.contractors : ours ? [] : TOPICS_FOR.hn;
  const shownTopic: VideoTopicId = topics.includes(topic) ? topic : 'all';
  const b = bridge();
  const feed = useFeed<readonly VideoItem[]>(b ? (force) => b.videos(order, force) : null, order, 30 * 60_000);
  const count = size === 'sm' ? 2 : 48; // the reel scrolls (with a fade at the foot), so every video the feed holds is in it
  const shown = feed.value ? feed.value.filter((v) => matchesTopic(v.title, shownTopic)) : [];
  if (usePreview()) return <WidgetPreview value={shown[0]?.title || (feed.error ? 'Unavailable' : feed.value ? 'No videos' : 'Loading…')} text />;
  const title = ours ? `${trade.label} videos` : 'HN videos';
  return (
    <section className="home-panel home-panel--widget pf pf-videos" aria-label={ours ? title : 'Hacker News videos'}>
      <header className="home-panel__head pf-head">
        <h2 className="home-panel__title">{title}</h2>
        <Pills label="List" value={list} onChange={setList} options={[{ id: 'top', name: 'HN all-time' }, { id: 'recent', name: 'HN recent' }]} />
        {topics.length ? <Pills label="Topic" value={shownTopic} onChange={setTopic} options={VIDEO_TOPICS.filter((t) => topics.includes(t.id)).map((t) => ({ id: t.id, name: t.name }))} /> : null}
        {ours ? null : <button type="button" className="pf-out" onClick={() => open(HACKERTUBE_URL)} title="Karpathy's HackerTube: videos Hacker News recommends">HackerTube ↗</button>}
      </header>
      {feed.error ? <WidgetEmpty ghost="tiles" tone="unavailable" title="Videos are unavailable" body={feed.error} action={{ label: 'Try again', onClick: feed.refresh }} compact />
        : !feed.value ? <Skeleton rows={3} />
        : !shown.length ? <WidgetEmpty ghost="tiles" tone="empty" title="No videos on this topic" body="Nothing in this list matches. Try another order or topic." action={{ label: 'Show all', onClick: () => setTopic('all') }} compact />
        : (
          <ul className="pf-reel">
            {shown.slice(0, count).map((v, i) => (
              <li key={v.id} className="pf-video" style={{ ['--i' as string]: i }}>
                <button type="button" className="pf-video__open" onClick={() => open(v.url)}>
                  <span className="pf-video__frame">{v.thumb.startsWith('data:image/') ? <img src={v.thumb} alt="" loading="lazy" draggable={false} /> : null}<span className="pf-video__play" aria-hidden="true" /></span>
                  <span className="pf-video__title">{v.title}</span>
                </button>
                <button type="button" className="pf-video__meta" onClick={() => open(v.discussUrl)}>{v.channel ? `${v.channel} · ${ago(v.at)}` : `${v.points} points · ${ago(v.at)} on HN`}</button>
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}

export const money = (n: number) => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: n >= 1000 ? 0 : n >= 1 ? 2 : 4 }).format(n);

/** Counts from the last shown value to the new one (instant under reduced motion). */
function useTween(target: number, ms = 700): number {
  const [shown, setShown] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    if (reducedMotion() || from.current === target) { from.current = target; setShown(target); return undefined; }
    const start = performance.now(), a = from.current;
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - start) / ms), e = 1 - Math.pow(1 - k, 3);
      setShown(a + (target - a) * e);
      if (k < 1) raf = requestAnimationFrame(step); else from.current = target;
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return shown;
}

function paths(series: readonly number[], w: number, h: number): { line: string; area: string; end: [number, number] } | null {
  if (series.length < 2) return null;
  const lo = Math.min(...series), hi = Math.max(...series), span = hi - lo || 1, pad = 3;
  const pts = series.map((v, i) => [(i / (series.length - 1)) * w, pad + (1 - (v - lo) / span) * (h - pad * 2)] as const);
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  return { line, area: `${line} L${w},${h} L0,${h} Z`, end: [pts[pts.length - 1]![0], pts[pts.length - 1]![1]] };
}

export type ChartMode = ChartStyle;

export function Chart({ series, big = false, label, mode = 'area' }: { series: readonly number[]; big?: boolean; label: string; mode?: ChartMode }) {
  const id = useId().replace(/:/g, '');
  const w = big ? 320 : 96, h = big ? 120 : 30;
  const p = paths(series, w, h);
  if (!p) return <span className="pf-chart pf-chart--empty" aria-hidden="true" />;
  if (mode === 'bars') {
    // One bar per point (at most 36), each as tall as its price sits between the low and the high.
    const step = Math.max(1, Math.ceil(series.length / 36));
    const bars = series.filter((_, i) => i % step === 0 || i === series.length - 1);
    const lo = Math.min(...bars), span = Math.max(...bars) - lo || 1, slot = w / bars.length;
    return (
      <svg className={`pf-chart pf-chart--bars${big ? ' pf-chart--big' : ''}`} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label={label}>
        {bars.map((v, i) => {
          const bh = Math.max(2, ((v - lo) / span) * (h - 4) + 2);
          return <rect key={i} className={i === bars.length - 1 ? 'pf-chart__bar is-last' : 'pf-chart__bar'} x={i * slot + slot * 0.15} y={h - bh} width={slot * 0.7} height={bh} rx={Math.min(2, slot * 0.2)} />;
        })}
      </svg>
    );
  }
  return (
    <svg className={`pf-chart${big ? ' pf-chart--big' : ''}`} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label={label}>
      <defs>
        <linearGradient id={`pf-g-${id}`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity={big ? 0.22 : 0.16} />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      {mode === 'area' ? <path className="pf-chart__area" d={p.area} fill={`url(#pf-g-${id})`} /> : null}
      <path className="pf-chart__line" d={p.line} pathLength={1} />
      <circle className="pf-chart__dot" cx={p.end[0]} cy={p.end[1]} r={big ? 3.5 : 2.2} />
    </svg>
  );
}

function QuoteRow({ q, i, mode, onPick }: { q: Quote; i: number; mode: ChartMode; onPick: () => void }) {
  const price = useTween(q.price);
  const up = (q.changePct ?? 0) >= 0;
  const pct = q.changePct === null ? '—' : `${up ? '▲' : '▼'} ${Math.abs(q.changePct).toFixed(2)}%`;
  return (
    <li className="pf-quote is-pickable" data-dir={up ? 'up' : 'down'} style={{ ['--i' as string]: i }} tabIndex={0} role="button" aria-label={`Show the ${q.name} chart`} onClick={onPick} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(); } }}>
      <span className="pf-quote__id"><b>{q.symbol}</b><span>{q.name}</span></span>
      <Chart series={q.series} mode={mode} label={`${q.name} ${q.kind === 'crypto' ? 'last 7 days' : 'today'}`} />
      <span className="pf-quote__num"><b>{money(price)}</b><span>{pct}</span></span>
    </li>
  );
}

export function MarketsWidget({ size }: { readonly size: WidgetSize }) {
  const [tab, setTab] = useKeptChoice<Market>('skimpcode.feeds.markets.market', 'crypto', ['crypto', 'stocks']);
  const [mode, setMode] = useKeptChoice<ChartStyle>('skimpcode.feeds.markets.chart', 'area', ['area', 'line', 'bars']);
  const [leadSym, setLeadSym] = useState<string | null>(null);
  const b = bridge();
  const feed = useFeed<Markets>(b ? (force) => b.markets(force) : null, 'markets', 60_000);
  const list = feed.value ? feed.value[tab] : [];
  const lead = list.find((q) => q.symbol === leadSym) ?? list[0];
  const preview = usePreview();
  const leadPrice = useTween(lead?.price ?? 0);
  if (preview) return <WidgetPreview text={!lead} value={lead ? money(lead.price) : feed.error ? 'Unavailable' : feed.value ? 'No prices' : 'Loading…'}
    detail={lead ? lead.symbol + (lead.changePct == null ? '' : ' · ' + lead.changePct.toFixed(2) + '%') : undefined} />;
  return (
    <section className="home-panel home-panel--widget pf pf-markets" aria-label="Markets">
      <header className="home-panel__head pf-head">
        <h2 className="home-panel__title">Markets</h2>
        <Pills label="Market" value={tab} onChange={setTab} options={[{ id: 'crypto', name: 'Crypto' }, { id: 'stocks', name: 'Stocks' }]} />
        {size !== 'sm' ? <Pills label="Chart style" value={mode} onChange={setMode} options={[{ id: 'area', name: 'Area' }, { id: 'line', name: 'Line' }, { id: 'bars', name: 'Bars' }]} /> : null}
      </header>
      {feed.error ? <WidgetEmpty ghost="area" tone="unavailable" title="Prices are unavailable" body={feed.error} action={{ label: 'Try again', onClick: feed.refresh }} compact />
        : !feed.value ? <Skeleton rows={4} />
        : !list.length ? <WidgetEmpty ghost="area" tone="unavailable" title={`No ${tab} prices right now`} body="SkimpCode will try again in a minute." compact />
        : (
          <>
            {size !== 'sm' && lead ? (
              <div className="pf-lead" data-dir={(lead.changePct ?? 0) >= 0 ? 'up' : 'down'}>
                <div className="pf-lead__head">
                  <span>{lead.name}</span>
                  <b>{money(leadPrice)}</b>
                  <span>{lead.changePct === null ? '' : `${lead.changePct >= 0 ? '▲' : '▼'} ${Math.abs(lead.changePct).toFixed(2)}% ${lead.kind === 'crypto' ? '24h' : 'today'}`}</span>
                </div>
                <Chart big series={lead.series} mode={mode} label={`${lead.name} price chart`} />
              </div>
            ) : null}
            <ul className="pf-quotes">{(size !== 'sm' ? list.filter((q) => q !== lead) : list.slice(0, 4)).map((q, i) => <QuoteRow key={q.symbol} q={q} i={i} mode={mode} onPick={() => setLeadSym(q.symbol)} />)}</ul>
            <p className="pf-fine">{tab === 'crypto' ? 'CoinGecko · 7-day charts' : 'Delayed quotes · today'} · tap a row for its chart · updates every minute</p>
          </>
        )}
    </section>
  );
}
