/**
 * Reality check's report shapes: every import that resolves to nothing real.
 *
 * No Node imports, so the desktop renderer and the mock can import this
 * subpath (`@wholestack/vibecheck/reality-types`) without pulling in `fs`.
 * The check itself is `@wholestack/vibecheck/reality`.
 */
export type RealityKind = 'missing-package' | 'missing-file' | 'missing-export' | 'look-alike' | 'known-bad' | 'undeclared';
export type RealitySeverity = 'high' | 'medium' | 'low';

export const REALITY_KINDS: readonly RealityKind[] = ['missing-package', 'missing-file', 'missing-export', 'look-alike', 'known-bad', 'undeclared'];

export interface RealityFinding {
  /** Stable for the same file, line, import and kind. */
  readonly id: string;
  readonly kind: RealityKind;
  readonly severity: RealitySeverity;
  /** Repo-relative, `/`-separated; for a package.json finding, that package.json. */
  readonly file: string;
  readonly line: number;
  /** The import exactly as written. */
  readonly specifier: string;
  /** For a missing export: the name the code asks for. */
  readonly name: string | null;
  /** The npm package the import names, when it names one. */
  readonly packageName: string | null;
  /** The real package it is probably meant to be. */
  readonly similarTo: string | null;
  /** Plain words: why this import is not real. */
  readonly why: string;
  /** Plain words: what to do. */
  readonly fix: string;
  /** Which check said so. */
  readonly source: 'reality' | 'phantom-dep' | 'slopsquat';
}

export type RealityCheckReport =
  | {
      readonly ok: true;
      readonly root: string;
      readonly ranAt: string;
      readonly durationMs: number;
      readonly filesScanned: number;
      readonly importsChecked: number;
      readonly findings: readonly RealityFinding[];
      readonly byKind: Readonly<Record<RealityKind, number>>;
      /** More findings existed than are listed. */
      readonly truncated: boolean;
      /** Files or engines that could not be read; what they would have said is unknown, not clean. */
      readonly failures: readonly string[];
      readonly note: string | null;
    }
  | { readonly ok: false; readonly root: string; readonly ranAt: string; readonly error: string };

export function countByKind(findings: readonly { readonly kind: RealityKind }[]): Record<RealityKind, number> {
  const out = Object.fromEntries(REALITY_KINDS.map((k) => [k, 0])) as Record<RealityKind, number>;
  for (const f of findings) out[f.kind] += 1;
  return out;
}
