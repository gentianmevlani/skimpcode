// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { validateServer } from '../electron/mcp-servers';
import { McpServersPanel, POPULAR, serverOf } from '../src/workspace-product/v4/mcp-settings';

let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
let saved: { name: string; enabled: boolean; url?: string; headers?: Record<string, string>; env?: Record<string, string> }[];
const mcp = vi.fn(async (op: string, payload?: unknown) => { if (op === 'save') saved = payload as typeof saved; return saved; });
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  saved = [];
  mcp.mockClear();
  (window as unknown as { islx: unknown }).islx = { mcp };
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root.render(createElement(McpServersPanel, { ctx: { toast: vi.fn() } as never })); });
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); Reflect.deleteProperty(window, 'islx'); vi.unstubAllGlobals(); });
const $ = <T extends HTMLElement>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`);

it('lists popular servers the app can save, each with its own name', () => {
  expect(new Set(POPULAR.map((p) => p.name)).size).toBe(POPULAR.length);
  for (const p of POPULAR) {
    const s = serverOf(p, p.key ? 'secret' : '');
    expect(validateServer(s), p.name).toMatchObject({ name: p.name, enabled: true });
    // A key goes where that server reads it, and its page opens over https.
    if (p.key) { expect(JSON.stringify(s), p.name).toContain('secret'); expect(p.key.page, p.name).toMatch(/^https:\/\//); }
    expect($(`mcp-add-${p.name}`), p.name).not.toBeNull();
  }
});

it('adds one that needs no key at the first press, and keeps what was there', async () => {
  saved = [{ name: 'mine', enabled: true, url: 'https://mcp.example.com' }];
  await act(async () => { root.render(createElement(McpServersPanel, { key: 'again', ctx: { toast: vi.fn() } as never })); });
  await act(async () => { $('mcp-add-context7')!.click(); });
  expect(saved.map((s) => s.name)).toEqual(['mine', 'context7']);
  expect($('mcp-add-context7')).toBeNull();
  expect(host.textContent).toContain('Added');
});

it('asks for the key first where one is needed', async () => {
  await act(async () => { $('mcp-add-github')!.click(); });
  expect(mcp).not.toHaveBeenCalledWith('save', expect.anything());
  const field = $<HTMLInputElement>('mcp-key')!;
  expect(field.type).toBe('password');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, ' ghp_test ');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { field.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(saved).toEqual([{ name: 'github', enabled: true, url: 'https://api.githubcopilot.com/mcp/', headers: { Authorization: 'Bearer ghp_test' } }]);
  // The key is never shown again.
  expect(host.textContent).not.toContain('ghp_test');
});
