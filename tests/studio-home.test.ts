import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFeedsHost } from '../electron/feeds/feeds-host';
import { getIntegration } from '../shared/feeds/integrations';
import { CUSTOMIZE_GROUPS, customCategory } from '../src/workspace/morf/apps/desktop/src/components/home-widgets/customize-catalog';
import { DEFAULT_LAYOUT, WIDGET_CATALOG, addWidget, feedOf, removeWidget, resizeWidget, sanitizeLayout, withTopWidgets } from '../src/workspace-product/v4/home/home-layout';
import { normalizeHero } from '../src/workspace/morf/apps/desktop/src/lib/hero-style';
import { loadHomeFont, loadFontSize } from '../src/workspace/morf/apps/desktop/src/lib/home-font';
import { overlaps } from '../src/workspace-product/v4/home/free-layout';

describe('Studio Home service feeds', () => {
  const host = (fetch?: (url: string, init: unknown) => Promise<unknown>) => {
    const stateDir = mkdtempSync(join(tmpdir(), 'islx-feeds-'));
    const protector = { wrap: (p: string) => Buffer.from(p).reverse().toString('base64'), unwrap: (c: string) => Buffer.from(c, 'base64').reverse().toString() };
    return { stateDir, h: createFeedsHost({ stateDir, protector, disposable: false, githubToken: async () => null, openExternal: () => undefined, fetch: fetch as never }).handlers };
  };

  it('seed mode shows sample data in every widget without reading an account', async () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'islx-feeds-'));
    const fetch = vi.fn();
    const make = (seed: boolean) => createFeedsHost({ stateDir, protector: null, disposable: true, githubToken: async () => null, openExternal: () => undefined, fetch: fetch as never, seed }).handlers;
    const seeded = make(true);
    expect((await seeded.feedsCatalog()).every((c) => c.connected)).toBe(true);
    for (const c of await seeded.feedsCatalog()) {
      const data = await seeded.feedsRead(null, c.id, {}, false);
      expect(data.ok && data.sample && data.metrics.length > 0, c.id).toBe(true);
    }
    expect(fetch).not.toHaveBeenCalled();
    const plain = make(false);
    expect((await plain.feedsCatalog()).some((c) => c.connected)).toBe(false);
    expect(await plain.feedsRead(null, 'stripe', {}, false)).not.toHaveProperty('sample');
  });

  it('stores secrets encrypted and never returns them in the catalog', async () => {
    const { stateDir, h } = host();
    const before = await h.feedsCatalog();
    expect(before.find((c) => c.id === 'sentry')?.connected).toBe(false);
    const sentry = getIntegration('sentry');
    const values = Object.fromEntries(sentry.fields.map((f) => [f.key, f.secret ? 'sntryu_SECRETxyz' + 'a'.repeat(56) : f.defaultValue ?? 'my-org']));
    const after = h.feedsConnect(null, 'sentry', values);
    expect(after.find((c) => c.id === 'sentry')?.connected).toBe(true);
    const disk = readFileSync(join(stateDir, 'integrations', 'sentry.json'), 'utf8');
    expect(disk).not.toContain('SECRETxyz');
    expect(disk).toContain('enc:');
    expect(JSON.stringify(after)).not.toContain('SECRETxyz');
    expect(h.feedsDisconnect(null, 'sentry').find((c) => c.id === 'sentry')?.connected).toBe(false);
  });

  it('refuses malformed keys, unknown services and links off the provider', async () => {
    const { h } = host();
    expect(() => h.feedsConnect(null, 'github', { token: 'nope' })).toThrow(/does not look like/);
    expect(() => h.feedsConnect(null, 'not-a-service', {})).toThrow(/Unknown service/);
    await expect(h.feedsOpen(null, 'github', 'https://evil.example/x')).rejects.toThrow(/outside the provider/);
    expect(await h.feedsRead(null, 'stripe', { range: '7d' }, false)).toMatchObject({ ok: false, reason: 'disconnected' });
  });

  it("Morf's Customize groups offer only widgets Studio has", () => {
    const offered = CUSTOMIZE_GROUPS.flatMap((g) => g.items.map((i) => i.kind));
    expect(offered.filter((k) => !(k in WIDGET_CATALOG))).toEqual([]);
    // Services (GitHub, Sentry, PostHog…) are not a group: they sit under "Add a custom widget".
    expect(offered).toEqual(expect.arrayContaining(['social-x', 'social-reddit', 'social-linkedin', 'feed-youtube', 'date']));
  });
});

describe('Studio Home layout', () => {
  const noOverlap = (l: readonly { id: string; col: number; row: number; w: number; h: number }[]) =>
    l.every((a, i) => l.every((b, j) => i === j || !overlaps(a, b)));

  it('default layout, add, remove and resize never overlap', () => {
    expect(noOverlap(DEFAULT_LAYOUT)).toBe(true);
    let l = addWidget(DEFAULT_LAYOUT, 'date');
    expect(l.some((w) => w.kind === 'date')).toBe(true);
    l = resizeWidget(l, 'calendar', 12, 10);
    expect(noOverlap(l)).toBe(true);
    expect(removeWidget(l, 'date').some((w) => w.kind === 'date')).toBe(false);
  });

  it('starts with the nine saved widget positions and keeps other feeds available', () => {
    expect(feedOf('feed-sentry')).toBe('sentry');
    expect(feedOf('threads')).toBeNull();
    expect(DEFAULT_LAYOUT.map((w) => w.kind)).toEqual([
      'hackertube', 'hackathons', 'news', 'markets', 'calendar', 'feed-posthog', 'feed-github', 'notes', 'social-linkedin',
    ]);
    expect(DEFAULT_LAYOUT[8]).toMatchObject({ col: 0, row: 88, w: 48, h: 52 });
    expect(sanitizeLayout(DEFAULT_LAYOUT)).toEqual(DEFAULT_LAYOUT);
  });

  it('uses Orbit and the large clock for a new profile and respects saved choices', () => {
    expect(normalizeHero(null)).toMatchObject({ wallpaper: 'orbit', clock: 'big', clockFace: 'grotesk', seconds: false, clockSize: 90, hidden: ['lede'] });
    expect(normalizeHero({ wallpaper: 'silk', clock: 'digital', seconds: true, hidden: [] })).toMatchObject({ wallpaper: 'silk', clock: 'digital', seconds: true, hidden: [] });
    expect(loadHomeFont(null)).toBe('sf-pro');
    expect(loadFontSize(null)).toBe(95);
    expect(loadFontSize({ getItem: () => '100', setItem: vi.fn() })).toBe(100);
  });

  it('adds the accounts, music, insights and model widgets to a saved layout once, on top, and lets removal stick', () => {
    const mem = new Map<string, string>();
    const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    const saved = sanitizeLayout([{ kind: 'threads', col: 0, row: 0, w: 24, h: 20 }, { kind: 'notes', col: 24, row: 0, w: 24, h: 20 }])!;
    const once = withTopWidgets(saved, store);
    expect(once.slice(0, 5).map((w) => w.kind)).toEqual(['accounts', 'spotify', 'insights', 'open-models', 'frontier-models']);
    expect(once.find((w) => w.kind === 'insights')!.row).toBe(16);
    expect(noOverlap(once)).toBe(true);
    expect(withTopWidgets(removeWidget(once, 'open-models'), store).some((w) => w.kind === 'open-models')).toBe(false);
  });

  it('turns a saved X or LinkedIn analytics widget into the feed widget, where it was', () => {
    expect(sanitizeLayout([{ kind: 'feed-linkedin', col: 0, row: 88, w: 48, h: 52 }, { kind: 'social-linkedin', col: 0, row: 0, w: 24, h: 20 }]))
      .toEqual([{ id: 'social-linkedin', kind: 'social-linkedin', label: 'LinkedIn', col: 0, row: 88, w: 48, h: 52 }]);
  });

  it('drops unknown kinds and repairs saved layouts', () => {
    const l = sanitizeLayout([{ kind: 'threads', col: 0, row: 0, w: 6, h: 5 }, { kind: 'bogus' }, { kind: 'notes', col: 0, row: 0, w: 6, h: 5 }])!;
    expect(l.map((w) => w.kind)).toEqual(['threads', 'notes']);
    expect(noOverlap(l)).toBe(true);
  });
});
