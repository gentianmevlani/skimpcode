// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BanzaiBanner } from '../src/workspace-product/v4/banzai';

const mine = { name: 'mine', enabled: true, url: 'https://mcp.example.com' };
let host: HTMLElement, root: ReturnType<typeof createRoot>;
let saved: { name: string; env?: Record<string, string> }[], answers: boolean;
const toast = vi.fn();
const mcp = vi.fn(async (op: string, payload?: unknown) => {
  if (op === 'test') return { ok: answers, tools: [] };
  if (op === 'save') saved = payload as typeof saved;
  return saved;
});
const draw = async () => {
  await act(async () => root?.unmount());
  root = createRoot(host);
  await act(async () => { root.render(createElement(BanzaiBanner, { ctx: { toast } as never })); });
};
const $ = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const press = (id: string) => act(async () => { $(id)!.click(); });

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  localStorage.clear(); toast.mockClear();
  saved = [mine]; answers = true;
  (window as unknown as { islx: unknown }).islx = { mcp };
  host = document.body.appendChild(document.createElement('div'));
  await draw();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); Reflect.deleteProperty(window, 'islx'); vi.unstubAllGlobals(); });

it('connects Banzai in one press, keeps the other servers and goes away', async () => {
  await press('banzai-connect');
  expect(saved.map((s) => s.name)).toEqual(['mine', 'banzai']);
  expect(saved[1]!.env).toEqual({ ELECTRON_RUN_AS_NODE: '1' });
  expect($('banzai-banner')).toBeNull();
  await draw();
  expect($('banzai-banner')).toBeNull();
});

it('saves nothing and stays when Banzai is not there', async () => {
  answers = false;
  await press('banzai-connect');
  expect(saved).toEqual([mine]);
  expect(toast).toHaveBeenCalledWith(expect.stringContaining('Applications'), 'error');
  expect($('banzai-banner')).not.toBeNull();
});

it('stays closed once closed', async () => {
  await press('banzai-hide');
  await draw();
  expect($('banzai-banner')).toBeNull();
});
