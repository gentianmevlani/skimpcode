// @vitest-environment happy-dom
/** Home › Stats: what it reads from the public boards, and what it says about it. */
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MediaStatBoard } from '../shared/ai-stats';
import { benchOf } from '../shared/model-bench';
import type { OpenRouterModel } from '../src/workspace-product/v4/desktop';
import { uniqueModels } from '../src/workspace-product/v4/home/usage-insights';
import { ArenaBoard, BenchTable, MediaBoard, tiedWithFirst, valueLine } from '../src/workspace-product/v4/modes/StatCharts';
import type { V4Ctx } from '../src/workspace-product/v4/model';

const ctx = { draft: vi.fn(), toast: vi.fn() } as unknown as V4Ctx;
const model = (id: string, name: string, intelligence: number | null, usd: number, extra: Partial<NonNullable<OpenRouterModel['bench']>> = {}, openWeight = false): OpenRouterModel => ({
  id, name, provider: id.split('/')[0]!, context: 1_000_000, promptUsdPerM: usd, completionUsdPerM: usd, free: false, created: Date.parse('2026-12-01'), openWeight,
  bench: { intelligence, codeElo: null, domains: [], scores: intelligence == null ? {} : { intelligence }, arena: {}, ...extra },
});

async function render(node: React.ReactNode) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  const host = document.body.appendChild(document.createElement('div')), root = createRoot(host);
  await act(async () => root.render(node));
  return { host, click: async (el: Element | null) => { await act(async () => (el as HTMLElement).click()); }, done: async () => { await act(async () => root.unmount()); host.remove(); } };
}
const names = (host: Element) => [...host.querySelectorAll('tbody tr th strong')].map((n) => n.textContent);

afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });

describe('benchmark scores from OpenRouter', () => {
  const raw = {
    artificial_analysis: { intelligence_index: 65, coding_agent_index: 60, cyber_index: 64, openness_index: 33, multilingual_index: 91, legal_index: 69, decision_index: 76, engineering_index: 400 },
    design_arena: [
      { arena: 'models', category: 'codecategories', elo: 1504, win_rate: 66.3, rank: 2 },
      { arena: 'agents', category: 'webapps', elo: 1409, win_rate: 73, rank: 1 },
      { arena: 'models', category: 'something-new', elo: 1300, win_rate: 50 },
      { arena: 'models', category: 'website', elo: 'high' },
    ],
  };
  it('keeps every index and arena the page shows, and drops impossible numbers', () => {
    const bench = benchOf(raw)!;
    expect(bench.scores).toEqual({ intelligence: 65, coding_agent: 60, cyber: 64, openness: 33, multilingual: 91, legal: 69 });
    expect(bench.arena).toEqual({ 'models/codecategories': { elo: 1504, win: 66.3 }, 'agents/webapps': { elo: 1409, win: 73 } });
    expect([bench.intelligence, bench.codeElo, bench.domains]).toEqual([65, 1504, [null, null, 69, null, null, null]]);
  });
  it('keeps a model that only has an openness score, and has nothing to say about one with none', () => {
    expect(benchOf({ artificial_analysis: { openness_index: 83 } })?.scores).toEqual({ openness: 83 });
    expect(benchOf({ artificial_analysis: { intelligence_index: null }, design_arena: [] })).toBeNull();
    expect(benchOf(undefined)).toBeNull();
  });
});

describe('the Stats charts', () => {
  const top = model('a/top', 'Acme: Top', 65, 8), dear = model('b/dear', 'Bolt: Dear', 60, 16), cheap = model('c/cheap', 'Coil: Cheap', 30, 0.1, {}, true);

  it('lists each model once, whatever variants the catalog sells', () => {
    expect(uniqueModels([{ ...top, id: 'a/top:batch' }, top, cheap]).map((m) => m.id)).toEqual(['a/top', 'c/cheap']);
  });
  it('puts on the value line only models that nothing cheaper matches', () => {
    expect(valueLine([dear, top, cheap]).map((m) => m.id)).toEqual(['c/cheap', 'a/top']);
  });
  it('ranks by the benchmark that is picked, and says what it measures', async () => {
    const coder = model('d/coder', 'Dyno: Coder', 40, 1, { scores: { intelligence: 40, coding_agent: 70 } });
    const { host, click, done } = await render(createElement(BenchTable, { models: [top, dear, cheap, coder], ctx, empty: '' }));
    expect(names(host)).toEqual(['Top', 'Dear', 'Coder', 'Cheap']);
    await click(host.querySelector('[data-testid="stats-sort-coding_agent"]'));
    expect(names(host)).toEqual(['Coder']);
    expect(host.querySelector('[aria-sort="descending"]')?.textContent).toContain('Coding agent');
    expect(host.textContent).toContain('real software jobs');
    await done();
  });
  it('shows the arena that is picked, best first', async () => {
    const at = (elo: number, win: number) => ({ arena: { 'models/codecategories': { elo, win }, 'models/gamedev': { elo: 3000 - elo, win: 100 - win } } });
    const { host, click, done } = await render(createElement(ArenaBoard, { models: [{ ...top, bench: { ...top.bench!, ...at(1500, 70) } }, { ...dear, bench: { ...dear.bench!, ...at(1400, 60) } }], empty: '' }));
    expect(names(host)).toEqual(['Top', 'Dear']);
    await click(host.querySelector('[data-testid="stats-arena-models/gamedev"]'));
    expect(names(host)).toEqual(['Dear', 'Top']);
    await done();
  });

  const row = (rank: number, score: number, half: number) => ({ id: `${rank}`, rank, name: `Voice ${rank}`, creator: 'Lab', score, ciLow: score - half, ciHigh: score + half, appearances: 1692, openWeights: false });
  it('calls models tied when their likely ranges overlap the first one’s', () => {
    expect(tiedWithFirst([row(1, 1370, 18), row(2, 1366, 17), row(3, 1300, 17)])).toBe(2);
    expect(tiedWithFirst([{ ...row(1, 2, 0), ciLow: null, ciHigh: null }, row(2, 3, 1)])).toBe(1);
    expect(tiedWithFirst([])).toBe(0);
  });
  it('shows votes and the tie on a media board', async () => {
    const board: MediaStatBoard = { id: 'tts', title: 'Text to speech', shortTitle: 'TTS', subtitle: '', group: 'voice', metricLabel: 'Elo', higherIsBetter: true, sourceName: 'Artificial Analysis', sourceUrl: 'https://artificialanalysis.ai', updatedAt: 0, items: [row(1, 1370, 18), row(2, 1366, 17), row(3, 1300, 17)] };
    const { host, done } = await render(createElement(MediaBoard, { board, query: '', openOnly: false, onRetry: () => undefined }));
    expect(host.textContent).toContain('1,692');
    expect(host.textContent).toContain('first 2 are too close to call');
    await done();
  });
});
