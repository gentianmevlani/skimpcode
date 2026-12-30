import { describe, expect, it } from 'vitest';
import type { MarketplaceListing } from '../src/workspace-product/v4/desktop';
import { assuranceCopy, filterListings, marketplaceTitle, verificationLine, voteLine, type MarketFilter } from '../src/workspace-product/v4/marketplace-filter';

const listing = (name: string, over: { marketplace?: string; from?: string; kind?: 'exoskill' | 'reflex' | 'none'; verified?: boolean; summary?: string } = {}): MarketplaceListing => ({
  id: `${over.marketplace ?? 'official'}/p-${name}/${over.from ?? 'skill'}/${name}`,
  marketplace: over.marketplace ?? 'official',
  pluginId: `p-${name}`,
  name,
  from: over.from ?? 'skill',
  summary: over.summary ?? '',
  source: `plugins/p-${name}/skills/${name}/SKILL.md`,
  touches: { scripts: false, hooks: [], mcpServers: [] },
  original: { available: true },
  islx: { kind: over.kind ?? 'none', status: 'converted', steps: [], assurance: over.verified ? 'VERIFIED_EQUIVALENT' : 'UNVERIFIED', classCached: false },
});

const ALL: MarketFilter = { q: '', marketplace: 'all', type: 'all', status: 'all' };
const items = [
  listing('zeta'),
  listing('commit', { from: 'command', kind: 'exoskill', verified: true, summary: 'Create a git commit' }),
  listing('alpha', { kind: 'exoskill' }),
  listing('guard', { from: 'hook', kind: 'reflex', marketplace: 'community' }),
  listing('reviewer', { from: 'agent', summary: 'Reviews pull requests' }),
];
const names = (f: Partial<MarketFilter>) => filterListings(items, { ...ALL, ...f }).map((l) => l.name);

describe('marketplace filter', () => {
  it('orders verified, then SkimpCode versions, then originals, by name within each', () => {
    expect(names({})).toEqual(['commit', 'alpha', 'guard', 'reviewer', 'zeta']);
  });

  it('filters by marketplace, type and SkimpCode status', () => {
    expect(names({ marketplace: 'community' })).toEqual(['guard']);
    expect(names({ type: 'agent' })).toEqual(['reviewer']);
    expect(names({ status: 'has-islx' })).toEqual(['commit', 'alpha', 'guard']);
    expect(names({ status: 'verified' })).toEqual(['commit']);
    expect(names({ status: 'original-only' })).toEqual(['reviewer', 'zeta']);
    expect(names({ type: 'skill', status: 'original-only' })).toEqual(['zeta']);
  });

  it('matches every search word across name, plugin, marketplace and summary', () => {
    expect(names({ q: '  PULL requests ' })).toEqual(['reviewer']);
    expect(names({ q: 'git commit' })).toEqual(['commit']);
    expect(names({ q: 'community' })).toEqual(['guard']);
    expect(names({ q: 'git pull' })).toEqual([]);
  });

  it('stays fast on a 1,000-item catalog', () => {
    const big = Array.from({ length: 1000 }, (_, i) => listing(`item-${i}`, { kind: i % 3 ? 'none' : 'exoskill', verified: i % 30 === 0 }));
    const t = performance.now();
    for (let i = 0; i < 20; i++) filterListings(big, { ...ALL, q: 'item 9' });
    expect((performance.now() - t) / 20).toBeLessThan(25);
  });
});

describe('marketplace copy', () => {
  it('formats verification scores without claiming improvement', () => {
    expect(verificationLine({ original: '87/90', islx: '87/90', verdict: 'ties', model: 'Opus 5.5', at: '' })).toBe('Original 87/90 · SkimpCode 87/90 · ties · Opus 5.5');
    expect(verificationLine({ original: '87/90', islx: '86/90', verdict: 'loses', model: 'unknown', at: '' })).toBe('Original 87/90 · SkimpCode 86/90 · loses');
    const copy = [items[1]!, items[2]!, items[4]!].map(assuranceCopy);
    expect(copy[0]).toBe('Same result as the original in testing, plus a step-by-step receipt.');
    expect(copy[1]).toBe('Not yet checked against the original.');
    for (const c of copy) expect(c).not.toMatch(/better|improv/i);
  });

  it('shows the class vote tally', () => {
    expect(voteLine(undefined, undefined)).toBe('Not classified yet');
    expect(voteLine('procedure', { procedure: 3 })).toBe('procedure · 3 of 3 votes');
    expect(voteLine('procedure', { procedure: 2, reference: 1 })).toBe('procedure · 2 of 3 votes');
    expect(voteLine('split', { procedure: 1, reference: 1 })).toBe('split · procedure 1, reference 1 of 2 votes');
  });
});

it('shows readable marketplace titles and keeps the original lookup and install keys', () => {
  const hook = listing('import.claude_security.pretooluse_1_1', { from: 'hook' });
  expect(marketplaceTitle(hook.name)).toBe('Claude Security · Before Tool Use');
  expect(marketplaceTitle('import.claude_security')).toBe('Claude Security');
  expect(marketplaceTitle('github-api_review')).toBe('GitHub API Review');
  expect(marketplaceTitle('Build an iOS app')).toBe('Build an iOS app');
  for (const q of ['before tool use', hook.name]) {
    expect(filterListings([hook], { ...ALL, q })[0]).toBe(hook);
  }
});
