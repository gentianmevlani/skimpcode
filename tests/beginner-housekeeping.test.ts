// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CareHeavy, CareScan } from '../electron/jargonaut-care';
import { JargonautPane } from '../src/workspace-product/v4/jargonaut';
import type { V4Ctx } from '../src/workspace-product/v4/model';

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeCtx(repoPath: string, name: string, toast = vi.fn()): V4Ctx {
  return {
    snap: { project: { repoPath, name } },
    toast,
  } as unknown as V4Ctx;
}

describe('Beginner Housekeeping (JargonautPane)', () => {
  let host: HTMLElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('React', React);
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    Reflect.deleteProperty(window, 'islx');
    vi.unstubAllGlobals();
  });

  it('clears stale project data and ignores out-of-order scans when switching projects', async () => {
    const scanA = deferred<CareScan>();
    const scanB = deferred<CareScan>();
    const storageA = vi.fn(async (): Promise<CareHeavy[]> => [
      { path: '/tmp/proj-a/node_modules', kind: 'node_modules', worktree: '/tmp/proj-a', kb: 20480 },
    ]);
    const scan = vi.fn((rootPath: string) => (rootPath === '/tmp/proj-a' ? scanA.promise : scanB.promise));
    const storage = vi.fn((rootPath: string) =>
      rootPath === '/tmp/proj-a' ? storageA() : Promise.resolve([] as CareHeavy[]),
    );
    (window as unknown as { islx: unknown }).islx = {
      providerKeys: vi.fn(async () => ({})),
      jargonaut: { scan, storage, reveal: vi.fn(async () => undefined), removeWorktree: vi.fn(), trash: vi.fn() },
    };

    await act(async () => {
      root.render(createElement(JargonautPane, { ctx: makeCtx('/tmp/proj-a', 'Proj A') }));
    });
    // Switch to Storage on Proj A so storage loads for A
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="jargonaut-storage"]')!.click();
    });
    expect(host.textContent).toContain('node_modules');

    // Switch to Proj B before scanA resolves
    await act(async () => {
      root.render(createElement(JargonautPane, { ctx: makeCtx('/tmp/proj-b', 'Proj B') }));
    });
    expect(host.textContent).not.toContain('node_modules');

    // Resolve scanB first, then late scanA
    await act(async () => {
      scanB.resolve({
        root: '/tmp/proj-b',
        base: 'main',
        worktrees: [
          {
            path: '/tmp/proj-b',
            branch: 'main',
            head: 'bbbb1111',
            main: true,
            staged: 0,
            unstaged: 0,
            untracked: 0,
            files: [],
            merged: false,
            lastCommit: null,
            lastSubject: 'Init B',
          },
        ],
        prs: [],
        prNote: null,
        at: new Date().toISOString(),
      });
    });
    await act(async () => {
      scanA.resolve({
        root: '/tmp/proj-a',
        base: 'main',
        worktrees: [
          {
            path: '/tmp/proj-a/old-branch',
            branch: 'stale-from-a',
            head: 'aaaa1111',
            main: false,
            staged: 0,
            unstaged: 0,
            untracked: 0,
            files: [],
            merged: true,
            lastCommit: null,
            lastSubject: 'Stale A',
          },
        ],
        prs: [],
        prNote: null,
        at: new Date().toISOString(),
      });
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="jargonaut-worktrees"]')!.click();
    });
    expect(host.textContent).not.toContain('stale-from-a');
    expect(host.textContent).toContain('Main checkout');
  });

  it('formats recent commits as "just now" (never "now ago") and uses plain-English tooltips and accurate file counts', async () => {
    const justNow = new Date(Date.now() - 5_000).toISOString();
    const scanData: CareScan = {
      root: '/tmp/demo',
      base: 'main',
      worktrees: [
        {
          path: '/tmp/demo',
          branch: 'main',
          head: '11112222',
          main: true,
          staged: 1,
          unstaged: 1,
          untracked: 0,
          files: ['MM src/app.ts'],
          merged: false,
          lastCommit: justNow,
          lastSubject: 'Initial commit',
        },
        {
          path: '/tmp/demo/wt-done',
          branch: 'feat-done',
          head: '33334444',
          main: false,
          staged: 0,
          unstaged: 0,
          untracked: 0,
          files: [],
          merged: true,
          lastCommit: justNow,
          lastSubject: 'Finish page',
        },
      ],
      prs: [],
      prNote: null,
      at: justNow,
    };
    const reveal = vi.fn(async () => {
      throw new Error('Folder no longer exists');
    });
    const toast = vi.fn();
    (window as unknown as { islx: unknown }).islx = {
      providerKeys: vi.fn(async () => ({})),
      jargonaut: {
        scan: vi.fn(async () => scanData),
        storage: vi.fn(async () => []),
        reveal,
        removeWorktree: vi.fn(async () => ({ ok: true })),
        trash: vi.fn(async () => ({ ok: true })),
      },
    };

    await act(async () => {
      root.render(createElement(JargonautPane, { ctx: makeCtx('/tmp/demo', 'Demo', toast) }));
    });

    expect(host.textContent).toContain('Last commit just now');
    expect(host.textContent).not.toContain('now ago');

    const removeBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Remove')!;
    expect(removeBtn.title).not.toContain('git worktree remove');
    expect(removeBtn.title).toMatch(/branch stays/i);

    // Reveal error surfaces via toast rather than silently throwing an unhandled rejection
    const revealBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Reveal')!;
    await act(async () => {
      revealBtn.click();
    });
    expect(toast).toHaveBeenCalledWith('Folder no longer exists', 'error');

    // Switch to Sessions tab: verify "just now" and accurate 1 changed file count for MM file
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="jargonaut-sessions"]')!.click();
    });
    expect(host.textContent).toContain('just now');
    expect(host.textContent).not.toContain('now ago');
    expect(host.querySelector('.jg-files summary')?.textContent).toBe('1 changed file');
  });

  it('gives plain-English guidance for non-Git folders, disables Auto sweep, and avoids duplicate storage errors', async () => {
    const scan = vi.fn(async () => {
      throw new Error('This folder is not a Git repository.');
    });
    const storage = vi.fn(async () => {
      throw new Error('This folder is not a Git repository.');
    });
    (window as unknown as { islx: unknown }).islx = {
      providerKeys: vi.fn(async () => ({})),
      jargonaut: {
        scan,
        storage,
        sweep: vi.fn(),
        reveal: vi.fn(async () => undefined),
        removeWorktree: vi.fn(),
        trash: vi.fn(),
      },
    };

    await act(async () => {
      root.render(createElement(JargonautPane, { ctx: makeCtx('/tmp/plain-folder', 'Plain') }));
    });

    expect(host.querySelector('.vc-status')?.textContent).toContain('Not a Git project');
    expect(host.querySelector<HTMLButtonElement>('[data-testid="jargonaut-sweep"]')?.disabled).toBe(true);
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/doesn[’']t use Git yet|not a Git repository/i);

    // Switching to Storage must not stack a second redundant Git error alert
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="jargonaut-storage"]')!.click();
    });
    expect(storage).not.toHaveBeenCalled();
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
  });

  it('prevents concurrent or rapid-double-click Move to Trash calls across multiple rows while a confirmation dialog is in flight', async () => {
    const pendingTrash = deferred<{ ok: boolean }>();
    const trash = vi.fn(() => pendingTrash.promise);
    (window as unknown as { islx: unknown }).islx = {
      providerKeys: vi.fn(async () => ({})),
      jargonaut: {
        scan: vi.fn(async (): Promise<CareScan> => ({
          root: '/tmp/demo',
          base: 'main',
          worktrees: [],
          prs: [],
          prNote: null,
          at: new Date().toISOString(),
        })),
        storage: vi.fn(async (): Promise<CareHeavy[]> => [
          { path: '/tmp/demo/dist', kind: 'dist', worktree: '/tmp/demo', kb: 4096 },
          { path: '/tmp/demo/node_modules', kind: 'node_modules', worktree: '/tmp/demo', kb: 8192 },
        ]),
        reveal: vi.fn(async () => undefined),
        removeWorktree: vi.fn(),
        trash,
      },
    };

    await act(async () => {
      root.render(createElement(JargonautPane, { ctx: makeCtx('/tmp/demo', 'Demo') }));
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="jargonaut-storage"]')!.click();
    });

    const trashBtns = [...host.querySelectorAll<HTMLButtonElement>('button')].filter(
      (b) => b.textContent === 'Move to Trash',
    );
    expect(trashBtns).toHaveLength(2);
    // Synchronous clicks on row 1 and row 2 before React commits disabled state must still invoke trash only once.
    await act(async () => {
      trashBtns[0]!.click();
      trashBtns[1]!.click();
    });
    expect(trashBtns[0]!.disabled).toBe(true);
    expect(trashBtns[1]!.disabled).toBe(true);
    expect(trash).toHaveBeenCalledTimes(1);
    expect(trash).toHaveBeenCalledWith('/tmp/demo', '/tmp/demo/dist');

    await act(async () => {
      trashBtns[1]!.click();
    });
    expect(trash).toHaveBeenCalledTimes(1);

    await act(async () => {
      pendingTrash.resolve({ ok: true });
    });
    expect(trashBtns[0]!.disabled).toBe(false);
    expect(trashBtns[1]!.disabled).toBe(false);
  });

  it('ignores a stale Auto sweep result that settles after switching projects', async () => {
    const sweepA = deferred<{ line: string; declined: boolean }>();
    const scan = vi.fn(async (rootPath: string): Promise<CareScan> => ({
      root: rootPath,
      base: 'main',
      worktrees: [],
      prs: [],
      prNote: null,
      at: new Date().toISOString(),
    }));
    (window as unknown as { islx: unknown }).islx = {
      providerKeys: vi.fn(async () => ({})),
      jargonaut: {
        scan,
        storage: vi.fn(async () => []),
        sweep: vi.fn(() => sweepA.promise),
        reveal: vi.fn(async () => undefined),
        removeWorktree: vi.fn(),
        trash: vi.fn(),
      },
    };

    await act(async () => {
      root.render(createElement(JargonautPane, { ctx: makeCtx('/tmp/proj-a', 'Proj A') }));
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="jargonaut-sweep"]')!.click();
    });
    // Switch to Proj B while Proj A sweep is still awaiting confirmation
    await act(async () => {
      root.render(createElement(JargonautPane, { ctx: makeCtx('/tmp/proj-b', 'Proj B') }));
    });
    await act(async () => {
      sweepA.resolve({ line: 'Swept stale Project A.', declined: false });
    });
    expect(host.textContent).not.toContain('Swept stale Project A.');
  });
});
