// @vitest-environment happy-dom
/* Desktop mode's Customize panel changes what is on the desktop: its background, the top card's, and widget colors over any theme. */
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DesktopHome } from '../islx-commercial/ui/DesktopHome';
import { cardColors, contrast, loadColors, saveColors, setColor, type ColorBook } from '../src/workspace-product/v4/home/widget-colors';

describe('widget colors', () => {
  const plain: ColorBook = { all: {}, only: {} };
  it('leaves the theme alone until a color is picked', () => {
    expect(cardColors(plain, 'notes')).toBeUndefined();
  });
  it('keeps text readable on any card color, and lets one widget differ from the rest', () => {
    const book = setColor(setColor(plain, null, { card: '#fff4c2', text: '#222222' }), 'notes', { card: '#101828' });
    for (const id of ['notes', 'date']) {
      const vars = cardColors(book, id) as Record<string, string>;
      expect(contrast(vars['--fg']!, vars['--plate-solid']!)).toBeGreaterThan(7);
    }
    expect((cardColors(book, 'date') as Record<string, string>)['--fg']).toBe('#222222');
    expect((cardColors(book, 'notes') as Record<string, string>)['--plate-solid']).toBe('#101828');
  });
  it('goes back to the theme when a color is cleared', () => {
    const book = setColor(setColor(plain, 'notes', { accent: '#ff0000' }), 'notes', { accent: undefined });
    expect(book.only).toEqual({});
  });
  it('ignores anything saved that is not a color', () => {
    localStorage.setItem('skimp.home.widget-colors.v1', JSON.stringify({ all: { card: 'url(x)', accent: '#ABCDEF' }, only: { notes: { text: 4 }, date: null } }));
    expect(loadColors()).toEqual({ all: { accent: '#abcdef' }, only: {} });
    saveColors(plain);
    expect(loadColors()).toEqual(plain);
  });
});

describe('Customize on the desktop', () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const animate = Element.prototype.animate;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('React', React);
    (Element.prototype as { animate?: unknown }).animate = undefined;
    localStorage.clear();
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    vi.stubGlobal('islx', {
      deskAct: vi.fn(), deskReady: vi.fn(), studioView: async () => 'desktop', onStudioView: () => () => undefined, desktopInfo: async () => ({}),
      providerKeys: async () => ({}), skydiveState: async () => ({ phase: 'idle', inlineOpen: false }), onSkydiveState: () => () => undefined, listStarters: async () => [],
    });
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    Element.prototype.animate = animate;
    vi.unstubAllGlobals();
  });
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  const open = async () => { await act(async () => root.render(createElement(DesktopHome))); await settle(); };
  const click = async (what: string, within = '.home-customize') => {
    const el = [...host.querySelectorAll<HTMLElement>(`${within} button`)].find((b) => (b.getAttribute('aria-label') ?? b.textContent!).trim() === what);
    expect(el, what).toBeTruthy();
    await act(async () => el!.click());
  };
  const customize = () => act(async () => host.querySelector<HTMLButtonElement>('[data-testid="home-customize"]')!.click());

  it('changes the background, and the top card, without touching the window’s own', async () => {
    localStorage.setItem('wholestack.home.background.v1', 'aurora');
    await open();
    expect(host.querySelector('.desk-bg')).toBeNull();
    await customize();
    await click('Mac wallpaper');
    await click('Sunset');
    expect(host.querySelector('.desk-bg')).not.toBeNull();
    await click('Top card');
    await click('Ocean');
    expect(host.querySelector('.home-hero.has-wall')).not.toBeNull();
    expect(localStorage.getItem('wholestack.home.background.v1')).toBe('aurora');
    expect(localStorage.getItem('wholestack.home.hero.v1') ?? '').not.toContain('ocean');
    // It is still there next time.
    await act(async () => root.unmount());
    root = createRoot(host);
    await open();
    expect(host.querySelector('.desk-bg')).not.toBeNull();
    expect(host.querySelector('.home-hero.has-wall')).not.toBeNull();
    await customize();
    await click('Mac wallpaper');
    expect(host.querySelector('.desk-bg')).toBeNull();
  });

  it('colors every widget, or one, over the theme', async () => {
    await open();
    await customize();
    const cards = () => [...host.querySelectorAll<HTMLElement>('.fgrid__card')];
    expect(cards().length).toBeGreaterThan(1);
    await click('Card Butter');
    expect(cards().every((c) => c.style.getPropertyValue('--plate-solid') === '#fff1b8')).toBe(true);
    const first = host.querySelector<HTMLButtonElement>('[aria-label^="Color "]')!;
    await act(async () => first.click());
    await click('Card Navy');
    expect(cards().filter((c) => c.style.getPropertyValue('--plate-solid') === '#14213d')).toHaveLength(1);
    await click('Reset all colors');
    expect(cards().every((c) => !c.style.getPropertyValue('--plate-solid'))).toBe(true);
  });
});
