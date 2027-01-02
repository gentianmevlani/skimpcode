// @vitest-environment happy-dom
/* The dashboard ends in the model rankings, in view; Analytics shows what it will look like before anything is connected. */
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { V4Ctx } from '../src/workspace-product/v4/model';

// The message box has its own tests and needs a whole project behind it.
vi.mock('../src/workspace-product/v4/work', async (real) => ({ ...(await real<object>()), Composer: () => null }));

const ctx = { snap: { project: { name: 'desk', repoPath: '/desk', openedAt: '' }, conversations: [], accounts: [], activeModelConfig: { providerId: 'skimmer', modelId: 'auto', name: 'Auto' }, pendingApprovals: [], approvalHistory: [] }, toast: vi.fn(), draft: vi.fn(), go: vi.fn(), openSettings: vi.fn(), client: {} } as unknown as V4Ctx;
let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
let run: ReturnType<typeof vi.fn>;
let cloudAccount: typeof import('../src/workspace-product/v4/desktop')['cloudAccount'];
let Analytics: typeof import('../src/workspace-product/v4/modes/Analytics')['Analytics'];
const pulseEntry = { id: 'pulse', name: 'Pulse', description: '', fields: [], connected: false, account: true };
/** The app keeps the connection list for the whole visit, so each visit starts afresh. */
const visit = async () => {
  vi.resetModules();
  ({ cloudAccount } = await import('../src/workspace-product/v4/desktop'));
  ({ Analytics } = await import('../src/workspace-product/v4/modes/Analytics'));
};
beforeEach(async () => {
  await visit();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  localStorage.clear();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  run = vi.fn(async () => ({ mode: 'live', signedIn: false }));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete (window as unknown as { islx?: unknown }).islx;
  vi.unstubAllGlobals();
});
const bridge = (extra: object = {}) => { (window as unknown as { islx: unknown }).islx = { providerKeys: async () => [], cloudAccount: run, feedsCatalog: async () => [pulseEntry], feedsRead: vi.fn(), pulseSites: async () => ({ view: { sites: [] } }), ...extra }; };
const show = (el: React.ReactElement) => act(async () => { root.render(el); await new Promise((r) => setTimeout(r, 20)); });



it('keeps the dashboard focused on SkimpCode and puts model comparisons and media rankings on Stats', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"data":[]}')));
  bridge({
    components: vi.fn(async (op: string) =>
      op === 'stats'
        ? {
          fetchedAt: Date.now(),
          boards: [{ id: 'tts', title: 'Text-to-Speech (TTS)', shortTitle: 'TTS', subtitle: 'Speech Arena', group: 'voice', metricLabel: 'Elo', higherIsBetter: true, sourceName: 'Artificial Analysis', sourceUrl: 'https://artificialanalysis.ai/text-to-speech/leaderboard', updatedAt: Date.now(), items: [{ id: 'm1', name: 'Voice 1', creator: 'Lab', rank: 1, score: 1180, openWeights: false }] }],
        }
        : op === 'models' ? []
        : op === 'harnesses' ? { url: 'https://huggingface.co', models: ['GLM'], items: [] }
        : []),
  });
  const { AccountProvider } = await import('../src/workspace-product/v4/account-sources');
  await import('../src/workspace-product/v4/modes/Stats');
  const { MissionControl } = await import('../src/workspace-product/v4/modes/MissionControl');
  await show(createElement(AccountProvider, null, createElement(MissionControl, { ctx, canvas: false, waiting: 0 } as never)));
  // Dashboard is 100% SkimpCode-focused: no markets, no model map, no harness leaderboard, no frontier outlook.
  expect(host.querySelector('[data-testid="mission-outlook"]')).toBeNull();
  expect(host.querySelector('[data-testid="mission-markets"]')).toBeNull();
  expect(host.querySelector('[data-testid="home-skim-card"]')?.textContent).toContain('21 / 60');
  expect(host.querySelector('[data-testid="home-announcements"]')?.textContent).toContain('Bloody SKIM1.0');
  expect(host.querySelector('[data-testid="home-announcements"]')?.textContent).toContain('Banzai');

  // Clicking Stats reveals the model comparisons and media rankings.
  const statsTab = host.querySelector<HTMLButtonElement>('[data-testid="home-view-stats"]')!;
  expect(statsTab).not.toBeNull();
  await act(async () => { statsTab.click(); });
  await vi.waitFor(async () => {
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(host.querySelector('[data-testid="home-stats"]')).not.toBeNull();
  }, { timeout: 5000 });
  const stats = host.querySelector('[data-testid="home-stats"]')!;
  expect(stats.textContent).toContain('Closed models against open ones');
  expect(stats.textContent).toContain('Smartest with open weights');
  expect(stats.textContent).toContain('Text-to-Speech');
});
