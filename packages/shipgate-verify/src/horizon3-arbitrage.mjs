/**
 * Horizon 3: Verified Compute Arbitrage.
 *
 * Once a repository has ratcheted `@requires` / `@ensures` and `.islx` contracts, the specification
 * carries the intelligence:
 *   - Routes routine feature, refactor, and CI-repair turns to ultra-fast, low-cost models first
 *     (Cerebras / DeepSeek / Flash / Haiku tiers).
 *   - Runs the out-of-process Dual-SMT oracle (`Z3` + `cvc5`) + rule-weakening lock (`findWeakenedRules`)
 *     on every draft.
 *   - Feeds exact mathematical counterexamples back to the fast model for up to `maxFastTries` (default 2).
 *   - Automatically escalates to a heavy frontier model ONLY when `Z3` + `cvc5` hands back a
 *     counterexample (or blocked weakening) the fast model cannot resolve in two tries!
 */
import { checkRules, findWeakenedRules } from '../../workspace-host/src/rule-prover.mjs';

export const DEFAULT_ARBITRAGE_RATES = Object.freeze({
  fast: {
    id: 'cerebras-gpt-oss-120b',
    inputPer1MUsd: 0.35,
    outputPer1MUsd: 0.75,
  },
  frontier: {
    id: 'frontier-reasoning',
    inputPer1MUsd: 3.0,
    outputPer1MUsd: 15.0,
  },
});

function costUsd(rate, inputTokens = 0, outputTokens = 0) {
  return (inputTokens * rate.inputPer1MUsd + outputTokens * rate.outputPer1MUsd) / 1_000_000;
}

function round6(n) {
  return Math.round(n * 1_000_000) / 1_000_000;
}

async function verifyCandidateDraft({ path, beforeSource, afterSource, approvedWeakenings }) {
  const weakenings = findWeakenedRules([
    { path, before: beforeSource, after: afterSource, approved: approvedWeakenings },
  ]);
  const ruleResults = await checkRules([
    { path, before: beforeSource, after: afterSource, approved: approvedWeakenings },
  ]);
  const broken = ruleResults.filter((r) => r.status === 'broken');
  const notProven = ruleResults.filter((r) => r.status === 'not-proven');
  const proven =
    weakenings.length === 0 &&
    broken.length === 0 &&
    notProven.length === 0 &&
    ruleResults.length > 0 &&
    ruleResults.every((r) => r.status === 'proven');

  const reasons = [
    ...weakenings.map(
      (w) => `Rule weakening blocked (${w.name}): cannot relax [${w.weaker.was.join('; ')}] without owner signature.`,
    ),
    ...broken.map((b) => `Dual-SMT counterexample (${b.name}): ${b.detail}`),
    ...notProven.map((u) => `Not proven (${u.name}): ${u.detail}`),
  ];

  return {
    proven,
    weakenings,
    ruleResults,
    feedback: reasons.join('\n'),
  };
}

/**
 * Execute a spec-gated coding turn with Fast-First -> 2-Try Counterexample Repair -> Automatic Frontier Escalation.
 */
export async function runVerifiedComputeArbitrage({
  task,
  path,
  beforeSource,
  maxFastTries = 2,
  fastModel,
  frontierModel,
  approvedWeakenings = [],
  rates = DEFAULT_ARBITRAGE_RATES,
}) {
  if (typeof fastModel !== 'function' || typeof frontierModel !== 'function') {
    throw new Error('runVerifiedComputeArbitrage requires both `fastModel` and `frontierModel` callbacks.');
  }

  const priorFailures = [];
  let counterexampleFeedback = '';
  let fastInputTokens = 0;
  let fastOutputTokens = 0;
  let frontierInputTokens = 0;
  let frontierOutputTokens = 0;
  let fastAttemptsUsed = 0;
  let frontierAttemptsUsed = 0;

  // Stage 1: Fast-tier attempts (`1 .. maxFastTries`)
  for (let attempt = 1; attempt <= maxFastTries; attempt += 1) {
    fastAttemptsUsed += 1;
    const draft = await fastModel({
      attempt,
      task,
      path,
      beforeSource,
      counterexampleFeedback,
      priorFailures: [...priorFailures],
    });
    fastInputTokens += Number(draft.inputTokens || 0);
    fastOutputTokens += Number(draft.outputTokens || 0);

    const check = await verifyCandidateDraft({
      path,
      beforeSource,
      afterSource: draft.code,
      approvedWeakenings,
    });

    if (check.proven) {
      const actualUsd = round6(costUsd(rates.fast, fastInputTokens, fastOutputTokens));
      // Unverified baseline requires frontier reasoning on every turn (~1.5x thinking output tokens)
      const allFrontierBaselineUsd = round6(
        costUsd(rates.frontier, Math.max(1200, fastInputTokens), Math.round(Math.max(450, fastOutputTokens) * 1.5)),
      );
      return {
        ok: true,
        resolvedBy: 'fast',
        escalatedToFrontier: false,
        fastAttemptsUsed,
        frontierAttemptsUsed: 0,
        finalCode: draft.code,
        ruleResults: check.ruleResults,
        priorFailures,
        economics: {
          fastInputTokens,
          fastOutputTokens,
          frontierInputTokens: 0,
          frontierOutputTokens: 0,
          actualUsd,
          allFrontierBaselineUsd,
          savedUsd: round6(Math.max(0, allFrontierBaselineUsd - actualUsd)),
        },
      };
    }

    counterexampleFeedback = check.feedback;
    priorFailures.push({
      tier: 'fast',
      attempt,
      feedback: check.feedback,
    });
  }

  // Stage 2: Fast model could not resolve the Z3 + cvc5 counterexample in `maxFastTries` -> Escalate to Frontier!
  frontierAttemptsUsed = 1;
  const frontierDraft = await frontierModel({
    attempt: 1,
    task,
    path,
    beforeSource,
    counterexampleFeedback,
    priorFailures: [...priorFailures],
  });
  frontierInputTokens += Number(frontierDraft.inputTokens || 0);
  frontierOutputTokens += Number(frontierDraft.outputTokens || 0);

  const frontierCheck = await verifyCandidateDraft({
    path,
    beforeSource,
    afterSource: frontierDraft.code,
    approvedWeakenings,
  });

  const actualUsd = round6(
    costUsd(rates.fast, fastInputTokens, fastOutputTokens) +
      costUsd(rates.frontier, frontierInputTokens, frontierOutputTokens),
  );
  const allFrontierBaselineUsd = round6(
    costUsd(
      rates.frontier,
      fastInputTokens + frontierInputTokens,
      Math.round((fastOutputTokens + frontierOutputTokens) * 1.4),
    ),
  );

  return {
    ok: frontierCheck.proven,
    resolvedBy: frontierCheck.proven ? 'frontier' : 'unresolved',
    escalatedToFrontier: true,
    fastAttemptsUsed,
    frontierAttemptsUsed,
    finalCode: frontierDraft.code,
    ruleResults: frontierCheck.ruleResults,
    priorFailures: frontierCheck.proven
      ? priorFailures
      : [...priorFailures, { tier: 'frontier', attempt: 1, feedback: frontierCheck.feedback }],
    economics: {
      fastInputTokens,
      fastOutputTokens,
      frontierInputTokens,
      frontierOutputTokens,
      actualUsd,
      allFrontierBaselineUsd,
      savedUsd: round6(Math.max(0, allFrontierBaselineUsd - actualUsd)),
    },
  };
}

/**
 * Aggregate unit-economics & outcome-priced margin telemetry across a portfolio of verified tickets.
 */
export function evaluateArbitragePortfolio(runs = [], { outcomePricePerTicketUsd = 2.5 } = {}) {
  const totalTickets = runs.length;
  const provenRuns = runs.filter((r) => r.ok);
  const fastResolved = provenRuns.filter((r) => r.resolvedBy === 'fast').length;
  const frontierResolved = provenRuns.filter((r) => r.resolvedBy === 'frontier').length;

  const totalActualUsd = round6(runs.reduce((acc, r) => acc + Number(r.economics?.actualUsd || 0), 0));
  const totalBaselineUsd = round6(
    runs.reduce((acc, r) => acc + Number(r.economics?.allFrontierBaselineUsd || 0), 0),
  );
  const totalSavedUsd = round6(Math.max(0, totalBaselineUsd - totalActualUsd));
  const costReductionRatio =
    totalBaselineUsd > 0 ? Math.round(((totalBaselineUsd - totalActualUsd) / totalBaselineUsd) * 10000) / 10000 : 0;
  const fastResolutionRate =
    provenRuns.length > 0 ? Math.round((fastResolved / provenRuns.length) * 10000) / 10000 : 0;

  const outcomeRevenueUsd = round6(provenRuns.length * outcomePricePerTicketUsd);
  const grossMarginRatio =
    outcomeRevenueUsd > 0
      ? Math.round(((outcomeRevenueUsd - totalActualUsd) / outcomeRevenueUsd) * 10000) / 10000
      : 0;

  return {
    totalTickets,
    provenTickets: provenRuns.length,
    fastResolved,
    frontierResolved,
    fastResolutionRate,
    totalActualUsd,
    totalBaselineUsd,
    totalSavedUsd,
    costReductionRatio,
    avgCostPerProvenTicketUsd: provenRuns.length > 0 ? round6(totalActualUsd / provenRuns.length) : 0,
    outcomeRevenueUsd,
    grossMarginRatio,
  };
}
