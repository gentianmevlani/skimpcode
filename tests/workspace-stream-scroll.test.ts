// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useStreamScroll } from '../src/workspace-product/v4/work';

// A finished turn drops its working line, the thread gets shorter and the browser pulls the scroll up with it.
// That is not the reader scrolling away: "Jump to latest" must not appear for it.
it('stays stuck to the bottom when the content shrinks, and lets go when the reader scrolls up', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  let height = 1000;
  const view = 400;
  let top = 0;
  let away = false;
  function Probe({ tick }: { readonly tick: number }) {
    const ref = useRef<HTMLDivElement>(null);
    away = useStreamScroll(ref, [tick], 'conv').away;
    return createElement('div', { ref, id: 'thread' });
  }
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const frame = () => new Promise((r) => setTimeout(r, 40));
  try {
    await act(async () => { root.render(createElement(Probe, { tick: 0 })); });
    const el = host.querySelector('#thread') as HTMLElement;
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => height });
    Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => view });
    Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { top = Math.max(0, Math.min(v, height - view)); } });
    await act(async () => { root.render(createElement(Probe, { tick: 1 })); });
    await frame();
    expect(top).toBe(600);

    // A small trackpad movement while the last line is still visible should not bounce back.
    top = 594;
    await act(async () => {
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: -2 }));
      el.dispatchEvent(new Event('scroll'));
      root.render(createElement(Probe, { tick: 2 }));
      await frame();
    });
    expect(away).toBe(true);
    expect(top).toBe(594);
    top = 600;
    await act(async () => { el.dispatchEvent(new Event('scroll')); });
    expect(away).toBe(false);

    // Content shrinks: the browser clamps the scroll and fires a scroll event.
    height = 700;
    top = 300;
    await act(async () => { el.dispatchEvent(new Event('scroll')); await frame(); });
    expect(away).toBe(false);

    // The reader drags the scrollbar up, well away from the bottom.
    top = 100;
    await act(async () => { el.dispatchEvent(new Event('scroll')); await frame(); });
    expect(away).toBe(true);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

// A long chat opens on its latest messages and the older ones arrive above them a moment later.
it('stays on the newest message when older ones arrive above, and leaves a reader who scrolled up alone', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  let height = 1000;
  const view = 400;
  let top = 0;
  let away = false;
  function Probe({ above }: { readonly above: number }) {
    const ref = useRef<HTMLDivElement>(null);
    away = useStreamScroll(ref, [], 'conv', above).away;
    return createElement('div', { ref, id: 'long' });
  }
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    await act(async () => { root.render(createElement(Probe, { above: 54 })); });
    const el = host.querySelector('#long') as HTMLElement;
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => height });
    Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => view });
    Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { top = Math.max(0, Math.min(v, height - view)); } });
    top = 600;
    height = 9000;
    act(() => { root.render(createElement(Probe, { above: 0 })); });
    expect(top).toBe(8600); // already there when the page is drawn, not a frame later
    expect(away).toBe(false);

    top = 300;
    await act(async () => { el.dispatchEvent(new Event('scroll')); });
    expect(away).toBe(true);
    height = 12000;
    act(() => { root.render(createElement(Probe, { above: 9 })); });
    expect(top).toBe(300);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
