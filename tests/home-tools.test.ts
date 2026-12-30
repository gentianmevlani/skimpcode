// @vitest-environment happy-dom
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { INSPIRATION_SITES } from '../shared/feeds/inspiration-sites';
import { siteDestination, SOCIAL_NETWORKS, SOCIAL_SITES, socialDestination } from '../shared/feeds/social-sites';
import { COMPONENTS, remixed, remixOf, TOOL_GROUPS } from '../src/workspace-product/v4/modes/tools-data';
import { Deploy } from '../src/workspace-product/v4/modes/Deploy';
import { COMPONENT_NAME, readDrop } from '../src/workspace-product/v4/modes/ComponentFolder';
import { AiTools, Tools } from '../src/workspace-product/v4/modes/Tools';
import { spanOf } from '../src/workspace-product/v4/modes/Templates';
import { lookOf } from '../src/workspace-product/v4/modes/look';
import { THEMES } from '../src/workspace-product/v4/themes';
import type { V4Ctx } from '../src/workspace-product/v4/model';

const SHOWCASE = resolve(import.meta.dirname, '../src/workspace-product/v4/modes/showcase');
const MODELS = [1, 2].map((n) => ({ id: `a/m${n}`, name: `Model ${n}`, maker: 'Maker', at: Date.UTC(2026, 10, n), input: n, output: n * 5, context: 200_000, sees: true, tools: true }));
const REPORT = { url: 'https://shop.com/', host: 'shop.com', title: 'Shop', description: '', desktop: 'data:,', phone: 'data:,', picture: null, firstMs: 800, bytes: 2e6, requests: 9, problems: ['There is no share picture (og:image).'] };
const draft = vi.fn();
const toast = vi.fn();
const components = vi.fn();
const railway = vi.fn();
/** Ready-made things need the seat (tests/template-lock.test.ts has the other side). */
const SEAT = { mode: 'live', signedIn: true, usage: { subscription: 'active' } };
const createStarter = vi.fn();
const createAppProject = vi.fn();
const sendMessage = vi.fn();
let conversations: { isWorking: boolean }[] = [];
const openProject = vi.fn();
const modal = vi.fn();
const go = vi.fn();
const STARTERS = [
  { slug: 'plumbline', name: 'Plumbline', tagline: 'An app', category: 'Builder', kind: 'app', source: true, pictured: true, pages: ['login', 'app'] },
  { slug: 'commerce', name: 'Shelfline', tagline: 'Online resale shop', category: 'Online resale shop', kind: 'app', source: false, pictured: true },
  { slug: 'aerolune', name: 'Aerolune', tagline: 'Sneaker launch', category: 'Commerce', kind: 'shop', source: true, pictured: true },
  ...Array.from({ length: 13 }, (_, n) => ({ slug: `page-${n}`, name: `Page ${n}`, tagline: `About ${n}`, category: 'Landing page', kind: 'landing', source: true, ...(n === 3 ? { pages: ['dashboard'] } : n === 12 ? { category: 'Dashboard' } : {}) })),
];
const BOARD = { url: 'https://huggingface.co/spaces/harness-hub/harness-leaderboard', models: ['GLM', 'Flint'], items: Array.from({ length: 14 }, (_, n) => ({ id: `h${n}`, name: `Harness ${n}`, maker: 'Maker', rank: n < 2 ? 1 : n + 1, solved: 0.5 - n / 100, low: 0.45 - n / 100, high: 0.55 - n / 100, cost: 0.1, minutes: 25 })) };
let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  localStorage.clear();
  for (const f of [draft, toast, components, railway]) f.mockReset();
  components.mockImplementation(async (op: string, what?: { slug?: string; kind?: string }) => (op === 'week' ? { friday: '2026-12-18', picks: [{ site: 'reactbits', title: 'Neon Text', url: 'https://reactbits.dev/text-animations/neon-text', kind: 'Text animation' }] } : op === 'match' ? { at: '.skimpcode/look', look: { url: 'https://linear.app/' } } : op === 'list' ? [{ id: 'codepen-ink', name: 'Ink', site: 'codepen', files: ['index.html'], savedAt: 1 }] : op === 'give' ? `.skimpcode/library/${what?.kind}-${what?.slug}` : op === 'put' ? '.skimpcode/components' : op === 'shot' ? null : op === 'harnesses' ? BOARD : op === 'models' ? MODELS : op === 'launch' ? REPORT : { name: 'Ink' }));
  for (const f of [createStarter, createAppProject, sendMessage, openProject, modal]) f.mockReset();
  conversations = [];
  (window as unknown as { islx: unknown }).islx = { providerKeys: vi.fn(), components, railway, createStarter, createAppProject, listStarters: async () => STARTERS, cloudAccount: async () => SEAT };
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root.render(createElement(Tools, { ctx: { draft, toast, openProject, modal, go, client: { configureActiveModel: async () => undefined, openProject, sendMessage, getSnapshot: () => ({ activeConversationId: 'c1', conversations }) }, snap: { activeConversationId: 'c1', project: { name: 'shop', repoPath: '/tmp/shop' } } } as unknown as V4Ctx })); });
});
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); vi.unstubAllGlobals(); });
const press = (sel: string) => act(async () => { host.querySelector<HTMLButtonElement>(sel)!.click(); });

it('has Facebook and Discord in Social, and starts Discord without a cookie to look for', () => {
  expect(SOCIAL_NETWORKS).toEqual(expect.arrayContaining(['facebook', 'discord']));
  expect(SOCIAL_SITES.facebook.cookie).toBe('c_user');
  // Discord keeps its sign-in in the page's own storage; its app page asks for it by itself.
  expect(SOCIAL_SITES.discord.cookie).toBeNull();
});

it('sends links that leave through a network’s redirect page to the browser', () => {
  expect(socialDestination('facebook', 'https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.com')).toBe('browser');
  expect(socialDestination('instagram', 'https://l.instagram.com/?u=https%3A%2F%2Fexample.com')).toBe('browser');
  expect(socialDestination('facebook', 'https://www.facebook.com/groups/1')).toBe('widget');
});

it('keeps every inspiration site on its own pages', () => {
  for (const [id, site] of Object.entries(INSPIRATION_SITES)) {
    expect(siteDestination(site.hosts, site.home), id).toBe('widget');
    expect(siteDestination(site.hosts, 'https://example.com/'), id).toBe('browser');
    expect(siteDestination(site.hosts, 'file:///etc/passwd'), id).toBe('blocked');
  }
  for (const id of ['21st', 'codrops', 'codepen', 'shadertoy', 'threejs', 'getlayers', 'horizonx']) expect(INSPIRATION_SITES).toHaveProperty(id);
  expect(siteDestination(['21st.dev'], 'https://github.com/login/oauth/authorize?x=1')).toBe('sign-in');
  expect(siteDestination(['21st.dev'], 'https://github.com/mrdoob/three.js')).toBe('browser');
});





it('shows all full-stack apps with pictures, search, New project, Give to agent, and Add to Library', async () => {
  const cards = () => [...host.querySelectorAll('[data-testid^="tools-app-"]')].map((el) => el.getAttribute('data-testid'));
  expect(cards()).toEqual(['tools-app-app-plumbline', 'tools-app-shop-aerolune', 'tools-app-app-commerce']);
  expect(host.querySelector('[data-testid="tools-app-app-commerce"] img')!.getAttribute('src')).toBe('islx-media://template/app-commerce/card.jpg');
  expect(host.querySelector('[data-testid="tools-app-shop-aerolune"] img')!.getAttribute('src')).toBe('islx-media://template/app-aerolune/card.jpg');

  // Search narrows the wall.
  await type('[data-testid="tools-apps-search"]', 'shelf');
  expect(cards()).toEqual(['tools-app-app-commerce']);
  await type('[data-testid="tools-apps-search"]', '');
  expect(cards()).toHaveLength(3);

  // Give to agent + New project + Add to Library.
  await press('[data-testid="give-app-app-plumbline"]');
  expect(components).toHaveBeenCalledWith('give', expect.objectContaining({ slug: 'plumbline', kind: 'app' }));
  expect(draft.mock.calls[0]![0]).toContain('.skimpcode/library/app-plumbline');

  createStarter.mockResolvedValueOnce({ root: '/tmp/aerolune', draft: 'Read README.md' });
  openProject.mockResolvedValueOnce(true);
  await press('[data-testid="start-app-shop-aerolune"]');
  expect(createStarter).toHaveBeenCalledWith('aerolune', undefined, 'shop');
  expect(openProject).toHaveBeenCalledWith('/tmp/aerolune');

  const pin = host.querySelector<HTMLButtonElement>('[data-testid="pin-app-app-commerce"]')!;
  expect(pin.textContent).toBe('Add to Library');
  await press('[data-testid="pin-app-app-commerce"]');
  expect(pin.textContent).toBe('In Library');
  expect(pin.getAttribute('aria-pressed')).toBe('true');
});

it('starts a complete app in one press: its project opens with the app running beside it', async () => {
  const shown: unknown[] = [];
  const on = (e: Event) => shown.push((e as CustomEvent).detail);
  window.addEventListener('islx:app-preview', on);
  const start = vi.fn().mockResolvedValue({ root: '/tmp/aerolune', phase: 'starting', url: null, error: null });
  (window as unknown as { wholestackRepoStudio?: unknown }).wholestackRepoStudio = { start, state: vi.fn(), onState: () => () => undefined };
  try {
    createAppProject.mockResolvedValue({ root: '/tmp/plumbline', compiler: true });
    sendMessage.mockResolvedValue(undefined);
    openProject.mockResolvedValue(true);
    const button = host.querySelector('[data-testid="start-app-app-plumbline"]')!;
    expect(button.textContent).toBe('Start project');
    await press('[data-testid="start-app-app-plumbline"]');
    // No folder to choose and nothing to type.
    expect(createStarter).not.toHaveBeenCalled();
    expect(createAppProject).toHaveBeenCalledWith('Open Plumbline.', 'plumbline');
    expect(openProject).toHaveBeenCalledWith('/tmp/plumbline');
    expect(sendMessage).toHaveBeenCalledWith({ prompt: 'Open Plumbline.', conversationId: 'c1', buildApp: true });
    expect(shown).toEqual(['c1']);

    // A Next.js page template runs too.
    createStarter.mockResolvedValue({ root: '/tmp/aerolune', draft: 'Read README.md' });
    await press('[data-testid="start-app-shop-aerolune"]');
    expect(start).toHaveBeenCalledWith('/tmp/aerolune');
    expect(shown).toHaveLength(2);

    // A plan has nothing to run yet, and says so: it leaves its request in the box.
    expect(host.querySelector('[data-testid="start-app-app-commerce"]')!.textContent).toBe('Build from plan');
    createStarter.mockResolvedValue({ root: '/tmp/commerce', draft: 'Read STARTER.md' });
    await press('[data-testid="start-app-app-commerce"]');
    expect(draft).toHaveBeenLastCalledWith('Read STARTER.md');
    expect(createAppProject).toHaveBeenCalledTimes(1);
    expect(shown).toHaveLength(2);

    // One project runs at a time: nothing is made while a thread works.
    conversations = [{ isWorking: true }];
    await press('[data-testid="start-app-app-plumbline"]');
    expect(createAppProject).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenLastCalledWith(expect.stringContaining('still working'), 'error');
  } finally {
    window.removeEventListener('islx:app-preview', on);
    delete (window as unknown as { wholestackRepoStudio?: unknown }).wholestackRepoStudio;
  }
});

it('shows Landing, Sign in, and App pictures on complete full-stack apps and opens a full-size preview', async () => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  const plumb = () => host.querySelector('[data-testid="tools-app-app-plumbline"]')!;
  expect(plumb().querySelector('img')!.getAttribute('src')).toBe('islx-media://template/app-plumbline/card.jpg');
  expect([...plumb().querySelectorAll('[data-testid^="shot-app-plumbline-"]')].map((b) => b.textContent)).toEqual(['Landing', 'Sign in', 'App']);
  // App plans with only one picture do not show extra screen tabs.
  expect(host.querySelectorAll('[data-testid^="shot-app-commerce-"]')).toHaveLength(0);

  await press('[data-testid="shot-app-plumbline-login"]');
  expect(plumb().querySelector('img')!.getAttribute('src')).toBe('islx-media://template/app-plumbline/login.jpg');
  expect(host.querySelector('[data-testid="shot-app-plumbline-login"]')!.getAttribute('aria-pressed')).toBe('true');

  await press('[data-testid="shot-app-plumbline-app"]');
  expect(plumb().querySelector('img')!.getAttribute('src')).toBe('islx-media://template/app-plumbline/app.jpg');

  await press('[data-testid="preview-app-app-plumbline"]');
  const dlg = host.querySelector('dialog.tl-page')!;
  expect(dlg).not.toBeNull();
  expect(dlg.querySelector('img')!.getAttribute('src')).toBe('islx-media://template/app-plumbline/app.jpg');
  await press('[data-testid="preview-shot-login"]');
  expect(dlg.querySelector('img')!.getAttribute('src')).toBe('islx-media://template/app-plumbline/login.jpg');
  await press('[data-testid="close-app-preview"]');
  expect(host.querySelector('dialog.tl-page')).toBeNull();
});

it('shows every site as a picture of its front page that opens in the browser, never the site itself', async () => {
  await press('[data-testid="tools-tab-tools"]');
  expect(host.querySelector('[data-testid="launch-go"]')).not.toBeNull();
  for (const [id, site] of Object.entries(INSPIRATION_SITES)) {
    const card = host.querySelector(`a[href="${site.home}"][target="_blank"]`) ?? host.querySelector(`a[href^="https://${new URL(site.home).hostname}"]`);
    expect(card?.querySelector('.tl-shot'), id).toBeTruthy();
  }
  expect(host.querySelectorAll('iframe, webview')).toHaveLength(0);
});

it('lists the best tools by job and can ask the agent to add one', async () => {
  await press('[data-testid="tools-tab-tools"]');
  for (const g of TOOL_GROUPS) for (const t of g.tools) {
    expect(t.url).toMatch(/^https:\/\//);
    expect(host.querySelector(`a[href="${t.url}"][target="_blank"]`), t.name).not.toBeNull();
  }
  await press('[data-testid="add-tool-playwright"]');
  expect(draft.mock.calls[0]![0]).toContain('Playwright');
});

const data = (kinds: Record<string, string>) => ({ getData: (k: string) => kinds[k] ?? '' });

it('takes a dragged link, dragged code and its own components into the folder', async () => {
  await press('[data-testid="tools-tab-components"]');
  expect(readDrop(data({ 'text/uri-list': 'https://codepen.io/ana/pen/abc', 'text/plain': 'https://codepen.io/ana/pen/abc', 'text/html': '<a href="https://codepen.io/ana/pen/abc"> Ink\n drop </a>' }))).toEqual({ url: 'https://codepen.io/ana/pen/abc', name: 'Ink drop' });
  expect(readDrop(data({ 'text/plain': 'const a = 1' }))).toEqual({ text: 'const a = 1' });
  expect(readDrop(data({ 'text/plain': '<b/>', [COMPONENT_NAME]: 'Silk' }))).toEqual({ text: '<b/>', name: 'Silk' });
  expect(readDrop(data({}))).toBeNull();
  const drop = Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer: data({ 'text/uri-list': 'https://codepen.io/ana/pen/abc' }) });
  await act(async () => { host.querySelector('[data-testid="component-folder"]')!.dispatchEvent(drop); });
  expect(components).toHaveBeenCalledWith('save', { url: 'https://codepen.io/ana/pen/abc' });
});

it('puts the folder in the project and tells the agent where it is', async () => {
  await press('[data-testid="tools-tab-components"]');
  await press('[data-testid="folder-use"]');
  expect(components).toHaveBeenCalledWith('put');
  expect(draft.mock.calls[0]![0]).toContain('.skimpcode/components');
});

const showDeploy = () => act(async () => { root.render(createElement('div', null, createElement(Deploy, { ctx: { draft, toast, modal, go, snap: { project: { name: 'shop', repoPath: '/tmp/shop' } } } as unknown as V4Ctx }))); });

it('puts the project online with only what was ticked', async () => {
  const ready = { installed: true, workspaces: [{ id: 'w1', name: 'Ana' }], needs: { database: true, settings: ['STRIPE_KEY'] }, site: null, doing: null };
  railway.mockImplementation(async (op: string) => (op === 'status' ? ready : undefined));
  await showDeploy();
  expect(host.textContent).toContain('Railway bills you');
  expect(railway).not.toHaveBeenCalledWith('deploy', expect.anything());
  await press('[data-testid="deploy-go"]');
  expect(railway).toHaveBeenCalledWith('deploy', { name: 'shop', workspace: 'w1', database: true, settings: [] });
});

it('asks for a Railway sign-in before anything else', async () => {
  railway.mockResolvedValue({ installed: true, workspaces: null, needs: { database: false, settings: [] }, site: null, doing: null });
  await showDeploy();
  expect(host.textContent).toContain('Sign in to Railway');
  expect(host.querySelector('[data-testid="deploy-go"]')).toBeNull();
});

const type = (sel: string, value: string) => act(async () => {
  const el = host.querySelector<HTMLInputElement>(sel)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});


it('shows this week’s picks as links, and saves one', async () => {
  await press('[data-testid="tools-tab-components"]');
  const pick = host.querySelector<HTMLAnchorElement>('.tl-week li a')!;
  expect(pick.textContent).toContain('Neon Text');
  expect([pick.href, pick.target]).toEqual(['https://reactbits.dev/text-animations/neon-text', '_blank']);
  await press('.tl-week li button');
  expect(components).toHaveBeenCalledWith('save', { url: 'https://reactbits.dev/text-animations/neon-text', name: 'Neon Text' });
});

it('matches a site by address without asking for its content', async () => {
  await press('[data-testid="tools-tab-components"]');
  await type('[aria-label="Web address"]', 'linear.app');
  await press('[data-testid="match-go"]');
  expect(components).toHaveBeenCalledWith('match', { url: 'linear.app' });
  expect(draft.mock.calls[0]![0]).toMatch(/look\.json[\s\S]*Do not copy the site's logo/);
});

it('shows addresses, what to enter for a new domain, and the log once online', async () => {
  const site = { projectId: 'p', name: 'shop', url: 'https://shop.up.railway.app', state: 'live' };
  railway.mockImplementation(async (op: string) => (op === 'status' ? { installed: true, workspaces: [{ id: 'w', name: 'A' }], needs: { database: false, settings: [] }, site, doing: null } : op === 'logs' ? 'ready on 3000'
    : [{ domain: 'www.shop.com', own: true, ready: false, records: [{ type: 'CNAME', name: 'www', value: 'x1.up.railway.app', done: false }] }]));
  await showDeploy();
  await act(async () => undefined);
  expect(host.textContent).toContain('ready on 3000');
  expect(host.textContent).toContain('CNAME · www');
  await type('[aria-label="Your domain"]', 'shop.com');
  await press('[data-testid="domain-add"]');
  expect(railway).toHaveBeenCalledWith('add-domain', { domain: 'shop.com' });
});

it('checks a page before launch and hands the problems to the agent', async () => {
  await press('[data-testid="tools-tab-tools"]');
  await type('[aria-label="Your page"]', 'shop.com');
  await press('[data-testid="launch-go"]');
  expect(components).toHaveBeenCalledWith('launch', { url: 'shop.com' });
  expect(host.textContent).toContain('1 thing to fix');
  await act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent === 'Ask the agent to fix these')!.click(); });
  expect(draft.mock.calls[0]![0]).toContain('There is no share picture');
});

const showAi = () => act(async () => { root.render(createElement('div', null, createElement(AiTools, { ctx: { draft, toast, snap: { project: { name: 'shop' } } } as unknown as V4Ctx }))); });

it('ranks harnesses on the dashboard by what they solved, in place of the recipes and Spaces', async () => {
  await showAi();
  const board = host.querySelector('[aria-label="Harness leaderboard"]')!;
  const rows = () => [...board.querySelectorAll('tbody tr')].map((r) => r.textContent);
  expect(rows()).toHaveLength(10);
  expect(rows()[0]).toMatch(/^1.*Harness 0.*50\.0%/);
  expect(rows()[1]).toMatch(/^1.*Harness 1/); // tied harnesses share a place
  expect(board.textContent).toContain('GLM, Flint');
  await press('[data-testid="all-harnesses"]');
  expect(rows()).toHaveLength(14);
  expect(host.querySelector('.nf-story, [aria-label="Trending Spaces"]')).toBeNull();
});

it('says when the leaderboard cannot be read, and tries again', async () => {
  const answer = components.getMockImplementation()!;
  components.mockImplementation(async (op: string) => { if (op === 'harnesses') throw new Error('The board did not answer.'); return answer(op); });
  await showAi();
  const board = host.querySelector('[aria-label="Harness leaderboard"]')!;
  expect(board.textContent).toContain('The board did not answer.');
  components.mockImplementation(answer);
  await act(async () => { board.querySelector<HTMLButtonElement>('.hp-none button')!.click(); });
  expect(board.querySelectorAll('tbody tr')).toHaveLength(10);
});

it('maps models and hands over the newest or the one picked', async () => {
  await showAi();
  expect(host.querySelectorAll('.tl-models circle')).toHaveLength(2);
  await press('[data-testid="use-model"]');
  expect(draft.mock.calls[0]![0]).toContain('"a/m2"');
});

it('gives every theme a lead color that reads on its ground, in what is shown and in what is copied', () => {
  const light = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0);
  const contrast = (a: string, b: string) => { const [low, high] = [light(a), light(b)].sort((x, y) => x - y); return (high! + 0.05) / (low! + 0.05); };
  for (const { id } of THEMES) {
    const look = lookOf(id);
    expect(contrast(look.color, look.ground), `${id} lead`).toBeGreaterThan(4);
    expect(contrast(look.ink, look.ground), `${id} ink`).toBeGreaterThan(9);
    expect(contrast(look.ink, look.color), `${id} lead beside ink`).toBeGreaterThan(1.35);
    for (const piece of COMPONENTS) expect(remixed(piece.code, remixOf(piece, look)), piece.id).toContain(`--ground: ${look.ground}; --ink: ${look.ink};`);
  }
});

it('shows every landing page and every dashboard, with no sign-ins, and starts a project on the one picked', async () => {
  await press('[data-testid="tools-tab-templates"]');
  const cards = () => [...host.querySelectorAll('.tl-templates .tl-sites-wall [data-testid^="template-"]')].map((b) => b.getAttribute('data-testid'));
  const picture = (n: number) => host.querySelector(`[data-testid="template-page-${n}"] img`)!.getAttribute('src');
  expect([...host.querySelectorAll('.tl-templates header button')].map((b) => b.textContent)).toEqual(['Landing pages12', 'Dashboards2']);
  await press('[data-testid="templates-dashboard"]');
  expect(cards()).toEqual(['template-page-3', 'template-page-12']);
  // One is a page of a set, the other a dashboard and nothing else.
  expect([picture(3), picture(12)]).toEqual(['islx-media://template/page-3/dashboard.jpg', 'islx-media://template/page-12/card.jpg']);
  await press('[data-testid="template-page-12"]');
  expect(host.querySelector('.tl-templates iframe')!.getAttribute('src')).toBe('islx-media://template/page-12/index.html');
  await press('[data-testid="close-template"]');
  await press('[data-testid="template-page-3"]');
  expect(host.querySelector('.tl-templates iframe')!.getAttribute('src')).toBe('islx-media://template/page-3/dashboard.html');
  createStarter.mockResolvedValueOnce({ root: '/tmp/page-3', draft: 'Read README.md' });
  openProject.mockResolvedValueOnce(true);
  await press('[data-testid="use-template"]');
  expect(draft).toHaveBeenCalledWith('Start with dashboard.html. Read README.md');
  await press('[data-testid="templates-index"]');
  expect(cards()).toHaveLength(12);
});

it('fills every row of the template wall, whatever the number', () => {
  for (const lead of [0, 2]) for (let n = 8; n < 60; n += 1) {
    const spans = Array.from({ length: n }, (_, i) => spanOf(i, n, lead));
    let row = 0;
    for (const span of spans) { row += span; expect(row, `${n} with ${lead}`).toBeLessThanOrEqual(12); if (row === 12) row = 0; }
    expect(row, `${n} with ${lead}`).toBe(0);
  }
});

it('puts a template straight into a new project from its picture, on the page being looked at', async () => {
  await press('[data-testid="tools-tab-templates"]');
  createStarter.mockResolvedValue({ root: '/tmp/page-3', draft: 'Read README.md' });
  openProject.mockResolvedValue(true);
  await press('[data-testid="start-page-3"]');
  expect(createStarter).toHaveBeenLastCalledWith('page-3', undefined, 'landing');
  expect(openProject).toHaveBeenLastCalledWith('/tmp/page-3');
  expect(draft).toHaveBeenLastCalledWith('Read README.md');
  await press('[data-testid="templates-dashboard"]');
  await press('[data-testid="start-page-3"]');
  expect(draft).toHaveBeenLastCalledWith('Start with dashboard.html. Read README.md');
  // Nothing had to be opened first, and the button says which template it starts.
  expect(host.querySelector('.tl-templates iframe')).toBeNull();
  expect(host.querySelector('[data-testid="start-page-3"]')!.getAttribute('aria-label')).toMatch(/^Open .* in the agent workspace$/);
  await press('[data-testid="give-template-page-3"]');
  expect(components).toHaveBeenCalledWith('give', { slug: 'page-3', kind: 'landing' });
  expect(draft).toHaveBeenLastCalledWith(expect.stringContaining('starting with dashboard.html'));
  await press('[data-testid="templates-index"]');
});

it('runs the very page that was picked in the workspace browser, the moment its project opens', async () => {
  const start = vi.fn().mockResolvedValue({ root: '/tmp/page-3', phase: 'starting', url: null, error: null });
  (window as unknown as { wholestackRepoStudio?: unknown }).wholestackRepoStudio = { start, state: vi.fn(), onState: () => () => undefined };
  const shown: unknown[] = [];
  const on = (e: Event) => shown.push((e as CustomEvent).detail);
  window.addEventListener('islx:app-preview', on);
  try {
    await press('[data-testid="tools-tab-templates"]');
    createStarter.mockResolvedValue({ root: '/tmp/page-3', draft: 'Read README.md' });
    openProject.mockResolvedValue(true);
    await press('[data-testid="templates-dashboard"]');
    await press('[data-testid="template-page-3"]');
    expect(host.querySelector('[data-testid="use-template"]')!.textContent).toBe('Open in agent workspace');
    await press('[data-testid="use-template"]');
    expect(start).toHaveBeenCalledWith('/tmp/page-3');
    expect(shown).toHaveLength(1);
    // A project that cannot run still opens, with its first request ready.
    start.mockRejectedValueOnce(new Error('no'));
    await press('[data-testid="start-page-3"]');
    expect(shown).toHaveLength(1);
    expect(draft).toHaveBeenLastCalledWith('Start with dashboard.html. Read README.md');
    await press('[data-testid="templates-index"]');
  } finally {
    window.removeEventListener('islx:app-preview', on);
    delete (window as unknown as { wholestackRepoStudio?: unknown }).wholestackRepoStudio;
  }
});

it('always lets you out of an open template: a Close button, and Escape pressed inside the page', async () => {
  await press('[data-testid="tools-tab-templates"]');
  const frame = () => host.querySelector<HTMLIFrameElement>('.tl-templates iframe');
  await press('[data-testid="template-page-2"]');
  expect(host.querySelector('[data-testid="close-template"]')!.textContent).toBe('Close');
  await press('[data-testid="close-template"]');
  expect(frame()).toBeNull();

  // The page has the keyboard once it is clicked, so it tells the app about Escape. Nobody else can.
  await press('[data-testid="template-page-2"]');
  const say = (source: unknown, data: unknown) => act(async () => { window.dispatchEvent(Object.assign(new Event('message'), { source, data })); });
  await say(window, 'template-escape');
  await say(frame()!.contentWindow, 'something else');
  expect(frame()).not.toBeNull();
  await say(frame()!.contentWindow, 'template-escape');
  expect(frame()).toBeNull();
});


it('opens the Templates tab with landing templates, shows one live with no reach into the app, and starts a project from it', async () => {
  await press('[data-testid="tools-tab-templates"]');
  const cards = () => [...host.querySelectorAll<HTMLButtonElement>('.tl-templates .tl-sites-wall [data-testid^="template-"]')];
  expect(host.querySelector('section')!.getAttribute('aria-label')).toBe('Templates');
  expect(cards()).toHaveLength(12);
  expect(cards()[0]!.querySelector('img')!.getAttribute('src')).toBe('islx-media://template/page-0/card.jpg');
  // One page runs at a time: none until a card is pressed.
  expect(host.querySelector('.tl-templates iframe')).toBeNull();
  await press('[data-testid="template-page-2"]');
  const frame = host.querySelector('.tl-templates iframe')!;
  expect(frame.getAttribute('src')).toBe('islx-media://template/page-2/index.html');
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts');

  createStarter.mockResolvedValueOnce(null);
  await press('[data-testid="use-template"]');
  expect(openProject).not.toHaveBeenCalled();
  expect(host.querySelector('.tl-templates iframe')).not.toBeNull();

  createStarter.mockRejectedValueOnce(new Error('Choose another folder'));
  await press('[data-testid="use-template"]');
  expect(toast.mock.calls.at(-1)![0]).toContain('Choose another folder');

  createStarter.mockResolvedValueOnce({ root: '/tmp/page-2', draft: 'Read README.md' });
  openProject.mockResolvedValueOnce(true);
  await press('[data-testid="use-template"]');
  expect(createStarter).toHaveBeenLastCalledWith('page-2', undefined, 'landing');
  expect(openProject).toHaveBeenCalledWith('/tmp/page-2');
  expect(draft).toHaveBeenCalledWith('Read README.md');
  await press('[data-testid="tools-tab-tools"]');
  expect(host.querySelector('.tl-templates')).toBeNull();
});
