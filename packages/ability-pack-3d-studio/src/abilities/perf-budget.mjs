/**
 * Ability 4: `studio3d.perf_budget` (`deterministic`, `read_only`)
 *
 * Evaluates 3D scene & PlayCanvas SOGS Gaussian-splat performance budgets:
 *   - Triangle count (unit: triangles, default ceiling: 300,000)
 *   - Gaussian splat count (unit: splats, default ceiling: 2,000,000)
 *   - Compressed SOGS stream size (unit: mb, default ceiling: <= 80 MB)
 *   - Draw calls (unit: calls, default ceiling: 100)
 *   - Texture VRAM (unit: mb, default ceiling: 160 MB)
 *   - Post-processing shader passes (unit: passes, default ceiling: 4)
 *   - Target cadence (default 60 FPS / 16.67 ms frame budget)
 *
 * Enforces strict typed unit invariants (rejects negative, NaN, or non-finite values).
 */
import { sha256Hex } from '../pack-schema.mjs';
import { runStudio3dBlueprint } from './blueprint.mjs';

export const DEFAULT_STUDIO3D_BUDGETS = Object.freeze({
  maxTriangles: 300_000,
  maxSplats: 2_000_000,
  maxSogsMb: 80,
  maxDrawCalls: 100,
  maxTextureVramMb: 160,
  maxShaderPasses: 4,
  minTargetFps: 60,
});

function assertNonNegativeFinite(name, val, unit) {
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`UNIT_INVARIANT_VIOLATION: "${name}" (${unit}) must be a finite non-negative number, got ${val}.`);
  }
  return num;
}

function extractMetricsFromInput(input = {}) {
  const fromScaffold =
    input.scaffold_landingResult?.sceneMetrics ||
    input.scaffoldResult?.sceneMetrics ||
    input.upstreamOutputs?.['studio3d.scaffold_landing']?.sceneMetrics ||
    null;

  const fromBlueprint =
    input.blueprintResult?.budgetTargets?.estimatedSceneMetrics ||
    input.blueprint?.budgetTargets?.estimatedSceneMetrics ||
    input.upstreamOutputs?.['studio3d.blueprint']?.budgetTargets?.estimatedSceneMetrics ||
    null;

  const fromSir = input.sirManifest?.entities
    ? {
        triangles: input.sirManifest.entities.reduce((acc, e) => acc + Number(e.geometry?.triangles || 0), 0),
        splatCount: input.sirManifest.entities.reduce((acc, e) => acc + Number(e.sogs?.splatCount || 0), 0),
        sogsMb: input.sirManifest.entities.reduce((acc, e) => acc + Number(e.sogs?.compressedMb || 0), 0),
        drawCalls: input.sirManifest.entities.length * 4,
        textureVramMb: 32,
        shaderPasses: 2,
        targetFps: 60,
      }
    : null;

  const base = input.sceneMetrics || fromScaffold || fromBlueprint || fromSir || {};
  const hasExplicitMetric =
    input.sceneMetrics !== undefined ||
    fromScaffold !== null ||
    fromBlueprint !== null ||
    fromSir !== null ||
    input.triangles !== undefined ||
    input.splatCount !== undefined ||
    input.sogsMb !== undefined ||
    input.drawCalls !== undefined ||
    input.textureVramMb !== undefined ||
    input.shaderPasses !== undefined;

  return { hasExplicitMetric, base };
}

export async function runStudio3dPerfBudget(input = {}) {
  let { hasExplicitMetric, base } = extractMetricsFromInput(input);

  if (!hasExplicitMetric && (input.brief || input.productName || input.domain)) {
    const bp = await runStudio3dBlueprint(input);
    base = bp.budgetTargets.estimatedSceneMetrics;
    hasExplicitMetric = true;
  }

  if (!hasExplicitMetric) {
    throw new Error('studio3d.perf_budget requires sceneMetrics, explicit metric fields, sirManifest, or brief.');
  }

  const triangles = assertNonNegativeFinite('triangles', input.triangles ?? base.triangles ?? 0, 'triangles');
  const splatCount = assertNonNegativeFinite('splatCount', input.splatCount ?? base.splatCount ?? 0, 'splats');
  const sogsMb = assertNonNegativeFinite('sogsMb', input.sogsMb ?? base.sogsMb ?? 0, 'mb');
  const drawCalls = assertNonNegativeFinite('drawCalls', input.drawCalls ?? base.drawCalls ?? 1, 'calls');
  const textureVramMb = assertNonNegativeFinite('textureVramMb', input.textureVramMb ?? base.textureVramMb ?? 0, 'mb');
  const shaderPasses = assertNonNegativeFinite('shaderPasses', input.shaderPasses ?? base.shaderPasses ?? 1, 'passes');
  const targetFps = assertNonNegativeFinite('targetFps', input.targetFps ?? base.targetFps ?? 60, 'fps');

  if (targetFps < 1 || targetFps > 240) {
    throw new Error(`UNIT_INVARIANT_VIOLATION: "targetFps" must be within [1, 240], got ${targetFps}.`);
  }

  const ceilings = {
    ...DEFAULT_STUDIO3D_BUDGETS,
    ...(input.budgets && typeof input.budgets === 'object' ? input.budgets : {}),
  };

  const frameBudgetMs = Number((1000 / targetFps).toFixed(2));
  // Deterministic GPU/CPU frame cost estimator
  const estimatedFrameMs = Number(
    (
      1.2 +
      (triangles / 100_000) * 1.4 +
      (splatCount / 500_000) * 2.1 +
      (sogsMb / 80) * 1.2 +
      (drawCalls / 50) * 1.1 +
      (textureVramMb / 128) * 1.0 +
      shaderPasses * 1.15
    ).toFixed(2),
  );
  const headroomMs = Number((frameBudgetMs - estimatedFrameMs).toFixed(2));

  const checks = [
    { metric: 'triangles', actual: triangles, limit: ceilings.maxTriangles, unit: 'triangles' },
    { metric: 'splatCount', actual: splatCount, limit: ceilings.maxSplats, unit: 'splats' },
    { metric: 'sogsMb', actual: sogsMb, limit: ceilings.maxSogsMb, unit: 'mb' },
    { metric: 'drawCalls', actual: drawCalls, limit: ceilings.maxDrawCalls, unit: 'calls' },
    { metric: 'textureVramMb', actual: textureVramMb, limit: ceilings.maxTextureVramMb, unit: 'mb' },
    { metric: 'shaderPasses', actual: shaderPasses, limit: ceilings.maxShaderPasses, unit: 'passes' },
    { metric: 'estimatedFrameMs', actual: estimatedFrameMs, limit: frameBudgetMs, unit: 'ms' },
  ];

  const violations = [];
  for (const c of checks) {
    if (c.actual > c.limit) {
      violations.push({
        metric: c.metric,
        actual: c.actual,
        limit: c.limit,
        unit: c.unit,
        severity: c.metric === 'sogsMb' || c.metric === 'estimatedFrameMs' ? 'critical' : 'major',
        message: `${c.metric} (${c.actual} ${c.unit}) exceeds Meridian budget ceiling (${c.limit} ${c.unit}).`,
      });
    }
  }

  const withinBudget = violations.length === 0;
  const payload = {
    schema: 'islx.studio3d.perf-budget/v1',
    withinBudget,
    status: withinBudget ? 'WITHIN_BUDGET' : 'BUDGET_EXCEEDED',
    metrics: {
      triangles: { value: triangles, unit: 'triangles' },
      splatCount: { value: splatCount, unit: 'splats' },
      sogsMb: { value: sogsMb, unit: 'mb' },
      drawCalls: { value: drawCalls, unit: 'calls' },
      textureVramMb: { value: textureVramMb, unit: 'mb' },
      shaderPasses: { value: shaderPasses, unit: 'passes' },
      targetFps: { value: targetFps, unit: 'fps' },
      frameBudgetMs: { value: frameBudgetMs, unit: 'ms' },
      estimatedFrameMs: { value: estimatedFrameMs, unit: 'ms' },
      headroomMs: { value: headroomMs, unit: 'ms' },
    },
    ceilings,
    violations,
    unitInvariantsVerified: true,
    tokensUsed: 0,
  };

  return {
    ...payload,
    evidenceHash: sha256Hex(payload),
  };
}
