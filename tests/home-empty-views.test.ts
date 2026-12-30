// @vitest-environment happy-dom
/* The dashboard ends in the model rankings, in view; Analytics shows what it will look like before anything is connected. */
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { V4Ctx } from '../src/workspace-product/v4/model';

// The message box has its own tests and needs a whole project behind it.
vi.mock('../src/workspace-product/v4/work', async (real) => ({ ...(await real<object>()), Composer: () => null }));

const ctx = { snap: { project: { name: 'desk', repoPath: '/desk', openedAt: '' }, conversations: [], accounts: [], activeModelConfig: { providerId: 'skimmer', modelId: 'auto', name: 'Auto' }, pendingApprovals: [], approvalHistory: [] }, toast: vi.fn(), draft: vi.fn(), openSettings: vi.fn(), client: {} } as unknown as V4Ctx;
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



it('the dashboard ends in frontier and open-weight models, without a click', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"data":[]}')));
  const { AccountProvider } = await import('../src/workspace-product/v4/account-sources');
  const { MissionControl } = await import('../src/workspace-product/v4/modes/MissionControl');
  await show(createElement(AccountProvider, null, createElement(MissionControl, { ctx, canvas: false, waiting: 0 } as never)));
  const outlook = host.querySelector('[data-testid="mission-outlook"]')!;
  expect(outlook).not.toBeNull();
  expect(outlook.closest('details')).toBeNull();
  expect(outlook.textContent).toContain('Frontier');
  expect(outlook.textContent).toContain('Open-weight');
  expect(outlook.parentElement!.lastElementChild).toBe(outlook);
});
