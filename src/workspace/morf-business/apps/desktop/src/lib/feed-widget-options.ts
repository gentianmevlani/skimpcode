/**
 * How each integration widget on Home is set up: its range, filter, which parts it shows and
 * how often it refreshes. Kept in localStorage beside the layout; anything unreadable falls
 * back to the default, field by field.
 */
import { FEED_FILTERS, normalizeFeedOptions, type FeedId, type FeedRange } from '../../shared/integration-feeds';

export type ChartStyle = 'area' | 'bars';

export interface FeedWidgetOptions {
  readonly range: FeedRange;
  readonly filter: string;
  /** PostHog: which dashboard ('' for the one opened most recently, `events` for the event view). */
  readonly view: string;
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

const KEY = 'wholestack.home.feed-options.v1';

export function normalizeWidgetOptions(id: FeedId, raw: unknown): FeedWidgetOptions {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const d = DEFAULT_FEED_OPTIONS;
  const feed = normalizeFeedOptions(id, { range: r.range ?? d.range, filter: FEED_FILTERS[id] ? r.filter : '', view: r.view });
  const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);
  return {
    ...feed,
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
    const raw = store()?.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Where one card's options are kept: the feed's own key, or `posthog#2` for a second card of the same tool showing another
 * project (owner, 2026-11-11: "Supporting intentional separate instances when their contexts differ").
 */
export const optionsKey = (id: FeedId, instance?: string | null): string => (instance ? `${id}#${instance}` : id);

/**
 * The defaults the owner chose for a connected app (src/connections: "choose defaults", owner 2026-11-11), which a card
 * with no options of its own starts from. Set by the connections layer; null when none were chosen.
 */
let defaultsSource: (id: FeedId) => Partial<Pick<FeedWidgetOptions, 'range' | 'view'>> | null = () => null;
export function setFeedDefaultsSource(source: typeof defaultsSource): void { defaultsSource = source; }

/** A second card starts from the first card's options, then keeps its own; a first card from the chosen defaults. */
export function loadWidgetOptions(id: FeedId, instance?: string | null): FeedWidgetOptions {
  const all = readAll();
  return normalizeWidgetOptions(id, all[optionsKey(id, instance)] ?? all[id] ?? defaultsSource(id) ?? undefined);
}

/** Every card whose options were saved (`posthog`, `posthog#2`), for a workspace to remember which project each shows. */
export const savedOptionKeys = (): string[] => Object.keys(readAll());

/** Fired when a widget's options change from anywhere: its own settings, or Morf (widget-runtime/feeds.ts). */
export const FEED_OPTIONS_CHANGED = 'morf:feed-options-changed';

/** The event's detail is the options key (`posthog`, or `posthog#2` for a second card). */
export function saveWidgetOptions(id: FeedId, options: FeedWidgetOptions, instance?: string | null): void {
  const key = optionsKey(id, instance);
  try {
    store()?.setItem(KEY, JSON.stringify({ ...readAll(), [key]: options }));
  } catch {
    // Storage full or blocked: the options still hold for this session.
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(FEED_OPTIONS_CHANGED, { detail: key }));
}
