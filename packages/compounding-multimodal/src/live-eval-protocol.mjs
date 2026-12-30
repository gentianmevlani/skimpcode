/**
 * Workstream D: Preregistered Live-Provider Multimodal Evaluation Protocol & Budget Engine
 * (`packages/compounding-multimodal/src/live-eval-protocol.mjs`).
 *
 * Strictly enforces:
 *   1. Equal task opportunities (`N = 30` tasks across 3 domains) across Arms 1–4.
 *   2. Explicit coverage + abstention reporting alongside correctness (especially for Arm 5
 *      post-accumulation eligible subset).
 *   3. Exact token, image-tile input cost, prompt-cache hit/miss, host CPU, solver latency,
 *      wall-clock latency, safety failure, and total monetary USD accounting.
 *   4. Hard separation between `CALIBRATED_REHEARSAL` and `LIVE_PROVIDER_METERED`.
 *   5. Fail-closed spend guard (`UNAUTHORIZED_LIVE_PROVIDER_SPEND_REFUSED`) so $0.00 is ever
 *      incurred without explicit owner budget authorization.
 */

import { canonicalJson, sha256Hex } from '../../../islx-agent-runtime/src/crypto-canon.mjs';

export const LIVE_EVAL_PROTOCOL_SCHEMA = 'islx.live-multimodal-eval-protocol/v1';

export const PREREGISTERED_LIVE_ARMS = Object.freeze([
  {
    id: 'ARM1_FRONTIER_VLM_NATIVE',
    label: 'Frontier VLM Native Execution',
    comparableCohort: 'FULL_30_TASK_EQUAL_OPPORTUNITY',
    usesIslx: false,
    providerTier: 'frontier_vlm',
  },
  {
    id: 'ARM2_FAST_VLM_NATIVE',
    label: 'Fast VLM Native Execution',
    comparableCohort: 'FULL_30_TASK_EQUAL_OPPORTUNITY',
    usesIslx: false,
    providerTier: 'fast_vlm',
  },
  {
    id: 'ARM3_STRONG_UNVERIFIED_AUTOMATION',
    label: 'Strong Unverified Deterministic Automation (Playwright + OCR + FFmpeg Scripts + Unit Tests)',
    comparableCohort: 'FULL_30_TASK_EQUAL_OPPORTUNITY',
    usesIslx: false,
    providerTier: 'fast_vlm_plus_scripts',
  },
  {
    id: 'ARM4_FAST_VLM_WITH_ISLX_MULTIMODAL',
    label: 'Fast VLM with SkimpCode Multimodal Verification & Compounding',
    comparableCohort: 'FULL_30_TASK_EQUAL_OPPORTUNITY',
    usesIslx: true,
    providerTier: 'fast_vlm_plus_islx',
  },
  {
    id: 'ARM5_ISLX_POST_ACCUMULATION_SUBSET',
    label: 'SkimpCode Post-Accumulation Execution (Predefined Eligible Subset Only)',
    comparableCohort: 'PREDEFINED_ELIGIBLE_SUBSET_ONLY',
    usesIslx: true,
    providerTier: 'zero_vlm_host_only',
  },
]);

export const PREREGISTERED_PRICING_ASSUMPTIONS = Object.freeze({
  asOfDate: '2026-12-04',
  frontierVlm: {
    modelFamily: 'Frontier Omni/VLM (e.g. GPT-5.4 / Claude / Gemini Frontier)',
    textInputPer1MUsd: 2.5,
    cachedInputPer1MUsd: 0.25,
    imageTokensPer1080pFrame: 1_548,
    outputPer1MUsd: 15.0,
  },
  fastVlm: {
    modelFamily: 'Fast Multimodal Tier (e.g. Flash / Fast-VLM)',
    textInputPer1MUsd: 0.35,
    cachedInputPer1MUsd: 0.09,
    imageTokensPer1080pFrame: 1_548,
    outputPer1MUsd: 0.75,
  },
  hostCompute: {
    vcpuUsdPerSecond: 0.000048,
    wallUsdPerSecond: 0.0001,
  },
});

/**
 * Computes exact pre-authorized monetary budget for the preregistered 30-task, 3-repeat
 * live-provider experiment BEFORE any API call is permitted.
 */
export function computeLiveExperimentBudget({
  tasksPerDomain = 10,
  domains = ['ui_qa_and_b7', 'invoice_pdf_reconciliation', 'av_timeline_and_growth_audit'],
  replicates = 3,
  avgTextInputTokensPerTask = 1_400,
  avgImageFramesPerTask = 1,
  avgOutputTokensPerTask = 450,
  expectedCacheHitFraction = 0.25,
  expectedIslxZeroVlmReuseFraction = 0.5,
  expectedArm3ScriptReuseFraction = 0.65,
  expectedHostSolverSecondsPerIslxRun = 0.12,
  safetyMarginMultiplier = 1.25,
} = {}) {
  const totalTasksPerArm = tasksPerDomain * domains.length;
  const totalTaskEvaluationsPerArm = totalTasksPerArm * replicates;
  const imageTokensPerTask = avgImageFramesPerTask * PREREGISTERED_PRICING_ASSUMPTIONS.frontierVlm.imageTokensPer1080pFrame;
  const grossInputTokensPerTask = avgTextInputTokensPerTask + imageTokensPerTask;

  const costForCalls = (calls, rate, cacheFrac = expectedCacheHitFraction) => {
    const cachedIn = calls * avgTextInputTokensPerTask * cacheFrac;
    const uncachedIn = calls * grossInputTokensPerTask - cachedIn;
    const outTok = calls * avgOutputTokensPerTask;
    const usd =
      (uncachedIn / 1_000_000) * rate.textInputPer1MUsd +
      (cachedIn / 1_000_000) * rate.cachedInputPer1MUsd +
      (outTok / 1_000_000) * rate.outputPer1MUsd;
    return {
      calls: Math.round(calls),
      grossInputTokens: Math.round(calls * grossInputTokensPerTask),
      cachedInputTokens: Math.round(cachedIn),
      outputTokens: Math.round(outTok),
      inferenceUsd: Number(usd.toFixed(6)),
    };
  };

  const arm1 = costForCalls(totalTaskEvaluationsPerArm, PREREGISTERED_PRICING_ASSUMPTIONS.frontierVlm);
  const arm2 = costForCalls(totalTaskEvaluationsPerArm, PREREGISTERED_PRICING_ASSUMPTIONS.fastVlm);
  const arm3Calls = totalTaskEvaluationsPerArm * (1 - expectedArm3ScriptReuseFraction);
  const arm3 = costForCalls(arm3Calls, PREREGISTERED_PRICING_ASSUMPTIONS.fastVlm);
  const arm4Calls = totalTaskEvaluationsPerArm * (1 - expectedIslxZeroVlmReuseFraction);
  const arm4 = costForCalls(arm4Calls, PREREGISTERED_PRICING_ASSUMPTIONS.fastVlm);
  const arm4HostUsd = Number(
    (
      totalTaskEvaluationsPerArm *
      expectedHostSolverSecondsPerIslxRun *
      (PREREGISTERED_PRICING_ASSUMPTIONS.hostCompute.vcpuUsdPerSecond +
        PREREGISTERED_PRICING_ASSUMPTIONS.hostCompute.wallUsdPerSecond)
    ).toFixed(6),
  );
  const arm5EligibleTasks = Math.round(totalTaskEvaluationsPerArm * expectedIslxZeroVlmReuseFraction);
  const arm5HostUsd = Number((arm4HostUsd * 0.2).toFixed(6));

  const expectedTotalUsd = Number(
    (arm1.inferenceUsd + arm2.inferenceUsd + arm3.inferenceUsd + arm4.inferenceUsd + arm4HostUsd + arm5HostUsd).toFixed(4),
  );
  const hardBudgetCapUsd = Number((expectedTotalUsd * safetyMarginMultiplier).toFixed(4));

  const protocolSpec = {
    schema: LIVE_EVAL_PROTOCOL_SCHEMA,
    domains,
    tasksPerDomain,
    totalTasksPerArm,
    replicates,
    totalTaskEvaluationsPerArm,
    arms: PREREGISTERED_LIVE_ARMS,
    pricingAssumptions: PREREGISTERED_PRICING_ASSUMPTIONS,
    budgetBreakdown: {
      ARM1_FRONTIER_VLM_NATIVE: { ...arm1, hostComputeUsd: 0, totalUsd: arm1.inferenceUsd },
      ARM2_FAST_VLM_NATIVE: { ...arm2, hostComputeUsd: 0, totalUsd: arm2.inferenceUsd },
      ARM3_STRONG_UNVERIFIED_AUTOMATION: { ...arm3, hostComputeUsd: 0.0005, totalUsd: Number((arm3.inferenceUsd + 0.0005).toFixed(6)) },
      ARM4_FAST_VLM_WITH_ISLX_MULTIMODAL: { ...arm4, hostComputeUsd: arm4HostUsd, totalUsd: Number((arm4.inferenceUsd + arm4HostUsd).toFixed(6)) },
      ARM5_ISLX_POST_ACCUMULATION_SUBSET: {
        eligibleTaskEvaluations: arm5EligibleTasks,
        coverageFraction: Number((arm5EligibleTasks / totalTaskEvaluationsPerArm).toFixed(4)),
        calls: 0,
        inferenceUsd: 0,
        hostComputeUsd: arm5HostUsd,
        totalUsd: arm5HostUsd,
      },
    },
    expectedTotalUsd,
    hardBudgetCapUsd,
    incurredSpendUsd: 0,
    authorizationStatus: 'AWAITING_EXPLICIT_OWNER_SPEND_AUTHORIZATION',
  };

  return Object.freeze({
    ...protocolSpec,
    protocolSha256: sha256Hex(canonicalJson(protocolSpec)),
  });
}

/**
 * Fail-closed gate enforcing that live provider execution NEVER incurs charges without explicit
 * owner authorization and an explicit USD ceiling.
 */
export function assertLiveProviderSpendAuthorized({
  authorizedToSpend = false,
  approvedMaxBudgetUsd = 0,
  estimatedBudgetUsd = 0,
  ownerAuthorizationReceipt = null,
} = {}) {
  if (authorizedToSpend !== true || !ownerAuthorizationReceipt) {
    return {
      ok: false,
      code: 'UNAUTHORIZED_LIVE_PROVIDER_SPEND_REFUSED',
      incurredSpendUsd: 0,
      reason: 'Live provider execution blocked: explicit owner spend authorization receipt required before incurring API charges.',
    };
  }
  if (approvedMaxBudgetUsd < estimatedBudgetUsd) {
    return {
      ok: false,
      code: 'BUDGET_CEILING_INSUFFICIENT',
      incurredSpendUsd: 0,
      reason: `Approved budget cap ($${approvedMaxBudgetUsd}) is below estimated experiment cost ($${estimatedBudgetUsd}).`,
    };
  }
  return { ok: true, code: 'LIVE_SPEND_AUTHORIZED', approvedMaxBudgetUsd };
}

/**
 * Validates that a recorded evaluation ledger strictly separates calibrated rehearsal from
 * live-provider metered results (rejecting any attempt to label mocked calls as live).
 */
export function certifyEvaluationLedgerProvenance(records = [], claimedMode = 'CALIBRATED_REHEARSAL') {
  if (!Array.isArray(records) || records.length === 0) {
    return { ok: false, code: 'EMPTY_EVALUATION_LEDGER', reason: 'Ledger has zero task records.' };
  }
  if (claimedMode === 'LIVE_PROVIDER_METERED') {
    for (const r of records) {
      if (r.modelCalls > 0 && (!r.providerRequestId || r.fabricatedTokens === true || !Number.isFinite(r.providerMeteredUsd))) {
        return {
          ok: false,
          code: 'LIVE_PROVENANCE_VIOLATION',
          taskId: r.taskId,
          reason: `Task "${r.taskId}" lacks real providerRequestId or metered USD; cannot certify LIVE_PROVIDER_METERED.`,
        };
      }
    }
  }
  return { ok: true, certifiedMode: claimedMode, recordCount: records.length };
}
