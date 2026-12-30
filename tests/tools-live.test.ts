import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createToolsLive, readHarnesses, readModels, readSpaces } from '../electron/tools-live';

const model = (id: string, more: object = {}) => ({ id, name: `Maker: ${id}`, created: 1_790_000_000, context_length: 128_000, architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] }, pricing: { prompt: '0.000003', completion: '0.000015' }, supported_parameters: ['tools'], ...more });

it('keeps models a person can compare: priced, writing text, once each', () => {
  const all = readModels({ data: [model('a/x'), model('a/x:free'), model('~a/latest'), model('b/auto', { pricing: { prompt: '-1', completion: '-1' } }), model('c/draw', { architecture: { output_modalities: ['image'] } }), null] });
  expect(all).toEqual([{ id: 'a/x', name: 'a/x', maker: 'Maker', at: 1_790_000_000_000, input: 3, output: 15, context: 128_000, sees: true, tools: true }]);
  expect(readModels('no')).toEqual([]);
});

it('reads trending Spaces, and only colors it knows', () => {
  expect(readSpaces([{ id: 'ana/demo', likes: 5, cardData: { title: 'Demo', emoji: '🎨', colorFrom: 'red', colorTo: 'url(x)', short_description: 'Draws' } }, { id: '../x' }, { id: 'b/x', cardData: { title: 'Best Face Swap' } }, { id: 'c/y', cardData: { title: 'Y', short_description: 'Uncensored pictures' } }, { id: 'd/z', tags: ['not-for-all-audiences'] }]))
    .toEqual([{ id: 'ana/demo', title: 'Demo', about: 'Draws', emoji: '🎨', from: 'red', to: 'gray', likes: 5 }]);
});

it('takes each picture once, a few at a time, and does not keep asking a page that refuses', async () => {
  let open = 0, most = 0;
  const take = vi.fn(async (url: string) => { most = Math.max(most, ++open); await new Promise((r) => setTimeout(r, 5)); open -= 1; if (url.includes('bad')) throw new Error('no'); return Buffer.from(url); });
  const dir = mkdtempSync(join(tmpdir(), 'shots-'));
  const live = createToolsLive({ dir, take });
  const urls = Array.from({ length: 8 }, (_, i) => `https://a.com/${i}`);
  const [first] = await Promise.all([...urls, urls[0]!].map((u) => live.shot(u)));
  expect(first).toBe(`data:image/jpeg;base64,${Buffer.from(urls[0]!).toString('base64')}`);
  expect(most).toBeLessThanOrEqual(3);
  await createToolsLive({ dir, take }).shot(urls[0]!);
  expect(take).toHaveBeenCalledTimes(8);
  expect([await live.shot('https://bad.com'), await live.shot('https://bad.com')]).toEqual([null, null]);
  expect(take).toHaveBeenCalledTimes(9);
  expect(await live.shot('file:///etc/passwd')).toBeNull();
});

const stats = (macro: number | null, rank: number) => ({ macro, ci: [0.4, 0.6], rank, cost_per_trial: 0.1042, agent_s_per_trial: 1549 });
const INDEX = {
  leaderboard: { _all: { stages: { full: { efforts: { _all: { ranking: ['b', 'a', 'gone', 'none'], models: ['z/glm', 'q/new'], harnesses: { a: stats(0.5, 1), b: stats(0.53, 1), none: stats(null, 3) } } } } } } },
  config: { harnesses: { a: { display: 'Harness A', vendor: 'Ana', logo: 'a.svg' }, b: { display: 'Harness B', vendor: 'Bo', logo: '../secret' }, none: { display: 'None' } }, models: { 'z/glm': { short: 'GLM' } } },
};

it('reads the harness ranking: tied harnesses share a place, and one with no result is left out', () => {
  const board = readHarnesses(INDEX)!;
  expect(board.items).toEqual([
    { id: 'b', name: 'Harness B', maker: 'Bo', rank: 1, solved: 0.53, low: 0.4, high: 0.6, cost: 0.1042, minutes: 1549 / 60 },
    { id: 'a', name: 'Harness A', maker: 'Ana', rank: 1, solved: 0.5, low: 0.4, high: 0.6, cost: 0.1042, minutes: 1549 / 60, logo: 'a.svg' },
  ]);
  expect(board.models).toEqual(['GLM', 'new']);
  for (const odd of [null, {}, { leaderboard: 7 }]) expect(readHarnesses(odd)).toBeNull();
});

afterEach(() => { vi.unstubAllGlobals(); });
it('sends the ranking with its logos inside, and goes without one that does not load', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.endsWith('/api/index') ? Response.json(INDEX) : url.endsWith('/a.svg') ? new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } }) : new Response('', { status: 404 }))));
  const live = createToolsLive({ dir: mkdtempSync(join(tmpdir(), 'shots-')), take: async () => Buffer.from('') });
  const { items } = await live.harnesses();
  expect(items.map((h) => h.logo)).toEqual([undefined, `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`]);
});
