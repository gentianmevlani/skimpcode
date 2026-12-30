/**
 * Ability 6: `studio3d.ship_gate` (`deterministic`, `propose_only`)
 *
 * Topological DAG release gate depending on:
 *   - `studio3d.blueprint`
 *   - `studio3d.audit_anti_slop`
 *   - `studio3d.perf_budget`
 *   - `studio3d.visual_witness`
 *
 * Produces a sealed `MERIDIAN_READY` or `BLOCKED_SLOP_OR_BUDGET` release receipt.
 */
import { sha256Hex } from '../pack-schema.mjs';

export async function runStudio3dShipGate(input = {}) {
  const upstream = input.upstreamOutputs || {};

  const blueprint =
    input.blueprintResult ||
    input.blueprint ||
    upstream['studio3d.blueprint'] ||
    null;

  const antiSlop =
    input.audit_anti_slopResult ||
    input.auditResult ||
    input.antiSlopResult ||
    upstream['studio3d.audit_anti_slop'] ||
    null;

  const perfBudget =
    input.perf_budgetResult ||
    input.perfResult ||
    input.perfBudgetResult ||
    upstream['studio3d.perf_budget'] ||
    null;

  const visualWitness =
    input.visual_witnessResult ||
    input.witnessResult ||
    input.visualWitnessResult ||
    upstream['studio3d.visual_witness'] ||
    null;

  if (!blueprint || !antiSlop || !perfBudget || !visualWitness) {
    throw new Error(
      'studio3d.ship_gate requires all 4 upstream gate results: blueprintResult, audit_anti_slopResult, perf_budgetResult, and visual_witnessResult.',
    );
  }

  const blockers = [];

  const blueprintOk = Boolean(
    blueprint.blueprintId &&
      blueprint.designTokens &&
      blueprint.sirManifest &&
      blueprint.cameraRig?.dprCap <= 2 &&
      blueprint.scrollStorytelling?.reducedMotionContract,
  );
  if (!blueprintOk) {
    blockers.push({
      gate: 'blueprint',
      code: 'INVALID_MERIDIAN_BLUEPRINT',
      detail: 'Blueprint missing required Meridian tokens, SIR manifest, DPR <= 2 cap, or reduced-motion contract.',
    });
  }

  const antiSlopOk = Boolean(antiSlop.passed === true);
  if (!antiSlopOk) {
    for (const d of antiSlop.defects || []) {
      if (d.severity === 'critical' || d.severity === 'major') {
        blockers.push({
          gate: 'anti_slop',
          code: d.ruleId,
          detail: d.detail,
        });
      }
    }
    if ((antiSlop.defects || []).length === 0) {
      blockers.push({
        gate: 'anti_slop',
        code: 'ANTI_SLOP_GATE_FAILED',
        detail: `Anti-slop audit failed (score=${antiSlop.score}).`,
      });
    }
  }

  const perfBudgetOk = Boolean(perfBudget.withinBudget === true && perfBudget.unitInvariantsVerified === true);
  if (!perfBudgetOk) {
    for (const v of perfBudget.violations || []) {
      blockers.push({
        gate: 'perf_budget',
        code: `PERF_BUDGET_${String(v.metric || 'VIOLATION').toUpperCase()}`,
        detail: v.message,
      });
    }
    if ((perfBudget.violations || []).length === 0) {
      blockers.push({
        gate: 'perf_budget',
        code: 'PERF_BUDGET_EXCEEDED',
        detail: 'Performance budget evaluation did not pass.',
      });
    }
  }

  const visualWitnessOk = Boolean(
    visualWitness.passed === true && visualWitness.witnessVerification?.valid === true,
  );
  if (!visualWitnessOk) {
    for (const f of visualWitness.failures || []) {
      blockers.push({
        gate: 'visual_witness',
        code: f.code,
        detail: f.detail,
      });
    }
    if ((visualWitness.failures || []).length === 0) {
      blockers.push({
        gate: 'visual_witness',
        code: visualWitness.code || 'VISUAL_WITNESS_FAILED',
        detail: 'Multimodal B7 visual witness check did not pass.',
      });
    }
  }

  const ready = blueprintOk && antiSlopOk && perfBudgetOk && visualWitnessOk && blockers.length === 0;
  const decision = ready ? 'MERIDIAN_READY' : 'BLOCKED_SLOP_OR_BUDGET';

  const payload = {
    schema: 'islx.studio3d.ship-gate/v1',
    decision,
    ready,
    blueprintId: blueprint.blueprintId || null,
    gates: {
      blueprint: blueprintOk,
      antiSlop: antiSlopOk,
      perfBudget: perfBudgetOk,
      visualWitness: visualWitnessOk,
    },
    blockers,
    upstreamDigests: {
      blueprintEvidenceHash: blueprint.evidenceHash || null,
      antiSlopEvidenceHash: antiSlop.evidenceHash || null,
      perfBudgetEvidenceHash: perfBudget.evidenceHash || null,
      visualWitnessEvidenceHash: visualWitness.evidenceHash || null,
      b7WitnessReceiptHash: visualWitness.witnessReceipt?.receiptHash || null,
    },
    sealedAt: input.generatedAt || new Date().toISOString(),
    tokensUsed: 0,
  };

  return {
    ...payload,
    evidenceHash: sha256Hex(payload),
  };
}
