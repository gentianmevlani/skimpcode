/**
 * Home's public feeds, main side (shared/home-feeds.ts): news, recommended videos (each trade's YouTube channels, or
 * Hacker News's) and market prices from public,
 * keyless endpoints. Each read is cached (a busy Home never hammers a provider), bounded in time and size, and
 * links leave SkimpCode only if a feed served them: the renderer cannot ask main to open an arbitrary URL.
 */
import {
  CRYPTO_IDS,
  HACKERTUBE_URL,
  HN_VIDEO_URLS,
  hnMonthVideosUrl,
  isPublicImageUrl,
  HOME_FEED_CHANNELS,
  NEWS_SOURCES,
  STOCK_SYMBOLS,
  coinGeckoUrl,
  isNewsSourceId,
  parseCoinGecko,
  parseHnNews,
  parseHnVideos,
  parseRss,
  parseYahooChart,
  searchUrl,
  yahooChartUrl,
  type FeedRead,
  type Markets,
  type NewsItem,
  type NewsSourceId,
  type Quote,
  type VideoItem,
  type VideoOrder, CHANNEL_LISTS, isChannelListId, isVideoOrder, parseYouTubeFeed, youTubeChannelFeed, type ChannelListId,
} from '../../shared/feeds/home-feeds.js';

export type HomeFeedFetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string>; arrayBuffer?(): Promise<ArrayBuffer>; headers?: { get(name: string): string | null } }>;
/** Thumbnails the widget can show at most; each is read once per videos refresh. */
const THUMBS = 36;
/** News stories that get a picture; each is read once per news refresh. */
const NEWS_THUMBS = 10;
const MAX_THUMB_BYTES = 250_000;

const TTL = { news: 10 * 60_000, videos: 30 * 60_000, markets: 60_000 } as const;
const TIMEOUT_MS = 10_000;
const MAX_BYTES = 3_000_000;
const MAX_SERVED = 2_000;
const HEADERS = { 'user-agent': 'Mozilla/5.0 (Macintosh) SkimpCode/1.0', accept: 'application/json, application/rss+xml, application/xml, text/xml' };

export class HomeFeeds {
  private readonly cache = new Map<string, { at: number; value: unknown }>();
  private readonly served = new Set<string>([HACKERTUBE_URL]);
  /** SkimpCode: `pagePicture` reads a Hacker News story's share picture (og:image) from its page, as a data: image or ''. */
  constructor(private readonly deps: { fetch: HomeFeedFetch; now?: () => number; pagePicture?: (url: string) => Promise<string> }) {}

  private now(): number { return this.deps.now?.() ?? Date.now(); }

  private async body(url: string): Promise<string> {
    const res = await this.deps.fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.text();
    if (body.length > MAX_BYTES) throw new Error('response too large');
    return body;
  }

  /** A small JPEG from YouTube's thumbnail host as a data: URL; '' when it cannot be read. */
  private async image(url: string): Promise<string> {
    if (!/^https:\/\/i\.ytimg\.com\/vi\/[\w-]{11}\/mqdefault\.jpg$/.test(url)) return '';
    try {
      const res = await this.deps.fetch(url, { headers: { 'user-agent': HEADERS['user-agent'] }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok || !res.arrayBuffer || !(res.headers?.get('content-type') ?? 'image/jpeg').startsWith('image/jpeg')) return '';
      const bytes = Buffer.from(await res.arrayBuffer());
      return bytes.length && bytes.length <= MAX_THUMB_BYTES ? `data:image/jpeg;base64,${bytes.toString('base64')}` : '';
    } catch {
      return '';
    }
  }

  /** A story's picture as a data: URL; '' when it is not a small image on a public host. */
  private async picture(url: string): Promise<string> {
    if (!isPublicImageUrl(url)) return '';
    try {
      const res = await this.deps.fetch(url, { headers: { 'user-agent': HEADERS['user-agent'], accept: 'image/*' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      const type = (res.headers?.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
      if (!res.ok || !res.arrayBuffer || !/^image\/(jpeg|png|webp|gif)$/.test(type)) return '';
      const bytes = Buffer.from(await res.arrayBuffer());
      return bytes.length && bytes.length <= MAX_THUMB_BYTES ? `data:${type};base64,${bytes.toString('base64')}` : '';
    } catch {
      return '';
    }
  }

  private async cached<T>(key: string, ttl: number, force: boolean, load: () => Promise<T>): Promise<FeedRead<T>> {
    const hit = this.cache.get(key);
    if (hit && !force && this.now() - hit.at < ttl) return { ok: true, value: hit.value as T, at: hit.at };
    try {
      const value = await load();
      const at = this.now();
      this.cache.set(key, { at, value });
      return { ok: true, value, at };
    } catch {
      // A stale read beats an empty widget; say nothing about which provider failed.
      if (hit) return { ok: true, value: hit.value as T, at: hit.at };
      return { ok: false, message: 'This feed could not be reached. SkimpCode will try again shortly.' };
    }
  }

  private serve(urls: (string | undefined)[]): void {
    for (const url of urls) if (url) this.served.add(url);
    while (this.served.size > MAX_SERVED) this.served.delete(this.served.values().next().value!);
  }

  news(source: NewsSourceId, force = false): Promise<FeedRead<readonly NewsItem[]>> {
    const def = NEWS_SOURCES.find((s) => s.id === source)!;
    return this.cached(`news:${source}`, TTL.news, force, async () => {
      const body = await this.body(def.url);
      const items = def.kind === 'hn' ? parseHnNews(JSON.parse(body)) : parseRss(body, source);
      if (!items.length) throw new Error('empty feed');
      // The renderer's CSP admits no image host either, so main reads each story's picture and hands it over as a data: image.
      const page = this.deps.pagePicture;
      const shown = await Promise.all(items.map(async (item, i) => (item.image ? { ...item, image: i < NEWS_THUMBS ? await this.picture(item.image) : '' }
        : def.kind === 'hn' && page && i < NEWS_THUMBS && item.url !== item.discussUrl ? { ...item, image: await page(item.url).catch(() => '') } : item)));
      this.serve(shown.flatMap((i) => [i.url, i.discussUrl]));
      return shown;
    });
  }

  videos(order: VideoOrder, force = false): Promise<FeedRead<readonly VideoItem[]>> {
    if (isChannelListId(order)) return this.channelVideos(order, force);
    return this.cached(`videos:${order}`, TTL.videos, force, async () => {
      const parsed = parseHnVideos(JSON.parse(await this.body(order === 'month' ? hnMonthVideosUrl(this.now() / 1000) : HN_VIDEO_URLS[order])));
      if (!parsed.length) throw new Error('empty feed');
      // The renderer's CSP admits no image host, so main reads each thumbnail and hands it over as a data: image.
      const items = await Promise.all(parsed.map(async (v, i) => ({ ...v, thumb: i < THUMBS ? await this.image(v.thumb) : '' })));
      this.serve(items.flatMap((i) => [i.url, i.discussUrl]));
      return items;
    });
  }

  /** One trade's videos: its lead channels' first, then the others', each newest first; a channel that cannot be read is left out. */
  private channelVideos(list: ChannelListId, force: boolean): Promise<FeedRead<readonly VideoItem[]>> {
    return this.cached(`videos:${list}`, TTL.videos, force, async () => {
      const channels = CHANNEL_LISTS[list];
      const lists = await Promise.all(channels.map((c) => this.body(youTubeChannelFeed(c.id)).then(parseYouTubeFeed).catch(() => [] as VideoItem[])));
      // The channels about running the business and doing the work first, then the rest; each part newest first.
      const newest = (a: VideoItem, b: VideoItem) => (b.at ?? 0) - (a.at ?? 0);
      const lead = channels.flatMap((c, i) => ('lead' in c && c.lead ? lists[i]! : [])).sort(newest);
      const rest = channels.flatMap((c, i) => ('lead' in c && c.lead ? [] : lists[i]!)).sort(newest);
      const parsed = [...lead, ...rest].slice(0, 48);
      if (!parsed.length) throw new Error('empty feed');
      const items = await Promise.all(parsed.map(async (v, i) => ({ ...v, thumb: i < THUMBS ? await this.image(v.thumb) : '' })));
      this.serve(items.flatMap((i) => [i.url, i.discussUrl]));
      return items;
    });
  }

  markets(force = false): Promise<FeedRead<Markets>> {
    return this.cached('markets', TTL.markets, force, async () => {
      const [crypto, ...stocks] = await Promise.all([
        this.body(coinGeckoUrl(CRYPTO_IDS)).then((b) => parseCoinGecko(JSON.parse(b))).catch(() => [] as Quote[]),
        ...STOCK_SYMBOLS.map((s) => this.body(yahooChartUrl(s)).then((b) => parseYahooChart(JSON.parse(b), s)).catch(() => null)),
      ]);
      const value: Markets = { crypto: crypto as Quote[], stocks: (stocks as (Quote | null)[]).filter((q): q is Quote => q !== null) };
      if (!value.crypto.length && !value.stocks.length) throw new Error('no prices');
      return value;
    });
  }

  /** True when `url` came out of a feed this session (or is HackerTube itself). */
  mayOpen(url: string): boolean { return this.served.has(url); }
}

type Handle = (channel: string, fn: (...args: unknown[]) => unknown) => void;

export function registerHomeFeedsIpc(handle: Handle, feeds: HomeFeeds, openExternal: (url: string) => Promise<void> | void): void {
  handle(HOME_FEED_CHANNELS.news, (source, force) => {
    if (!isNewsSourceId(source)) throw new Error('SkimpCode: unknown news source');
    return feeds.news(source, force === true);
  });
  handle(HOME_FEED_CHANNELS.videos, (order, force) => feeds.videos(isVideoOrder(order) ? order : 'contractors', force === true));
  handle(HOME_FEED_CHANNELS.markets, (force) => feeds.markets(force === true));
  handle(HOME_FEED_CHANNELS.search, async (engine, query) => {
    const url = searchUrl(engine, query);
    if (!url) throw new Error('SkimpCode: that search cannot be run');
    await openExternal(url);
  });
  handle(HOME_FEED_CHANNELS.open, async (url) => {
    if (typeof url !== 'string' || !feeds.mayOpen(url)) throw new Error('SkimpCode: refusing a link no feed served');
    await openExternal(url);
  });
}
