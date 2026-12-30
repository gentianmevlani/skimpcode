/**
 * Measured lifecycle economics (Verified Adaptive Execution, phase 4).
 *
 * Decides capability promotion from a cost ledger instead of built-in constants. Every ledger entry
 * carries its source. Unmeasured entries block the decision (INSUFFICIENT_COST_DATA) unless the caller
 * passes `allowAssumedInputs`, in which case the decision is labelled ASSUMPTION_BASED. A recurring task
 * that runs a batch of invocations counts as one avoided model call.
 *
 * Ledger shape (USD are shadow costs at the caller's rates):
 *   modelCallUsd            { value, source }  cost of one model call the capability would replace
 *   autonomousHitRate       { value, source }  share of recurring tasks the router executes without a model
 *   contractAuthoringUsd    { value, source }  per contract version
 *   contractReviewUsd       { value, source }  per contract version (independent review)
 *   failedPromotionRate     { value, source }  share of candidates that do not verify (authoring is repeated)
 *   executionUsd            { value, source }  per executed task (local Wasm is ~0)
 */
const REQUIRED = ['modelCallUsd', 'autonomousHitRate', 'contractAuthoringUsd', 'contractReviewUsd'];

export function evaluatePromotionEconomics({ expectedRecurringTasks, expectedRequirementChanges = 0, ledger, allowAssumedInputs = false }) {
  const missing = REQUIRED.filter((k) => typeof ledger?.[k]?.value !== 'number');
  const assumed = Object.entries(ledger || {}).filter(([, v]) => v && v.source !== 'measured').map(([k, v]) => `${k} (${v.source})`);
  if (missing.length > 0 || (assumed.length > 0 && !allowAssumedInputs)) {
    return {
      decision: 'DECLINE_TO_FORGE',
      code: 'INSUFFICIENT_COST_DATA',
      reason: `Promotion needs measured costs. Missing: ${missing.join(', ') || 'none'}. Not measured: ${assumed.join(', ') || 'none'}.`,
      missing,
      notMeasured: assumed,
    };
  }
  const v = (k, d = 0) => (typeof ledger[k]?.value === 'number' ? ledger[k].value : d);
  const tasks = Math.max(0, Number(expectedRecurringTasks) || 0);
  const versions = 1 + Math.max(0, Number(expectedRequirementChanges) || 0);
  const perVersion = (v('contractAuthoringUsd') + v('contractReviewUsd')) / Math.max(1e-9, 1 - v('failedPromotionRate'));
  const lifecycleCost = perVersion * versions + tasks * v('autonomousHitRate') * v('executionUsd');
  const avoided = tasks * v('autonomousHitRate');
  const savings = avoided * v('modelCallUsd');
  const marginPerTask = v('autonomousHitRate') * (v('modelCallUsd') - v('executionUsd'));
  const breakEvenTasks = marginPerTask > 0 ? Math.ceil((perVersion * versions) / marginPerTask) : null;
  const net = Number((savings - lifecycleCost).toFixed(6));
  return {
    decision: net > 0 ? 'PROMOTE_TO_FORGE' : 'DECLINE_TO_FORGE',
    code: net > 0 ? 'MEASURED_NET_POSITIVE' : marginPerTask > 0 ? 'BELOW_BREAKEVEN' : 'NO_AUTONOMOUS_REUSE',
    basis: assumed.length > 0 ? 'ASSUMPTION_BASED' : 'MEASURED',
    assumptions: assumed,
    expectedRecurringTasks: tasks,
    contractVersions: versions,
    expectedAvoidedModelCalls: Number(avoided.toFixed(3)),
    expectedSavingsUsd: Number(savings.toFixed(6)),
    expectedLifecycleCostUsd: Number(lifecycleCost.toFixed(6)),
    expectedNetUsd: net,
    breakEvenTasks,
    reason: `${avoided.toFixed(2)} avoided calls x $${v('modelCallUsd')} vs ${versions} contract version(s) at $${perVersion.toFixed(4)} each.`,
  };
}
