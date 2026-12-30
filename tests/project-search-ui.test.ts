// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { readFileSync } from 'node:fs';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CommandPalette } from '../src/workspace-product/v4/modals';
import { MoreMenu } from '../src/workspace-product/v4/tools';

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const hit = { path: 'src/pay.ts', line: 12, text: 'const total = price * count;', idx: 6 };
const findInFiles = vi.fn(async (_q: string): Promise<unknown> => [hit]);
const semantic = vi.fn(async (op: string): Promise<unknown> => op === 'status'
  ? { built: true, model: null, files: 3, chunks: 9 }
  : [{ path: 'src/cart.ts', start: 4, end: 20, text: 'function addUp() {}', score: 0.9 }]);
const ctx = () => ({
  snap: { project: { name: 'shop', repoPath: '/w/shop' }, repoFiles: [] },
  modal: vi.fn(), go: vi.fn(), openSettings: vi.fn(), openMode: vi.fn(), openFileIn: vi.fn(async () => {}), client: {},
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  vi.stubGlobal('islx', { findInFiles, semantic, onSemanticProgress: () => () => {} });
  findInFiles.mockReset().mockResolvedValue([hit]);
  semantic.mockClear();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const type = (words: string) => act(async () => {
  const box = host.querySelector('input')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, words);
  box.dispatchEvent(new Event('input', { bubbles: true }));
});
const wait = () => act(async () => { await vi.advanceTimersByTimeAsync(400); });
const button = (words: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(words))!;
const open = async (kind: 'command' | 'find', c = ctx()) => {
  await act(async () => root.render(createElement(CommandPalette, { ctx: c as never, modal: { kind } })));
  return c;
};

it('is offered in the search box', async () => {
  const c = await open('command');
  await type('find in files');
  await act(async () => host.querySelector<HTMLElement>('.modal-row')!.click());
  expect(c.modal).toHaveBeenCalledWith({ kind: 'find' });
});

it('finds exact text and opens the file at its line', async () => {
  const c = await open('find');
  await type('total');
  await wait();
  expect(findInFiles).toHaveBeenCalledWith('total');
  expect(host.querySelector('mark')?.textContent).toBe('total');
  await act(async () => button('price * count').click());
  expect(c.modal).toHaveBeenCalledWith(null);
  expect(c.openFileIn).toHaveBeenCalledWith('/w/shop', 'src/pay.ts', 12);
});

it('searches by meaning with the same words', async () => {
  const c = await open('find');
  await type('where the cart is added up');
  await act(async () => button('By meaning').click());
  await wait();
  expect(semantic).toHaveBeenCalledWith('search', 'where the cart is added up');
  await act(async () => button('src/cart.ts').click());
  expect(c.openFileIn).toHaveBeenCalledWith('/w/shop', 'src/cart.ts', 4);
});

it('says when nothing matches, and when the search failed', async () => {
  await open('find');
  findInFiles.mockResolvedValueOnce([]);
  await type('zzz');
  await wait();
  expect(host.textContent).toContain('Nothing matches “zzz”.');
  findInFiles.mockRejectedValueOnce(new Error('Search failed.'));
  await type('zzzz');
  await wait();
  expect(host.querySelector('[role=alert]')?.textContent).toBe('Search failed.');
});

it('no longer offers the classic tools, whose pages had nothing behind them', async () => {
  await act(async () => root.render(createElement(MoreMenu, { ctx: ctx() as never } as never)));
  await act(async () => host.querySelector<HTMLElement>('button')!.click());
  expect(host.textContent).toContain('Source control');
  expect(host.textContent).not.toMatch(/classic tools/i);
  expect(readFileSync('src/workspace-product/IslxWorkspaceShell.tsx', 'utf8')).not.toContain('LegacyHostDrawer');
});

