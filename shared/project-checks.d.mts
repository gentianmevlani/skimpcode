import type { TestFailures } from './test-failures.mjs';

export interface PlannedCheck {
  readonly kind: string;
  readonly command: string;
  /** What the script behind the command says. */
  readonly runs?: string;
}

/**
 * `broken` fails with the change and not without it, `already-broken` with and without it, and `unstable` only now and
 * then. `too-slow` runs out of time even without the change. `passed-as-edited` passes because of what the change itself
 * did to the tests or their settings. `fixed`, only with `fixes`, fails without the change and passes with it.
 */
export type CheckStatus = 'passed' | 'broken' | 'already-broken' | 'too-slow' | 'unstable' | 'passed-as-edited' | 'fixed' | 'not-run';

export interface CheckResult extends PlannedCheck {
  readonly status: CheckStatus;
  /** Missing when it did not run. */
  readonly durationMs?: number;
  readonly output?: string;
  /** What it printed without the change, when it fails there too. */
  readonly baselineOutput?: string;
  /** The tests that failed, when the output names them. */
  readonly failures?: TestFailures;
}

/** `inconclusive`: the checks say nothing certain about the change. `blocked`: they could not run. */
export type Verdict = 'pass' | 'fail' | 'inconclusive' | 'blocked';

export interface ChangeReport {
  readonly verdict: Verdict;
  /** The outcome in a sentence, for a person. */
  readonly reason: string;
  /** The commit it was compared with. */
  readonly base: string;
  /** The git tree that was checked. */
  readonly candidate: string;
  readonly checks: readonly CheckResult[];
  /** Tests and settings that the change edited. */
  readonly edited: readonly string[];
  readonly durationMs: number;
}

export function findChecks(files: readonly string[], read: (path: string) => string | Promise<string>, folder?: string): Promise<PlannedCheck[]>;
export function plannedChecks(root: string, version?: string): Promise<PlannedCheck[]>;
export function currentTree(root: string): Promise<string>;
export function currentCommit(root: string, rev?: string): Promise<string>;
export function stagedTree(root: string): Promise<string | null>;
export function projectTop(root: string): Promise<string>;
export function changedText(root: string, base: string, candidate: string, pattern: RegExp): Promise<{ readonly path: string; readonly before: string; readonly after: string }[]>;
export function projectId(root: string): Promise<string>;
export function changedPlaces(root: string, base: string, candidate: string, max: number): Promise<{ readonly path: string; readonly name: string; readonly added: readonly string[]; readonly removed: readonly string[] }[] | null>;
export function checkChange(options: {
  readonly root: string;
  readonly base: string;
  /** A commit or tree. Left out, it is the files as they are now. */
  readonly candidate?: string;
  /** Commands to run instead of the ones the project has. */
  readonly checks?: readonly PlannedCheck[];
  /** The change is there to fix a failure. It passes only if something failed without it, and what still fails counts against it. */
  readonly fixes?: boolean;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly onProgress?: (step: string) => void;
}): Promise<ChangeReport>;
