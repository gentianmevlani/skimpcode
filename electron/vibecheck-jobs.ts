/* The engine side of VibeCheck. Runs in electron/vibecheck-worker.ts, never on the main thread: a full check reads every
 * source file. Nothing here writes to the project except `ignore`. */
import {
  addIgnoreEntry, buildRoast, buildSurgeonReport, codeSplit, healthScore, runRealityCheck, scanRepository, surgeonInsights, toMarkdown, toSarif,
  type RepoScan,
} from '@wholestack/vibecheck';
import { SEVERITIES, type RealityReport, type RoastReport, type StructureReport, type VibeExport, type VibeHealth, type VibeIgnore } from '../shared/vibecheck';

/** Build output, dependencies and other checkouts: not this project's source. */
const SKIP = ['node_modules', '.git', '.next', 'dist', 'build', 'out', 'coverage', '.turbo', '.vercel', '.cache', '.venv', 'venv', 'target', '.pnpm-store', 'worktrees', '.worktrees'];

export interface ScanOutput {
  /** What this run read: the whole project, or `files`. */
  readonly scan: RepoScan;
  /** `base` with the reread files' findings replaced. Same as `scan` when there is no base. */
  readonly merged: RepoScan;
  readonly health: VibeHealth;
}

/** `skip` adds folder names to leave unread, wherever they are. */
export type VibeJob =
  | { readonly op: 'scan'; readonly root: string; readonly skip?: readonly string[]; readonly registryLookups?: boolean; readonly files?: readonly string[]; readonly base?: RepoScan }
  | { readonly op: 'ignore'; readonly root: string; readonly entry: VibeIgnore }
  | { readonly op: 'report'; readonly scan: RepoScan; readonly format: VibeExport }
  | { readonly op: 'roast'; readonly root: string; readonly ranAt: string; readonly scan: RepoScan }
  | { readonly op: 'reality' | 'structure'; readonly root: string; readonly skip?: readonly string[] };

function counts(findings: RepoScan['findings']): Pick<RepoScan, 'bySeverity' | 'byEngine'> {
  const bySeverity = Object.fromEntries(SEVERITIES.map((s) => [s, 0])) as Record<(typeof SEVERITIES)[number], number>;
  const byEngine: Record<string, number> = {};
  for (const f of findings) {
    bySeverity[f.severity] += 1;
    byEngine[f.engine] = (byEngine[f.engine] ?? 0) + 1;
  }
  return { bySeverity, byEngine };
}

/** Config checks read the project as a whole, so only a full check runs them. */
export const PROJECT_LEVEL = 'config-hygiene';

/** Folds a reread of `files` into the last full check. Deleted files lose their findings; project-level ones stay. */
export function mergeScans(base: RepoScan, partial: RepoScan, files: readonly string[]): RepoScan {
  const reread = new Set(files);
  const findings = [...base.findings.filter((f) => !reread.has(f.file) || f.engine === PROJECT_LEVEL), ...partial.findings];
  return {
    ...base,
    ...counts(findings),
    findings,
    filesSkipped: [...base.filesSkipped.filter((f) => !reread.has(f)), ...partial.filesSkipped],
    failures: [...base.failures.filter((f) => !f.file || !reread.has(f.file)), ...partial.failures.filter((f) => f.file)],
  };
}

function need<T extends { readonly ok: true }>(report: T | { readonly ok: false; readonly error: string }): T {
  if (!report.ok) throw new Error(report.error);
  return report;
}

/** Surgeon advice that only makes sense with the VibeCheck command line, which this app does not have. */
const NEEDS_CLI = /`vibecheck /;

const healthOf = (scan: RepoScan): VibeHealth => healthScore(scan.findings, scan.filesScanned);

export async function runVibeJob(job: VibeJob): Promise<unknown> {
  switch (job.op) {
    case 'scan': {
      const scan = await scanRepository(job.root, { registryLookups: job.registryLookups === true, ignoreDirs: [...SKIP, ...(job.skip ?? [])], ...(job.files ? { files: job.files } : {}) });
      const merged = job.base && job.files ? mergeScans(job.base, scan, job.files) : scan;
      return { scan, merged, health: healthOf(merged) } satisfies ScanOutput;
    }
    case 'ignore':
      return addIgnoreEntry(job.root, job.entry);
    case 'report':
      if (job.format === 'markdown') return toMarkdown(job.scan, { health: healthOf(job.scan) });
      return JSON.stringify(job.format === 'sarif' ? toSarif(job.scan) : { ...job.scan, health: healthOf(job.scan) }, null, 2);
    case 'roast': {
      const health = healthOf(job.scan);
      return buildRoast({ root: job.root, source: 'scan', ranAt: job.ranAt, score: Math.round(health.score), grade: health.grade, findings: job.scan.findings.map((f) => ({ ...f, ruleId: f.ruleId ?? null })) }) satisfies RoastReport;
    }
    case 'reality':
      return need(await runRealityCheck(job.root, { ignoreDirs: [...SKIP, ...(job.skip ?? []), 'fixtures', '__fixtures__', '__snapshots__'] })) satisfies RealityReport;
    case 'structure': {
      const split = need(codeSplit(job.root));
      const surgeon = buildSurgeonReport(job.root);
      return {
        ...split, largeFiles: split.largeFiles.filter((f) => !f.file.split('/').some((part) => job.skip?.includes(part))),
        cycles: surgeonInsights(surgeon.architecture.sections).cycles,
        notes: surgeon.findings.filter((n) => !NEEDS_CLI.test(n.detail ?? '')),
        plan: surgeon.migration.plan.steps.filter((s) => !NEEDS_CLI.test(s.description) && s.id !== 'plan.verify.repo-gates'),
      } satisfies StructureReport;
    }
  }
}
