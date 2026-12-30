/**
 * Unified Verified Inference Compiler Economics & Net Inference Ledger
 * (`packages/verified-inference-compiler/src/unified-economics.mjs`).
 *
 * Bridges the gap in `executable-intelligence/src/economic-optimizer.mjs`:
 *   - Supports ALL THREE verified capability classes:
 *       1. `EXO_PROCEDURAL_QUERY`      (0-token dual-engine repo inspection)
 *       2. `STAGED_REPO_ABILITY`       (0-token Seatbelt + Volition staged repo transform)
 *       3. `PURE_COMPUTATIONAL_KERNEL` (0-token Dual-SMT Wasm / ESM / Python 3 kernel)
 *   - Refuses truly ungraduatable work (`NON_DETERMINISTIC_RUNTIME`, `UNSAFE_EXTERNAL_EFFECT`,
 *     `SUBJECTIVE_PROSE_JUDGMENT`, `EPHEMERAL_ONE_OFF`, `CHURN_EXCEEDS_AMORTIZATION`,
 *     `BELOW_BREAKEVEN_HORIZON`).
 *   - Tracks honest NET inference cost reduction INCLUDING initial capability compilation,
 *     formal verification / 8-fault rehearsal overhead, and invalidation re-synthesis!
 */

export const CAPABILITY_CLASSES = Object.freeze({
  EXO_QUERY: 'EXO_PROCEDURAL_QUERY',
  STAGED_ABILITY: 'STAGED_REPO_ABILITY',
  PURE_KERNEL: 'PURE_COMPUTATIONAL_KERNEL',
});

export const CLASS_COST_PROFILES = Object.freeze({
  [CAPABILITY_CLASSES.EXO_QUERY]: Object.freeze({
    nativeTokensPerTask: 3_400, // Repo grep + multi-file read + LLM synthesis
    nativeWallMsPerTask: 6_200,
    compileOverheadTokens: 650, // Declarative query + result invariant extraction
    verifyOverheadMs: 28,
    runtimeWallMs: 18,
    reverifyTokensPerChurn: 650,
  }),
  [CAPABILITY_CLASSES.STAGED_ABILITY]: Object.freeze({
    nativeTokensPerTask: 5_800, // Repo read + multi-file edit + compiler/test loop
    nativeWallMsPerTask: 14_500,
    compileOverheadTokens: 2_600, // Parameterized ability + ISL contract extraction
    verifyOverheadMs: 320, // Static guard + ISL + 8-fault rehearsal
    runtimeWallMs: 95,
    reverifyTokensPerChurn: 2_400,
  }),
  [CAPABILITY_CLASSES.PURE_KERNEL]: Object.freeze({
    nativeTokensPerTask: 1_900,
    nativeWallMsPerTask: 4_800,
    compileOverheadTokens: 1_980, // ISLX contract + Dual-SMT Z3/cvc5 + 160-vec fuzz
    verifyOverheadMs: 45,
    runtimeWallMs: 0.25,
    reverifyTokensPerChurn: 1_600,
  }),
});

const NON_DETERMINISTIC_OR_NETWORK_RE =
  /\b(?:fetch\s*\(|XMLHttpRequest\b|WebSocket\b|Math\.random\s*\(|crypto\.randomUUID\b|Date\.now\s*\(|new\s+Date\s*\(\s*\)|child_process\b|execSync\b|spawnSync\b|eval\s*\(|new\s+Function\s*\()/;

const DESTRUCTIVE_OR_UNSAFE_RE =
  /\b(?:rm\s+-rf|force[- ]?push|git\s+reset\s+--hard|drop\s+table|curl\s+https?:|webhook|exfiltrate)\b/i;

const SUBJECTIVE_JUDGMENT_RE =
  /\b(?:write\s+a\s+persuasive|marketing\s+copy|summarize\s+tone|creative\s+story|draft\s+apology\s+email|subjective\s+design\s+critique)\b/i;

const PURE_KERNEL_DISALLOWED_IO_RE =
  /\b(?:fs\.|readFileSync\b|writeFileSync\b|readdirSync\b|process\.env\b)/;

/**
 * Evaluates whether compiling a solved task into a Verified Capability yields positive net ROI
 * after accounting for compilation overhead, independent verification, and expected repo churn.
 */
export function evaluateUnifiedCompilerEconomics({
  candidateName = 'unnamed-capability',
  capabilityClass = CAPABILITY_CLASSES.PURE_KERNEL,
  candidateSource = '',
  objectiveText = '',
  expectedHorizonRuns = 1,
  volatilityProbability = 0.1,
  riskTier = 'verified', // 'fast' | 'verified' | 'critical'
  isOneOffTask = false,
  requiresRuntimeSemanticJudgment = false,
  customProfile = null,
} = {}) {
  const profile = customProfile || CLASS_COST_PROFILES[capabilityClass];
  if (!profile) {
    return {
      decision: 'DECLINE_TO_COMPILE',
      code: 'UNKNOWN_CAPABILITY_CLASS',
      reason: `Unsupported capability class "${capabilityClass}".`,
      capabilityClass,
      expectedNetTokenSavings: 0,
    };
  }

  // Gate 1: Refuse unsafe / external side effects across ALL classes
  if (DESTRUCTIVE_OR_UNSAFE_RE.test(objectiveText) || DESTRUCTIVE_OR_UNSAFE_RE.test(candidateSource)) {
    return {
      decision: 'DECLINE_TO_COMPILE',
      code: 'UNSAFE_EXTERNAL_OR_DESTRUCTIVE_EFFECT',
      reason: `Candidate "${candidateName}" requests destructive or external network authority.`,
      capabilityClass,
      expectedNetTokenSavings: 0,
    };
  }

  // Gate 2: Refuse subjective runtime prose judgment
  if (requiresRuntimeSemanticJudgment || SUBJECTIVE_JUDGMENT_RE.test(objectiveText)) {
    return {
      decision: 'DECLINE_TO_COMPILE',
      code: 'SUBJECTIVE_RUNTIME_JUDGMENT_REQUIRED',
      reason: `Candidate "${candidateName}" requires open-ended semantic judgment at runtime; leave on model.`,
      capabilityClass,
      expectedNetTokenSavings: 0,
    };
  }

  // Gate 3: Refuse wall-clock randomness, network, eval, or subprocesses
  if (NON_DETERMINISTIC_OR_NETWORK_RE.test(candidateSource)) {
    return {
      decision: 'DECLINE_TO_COMPILE',
      code: 'NON_DETERMINISTIC_OR_FORBIDDEN_API',
      reason: `Candidate "${candidateName}" uses wall-clock, randomness, network, eval, or child_process.`,
      capabilityClass,
      expectedNetTokenSavings: 0,
    };
  }

  // Gate 3b: Pure Wasm kernels specifically cannot read filesystem (`STAGED_REPO_ABILITY` handles repo FS!)
  if (
    capabilityClass === CAPABILITY_CLASSES.PURE_KERNEL &&
    PURE_KERNEL_DISALLOWED_IO_RE.test(candidateSource)
  ) {
    return {
      decision: 'DECLINE_TO_COMPILE',
      code: 'PURE_KERNEL_HAS_FS_IO_USE_STAGED_ABILITY',
      reason: `Candidate "${candidateName}" accesses filesystem; compile as STAGED_REPO_ABILITY or EXO_PROCEDURAL_QUERY instead of PURE_COMPUTATIONAL_KERNEL.`,
      capabilityClass,
      expectedNetTokenSavings: 0,
    };
  }

  // Gate 4: Ephemeral / one-off tasks
  if (isOneOffTask || (riskTier === 'fast' && expectedHorizonRuns <= 1)) {
    return {
      decision: 'DECLINE_TO_COMPILE',
      code: 'EPHEMERAL_ONE_OFF_TASK',
      reason: `Task "${candidateName}" is one-off (E[k]=${expectedHorizonRuns}); compilation overhead would lose tokens.`,
      capabilityClass,
      expectedNetTokenSavings: -profile.compileOverheadTokens,
    };
  }

  const k = Math.max(1, Number(expectedHorizonRuns));
  const v = Math.max(0, Math.min(1, Number(volatilityProbability)));
  const expectedChurnEvents = v * (k / 5);

  const baselineTokens = k * profile.nativeTokensPerTask;
  const totalCompilerTokens =
    profile.compileOverheadTokens + expectedChurnEvents * profile.reverifyTokensPerChurn;
  const riskAssuranceCredit = riskTier === 'critical' ? 1_200 : 0;
  const expectedNetTokenSavings = Math.round(baselineTokens - totalCompilerTokens);

  const effectivePerRunSavings =
    profile.nativeTokensPerTask - (v / 5) * profile.reverifyTokensPerChurn;
  if (effectivePerRunSavings <= 150 || v >= 0.8) {
    return {
      decision: 'DECLINE_TO_COMPILE',
      code: 'CHURN_EXCEEDS_AMORTIZATION',
      reason: `Volatility (${v.toFixed(2)}) causes expected invalidation re-synthesis to exceed per-run savings.`,
      capabilityClass,
      expectedHorizonRuns: k,
      expectedNetTokenSavings,
    };
  }

  const breakEvenRunsTokens = Math.max(
    2,
    Math.ceil(profile.compileOverheadTokens / effectivePerRunSavings) + 1,
  );

  if (expectedNetTokenSavings + riskAssuranceCredit <= 0 || k < breakEvenRunsTokens - (riskTier === 'critical' ? 1 : 0)) {
    return {
      decision: 'DECLINE_TO_COMPILE',
      code: 'BELOW_BREAKEVEN_HORIZON',
      reason: `Expected horizon E[k]=${k} is below break-even k*=${breakEvenRunsTokens} for ${capabilityClass}.`,
      capabilityClass,
      expectedHorizonRuns: k,
      breakEvenRunsTokens,
      expectedNetTokenSavings,
    };
  }

  const baselineWallMs = k * profile.nativeWallMsPerTask;
  const compilerWallMs =
    profile.verifyOverheadMs +
    k * profile.runtimeWallMs +
    expectedChurnEvents * (profile.nativeWallMsPerTask + profile.verifyOverheadMs);

  return {
    decision: 'COMPILE_AND_GRADUATE',
    code: 'POSITIVE_NET_INFERENCE_ROI',
    reason: `Amortizes ${profile.compileOverheadTokens} compilation tokens across E[k]=${k} runs (break-even k*=${breakEvenRunsTokens}).`,
    capabilityClass,
    expectedHorizonRuns: k,
    breakEvenRunsTokens,
    expectedChurnEvents: Number(expectedChurnEvents.toFixed(2)),
    expectedNetTokenSavings,
    expectedNetWallMsSavings: Number((baselineWallMs - compilerWallMs).toFixed(2)),
  };
}

/**
 * Tracks cumulative real + overhead token economics across sequential repository tasks
 * and across multiple underlying models (`claude-code`, `codex`, etc.).
 */
export class NetInferenceLedger {
  constructor({ blendedUsdPerMillionTokens = 3.5 } = {}) {
    this.blendedUsdPerMillionTokens = blendedUsdPerMillionTokens;
    this.tasksEvaluated = 0;
    this.modelCallsExecuted = 0;
    this.zeroTokenExecutions = 0;
    this.crossModelReuses = 0;
    this.crossRepoReuses = 0;
    this.staleExecutionsObserved = 0;
    this.unauthorizedExecutionsObserved = 0;
    this.invalidationsTriggered = 0;
    this.declinedCompilations = 0;

    this.baselineNativeTokens = 0;
    this.actualModelReasoningTokens = 0;
    this.compilationOverheadTokens = 0;
    this.resynthesisOverheadTokens = 0;

    this.byCapabilityClass = {
      [CAPABILITY_CLASSES.EXO_QUERY]: { compiled: 0, zeroTokenRuns: 0 },
      [CAPABILITY_CLASSES.STAGED_ABILITY]: { compiled: 0, zeroTokenRuns: 0 },
      [CAPABILITY_CLASSES.PURE_KERNEL]: { compiled: 0, zeroTokenRuns: 0 },
    };
    this.byModelFamily = {};
    this.events = [];
  }

  recordEvent({
    taskId,
    modelFamily = 'unspecified',
    capabilityOriginModel = null,
    capabilityOriginRepo = null,
    targetRepo = null,
    outcomeType, // 'ZERO_TOKEN_REUSE' | 'NOVEL_MODEL_CALL' | 'INVALIDATED_RESYNTHESIS' | 'BOUNDARY_REFUSED'
    capabilityClass = null,
    baselineTokensEstimate = 0,
    reasoningTokensSpent = 0,
    compileOverheadTokensSpent = 0,
    elapsedMs = 0,
  }) {
    this.tasksEvaluated += 1;
    this.baselineNativeTokens += Math.max(0, Number(baselineTokensEstimate));

    if (!this.byModelFamily[modelFamily]) {
      this.byModelFamily[modelFamily] = {
        tasks: 0,
        modelCalls: 0,
        zeroTokenRuns: 0,
        totalTokensSpent: 0,
      };
    }
    const mf = this.byModelFamily[modelFamily];
    mf.tasks += 1;

    if (outcomeType === 'ZERO_TOKEN_REUSE') {
      this.zeroTokenExecutions += 1;
      mf.zeroTokenRuns += 1;
      if (capabilityClass && this.byCapabilityClass[capabilityClass]) {
        this.byCapabilityClass[capabilityClass].zeroTokenRuns += 1;
      }
      if (capabilityOriginModel && capabilityOriginModel !== modelFamily) {
        this.crossModelReuses += 1;
      }
      if (capabilityOriginRepo && targetRepo && capabilityOriginRepo !== targetRepo) {
        this.crossRepoReuses += 1;
      }
    } else if (outcomeType === 'NOVEL_MODEL_CALL') {
      this.modelCallsExecuted += 1;
      mf.modelCalls += 1;
      this.actualModelReasoningTokens += Math.max(0, Number(reasoningTokensSpent));
      this.compilationOverheadTokens += Math.max(0, Number(compileOverheadTokensSpent));
      mf.totalTokensSpent +=
        Math.max(0, Number(reasoningTokensSpent)) + Math.max(0, Number(compileOverheadTokensSpent));
    } else if (outcomeType === 'INVALIDATED_RESYNTHESIS') {
      this.invalidationsTriggered += 1;
      this.modelCallsExecuted += 1;
      mf.modelCalls += 1;
      this.actualModelReasoningTokens += Math.max(0, Number(reasoningTokensSpent));
      this.resynthesisOverheadTokens += Math.max(0, Number(compileOverheadTokensSpent));
      mf.totalTokensSpent +=
        Math.max(0, Number(reasoningTokensSpent)) + Math.max(0, Number(compileOverheadTokensSpent));
    }

    this.events.push({
      seq: this.tasksEvaluated,
      taskId,
      modelFamily,
      outcomeType,
      capabilityClass,
      baselineTokensEstimate,
      totalSpentTokens: Number(reasoningTokensSpent) + Number(compileOverheadTokensSpent),
      elapsedMs,
    });
  }

  recordCompilation(capabilityClass) {
    if (this.byCapabilityClass[capabilityClass]) {
      this.byCapabilityClass[capabilityClass].compiled += 1;
    }
  }

  recordDeclinedCompilation() {
    this.declinedCompilations += 1;
  }

  summary() {
    const totalTokensIncludingAllOverhead =
      this.actualModelReasoningTokens +
      this.compilationOverheadTokens +
      this.resynthesisOverheadTokens;
    const netTokensSaved = this.baselineNativeTokens - totalTokensIncludingAllOverhead;
    const netInferenceReductionPct =
      this.baselineNativeTokens > 0
        ? Number(((netTokensSaved / this.baselineNativeTokens) * 100).toFixed(2))
        : 0;
    const modelCallEliminationPct =
      this.tasksEvaluated > 0
        ? Number(((this.zeroTokenExecutions / this.tasksEvaluated) * 100).toFixed(2))
        : 0;

    const baselineUsd = Number(
      ((this.baselineNativeTokens / 1_000_000) * this.blendedUsdPerMillionTokens).toFixed(6),
    );
    const totalVicUsd = Number(
      ((totalTokensIncludingAllOverhead / 1_000_000) * this.blendedUsdPerMillionTokens).toFixed(6),
    );

    return {
      schema: 'vic.net-inference-ledger/v1',
      tasksEvaluated: this.tasksEvaluated,
      modelCallsExecuted: this.modelCallsExecuted,
      zeroTokenExecutions: this.zeroTokenExecutions,
      modelCallEliminationPct,
      baselineNativeTokens: this.baselineNativeTokens,
      actualModelReasoningTokens: this.actualModelReasoningTokens,
      compilationOverheadTokens: this.compilationOverheadTokens,
      resynthesisOverheadTokens: this.resynthesisOverheadTokens,
      totalTokensIncludingAllOverhead,
      netTokensSaved,
      netInferenceReductionPct,
      baselineUsd,
      totalVicUsd,
      crossModelReuses: this.crossModelReuses,
      crossRepoReuses: this.crossRepoReuses,
      invalidationsTriggered: this.invalidationsTriggered,
      declinedCompilations: this.declinedCompilations,
      staleExecutionsObserved: this.staleExecutionsObserved,
      unauthorizedExecutionsObserved: this.unauthorizedExecutionsObserved,
      byCapabilityClass: this.byCapabilityClass,
      byModelFamily: this.byModelFamily,
    };
  }
}
