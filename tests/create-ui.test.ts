// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CreatePage } from '../src/workspace-product/v4/create';
import type { CreateItem } from '../src/workspace-product/v4/desktop';
import type { V4Ctx } from '../src/workspace-product/v4/model';

let host: HTMLElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  localStorage.clear();
  if (!globalThis.ResizeObserver) {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  }
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  delete (window as { islx?: unknown }).islx;
  vi.unstubAllGlobals();
});

function makeModels() {
  return {
    image: [{ id: 'codex-image', label: 'Codex Image', provider: 'codex' }],
    logo: [{ id: 'codex-image', label: 'Codex Image', provider: 'codex' }],
    video: [{ id: 'islx-motion', label: 'Motion', provider: 'codex' }],
    song: [{ id: 'islx-synth', label: 'Synth', provider: 'codex' }],
    voice: [{ id: 'macos-say', label: 'Voice', provider: 'codex' }],
    document: [{ id: 'codex-writer', label: 'Writer', provider: 'codex' }],
    site: [{ id: 'islx-taste', label: 'Art director', provider: 'codex' }],
    slides: [{ id: 'islx-crew', label: 'Crew', provider: 'codex' }],
  };
}

describe('CreatePage directed sites & stack undo', () => {
  it('exposes Open in browser and Reveal files actions for directed websites', async () => {
    const siteItem: CreateItem = {
      id: 'site-1',
      kind: 'site',
      prompt: 'Landing page for NOIR espresso',
      model: 'islx-taste',
      by: 'you',
      status: 'done',
      createdAt: 1000,
      path: '.islx/creative/create/site-1/index.html',
      site: { stage: 'Done', round: 1, verdict: 'SHIP' },
    };
    const createOpen = vi.fn(async () => true);
    const reveal = vi.fn(async () => undefined);
    (window as { islx?: unknown }).islx = {
      providerKeys: async () => ({ openrouterDefaultModel: 'x', zeroApiSpend: false }),
      createModels: async () => makeModels(),
      createBoard: async () => [siteItem],
      createRemove: vi.fn(async () => true),
      createRestore: vi.fn(async () => siteItem),
      createOpen,
      jargonaut: { reveal },
    };
    const openFileIn = vi.fn(async () => undefined);
    const ctx = {
      toast: vi.fn(),
      openSettings: vi.fn(),
      openFileIn,
      go: vi.fn(),
      snap: { project: { name: 'noir', repoPath: '/tmp/noir', branch: 'main' }, activeModelConfig: { providerId: 'codex' } },
    } as unknown as V4Ctx;

    await act(async () => { root.render(createElement(CreatePage, { ctx })); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

    const openBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Open in browser"]');
    const revealBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Reveal files"]');
    expect(openBtn).not.toBeNull();
    expect(revealBtn).not.toBeNull();

    await act(async () => { openBtn!.click(); });
    expect(createOpen).toHaveBeenCalledWith('/tmp/noir', 'site-1', 'open');

    await act(async () => { revealBtn!.click(); });
    expect(createOpen).toHaveBeenCalledWith('/tmp/noir', 'site-1', 'reveal');
  });

  it('records non-top stack variation deletes in CreateCanvas undo history so ⌘Z restores them', async () => {
    let board: CreateItem[] = [
      { id: 'img-new', kind: 'image', prompt: 'Mountain lake', model: 'codex-image', by: 'you', status: 'done', createdAt: 2000, path: '.islx/creative/create/img-new.png' },
      { id: 'img-old', kind: 'image', prompt: 'Mountain lake', model: 'codex-image', by: 'you', status: 'done', createdAt: 1000, path: '.islx/creative/create/img-old.png' },
    ];
    let trashed: CreateItem[] = [];
    const createRemove = vi.fn(async (_root: string, id: string) => {
      const found = board.find((x) => x.id === id);
      if (found) {
        trashed = [found, ...trashed];
        board = board.filter((x) => x.id !== id);
      }
      return true;
    });
    const createRestore = vi.fn(async (_root: string, id: string) => {
      const found = trashed.find((x) => x.id === id) ?? null;
      if (found) {
        trashed = trashed.filter((x) => x.id !== id);
        board = [...board, found].sort((a, b) => b.createdAt - a.createdAt);
      }
      return found;
    });
    (window as { islx?: unknown }).islx = {
      providerKeys: async () => ({ openrouterDefaultModel: 'x', zeroApiSpend: false }),
      createModels: async () => makeModels(),
      createBoard: async () => board,
      createRemove,
      createRestore,
    };
    const ctx = {
      toast: vi.fn(),
      openSettings: vi.fn(),
      openFileIn: vi.fn(),
      go: vi.fn(),
      snap: { project: { name: 'art', repoPath: '/tmp/art', branch: 'main' }, activeModelConfig: { providerId: 'codex' } },
    } as unknown as V4Ctx;

    await act(async () => { root.render(createElement(CreatePage, { ctx })); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

    expect(host.querySelector('.cx-stack')?.textContent).toContain('2/2');
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Previous variation"]')!.click();
    });
    expect(host.querySelector('.cx-stack')?.textContent).toContain('1/2');

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Delete"]')!.click();
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

    expect(createRemove).toHaveBeenCalledWith('/tmp/art', 'img-old');
    expect(host.querySelector('.cx-stack')).toBeNull();
    const undoBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Undo"]')!;
    expect(undoBtn.disabled).toBe(false);

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true }));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

    expect(createRestore).toHaveBeenCalledWith('/tmp/art', 'img-old');
    expect(host.querySelector('.cx-stack')?.textContent).toContain('/2');
  });
});
