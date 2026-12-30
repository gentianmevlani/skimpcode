/**
 * Exo Procedural Skill Engine (`@islx/exo-reflexes/exo-skills`).
 *
 * Implements schema `islx.exo-skill/v1` for structured multi-step procedural skills,
 * dual-fact workspace grounding (`requirements.lock.json` + 6-axis Sentinel),
 * `@islx/capability-resolver` registration for direct natural-language resolution,
 * and 6 built-in First-Party Exo Procedural Skills.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { digestJson } from '../../sdk/src/receipt.mjs';
import {
  canonicalJson,
  checkSentinel,
  computeWorkspaceBindings,
  sha256Hex,
} from '../../authority/src/index.mjs';
import {
  PERMISSION_SCOPE_RANK,
  evaluateCapabilityFreshness,
} from '../../capability-resolver/src/index.mjs';

const EXO_SKILLS_DIR = resolve(fileURLToPath(new URL('.', import.meta.url)));

function isDatalessFile(filePath) {
  try {
    const st = statSync(filePath);
    return st.size > 0 && st.blocks === 0;
  } catch {
    return false;
  }
}

export const EXO_SKILL_SCHEMA = 'islx.exo-skill/v1';
export const EXO_SKILL_RECEIPT_SCHEMA = 'islx.exo-skill-receipt/v1';

const VALID_ON_FAILURE = new Set(['abort', 'continue', 'fallback']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function summarizeInputsForHash(inputs) {
  if (!isPlainObject(inputs)) {
    return typeof inputs === 'string' ? inputs.slice(0, 256) : typeof inputs;
  }
  const summary = {};
  for (const key of Object.keys(inputs).sort().slice(0, 32)) {
    const val = inputs[key];
    if (val === null || val === undefined || typeof val === 'boolean' || typeof val === 'number') {
      summary[key] = val;
    } else if (typeof val === 'string') {
      summary[key] = val.length > 128 ? `${val.slice(0, 128)}...[len:${val.length}]` : val;
    } else if (Array.isArray(val)) {
      summary[key] = `array[len:${val.length}]`;
    } else if (ArrayBuffer.isView(val)) {
      summary[key] = `typed_array[len:${val.byteLength}]`;
    } else if (typeof val === 'object') {
      summary[key] = {
        type: val.constructor?.name || 'Object',
        kind: typeof val.kind === 'string' ? val.kind : null,
        keys: Object.keys(val).slice(0, 8),
      };
    } else {
      summary[key] = typeof val;
    }
  }
  return summary;
}

function deepGet(source, path) {
  if (!path || typeof path !== 'string') return undefined;
  const parts = path.split('.').filter(Boolean);
  let cursor = source;
  for (const part of parts) {
    if (cursor === null || cursor === undefined || typeof cursor !== 'object') {
      return undefined;
    }
    cursor = cursor[part];
  }
  return cursor;
}

function resolveWiringSpec(spec, ctx) {
  if (typeof spec === 'function') {
    return spec(ctx);
  }
  if (!isPlainObject(spec)) {
    return { ...ctx.inputs };
  }
  const out = {};
  for (const [targetKey, sourceExpr] of Object.entries(spec)) {
    if (typeof sourceExpr === 'function') {
      out[targetKey] = sourceExpr(ctx);
    } else if (typeof sourceExpr === 'string' && sourceExpr.startsWith('$')) {
      const val = deepGet(ctx, sourceExpr.slice(1));
      if (val !== undefined) out[targetKey] = val;
    } else {
      out[targetKey] = sourceExpr;
    }
  }
  return out;
}

function evaluateCondition(cond, ctx) {
  if (cond === undefined || cond === null) return true;
  if (typeof cond === 'function') return Boolean(cond(ctx));
  if (typeof cond === 'boolean') return cond;
  if (isPlainObject(cond)) {
    const actual = cond.path ? deepGet(ctx, cond.path) : undefined;
    if (Object.hasOwn(cond, 'equals')) return actual === cond.equals;
    if (Object.hasOwn(cond, 'notEquals')) return actual !== cond.notEquals;
    if (cond.truthy) return Boolean(actual);
    if (cond.falsy) return !actual;
  }
  return Boolean(cond);
}

function evaluateCheckEntries(checks, ctx, kind) {
  const results = [];
  for (let i = 0; i < (checks || []).length; i += 1) {
    const item = checks[i];
    if (typeof item === 'string') {
      results.push({ name: item, passed: true, reason: null });
      continue;
    }
    if (typeof item === 'function') {
      const ok = Boolean(item(ctx));
      results.push({ name: item.name || `${kind}_${i}`, passed: ok, reason: ok ? null : `${kind} check failed` });
      if (!ok) return { ok: false, failedName: item.name || `${kind}_${i}`, reason: `${kind} check failed`, results };
      continue;
    }
    if (isPlainObject(item) && typeof item.check === 'function') {
      const res = item.check(ctx);
      const passed = typeof res === 'object' ? res.ok !== false : Boolean(res);
      const reason = typeof res === 'object' && res.reason ? res.reason : passed ? null : `${item.name || kind} failed`;
      results.push({ name: item.name || `${kind}_${i}`, passed, reason });
      if (!passed) return { ok: false, failedName: item.name || `${kind}_${i}`, reason, results };
    }
  }
  return { ok: true, failedName: null, reason: null, results };
}

/**
 * Dual-fact workspace grounding check:
 *   1. Validates `requirements.lock.json` (if present or required) including file SHA-256 checksums
 *      and pinned binding hashes against the live workspace.
 *   2. Validates 6-axis Sentinel bindings via `@islx/authority`.
 */
export function verifyWorkspaceFacts({
  workspaceRoot = process.cwd(),
  authorityEngine = null,
  expectedBindings = null,
  liveBindings = null,
  requirementsLockPath = null,
  requireLockFile = false,
  nowMs = Date.now(),
} = {}) {
  const root = resolve(workspaceRoot || process.cwd());
  const lockPath = requirementsLockPath
    ? (isAbsolute(requirementsLockPath) ? resolve(requirementsLockPath) : resolve(root, requirementsLockPath))
    : join(root, 'requirements.lock.json');

  const requirementsLock = {
    path: lockPath,
    present: existsSync(lockPath),
    valid: true,
    code: 'LOCK_NOT_PRESENT_OPTIONAL',
    reason: null,
    checkedFiles: 0,
    mismatchedFiles: [],
    pinnedBindings: null,
  };

  let lockDoc = null;
  if (requirementsLock.present) {
    try {
      lockDoc = JSON.parse(readFileSync(lockPath, 'utf8'));
    } catch (err) {
      requirementsLock.valid = false;
      requirementsLock.code = 'REQUIREMENTS_LOCK_INVALID_JSON';
      requirementsLock.reason = err instanceof Error ? err.message : String(err);
    }

    if (requirementsLock.valid && (!isPlainObject(lockDoc))) {
      requirementsLock.valid = false;
      requirementsLock.code = 'REQUIREMENTS_LOCK_MALFORMED';
      requirementsLock.reason = 'requirements.lock.json must contain a JSON object.';
    }

    if (requirementsLock.valid) {
      const fileHashes = isPlainObject(lockDoc.files)
        ? lockDoc.files
        : isPlainObject(lockDoc.hashes)
          ? lockDoc.hashes
          : null;

      if (fileHashes) {
        for (const [relPath, expectedSha] of Object.entries(fileHashes)) {
          const abs = isAbsolute(relPath) ? resolve(relPath) : resolve(root, relPath);
          requirementsLock.checkedFiles += 1;
          if (!existsSync(abs)) {
            requirementsLock.mismatchedFiles.push({ path: relPath, reason: 'missing' });
            continue;
          }
          const actualSha = sha256Hex(readFileSync(abs));
          if (actualSha !== expectedSha) {
            requirementsLock.mismatchedFiles.push({
              path: relPath,
              reason: 'sha256_mismatch',
              expected: expectedSha,
              actual: actualSha,
            });
          }
        }
        if (requirementsLock.mismatchedFiles.length > 0) {
          requirementsLock.valid = false;
          requirementsLock.code = 'REQUIREMENTS_LOCK_FILE_HASH_MISMATCH';
          requirementsLock.reason = `requirements.lock.json hash mismatch on ${requirementsLock.mismatchedFiles.map((m) => m.path).join(', ')}.`;
        }
      }

      if (isPlainObject(lockDoc.bindings) || isPlainObject(lockDoc.sentinelBindings)) {
        requirementsLock.pinnedBindings = lockDoc.bindings || lockDoc.sentinelBindings;
      } else if (
        lockDoc.contractSha256 ||
        lockDoc.requirementSha256 ||
        lockDoc.authorityScopeHash ||
        lockDoc.dependencySliceHash ||
        lockDoc.envSchemaHash
      ) {
        requirementsLock.pinnedBindings = {
          contractSha256: lockDoc.contractSha256 || null,
          requirementSha256: lockDoc.requirementSha256 || null,
          authorityScopeHash: lockDoc.authorityScopeHash || null,
          dependencySliceHash: lockDoc.dependencySliceHash || null,
          envSchemaHash: lockDoc.envSchemaHash || null,
          leaseExpiresAtMs: lockDoc.leaseExpiresAtMs ?? null,
        };
      }

      if (requirementsLock.valid) {
        requirementsLock.code = 'REQUIREMENTS_LOCK_VERIFIED';
      }
    }
  } else if (requireLockFile) {
    requirementsLock.valid = false;
    requirementsLock.code = 'REQUIREMENTS_LOCK_MISSING';
    requirementsLock.reason = `Required lockfile not found at ${lockPath}.`;
  }

  const effectiveExpected = expectedBindings || requirementsLock.pinnedBindings || null;
  const effectiveLive =
    liveBindings ||
    (typeof authorityEngine?.captureWorkspaceBindings === 'function'
      ? authorityEngine.captureWorkspaceBindings({ workspaceRoot: root, nowMs })
      : computeWorkspaceBindings({ workspaceRoot: root, nowMs }));

  const sentinel =
    typeof authorityEngine?.checkSentinel === 'function'
      ? authorityEngine.checkSentinel({
          workspaceRoot: root,
          expectedBindings: effectiveExpected,
          liveBindings: effectiveLive,
          nowMs,
        })
      : checkSentinel({
          workspaceRoot: root,
          expectedBindings: effectiveExpected,
          liveBindings: effectiveLive,
          nowMs,
        });

  const ok = Boolean(requirementsLock.valid) && sentinel.valid !== false;
  let code = 'WORKSPACE_FACTS_VERIFIED';
  let reason = null;
  if (!requirementsLock.valid) {
    code = requirementsLock.code;
    reason = requirementsLock.reason;
  } else if (sentinel.valid === false) {
    code = sentinel.code || 'SENTINEL_DRIFT_DETECTED';
    reason = `6-axis Sentinel drift detected on axes: ${(sentinel.invalidatedAxes || []).join(', ')}.`;
  }

  const factsDigest = sha256Hex(
    canonicalJson({
      workspaceRoot: root,
      requirementsLockCode: requirementsLock.code,
      requirementsLockValid: requirementsLock.valid,
      sentinelCode: sentinel.code,
      sentinelValid: sentinel.valid !== false,
      invalidatedAxes: sentinel.invalidatedAxes || [],
    }),
  );

  return {
    ok,
    valid: ok,
    code,
    reason,
    workspaceRoot: root,
    requirementsLock,
    sentinel,
    liveBindings: effectiveLive,
    checkedAtMs: nowMs,
    factsDigest,
  };
}

/**
 * Validates and normalizes an `islx.exo-skill/v1` procedural skill definition.
 */
export function defineExoSkill(raw) {
  if (!isPlainObject(raw)) {
    throw new TypeError('Exo skill definition must be an object.');
  }
  const skillId = String(raw.skillId || raw.id || '').trim();
  if (!skillId) {
    throw new Error('Exo skill requires a non-empty skillId.');
  }
  const version = String(raw.version || '1.0.0').trim();
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`Exo skill "${skillId}" has invalid SemVer "${version}".`);
  }
  const maxPermissionScope = String(raw.maxPermissionScope || 'propose_only').toLowerCase();
  if (!Object.hasOwn(PERMISSION_SCOPE_RANK, maxPermissionScope)) {
    throw new Error(`Exo skill "${skillId}" has invalid maxPermissionScope "${maxPermissionScope}".`);
  }
  if (!Array.isArray(raw.steps) || raw.steps.length === 0) {
    throw new Error(`Exo skill "${skillId}" must declare at least one procedural step.`);
  }

  const steps = raw.steps.map((step, idx) => {
    if (!isPlainObject(step)) {
      throw new TypeError(`Exo skill "${skillId}" step[${idx}] must be an object.`);
    }
    const stepId = String(step.stepId || step.id || `step_${idx + 1}`).trim();
    const onFailure = String(step.onFailure || (step.fallback ? 'fallback' : 'abort')).toLowerCase();
    if (!VALID_ON_FAILURE.has(onFailure)) {
      throw new Error(`Exo skill "${skillId}" step "${stepId}" has invalid onFailure "${onFailure}".`);
    }
    if (!step.capabilityId && !step.intent && typeof step.run !== 'function') {
      throw new Error(
        `Exo skill "${skillId}" step "${stepId}" must specify capabilityId, intent, or run().`,
      );
    }
    return Object.freeze({
      stepId,
      capabilityId: step.capabilityId ? String(step.capabilityId) : null,
      intent: step.intent ? String(step.intent) : null,
      run: typeof step.run === 'function' ? step.run : null,
      inputWiring: step.inputWiring || step.inputs || null,
      when: step.when ?? step.branchCondition ?? null,
      fallback: step.fallback || null,
      onFailure,
      optional: Boolean(step.optional),
      description: step.description ? String(step.description) : stepId,
    });
  });

  return Object.freeze({
    schema: EXO_SKILL_SCHEMA,
    skillId,
    version,
    title: String(raw.title || skillId).trim(),
    summary: String(raw.summary || raw.title || skillId).trim(),
    domainFacets: Object.freeze([...new Set((raw.domainFacets || []).map(String))]),
    entityTargets: Object.freeze([...new Set((raw.entityTargets || []).map(String))]),
    actionVerbs: Object.freeze([...new Set((raw.actionVerbs || []).map(String))]),
    triggerIntents: Object.freeze([...new Set((raw.triggerIntents || []).map((t) => String(t).trim()).filter(Boolean))]),
    excludedConcepts: Object.freeze([...new Set((raw.excludedConcepts || []).map(String))]),
    preconditions: Object.freeze([...(raw.preconditions || [])]),
    steps: Object.freeze(steps),
    postconditions: Object.freeze([...(raw.postconditions || [])]),
    maxPermissionScope,
    requiresWorkspaceFacts: raw.requiresWorkspaceFacts !== false,
    allowDriftOnFactCheck: Boolean(raw.allowDriftOnFactCheck),
    typedInputs: Object.freeze([...(raw.typedInputs || [])]),
    typedOutputs: Object.freeze([...(raw.typedOutputs || [])]),
    outputComposer: typeof raw.outputComposer === 'function' ? raw.outputComposer : null,
  });
}

/**
 * 6 Built-in First-Party Exo Procedural Skills (`islx.exo-skill/v1`).
 */
export const BUILTIN_EXO_SKILLS = Object.freeze([
  // 1. exo.repo_deep_assurance
  defineExoSkill({
    skillId: 'exo.repo_deep_assurance',
    version: '1.0.0',
    title: 'Exo Deep Repository Assurance Workflow',
    summary: 'Procedural skill executing VibeCheck code graph, architecture routes, security scan, and release readiness.',
    domainFacets: ['exo', 'procedural', 'vibecheck', 'assurance', 'repository', 'security', 'routes'],
    entityTargets: ['repository', 'code_graph', 'routes', 'security_findings', 'release_readiness'],
    actionVerbs: ['audit', 'scan', 'verify', 'analyze'],
    triggerIntents: [
      'run deep repository assurance',
      'deep assurance scan across repository',
      'run exo repo deep assurance',
      'full vibecheck procedural assurance',
    ],
    preconditions: [
      {
        name: 'repo_root_present',
        check: (ctx) => Boolean(ctx.inputs?.repoRoot || ctx.workspaceRoot),
      },
    ],
    steps: [
      {
        stepId: 'code_graph',
        capabilityId: 'vibecheck.code_graph',
        inputWiring: (ctx) => ({
          repoRoot: ctx.inputs.repoRoot || ctx.workspaceRoot,
          includeTests: ctx.inputs.includeTests !== false,
        }),
      },
      {
        stepId: 'architecture_routes',
        capabilityId: 'vibecheck.architecture_routes',
        inputWiring: (ctx) => ({
          repoRoot: ctx.inputs.repoRoot || ctx.workspaceRoot,
          codeGraphResult: ctx.stepOutputs.code_graph,
          graphResult: ctx.stepOutputs.code_graph,
        }),
      },
      {
        stepId: 'security_scan',
        capabilityId: 'vibecheck.security_scan',
        inputWiring: (ctx) => ({
          repoRoot: ctx.inputs.repoRoot || ctx.workspaceRoot,
          targetPaths: ctx.inputs.changedPaths || ctx.inputs.targetPaths || null,
          codeGraphResult: ctx.stepOutputs.code_graph,
        }),
      },
      {
        stepId: 'release_readiness',
        capabilityId: 'vibecheck.release_readiness',
        inputWiring: (ctx) => ({
          repoRoot: ctx.inputs.repoRoot || ctx.workspaceRoot,
          codeGraphResult: ctx.stepOutputs.code_graph,
          architectureRoutesResult: ctx.stepOutputs.architecture_routes,
          routesResult: ctx.stepOutputs.architecture_routes,
          securityScanResult: ctx.stepOutputs.security_scan,
          securityResult: ctx.stepOutputs.security_scan,
          baselineSnapshot: ctx.inputs.baselineSnapshot || null,
        }),
      },
    ],
    postconditions: [
      {
        name: 'release_readiness_produced',
        check: (ctx) => Boolean(ctx.stepOutputs.release_readiness),
      },
    ],
    maxPermissionScope: 'propose_only',
    typedInputs: [
      { name: 'repoRoot', sort: 'String', required: false },
      { name: 'changedPaths', sort: 'Array', required: false },
    ],
    typedOutputs: [
      { name: 'verdict', sort: 'String', required: false },
    ],
    outputComposer: (ctx) => ({
      skillId: 'exo.repo_deep_assurance',
      repoRoot: ctx.inputs.repoRoot || ctx.workspaceRoot,
      codeGraph: ctx.stepOutputs.code_graph,
      architectureRoutes: ctx.stepOutputs.architecture_routes,
      securityScan: ctx.stepOutputs.security_scan,
      releaseReadiness: ctx.stepOutputs.release_readiness,
      verdict: ctx.stepOutputs.release_readiness?.verdict || ctx.stepOutputs.release_readiness?.status || 'VERIFIED',
    }),
  }),

  // 2. exo.meridian_3d_landing_ship
  defineExoSkill({
    skillId: 'exo.meridian_3d_landing_ship',
    version: '1.0.0',
    title: 'Exo Meridian 3D Landing Ship Pipeline',
    summary: 'Procedural skill running 3D Studio blueprint, scaffold, anti-slop audit, perf budget, visual witness, and ship gate.',
    domainFacets: ['exo', 'procedural', 'meridian', 'studio3d', '3d', 'webgl', 'landing', 'ship'],
    entityTargets: ['landing_page', '3d_scene', 'blueprint', 'anti_slop', 'visual_witness', 'ship_gate'],
    actionVerbs: ['generate', 'audit', 'verify'],
    triggerIntents: [
      'ship meridian 3d landing page',
      'build and verify meridian 3d landing',
      'run exo meridian 3d landing ship',
      'end to end 3d studio landing pipeline',
    ],
    preconditions: [
      {
        name: 'brief_or_domain_present',
        check: (ctx) => Boolean(ctx.inputs?.brief || ctx.inputs?.domain || ctx.inputs?.title || ctx.inputs?.productName),
      },
    ],
    steps: [
      {
        stepId: 'blueprint',
        capabilityId: 'studio3d.blueprint',
        inputWiring: (ctx) => ({
          brief: ctx.inputs.brief || `${ctx.inputs.title || ctx.inputs.productName || 'Meridian'} 3D landing experience`,
          domain: ctx.inputs.domain || 'islx.dev',
          title: ctx.inputs.title || ctx.inputs.productName || 'Meridian 3D Experience',
          theme: ctx.inputs.theme || 'obsidian-slate',
          ...ctx.inputs,
        }),
      },
      {
        stepId: 'scaffold_landing',
        capabilityId: 'studio3d.scaffold_landing',
        inputWiring: (ctx) => ({
          blueprint: ctx.stepOutputs.blueprint?.blueprint || ctx.stepOutputs.blueprint,
          blueprintResult: ctx.stepOutputs.blueprint,
          title: ctx.inputs.title || ctx.inputs.productName || 'Meridian 3D Experience',
          domain: ctx.inputs.domain || 'islx.dev',
          ...ctx.inputs,
        }),
      },
      {
        stepId: 'audit_anti_slop',
        capabilityId: 'studio3d.audit_anti_slop',
        inputWiring: (ctx) => {
          const sc = ctx.stepOutputs.scaffold_landing || {};
          return {
            scaffold_landingResult: sc,
            scaffoldResult: sc,
            ...(sc.files ? { files: sc.files } : {}),
            html: sc.html || sc.files?.['index.html'] || sc.bundle?.['index.html'] || ctx.inputs.html || '',
            css: sc.css || sc.files?.['styles.css'] || sc.bundle?.['styles.css'] || ctx.inputs.css || '',
            js: sc.js || sc.files?.['scene-runtime.mjs'] || sc.bundle?.['scene-runtime.mjs'] || ctx.inputs.js || '',
          };
        },
      },
      {
        stepId: 'perf_budget',
        capabilityId: 'studio3d.perf_budget',
        inputWiring: (ctx) => {
          const sc = ctx.stepOutputs.scaffold_landing || {};
          const bp = ctx.stepOutputs.blueprint || {};
          return {
            ...(ctx.inputs.sceneMetrics ? { sceneMetrics: ctx.inputs.sceneMetrics } : {}),
            ...(sc.sirManifest || bp.sirManifest ? { sirManifest: sc.sirManifest || bp.sirManifest } : {}),
            blueprintResult: bp,
            scaffold_landingResult: sc,
            scaffoldResult: sc,
          };
        },
      },
      {
        stepId: 'visual_witness',
        capabilityId: 'studio3d.visual_witness',
        inputWiring: (ctx) => {
          const sc = ctx.stepOutputs.scaffold_landing || {};
          const bp = ctx.stepOutputs.blueprint || {};
          return {
            ...(ctx.inputs.browserAdapter || ctx.inputs.adapter ? { browserAdapter: ctx.inputs.browserAdapter || ctx.inputs.adapter } : {}),
            ...(ctx.inputs.spatialAdapter ? { spatialAdapter: ctx.inputs.spatialAdapter } : {}),
            html: sc.html || sc.files?.['index.html'] || sc.bundle?.['index.html'] || ctx.inputs.html || '',
            css: sc.css || sc.files?.['styles.css'] || sc.bundle?.['styles.css'] || ctx.inputs.css || '',
            blueprintResult: bp,
            scaffold_landingResult: sc,
            scaffoldResult: sc,
          };
        },
      },
      {
        stepId: 'ship_gate',
        capabilityId: 'studio3d.ship_gate',
        inputWiring: (ctx) => {
          const sc = ctx.stepOutputs.scaffold_landing || {};
          const bp = ctx.stepOutputs.blueprint || {};
          return {
            brief: ctx.inputs.brief || `${ctx.inputs.title || ctx.inputs.productName || 'Meridian'} 3D landing experience`,
            domain: ctx.inputs.domain || 'islx.dev',
            title: ctx.inputs.title || ctx.inputs.productName || 'Meridian 3D Experience',
            html: sc.html || sc.files?.['index.html'] || sc.bundle?.['index.html'] || ctx.inputs.html || '',
            css: sc.css || sc.files?.['styles.css'] || sc.bundle?.['styles.css'] || ctx.inputs.css || '',
            js: sc.js || sc.files?.['scene-runtime.mjs'] || sc.bundle?.['scene-runtime.mjs'] || ctx.inputs.js || '',
            ...(ctx.inputs.sceneMetrics ? { sceneMetrics: ctx.inputs.sceneMetrics } : {}),
            ...(ctx.inputs.browserAdapter || ctx.inputs.adapter ? { browserAdapter: ctx.inputs.browserAdapter || ctx.inputs.adapter } : {}),
            blueprintResult: bp,
            scaffold_landingResult: sc,
            scaffoldResult: sc,
            audit_anti_slopResult: ctx.stepOutputs.audit_anti_slop,
            auditAntiSlopResult: ctx.stepOutputs.audit_anti_slop,
            antiSlopResult: ctx.stepOutputs.audit_anti_slop,
            auditResult: ctx.stepOutputs.audit_anti_slop,
            perf_budgetResult: ctx.stepOutputs.perf_budget,
            perfBudgetResult: ctx.stepOutputs.perf_budget,
            perfResult: ctx.stepOutputs.perf_budget,
            visual_witnessResult: ctx.stepOutputs.visual_witness,
            visualWitnessResult: ctx.stepOutputs.visual_witness,
            witnessResult: ctx.stepOutputs.visual_witness,
          };
        },
      },
    ],
    postconditions: [
      {
        name: 'ship_gate_completed',
        check: (ctx) => Boolean(ctx.stepOutputs.ship_gate),
      },
    ],
    maxPermissionScope: 'propose_only',
    typedInputs: [
      { name: 'brief', sort: 'String', required: false },
      { name: 'domain', sort: 'String', required: false },
    ],
    typedOutputs: [
      { name: 'verdict', sort: 'String', required: false },
    ],
    outputComposer: (ctx) => ({
      skillId: 'exo.meridian_3d_landing_ship',
      blueprint: ctx.stepOutputs.blueprint,
      scaffold: ctx.stepOutputs.scaffold_landing,
      antiSlopAudit: ctx.stepOutputs.audit_anti_slop,
      perfBudget: ctx.stepOutputs.perf_budget,
      visualWitness: ctx.stepOutputs.visual_witness,
      shipGate: ctx.stepOutputs.ship_gate,
      verdict:
        ctx.stepOutputs.ship_gate?.decision ||
        ctx.stepOutputs.ship_gate?.verdict ||
        ctx.stepOutputs.ship_gate?.status ||
        'MERIDIAN_READY',
    }),
  }),

  // 3. exo.portfolio_growth_intelligence
  defineExoSkill({
    skillId: 'exo.portfolio_growth_intelligence',
    version: '1.0.0',
    title: 'Exo Portfolio Growth Intelligence Pipeline',
    summary: 'Procedural skill executing Growth audit, search analysis, claims verification, opportunities ranking, and sealed report.',
    domainFacets: ['exo', 'procedural', 'growth', 'portfolio', 'seo', 'aeo', 'claims', 'report'],
    entityTargets: ['portfolio', 'domain', 'growth_report', 'opportunities', 'claims'],
    actionVerbs: ['audit', 'analyze', 'rank', 'verify'],
    triggerIntents: [
      'run portfolio growth intelligence pipeline',
      'execute exo portfolio growth intelligence',
      'full growth audit search claims opportunities report',
    ],
    preconditions: [
      {
        name: 'domain_or_domains_present',
        check: (ctx) => Boolean(ctx.inputs?.domain || (Array.isArray(ctx.inputs?.domains) && ctx.inputs.domains.length > 0)),
      },
    ],
    steps: [
      {
        stepId: 'audit',
        capabilityId: 'growth.audit',
        inputWiring: (ctx) => {
          const domain = ctx.inputs.domain || ctx.inputs.domains?.[0];
          return {
            domain,
            timeoutMs: ctx.inputs.timeoutMs ?? 5000,
            maxLinksToCheck: ctx.inputs.maxLinksToCheck ?? 5,
            htmlSnapshot: ctx.inputs.htmlSnapshot ?? ctx.inputs.htmlSnapshotsByDomain?.[domain] ?? null,
            robotsSnapshot: ctx.inputs.robotsSnapshot ?? ctx.inputs.robotsSnapshotsByDomain?.[domain] ?? null,
            sitemapPresentSnapshot:
              ctx.inputs.sitemapPresentSnapshot ?? ctx.inputs.sitemapPresentByDomain?.[domain] ?? null,
            llmsTxtSnapshot: ctx.inputs.llmsTxtSnapshot ?? ctx.inputs.llmsTxtSnapshotsByDomain?.[domain] ?? null,
          };
        },
      },
      {
        stepId: 'search',
        capabilityId: 'growth.search',
        inputWiring: (ctx) => {
          const domain = ctx.inputs.domain || ctx.inputs.domains?.[0];
          return {
            domain,
            gscRows: ctx.inputs.gscRows ?? ctx.inputs.gscRowsByDomain?.[domain] ?? [],
            gscCsv: ctx.inputs.gscCsv ?? null,
            minImpressions: ctx.inputs.minImpressions ?? 10,
          };
        },
      },
      {
        stepId: 'claims',
        capabilityId: 'growth.claims',
        inputWiring: (ctx) => {
          const domain = ctx.inputs.domain || ctx.inputs.domains?.[0];
          const auditOut = ctx.stepOutputs.audit;
          const pages = ctx.inputs.pages ||
            (auditOut?.metadata?.visibleTextSample
              ? [{ url: auditOut.finalUrl || `https://${domain}/`, text: auditOut.metadata.visibleTextSample }]
              : []);
          return {
            domain,
            pages,
            claimLedgerPath: ctx.inputs.claimLedgerPath ?? null,
            repoRoot: ctx.inputs.repoRoot || ctx.workspaceRoot,
            ...(Array.isArray(ctx.inputs.prohibitedPatterns)
              ? { prohibitedPatterns: ctx.inputs.prohibitedPatterns }
              : {}),
          };
        },
      },
      {
        stepId: 'opportunities',
        capabilityId: 'growth.opportunities',
        inputWiring: (ctx) => {
          const domain = ctx.inputs.domain || ctx.inputs.domains?.[0];
          return {
            domain,
            auditResult: ctx.stepOutputs.audit,
            searchResult: ctx.stepOutputs.search,
            claimsResult: ctx.stepOutputs.claims,
          };
        },
      },
      {
        stepId: 'report',
        capabilityId: 'growth.report',
        inputWiring: (ctx) => {
          const domain = ctx.inputs.domain || ctx.inputs.domains?.[0];
          const auditOut = ctx.stepOutputs.audit;
          const pages = ctx.inputs.pages ||
            (auditOut?.metadata?.visibleTextSample
              ? [{ url: auditOut.finalUrl || `https://${domain}/`, text: auditOut.metadata.visibleTextSample }]
              : []);
          return {
            domain,
            timeoutMs: ctx.inputs.timeoutMs ?? 5000,
            maxLinksToCheck: ctx.inputs.maxLinksToCheck ?? 5,
            htmlSnapshot: ctx.inputs.htmlSnapshot ?? ctx.inputs.htmlSnapshotsByDomain?.[domain] ?? null,
            robotsSnapshot: ctx.inputs.robotsSnapshot ?? ctx.inputs.robotsSnapshotsByDomain?.[domain] ?? null,
            sitemapPresentSnapshot:
              ctx.inputs.sitemapPresentSnapshot ?? ctx.inputs.sitemapPresentByDomain?.[domain] ?? null,
            llmsTxtSnapshot: ctx.inputs.llmsTxtSnapshot ?? ctx.inputs.llmsTxtSnapshotsByDomain?.[domain] ?? null,
            gscRows: ctx.inputs.gscRows ?? ctx.inputs.gscRowsByDomain?.[domain] ?? [],
            pages,
            claimLedgerPath: ctx.inputs.claimLedgerPath ?? null,
            repoRoot: ctx.inputs.repoRoot || ctx.workspaceRoot,
            portfolioResults: [
              {
                domain,
                audit: ctx.stepOutputs.audit,
                search: ctx.stepOutputs.search,
                claims: ctx.stepOutputs.claims,
                opportunities: ctx.stepOutputs.opportunities,
              },
            ],
            receipts: ctx.receipts || [],
            priorSnapshot: ctx.inputs.priorSnapshot ?? null,
            generatedAt: ctx.inputs.generatedAt ?? new Date(ctx.nowMs).toISOString(),
          };
        },
      },
    ],
    postconditions: [
      {
        name: 'sealed_growth_report_present',
        check: (ctx) => Boolean(ctx.stepOutputs.report?.evidenceHash),
      },
    ],
    maxPermissionScope: 'read_only',
    typedInputs: [
      { name: 'domain', sort: 'String', required: false },
    ],
    typedOutputs: [
      { name: 'evidenceHash', sort: 'String', required: false },
    ],
    outputComposer: (ctx) => ({
      skillId: 'exo.portfolio_growth_intelligence',
      domain: ctx.inputs.domain || ctx.inputs.domains?.[0],
      audit: ctx.stepOutputs.audit,
      search: ctx.stepOutputs.search,
      claims: ctx.stepOutputs.claims,
      opportunities: ctx.stepOutputs.opportunities,
      report: ctx.stepOutputs.report,
      evidenceHash: ctx.stepOutputs.report?.evidenceHash || null,
    }),
  }),

  // 4. exo.crystallize_verified_hotpath
  defineExoSkill({
    skillId: 'exo.crystallize_verified_hotpath',
    version: '1.0.0',
    title: 'Exo Crystallize Verified Hotpath',
    summary: 'Captures pure JS hotpath, lowers and verifies via Dual-SMT + Wasm in @islx/compounding-engine, and binds into resolver.',
    domainFacets: ['exo', 'procedural', 'compounding', 'crystallize', 'wasm', 'smt', 'hotpath'],
    entityTargets: ['hotpath', 'wasm_capability', 'compounding_engine', 'resolver'],
    actionVerbs: ['generate', 'verify', 'compile'],
    triggerIntents: [
      'crystallize verified javascript hotpath to wasm',
      'lower and dual smt verify pure js hotpath',
      'run exo crystallize verified hotpath',
    ],
    preconditions: [
      {
        name: 'js_source_and_compounding_present',
        check: (ctx) => {
          if (!ctx.inputs?.agentJsCode && !ctx.inputs?.jsSource) {
            return { ok: false, reason: 'agentJsCode or jsSource is required for crystallization.' };
          }
          if (!ctx.compoundingEngine || typeof ctx.compoundingEngine.captureAndPromoteJs !== 'function') {
            return { ok: false, reason: '@islx/compounding-engine is required for exo.crystallize_verified_hotpath.' };
          }
          return true;
        },
      },
    ],
    steps: [
      {
        stepId: 'capture_and_prove',
        run: async (ctx) => {
          const jsCode = ctx.inputs.agentJsCode || ctx.inputs.jsSource;
          const promo = await ctx.compoundingEngine.captureAndPromoteJs({
            capId: ctx.inputs.capId || ctx.inputs.capabilityId || null,
            version: ctx.inputs.version || null,
            agentJsCode: jsCode,
            normativeContract: ctx.inputs.normativeContract || null,
            independentTestVectors: ctx.inputs.independentTestVectors || null,
            expectedHorizonRuns: ctx.inputs.expectedHorizonRuns ?? 5,
            allowAssumedInputs: ctx.inputs.allowAssumedInputs ?? true,
            title: ctx.inputs.title || null,
            summary: ctx.inputs.summary || null,
            domainFacets: ctx.inputs.domainFacets || [],
            entityTargets: ctx.inputs.entityTargets || [],
            triggerPhrases: ctx.inputs.triggerPhrases || [],
            typedInputs: ctx.inputs.typedInputs || null,
            typedOutputs: ctx.inputs.typedOutputs || null,
            environmentalBindings: ctx.inputs.environmentalBindings || ctx.resolver?.liveBindings || null,
          });
          if (!promo?.promoted) {
            throw new Error(promo?.reason || `Crystallization declined (${promo?.code || 'UNKNOWN'}).`);
          }
          return promo;
        },
      },
      {
        stepId: 'verify_resolver_registration',
        run: async (ctx) => {
          const promo = ctx.stepOutputs.capture_and_prove;
          const resolution = ctx.resolver.resolve({
            capabilityId: promo.capId,
            versionRange: promo.version,
            inputs: ctx.inputs.testInputs || null,
            nowMs: ctx.nowMs,
          });
          if (!resolution.ok) {
            throw new Error(`Promoted capability "${promo.capId}" failed resolver check: ${resolution.reason}`);
          }
          let smokeExecution = null;
          if (ctx.inputs.testInputs && typeof resolution.capability?.invokeFn === 'function') {
            smokeExecution = await resolution.capability.invokeFn(ctx.inputs.testInputs);
          }
          return {
            registered: true,
            capabilityId: promo.capId,
            version: promo.version,
            key: promo.key,
            resolutionDecision: resolution.decision,
            smokeExecution,
          };
        },
      },
    ],
    postconditions: [
      {
        name: 'hotpath_promoted_and_resolvable',
        check: (ctx) => Boolean(ctx.stepOutputs.capture_and_prove?.promoted && ctx.stepOutputs.verify_resolver_registration?.registered),
      },
    ],
    maxPermissionScope: 'propose_only',
    typedInputs: [
      { name: 'agentJsCode', sort: 'String', required: false },
      { name: 'capId', sort: 'String', required: false },
    ],
    typedOutputs: [
      { name: 'promoted', sort: 'Bool', required: false },
    ],
    outputComposer: (ctx) => ({
      skillId: 'exo.crystallize_verified_hotpath',
      promoted: true,
      capabilityId: ctx.stepOutputs.capture_and_prove.capId,
      version: ctx.stepOutputs.capture_and_prove.version,
      key: ctx.stepOutputs.capture_and_prove.key,
      wasmSha256: ctx.stepOutputs.capture_and_prove.registryPublication?.wasmSha256 || null,
      resolverVerification: ctx.stepOutputs.verify_resolver_registration,
    }),
  }),

  // 5. exo.drift_recovery_and_resynthesize
  defineExoSkill({
    skillId: 'exo.drift_recovery_and_resynthesize',
    version: '1.0.0',
    title: 'Exo Drift Recovery & V2 Re-Synthesis',
    summary: 'Detects 6-axis Sentinel invalidation, isolates stale capabilities in resolver, and queues v2 re-synthesis.',
    domainFacets: ['exo', 'procedural', 'sentinel', 'drift', 'recovery', 'resynthesize'],
    entityTargets: ['sentinel', 'stale_capabilities', 'resynthesis_queue'],
    actionVerbs: ['audit', 'verify', 'analyze'],
    triggerIntents: [
      'recover from sentinel drift and resynthesize',
      'detect sentinel invalidation and isolate stale capabilities',
      'run exo drift recovery and resynthesize',
    ],
    requiresWorkspaceFacts: false,
    allowDriftOnFactCheck: true,
    steps: [
      {
        stepId: 'detect_sentinel_drift',
        run: (ctx) => {
          const facts = verifyWorkspaceFacts({
            workspaceRoot: ctx.inputs.workspaceRoot || ctx.workspaceRoot,
            authorityEngine: ctx.authorityEngine,
            expectedBindings: ctx.inputs.expectedBindings || null,
            liveBindings: ctx.inputs.liveBindings || ctx.resolver?.liveBindings || null,
            requirementsLockPath: ctx.inputs.requirementsLockPath || null,
            nowMs: ctx.nowMs,
          });
          return {
            drifted: !facts.ok,
            invalidatedAxes: facts.sentinel?.invalidatedAxes || [],
            drifts: facts.sentinel?.drifts || [],
            liveBindings: facts.liveBindings,
            facts,
          };
        },
      },
      {
        stepId: 'isolate_stale_capabilities',
        run: (ctx) => {
          const driftOut = ctx.stepOutputs.detect_sentinel_drift;
          const liveBindings = ctx.inputs.liveBindings || driftOut.liveBindings || ctx.resolver?.liveBindings || null;
          const staleCapabilities = [];
          const freshCapabilities = [];

          if (ctx.resolver?.byCapabilityId instanceof Map) {
            for (const [capId, versions] of ctx.resolver.byCapabilityId.entries()) {
              const latest = versions[0];
              if (!latest) continue;
              const freshness = evaluateCapabilityFreshness(latest, {
                liveBindings,
                revokedKeys: ctx.resolver.revoked,
                nowMs: ctx.nowMs,
              });
              if (
                !freshness.fresh &&
                (freshness.code === 'CAPABILITY_STALE_BINDING_MISMATCH' ||
                  freshness.code === 'CAPABILITY_LEASE_EXPIRED')
              ) {
                staleCapabilities.push({
                  capabilityId: capId,
                  version: latest.version,
                  key: latest.key,
                  code: freshness.code,
                  invalidatedAxes: freshness.invalidatedAxes || [],
                  reasons: freshness.reasons || [freshness.code],
                });
                if (ctx.inputs.revokeStale === true) {
                  ctx.resolver.revoke(latest.key);
                }
              } else {
                freshCapabilities.push(capId);
              }
            }
          }

          return {
            staleCount: staleCapabilities.length,
            staleCapabilities,
            freshCount: freshCapabilities.length,
          };
        },
      },
      {
        stepId: 'queue_v2_resynthesis',
        run: async (ctx) => {
          const driftOut = ctx.stepOutputs.detect_sentinel_drift;
          const isolated = ctx.stepOutputs.isolate_stale_capabilities;
          const targets = [...isolated.staleCapabilities];

          // Also support explicit targetCapabilityId when caller reports drift on a named capability
          if (ctx.inputs.targetCapabilityId && !targets.some((t) => t.capabilityId === ctx.inputs.targetCapabilityId)) {
            targets.push({
              capabilityId: ctx.inputs.targetCapabilityId,
              version: ctx.inputs.currentVersion || '1.0.0',
              invalidatedAxes: driftOut.invalidatedAxes || [],
              reasons: driftOut.drifts || ['Explicit drift recovery request'],
            });
          }

          const queued = [];
          const resynthesized = [];

          for (const stale of targets) {
            const nextMajor = `${(Number(String(stale.version || '1.0.0').split('.')[0]) || 1) + 1}.0.0`;
            const queueItem = {
              capabilityId: stale.capabilityId,
              fromVersion: stale.version,
              targetVersion: nextMajor,
              invalidatedAxes: stale.invalidatedAxes,
              status: 'RESYNTHESIS_QUEUED',
              queuedAt: new Date(ctx.nowMs).toISOString(),
            };

            if (ctx.stateRuntime && typeof ctx.stateRuntime.applyTransition === 'function') {
              ctx.stateRuntime.applyTransition({
                transitionType: 'RESYNTHESIS_QUEUED',
                actor: ctx.actor || 'exo.drift_recovery_and_resynthesize',
                authorityScope: 'propose_only',
                assuranceTier: 'CONTRACT_VERIFIED',
                targets: [['resynthesis_queue', stale.capabilityId]],
                mutateFn: (_draft, sctx) => {
                  sctx.setState('resynthesis_queue', stale.capabilityId, queueItem);
                },
                metadata: {
                  reflexDepth: ctx.metadata?.reflexDepth ?? 0,
                  capabilityId: stale.capabilityId,
                  targetVersion: nextMajor,
                },
              });
            }
            queued.push(queueItem);

            // Optional immediate v2 re-synthesis when candidate or synthesizer is provided
            if (
              ctx.compoundingEngine &&
              typeof ctx.compoundingEngine.captureAndPromoteJs === 'function' &&
              (typeof ctx.inputs.synthesizeFn === 'function' || (ctx.inputs.agentJsCode && ctx.inputs.normativeContract))
            ) {
              const synth =
                typeof ctx.inputs.synthesizeFn === 'function'
                  ? await ctx.inputs.synthesizeFn(stale)
                  : {
                      capId: stale.capabilityId,
                      version: nextMajor,
                      agentJsCode: ctx.inputs.agentJsCode,
                      normativeContract: ctx.inputs.normativeContract,
                      expectedHorizonRuns: ctx.inputs.expectedHorizonRuns ?? 5,
                      allowAssumedInputs: true,
                    };
              if (synth?.agentJsCode) {
                const promo = await ctx.compoundingEngine.captureAndPromoteJs({
                  ...synth,
                  capId: synth.capId || stale.capabilityId,
                  version: synth.version || nextMajor,
                  environmentalBindings: ctx.inputs.liveBindings || driftOut.liveBindings || null,
                });
                resynthesized.push(promo);
              }
            }
          }

          return {
            queuedCount: queued.length,
            queued,
            resynthesizedCount: resynthesized.length,
            resynthesized,
          };
        },
      },
    ],
    postconditions: [
      {
        name: 'drift_recovery_evaluated',
        check: (ctx) => Boolean(ctx.stepOutputs.queue_v2_resynthesis),
      },
    ],
    maxPermissionScope: 'propose_only',
    typedInputs: [
      { name: 'expectedBindings', sort: 'Object', required: false },
      { name: 'liveBindings', sort: 'Object', required: false },
    ],
    typedOutputs: [
      { name: 'queuedCount', sort: 'Int', required: false },
    ],
    outputComposer: (ctx) => ({
      skillId: 'exo.drift_recovery_and_resynthesize',
      drifted: ctx.stepOutputs.detect_sentinel_drift.drifted,
      invalidatedAxes: ctx.stepOutputs.detect_sentinel_drift.invalidatedAxes,
      staleCapabilities: ctx.stepOutputs.isolate_stale_capabilities.staleCapabilities,
      queued: ctx.stepOutputs.queue_v2_resynthesis.queued,
      queuedCount: ctx.stepOutputs.queue_v2_resynthesis.queuedCount,
      resynthesized: ctx.stepOutputs.queue_v2_resynthesis.resynthesized,
    }),
  }),

  // 6. exo.witnessed_ui_verification
  defineExoSkill({
    skillId: 'exo.witnessed_ui_verification',
    version: '1.0.0',
    title: 'Exo Witnessed UI Verification',
    summary: 'Runs 7-stage @islx/multimodal perception-to-witness verification and records a witnessed state transition.',
    domainFacets: ['exo', 'procedural', 'multimodal', 'browser', 'spatial_3d', 'ui', 'witness', 'verification'],
    entityTargets: ['ui_surface', 'witness_receipt', 'preview'],
    actionVerbs: ['verify', 'audit'],
    triggerIntents: [
      'run witnessed multimodal ui verification',
      'verify ui surface with 7 stage multimodal witness',
      'run exo witnessed ui verification',
    ],
    preconditions: [
      {
        name: 'multimodal_and_target_present',
        check: (ctx) => {
          if (!ctx.multimodalRuntime || typeof ctx.multimodalRuntime.runLifecycle !== 'function') {
            return { ok: false, reason: '@islx/multimodal runtime is required for exo.witnessed_ui_verification.' };
          }
          const hasLiveAdapter =
            ctx.inputs?.adapter &&
            typeof ctx.inputs.adapter.observe === 'function' &&
            typeof ctx.inputs.adapter.execute === 'function';
          if (!hasLiveAdapter && !Array.isArray(ctx.inputs?.elements)) {
            return { ok: false, reason: 'Either a live EnvironmentAdapter or elements[] is required for UI verification.' };
          }
          return true;
        },
      },
    ],
    steps: [
      {
        stepId: 'run_multimodal_lifecycle',
        run: async (ctx) => {
          const hasLiveAdapter =
            ctx.inputs.adapter &&
            typeof ctx.inputs.adapter.observe === 'function' &&
            typeof ctx.inputs.adapter.execute === 'function';
          let adapter = hasLiveAdapter ? ctx.inputs.adapter : null;
          if (!adapter) {
            const mmPath = resolve(EXO_SKILLS_DIR, '../../multimodal/src/index.mjs');
            const cryptoCanonPath = resolve(EXO_SKILLS_DIR, '../../multimodal/src/internal/crypto-canon.mjs');
            if (isDatalessFile(mmPath) || isDatalessFile(cryptoCanonPath)) {
              throw new Error('Cannot load BrowserEnvironmentAdapter: @islx/multimodal dependency is iCloud-dataless.');
            }
            const { BrowserEnvironmentAdapter } = await import(pathToFileURL(mmPath).href);
            adapter = new BrowserEnvironmentAdapter({
              pageUrl: ctx.inputs.pageUrl || 'https://preview.islx.local/',
              widthPx: ctx.inputs.widthPx || 800,
              heightPx: ctx.inputs.heightPx || 600,
              elements: ctx.inputs.elements,
            });
          }

          const mmRes = await ctx.multimodalRuntime.runLifecycle({
            adapter,
            goal: ctx.inputs.goal || 'Verify primary interactive CTA button',
            capabilityId: 'exo.witnessed_ui_verification',
            targetSelector: ctx.inputs.targetSelector || null,
            actionKind: ctx.inputs.actionKind || 'click',
            actionParams: ctx.inputs.actionParams || {},
            authority: ctx.authority || { scope: 'propose_only' },
            expectedPostcondition: ctx.inputs.expectedPostcondition ?? null,
            compound: ctx.inputs.compound ?? false,
            nowMs: ctx.nowMs,
          });
          if (!mmRes.ok) {
            throw new Error(`Multimodal verification failed at ${mmRes.failedStage || 'unknown'}: ${mmRes.reason || mmRes.code}`);
          }
          return mmRes;
        },
      },
      {
        stepId: 'record_witness_transition',
        run: (ctx) => {
          const mm = ctx.stepOutputs.run_multimodal_lifecycle;
          if (!ctx.stateRuntime || typeof ctx.stateRuntime.applyTransition !== 'function') {
            return { recorded: false, witnessReceiptHash: mm.witnessReceipt?.receiptHash || null };
          }
          const entityId = String(ctx.inputs.previewId || mm.targetSelector || 'ui-surface');
          const res = ctx.stateRuntime.applyTransition({
            transitionType: 'exo.witnessed_ui.verified',
            actor: ctx.actor || 'exo.witnessed_ui_verification',
            authorityScope: 'propose_only',
            assuranceTier: 'WITNESS_VERIFIED',
            targets: [['witnessed_ui', entityId]],
            mutateFn: (_draft, sctx) => {
              sctx.setState('witnessed_ui', entityId, {
                verified: true,
                targetSelector: mm.targetSelector,
                adapterKind: mm.adapterKind,
                vlmCalls: mm.vlmCalls,
                vlmTokensUsed: mm.vlmTokensUsed,
                witnessReceiptHash: mm.witnessReceipt?.receiptHash || null,
              });
            },
            metadata: {
              reflexDepth: ctx.metadata?.reflexDepth ?? 0,
              witnessReceiptHash: mm.witnessReceipt?.receiptHash || null,
            },
          });
          return {
            recorded: res.ok !== false,
            stateEventSeq: res.seq ?? res.event?.seq ?? null,
            stateEventHash: res.eventHash ?? res.event?.eventHash ?? null,
            witnessReceiptHash: mm.witnessReceipt?.receiptHash || null,
          };
        },
      },
    ],
    postconditions: [
      {
        name: 'witness_receipt_emitted',
        check: (ctx) => Boolean(ctx.stepOutputs.run_multimodal_lifecycle?.witnessReceipt),
      },
    ],
    maxPermissionScope: 'propose_only',
    typedInputs: [
      { name: 'targetSelector', sort: 'String', required: false },
      { name: 'actionKind', sort: 'String', required: false },
    ],
    typedOutputs: [
      { name: 'witnessReceiptHash', sort: 'String', required: false },
    ],
    outputComposer: (ctx) => ({
      skillId: 'exo.witnessed_ui_verification',
      ok: true,
      adapterKind: ctx.stepOutputs.run_multimodal_lifecycle.adapterKind,
      targetSelector: ctx.stepOutputs.run_multimodal_lifecycle.targetSelector,
      vlmCalls: ctx.stepOutputs.run_multimodal_lifecycle.vlmCalls,
      vlmTokensUsed: ctx.stepOutputs.run_multimodal_lifecycle.vlmTokensUsed,
      witnessReceipt: ctx.stepOutputs.run_multimodal_lifecycle.witnessReceipt,
      witnessReceiptHash: ctx.stepOutputs.run_multimodal_lifecycle.witnessReceipt?.receiptHash || null,
      stateRecord: ctx.stepOutputs.record_witness_transition,
    }),
  }),

  // 7. exo.rea_swarm_crystallize
  defineExoSkill({
    skillId: 'exo.rea_swarm_crystallize',
    version: '1.0.0',
    title: 'Exo REA Swarm Cleanroom Crystallizer',
    summary: 'Dissects binaries and polyglot source via parallel read-only REA Swarm, proves cleanroom .islx contracts, emits Rust/TS/Python/Wasm, and crystallizes into the Knowledge Library.',
    domainFacets: ['exo', 'procedural', 'rea', 'swarm', 'cleanroom', 'islx', 'polyglot', 'crystallize', 'wasm', 'rust', 'typescript', 'python'],
    entityTargets: ['binary', 'repository', 'islx_contract', 'knowledge_library', 'polyglot_targets'],
    actionVerbs: ['audit', 'analyze', 'verify', 'compile'],
    triggerIntents: [
      'run rea swarm cleanroom crystallizer',
      'dissect binary or repo into cleanroom islx and polyglot targets',
      'reverse engineer and crystallize into knowledge library',
    ],
    preconditions: [
      {
        name: 'target_or_workspace_present',
        check: (ctx) => Boolean(ctx.inputs?.targetPath || ctx.workspaceRoot),
      },
    ],
    steps: [
      {
        stepId: 'run_rea_swarm_pipeline',
        run: async (ctx) => {
          const reaPath = resolve(EXO_SKILLS_DIR, '../../rea-swarm/src/index.mjs');
          const { runReaSwarm } = await import(pathToFileURL(reaPath).href);
          const targetPath = ctx.inputs.targetPath || ctx.workspaceRoot;
          const approvedBy = ctx.inputs.approvedBy || null;
          const res = await runReaSwarm({
            targetPath,
            workspaceRoot: ctx.workspaceRoot,
            targets: ctx.inputs.targets || ['rust', 'typescript', 'python', 'wasm'],
            crystallize: Boolean(ctx.inputs.crystallize && approvedBy),
            approvedBy,
            lockRecommendedDecisions: Boolean(approvedBy || ctx.inputs.lockRecommendedDecisions),
            outDir: ctx.inputs.outDir || null,
          });
          if (!res.ok) {
            throw new Error(`REA Swarm halted (${res.status}): ${res.reason || 'verification failed'}`);
          }
          return res;
        },
      },
    ],
    postconditions: [
      {
        name: 'cleanroom_audit_passed',
        check: (ctx) => Boolean(ctx.stepOutputs.run_rea_swarm_pipeline?.cleanroomAudit?.clean),
      },
    ],
    maxPermissionScope: 'propose_only',
    typedInputs: [
      { name: 'targetPath', sort: 'String', required: false },
      { name: 'approvedBy', sort: 'String', required: false },
    ],
    typedOutputs: [
      { name: 'surfaceEvidenceId', sort: 'String', required: false },
    ],
    outputComposer: (ctx) => ({
      skillId: 'exo.rea_swarm_crystallize',
      ...ctx.stepOutputs.run_rea_swarm_pipeline,
      surfaceEvidenceId: ctx.stepOutputs.run_rea_swarm_pipeline?.surface?.surfaceEvidenceId || null,
    }),
  }),
]);

/**
 * Converts an Exo Skill into a `@islx/capability-resolver` signature definition.
 */
export function toExoCapabilitySignature(skill, engine) {
  return {
    capabilityId: skill.skillId,
    namespace: '@islx/exo-reflexes',
    version: skill.version,
    status: 'active',
    executionMode: 'composite',
    permissionScope: skill.maxPermissionScope,
    title: skill.title,
    summary: skill.summary,
    actionVerbs: [...skill.actionVerbs],
    domainFacets: [...skill.domainFacets],
    entityTargets: [...skill.entityTargets],
    triggerPhrases: [...skill.triggerIntents],
    excludedConcepts: [...skill.excludedConcepts],
    typedInputs: [...skill.typedInputs],
    typedOutputs: [...skill.typedOutputs],
    preconditions: skill.preconditions.map((p) => (typeof p === 'string' ? p : p.name || 'precondition')),
    postconditions: skill.postconditions.map((p) => (typeof p === 'string' ? p : p.name || 'postcondition')),
    assuranceTier: 'PROVEN_OR_DETERMINISTIC',
    invokeFn: (inputs = {}) => {
      // Guard against synchronous grounding probes (`capability.invokeFn({})`) inside `@islx/multimodal`
      if (
        skill.skillId === 'exo.witnessed_ui_verification' &&
        (!isPlainObject(inputs) || (!inputs.adapter && !Array.isArray(inputs.elements)))
      ) {
        return null;
      }
      return (async () => {
        const { authority, ...rest } = isPlainObject(inputs) ? inputs : {};
        const runRes = await engine.runSkill(skill.skillId, {
          inputs: rest,
          authority: authority || null,
        });
        if (!runRes.ok) {
          const err = new Error(runRes.reason || `Exo skill "${skill.skillId}" failed (${runRes.code}).`);
          err.code = runRes.code;
          throw err;
        }
        return runRes.output;
      })();
    },
  };
}

/**
 * Creates the Exo Procedural Skill Engine (`islx.exo-skill/v1`).
 */
export function createExoSkillEngine({
  sdkRuntime = null,
  resolver = null,
  stateRuntime = null,
  authorityEngine = null,
  compoundingEngine = null,
  multimodalRuntime = null,
  workspaceRoot = null,
  includeBuiltinSkills = true,
  skills = [],
  autoRegisterInResolver = true,
} = {}) {
  const effectiveResolver = resolver || sdkRuntime?.resolver || null;
  const effectiveState = stateRuntime || sdkRuntime?.stateRuntime || null;
  const effectiveAuthority = authorityEngine || sdkRuntime?.authorityEngine || null;
  const effectiveCompounding = compoundingEngine || sdkRuntime?.compoundingEngine || null;
  const effectiveMultimodal = multimodalRuntime || sdkRuntime?.multimodalRuntime || null;
  const effectiveWorkspaceRoot = resolve(workspaceRoot || sdkRuntime?.workspaceRoot || process.cwd());

  const skillMap = new Map();
  const executionHistory = [];

  function registerSkill(rawSkill, { registerInResolver = autoRegisterInResolver } = {}) {
    const skill = rawSkill?.schema === EXO_SKILL_SCHEMA ? rawSkill : defineExoSkill(rawSkill);
    skillMap.set(skill.skillId, skill);
    if (registerInResolver) {
      const sigDef = toExoCapabilitySignature(skill, engine);
      if (sdkRuntime?.capabilities && typeof sdkRuntime.capabilities.register === 'function') {
        sdkRuntime.capabilities.register(sigDef, sigDef.invokeFn);
      } else if (effectiveResolver && typeof effectiveResolver.register === 'function') {
        effectiveResolver.register(sigDef);
      }
    }
    return skill;
  }

  function registerInResolver(target = null) {
    const dest = target || sdkRuntime || effectiveResolver;
    if (!dest) {
      throw new Error('registerInResolver requires an @islx/sdk runtime or @islx/capability-resolver instance.');
    }
    const registered = [];
    for (const skill of skillMap.values()) {
      const sigDef = toExoCapabilitySignature(skill, engine);
      if (dest.capabilities && typeof dest.capabilities.register === 'function') {
        registered.push(dest.capabilities.register(sigDef, sigDef.invokeFn));
      } else if (typeof dest.register === 'function') {
        registered.push(dest.register(sigDef));
      } else {
        throw new TypeError('Target must expose capabilities.register() or register().');
      }
    }
    return registered;
  }

  async function executeSingleStep(step, ctx, authority) {
    if (typeof step.run === 'function') {
      const output = await step.run(ctx);
      return { ok: true, output, receipt: null, tokensUsed: 0, via: 'inline_fn' };
    }

    const wiredInputs = resolveWiringSpec(step.inputWiring, ctx);

    if (sdkRuntime && typeof sdkRuntime.execute === 'function') {
      const res = await sdkRuntime.execute({
        capabilityId: step.capabilityId || null,
        intent: step.capabilityId ? '' : (step.intent || ''),
        inputs: wiredInputs,
        authority: authority || { scope: 'propose_only' },
        fallbackModel: false,
        actor: ctx.actor || `exo:${ctx.skill.skillId}`,
        nowMs: ctx.nowMs,
      });
      return {
        ok: Boolean(res.ok),
        code: res.code,
        reason: res.reason,
        output: res.output,
        receipt: res.receipt || null,
        tokensUsed: Number(res.metrics?.tokensUsed || 0),
        via: 'sdk_execute',
      };
    }

    if (effectiveResolver) {
      const resolved = effectiveResolver.resolve({
        capabilityId: step.capabilityId || null,
        intent: step.capabilityId ? '' : (step.intent || ''),
        inputs: wiredInputs,
        authority: authority || { scope: 'propose_only' },
        nowMs: ctx.nowMs,
      });
      if (!resolved.ok || !resolved.capability) {
        return {
          ok: false,
          code: resolved.code,
          reason: resolved.reason,
          output: null,
          receipt: null,
          tokensUsed: 0,
          via: 'resolver',
        };
      }
      if (typeof resolved.capability.invokeFn !== 'function') {
        return {
          ok: false,
          code: 'MISSING_CAPABILITY_HANDLER',
          reason: `Capability "${resolved.capability.capabilityId}" has no invokeFn handler.`,
          output: null,
          receipt: null,
          tokensUsed: 0,
          via: 'resolver',
        };
      }
      const output = await resolved.capability.invokeFn(wiredInputs);
      return {
        ok: true,
        code: 'EXECUTED',
        reason: null,
        output,
        receipt: null,
        tokensUsed: 0,
        via: 'resolver_invoke',
      };
    }

    return {
      ok: false,
      code: 'NO_EXECUTION_RUNTIME',
      reason: `Cannot execute step "${step.stepId}": neither sdkRuntime nor resolver is configured.`,
      output: null,
      receipt: null,
      tokensUsed: 0,
      via: 'none',
    };
  }

  async function runSkill(
    skillIdOrIntent,
    {
      inputs = {},
      authority = null,
      workspaceRoot: callWorkspaceRoot = null,
      expectedBindings = null,
      liveBindings = null,
      requirementsLockPath = null,
      requireLockFile = false,
      skipWorkspaceFacts = false,
      actor = 'exo-skill-engine',
      metadata = {},
      nowMs = Date.now(),
    } = {},
  ) {
    const t0 = performance.now();
    let skill = skillMap.get(skillIdOrIntent) || null;

    if (!skill && effectiveResolver && typeof skillIdOrIntent === 'string') {
      const res = effectiveResolver.resolve({ intent: skillIdOrIntent, inputs, authority, nowMs });
      if (res.ok && res.capability && skillMap.has(res.capability.capabilityId)) {
        skill = skillMap.get(res.capability.capabilityId);
      }
    }

    if (!skill) {
      return {
        ok: false,
        status: 'UNKNOWN_EXO_SKILL',
        code: 'UNKNOWN_EXO_SKILL',
        reason: `Unknown Exo Skill "${skillIdOrIntent}".`,
        skillId: String(skillIdOrIntent),
        stepOutputs: {},
        stepResults: [],
        receipts: [],
        tokensUsed: 0,
        output: null,
      };
    }

    const callerScope = authority?.maxScope || authority?.scope || 'propose_only';
    const callerRank = PERMISSION_SCOPE_RANK[callerScope] ?? PERMISSION_SCOPE_RANK.read_only;
    const requiredRank = PERMISSION_SCOPE_RANK[skill.maxPermissionScope] ?? PERMISSION_SCOPE_RANK.propose_only;
    const isApprovalTier =
      skill.maxPermissionScope === 'approval_gated' || skill.maxPermissionScope === 'privileged';

    if (isApprovalTier || requiredRank > callerRank) {
      if (!authority?.approvalGrant) {
        return {
          ok: false,
          status: 'AUTHORITY_DENIED',
          code: isApprovalTier ? 'APPROVAL_GRANT_REQUIRED' : 'EXO_SKILL_SCOPE_INSUFFICIENT',
          reason: isApprovalTier
            ? `Exo skill "${skill.skillId}" requires a verified Ed25519 approvalGrant for scope "${skill.maxPermissionScope}".`
            : `Exo skill "${skill.skillId}" requires "${skill.maxPermissionScope}" > caller scope "${callerScope}".`,
          skillId: skill.skillId,
          version: skill.version,
          stepOutputs: {},
          stepResults: [],
          receipts: [],
          tokensUsed: 0,
          output: null,
        };
      }

      if (!effectiveAuthority || typeof effectiveAuthority.verifyAndConsumeGrant !== 'function') {
        return {
          ok: false,
          status: 'AUTHORITY_DENIED',
          code: 'AUTHORITY_ENGINE_UNAVAILABLE',
          reason: 'Cannot verify approvalGrant without an @islx/authority engine.',
          skillId: skill.skillId,
          version: skill.version,
          stepOutputs: {},
          stepResults: [],
          receipts: [],
          tokensUsed: 0,
          output: null,
        };
      }

      let grantCheck;
      try {
        grantCheck = effectiveAuthority.verifyAndConsumeGrant(authority.approvalGrant, {
          capabilityId: skill.skillId,
          requiredScope: skill.maxPermissionScope,
          consume: true,
          nowMs,
        });
      } catch (err) {
        grantCheck = {
          valid: false,
          code: 'GRANT_VERIFICATION_ERROR',
          reason: err instanceof Error ? err.message : String(err),
        };
      }

      if (!grantCheck || grantCheck.valid !== true) {
        return {
          ok: false,
          status: 'AUTHORITY_DENIED',
          code: grantCheck?.code || 'INVALID_APPROVAL_GRANT',
          reason: grantCheck?.reason || 'Approval grant rejected by authority engine.',
          skillId: skill.skillId,
          version: skill.version,
          stepOutputs: {},
          stepResults: [],
          receipts: [],
          tokensUsed: 0,
          output: null,
        };
      }
    }

    const activeRoot = resolve(callWorkspaceRoot || inputs?.repoRoot || inputs?.workspaceRoot || effectiveWorkspaceRoot);

    let workspaceFacts = null;
    if (skill.requiresWorkspaceFacts && !skipWorkspaceFacts) {
      workspaceFacts = verifyWorkspaceFacts({
        workspaceRoot: activeRoot,
        authorityEngine: effectiveAuthority,
        expectedBindings,
        liveBindings: liveBindings || effectiveResolver?.liveBindings || null,
        requirementsLockPath,
        requireLockFile,
        nowMs,
      });
      if (!workspaceFacts.ok && !skill.allowDriftOnFactCheck) {
        return {
          ok: false,
          status: 'WORKSPACE_FACTS_FAILED',
          code: workspaceFacts.code,
          reason: workspaceFacts.reason,
          skillId: skill.skillId,
          version: skill.version,
          workspaceFacts,
          stepOutputs: {},
          stepResults: [],
          receipts: [],
          tokensUsed: 0,
          output: null,
        };
      }
    }

    const stepOutputs = {};
    const stepResults = [];
    const receipts = [];
    let tokensUsed = 0;

    const ctx = {
      skill,
      inputs: isPlainObject(inputs) ? { ...inputs } : {},
      authority: authority || { scope: 'propose_only' },
      workspaceRoot: activeRoot,
      workspaceFacts,
      stepOutputs,
      receipts,
      resolver: effectiveResolver,
      stateRuntime: effectiveState,
      authorityEngine: effectiveAuthority,
      compoundingEngine: effectiveCompounding,
      multimodalRuntime: effectiveMultimodal,
      sdkRuntime,
      actor,
      metadata,
      nowMs,
    };

    const pre = evaluateCheckEntries(skill.preconditions, ctx, 'precondition');
    if (!pre.ok) {
      return {
        ok: false,
        status: 'PRECONDITION_FAILED',
        code: 'PRECONDITION_FAILED',
        reason: pre.reason,
        skillId: skill.skillId,
        version: skill.version,
        workspaceFacts,
        stepOutputs,
        stepResults,
        receipts,
        tokensUsed: 0,
        output: null,
      };
    }

    const { approvalGrant: _consumedGrant, ...remainingAuthority } = isPlainObject(authority) ? authority : {};
    const stepAuthority = {
      ...remainingAuthority,
      scope: remainingAuthority.scope || 'propose_only',
      actor,
    };

    for (const step of skill.steps) {
      if (!evaluateCondition(step.when, ctx)) {
        stepResults.push({
          stepId: step.stepId,
          status: 'SKIPPED_BRANCH',
          ok: true,
          tokensUsed: 0,
        });
        continue;
      }

      let res;
      try {
        res = await executeSingleStep(step, ctx, stepAuthority);
      } catch (err) {
        res = {
          ok: false,
          code: err?.code || 'STEP_EXCEPTION',
          reason: err instanceof Error ? err.message : String(err),
          output: null,
          receipt: null,
          tokensUsed: 0,
        };
      }

      if (!res.ok && step.fallback && (step.onFailure === 'fallback' || step.fallback)) {
        const fbStep = isPlainObject(step.fallback)
          ? { ...step, ...step.fallback, stepId: `${step.stepId}_fallback`, fallback: null }
          : { ...step, run: step.fallback, stepId: `${step.stepId}_fallback`, fallback: null };
        try {
          const fbRes = await executeSingleStep(fbStep, ctx, stepAuthority);
          if (fbRes.ok) {
            res = { ...fbRes, fallbackUsed: true };
          }
        } catch (fbErr) {
          res = {
            ok: false,
            code: fbErr?.code || 'FALLBACK_FAILED',
            reason: fbErr instanceof Error ? fbErr.message : String(fbErr),
            output: null,
            receipt: null,
            tokensUsed: 0,
          };
        }
      }

      tokensUsed += Number(res.tokensUsed || 0);
      if (res.receipt) receipts.push(res.receipt);

      if (!res.ok) {
        stepResults.push({
          stepId: step.stepId,
          capabilityId: step.capabilityId,
          status: 'FAILED',
          ok: false,
          code: res.code,
          reason: res.reason,
          tokensUsed: Number(res.tokensUsed || 0),
        });
        if (!step.optional && step.onFailure !== 'continue') {
          return {
            ok: false,
            status: 'STEP_FAILED',
            code: res.code || 'STEP_FAILED',
            reason: `Step "${step.stepId}" failed: ${res.reason || res.code}`,
            failedStepId: step.stepId,
            skillId: skill.skillId,
            version: skill.version,
            workspaceFacts,
            stepOutputs,
            stepResults,
            receipts,
            tokensUsed,
            output: null,
          };
        }
        continue;
      }

      stepOutputs[step.stepId] = res.output;
      stepResults.push({
        stepId: step.stepId,
        capabilityId: step.capabilityId,
        status: res.fallbackUsed ? 'EXECUTED_FALLBACK' : 'EXECUTED',
        ok: true,
        tokensUsed: Number(res.tokensUsed || 0),
        via: res.via || null,
      });
    }

    const post = evaluateCheckEntries(skill.postconditions, ctx, 'postcondition');
    if (!post.ok) {
      return {
        ok: false,
        status: 'POSTCONDITION_FAILED',
        code: 'POSTCONDITION_FAILED',
        reason: post.reason,
        skillId: skill.skillId,
        version: skill.version,
        workspaceFacts,
        stepOutputs,
        stepResults,
        receipts,
        tokensUsed,
        output: null,
      };
    }

    const lastExecuted = [...stepResults].reverse().find((r) => r.ok && r.status !== 'SKIPPED_BRANCH');
    const output = skill.outputComposer
      ? skill.outputComposer(ctx)
      : lastExecuted
        ? stepOutputs[lastExecuted.stepId]
        : null;

    const outputHash = (await digestJson(output ?? null, canonicalJson)).sha256;
    let stateEventSeq = null;
    let stateEventHash = null;
    if (effectiveState && typeof effectiveState.applyTransition === 'function') {
      const execId = `${skill.skillId}:${sha256Hex({ inputs: summarizeInputsForHash(inputs), nowMs }).slice(0, 12)}`;
      const stRes = effectiveState.applyTransition({
        transitionType: 'exo.skill.executed',
        actor,
        authorityScope: skill.maxPermissionScope,
        assuranceTier: 'CONTRACT_VERIFIED',
        targets: [['exo_skill_execution', execId]],
        mutateFn: (_draft, sctx) => {
          sctx.setState('exo_skill_execution', execId, {
            skillId: skill.skillId,
            version: skill.version,
            ok: true,
            tokensUsed,
            stepCount: stepResults.length,
            outputHash,
          });
        },
        metadata: {
          ...metadata,
          skillId: skill.skillId,
          version: skill.version,
          tokensUsed,
        },
      });
      stateEventSeq = stRes?.seq ?? stRes?.event?.seq ?? null;
      stateEventHash = stRes?.eventHash ?? stRes?.event?.eventHash ?? null;
    }

    const latencyMs = Number((performance.now() - t0).toFixed(3));
    const executionHash = sha256Hex(
      canonicalJson({
        schema: EXO_SKILL_RECEIPT_SCHEMA,
        skillId: skill.skillId,
        version: skill.version,
        stepCount: stepResults.length,
        tokensUsed,
        outputHash,
        stateEventHash,
      }),
    );

    const record = {
      ok: true,
      schema: EXO_SKILL_RECEIPT_SCHEMA,
      status: 'EXECUTED',
      code: 'EXO_SKILL_EXECUTED',
      reason: null,
      skillId: skill.skillId,
      version: skill.version,
      workspaceFacts,
      stepOutputs,
      stepResults,
      output,
      receipts,
      tokensUsed,
      latencyMs,
      stateEventSeq,
      stateEventHash,
      executionHash,
    };

    executionHistory.push({
      skillId: skill.skillId,
      version: skill.version,
      ok: true,
      tokensUsed,
      latencyMs,
      executionHash,
    });

    return record;
  }

  const engine = {
    schema: EXO_SKILL_SCHEMA,
    registerSkill,
    registerInResolver,
    getSkill: (skillId) => skillMap.get(String(skillId)) || null,
    listSkills: () => [...skillMap.values()],
    verifyWorkspaceFacts: (opts = {}) =>
      verifyWorkspaceFacts({
        workspaceRoot: effectiveWorkspaceRoot,
        authorityEngine: effectiveAuthority,
        liveBindings: effectiveResolver?.liveBindings || null,
        ...opts,
      }),
    runSkill,
    getHistory: () => [...executionHistory],
  };

  if (includeBuiltinSkills) {
    for (const s of BUILTIN_EXO_SKILLS) {
      registerSkill(s);
    }
  }
  for (const s of skills) {
    registerSkill(s);
  }

  return engine;
}
