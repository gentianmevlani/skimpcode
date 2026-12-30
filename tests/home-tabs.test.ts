import { describe, expect, it } from 'vitest';
import { bing, bingDate, npm, openvsx, vsmarketplace } from '../electron/feeds/growth-feeds';
import type { FeedContext } from '../electron/feeds/integration-feeds';
import { pulse } from '../electron/feeds/pulse-feed';
import { addSeries, headlines, matchView } from '../shared/analytics-links';
import { normalizeFeedOptions, type FeedData } from '../shared/feeds/integration-feeds';
import { parseLaunches, parsePlugins, parseSkills, parseTrending } from '../shared/feeds/latest-feeds';
import { parseImmunefi } from '../shared/feeds/public-feeds';
import { SOCIAL_NETWORKS, SOCIAL_SITES, socialCompose, socialDestination, socialSearch } from '../shared/feeds/social-sites';
import { parseSocial, socialPrompt } from '../shared/social-write';

const NOW = Date.parse('2026-12-21T12:00:00Z');
const ctx = (values: Record<string, string>, answer: (url: string, body?: string) => unknown, view = ''): FeedContext => ({
  now: NOW, values, options: { range: '7d', filter: '', view },
  fetch: async (url: string, init?: { body?: string }) => { const a = answer(url, init?.body); return new Response(JSON.stringify(a ?? {}), { status: a === undefined ? 404 : 200, headers: { 'content-type': 'application/json' } }); },
} as unknown as FeedContext);

describe('publishing feeds', () => {
  it('npm keeps only the owner’s packages and adds their downloads up by day', async () => {
    const pkg = (name: string, monthly: number, who: string) => ({ downloads: { monthly }, package: { name, version: '1.0.0', maintainers: [{ username: who }] } });
    const answer = (url: string) => (url.includes('/-/v1/search') ? { objects: [pkg('a', 5, 'me'), pkg('not-mine', 99, 'you'), pkg('b', 9, 'me')] }
      : url.endsWith('/a') ? { downloads: [{ day: '2026-12-19', downloads: 2 }, { day: '2026-12-20', downloads: 3 }] } : { downloads: [{ day: '2026-12-20', downloads: 10 }] });
    const r = await npm(ctx({ owner: 'me' }, answer));
    expect(r.metrics.map((m) => m.value)).toEqual([15, 2]);
    expect(r.series!.points.map((p) => p.v)).toEqual([2, 13]);
    expect(r.items.map((i) => i.title)).toEqual(['b', 'a']);
    expect((await npm(ctx({ owner: 'me' }, answer, 'a'))).metrics[0]!.value).toBe(5);
  });

  it('the stores count only the exact publisher', async () => {
    const ext = (publisherName: string, extensionName: string, install: number) => ({ publisher: { publisherName }, extensionName, displayName: extensionName, statistics: [{ statisticName: 'install', value: install }] });
    const vs = await vsmarketplace(ctx({ publisher: 'acme' }, () => ({ results: [{ extensions: [ext('Acme', 'one', 7), ext('acme-fan', 'two', 500)] }] })));
    expect(vs.metrics[0]!.value).toBe(7);
    const ov = await openvsx(ctx({ namespace: 'acme' }, (url) => (url.endsWith('/acme') ? { extensions: { one: 'x' } } : { name: 'one', downloadCount: 12 })));
    expect(ov.metrics[0]!.value).toBe(12);
  });

  it('reads Bing’s dates and leaves out days before the range', async () => {
    expect(bingDate('/Date(1316156400000-0700)/')).toBe(1316156400000);
    const at = (d: number) => `/Date(${NOW - d * 86_400_000}-0800)/`;
    const r = await bing(ctx({ apiKey: 'k'.repeat(32) }, (url) => (url.includes('GetUserSites') ? { d: [{ Url: 'https://acme.app/', IsVerified: true }] }
      : url.includes('GetRankAndTrafficStats') ? { d: [{ Date: at(60), Clicks: 900, Impressions: 900 }, { Date: at(2), Clicks: 4, Impressions: 40 }] } : { d: [] })));
    expect(r.metrics.slice(0, 3).map((m) => m.value)).toEqual([4, 40, 10]);
  });

  it('lets a view through only in the feed’s own shape', () => {
    expect(normalizeFeedOptions('npm', { view: '@acme/desk' }).view).toBe('@acme/desk');
    expect(normalizeFeedOptions('npm', { view: 'a b"; drop' }).view).toBe('');
    expect(normalizeFeedOptions('posthog', { view: 'events:12' }).view).toBe('events:12');
    expect(normalizeFeedOptions('stripe', { view: 'x' }).view).toBe('');
  });
});

describe('analytics by project', () => {
  const v = (...l: string[]) => l.map((label) => ({ value: label, label }));
  it('links a project by name, and never guesses between two', () => {
    expect(matchView('SkimpCode', v('skimpcode.com', 'guardefi.net'))).toBe('skimpcode.com');
    expect(matchView('acme', v('@acme/cli', '@acme/desk'))).toBe('');
    expect(matchView('acme', v('acme', '@acme/desk'))).toBe('acme');
    expect(matchView('ui', v('ui-kit'))).toBe('');
  });
  it('adds sources up by day and leaves out what nobody reported', () => {
    const day = Date.parse('2026-12-20T00:00:00Z');
    const series = (v1: number, t = day) => ({ label: 'x', format: 'count' as const, bucket: 'day' as const, points: [{ t, v: v1 }] });
    expect(addSeries([series(1), null, series(2, day + 3_600_000)])!.points.map((p) => p.v)).toEqual([3]);
    const data = (id: string, metrics: unknown[]) => ({ ok: true, id, metrics, series: series(1), items: [] }) as unknown as FeedData;
    const h = headlines({ gsc: data('gsc', [{ key: 'clicks', value: 5, format: 'count' }]), bing: data('bing', [{ key: 'clicks', value: 2, format: 'count' }]), stripe: data('stripe', [{ key: 'revenue', value: null, format: 'money' }]) });
    expect(h.map((x) => [x.key, x.value, x.from])).toEqual([['clicks', 7, 'Google + Bing']]);
  });
});

describe('latest', () => {
  it('lists open Immunefi programs, largest payout first', () => {
    const p = (slug: string, maxBounty: number, more = {}) => ({ slug, project: slug, maxBounty, programType: ['Smart Contract'], ecosystem: ['ETH'], ...more });
    const r = parseImmunefi([p('small', 10), p('big', 1000), p('private', 9e9, { inviteOnly: true }), p('paused', 9e9, { isPaused: true }), p('../x', 9e9), p('over', 9e9, { endDate: '2020-01-01T00:00:00Z' })]);
    expect(r.map((i) => i.title)).toEqual(['big', 'small']);
    expect(r[0]!.url).toBe('https://immunefi.com/bug-bounty/big/information/');
  });
  it('ranks GitHub’s repositories by the stars they got this week', () => {
    const row = (repo: string, stars: string) => `<article class="Box-row"><h2 class="h3"><a href="/${repo}" class="Link"><svg></svg> x </a></h2>
      <p class="col-9 my-1">\n Films &amp; motion,\n from <b>code</b>. </p><span itemprop="programmingLanguage">TypeScript</span><a href="/${repo}/stargazers"><svg></svg> 12,345</a>
      <span class="float-sm-right"><svg></svg>\n ${stars} stars this week\n</span></article>`;
    const r = parseTrending(`<main>${row('acme/small', '1,845')}${row('acme/big', '11,887')}${row('../../login', '99,999')}<article>nothing</article></main>`);
    expect(r.map((i) => [i.title, i.points, i.url])).toEqual([['acme/big', 11887, 'https://github.com/acme/big'], ['acme/small', 1845, 'https://github.com/acme/small']]);
    expect(r[0]).toMatchObject({ meta: 'Films & motion, from code.', domain: 'TypeScript' });
  });
  it('ranks skills by installs, one from each maker', () => {
    const skill = (source: string, id: string, installs: number) => `{\\"source\\":\\"${source}\\",\\"skillId\\":\\"${id}\\",\\"name\\":\\"${id}\\",\\"installs\\":${installs},\\"weeklyInstalls\\":[1,2]}`;
    const r = parseSkills(`<script>self.__next_f.push([1,"59:{\\"initialSkills\\":[${[skill('b/two', 'tdd', 5), skill('a/one', 'find', 9), skill('a/one', 'other', 8), skill('a b/x', 'bad', 99)].join(',')}]}"])</script>`);
    expect(r.map((i) => [i.title, i.domain, i.points])).toEqual([['find', 'a/one', 9], ['tdd', 'b/two', 5]]);
    expect(r[0]).toMatchObject({ url: 'https://skills.sh/a/one/find', image: 'https://github.com/a.png?size=96' });
    expect(parseSkills('<p>changed</p>')).toEqual([]);
  });
  it('ranks plugins by installs and never puts one company’s picture on another’s plugin', () => {
    const market = { plugins: [
      { name: 'ours', description: 'Made here', author: { name: 'Anthropic' }, homepage: 'https://github.com/anthropics/x/tree/main/plugins/ours' },
      { name: 'theirs', description: 'Docs', author: { name: 'Upstash' }, homepage: 'https://github.com/anthropics/x/tree/main/external_plugins/theirs' },
      { name: 'solo', description: 'Skills', homepage: 'https://github.com/obra/solo.git' }, { name: 'nowhere', description: 'No page' }] };
    const installs = { plugins: [{ plugin: 'theirs@m', unique_installs: 2 }, { plugin: 'ours@m', unique_installs: 3 }, { plugin: 'solo@m', unique_installs: 1 }, { plugin: 'gone@m', unique_installs: 9 }, { plugin: 'nowhere@m', unique_installs: 4 }] };
    const r = parsePlugins(installs, market);
    expect(r.map((i) => [i.title, i.points, i.image?.split('/')[3]])).toEqual([['nowhere', 4, undefined], ['ours', 3, 'anthropics.png?size=96'], ['theirs', 2, undefined], ['solo', 1, 'obra.png?size=96']]);
    expect(r[0]!.url).toBe('https://claude.com/plugins');
    expect(parsePlugins(null, 7)).toEqual([]);
  });
  it('lists Product Hunt’s launches, newest first', () => {
    const entry = (id: number, name: string, day: string) => `<entry><id>tag:www.producthunt.com,2005:Post/${id}</id><published>${day}T09:39:21-08:00</published><link rel="alternate" type="text/html" href="https://www.producthunt.com/products/${name}"/><title>${name}</title><content type="html"> &lt;p&gt;\n The best &amp;amp; only\n &lt;/p&gt; &lt;p&gt; &lt;a href="x"&gt;Discussion&lt;/a&gt; &lt;/p&gt;</content><author><name>Sam</name></author></entry>`;
    const r = parseLaunches(`<feed><title>Product Hunt</title>${entry(1, 'old', '2026-12-22')}${entry(2, 'new', '2026-12-24')}</feed>`);
    expect(r.map((i) => i.title)).toEqual(['new', 'old']);
    expect(r[0]).toMatchObject({ meta: 'The best & only', domain: 'Sam', url: 'https://www.producthunt.com/products/new', image: 'https://cards.producthunt.com/cards/posts/2', at: Date.parse('2026-12-24T09:39:21-08:00') });
  });
});

describe('social', () => {
  it('keeps every search and compose page inside that network’s own site', () => {
    for (const n of SOCIAL_NETWORKS) {
      expect(socialDestination(n, socialSearch(n, 'a & b?')), n).toBe('widget');
      expect(new URL(socialSearch(n, 'a & b?')).search).toContain('a%20%26%20b%3F');
      const c = socialCompose(n, 'Hi & bye', 'T');
      if (c) expect(socialDestination(n, c), n).toBe('widget'); else expect(['instagram', 'facebook', 'discord']).toContain(n);
      expect(SOCIAL_SITES[n].hosts.length).toBeGreaterThan(0);
    }
  });
  it('reads the drafts out of an answer and drops what was not asked for', () => {
    const r = parseSocial('Sure:\n```json\n{"drafts":{"x":{"text":" hi "},"tiktok":{"text":"no"},"reddit":{"title":"T","text":5}},"picture":"a cat"}\n```', ['x', 'reddit']);
    expect(r).toEqual({ drafts: { x: { text: 'hi' } }, picture: 'a cat' });
    expect(parseSocial('no', ['x'])).toBeNull();
    expect(socialPrompt('leads', 'plumbers', ['x'], 'notes')).toContain('<project-notes>');
  });
});

describe('Pulse', () => {
  const dash = { totals: { views: 9, uniqueVisitors: 4, cliDownloads: 3, mcpDownloads: 2, desktopDownloads: 1, extensionDownloads: 0, activeSubscriptions: 1, mrrCents: 2950, revenueCents: 2900 },
    series: [{ day: '2026-12-20', views: 9, cliDownloads: 3, mcpDownloads: 2, desktopDownloads: 1, revenueCents: 2900 }],
    apps: [{ slug: 'desk', name: 'Desk', domains: ['desk.dev'], views: 9, revenueCents: 2900 }],
    recentTransactions: [{ external_id: 'p1', app_slug: 'desk', product_name: 'Pro', customer_email: 'someone@example.com', amount_cents: 2900, currency: 'usd', occurred_at: '2026-12-20T00:00:00Z' }] };
  it('signs in once, signs in again when the session ends, and never passes on a customer’s email', async () => {
    let logins = 0, live = '';
    const base = ctx({ host: 'https://pulse.test/', password: 'pw' }, () => ({}));
    const c = { ...base, fetch: async (url: string, init: { headers: Record<string, string> }) => {
      if (url.endsWith('/login')) { live = `s=${++logins}`; return new Response('{}', { headers: { 'set-cookie': `${live}; HttpOnly` } }); }
      return init.headers.cookie === live ? new Response(JSON.stringify(dash)) : new Response('{}', { status: 401 });
    } } as unknown as FeedContext;
    const r = await pulse(c);
    await pulse(c);
    expect(logins).toBe(1);
    live = 'expired';
    await pulse(c);
    expect(logins).toBe(2);
    expect(r.metrics.map((m) => m.value)).toEqual([29, 29.5, 9, 4, 6, 1]);
    expect(JSON.stringify(r)).not.toContain('someone@');
    // npm is inside Pulse's downloads already.
    const h = headlines({ pulse: r, npm: { ok: true, id: 'npm', metrics: [{ key: 'downloads', label: '', value: 500, format: 'count' }] } as unknown as FeedData });
    expect(h.find((x) => x.key === 'downloads')?.value).toBe(6);
  });
});
