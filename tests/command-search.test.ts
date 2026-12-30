// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CommandPalette } from '../src/workspace-product/v4/modals';

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

async function search(words: string) {
  const ctx = { snap: { project: { name: 'shop', repoPath: '/w/shop' }, repoFiles: [] }, modal: vi.fn(), go: vi.fn(), openSettings: vi.fn(), openMode: vi.fn(), client: {} };
  await act(async () => root.render(createElement(CommandPalette, { ctx: ctx as never, modal: { kind: 'command' } })));
  const box = host.querySelector('input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, words);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return { ctx, first: host.querySelector('.modal-row strong')?.textContent, enter: () => act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); }) };
}



it('puts the focus inside a dialog opened from the menu bar, on something safe', async () => {
  vi.stubGlobal('islx', undefined);
  const ctx = { snap: { project: { name: 'shop', repoPath: '/w/shop' }, repoFiles: [], timeline: { events: [] } }, modal: vi.fn(), client: {}, toast: vi.fn() };
  await act(async () => root.render(createElement(CommandPalette, { ctx: ctx as never, modal: { kind: 'activity', local: [] } })));
  expect(host.querySelector('[role=dialog]')!.contains(document.activeElement)).toBe(true);
});
