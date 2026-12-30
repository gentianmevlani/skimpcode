/* VibeCheck for the Work panel and the proof strip under a reply: the free engine (vendor/@wholestack/vibecheck), run on
 * this Mac in a worker thread. No account and no CLI. Package names leave the Mac only when the user turns lookups on. */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, watch as watchDir, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { RepoScan } from '@wholestack/vibecheck';
import { SEVERITIES, type RealityReport, type RoastReport, type StructureReport, type VibeExport, type VibeFinding, type VibeIgnore, type VibeResult, type VibeScan } from '../shared/vibecheck';
import type { ScanOutput, VibeJob } from './vibecheck-jobs';
import { absolute, git } from './workspace-repo';

const MAX_TURN_FILES = 200;
const MAX_TURN_FINDINGS = 50;
/** Findings sent to the panel. Counts and exports cover all of them. */
const MAX_FINDINGS = 1500;
const JOB_TIMEOUT_MS = 10 * 60_000;
const WATCH_SETTLE_MS = 2_500;
const UNWATCHED = new Set(['node_modules', '.git', '.next', 'dist', 'build', 'out', 'coverage', '.turbo', '.vercel', '.cache', '.vibecheck', 'worktrees', '.worktrees']);

/** Changed paths an agent reported, kept only when they are files inside `root`; relative to it. */
export function scanTargets(root: string, files: readonly unknown[]): string[] {
  const out = new Set<string>();
  const canonicalRoot = realpathSync(root);
  for (const f of files) {
    if (typeof f !== 'string' || !f.trim()) continue;
    const abs = resolve(root, f.trim());
    const rel = relative(root, abs);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue;
    try {
      const real = realpathSync(abs);
      const inside = relative(canonicalRoot, real);
      if (inside && !inside.startsWith('..') && !isAbsolute(inside) && statSync(real).isFile()) out.add(inside.split(sep).join('/'));
    } catch { /* deleted since */ }
    if (out.size >= MAX_TURN_FILES) break;
  }
  return [...out];
}

/** What git reports as changed, staged, untracked or deleted, relative to `root`. Throws when git cannot say. */
export async function changedFiles(root: string): Promise<string[]> {
  const [status, prefix] = await Promise.all([git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames']), git(root, ['rev-parse', '--show-prefix'])]);
  if (status.code !== 0 || prefix.code !== 0) throw new Error('Git could not list the changed files, so there is nothing to compare. Run a full check instead.');
  const under = prefix.out.replace(/\n$/, '');
  return status.out.split('\0').filter((entry) => entry.length > 3).map((entry) => entry.slice(3)).filter((file) => file.startsWith(under)).map((file) => file.slice(under.length)).sort();
}

/** Names of folders git ignores: build output the engine has no name for. A name the source also uses is left out, so
 * nothing the project keeps goes unread without saying so. */
export async function ignoredFolders(root: string): Promise<string[]> {
  const [ignored, kept] = await Promise.all([
    git(root, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory']),
    git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']),
  ]);
  if (ignored.code !== 0 || kept.code !== 0) return [];
  const used = new Set(kept.out.split('\0').flatMap((file) => file.split('/').slice(0, -1)));
  const names = ignored.out.split('\0').filter((path) => path.endsWith('/')).map((path) => path.split('/').at(-2)!);
  return [...new Set(names)].filter((name) => !used.has(name));
}

const TEST_FILE = /(^|\/)(tests?|__tests__|fixtures|e2e|spec)\/|\.(test|spec)\.[cm]?[jt]sx?$/;

// Engines name themselves two ways (`logic-gap` when listed, `logic_gap` on a finding). The panel sees one.
const engineId = (engine: string) => engine.replace(/_/g, '-');

function toFindings(findings: RepoScan['findings'], known: ReadonlySet<string> | null): VibeFinding[] {
  return findings
    .map((f): VibeFinding => ({
      engine: engineId(f.engine), rule: f.ruleId ?? null, severity: f.severity, file: f.file, line: f.line, message: f.message,
      evidence: f.evidence.slice(0, 240), suggestion: f.suggestion ?? null, confidence: f.confidence, fingerprint: f.fingerprint,
      isNew: known !== null && !known.has(f.fingerprint),
    }))
    .sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || Number(b.isNew) - Number(a.isNew) || Number(TEST_FILE.test(a.file)) - Number(TEST_FILE.test(b.file)) || b.confidence - a.confidence || a.file.localeCompare(b.file) || a.line - b.line);
}

/** Runs one job in the bundled worker. Rejects when it did not finish. */
export function vibeWorker(workerFile: string) {
  return (job: VibeJob): Promise<unknown> =>
    new Promise((done, fail) => {
      if (!existsSync(workerFile)) return fail(new Error('This build does not include Code Check.'));
      const worker = new Worker(workerFile, { workerData: job, resourceLimits: { maxOldGenerationSizeMb: 2048 } });
      const finish = (end: () => void) => { clearTimeout(timer); void worker.terminate(); end(); };
      const timer = setTimeout(() => finish(() => fail(new Error('The check did not finish within 10 minutes.'))), JOB_TIMEOUT_MS);
      worker.once('message', (reply: { result?: unknown; error?: string }) => finish(() => (reply.error === undefined ? done(reply.result) : fail(new Error(reply.error)))));
      worker.once('error', (error) => finish(() => fail(error)));
      // After a reply this is a no-op: the promise has settled.
      worker.once('exit', (code) => finish(() => fail(new Error(`The check stopped early (exit ${code}).`))));
    });
}

interface ProjectState {
  readonly scan: RepoScan;
  readonly result: VibeResult;
}
interface Baseline { readonly ranAt: string; readonly known: ReadonlySet<string> }

export class VibeCheck {
  private readonly projects = new Map<string, ProjectState>();
  /** What "new" is measured against: the full check before the last one. */
  private readonly baselines = new Map<string, Baseline | null>();
  /** One engine run per project at a time; the next waits. */
  private readonly queue = new Map<string, Promise<unknown>>();
  private readonly watching = new Map<string, () => void>();

  constructor(private readonly deps: {
    /** Where fingerprints of the last full check are kept, outside the project. */
    readonly dir: string;
    readonly run: (job: VibeJob) => Promise<unknown>;
    /** Checks the panel did not ask for itself: agent turns and watching. */
    readonly publish: (result: VibeResult) => void;
  }) {}

  private root(raw: unknown): string {
    const root = realpathSync(absolute(raw));
    if (!statSync(root).isDirectory()) throw new Error('Open a project folder first.');
    return root;
  }

  private enqueue<T>(root: string, work: () => Promise<T>): Promise<T> {
    const next = (this.queue.get(root) ?? Promise.resolve()).then(work, work);
    this.queue.set(root, next.catch(() => undefined));
    return next;
  }

  private async scan(job: Omit<Extract<VibeJob, { op: 'scan' }>, 'op' | 'skip'>): Promise<ScanOutput> {
    return (await this.deps.run({ op: 'scan', ...job, skip: await ignoredFolders(job.root) })) as ScanOutput;
  }

  last(raw: unknown): VibeResult | null {
    return this.projects.get(this.root(raw))?.result ?? null;
  }

  check(raw: unknown, options: { readonly scope?: unknown; readonly registryLookups?: unknown } = {}): Promise<VibeResult> {
    const root = this.root(raw);
    const registryLookups = options.registryLookups === true;
    return this.enqueue(root, async () =>
      options.scope === 'changed' && this.projects.has(root) ? this.reread(root, await changedFiles(root), registryLookups) : this.full(root, registryLookups));
  }

  private async full(root: string, registryLookups: boolean): Promise<VibeResult> {
    const started = Date.now();
    const { scan, health } = await this.scan({ root, registryLookups });
    const baseline = this.loadBaseline(root);
    this.baselines.set(root, baseline);
    const ranAt = new Date(started).toISOString();
    const result = this.store(root, scan, { ranAt, started, registryLookups, health, rechecked: null, baseline });
    try {
      mkdirSync(this.deps.dir, { recursive: true });
      const file = this.baselineFile(root);
      writeFileSync(`${file}.tmp`, JSON.stringify({ root, ranAt, known: [...new Set(scan.findings.map((f) => f.fingerprint))] }), { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    } catch { /* The next check just marks nothing as new. */ }
    return result;
  }

  private async reread(root: string, files: readonly string[], registryLookups?: boolean): Promise<VibeResult> {
    const base = this.projects.get(root)!;
    const started = Date.now();
    const lookups = registryLookups ?? base.result.registryLookups;
    const { scan, merged, health } = await this.scan({ root, files, base: base.scan, registryLookups: lookups });
    return this.store(root, merged, { ranAt: new Date(started).toISOString(), started, registryLookups: lookups, health, rechecked: scan.filesScanned, baseline: this.baselines.get(root) ?? null });
  }

  private store(root: string, scan: RepoScan, run: { ranAt: string; started: number; registryLookups: boolean; health: VibeResult['health']; rechecked: number | null; baseline: Baseline | null }): VibeResult {
    const findings = toFindings(scan.findings, run.baseline?.known ?? null);
    const byEngine: Record<string, number> = {};
    for (const [engine, n] of Object.entries(scan.byEngine)) byEngine[engineId(engine)] = n;
    const result: VibeResult = {
      root, ranAt: run.ranAt, ms: Date.now() - run.started, files: scan.filesScanned, skipped: scan.filesSkipped.length,
      engines: scan.engines.map(engineId), failures: scan.failures.map((f) => ({ ...f, engine: engineId(f.engine) })),
      bySeverity: scan.bySeverity, byEngine, findings: findings.slice(0, MAX_FINDINGS), truncated: Math.max(0, findings.length - MAX_FINDINGS),
      suppressed: scan.suppressed, registryLookups: run.registryLookups, health: run.health, rechecked: run.rechecked,
      newCount: findings.filter((f) => f.isNew).length, baselineAt: run.baseline?.ranAt ?? null,
    };
    this.projects.set(root, { scan, result });
    return result;
  }

  private baselineFile(root: string): string {
    return join(this.deps.dir, `${createHash('sha256').update(root).digest('hex').slice(0, 24)}.json`);
  }

  private loadBaseline(root: string): Baseline | null {
    try {
      const saved = JSON.parse(readFileSync(this.baselineFile(root), 'utf8')) as { root?: unknown; ranAt?: unknown; known?: unknown };
      return saved.root === root && typeof saved.ranAt === 'string' && Array.isArray(saved.known) ? { ranAt: saved.ranAt, known: new Set(saved.known.map(String)) } : null;
    } catch {
      return null;
    }
  }

  /** The files an agent turn changed. Also refreshes the project's last check, so the panel follows the work. */
  turn(raw: unknown, rawFiles: unknown): Promise<VibeScan> {
    const root = this.root(raw);
    const files = scanTargets(root, Array.isArray(rawFiles) ? rawFiles : []);
    if (!files.length) return Promise.resolve({ verdict: 'UNVERIFIED', files: 0, findings: [] });
    return this.enqueue(root, async (): Promise<VibeScan> => {
      const project = this.projects.get(root);
      const started = Date.now();
      const { scan, merged, health } = await this.scan({ root, files, ...(project ? { base: project.scan } : {}) });
      if (project) {
        this.deps.publish(this.store(root, merged, { ranAt: new Date(started).toISOString(), started, registryLookups: project.result.registryLookups, health, rechecked: scan.filesScanned, baseline: this.baselines.get(root) ?? null }));
      }
      const findings = toFindings(scan.findings, null);
      const complete = scan.filesScanned > 0 && !scan.failures.length && !scan.filesSkipped.length;
      const verdict = findings.some((f) => f.severity === 'critical') ? 'BLOCK' : findings.length ? 'WARN' : complete ? 'CLEAR' : 'UNVERIFIED';
      return { verdict, files: scan.filesScanned, findings: findings.slice(0, MAX_TURN_FINDINGS) };
    });
  }

  private async checked(raw: unknown): Promise<{ root: string } & ProjectState> {
    const root = this.root(raw);
    await this.queue.get(root);
    const project = this.projects.get(root);
    if (!project) throw new Error('Check this project first.');
    return { root, ...project };
  }

  async ignore(raw: unknown, rawEntry: unknown): Promise<VibeResult> {
    const { root, scan, result } = await this.checked(raw);
    const entry = (rawEntry ?? {}) as Partial<VibeIgnore>;
    if (typeof entry.path !== 'string' || (entry.rule !== undefined && typeof entry.rule !== 'string')) throw new Error('Choose a finding to ignore.');
    // The panel offers one file at a time; a glob here would hide more than the user was shown.
    const found = scan.findings.filter((f) => f.file === entry.path);
    if (!found.length) throw new Error('That file has no findings in the last check.');
    await this.deps.run({ op: 'ignore', root, entry: { path: entry.path, ...(entry.rule ? { rule: entry.rule } : {}) } });
    // Config findings come only from a full check, so ignoring one takes a full check to show.
    return this.enqueue(root, () => (found.some((f) => engineId(f.engine) === 'config-hygiene') ? this.full(root, result.registryLookups) : this.reread(root, [entry.path!])));
  }

  async report(raw: unknown, rawFormat: unknown): Promise<{ text: string; name: string }> {
    const { scan } = await this.checked(raw);
    const format: VibeExport = rawFormat === 'sarif' || rawFormat === 'json' ? rawFormat : 'markdown';
    return { text: (await this.deps.run({ op: 'report', scan, format })) as string, name: `vibecheck.${format === 'markdown' ? 'md' : format}` };
  }

  async roast(raw: unknown): Promise<RoastReport> {
    const { root, scan, result } = await this.checked(raw);
    return (await this.deps.run({ op: 'roast', root, scan, ranAt: result.ranAt })) as RoastReport;
  }

  async reality(raw: unknown): Promise<RealityReport> {
    const root = this.root(raw);
    return (await this.deps.run({ op: 'reality', root, skip: await ignoredFolders(root) })) as RealityReport;
  }

  async structure(raw: unknown): Promise<StructureReport> {
    const root = this.root(raw);
    return (await this.deps.run({ op: 'structure', root, skip: await ignoredFolders(root) })) as StructureReport;
  }

  /** Rechecks files a few seconds after edits settle, while the app is open. */
  watch(raw: unknown, on: unknown): boolean {
    const root = this.root(raw);
    const stop = this.watching.get(root);
    if (on === false) { stop?.(); this.watching.delete(root); return false; }
    if (on !== true || stop) return Boolean(stop);
    const pending = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      const files = [...pending];
      pending.clear();
      if (!this.projects.has(root)) return;
      // A failed recheck leaves the last result standing; the next save tries again.
      void this.enqueue(root, () => this.reread(root, files)).then(this.deps.publish, () => undefined);
    };
    const watcher = watchDir(root, { recursive: true }, (_event, name) => {
      const file = name?.toString().split(sep).join('/');
      if (!file || file.split('/').some((part) => UNWATCHED.has(part))) return;
      pending.add(file);
      clearTimeout(timer);
      timer = setTimeout(flush, WATCH_SETTLE_MS);
    });
    watcher.on('error', () => undefined);
    this.watching.set(root, () => { clearTimeout(timer); watcher.close(); });
    return true;
  }

  dispose(): void {
    for (const stop of this.watching.values()) stop();
    this.watching.clear();
  }
}
