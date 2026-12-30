import { describe, expect, it } from 'vitest';
import { readFeed, type FeedContext, type FeedFetch } from '../electron/feeds/integration-feeds';

/** Answers exact URLs; anything else is a 500. */
const fake = (routes: Record<string, unknown>): FeedFetch => async (url) =>
  url in routes ? { status: 200, ok: true, json: async () => routes[url] } : { status: 500, ok: false, json: async () => ({}) };
const ctx = (fetch: FeedFetch, values: Record<string, string>, view = ''): FeedContext => ({ values, options: { range: '7d', filter: '', view }, fetch, now: Date.UTC(2026, 11, 11) });

const REPOS = 'https://api.github.com/user/repos?sort=pushed&per_page=100';
const repo = { full_name: 'me/app', private: false, language: 'TypeScript', pushed_at: '2026-12-10T00:00:00Z', html_url: 'https://github.com/me/app', open_issues_count: 2 };
const calendar = { data: { viewer: { login: 'me', contributionsCollection: { contributionCalendar: { weeks: [{ contributionDays: [{ date: '2026-12-06', contributionCount: 0 }, { date: '2026-12-07', contributionCount: 3 }] }] } } } } };

describe('native service widgets', () => {
  it('GitHub reads the contribution calendar beside the repositories, and keeps the repositories when it cannot', async () => {
    const token = { token: 'ghp_aaaaaaaaaaaaaaaaaaaaaaaa' };
    const r = await readFeed('github', ctx(fake({ [REPOS]: [repo], 'https://api.github.com/graphql': calendar }), token));
    expect(r.ok && r.account).toBe('me');
    expect(r.ok && r.series?.points.map((p) => p.v)).toEqual([0, 3]);
    expect(r.ok && r.series?.points[1]!.t).toBe(Date.UTC(2026, 11, 7));
    expect(r.ok && r.items[0]!.title).toBe('me/app');

    const noCal = await readFeed('github', ctx(fake({ [REPOS]: [repo] }), token));
    expect(noCal.ok && noCal.series).toBeNull();
    expect(noCal.ok && noCal.items.length).toBe(1);
  });

  it('PostHog tiles carry their own trend line; funnels carry conversion', async () => {
    const base = 'https://us.posthog.com';
    const r = await readFeed('posthog', ctx(fake({
      [`${base}/api/projects/`]: { results: [{ id: 1, name: 'Site' }] },
      [`${base}/api/projects/1/dashboards/?limit=100`]: { results: [{ id: 7, name: 'Main', last_viewed_at: '2026-12-10T00:00:00Z' }] },
      [`${base}/api/projects/1/dashboards/7/?refresh=blocking`]: {
        name: 'Main',
        tiles: [
          { insight: { id: 11, name: 'Signups', query: { kind: 'InsightVizNode', source: { kind: 'TrendsQuery' } }, result: [{ data: [1, 2, 3], days: ['2026-12-08', '2026-12-09', '2026-12-10'], count: 6 }] } },
          { insight: { id: 12, name: 'Checkout', query: { kind: 'InsightVizNode', source: { kind: 'FunnelsQuery' } }, result: [{ name: 'cart', count: 10 }, { name: 'paid', count: 4 }] } },
        ],
      },
    }), { apiKey: 'phx_aaaaaaaaaaaaaaaaaaaaaaaa' }));
    expect(r.ok && r.view).toBe('1:7');
    expect(r.ok && r.views?.map((v) => v.value)).toEqual(['1:7', 'events']);
    expect(r.ok && r.metrics[0]!.spark).toEqual([1, 2, 3]);
    expect(r.ok && r.metrics[1]!.spark).toBeUndefined();
    expect(r.ok && r.metrics[1]!.value).toBe(40);
    expect(r.ok && r.items[0]!.url).toBe(`${base}/project/1/insights/11`);
  });
});
