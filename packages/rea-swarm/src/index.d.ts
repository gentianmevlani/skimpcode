export const REA_EVIDENCE_SCHEMA: 'islx.rea-evidence/v1';
export const KNOWLEDGE_LIBRARY_SCHEMA: 'islx.knowledge-library/v1';
export const DEFAULT_POLYGLOT_TARGETS: readonly string[];

export interface ReaBinaryReceiptSummary {
  readonly evidenceId: string;
  readonly targetLabel: string;
  readonly format: 'mach-o' | 'mach-o-universal' | 'wasm';
  readonly architectures: readonly string[];
  readonly frameworks: readonly string[];
  readonly facets: readonly string[];
  readonly zeroAmbientAuthority: boolean | null;
}

export interface ReaSwarmReport {
  readonly ok: boolean;
  readonly status: string;
  readonly reason?: string;
  readonly targetPath?: string;
  readonly elapsedMs?: number;
  readonly tokensUsed: 0;
  readonly modelInvoked: false;
  readonly solvers?: {
    readonly z3Available: boolean;
    readonly z3Version: string | null;
    readonly z3Path: string | null;
    readonly cvc5Available: boolean;
    readonly cvc5Version: string | null;
    readonly cvc5Path: string | null;
  };
  readonly workers?: readonly { readonly workerId: string; readonly elapsedMs: number }[];
  readonly surface?: {
    readonly surfaceEvidenceId: string;
    readonly topologySummary: Record<string, unknown>;
    readonly binaryReceipts: readonly ReaBinaryReceiptSummary[];
  };
  readonly summary?: {
    readonly dissectedPureUnits: number;
    readonly provenPureUnits: number;
    readonly cruxBearingPureUnits: number;
    readonly dissectedDomainUnits: number;
    readonly provenDomainUnits: number;
    readonly decisionsRequiredDomainUnits: number;
    readonly targetsEmitted: readonly string[];
  };
  readonly cleanroomAudit?: {
    readonly clean: boolean;
    readonly checkedArtifacts: number;
    readonly checkedMarkers: number;
    readonly violations: readonly { readonly artifactName: string; readonly leakedMarker: string }[];
  };
  readonly pureUnits?: readonly Record<string, unknown>[];
  readonly domainUnits?: readonly Record<string, unknown>[];
  readonly crystallization?: {
    readonly ok: boolean;
    readonly code: string;
    readonly totalLibraryEntries: number;
    readonly workspaceCrystallizedCount: number;
    readonly promoted: readonly Record<string, unknown>[];
    readonly deduplicated: readonly Record<string, unknown>[];
  } | null;
}

export interface KnowledgeLibraryIndex {
  readonly schema: string;
  readonly entries: readonly {
    readonly capabilityId: string;
    readonly version: string;
    readonly tier: string;
    readonly exportFnName?: string;
    readonly domainName?: string;
    readonly params?: readonly string[];
    readonly originLanguage?: string;
    readonly approvedBy: string;
    readonly zeroAmbientAuthority?: boolean;
    readonly artifacts: Readonly<Record<string, string>>;
  }[];
}

export interface KnowledgeExecutionResult {
  readonly ok: boolean;
  readonly code: string;
  readonly reason?: string;
  readonly capabilityId?: string;
  readonly version?: string;
  readonly exportFnName?: string;
  readonly boundInputs?: Readonly<Record<string, number>>;
  readonly output?: number;
  readonly wasmSha256?: string;
  readonly resolutionReceiptHash?: string;
  readonly confidence?: number;
  readonly elapsedMs?: number;
  readonly tokensUsed: 0;
  readonly modelInvoked: false;
}

export function inspectBinaryReadOnly(
  targetPathOrBuffer: string | Buffer | Uint8Array,
  options?: { readonly label?: string | null },
): Record<string, unknown>;

export function dissectTargetWithReaSwarm(
  targetPath: string,
  options?: { readonly timeoutMs?: number },
): Promise<Record<string, unknown>>;

export function runReaSwarm(options: {
  readonly targetPath: string;
  readonly workspaceRoot?: string | null;
  readonly targets?: readonly string[];
  readonly crystallize?: boolean;
  readonly approvedBy?: string | null;
  readonly cruxChoices?: Record<string, unknown>;
  readonly decisions?: Record<string, string> | null;
  readonly lockRecommendedDecisions?: boolean;
  readonly verifyBinaryParity?: boolean;
  readonly forbiddenCleanroomMarkers?: readonly string[];
  readonly outDir?: string | null;
  readonly timeoutMs?: number;
}): Promise<ReaSwarmReport>;

export function formatReaSwarmReportMarkdown(report: ReaSwarmReport): string;

export function loadKnowledgeLibrary(workspaceRoot: string): KnowledgeLibraryIndex;

export function executeFromKnowledgeLibrary(
  workspaceRoot: string,
  options: {
    readonly query?: string;
    readonly capabilityId?: string | null;
    readonly inputs?: Record<string, unknown> | null;
    readonly reverifyProofPackage?: boolean;
  },
): Promise<KnowledgeExecutionResult>;
