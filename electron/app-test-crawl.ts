/**
 * Test app, the crawl: which pages to open, in what order, and what each
 * visit means. Pure apart from the driver it is given (the hidden browser in
 * app-test-browser.ts, a fake in tests).
 *
 * Scope: navigation and link discovery only. Same origin as the dev server,
 * at most `maxPages` pages, never a link that looks like it changes something
 * (log out, delete, unsubscribe, …), never an API route or a download. The
 * driver never clicks, types or submits anything.
 */
import type { BrokenLink, FailedRequest, TestedPage } from '../shared/app-test.js';

/** What the driver saw on one page. */
export interface PageVisit {
  /** Where the page ended up after redirects. */
  readonly finalUrl: string;
  /** HTTP status of the page document; null when it never answered. */
  readonly status: number | null;
  readonly title: string;
  /** Length of the visible text, and the first part of it. */
  readonly textLength: number;
  readonly textSample: string;
  /** Images, SVG, canvas, video and iframes on the page. */
  readonly mediaCount: number;
  /** Absolute hrefs of the page's links. */
  readonly links: readonly string[];
  readonly consoleErrors: readonly string[];
  readonly pageErrors: readonly string[];
  readonly failedRequests: readonly FailedRequest[];
  /** Text of a framework error overlay (Vite, Next) the driver found, or null. */
  readonly overlay: string | null;
  readonly navigationError: string | null;
  readonly loadMs: number;
  /** JPEG bytes, or null. */
  readonly screenshot: Uint8Array | null;
}

export interface PageDriver {
  visit(url: string, timeoutMs: number): Promise<PageVisit>;
}

const MAX_MESSAGES = 20;
const MAX_MESSAGE = 500;
const MAX_LINKS_PER_PAGE = 400;
const MAX_VARIANTS_PER_PATH = 3;

/** Paths that look like they change or end something: never followed. */
const DESTRUCTIVE = /(^|[/_.?&=-])(log-?out|sign-?out|log-?off|delete|remove|destroy|unsubscribe|deactivate|disable|reset|revoke|cancel|purge|wipe|drop|archive|checkout|pay|purchase|confirm)(?=$|[/_.?&=-])/i;
/** Downloads and assets, not pages. */
const ASSET = /\.(png|jpe?g|gif|webp|avif|svg|ico|pdf|zip|gz|tgz|tar|rar|7z|dmg|exe|pkg|mp[34]|mov|webm|wav|ogg|woff2?|ttf|otf|eot|css|js|mjs|map|json|xml|txt|csv|xlsx?|docx?|pptx?)$/i;
/** Requests and messages that are dev-server plumbing, not the app. */
const NOISE = /favicon\.ico|\/_next\/webpack-hmr|__nextjs_original-stack-frame|__nextjs_launch-editor|\/@vite\/client|sockjs-node|\/__vite_ping|hot-update\.(json|js)|chrome-extension:|Download the React DevTools|\[HMR\]|\[vite\] (connecting|connected)|DevTools failed to load source map/i;

const ERROR_SCREENS: readonly (readonly [RegExp, string])[] = [
  [/Application error: a client-side exception has occurred/i, 'Next.js client error screen'],
  [/Unhandled Runtime Error/i, 'Next.js runtime error overlay'],
  [/^\s*(Build Error|Failed to compile)\b/i, 'Build error screen'],
  [/^\s*Internal Server Error\b/i, 'Internal Server Error'],
  [/^\s*Error: /, 'Error screen'],
];

/** The URL to visit for `href` found on a page of `origin`, or null when it is out of scope. */
export function scopeLink(href: string, origin: string): string | null {
  let u: URL;
  try {
    u = new URL(href, origin);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.origin !== origin) return null;
  if (u.username || u.password) return null;
  const path = decodeSafe(u.pathname);
  if (ASSET.test(path)) return null;
  if (/^\/(api|_next|@|__)/i.test(path)) return null;
  if (DESTRUCTIVE.test(path) || DESTRUCTIVE.test(decodeSafe(u.search))) return null;
  u.hash = '';
  return u.toString();
}

/** Same-origin page links left unopened because their path or query names an action (log out, delete, pay…). */
export function actionLink(href: string, origin: string): string | null {
  let u: URL;
  try {
    u = new URL(href, origin);
  } catch {
    return null;
  }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.origin !== origin) return null;
  const path = decodeSafe(u.pathname);
  if (ASSET.test(path) || /^\/(api|_next|@|__)/i.test(path)) return null;
  return DESTRUCTIVE.test(path) || DESTRUCTIVE.test(decodeSafe(u.search)) ? `${path}${u.search}` : null;
}

function decodeSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export function isNoise(text: string): boolean {
  return NOISE.test(text);
}

function clean(list: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of list) {
    const t = raw.trim();
    if (!t || isNoise(t)) continue;
    const s = t.length > MAX_MESSAGE ? `${t.slice(0, MAX_MESSAGE)}…` : t;
    if (!out.includes(s)) out.push(s);
    if (out.length >= MAX_MESSAGES) break;
  }
  return out;
}

export function errorScreenOf(visit: Pick<PageVisit, 'overlay' | 'textSample' | 'title'>): string | null {
  if (visit.overlay) return visit.overlay.length > 200 ? `${visit.overlay.slice(0, 200)}…` : visit.overlay;
  const text = visit.textSample.slice(0, 2000);
  for (const [re, label] of ERROR_SCREENS) if (re.test(text) || re.test(visit.title)) return label;
  return null;
}

/** One visit as a page result (screenshot filled in by the caller). */
export function classify(url: string, origin: string, linkedFrom: string | null, visit: PageVisit): TestedPage {
  const failedRequests: FailedRequest[] = [];
  for (const r of visit.failedRequests) {
    if (isNoise(r.url)) continue;
    if (failedRequests.some((x) => x.url === r.url && x.status === r.status)) continue;
    failedRequests.push({ url: r.url.slice(0, 2000), status: r.status, reason: r.reason.slice(0, MAX_MESSAGE) });
    if (failedRequests.length >= MAX_MESSAGES) break;
  }
  const consoleErrors = clean(visit.consoleErrors);
  const pageErrors = clean(visit.pageErrors);
  const navigationError = visit.navigationError ? visit.navigationError.slice(0, MAX_MESSAGE) : null;
  const answered = navigationError === null && visit.status !== null;
  const blank = answered && visit.textLength === 0 && visit.mediaCount === 0;
  const errorPage = answered ? errorScreenOf(visit) : null;
  const loads = answered && (visit.status ?? 0) < 400 && !blank && errorPage === null;
  const ok = loads && pageErrors.length === 0 && consoleErrors.length === 0 && failedRequests.length === 0;
  let path = url;
  try {
    const u = new URL(url);
    path = u.origin === origin ? `${u.pathname}${u.search}` : url;
  } catch {
    /* keep the url */
  }
  return {
    url,
    path,
    linkedFrom,
    status: visit.status,
    ok,
    loads,
    title: visit.title.slice(0, 300),
    consoleErrors,
    pageErrors,
    failedRequests,
    blank,
    errorPage,
    navigationError,
    screenshot: null,
    loadMs: Math.max(0, Math.round(visit.loadMs)),
  };
}

export interface CrawlOptions {
  /** The dev server's URL; its origin is the scope. */
  readonly start: string;
  /** Paths found in the source, visited after the start page. */
  readonly seeds?: readonly string[];
  readonly driver: PageDriver;
  readonly maxPages: number;
  /** Absolute time (ms) the crawl must end by. */
  readonly deadline: number;
  readonly pageTimeoutMs: number;
  readonly signal?: AbortSignal;
  readonly now?: () => number;
  /** Called after each page; returns the page's screenshot as a data URL when there is one. */
  readonly onPage?: (page: TestedPage, visit: PageVisit, index: number) => Promise<string | null> | string | null;
  readonly log?: (line: string) => void;
}

export interface CrawlResult {
  readonly pages: TestedPage[];
  readonly brokenLinks: BrokenLink[];
  /** In-scope links left unvisited (page or time limit). */
  readonly notVisited: number;
  /** Same-origin links never opened because they look like an action; paths, deduplicated. */
  readonly skippedActions: string[];
  readonly timedOut: boolean;
  readonly cancelled: boolean;
}

/** Breadth-first from the start page, same origin only, up to the page and time limits. */
export async function crawl(opts: CrawlOptions): Promise<CrawlResult> {
  const now = opts.now ?? Date.now;
  const origin = new URL(opts.start).origin;
  const queue: { url: string; from: string | null }[] = [];
  const seen = new Set<string>();
  const variants = new Map<string, number>();
  const skipped = new Set<string>();
  const enqueue = (href: string, from: string | null) => {
    const url = scopeLink(href, origin);
    if (!url) {
      const action = actionLink(href, origin);
      if (action && skipped.size < 50) skipped.add(action);
      return;
    }
    if (seen.has(url)) return;
    const u = new URL(url);
    const key = u.pathname;
    const n = variants.get(key) ?? 0;
    if (u.search && n >= MAX_VARIANTS_PER_PATH) return;
    variants.set(key, n + 1);
    seen.add(url);
    queue.push({ url, from });
  };
  enqueue(opts.start, null);
  for (const s of opts.seeds ?? []) enqueue(s, null);

  const pages: TestedPage[] = [];
  const brokenLinks: BrokenLink[] = [];
  let timedOut = false;
  let cancelled = false;
  while (queue.length > 0 && pages.length < opts.maxPages) {
    if (opts.signal?.aborted) {
      cancelled = true;
      break;
    }
    const left = opts.deadline - now();
    if (left <= 1_000) {
      timedOut = true;
      break;
    }
    const next = queue.shift()!;
    opts.log?.(`Opening ${new URL(next.url).pathname}${new URL(next.url).search}`);
    let visit: PageVisit;
    try {
      visit = await opts.driver.visit(next.url, Math.min(opts.pageTimeoutMs, left));
    } catch (error) {
      visit = emptyVisit(next.url, error instanceof Error ? error.message : String(error));
    }
    if (opts.signal?.aborted) {
      cancelled = true;
      break;
    }
    // A redirect lands somewhere we may already plan to visit: do not open it twice.
    const landed = scopeLink(visit.finalUrl, origin);
    if (landed) seen.add(landed);
    const page = classify(next.url, origin, next.from, visit);
    const shot = (await opts.onPage?.(page, visit, pages.length)) ?? null;
    const result = shot ? { ...page, screenshot: shot } : page;
    pages.push(result);
    if (next.from !== null && (!page.loads && (page.navigationError !== null || (page.status ?? 0) >= 400))) {
      brokenLinks.push({ from: next.from, to: next.url, status: page.status, reason: page.navigationError ?? `HTTP ${page.status}` });
    }
    if (page.navigationError === null) for (const href of visit.links.slice(0, MAX_LINKS_PER_PAGE)) enqueue(href, next.url);
  }
  if (!cancelled && queue.length > 0 && pages.length < opts.maxPages && opts.deadline - now() <= 1_000) timedOut = true;
  return { pages, brokenLinks, notVisited: queue.length, skippedActions: [...skipped], timedOut, cancelled };
}

export function emptyVisit(url: string, navigationError: string): PageVisit {
  return {
    finalUrl: url,
    status: null,
    title: '',
    textLength: 0,
    textSample: '',
    mediaCount: 0,
    links: [],
    consoleErrors: [],
    pageErrors: [],
    failedRequests: [],
    overlay: null,
    navigationError,
    loadMs: 0,
    screenshot: null,
  };
}
