/**
 * Scan › Reality check and Map › Code split / Repo surgeon: VibeCheck's
 * second parity batch, ported from the VS Code extension.
 *
 *   - Reality check: every import that resolves to nothing real (a package
 *     that is not installed or declared, a local file that is not there, a
 *     named export the file does not have) or to a look-alike package name.
 *     The extension's RealityCheck.ts plus this app's own phantom-dependency
 *     and slopsquat engines. Read-only.
 *   - Code split: the extension's @vibecheck/code-split sections (workspace
 *     packages, their route entry points and internal dependencies) with
 *     sizes and the largest files. Read-only: unlike the extension, nothing
 *     is written to `.vibecheck/code-split.sections.json`.
 *   - Repo surgeon: the extension's @vibecheck/repo-surgeon report, written
 *     where the extension writes it (`.vibecheck/repo-surgeon.report.json`).
 *
 * Types, channel names and pure helpers only (no Node imports): main
 * (electron/vibecheck-repo-tools.ts), the mock and the renderer share them.
 */

import type { RealityCheckReport, RealityKind } from '../../../packages/vibecheck/src/reality/types';

import { REALITY_RUN_CHANNELS, type RealityRunBridge } from './reality-run.js';

export const VIBECHECK_REPO_TOOLS_CHANNELS = {
  // Scan › Reality check › Run it for real (shared/reality-run.ts).
  ...REALITY_RUN_CHANNELS,
  vibecheckRealityCheck: 'hub:vibecheck-reality-check',
  vibecheckCodeSplit: 'hub:vibecheck-code-split',
  vibecheckSurgeonRun: 'hub:vibecheck-surgeon-run',
  vibecheckSurgeonLast: 'hub:vibecheck-surgeon-last',
} as const;

/** Where the extension (and this app) keeps the Repo Surgeon report, relative to the repo. */
export const SURGEON_REPORT_PATH = '.vibecheck/repo-surgeon.report.json';
export const SURGEON_REPORT_SCHEMA_VERSION = '1.2.0';
export const SURGEON_PLAN_SCHEMA_VERSION = '1.0.0';
export const CODE_SPLIT_VERSION = '0.1.0';

// ── Reality check ────────────────────────────────────────────────────────────

export { REALITY_KINDS, countByKind, type RealityCheckReport, type RealityFinding, type RealityKind, type RealitySeverity } from '../../../packages/vibecheck/src/reality/types';

export const REALITY_KIND_LABEL: Readonly<Record<RealityKind, string>> = {
  'missing-package': 'Package not installed',
  'missing-file': 'File not there',
  'missing-export': 'Export not there',
  'look-alike': 'Look-alike name',
  'known-bad': 'Known bad package',
  undeclared: 'Not in package.json',
};

// ── Code split (shapes from @vibecheck/code-split 0.1.0) ─────────────────────

export type BoundaryKind = 'route' | 'contract' | 'env' | 'internalDep';

export interface BoundaryEntry {
  readonly kind: BoundaryKind;
  readonly label: string;
  readonly source?: string;
  readonly detail?: string;
}

export interface CrossCuttingRef {
  readonly sectionId: string;
  readonly via: 'internalDep' | 'route' | 'contract';
  readonly strength: number;
}

export interface Section {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly description?: string;
  readonly enters: readonly BoundaryEntry[];
  readonly exits: readonly BoundaryEntry[];
  readonly crossCutting: readonly CrossCuttingRef[];
}

export interface SectionsFile {
  readonly version: '0.1.0';
  readonly generatedAt: string;
  readonly sourceTruthpackHash?: string;
  readonly sections: readonly Section[];
}

/** A top-level block of a large file: a place it could be cut. */
export interface SplitPoint {
  readonly name: string;
  readonly kind: string;
  readonly line: number;
  readonly lines: number;
}

export interface LargeFile {
  readonly file: string;
  readonly lines: number;
  readonly bytes: number;
  /** The largest top-level blocks, biggest first. */
  readonly splitPoints: readonly SplitPoint[];
}

export interface CodeSplitSection {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly description: string | null;
  readonly files: number;
  readonly lines: number;
  readonly bytes: number;
  readonly enters: readonly BoundaryEntry[];
  /** Other sections this one depends on. */
  readonly dependsOn: readonly string[];
  /** Other sections that depend on this one. */
  readonly usedBy: readonly string[];
  readonly largeFiles: readonly LargeFile[];
}

export type CodeSplitReport =
  | {
      readonly ok: true;
      readonly root: string;
      readonly ranAt: string;
      readonly durationMs: number;
      /** Workspace packages (the extension's sections), or top-level folders when the repo is one package. */
      readonly basis: 'workspaces' | 'folders';
      readonly monorepoSource: 'truthpack' | 'synthesized' | 'none';
      readonly routesIndexed: number;
      readonly sections: readonly CodeSplitSection[];
      readonly totals: { readonly files: number; readonly lines: number; readonly bytes: number };
      /** Lines at or above which a file is listed as large. */
      readonly largeFileLines: number;
      readonly largeFiles: readonly LargeFile[];
      /** The walk stopped at its file cap; sizes are a floor. */
      readonly truncated: boolean;
      readonly note: string | null;
    }
  | { readonly ok: false; readonly root: string; readonly ranAt: string; readonly error: string };

// ── Repo surgeon (shapes from @vibecheck/repo-surgeon 1.2.0) ─────────────────

export interface SurgeonFinding {
  readonly id: string;
  readonly severity: 'info' | 'warn' | 'error';
  readonly category: string;
  readonly title: string;
  readonly detail?: string;
  readonly path?: string;
}

export type SurgeonPlanStepKind = 'truthpack' | 'artifact_sync' | 'coupling' | 'surface' | 'verify';

export interface SurgeonPlanStep {
  readonly id: string;
  readonly order: number;
  readonly kind: SurgeonPlanStepKind;
  readonly title: string;
  readonly description: string;
  readonly scope: { readonly sectionIds: readonly string[]; readonly packagePaths: readonly string[] };
  readonly priority: 'p0' | 'p1' | 'p2';
  readonly risk: 'low' | 'medium' | 'high';
  readonly verification: { readonly commands: readonly string[]; readonly notes?: string };
  readonly codemodId: string | null;
  readonly rationale: string;
}

export interface SurgeonPlan {
  readonly schemaVersion: string;
  readonly generatedAt: string;
  readonly steps: readonly SurgeonPlanStep[];
  readonly summary: {
    readonly totalSteps: number;
    readonly byKind: Partial<Record<SurgeonPlanStepKind, number>>;
    readonly byPriority: { readonly p0: number; readonly p1: number; readonly p2: number };
  };
}

export interface SurgeonCodeSplitIntegration {
  readonly libraryVersion: string;
  readonly truthpackDir: string;
  readonly truthpackDirRel: string;
  readonly monorepoSource: 'truthpack' | 'synthesized' | 'none';
  readonly packageCount: number;
  readonly routesIndexed: number;
  readonly contractsIndexed: number;
  readonly sectionsArtifactRelative: string;
  readonly summary: {
    readonly sectionCount: number;
    readonly entersTotal: number;
    readonly exitsTotal: number;
    readonly crossCuttingRefsTotal: number;
    readonly boundaryKinds: Readonly<Record<BoundaryKind, number>>;
  };
}

export interface SurgeonReport {
  readonly schemaVersion: string;
  readonly generatedAt: string;
  readonly repoRoot: string;
  readonly architecture: SectionsFile;
  readonly codeSplit: SurgeonCodeSplitIntegration;
  readonly findings: readonly SurgeonFinding[];
  readonly migration: { readonly phase: 'planned'; readonly proposedLayout: null; readonly plan: SurgeonPlan };
}

/** One layer of the package graph: packages whose dependencies all sit in lower layers. */
export interface SurgeonLayer {
  readonly level: number;
  readonly sections: readonly string[];
}

export interface SurgeonHotspot {
  readonly id: string;
  readonly path: string;
  readonly dependsOn: number;
  readonly usedBy: number;
}

/** What the view draws from a report: computed, never stored. */
export interface SurgeonInsights {
  readonly layers: readonly SurgeonLayer[];
  /** Groups of packages that depend on each other in a loop. */
  readonly cycles: readonly (readonly string[])[];
  /** Most connected packages first. */
  readonly hotspots: readonly SurgeonHotspot[];
  readonly edges: number;
}

export type SurgeonView =
  | {
      readonly ok: true;
      readonly root: string;
      /** Repo-relative path of the report on disk. */
      readonly reportPath: string;
      readonly report: SurgeonReport;
      readonly insights: SurgeonInsights;
      readonly durationMs: number | null;
    }
  | { readonly ok: false; readonly root: string; readonly reportPath: string; readonly error: string };

// ── Parsing a report read from disk ──────────────────────────────────────────

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === 'string';
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter(str) : []);

function boundary(v: unknown): BoundaryEntry | null {
  if (!isObj(v) || !str(v.label) || !['route', 'contract', 'env', 'internalDep'].includes(v.kind as string)) return null;
  return {
    kind: v.kind as BoundaryKind,
    label: v.label,
    ...(str(v.source) ? { source: v.source } : {}),
    ...(str(v.detail) ? { detail: v.detail } : {}),
  };
}

function section(v: unknown): Section | null {
  if (!isObj(v) || !str(v.id) || !str(v.path)) return null;
  const list = <T,>(x: unknown, f: (y: unknown) => T | null): T[] => (Array.isArray(x) ? x.map(f).filter((y): y is T => y !== null) : []);
  return {
    id: v.id,
    name: str(v.name) ? v.name : v.id,
    path: v.path,
    ...(str(v.description) ? { description: v.description } : {}),
    enters: list(v.enters, boundary),
    exits: list(v.exits, boundary),
    crossCutting: list(v.crossCutting, (c) =>
      isObj(c) && str(c.sectionId) && ['internalDep', 'route', 'contract'].includes(c.via as string)
        ? { sectionId: c.sectionId, via: c.via as CrossCuttingRef['via'], strength: num(c.strength) ? c.strength : 1 }
        : null,
    ),
  };
}

function planStep(v: unknown): SurgeonPlanStep | null {
  if (!isObj(v) || !str(v.id) || !str(v.title)) return null;
  const kinds: SurgeonPlanStepKind[] = ['truthpack', 'artifact_sync', 'coupling', 'surface', 'verify'];
  const scope = isObj(v.scope) ? v.scope : {};
  const verification = isObj(v.verification) ? v.verification : {};
  return {
    id: v.id,
    order: num(v.order) ? v.order : 0,
    kind: kinds.includes(v.kind as SurgeonPlanStepKind) ? (v.kind as SurgeonPlanStepKind) : 'verify',
    title: v.title,
    description: str(v.description) ? v.description : '',
    scope: { sectionIds: strings(scope.sectionIds), packagePaths: strings(scope.packagePaths) },
    priority: v.priority === 'p0' || v.priority === 'p1' ? v.priority : 'p2',
    risk: v.risk === 'high' || v.risk === 'medium' ? v.risk : 'low',
    verification: { commands: strings(verification.commands), ...(str(verification.notes) ? { notes: verification.notes } : {}) },
    codemodId: str(v.codemodId) ? v.codemodId : null,
    rationale: str(v.rationale) ? v.rationale : '',
  };
}

/**
 * A Repo Surgeon report read from disk (written by this app, the extension or
 * the CLI), checked field by field. Throws a plain-words error when the file is
 * not a report this app can read; unknown extra fields are dropped.
 */
export function parseSurgeonReport(raw: unknown): SurgeonReport {
  if (!isObj(raw)) throw new Error('The report is not a JSON object.');
  if (!str(raw.schemaVersion) || !/^1\.\d+\.\d+$/.test(raw.schemaVersion)) {
    throw new Error(`The report's schema version (${str(raw.schemaVersion) ? raw.schemaVersion : 'none'}) is not one this app reads (1.x).`);
  }
  const arch = raw.architecture;
  if (!isObj(arch) || !Array.isArray(arch.sections)) throw new Error('The report has no architecture sections.');
  const sections = arch.sections.map(section);
  if (sections.some((s) => s === null)) throw new Error('A section in the report is missing its id or path.');
  const cs = isObj(raw.codeSplit) ? raw.codeSplit : {};
  const sum = isObj(cs.summary) ? cs.summary : {};
  const kinds = isObj(sum.boundaryKinds) ? sum.boundaryKinds : {};
  const migration = isObj(raw.migration) ? raw.migration : {};
  const plan = isObj(migration.plan) ? migration.plan : {};
  const planSum = isObj(plan.summary) ? plan.summary : {};
  const byPriority = isObj(planSum.byPriority) ? planSum.byPriority : {};
  const steps = (Array.isArray(plan.steps) ? plan.steps.map(planStep) : []).filter((s): s is SurgeonPlanStep => s !== null);
  const source = cs.monorepoSource === 'truthpack' || cs.monorepoSource === 'synthesized' ? cs.monorepoSource : 'none';
  const n = (v: unknown) => (num(v) ? v : 0);
  return {
    schemaVersion: raw.schemaVersion,
    generatedAt: str(raw.generatedAt) ? raw.generatedAt : '',
    repoRoot: str(raw.repoRoot) ? raw.repoRoot : '',
    architecture: {
      version: '0.1.0',
      generatedAt: str(arch.generatedAt) ? arch.generatedAt : '',
      ...(str(arch.sourceTruthpackHash) ? { sourceTruthpackHash: arch.sourceTruthpackHash } : {}),
      sections: sections as Section[],
    },
    codeSplit: {
      libraryVersion: str(cs.libraryVersion) ? cs.libraryVersion : '',
      truthpackDir: str(cs.truthpackDir) ? cs.truthpackDir : '',
      truthpackDirRel: str(cs.truthpackDirRel) ? cs.truthpackDirRel : '',
      monorepoSource: source,
      packageCount: n(cs.packageCount),
      routesIndexed: n(cs.routesIndexed),
      contractsIndexed: n(cs.contractsIndexed),
      sectionsArtifactRelative: str(cs.sectionsArtifactRelative) ? cs.sectionsArtifactRelative : '.vibecheck/code-split.sections.json',
      summary: {
        sectionCount: n(sum.sectionCount),
        entersTotal: n(sum.entersTotal),
        exitsTotal: n(sum.exitsTotal),
        crossCuttingRefsTotal: n(sum.crossCuttingRefsTotal),
        boundaryKinds: { route: n(kinds.route), contract: n(kinds.contract), env: n(kinds.env), internalDep: n(kinds.internalDep) },
      },
    },
    findings: (Array.isArray(raw.findings) ? raw.findings : []).flatMap((f): SurgeonFinding[] =>
      isObj(f) && str(f.id) && str(f.title)
        ? [{
            id: f.id,
            severity: f.severity === 'error' || f.severity === 'warn' ? f.severity : 'info',
            category: str(f.category) ? f.category : '',
            title: f.title,
            ...(str(f.detail) ? { detail: f.detail } : {}),
            ...(str(f.path) ? { path: f.path } : {}),
          }]
        : [],
    ),
    migration: {
      phase: 'planned',
      proposedLayout: null,
      plan: {
        schemaVersion: str(plan.schemaVersion) ? plan.schemaVersion : SURGEON_PLAN_SCHEMA_VERSION,
        generatedAt: str(plan.generatedAt) ? plan.generatedAt : '',
        steps,
        summary: {
          totalSteps: steps.length,
          byKind: isObj(planSum.byKind) ? (planSum.byKind as Partial<Record<SurgeonPlanStepKind, number>>) : {},
          byPriority: { p0: n(byPriority.p0), p1: n(byPriority.p1), p2: n(byPriority.p2) },
        },
      },
    },
  };
}

// ── Insights: layers, loops, hotspots ────────────────────────────────────────

/** Layers, dependency loops and the most connected packages, from a report's sections. */
export function surgeonInsights(sections: readonly Section[]): SurgeonInsights {
  const ids = sections.map((s) => s.id);
  const known = new Set(ids);
  const out = new Map<string, Set<string>>(ids.map((id) => [id, new Set<string>()]));
  const into = new Map<string, Set<string>>(ids.map((id) => [id, new Set<string>()]));
  let edges = 0;
  for (const s of sections) {
    for (const ref of s.crossCutting) {
      if (!known.has(ref.sectionId) || ref.sectionId === s.id || out.get(s.id)!.has(ref.sectionId)) continue;
      out.get(s.id)!.add(ref.sectionId);
      into.get(ref.sectionId)!.add(s.id);
      edges += 1;
    }
  }

  // Strongly connected components (Tarjan, iterative) find the loops.
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const components: string[][] = [];
  let next = 0;
  for (const start of ids) {
    if (index.has(start)) continue;
    const work: { id: string; it: Iterator<string> }[] = [{ id: start, it: out.get(start)!.values() }];
    index.set(start, next);
    low.set(start, next);
    next += 1;
    stack.push(start);
    onStack.add(start);
    while (work.length > 0) {
      const top = work[work.length - 1]!;
      const step = top.it.next();
      if (!step.done) {
        const w = step.value;
        if (!index.has(w)) {
          index.set(w, next);
          low.set(w, next);
          next += 1;
          stack.push(w);
          onStack.add(w);
          work.push({ id: w, it: out.get(w)!.values() });
        } else if (onStack.has(w)) {
          low.set(top.id, Math.min(low.get(top.id)!, index.get(w)!));
        }
        continue;
      }
      work.pop();
      if (work.length > 0) {
        const parent = work[work.length - 1]!.id;
        low.set(parent, Math.min(low.get(parent)!, low.get(top.id)!));
      }
      if (low.get(top.id) === index.get(top.id)) {
        const comp: string[] = [];
        let w: string;
        do {
          w = stack.pop()!;
          onStack.delete(w);
          comp.push(w);
        } while (w !== top.id);
        components.push(comp.sort());
      }
    }
  }
  const compOf = new Map<string, number>();
  components.forEach((c, i) => c.forEach((id) => compOf.set(id, i)));
  const cycles = components.filter((c) => c.length > 1).sort((a, b) => b.length - a.length || a[0]!.localeCompare(b[0]!));

  // Layer = longest dependency chain below a component (loops share one layer).
  const level = new Map<number, number>();
  const levelOf = (ci: number, seen: Set<number>): number => {
    const cached = level.get(ci);
    if (cached !== undefined) return cached;
    if (seen.has(ci)) return 0;
    seen.add(ci);
    let best = 0;
    for (const id of components[ci]!) {
      for (const dep of out.get(id)!) {
        const cj = compOf.get(dep)!;
        if (cj !== ci) best = Math.max(best, levelOf(cj, seen) + 1);
      }
    }
    level.set(ci, best);
    return best;
  };
  const byLevel = new Map<number, string[]>();
  for (const id of ids) {
    const l = levelOf(compOf.get(id)!, new Set());
    byLevel.set(l, [...(byLevel.get(l) ?? []), id]);
  }
  const layers = [...byLevel.entries()].sort((a, b) => a[0] - b[0]).map(([l, list]) => ({ level: l, sections: list.sort() }));

  const pathOf = new Map(sections.map((s) => [s.id, s.path]));
  const hotspots = ids
    .map((id) => ({ id, path: pathOf.get(id) ?? '', dependsOn: out.get(id)!.size, usedBy: into.get(id)!.size }))
    .filter((h) => h.dependsOn + h.usedBy > 0)
    .sort((a, b) => b.dependsOn + b.usedBy - (a.dependsOn + a.usedBy) || b.usedBy - a.usedBy || a.id.localeCompare(b.id))
    .slice(0, 12);

  return { layers, cycles, hotspots, edges };
}

// ── Bridge ───────────────────────────────────────────────────────────────────

export interface VibecheckRepoToolsBridge extends RealityRunBridge {
  /** Finds imports that resolve to nothing real. Reads only (streams as tool `vibecheck-reality`). */
  vibecheckRealityCheck(root: string): Promise<RealityCheckReport>;
  /** The repo's sections, their sizes and largest files. Reads only. */
  vibecheckCodeSplit(root: string): Promise<CodeSplitReport>;
  /** Builds the Repo Surgeon report and writes it to `.vibecheck/repo-surgeon.report.json` (streams as tool `vibecheck-surgeon`). */
  vibecheckSurgeonRun(root: string): Promise<SurgeonView>;
  /** The report on disk, or null when there is none yet. */
  vibecheckSurgeonLast(root: string): Promise<SurgeonView | null>;
}
