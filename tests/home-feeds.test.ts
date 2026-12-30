/**
 * Home's public feeds: the parsers keep only safe, bounded fields from each provider's recorded shape; the main-side
 * service caches, falls back to its last good read, and opens only links a feed served; a saved Home trades its Shop
 * for News once.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  CRYPTO_IDS, hnMonthVideosUrl, MAX_VIDEOS, searchUrl, isPublicImageUrl, matchesTopic, parseCoinGecko, parseHnNews, parseHnVideos, parseRss, parseYahooChart, rssImage, STOCK_SYMBOLS, thin, webLink, youTubeId,
} from '../shared/feeds/home-feeds.js';
import { HomeFeeds, registerHomeFeedsIpc, type HomeFeedFetch } from '../electron/feeds/home-feeds.js';

const HN = { hits: [
  { objectID: '41000001', title: 'Show HN: A thing', url: 'http://example.com/thing', points: 120, num_comments: 33, created_at_i: 1_793_600_000 },
  { objectID: '41000002', title: 'Ask HN: No link here', url: null, points: 40, num_comments: 9, created_at_i: 1_793_600_100 },
  { objectID: 'nope', title: 'Bad id', url: 'https://x.test' },
  { objectID: '41000003', title: '', url: 'https://x.test' },
] };

describe('parsers', () => {
  it('HN front page: https links, the HN thread for text posts, bad rows dropped', () => {
    expect(parseHnNews(HN)).toEqual([
      { id: 'hn-41000001', title: 'Show HN: A thing', source: 'hn', url: 'https://example.com/thing', discussUrl: 'https://news.ycombinator.com/item?id=41000001', at: 1_793_600_000_000, points: 120, comments: 33 },
      { id: 'hn-41000002', title: 'Ask HN: No link here', source: 'hn', url: 'https://news.ycombinator.com/item?id=41000002', discussUrl: 'https://news.ycombinator.com/item?id=41000002', at: 1_793_600_100_000, points: 40, comments: 9 },
    ]);
    expect(parseHnNews(null)).toEqual([]);
  });

  it('RSS: CDATA and entities decoded, markup stripped, unsafe links dropped', () => {
    const xml = `<rss><channel><title>YC</title>
      <item><title><![CDATA[Founders &amp; <b>funding</b>]]></title><link>https://www.ycombinator.com/blog/a/</link><pubDate>Mon, 02 Nov 2026 10:00:00 GMT</pubDate></item>
      <item><title>Evil</title><link>javascript:alert(1)</link></item>
      <item><title>Caf&#233; &quot;hours&quot;</title><link>https://startupfortune.com/b</link></item>
    </channel></rss>`;
    expect(parseRss(xml, 'yc')).toEqual([
      { id: 'yc-https://www.ycombinator.com/blog/a/', title: 'Founders & funding', url: 'https://www.ycombinator.com/blog/a/', source: 'yc', at: Date.parse('Mon, 02 Nov 2026 10:00:00 GMT') },
      { id: 'yc-https://startupfortune.com/b', title: 'Café "hours"', url: 'https://startupfortune.com/b', source: 'yc', at: null },
    ]);
  });

  it('YouTube ids from every link shape, nothing else', () => {
    expect(youTubeId('https://www.youtube.com/watch?v=Dr20f19czeE&t=4')).toBe('Dr20f19czeE');
    expect(youTubeId('https://youtu.be/b3F9OtH2Xx4')).toBe('b3F9OtH2Xx4');
    expect(youTubeId('https://m.youtube.com/shorts/gm0b_ijaYMQ')).toBe('gm0b_ijaYMQ');
    expect(youTubeId('https://www.youtube.com/embed/eatfgXTMFf0')).toBe('eatfgXTMFf0');
    for (const bad of ['https://www.youtube.com/watch?v=short', 'https://vimeo.com/123', 'https://notyoutube.com/watch?v=Dr20f19czeE', 'nonsense']) expect(youTubeId(bad), bad).toBeNull();
  });

  it('HN videos: YouTube only, one card per video, thumbnail from i.ytimg.com', () => {
    const v = parseHnVideos({ hits: [
      { objectID: '1', title: 'Talk', url: 'http://www.youtube.com/watch?v=oVfHeWTKjag', points: 1678, created_at_i: 100 },
      { objectID: '2', title: 'Same talk again', url: 'https://youtu.be/oVfHeWTKjag', points: 50, created_at_i: 200 },
      { objectID: '3', title: 'Not a video', url: 'https://openai.com/gpt-5/', points: 2063 },
    ] });
    expect(v).toEqual([{ id: 'hn-1', title: 'Talk', url: 'https://www.youtube.com/watch?v=oVfHeWTKjag', videoId: 'oVfHeWTKjag', thumb: 'https://i.ytimg.com/vi/oVfHeWTKjag/mqdefault.jpg', at: 100_000, points: 1678, discussUrl: 'https://news.ycombinator.com/item?id=1' }]);
  });

  it('HN videos: keeps up to MAX_VIDEOS so the scrolling reel has more than the first screen', () => {
    const ids = Array.from({ length: 80 }, (_, i) => `v${String(i).padStart(9, '0')}x`.slice(0, 11));
    const hits = ids.map((videoId, i) => ({ objectID: String(i + 1), title: `Talk ${i}`, url: `https://www.youtube.com/watch?v=${videoId}`, points: 100 + i, created_at_i: 1000 + i }));
    const v = parseHnVideos({ hits });
    expect(v.length).toBe(MAX_VIDEOS);
    expect(MAX_VIDEOS).toBeGreaterThan(30);
  });

  it('CoinGecko and Yahoo: price, change and a thinned series', () => {
    const cg = parseCoinGecko([{ id: 'bitcoin', symbol: 'btc', name: 'Bitcoin', current_price: 77118, price_change_percentage_24h: -1.37838, sparkline_in_7d: { price: Array.from({ length: 168 }, (_, i) => 70_000 + i) } }, { symbol: 'bad' }]);
    expect(cg).toHaveLength(1);
    expect(cg[0]).toMatchObject({ symbol: 'BTC', name: 'Bitcoin', price: 77118, changePct: -1.37838, kind: 'crypto' });
    expect(cg[0]!.series).toHaveLength(60);
    expect(cg[0]!.series.at(-1)).toBe(70_167);
    const yf = parseYahooChart({ chart: { result: [{ meta: { symbol: 'AAPL', shortName: 'Apple Inc.', regularMarketPrice: 338.32, chartPreviousClose: 344.63 }, indicators: { quote: [{ close: [344, null, 340, 338.32] }] } }] } }, 'AAPL');
    expect(yf).toMatchObject({ symbol: 'AAPL', name: 'Apple Inc.', price: 338.32, series: [344, 340, 338.32], kind: 'stock' });
    expect(yf!.changePct).toBeCloseTo(-1.831, 2);
    expect(parseYahooChart({ chart: { result: [] } }, 'X')).toBeNull();
    expect(thin([1, 2, 3], 60)).toEqual([1, 2, 3]);
  });

  it('webLink keeps plain web links only', () => {
    expect(webLink('http://a.test/x')).toBe('https://a.test/x');
    for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'https://user:pw@a.test/', 'not a url', 7]) expect(webLink(bad)).toBeNull();
  });
});

function fakeFetch(bodies: Record<string, string | Error>) {
  const calls: string[] = [];
  const fetch: HomeFeedFetch = async (url) => {
    calls.push(url);
    const key = Object.keys(bodies).find((k) => url.includes(k));
    const body = key ? bodies[key] : new Error('unexpected');
    if (body instanceof Error) throw body;
    return { ok: true, status: 200, text: async () => body! };
  };
  return { fetch, calls };
}

describe('HomeFeeds (main)', () => {
  it('caches a read, refreshes on force, and serves the last good read when the provider fails', async () => {
    let now = 0;
    const bodies: Record<string, string | Error> = { 'hn.algolia.com': JSON.stringify(HN) };
    const { fetch, calls } = fakeFetch(bodies);
    const feeds = new HomeFeeds({ fetch, now: () => now });
    const first = await feeds.news('hn');
    expect(first.ok && first.value).toHaveLength(2);
    await feeds.news('hn');
    expect(calls).toHaveLength(1);
    bodies['hn.algolia.com'] = new Error('down');
    now += 11 * 60_000;
    const stale = await feeds.news('hn');
    expect(stale.ok && stale.value).toHaveLength(2);
    expect(calls).toHaveLength(2);
    const cold = await new HomeFeeds({ fetch, now: () => now }).news('hn');
    expect(cold).toEqual({ ok: false, message: 'This feed could not be reached. SkimpCode will try again shortly.' });
  });

  it('opens only links a feed served, and refuses unknown sources', async () => {
    const { fetch } = fakeFetch({ 'hn.algolia.com': JSON.stringify(HN) });
    const feeds = new HomeFeeds({ fetch });
    const handlers = new Map<string, (...a: unknown[]) => unknown>();
    const opened: string[] = [];
    registerHomeFeedsIpc((c, fn) => handlers.set(c, fn), feeds, (u) => { opened.push(u); });
    await expect(handlers.get('home-feeds:open')!('https://example.com/thing')).rejects.toThrow('no feed served');
    await handlers.get('home-feeds:news')!('hn', false);
    await handlers.get('home-feeds:open')!('https://example.com/thing');
    await handlers.get('home-feeds:open')!('https://hackertube.org/');
    expect(opened).toEqual(['https://example.com/thing', 'https://hackertube.org/']);
    expect(() => handlers.get('home-feeds:news')!('evil', false)).toThrow('unknown news source');
  });

  it('videos: thumbnails reach the page as data: images read in main (no image host in the CSP), or not at all', async () => {
    const hits = { hits: [
      { objectID: '1', title: 'A', url: 'https://www.youtube.com/watch?v=Dr20f19czeE', points: 9 },
      { objectID: '2', title: 'B', url: 'https://youtu.be/b3F9OtH2Xx4', points: 8 },
    ] };
    const fetch: HomeFeedFetch = async (url) => {
      if (url.includes('hn.algolia.com')) return { ok: true, status: 200, text: async () => JSON.stringify(hits) };
      if (url.includes('Dr20f19czeE')) return { ok: true, status: 200, text: async () => '', arrayBuffer: async () => new Uint8Array([0xff, 0xd8, 0xff]).buffer, headers: { get: () => 'image/jpeg' } };
      throw new Error('offline');
    };
    const r = await new HomeFeeds({ fetch }).videos('top');
    expect(r.ok && r.value.map((v) => v.thumb)).toEqual(['data:image/jpeg;base64,/9j/', '']);
  });

  it('markets: a failing stock read leaves the others', async () => {
    const yahoo = (p: number) => JSON.stringify({ chart: { result: [{ meta: { symbol: 'X', regularMarketPrice: p, chartPreviousClose: p }, indicators: { quote: [{ close: [p] }] } }] } });
    const { fetch } = fakeFetch({ 'api.coingecko.com': '[]', 'chart/SPY': yahoo(500), 'chart/AAPL': new Error('429'), 'chart/NVDA': yahoo(100), 'chart/TSLA': yahoo(200) });
    const m = await new HomeFeeds({ fetch: vi.fn(fetch) }).markets();
    expect(m.ok && m.value.crypto).toEqual([]);
    expect(m.ok && m.value.stocks.map((q) => q.price)).toEqual([500, 100, 200]);
  });
});

describe('news pictures, video selections and a bigger market (owner, 2026-11-09)', () => {
  it('an RSS item carries its media tag, image enclosure or first body image, never a non-web link', () => {
    expect(rssImage('<media:content url="https://cdn.example.com/a.jpg?w=1&amp;h=2" medium="image"/>')).toBe('https://cdn.example.com/a.jpg?w=1&h=2');
    expect(rssImage('<enclosure url="https://cdn.example.com/e.png" type="image/png" length="1"/>')).toBe('https://cdn.example.com/e.png');
    expect(rssImage('<enclosure url="https://cdn.example.com/a.mp3" type="audio/mpeg"/>')).toBeNull();
    expect(rssImage('<description><![CDATA[<p><img src="https://cdn.example.com/body.jpg" alt=""> text</p>]]></description>')).toBe('https://cdn.example.com/body.jpg');
    expect(rssImage('<media:content url="javascript:alert(1)"/>')).toBeNull();
    expect(rssImage('<title>No picture</title>')).toBeNull();
    const [item] = parseRss('<rss><channel><item><title>Hi</title><link>https://x.test/a</link><media:thumbnail url="https://cdn.example.com/t.jpg"/></item></channel></rss>', 'techcrunch');
    expect(item?.image).toBe('https://cdn.example.com/t.jpg');
  });

  it('main fetches a picture only from a public https host', () => {
    expect(isPublicImageUrl('https://cdn.example.com/a.jpg')).toBe(true);
    for (const bad of ['http://127.0.0.1/a.jpg', 'https://127.0.0.1/a.jpg', 'https://localhost/a.jpg', 'https://printer.local/a.jpg', 'https://[::1]/a.jpg', 'https://10.0.0.5/a.jpg', 'https://user:pw@cdn.example.com/a.jpg', 'ftp://cdn.example.com/a.jpg', 'not a url']) {
      expect(isPublicImageUrl(bad), bad).toBe(false);
    }
  });

  it('the news service hands over a picture as a data: image, and drops one that is not a small image', async () => {
    const rss = '<rss><channel><item><title>A</title><link>https://x.test/a</link><media:content url="https://cdn.example.com/a.jpg"/></item><item><title>B</title><link>https://x.test/b</link><media:content url="https://cdn.example.com/big.jpg"/></item></channel></rss>';
    const fetch: HomeFeedFetch = vi.fn(async (url: string) => {
      if (url.endsWith('/feed/')) return { ok: true, status: 200, text: async (): Promise<string> => rss };
      const size = url.endsWith('big.jpg') ? 400_000 : 8;
      return { ok: true, status: 200, text: async (): Promise<string> => '', arrayBuffer: async () => new ArrayBuffer(size), headers: { get: () => 'image/jpeg' } };
    });
    const r = await new HomeFeeds({ fetch }).news('techcrunch');
    expect(r.ok && r.value.map((i) => i.image?.slice(0, 23))).toEqual(['data:image/jpeg;base64,', '']);
  });

  it('Month asks Hacker News for the last 30 days, and a topic narrows by what the title says', () => {
    expect(hnMonthVideosUrl(1_800_000_000)).toContain(`created_at_i%3E${1_800_000_000 - 30 * 86_400}`);
    expect(matchesTopic('Andrej Karpathy: Software in the era of AI', 'ai')).toBe(true);
    expect(matchesTopic('Building a compiler in Rust', 'code')).toBe(true);
    expect(matchesTopic('The first image of a black hole', 'science')).toBe(false);
    expect(matchesTopic('Anything at all', 'all')).toBe(true);
  });

  it('the market covers ten coins and nine tickers', () => {
    expect(CRYPTO_IDS).toHaveLength(10);
    expect(STOCK_SYMBOLS).toHaveLength(9);
    expect(new Set(CRYPTO_IDS).size).toBe(10);
  });
});

describe('search bars (owner, 2026-11-09)', () => {
  it('main builds the address from the engine and the words, and refuses anything else', () => {
    expect(searchUrl('google', '  rust   async & await ')).toBe('https://www.google.com/search?q=rust%20async%20%26%20await');
    expect(searchUrl('perplexity', 'what is a bloom filter?')).toBe('https://www.perplexity.ai/search?q=what%20is%20a%20bloom%20filter%3F');
    expect(searchUrl('bing', 'x')).toBeNull();
    expect(searchUrl('google', '   ')).toBeNull();
    expect(searchUrl('google', 'a'.repeat(501))).toBeNull();
    expect(searchUrl('google', 42)).toBeNull();
  });

  it('the search channel opens only the address main built', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const openExternal = vi.fn(async () => undefined);
    registerHomeFeedsIpc((channel, fn) => void handlers.set(channel, fn), new HomeFeeds({ fetch: vi.fn() as unknown as HomeFeedFetch }), openExternal);
    await handlers.get('home-feeds:search')!('google', 'morf');
    expect(openExternal).toHaveBeenCalledWith('https://www.google.com/search?q=morf');
    await expect(Promise.resolve().then(() => handlers.get('home-feeds:search')!('https://evil.test/', 'x'))).rejects.toThrow('cannot be run');
    expect(openExternal).toHaveBeenCalledTimes(1);
  });
});
