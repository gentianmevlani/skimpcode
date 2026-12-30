// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FeedData } from '../shared/feeds/integration-feeds';
import { FeedWidget, formatValue, loadWidgetOptions } from '../src/workspace-product/v4/home/service-widgets';

const sentry: FeedData = {
  ok: true,
  id: 'sentry',
  fetchedAt: new Date().toISOString(),
  account: 'acme',
  metrics: [
    { key: 'unresolved', label: 'Unresolved', value: 14, format: 'count', tone: 'bad' },
    { key: 'events', label: 'Events', value: 182_400, format: 'count' },
    { key: 'users', label: 'Users hit', value: 96, format: 'count' },
  ],
  series: { label: 'Events', format: 'count', bucket: 'day', points: [1, 2, 3, 4, 5, 6, 7].map((v, i) => ({ t: Date.UTC(2026, 11, 4 + i), v })) },
  items: Array.from({ length: 8 }, (_, i) => ({ id: `i${i}`, title: `TypeError ${i}`, subtitle: 'web', badge: i ? 'error' : 'fatal', tone: 'bad' as const, at: new Date().toISOString(), url: `https://acme.sentry.io/issues/${i}/` })),
  itemsLabel: 'Unresolved issues',
  dashboardUrl: 'https://acme.sentry.io/issues/',
};

const entry = (id: string, connected: boolean) => ({ id, name: id === 'sentry' ? 'Sentry' : 'Vercel', connected, description: 'Deploys', fields: [{ key: 'token', label: 'Access token', secret: true }], connectUrl: null });

async function mount(node: React.ReactElement) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React); // this config compiles v4 JSX to React.createElement
  const feedsRead = vi.fn(async () => sentry);
  (window as unknown as { islx: unknown }).islx = {
    providerKeys: vi.fn(), // what marks the bridge as the desktop app
    feedsCatalog: vi.fn(async () => [entry('sentry', true), entry('vercel', false)]),
    feedsRead,
    feedsOpen: vi.fn(async () => undefined),
  };
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  await act(async () => { root.render(node); });
  await act(async () => { await Promise.resolve(); });
  return { host, root, feedsRead };
}

afterEach(() => {
  document.body.innerHTML = '';
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('service widgets in Omega’s look', () => {
  it('formats numbers the way Omega does', () => {
    expect(formatValue(null, 'count')).toBe('—');
    expect(formatValue(99.97, 'percent')).toBe('100%');
    expect(formatValue(12.34, 'percent')).toBe('12.3%');
    expect(formatValue(182_400, 'count')).toBe('182.4K');
    expect(formatValue(1234.5, 'money', 'USD')).toBe('$1,235');
  });

  it('keeps the range and PostHog dashboard a widget had before the gear', () => {
    localStorage.setItem('islx.v4.home.feed-range.posthog', '30d');
    localStorage.setItem('islx.v4.home.feed-view.posthog', '1:7');
    expect(loadWidgetOptions('posthog')).toMatchObject({ range: '30d', view: '1:7', rows: 5, chart: 'area', refreshSec: 300 });
  });

  it('a connected service shows its tile, numbers, chart and rows, and the gear sets the rows', async () => {
    const { host } = await mount(createElement(FeedWidget, { id: 'sentry', size: 'lg' }));
    const tile = host.querySelector('.iw-head [data-service-logo="sentry"]') as HTMLElement;
    expect(tile.style.background).toMatch(/#362D59|rgb\(54, 45, 89\)/i);
    expect(host.querySelector('.iw-head__account')?.textContent).toBe('acme');
    expect([...host.querySelectorAll('.iw-metric__value')].map((n) => n.textContent)).toEqual(['14', '182.4K', '96']);
    expect(host.querySelector('.iw-metric')?.classList.contains('is-bad')).toBe(true);
    expect(host.querySelector('.iw-chart__label')?.textContent).toBe('Events, by day28');
    expect(host.querySelectorAll('.iw-row')).toHaveLength(5); // the default rows, under lg's room of 6
    expect(host.querySelector('.iw-badge')?.className).toContain('is-bad');

    await act(async () => { (host.querySelector('[data-iw-gear]') as HTMLButtonElement).click(); });
    const three = [...host.querySelectorAll('.iw-seg[aria-label="Rows"] button')].find((b) => b.textContent === '3') as HTMLButtonElement;
    await act(async () => { three.click(); });
    await act(async () => { (host.querySelector('[data-iw-gear]') as HTMLButtonElement).click(); });
    expect(host.querySelectorAll('.iw-row')).toHaveLength(3);
    expect(loadWidgetOptions('sentry').rows).toBe(3);
  });

  it('a small widget keeps two numbers and drops the chart and rows', async () => {
    const { host } = await mount(createElement(FeedWidget, { id: 'sentry', size: 'sm' }));
    expect(host.querySelectorAll('.iw-metric')).toHaveLength(2);
    expect(host.querySelector('.iw-chart')).toBeNull();
    expect(host.querySelectorAll('.iw-row')).toHaveLength(0);
  });

  it('a service with no key offers to connect, and the key form opens in the widget', async () => {
    const { host, feedsRead } = await mount(createElement(FeedWidget, { id: 'vercel', size: 'lg' }));
    expect(feedsRead).not.toHaveBeenCalled();
    expect(host.querySelector('.wempty strong')?.textContent).toBe('Connect Vercel');
    expect(host.querySelector('.wempty [data-service-logo="vercel"] svg')).not.toBeNull();
    await act(async () => { (host.querySelector('.wempty__action') as HTMLButtonElement).click(); });
    expect(host.querySelector('.iw-key input[type="password"]')).not.toBeNull();
    expect((host.querySelector('.iw-key__go') as HTMLButtonElement).disabled).toBe(true);
  });
});
