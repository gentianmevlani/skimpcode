/**
 * Scan › Reality check › Run it for real ("Reality Mode"), ported from the
 * VibeCheck extension's RealityModeService without VS Code or the PRO-gated
 * CLI: find the repo's frontend apps, install, start the dev server on a free
 * loopback port, open its pages in a hidden browser and record what works.
 *
 * Runs only after the owner confirms a sheet that names the folder, the
 * install and dev commands, the network use and that the app's scripts run on
 * this Mac. One run per click: no auto-run, no re-runs, no watch.
 *
 * Types, channel names and pure helpers only (no Node imports): main
 * (electron/reality-run*.ts), the mock and the renderer share them.
 */

export const REALITY_RUN_CHANNELS = {
  realityRunPlan: 'hub:reality-run-plan',
  realityRunStart: 'hub:reality-run-start',
  realityRunCancel: 'hub:reality-run-cancel',
  realityRunLast: 'hub:reality-run-last',
} as const;

/** Where runs are kept, relative to the repo (the extension's `.vibecheck/reality/<runId>/`). */
export const REALITY_RUN_DIR = '.vibecheck/reality';
export const REALITY_RUN_REPORT_FILE = 'reality-run.json';
export const REALITY_RUN_SCHEMA = 1;

/** Hard limits. The confirm sheet states them. */
export const REALITY_LIMITS = {
  installMs: 10 * 60_000,
  bootMs: 90_000,
  crawlMs: 3 * 60_000,
  pageMs: 20_000,
  maxPages: 40,
} as const;

/** Shown in place of the port in a planned dev command: the port is picked when the run starts. */
export const PORT_PLACEHOLDER = '<free port>';

export type RealityPackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';

export interface RealityProject {
  /** Repo-relative, `/`-separated; '' for the repo root. */
  readonly dir: string;
  /** package.json name, or the folder name. */
  readonly name: string;
  /** 'next', 'vite', 'cra', 'remix', 'astro', … or 'node' when only a dev script was found. */
  readonly framework: string;
  readonly frameworkLabel: string;
  readonly packageManager: RealityPackageManager;
  /** argv of the install, run in `installDir`; null when node_modules is already there. */
  readonly install: readonly string[] | null;
  /** Repo-relative folder the install runs in (where the lockfile is). */
  readonly installDir: string;
  /** argv of the dev server, with PORT_PLACEHOLDER where the port goes. */
  readonly dev: readonly string[];
  /** The package.json script the dev command runs. */
  readonly script: string;
  /** What that script runs, exactly as package.json says. */
  readonly scriptCommand: string;
  /** Routes found in the source (Next app/pages router), crawled first. */
  readonly routes: readonly string[];
}

export type RealityRunPlan =
  | {
      readonly ok: true;
      readonly root: string;
      /** Binds a start to the commands the owner was shown; single use, expires after 15 minutes. */
      readonly planId: string;
      readonly projects: readonly RealityProject[];
    }
  | { readonly ok: false; readonly root: string; readonly error: string };

export interface RealityFailedRequest {
  readonly url: string;
  /** HTTP status, or null when the request never got an answer. */
  readonly status: number | null;
  readonly reason: string;
}

export interface RealityPageResult {
  readonly url: string;
  /** Path and query on the app, for display. */
  readonly path: string;
  /** The page that linked here; null for the start page and routes from the source. */
  readonly linkedFrom: string | null;
  /** HTTP status of the page itself; null when it did not answer. */
  readonly status: number | null;
  /** Loads, shows something, throws nothing, logs no errors and every request answered. */
  readonly ok: boolean;
  readonly loads: boolean;
  readonly title: string;
  readonly consoleErrors: readonly string[];
  readonly pageErrors: readonly string[];
  readonly failedRequests: readonly RealityFailedRequest[];
  /** Nothing visible on the page. */
  readonly blank: boolean;
  /** The page is a framework error screen (with why), or null. */
  readonly errorPage: string | null;
  /** Why the page could not be opened at all, or null. */
  readonly navigationError: string | null;
  /** Repo-relative path of the screenshot, or null. */
  readonly screenshot: string | null;
  readonly loadMs: number;
}

export interface RealityBrokenLink {
  readonly from: string;
  readonly to: string;
  readonly status: number | null;
  readonly reason: string;
}

export type RealityOutcome = 'done' | 'cancelled' | 'failed' | 'timed-out';
export type RealityStage = 'install' | 'start' | 'crawl' | 'done';

export interface RealitySummary {
  readonly pages: number;
  readonly loading: number;
  readonly ok: number;
  readonly throwing: number;
  readonly consoleErrors: number;
  readonly failedRequests: number;
  readonly blank: number;
  readonly errorPages: number;
  readonly brokenLinks: number;
}

export interface RealityRunReport {
  readonly schema: typeof REALITY_RUN_SCHEMA;
  readonly runId: string;
  readonly root: string;
  readonly project: RealityProject;
  /** The commands that actually ran (with the real port). */
  readonly ran: { readonly install: readonly string[] | null; readonly dev: readonly string[] };
  readonly url: string | null;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly durationMs: number;
  readonly outcome: RealityOutcome;
  /** How far it got. */
  readonly stage: RealityStage;
  readonly error: string | null;
  readonly pages: readonly RealityPageResult[];
  readonly brokenLinks: readonly RealityBrokenLink[];
  /** Links not followed because of the page limit or the time limit. */
  readonly notVisited: number;
  /** Same-origin links never opened because they look like an action (log out, delete, pay…). */
  readonly skippedActions?: readonly string[];
  readonly summary: RealitySummary;
  /** Plain words, e.g. "8 of 10 pages load; 2 throw errors". */
  readonly verdict: string;
  /** The last lines the install and dev server printed. */
  readonly logTail: readonly string[];
}

export type RealityRunView =
  | {
      readonly ok: true;
      readonly root: string;
      readonly report: RealityRunReport;
      /** Repo-relative report path. */
      readonly reportPath: string;
      /** Screenshot path → data URL, for the thumbnails. */
      readonly thumbnails: Readonly<Record<string, string>>;
    }
  | { readonly ok: false; readonly root: string; readonly error: string };

export interface RealityRunStartOptions {
  /** RealityProject.dir of the project to run. */
  readonly projectDir: string;
  /** RealityRunPlan.planId the owner confirmed. */
  readonly planId: string;
}

// ── Pure helpers ─────────────────────────────────────────────────────────────

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function summarize(pages: readonly RealityPageResult[], brokenLinks: readonly RealityBrokenLink[]): RealitySummary {
  return {
    pages: pages.length,
    loading: pages.filter((p) => p.loads).length,
    ok: pages.filter((p) => p.ok).length,
    throwing: pages.filter((p) => p.pageErrors.length > 0).length,
    consoleErrors: pages.filter((p) => p.consoleErrors.length > 0).length,
    failedRequests: pages.filter((p) => p.failedRequests.length > 0).length,
    blank: pages.filter((p) => p.blank).length,
    errorPages: pages.filter((p) => p.errorPage !== null).length,
    brokenLinks: brokenLinks.length,
  };
}

/** One line in plain words: "8 of 10 pages load; 2 throw errors". */
export function verdictOf(s: RealitySummary, outcome: RealityOutcome = 'done', error: string | null = null): string {
  if (s.pages === 0) {
    if (outcome === 'cancelled') return 'Stopped before any page was opened';
    if (outcome === 'timed-out') return error ?? 'Ran out of time before any page was opened';
    return error ? `The app did not run: ${error}` : 'No page was opened';
  }
  const parts: string[] = [s.loading === s.pages ? (s.pages === 1 ? 'The page loads' : `All ${s.pages} pages load`) : `${s.loading} of ${plural(s.pages, 'page')} load`];
  if (s.throwing) parts.push(`${s.throwing} ${s.throwing === 1 ? 'throws' : 'throw'} errors`);
  if (s.errorPages) parts.push(`${s.errorPages} ${s.errorPages === 1 ? 'shows' : 'show'} an error screen`);
  if (s.blank) parts.push(`${s.blank} ${s.blank === 1 ? 'is' : 'are'} blank`);
  if (s.consoleErrors) parts.push(`${s.consoleErrors} ${s.consoleErrors === 1 ? 'logs' : 'log'} console errors`);
  if (s.failedRequests) parts.push(`${s.failedRequests} with failed requests`);
  if (s.brokenLinks) parts.push(plural(s.brokenLinks, 'broken link'));
  if (parts.length === 1 && s.ok === s.pages) parts[0] += ' with no errors';
  let line = parts.join('; ');
  if (outcome === 'cancelled') line += ' (stopped early)';
  if (outcome === 'timed-out') line += ' (time limit reached)';
  return line;
}

/** The argv with the real port in place of PORT_PLACEHOLDER. */
export function fillPort(argv: readonly string[], port: number): string[] {
  return argv.map((a) => (a === PORT_PLACEHOLDER ? String(port) : a));
}

/** A shell-like line for display only; nothing is run through a shell. */
export function commandLine(argv: readonly string[]): string {
  return argv.map((a) => (a === PORT_PLACEHOLDER || /^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`)).join(' ');
}

const str = (v: unknown, max = 4000): string => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const strOrNull = (v: unknown, max = 4000): string | null => (typeof v === 'string' ? v.slice(0, max) : null);
const strs = (v: unknown, cap = 50): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, cap).map((x) => x.slice(0, 2000)) : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

const OUTCOMES: readonly RealityOutcome[] = ['done', 'cancelled', 'failed', 'timed-out'];
const STAGES: readonly RealityStage[] = ['install', 'start', 'crawl', 'done'];
const PMS: readonly RealityPackageManager[] = ['npm', 'pnpm', 'yarn', 'bun'];

function parseProject(raw: unknown): RealityProject {
  const p = obj(raw);
  const pm = PMS.includes(p.packageManager as RealityPackageManager) ? (p.packageManager as RealityPackageManager) : 'npm';
  return {
    dir: str(p.dir, 500),
    name: str(p.name, 200),
    framework: str(p.framework, 40) || 'node',
    frameworkLabel: str(p.frameworkLabel, 80) || 'Node app',
    packageManager: pm,
    install: Array.isArray(p.install) ? strs(p.install, 20) : null,
    installDir: str(p.installDir, 500),
    dev: strs(p.dev, 30),
    script: str(p.script, 80),
    scriptCommand: str(p.scriptCommand, 2000),
    routes: strs(p.routes, 100),
  };
}

function parsePage(raw: unknown): RealityPageResult {
  const p = obj(raw);
  return {
    url: str(p.url, 2000),
    path: str(p.path, 2000) || '/',
    linkedFrom: strOrNull(p.linkedFrom, 2000),
    status: numOrNull(p.status),
    ok: p.ok === true,
    loads: p.loads === true,
    title: str(p.title, 300),
    consoleErrors: strs(p.consoleErrors),
    pageErrors: strs(p.pageErrors),
    failedRequests: Array.isArray(p.failedRequests)
      ? p.failedRequests.slice(0, 50).map((r) => {
          const o = obj(r);
          return { url: str(o.url, 2000), status: numOrNull(o.status), reason: str(o.reason, 500) };
        })
      : [],
    blank: p.blank === true,
    errorPage: strOrNull(p.errorPage, 500),
    navigationError: strOrNull(p.navigationError, 500),
    screenshot: strOrNull(p.screenshot, 500),
    loadMs: num(p.loadMs),
  };
}

/** A report read back from disk; throws when it is not one. */
export function parseRealityRunReport(raw: unknown): RealityRunReport {
  const r = obj(raw);
  if (r.schema !== REALITY_RUN_SCHEMA) throw new Error('This report was written by a different version.');
  if (typeof r.runId !== 'string' || !/^[\w-]{1,64}$/.test(r.runId)) throw new Error('The report has no run id.');
  const pages = Array.isArray(r.pages) ? r.pages.slice(0, 200).map(parsePage) : [];
  const brokenLinks: RealityBrokenLink[] = Array.isArray(r.brokenLinks)
    ? r.brokenLinks.slice(0, 200).map((b) => {
        const o = obj(b);
        return { from: str(o.from, 2000), to: str(o.to, 2000), status: numOrNull(o.status), reason: str(o.reason, 500) };
      })
    : [];
  const outcome = OUTCOMES.includes(r.outcome as RealityOutcome) ? (r.outcome as RealityOutcome) : 'failed';
  const error = strOrNull(r.error, 2000);
  const ran = obj(r.ran);
  const summary = summarize(pages, brokenLinks);
  return {
    schema: REALITY_RUN_SCHEMA,
    runId: r.runId,
    root: str(r.root, 2000),
    project: parseProject(r.project),
    ran: { install: Array.isArray(ran.install) ? strs(ran.install, 20) : null, dev: strs(ran.dev, 30) },
    url: strOrNull(r.url, 2000),
    startedAt: str(r.startedAt, 40),
    finishedAt: str(r.finishedAt, 40),
    durationMs: num(r.durationMs),
    outcome,
    stage: STAGES.includes(r.stage as RealityStage) ? (r.stage as RealityStage) : 'install',
    error,
    pages,
    brokenLinks,
    notVisited: num(r.notVisited),
    skippedActions: strs(r.skippedActions, 50),
    summary,
    verdict: verdictOf(summary, outcome, error),
    logTail: strs(r.logTail, 80),
  };
}

// ── Bridge ───────────────────────────────────────────────────────────────────

export interface RealityRunBridge {
  /** Finds the repo's frontend apps and the commands that would run. Runs nothing. */
  realityRunPlan(root: string): Promise<RealityRunPlan>;
  /**
   * Installs, starts the dev server and opens its pages, after the owner confirmed
   * the plan. Streams as tool `vibecheck-reality-run`. Writes node_modules (install)
   * and the report under `.vibecheck/reality/`.
   */
  realityRunStart(root: string, options: RealityRunStartOptions): Promise<RealityRunView>;
  /** Stops the run for this repo and everything it started. True when one was running. */
  realityRunCancel(root: string): Promise<boolean>;
  /** The newest report on disk, or null when there is none. */
  realityRunLast(root: string): Promise<RealityRunView | null>;
}
