/**
 * Where a project is published and found: npm, PyPI, Open VSX, the VS Code Marketplace, Google Search Console and Bing
 * Webmaster Tools. Read-only, and parsed to the same FeedData summary as every other feed. Each lists what it can narrow
 * to (a package, an extension, a site) in `views`, so Home › Analytics can show one project.
 */
import { createSign } from 'node:crypto';
import type { FeedData, FeedItem, FeedPoint } from '../../shared/feeds/integration-feeds.js';
import { RANGE_DAYS } from '../../shared/feeds/integration-feeds.js';
import { arr, clip, FeedHttpError, getJson, num, obj, soft, str, type FeedContext } from './integration-feeds.js';

const DAY = 86_400_000;
const LISTED = 20;
const iso = (ctx: FeedContext) => new Date(ctx.now).toISOString();
const ymd = (t: number) => new Date(t).toISOString().slice(0, 10);
const n = (v: number) => v.toLocaleString('en-US');
const days = (ctx: FeedContext) => Math.max(7, RANGE_DAYS[ctx.options.range]);
const names = (raw: string | undefined) => [...new Set(str(raw).split(/[\s,]+/).filter(Boolean))];
const sum = (points: readonly FeedPoint[]) => points.reduce((a, p) => a + p.v, 0);
/** Several daily series added up by day, oldest first. */
const addUp = (all: readonly (readonly FeedPoint[])[]): FeedPoint[] => {
  const by = new Map<number, number>();
  for (const p of all.flat()) by.set(p.t, (by.get(p.t) ?? 0) + p.v);
  return [...by].sort((a, b) => a[0] - b[0]).map(([t, v]) => ({ t, v }));
};

// ── npm ───────────────────────────────────────────────────────────────────

export async function npm(ctx: FeedContext): Promise<FeedData> {
  const owner = str(ctx.values.owner).replace(/^~/, '');
  if (!owner) throw new FeedHttpError(401, 'vault');
  const text = owner.startsWith('@') ? `scope:${owner.slice(1)}` : `maintainer:${owner}`;
  const found = arr(obj(await getJson(ctx, `https://registry.npmjs.org/-/v1/search?size=250&text=${encodeURIComponent(text)}`, {})).objects).map(obj)
    // The search is fuzzy, so only what really belongs to the scope or the person is kept.
    .filter((o) => { const p = obj(o.package); return owner.startsWith('@') ? str(p.name).startsWith(`${owner}/`) : arr(p.maintainers).some((m) => str(obj(m).username) === owner); })
    .sort((a, b) => num(obj(b.downloads).monthly) - num(obj(a.downloads).monthly));
  if (!found.length) throw new FeedHttpError(404, 'registry.npmjs.org');
  const all = found.map((o) => obj(o.package));
  const shown = (ctx.options.view ? all.filter((p) => str(p.name) === ctx.options.view) : all).slice(0, LISTED);
  const missing: string[] = [];
  const rows = await Promise.all(shown.map(async (p) => {
    const name = str(p.name);
    const read = await soft(getJson(ctx, `https://api.npmjs.org/downloads/range/${ymd(ctx.now - days(ctx) * DAY)}:${ymd(ctx.now - DAY)}/${name.split('/').map(encodeURIComponent).join('/')}`, {}), missing, `downloads of ${name}`);
    return { name, version: str(p.version), at: str(p.date), points: arr(obj(read).downloads).map(obj).map((d) => ({ t: Date.parse(str(d.day)), v: num(d.downloads) })) };
  }));
  rows.sort((a, b) => sum(b.points) - sum(a.points));
  const points = addUp(rows.map((r) => r.points));
  return {
    ok: true, id: 'npm', fetchedAt: iso(ctx), account: owner,
    metrics: [
      { key: 'downloads', label: 'Downloads', value: sum(points), format: 'count' },
      { key: 'packages', label: 'Packages', value: ctx.options.view ? shown.length : all.length, format: 'count', ...(!ctx.options.view && all.length > LISTED ? { note: `downloads of the top ${LISTED}` } : {}) },
    ],
    series: { label: 'Downloads', format: 'count', bucket: 'day', points },
    items: rows.map((r): FeedItem => ({ id: r.name, title: r.name, subtitle: r.version, value: n(sum(r.points)), ...(r.at ? { at: r.at } : {}), url: `https://www.npmjs.com/package/${r.name}` })),
    itemsLabel: 'Packages', dashboardUrl: owner.startsWith('@') ? `https://www.npmjs.com/org/${owner.slice(1)}` : `https://www.npmjs.com/~${owner}`,
    views: all.map((p) => ({ value: str(p.name), label: str(p.name) })), view: ctx.options.view,
    ...(missing.length ? { partial: `npm did not answer for ${clip(missing.join(', '), 120)}.` } : {}),
  };
}

// ── PyPI ──────────────────────────────────────────────────────────────────

export async function pypi(ctx: FeedContext): Promise<FeedData> {
  const all = names(ctx.values.packages).slice(0, 10);
  if (!all.length) throw new FeedHttpError(401, 'vault');
  const shown = ctx.options.view ? all.filter((p) => p === ctx.options.view) : all;
  const missing: string[] = [];
  const from = ctx.now - (days(ctx) + 1) * DAY;
  const rows: { name: string; points: FeedPoint[] }[] = [];
  // One at a time: pypistats.org turns away bursts.
  for (const name of shown) {
    const read = await soft(getJson(ctx, `https://pypistats.org/api/packages/${encodeURIComponent(name.toLowerCase())}/overall?mirrors=false`, {}), missing, name);
    rows.push({ name, points: arr(obj(read).data).map(obj).map((d) => ({ t: Date.parse(str(d.date)), v: num(d.downloads) })).filter((p) => p.t >= from) });
  }
  if (missing.length === shown.length) throw new FeedHttpError(missing.some((m) => m.includes('rate')) ? 429 : 404, 'pypistats.org');
  rows.sort((a, b) => sum(b.points) - sum(a.points));
  const points = addUp(rows.map((r) => r.points));
  return {
    ok: true, id: 'pypi', fetchedAt: iso(ctx), account: null,
    metrics: [{ key: 'downloads', label: 'Downloads', value: sum(points), format: 'count' }, { key: 'packages', label: 'Packages', value: shown.length, format: 'count' }],
    series: { label: 'Downloads', format: 'count', bucket: 'day', points },
    items: rows.map((r) => ({ id: r.name, title: r.name, value: n(sum(r.points)), url: `https://pypi.org/project/${encodeURIComponent(r.name)}/` })),
    itemsLabel: 'Packages', dashboardUrl: 'https://pypi.org/manage/projects/',
    views: all.map((p) => ({ value: p, label: p })), view: ctx.options.view,
    ...(missing.length ? { partial: `No numbers for ${missing.join(', ')}.` } : {}),
  };
}

// ── Extension stores: both publish totals since launch, not a daily history ──

interface Extension { readonly id: string; readonly name: string; readonly total: number; readonly rating: number | null; readonly version: string; readonly at: string; readonly url: string }
function extensions(ctx: FeedContext, id: 'openvsx' | 'vsmarketplace', account: string, word: string, all: readonly Extension[], dashboardUrl: string, partial?: string): FeedData {
  if (!all.length) throw new FeedHttpError(404, id);
  const shown = [...(ctx.options.view ? all.filter((e) => e.id === ctx.options.view) : all)].sort((a, b) => b.total - a.total);
  const rated = shown.filter((e) => e.rating);
  return {
    ok: true, id, fetchedAt: iso(ctx), account,
    metrics: [
      { key: 'total', label: word, value: shown.reduce((a, e) => a + e.total, 0), format: 'count', note: 'since launch' },
      { key: 'extensions', label: 'Extensions', value: shown.length, format: 'count' },
      { key: 'rating', label: 'Rating', value: rated.length ? Math.round((rated.reduce((a, e) => a + e.rating!, 0) / rated.length) * 10) / 10 : null, format: 'count' },
    ],
    series: null,
    items: shown.map((e) => ({ id: e.id, title: e.name, subtitle: e.version, value: n(e.total), ...(e.at ? { at: e.at } : {}), url: e.url })),
    itemsLabel: 'Extensions', dashboardUrl, views: all.map((e) => ({ value: e.id, label: e.name })), view: ctx.options.view, ...(partial ? { partial } : {}),
  };
}

export async function openvsx(ctx: FeedContext): Promise<FeedData> {
  const ns = str(ctx.values.namespace);
  if (!ns) throw new FeedHttpError(401, 'vault');
  const listed = Object.keys(obj(obj(await getJson(ctx, `https://open-vsx.org/api/${encodeURIComponent(ns)}`, {})).extensions));
  const missing: string[] = [];
  const all = (await Promise.all(listed.slice(0, LISTED).map((e) => soft(getJson(ctx, `https://open-vsx.org/api/${encodeURIComponent(ns)}/${encodeURIComponent(e)}`, {}), missing, e)))).filter(Boolean).map(obj);
  return extensions(ctx, 'openvsx', ns, 'Downloads', all.map((e) => ({
    id: str(e.name), name: str(e.displayName) || str(e.name), total: num(e.downloadCount), rating: num(e.averageRating) || null, version: str(e.version), at: str(e.timestamp), url: `https://open-vsx.org/extension/${ns}/${str(e.name)}`,
  })), `https://open-vsx.org/namespace/${ns}`, listed.length > LISTED ? `Showing ${LISTED} of ${listed.length} extensions.` : undefined);
}

export async function vsmarketplace(ctx: FeedContext): Promise<FeedData> {
  const publisher = str(ctx.values.publisher);
  if (!publisher) throw new FeedHttpError(401, 'vault');
  const body = JSON.stringify({ filters: [{ criteria: [{ filterType: 10, value: `publisher:"${publisher}"` }, { filterType: 8, value: 'Microsoft.VisualStudio.Code' }], pageNumber: 1, pageSize: 100, sortBy: 4, sortOrder: 0 }], flags: 0x100 | 0x200 });
  const read = obj(await getJson(ctx, 'https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery', { accept: 'application/json;api-version=7.2-preview.1' }, { method: 'POST', body }));
  // The search also returns publishers with a similar name.
  const mine = arr(obj(arr(read.results)[0]).extensions).map(obj).filter((e) => str(obj(e.publisher).publisherName).toLowerCase() === publisher.toLowerCase());
  return extensions(ctx, 'vsmarketplace', publisher, 'Installs', mine.map((e) => {
    const stat = (k: string) => num(arr(e.statistics).map(obj).find((s) => s.statisticName === k)?.value);
    return { id: str(e.extensionName), name: str(e.displayName) || str(e.extensionName), total: stat('install'), rating: stat('averagerating') || null, version: str(obj(arr(e.versions)[0]).version), at: str(e.lastUpdated), url: `https://marketplace.visualstudio.com/items?itemName=${publisher}.${str(e.extensionName)}` };
  }), `https://marketplace.visualstudio.com/manage/publishers/${publisher}`);
}

// ── Search ────────────────────────────────────────────────────────────────

const siteName = (url: string) => url.replace(/^sc-domain:|^https?:\/\//, '').replace(/\/$/, '');
interface Found { readonly clicks: number; readonly impressions: number; readonly position: number | null }
const searchMetrics = (f: Found): FeedData['metrics'] => [
  { key: 'clicks', label: 'Clicks', value: f.clicks, format: 'count' },
  { key: 'impressions', label: 'Impressions', value: f.impressions, format: 'count' },
  { key: 'ctr', label: 'Click rate', value: f.impressions ? Math.round((f.clicks / f.impressions) * 1000) / 10 : null, format: 'percent' },
  { key: 'position', label: 'Average place', value: f.position === null ? null : Math.round(f.position * 10) / 10, format: 'count' },
];

/** A Google service account signs its own short-lived token, so nothing expires and there is no browser sign-in. */
async function googleToken(ctx: FeedContext): Promise<string> {
  let key: Record<string, unknown>;
  try { key = obj(JSON.parse(str(ctx.values.serviceAccount))); } catch { throw new FeedHttpError(401, 'oauth2.googleapis.com'); }
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const at = Math.floor(ctx.now / 1000);
  const claim = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: str(key.client_email), scope: 'https://www.googleapis.com/auth/webmasters.readonly', aud: 'https://oauth2.googleapis.com/token', iat: at, exp: at + 3600 })}`;
  let signature: string;
  try { signature = createSign('RSA-SHA256').update(claim).sign(str(key.private_key), 'base64url'); } catch { throw new FeedHttpError(401, 'oauth2.googleapis.com'); }
  const body = new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${claim}.${signature}` }).toString();
  return str(obj(await getJson(ctx, 'https://oauth2.googleapis.com/token', { 'content-type': 'application/x-www-form-urlencoded' }, { method: 'POST', body })).access_token);
}

export async function gsc(ctx: FeedContext): Promise<FeedData> {
  if (!ctx.values.serviceAccount) throw new FeedHttpError(401, 'vault');
  const h = { authorization: `Bearer ${await googleToken(ctx)}` };
  const api = 'https://www.googleapis.com/webmasters/v3/sites';
  const sites = arr(obj(await getJson(ctx, api, h)).siteEntry).map((s) => str(obj(s).siteUrl)).filter(Boolean);
  const site = sites.find((s) => s === ctx.options.view) ?? sites[0];
  if (!site) throw new FeedHttpError(403, 'www.googleapis.com');
  // Google finishes a day's numbers two to three days later.
  const range = { startDate: ymd(ctx.now - (days(ctx) + 2) * DAY), endDate: ymd(ctx.now - 2 * DAY) };
  const query = async (dimensions: readonly string[], rowLimit: number) => arr(obj(await getJson(ctx, `${api}/${encodeURIComponent(site)}/searchAnalytics/query`, h, { method: 'POST', body: JSON.stringify({ ...range, dimensions, rowLimit }) })).rows).map(obj);
  const [total, byDay, queries] = await Promise.all([query([], 1), query(['date'], 100), query(['query'], 25)]);
  const t = obj(total[0]);
  return {
    ok: true, id: 'gsc', fetchedAt: iso(ctx), account: siteName(site),
    metrics: searchMetrics({ clicks: num(t.clicks), impressions: num(t.impressions), position: total.length ? num(t.position) : null }),
    series: { label: 'Clicks', format: 'count', bucket: 'day', points: byDay.map((r) => ({ t: Date.parse(str(arr(r.keys)[0])), v: num(r.clicks) })) },
    items: queries.map((r) => ({ id: str(arr(r.keys)[0]), title: str(arr(r.keys)[0]), subtitle: `place ${num(r.position).toFixed(1)}`, value: n(num(r.clicks)) })),
    itemsLabel: 'Top searches', dashboardUrl: `https://search.google.com/search-console?resource_id=${encodeURIComponent(site)}`,
    views: sites.map((s) => ({ value: s, label: siteName(s) })), view: site,
  };
}

/** Bing writes dates as /Date(1316156400000-0700)/. */
export const bingDate = (v: unknown): number => Number(/\((-?\d+)/.exec(str(v))?.[1] ?? NaN);

export async function bing(ctx: FeedContext): Promise<FeedData> {
  const apiKey = str(ctx.values.apiKey);
  if (!apiKey) throw new FeedHttpError(401, 'vault');
  // Bing takes the key only in the address; it is never logged or shown.
  const call = async (method: string, site?: string) => arr(obj(await getJson(ctx, `https://ssl.bing.com/webmaster/api.svc/json/${method}?${new URLSearchParams({ apikey: apiKey, ...(site ? { siteUrl: site } : {}) })}`, {})).d).map(obj);
  const sites = (await call('GetUserSites')).filter((s) => s.IsVerified !== false).map((s) => str(s.Url)).filter(Boolean);
  const site = sites.find((s) => s === ctx.options.view) ?? sites[0];
  if (!site) throw new FeedHttpError(404, 'ssl.bing.com');
  const missing: string[] = [];
  const [traffic, queries, crawl] = await Promise.all([call('GetRankAndTrafficStats', site), soft(call('GetQueryStats', site), missing, 'searches'), soft(call('GetCrawlStats', site), missing, 'the index')]);
  const from = ctx.now - (days(ctx) + 2) * DAY;
  const rows = traffic.map((r) => ({ t: bingDate(r.Date), clicks: num(r.Clicks), impressions: num(r.Impressions) })).filter((r) => r.t >= from).sort((a, b) => a.t - b.t);
  const indexed = [...(crawl ?? [])].sort((a, b) => bingDate(b.Date) - bingDate(a.Date))[0];
  const found = new Map<string, number>();
  for (const q of queries ?? []) if (bingDate(q.Date) >= from) found.set(str(q.Query), (found.get(str(q.Query)) ?? 0) + num(q.Clicks));
  return {
    ok: true, id: 'bing', fetchedAt: iso(ctx), account: siteName(site),
    metrics: [
      ...searchMetrics({ clicks: rows.reduce((a, r) => a + r.clicks, 0), impressions: rows.reduce((a, r) => a + r.impressions, 0), position: null }).slice(0, 3),
      { key: 'indexed', label: 'Pages indexed', value: indexed ? num(indexed.InIndex) : null, format: 'count' },
    ],
    series: { label: 'Clicks', format: 'count', bucket: 'day', points: rows.map((r) => ({ t: r.t, v: r.clicks })) },
    items: [...found].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([q, v]) => ({ id: q, title: q, value: n(v) })),
    itemsLabel: 'Top searches', dashboardUrl: `https://www.bing.com/webmasters/home?siteUrl=${encodeURIComponent(site)}`,
    views: sites.map((s) => ({ value: s, label: siteName(s) })), view: site,
    ...(missing.length ? { partial: `Bing would not share ${missing.join(', ')}.` } : {}),
  };
}

/** Cloudflare's daily traffic for up to ten domains, or null when the token cannot read analytics. */
export async function cloudflareTraffic(ctx: FeedContext, zones: readonly string[]): Promise<{ readonly visitors: FeedPoint[]; readonly requests: number; readonly pageViews: number; readonly threats: number } | null> {
  if (!zones.length) return null;
  const query = `query($z:[string!],$a:Date!,$b:Date!){viewer{zones(filter:{zoneTag_in:$z}){httpRequests1dGroups(limit:40,filter:{date_geq:$a,date_leq:$b}){dimensions{date} sum{requests pageViews threats} uniq{uniques}}}}}`;
  try {
    const read = obj(await getJson(ctx, 'https://api.cloudflare.com/client/v4/graphql', { authorization: `Bearer ${str(ctx.values.apiKey)}` }, {
      method: 'POST', body: JSON.stringify({ query, variables: { z: zones.slice(0, 10), a: ymd(ctx.now - (days(ctx) - 1) * DAY), b: ymd(ctx.now) } }),
    }));
    if (arr(read.errors).length) return null;
    const rows = arr(obj(obj(read.data).viewer).zones).flatMap((z) => arr(obj(z).httpRequests1dGroups)).map(obj);
    const total = (k: string) => rows.reduce((a, r) => a + num(obj(r.sum)[k]), 0);
    return { visitors: addUp([rows.map((r) => ({ t: Date.parse(str(obj(r.dimensions).date)), v: num(obj(r.uniq).uniques) }))]), requests: total('requests'), pageViews: total('pageViews'), threats: total('threats') };
  } catch (err) {
    if (err instanceof FeedHttpError) return null;
    throw err;
  }
}
