/**
 * Test app, one run: start the open project with the app runner (electron/workspace-preview.ts), open its pages in the
 * hidden browser (app-test-browser.ts), and stop the project again if this run started it. No model takes part.
 */
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { APP_TEST_LIMITS, reportText, summarize, verdictOf, type AppTestOutcome, type AppTestPlan, type AppTestReport } from '../shared/app-test.js';
import { crawl, type CrawlResult, type PageDriver } from './app-test-crawl.js';
import type { AskUser } from './workspace-hooks.js';
import type { registerWorkspacePreview } from './workspace-preview.js';

export type AppRunner = Pick<ReturnType<typeof registerWorkspacePreview>, 'prepare' | 'start' | 'state' | 'stop'>;

export interface AppTesterDeps {
  readonly app: AppRunner;
  readonly openBrowser: (origin: string) => Promise<PageDriver & { close(): Promise<void> }>;
  readonly now?: () => number;
  readonly wait?: (ms: number) => Promise<void>;
  /** The HTTP status `url` answers with now, or null when nothing answers. */
  readonly answers?: (url: string) => Promise<number | null>;
}

const MAX_ROUTES = 40;
const isDir = (path: string) => { try { return statSync(path).isDirectory(); } catch { return false; } };

/** Static routes from a Next app/pages router (no dynamic segments, no API routes), '/' first. */
export function routesOf(dir: string): string[] {
  const out = new Set<string>();
  const walk = (base: string, prefix: string, mode: 'app' | 'pages', depth: number) => {
    if (depth > 6 || out.size >= MAX_ROUTES) return;
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(base, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const name = e.name;
      if (name.startsWith('.') || name.startsWith('_') || name === 'api' || name === 'node_modules' || name.startsWith('@')) continue;
      if (e.isDirectory()) {
        if (name.startsWith('[')) continue; // dynamic: no URL to visit without data
        const seg = name.startsWith('(') && name.endsWith(')') ? '' : `/${name}`;
        walk(join(base, name), prefix + seg, mode, depth + 1);
      } else if (e.isFile()) {
        if (mode === 'app' && /^page\.(tsx?|jsx?|mdx?)$/.test(name)) out.add(prefix || '/');
        else if (mode === 'pages' && /^index\.(tsx?|jsx?|mdx?)$/.test(name)) out.add(prefix || '/');
        else if (mode === 'pages' && /\.(tsx?|jsx?|mdx?)$/.test(name) && !name.startsWith('[') && !/\.(test|spec|d)\./.test(name)) out.add(`${prefix}/${name.replace(/\.(tsx?|jsx?|mdx?)$/, '')}`);
      }
    }
  };
  for (const d of ['src/app', 'app']) if (isDir(join(dir, d))) walk(join(dir, d), '', 'app', 0);
  for (const d of ['src/pages', 'pages']) if (isDir(join(dir, d))) walk(join(dir, d), '', 'pages', 0);
  const list = [...out].slice(0, MAX_ROUTES).sort((a, b) => (a === '/' ? -1 : b === '/' ? 1 : a.localeCompare(b)));
  return list.length ? list : ['/'];
}

const answersNow = async (url: string): Promise<number | null> => {
  try { return (await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(2500) })).status; } catch { return null; }
};
/** An app that keeps answering its first page with a server error for this long is up, and broken. */
const BROKEN_MS = 8_000;
/** The runner keeps looking this long for an address in what a server prints that it does not know as a website. */
const NO_PAGE_MS = 16_000;

export function createAppTester({ app, openBrowser, now = Date.now, wait = (ms) => new Promise((r) => setTimeout(r, ms)), answers = answersNow }: AppTesterDeps) {
  const running = new Map<string, AbortController>();
  const reports = new Map<string, AppTestReport>();
  /** Commands the user let run, until the app quits. */
  const allowed = new Set<string>();
  const key = (root: string, command: string) => JSON.stringify([root, command]);

  /** Where the app answers, or why it does not. */
  const untilUp = async (root: string, signal: AbortSignal, onStep: (step: string) => void): Promise<{ url: string } | { error: string }> => {
    const deadline = now() + APP_TEST_LIMITS.startMs;
    let brokenSince: number | null = null;
    let quietSince: number | null = null;
    let said = '';
    while (!signal.aborted) {
      const s = app.state(root);
      if (s.phase === 'running') {
        if (s.url) return { url: s.url };
        quietSince ??= now();
        if (now() - quietSince >= NO_PAGE_MS) return { error: 'This app has no web page to open' };
        await wait(500);
        continue;
      }
      if (s.phase === 'failed' || s.phase === 'stopped' || s.phase === 'unsupported') return { error: s.error ?? 'It stopped before it answered' };
      const step = s.phase === 'installing' ? 'Installing what the app needs' : 'Starting the app';
      if (step !== said) onStep(said = step);
      if (now() > deadline) return { error: 'It did not start in time' };
      // The runner calls an app up once its first page works. One that answers with an error still has pages to report.
      if (s.phase === 'starting' && s.url && ((await answers(s.url)) ?? 0) >= 500) {
        brokenSince ??= now();
        if (now() - brokenSince >= BROKEN_MS) return { url: s.url };
      } else brokenSince = null;
      await wait(500);
    }
    return { error: 'Stopped' };
  };

  return {
    /** What a run would start. Runs nothing. */
    plan(root: string): AppTestPlan {
      const s = app.prepare(root);
      if (!s.plan) throw new Error(s.error ?? 'No runnable project was found in this folder.');
      return { label: s.plan.label, command: s.plan.commandDisplay, running: s.phase === 'running' };
    },

    /** `command` is the one the user was shown: a project that would run another one now is not started. */
    async run(root: string, { command, signal, onStep = () => undefined }: { readonly command: string; readonly signal?: AbortSignal; readonly onStep?: (step: string) => void }): Promise<AppTestReport> {
      if (running.has(root)) throw new Error('This project is already being tested.');
      const before = app.prepare(root);
      if (!before.plan) throw new Error(before.error ?? 'No runnable project was found in this folder.');
      if (before.plan.commandDisplay !== command) throw new Error('The command that starts this project has changed. Look at it again, then test.');
      const plan = before.plan;
      const stop = new AbortController();
      const abort = () => stop.abort();
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) stop.abort();
      running.set(root, stop);
      // Someone else's run is left as it is; what this run starts, it stops.
      const ours = !['detecting', 'installing', 'starting', 'running'].includes(before.phase);
      let browser: Awaited<ReturnType<typeof openBrowser>> | undefined;
      let url: string | null = null;
      let error: string | null = null;
      let found: CrawlResult | undefined;
      try {
        onStep('Starting the app');
        if (ours) await app.start(root);
        const up = await untilUp(root, stop.signal, onStep);
        if ('error' in up) error = up.error;
        else {
          url = up.url;
          onStep('Opening its pages');
          browser = await openBrowser(new URL(url).origin);
          found = await crawl({
            start: url,
            seeds: plan.framework === 'next' ? routesOf(plan.cwd) : [],
            driver: browser,
            maxPages: APP_TEST_LIMITS.maxPages,
            pageTimeoutMs: APP_TEST_LIMITS.pageMs,
            deadline: now() + APP_TEST_LIMITS.crawlMs,
            signal: stop.signal,
            now,
            log: onStep,
            onPage: (_page, visit) => (visit.screenshot ? `data:image/jpeg;base64,${Buffer.from(visit.screenshot).toString('base64')}` : null),
          });
        }
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
      } finally {
        signal?.removeEventListener('abort', abort);
        await browser?.close().catch(() => undefined);
        if (ours) app.stop(root);
        running.delete(root);
      }
      const outcome: AppTestOutcome = stop.signal.aborted ? 'cancelled' : error !== null ? 'failed' : found?.timedOut ? 'timed-out' : 'done';
      const pages = found?.pages ?? [];
      const brokenLinks = found?.brokenLinks ?? [];
      const report: AppTestReport = {
        root, label: plan.label, command, url, at: now(), outcome, error, pages, brokenLinks,
        notVisited: found?.notVisited ?? 0,
        skippedActions: found?.skippedActions ?? [],
        verdict: verdictOf(summarize(pages, brokenLinks), outcome, error),
        logTail: app.state(root).log.slice(-40),
      };
      if (outcome !== 'cancelled') reports.set(root, report);
      return report;
    },

    /** True when a test of this project was running. */
    cancel(root: string): boolean {
      const mine = running.get(root);
      mine?.abort();
      return Boolean(mine);
    },
    allow: (root: string, command: string): void => { allowed.add(key(root, command)); },
    isAllowed: (root: string, command: string): boolean => allowed.has(key(root, command)),
    last: (root: string): AppTestReport | null => reports.get(root) ?? null,
  };
}

export type AppTester = ReturnType<typeof createAppTester>;

/** Some agents give up on a tool after a minute; a test that nobody asks about any more ends. */
const ANSWER_MS = 45_000;
const FORGOTTEN_MS = 60_000;

/**
 * islx_test_app: the same test for an agent in a chat. The user allows a command once; a run from the Test app button
 * counts as that. A test can take longer than an agent waits, so it goes on while the agent asks again.
 */
export function chatAppTests(tester: AppTester, ask: AskUser, answerMs = ANSWER_MS) {
  const going = new Map<string, { step: string; readonly done: Promise<string>; readonly stop: AbortController; forget?: ReturnType<typeof setTimeout> }>();
  const start = (root: string) => {
    const stop = new AbortController();
    const mine = { step: 'Waiting for the user to allow it', stop, done: Promise.resolve('') } as { step: string; done: Promise<string>; stop: AbortController; forget?: ReturnType<typeof setTimeout> };
    mine.done = (async () => {
      const plan = tester.plan(root);
      if (!tester.isAllowed(root, plan.command)) {
        const { response } = await ask({
          type: 'warning',
          message: `Let Agent SKIM1.0 run ${plan.label} and test it?`,
          detail: `Folder: ${root}\nCommand: ${plan.command}\n\nThis runs the code of the project on this Mac, with what agents wrote in it, and installs what it needs. SkimpCode then opens its pages in a hidden browser. It never clicks or types there.`,
          buttons: ['Allow', 'Cancel'],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
        });
        if (response !== 0) return 'The user has not allowed SkimpCode to run this app. Go on without it, and say that the app was not tested.';
        tester.allow(root, plan.command);
      }
      stop.signal.throwIfAborted();
      return reportText(await tester.run(root, { command: plan.command, signal: stop.signal, onStep: (step) => { mine.step = step; } }));
    })();
    mine.done.catch(() => undefined).finally(() => clearTimeout(mine.forget));
    return mine;
  };
  /** `agent` aborts when the one that asked is gone. */
  return async (root: string, agent: AbortSignal): Promise<string> => {
    const mine = going.get(root) ?? start(root);
    going.set(root, mine);
    clearTimeout(mine.forget);
    const end = () => { mine.stop.abort(); going.delete(root); };
    agent.addEventListener('abort', end, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = await Promise.race([mine.done.then(() => true, () => true), new Promise<false>((r) => { timer = setTimeout(() => r(false), answerMs); })]);
    clearTimeout(timer);
    agent.removeEventListener('abort', end);
    if (!done) {
      mine.forget = setTimeout(end, FORGOTTEN_MS);
      return `Not done yet (${mine.step}). Call islx_test_app again to keep waiting.`;
    }
    going.delete(root);
    return mine.done;
  };
}
