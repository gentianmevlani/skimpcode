import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { THEMES } from '../src/workspace-product/v4/themes';
import { Gauge, Plot } from '../src/workspace-product/v4/home/chart-looks';

const pts = [[0, 100], [50, 0], [100, 40], [150, 100], [200, 20]] as const;
const plot = (theme: (typeof THEMES)[number]['id']) => renderToStaticMarkup(createElement('svg', null, createElement(Plot, { theme, pts, W: 200, H: 100 })));
const gauge = (theme: (typeof THEMES)[number]['id'], short: number | null) => renderToStaticMarkup(createElement(Gauge, { theme, short, long: 40, high: 80 }));

it.each(THEMES)('$name draws finite shapes and moves with the reading', ({ id }) => {
  for (const svg of [plot(id), gauge(id, null), gauge(id, 0), gauge(id, 1), gauge(id, 100), gauge(id, 140)]) expect(svg).not.toMatch(/NaN|Infinity|undefined/);
  expect(gauge(id, 20)).not.toBe(gauge(id, 60));
  expect(gauge(id, 140)).toBe(gauge(id, 100));
  // The warning belongs to the whole gauge, so no theme can forget it.
  expect(gauge(id, 80)).toContain('<svg viewBox="0 0 200 200" aria-hidden="true" data-high="">');
  expect(gauge(id, 79)).not.toContain('aria-hidden="true" data-high');
});

it('no two themes share a gauge or a graph', () => {
  expect(new Set(THEMES.map(({ id }) => gauge(id, 60))).size).toBe(THEMES.length);
  expect(new Set(THEMES.map(({ id }) => plot(id))).size).toBe(THEMES.length);
});
