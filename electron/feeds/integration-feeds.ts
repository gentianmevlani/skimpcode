/**
 * Home's integration feeds, main side: read-only calls to each provider with the vault's
 * credentials, parsed into the FeedData summary in shared/integration-feeds.ts. Pure apart
 * from the injected fetch and clock, so every parser is tested against recorded shapes.
 *
 * Endpoints are the providers' public REST APIs. A read that fails on scope (403) leaves its
 * numbers null and says so in `partial`; the rest of the widget still fills.
 */
import {
  FEED_CHANNELS,
  feedLinkAllowed,
  isFeedId,
  LATEST_FEED_MAX_AGE_MS,
  normalizeFeedOptions,
  RANGE_DAYS,
  type FeedData,
  type FeedFailure,
  type FeedId,
  type FeedItem,
  type FeedMetric,
  type FeedOptions,
  type FeedPoint,
  type FeedResult,
  type FeedSeries,
  type FeedTone,
} from '../../shared/feeds/integration-feeds.js';
import { getIntegration, type IntegrationId } from '../../shared/feeds/integrations.js';
import { bing, gsc, npm, openvsx, pypi, vsmarketplace } from './growth-feeds.js';
import { pulse } from './pulse-feed.js';
import { isServiceFeedId, readServiceFeed, ServiceFeedError } from './integration-service-feeds.js';

export type FeedFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  status: number;
  ok: boolean;
  json(): Promise<unknown>;
  readonly headers?: { getSetCookie(): string[] };
}>;

export interface FeedContext {
  readonly values: Readonly<Record<string, string>>;
  readonly options: FeedOptions;
  readonly fetch: FeedFetch;
  readonly now: number;
}

/** Thrown by a read; carries the HTTP status so the caller can name the problem. */
export class FeedHttpError extends Error {
  constructor(readonly status: number, readonly host: string) {
    super(`HTTP ${status}`);
  }
}

const DAY = 86_400_000;
const HOUR = 3_600_000;

export async function getJson(ctx: FeedContext, url: string, headers: Record<string, string>, init: { method?: 'GET' | 'POST'; body?: string; timeoutMs?: number } = {}): Promise<unknown> {
  const u = new URL(url);
  if (u.protocol !== 'https:') throw new Error('Feeds only call https endpoints');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), init.timeoutMs ?? 12_000);
  try {
    const res = await ctx.fetch(url, {
      method: init.method ?? 'GET',
      headers: { accept: 'application/json', 'user-agent': 'SkimpCode', ...(init.body ? { 'content-type': 'application/json' } : {}), ...headers },
      ...(init.body ? { body: init.body } : {}),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new FeedHttpError(res.status, u.host);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** The read, or null when the provider refused it for scope (403); anything else propagates. */
async function optional<T>(read: Promise<T>, missing: string[], what: string): Promise<T | null> {
  try {
    return await read;
  } catch (err) {
    if (err instanceof FeedHttpError && (err.status === 403 || err.status === 404)) {
      missing.push(what);
      return null;
    }
    throw err;
  }
}

const bearer = (token: string | undefined): Record<string, string> => {
  if (!token) throw new FeedHttpError(401, 'vault');
  return { authorization: `Bearer ${token}` };
};

export const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
export const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
export const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : 0;
};
export const clip = (s: string, n = 90) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const host = (h: string | undefined, fallback: string) => (h || fallback).replace(/\/+$/, '');

/** Empty buckets from the range start to now, so a quiet day reads as zero, not a gap. */
export function buckets(range: FeedOptions['range'], now: number): { bucket: 'hour' | 'day'; starts: number[] } {
  if (range === '24h') {
    const end = Math.floor(now / HOUR) * HOUR;
    return { bucket: 'hour', starts: Array.from({ length: 24 }, (_, i) => end - (23 - i) * HOUR) };
  }
  const days = RANGE_DAYS[range];
  const d = new Date(now);
  const end = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return { bucket: 'day', starts: Array.from({ length: days }, (_, i) => end - (days - 1 - i) * DAY) };
}

function bucketize(range: FeedOptions['range'], now: number, events: readonly { t: number; v: number }[]): { bucket: 'hour' | 'day'; points: FeedPoint[] } {
  const { bucket, starts } = buckets(range, now);
  const values = starts.map(() => 0);
  for (const e of events) {
    for (let i = starts.length - 1; i >= 0; i--) {
      if (e.t >= starts[i]!) {
        values[i]! += e.v;
        break;
      }
    }
  }
  return { bucket, points: starts.map((t, i) => ({ t, v: values[i]! })) };
}

const since = (ctx: FeedContext) => ctx.now - RANGE_DAYS[ctx.options.range] * DAY;

// ── Stripe ────────────────────────────────────────────────────────────────

/** Currencies Stripe counts in whole units (https://docs.stripe.com/currencies#zero-decimal). */
const ZERO_DECIMAL = new Set(['bif', 'clp', 'djf', 'gnf', 'jpy', 'kmf', 'krw', 'mga', 'pyg', 'rwf', 'ugx', 'vnd', 'vuv', 'xaf', 'xof', 'xpf']);
export const major = (amount: number, currency: string) => (ZERO_DECIMAL.has(currency.toLowerCase()) ? amount : amount / 100);

const MONTHS_PER: Record<string, number> = { day: 1 / 30, week: 12 / 52, month: 1, year: 12 };

async function stripe(ctx: FeedContext): Promise<FeedData> {
  const h = bearer(ctx.values.apiKey);
  const missing: string[] = [];
  const created = Math.floor(since(ctx) / 1000);
  const [balance, charges, subs] = await Promise.all([
    optional(getJson(ctx, 'https://api.stripe.com/v1/balance', h), missing, 'balance (rak_balance_read)'),
    optional(getJson(ctx, `https://api.stripe.com/v1/charges?limit=100&created%5Bgte%5D=${created}`, h), missing, 'charges (rak_charge_read)'),
    optional(getJson(ctx, 'https://api.stripe.com/v1/subscriptions?status=active&limit=100', h), missing, 'subscriptions (rak_subscription_read)'),
  ]);
  const list = arr(obj(charges).data).map(obj);
  // The busiest currency leads; mixing currencies in one sum would be wrong.
  const counts = new Map<string, number>();
  for (const c of list) counts.set(str(c.currency), (counts.get(str(c.currency)) ?? 0) + 1);
  const available = arr(obj(balance).available).map(obj);
  const currency = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || str(available[0]?.currency) || 'usd';
  const CUR = currency.toUpperCase();
  const paid = list.filter((c) => c.status === 'succeeded' && str(c.currency) === currency);
  const net = (c: Record<string, unknown>) => major(num(c.amount) - num(c.amount_refunded), currency);
  const failed = list.filter((c) => c.status === 'failed').length;
  const livemode = list[0] ? list[0].livemode === true : obj(balance).livemode === true;
  const base = livemode ? 'https://dashboard.stripe.com' : 'https://dashboard.stripe.com/test';

  let mrr: number | null = null;
  if (subs) {
    mrr = 0;
    for (const s of arr(obj(subs).data).map(obj)) {
      for (const item of arr(obj(s.items).data).map(obj)) {
        const price = obj(item.price);
        const rec = obj(price.recurring);
        if (str(price.currency) !== currency) continue;
        const perMonth = (MONTHS_PER[str(rec.interval)] ?? 1) / Math.max(1, num(rec.interval_count) || 1);
        mrr += major(num(price.unit_amount) * (num(item.quantity) || 1), currency) * perMonth;
      }
    }
  }
  const availableNow = available.find((b) => str(b.currency) === currency);
  const more = obj(charges).has_more === true;
  const metrics: FeedMetric[] = [
    { key: 'revenue', label: 'Revenue', value: charges ? paid.reduce((s, c) => s + net(c), 0) : null, format: 'money', currency: CUR, ...(more ? { note: 'first 100 payments' } : {}) },
    { key: 'payments', label: 'Payments', value: charges ? paid.length : null, format: 'count', ...(failed ? { note: `${failed} failed`, tone: 'warn' as const } : {}) },
    { key: 'mrr', label: 'MRR', value: mrr, format: 'money', currency: CUR, ...(subs ? { note: `${arr(obj(subs).data).length}${obj(subs).has_more ? '+' : ''} active subs` } : {}) },
    { key: 'balance', label: 'Available', value: availableNow ? major(num(availableNow.amount), currency) : balance ? 0 : null, format: 'money', currency: CUR },
  ];
  const { bucket, points } = bucketize(ctx.options.range, ctx.now, paid.map((c) => ({ t: num(c.created) * 1000, v: net(c) })));
  const tone = (s: string): FeedTone => (s === 'succeeded' ? 'good' : s === 'failed' ? 'bad' : 'neutral');
  const items: FeedItem[] = list.slice(0, 25).map((c) => {
    const who = str(obj(c.billing_details).email) || str(c.receipt_email) || str(obj(c.billing_details).name) || str(c.description) || 'Payment';
    const refunded = c.refunded === true ? 'refunded' : '';
    return {
      id: str(c.id),
      title: clip(who, 60),
      subtitle: clip(str(c.description) || str(c.statement_descriptor) || ''),
      value: money(major(num(c.amount), str(c.currency)), str(c.currency).toUpperCase()),
      badge: refunded || str(c.status),
      tone: refunded ? 'warn' : tone(str(c.status)),
      at: new Date(num(c.created) * 1000).toISOString(),
      url: `${base}/payments/${encodeURIComponent(str(c.id))}`,
    };
  });
  return {
    ok: true, id: 'stripe', fetchedAt: new Date(ctx.now).toISOString(), account: livemode ? 'Live mode' : 'Test mode',
    metrics, series: charges ? { label: 'Revenue', format: 'money', currency: CUR, bucket, points } : null,
    items, itemsLabel: 'Recent payments', dashboardUrl: `${base}/payments`,
    ...(missing.length ? { partial: `The key cannot read ${missing.join(', ')}.` } : {}),
  };
}

const money = (v: number, currency: string) => {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency || 'USD', maximumFractionDigits: v >= 1000 ? 0 : 2 }).format(v);
  } catch {
    return `${v.toFixed(2)} ${currency}`;
  }
};

// ── PostHog ───────────────────────────────────────────────────────────────

/** A HogQL string literal. The filter pattern already limits characters; quotes are escaped anyway. */
const hogString = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/**
 * PostHog: a dashboard the owner made, or one event charted. Dashboards are listed across the key's projects; with no view
 * picked, the one opened most recently in PostHog is shown. A key that cannot read dashboards gets the event view, with a note.
 */
async function posthog(ctx: FeedContext): Promise<FeedData> {
  const h = bearer(ctx.values.apiKey);
  const base = host(ctx.values.host, 'https://us.posthog.com');
  const projects = arr(obj(await getJson(ctx, `${base}/api/projects/`, h)).results).map(obj).slice(0, 10);
  if (!projects[0]) throw new FeedHttpError(404, new URL(base).host);
  if (ctx.options.view === 'events') return posthogEvents(ctx, h, base, projects[0], []);
  // Home › Analytics picks a PostHog project, not a dashboard: `events:<project id>`, or `events:0` for the first.
  if (ctx.options.view.startsWith('events:')) {
    const project = projects.find((p) => `events:${str(p.id)}` === ctx.options.view) ?? projects[0];
    return { ...(await posthogEvents(ctx, h, base, project, [])), views: projects.map((p) => ({ value: `events:${str(p.id)}`, label: str(p.name) || 'Project' })), view: `events:${str(project.id)}` };
  }
  const missing: string[] = [];
  const lists = await Promise.all(projects.map((p) => optional(getJson(ctx, `${base}/api/projects/${encodeURIComponent(str(p.id))}/dashboards/?limit=100`, h), missing, 'dashboards')));
  const boards = projects.flatMap((p, i) => arr(obj(lists[i]).results).map(obj).filter((d) => d.deleted !== true && str(d.id)).map((d) => ({ project: p, board: d, value: `${str(p.id)}:${str(d.id)}` })));
  // last_viewed_at is when the owner opened it in PostHog; last_accessed_at also moves when an API key reads it (this widget
  // included), so it would follow our own reads. Dashboards PostHog generated (feature flag usage) never lead.
  const generated = (d: Record<string, unknown>) => d.creation_mode === 'template';
  const recent = (d: Record<string, unknown>) => (generated(d) ? -1e15 : 0) + (d.pinned === true ? 1e15 : 0) + (Date.parse(str(d.last_viewed_at)) || 0);
  boards.sort((a, b) => recent(b.board) - recent(a.board));
  const views = [...boards.map((b) => ({ value: b.value, label: `${str(b.project.name) || 'Project'} · ${str(b.board.name) || 'Dashboard'}` })), { value: 'events', label: 'Events (no dashboard)' }];
  const chosen = boards.find((b) => b.value === ctx.options.view) ?? boards[0];
  if (!chosen) {
    const note = missing.length ? ['dashboards (dashboard:read)'] : [];
    return { ...(await posthogEvents(ctx, h, base, projects[0], note)), views, view: 'events' };
  }
  return { ...(await posthogDashboard(ctx, h, base, chosen.project, chosen.board)), views, view: chosen.value };
}

/** What kind of insight a tile holds: the query's kind (`TrendsQuery`, `FunnelsQuery`, …), or the legacy filters' name. */
function insightKind(i: Record<string, unknown>): string {
  const q = obj(i.query);
  const kind = str(obj(q.source).kind) || str(q.kind);
  if (kind) return kind;
  const legacy = str(obj(i.filters).insight).toUpperCase();
  return legacy === 'FUNNELS' ? 'FunnelsQuery' : legacy === 'TRENDS' ? 'TrendsQuery' : legacy;
}

const seriesValue = (s: Record<string, unknown>): number =>
  typeof s.aggregated_value === 'number' ? s.aggregated_value : typeof s.count === 'number' ? s.count : arr(s.data).reduce<number>((a, v) => a + num(v), 0);

/**
 * A tile's number. Trends: the total (a breakdown adds up its values; several series show the first, e.g. daily of
 * daily/weekly/monthly). Funnels: conversion from the first step to the last. Tables: the sum of the last numeric column.
 * An empty trend is zero (nothing happened); a result PostHog has not worked out is null (shown as a dash).
 */
function insightValue(result: unknown, kind: string): Pick<FeedMetric, 'value' | 'format' | 'note'> {
  if (result === null || result === undefined) return { value: null, format: 'count' };
  const list = arr(result);
  if (kind === 'FunnelsQuery') {
    // A funnel with a breakdown nests one step list per breakdown value; the first is shown.
    const steps = (Array.isArray(list[0]) ? arr(list[0]) : list).map(obj);
    const a = steps[0] ? num(steps[0].count) : 0;
    const z = steps[steps.length - 1];
    if (!z || steps.length < 2) return { value: null, format: 'percent', note: 'No data yet' };
    return { value: a ? Math.round((num(z.count) / a) * 1000) / 10 : 0, format: 'percent', note: `${str(steps[0]!.name)} → ${str(z.name)}` };
  }
  const table = list.filter(Array.isArray) as unknown[][];
  if (table.length && table.length === list.length && table.every((r) => r.every((c) => c === null || typeof c !== 'object'))) {
    const nums = table.map((r) => [...r].reverse().find((c) => typeof c === 'number') as number | undefined);
    return nums.some((n) => n !== undefined) ? { value: nums.reduce<number>((a, n) => a + (n ?? 0), 0), format: 'count', ...(table.length > 1 ? { note: `${table.length} rows` } : {}) } : { value: null, format: 'count' };
  }
  const series = list.map(obj);
  if (series.length === 0) return { value: kind === 'TrendsQuery' ? 0 : null, format: 'count' };
  if (series.length > 1 && series.some((x) => 'breakdown_value' in x)) return { value: series.reduce((a, x) => a + seriesValue(x), 0), format: 'count', note: `${series.length} groups` };
  return { value: seriesValue(series[0]!), format: 'count', ...(series.length > 1 ? { note: str(series[0]!.label) } : {}) };
}

async function posthogDashboard(ctx: FeedContext, h: Record<string, string>, base: string, project: Record<string, unknown>, board: Record<string, unknown>): Promise<FeedData> {
  const pid = encodeURIComponent(str(project.id));
  const did = encodeURIComponent(str(board.id));
  // `blocking` works out any insight whose cached result is missing or stale before answering; a plain read returns no numbers for those.
  const full = obj(await getJson(ctx, `${base}/api/projects/${pid}/dashboards/${did}/?refresh=blocking`, h, { timeoutMs: 45_000 }));
  const insights = arr(full.tiles).map((t) => obj(obj(t).insight)).filter((i) => str(i.id));
  const nameOf = (i: Record<string, unknown>) => clip(str(i.name) || str(i.derived_name) || 'Untitled insight', 60);
  // A trend tile's own line: its first series' points, last 60 at most.
  const sparkOf = (i: Record<string, unknown>) => {
    const data = arr(obj(arr(i.result)[0]).data);
    return insightKind(i) === 'TrendsQuery' && data.length > 1 ? { spark: data.slice(-60).map(num) } : {};
  };
  const metrics: FeedMetric[] = insights.slice(0, 12).map((i) => ({ key: `i${str(i.id)}`, label: nameOf(i), ...insightValue(i.result, insightKind(i)), ...sparkOf(i) }));
  let series: FeedSeries | null = null;
  for (const i of insights) {
    const line = obj(arr(i.result)[0]);
    const days = arr(line.days).map(str);
    const data = arr(line.data);
    if (!days.length || days.length !== data.length) continue;
    const hourly = days.some((d) => /\d:\d/.test(d));
    const points = days.map((d, k) => ({ t: Date.parse(`${d.replace(' ', 'T')}${hourly && !/Z|[+-]\d\d:?\d\d$/.test(d) ? 'Z' : ''}`), v: num(data[k]) })).filter((p) => Number.isFinite(p.t));
    series = { label: nameOf(i), format: 'count', bucket: hourly ? 'hour' : 'day', points };
    break;
  }
  const uncomputed = metrics.length > 0 && metrics.every((m) => m.value === null);
  return {
    ok: true, id: 'posthog', fetchedAt: new Date(ctx.now).toISOString(), account: `${str(project.name) || 'Project'} · ${str(full.name) || str(board.name) || 'Dashboard'}`,
    metrics,
    series,
    items: insights.map((i, k) => {
      const m = metrics[k];
      return { id: str(i.id), title: nameOf(i), ...(m && m.value !== null ? { value: m.format === 'percent' ? `${m.value}%` : m.value.toLocaleString('en-US') } : {}), url: `${base}/project/${pid}/insights/${encodeURIComponent(str(i.short_id) || str(i.id))}` };
    }),
    itemsLabel: 'Insights',
    dashboardUrl: `${base}/project/${pid}/dashboard/${did}`,
    ...(insights.length === 0 ? { partial: 'This dashboard has no insights yet.' } : uncomputed ? { partial: 'PostHog has not worked these insights out yet. Open the dashboard in PostHog once, then refresh.' } : {}),
  };
}

async function posthogEvents(ctx: FeedContext, h: Record<string, string>, base: string, project: Record<string, unknown>, noted: readonly string[]): Promise<FeedData> {
  const pid = encodeURIComponent(str(project.id));
  const event = ctx.options.filter || '$pageview';
  const days = RANGE_DAYS[ctx.options.range];
  const unit = ctx.options.range === '24h' ? 'toStartOfHour' : 'toStartOfDay';
  const where = `event = ${hogString(event)} AND timestamp > now() - INTERVAL ${days} DAY`;
  const query = (sql: string) =>
    getJson(ctx, `${base}/api/projects/${pid}/query/`, h, { method: 'POST', body: JSON.stringify({ query: { kind: 'HogQLQuery', query: sql } }) }).then((r) => arr(obj(r).results).map(arr));
  const missing: string[] = [];
  const [series, totals, top] = await Promise.all([
    optional(query(`SELECT ${unit}(timestamp) AS t, count() AS c FROM events WHERE ${where} GROUP BY t ORDER BY t`), missing, 'queries (query:read)'),
    optional(query(`SELECT count() AS c, count(DISTINCT person_id) AS u FROM events WHERE ${where}`), missing, 'queries (query:read)'),
    optional(
      query(
        event === '$pageview'
          ? `SELECT properties.$pathname AS p, count() AS c FROM events WHERE ${where} GROUP BY p ORDER BY c DESC LIMIT 25`
          : `SELECT properties.$current_url AS p, count() AS c FROM events WHERE ${where} GROUP BY p ORDER BY c DESC LIMIT 25`,
      ),
      missing,
      'queries (query:read)',
    ),
  ]);
  const total = totals?.[0];
  const label = event === '$pageview' ? 'Pageviews' : event;
  const { bucket, points } = bucketize(ctx.options.range, ctx.now, (series ?? []).map((r) => ({ t: Date.parse(`${str(r[0]).replace(' ', 'T')}${/Z|[+-]\d\d:?\d\d$/.test(str(r[0])) ? '' : 'Z'}`), v: num(r[1]) })));
  const users = total ? num(total[1]) : null;
  const count = total ? num(total[0]) : null;
  const projectUrl = `${base}/project/${pid}`;
  return {
    ok: true, id: 'posthog', fetchedAt: new Date(ctx.now).toISOString(), account: str(project.name) || null,
    metrics: [
      { key: 'events', label, value: count, format: 'count' },
      { key: 'users', label: 'Unique users', value: users, format: 'count' },
      { key: 'per-user', label: 'Per user', value: count !== null && users ? Math.round((count / users) * 10) / 10 : null, format: 'count' },
    ],
    series: series ? { label, format: 'count', bucket, points } : null,
    items: (top ?? []).map((r, i) => ({ id: `${i}:${str(r[0])}`, title: clip(str(r[0]) || '(none)', 70), value: num(r[1]).toLocaleString('en-US'), url: projectUrl })),
    itemsLabel: event === '$pageview' ? 'Top pages' : 'Top URLs',
    dashboardUrl: projectUrl,
    ...(missing.length
      ? { partial: 'The key cannot run queries: add the query:read scope to the personal API key.' }
      : noted.length ? { partial: 'The key cannot read dashboards: add the dashboard:read and insight:read scopes to show one here.' } : {}),
  };
}

// ── Sentry ────────────────────────────────────────────────────────────────

async function sentry(ctx: FeedContext): Promise<FeedData> {
  const h = bearer(ctx.values.apiKey);
  const base = host(ctx.values.host, 'https://sentry.io');
  const orgs = arr(await getJson(ctx, `${base}/api/0/organizations/`, h)).map(obj);
  const org = str(orgs[0]?.slug);
  if (!org) throw new FeedHttpError(404, new URL(base).host);
  const period = ctx.options.range === '24h' ? '24h' : `${RANGE_DAYS[ctx.options.range]}d`;
  const statsPeriod = ctx.options.range === '24h' ? '24h' : '14d';
  const q = encodeURIComponent(`is:unresolved ${ctx.options.filter}`.trim());
  const issues = arr(
    await getJson(ctx, `${base}/api/0/organizations/${encodeURIComponent(org)}/issues/?query=${q}&statsPeriod=${period}&groupStatsPeriod=${statsPeriod}&sort=freq&limit=25`, h),
  ).map(obj);
  const start = since(ctx);
  const events: { t: number; v: number }[] = [];
  for (const i of issues) for (const [ts, c] of arr(obj(i.stats)[statsPeriod]).map(arr)) events.push({ t: num(ts) * 1000, v: num(c) });
  const { bucket, points } = bucketize(ctx.options.range, ctx.now, events.filter((e) => e.t >= start - DAY));
  const fresh = issues.filter((i) => Date.parse(str(i.firstSeen)) >= start).length;
  const fatal = issues.filter((i) => i.level === 'fatal' || i.level === 'error').length;
  const tone = (level: string): FeedTone => (level === 'fatal' || level === 'error' ? 'bad' : level === 'warning' ? 'warn' : 'neutral');
  return {
    ok: true, id: 'sentry', fetchedAt: new Date(ctx.now).toISOString(), account: org,
    metrics: [
      { key: 'unresolved', label: 'Unresolved', value: issues.length, format: 'count', ...(issues.length >= 25 ? { note: 'top 25 by events' } : {}), tone: fatal ? 'bad' : issues.length ? 'warn' : 'good' },
      { key: 'events', label: 'Events', value: issues.reduce((s, i) => s + num(i.count), 0), format: 'count' },
      { key: 'users', label: 'Users hit', value: issues.reduce((s, i) => s + num(i.userCount), 0), format: 'count' },
      { key: 'new', label: 'New', value: fresh, format: 'count', ...(fresh ? { tone: 'warn' as const } : {}) },
    ],
    series: { label: 'Events', format: 'count', bucket, points },
    items: issues.map((i) => ({
      id: str(i.id),
      title: clip(str(i.title), 80),
      subtitle: clip([str(obj(i.project).slug), str(i.culprit)].filter(Boolean).join(' · ')),
      value: `${num(i.count).toLocaleString('en-US')}×`,
      badge: str(i.level),
      tone: tone(str(i.level)),
      at: str(i.lastSeen) || undefined,
      url: str(i.permalink) || undefined,
    })),
    itemsLabel: 'Top unresolved issues',
    dashboardUrl: base === 'https://sentry.io' ? `https://${org}.sentry.io/issues/` : `${base}/organizations/${org}/issues/`,
  };
}

// ── Resend ────────────────────────────────────────────────────────────────

const RESEND_TONE: Record<string, FeedTone> = { delivered: 'good', opened: 'good', clicked: 'good', bounced: 'bad', complained: 'bad', failed: 'bad', delivery_delayed: 'warn' };

async function resend(ctx: FeedContext): Promise<FeedData> {
  const h = bearer(ctx.values.apiKey);
  const missing: string[] = [];
  const [emails, domains] = await Promise.all([
    optional(getJson(ctx, 'https://api.resend.com/emails?limit=100', h), missing, 'emails (full access key)'),
    optional(getJson(ctx, 'https://api.resend.com/domains', h), missing, 'domains (full access key)'),
  ]);
  const start = since(ctx);
  const all = arr(obj(emails).data).map(obj);
  const inRange = all.filter((e) => Date.parse(str(e.created_at).replace(' ', 'T')) >= start);
  const by = (ev: string) => inRange.filter((e) => e.last_event === ev).length;
  const delivered = inRange.filter((e) => ['delivered', 'opened', 'clicked'].includes(str(e.last_event))).length;
  const bounced = by('bounced') + by('complained') + by('failed');
  const engaged = by('opened') + by('clicked');
  const doms = arr(obj(domains).data).map(obj);
  const unverified = doms.filter((d) => d.status !== 'verified');
  const { bucket, points } = bucketize(ctx.options.range, ctx.now, inRange.map((e) => ({ t: Date.parse(str(e.created_at).replace(' ', 'T')), v: 1 })));
  const pct = (n: number) => (inRange.length ? Math.round((n / inRange.length) * 1000) / 10 : null);
  const capped = all.length >= 100 && inRange.length === all.length;
  return {
    ok: true, id: 'resend', fetchedAt: new Date(ctx.now).toISOString(), account: str(doms[0]?.name) || null,
    metrics: [
      { key: 'sent', label: 'Sent', value: emails ? inRange.length : null, format: 'count', ...(capped ? { note: 'last 100 emails' } : {}) },
      { key: 'delivered', label: 'Delivered', value: emails ? pct(delivered) : null, format: 'percent', tone: 'good' },
      { key: 'opened', label: 'Opened', value: emails ? pct(engaged) : null, format: 'percent' },
      { key: 'bounced', label: 'Bounced', value: emails ? bounced : null, format: 'count', tone: bounced ? 'bad' : 'neutral' },
      ...(domains ? [{ key: 'domains', label: 'Domains', value: doms.length, format: 'count' as const, ...(unverified.length ? { note: `${unverified.length} not verified`, tone: 'warn' as const } : {}) }] : []),
    ],
    series: emails ? { label: 'Emails', format: 'count', bucket, points } : null,
    items: all.slice(0, 25).map((e) => ({
      id: str(e.id),
      title: clip(str(e.subject) || '(no subject)', 70),
      subtitle: clip(`to ${arr(e.to).map(str).join(', ')}`),
      badge: str(e.last_event).replace(/_/g, ' '),
      tone: RESEND_TONE[str(e.last_event)] ?? 'neutral',
      at: str(e.created_at) ? new Date(Date.parse(str(e.created_at).replace(' ', 'T'))).toISOString() : undefined,
      url: `https://resend.com/emails/${encodeURIComponent(str(e.id))}`,
    })),
    itemsLabel: 'Recent emails',
    dashboardUrl: 'https://resend.com/emails',
    ...(missing.length ? { partial: `A sending-only key cannot read ${missing.join(' or ')}.` } : {}),
  };
}

// ── Twilio ────────────────────────────────────────────────────────────────

const TWILIO_TONE: Record<string, FeedTone> = { delivered: 'good', received: 'good', read: 'good', sent: 'neutral', failed: 'bad', undelivered: 'bad', canceled: 'warn' };

async function twilio(ctx: FeedContext): Promise<FeedData> {
  const sid = ctx.values.accountSid;
  const token = ctx.values.authToken;
  if (!sid || !token) throw new FeedHttpError(401, 'vault');
  const h = { authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}` };
  const acct = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}`;
  const day = new Date(since(ctx)).toISOString().slice(0, 10);
  const missing: string[] = [];
  const [messages, balance] = await Promise.all([
    getJson(ctx, `${acct}/Messages.json?PageSize=100&DateSent%3E=${day}`, h),
    optional(getJson(ctx, `${acct}/Balance.json`, h), missing, 'balance'),
  ]);
  const list = arr(obj(messages).messages).map(obj);
  const start = since(ctx);
  const inRange = list.filter((m) => Date.parse(str(m.date_sent) || str(m.date_created)) >= start);
  const shown = ctx.options.filter ? inRange.filter((m) => str(m.direction).startsWith(ctx.options.filter)) : inRange;
  const outbound = inRange.filter((m) => str(m.direction).startsWith('outbound'));
  const failed = outbound.filter((m) => m.status === 'failed' || m.status === 'undelivered').length;
  const spend = inRange.reduce((s, m) => s + Math.abs(num(m.price)), 0);
  const unit = str(inRange.find((m) => m.price_unit)?.price_unit) || str(obj(balance).currency) || 'USD';
  const { bucket, points } = bucketize(ctx.options.range, ctx.now, shown.map((m) => ({ t: Date.parse(str(m.date_sent) || str(m.date_created)), v: 1 })));
  return {
    ok: true, id: 'twilio', fetchedAt: new Date(ctx.now).toISOString(), account: sid.slice(0, 6) + '…' + sid.slice(-4),
    metrics: [
      { key: 'sent', label: 'Sent', value: outbound.length, format: 'count', ...(list.length >= 100 ? { note: 'last 100 messages' } : {}) },
      { key: 'received', label: 'Received', value: inRange.length - outbound.length, format: 'count' },
      { key: 'failed', label: 'Failed', value: failed, format: 'count', tone: failed ? 'bad' : 'neutral' },
      { key: 'spend', label: 'Spend', value: spend, format: 'money', currency: unit.toUpperCase() },
      { key: 'balance', label: 'Balance', value: balance ? num(obj(balance).balance) : null, format: 'money', currency: (str(obj(balance).currency) || 'USD').toUpperCase() },
    ],
    series: { label: 'Messages', format: 'count', bucket, points },
    items: shown.slice(0, 25).map((m) => {
      const out = str(m.direction).startsWith('outbound');
      return {
        id: str(m.sid),
        title: out ? `→ ${str(m.to)}` : `← ${str(m.from)}`,
        subtitle: clip(str(m.body).replace(/\s+/g, ' ')),
        badge: str(m.status),
        tone: TWILIO_TONE[str(m.status)] ?? 'neutral',
        at: Number.isFinite(Date.parse(str(m.date_sent))) ? new Date(Date.parse(str(m.date_sent))).toISOString() : undefined,
        url: `https://console.twilio.com/us1/monitor/logs/sms?frameUrl=${encodeURIComponent(`/console/sms/logs/${sid}/${str(m.sid)}`)}`,
      };
    }),
    itemsLabel: ctx.options.filter === 'inbound' ? 'Received messages' : ctx.options.filter === 'outbound' ? 'Sent messages' : 'Recent messages',
    dashboardUrl: 'https://console.twilio.com/us1/monitor/logs/sms',
    ...(missing.length ? { partial: 'The balance is not readable with these credentials.' } : {}),
  };
}

// ── Vercel ────────────────────────────────────────────────────────────────

const VERCEL_TONE: Record<string, FeedTone> = { READY: 'good', ERROR: 'bad', CANCELED: 'warn', BUILDING: 'neutral', QUEUED: 'neutral', INITIALIZING: 'neutral' };

async function vercel(ctx: FeedContext): Promise<FeedData> {
  const h = bearer(ctx.values.apiKey);
  const body = obj(await getJson(ctx, `https://api.vercel.com/v6/deployments?limit=100&since=${Math.floor(since(ctx))}`, h));
  const all = arr(body.deployments).map(obj);
  const list = ctx.options.filter ? all.filter((d) => str(d.name) === ctx.options.filter) : all;
  const state = (d: Record<string, unknown>) => str(d.state) || str(d.readyState);
  const ready = list.filter((d) => state(d) === 'READY').length;
  const errors = list.filter((d) => state(d) === 'ERROR').length;
  const building = list.filter((d) => ['BUILDING', 'QUEUED', 'INITIALIZING'].includes(state(d))).length;
  const finished = ready + errors;
  const { bucket, points } = bucketize(ctx.options.range, ctx.now, list.map((d) => ({ t: num(d.created), v: 1 })));
  return {
    ok: true, id: 'vercel', fetchedAt: new Date(ctx.now).toISOString(), account: null,
    metrics: [
      { key: 'deploys', label: 'Deploys', value: list.length, format: 'count', ...(all.length >= 100 ? { note: 'last 100' } : {}) },
      { key: 'success', label: 'Succeeded', value: finished ? Math.round((ready / finished) * 1000) / 10 : null, format: 'percent', tone: errors ? 'warn' : 'good' },
      { key: 'errors', label: 'Failed', value: errors, format: 'count', tone: errors ? 'bad' : 'neutral' },
      { key: 'building', label: 'Building', value: building, format: 'count' },
    ],
    series: { label: 'Deploys', format: 'count', bucket, points },
    items: list.slice(0, 25).map((d) => {
      const meta = obj(d.meta);
      return {
        id: str(d.uid),
        title: `${str(d.name)}${d.target === 'production' ? ' · production' : ''}`,
        subtitle: clip(str(meta.githubCommitMessage).split('\n')[0] || str(d.url)),
        badge: state(d).toLowerCase(),
        tone: VERCEL_TONE[state(d)] ?? 'neutral',
        at: d.created ? new Date(num(d.created)).toISOString() : undefined,
        url: str(d.inspectorUrl) || (d.url ? `https://${str(d.url)}` : undefined),
      };
    }),
    itemsLabel: 'Recent deployments',
    dashboardUrl: 'https://vercel.com/dashboard',
  };
}

// ── Social: X, YouTube, LinkedIn ──────────────────────────────────────────

const fmtN = (n: number) => n.toLocaleString('en-US');

/** Like optional(), and a rate limit (429) on a secondary read also leaves the rest of the widget standing. */
export async function soft<T>(read: Promise<T>, missing: string[], what: string): Promise<T | null> {
  try {
    return await optional(read, missing, what);
  } catch (err) {
    if (err instanceof FeedHttpError && err.status === 429) {
      missing.push(`${what} (rate limited; tries again next refresh)`);
      return null;
    }
    throw err;
  }
}

async function x(ctx: FeedContext): Promise<FeedData> {
  const h = bearer(ctx.values.apiKey);
  const handle = str(ctx.values.handle).replace(/^@/, '');
  if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) throw new FeedHttpError(401, 'vault');
  const user = obj(obj(await getJson(ctx, `https://api.x.com/2/users/by/username/${handle}?user.fields=public_metrics,name`, h)).data);
  const id = str(user.id);
  if (!/^\d+$/.test(id)) throw new FeedHttpError(404, 'api.x.com');
  const pm = obj(user.public_metrics);
  const missing: string[] = [];
  const startIso = new Date(since(ctx)).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const tweets = await soft(
    getJson(ctx, `https://api.x.com/2/users/${id}/tweets?max_results=100&exclude=retweets,replies&tweet.fields=public_metrics,created_at&start_time=${encodeURIComponent(startIso)}`, h),
    missing, 'posts',
  );
  const posts = arr(obj(tweets).data).map(obj).map((t) => {
    const m = obj(t.public_metrics);
    return {
      id: str(t.id), text: str(t.text), at: Date.parse(str(t.created_at)),
      likes: num(m.like_count), reposts: num(m.retweet_count) + num(m.quote_count), replies: num(m.reply_count),
      views: m.impression_count === undefined ? null : num(m.impression_count),
    };
  });
  const sum = (f: (p: (typeof posts)[number]) => number) => posts.reduce((s, p) => s + f(p), 0);
  const hasViews = posts.some((p) => p.views !== null);
  const { bucket, points } = bucketize(ctx.options.range, ctx.now, posts.map((p) => ({ t: p.at, v: p.likes + p.reposts + p.replies })));
  return {
    ok: true, id: 'x', fetchedAt: new Date(ctx.now).toISOString(), account: `@${str(user.username) || handle}`,
    metrics: [
      { key: 'followers', label: 'Followers', value: num(pm.followers_count), format: 'count', note: `${fmtN(num(pm.following_count))} following` },
      { key: 'posts', label: 'Posts', value: tweets ? posts.length : null, format: 'count', ...(posts.length >= 100 ? { note: 'last 100' } : {}) },
      { key: 'likes', label: 'Likes', value: tweets ? sum((p) => p.likes) : null, format: 'count' },
      { key: 'views', label: 'Views', value: tweets && hasViews ? sum((p) => p.views ?? 0) : null, format: 'count' },
    ],
    series: tweets ? { label: 'Engagement', format: 'count', bucket, points } : null,
    items: posts.slice(0, 25).map((p) => ({
      id: p.id, title: clip(p.text.replace(/\s+/g, ' ')), subtitle: `${fmtN(p.likes)} likes · ${fmtN(p.reposts)} reposts · ${fmtN(p.replies)} replies`,
      ...(p.views !== null ? { value: `${fmtN(p.views)} views` } : {}), at: new Date(p.at).toISOString(), url: `https://x.com/${handle}/status/${p.id}`,
    })),
    itemsLabel: 'Recent posts',
    dashboardUrl: `https://x.com/${handle}`,
    ...(missing.length ? { partial: `X would not share ${missing.join(', ')}. Reading posts needs the X API Basic tier or higher.` } : {}),
  };
}

const YT = 'https://www.googleapis.com/youtube/v3';

async function youtube(ctx: FeedContext): Promise<FeedData> {
  if (!ctx.values.apiKey) throw new FeedHttpError(401, 'vault');
  // The key goes in a header, not the URL, so it never lands in a log line.
  const h = { 'x-goog-api-key': ctx.values.apiKey };
  const ch = str(ctx.values.channel);
  const q = ch.startsWith('@') ? `forHandle=${encodeURIComponent(ch)}` : `id=${encodeURIComponent(ch)}`;
  const c = obj(arr(obj(await getJson(ctx, `${YT}/channels?part=snippet,statistics,contentDetails&${q}`, h)).items)[0]);
  const channelId = str(c.id);
  if (!channelId) throw new FeedHttpError(404, 'www.googleapis.com');
  const st = obj(c.statistics);
  const sn = obj(c.snippet);
  const uploads = str(obj(obj(c.contentDetails).relatedPlaylists).uploads);
  const missing: string[] = [];
  const list = uploads ? await soft(getJson(ctx, `${YT}/playlistItems?part=contentDetails&maxResults=50&playlistId=${encodeURIComponent(uploads)}`, h), missing, 'recent uploads') : null;
  const ids = arr(obj(list).items).map((i) => str(obj(obj(i).contentDetails).videoId)).filter((v) => /^[A-Za-z0-9_-]{6,20}$/.test(v));
  const vids = ids.length ? await soft(getJson(ctx, `${YT}/videos?part=snippet,statistics&id=${ids.join(',')}`, h), missing, 'video statistics') : null;
  const videos = arr(obj(vids).items).map(obj).map((v) => {
    const vs = obj(v.statistics);
    return { id: str(v.id), title: str(obj(v.snippet).title), at: Date.parse(str(obj(v.snippet).publishedAt)), views: num(vs.viewCount), likes: num(vs.likeCount), comments: num(vs.commentCount) };
  }).sort((a, b) => b.at - a.at);
  const start = since(ctx);
  const fresh = videos.filter((v) => v.at >= start);
  const { bucket, points } = bucketize(ctx.options.range, ctx.now, fresh.map((v) => ({ t: v.at, v: v.views })));
  return {
    ok: true, id: 'youtube', fetchedAt: new Date(ctx.now).toISOString(), account: str(sn.customUrl) || str(sn.title) || null,
    metrics: [
      { key: 'subscribers', label: 'Subscribers', value: st.hiddenSubscriberCount === true ? null : num(st.subscriberCount), format: 'count', ...(st.hiddenSubscriberCount === true ? { note: 'hidden by the channel' } : {}) },
      { key: 'views', label: 'Total views', value: num(st.viewCount), format: 'count' },
      { key: 'videos', label: 'Videos', value: num(st.videoCount), format: 'count' },
      { key: 'new', label: 'New videos', value: vids ? fresh.length : null, format: 'count', ...(fresh.length ? { note: `${fmtN(fresh.reduce((s, v) => s + v.views, 0))} views so far` } : {}) },
    ],
    series: vids ? { label: 'Views of new videos', format: 'count', bucket, points } : null,
    items: videos.slice(0, 25).map((v) => ({
      id: v.id, title: clip(v.title), subtitle: `${fmtN(v.likes)} likes · ${fmtN(v.comments)} comments`,
      value: `${fmtN(v.views)} views`, at: new Date(v.at).toISOString(), url: `https://www.youtube.com/watch?v=${v.id}`,
    })),
    itemsLabel: 'Latest videos',
    dashboardUrl: `https://studio.youtube.com/channel/${channelId}/analytics`,
    ...(missing.length ? { partial: `YouTube would not share ${missing.join(', ')}.` } : {}),
  };
}

const LI = 'https://api.linkedin.com/rest';

async function linkedin(ctx: FeedContext): Promise<FeedData> {
  const version = /^20\d{4}$/.test(ctx.values.apiVersion ?? '') ? ctx.values.apiVersion! : '202606';
  const h = { ...bearer(ctx.values.accessToken), 'LinkedIn-Version': version, 'X-Restli-Protocol-Version': '2.0.0' };
  const org = str(ctx.values.organization);
  if (!/^\d{1,15}$/.test(org)) throw new FeedHttpError(401, 'vault');
  const urn = encodeURIComponent(`urn:li:organization:${org}`);
  const missing: string[] = [];
  // Page statistics come by day; a 24h range is the last two days, since LinkedIn reports a day or so late.
  const from = Math.floor((ctx.options.range === '24h' ? ctx.now - 2 * DAY : since(ctx)) / DAY) * DAY;
  const [info, net, stats, posts] = await Promise.all([
    soft(getJson(ctx, `${LI}/organizations/${org}`, h), missing, 'the page name'),
    soft(getJson(ctx, `${LI}/networkSizes/${urn}?edgeType=COMPANY_FOLLOWED_BY_MEMBER`, h), missing, 'followers'),
    soft(getJson(ctx, `${LI}/organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity=${urn}&timeIntervals=(timeRange:(start:${from},end:${ctx.now}),timeGranularityType:DAY)`, h), missing, 'post statistics'),
    soft(getJson(ctx, `${LI}/posts?author=${urn}&q=author&count=10&sortBy=LAST_MODIFIED`, h), missing, 'posts'),
  ]);
  const days = arr(obj(stats).elements).map(obj).map((e) => ({ t: num(obj(e.timeRange).start), s: obj(e.totalShareStatistics) }));
  const total = (k: string) => days.reduce((sum, d) => sum + num(d.s[k]), 0);
  const impressions = total('impressionCount');
  const interactions = total('clickCount') + total('likeCount') + total('commentCount') + total('shareCount');
  const { bucket, points } = bucketize(ctx.options.range, ctx.now, days.map((d) => ({ t: d.t, v: num(d.s.impressionCount) })));
  const items = arr(obj(posts).elements).map(obj).filter((p) => p.lifecycleState === undefined || p.lifecycleState === 'PUBLISHED').map((p) => {
    const id = str(p.id);
    const at = num(p.publishedAt) || num(p.createdAt);
    return { id, title: clip(str(p.commentary).replace(/\s+/g, ' ')) || '(no text)', ...(at ? { at: new Date(at).toISOString() } : {}), ...(id.startsWith('urn:li:') ? { url: `https://www.linkedin.com/feed/update/${id}/` } : {}) };
  });
  return {
    ok: true, id: 'linkedin', fetchedAt: new Date(ctx.now).toISOString(), account: str(obj(info).localizedName) || null,
    metrics: [
      { key: 'followers', label: 'Followers', value: net ? num(obj(net).firstDegreeSize) : null, format: 'count' },
      { key: 'impressions', label: 'Impressions', value: stats ? impressions : null, format: 'count' },
      { key: 'engagement', label: 'Engagement', value: stats && impressions ? Math.round((interactions / impressions) * 1000) / 10 : null, format: 'percent' },
      { key: 'reactions', label: 'Reactions', value: stats ? total('likeCount') : null, format: 'count', note: stats ? `${fmtN(total('commentCount'))} comments · ${fmtN(total('shareCount'))} reposts` : undefined },
    ],
    series: stats ? { label: 'Impressions', format: 'count', bucket, points } : null,
    items,
    itemsLabel: 'Recent posts',
    dashboardUrl: `https://www.linkedin.com/company/${org}/admin/`,
    ...(missing.length ? { partial: `LinkedIn would not share ${missing.join(', ')}. The token needs the Community Management API (r_organization_social, rw_organization_admin) from an admin of this page.` } : {}),
  };
}

const READERS = { stripe, posthog, sentry, resend, twilio, vercel, x, youtube, linkedin, npm, pypi, openvsx, vsmarketplace, gsc, bing, pulse };

const HTTP_REASON: Record<number, { reason: FeedFailure['reason']; text: string }> = {
  400: { reason: 'auth', text: 'refused the request (400). Check the key and the account or channel you entered.' },
  426: { reason: 'auth', text: 'says the API version is no longer active (426). Reconnect with a newer API version.' },
  401: { reason: 'auth', text: 'rejected the saved key (401). Rotate it in Settings › Integrations.' },
  403: { reason: 'scope', text: 'accepted the key but it cannot read this (403). Give it read access.' },
  404: { reason: 'error', text: 'has nothing to read for this account yet (404).' },
  429: { reason: 'rate', text: 'is rate limiting (429). The widget retries on its next refresh.' },
};

const nameOf = (id: FeedId) => getIntegration(id).name;

/** One feed read: never throws, never returns a secret. */
export async function readFeed(id: FeedId, ctx: FeedContext): Promise<FeedResult> {
  try {
    return await (isServiceFeedId(id) ? readServiceFeed(id, ctx) : READERS[id](ctx));
  } catch (err) {
    if (err instanceof FeedHttpError || err instanceof ServiceFeedError) {
      if (err.host === 'vault') return { ok: false, id, reason: 'disconnected', message: `${nameOf(id)} is not connected.` };
      const r = HTTP_REASON[err.status] ?? { reason: 'error' as const, text: `answered ${err.status}.` };
      return { ok: false, id, reason: r.reason, message: `${nameOf(id)} ${r.text}` };
    }
    const aborted = (err as { name?: string })?.name === 'AbortError';
    return { ok: false, id, reason: 'network', message: aborted ? `${nameOf(id)} did not answer in time.` : `Could not reach ${nameOf(id)}.` };
  }
}

// ── Service + IPC ─────────────────────────────────────────────────────────

export interface FeedServiceDeps {
  /** Vault values (secrets and settings) for a connected integration; empty when not connected. */
  readonly values: (id: IntegrationId) => Record<string, string>;
  readonly connected: (id: IntegrationId) => boolean;
  readonly fetch: FeedFetch;
  readonly now?: () => number;
  /** Results are reused this long, so several widgets and refreshes do not hammer a provider. */
  readonly ttlMs?: number;
}

export class FeedService {
  private readonly cache = new Map<string, { at: number; result: Promise<FeedResult> }>();
  /** The last good result of each feed, whatever its range: what ISLX on iPhone is sent (latest()). */
  private readonly good = new Map<FeedId, FeedData>();

  constructor(private readonly deps: FeedServiceDeps) {}

  read(id: FeedId, options: FeedOptions, force = false): Promise<FeedResult> {
    if (!this.deps.connected(id)) return Promise.resolve({ ok: false, id, reason: 'disconnected', message: `Connect ${nameOf(id)} in Settings › Integrations.` });
    const now = (this.deps.now ?? Date.now)();
    const key = `${id}|${options.range}|${options.filter}|${options.view}`;
    const hit = this.cache.get(key);
    if (hit && !force && now - hit.at < (this.deps.ttlMs ?? 45_000)) return hit.result;
    const result = readFeed(id, { values: this.deps.values(id), options, fetch: this.deps.fetch, now });
    this.cache.set(key, { at: now, result });
    // A failure is not worth keeping: the next refresh tries again.
    void result.then((r) => {
      if (!r.ok) this.cache.delete(key);
      else this.good.set(id, r);
    });
    return result;
  }

  /** The last good result of each feed still connected and read within `maxAgeMs`. Holds no secret: data only. */
  latest(maxAgeMs = LATEST_FEED_MAX_AGE_MS): FeedData[] {
    const now = (this.deps.now ?? Date.now)();
    return [...this.good.values()].filter((d) => this.deps.connected(d.id) && now - Date.parse(d.fetchedAt) <= maxAgeMs);
  }

  /** Drop cached reads, e.g. after a key is rotated or removed. */
  clear(): void {
    this.cache.clear();
    this.good.clear();
  }

  /** The configured host for self-hosted PostHog / Sentry, for the link check. */
  savedHost(id: FeedId): string | null {
    const h = this.deps.values(id).host;
    try {
      return h ? new URL(h).hostname : null;
    } catch {
      return null;
    }
  }
}

export type Handle = (channel: string, fn: (...args: never[]) => unknown) => void;

export function registerFeedsIpc(handle: Handle, service: () => FeedService, openExternal: (url: string) => Promise<void> | void): void {
  const h = handle as (channel: string, fn: (...args: unknown[]) => unknown) => void;
  h(FEED_CHANNELS.read, (rawId, options, force) => {
    if (!isFeedId(rawId)) throw new Error('SkimpCode: unknown feed');
    return service().read(rawId, normalizeFeedOptions(rawId, options), force === true);
  });
  h(FEED_CHANNELS.latest, () => service().latest());
  h(FEED_CHANNELS.open, async (rawId, url) => {
    if (!isFeedId(rawId) || typeof url !== 'string') throw new Error('SkimpCode: unknown feed link');
    if (!feedLinkAllowed(rawId, url, service().savedHost(rawId))) throw new Error('SkimpCode: refusing a link outside the provider');
    await openExternal(url);
  });
}
