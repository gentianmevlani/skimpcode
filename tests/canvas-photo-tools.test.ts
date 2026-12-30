// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/workspace/morf/apps/desktop/src/canvas/KineticGrid', () => ({ KineticGrid: () => null }));

import { CreatePage } from '../src/workspace-product/v4/create';
import type { V4Ctx } from '../src/workspace-product/v4/model';
import { EMPTY_DOC, changePhoto, isEdited, photosKey, readPhotos, redoPhoto, undoPhoto } from '../src/workspace-product/v4/photo-editor';

describe('unsaved photo edits', () => {
  const bright = (n: number) => (d: typeof EMPTY_DOC) => ({ ...d, adjust: { ...d.adjust, brightness: n } });

  it('keeps each picture its own edits, undo and redo', () => {
    let all = changePhoto({}, 'a', bright(10));
    all = changePhoto(all, 'b', bright(20));
    all = changePhoto(all, 'a', bright(30));
    expect(all.a!.doc.adjust.brightness).toBe(30);
    expect(all.b!.doc.adjust.brightness).toBe(20);
    all = undoPhoto(all, 'a');
    expect(all.a!.doc.adjust.brightness).toBe(10);
    expect(all.b!.doc.adjust.brightness).toBe(20);
    expect(redoPhoto(all, 'a').a!.doc.adjust.brightness).toBe(30);
    expect(undoPhoto(undoPhoto(all, 'a'), 'a')).toMatchObject({ a: { doc: EMPTY_DOC } });
  });

  it('makes one pull of a slider one undo step', () => {
    let all = changePhoto({}, 'a', bright(5), 'brightness', 1000);
    all = changePhoto(all, 'a', bright(9), 'brightness', 1100);
    all = changePhoto(all, 'a', bright(14), 'brightness', 1200);
    expect(all.a!.past).toHaveLength(1);
    // A later pull of the same slider is its own step.
    all = changePhoto(all, 'a', bright(40), 'brightness', 9000);
    expect(all.a!.past).toHaveLength(2);
  });

  it('knows an edited picture from an untouched one', () => {
    expect(isEdited(undefined)).toBe(false);
    const all = changePhoto({}, 'a', bright(5));
    expect(isEdited(all.a)).toBe(true);
    expect(isEdited(undoPhoto(all, 'a').a)).toBe(false);
  });

  it('comes back after a restart, and a damaged save is ignored', () => {
    localStorage.setItem(photosKey('/p'), JSON.stringify({ a: { ...EMPTY_DOC, rot: 90 }, b: 'nonsense', c: null }));
    expect(readPhotos('/p')).toEqual({ a: { doc: { ...EMPTY_DOC, rot: 90 }, past: [], future: [] } });
    localStorage.setItem(photosKey('/p'), '{');
    expect(readPhotos('/p')).toEqual({});
  });
});

describe('photo tools on the board', () => {
  let root: Root;
  const flush = () => act(async () => { for (let i = 0; i < 4; i += 1) await new Promise((r) => setTimeout(r, 0)); });
  const $ = (sel: string) => document.querySelector<HTMLElement>(sel);
  const click = async (sel: string) => { await act(async () => { $(sel)!.click(); }); await flush(); };
  const press = async (sel: string) => {
    await act(async () => {
      $(sel)!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 5, clientY: 5 }));
      window.dispatchEvent(new PointerEvent('pointerup', { button: 0, clientX: 5, clientY: 5 }));
    });
    await flush();
  };
  const key = async (k: string, more: KeyboardEventInit = {}) => { await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more })); }); await flush(); };
  const picture = (id: string, prompt: string) => ({ id, kind: 'image', prompt, model: 'editor', by: 'you', status: 'done', createdAt: 1, path: `.islx/creative/create/${id}.png` });
  const desk = {
    createBoard: vi.fn(async () => [picture('p1', 'A red bicycle'), picture('p2', 'A blue kettle')]),
    createModels: vi.fn(async () => ({})),
    providerKeys: vi.fn(async () => ({})),
    createRemove: vi.fn(async () => true),
  };

  beforeEach(async () => {
    vi.stubGlobal('React', React);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    localStorage.clear();
    // The view somebody left open before the photo editor went away.
    localStorage.setItem('islx.create.view', 'photo');
    Object.defineProperty(window, 'islx', { configurable: true, value: desk });
    const ctx = {
      snap: { project: { name: 'demo', repoPath: '/tmp/demo' }, activeModelConfig: { providerId: 'codex', modelId: 'auto' } },
      toast: vi.fn(), openSettings: vi.fn(), go: vi.fn(), client: {},
    } as unknown as V4Ctx;
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => { root.render(createElement(CreatePage, { ctx })); });
    await flush();
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    document.body.innerHTML = '';
  });

  it('has no photo editor page: the tools sit beside the board', () => {
    expect($('[data-testid="canvas-photo"]')).toBeNull();
    expect($('[data-testid="canvas-board"]')!.getAttribute('aria-selected')).toBe('true');
    expect($('[data-testid="create-board"]')).not.toBeNull();
    expect($('[data-testid="photo-tools"]')).not.toBeNull();
    expect($('[data-testid="photo-panel"]')).toBeNull();
  });

  it('works on the picture chosen on the board', async () => {
    await click('[data-testid="ps-tool-adjust"]');
    expect($('[data-testid="photo-panel"]')!.textContent).toContain('Choose a picture');
    await press('.cx-node[data-id="p1"] .cx-media');
    expect($('[data-testid="photo-panel"]')!.textContent).toContain('A red bicycle');
    expect($('[data-testid="photo-panel"]')!.textContent).toContain('Exposure');
    await click('[data-testid="ps-tool-looks"]');
    await act(async () => { [...document.querySelectorAll<HTMLElement>('.ps-presets button')].find((b) => b.textContent === 'Noir')!.click(); });
    await flush();
    // The card shows the edit, and says it is not saved yet.
    expect($('.cx-node[data-id="p1"] canvas')).not.toBeNull();
    expect($('.cx-node[data-id="p1"]')!.textContent).toContain('Not saved');
    // Looking at another picture loses nothing.
    await press('.cx-node[data-id="p2"] .cx-media');
    expect($('[data-testid="photo-panel"]')!.textContent).toContain('A blue kettle');
    expect($('.cx-node[data-id="p1"]')!.textContent).toContain('Not saved');
  });

  it('gives undo and Esc to the open tool, and the board gets them back after', async () => {
    await press('.cx-node[data-id="p1"] .cx-media');
    await click('[data-testid="ps-tool-looks"]');
    await act(async () => { [...document.querySelectorAll<HTMLElement>('.ps-presets button')].find((b) => b.textContent === 'Noir')!.click(); });
    await flush();
    await key('z', { metaKey: true });
    expect($('.cx-node[data-id="p1"]')!.textContent).not.toContain('Not saved');
    await key('Escape');
    expect($('[data-testid="photo-panel"]')).toBeNull();
    expect($('.cx-node[data-id="p1"]')!.className).toContain('selected');
    await key('Escape');
    expect($('.cx-node[data-id="p1"]')!.className).not.toContain('selected');
  });

  it('deletes a chosen text layer, not the card', async () => {
    await press('.cx-node[data-id="p1"] .cx-media');
    await click('[data-testid="ps-tool-text"]');
    await click('[data-testid="ps-add-text"]');
    expect($('.ps-text-input')).not.toBeNull();
    (document.activeElement as HTMLElement | null)?.blur();
    await key('Delete');
    expect($('.ps-text-input')).toBeNull();
    expect(desk.createRemove).not.toHaveBeenCalled();
    await key('Escape');
    await key('Delete');
    expect(desk.createRemove).toHaveBeenCalledWith('/tmp/demo', 'p1');
  });

  it('opens the tools from a card', async () => {
    await click('.cx-node[data-id="p2"] [aria-label="Edit photo"]');
    expect($('[data-testid="photo-panel"]')!.textContent).toContain('A blue kettle');
    expect($('.cx-node[data-id="p2"]')!.className).toContain('selected');
  });
});
