// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DesktopHome } from '../islx-commercial/ui/DesktopHome';
import {
  GRID_COLUMNS,
  clampLayoutToBounds,
  firstFitInBounds,
  moveFreeInBounds,
  overlaps,
  resizeFreeInBounds,
  type Placed,
} from '../src/workspace-product/v4/home/free-layout';
import {
  DEFAULT_LAYOUT,
  DESKTOP_DEFAULT_LAYOUT,
  DESKTOP_STORAGE_KEY,
  addDesktopWidget,
  cycleDesktopSize,
  loadDesktopLayout,
  loadLayout,
  saveDesktopLayout,
  saveLayout,
} from '../src/workspace-product/v4/home/home-layout';

describe('Desktop Mode zero-gravity bounded widget placement', () => {
  it('places widgets anywhere in 2D without upward gravity and clamps inside visible rows', () => {
    const items: Placed[] = [
      { id: 'a', col: 0, row: 0, w: 10, h: 10 },
      { id: 'b', col: 28, row: 0, w: 12, h: 12 },
    ];
    // Dropping widget 'a' into the bottom-right corner keeps it at row 16, never pulling back to row 0.
    const moved = moveFreeInBounds(items, 'a', 34, 16, 28);
    expect(moved.find((x) => x.id === 'a')).toMatchObject({ col: 34, row: 16, w: 10, h: 10 });
    expect(moved.find((x) => x.id === 'b')).toMatchObject({ col: 28, row: 0, w: 12, h: 12 });

    // Dropping past the bottom of the screen clamps to maxRows - h so the desktop never scrolls.
    const clamped = moveFreeInBounds(items, 'a', 14, 99, 28);
    const a = clamped.find((x) => x.id === 'a')!;
    expect(a.row + a.h).toBeLessThanOrEqual(28);
    expect(a.row).toBe(18);
    expect(a.col).toBe(14);
  });

  it('avoids overlapping neighbours without disturbing their desktop positions', () => {
    const items: Placed[] = [
      { id: 'a', col: 0, row: 0, w: 10, h: 10 },
      { id: 'b', col: 20, row: 10, w: 10, h: 10 },
    ];
    const moved = moveFreeInBounds(items, 'a', 20, 10, 28);
    const a = moved.find((x) => x.id === 'a')!;
    const b = moved.find((x) => x.id === 'b')!;
    expect(b).toEqual(items[1]);
    expect(overlaps(a, b)).toBe(false);
    expect(a.col).toBeGreaterThanOrEqual(0);
    expect(a.col + a.w).toBeLessThanOrEqual(GRID_COLUMNS);
    expect(a.row).toBeGreaterThanOrEqual(0);
    expect(a.row + a.h).toBeLessThanOrEqual(28);
  });

  it('clamps resizes and viewport shrinks inside maxRows without pulling in-bounds widgets upward', () => {
    const items: Placed[] = [
      { id: 'a', col: 4, row: 14, w: 10, h: 10 },
      { id: 'b', col: 24, row: 16, w: 10, h: 10 },
    ];
    const resized = resizeFreeInBounds(items, 'a', { col: 4, row: 14, w: 12, h: 30 }, 28);
    expect(resized.find((x) => x.id === 'a')).toMatchObject({ col: 4, row: 0, w: 12, h: 28 });

    // In-bounds widgets keep exact coordinates (no upward compaction).
    expect(clampLayoutToBounds(items, 28)).toEqual(items);

    // Shrinking display to 22 rows brings out-of-bounds widgets cleanly back on screen.
    const shrunk = clampLayoutToBounds(items, 22);
    for (const w of shrunk) {
      expect(w.row).toBeGreaterThanOrEqual(0);
      expect(w.row + w.h).toBeLessThanOrEqual(22);
    }
    expect(overlaps(shrunk[0]!, shrunk[1]!)).toBe(false);
  });

  it('ships a compact single-screen default desktop layout separate from Window Home', () => {
    localStorage.clear();
    expect(DESKTOP_DEFAULT_LAYOUT.length).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < DESKTOP_DEFAULT_LAYOUT.length; i++) {
      const a = DESKTOP_DEFAULT_LAYOUT[i]!;
      expect(a.row + a.h).toBeLessThanOrEqual(24);
      expect(a.col + a.w).toBeLessThanOrEqual(40); // Right Finder folder strip stays clear by default.
      for (let j = i + 1; j < DESKTOP_DEFAULT_LAYOUT.length; j++) {
        expect(overlaps(a, DESKTOP_DEFAULT_LAYOUT[j]!)).toBe(false);
      }
    }

    // Saving a desktop layout never overwrites Window Home's saved layout.
    saveLayout([...DEFAULT_LAYOUT]);
    const customDesk = addDesktopWidget([...DESKTOP_DEFAULT_LAYOUT], 'focus-timer', 28);
    const added = customDesk.find((w) => w.kind === 'focus-timer')!;
    expect(added.row + added.h).toBeLessThanOrEqual(28);
    saveDesktopLayout(customDesk);
    expect(localStorage.getItem(DESKTOP_STORAGE_KEY)).toBeTruthy();
    expect(loadDesktopLayout().some((w) => w.kind === 'focus-timer')).toBe(true);
    expect(loadLayout().some((w) => w.kind === 'focus-timer')).toBe(false);

    // Cycling widget size stays bounded inside maxRows.
    const cycled = cycleDesktopSize(customDesk, 'date', 24);
    const date = cycled.find((w) => w.id === 'date')!;
    expect(date.row + date.h).toBeLessThanOrEqual(24);

    // firstFitInBounds always stays within maxRows.
    const fit = firstFitInBounds(DESKTOP_DEFAULT_LAYOUT, 12, 14, 24);
    expect(fit.row + fit.h).toBeLessThanOrEqual(24);
  });
});

describe('DesktopHome Morf-style click-through and zero-scroll desktop surface', () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const origAnimate = Element.prototype.animate;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('React', React);
    (Element.prototype as { animate?: unknown }).animate = undefined;
    localStorage.clear();
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    Element.prototype.animate = origAnimate;
    vi.unstubAllGlobals();
  });

  it('starts click-through, omits the Your home section bar, marks widgets as hit zones, and toggles interactive via pointer hit-testing', async () => {
    const setDesktopInteractive = vi.fn();
    let pointerListener: ((pt: { x: number; y: number }) => void) | null = null;
    vi.stubGlobal('islx', {
      deskAct: vi.fn(),
      deskReady: vi.fn(),
      studioView: async () => 'desktop',
      onStudioView: () => () => undefined,
      desktopInfo: async () => ({}),
      providerKeys: async () => ({}),
      listStarters: async () => [],
      setDesktopInteractive,
      onPointerPoll: (cb: (pt: { x: number; y: number }) => void) => {
        pointerListener = cb;
        return () => { pointerListener = null; };
      },
    });

    await act(async () => root.render(createElement(DesktopHome)));

    // First frame starts click-through so bare wallpaper is immediately clickable.
    expect(setDesktopInteractive).toHaveBeenCalledWith(false);

    // Zero-scroll desktop canvas: no "Your home" webpage section bar, desktop canvas grid enabled, hit targets stamped.
    expect(host.querySelector('.home-sectionbar--widgets')).toBeNull();
    expect(host.querySelector('.fgrid.is-desktop-canvas')).toBeTruthy();
    const bar = host.querySelector<HTMLElement>('header.desktop-home__bar')!;
    const composerWrap = host.querySelector<HTMLElement>('.home-hero__ask')!;
    const widgetItems = [...host.querySelectorAll<HTMLElement>('.fgrid__item')];
    const bareHome = host.querySelector<HTMLElement>('.home')!;
    expect(bar.getAttribute('data-canvas-hit')).toBe('true');
    expect(composerWrap.getAttribute('data-canvas-hit')).toBe('true');
    expect(widgetItems.length).toBe(DESKTOP_DEFAULT_LAYOUT.length);
    expect(widgetItems.every((el) => el.getAttribute('data-canvas-hit') === 'true')).toBe(true);
    expect(bareHome.getAttribute('data-canvas-hit')).toBeNull();

    // Pointer poll over a widget arms the window; moving back over bare wallpaper releases it.
    const origElementFromPoint = document.elementFromPoint;
    try {
      document.elementFromPoint = vi.fn((x: number) => (x < 100 ? widgetItems[0]! : bareHome));
      act(() => pointerListener?.({ x: 40, y: 200 }));
      expect(setDesktopInteractive).toHaveBeenLastCalledWith(true);

      act(() => pointerListener?.({ x: 500, y: 500 }));
      expect(setDesktopInteractive).toHaveBeenLastCalledWith(false);

      // Pressing down on a hit element holds interactivity across bare-wallpaper mouse moves until pointerup.
      act(() => {
        widgetItems[0]!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      });
      expect(setDesktopInteractive).toHaveBeenLastCalledWith(true);
      act(() => pointerListener?.({ x: 500, y: 500 }));
      expect(setDesktopInteractive).toHaveBeenLastCalledWith(true);

      await act(async () => {
        window.dispatchEvent(new Event('pointerup', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 10));
      });
      expect(setDesktopInteractive).toHaveBeenLastCalledWith(false);
    } finally {
      document.elementFromPoint = origElementFromPoint;
    }
  });
});
