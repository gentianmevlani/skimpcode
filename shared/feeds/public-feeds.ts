/**
 * Studio Home's public feeds: keyless public endpoints read in main (the renderer's CSP reaches no third-party host).
 * HackerTube (YouTube links posted to Hacker News, after Morf's shared/home-feeds.ts), Hacker News, AI news (HN search),
 * open hackathons (Devpost's JSON listing), bug bounty programs (disclose.io's open diodb dataset, CC0) and markets
 * (CoinGecko, Yahoo). Pure parsers: no fetch, no clock, no DOM.
 */

export const PUBLIC_FEED_IDS = ['hackertube', 'news', 'ai-news', 'hackathons', 'bounties', 'markets', 'immunefi', 'repos', 'skills', 'plugins', 'launches'] as const;
export type PublicFeedId = (typeof PUBLIC_FEED_IDS)[number];
export const isPublicFeedId = (v: unknown): v is PublicFeedId => (PUBLIC_FEED_IDS as readonly unknown[]).includes(v);

export interface PublicItem {
  readonly id: string;
  readonly title: string;
  /** Where the item opens. */
  readonly url: string;
  /** A second line: source, dates, prize, program details. */
  readonly meta?: string;
  /** A short tag at the right: points, prize, "Bounty". */
  readonly badge?: string;
  /** Epoch ms, when the source gives one. */
  readonly at?: number | null;
  /** A wide picture as a data: URL (main reads it; the renderer reaches no image host): YouTube's thumbnail, or the week's first repository's own. */
  readonly thumb?: string;
  /** The story's picture. From a parser: an https image URL (Devpost's thumbnail). From main: a data: image, or absent. */
  readonly image?: string;
  /** A Hacker News story's comments page. */
  readonly discuss?: string;
  /** For quotes: price, change and a series to chart. */
  readonly price?: number;
  readonly changePct?: number | null;
  readonly series?: readonly number[];
  /** Numbers the widgets chart: HN points and comments, a hackathon's cash prize (USD) and sign-ups. */
  readonly points?: number;
  readonly comments?: number;
  readonly domain?: string;
  readonly prizeUsd?: number;
  readonly registrations?: number;
  /** "about 19 hours left" */
  readonly left?: string;
  /** disclose.io: 'full' | 'partial' | 'none' */
  readonly harbor?: 'full' | 'partial' | 'none';
}

/** `pending`: main is still reading pictures for some items; read again shortly (not forced) to get them. */
export type PublicFeedRead = { readonly ok: true; readonly items: readonly PublicItem[]; readonly at: number; readonly pending?: boolean } | { readonly ok: false; readonly message: string };

export const PUBLIC_FEED_HOME: Readonly<Record<PublicFeedId, string>> = {
  hackertube: 'https://hackertube.org/',
  news: 'https://news.ycombinator.com/',
  'ai-news': 'https://hn.algolia.com/?q=AI',
  hackathons: 'https://devpost.com/hackathons',
  bounties: 'https://disclose.io/programs/',
  markets: 'https://finance.yahoo.com/',
  immunefi: 'https://immunefi.com/bug-bounty/',
  repos: 'https://github.com/trending?since=weekly',
  skills: 'https://skills.sh/trending',
  plugins: 'https://claude.com/plugins',
  launches: 'https://www.producthunt.com/',
};

export const IMMUNEFI_URL = 'https://immunefi.com/public-api/bounties.json';

const day = (nowSec: number) => Math.floor(nowSec - 86_400);
const week = (nowSec: number) => Math.floor(nowSec - 7 * 86_400);
export const feedUrls = (id: Exclude<PublicFeedId, 'markets' | 'immunefi' | 'repos' | 'skills' | 'plugins' | 'launches'>, nowSec: number): string => {
  switch (id) {
    case 'hackertube': return `https://hn.algolia.com/api/v1/search?query=youtube.com&restrictSearchableAttributes=url&tags=story&numericFilters=points%3E20,created_at_i%3E${Math.floor(nowSec - 30 * 86_400)}&hitsPerPage=100`;
    case 'news': return `https://hn.algolia.com/api/v1/search?tags=story&numericFilters=created_at_i%3E${day(nowSec)}&hitsPerPage=40`;
    case 'ai-news': return `https://hn.algolia.com/api/v1/search?query=AI%20LLM%20GPT%20Claude%20model&optionalWords=AI%20LLM%20GPT%20Claude%20model&tags=story&numericFilters=points%3E40,created_at_i%3E${week(nowSec)}&hitsPerPage=40`;
    case 'hackathons': return 'https://devpost.com/api/hackathons?order_by=recently-added&status[]=open&status[]=upcoming';
    case 'bounties': return 'https://raw.githubusercontent.com/disclose/diodb/master/program-list.json';
  }
};
export const CRYPTO_URL = 'https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=bitcoin,ethereum,solana&sparkline=true&price_change_percentage=24h';
export const STOCK_SYMBOLS = ['^GSPC', '^IXIC', 'NVDA', 'AAPL'] as const;
export const yahooUrl = (symbol: string) => `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=5d&interval=1h`;

const MAX_ITEMS = 40;
const text = (v: unknown, max = 300): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** An http(s) address, upgraded to https; null for anything else. */
export function webLink(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol === 'http:') u.protocol = 'https:';
    return u.protocol === 'https:' && !u.username && !u.password ? u.toString() : null;
  } catch {
    return null;
  }
}
/** An https URL on a public host name (no localhost, .local/.internal names or IP literals); null otherwise. */
export function publicImageUrl(raw: unknown): string | null {
  const link = webLink(raw);
  if (!link) return null;
  const h = new URL(link).hostname.toLowerCase();
  if (h === 'localhost' || /\.(local|internal|localhost|home|lan)$/.test(h) || /^[\d.]+$/.test(h) || h.includes(':') || !h.includes('.')) return null;
  return link;
}

const decodeAttr = (v: string) => v.replace(/&amp;/g, '&').replace(/&#0*38;/g, '&').replace(/&quot;/g, '"').replace(/&#x2F;/gi, '/');

/** A page's share picture (og:image, then twitter:image), absolute and on a public host; null when it names none. */
export function pageImage(html: string, pageUrl: string): string | null {
  for (const name of ['og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image', 'twitter:image:src']) {
    for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
      const tag = m[0];
      const key = /\b(?:property|name)\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase();
      if (key !== name) continue;
      const content = /\bcontent\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
      if (!content) continue;
      try {
        const found = publicImageUrl(new URL(decodeAttr(content.trim()), pageUrl).toString());
        if (found) return found;
      } catch { /* not a URL */ }
    }
  }
  return null;
}

/** A list's object entries only: a null or stray value is skipped rather than losing the whole feed. */
const records = (list: unknown): Record<string, unknown>[] =>
  Array.isArray(list) ? list.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : [];
const hits = (json: unknown): Record<string, unknown>[] =>
  json && typeof json === 'object' ? records((json as { hits?: unknown }).hits) : [];
const hnItem = (id: string) => `https://news.ycombinator.com/item?id=${id}`;
const host = (url: string) => new URL(url).hostname.replace(/^www\./, '');

export function parseHnStories(json: unknown): PublicItem[] {
  const out: PublicItem[] = [];
  for (const h of hits(json)) {
    const id = text(h.objectID, 20);
    const title = text(h.title);
    if (!/^\d+$/.test(id) || !title) continue;
    const url = webLink(h.url) ?? hnItem(id);
    const at = num(h.created_at_i);
    const points = num(h.points) ?? 0;
    const comments = num(h.num_comments) ?? 0;
    out.push({ id: `hn-${id}`, title, url, domain: host(url), meta: `${host(url)} · ${comments} comments`, badge: `${points}`, points, comments, discuss: hnItem(id), at: at === null ? null : at * 1000 });
  }
  return out.sort((a, b) => (b.points ?? 0) - (a.points ?? 0)).slice(0, MAX_ITEMS);
}

/** The 11-character id of a YouTube watch, short or embed link; null for anything else. */
export function youTubeId(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  const h = u.hostname.replace(/^(www\.|m\.)/, '');
  let id: string | null = null;
  if (h === 'youtu.be') id = u.pathname.slice(1).split('/')[0] ?? null;
  else if (h === 'youtube.com') id = u.pathname === '/watch' ? u.searchParams.get('v') : (/^\/(embed|shorts|live)\/([^/?#]+)/.exec(u.pathname)?.[2] ?? null);
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}

export function parseHnVideos(json: unknown): PublicItem[] {
  const out: PublicItem[] = [];
  const seen = new Set<string>();
  for (const h of hits(json)) {
    const id = text(h.objectID, 20);
    const title = text(h.title);
    const url = webLink(h.url);
    const videoId = url ? youTubeId(url) : null;
    if (!/^\d+$/.test(id) || !title || !videoId || seen.has(videoId)) continue;
    seen.add(videoId);
    const at = num(h.created_at_i);
    out.push({ id: `yt-${videoId}`, title, url: `https://www.youtube.com/watch?v=${videoId}`, meta: `${num(h.points) ?? 0} points on HN`, points: num(h.points) ?? 0, comments: num(h.num_comments) ?? 0, thumb: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`, at: at === null ? null : at * 1000 });
  }
  return out.slice(0, MAX_ITEMS);
}

const stripHtml = (s: string) => s.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();

/** Devpost's open hackathons. Prize is HTML ("$<span>20,000</span>"); $0 with other prizes reads "Non-cash prizes"; a missing one says nothing. */
export function parseDevpost(json: unknown): PublicItem[] {
  const list = (json as { hackathons?: unknown } | null)?.hackathons;
  const out: PublicItem[] = [];
  for (const h of records(list)) {
    const title = text(h.title);
    const url = webLink(h.url);
    if (!title || !url) continue;
    const prizeRaw = typeof h.prize_amount === 'string' ? stripHtml(h.prize_amount) : '';
    const other = num((h.prizes_counts as { other?: unknown } | undefined)?.other) ?? 0;
    const prize = !prizeRaw ? '' : /^\D*0$/.test(prizeRaw.replace(/\s/g, '')) ? (other > 0 ? 'Non-cash prizes' : '') : prizeRaw.replace(/\s+/g, '');
    const parts = [text(h.submission_period_dates, 60), text(h.time_left_to_submission, 60), text(h.displayed_location && (h.displayed_location as { location?: unknown }).location, 60), h.invite_only ? 'Invite only' : ''].filter(Boolean);
    const prizeUsd = /^\$/.test(prize) ? Number(prize.replace(/[^\d.]/g, '')) || 0 : 0;
    const image = publicImageUrl(typeof h.thumbnail_url === 'string' && h.thumbnail_url.startsWith('//') ? `https:${h.thumbnail_url}` : h.thumbnail_url);
    out.push({
      id: `dp-${text(String(h.id ?? title), 40)}`, title, url, meta: parts.join(' · '), badge: prize || undefined, prizeUsd, ...(image ? { image } : {}),
      registrations: num(h.registrations_count) ?? 0, left: text(h.time_left_to_submission, 60), domain: text(h.organization_name, 60) || undefined,
    });
  }
  return out.slice(0, MAX_ITEMS);
}

/** disclose.io's programs that pay a bounty, newest launch first. */
export function parseDiodb(json: unknown): PublicItem[] {
  if (!Array.isArray(json)) return [];
  const out: (PublicItem & { launched: number })[] = [];
  for (const p of json as Record<string, unknown>[]) {
    if (p?.offers_bounty !== 'yes' || p.policy_url_status === 'dead') continue;
    const title = text(p.program_name, 120);
    const url = webLink(p.policy_url);
    if (!title || !url) continue;
    const launched = Date.parse(text(p.launch_date, 30));
    const parts = [host(url), p.safe_harbor === 'full' ? 'Full safe harbor' : p.safe_harbor === 'partial' ? 'Partial safe harbor' : '', p.offers_swag ? 'Swag' : ''].filter(Boolean);
    const harbor = p.safe_harbor === 'full' ? 'full' : p.safe_harbor === 'partial' ? 'partial' : 'none';
    out.push({ id: `dio-${title}`, title, url, domain: host(url), harbor, meta: parts.join(' · '), badge: 'Bounty', at: Number.isFinite(launched) ? launched : null, launched: Number.isFinite(launched) ? launched : 0 });
  }
  return out.sort((a, b) => b.launched - a.launched).slice(0, MAX_ITEMS).map(({ launched: _l, ...i }) => i);
}

/** Immunefi's own public list: open programs anyone may enter, the largest payout first. */
export function parseImmunefi(json: unknown): PublicItem[] {
  if (!Array.isArray(json)) return [];
  const words = (v: unknown) => (Array.isArray(v) ? v : []).map((x) => text(x, 40)).filter(Boolean);
  return (json as Record<string, unknown>[]).flatMap((p): PublicItem[] => {
    const slug = text(p?.slug, 100);
    const title = text(p?.project, 120);
    if (!title || !/^[\w.-]+$/.test(slug) || p.inviteOnly === true || p.isPaused === true) return [];
    const ends = Date.parse(text(p.endDate, 40));
    if (Number.isFinite(ends) && ends < Date.now()) return [];
    const launched = Date.parse(text(p.launchDate, 40));
    const image = publicImageUrl(p.logo);
    return [{
      id: `immunefi-${slug}`, title, url: `https://immunefi.com/bug-bounty/${slug}/information/`, domain: 'immunefi.com',
      meta: [...words(p.programType), ...words(p.ecosystem).slice(0, 3)].join(' · '), badge: p.kyc === true ? 'ID check' : '',
      prizeUsd: num(p.maxBounty) ?? 0, at: Number.isFinite(launched) ? launched : null, ...(image ? { image } : {}),
    }];
  }).sort((a, b) => b.prizeUsd! - a.prizeUsd!);
}

/** Immunefi's open programs prioritized by activity in the last 24 hours (updatedDate / launchDate), breaking same-day ties by payout. */
export function parseRecentImmunefi(json: unknown, now = Date.now()): PublicItem[] {
  if (!Array.isArray(json)) return [];
  const words = (v: unknown) => (Array.isArray(v) ? v : []).map((x) => text(x, 40)).filter(Boolean);
  const cutoff = now - 86_400_000;
  type Row = { readonly item: PublicItem; readonly freshAt: number; readonly in24h: boolean };
  const rows: Row[] = (json as Record<string, unknown>[]).flatMap((p): Row[] => {
    const slug = text(p?.slug, 100);
    const title = text(p?.project, 120);
    if (!title || !/^[\w.-]+$/.test(slug) || p.inviteOnly === true || p.isPaused === true) return [];
    const ends = Date.parse(text(p.endDate, 40));
    if (Number.isFinite(ends) && ends < now) return [];
    const updated = Date.parse(text(p.updatedDate, 40));
    const launched = Date.parse(text(p.launchDate, 40));
    const freshAt = Math.max(Number.isFinite(updated) ? updated : 0, Number.isFinite(launched) ? launched : 0);
    const image = publicImageUrl(p.logo);
    return [{
      freshAt,
      in24h: freshAt > 0 && freshAt >= cutoff,
      item: {
        id: `immunefi-${slug}`, title, url: `https://immunefi.com/bug-bounty/${slug}/information/`, domain: 'immunefi.com',
        meta: [...words(p.programType), ...words(p.ecosystem).slice(0, 3)].join(' · '), badge: p.kyc === true ? 'ID check' : '',
        prizeUsd: num(p.maxBounty) ?? 0, at: freshAt > 0 ? freshAt : null, ...(image ? { image } : {}),
      },
    }];
  });
  return rows
    .sort((a, b) => {
      if (a.in24h !== b.in24h) return a.in24h ? -1 : 1;
      if (a.in24h && b.in24h) return (b.item.prizeUsd! - a.item.prizeUsd!) || (b.freshAt - a.freshAt);
      const dayA = Math.floor(a.freshAt / 86_400_000);
      const dayB = Math.floor(b.freshAt / 86_400_000);
      return (dayB - dayA) || (b.item.prizeUsd! - a.item.prizeUsd!) || (b.freshAt - a.freshAt);
    })
    .slice(0, MAX_ITEMS)
    .map((r) => r.item);
}

/** At most `max` evenly spaced points, always ending on the latest. */
export function thin(series: readonly number[], max = 48): number[] {
  const clean = series.filter((v) => Number.isFinite(v));
  if (clean.length <= max) return clean;
  const step = (clean.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => clean[Math.round(i * step)]!);
}

export function parseCoinGecko(json: unknown): PublicItem[] {
  if (!Array.isArray(json)) return [];
  const out: PublicItem[] = [];
  for (const c of json as Record<string, unknown>[]) {
    const price = num(c?.current_price);
    const symbol = text(c?.symbol, 12).toUpperCase();
    if (price === null || !symbol) continue;
    const spark = (c.sparkline_in_7d as { price?: unknown } | undefined)?.price;
    out.push({
      id: `cg-${symbol}`, title: symbol, meta: text(c.name, 60), url: `https://www.coingecko.com/en/coins/${encodeURIComponent(text(c.id, 40))}`,
      price, changePct: num(c.price_change_percentage_24h), series: thin(Array.isArray(spark) ? (spark as unknown[]).filter((v): v is number => typeof v === 'number') : []),
    });
  }
  return out;
}

export function parseYahoo(json: unknown, symbol: string): PublicItem | null {
  const result = (json as { chart?: { result?: unknown[] } } | null)?.chart?.result?.[0] as { meta?: Record<string, unknown>; indicators?: { quote?: { close?: unknown[] }[] } } | undefined;
  const meta = result?.meta;
  const price = num(meta?.regularMarketPrice);
  if (!meta || price === null) return null;
  const prev = num(meta.chartPreviousClose) ?? num(meta.previousClose);
  const closes = (result?.indicators?.quote?.[0]?.close ?? []).filter((v): v is number => typeof v === 'number');
  const sym = text(meta.symbol, 12) || symbol;
  return {
    id: `yf-${sym}`, title: sym.replace(/^\^/, ''), meta: text(meta.shortName, 60) || sym, url: `https://finance.yahoo.com/quote/${encodeURIComponent(sym)}`,
    price, changePct: prev ? ((price - prev) / prev) * 100 : null, series: thin(closes),
  };
}

/* ---------- apps pinned to Home (the native picker in main; the renderer never names a path) ---------- */

export interface PinnedApp {
  readonly id: string;
  readonly name: string;
  /** The app's own icon as a PNG data URL, or null. */
  readonly icon: string | null;
}
export const MAX_PINNED_APPS = 24;
