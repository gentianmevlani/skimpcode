// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest';

const FONT = 'wholestack.home.font.v1';
const SIZE = 'wholestack.home.fontSize.v1';
const PREFS = 'islx.v4.settings';
const root = document.documentElement;
const read = (name: string) => root.style.getPropertyValue(name);

beforeEach(() => { localStorage.clear(); root.removeAttribute('style'); vi.resetModules(); });

it('gives every window the chosen face and size, and follows a change made in another window', async () => {
  const fonts = await import('../src/workspace/morf/apps/desktop/src/lib/home-font');
  const { followTypography } = await import('../src/workspace-product/v4/use-theme-font');
  const stop = followTypography(root);
  expect(read('--app-font')).toBe('');
  expect(read('--app-zoom')).toBe('1');
  fonts.saveHomeFont('charter');
  for (const name of ['--app-font', '--font-sans', '--font-display']) expect(read(name)).toContain('Charter');
  fonts.saveHomeFont('default');
  expect(read('--app-font')).toContain('Geist');
  localStorage.setItem(FONT, 'avenir');
  localStorage.setItem(SIZE, '114');
  window.dispatchEvent(new Event('storage'));
  expect(read('--app-font')).toContain('Avenir Next');
  expect(Number(read('--app-zoom'))).toBeCloseTo(1.2);
  fonts.clearHomeFont();
  expect(read('--app-font')).toBe('');
  expect(read('--font-sans')).toBe('');
  stop();
  fonts.saveHomeFont('charter');
  expect(read('--app-font')).toBe('');
});

it('folds the old interface size into the one text size, once', async () => {
  localStorage.setItem(PREFS, JSON.stringify({ textScale: 110, theme: 'slate' }));
  const load = async () => {
    const prefs = (await import('../src/workspace-product/v4/desktop')).readPrefs();
    return [(await import('../src/workspace/morf/apps/desktop/src/lib/home-font')).loadFontSize(), prefs.theme, 'textScale' in prefs];
  };
  expect(await load()).toEqual([105, 'slate', false]);
  vi.resetModules();
  expect(await load()).toEqual([105, 'slate', false]);
});

it('keeps the combined size inside the range the slider offers', async () => {
  const { adoptTextScale, loadFontSize, FONT_SIZE } = await import('../src/workspace/morf/apps/desktop/src/lib/home-font');
  localStorage.setItem(SIZE, '130');
  adoptTextScale(120);
  expect(loadFontSize()).toBe(FONT_SIZE.max);
  adoptTextScale(Number.NaN);
  expect(loadFontSize()).toBe(FONT_SIZE.max);
});
