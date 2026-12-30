import { describe, expect, it, vi } from 'vitest';
import { createPublicFeedsHost } from '../electron/feeds/public-feeds-host';
import { HomeFeeds } from '../electron/feeds/home-feeds';
import { pageImage, parseDevpost, parseHnStories, parseHnVideos, publicImageUrl } from '../shared/feeds/public-feeds';
import { SOCIAL_NETWORKS, SOCIAL_SITES, socialDestination } from '../shared/feeds/social-sites';

describe('story pictures', () => {
  it('takes only https pictures on a public host name', () => {
    expect(publicImageUrl('https://cdn.example.com/a.jpg')).toBe('https://cdn.example.com/a.jpg');
    expect(publicImageUrl('http://cdn.example.com/a.jpg')).toBe('https://cdn.example.com/a.jpg');
    for (const bad of ['https://localhost/a.jpg', 'https://127.0.0.1/a.jpg', 'https://[::1]/a.jpg', 'https://printer.local/a.jpg', 'https://intranet/a.jpg', 'https://box.internal/a.jpg', 'javascript:alert(1)']) {
      expect(publicImageUrl(bad), bad).toBeNull();
    }
  });

  it('reads a page’s share picture, resolving a relative one', () => {
    expect(pageImage('<head><meta property="og:image" content="/img/card.png?a=1&amp;b=2"></head>', 'https://blog.example.com/post')).toBe('https://blog.example.com/img/card.png?a=1&b=2');
    expect(pageImage('<meta content="https://x.example.org/t.jpg" name="twitter:image">', 'https://a.example.com/')).toBe('https://x.example.org/t.jpg');
    expect(pageImage('<meta property="og:image" content="https://10.0.0.2/x.png">', 'https://a.example.com/')).toBeNull();
    expect(pageImage('<p>no picture</p>', 'https://a.example.com/')).toBeNull();
  });

  it('keeps a Devpost hackathon’s thumbnail, protocol-relative included', () => {
    const [h] = parseDevpost({ hackathons: [{ id: 1, title: 'Build', url: 'https://build.devpost.com/', thumbnail_url: '//d112y698adiu2z.cloudfront.net/x.png' }] });
    expect(h!.image).toBe('https://d112y698adiu2z.cloudfront.net/x.png');
  });

  const bad = [null, 7, 'x', true];
  it('skips null and non-object Hacker News stories and keeps the good ones', () => {
    const story = { objectID: '42', title: 'A story', url: 'https://blog.example.com/post', points: 10, num_comments: 3, created_at_i: 1 };
    expect(parseHnStories({ hits: [...bad, story] }).map((i) => i.id)).toEqual(['hn-42']);
  });

  it('skips null and non-object Hacker News videos and keeps the good ones', () => {
    const video = { objectID: '43', title: 'A video', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', points: 30, num_comments: 2, created_at_i: 1 };
    expect(parseHnVideos({ hits: [...bad, video] }).map((i) => i.id)).toEqual(['yt-dQw4w9WgXcQ']);
  });

  it('skips null and non-object Devpost hackathons and keeps the good ones', () => {
    expect(parseDevpost({ hackathons: [...bad, { id: 1, title: 'Build', url: 'https://build.devpost.com/' }] }).map((i) => i.id)).toEqual(['dp-1']);
  });

  it('serves a story with its picture once main has read it, and says so while it is reading', async () => {
    const story = { objectID: '42', title: 'A story', url: 'https://blog.example.com/post', points: 10, num_comments: 3, created_at_i: 1_765_000_000 };
    // The page is too busy the first time: one more try, or its story would go without a picture until the app restarts.
    let busy = true;
    const fetch = vi.fn(async (url: string) => {
      if (url === 'https://blog.example.com/post' && busy) { busy = false; return new Response('', { status: 429 }); }
      if (url.startsWith('https://hn.algolia.com/')) return new Response(JSON.stringify({ hits: [story] }), { headers: { 'content-type': 'application/json' } });
      if (url === 'https://blog.example.com/post') return new Response('<meta property="og:image" content="https://cdn.example.com/card.jpg">', { headers: { 'content-type': 'text/html' } });
      if (url === 'https://cdn.example.com/card.jpg') return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } });
      return new Response('', { status: 404 });
    });
    const host = createPublicFeedsHost({ stateDir: '/nonexistent', openExternal: () => undefined, pickApps: async () => [], openPath: async () => '', fetch: fetch as unknown as typeof globalThis.fetch, shrink: () => 'data:image/jpeg;base64,SMALL' });
    const read = host.handlers.publicFeed as (e: unknown, id: string, force?: boolean) => Promise<{ ok: boolean; pending?: boolean; items: { image?: string; discuss?: string }[] }>;
    const first = await read(null, 'news');
    expect(first.ok).toBe(true);
    expect(first.pending).toBe(true);
    expect(first.items[0]!.image).toBeUndefined();
    expect(first.items[0]!.discuss).toBe('https://news.ycombinator.com/item?id=42');
    await vi.waitFor(async () => expect((await read(null, 'news')).items[0]!.image).toBe('data:image/jpeg;base64,SMALL'), { timeout: 5000 });
    expect((await read(null, 'news')).pending).toBe(false);
  });

  it('gives each repository its maker\'s picture, and the first one its own large picture unless GitHub drew it', async () => {
    const row = (repo: string, stars: string) => `<article><h2><a href="/${repo}">x</a></h2><p>About it</p>${stars} stars this week</article>`;
    const read = async (card: string) => {
      const asked: string[] = [], widths: (number | undefined)[] = [];
      const fetch = vi.fn(async (url: string) => {
        asked.push(url);
        if (url.includes('/trending')) return new Response(row('acme/big', '900') + row('other/small', '20'));
        if (url === 'https://github.com/acme/big') return new Response(`<meta property="og:image" content="${card}">`, { headers: { 'content-type': 'text/html' } });
        return new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/png' } });
      });
      const host = createPublicFeedsHost({ stateDir: '/nonexistent', openExternal: () => undefined, pickApps: async () => [], openPath: async () => '', fetch: fetch as unknown as typeof globalThis.fetch, shrink: (_b, width) => { widths.push(width); return `data:image/jpeg;base64,W${width ?? ''}`; } });
      const get = host.handlers.publicFeed as (e: unknown, id: string) => Promise<{ pending?: boolean; items: { image?: string; thumb?: string }[] }>;
      await vi.waitFor(async () => expect((await get(null, 'repos')).pending).toBe(false), { timeout: 5000 });
      return { asked, items: (await get(null, 'repos')).items };
    };
    const own = await read('https://repository-images.githubusercontent.com/1/2');
    expect(own.items.map((i) => [i.image, i.thumb])).toEqual([['data:image/jpeg;base64,W', 'data:image/jpeg;base64,W1200'], ['data:image/jpeg;base64,W', undefined]]);
    const drawn = await read('https://opengraph.githubassets.com/abc/acme/big');
    expect(drawn.items.map((i) => i.thumb)).toEqual([undefined, undefined]);
    expect(drawn.asked.filter((u) => u.includes('opengraph') || u.endsWith('/other/small'))).toEqual([]);
  });

  it('gives a Product Hunt launch the first picture on its card, and goes without when there is none', async () => {
    const entry = (id: number) => `<entry><id>tag:www.producthunt.com,2005:Post/${id}</id><published>2026-12-2${id}T09:39:21-08:00</published><link rel="alternate" type="text/html" href="https://www.producthunt.com/products/p${id}"/><title>P${id}</title><content type="html">&lt;p&gt;Hi&lt;/p&gt;</content></entry>`;
    const card = (media: unknown) => `<script>window.initialState = '${Buffer.from(JSON.stringify({ post: { media } })).toString('base64')}'</script>`;
    const asked: string[] = [];
    const fetch = vi.fn(async (url: string) => {
      asked.push(url);
      if (url.includes('/feed')) return new Response(`<feed>${entry(1)}${entry(2)}${entry(3)}</feed>`);
      if (url.endsWith('/posts/1')) return new Response(card([{ image_uuid: 'a.svg' }, { image_uuid: 'b-1.png' }]), { headers: { 'content-type': 'text/html' } });
      if (url.endsWith('/posts/2')) return new Response(card([{ image_uuid: 'x/../../evil?u=1' }]), { headers: { 'content-type': 'text/html' } });
      if (url.startsWith('https://ph-files.imgix.net/b-1.png?')) return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } });
      return new Response('', { status: 404 });
    });
    const host = createPublicFeedsHost({ stateDir: '/nonexistent', openExternal: () => undefined, pickApps: async () => [], openPath: async () => '', fetch: fetch as unknown as typeof globalThis.fetch, shrink: () => 'data:image/jpeg;base64,SMALL' });
    const read = host.handlers.publicFeed as (e: unknown, id: string) => Promise<{ pending?: boolean; items: { title: string; image?: string }[] }>;
    expect((await read(null, 'launches')).pending).toBe(true);
    await vi.waitFor(async () => expect((await read(null, 'launches')).pending).toBe(false), { timeout: 5000 });
    expect((await read(null, 'launches')).items.map((i) => [i.title, i.image])).toEqual([['P3', undefined], ['P2', undefined], ['P1', 'data:image/jpeg;base64,SMALL']]);
    expect(asked.filter((u) => u.includes('evil'))).toEqual([]);
  });
});

describe('Morf News card on SkimpCode', () => {
  it('gives each Hacker News story its page’s share picture, and none to an Ask HN post', async () => {
    const hits = [{ objectID: '1', title: 'Linked', url: 'https://blog.example.com/a', points: 5, num_comments: 1, created_at_i: 1 }, { objectID: '2', title: 'Ask HN: x', points: 5, num_comments: 1, created_at_i: 1 }];
    const pagePicture = vi.fn(async (url: string) => (url === 'https://blog.example.com/a' ? 'data:image/jpeg;base64,P' : ''));
    const feeds = new HomeFeeds({ fetch: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ hits }) }), pagePicture });
    const r = await feeds.news('hn');
    expect(r.ok && r.value.map((i) => i.image)).toEqual(['data:image/jpeg;base64,P', undefined]);
    expect(pagePicture).toHaveBeenCalledTimes(1);
  });
});

describe('social sites in a widget', () => {
  it('keeps each site in its widget, sign-in in a window, and everything else out', () => {
    for (const n of SOCIAL_NETWORKS) for (const url of [SOCIAL_SITES[n].home, SOCIAL_SITES[n].login]) expect(socialDestination(n, url), url).toBe('widget');
    expect(socialDestination('linkedin', 'https://accounts.google.com/gsi/select')).toBe('sign-in');
    expect(socialDestination('reddit', 'https://old.reddit.com/r/rust')).toBe('widget');
    for (const url of ['https://evilx.com/', 'https://x.com.evil.example/', 'https://accounts.google.com.evil.example/', 'http://x.com/home', 'https://www.linkedin.com/feed/']) {
      expect(socialDestination('x', url), url).toBe('browser');
    }
    for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'reddit://open', 'skimpcode://x', 'nonsense']) expect(socialDestination('x', url), url).toBe('blocked');
  });
});
