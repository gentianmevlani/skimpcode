// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WorkspaceHostClient, type ConversationThread } from '../src/workspace-product/workspaceClient';
import type { V4Ctx } from '../src/workspace-product/v4/model';
import { saveDraft } from '../src/workspace-product/v4/composer-helpers';
import { Library } from '../src/workspace-product/v4/modes/Library';
import { Tools } from '../src/workspace-product/v4/modes/Tools';
import { WorkPage } from '../src/workspace-product/v4/work';

const STARTERS = [
  { slug: 'plumbline', name: 'Plumbline', tagline: 'Jobs and bids', category: 'Builder', kind: 'app', source: true, pictured: true },
  { slug: 'commerce', name: 'Shelfline', tagline: 'Online resale shop', category: 'Online resale shop', kind: 'app', source: false, pictured: true },
  { slug: 'aerolune', name: 'Aerolune', tagline: 'Footwear launch', category: 'Commerce', kind: 'shop', source: true, pictured: true },
  { slug: 'bloom', name: 'Bloom', tagline: 'Forms', category: 'Dashboard', kind: 'landing', source: true, pages: [] },
  { slug: 'tapewright', name: 'Tapewright', tagline: 'Investing', category: 'Landing page', kind: 'landing', source: true, pages: ['dashboard'] },
  { slug: 'signal', name: 'Signal', tagline: 'x', category: 'Showcase Family', kind: 'family', source: false },
];

let host: HTMLElement, root: Root;
let savedFolderItems: Array<{ id: string; name: string; site: string | null; savedAt: number; files: string[]; url?: string }> = [];
let canvasItems: Array<{ id: string; kind: string; prompt: string; status: string; path?: string }> = [];

const components = vi.fn(async (op: string, what?: { slug?: string; kind?: string; id?: string }): Promise<unknown> =>
  op === 'list' ? savedFolderItems
    : op === 'remove' ? (savedFolderItems = savedFolderItems.filter((c) => c.id !== what?.id), null)
    : op === 'give' ? `.skimpcode/library/${what!.kind}-${what!.slug}`
    : op === 'put' ? `.skimpcode/components/${what!.id}`
    : op === 'week' ? { friday: '2026-12-25', picks: [] }
    : null);
const createStarter = vi.fn();
const createAppProject = vi.fn();

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  localStorage.clear();
  savedFolderItems = [];
  canvasItems = [];
  components.mockClear();
  createStarter.mockReset();
  vi.stubGlobal('islx', {
    providerKeys: async () => [],
    components,
    createStarter,
    createAppProject,
    listStarters: async () => STARTERS,
    createBoard: async () => canvasItems,
    // Ready-made things need the seat (tests/template-lock.test.ts has the other side).
    cloudAccount: async () => ({ mode: 'live', signedIn: true, usage: { subscription: 'active' } }),
  });
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const press = async (selector: string) => {
  const el = host.querySelector<HTMLElement>(selector);
  expect(el, selector).not.toBeNull();
  await act(async () => { el!.click(); });
};
const ids = () => [...host.querySelectorAll('[data-testid="library"] article')].map((a) => a.getAttribute('data-testid'));

const client = new WorkspaceHostClient();
const base = client.getSnapshot();
const draft = vi.fn();
const go = vi.fn();
const toast = vi.fn();
const openProject = vi.fn();
const ctxWith = (conversations: readonly ConversationThread[] = base.conversations) => ({
  client, draft, go, toast, modal: vi.fn(), openProject,
  snap: { ...base, conversations, activeConversationId: conversations[0]!.conversationId, project: { ...base.project, repoPath: '/work/app' } },
}) as unknown as V4Ctx;

it('starts completely empty by default with no pre-populated catalog tabs, and offers a jump to Tools', async () => {
  draft.mockReset(); go.mockReset(); toast.mockReset();
  const close = vi.fn();
  await act(async () => { root.render(createElement(Library, { ctx: ctxWith(), close })); });
  expect(ids()).toEqual([]);
  expect(host.querySelector('[data-testid="library-tab-apps"]')).toBeNull();
  expect(host.querySelector('[data-testid="library-tab-templates"]')).toBeNull();
  expect(host.querySelector('[data-testid="library-tab-components"]')).toBeNull();
  expect(host.querySelector('[data-testid="library-empty"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="library-empty"]')!.textContent).toContain('Tools');
  await press('[data-testid="library-browse-tools"]');
  expect(localStorage.getItem('islx.v4.home.view')).toBe('tools');
  expect(close).toHaveBeenCalled();
  expect(go).toHaveBeenCalledWith('home');
});


it('also shows saved ComponentFolder items and Canvas creations, supports search, and reports errors', async () => {
  draft.mockReset(); toast.mockReset();
  savedFolderItems = [{ id: 'neon', name: 'Neon dock', site: null, savedAt: 1, files: ['code.txt'] }];
  canvasItems = [
    { id: 'pic', kind: 'image', prompt: 'A red kite', status: 'done', path: '.islx/creative/create/pic.png' },
    { id: 'busy', kind: 'image', prompt: 'Not yet', status: 'running' },
  ];
  const ctx = ctxWith();
  await act(async () => { root.render(createElement(Library, { ctx, close: vi.fn() })); });
  expect(ids()).toEqual(['library-neon', 'library-pic']);

  saveDraft(ctx.snap.activeConversationId, 'Make it blue. ');
  await press('[data-testid="library-neon"] .is-main');
  expect(draft).toHaveBeenLastCalledWith(expect.stringMatching(/^Make it blue\.\n\nLook at Neon dock, .*\.skimpcode\/components\/neon/));

  await press('[data-testid="library-pic"] .is-main');
  expect(draft).toHaveBeenLastCalledWith(expect.stringContaining('.islx/creative/create/pic.png'));

  const search = host.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'kite');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(ids()).toEqual(['library-pic']);

  // Clear search and verify error toast when giving fails.
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  components.mockRejectedValueOnce(new Error('Open a project first.'));
  draft.mockClear();
  await press('[data-testid="library-neon"] .is-main');
  expect(ctx.toast).toHaveBeenCalledWith('Open a project first.', 'error');
  expect(draft).not.toHaveBeenCalled();
});

it('keeps each conversation on one line, folds old ones, and opens the Library beside them', async () => {
  const day = 86_400_000, now = Date.now();
  const at = (id: string, ago: number, extra = {}) => ({
    ...base.conversations[0]!, conversationId: id, title: id, projectRoot: '/work/app', archivedAt: null,
    isWorking: false, pendingQueue: [], turns: [], updatedAt: new Date(now - ago).toISOString(), ...extra,
  });
  const threads = [at('fresh', 0), at('busy', 0, { isWorking: true }), at('ancient', 40 * day), at('older', 60 * day)] as unknown as ConversationThread[];
  const show = (list: readonly ConversationThread[]) => act(async () => {
    root.render(createElement(WorkPage, { ctx: ctxWith(list), modeRequest: null, composerDraft: null, fileRequest: null, visible: true }));
  });
  await show(threads);
  const groups = () => [...host.querySelectorAll('.v4-rail-group')].map((g) => g.textContent);
  const rows = () => [...host.querySelectorAll('.v4-thread-title')].map((g) => g.textContent);
  expect(groups()).toEqual(['Working1', 'Today1', 'Older2']);
  expect(rows()).toEqual(['busy', 'fresh']);
  expect(host.querySelector('.v4-thread-meta')).toBeNull();
  await act(async () => { [...host.querySelectorAll<HTMLElement>('.v4-rail-group')].at(-1)!.click(); });
  expect(rows()).toEqual(['busy', 'fresh', 'ancient', 'older']);
  await press('[data-testid="library-btn"], [aria-label="Library"]');
  await vi.waitFor(async () => { await act(async () => {}); expect(host.querySelector('[data-testid="library"]')).not.toBeNull(); });
  expect(host.querySelectorAll('.v4-thread').length).toBe(4);
  expect(host.querySelector('[data-testid="chat-panes"]')!.hasAttribute('inert')).toBe(true);
  await press('.v4-thread-main');
  expect(host.querySelector('[data-testid="library"]')).toBeNull();
});
