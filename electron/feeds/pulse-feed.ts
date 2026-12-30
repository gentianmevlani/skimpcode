/**
 * Pulse, read two ways. On the SkimpCode account: the visits of the person's own sites (accountPulse). Or from a Pulse
 * server they run (pulse): site views, npm and desktop downloads, and Stripe and Paddle money for every app, behind one
 * password and a session cookie. Read only.
 */
import type { FeedData, FeedItem, FeedSeries, PulseApp } from '../../shared/feeds/integration-feeds.js';
import type { PulseView } from '../../shared/pulse-sites.js';
import { arr, clip, FeedHttpError, getJson, num, obj, soft, str, type FeedContext } from './integration-feeds.js';

/** One session per server and password, kept in memory only. */
const sessions = new Map<string, string>();
const RECENT = 6;
const n = (v: number) => v.toLocaleString('en-US');
const usd = (cents: unknown, currency = 'usd') => (num(cents) / 100).toLocaleString('en-US', { style: 'currency', currency: /^[a-z]{3}$/i.test(currency) ? currency : 'usd' });

async function signIn(ctx: FeedContext, base: string, password: string): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12_000);
  try {
    const res = await ctx.fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'SkimpCode' }, body: JSON.stringify({ password }), signal: ctrl.signal });
    if (!res.ok) throw new FeedHttpError(res.status, new URL(base).host);
    // A server without a password set answers with no cookie, and needs none.
    return (res.headers?.getSetCookie() ?? []).map((c) => c.split(';')[0]).join('; ');
  } finally { clearTimeout(timer); }
}

export async function pulse(ctx: FeedContext): Promise<FeedData> {
  const { password } = ctx.values;
  const base = str(ctx.values.host).replace(/\/+$/, '');
  if (!password || !base.startsWith('https://')) throw new FeedHttpError(401, 'vault');
  const key = `${base}\n${password}`;
  const ask = async (path: string) => {
    const call = () => getJson(ctx, base + path, { cookie: sessions.get(key) ?? '' });
    if (!sessions.has(key)) sessions.set(key, await signIn(ctx, base, password));
    try { return await call(); } catch (e) {
      if (!(e instanceof FeedHttpError) || e.status !== 401) throw e;
      sessions.set(key, await signIn(ctx, base, password));
      return call();
    }
  };
  const { range, view } = ctx.options;
  const missing: string[] = [];
  const [read, more] = await Promise.all([
    ask(`/api/dashboard?range=${range}&app=${encodeURIComponent(view || 'all')}`).then(obj),
    view ? soft(ask(`/api/dashboard/app/${encodeURIComponent(view)}?range=${range}`), missing, 'the details').then((r) => (r ? obj(r) : null)) : null,
  ]);
  const total = obj(read.totals);
  const days = arr(read.series).map(obj);
  const series = (label: string, format: FeedSeries['format'], of: (d: Record<string, unknown>) => number): FeedSeries =>
    ({ label, format, bucket: 'day', points: days.map((d) => ({ t: Date.parse(str(d.day)), v: of(d) })) });
  const downloads = (d: Record<string, unknown>) => num(d.cliDownloads) + num(d.mcpDownloads) + num(d.desktopDownloads) + num(d.extensionDownloads);
  const apps = arr(read.apps).map(obj).map((a): PulseApp => ({
    id: str(a.slug), name: str(a.name) || str(a.slug), site: str(arr(a.domains)[0]), views: num(a.views), visitors: num(a.uniqueVisitors), cli: num(a.cliDownloads), mcp: num(a.mcpDownloads),
    desktop: num(a.desktopDownloads) + num(a.extensionDownloads), subscriptions: num(a.activeSubscriptions), mrr: num(a.mrrCents) / 100, revenue: num(a.revenueCents) / 100,
  }));
  const nameOf = (slug: unknown) => apps.find((a) => a.id === slug)?.name ?? str(slug);
  const views = series('Page views', 'count', (d) => num(d.views));
  // Customers' email addresses stay on the server: a sale is shown by what was bought.
  const sale = (t: Record<string, unknown>): FeedItem => ({ id: str(t.external_id), title: str(t.product_name) || 'Payment', subtitle: nameOf(t.app_slug), value: usd(num(t.amount_cents) - num(t.refunded_cents), str(t.currency) || 'usd'), at: str(t.occurred_at) });
  const list = (title: string, rows: unknown, make: (r: Record<string, unknown>) => readonly [string, number]) => {
    const items = arr(rows).map(obj).map(make).filter(([name]) => name).slice(0, RECENT).map(([name, v]): FeedItem => ({ id: name, title: name, value: n(v) }));
    return items.length ? [{ title, items }] : [];
  };
  const host = new URL(base).host;
  return {
    ok: true, id: 'pulse', fetchedAt: new Date(ctx.now).toISOString(), account: host,
    metrics: [
      { key: 'revenue', label: 'Revenue', value: num(total.revenueCents) / 100, format: 'money', currency: 'usd' },
      { key: 'mrr', label: 'Monthly recurring', value: num(total.mrrCents) / 100, format: 'money', currency: 'usd' },
      { key: 'views', label: 'Page views', value: num(total.views), format: 'count' },
      { key: 'visitors', label: 'Visitors', value: num(total.uniqueVisitors), format: 'count' },
      { key: 'downloads', label: 'Downloads', value: downloads(total), format: 'count' },
      { key: 'subscriptions', label: 'Subscribers', value: num(total.activeSubscriptions), format: 'count' },
    ],
    series: views, items: [], itemsLabel: 'Apps', dashboardUrl: `${base}/`,
    views: apps.filter((a) => !a.id.startsWith('__')).map((a) => ({ value: a.id, label: a.name })), view,
    pulse: {
      series: { views, downloads: series('Downloads', 'count', downloads), revenue: { ...series('Revenue', 'money', (d) => num(d.revenueCents) / 100), currency: 'usd' } },
      apps,
      sales: arr(read.recentTransactions).map(obj).slice(0, RECENT).map(sale),
      downloads: arr(read.recentDownloads).map(obj).slice(0, RECENT).map((d) => ({ id: str(d.id) || String(d.id), title: str(d.artifact), subtitle: [nameOf(d.app_slug), str(d.platform)].filter(Boolean).join(' · '), at: str(d.created_at) })),
      detail: more ? [
        ...list('Top pages', more.topPages, (r) => [str(r.path), num(r.views)]),
        ...list('Came from', more.topReferrers, (r) => [str(r.referrer), num(r.views)]),
        ...list('Packages', more.npmPackages, (r) => [str(r.package_name), num(r.range_downloads)]),
        ...list('Installers, since launch', [...arr(more.releaseAssets).map(obj), ...arr(more.directDownloads).map(obj)].map((r) => ({ name: str(r.asset_name) || str(r.artifact), v: num(r.download_count ?? r.downloads) })).sort((a, b) => b.v - a.v), (r) => [str(r.name), num(r.v)]),
      ] : [],
    },
    ...(missing.length ? { partial: `Pulse did not answer for ${clip(missing.join(', '), 120)}.` } : {}),
  };
}

/** The account's sites in the shape the page already draws. What the account does not measure yet is left out, never shown as zero. */
export function accountPulse(read: PulseView, view: string): FeedData {
  const sites = read.sites.filter((s) => s.connected);
  const one = sites.find((s) => s.id === view);
  const shown = one ? [one] : sites;
  const total = (of: 'views' | 'visitors') => shown.reduce((sum, s) => sum + s[of], 0);
  const daily = (label: string, of: 'views' | 'visitors'): FeedSeries => ({ label, format: 'count', bucket: 'day', points: read.days.map((d) => ({ t: Date.parse(d.day), v: d[of] })) });
  const views = daily('Page views', 'views');
  const none = (label: string, format: FeedSeries['format']): FeedSeries => ({ label, format, bucket: 'day', points: [] });
  const list = (title: string, rows: PulseView['pages']) => (rows.length ? [{ title, items: rows.slice(0, RECENT).map((r): FeedItem => ({ id: r.name, title: r.name, value: n(r.views) })) }] : []);
  return {
    ok: true, id: 'pulse', fetchedAt: new Date().toISOString(), account: null,
    metrics: [{ key: 'views', label: 'Page views', value: total('views'), format: 'count' }, { key: 'visitors', label: 'Visitors', value: total('visitors'), format: 'count' }],
    series: views, items: [], itemsLabel: 'Sites', dashboardUrl: '',
    views: sites.map((s) => ({ value: s.id, label: s.domain })), view: one ? view : '',
    pulse: {
      series: { views, visitors: daily('Visitors', 'visitors'), downloads: none('Downloads', 'count'), revenue: none('Revenue', 'money') },
      apps: sites.map((s): PulseApp => ({ id: s.id, name: s.domain, site: s.hosting ?? '', views: s.views, visitors: s.visitors, cli: 0, mcp: 0, desktop: 0, subscriptions: 0, mrr: 0, revenue: 0 })),
      sales: [], downloads: [], detail: one ? [...list('Top pages', read.pages), ...list('Came from', read.referrers)] : [],
    },
  };
}
