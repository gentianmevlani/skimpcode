// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => { localStorage.clear(); vi.resetModules(); });

const KEY = 'islx.v4.settings';
const load = () => import('../src/workspace-product/v4/desktop');

it('opens in Modes with Blueprint', async () => {
  expect((await load()).readPrefs()).toMatchObject({ layout: 'modes', home: 'first', theme: 'blueprint' });
});

it('moves settings saved before Modes was the default over once, keeping a chosen theme', async () => {
  localStorage.setItem(KEY, JSON.stringify({ theme: 'pitch', layout: 'classic', modesSeen: false, notify: false }));
  expect((await load()).readPrefs()).toMatchObject({ layout: 'modes', theme: 'blueprint', notify: false });
  vi.resetModules();
  localStorage.setItem(KEY, JSON.stringify({ theme: 'slate' }));
  expect((await load()).readPrefs()).toMatchObject({ layout: 'modes', theme: 'slate' });
});

it('keeps Classic once it is chosen, across a relaunch', async () => {
  (await load()).writePrefs({ layout: 'classic', theme: 'pitch' });
  vi.resetModules();
  expect((await load()).readPrefs()).toMatchObject({ layout: 'classic', theme: 'pitch' });
});

it('moves the old default theme to Blueprint once, and never again', async () => {
  localStorage.setItem(KEY, JSON.stringify({ theme: 'onyx', layout: 'classic', modesSeen: true }));
  expect((await load()).readPrefs()).toMatchObject({ layout: 'classic', theme: 'blueprint' });
  (await load()).writePrefs({ theme: 'onyx' });
  vi.resetModules();
  expect((await load()).readPrefs()).toMatchObject({ theme: 'onyx' });
  vi.resetModules();
  localStorage.setItem(KEY, JSON.stringify({ theme: 'pitch', modesSeen: true }));
  expect((await load()).readPrefs()).toMatchObject({ theme: 'pitch' });
});
