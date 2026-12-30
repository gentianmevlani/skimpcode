import type {
  CapabilityResolutionEngine,
  CapabilitySignature,
  EnvironmentalBindings,
  PermissionScope,
  PortDescriptorInput,
  ResolutionDecision,
  ResolutionResult,
} from '../../capability-resolver/src/index.d.ts';

export interface EconomicLedgerEntry {
  readonly value: number;
  readonly source: 'measured' | string;
}

export interface PromotionCostLedger {
  readonly modelCallUsd: EconomicLedgerEntry;
  readonly autonomousHitRate: EconomicLedgerEntry;
  readonly contractAuthoringUsd: EconomicLedgerEntry;
  readonly contractReviewUsd: EconomicLedgerEntry;
  readonly failedPromotionRate?: EconomicLedgerEntry;
  readonly executionUsd?: EconomicLedgerEntry;
}

export interface CompoundingEngineOptions {
  readonly resolver?: CapabilityResolutionEngine | null;
  readonly registryDir?: string | null;
  readonly minHorizonRuns?: number;
  readonly ledger?: PromotionCostLedger | null;
  readonly allowAssumedInputs?: boolean;
  readonly liveBindings?: EnvironmentalBindings | null;
}

export interface EvaluatePromotionEconomicsOptions {
  readonly candidateName?: string;
  readonly jsSource?: string;
  readonly expectedHorizonRuns?: number;
  readonly expectedRequirementChanges?: number;
  readonly riskTier?: 'fast' | 'verified' | 'critical';
  readonly isOneOffTask?: boolean;
  readonly ledger?: PromotionCostLedger | null;
  readonly allowAssumedInputs?: boolean;
}

export interface EconomicsEvaluationResult {
  readonly decision: 'PROMOTE_TO_FORGE' | 'DECLINE_TO_FORGE';
  readonly code: string;
  readonly reason: string;
  readonly basis?: string;
  readonly expectedHorizonRuns?: number;
  readonly breakEvenTasks?: number | null;
  readonly expectedNetUsd?: number;
}

export interface NormativeContractSpec {
  readonly domainName?: string;
  readonly preconditions?: readonly string[];
  readonly postconditions: readonly string[];
  readonly entityInvariants?: readonly string[];
}

export interface CaptureAndPromoteOptions {
  readonly capId?: string | null;
  readonly version?: string | null;
  readonly agentJsCode?: string | null;
  readonly jsSource?: string | null;
  readonly normativeContract: string | NormativeContractSpec;
  readonly independentTestVectors?: readonly { readonly args: readonly number[]; readonly expected: number | bigint }[] | null;
  readonly proofTimeoutMs?: number;
  readonly expectedHorizonRuns?: number;
  readonly expectedRequirementChanges?: number;
  readonly riskTier?: 'fast' | 'verified' | 'critical';
  readonly isOneOffTask?: boolean;
  readonly ledger?: PromotionCostLedger | null;
  readonly allowAssumedInputs?: boolean;
  readonly title?: string | null;
  readonly summary?: string | null;
  readonly namespace?: string;
  readonly permissionScope?: PermissionScope;
  readonly actionVerbs?: readonly string[];
  readonly domainFacets?: readonly string[];
  readonly entityTargets?: readonly string[];
  readonly triggerPhrases?: readonly string[];
  readonly excludedConcepts?: readonly string[];
  readonly typedInputs?: readonly (string | PortDescriptorInput)[] | null;
  readonly typedOutputs?: readonly (string | PortDescriptorInput)[] | null;
  readonly allowedDomains?: readonly string[] | null;
  readonly environmentalBindings?: EnvironmentalBindings | null;
  readonly requirementSha256?: string | null;
  readonly authorityScopeHash?: string | null;
  readonly dependencySliceHash?: string | null;
  readonly envSchemaHash?: string | null;
  readonly leaseExpiresAtMs?: number | null;
  readonly semanticMeta?: Record<string, unknown>;
  readonly pinnedAssumptions?: Record<string, unknown> | null;
}

export interface CaptureAndPromoteResult {
  readonly ok: boolean;
  readonly promoted: boolean;
  readonly code: string;
  readonly reason?: string;
  readonly capId?: string;
  readonly version?: string;
  readonly key?: string;
  readonly fnName?: string;
  readonly params?: readonly string[];
  readonly loweringTransformations?: readonly Record<string, unknown>[];
  readonly advertisedTargets?: readonly string[];
  readonly environmentalBindings?: EnvironmentalBindings;
  readonly signature?: CapabilitySignature;
  readonly economics?: EconomicsEvaluationResult;
  readonly artifact?: Record<string, unknown>;
}

export interface ResolveOrSynthesizeRequest {
  readonly intent?: string;
  readonly capabilityId?: string | null;
  readonly versionRange?: string;
  readonly inputs?: Readonly<Record<string, unknown>> | readonly (number | bigint)[] | null;
  readonly args?: readonly (number | bigint)[] | null;
  readonly expectedOutput?: Readonly<Record<string, unknown>> | null;
  readonly authority?: {
    readonly scope?: PermissionScope;
    readonly maxScope?: PermissionScope;
    readonly allowedScopes?: readonly PermissionScope[];
    readonly approvalGrant?: unknown;
  } | null;
  readonly domain?: string | null;
  readonly liveBindings?: EnvironmentalBindings | null;
  readonly nowMs?: number;
  readonly synthesizeFn?: ((ctx: Record<string, unknown>) => Promise<Partial<CaptureAndPromoteOptions> & { llmTokensUsed?: number }>) | null;
  readonly agentJsCode?: string | null;
  readonly normativeContract?: string | NormativeContractSpec | null;
  readonly version?: string | null;
  readonly expectedHorizonRuns?: number;
  readonly requirementSha256?: string | null;
  readonly environmentalBindings?: EnvironmentalBindings | null;
}

export interface ResolveOrSynthesizeResult {
  readonly ok: boolean;
  readonly decision: ResolutionDecision;
  readonly previousDecision?: ResolutionDecision;
  readonly resynthesized?: boolean;
  readonly synthesized?: boolean;
  readonly code: string;
  readonly reason?: string | null;
  readonly capabilityId?: string;
  readonly version?: string;
  readonly key?: string;
  readonly runtime?: string;
  readonly executed: boolean;
  readonly result?: number | null;
  readonly resultBigInt?: bigint | null;
  readonly results?: readonly number[] | null;
  readonly autonomousReuse: boolean;
  readonly llmTokensUsed: number;
  readonly resolution?: ResolutionResult;
  readonly promotion?: CaptureAndPromoteResult;
  readonly execution?: Record<string, unknown>;
  readonly targetCapabilityId?: string | null;
  readonly invalidatedDiagnostics?: readonly Record<string, unknown>[];
}

export interface CompoundingEngine {
  captureAndPromoteJs(options: CaptureAndPromoteOptions): Promise<CaptureAndPromoteResult>;
  evaluatePromotionEconomics(options?: EvaluatePromotionEconomicsOptions): EconomicsEvaluationResult;
  resolveOrSynthesize(request?: ResolveOrSynthesizeRequest): Promise<ResolveOrSynthesizeResult>;
  setLiveBindings(bindings: EnvironmentalBindings | null): void;
  getStats(): {
    readonly totalRequests: number;
    readonly autonomousExecutions: number;
    readonly abstentions: number;
    readonly invalidations: number;
    readonly syntheses: number;
    readonly promotions: number;
    readonly declinedPromotions: number;
    readonly falseExecutions: number;
    readonly totalLlmTokensUsed: number;
    readonly autonomousReuseRate: number;
    readonly registeredCapabilities: { readonly uniqueCapabilities: number; readonly totalVersions: number };
    readonly registryDir: string;
  };
  readonly resolver: CapabilityResolutionEngine;
  readonly registry: Record<string, unknown>;
}

export declare function createCompoundingEngine(options?: CompoundingEngineOptions): CompoundingEngine;

export type KnowledgeType = 'text' | 'list' | 'table' | 'count' | 'counts' | 'stream' | 'history' | 'events' | 'transactions' | 'observations' | 'pair' | 'integer';
export type KnowledgeEvent = [string] | [string, string] | [string, string, number];
export type KnowledgeValue = string | string[] | string[][] | number | number[] | KnowledgeEvent[] |
  (string | [string, number])[][];
export interface KnowledgeExample { input: KnowledgeValue; output: KnowledgeValue }
export interface KnowledgeStep {
  id: string;
  map: boolean;
  input: KnowledgeType;
  output: KnowledgeType;
}
export interface KnowledgeRules {
  tags: string[]; arities: number[]; roots: boolean[]; pairs: Record<string, string>;
}
export interface SnapshotRules {
  tags: string[]; arities: number[]; parts: [string | KnowledgeRules, string | KnowledgeRules];
}
export interface KnowledgeWitness {
  length: number; candidates: number; inputHash: string; outputHash: string;
}
export interface KnowledgeProgram {
  merge?: 'append' | 'prepend' | 'replace' | 'foldNormalizedHistory' | 'foldSnapshots';
  rules?: KnowledgeRules | SnapshotRules;
  id: string;
  input: KnowledgeType;
  output: KnowledgeType;
  steps: KnowledgeStep[];
  size: number;
  generation: number;
}
export interface KnowledgeSnapshot {
  head: string;
  signature: object;
  body: { scope: string; entries: (KnowledgeProgram & {
    hits: number; exposures: number; revoked: boolean;
    inputHashes?: string[]; creditCases?: string[]; witnesses?: KnowledgeWitness[];
    selection?: Record<string, { trials: number; attempts: number; uses: number; operations: number; credits?: string[] }>;
    trainingHash: string; verificationHash: string; checked: number;
  })[] };
}
export type HistoryPair = [initial: string[], a: string[], b: string[]];
export interface HistoryAnalysis {
  id: string;
  trainingHash: string;
  checkHash: string;
  testedPairs: number;
  observed: [string, string][];
  rejected: { pair: [string, string]; witness: number }[];
  races: { index: number; unsafe: ('A' | 'B')[]; sameSerialResult: boolean }[];
  operations: number;
}
export interface KnowledgeCompiler {
  solve(task: {
    input: KnowledgeType; output: KnowledgeType; training: KnowledgeExample[];
    oracle?: (input: KnowledgeEvent[] | string[][]) => KnowledgeValue;
    schedule?: 'cost' | 'estimated' | 'balanced';
    normalization?: boolean; budget?: number; capacity?: number; guided?: boolean; simpleFirst?: boolean; mode?: 'static' | 'exact' | 'all' | 'selected';
  }): { attempts: number; operations: number; states: number; accessible: number; active: number; witnesses?: KnowledgeWitness[] } &
    ({ ok: true; program: KnowledgeProgram; replayed?: boolean } | { ok: false; reason: string });
  verify(id: string, checks: KnowledgeExample[], options?: { learn?: boolean }): { ok: boolean; operations: number };
  execute(id: string, input: KnowledgeValue): { output: KnowledgeValue; operations: number };
  emitTransform(id: string, request: { source: string; symbol: string; checks: KnowledgeExample[] }): {
    text: string;
    edit: { start: number; end: number; before: string; after: string };
    evidence: { beforeHash: string; afterHash: string; checksHash: string; passed: number; baselineFailures: number };
  };
  analyzeHistories(id: string, training: HistoryPair[], checks: HistoryPair[]): HistoryAnalysis;
  checkpoint(): KnowledgeSnapshot;
  revoke(id: string): string[];
}
export declare function createKnowledgeCompiler(options: {
  scope: string; currentScope(): string; publicKey: string; privateKey?: string;
} & ({ snapshot: KnowledgeSnapshot; expectedHead: string } | { snapshot?: never; expectedHead?: never })): KnowledgeCompiler;
