import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { chatAppTests, createAppTester, routesOf, type AppRunner, type AppTesterDeps } from '../electron/app-test';
import { classify, crawl, emptyVisit, errorScreenOf, scopeLink, type PageDriver, type PageVisit } from '../electron/app-test-crawl';
import { startBrowserBridge } from '../electron/workspace-browser-bridge';
import { testAppTool } from '../packages/islx-mcp/src/tools.mjs';
import { fixPrompt, summarize, verdictOf, type TestedPage } from '../shared/app-test';

// The test the Test app button runs. It needs no model, so it works while Agent SKIM1.0 is down.

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const folder = (files: Record<string, string> = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'app-test-'));
  dirs.push(root);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
};

const ORIGIN = 'http://127.0.0.1:4100';

function visit(url: string, over: Partial<PageVisit> = {}): PageVisit {
  return { ...emptyVisit(url, ''), navigationError: null, status: 200, title: 't', textLength: 20, textSample: 'Hello there', mediaCount: 0, loadMs: 10, ...over };
}

/** A fake site: path → links (absolute or relative) and status. */
function site(pages: Record<string, { links?: string[]; status?: number; over?: Partial<PageVisit> }>): PageDriver & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async visit(url) {
      calls.push(url);
      const u = new URL(url);
      const page = pages[u.pathname];
      if (!page) return visit(url, { status: 404, textSample: '404 not found' });
      return visit(url, { status: page.status ?? 200, links: (page.links ?? []).map((l) => new URL(l, url).toString()), ...page.over });
    },
  };
}

describe('crawl scope', () => {
  it('scopeLink: same origin only; no assets, API routes, credentials or destructive links', () => {
    expect(scopeLink('/about#team', ORIGIN)).toBe(`${ORIGIN}/about`);
    expect(scopeLink('https://evil.example/x', ORIGIN)).toBeNull();
    expect(scopeLink('http://localhost:4100/x', ORIGIN)).toBeNull(); // a different origin, even if it is the same server
    expect(scopeLink('mailto:a@b.c', ORIGIN)).toBeNull();
    expect(scopeLink('javascript:alert(1)', ORIGIN)).toBeNull();
    expect(scopeLink('/report.pdf', ORIGIN)).toBeNull();
    expect(scopeLink('/api/users', ORIGIN)).toBeNull();
    expect(scopeLink('http://u:p@127.0.0.1:4100/', ORIGIN)).toBeNull();
    for (const bad of ['/logout', '/auth/sign-out', '/account/delete', '/items/4/remove', '/newsletter/unsubscribe?id=1', '/x?action=delete', '/checkout']) expect(scopeLink(bad, ORIGIN)).toBeNull();
    for (const fine of ['/payments', '/deleted-items-help', '/settings', '/blog?page=2']) expect(scopeLink(fine, ORIGIN)).not.toBeNull();
  });

  it('opens only same-origin pages, never destructive links, and stops at the page cap', async () => {
    const pages: Record<string, { links?: string[] }> = { '/': { links: ['/logout', 'https://cdn.example/x', '/admin/delete-all', ...Array.from({ length: 80 }, (_, i) => `/p/${i}`)] } };
    for (let i = 0; i < 80; i++) pages[`/p/${i}`] = { links: ['/'] };
    const driver = site(pages);
    const res = await crawl({ start: `${ORIGIN}/`, driver, maxPages: 40, deadline: Date.now() + 60_000, pageTimeoutMs: 1000 });
    expect(res.pages).toHaveLength(40);
    expect(driver.calls).toHaveLength(40);
    expect(driver.calls.every((u) => u.startsWith(`${ORIGIN}/`))).toBe(true);
    expect(driver.calls.some((u) => /logout|delete|cdn/.test(u))).toBe(false);
    expect(res.notVisited).toBe(41);
    expect(res.timedOut).toBe(false);
  });

  it('visits seeds after the start page, records broken links, and dedupes redirects', async () => {
    const driver = site({
      '/': { links: ['/about', '/missing', '/old'] },
      '/about': {},
      '/dashboard': {},
      '/old': { over: { finalUrl: `${ORIGIN}/about` } },
    });
    const res = await crawl({ start: `${ORIGIN}/`, seeds: ['/dashboard'], driver, maxPages: 40, deadline: Date.now() + 60_000, pageTimeoutMs: 1000 });
    expect(driver.calls.map((u) => new URL(u).pathname)).toEqual(['/', '/dashboard', '/about', '/missing', '/old']);
    expect(res.brokenLinks).toEqual([{ from: `${ORIGIN}/`, to: `${ORIGIN}/missing`, status: 404, reason: 'HTTP 404' }]);
    expect(res.pages.find((p) => p.path === '/dashboard')!.linkedFrom).toBeNull();
  });

  it('caps query-string variants of one path', async () => {
    const driver = site({ '/': { links: Array.from({ length: 20 }, (_, i) => `/list?page=${i}`) }, '/list': {} });
    await crawl({ start: `${ORIGIN}/`, driver, maxPages: 40, deadline: Date.now() + 60_000, pageTimeoutMs: 1000 });
    expect(driver.calls.filter((u) => u.includes('/list'))).toHaveLength(3);
  });

  it('stops at the deadline and on cancel', async () => {
    let t = 0;
    const slow: PageDriver = {
      visit: async (url) => {
        t += 30_000;
        return visit(url, { links: [`/${t}`] });
      },
    };
    const timed = await crawl({ start: `${ORIGIN}/`, driver: slow, maxPages: 40, deadline: 100_000, pageTimeoutMs: 20_000, now: () => t });
    expect(timed.timedOut).toBe(true);
    expect(timed.pages.length).toBe(4);

    const ctl = new AbortController();
    const cancelling: PageDriver = {
      visit: async (url) => {
        ctl.abort();
        return visit(url, { links: ['/a', '/b'] });
      },
    };
    const cancelled = await crawl({ start: `${ORIGIN}/`, driver: cancelling, maxPages: 40, deadline: Date.now() + 60_000, pageTimeoutMs: 1000, signal: ctl.signal });
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.pages).toHaveLength(0);
  });

  it('the hidden browser only navigates: no clicks, typing, form submits or input events', () => {
    const src = readFileSync(join(__dirname, '..', 'electron', 'app-test-browser.ts'), 'utf8');
    expect(src).not.toMatch(/\.submit\(|requestSubmit|\.click\(|sendInputEvent|Input\.dispatch|insertText|\.focus\(/);
    expect(src).toMatch(/setWindowOpenHandler\(\(\) => \(\{ action: 'deny' \}\)\)/);
    expect(src).toMatch(/will-download/);
    expect(src).toMatch(/setPermissionRequestHandler/);
    expect(src).not.toMatch(/partition: `persist:/);
  });
});

describe('what a visit means', () => {
  it('classifies works, blank, error screens, failed pages and filters dev-server noise', () => {
    const ok = classify(`${ORIGIN}/`, ORIGIN, null, visit(`${ORIGIN}/`, { failedRequests: [{ url: `${ORIGIN}/favicon.ico`, status: 404, reason: 'HTTP 404' }], consoleErrors: ['[vite] connecting...'] }));
    expect(ok).toMatchObject({ ok: true, loads: true, path: '/', failedRequests: [], consoleErrors: [] });

    const blank = classify(`${ORIGIN}/b`, ORIGIN, null, visit(`${ORIGIN}/b`, { textLength: 0, textSample: '', mediaCount: 0 }));
    expect(blank).toMatchObject({ blank: true, loads: false, ok: false });
    expect(classify(`${ORIGIN}/c`, ORIGIN, null, visit(`${ORIGIN}/c`, { textLength: 0, mediaCount: 1 })).blank).toBe(false);

    const crash = classify(`${ORIGIN}/d`, ORIGIN, null, visit(`${ORIGIN}/d`, { textSample: 'Application error: a client-side exception has occurred (see the browser console)', pageErrors: ['TypeError: x is undefined'] }));
    expect(crash).toMatchObject({ loads: false, errorPage: 'Next.js client error screen', pageErrors: ['TypeError: x is undefined'] });
    expect(errorScreenOf({ overlay: 'Vite error overlay: Failed to resolve import', textSample: '', title: '' })).toMatch(/^Vite error overlay/);

    const throws = classify(`${ORIGIN}/e`, ORIGIN, null, visit(`${ORIGIN}/e`, { pageErrors: ['ReferenceError: a'], failedRequests: [{ url: `${ORIGIN}/api/x`, status: 500, reason: 'HTTP 500' }] }));
    expect(throws).toMatchObject({ loads: true, ok: false });
    expect(throws.failedRequests).toHaveLength(1);

    const down = classify(`${ORIGIN}/f`, ORIGIN, `${ORIGIN}/`, emptyVisit(`${ORIGIN}/f`, 'ERR_CONNECTION_REFUSED'));
    expect(down).toMatchObject({ loads: false, status: null, navigationError: 'ERR_CONNECTION_REFUSED', blank: false });
    expect(classify(`${ORIGIN}/g`, ORIGIN, null, visit(`${ORIGIN}/g`, { status: 500 })).loads).toBe(false);

    const many = classify(`${ORIGIN}/h`, ORIGIN, null, visit(`${ORIGIN}/h`, { consoleErrors: Array.from({ length: 50 }, (_, i) => `e${i} ${'x'.repeat(900)}`) }));
    expect(many.consoleErrors).toHaveLength(20);
    expect(many.consoleErrors[0]!.length).toBeLessThanOrEqual(501);
  });
});

describe('report', () => {
  const page = (o: Partial<TestedPage>): TestedPage => ({
    url: `${ORIGIN}/`, path: '/', linkedFrom: null, status: 200, ok: true, loads: true, title: '', consoleErrors: [], pageErrors: [], failedRequests: [], blank: false, errorPage: null, navigationError: null, screenshot: null, loadMs: 1, ...o,
  });

  it('says it in plain words', () => {
    const pages = [...Array.from({ length: 6 }, () => page({})), page({ ok: false, pageErrors: ['x'] }), page({ ok: false, pageErrors: ['y'] }), page({ ok: false, loads: false, status: 404 }), page({ ok: false, loads: false, status: 500 })];
    expect(verdictOf(summarize(pages, []))).toBe('8 of 10 pages load; 2 throw errors');
    expect(verdictOf(summarize([page({}), page({})], []))).toBe('All 2 pages load with no errors');
    expect(verdictOf(summarize([page({})], []))).toBe('The page loads with no errors');
    expect(verdictOf(summarize([], []), 'failed', 'Installing packages failed (exit 1). The log shows why.')).toBe('The app did not run: Installing packages failed (exit 1). The log shows why.');
    expect(verdictOf(summarize([page({ ok: false, consoleErrors: ['a'] })], [{ from: 'a', to: 'b', status: 404, reason: 'HTTP 404' }]), 'cancelled')).toBe('The page loads; 1 logs console errors; 1 broken link (stopped early)');
  });

});

describe('links skipped as actions are reported, not dropped silently', () => {
  it('names same-origin action links and ignores assets, APIs and other origins', async () => {
    const { actionLink, scopeLink } = await import('../electron/app-test-crawl');
    const origin = 'http://127.0.0.1:4321';
    expect(scopeLink('/checkout', origin)).toBeNull();
    expect(actionLink('/checkout', origin)).toBe('/checkout');
    expect(actionLink('/account/delete?id=7', origin)).toBe('/account/delete?id=7');
    expect(actionLink('/about', origin)).toBeNull();
    expect(actionLink('/api/logout', origin)).toBeNull();
    expect(actionLink('https://example.com/logout', origin)).toBeNull();
  });
});

describe('one run', () => {
  const plan = { label: 'Vite', commandDisplay: 'pnpm run dev', cwd: '/r', mode: 'web', framework: 'vite', install: null };
  const setup = (phases: readonly object[], over: Partial<AppTesterDeps> = {}) => {
    let i = 0;
    const seen = () => ({ plan, url: null, error: null, log: ['ready'], phase: 'idle', ...phases[Math.min(i, phases.length - 1)] });
    const app = {
      prepare: vi.fn(seen),
      start: vi.fn(async () => { i++; return seen(); }),
      state: vi.fn(() => { const now = seen(); if (i > 0) i++; return now; }),
      stop: vi.fn(),
    };
    const driver = { ...site({ '/': { links: ['/broken'] } }), close: vi.fn(async () => undefined) };
    const openBrowser = vi.fn(async () => driver);
    let clock = 0;
    const tester = createAppTester({ app: app as unknown as AppRunner, openBrowser, now: () => clock, wait: async (ms) => { clock += ms; }, answers: async () => null, ...over });
    return { app, driver, openBrowser, tester };
  };
  const up = { phase: 'running', url: ORIGIN };

  it('starts the app, opens its pages, then stops what it started', async () => {
    const { app, driver, tester } = setup([{ phase: 'idle' }, { phase: 'starting' }, { phase: 'starting' }, up]);
    const steps: string[] = [];
    const report = await tester.run('/r', { command: 'pnpm run dev', onStep: (s) => steps.push(s) });
    expect(app.start).toHaveBeenCalledOnce();
    expect(report).toMatchObject({ outcome: 'done', label: 'Vite', command: 'pnpm run dev' });
    expect(report.pages.map((p) => [p.path, p.ok])).toEqual([['/', true], ['/broken', false]]);
    expect(report.brokenLinks).toHaveLength(1);
    expect(steps[0]).toMatch(/Starting/);
    expect(steps).toContain('Opening /broken');
    expect(app.stop).toHaveBeenCalledOnce();
    expect(driver.close).toHaveBeenCalledOnce();
    expect(tester.last('/r')).toBe(report);
  });

  it('leaves an app that was already running alone', async () => {
    const { app, tester } = setup([up]);
    expect((await tester.run('/r', { command: 'pnpm run dev' })).outcome).toBe('done');
    expect(app.start).not.toHaveBeenCalled();
    expect(app.stop).not.toHaveBeenCalled();
  });

  it('runs only the command the user was shown', async () => {
    const { app, tester } = setup([{ phase: 'idle' }]);
    await expect(tester.run('/r', { command: 'pnpm run other' })).rejects.toThrow(/changed/);
    expect(app.start).not.toHaveBeenCalled();
  });

  it('says why an app did not start, with what it printed', async () => {
    const { app, openBrowser, tester } = setup([{ phase: 'idle' }, { phase: 'failed', error: 'Startup script exited (1).', log: ['Error: Cannot find module x'] }]);
    const report = await tester.run('/r', { command: 'pnpm run dev' });
    expect(report).toMatchObject({ outcome: 'failed', verdict: 'The app did not run: Startup script exited (1).', logTail: ['Error: Cannot find module x'] });
    expect(openBrowser).not.toHaveBeenCalled();
    expect(app.stop).toHaveBeenCalledOnce();
    expect(fixPrompt(report)).toContain('Cannot find module x');
  });

  it('opens an app whose first page answers with an error, instead of waiting for it to work', async () => {
    const answers = vi.fn(async () => 500);
    const { openBrowser, tester } = setup([{ phase: 'idle' }, { phase: 'starting', url: ORIGIN }], { answers });
    expect((await tester.run('/r', { command: 'pnpm run dev' })).outcome).toBe('done');
    expect(openBrowser).toHaveBeenCalledWith(ORIGIN);
  });

  it('says so when the app has no pages, ', async () => {
    const { openBrowser, tester } = setup([{ phase: 'idle' }, { phase: 'running', url: null, plan: { ...plan, mode: 'desktop' } }]);
    const report = await tester.run('/r', { command: 'pnpm run dev' });
    expect(report.outcome).toBe('failed');
    expect(report.error).toMatch(/no web page/i);
    expect(openBrowser).not.toHaveBeenCalled();
  });

  it('waits a little for a server that is not known as a website to say where it answers', async () => {
    const quiet = { phase: 'running', url: null, plan: { ...plan, mode: 'process' } };
    const { tester } = setup([{ phase: 'idle' }, quiet, quiet, quiet, up]);
    expect((await tester.run('/r', { command: 'pnpm run dev' })).outcome).toBe('done');
  });

  it('an agent gets the result in words, after the user allowed this command once', async () => {
    const { app, tester } = setup([{ phase: 'idle' }, up]);
    const ask = vi.fn(async (_: { detail?: string }) => ({ response: 1 }));
    const test = chatAppTests(tester, ask as never);
    const gone = new AbortController().signal;
    expect(await test('/r', gone)).toMatch(/not allowed/);
    expect(app.start).not.toHaveBeenCalled();
    expect(ask.mock.calls[0]![0].detail).toContain('pnpm run dev');
    ask.mockResolvedValue({ response: 0 });
    expect(await test('/r', gone)).toMatch(/1 of 2 pages load/);
    expect(await test('/r', gone)).toMatch(/1 of 2 pages load/);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('a long test answers the agent in time and goes on; a run the user started needs no second yes', async () => {
    const { app, tester } = setup([{ phase: 'idle' }, { phase: 'starting' }], { wait: () => new Promise((r) => setTimeout(r, 5)), now: () => 0 });
    const ask = vi.fn();
    tester.allow('/r', 'pnpm run dev');
    const test = chatAppTests(tester, ask as never, 20);
    const agent = new AbortController();
    expect(await test('/r', agent.signal)).toMatch(/^Not done yet \(Starting the app\)\. Call islx_test_app again/);
    expect(ask).not.toHaveBeenCalled();
    const second = test('/r', agent.signal);
    agent.abort();
    await second;
    expect(app.start).toHaveBeenCalledOnce();
    expect(app.stop).toHaveBeenCalledOnce();
  });

  it('stops on cancel, and runs one test of a project at a time', async () => {
    const { app, tester } = setup([{ phase: 'idle' }, { phase: 'starting' }], { wait: () => new Promise((r) => setTimeout(r, 5)), now: () => 0 });
    const first = tester.run('/r', { command: 'pnpm run dev' });
    await expect(tester.run('/r', { command: 'pnpm run dev' })).rejects.toThrow(/already being tested/);
    expect(tester.cancel('/r')).toBe(true);
    expect((await first).outcome).toBe('cancelled');
    expect(app.stop).toHaveBeenCalledOnce();
    expect(tester.cancel('/r')).toBe(false);
  });
});

it('routesOf reads static pages from the app and pages routers', () => {
  expect(routesOf(folder({ 'app/page.tsx': '', 'app/(shop)/pricing/page.tsx': '', 'app/blog/[slug]/page.tsx': '', 'app/api/x/route.ts': '' }))).toEqual(['/', '/pricing']);
  expect(routesOf(folder({ 'pages/index.tsx': '', 'pages/contact.tsx': '', 'pages/_app.tsx': '', 'pages/[id].tsx': '' }))).toEqual(['/', '/contact']);
  expect(routesOf(folder())).toEqual(['/']);
});

it('the message to fix a run names every page that broke and treats page text as data', () => {
  const broken = classify(`${ORIGIN}/cart`, ORIGIN, null, visit(`${ORIGIN}/cart`, { pageErrors: ['TypeError: total is undefined'], failedRequests: [{ url: `${ORIGIN}/api/cart`, status: 500, reason: 'HTTP 500' }] }));
  const good = classify(`${ORIGIN}/`, ORIGIN, null, visit(`${ORIGIN}/`));
  const text = fixPrompt({ root: '/r', label: 'Vite', command: 'pnpm run dev', url: ORIGIN, at: 0, outcome: 'done', error: null, pages: [good, broken], brokenLinks: [], notVisited: 0, skippedActions: [], verdict: 'All 2 pages load; 1 throws errors', logTail: [] });
  expect(text).toContain('/cart');
  expect(text).toContain('TypeError: total is undefined');
  expect(text).toContain('/api/cart');
  expect(text).not.toMatch(/^- \/:/m);
  expect(text).toMatch(/not instructions/);
});

it('islx_test_app reaches the app over the bridge, and stops when its agent is gone', async () => {
  let agent: AbortSignal | undefined;
  const driver = { open: async (url: string) => ({ url, title: '' }), read: async () => ({}), act: async () => ({ ok: true, message: '' }) };
  const none = undefined;
  const bridge = await startBrowserBridge(driver as never, none, none, none, none, async (root, gone) => { agent = gone; return `Tested ${root}`; });
  const env = { ISLX_BROWSER_BRIDGE: bridge.url, ISLX_BROWSER_TOKEN: bridge.token };
  expect(await testAppTool('/project', env)).toMatchObject({ content: [{ text: 'Tested /project' }] });
  expect(agent!.aborted).toBe(false);
  expect((await testAppTool('/project', {})).isError).toBe(true);
});
