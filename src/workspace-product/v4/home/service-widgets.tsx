/**
 * Home's service widgets in WholeStack (Omega)'s look: the service's brand tile, its numbers, a chart read by pointing at
 * it, the latest rows with status and age, and a gear for range, parts, rows and refresh. Ported from wholestack-core
 * apps/desktop/src/components/home-widgets/IntegrationWidgets.tsx (+ WidgetEmpty.tsx, lib/feed-widget-options.ts).
 * Data comes from SkimpCode's feed readers in main (electron/feeds); a key is entered in the widget itself.
 */
import { usePreview, WidgetPreview } from './WidgetPreview';
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { FEED_FILTERS, FEED_RANGES, isSnapshotFeed, normalizeFeedOptions, type FeedData, type FeedMetric, type FeedOptions, type FeedSeries, type FeedTone } from '../../../../shared/feeds/integration-feeds';
import { getIntegration } from '../../../../shared/feeds/integrations';
import { BRAND_MARKS } from '../../../../shared/feeds/integration-logos';
import { errText } from '../model';
import { islxDesktop, type FeedCatalogEntry, type FeedId, type FeedResult } from '../desktop';
import type { WidgetSize } from './draggable-widget-grid';
import './service-widgets.css';

/** What a size has room for before the owner's own choices narrow it further. */
const ROOM: Readonly<Record<WidgetSize, { metrics: number; chart: boolean; rows: number }>> = {
  sm: { metrics: 2, chart: false, rows: 0 },
  wide: { metrics: 4, chart: true, rows: 0 },
  tall: { metrics: 2, chart: true, rows: 6 },
  lg: { metrics: 4, chart: true, rows: 6 },
  xl: { metrics: 5, chart: true, rows: 12 },
};

// ── Formatting ───────────────────────────────────────────────────────────────

export function formatValue(value: number | null, format: FeedMetric['format'], currency?: string): string {
  if (value === null) return '—';
  if (format === 'percent') return `${value.toFixed(value >= 99.95 || value === 0 ? 0 : 1)}%`;
  if (format === 'money') {
    try {
      return new Intl.NumberFormat(undefined, { style: 'currency', currency: currency || 'USD', notation: value >= 100_000 ? 'compact' : 'standard', maximumFractionDigits: value >= 1000 ? 0 : 2 }).format(value);
    } catch {
      return value.toFixed(2);
    }
  }
  return new Intl.NumberFormat(undefined, { notation: value >= 100_000 ? 'compact' : 'standard', maximumFractionDigits: 1 }).format(value);
}

export function relTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '';
  const s = Math.round((now - Date.parse(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

const toneClass = (t?: FeedTone) => (t ? `is-${t}` : '');

// ── Per-widget options (kept beside the layout) ──────────────────────────────

export type ChartStyle = 'area' | 'bars';

export interface FeedWidgetOptions extends FeedOptions {
  readonly showMetrics: boolean;
  readonly showChart: boolean;
  readonly showList: boolean;
  /** Metric keys the owner turned off. */
  readonly hiddenMetrics: readonly string[];
  readonly rows: number;
  readonly chart: ChartStyle;
  /** Seconds between refreshes; 0 is manual only. */
  readonly refreshSec: number;
}

export const ROW_CHOICES = [3, 5, 8, 12, 25] as const;
export const REFRESH_CHOICES = [0, 60, 300, 900] as const;

export const DEFAULT_FEED_OPTIONS: FeedWidgetOptions = Object.freeze({
  range: '7d',
  filter: '',
  view: '',
  showMetrics: true,
  showChart: true,
  showList: true,
  hiddenMetrics: [],
  rows: 5,
  chart: 'area',
  refreshSec: 300,
});

const OPTIONS_KEY = 'islx.v4.home.feed-options.v1';

/** Anything unreadable falls back to the default, field by field. */
export function normalizeWidgetOptions(id: FeedId, raw: unknown): FeedWidgetOptions {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const d = DEFAULT_FEED_OPTIONS;
  const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);
  return {
    ...normalizeFeedOptions(id, { range: r.range ?? d.range, filter: r.filter, view: r.view }),
    showMetrics: bool(r.showMetrics, d.showMetrics),
    showChart: bool(r.showChart, d.showChart),
    showList: bool(r.showList, d.showList),
    hiddenMetrics: Array.isArray(r.hiddenMetrics) ? r.hiddenMetrics.filter((k): k is string => typeof k === 'string').slice(0, 20) : [],
    rows: (ROW_CHOICES as readonly unknown[]).includes(r.rows) ? (r.rows as number) : d.rows,
    chart: r.chart === 'bars' ? 'bars' : 'area',
    refreshSec: (REFRESH_CHOICES as readonly unknown[]).includes(r.refreshSec) ? (r.refreshSec as number) : d.refreshSec,
  };
}

function store(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

function readAll(): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(store()?.getItem(OPTIONS_KEY) ?? '{}');
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function loadWidgetOptions(id: FeedId): FeedWidgetOptions {
  const saved = readAll()[id];
  // Before the gear, a widget kept only its range and PostHog dashboard, each under its own key.
  return normalizeWidgetOptions(id, saved ?? { range: store()?.getItem(`islx.v4.home.feed-range.${id}`), view: store()?.getItem(`islx.v4.home.feed-view.${id}`) });
}

export function saveWidgetOptions(id: FeedId, options: FeedWidgetOptions): void {
  try {
    store()?.setItem(OPTIONS_KEY, JSON.stringify({ ...readAll(), [id]: options }));
  } catch {
    // Storage full or blocked: the options still hold for this session.
  }
}

// ── Data ─────────────────────────────────────────────────────────────────────

let catalogCache: Promise<FeedCatalogEntry[]> | null = null;
const catalogListeners = new Set<(c: FeedCatalogEntry[]) => void>();

/** One catalog read shared by every service widget; connect/disconnect pushes the new one to all of them. */
export function useFeedCatalog(): [FeedCatalogEntry[] | null, (next: FeedCatalogEntry[]) => void] {
  const [catalog, setCatalog] = useState<FeedCatalogEntry[] | null>(null);
  useEffect(() => {
    const desk = islxDesktop();
    if (!desk?.feedsCatalog) return;
    catalogCache ??= desk.feedsCatalog().catch((e: unknown) => {
      catalogCache = null;
      throw e;
    });
    let live = true;
    void catalogCache.then((c) => live && setCatalog(c), () => live && setCatalog([]));
    catalogListeners.add(setCatalog);
    return () => {
      live = false;
      catalogListeners.delete(setCatalog);
    };
  }, []);
  const publish = (next: FeedCatalogEntry[]) => {
    catalogCache = Promise.resolve(next);
    catalogListeners.forEach((l) => l(next));
  };
  return [catalog, publish];
}

/** `options` must keep its identity between renders (useMemo); a new value reads afresh. */
function useFeed(id: FeedId, connected: boolean, options: FeedOptions, refreshSec: number) {
  const [result, setResult] = useState<FeedResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => setResult(null), [id, options]);
  useEffect(() => {
    const read = islxDesktop()?.feedsRead;
    if (!connected || !read) return;
    let live = true;
    const go = (force: boolean) => {
      setBusy(true);
      void read(id, options, force)
        .then((r) => live && setResult(r), (e: unknown) => live && setResult({ ok: false, id, reason: 'error', message: errText(e) }))
        .finally(() => live && setBusy(false));
    };
    go(tick > 0);
    const t = refreshSec ? window.setInterval(() => document.visibilityState === 'visible' && go(false), refreshSec * 1000) : 0;
    return () => {
      live = false;
      window.clearInterval(t);
    };
  }, [id, connected, options, refreshSec, tick]);
  return { result, busy, refresh: () => setTick((n) => n + 1) };
}

const open = (id: FeedId, url?: string) => {
  if (url) void islxDesktop()?.feedsOpen?.(id, url).catch(() => undefined);
};

// ── Pieces ───────────────────────────────────────────────────────────────────

/** The service's mark, white on its brand colour. Decorative: the name sits beside it. */
export function BrandTile({ id, size = 16 }: { id: FeedId; size?: number }) {
  const { logo } = getIntegration(id);
  const mark = BRAND_MARKS[id];
  return (
    <span className="iw-mark" data-service-logo={id} style={{ width: size, height: size, background: logo.color, fontSize: size * 0.5 }} aria-hidden="true">
      {mark ? (
        <svg viewBox={mark.viewBox} width={size * 0.66} height={size * 0.66} fill="#fff">
          {mark.paths.map((path, i) => <path key={i} d={path.d} fillRule={path.fillRule} clipRule={path.fillRule} />)}
        </svg>
      ) : logo.svgPath ? (
        <svg viewBox="0 0 24 24" width={size * 0.66} height={size * 0.66}>
          <path d={logo.svgPath} fill="#fff" />
        </svg>
      ) : (
        logo.mark
      )}
    </span>
  );
}

function Spark({ series, style, height = 64, compact = false }: { series: FeedSeries; style: ChartStyle; height?: number; compact?: boolean }) {
  const [hover, setHover] = useState<number | null>(null);
  const pts = series.points;
  const max = Math.max(1, ...pts.map((p) => p.v));
  const W = 300;
  const H = height;
  const x = (i: number) => (pts.length <= 1 ? W / 2 : (i / (pts.length - 1)) * W);
  const y = (v: number) => H - 2 - (v / max) * (H - 6);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
  const when = (t: number) => new Date(t).toLocaleString(undefined, series.bucket === 'hour' ? { hour: 'numeric' } : { month: 'short', day: 'numeric' });
  const total = pts.reduce((s, p) => s + p.v, 0);
  const h = hover === null ? null : pts[hover];
  return (
    <div className={`iw-chart ${compact ? 'is-compact' : ''}`}>
      {compact ? null : (
        <div className="iw-chart__label">
          <span>{h ? when(h.t) : `${series.label}, ${series.bucket === 'hour' ? 'by hour' : 'by day'}`}</span>
          <strong>{formatValue(h ? h.v : total, series.format, series.currency)}</strong>
        </div>
      )}
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="iw-chart__svg"
        style={{ height: H }}
        role="img"
        aria-label={`${series.label}: ${formatValue(total, series.format, series.currency)} in total`}
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setHover(Math.max(0, Math.min(pts.length - 1, Math.round(((e.clientX - r.left) / r.width) * (pts.length - 1)))));
        }}
        onPointerLeave={() => setHover(null)}
      >
        {style === 'bars' ? (
          pts.map((p, i) => {
            const bw = W / pts.length;
            return <rect key={p.t} x={i * bw + bw * 0.15} y={y(p.v)} width={bw * 0.7} height={H - y(p.v)} rx={1.5} className={`iw-chart__bar ${hover === i ? 'is-hover' : ''}`} />;
          })
        ) : (
          <>
            <path d={`${line} L${W},${H} L0,${H} Z`} className="iw-chart__fill" />
            <path d={line} className="iw-chart__line" vectorEffect="non-scaling-stroke" />
            {hover !== null && h ? <line x1={x(hover)} x2={x(hover)} y1={0} y2={H} className="iw-chart__cursor" vectorEffect="non-scaling-stroke" /> : null}
          </>
        )}
      </svg>
    </div>
  );
}

type GhostKind = 'area' | 'cloud' | 'tiles';

/** The empty and unavailable state: a faint outline of what the widget will hold, why it is empty, and at most one action. */
export function WidgetEmpty({ ghost, illustration, title, body, action, tone = 'empty', compact = false }: {
  ghost: GhostKind;
  illustration?: ReactNode;
  title: string;
  body?: ReactNode;
  action?: { label: string; onClick: () => void };
  tone?: 'empty' | 'unavailable';
  compact?: boolean;
}) {
  return (
    <div className={`wempty is-${tone} ${compact ? 'is-compact' : ''}`}>
      {illustration ?? <Ghost kind={ghost} />}
      <div className="wempty__copy">
        <strong>{title}</strong>
        {body ? <span>{body}</span> : null}
        {action ? (
          <button type="button" className="wempty__action" onClick={action.onClick}>
            {action.label}
            <span aria-hidden="true">→</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}

function Ghost({ kind }: { kind: GhostKind }) {
  const common = { className: `wempty__ghost wempty__ghost--${kind}`, 'aria-hidden': true } as const;
  if (kind === 'area') {
    return (
      <svg viewBox="0 0 120 40" preserveAspectRatio="none" {...common}>
        <path d="M0,34 C14,32 20,24 34,25 C48,26 54,14 68,15 C82,16 88,8 102,9 C110,9.5 116,6 120,5 L120,40 L0,40 Z" className="wempty__fill" />
        <path d="M0,34 C14,32 20,24 34,25 C48,26 54,14 68,15 C82,16 88,8 102,9 C110,9.5 116,6 120,5" vectorEffect="non-scaling-stroke" />
      </svg>
    );
  }
  if (kind === 'tiles') {
    return (
      <svg viewBox="0 0 88 26" {...common}>
        {[0, 31, 62].map((x) => <rect key={x} x={x + 1} y="1" width="24" height="24" rx="7" vectorEffect="non-scaling-stroke" />)}
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 40 28" {...common}>
      <path d="M11,24 C5.5,24 3,20.5 3,17 C3,13 6.5,10.5 10,11 C11,6.5 15,3.5 19.5,3.5 C25,3.5 28.5,7.5 29,12 C33.5,12 37,15 37,18.5 C37,21.5 34.5,24 31,24 Z" vectorEffect="non-scaling-stroke" />
      <path d="M14,17 L26,17" className="wempty__faint" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

const Skeleton = ({ h, w = '100%' }: { h: number; w?: string }) => <span className="hc-skel" style={{ height: h, width: w }} aria-hidden="true" />;

// ── Settings (replaces the body while open) ──────────────────────────────────

function FeedSettings({ id, name, options, metrics, views, onChange, onClose, onDisconnect }: {
  id: FeedId;
  name: string;
  options: FeedWidgetOptions;
  metrics: readonly FeedMetric[];
  views?: FeedData['views'];
  onChange: (o: FeedWidgetOptions) => void;
  onClose: () => void;
  onDisconnect: () => void;
}) {
  const root = useRef<HTMLDivElement | null>(null);
  const spec = FEED_FILTERS[id];
  const [filter, setFilter] = useState(options.filter);
  const filterOk = !spec || new RegExp(spec.pattern).test(filter.trim());
  useEffect(() => {
    const close = (e: PointerEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !root.current?.contains(e.target as Node) && !(e.target as Element)?.closest?.('[data-iw-gear]')) onClose();
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', close);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', close);
    };
  }, [onClose]);
  const set = (patch: Partial<FeedWidgetOptions>) => onChange({ ...options, ...patch });
  const seg = <T extends string | number>(label: string, value: T, choices: readonly { value: T; label: string }[], pick: (v: T) => void) => (
    <div className="iw-set__row">
      <span className="iw-set__label">{label}</span>
      <div className="iw-seg" role="group" aria-label={label}>
        {choices.map((c) => (
          <button key={String(c.value)} type="button" aria-pressed={c.value === value} onClick={() => pick(c.value)}>{c.label}</button>
        ))}
      </div>
    </div>
  );
  const toggle = (label: string, on: boolean, flip: () => void) => (
    <button key={label} type="button" className="iw-chip" aria-pressed={on} onClick={flip}>{label}</button>
  );
  return (
    <div className="iw-set" ref={root} role="dialog" aria-label={`${name} widget settings`}>
      {views?.length ? (
        <div className="iw-set__row">
          <label className="iw-set__label" htmlFor={`iw-view-${id}`}>Dashboard</label>
          <div className="iw-set__field">
            {/* A new view brings new numbers: the per-metric switches of the old one no longer apply. */}
            <select id={`iw-view-${id}`} value={options.view} onChange={(e) => set({ view: e.target.value, hiddenMetrics: [] })}>
              <option value="">Most recently opened</option>
              {views.map((v) => <option key={v.value} value={v.value}>{v.label}</option>)}
            </select>
          </div>
        </div>
      ) : null}
      {!isSnapshotFeed(id) ? seg('Range', options.range, FEED_RANGES.map((r) => ({ value: r, label: r })), (range) => set({ range })) : <p className="iw-quiet">Current provider snapshot</p>}
      {spec ? (
        spec.choices ? (
          seg(spec.label, options.filter, spec.choices, (f) => set({ filter: f }))
        ) : (
          <form className="iw-set__row" onSubmit={(e) => { e.preventDefault(); if (filterOk) set({ filter: filter.trim() }); }}>
            <label className="iw-set__label" htmlFor={`iw-filter-${id}`}>{spec.label}</label>
            <div className="iw-set__field">
              <input id={`iw-filter-${id}`} value={filter} placeholder={spec.placeholder} aria-invalid={!filterOk} onChange={(e) => setFilter(e.target.value)} onBlur={() => filterOk && set({ filter: filter.trim() })} />
              <small>{filterOk ? spec.help : 'Letters, numbers and simple punctuation only.'}</small>
            </div>
          </form>
        )
      ) : null}
      <div className="iw-set__row">
        <span className="iw-set__label">Show</span>
        <div className="iw-chips">
          {toggle('Numbers', options.showMetrics, () => set({ showMetrics: !options.showMetrics }))}
          {!isSnapshotFeed(id) ? toggle('Chart', options.showChart, () => set({ showChart: !options.showChart })) : null}
          {toggle('List', options.showList, () => set({ showList: !options.showList }))}
        </div>
      </div>
      {metrics.length ? (
        <div className="iw-set__row">
          <span className="iw-set__label">Numbers</span>
          <div className="iw-chips">
            {metrics.map((m) => {
              const hidden = options.hiddenMetrics.includes(m.key);
              return toggle(m.label, !hidden, () => set({ hiddenMetrics: hidden ? options.hiddenMetrics.filter((k) => k !== m.key) : [...options.hiddenMetrics, m.key] }));
            })}
          </div>
        </div>
      ) : null}
      {!isSnapshotFeed(id) ? seg('Chart', options.chart, [{ value: 'area', label: 'Area' }, { value: 'bars', label: 'Bars' }] as const, (chart) => set({ chart })) : null}
      {seg('Rows', options.rows, ROW_CHOICES.map((n) => ({ value: n, label: String(n) })), (rows) => set({ rows }))}
      {seg('Refresh', options.refreshSec, REFRESH_CHOICES.map((s) => ({ value: s, label: s === 0 ? 'Manual' : `${s / 60} min` })), (refreshSec) => set({ refreshSec }))}
      <div className="iw-set__foot">
        <button type="button" className="iw-link" onClick={() => onChange({ ...DEFAULT_FEED_OPTIONS })}>Reset</button>
        <button type="button" className="iw-link" onClick={onDisconnect}>Disconnect {name}</button>
      </div>
    </div>
  );
}

/** The key form, in the widget: keys go to the Keychain through main and are never read back. */
export function KeyForm({ entry, note, onDone, onCancel }: { entry: FeedCatalogEntry; note: string | null; onDone: (c: FeedCatalogEntry[]) => void; onCancel?: () => void }) {
  const desk = islxDesktop();
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(entry.fields.map((f) => [f.key, f.secret ? '' : f.defaultValue ?? ''])));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      onDone(await desk!.feedsConnect!(entry.id, values));
    } catch (err) {
      setError(errText(err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    } finally {
      setBusy(false);
    }
  };
  const ready = entry.fields.every((f) => f.optional || values[f.key]?.trim());
  return (
    <form className="iw-key" onSubmit={(e) => void submit(e)}>
      <p className="iw-quiet">{note ?? `${entry.description}. Keys stay in your Keychain; SkimpCode only reads.`}</p>
      {entry.fields.map((f) => (
        <label key={f.key} className="iw-set__field">
          <small>{f.label}</small>
          <input type={f.secret ? 'password' : 'text'} value={values[f.key] ?? ''} placeholder={f.placeholder ?? f.label} title={f.help} autoComplete="off" onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))} />
        </label>
      ))}
      <div className="iw-key__row">
        <button type="submit" className="iw-key__go" disabled={!ready || busy}>{busy ? 'Connecting…' : 'Connect'}</button>
        {entry.connectUrl ? <button type="button" className="iw-link" onClick={() => open(entry.id, entry.connectUrl ?? undefined)}>Get a key →</button> : null}
        {onCancel ? <button type="button" className="iw-link" onClick={onCancel}>Cancel</button> : null}
      </div>
      {error ? <p className="iw-key__error" role="alert">{error}</p> : null}
    </form>
  );
}

// ── One service ──────────────────────────────────────────────────────────────

export function FeedWidget({ id, size }: { id: FeedId; size: WidgetSize }) {
  const desk = islxDesktop();
  const [catalog, publish] = useFeedCatalog();
  const entry = catalog?.find((c) => c.id === id) ?? null;
  const name = entry?.name ?? getIntegration(id).name;
  const [options, setOptions] = useState<FeedWidgetOptions>(() => loadWidgetOptions(id));
  const [setting, setSetting] = useState(false);
  const [keying, setKeying] = useState(false);
  const feedOptions = useMemo(() => ({ range: options.range, filter: options.filter, view: options.view }), [options.range, options.filter, options.view]);
  const connected = Boolean(entry?.connected);
  const { result, busy, refresh } = useFeed(id, connected, feedOptions, options.refreshSec);
  const update = (o: FeedWidgetOptions) => {
    setOptions(o);
    saveWidgetOptions(id, o);
  };
  const data: FeedData | null = result?.ok ? result : null;
  const room = ROOM[size];
  const metrics = data && options.showMetrics ? data.metrics.filter((m) => !options.hiddenMetrics.includes(m.key)).slice(0, room.metrics) : [];
  const series = options.showChart ? data?.series : null;
  const showChart = series && series.points.length > 1 && (room.chart || !metrics.length);
  // A list-only feed still has something to show in a short card.
  const rowLimit = room.rows || (metrics.length || showChart ? 0 : 3);
  const rows = data && options.showList ? data.items.slice(0, Math.min(options.rows, rowLimit)) : [];
  const brand = (px: number) => <span className="iw-empty-brand"><BrandTile id={id} size={px} /></span>;
  const lost = result && !result.ok && (result.reason === 'disconnected' || result.reason === 'auth' || result.reason === 'scope') ? result : null;

  if (usePreview()) {
    const [metric, ...others] = metrics;
    const latest = series?.points.at(-1);
    const value = !desk?.feedsCatalog ? 'Desktop required' : !catalog || (connected && !result) ? 'Loading…'
      : !connected || lost ? 'Connect' : !data ? 'Unavailable'
      : metric ? formatValue(metric.value, metric.format, metric.currency)
      : series && latest ? formatValue(latest.v, series.format, series.currency) : rows[0]?.title || 'No activity';
    return <WidgetPreview value={value} text={!metric && !latest} mark={<BrandTile id={id} size={22} />}
      detail={metric?.label ?? (latest ? series?.label : rows[0]?.subtitle)}
      readings={others.map(m => ({ label: m.label, value: formatValue(m.value, m.format, m.currency) }))} />;
  }
  let body: ReactNode;
  if (!desk?.feedsCatalog) {
    body = <WidgetEmpty ghost="cloud" illustration={brand(64)} compact={size === 'sm'} title="Needs the desktop app" body="Service widgets read your accounts from the SkimpCode desktop app." />;
  } else if (!catalog || (connected && !result && !keying)) {
    body = (
      <div className="home-skel-rows" aria-busy="true" aria-label="Reading">
        <Skeleton h={28} w="60%" />
        <Skeleton h={14} />
        <Skeleton h={14} w="80%" />
      </div>
    );
  } else if (!entry) {
    body = <WidgetEmpty ghost="cloud" compact={size === 'sm'} title="Unknown service" />;
  } else if (keying) {
    body = <KeyForm entry={entry} note={lost?.message ?? null} onDone={(c) => { publish(c); setKeying(false); refresh(); }} onCancel={() => setKeying(false)} />;
  } else if (!connected || lost?.reason === 'disconnected') {
    body = <WidgetEmpty ghost="area" illustration={brand(64)} compact={size === 'sm'} title={`Connect ${name}`} body="Connect your account to see its live summary here. Keys stay in your Keychain; SkimpCode only reads." action={{ label: `Connect ${name}`, onClick: () => setKeying(true) }} />;
  } else if (result && !result.ok) {
    body = (
      <WidgetEmpty
        ghost="cloud"
        illustration={brand(64)}
        tone="unavailable"
        compact={size === 'sm'}
        title={result.reason === 'auth' ? 'Key rejected' : result.reason === 'scope' ? 'Missing access' : result.reason === 'rate' ? 'Rate limited' : 'Out of reach'}
        body={result.message}
        action={lost ? { label: 'Enter a new key', onClick: () => setKeying(true) } : { label: 'Try again', onClick: refresh }}
      />
    );
  } else {
    body = (
      <>
        <div className="iw-quick-actions" aria-label={`${name} controls`}>
          {!isSnapshotFeed(id) ? FEED_RANGES.map((range) => <button key={range} type="button" aria-pressed={options.range === range} onClick={() => update({ ...options, range })}>{range}</button>) : null}
          {data?.views?.length ? (
            <select aria-label={`${name} view`} value={options.view} onChange={(e) => update({ ...options, view: e.target.value, hiddenMetrics: [] })}>
              <option value="">Recent view</option>
              {data.views.map((view) => <option key={view.value} value={view.value}>{view.label}</option>)}
            </select>
          ) : null}
          <button type="button" onClick={() => setSetting(true)}>Customize</button>
        </div>
        {data?.partial ? <p className="wpartial"><i aria-hidden="true" />{data.partial}</p> : null}
        {metrics.length ? (
          <div className={`iw-metrics iw-metrics--${Math.min(metrics.length, 5)}`}>
            {metrics.map((m) => (
              <div key={m.key} className={`iw-metric ${toneClass(m.value ? m.tone : undefined)}`}>
                <span className="iw-metric__label">{m.label}</span>
                <strong className="iw-metric__value">{formatValue(m.value, m.format, m.currency)}</strong>
                {m.note ? <span className="iw-metric__note">{m.note}</span> : null}
              </div>
            ))}
          </div>
        ) : null}
        {showChart && data?.series ? <Spark series={data.series} style={id === 'posthog' && options.chart === 'area' ? 'bars' : options.chart} height={size === 'wide' ? 44 : 64} /> : null}
        {rows.length ? (
          <div className="iw-list">
            <span className="iw-list__head">{data?.itemsLabel}</span>
            <ul>
              {rows.map((it) => (
                <li key={it.id}>
                  <button type="button" className="iw-row" disabled={!it.url} onClick={() => open(id, it.url)} title={it.url ? `Open in ${name}` : undefined}>
                    <span className="iw-row__main">
                      <span className="iw-row__title">{it.title}</span>
                      {it.subtitle ? <span className="iw-row__sub">{it.subtitle}</span> : null}
                    </span>
                    <span className="iw-row__side">
                      {it.value ? <span className="iw-row__value">{it.value}</span> : null}
                      {it.badge ? <span className={`iw-badge ${toneClass(it.tone)}`}>{it.badge}</span> : null}
                      {it.at ? <span className="iw-row__at">{relTime(it.at)}</span> : null}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : data && options.showList && rowLimit && data.items.length === 0 ? (
          <p className="iw-quiet">{isSnapshotFeed(id) ? 'No resources returned by this account.' : `Nothing in the last ${options.range}.`}</p>
        ) : null}
      </>
    );
  }

  const stamp = data?.fetchedAt ?? null;
  return (
    <section className={`home-panel home-panel--widget iw iw--${size} iw--${id}`} aria-label={name}>
      <header className="home-panel__head iw-head">
        <h2 className="home-panel__title">
          <BrandTile id={id} />
          {name}
          {data?.account ? <span className="iw-head__account">{data.account}</span> : null}
        </h2>
        {connected ? (
          <div className="iw-head__tools">
            <span className="iw-head__range">{isSnapshotFeed(id) ? 'Current' : options.range}{options.filter ? ` · ${options.filter}` : ''}</span>
            <button type="button" className={`iw-icon ${busy && result ? 'is-spinning' : ''}`} onClick={refresh} aria-label={`Refresh ${name}`} title={stamp ? `Updated ${relTime(stamp)}` : 'Refresh'}>↻</button>
            <button type="button" data-iw-gear className="iw-icon" aria-haspopup="dialog" aria-expanded={setting} onClick={() => setSetting((s) => !s)} aria-label={`Set up the ${name} widget`} title="Set up this widget">⚙</button>
            {data ? <button type="button" className="home-panel__action" onClick={() => open(id, data.dashboardUrl)}>Open →</button> : null}
          </div>
        ) : null}
      </header>
      <div className="iw-body">
        {setting && connected ? (
          <FeedSettings
            id={id}
            name={name}
            options={options}
            metrics={data?.metrics ?? []}
            views={data?.views}
            onChange={update}
            onClose={() => setSetting(false)}
            onDisconnect={() => { setSetting(false); void desk?.feedsDisconnect?.(id).then(publish); }}
          />
        ) : body}
      </div>
      {data?.sample && !setting ? <span className="iw-stamp">Sample data</span> : stamp && size !== 'sm' && !setting ? <span className="iw-stamp">Updated {relTime(stamp)}</span> : null}
    </section>
  );
}

// ── Stack pulse ──────────────────────────────────────────────────────────────

function PulseRow({ entry }: { entry: FeedCatalogEntry }) {
  const options = useMemo(() => loadWidgetOptions(entry.id), [entry.id]);
  const feedOptions = useMemo(() => ({ range: options.range, filter: options.filter, view: options.view }), [options]);
  const { result } = useFeed(entry.id, true, feedOptions, options.refreshSec);
  const data = result?.ok ? result : null;
  const lead = data?.metrics.find((m) => !options.hiddenMetrics.includes(m.key) && m.value !== null);
  const alert = data?.metrics.find((m) => m.tone === 'bad' && m.value);
  return (
    <li>
      <button type="button" className="iw-pulse__row" disabled={!data} onClick={() => open(entry.id, data?.dashboardUrl)}>
        <BrandTile id={entry.id} size={18} />
        <span className="iw-pulse__name">
          {entry.name}
          <small>{!result ? 'Reading…' : data ? `${lead?.label ?? ''} · ${isSnapshotFeed(entry.id) ? 'current' : options.range}` : result.ok ? '' : result.message}</small>
        </span>
        {data?.series && data.series.points.length > 1 ? <Spark series={data.series} style="area" height={22} compact /> : <span />}
        <span className="iw-pulse__value">
          {lead ? formatValue(lead.value, lead.format, lead.currency) : '—'}
          {alert ? <small className="is-bad">{formatValue(alert.value, alert.format, alert.currency)} {alert.label.toLowerCase()}</small> : null}
        </span>
      </button>
    </li>
  );
}

/** One headline number per connected service. */
export function StackPulseWidget({ size }: { size: WidgetSize }) {
  const [catalog] = useFeedCatalog();
  const connected = (catalog ?? []).filter((c) => c.connected);
  if (usePreview()) return <WidgetPreview value={catalog ? connected.length : islxDesktop()?.feedsCatalog ? 'Loading…' : 'Desktop required'} detail={catalog ? 'Connected services' : undefined} />;
  return (
    <section className={`home-panel home-panel--widget iw iw-pulse iw--${size}`} aria-label="Stack pulse">
      <header className="home-panel__head">
        <h2 className="home-panel__title">Stack pulse</h2>
      </header>
      {!islxDesktop()?.feedsCatalog ? (
        <WidgetEmpty ghost="tiles" compact={size === 'sm'} title="Needs the desktop app" body="Service widgets read your accounts from the SkimpCode desktop app." />
      ) : !catalog ? (
        <div className="home-skel-rows" aria-busy="true">
          <Skeleton h={14} />
          <Skeleton h={14} w="70%" />
        </div>
      ) : connected.length === 0 ? (
        <WidgetEmpty ghost="tiles" compact={size === 'sm'} title="No services connected" body="Add a service widget from Customize and connect it there; each service’s headline number lands here." />
      ) : (
        <ul className="iw-pulse__list">
          {connected.map((c) => <PulseRow key={c.id} entry={c} />)}
        </ul>
      )}
    </section>
  );
}
