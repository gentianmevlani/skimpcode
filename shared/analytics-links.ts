/** Home › Analytics: which package, site or domain belongs to a project, and the headline figures across every source. */
import type { FeedData, FeedId, FeedPoint, FeedSeries, PulseApp } from './feeds/integration-feeds.js';

export const ANALYTICS_IDS = ['pulse', 'stripe', 'posthog', 'cloudflare', 'gsc', 'bing', 'npm', 'pypi', 'openvsx', 'vsmarketplace'] as const satisfies readonly FeedId[];
export type AnalyticsId = (typeof ANALYTICS_IDS)[number];
export type View = { readonly value: string; readonly label: string };

const plain = (s: string) => s.toLowerCase().replace(/\.(com|dev|net|io|app|org|ai|co)$/, '').replace(/[^a-z0-9]/g, '');

/** The one view that carries the project's name. Two equally good answers are no answer: the person picks. */
export function matchView(project: string, views: readonly View[]): string {
  const name = plain(project);
  if (name.length < 3) return '';
  const exact = views.filter((v) => plain(v.label) === name);
  if (exact.length) return exact.length === 1 ? exact[0]!.value : '';
  const near = views.filter((v) => plain(v.label).includes(name));
  return near.length === 1 ? near[0]!.value : '';
}

export interface Headline { readonly key: string; readonly label: string; readonly value: number; readonly format: 'count' | 'money'; readonly currency?: string; readonly from: string; readonly series: FeedSeries | null }

/** Daily points of several sources added up. A source without one leaves the sum as it is. */
export function addSeries(all: readonly (FeedSeries | null | undefined)[]): FeedSeries | null {
  const real = all.filter((s): s is FeedSeries => Boolean(s?.points.length));
  if (real.length < 2) return real[0] ?? null;
  const by = new Map<string, FeedPoint>();
  for (const p of real.flatMap((s) => s.points)) {
    const day = new Date(p.t).toISOString().slice(0, 10);
    by.set(day, { t: by.get(day)?.t ?? p.t, v: (by.get(day)?.v ?? 0) + p.v });
  }
  return { ...real[0]!, points: [...by.values()].sort((a, b) => a.t - b.t) };
}

/** The figures at the top of the page. Only sources that answered count; a figure nobody reported is left out. */
export function headlines(reads: Readonly<Partial<Record<AnalyticsId, FeedData>>>): Headline[] {
  const NAMES: Partial<Record<AnalyticsId, string>> = { stripe: 'Stripe', posthog: 'PostHog', cloudflare: 'Cloudflare', gsc: 'Google', bing: 'Bing', npm: 'npm', pypi: 'PyPI', openvsx: 'Open VSX', vsmarketplace: 'VS Marketplace' };
  const make = (key: string, label: string, parts: readonly (readonly [AnalyticsId, string])[], charted = true): Headline[] => {
    const found = parts.flatMap(([id, metric]) => {
      const m = reads[id]?.metrics.find((x) => x.key === metric);
      return m && m.value !== null ? [{ id, m }] : [];
    });
    if (!found.length) return [];
    return [{
      key, label, value: found.reduce((a, f) => a + f.m.value!, 0), format: found[0]!.m.format === 'money' ? 'money' : 'count',
      ...(found[0]!.m.currency ? { currency: found[0]!.m.currency } : {}), from: found.map((f) => NAMES[f.id]).join(' + '),
      series: charted ? addSeries(found.map((f) => reads[f.id]!.series)) : null,
    }];
  };
  // A Pulse server already adds up the stores, the sites and the payments, so beside it the same figures would count twice.
  // Pulse on the account has visits only: whatever it does not report still comes from the others.
  const p = reads.pulse;
  const fromPulse = p?.pulse ? p.metrics.filter((m) => m.key !== 'subscriptions').map((m): Headline => ({
    key: m.key, label: m.label, value: m.value ?? 0, format: m.format === 'money' ? 'money' : 'count', ...(m.currency ? { currency: m.currency } : {}), from: 'Pulse', series: p.pulse!.series[m.key as 'views'] ?? null,
  })) : [];
  const clicks = make('clicks', 'Search clicks', [['gsc', 'clicks'], ['bing', 'clicks']]);
  const installs = make('installs', 'Extension installs', [['vsmarketplace', 'total'], ['openvsx', 'total']], false);
  const has = (key: string) => fromPulse.some((f) => f.key === key);
  const visits = has('views') ? fromPulse.filter((f) => f.key === 'views' || f.key === 'visitors') : [
    ...make('pageviews', 'Page views', [['posthog', 'events']]),
    ...make('users', 'People', [['posthog', 'users']], false),
    ...make('visitors', 'Site visitors', [['cloudflare', 'visitors']]),
  ];
  const own = (key: string, other: Headline[]) => (has(key) ? fromPulse.filter((f) => f.key === key) : other);
  return [
    ...own('revenue', make('revenue', 'Revenue', [['stripe', 'revenue']])),
    ...own('mrr', make('mrr', 'Monthly recurring', [['stripe', 'mrr']], false)),
    ...visits,
    ...(fromPulse.length ? [] : clicks),
    ...own('downloads', make('downloads', 'Downloads', [['npm', 'downloads'], ['pypi', 'downloads']])),
    ...(fromPulse.length ? clicks : []),
    ...installs,
  ];
}

const DAY = 86_400_000;

/** How a number moved: a percentage, or a plain count when both are small, or new, or not at all. */
export type Change = { readonly kind: 'pct'; readonly pct: number } | { readonly kind: 'count'; readonly diff: number } | { readonly kind: 'new' } | { readonly kind: 'flat' };

export function changeOf(now: number, before: number): Change {
  if (!now && !before) return { kind: 'flat' };
  if (!before) return { kind: 'new' };
  // A tiny week on either side makes any percentage loud and meaningless: say the count instead.
  if (Math.min(now, before) < 10) return now === before ? { kind: 'flat' } : { kind: 'count', diff: now - before };
  const pct = ((now - before) / before) * 100;
  return Math.round(pct) === 0 ? { kind: 'flat' } : { kind: 'pct', pct };
}

/** This week against last week. `days` are the last 14 full days, oldest first. */
export interface Week { readonly now: number; readonly before: number; readonly change: Change; readonly days: readonly FeedPoint[] }

/**
 * The last 7 full days against the 7 before, by calendar day: a source that sends no row for a quiet day (Google Search
 * Console) still compares two equal spans, and a source that lags (also Google) is measured up to its own newest day.
 * The day in progress is left out, so half a day never counts against a whole one.
 */
export function weekly(series: FeedSeries | null | undefined, now: number): Week | null {
  if (series?.bucket !== 'day') return null;
  const full = series.points.filter((p) => p.t + DAY <= now);
  const end = full.at(-1)?.t;
  // Rounding to whole days absorbs the odd 23- or 25-hour day around a clock change.
  const ago = (t: number) => Math.round((end! - t) / DAY);
  if (end === undefined || ago(full[0]!.t) < 13) return null;
  const v = Array<number>(14).fill(0);
  for (const p of full) if (ago(p.t) < 14) v[13 - ago(p.t)]! += p.v;
  const days = v.map((value, i) => ({ t: end - (13 - i) * DAY, v: value }));
  const [before, thisWeek] = [v.slice(0, 7), v.slice(7)].map((w) => w.reduce((a, b) => a + b, 0)) as [number, number];
  return { now: thisWeek, before, change: changeOf(thisWeek, before), days };
}

/** One app's views or downloads this week against its usual week. */
export interface Mover { readonly id: string; readonly name: string; readonly metric: 'views' | 'downloads'; readonly now: number; readonly usual: number; readonly change: Change }

/** Apps that moved: a 7-day read against the rest of a 30-day read, as an average week. Largest change first. */
export function movers(week: readonly PulseApp[], month: readonly PulseApp[], limit = 5): { readonly up: Mover[]; readonly down: Mover[] } {
  const of = { views: (a: PulseApp) => a.views, downloads: (a: PulseApp) => a.cli + a.mcp + a.desktop } as const;
  const all = week.flatMap((a) => (['views', 'downloads'] as const).flatMap((metric): Mover[] => {
    const now = of[metric](a);
    const m = month.find((x) => x.id === a.id);
    // The two reads are seconds apart, so a month can come back smaller than its last week: that is no usual week.
    const usual = Math.round(Math.max(0, ((m ? of[metric](m) : 0) - now) / 23) * 7);
    return now || usual ? [{ id: a.id, name: a.name, metric, now, usual, change: changeOf(now, usual) }] : [];
  }));
  const gap = (x: Mover) => x.now - x.usual;
  return {
    up: all.filter((x) => gap(x) > 0).sort((a, b) => gap(b) - gap(a)).slice(0, limit),
    down: all.filter((x) => gap(x) < 0).sort((a, b) => gap(a) - gap(b)).slice(0, limit),
  };
}
