/**
 * Forge Economic Optimizer (`executable-intelligence/src/economic-optimizer.mjs`).
 *
 * Gates a candidate before any discovery or proving work:
 *   1. Purity: wall-clock, randomness, network or filesystem access cannot become deterministic Wasm.
 *   2. One-off / cosmetic tasks are not worth a contract.
 *   3. Economics: decided from a measured cost ledger (`lifecycle-economics.mjs`). Without one the
 *      optimizer returns INSUFFICIENT_COST_DATA instead of falling back to built-in constants.
 */
import { evaluatePromotionEconomics } from './lifecycle-economics.mjs';

/**
 * Deprecated: no longer used by any decision. Kept so earlier evidence that cites these values stays
 * reproducible (study/offline-replay compares them with measured costs: e.g. 1,550 assumed vs 29,923
 * measured median uncached tokens per native call).
 */
export const DEFAULT_COST_PARAMETERS = Object.freeze({
  nativeUncachedTokensPerRun: 1_550,
  nativeApiUsdPerMillionUncached: 3.50,
  nativeMeanWallMs: 4_800,
  discoveryAndSpecTokens: 1_900,
  dualSmtAndWasmCompileMs: 14.0,
  registryIndexCostTokens: 80,
  wasmInvokeWallMs: 0.20,
  reverificationTokensPerChurn: 1_600,
  reverificationWallMsPerChurn: 4_900,
  criticalAssuranceRiskCreditTokens: 2_400,
});

const IMPURE_SOURCE_RE =
  /\b(?:fetch\s*\(|XMLHttpRequest\b|fs\.|readFileSync\b|writeFileSync\b|child_process\b|spawn\b|execSync\b|Date\.now\s*\(|new\s+Date\s*\(|Math\.random\s*\(|crypto\.randomUUID\b|process\.env\b)/;

/**
 * Evaluates a candidate workflow for Forge promotion.
 * `expectedHorizonRuns` counts recurring tasks; a task that runs a batch of invocations counts once.
 */
export function evaluateForgeEconomics({
  candidateName = 'unnamed',
  jsSource = '',
  expectedHorizonRuns = 1,
  expectedRequirementChanges = 0,
  riskTier = 'verified', // 'fast' | 'verified' | 'critical'
  isOneOffTask = false,
  ledger = null,
  allowAssumedInputs = false,
} = {}) {
  // Gate 1: Purity & Determinism Check
  if (IMPURE_SOURCE_RE.test(jsSource)) {
    return {
      decision: 'DECLINE_TO_FORGE',
      code: 'NON_DETERMINISTIC_SIDE_EFFECTS',
      reason: `Candidate "${candidateName}" references wall-clock, randomness, network, or filesystem I/O; cannot be compiled into deterministic Wasm intelligence.`,
      expectedHorizonRuns,
    };
  }

  // Gate 2: Explicit Ephemeral / Fast-Cosmetic Tasks
  if (isOneOffTask || (riskTier === 'fast' && expectedHorizonRuns <= 2)) {
    return {
      decision: 'DECLINE_TO_FORGE',
      code: 'EPHEMERAL_OR_LOW_BLAST_RADIUS',
      reason: `Task "${candidateName}" is one-off or cosmetic (tier=${riskTier}, E[k]=${expectedHorizonRuns}); a contract and its review cannot pay back.`,
      expectedHorizonRuns,
    };
  }

  // Gate 3: Measured lifecycle economics.
  return {
    ...evaluatePromotionEconomics({ expectedRecurringTasks: expectedHorizonRuns, expectedRequirementChanges, ledger, allowAssumedInputs }),
    candidateName,
    expectedHorizonRuns,
  };
}
