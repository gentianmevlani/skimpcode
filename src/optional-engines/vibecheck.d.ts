// Only the API consumed by this desktop export. The optional packages are
// loaded by guarded dynamic imports. Absence still disables their features.
type Atlas = import('../../electron/workspace-atlas').AtlasFileInspection;
type Hit = import('../workspace/morf/apps/desktop/shared/hub-api').CodeMapHit;
type Impact = import('../workspace/morf/apps/desktop/shared/hub-api').CodeMapImpact;
export interface CodeGraph {
  readonly files: readonly { readonly path: string; readonly language: string; readonly size: number }[];
}
export declare function buildCodeGraph(options: { projectRoot: string; exclude: string[] }): Promise<CodeGraph>;
export declare function fileNeighbors(graph: CodeGraph, path: string): Pick<Atlas, 'imports' | 'importedBy' | 'symbols'>;
export declare function searchCodeGraph(graph: CodeGraph, query: string, limit?: number): Hit[];
export declare function impactOf(graph: CodeGraph, target: Impact['target'], options?: { direction: Impact['direction'] }): Impact;
export declare function timelineOf(root: string): Promise<import('../workspace/morf/apps/desktop/shared/code-atlas').AtlasTimeline>;
export declare function atlasData(graph: CodeGraph, options: { projectName: string }): import('../workspace/morf/apps/desktop/shared/code-atlas').AtlasData;
export declare function findRoute(graph: CodeGraph, from: string, to: string): import('../workspace/morf/apps/desktop/shared/code-atlas').AtlasRoute;
export declare function fogOf(graph: CodeGraph, root: string): Promise<import('../workspace/morf/apps/desktop/shared/code-atlas').AtlasFog>;
export declare function archaeologyOf(root: string, graph: CodeGraph, target: string): Promise<import('../workspace/morf/apps/desktop/shared/code-atlas').AtlasArchaeology>;

// Checks (electron/vibecheck-jobs.ts).
type Severity = import('../../shared/vibecheck').VibeSeverity;
export interface ScanFinding {
  readonly engine: string;
  readonly ruleId?: string;
  readonly category: string;
  readonly severity: Severity;
  readonly file: string;
  readonly line: number;
  readonly message: string;
  readonly evidence: string;
  readonly suggestion?: string;
  readonly confidence: number;
  readonly fingerprint: string;
}
export interface RepoScan {
  readonly root: string;
  readonly filesScanned: number;
  readonly filesSkipped: readonly string[];
  readonly engines: readonly string[];
  readonly failures: readonly import('../../shared/vibecheck').VibeFailure[];
  readonly findings: readonly ScanFinding[];
  readonly suppressed: number;
  readonly bySeverity: Readonly<Record<Severity, number>>;
  readonly byEngine: Readonly<Record<string, number>>;
}
type Health = import('../../shared/vibecheck').VibeHealth;
export declare function scanRepository(root: string, options?: { registryLookups?: boolean; ignoreDirs?: readonly string[]; files?: readonly string[] }): Promise<RepoScan>;
export declare function healthScore(findings: readonly ScanFinding[], filesScanned: number): Health;
export declare function toSarif(scan: RepoScan): object;
export declare function toMarkdown(scan: RepoScan, options?: { title?: string; health?: Health }): string;
export declare function addIgnoreEntry(root: string, entry: { path: string; rule?: string }): Promise<{ file: string; line: string; added: boolean }>;

// Added by scripts/bundle-vibecheck.mjs from the WholeStack desktop app.
type Structure = import('../../shared/vibecheck').StructureReport;
type Failed = { readonly ok: false; readonly error: string };
export declare function runRealityCheck(root: string, options?: { ignoreDirs?: readonly string[] }): Promise<({ readonly ok: true } & import('../../shared/vibecheck').RealityReport) | Failed>;
export declare function codeSplit(root: string): ({ readonly ok: true } & Pick<Structure, 'basis' | 'totals' | 'truncated' | 'note' | 'sections' | 'largeFiles'>) | Failed;
export declare function buildSurgeonReport(root: string): { readonly architecture: { readonly sections: readonly unknown[] }; readonly findings: Structure['notes']; readonly migration: { readonly plan: { readonly steps: Structure['plan'] } } };
export declare function surgeonInsights(sections: readonly unknown[]): Pick<Structure, 'cycles'>;
export declare function buildRoast(input: { root: string; source: 'scan'; ranAt: string; findings: readonly { file: string; line: number; severity: Severity; ruleId: string | null; engine: string; category: string; message: string }[]; score: number | null; grade: string | null }): import('../../shared/vibecheck').RoastReport;
