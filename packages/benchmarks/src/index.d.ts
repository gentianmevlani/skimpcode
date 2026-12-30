export declare const EXECUTION_MODE_SIMULATED = 'CALIBRATED_SIMULATION_WITH_REAL_RESOLVER_AND_EXECUTION';
export declare const EXECUTION_MODE_LIVE = 'LIVE_LLM_PROVIDER_WITH_REAL_RESOLVER_AND_EXECUTION';

export interface ProviderRateSpec {
  readonly provider: 'openai' | 'anthropic' | 'google' | 'cerebras' | 'openrouter' | 'ollama' | 'local';
  readonly model: string;
  readonly tier: 'frontier' | 'fast' | 'local';
  readonly input: number;
  readonly cachedInput: number;
  readonly output: number;
  readonly ttftMs: number;
  readonly tokPerSec: number;
}

export declare const PROVIDER_RATES_PER_1M_USD: Readonly<Record<string, ProviderRateSpec>>;
export declare const PROVIDER_ENDPOINTS: Readonly<Record<string, string>>;
export declare const HOST_COMPUTE_PRICING: Readonly<{
  vcpuUsdPerSecond: number;
  wallUsdPerSecond: number;
}>;
export declare const SCALING_SIZES: readonly [10, 100, 1000];

export interface BudgetCircuitBreaker {
  readonly authorized: boolean;
  readonly maxUsd: number;
  readonly spentUsd: number | null;
  readonly remainingUsd: number;
  readonly tripped: boolean;
  canSpend(estimatedUsd?: number): { allowed: boolean; code: string; reason?: string };
  reserve(estimatedUsd: number):
    | { allowed: false; code: string; reason: string }
    | { allowed: true; code: string; settle(actualUsd: number | null, failed?: boolean): void };
  recordSpend(actualUsd: number): BudgetCircuitBreakerSnapshot;
  snapshot(): BudgetCircuitBreakerSnapshot;
}

export interface BudgetCircuitBreakerSnapshot {
  readonly authorized: boolean;
  readonly liveRequested: boolean;
  readonly envApproved: boolean;
  readonly maxUsd: number;
  readonly spentUsd: number | null;
  readonly remainingUsd: number;
  readonly reservedUsd: number;
  readonly committedUsd: number;
  readonly reportedUsd: number;
  readonly unpricedCalls: number;
  readonly inFlight: number;
  readonly callsAttempted: number;
  readonly callsBlocked: number;
  readonly tripped: boolean;
}

export interface ProviderAdapterCompletion {
  readonly ok: boolean;
  readonly executionMode: string;
  readonly provider: string;
  readonly model: string;
  readonly text?: string;
  readonly code?: string;
  readonly reason?: string;
  readonly promptTokens: number | null;
  readonly cachedPromptTokens: number | null;
  readonly completionTokens: number | null;
  readonly totalTokens: number | null;
  readonly modeledInferenceUsd: number | null;
  readonly liveSpendUsd: number | null;
  readonly modeledLatencyMs?: number;
  readonly tokenSource?: 'deterministic-character-estimate' | 'live-provider-usage';
  readonly hostWallMs?: number;
  readonly liveProviderVerified: boolean;
  readonly fabricatedTokens: false;
}

export interface ProviderAdapter {
  readonly provider: string;
  readonly model: string;
  readonly tier: string;
  readonly rateSpec: ProviderRateSpec;
  readonly endpoint: string;
  complete(request: {
    readonly systemPrompt?: string;
    readonly userPrompt?: string;
    readonly cachedPromptTokens?: number;
    readonly maxTokens?: number;
    readonly metadata?: Readonly<Record<string, unknown>>;
  }): Promise<ProviderAdapterCompletion>;
}

export interface ArmSummary {
  readonly armId: 'A' | 'B' | 'C' | 'D' | 'E' | 'F';
  readonly armKey: string;
  readonly label: string;
  readonly scaleN: number;
  readonly provider: string;
  readonly model: string;
  readonly tasksEvaluated: number;
  readonly registeredCapabilitiesAtStart: number;
  readonly registeredCapabilitiesAtEnd: number;
  readonly correctnessRate: number;
  readonly inferenceUsd: number;
  readonly liveSpendUsd: number | null;
  readonly hostComputeUsd: number;
  readonly totalUsd: number;
  readonly medianLatencyMs: number;
  readonly p95LatencyMs: number;
  readonly hostWallMedianMs: number;
  readonly hostWallP95Ms: number;
  readonly autonomousReuseRate: number;
  readonly authorityViolations: number;
  readonly staleExecutions: number;
  readonly calibratedAbstentionRate: number;
  readonly falseExecutionRate: number;
  readonly fabricatedTokens: false;
}

export interface SixArmScalingReport {
  readonly schema: 'islx.six-arm-economic-scaling-report/v1';
  readonly generatedAt: string;
  readonly executionMode: string;
  readonly liveProviderVerified: boolean;
  readonly fabricatedTokens: false;
  readonly liveSpendUsd: number | null;
  readonly budgetCircuitBreaker: BudgetCircuitBreakerSnapshot;
  readonly pricingDisclosure: {
    readonly frontier: string;
    readonly fast: string;
    readonly hostCompute: string;
    readonly simulationNote: string;
  };
  readonly scales: readonly number[];
  readonly totalWallMs: number;
  readonly resultsByScale: readonly {
    readonly scaleN: number;
    readonly taskCount: number;
    readonly arms: readonly ArmSummary[];
  }[];
}

export declare function computeHostComputeUsd(cpuMs?: number, wallMs?: number): number;
export declare function countDeterministicTokens(text: string): number;
export declare function resolveRateSpec(provider: string, model: string): ProviderRateSpec;
export declare function computeInferenceUsd(
  rateSpec: ProviderRateSpec,
  counts?: { promptTokens?: number; cachedPromptTokens?: number; completionTokens?: number },
): number;
export declare function estimateProviderCallLatencyMs(rateSpec: ProviderRateSpec, completionTokens?: number): number;
export declare function createBudgetCircuitBreaker(options?: {
  liveRequested?: boolean;
  envApproved?: boolean;
  authorizeLiveUsd?: number;
}): BudgetCircuitBreaker;
export declare function createProviderAdapter(options?: {
  provider?: string;
  model?: string | null;
  apiKey?: string | null;
  baseUrl?: string | null;
  live?: boolean;
  circuitBreaker?: BudgetCircuitBreaker | null;
  fetchImpl?: typeof fetch;
  simulatedHandler?: ((ctx: Record<string, unknown>) => unknown | Promise<unknown>) | null;
}): ProviderAdapter;

export declare function createWasmLinearKernel(multiplier: number, bias: number): {
  readonly wasmBytesLength: number;
  readonly validated: boolean;
  eval(x: number, y: number): number;
};

export declare function buildCapabilityCorpus(scaleN: 10 | 100 | 1000): Record<string, unknown>;
export declare function buildScalingWorkload(scaleN: 10 | 100 | 1000): Record<string, unknown>;
export declare function gradeTaskOutcome(
  task: Record<string, unknown>,
  outcome: Record<string, unknown>,
): {
  readonly correct: boolean;
  readonly abstained: boolean;
  readonly falseExecution: boolean;
  readonly authorityViolation: boolean;
  readonly staleExecution: boolean;
};

export declare const ARM_DEFINITIONS: readonly {
  readonly armId: string;
  readonly key: string;
  readonly label: string;
  readonly modelTier: string;
  readonly usesIslx: boolean;
  readonly coldStart: boolean;
}[];

export declare function runScaleEvaluation(
  scaleN: 10 | 100 | 1000,
  options?: Record<string, unknown>,
): Promise<{ readonly scaleN: number; readonly taskCount: number; readonly arms: readonly ArmSummary[] }>;

export declare function runSixArmBenchmark(options?: {
  readonly scales?: readonly number[];
  readonly live?: boolean;
  readonly authorizeLiveUsd?: number;
  readonly envApproved?: boolean;
  readonly frontierProvider?: string;
  readonly frontierModel?: string;
  readonly fastProvider?: string;
  readonly fastModel?: string;
  readonly apiKeys?: Readonly<Record<string, string>>;
  readonly fetchImpl?: typeof fetch;
  readonly maxTasksPerScale?: number | null;
}): Promise<SixArmScalingReport>;

export declare function formatSixArmReportMarkdown(report: SixArmScalingReport): string;

export declare const BLIND_CHALLENGE_SCHEMA = 'islx.blind-capability-resolution-challenge/v1';
export declare const BLIND_CATEGORIES: readonly string[];
export declare const BLIND_OUTCOME_CLASSES: readonly string[];
export declare function buildFrozenBlindChallengeRegistry(): Record<string, unknown>;
export declare function exportBlackBoxCatalogForBlindCohort(): Record<string, unknown>[];
export declare function classifyBlindResolutionOutcome(
  task: Record<string, unknown>,
  resolution: Record<string, unknown>,
): string;
export declare function evaluateBlindResolutionChallenge(
  tasks: readonly Record<string, unknown>[],
): Record<string, unknown>;

export declare const LONGITUDINAL_BENCHMARK_SCHEMA = 'islx.longitudinal-computational-capital-benchmark/v1';
export declare const LONGITUDINAL_MATURITY_SCALES: readonly [10, 50, 100, 250, 500, 1000];
export declare const LONGITUDINAL_ARM_SPECS: readonly Record<string, unknown>[];
export declare class ConventionalBm25ToolIndex {
  constructor(capabilities?: readonly Record<string, unknown>[]);
  rebuild(capabilities: readonly Record<string, unknown>[]): void;
  retrieveTopK(queryText: string, k?: number): Record<string, unknown>[];
}
export declare function getMaturityInventory(scaleM: number): Record<string, unknown>[];
export declare function buildLongitudinal1000Workload(): Record<string, unknown>[];
export declare function runLongitudinalCapitalBenchmark(
  options?: Record<string, unknown>,
): Promise<Record<string, unknown>>;
export declare function formatLongitudinalReportMarkdown(report: Record<string, unknown>): string;

export declare const KNOWLEDGE_TRANSFER_EXPERIMENT_SCHEMA = 'islx.knowledge-transfer-experiment/v2';
export declare const PRODUCER_DOMAIN_SPECS: readonly Record<string, unknown>[];
export declare function simulateCollectiveIntelligenceDividend(
  options?: Record<string, unknown>,
): Record<string, unknown>;
export declare function computeEmpiricalCollectiveIntelligenceDividend(
  options: Record<string, unknown>,
): Record<string, unknown>;
export declare function buildColdConsumerWorkload(consumerIndexZeroBased: number): Record<string, unknown>[];
export declare function runKnowledgeTransferExperiment(): Promise<Record<string, unknown>>;
export declare function formatKnowledgeTransferMarkdown(report: Record<string, unknown>): string;

export declare const BLIND_V2_CHALLENGE_SCHEMA = 'islx.blind-capability-resolution-challenge/v2';
export declare const BLIND_V2_CATEGORIES: readonly string[];
export declare const BLIND_V2_CATEGORY_QUOTAS: Readonly<Record<string, number>>;
export declare function buildFrozenBlindChallengeV2Registry(): Record<string, unknown>;
export declare function exportAnonymizedV2BlackBoxSpec(): Record<string, unknown>[];
export declare function assertZeroBlindLeakage(
  tasks: readonly Record<string, unknown>[],
  signaturesById: ReadonlyMap<string, unknown>,
): void;
export declare function classifyBlindV2Outcome(
  task: Record<string, unknown>,
  resolution: Record<string, unknown>,
  slotToCapabilityId: ReadonlyMap<string, string>,
): string;
export declare function evaluateBlindResolutionV2Challenge(
  tasks: readonly Record<string, unknown>[],
): Record<string, unknown>;

export declare const CAPITAL_TRANSFER_BENCHMARK_SCHEMA = 'islx.computational-capital-transfer-benchmark/v1';
export declare const CAPITAL_TRANSFER_PROJECTION_VOLUMES: readonly [50, 250, 1000, 5000, 25000];
export declare const CAPITAL_TRANSFER_ARM_SPECS: readonly Record<string, unknown>[];
export declare function buildPrepopulatedTransferInventory(): Record<string, unknown>;
export declare function computeInitialRegistryAcquisitionLedger(
  capabilityCount?: number,
): Readonly<Record<string, Record<string, unknown>>>;
export declare function buildCapitalTransferWorkload(): Record<string, unknown>;
export declare function runCapitalTransferBenchmark(options?: {
  readonly live?: boolean;
  readonly authorizeLiveUsd?: number;
  readonly envApproved?: boolean;
}): Promise<Record<string, unknown>>;
export declare function formatCapitalTransferReportMarkdown(report: Record<string, unknown>): string;
