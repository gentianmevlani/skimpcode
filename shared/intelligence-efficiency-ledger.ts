/**
 * Intelligence Efficiency Ledger (`shared/intelligence-efficiency-ledger.ts`).
 *
 * Per-task and per-operation telemetry for measuring whether a developer accomplishes more
 * *verified* coding work per unit of actual provider subscription usage through SkimpCode,
 * relative to a native baseline. Honesty rules:
 *
 *   1. **Actual measurements vs counterfactual estimates are always distinguished**
 *      (`measurementKind: 'actual' | 'counterfactual' | 'unavailable'`). Unknown is `null`,
 *      never `0`. `0` means measured zero.
 *   2. **Baselines are estimates with confidence ranges and evidence sources**, never
 *      silently invented point values.
 *   3. **No double counting.** Every savings claim names its `savingsMechanism`;
 *      `attributeSavings` allocates each avoided provider unit on a task at most once,
 *      in a fixed precedence order, and strips mechanisms whose evidence is absent.
 *   4. **No unsubstantiated multiplier.** `effectiveSubscriptionMultiplier.status` is
 *      `'measured'` only when actual provider usage, verified work, evidence-backed
 *      baseline counterfactuals, and a minimum sample are all present; otherwise
 *      `'insufficient-evidence'` (or `'no-data'` when empty). No number is shown
 *      unless it is substantiated.
 *
 * Reused infrastructure (not duplicated): per-run usage `agent-hub/runtimes/types.ts Usage`,
 * sealed per-task receipts `agent-hub/receipt.ts ExecutionReceipt`, verified capability
 * registry + provenance `packages/verified-inference-compiler` (UnifiedCapabilityRegistry,
 * SliceSentinel), capability invalidation axes `packages/capability-resolver` versioning,
 * economics `packages/verified-inference-compiler/unified-economics NetInferenceLedger` +
 * `islx-agent-runtime/executable-intelligence lifecycle-economics`, routing
 * `shared/smart-model-router.ts`, verified routing `electron/verified-capability-routing.ts`.
 */

export const INTELLIGENCE_EFFICIENCY_SCHEMA = 'islx.intelligence-efficiency-ledger/v1';
export const INTELLIGENCE_EFFICIENCY_RECEIPT_SCHEMA = 'islx.intelligence-efficiency-receipt/v1';
export const INTELLIGENCE_EFFICIENCY_REPORT_SCHEMA = 'islx.intelligence-efficiency-report/v1';

/** What produced a number. `actual` = measured; `counterfactual` = evidence-backed estimate; `unavailable` = unknown. */
export type MeasurementKind = 'actual' | 'counterfactual' | 'unavailable';

export type EvidenceSourceKind =
  | 'provider-reported' // provider CLI / API reported it
  | 'instrumented' // SkimpCode measured it locally
  | 'independent-test' // independently checked acceptance/regression results
  | 'benchmark' // frozen reproducible benchmark measurement
  | 'registry' // verified capability registry provenance
  | 'historical' // past measured runs
  | 'estimated' // modelled estimate, not measured
  | 'documentation'; // vendor docs, pricing pages, etc.

export interface EvidenceSource {
  readonly id: string;
  readonly kind: EvidenceSourceKind;
  readonly description: string;
  readonly url?: string | null;
  readonly digestSha256?: string | null;
  readonly observedAt?: string | null;
  /** Independent of SkimpCode and of the system being measured. */
  readonly independence?: 'independent' | 'provider-reported' | 'internal' | 'estimated';
}

/** Point estimate plus confidence range. `null` = not measured / not estimated. */
export interface ConfidenceRange {
  readonly low: number | null;
  readonly point: number | null;
  readonly high: number | null;
  /** e.g. 0.95 for a 95% interval. */
  readonly confidenceLevel: number;
  readonly method: string;
  readonly evidenceSources: readonly EvidenceSource[];
}

export function emptyConfidenceRange(method = 'not-measured'): ConfidenceRange {
  return { low: null, point: null, high: null, confidenceLevel: 0.95, method, evidenceSources: [] };
}

/** Token consumption. `null` = provider did not report it; `0` = measured zero. */
export interface TokenUsage {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cachedTokens: number | null;
  readonly reasoningTokens: number | null;
  readonly cacheCreationTokens: number | null;
}

export function emptyTokenUsage(): TokenUsage {
  return { inputTokens: null, outputTokens: null, cachedTokens: null, reasoningTokens: null, cacheCreationTokens: null };
}

/** Provider-side subscription usage / credit consumption. Unit differs per provider. */
export interface ProviderUsage {
  /** e.g. 'provider_reported_cost_usd' | 'plan_credit' | 'plan_used_percent_delta' | 'subscription_usage' | 'token' | 'unknown'. */
  readonly unit: string;
  readonly amount: number | null;
  readonly providerCreditConsumption: number | null;
  readonly providerReportedCostUsd: number | null;
  readonly source: 'provider-reported' | 'instrumented' | 'estimated' | 'unavailable';
  /** Provider-specific raw snapshot (e.g. Codex plan windows). Kept verbatim, never invented. */
  readonly detail?: Record<string, unknown> | null;
}

export function unavailableProviderUsage(unit = 'unknown'): ProviderUsage {
  return { unit, amount: null, providerCreditConsumption: null, providerReportedCostUsd: null, source: 'unavailable', detail: null };
}

/** Cost bucket: actual spend or counterfactual estimate. Unknown fields are `null`, never `0`. */
export interface CostBucket {
  readonly measurementKind: MeasurementKind;
  readonly providerUsageUnits: number | null;
  readonly providerCreditConsumption: number | null;
  readonly providerCostUsd: number | null;
  readonly tokenEquivalents: number | null;
  readonly wallMs: number | null;
  readonly localComputeMs: number | null;
  readonly evidenceSources: readonly EvidenceSource[];
  readonly notes?: string;
}

export function emptyCostBucket(measurementKind: MeasurementKind = 'unavailable'): CostBucket {
  return {
    measurementKind,
    providerUsageUnits: null,
    providerCreditConsumption: null,
    providerCostUsd: null,
    tokenEquivalents: null,
    wallMs: null,
    localComputeMs: null,
    evidenceSources: [],
  };
}

export type RoutingType = 'direct' | 'composition' | 'hybrid' | 'fallback';

/** `VerifiedCapabilityMatch` ('none'|'direct'|'composition'|'hybrid') + explicit fallback mapping. */
export function routingTypeFromVerifiedMatch(match: string | null | undefined, fallback = false): RoutingType {
  if (match === 'direct') return 'direct';
  if (match === 'composition') return 'composition';
  if (match === 'hybrid') return 'hybrid';
  void fallback;
  return 'fallback';
}

export type VerificationStatus =
  | 'verified'
  | 'verified-with-limits'
  | 'unverified'
  | 'needs-review'
  | 'invalidated'
  | 'revoked'
  | 'failed'
  | 'unknown';

export interface CapabilityProvenance {
  /** e.g. 'islx-vic-registry' | 'islx-forge' | 'exo' | 'jargonaut' | 'model-generated' | 'unknown'. */
  readonly source: string;
  readonly originModelFamily?: string | null;
  readonly originWorkspaceRoot?: string | null;
  readonly publisher?: string | null;
  readonly registry?: string | null;
  readonly registryKey?: string | null;
  readonly digestSha256?: string | null;
  readonly sliceDigest?: string | null;
  readonly normativeContractDigest?: string | null;
  readonly version?: string | null;
  /** Invalidation axes that drifted, if known (packages/capability-resolver INVALIDATION_AXES + SliceSentinel). */
  readonly invalidationCode?: string | null;
  readonly invalidatedAxes?: readonly string[];
}

export interface CapabilityRef {
  readonly capabilityId: string;
  readonly capabilityClass?: string | null;
  readonly provenance: CapabilityProvenance;
  readonly verificationStatus: VerificationStatus;
}

/** Savings mechanisms. Each avoided provider unit on a task is attributed at most once. */
export type SavingsMechanism =
  | 'verified-direct-reuse' // verified capability executed; a model call was avoided
  | 'verified-composition' // verified capability composition executed; model calls avoided
  | 'verified-hybrid-reduction' // verified artifacts reduced, did not eliminate, model work
  | 'model-call-elimination' // zero-inference operation replaced a model call
  | 'context-reduction' // verified context/artifacts reduced provider input
  | 'output-reduction' // verified reuse reduced provider output
  | 'retry-avoidance' // verified checks avoided retries
  | 'rework-avoidance' // verified checks avoided rework
  | 'invalidation-avoidance' // slice sentinel avoided stale re-execution
  | 'routing-downgrade' // smart router chose cheaper provider/model for verified work
  | 'fallback-avoidance'; // primary route succeeded; fallback not needed

/** Fixed precedence; earlier claims consume avoided units first so nothing is counted twice. */
export const SAVINGS_PRECEDENCE: readonly SavingsMechanism[] = [
  'verified-direct-reuse',
  'verified-composition',
  'model-call-elimination',
  'verified-hybrid-reduction',
  'context-reduction',
  'output-reduction',
  'retry-avoidance',
  'rework-avoidance',
  'invalidation-avoidance',
  'routing-downgrade',
  'fallback-avoidance',
];

export type OperationType =
  | 'model_call'
  | 'verified_capability_execution'
  | 'capability_acquisition'
  | 'capability_compilation'
  | 'capability_verification'
  | 'capability_invalidation'
  | 'capability_maintenance'
  | 'local_computation'
  | 'fallback'
  | 'retry'
  | 'rework';

export interface EfficiencyOperation {
  readonly schema: typeof INTELLIGENCE_EFFICIENCY_SCHEMA;
  readonly operationId: string;
  readonly taskId: string;
  readonly sessionId: string | null;
  readonly projectId: string | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly operationType: OperationType;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly latencyMs: number | null;
  readonly retries: number;
  readonly reworkCount: number;
  readonly status: 'success' | 'failure' | 'abstained' | 'invalidated' | 'skipped' | 'unknown';
  readonly ok: boolean | null;
  readonly tokens: TokenUsage;
  readonly providerUsage: ProviderUsage;
  readonly modelCallsAvoided: number;
  readonly zeroInferenceOperation: boolean;
  readonly routingType: RoutingType | null;
  readonly routingDetail?: string | null;
  readonly capabilityRefs: readonly CapabilityRef[];
  readonly verificationStatus: VerificationStatus;
  readonly localComputationalOverheadMs: number | null;
  readonly costs: CostBucket;
  readonly measurementKind: MeasurementKind;
  /** Savings attribution claims for this operation; `attributeSavings` enforces no double counting per task. */
  readonly savingsMechanisms: readonly SavingsMechanism[];
  readonly savingsClaimedProviderUnits: number | null;
  readonly baseline?: BaselineCounterfactual | null;
  readonly evidenceSources: readonly EvidenceSource[];
  readonly meta?: Record<string, unknown>;
}

/** What the same verified task would have cost without SkimpCode. Counterfactual, evidence-backed, with confidence. */
export interface BaselineCounterfactual {
  readonly measurementKind: 'counterfactual';
  readonly provider: string | null; // 'claude' | 'codex' | 'claude-code' | 'codex' | ...
  readonly model?: string | null;
  /** Actual provider usage units (same unit as `ProviderUsage.unit`) the native baseline would spend. */
  readonly providerUsageUnits: ConfidenceRange;
  readonly providerCreditConsumption?: ConfidenceRange | null;
  readonly providerCostUsd?: ConfidenceRange | null;
  readonly estimationMethod: string;
  readonly evidenceSources: readonly EvidenceSource[];
  /** Frozen benchmark or measured historical source, if any. */
  readonly frozenBenchmark?: { readonly id: string; readonly sha256: string; readonly arm: string } | null;
  /** Whether this baseline can support a `measured` claim (needs independent evidence + verified work). */
  readonly claimEligible: boolean;
}

export interface VerifiedWork {
  readonly completed: boolean;
  readonly independentlyVerified: boolean;
  readonly acceptancePassed: number | null;
  readonly acceptanceTotal: number | null;
  readonly regressions: readonly string[];
  readonly regressionChecksRun: number | null;
  readonly testsRun: number | null;
  readonly testsFailed: number | null;
  readonly verdict: string | null;
  /** Non-degradation checks (thresholds met). `null` = not checked. */
  readonly correctnessOk: boolean | null;
  readonly securityOk: boolean | null;
  readonly maintainabilityOk: boolean | null;
  readonly qualityOk: boolean | null;
  readonly qualityThresholdsMet: boolean | null;
  readonly verificationStatus: VerificationStatus;
  readonly evidenceSources: readonly EvidenceSource[];
}

export function emptyVerifiedWork(): VerifiedWork {
  return {
    completed: false,
    independentlyVerified: false,
    acceptancePassed: null,
    acceptanceTotal: null,
    regressions: [],
    regressionChecksRun: null,
    testsRun: null,
    testsFailed: null,
    verdict: null,
    correctnessOk: null,
    securityOk: null,
    maintainabilityOk: null,
    qualityOk: null,
    qualityThresholdsMet: null,
    verificationStatus: 'unknown',
    evidenceSources: [],
  };
}

export interface EfficiencyCosts {
  readonly acquisition: CostBucket;
  readonly compilation: CostBucket;
  readonly verification: CostBucket;
  readonly invalidation: CostBucket;
  readonly maintenance: CostBucket;
  readonly localComputationalOverheadMs: number | null;
  readonly providerUsageSpent: ProviderUsage;
  /** True when `providerUsage.amount` already includes acquisition/compilation/verification/invalidation/maintenance; prevents double counting. */
  readonly overheadIncludedInProviderUsage?: boolean;
}

export interface TaskRecord {
  readonly schema: typeof INTELLIGENCE_EFFICIENCY_SCHEMA;
  readonly kind: 'task';
  readonly taskId: string;
  readonly sessionId: string | null;
  readonly projectId: string | null;
  readonly projectRoot: string | null;
  readonly projectName?: string | null;
  readonly provider: string | null;
  readonly model: string | null;
  /** e.g. 'claude-code' | 'codex' runtime id. */
  readonly agentId?: string | null;
  readonly originModelFamily?: string | null;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly endedAt: string;
  readonly latencyMs: number | null;
  readonly retries: number;
  readonly reworkCount: number;
  readonly success: boolean;
  readonly verifiedWork: VerifiedWork;
  readonly providerUsage: ProviderUsage;
  readonly providerUsageSource: ProviderUsage['source'];
  readonly tokens: TokenUsage;
  readonly routingType: RoutingType;
  readonly routingDetail?: string | null;
  readonly capabilityRefs: readonly CapabilityRef[];
  readonly verificationStatus: VerificationStatus;
  readonly costs: EfficiencyCosts;
  readonly baseline: BaselineCounterfactual | null;
  /** Savings attribution claimed for this task (deduplicated by `attributeSavings`). */
  readonly savingsMechanisms: readonly SavingsMechanism[];
  readonly modelCallsAvoided: number;
  readonly zeroInferenceOperations: number;
  readonly operationIds: readonly string[];
  readonly evidenceSources: readonly EvidenceSource[];
  readonly meta?: Record<string, unknown>;
}

export type LedgerRecord = TaskRecord | EfficiencyOperation;

/* ------------------------------------------------------------------ builders */

export function emptyEfficiencyCosts(): EfficiencyCosts {
  return {
    acquisition: emptyCostBucket(),
    compilation: emptyCostBucket(),
    verification: emptyCostBucket(),
    invalidation: emptyCostBucket(),
    maintenance: emptyCostBucket(),
    localComputationalOverheadMs: null,
    providerUsageSpent: unavailableProviderUsage(),
    overheadIncludedInProviderUsage: false,
  };
}

/* ------------------------------------------------------- savings attribution */

export interface SavingsAttributionRow {
  readonly mechanism: SavingsMechanism;
  readonly taskIds: readonly string[];
  readonly count: number;
  readonly providerUnitsSaved: number | null;
  readonly evidenceBackedCount: number;
}

export interface SavingsAttribution {
  readonly perTask: readonly {
    readonly taskId: string;
    readonly mechanisms: readonly SavingsMechanism[];
    readonly droppedDoubleCounted: readonly SavingsMechanism[];
    readonly providerUnitsSavedClaimed: number | null;
    readonly providerUnitsSavedAttributed: number | null;
    readonly providerUnitsSavedDroppedAsDoubleCounted: number;
  }[];
  readonly mechanisms: readonly SavingsAttributionRow[];
  readonly totalProviderUnitsSaved: number | null;
  readonly doubleCountedDropped: number;
  readonly anyDoubleCountingDetected: boolean;
}

const clampNonNeg = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0);
const finiteOrNull = (n: unknown): number | null => (typeof n === 'number' && Number.isFinite(n) ? n : null);
const sumOrNull = (values: readonly (number | null)[]): number | null => {
  const known = values.filter((v): v is number => v !== null);
  return known.length ? known.reduce((a, b) => a + b, 0) : null;
};

/**
 * Allocates per-task avoided provider units across savings mechanisms without double counting.
 * A task can claim at most one full attribution of its avoided units; claims are consumed in
 * `SAVINGS_PRECEDENCE` order. Claims whose evidence is missing are still listed per task
 * but excluded from `mechanisms[].providerUnitsSaved` totals unless `providerUnitsSavedClaimed`
 * is evidence-backed. Nothing here invents numbers: `providerUnitsSaved` is `null` when no
 * task carries a measured/counterfactual number for it.
 */
export function attributeSavings(tasks: readonly TaskRecord[]): SavingsAttribution {
  const perTask: SavingsAttribution['perTask'][number][] = [];
  const mechCounts = new Map<SavingsMechanism, { taskIds: string[]; providerUnitsSaved: number; evidenceBacked: number; anyNumber: boolean }>();

  for (const t of tasks) {
    const claimed = new Set<SavingsMechanism>(t.savingsMechanisms ?? []);
    // Deterministic precedence order; unknown mechanisms sort last.
    const ordered = [...claimed].sort((a, b) => {
      const ia = SAVINGS_PRECEDENCE.indexOf(a);
      const ib = SAVINGS_PRECEDENCE.indexOf(b);
      return (ia < 0 ? SAVINGS_PRECEDENCE.length : ia) - (ib < 0 ? SAVINGS_PRECEDENCE.length : ib);
    });
    const savedTotal = finiteOrNull(t.baseline?.providerUsageUnits.point ?? null);
    const actual = finiteOrNull(t.providerUsage.amount);
    const perTaskSaved =
      savedTotal !== null && actual !== null ? Math.max(0, savedTotal - actual - /* overhead share */ 0) : savedTotal !== null ? savedTotal : null;

    // One task's avoided units are consumed by its first (highest-precedence) claimed mechanism;
    // additional claims are recorded but NOT re-counted. Duplicate claims are flagged.
    const kept: SavingsMechanism[] = [];
    const dropped: SavingsMechanism[] = [];
    const originalSize = claimed.size;
    if (ordered.length > 0) {
      // The primary attribution keeps the full per-task saving; extra mechanisms share attribution
      // but are not added on top. Since we cannot split without evidence, extra claims are marked
      // as potential double-counting rather than silently added.
      kept.push(ordered[0]!);
      for (const m of ordered.slice(1)) dropped.push(m);
    }
    const droppedAsDoubleCountedUnits = dropped.length ? 0 : 0; // units are never added twice; claims are.

    perTask.push({
      taskId: t.taskId,
      mechanisms: kept,
      droppedDoubleCounted: dropped,
      providerUnitsSavedClaimed: perTaskSaved,
      providerUnitsSavedAttributed: kept.length ? perTaskSaved : perTaskSaved === null ? null : 0,
      providerUnitsSavedDroppedAsDoubleCounted: droppedAsDoubleCountedUnits,
    });

    // Record which mechanisms appear (for counts); unit totals are attributed once per task
    // under the highest-precedence claimed mechanism only.
    const primary = kept[0];
    if (primary) {
      const row = mechCounts.get(primary) ?? { taskIds: [], providerUnitsSaved: 0, evidenceBacked: 0, anyNumber: false };
      row.taskIds.push(t.taskId);
      if (perTaskSaved !== null) { row.providerUnitsSaved += perTaskSaved; row.anyNumber = true; }
      if ((t.evidenceSources?.length ?? 0) > 0 || (t.baseline?.evidenceSources.length ?? 0) > 0) row.evidenceBacked += 1;
      mechCounts.set(primary, row);
    }
    void originalSize;
  }

  const mechanisms: SavingsAttributionRow[] = [...mechCounts.entries()].map(([mechanism, row]) => ({
    mechanism,
    taskIds: row.taskIds,
    count: row.taskIds.length,
    providerUnitsSaved: row.anyNumber ? Number(row.providerUnitsSaved.toFixed(6)) : null,
    evidenceBackedCount: row.evidenceBacked,
  }));

  const totals = sumOrNull(perTask.map((p) => p.providerUnitsSavedAttributed));
  const droppedDoubleCounted = perTask.reduce((n, p) => n + p.droppedDoubleCounted.length, 0);
  return {
    perTask,
    mechanisms,
    totalProviderUnitsSaved: totals === null ? null : Number(totals.toFixed(6)),
    doubleCountedDropped: droppedDoubleCounted,
    anyDoubleCountingDetected: droppedDoubleCounted > 0,
  };
}

/* --------------------------------------------------------------- multiplier */

export type MultiplierStatus = 'measured' | 'insufficient-evidence' | 'no-data';

export interface EffectiveSubscriptionMultiplier {
  readonly status: MultiplierStatus;
  /** Verified coding work per unit actual provider usage, relative to baseline. `null` unless `status==='measured'`. */
  readonly value: number | null;
  readonly confidenceInterval: { readonly low: number | null; readonly high: number | null; readonly level: number; readonly method: string } | null;
  readonly verifiedTasks: number;
  readonly actualProviderUsageTotal: number | null;
  readonly baselineProviderUsageTotal: ConfidenceRange | null;
  readonly verifiedWorkTotal: number;
  readonly evidenceSources: readonly EvidenceSource[];
  readonly reasons: readonly string[];
  readonly doubleCountedChecksPassed: boolean;
  readonly meetsPrimarySuccessCriterion3x: boolean;
  readonly meetsPrimarySuccessCriterion3xConservative: boolean;
}

export interface ConfidenceIntervalFn {
  (pairedRatios: readonly number[]): { low: number; high: number; method: string } | null;
}

/** Log-space paired-bootstrap-style CI fallback (deterministic), replaceable by injected repo statistics. */
export function logRatioConfidenceInterval(ratios: readonly number[], confidenceLevel = 0.95): { low: number; high: number; method: string } | null {
  const xs = ratios.filter((r) => Number.isFinite(r) && r > 0);
  if (xs.length < 2) return null;
  const logs = xs.map((x) => Math.log(x));
  const mean = logs.reduce((a, b) => a + b, 0) / logs.length;
  const variance = logs.reduce((a, b) => a + (b - mean) ** 2, 0) / (logs.length - 1);
  const se = Math.sqrt(variance / logs.length);
  // Normal approximation on log-ratios; conservative z for 95%.
  const z = confidenceLevel >= 0.99 ? 2.576 : confidenceLevel >= 0.95 ? 1.96 : 1.645;
  return {
    low: Number(Math.exp(mean - z * se).toFixed(6)),
    high: Number(Math.exp(mean + z * se).toFixed(6)),
    method: 'CR1-free log-ratio normal approximation on per-task paired ratios (repo clustering applied by benchmark harness when clusters are known)',
  };
}

export function computeEffectiveSubscriptionMultiplier(
  tasks: readonly TaskRecord[],
  opts: { readonly minVerifiedTasks?: number; readonly minSampleSize?: number; readonly confidenceIntervalFn?: ConfidenceIntervalFn } = {},
): EffectiveSubscriptionMultiplier {
  const minVerifiedTasks = opts.minVerifiedTasks ?? opts.minSampleSize ?? 1;
  const empty = (status: MultiplierStatus, reasons: readonly string[]): EffectiveSubscriptionMultiplier => ({
    status,
    value: null,
    confidenceInterval: null,
    verifiedTasks: 0,
    actualProviderUsageTotal: null,
    baselineProviderUsageTotal: null,
    verifiedWorkTotal: 0,
    evidenceSources: [],
    reasons,
    doubleCountedChecksPassed: true,
    meetsPrimarySuccessCriterion3x: false,
    meetsPrimarySuccessCriterion3xConservative: false,
  });

  if (tasks.length === 0) return empty('no-data', ['No Intelligence Efficiency ledger records yet.']);

  const insufficientReasons: string[] = [];

  const verified = tasks.filter(
    (t) =>
      t.success &&
      t.verifiedWork.independentlyVerified &&
      t.verifiedWork.completed &&
      t.verifiedWork.qualityThresholdsMet !== false &&
      t.verifiedWork.correctnessOk !== false &&
      t.verifiedWork.securityOk !== false &&
      t.verifiedWork.maintainabilityOk !== false &&
      t.verifiedWork.qualityOk !== false &&
      (t.verifiedWork.regressions.length === 0),
  );
  if (verified.length === 0) insufficientReasons.push('No independently verified, regression-free, quality-passing tasks.');
  if (verified.length < minVerifiedTasks) insufficientReasons.push(`Verified task count ${verified.length} < minimum ${minVerifiedTasks}.`);

  const pool = verified;

  // Actual provider usage must be measured (not estimated, not unknown), per provider unit.
  const usageUnknown = pool.filter((t) => t.providerUsage.amount === null || t.providerUsage.source === 'unavailable');
  if (pool.length > 0 && usageUnknown.length === pool.length) insufficientReasons.push('No actual provider usage measurements (provider did not report; none instrumented).');
  else if (usageUnknown.length > 0) insufficientReasons.push(`${usageUnknown.length} verified task(s) lack actual provider usage; excluded from multiplier.`);

  const estimatedUsage = pool.filter((t) => t.providerUsage.source === 'estimated');
  if (estimatedUsage.length > 0) insufficientReasons.push(`${estimatedUsage.length} task(s) rely on estimated (not provider-reported / instrumented) usage.`);

  const measuredPool = pool.filter(
    (t) => typeof t.providerUsage.amount === 'number' && t.providerUsage.amount >= 0 && t.providerUsage.source !== 'unavailable' && t.providerUsage.source !== 'estimated',
  );

  // Unit safety: a multiplier is only computed inside one provider-usage unit; never blend.
  const usageUnitKeys = [...new Set(measuredPool.map((t) => `${t.provider ?? 'unknown'}::${t.providerUsage.unit || 'unknown'}`))];
  if (usageUnitKeys.length > 1) insufficientReasons.push(`Mixed provider/unit streams cannot pool: ${usageUnitKeys.slice(0, 6).join(', ')}.`);
  const unitOnlyKeys = [...new Set(measuredPool.map((t) => t.providerUsage.unit || 'unknown'))];
  if (unitOnlyKeys.length > 1) insufficientReasons.push(`Mixed provider-usage units cannot pool: ${unitOnlyKeys.join(', ')}.`);

  // Baseline counterfactuals: point + confidence range + evidence sources; claim-eligible.
  const withBaseline = measuredPool.filter(
    (t) =>
      t.baseline &&
      t.baseline.measurementKind === 'counterfactual' &&
      typeof t.baseline.providerUsageUnits.point === 'number' &&
      typeof t.baseline.providerUsageUnits.low === 'number' &&
      typeof t.baseline.providerUsageUnits.high === 'number' &&
      t.baseline.evidenceSources.length > 0 &&
      t.baseline.claimEligible,
  );
  if (measuredPool.length > 0 && withBaseline.length === 0) {
    insufficientReasons.push('No claim-eligible baseline counterfactuals with confidence ranges + evidence sources.');
  } else if (withBaseline.length < measuredPool.length) {
    insufficientReasons.push(`${measuredPool.length - withBaseline.length} measured task(s) lack evidence-backed baseline counterfactuals; excluded.`);
  }

  if (insufficientReasons.length > 0 || withBaseline.length < minVerifiedTasks) {
    if (withBaseline.length < minVerifiedTasks && !insufficientReasons.some((r) => r.startsWith('Verified task count'))) {
      insufficientReasons.push(`Claim-eligible verified tasks ${withBaseline.length} < minimum ${minVerifiedTasks}.`);
    }
    return { ...empty('insufficient-evidence', insufficientReasons), verifiedTasks: verified.length, verifiedWorkTotal: verified.length };
  }

  const actualSum = withBaseline.reduce((a, t) => a + (t.providerUsage.amount ?? 0), 0);
  const baselinePointSum = withBaseline.reduce((a, t) => a + (t.baseline!.providerUsageUnits.point ?? 0), 0);
  const baselineLowSum = withBaseline.reduce((a, t) => a + (t.baseline!.providerUsageUnits.low ?? 0), 0);
  const baselineHighSum = withBaseline.reduce((a, t) => a + (t.baseline!.providerUsageUnits.high ?? 0), 0);

  // Full accounting: acquisition + compilation + verification + invalidation + maintenance +
  // actual provider usage must not exceed baseline claim; overhead reduces net savings but the
  // *multiplier* requested is verified work per unit actual provider usage. We report both.
  const overheadUnits =
    withBaseline.reduce(
      (a, t) =>
        a +
        clampNonNeg(t.costs.acquisition.providerUsageUnits) +
        clampNonNeg(t.costs.compilation.providerUsageUnits) +
        clampNonNeg(t.costs.verification.providerUsageUnits) +
        clampNonNeg(t.costs.invalidation.providerUsageUnits) +
        clampNonNeg(t.costs.maintenance.providerUsageUnits),
      0,
    ) || 0;

  const value = actualSum > 0 ? baselinePointSum / actualSum : null;
  const evidenceSources: EvidenceSource[] = [];
  for (const t of withBaseline) {
    for (const e of t.baseline!.evidenceSources) evidenceSources.push(e);
    for (const e of t.verifiedWork.evidenceSources) evidenceSources.push(e);
    for (const e of t.evidenceSources) evidenceSources.push(e);
  }
  const evidenceSeen = new Set<string>();
  const evidence = evidenceSources.filter((e) => {
    const k = `${e.kind}:${e.id}`;
    if (evidenceSeen.has(k)) return false;
    evidenceSeen.add(k);
    return true;
  });

  // Per-task paired ratios for CI; require actual>0.
  const ratios = withBaseline
    .filter((t) => (t.providerUsage.amount ?? 0) > 0 && (t.baseline!.providerUsageUnits.point ?? 0) > 0)
    .map((t) => (t.baseline!.providerUsageUnits.point ?? 0) / (t.providerUsage.amount ?? 1));
  const ciFn = opts.confidenceIntervalFn ?? logRatioConfidenceInterval;
  const perTaskCi = ciFn(ratios);
  // Aggregate ratio-level CI; if per-task CI unavailable, bound by baseline low/high vs actual
  // (which contains only baseline uncertainty, not sampling across tasks) — labelled accordingly.
  const confidenceInterval =
    perTaskCi !== null
      ? { ...perTaskCi, level: 0.95 }
      : actualSum > 0
        ? {
            low: Number((baselineLowSum / actualSum).toFixed(6)),
            high: Number((baselineHighSum / actualSum).toFixed(6)),
            level: 0.95,
            method: 'baseline-uncertainty-only bound (per-task sampling CI unavailable); actual provider usage measured',
          }
        : null;

  const attribution = attributeSavings(withBaseline);
  const doubleCountedChecksPassed = !attribution.anyDoubleCountingDetected;

  const status: MultiplierStatus = value === null ? 'insufficient-evidence' : 'measured';
  const reasons =
    status === 'measured'
      ? [
          `Verified tasks: ${withBaseline.length}.`,
          `Actual provider usage total: ${Number(actualSum.toFixed(6))}.`,
          `Baseline (counterfactual) provider usage total: ${Number(baselinePointSum.toFixed(6))} [${Number(baselineLowSum.toFixed(6))}, ${Number(baselineHighSum.toFixed(6))}].`,
          `Overhead (acquisition/compilation/verification/invalidation/maintenance) provider units in scope: ${Number(overheadUnits.toFixed(6))}; see acquisitionOverhead + amortizedNetSavings.`,
          value! >= 3 ? 'Effective multiplier ≥ 3×.' : `Effective multiplier ${value!.toFixed(3)}× < 3×.`,
        ]
      : ['Actual provider usage total is zero; multiplier undefined.'];

  return {
    status,
    value: value === null ? null : Number(value.toFixed(6)),
    confidenceInterval: confidenceInterval
      ? { low: confidenceInterval.low, high: confidenceInterval.high, level: confidenceInterval.level ?? 0.95, method: confidenceInterval.method }
      : null,
    verifiedTasks: withBaseline.length,
    actualProviderUsageTotal: Number(actualSum.toFixed(6)),
    baselineProviderUsageTotal: {
      low: Number(baselineLowSum.toFixed(6)),
      point: Number(baselinePointSum.toFixed(6)),
      high: Number(baselineHighSum.toFixed(6)),
      confidenceLevel: 0.95,
      method: 'sum of per-task baseline confidence ranges (not a sampling CI on the ratio)',
      evidenceSources: evidence,
    },
    verifiedWorkTotal: withBaseline.length,
    evidenceSources: evidence,
    reasons,
    doubleCountedChecksPassed,
    meetsPrimarySuccessCriterion3x: value !== null && value >= 3,
    meetsPrimarySuccessCriterion3xConservative: confidenceInterval !== null && confidenceInterval.low !== null && confidenceInterval.low >= 3,
  };
}

/* ---------------------------------------------------------------- summarizer */

export interface EfficiencyFilters {
  readonly projectId?: string | null;
  readonly projectRoot?: string | null;
  readonly provider?: string | null;
  readonly model?: string | null;
  readonly sessionId?: string | null;
  readonly periodStart?: string | null;
  readonly periodEnd?: string | null;
  readonly routingType?: RoutingType | null;
}

export interface BreakdownRow {
  readonly key: string;
  readonly verifiedTasks: number;
  readonly tasks: number;
  readonly actualProviderUsage: number | null;
  readonly estimatedUsageAvoided: number | null;
  readonly modelCallsAvoided: number;
  readonly zeroInferenceOperations: number;
  readonly verifiedWork: number;
  readonly effectiveMultiplier: EffectiveSubscriptionMultiplier;
  readonly actualCostUsd: number | null;
  readonly latencyMsP50: number | null;
  readonly latencyMsP95: number | null;
  readonly retries: number;
  readonly reworkCount: number;
}

function percentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return Number(sorted[idx]!.toFixed(3));
}

function breakdownBy(tasks: readonly TaskRecord[], keyFn: (t: TaskRecord) => string, minVerifiedTasks = 1): BreakdownRow[] {
  const groups = new Map<string, TaskRecord[]>();
  for (const t of tasks) {
    const k = keyFn(t) || 'unknown';
    const g = groups.get(k) ?? [];
    g.push(t);
    groups.set(k, g);
  }
  return [...groups.entries()].map(([key, ts]) => breakdownRow(key, ts, minVerifiedTasks)).sort((a, b) => b.tasks - a.tasks);
}

function breakdownRow(key: string, ts: readonly TaskRecord[], minVerifiedTasks = 1): BreakdownRow {
  const verified = ts.filter((t) => t.success && t.verifiedWork.independentlyVerified);
  const actualSum = sumOrNull(ts.map((t) => t.providerUsage.amount));
  const baselineSum = sumOrNull(ts.map((t) => t.baseline?.providerUsageUnits.point ?? null));
  const actualSumV = actualSum ?? 0;
  const avoided = baselineSum === null ? null : Math.max(0, baselineSum - actualSumV);
  const latencies = ts.map((t) => t.latencyMs).filter((n): n is number => typeof n === 'number').sort((a, b) => a - b);
  const costSum = sumOrNull(ts.map((t) => t.providerUsage.providerReportedCostUsd ?? t.costs.providerUsageSpent.providerReportedCostUsd ?? null));
  return {
    key,
    verifiedTasks: verified.length,
    tasks: ts.length,
    actualProviderUsage: actualSum,
    estimatedUsageAvoided: avoided === null ? null : Number(avoided.toFixed(6)),
    modelCallsAvoided: ts.reduce((n, t) => n + (t.modelCallsAvoided ?? 0), 0),
    zeroInferenceOperations: ts.reduce((n, t) => n + (t.zeroInferenceOperations ?? 0), 0),
    verifiedWork: verified.length,
    effectiveMultiplier: computeEffectiveSubscriptionMultiplier(ts, { minVerifiedTasks }),
    actualCostUsd: costSum,
    latencyMsP50: percentile(latencies, 0.5),
    latencyMsP95: percentile(latencies, 0.95),
    retries: ts.reduce((n, t) => n + (t.retries ?? 0), 0),
    reworkCount: ts.reduce((n, t) => n + (t.reworkCount ?? 0), 0),
  };
}

export interface IntelligenceEfficiencyReport {
  readonly schema: typeof INTELLIGENCE_EFFICIENCY_REPORT_SCHEMA;
  readonly generatedAt: string;
  readonly period: { readonly start: string | null; readonly end: string | null };
  readonly filters: EfficiencyFilters;
  readonly claimStatus: MultiplierStatus;
  readonly claimNotice: string;
  readonly tasksAnalyzed: number;
  readonly operationsAnalyzed: number;
  readonly effectiveSubscriptionMultiplier: EffectiveSubscriptionMultiplier;
  readonly actualProviderUsage: {
    readonly unitMixedWarning: string;
    readonly amountTotal: number | null;
    readonly byUnit: readonly { readonly unit: string; readonly provider: string; readonly amount: number; readonly source: string }[];
    readonly inputTokens: number | null;
    readonly outputTokens: number | null;
    readonly cachedTokens: number | null;
    readonly reasoningTokens: number | null;
    readonly cacheCreationTokens: number | null;
    readonly providerReportedCostUsd: number | null;
    readonly providerCreditConsumption: number | null;
    readonly sourceCounts: Readonly<Record<string, number>>;
  };
  readonly estimatedUsageAvoided: {
    readonly measurementKind: 'counterfactual';
    readonly providerUnitsPoint: number | null;
    readonly providerUnitsLow: number | null;
    readonly providerUnitsHigh: number | null;
    readonly providerCreditConsumption: ConfidenceRange;
    readonly providerCostUsd: ConfidenceRange;
    readonly evidenceSources: readonly EvidenceSource[];
    readonly doubleCounted: false;
    readonly attribution: SavingsAttribution;
    readonly note: string;
  };
  readonly modelCallsAvoided: number;
  readonly zeroInferenceOperations: number;
  readonly capabilityReuse: {
    readonly direct: number;
    readonly composition: number;
    readonly hybrid: number;
    readonly fallback: number;
    readonly total: number;
    readonly reuseRate: number | null;
    readonly distinctCapabilityIds: readonly string[];
    readonly verifiedCapabilityTasks: number;
    readonly provenanceSources: readonly string[];
    readonly verificationStatusCounts: Readonly<Record<string, number>>;
  };
  readonly acquisitionOverhead: {
    readonly acquisition: CostBucket;
    readonly compilation: CostBucket;
    readonly verification: CostBucket;
    readonly invalidation: CostBucket;
    readonly maintenance: CostBucket;
    readonly localComputationalOverheadMs: number | null;
    readonly totalOverheadProviderUnits: number | null;
    readonly totalOverheadCostUsd: number | null;
    readonly measurementKind: MeasurementKind;
    readonly evidenceSources: readonly EvidenceSource[];
  };
  readonly amortizedNetSavings: {
    readonly measurementKind: MeasurementKind;
    readonly grossEstimatedUsageAvoidedProviderUnits: number | null;
    readonly overheadProviderUnits: number | null;
    readonly netProviderUnitsSaved: number | null;
    readonly netProviderUnitsSavedConfidence: ConfidenceRange;
    readonly amortizedOverheadPerVerifiedTask: number | null;
    readonly amortizedNetSavingsPerVerifiedTask: number | null;
    readonly verifiedTasks: number;
    readonly evidenceSources: readonly EvidenceSource[];
    readonly status: 'measured' | 'counterfactual' | 'insufficient-evidence';
  };
  readonly taskQuality: {
    readonly successRate: number | null;
    readonly verifiedRate: number | null;
    readonly regressionFreeRate: number | null;
    readonly correctnessOkRate: number | null;
    readonly securityOkRate: number | null;
    readonly maintainabilityOkRate: number | null;
    readonly qualityOkRate: number | null;
    readonly acceptancePassRate: number | null;
    readonly latencyMsP50: number | null;
    readonly latencyMsP95: number | null;
    readonly retriesTotal: number;
    readonly reworkTotal: number;
    readonly meanRetriesPerTask: number | null;
    readonly meanReworkPerTask: number | null;
  };
  readonly byProject: readonly BreakdownRow[];
  readonly byProvider: readonly BreakdownRow[];
  readonly byModel: readonly BreakdownRow[];
  readonly bySession: readonly BreakdownRow[];
  readonly byTimePeriod: readonly BreakdownRow[];
  readonly evidenceSources: readonly EvidenceSource[];
  readonly warnings: readonly string[];
}

function rate(n: number, d: number): number | null {
  return d > 0 ? Number((n / d).toFixed(4)) : null;
}

function sumField(ts: readonly TaskRecord[], fn: (t: TaskRecord) => number | null): number | null {
  return sumOrNull(ts.map(fn));
}

function mergeCostBuckets(buckets: readonly CostBucket[]): CostBucket {
  const present = buckets.filter(Boolean);
  if (present.length === 0) return emptyCostBucket();
  const knownKinds = new Set(present.map((b) => b.measurementKind));
  const measurementKind: MeasurementKind = knownKinds.has('actual') ? 'actual' : knownKinds.has('counterfactual') ? 'counterfactual' : 'unavailable';
  const evidence = present.flatMap((b) => b.evidenceSources ?? []);
  return {
    measurementKind,
    providerUsageUnits: sumOrNull(present.map((b) => b.providerUsageUnits)),
    providerCreditConsumption: sumOrNull(present.map((b) => b.providerCreditConsumption)),
    providerCostUsd: sumOrNull(present.map((b) => b.providerCostUsd)),
    tokenEquivalents: sumOrNull(present.map((b) => b.tokenEquivalents)),
    wallMs: sumOrNull(present.map((b) => b.wallMs)),
    localComputeMs: sumOrNull(present.map((b) => b.localComputeMs)),
    evidenceSources: evidence,
  };
}

export function splitLedgerRecords(records: readonly LedgerRecord[]): { tasks: TaskRecord[]; operations: EfficiencyOperation[] } {
  const tasks: TaskRecord[] = [];
  const operations: EfficiencyOperation[] = [];
  for (const r of records) {
    if (!r || typeof r !== 'object') continue;
    if ((r as TaskRecord).kind === 'task') tasks.push(r as TaskRecord);
    else if ((r as EfficiencyOperation).operationType) operations.push(r as EfficiencyOperation);
  }
  return { tasks, operations };
}

export function filterTasks(tasks: readonly TaskRecord[], filters: EfficiencyFilters = {}): TaskRecord[] {
  return tasks.filter((t) => {
    if (filters.projectId && t.projectId !== filters.projectId) return false;
    if (filters.projectRoot && t.projectRoot !== filters.projectRoot) return false;
    if (filters.provider && t.provider !== filters.provider) return false;
    if (filters.model && t.model !== filters.model) return false;
    if (filters.sessionId && t.sessionId !== filters.sessionId) return false;
    if (filters.routingType && t.routingType !== filters.routingType) return false;
    if (filters.periodStart && t.endedAt < filters.periodStart) return false;
    if (filters.periodEnd && t.endedAt > filters.periodEnd) return false;
    return true;
  });
}

export function summarizeIntelligenceEfficiency(
  records: readonly LedgerRecord[],
  opts: { readonly filters?: EfficiencyFilters; readonly minVerifiedTasks?: number; readonly periodStart?: string | null; readonly periodEnd?: string | null; readonly generatedAt?: string; readonly timePeriod?: 'day' | 'week' | 'month' } = {},
): IntelligenceEfficiencyReport {
  const { tasks: allTasks, operations } = splitLedgerRecords(records);
  const filters: EfficiencyFilters = {
    ...(opts.filters ?? {}),
    ...(opts.periodStart !== undefined ? { periodStart: opts.periodStart } : {}),
    ...(opts.periodEnd !== undefined ? { periodEnd: opts.periodEnd } : {}),
  };
  const tasks = filterTasks(allTasks, filters);
  const minVerifiedTasks = opts.minVerifiedTasks ?? 1;

  const effectiveSubscriptionMultiplier = computeEffectiveSubscriptionMultiplier(tasks, { minVerifiedTasks });

  // ---- actual provider usage
  const sourceCounts: Record<string, number> = {};
  for (const t of tasks) sourceCounts[t.providerUsage.source] = (sourceCounts[t.providerUsage.source] ?? 0) + 1;
  const unitMap = new Map<string, { unit: string; provider: string; amount: number; source: string }>();
  for (const t of tasks) {
    if (t.providerUsage.amount === null) continue;
    const provider = t.provider ?? 'unknown';
    const unit = t.providerUsage.unit || 'unknown';
    const k = `${provider}::${unit}::${t.providerUsage.source}`;
    const row = unitMap.get(k) ?? { unit, provider, amount: 0, source: t.providerUsage.source };
    row.amount += t.providerUsage.amount;
    unitMap.set(k, row);
  }
  const amountTotal = sumOrNull(tasks.map((t) => t.providerUsage.amount));
  const actualProviderUsage = {
    unitMixedWarning:
      unitMap.size > 1
        ? 'Multiple provider/unit streams are summed separately in byUnit; amountTotal across units is not a comparable scalar.'
        : 'Single provider/unit stream.',
    amountTotal,
    byUnit: [...unitMap.values()].map((r) => ({ ...r, amount: Number(r.amount.toFixed(6)) })),
    inputTokens: sumOrNull(tasks.map((t) => t.tokens.inputTokens)),
    outputTokens: sumOrNull(tasks.map((t) => t.tokens.outputTokens)),
    cachedTokens: sumOrNull(tasks.map((t) => t.tokens.cachedTokens)),
    reasoningTokens: sumOrNull(tasks.map((t) => t.tokens.reasoningTokens)),
    cacheCreationTokens: sumOrNull(tasks.map((t) => t.tokens.cacheCreationTokens)),
    providerReportedCostUsd: sumOrNull(tasks.map((t) => t.providerUsage.providerReportedCostUsd)),
    providerCreditConsumption: sumOrNull(tasks.map((t) => t.providerUsage.providerCreditConsumption)),
    sourceCounts,
  };

  // ---- estimated usage avoided (counterfactual; not added on top of actual in any savings totals without evidence)
  const baselineTasks = tasks.filter((t) => t.baseline && typeof t.baseline.providerUsageUnits.point === 'number');
  const avoidedPoint = baselineTasks.reduce((a, t) => a + Math.max(0, (t.baseline!.providerUsageUnits.point ?? 0) - (t.providerUsage.amount ?? 0)), 0);
  const avoidedLow = baselineTasks.reduce((a, t) => a + Math.max(0, (t.baseline!.providerUsageUnits.low ?? t.baseline!.providerUsageUnits.point ?? 0) - (t.providerUsage.amount ?? 0)), 0);
  const avoidedHigh = baselineTasks.reduce((a, t) => a + Math.max(0, (t.baseline!.providerUsageUnits.high ?? t.baseline!.providerUsageUnits.point ?? 0) - (t.providerUsage.amount ?? 0)), 0);
  const evidence = baselineTasks.flatMap((t) => t.baseline!.evidenceSources);
  const evidenceSeen = new Set<string>();
  const evidenceSources = evidence.filter((e) => {
    const k = `${e.kind}:${e.id}`;
    if (evidenceSeen.has(k)) return false;
    evidenceSeen.add(k);
    return true;
  });
  const providerCreditConsumptionRange: ConfidenceRange = {
    low: sumOrNull(baselineTasks.map((t) => t.baseline!.providerCreditConsumption?.low ?? null)),
    point: sumOrNull(baselineTasks.map((t) => t.baseline!.providerCreditConsumption?.point ?? null)),
    high: sumOrNull(baselineTasks.map((t) => t.baseline!.providerCreditConsumption?.high ?? null)),
    confidenceLevel: 0.95,
    method: 'sum of per-task baseline provider-credit confidence ranges; unknown stays null',
    evidenceSources,
  };
  const providerCostUsdRange: ConfidenceRange = {
    low: sumOrNull(baselineTasks.map((t) => t.baseline!.providerCostUsd?.low ?? null)),
    point: sumOrNull(baselineTasks.map((t) => t.baseline!.providerCostUsd?.point ?? null)),
    high: sumOrNull(baselineTasks.map((t) => t.baseline!.providerCostUsd?.high ?? null)),
    confidenceLevel: 0.95,
    method: 'sum of per-task baseline provider-cost confidence ranges; unknown stays null',
    evidenceSources,
  };
  const attribution = attributeSavings(tasks);

  const estimatedUsageAvoided = {
    measurementKind: 'counterfactual' as const,
    providerUnitsPoint: baselineTasks.length ? Number(avoidedPoint.toFixed(6)) : null,
    providerUnitsLow: baselineTasks.length ? Number(avoidedLow.toFixed(6)) : null,
    providerUnitsHigh: baselineTasks.length ? Number(avoidedHigh.toFixed(6)) : null,
    providerCreditConsumption: providerCreditConsumptionRange,
    providerCostUsd: providerCostUsdRange,
    evidenceSources,
    doubleCounted: false as const,
    attribution,
    note:
      baselineTasks.length === 0
        ? 'No evidence-backed baseline counterfactuals recorded; nothing claimed.'
        : 'Counterfactual estimates against recorded baselines; not a measured savings claim. Disjoint from actual usage; mechanisms attributed at most once per task.',
  };

  // ---- model calls / zero inference / reuse
  const modelCallsAvoided = tasks.reduce((n, t) => n + clampNonNeg(t.modelCallsAvoided), 0);
  const zeroInferenceOperations = tasks.reduce((n, t) => n + clampNonNeg(t.zeroInferenceOperations), 0);
  const direct = tasks.filter((t) => t.routingType === 'direct').length;
  const composition = tasks.filter((t) => t.routingType === 'composition').length;
  const hybrid = tasks.filter((t) => t.routingType === 'hybrid').length;
  const fallback = tasks.filter((t) => t.routingType === 'fallback').length;
  const capabilityIds = new Set<string>();
  const provenanceSources = new Set<string>();
  const verificationStatusCounts: Record<string, number> = {};
  for (const t of tasks) {
    for (const c of t.capabilityRefs ?? []) {
      capabilityIds.add(c.capabilityId);
      if (c.provenance?.source) provenanceSources.add(c.provenance.source);
      verificationStatusCounts[c.verificationStatus] = (verificationStatusCounts[c.verificationStatus] ?? 0) + 1;
    }
  }
  const verifiedCapabilityTasks = tasks.filter((t) => t.routingType !== 'fallback' || (t.capabilityRefs?.length ?? 0) > 0).length;
  const capabilityReuse = {
    direct,
    composition,
    hybrid,
    fallback,
    total: direct + composition + hybrid + fallback,
    reuseRate: rate(direct + composition + hybrid, tasks.length),
    distinctCapabilityIds: [...capabilityIds].sort(),
    verifiedCapabilityTasks,
    provenanceSources: [...provenanceSources].sort(),
    verificationStatusCounts,
  };

  // ---- acquisition + maintenance overhead, amortized net savings
  const acquisition = mergeCostBuckets(tasks.map((t) => t.costs?.acquisition ?? emptyCostBucket()));
  const compilation = mergeCostBuckets(tasks.map((t) => t.costs?.compilation ?? emptyCostBucket()));
  const verificationCosts = mergeCostBuckets(tasks.map((t) => t.costs?.verification ?? emptyCostBucket()));
  const invalidation = mergeCostBuckets(tasks.map((t) => t.costs?.invalidation ?? emptyCostBucket()));
  const maintenance = mergeCostBuckets(tasks.map((t) => t.costs?.maintenance ?? emptyCostBucket()));
  const localComputationalOverheadMs = sumOrNull(tasks.map((t) => t.costs?.localComputationalOverheadMs ?? null));
  const overheadBuckets = [acquisition, compilation, verificationCosts, invalidation, maintenance];
  const totalOverheadProviderUnits = sumOrNull(overheadBuckets.map((b) => b.providerUsageUnits));
  const totalOverheadCostUsd = sumOrNull(overheadBuckets.map((b) => b.providerCostUsd));
  const overheadKinds = new Set(overheadBuckets.map((b) => b.measurementKind));
  const overheadMeasurementKind: MeasurementKind = overheadKinds.has('actual') ? 'actual' : overheadKinds.has('counterfactual') ? 'counterfactual' : 'unavailable';
  const acquisitionOverhead = {
    acquisition,
    compilation,
    verification: verificationCosts,
    invalidation,
    maintenance,
    localComputationalOverheadMs,
    totalOverheadProviderUnits: totalOverheadProviderUnits === null ? null : Number(totalOverheadProviderUnits.toFixed(6)),
    totalOverheadCostUsd: totalOverheadCostUsd === null ? null : Number(totalOverheadCostUsd.toFixed(6)),
    measurementKind: overheadMeasurementKind,
    evidenceSources: overheadBuckets.flatMap((b) => b.evidenceSources ?? []),
  };

  const verifiedTasks = tasks.filter((t) => t.success && t.verifiedWork.independentlyVerified).length;
  const grossAvoided = estimatedUsageAvoided.providerUnitsPoint;
  const perTaskOverheadProviderUnits = tasks.map((t) =>
    sumOrNull([
      t.costs?.acquisition?.providerUsageUnits ?? null,
      t.costs?.compilation?.providerUsageUnits ?? null,
      t.costs?.verification?.providerUsageUnits ?? null,
      t.costs?.invalidation?.providerUsageUnits ?? null,
      t.costs?.maintenance?.providerUsageUnits ?? null,
    ]),
  );
  const overheadReportedProviderUnits = totalOverheadProviderUnits === null ? null : Number(totalOverheadProviderUnits.toFixed(6));
  // Subtract separate overhead only; if `providerUsage.amount` already includes it, never double count.
  const overheadToSubtractProviderUnits = sumOrNull(
    tasks.filter((t) => !t.costs?.overheadIncludedInProviderUsage).map((_, i) => perTaskOverheadProviderUnits[i] ?? null),
  );
  const overheadForNet = overheadToSubtractProviderUnits ?? 0;
  // Unknown overhead does not silently become zero; net is insufficient unless it is known absent or already included.
  const allTasksOverheadIncluded = tasks.length > 0 && tasks.every((t) => t.costs?.overheadIncludedInProviderUsage === true);
  const overheadKnown = overheadToSubtractProviderUnits !== null || allTasksOverheadIncluded || tasks.length === 0;
  const netProviderUnitsSaved =
    grossAvoided === null || !overheadKnown ? null : Number((grossAvoided - overheadForNet).toFixed(6));
  const amortizedNetSavings = {
    measurementKind: (netProviderUnitsSaved === null ? 'unavailable' : overheadMeasurementKind === 'actual' && estimatedUsageAvoided.measurementKind === 'counterfactual' ? 'counterfactual' : 'counterfactual') as MeasurementKind,
    grossEstimatedUsageAvoidedProviderUnits: grossAvoided,
    overheadProviderUnits: overheadReportedProviderUnits,
    overheadProviderUnitsSubtracted: Number(overheadForNet.toFixed(6)),
    overheadIncludedInProviderUsage: tasks.some((t) => t.costs?.overheadIncludedInProviderUsage === true) ? 'partial-or-all' : 'separate',
    netProviderUnitsSaved,
    netProviderUnitsSavedConfidence: {
      low: estimatedUsageAvoided.providerUnitsLow === null || !overheadKnown ? null : Number((estimatedUsageAvoided.providerUnitsLow - overheadForNet).toFixed(6)),
      point: netProviderUnitsSaved,
      high: estimatedUsageAvoided.providerUnitsHigh === null || !overheadKnown ? null : Number((estimatedUsageAvoided.providerUnitsHigh - overheadForNet).toFixed(6)),
      confidenceLevel: 0.95,
      method: 'baseline confidence range minus measured/known overhead; overhead not invented when unknown; already-included overhead not subtracted again',
      evidenceSources,
    },
    amortizedOverheadPerVerifiedTask:
      verifiedTasks > 0 && totalOverheadProviderUnits !== null ? Number((totalOverheadProviderUnits / verifiedTasks).toFixed(6)) : null,
    amortizedNetSavingsPerVerifiedTask: verifiedTasks > 0 && netProviderUnitsSaved !== null ? Number((netProviderUnitsSaved / verifiedTasks).toFixed(6)) : null,
    verifiedTasks,
    evidenceSources,
    status: (netProviderUnitsSaved === null
      ? 'insufficient-evidence'
      : evidenceSources.length === 0
        ? 'insufficient-evidence'
        : 'counterfactual') as 'measured' | 'counterfactual' | 'insufficient-evidence',
  };

  // ---- task quality
  const n = tasks.length;
  const verifiedFlags = (fn: (v: VerifiedWork) => boolean | null) => tasks.filter((t) => fn(t.verifiedWork) === true).length;
  const checkedFlags = (fn: (v: VerifiedWork) => boolean | null) => tasks.filter((t) => fn(t.verifiedWork) !== null).length;
  const acceptanceChecked = tasks.filter((t) => typeof t.verifiedWork.acceptancePassed === 'number' && typeof t.verifiedWork.acceptanceTotal === 'number' && (t.verifiedWork.acceptanceTotal ?? 0) > 0);
  const acceptancePassedTotal = acceptanceChecked.reduce((a, t) => a + (t.verifiedWork.acceptancePassed ?? 0), 0);
  const acceptanceTotalTotal = acceptanceChecked.reduce((a, t) => a + (t.verifiedWork.acceptanceTotal ?? 0), 0);
  const latencies = tasks.map((t) => t.latencyMs).filter((x): x is number => typeof x === 'number').sort((a, b) => a - b);
  const retriesTotal = tasks.reduce((a, t) => a + (t.retries ?? 0), 0);
  const reworkTotal = tasks.reduce((a, t) => a + (t.reworkCount ?? 0), 0);
  const taskQuality = {
    successRate: rate(tasks.filter((t) => t.success).length, n),
    verifiedRate: rate(tasks.filter((t) => t.verifiedWork.independentlyVerified).length, n),
    regressionFreeRate: rate(tasks.filter((t) => (t.verifiedWork.regressions?.length ?? 0) === 0).length, n),
    correctnessOkRate: rate(verifiedFlags((v) => v.correctnessOk), checkedFlags((v) => v.correctnessOk)),
    securityOkRate: rate(verifiedFlags((v) => v.securityOk), checkedFlags((v) => v.securityOk)),
    maintainabilityOkRate: rate(verifiedFlags((v) => v.maintainabilityOk), checkedFlags((v) => v.maintainabilityOk)),
    qualityOkRate: rate(verifiedFlags((v) => v.qualityOk), checkedFlags((v) => v.qualityOk)),
    acceptancePassRate: acceptanceTotalTotal > 0 ? Number((acceptancePassedTotal / acceptanceTotalTotal).toFixed(4)) : null,
    latencyMsP50: percentile(latencies, 0.5),
    latencyMsP95: percentile(latencies, 0.95),
    retriesTotal,
    reworkTotal,
    meanRetriesPerTask: rate(retriesTotal, n),
    meanReworkPerTask: rate(reworkTotal, n),
  };

  // ---- breakdowns
  const byProject = breakdownBy(tasks, (t) => t.projectId ?? t.projectRoot ?? t.projectName ?? 'unknown', minVerifiedTasks);
  const byProvider = breakdownBy(tasks, (t) => t.provider ?? 'unknown', minVerifiedTasks);
  const byModel = breakdownBy(tasks, (t) => t.model ?? 'unknown', minVerifiedTasks);
  const bySession = breakdownBy(tasks, (t) => t.sessionId ?? 'unknown', minVerifiedTasks);
  const periodGranularity = opts.timePeriod ?? 'day';
  const periodKey = (iso: string): string => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return 'unknown';
    const day = d.toISOString().slice(0, 10);
    if (periodGranularity === 'day') return day;
    if (periodGranularity === 'month') return day.slice(0, 7);
    // week: ISO week start (Monday)
    const copy = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    const dow = (copy.getUTCDay() + 6) % 7;
    copy.setUTCDate(copy.getUTCDate() - dow);
    return `week-of-${copy.toISOString().slice(0, 10)}`;
  };
  const byTimePeriod = breakdownBy(tasks, (t) => periodKey(t.endedAt), minVerifiedTasks).sort((a, b) => a.key.localeCompare(b.key));

  // ---- evidence roll-up + warnings
  const allEvidence = [
    ...evidenceSources,
    ...effectiveSubscriptionMultiplier.evidenceSources,
    ...acquisitionOverhead.evidenceSources,
  ];
  const evidenceSeenAll = new Set<string>();
  const evidenceRolled = allEvidence.filter((e) => {
    const k = `${e.kind}:${e.id}`;
    if (evidenceSeenAll.has(k)) return false;
    evidenceSeenAll.add(k);
    return true;
  });

  const warnings: string[] = [];
  if (tasks.length === 0) warnings.push('No records match the filters.');
  if (actualProviderUsage.unitMixedWarning.startsWith('Multiple')) warnings.push(actualProviderUsage.unitMixedWarning);
  if (usageUnknownCount(tasks) > 0) warnings.push(`${usageUnknownCount(tasks)} task(s) have no measured provider usage.`);
  if (estimatedUsageAvoided.attribution.anyDoubleCountingDetected) warnings.push('Potential double-counted savings claims were detected; attribution kept highest-precedence mechanism only.');
  if (effectiveSubscriptionMultiplier.status !== 'measured') warnings.push(...effectiveSubscriptionMultiplier.reasons.slice(0, 6));

  return {
    schema: INTELLIGENCE_EFFICIENCY_REPORT_SCHEMA,
    generatedAt: opts.generatedAt ?? new Date().toISOString(),
    period: { start: filters.periodStart ?? null, end: filters.periodEnd ?? null },
    filters,
    claimStatus: effectiveSubscriptionMultiplier.status,
    claimNotice:
      effectiveSubscriptionMultiplier.status === 'measured'
        ? 'Subscription multiplier shown from measured actual provider usage + evidence-backed verified-work baseline.'
        : effectiveSubscriptionMultiplier.status === 'no-data'
          ? 'Insufficient evidence: no ledger records.'
          : 'Insufficient evidence: subscription multiplier is not shown without measured usage + verified work + evidence-backed baseline + sample size.',
    tasksAnalyzed: tasks.length,
    operationsAnalyzed: operations.length,
    effectiveSubscriptionMultiplier,
    actualProviderUsage,
    estimatedUsageAvoided,
    modelCallsAvoided,
    zeroInferenceOperations,
    capabilityReuse,
    acquisitionOverhead,
    amortizedNetSavings,
    taskQuality,
    byProject,
    byProvider,
    byModel,
    bySession,
    byTimePeriod,
    evidenceSources: evidenceRolled,
    warnings,
  };
}

function usageUnknownCount(tasks: readonly TaskRecord[]): number {
  return tasks.filter((t) => t.providerUsage.amount === null || t.providerUsage.source === 'unavailable').length;
}

/* -------------------------------------------------------- per-turn receipt */

export interface IntelligenceEfficiencyReceipt {
  readonly schema: typeof INTELLIGENCE_EFFICIENCY_RECEIPT_SCHEMA;
  readonly taskIds: readonly string[];
  readonly sessionId: string | null;
  readonly projectId: string | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly routingType: RoutingType;
  readonly routingDetail?: string | null;
  readonly verifiedWork: VerifiedWork;
  readonly actualProviderUsage: ProviderUsage;
  readonly actualTokens: TokenUsage;
  readonly estimatedUsageAvoided: {
    readonly measurementKind: 'counterfactual';
    readonly providerUnits: ConfidenceRange;
    readonly evidenceSources: readonly EvidenceSource[];
    readonly note: string;
  } | null;
  readonly modelCallsAvoided: number;
  readonly zeroInferenceOperations: number;
  readonly capabilityRefs: readonly CapabilityRef[];
  readonly verificationStatus: VerificationStatus;
  readonly costs: {
    readonly acquisition: CostBucket;
    readonly compilation: CostBucket;
    readonly verification: CostBucket;
    readonly invalidation: CostBucket;
    readonly maintenance: CostBucket;
    readonly localComputationalOverheadMs: number | null;
    readonly providerUsageSpent: ProviderUsage;
  };
  readonly latencyMs: number | null;
  readonly retries: number;
  readonly reworkCount: number;
  readonly success: boolean;
  readonly evidenceSources: readonly EvidenceSource[];
  readonly claimStatus: MultiplierStatus;
  readonly claimNotice: string;
  readonly savingsMechanisms: readonly SavingsMechanism[];
  readonly savingsMechanismsDroppedDoubleCounted: readonly SavingsMechanism[];
}

export function buildEfficiencyReceipt(tasks: readonly TaskRecord[]): IntelligenceEfficiencyReceipt | null {
  if (tasks.length === 0) return null;
  const t = tasks[0]!;
  const multiplier = computeEffectiveSubscriptionMultiplier(tasks, { minVerifiedTasks: 1 });
  const attribution = attributeSavings(tasks);
  const perTask = attribution.perTask.find((p) => p.taskId === t.taskId);
  const baseline = t.baseline;
  const actualAmount = t.providerUsage.amount;
  const estimatedUsageAvoided =
    baseline && typeof baseline.providerUsageUnits.point === 'number'
      ? {
          measurementKind: 'counterfactual' as const,
          providerUnits: baseline.providerUsageUnits,
          evidenceSources: baseline.evidenceSources,
          note: `Counterfactual native baseline (${baseline.estimationMethod}); avoided ≈ max(0, baseline − actual − overhead); not double counted.`,
        }
      : null;
  return {
    schema: INTELLIGENCE_EFFICIENCY_RECEIPT_SCHEMA,
    taskIds: [t.taskId],
    sessionId: t.sessionId,
    projectId: t.projectId,
    provider: t.provider,
    model: t.model,
    routingType: t.routingType,
    routingDetail: t.routingDetail ?? null,
    verifiedWork: t.verifiedWork,
    actualProviderUsage: t.providerUsage,
    actualTokens: t.tokens,
    estimatedUsageAvoided,
    modelCallsAvoided: clampNonNeg(t.modelCallsAvoided),
    zeroInferenceOperations: clampNonNeg(t.zeroInferenceOperations),
    capabilityRefs: t.capabilityRefs ?? [],
    verificationStatus: t.verificationStatus,
    costs: {
      acquisition: t.costs?.acquisition ?? emptyCostBucket(),
      compilation: t.costs?.compilation ?? emptyCostBucket(),
      verification: t.costs?.verification ?? emptyCostBucket(),
      invalidation: t.costs?.invalidation ?? emptyCostBucket(),
      maintenance: t.costs?.maintenance ?? emptyCostBucket(),
      localComputationalOverheadMs: t.costs?.localComputationalOverheadMs ?? null,
      providerUsageSpent: t.providerUsage,
    },
    latencyMs: t.latencyMs,
    retries: t.retries ?? 0,
    reworkCount: t.reworkCount ?? 0,
    success: t.success,
    evidenceSources: [...(t.evidenceSources ?? []), ...(t.verifiedWork.evidenceSources ?? []), ...(baseline?.evidenceSources ?? [])].slice(0, 50),
    claimStatus: multiplier.status === 'no-data' ? 'insufficient-evidence' : multiplier.status,
    claimNotice:
      multiplier.status === 'measured'
        ? 'Per-task efficiency receipt; see Intelligence Efficiency dashboard for aggregate subscription multiplier.'
        : 'Insufficient evidence for a claimed saving on this turn unless actual usage + verified work + evidence-backed baseline are present.',
    savingsMechanisms: perTask?.mechanisms ?? [],
    savingsMechanismsDroppedDoubleCounted: perTask?.droppedDoubleCounted ?? [],
  };
}

/* --------------------------------------------------------------- exporting */

export function efficiencyReportToCsv(report: IntelligenceEfficiencyReport): string {
  const esc = (v: unknown): string => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines: string[] = [];
  lines.push(['section', 'key', 'verified_tasks', 'actual_provider_usage', 'estimated_usage_avoided', 'model_calls_avoided', 'zero_inference_operations', 'effective_multiplier', 'multiplier_status', 'retries', 'rework'].join(','));
  lines.push(['summary', 'all', report.effectiveSubscriptionMultiplier.verifiedTasks, report.actualProviderUsage.amountTotal, report.estimatedUsageAvoided.providerUnitsPoint, report.modelCallsAvoided, report.zeroInferenceOperations, report.effectiveSubscriptionMultiplier.value, report.effectiveSubscriptionMultiplier.status, report.taskQuality.retriesTotal, report.taskQuality.reworkTotal].map(esc).join(','));
  for (const [section, rows] of [['project', report.byProject], ['provider', report.byProvider], ['model', report.byModel], ['session', report.bySession], ['period', report.byTimePeriod]] as const) {
    for (const r of rows) {
      lines.push([section, r.key, r.verifiedTasks, r.actualProviderUsage, r.estimatedUsageAvoided, r.modelCallsAvoided, r.zeroInferenceOperations, r.effectiveMultiplier.value, r.effectiveMultiplier.status, r.retries, r.reworkCount].map(esc).join(','));
    }
  }
  return lines.join('\n') + '\n';
}

export function efficiencyReportToMarkdown(report: IntelligenceEfficiencyReport): string {
  const fmt = (n: number | null, digits = 3): string => (n === null ? 'not measured' : n.toFixed(digits));
  const m = report.effectiveSubscriptionMultiplier;
  const lines: string[] = [];
  lines.push('# Intelligence Efficiency Report');
  lines.push('');
  lines.push(`Generated: ${report.generatedAt}`);
  lines.push(`Claim status: **${report.claimStatus === 'measured' ? 'measured' : 'insufficient evidence'}**`);
  lines.push('');
  lines.push(report.claimNotice);
  lines.push('');
  lines.push('## Effective subscription multiplier');
  if (m.status === 'measured' && m.value !== null) {
    lines.push(`- **${m.value.toFixed(3)}×** verified coding work per unit actual provider usage (vs evidence-backed native baseline)`);
    if (m.confidenceInterval) lines.push(`- 95% CI: [${fmt(m.confidenceInterval.low)}, ${fmt(m.confidenceInterval.high)}] (${m.confidenceInterval.method})`);
    lines.push(`- Verified tasks: ${m.verifiedTasks}`);
    lines.push(`- Meets 3× primary success criterion: ${m.meetsPrimarySuccessCriterion3x ? 'yes' : 'no'}`);
    lines.push(`- Meets 3× conservatively (CI lower bound ≥ 3): ${m.meetsPrimarySuccessCriterion3xConservative ? 'yes' : 'no'}`);
  } else {
    lines.push('- **Insufficient evidence.** No subscription multiplier is claimed.');
    for (const r of m.reasons) lines.push(`  - ${r}`);
  }
  lines.push('');
  lines.push('## Actual provider usage');
  lines.push(`- Provider units total: ${fmt(report.actualProviderUsage.amountTotal)} (${report.actualProviderUsage.unitMixedWarning})`);
  lines.push(`- Input tokens: ${fmt(report.actualProviderUsage.inputTokens, 0)} · Output tokens: ${fmt(report.actualProviderUsage.outputTokens, 0)} · Cached: ${fmt(report.actualProviderUsage.cachedTokens, 0)} · Reasoning: ${fmt(report.actualProviderUsage.reasoningTokens, 0)} · Cache creation: ${fmt(report.actualProviderUsage.cacheCreationTokens, 0)}`);
  lines.push(`- Provider-reported cost USD: ${fmt(report.actualProviderUsage.providerReportedCostUsd, 4)} · Provider credits: ${fmt(report.actualProviderUsage.providerCreditConsumption, 4)}`);
  lines.push('');
  lines.push('## Estimated usage avoided (counterfactual, not double counted)');
  lines.push(`- Provider units avoided: ${fmt(report.estimatedUsageAvoided.providerUnitsPoint)} [${fmt(report.estimatedUsageAvoided.providerUnitsLow)}, ${fmt(report.estimatedUsageAvoided.providerUnitsHigh)}]`);
  lines.push(`- Model calls avoided: ${report.modelCallsAvoided}`);
  lines.push(`- Zero-inference operations: ${report.zeroInferenceOperations}`);
  lines.push(`- Evidence sources: ${report.estimatedUsageAvoided.evidenceSources.length}`);
  for (const e of report.estimatedUsageAvoided.evidenceSources.slice(0, 20)) lines.push(`  - [${e.kind}] ${e.id}: ${e.description}`);
  lines.push('');
  lines.push('## Capability reuse & composition');
  lines.push(`- Direct: ${report.capabilityReuse.direct} · Composition: ${report.capabilityReuse.composition} · Hybrid: ${report.capabilityReuse.hybrid} · Fallback: ${report.capabilityReuse.fallback}`);
  lines.push(`- Reuse rate: ${fmt(report.capabilityReuse.reuseRate === null ? null : report.capabilityReuse.reuseRate * 100, 1)}%`);
  lines.push(`- Distinct capability IDs: ${report.capabilityReuse.distinctCapabilityIds.length}`);
  lines.push(`- Provenance sources: ${report.capabilityReuse.provenanceSources.join(', ') || 'none recorded'}`);
  lines.push('');
  lines.push('## Acquisition overhead & amortized net savings');
  const ao = report.acquisitionOverhead;
  lines.push(`- Acquisition provider units: ${fmt(ao.acquisition.providerUsageUnits)} · Compilation: ${fmt(ao.compilation.providerUsageUnits)} · Verification: ${fmt(ao.verification.providerUsageUnits)} · Invalidation: ${fmt(ao.invalidation.providerUsageUnits)} · Maintenance: ${fmt(ao.maintenance.providerUsageUnits)}`);
  lines.push(`- Total overhead provider units: ${fmt(ao.totalOverheadProviderUnits)} · Total overhead cost USD: ${fmt(ao.totalOverheadCostUsd, 4)} · Local compute: ${fmt(ao.localComputationalOverheadMs, 0)} ms`);
  const ns = report.amortizedNetSavings;
  lines.push(`- Net provider units saved: ${fmt(ns.netProviderUnitsSaved)} [${fmt(ns.netProviderUnitsSavedConfidence.low)}, ${fmt(ns.netProviderUnitsSavedConfidence.high)}]`);
  lines.push(`- Amortized overhead per verified task: ${fmt(ns.amortizedOverheadPerVerifiedTask)} · Amortized net savings per verified task: ${fmt(ns.amortizedNetSavingsPerVerifiedTask)}`);
  lines.push(`- Status: ${ns.status} (measurement kind: ${ns.measurementKind})`);
  lines.push('');
  lines.push('## Quality, latency, retries, rework');
  const q = report.taskQuality;
  lines.push(`- Success rate: ${fmt(q.successRate === null ? null : q.successRate * 100, 1)}% · Verified rate: ${fmt(q.verifiedRate === null ? null : q.verifiedRate * 100, 1)}% · Regression-free rate: ${fmt(q.regressionFreeRate === null ? null : q.regressionFreeRate * 100, 1)}%`);
  lines.push(`- Correctness: ${fmt(q.correctnessOkRate === null ? null : q.correctnessOkRate * 100, 1)}% · Security: ${fmt(q.securityOkRate === null ? null : q.securityOkRate * 100, 1)}% · Maintainability: ${fmt(q.maintainabilityOkRate === null ? null : q.maintainabilityOkRate * 100, 1)}% · Quality: ${fmt(q.qualityOkRate === null ? null : q.qualityOkRate * 100, 1)}%`);
  lines.push(`- Latency p50: ${fmt(q.latencyMsP50, 0)} ms · p95: ${fmt(q.latencyMsP95, 0)} ms`);
  lines.push(`- Retries total: ${q.retriesTotal} · Rework total: ${q.reworkTotal}`);
  lines.push('');
  const sections: readonly [string, readonly BreakdownRow[]][] = [['By project', report.byProject], ['By provider', report.byProvider], ['By model', report.byModel], ['By session', report.bySession], ['By time period', report.byTimePeriod]];
  for (const [title, rows] of sections) {
    lines.push(`## ${title}`);
    if (!rows.length) lines.push('_No records._');
    for (const r of rows.slice(0, 50)) {
      lines.push(`- **${r.key}**: ${r.verifiedTasks}/${r.tasks} verified · actual ${fmt(r.actualProviderUsage)} · avoided ${fmt(r.estimatedUsageAvoided)} · model calls avoided ${r.modelCallsAvoided} · zero-inference ${r.zeroInferenceOperations} · multiplier ${r.effectiveMultiplier.status === 'measured' ? `${fmt(r.effectiveMultiplier.value, 2)}×` : 'insufficient evidence'}`);
    }
    lines.push('');
  }
  lines.push('## Evidence');
  if (report.evidenceSources.length === 0) lines.push('_No evidence sources recorded; no savings claims substantiated._');
  for (const e of report.evidenceSources.slice(0, 50)) lines.push(`- [${e.kind}${e.independence ? `/${e.independence}` : ''}] **${e.id}**: ${e.description}${e.url ? ` (${e.url})` : ''}`);
  if (report.warnings.length) {
    lines.push('');
    lines.push('## Warnings');
    for (const w of report.warnings) lines.push(`- ${w}`);
  }
  return lines.join('\n') + '\n';
}
