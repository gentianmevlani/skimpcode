// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useSidebar } from '../src/workspace-product/v4/use-sidebar';

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  localStorage.removeItem('skimpcode.workspace.sidebar');
});

it('restores sidebar preference after tiling a window', () => {
  let measure: (width: number) => void;
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) {
      measure = width => callback([{ contentRect: { width } } as ResizeObserverEntry], this as ResizeObserver);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  function Window() {
    const { shell, collapsed, toggle } = useSidebar();
    return createElement('div', { ref: shell }, createElement('button', { onClick: toggle }, collapsed ? 'icons' : 'labels'));
  }
  act(() => root.render(createElement(Window)));
  act(() => measure(1400));
  expect(host.textContent).toBe('labels');
  act(() => host.querySelector('button')!.click());
  act(() => measure(760));
  act(() => measure(1400));
  expect(host.textContent).toBe('icons');
  act(() => host.querySelector('button')!.click());
  act(() => measure(760));
  expect(host.textContent).toBe('icons');
  act(() => measure(1400));
  expect(host.textContent).toBe('labels');
});

