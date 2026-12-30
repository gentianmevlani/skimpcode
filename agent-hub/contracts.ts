// Desktop wire types from ISLX Core d779188. No runtime implementations are bundled here.
import type { DetectedApp } from './detect.js';
import type { PreviewReport } from './preview.js';
import type { Governance, Usage } from './runtimes/types.js';
export type { RuntimeStatus } from './runtimes/types.js';

export interface RemoteInfo { readonly name: string; readonly url: string }

export interface WorktreeInfo { readonly path: string; readonly head: string | null; readonly branch: string | null; readonly detached: boolean }

export interface ProjectBaseline {
  readonly schema: 1;
  readonly id: string;
  readonly name: string;
  /** The working directory the owner continues in (the original folder, or the clone). */
  readonly root: string;
  readonly source: { readonly kind: 'local' | 'git'; readonly location: string };
  readonly importedAt: string;
  readonly git: {
    readonly head: string | null;
    readonly branch: string | null;
    readonly detached: boolean;
    readonly remotes: readonly RemoteInfo[];
    readonly worktrees: readonly WorktreeInfo[];
    readonly branches: readonly string[];
    readonly stashCount: number;
    readonly commitCount: number;
    readonly dirtyFiles: readonly string[];
    readonly statusHash: string;
    readonly shallow: boolean;
  };
  readonly app: DetectedApp | null;
  /** Evidence that importing did not change the working tree. */
  readonly mutation: { readonly statusBefore: string; readonly statusAfter: string; readonly unchanged: boolean };
}

export type FactStatus = 'confirmed' | 'inferred';

export interface Evidence { readonly file: string; readonly line?: number }

export interface Fact<T> { readonly value: T; readonly status: FactStatus; readonly evidence: readonly Evidence[] }

export interface RouteInfo {
  readonly path: string;
  readonly kind: 'page' | 'api' | 'layout' | 'route-handler' | 'middleware';
  readonly router: 'app' | 'pages';
  readonly file: string;
  readonly methods: readonly string[];
}

export interface SymbolInfo { readonly name: string; readonly kind: string; readonly file: string; readonly line: number; readonly exported: boolean; readonly fanIn: number }

export interface ModelInfo { readonly name: string; readonly fields: readonly string[]; readonly relations: readonly { readonly field: string; readonly to: string }[] }

export interface Fingerprint {
  readonly head: string | null;
  /** Hash over every tracked blob + dirty-file content. Equal fingerprints mean equal sources. */
  readonly tree: string;
  /** path → blob/content hash; the diff of two maps is the exact changed set. */
  readonly files: Readonly<Record<string, string>>;
}

export interface ProjectModel {
  readonly schema: 1;
  readonly projectId: string;
  readonly builtAt: string;
  readonly fingerprint: Fingerprint;
  readonly architecture: {
    readonly framework: Fact<string> | null;
    readonly router: Fact<'app' | 'pages' | 'both'> | null;
    readonly packageManager: Fact<string>;
    readonly language: Fact<'typescript' | 'javascript'>;
    readonly appDir: string;
  };
  readonly routes: readonly Fact<RouteInfo>[];
  readonly symbols: readonly SymbolInfo[];
  readonly modules: readonly { readonly id: string; readonly files: number; readonly symbols: number }[];
  /** Product-level features. Always inferred: they are names derived from routes and folders. */
  readonly features: readonly Fact<{ readonly name: string; readonly routes: readonly string[] }>[];
  readonly database: {
    readonly engine: Fact<string> | null;
    readonly models: readonly Fact<ModelInfo>[];
  };
  readonly tests: {
    readonly framework: string | null;
    readonly files: readonly string[];
    readonly commands: DetectedApp['commands'];
  };
  readonly requirements: {
    readonly islFiles: readonly string[];
    /** `none-found` means no ISL/spec files exist; it never means the app has no requirements. */
    readonly status: 'declared' | 'none-found';
  };
  readonly graph: { readonly files: number; readonly symbols: number; readonly edges: number };
}

export interface FileChange { readonly path: string; readonly status: 'added' | 'modified' | 'deleted' | 'renamed' }

export interface ConflictReport {
  /** Other open tasks that changed at least one of the same files. */
  readonly withTasks: readonly { readonly taskId: string; readonly files: readonly string[] }[];
  /** The owner's uncommitted files that this task also changes. */
  readonly withOwnerEdits: readonly string[];
  /** True when merging into the owner's current branch would conflict textually. */
  readonly mergeConflicts: boolean;
  readonly baseMoved: boolean;
}

export type CheckId = 'test' | 'lint' | 'typecheck' | 'build';

export type CheckStatus = 'pass' | 'fail' | 'timeout' | 'skipped';

export interface CheckResult {
  readonly id: CheckId;
  readonly command: readonly string[];
  readonly status: CheckStatus;
  readonly exitCode: number | null;
  readonly ms: number;
  readonly reason?: string;
  /** Counts parsed from the runner's own summary when it printed one; null when it did not. */
  readonly counts: { readonly passed: number | null; readonly failed: number | null } | null;
  readonly outputTail: string;
}

export interface CheckComparison {
  /** Passed at baseline, fails now. */
  readonly regressions: readonly CheckId[];
  /** Failed at baseline, passes now. */
  readonly fixed: readonly CheckId[];
  /** Failing at baseline and still failing: not caused by this change. */
  readonly preexistingFailures: readonly CheckId[];
  /** More failed tests now than at baseline, when both runs printed counts. */
  readonly testFailureDelta: number | null;
}

export interface VibecheckDelta {
  readonly ran: boolean;
  readonly baselineFindings: number;
  readonly afterFindings: number;
  readonly introduced: readonly { readonly severity: string; readonly engine: string; readonly file: string; readonly line: number; readonly message: string }[];
  readonly resolved: number;
  /** Engines that failed to run: they reported nothing, which is not the same as clean. */
  readonly engineFailures: number;
  readonly note: string;
}

export interface ShipgateReport {
  readonly status: 'ran' | 'unavailable';
  readonly decision: 'CLEAR' | 'BLOCKED' | 'UNVERIFIED' | null;
  readonly gates: readonly string[];
  readonly evidence: readonly { readonly id: string; readonly result: string; readonly claim: string }[];
  readonly reasons: readonly string[];
  /**
   * What this run covered. Imported repositories have no ISL, so ShipGate's requirement-level proof
   * cannot apply; this scan is the repository-wide advisory gate set only.
   */
  readonly coverage: 'repository-gates-only' | 'none';
  readonly requirementsEvaluated: number;
  readonly note: string;
}

export interface AcceptanceCriterion {
  readonly description: string;
  /** A command that must exit 0 in the task worktree. Without one the criterion is reported as unchecked. */
  readonly command?: readonly string[];
  /** A page the preview must serve (and optionally contain text). Needs a dev script. */
  readonly page?: { readonly path: string; readonly contains?: string };
}

export interface AcceptanceResult {
  readonly description: string;
  readonly kind: 'command' | 'page' | 'unchecked';
  readonly status: 'pass' | 'fail' | 'unchecked';
  readonly detail: string;
}

export type VerdictStatus = 'verified' | 'verified-with-limits' | 'answered' | 'needs-review' | 'failed' | 'cancelled';

export interface Verdict { readonly status: VerdictStatus; readonly reasons: readonly string[]; readonly limits: readonly string[] }

export interface ReceiptBody {
  readonly schema: 1;
  readonly receiptId: string;
  readonly task: { readonly id: string; readonly objective: string; readonly acceptance: readonly AcceptanceCriterion[]; readonly createdAt: string; readonly selection?: { readonly page: string; readonly element: string; readonly text: string; readonly confidence: string; readonly files: readonly string[] } };
  readonly project: {
    readonly id: string; readonly name: string; readonly root: string;
    readonly baseCommit: string; readonly baseBranch: string | null;
    readonly ownerDirtyAtStart: readonly string[]; readonly carriedDirty: boolean;
    readonly intelligenceFingerprint: string;
  };
  readonly agent: { readonly id: string; readonly name: string; readonly vendor: string; readonly version: string | null; readonly model: string | null; readonly governance: Governance; readonly authMethod: string; readonly sessionId: string | null };
  readonly context: { readonly files: readonly string[]; readonly modelRebuilt: boolean; readonly notes: readonly string[] };
  readonly authorization: {
    readonly contractHash: string | null;
    readonly journal: { readonly entries: number; readonly chainOk: boolean; readonly headHash: string | null };
    readonly granted: number; readonly denied: number; readonly escalated: number;
    readonly deniedActions: readonly string[];
    /** Changed paths that failed post-run authorization and were reverted before the result was kept. */
    readonly revertedPaths: readonly string[];
    readonly coverage: string;
  };
  readonly execution: { readonly startedAt: string; readonly endedAt: string; readonly attempts: number; readonly stopReason: string; readonly ok: boolean; readonly commands: readonly string[]; readonly error?: string; readonly answer?: string };
  readonly usage: Usage;
  readonly changes: { readonly files: readonly FileChange[]; readonly added: number; readonly removed: number; readonly patchSha256: string; readonly patchBytes: number; readonly patchFile: string; readonly sensitive: readonly string[] };
  readonly verification: {
    readonly baselineChecks: readonly CheckResult[];
    readonly afterChecks: readonly CheckResult[];
    readonly comparison: CheckComparison;
    readonly acceptance: readonly AcceptanceResult[];
    readonly vibecheck: VibecheckDelta;
    readonly shipgate: { readonly baseline: ShipgateReport | null; readonly after: ShipgateReport };
    readonly preview: PreviewReport | null;
    /** Each Jarix check run in the task worktree (`jarix check --json`), in order; the last one is final. */
    readonly jarix?: readonly { readonly attempt: number; readonly final: boolean; readonly ok: boolean; readonly payload: unknown }[];
  };
  /** Test files the agent tried to add. Volition refuses agent edits to evaluators; an added file is kept for the owner to review. */
  readonly proposedTests: readonly { readonly path: string; readonly status: string; readonly sha256: string | null; readonly eligible: boolean; readonly file: string | null }[];
  /** Tests the owner supplied with the task; these are the evaluators, authored by a human. */
  readonly ownerTests: readonly { readonly path: string; readonly sha256: string }[];
  readonly conflicts: ConflictReport | null;
  readonly verdict: Verdict;
}

export interface LifecycleEntry {
  readonly seq: number;
  readonly at: string;
  readonly type: 'created' | 'accepted' | 'rejected' | 'discarded' | 'committed' | 'merged' | 'pushed' | 'privileged-approval' | 'tests-approved' | 'undone';
  readonly by: string;
  readonly detail: string;
  readonly prev: string;
  readonly hash: string;
}

export interface ExecutionReceipt {
  readonly body: ReceiptBody;
  readonly bodyHash: string;
  readonly lifecycle: readonly LifecycleEntry[];
}
