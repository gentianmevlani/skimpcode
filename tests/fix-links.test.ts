// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useFixLinks } from '../src/workspace-product/v4/fix-links';

let root: ReturnType<typeof createRoot>;
let arrive: (link: unknown) => void;
let waiting: unknown = null;
const draft = vi.fn();
const Shell = ({ ready }: { ready: boolean }) => { useFixLinks(true, ready, draft); return null; };
const show = (ready: boolean) => act(async () => { root.render(createElement(Shell, { ready })); });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('islx', { providerKeys: async () => [], takeDeepLinkFix: async () => waiting, onDeepLinkFix: (cb: typeof arrive) => { arrive = cb; return () => undefined; } });
  waiting = null;
  draft.mockClear();
  root = createRoot(document.createElement('div'));
});
afterEach(async () => { await act(async () => { root.unmount(); }); vi.unstubAllGlobals(); });

it('puts the request of a link in the message box, once', async () => {
  await show(true);
  await act(async () => { arrive({ prompt: 'Fix the refund race.' }); });
  expect(draft.mock.calls).toEqual([['Fix the refund race.']]);
  await show(true);
  expect(draft).toHaveBeenCalledTimes(1);
});

it('keeps the link that opened the app until a conversation is there to take it', async () => {
  waiting = { prompt: 'Fix src/pay.ts:88.' };
  await show(false);
  expect(draft).not.toHaveBeenCalled();
  await show(true);
  expect(draft.mock.calls).toEqual([['Fix src/pay.ts:88.']]);
});

it('ignores a link without a request', async () => {
  await show(true);
  await act(async () => { arrive({ prompt: 5 }); arrive(null); });
  expect(draft).not.toHaveBeenCalled();
});
