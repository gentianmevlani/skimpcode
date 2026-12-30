// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ToolDock } from '../src/workspace-product/v4/tools';
import type { V4Ctx } from '../src/workspace-product/v4/model';

it('Run project starts the open repo and opens its server once, then reports a failed start', async () => {
  const empty = { tabs: [], activeId: null, canGoBack: false, canGoForward: false };
  const browserCommand = vi.fn().mockResolvedValue(empty);
  let emit: (s: unknown) => void = () => undefined;
  const start = vi.fn().mockResolvedValueOnce({ root: '/repo', phase: 'starting', url: null, error: null })
    .mockRejectedValueOnce(new Error('Could not open a local preview port: EPERM'));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React); // this config compiles v4 JSX to React.createElement
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('jargonautBrowser', {
    browserShow: vi.fn().mockResolvedValue(empty), browserBounds: vi.fn(), browserHide: vi.fn().mockResolvedValue(undefined),
    browserCommand, onBrowserState: () => () => undefined,
  });
  vi.stubGlobal('wholestackRepoStudio', { start, onState: (l: (s: unknown) => void) => { emit = l; return () => undefined; } });
  const ctx = { snap: { project: { repoPath: '/repo' } }, client: {} } as unknown as V4Ctx;
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    await act(async () => { root.render(createElement(ToolDock, { ctx, tool: 'browser', onClose: () => undefined })); });
    const run = () => host.querySelector<HTMLButtonElement>('[data-testid="browser-run"]')!;
    await act(async () => { run().click(); });
    expect(start).toHaveBeenCalledWith('/repo');
    expect(run().textContent).toBe('Starting…');

    const live = { root: '/repo', phase: 'running', url: 'http://127.0.0.1:5173', error: null };
    await act(async () => { emit({ ...live, root: '/other' }); emit(live); emit(live); });
    const navigations = browserCommand.mock.calls.filter(([c]) => c.kind === 'navigate');
    expect(navigations).toEqual([[{ kind: 'navigate', input: live.url }]]);
    expect(run().textContent).toBe('Run project');

    await act(async () => { run().click(); });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('EPERM');
  } finally {
    await act(() => root.render(null));
    host.remove();
    vi.unstubAllGlobals();
  }
});
