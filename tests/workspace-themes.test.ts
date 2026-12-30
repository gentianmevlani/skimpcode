import { expect, it } from 'vitest';
import { THEMES } from '../src/workspace-product/v4/themes';

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map(i => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return r * 0.2126 + g * 0.7152 + b * 0.0722;
}

it.each(THEMES)('$name keeps small text readable across workspace surfaces', theme => {
  for (const ink of ['text', 'muted', 'dim', 'accent'] as const) {
    for (const surface of ['canvas', 'rail', 'chrome'] as const) {
      const a = luminance(theme[ink]);
      const b = luminance(theme[surface]);
      expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), ink + ' on ' + surface).toBeGreaterThanOrEqual(4.5);
    }
  }
});

const LIGHT_THEMES = new Set(['alabaster', 'chrome', 'espresso', 'ice', 'porcelain']);

it.each(THEMES)('$name keeps primary actions readable', theme => {
  const fill = luminance(theme.accent);
  const ink = luminance(LIGHT_THEMES.has(theme.id) ? '#FFFFFF' : theme.rail);
  expect((Math.max(fill, ink) + 0.05) / (Math.min(fill, ink) + 0.05)).toBeGreaterThanOrEqual(4.5);
});

it.each(THEMES)('$name keeps secondary actions readable', theme => {
  const fill = luminance(theme.secondary);
  const ink = luminance(theme.onSecondary);
  expect((Math.max(fill, ink) + 0.05) / (Math.min(fill, ink) + 0.05)).toBeGreaterThanOrEqual(4.5);
});
