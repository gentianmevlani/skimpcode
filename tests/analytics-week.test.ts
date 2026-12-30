import { describe, expect, it } from 'vitest';
import { changeOf, movers, weekly } from '../shared/analytics-links';
import type { FeedSeries, PulseApp } from '../shared/feeds/integration-feeds';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-21T17:00:00Z'); // the UTC day 2026-12-21 is still in progress
const utcDays = (vals: number[]): FeedSeries => ({ label: 'x', format: 'count', bucket: 'day',
  points: vals.map((v, i) => ({ t: Date.parse('2026-12-21T00:00:00Z') - (vals.length - 1 - i) * DAY, v })) });
const app = (id: string, views: number, cli = 0): PulseApp => ({ id, name: id, site: '', views, visitors: 0, cli, mcp: 0, desktop: 0, subscriptions: 0, mrr: 0, revenue: 0 });

describe('changeOf', () => {
  it('reads percent, new, count and flat', () => {
    expect(changeOf(120, 100)).toEqual({ kind: 'pct', pct: 20 });
    expect(changeOf(5, 0)).toEqual({ kind: 'new' });
    expect(changeOf(0, 0)).toEqual({ kind: 'flat' });
    expect(changeOf(7, 4)).toEqual({ kind: 'count', diff: 3 });
    expect(changeOf(4, 4)).toEqual({ kind: 'flat' });
    expect(changeOf(1000, 1001)).toEqual({ kind: 'flat' });
    // A tiny week on either side is a count: 1 to 12 is not a 1100% story.
    expect(changeOf(12, 1)).toEqual({ kind: 'count', diff: 11 });
  });
});

describe('weekly', () => {
  it('leaves out the day in progress and compares 7 full days with the 7 before', () => {
    // 15 points: 7 last-week days of 10, 7 this-week days of 20, then today's partial 1000
    const w = weekly(utcDays([...Array(7).fill(10), ...Array(7).fill(20), 1000]), NOW)!;
    expect([w.before, w.now]).toEqual([70, 140]);
    expect(w.change).toEqual({ kind: 'pct', pct: 100 });
    expect(w.days).toHaveLength(14);
  });
  it('counts calendar days, so a source that skips quiet days compares equal spans', () => {
    const end = Date.parse('2026-12-20T00:00:00Z');
    // Google Search Console sends no row for a day without impressions.
    const rows = [[13, 1], [12, 1], [11, 1], [10, 1], [9, 1], [8, 1], [7, 1], [3, 5], [0, 5]].map(([k, v]) => ({ t: end - k! * DAY, v: v! }));
    const w = weekly({ label: 'clicks', format: 'count', bucket: 'day', points: rows }, NOW)!;
    expect([w.before, w.now]).toEqual([7, 10]);
    expect(w.days.map((d) => d.v)).toEqual([1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 5, 0, 0, 5]);
    expect(w.days.at(-1)!.t).toBe(end);
  });
  it('needs 14 full days of a daily series', () => {
    expect(weekly(utcDays(Array(10).fill(1)), NOW)).toBeNull();
    expect(weekly({ ...utcDays(Array(30).fill(1)), bucket: 'hour' }, NOW)).toBeNull();
    expect(weekly(null, NOW)).toBeNull();
  });
});

describe('movers', () => {
  it('compares this week with the usual week and ranks by size of change', () => {
    const m = movers([app('a', 300), app('b', 10, 50), app('c', 0)], [app('a', 530), app('b', 240, 50), app('c', 0)]);
    expect(m.up.map((x) => [x.id, x.metric, x.usual])).toEqual([['a', 'views', 70], ['b', 'downloads', 0]]);
    expect(m.down.map((x) => [x.id, x.metric, x.usual])).toEqual([['b', 'views', 70]]);
  });
  it('never makes a usual week below zero', () => {
    expect(movers([app('new', 40)], []).up[0]).toMatchObject({ id: 'new', usual: 0, change: { kind: 'new' } });
  });
});
