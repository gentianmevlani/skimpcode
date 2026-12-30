export interface TestFailure {
  /** From the folder the tests ran in. */
  readonly file: string;
  /** The test, or "(whole file)" for a file that did not load. */
  readonly name: string;
  /** The first line of its error. */
  readonly reason: string;
  /** It does not fail without the change. */
  readonly isNew?: true;
}
export interface TestFailures {
  readonly total: number;
  /** Files with a failed test. */
  readonly files: number;
  /** The first 15. */
  readonly tests: readonly TestFailure[];
  /** How many are not in `tests`. */
  readonly more: number;
}
export function readFailures(output: string, root?: string): TestFailure[];
export function summarizeFailures(found: readonly TestFailure[], before?: readonly TestFailure[]): TestFailures | null;
export function failureText(failures: TestFailures): string;
