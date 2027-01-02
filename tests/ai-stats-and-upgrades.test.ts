// @vitest-environment happy-dom
/**
 * End-to-end verification for the Home redesign, live all-modality Stats page, quick-paste API key
 * detection, custom PostHog Analytics page, project-progress Social drafting, and fresh Latest feeds.
 */
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  parseArenaBoard,
  parseImageBoard,
  parseSpeechToTextBoard,
} from '../electron/ai-stats';
import { readSpaces } from '../electron/tools-live';
import { filterRecent24h, parseSkills24h } from '../shared/feeds/latest-feeds';
import { feedUrls, parseRecentImmunefi } from '../shared/feeds/public-feeds';
import { buildProjectProgressBrief, socialPrompt } from '../shared/social-write';
import { detectKeyProvider } from '../src/workspace-product/v4/home/hero-board';
import { Analytics } from '../src/workspace-product/v4/modes/Analytics';
import { DropZone } from '../src/workspace-product/v4/modes/DropZone';
import { Stats } from '../src/workspace-product/v4/modes/Stats';
import type { V4Ctx } from '../src/workspace-product/v4/model';

const wrapFlight = (payload: string) =>
  `<html><script>self.__next_f.push([1,${JSON.stringify(payload)}])</script></html>`;

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  localStorage.clear();
  delete (window as unknown as { islx?: unknown }).islx;
});

async function render(node: React.ReactNode) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  await act(async () => {
    root.render(node);
    await new Promise((r) => setTimeout(r, 25));
  });
  return {
    host,
    unmount: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

describe('Artificial Analysis live multi-modality parsers', () => {
  it('reads only the overall [[null,[...]]] arena table and ignores per-category sub-tables', () => {
    const overall = [
      { formatted: { rank: '1' }, values: { id: 'el-v3', name: 'ElevenLabs v3', creator: { name: 'ElevenLabs' }, elo: 1215, ciDelta: 8, openWeights: false, pricePer1mCharacters: 120, appearances: 4500 } },
      { formatted: { rank: '2' }, values: { id: 'kokoro', name: 'Kokoro 82M', creator: { name: 'Hexgrad' }, elo: 1142, openWeights: true, appearances: 3100 } },
    ];
    const category = [
      { formatted: { rank: '1' }, values: { id: 'sub', name: 'SubCategory Only', creator: { name: 'Other' }, elo: 1400 } },
    ];
    const html = wrapFlight(`4:[[null,${JSON.stringify(overall)}],["narration",${JSON.stringify(category)}]]`);
    const rows = parseArenaBoard(html, 'tts');
    expect(rows.map((r) => [r.name, r.score, r.openWeights])).toEqual([
      ['ElevenLabs v3', 1215, false],
      ['Kokoro 82M', 1142, true],
    ]);
  });

  it('parses Music initialData arena rows', () => {
    const html = wrapFlight(
      `12:{"initialData":[{"formatted":{"rank":"1"},"values":{"id":"suno-v5","name":"Suno v5","creator":{"name":"Suno"},"elo":1260,"openWeights":false}}]}`,
    );
    const rows = parseArenaBoard(html, 'music');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: 'Suno v5', creator: 'Suno', score: 1260, rank: 1 });
  });

  it('parses Text-to-Image / Image Editing source.data models and scopes', () => {
    const payload = {
      source: {
        data: {
          models: [
            { id: 'flux-2', name: 'FLUX.2 Pro', creator: { name: 'Black Forest Labs' } },
            { id: 'sd-next', name: 'SD Next', creator: { name: 'Stability' }, openWeightsUrl: 'https://huggingface.co/sd-next' },
          ],
          scopes: [[null, [[0, 1244, 5200, 7, [1, 1]], [1, 1188, 4100, 9, [2, 2]]]]],
        },
      },
    };
    const rows = parseImageBoard(wrapFlight(JSON.stringify(payload)));
    expect(rows.map((r) => [r.name, r.score, r.rank, r.openWeights])).toEqual([
      ['FLUX.2 Pro', 1244, 1, false],
      ['SD Next', 1188, 2, true],
    ]);
  });

  it('parses Speech-to-Text (ASR) sorted by lowest WER first', () => {
    const payload = {
      defaultSelected: [
        { id: 'whisper-v3', displayName: 'Whisper Large v3', model: { id: 'whisper-v3', creator: { name: 'OpenAI' }, openWeights: true }, aaWerIndex: 0.064, performance: { medianSpeedFactor: 45 }, pricePer1kMinutes: 0.6 },
        { id: 'scribe-v2', displayName: 'Scribe v2', model: { id: 'scribe-v2', creator: { name: 'ElevenLabs' }, openWeights: false }, aaWerIndex: 0.031, performance: { medianSpeedFactor: 82 }, pricePer1kMinutes: 2.2 },
      ],
    };
    const rows = parseSpeechToTextBoard(wrapFlight(JSON.stringify(payload)));
    expect(rows.map((r) => [r.name, r.score, r.rank])).toEqual([
      ['Scribe v2', 3.1, 1],
      ['Whisper Large v3', 6.4, 2],
    ]);
  });
});

describe('Quick-paste API key provider detection', () => {
  it.each([
    ['vck_1234567890abcdef', 'tokenpass'],
    ['gsk_1234567890abcdef', 'groq'],
    ['fw_3Zabcd1234567890', 'fireworks'],
    ['sk-or-v1-1234567890abcdef', 'openrouter'],
    ['sk-ant-api03-1234567890', 'anthropic'],
    ['csk-1234567890abcdef', 'cerebras'],
    ['tgp_v1_1234567890abcdef', 'together'],
    ['xai-1234567890abcdef', 'xai'],
    ['AIzaSyD1234567890abcdef', 'google'],
    ['sk-proj-1234567890abcdef', 'openai'],
    ['ghp_1234567890abcdef', 'github'],
  ])('detects %s as %s', (key, expected) => {
    expect(detectKeyProvider(key)).toBe(expected);
  });
});

describe('Social project-progress drafting', () => {
  it('builds a grounded brief and instructs human voice with no em dashes', () => {
    const brief = buildProjectProgressBrief(
      [{ name: 'SkimpCode', branch: 'feat/calmer-chat', commits: ['Add Stats page', 'Fix Desktop mode'], dirty: ['M src/work.tsx'], readme: 'Fast coding desktop app' }],
      'What I shipped',
    );
    expect(brief).toContain('SkimpCode');
    expect(brief).toContain('Add Stats page');
    const prompt = socialPrompt('progress', brief, ['x', 'linkedin']);
    expect(prompt).toContain('<project-progress>');
    expect(prompt).toContain('no em dashes');
  });

  it('calls socialWrite with ask="progress" from DropZone Generate next posts button', async () => {
    const socialWrite = vi.fn(async () => ({
      drafts: { x: { text: 'Shipped live Stats across TTS, video, and music models today.' } },
      picture: 'Screenshot of the new Stats tab',
    }));
    (window as unknown as { islx: unknown }).islx = { providerKeys: async () => ({}), socialWrite };
    const { host, unmount } = await render(
      createElement(DropZone, { bring: vi.fn(async () => 1) }),
    );
    try {
      const btn = host.querySelector<HTMLButtonElement>('[data-testid="social-generate-progress"]')!;
      expect(btn).not.toBeNull();
      await act(async () => {
        btn.click();
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(socialWrite).toHaveBeenCalledWith(
        'progress',
        expect.any(String),
        expect.any(Array),
      );
      expect(host.textContent).toContain('Shipped live Stats');
    } finally {
      await unmount();
    }
  });
});

describe('Latest feeds freshness (24h and weekly)', () => {
  it('ranks skills by last 24h daily bucket rather than cumulative all-time installs', () => {
    const html = `self.__next_f.push([1,"{\\"initialSkills\\":[{\\"source\\":\\"a/legacy\\",\\"skillId\\":\\"old\\",\\"name\\":\\"old\\",\\"installs\\":9000000,\\"weeklyInstalls\\":[100,90,80,70,60,50,40,30]},{\\"source\\":\\"b/hot\\",\\"skillId\\":\\"rising\\",\\"name\\":\\"rising\\",\\"installs\\":120000,\\"weeklyInstalls\\":[1000,2000,5000,8000,12000,15000,40000,85000]}]}"])`;
    const rows = parseSkills24h(html);
    expect(rows.map((r) => [r.title, r.points])).toEqual([
      ['rising', 85000],
      ['old', 40],
    ]);
  });

  it('filters Product Hunt launches to last 24h first, padding only when sparse', () => {
    const now = Date.parse('2027-01-02T15:00:00Z');
    const items = Array.from({ length: 8 }, (_, i) => ({
      id: `p-${i}`,
      title: `App ${i}`,
      url: `https://www.producthunt.com/products/app-${i}`,
      at: now - (i < 6 ? i * 2 : 48 + i) * 3_600_000,
    }));
    const kept = filterRecent24h(items, now, 6);
    expect(kept).toHaveLength(6);
    expect(kept.every((i) => now - i.at! <= 86_400_000)).toBe(true);
  });

  it('prioritizes Immunefi bug bounties updated in the last 24 hours', () => {
    const now = Date.parse('2027-01-02T15:00:00Z');
    const rows = parseRecentImmunefi([
      { slug: 'giant-old', project: 'GiantOld', maxBounty: 10_000_000, updatedDate: '2026-10-01T00:00:00Z' },
      { slug: 'fresh-small', project: 'FreshSmall', maxBounty: 50_000, updatedDate: '2027-01-02T10:00:00Z' },
      { slug: 'fresh-big', project: 'FreshBig', maxBounty: 250_000, updatedDate: '2027-01-02T09:00:00Z' },
    ], now);
    expect(rows.map((r) => r.title)).toEqual(['FreshBig', 'FreshSmall', 'GiantOld']);
  });

  it('prioritizes Hugging Face Spaces updated in the last 24 hours', () => {
    const now = Date.parse('2027-01-02T15:00:00Z');
    const rows = readSpaces([
      { id: 'old/top', likes: 9999, trendingScore: 800, lastModified: '2026-11-01T00:00:00Z', cardData: { title: 'Old Top' } },
      { id: 'new/hot', likes: 400, trendingScore: 500, lastModified: '2027-01-02T12:00:00Z', cardData: { title: 'New Hot' } },
    ], now);
    expect(rows.map((r) => r.id)).toEqual(['new/hot', 'old/top']);
  });

  it('queries Hacker News stories from the last 24 hours and Devpost recently added hackathons', () => {
    const nowSec = Math.floor(Date.parse('2027-01-02T15:00:00Z') / 1000);
    expect(feedUrls('news', nowSec)).toContain(`created_at_i%3E${nowSec - 86_400}`);
    expect(feedUrls('hackathons', nowSec)).toContain('order_by=recently-added');
  });
});

describe('Custom PostHog page inside Analytics and Stats live refresh', () => {
  const ctx = {
    snap: { project: { name: 'desk', repoPath: '/desk', openedAt: '' }, conversations: [], accounts: [], activeModelConfig: { providerId: 'skimmer', modelId: 'auto', name: 'Auto' }, pendingApprovals: [], approvalHistory: [] },
    toast: vi.fn(),
    draft: vi.fn(),
    openSettings: vi.fn(),
    client: {},
  } as unknown as V4Ctx;

  it('renders a dedicated PostHog tab inside Analytics that works for everyone without Pulse', async () => {
    const feedsRead = vi.fn(async () => ({
      ok: true,
      id: 'posthog',
      metrics: [
        { key: 'views', label: 'Pageviews', value: 1842, format: 'count', deltaPct: 14 },
        { key: 'visitors', label: 'Unique users', value: 620, format: 'count', deltaPct: 8 },
      ],
      series: { label: 'Pageviews', format: 'count', bucket: 'day', points: [{ t: Date.parse('2027-01-01T00:00:00Z'), v: 900 }, { t: Date.parse('2027-01-02T00:00:00Z'), v: 942 }] },
      items: [{ id: '/pricing', title: '/pricing', value: 412, format: 'count' }],
      views: [{ value: 'events:0', label: 'Events' }, { value: 'dash:1', label: 'Growth' }],
      at: Date.now(),
    }));
    (window as unknown as { islx: unknown }).islx = {
      providerKeys: async () => ({}),
      cloudAccount: async () => ({ mode: 'live', signedIn: false }),
      feedsCatalog: async () => [
        { id: 'pulse', name: 'Pulse', description: '', fields: [], connected: false, account: true },
        { id: 'posthog', name: 'PostHog', description: 'Product analytics', fields: [{ key: 'apiKey', label: 'API Key', secret: true }], connected: true },
      ],
      feedsRead,
      pulseSites: async () => ({ view: { sites: [] } }),
    };
    const { host, unmount } = await render(createElement(Analytics, { ctx }));
    try {
      const phTab = host.querySelector<HTMLButtonElement>('[data-testid="analytics-tab-posthog"]')!;
      expect(phTab).not.toBeNull();
      await act(async () => {
        phTab.click();
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(host.querySelector('[data-testid="analytics-posthog-page"]')).not.toBeNull();
      expect(host.textContent).toContain('1,842');
      expect(host.textContent).toContain('/pricing');
    } finally {
      await unmount();
    }
  });

  it('refreshes live Stats boards when clicking Refresh now', async () => {
    const components = vi.fn(async (op: string) => {
      if (op === 'stats') {
        return {
          fetchedAt: Date.now(),
          boards: [
            { id: 'tts', title: 'Text-to-Speech (TTS)', shortTitle: 'TTS', subtitle: 'Speech Arena', group: 'voice', metricLabel: 'Elo', higherIsBetter: true, sourceName: 'Artificial Analysis', sourceUrl: 'https://artificialanalysis.ai/text-to-speech/leaderboard', updatedAt: Date.now(), items: [{ id: '1', name: 'ElevenLabs v3', creator: 'ElevenLabs', rank: 1, score: 1215, openWeights: false }] },
            { id: 'music', title: 'AI Music', shortTitle: 'Music', subtitle: 'Music Arena', group: 'music', metricLabel: 'Elo', higherIsBetter: true, sourceName: 'Artificial Analysis', sourceUrl: 'https://artificialanalysis.ai/music', updatedAt: Date.now(), items: [{ id: '2', name: 'Suno v5', creator: 'Suno', rank: 1, score: 1260, openWeights: false }] },
          ],
        };
      }
      if (op === 'models') return [];
      if (op === 'harnesses') return { url: 'https://huggingface.co', models: ['GLM'], items: [] };
      return [];
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"data":[]}')));
    (window as unknown as { islx: unknown }).islx = { providerKeys: async () => ({}), components };
    const { host, unmount } = await render(createElement(Stats, { ctx }));
    try {
      expect(host.textContent).toContain('ElevenLabs v3');
      expect(host.textContent).toContain('Suno v5');
      const refresh = host.querySelector<HTMLButtonElement>('[data-testid="stats-refresh"]')!;
      await act(async () => {
        refresh.click();
        await new Promise((r) => setTimeout(r, 25));
      });
      expect(components).toHaveBeenCalledWith('stats', { force: true });
    } finally {
      await unmount();
    }
  });
});
