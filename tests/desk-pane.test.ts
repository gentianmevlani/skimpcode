// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DeskLayer } from '../islx-commercial/ui/DeskLayer';
import { DesktopHome } from '../islx-commercial/ui/DesktopHome';
import { AccountProvider } from '../src/workspace-product/v4/account-sources';
import { HOME_VIEW_EVENT, openHomeTools } from '../src/workspace-product/v4/modes/user-library';
import { SettingsPage } from '../src/workspace-product/v4/settings';
import { useDeskLayer } from '../src/workspace-product/v4/modes/attention';
import { WorkspaceHostClient } from '../src/workspace-product/workspaceClient';
import type { DeskAct, DeskLayerState } from '../shared/desk-layer';

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  localStorage.clear();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const cards = [{ id: 'c', title: 'Delete the old branch?', detail: 'Claude Code', verb: 'Answer', urgent: true }];
const window_: DeskLayerState = { theme: 'blueprint', running: 1, need: 1, cards };
const desktop: DeskLayerState = { ...window_, home: { project: 'skimpcode', today: 14, threads: [{ id: 't1', title: 'Fix the login', where: 'skimpcode', busy: true }] } };

async function pane(state: DeskLayerState) {
  const deskAct = vi.fn();
  vi.stubGlobal('islx', { deskAct, deskReady: vi.fn(), onDeskState: (cb: (s: DeskLayerState) => void) => { cb(state); return () => undefined; } });
  await act(async () => root.render(createElement(DeskLayer)));
  return deskAct;
}
const press = (label: string) => act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent === label)!.click(); });

it('is a pane on the desktop: ask, open a chat, open Settings, go back to a window', async () => {
  const deskAct = await pane(desktop);
  const box = host.querySelector<HTMLTextAreaElement>('textarea')!;
  const type = (text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const enter = (init: KeyboardEventInit = {}) => act(async () => { box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init })); });
  await type('   ');
  await enter();
  await type('  tidy the README ');
  await enter({ shiftKey: true });
  await enter({ isComposing: true });
  expect(deskAct).not.toHaveBeenCalled();
  await enter();
  expect(deskAct).toHaveBeenLastCalledWith({ op: 'ask', text: 'tidy the README' });
  expect(box.value).toBe('');
  expect(host.textContent).toContain('14 requests today');
  await act(async () => { host.querySelector<HTMLButtonElement>('.desk-threads button')!.click(); });
  expect(deskAct).toHaveBeenLastCalledWith({ op: 'thread', id: 't1' });
  await press('Answer');
  expect(deskAct).toHaveBeenLastCalledWith({ op: 'open', id: 'c' });
  await press('Settings');
  expect(deskAct).toHaveBeenLastCalledWith({ op: 'page', page: 'settings' });
  await press('Back to a window');
  expect(deskAct).toHaveBeenLastCalledWith({ op: 'window' });
});

it('stays the small cards while SkimpCode is a window', async () => {
  await pane(window_);
  expect(host.querySelector('textarea')).toBeNull();
  expect(host.textContent).toContain('1 running');
});

/** Runs the main window's side with a stand-in for the workspace. */
async function studio(desk: { on: boolean; signedIn: boolean | null }, client: object = {}) {
  let sent: DeskLayerState | null | undefined;
  let press: (a: DeskAct) => void = () => undefined;
  vi.stubGlobal('islx', { providerKeys: async () => [], deskState: (s: DeskLayerState | null) => { sent = s; }, onDeskAct: (cb: typeof press) => { press = cb; return () => undefined; } });
  const thread = (id: string, updatedAt: string, more = {}) => ({ conversationId: id, title: id, updatedAt, pendingQueue: [], isWorking: false, providerId: 'codex', turns: [{ createdAt: new Date().toISOString(), lifecycleState: 'COMPLETED' }], ...more });
  const snap = { activeConversationId: 'b', activeModelConfig: { providerId: 'codex' }, project: { name: 'app', repoPath: '/w/app' },
    conversations: [thread('a', '2026-12-01'), thread('b', '2026-12-03', { isWorking: true }), thread('gone', '2026-12-04', { archivedAt: '2026-12-04' }), thread('empty', '2026-12-05', { turns: [] })] };
  const ctx = { snap, go: vi.fn(), modal: vi.fn(), draft: vi.fn(), toast: vi.fn(), openSettings: vi.fn(), client: { getSnapshot: () => snap, ...client } };
  function Shell() { useDeskLayer(ctx as never, { items: [], dismiss: vi.fn(), restore: vi.fn() }, true, true, desk); return null; }
  await act(async () => root.render(createElement(Shell)));
  return { ctx, state: () => sent, press: (a: DeskAct) => act(async () => { press(a); await Promise.resolve(); }) };
}

it('sends the pane its chats once someone is signed in, and says so when nobody is', async () => {
  expect((await studio({ on: true, signedIn: null })).state()).toBeNull();
  const out = (await studio({ on: true, signedIn: false })).state();
  expect(out).toBeTruthy();
  expect(out!.home).toBeUndefined();
  const home = (await studio({ on: true, signedIn: true })).state()!.home!;
  expect(home.threads.map((t) => [t.id, t.busy])).toEqual([['b', true], ['a', false]]);
  expect(home).toMatchObject({ project: 'app', today: 3 });
  expect((await studio({ on: false, signedIn: true })).state()!.home).toBeUndefined();
});

it('starts a new chat from the pane, and never loses what was typed', async () => {
  const createConversation = vi.fn(async () => undefined), sendMessage = vi.fn(async () => undefined);
  const ok = await studio({ on: true, signedIn: true }, { createConversation, sendMessage });
  await ok.press({ op: 'ask', text: 'tidy up' });
  expect(createConversation).toHaveBeenCalledOnce();
  expect(sendMessage).toHaveBeenCalledWith({ prompt: 'tidy up' });
  const bad = await studio({ on: true, signedIn: true }, { createConversation: vi.fn(async () => { throw new Error('No project open'); }), sendMessage: vi.fn() });
  await bad.press({ op: 'ask', text: 'tidy up' });
  expect(bad.ctx.draft).toHaveBeenCalledWith('tidy up');
  expect(bad.ctx.toast).toHaveBeenCalledWith('No project open', 'error');
  await bad.press({ op: 'page', page: 'settings' });
  expect(bad.ctx.openSettings).toHaveBeenCalled();
});

it('does what the menu bar asks: a new conversation, another project, a page of Settings', async () => {
  const createConversation = vi.fn(async () => undefined);
  const { ctx, press } = await studio({ on: false, signedIn: true }, { createConversation });
  await press({ op: 'menu', item: 'new' });
  expect(createConversation).toHaveBeenCalledOnce();
  expect(ctx.go).toHaveBeenCalledWith('work');
  await press({ op: 'menu', item: 'project' });
  expect(ctx.modal).toHaveBeenCalledWith({ kind: 'new-workspace' });
  await press({ op: 'menu', item: 'shortcuts' });
  expect(ctx.openSettings).toHaveBeenCalledWith('shortcuts');
});

it('carries what a desktop page asks for to the main window whole: the file, the dialog, the mode, the section, the words', async () => {
  const { forwardToStudio } = await import('../islx-commercial/ui/DesktopHome');
  const sent: DeskAct[] = [];
  const desk = forwardToStudio((a) => sent.push(structuredClone(a)));
  const sendMessage = vi.fn();
  const { ctx, press } = await studio({ on: true, signedIn: true }, { sendMessage });
  Object.assign(ctx, { openFileIn: vi.fn(async () => undefined), openMode: vi.fn() });

  await desk.openFileIn('/w/app', 'src/a.ts', 12);
  desk.modal({ kind: 'source-control' });
  desk.modal({ kind: 'new-workspace', source: 'github' });
  desk.openMode('creative');
  desk.openSettings('providers');
  desk.openSettings();
  desk.draft('Fix these 2 problems');
  desk.modal(null);
  desk.modal({ kind: 'open-file', onPick: () => undefined }); // its answer cannot cross windows
  for (const a of sent) await press(a);

  expect((ctx as unknown as { openFileIn: unknown }).openFileIn).toHaveBeenCalledWith('/w/app', 'src/a.ts', 12);
  expect(ctx.modal.mock.calls).toEqual([[{ kind: 'source-control' }], [{ kind: 'new-workspace', source: 'github' }]]);
  expect((ctx as unknown as { openMode: unknown }).openMode).toHaveBeenCalledWith('creative');
  expect(ctx.openSettings.mock.calls).toEqual([['providers'], [undefined]]);
  // Words a button wrote wait in the composer to be read. Nothing is sent, and no agent starts.
  expect(ctx.draft).toHaveBeenCalledWith('Fix these 2 problems');
  expect(sendMessage).not.toHaveBeenCalled();
  expect(ctx.go).toHaveBeenLastCalledWith('work');
});

it('DesktopHome imports core workspace stylesheets so Composer and all tabs render with full styling', () => {
  const source = readFileSync(resolve(import.meta.dirname, '../islx-commercial/ui/DesktopHome.tsx'), 'utf8');
  expect(source).toContain('../../src/workspace-product/v4/chat-widgets.css');
  expect(source).toContain('../../src/workspace-product/v4/conversation.css');
  expect(source).toContain('../../src/workspace-product/v4/workspace-views.css');
  expect(source).toContain('../../src/workspace-product/v4/modes/mission.css');
});

it('DesktopHome renders all 7 tabs, switches in-place (including ctx.go(create) and HOME_VIEW_EVENT), and exposes More, Command, Settings, and Window mode', async () => {
  // happy-dom's WAAPI Animation.cancel() rejects with an unhandled AbortError when framer-motion unmounts.
  const origAnimate = Element.prototype.animate;
  (Element.prototype as { animate?: unknown }).animate = undefined;
  try {
    const deskAct = vi.fn();
    const studioView = vi.fn(async (next?: 'window' | 'desktop') => next ?? 'desktop');
    vi.stubGlobal('islx', {
      deskAct,
      deskReady: vi.fn(),
      studioView,
      onStudioView: () => () => undefined,
      desktopInfo: async () => ({}),
      providerKeys: async () => ({ openrouterDefaultModel: 'test/model' }),
      listStarters: async () => [
        { slug: 'plumbline', name: 'Plumbline', tagline: 'An app', category: 'Builder', kind: 'app', source: true, pictured: true },
      ],
    });
    // Even if the user previously saved an opaque shader background or hero wallpaper for Window Home,
    // Desktop Mode keeps the Home canvas 100% transparent so the real macOS wallpaper shows through.
    localStorage.setItem('wholestack.home.background.v1', 'aurora');
    localStorage.setItem('wholestack.home.hero.v1', JSON.stringify({ wallpaper: 'halftone' }));
    const waitFor = async (predicate: () => unknown) => {
      for (let i = 0; i < 40; i += 1) {
        if (predicate()) return;
        await act(async () => {
          await new Promise((r) => setTimeout(r, 15));
        });
      }
      expect(predicate()).toBeTruthy();
    };

    await act(async () => root.render(createElement(DesktopHome)));

    // Default tab is Home (transparent macOS desktop canvas with floating movable widgets).
    expect(host.querySelector('[data-testid="desktop-home"]')?.getAttribute('data-desktop-tab')).toBe('home');
    expect(host.querySelector('.morf-home[data-transparent-desktop="true"]')).toBeTruthy();
    expect(host.querySelector('.home-shell.is-desktop-transparent.has-glass')).toBeTruthy();
    expect(host.querySelector('.home-hero.has-wall')).toBeNull();
    expect(host.querySelector('.home-hero__wall')).toBeNull();
    expect(host.querySelector('.shader-bg, .home-shader')).toBeNull();
    expect(host.querySelector('.fgrid__grid')).toBeTruthy();
    expect(host.querySelector('[data-testid="home-customize"]')).toBeTruthy();
    // Customize sits in the top bar with the other buttons, opens the panel, and closes it again.
    const customize = host.querySelector<HTMLButtonElement>('.desktop-home__actions [data-testid="home-customize"]');
    expect(customize).toBeTruthy();
    expect(host.querySelector('.home-toolbar')).toBeNull();
    await act(async () => { customize!.click(); });
    expect(customize!.getAttribute('aria-expanded')).toBe('true');
    await act(async () => { customize!.click(); });
    expect(customize!.getAttribute('aria-expanded')).toBe('false');

    // All 7 tabs are rendered in the top bar matching Window mode.
    const expectedTabs = [
      ['home', 'Home'],
      ['canvas', 'Canvas'],
      ['social', 'Social'],
      ['analytics', 'Analytics'],
      ['latest', 'Latest'],
      ['tools', 'Tools'],
      ['business', 'My Business'],
    ] as const;
    for (const [id, label] of expectedTabs) {
      const btn = host.querySelector<HTMLButtonElement>(`[data-testid="desktop-tab-${id}"]`);
      expect(btn, `tab ${id}`).toBeTruthy();
      expect(btn!.textContent?.trim()).toBe(label);
    }
    expect(host.querySelector('[data-testid="desktop-tab-home"]')?.getAttribute('aria-pressed')).toBe('true');

    // Switch through Canvas, Social, Analytics, Latest, Tools, My Business in-place.
    const clickTab = async (id: string, selector: string) => {
      await act(async () => {
        host.querySelector<HTMLButtonElement>(`[data-testid="desktop-tab-${id}"]`)!.click();
      });
      await waitFor(() => host.querySelector(selector));
      expect(host.querySelector(`[data-testid="desktop-tab-${id}"]`)?.getAttribute('aria-pressed')).toBe('true');
      expect(deskAct).not.toHaveBeenCalled();
    };

    await clickTab('canvas', '.mc-canvas');
    await clickTab('social', '[data-testid="home-social"]');
    await clickTab('analytics', '[data-testid="home-analytics"]');
    await clickTab('latest', '[data-testid="home-latest"]');
    await clickTab('tools', '[data-testid="home-tools"]');
    await clickTab('business', '.mc-business');
    await clickTab('home', '.morf-home');

    // HOME_VIEW_EVENT switches tabs in-place (e.g. Browse Tools).
    await act(async () => {
      window.dispatchEvent(new CustomEvent(HOME_VIEW_EVENT, { detail: 'tools' }));
    });
    await waitFor(() => host.querySelector('[data-testid="home-tools"]'));
    expect(host.querySelector('[data-testid="desktop-tab-tools"]')?.getAttribute('aria-pressed')).toBe('true');

    // Switching via openHomeTools(ctx) stays on Tools even though openHomeTools also calls ctx.go('home').
    await clickTab('home', '.morf-home');
    const mod = await import('../islx-commercial/ui/DesktopHome');
    expect(typeof mod.routeDesktopPage).toBe('function');
    const selected: string[] = [];
    const forwarded: DeskAct[] = [];
    let pending = false;
    const go = mod.routeDesktopPage(
      (next) => selected.push(next),
      (actItem) => forwarded.push(actItem),
      () => {
        const was = pending;
        pending = false;
        return was;
      },
    );
    go('create');
    expect(selected).toEqual(['canvas']);
    expect(forwarded).toEqual([]);
    go('home');
    expect(selected).toEqual(['canvas', 'home']);
    pending = true;
    await act(async () => {
      openHomeTools({ go } as never);
    });
    await waitFor(() => host.querySelector('[data-testid="home-tools"]'));
    expect(selected).toEqual(['canvas', 'home']);
    go('vibecheck');
    expect(forwarded).toEqual([{ op: 'page', page: 'vibecheck' }]);

    // More popover exposes all remaining V4_PAGES + Profile and forwards them via deskAct.
    const moreBtn = host.querySelector<HTMLButtonElement>('[data-testid="desktop-more"]');
    expect(moreBtn).toBeTruthy();
    for (const pageId of ['vibecheck', 'jargonaut', 'night', 'insights', 'marketplace', 'authority', 'profile'] as const) {
      const item = host.querySelector<HTMLButtonElement>(`[data-testid="nav-${pageId}"]`);
      expect(item, `More item ${pageId}`).toBeTruthy();
      await act(async () => { item!.click(); });
      expect(deskAct).toHaveBeenLastCalledWith({ op: 'page', page: pageId });
    }

    // Command, Settings, and Window mode buttons work cleanly.
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="desktop-command"]')?.click(); });
    expect(deskAct).toHaveBeenLastCalledWith({ op: 'page', page: 'work' });

    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="desktop-settings"]')?.click(); });
    expect(deskAct).toHaveBeenLastCalledWith({ op: 'page', page: 'settings' });

    const windowBtn = host.querySelector<HTMLButtonElement>('[data-testid="studio-view"]');
    expect(windowBtn).toBeTruthy();
    await act(async () => { windowBtn!.click(); });
    expect(studioView).toHaveBeenCalledWith('window');
  } finally {
    await act(async () => root.unmount());
    root = createRoot(host);
    Element.prototype.animate = origAnimate;
  }
});

it('Settings omits the Classic/Modes layout toggle and keeps View (Window / On the desktop) + Home and widgets', async () => {
  let currentView: 'window' | 'desktop' = 'window';
  const listeners = new Set<(v: 'window' | 'desktop') => void>();
  const studioView = vi.fn(async (next?: 'window' | 'desktop') => {
    if (next) {
      currentView = next;
      for (const fn of listeners) fn(next);
    }
    return currentView;
  });
  vi.stubGlobal('islx', {
    studioView,
    onStudioView: (cb: (v: 'window' | 'desktop') => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; },
    desktopInfo: async () => ({}),
    providerKeys: async () => ({ openrouterDefaultModel: 'test/model' }),
    billingGetState: async () => null,
  });
  const client = new WorkspaceHostClient();
  const snap = client.getSnapshot();
  const ctx = {
    client,
    snap,
    go: vi.fn(),
    openMode: vi.fn(),
    toast: vi.fn(),
    draft: vi.fn(),
    modal: vi.fn(),
    openProject: vi.fn(async () => true),
    openFileIn: vi.fn(async () => undefined),
    openSettings: vi.fn(),
    selectedCapability: null,
    selectCapability: vi.fn(),
  };
  await act(async () => {
    root.render(createElement(AccountProvider, { active: false }, createElement(SettingsPage, { ctx, focus: { section: 'appearance', nonce: 1 } })));
    await Promise.resolve();
  });

  expect(host.querySelector('[data-testid="settings-layout"]')).toBeNull();
  expect(host.querySelector('[data-testid="settings-home"]')).toBeTruthy();
  const viewSelect = host.querySelector<HTMLSelectElement>('[data-testid="settings-studio-view"]');
  expect(viewSelect).toBeTruthy();
  expect(viewSelect!.value).toBe('window');
  expect(host.textContent).toContain('full-screen customizable widget board beside your desktop folders');
  expect(host.textContent).toContain('Desktop cards');

  await act(async () => {
    viewSelect!.value = 'desktop';
    viewSelect!.dispatchEvent(new Event('change', { bubbles: true }));
    await Promise.resolve();
  });
  expect(studioView).toHaveBeenCalledWith('desktop');
  expect(host.textContent).toContain('fills your desktop with your customizable widget board while leaving the right side open for your desktop folders and files');
});
