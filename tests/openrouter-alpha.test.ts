// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { OpenRouterModelPicker } from '../src/workspace-product/v4/composer-tools';

const { reload } = vi.hoisted(() => ({ reload: vi.fn() }));
vi.mock('../src/workspace-product/v4/desktop', () => ({
  useOpenRouterCatalog: () => ({ reload, models: ['stealth/a-alpha', 'other/production', 'stealth/b-alpha'].map((id, created) =>
    ({ id, created, name: id, provider: id.split('/')[0], free: true })) }),
  shortModelName: (_: unknown, id: string) => id,
  formatPrice: () => 'Free', formatOpenRouterProvider: String, openRouterProviderRank: () => 1,
}));
vi.mock('../src/workspace-product/v4/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/workspace-product/v4/ui')>()),
  Icon: () => null,
  showComposerMenu: () => undefined,
}));

it('refreshes Alpha listings newest first and asks inline before selecting a stealth provider', async () => {
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const onPick = vi.fn();
  try {
    await act(async () => root.render(createElement(OpenRouterModelPicker, { modelId: 'other/production', onPick })));
    await act(async () => host.querySelector('button')!.click());
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Alpha')!.click());
    expect(reload).toHaveBeenCalledTimes(1);
    const rows = [...host.querySelectorAll<HTMLButtonElement>('[role=option]')];
    expect(rows.map(row => row.dataset.modelId)).toEqual(['stealth/b-alpha', 'stealth/a-alpha']);
    await act(async () => rows[0].click());
    expect(onPick).not.toHaveBeenCalled();
    expect(host.querySelector('.v4-alpha-confirm')).toBeTruthy();
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Cancel')!.click());
    expect(host.querySelector('.v4-alpha-confirm')).toBeNull();
    expect(onPick).not.toHaveBeenCalled();
    await act(async () => rows[0].click());
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Use Alpha')!.click());
    expect(onPick).toHaveBeenCalledWith('stealth/b-alpha');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
