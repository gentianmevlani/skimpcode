/**
 * Autonomous JS Lowering & Safe Compounding Reuse Engine (`@islx/compounding-engine`).
 *
 * Unifies:
 *   - `@islx/capability-resolver`: structured semantic signatures, contrastive retrieval,
 *     calibrated abstention, SemVer resolution, and 6-axis environmental invalidation.
 *   - `js-lowering.mjs`: AST-based lowering of pure deterministic JS (including point-free
 *     `Number.is*` array guards and exact `BigInt` integer arithmetic).
 *   - `auto-discovery.mjs`: Dual-SMT formal proof + Wasm/ESM/Python differential validation.
 *   - `economic-optimizer.mjs`: purity, horizon, and measured lifecycle cost gating.
 *   - `private-registry.mjs`: Ed25519-signed capability persistence and zero-token Wasm execution.
 */

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  canonicalJson,
  compareSemVer,
  createCapabilityResolver,
  defineCapabilitySignature,
  evaluateCapabilityFreshness,
  parseSemVer,
  sha256Hex,
} from '../../capability-resolver/src/index.mjs';
import { inspectIntentSafetyAndAmbiguity } from '../../capability-resolver/src/contrastive-matcher.mjs';
import {
  discoverAndCompileCapabilityFromWorkflow,
  parseAgentJsFunction,
} from './internal/auto-discovery.mjs';
import { parseTask } from './internal/capability-router.mjs';
import { evaluateForgeEconomics } from './internal/economic-optimizer.mjs';
import { lowerJsFunctionStructured } from './internal/js-lowering.mjs';
import { PrivateCapabilityRegistry } from './internal/private-registry.mjs';

const PROHIBITED_SYNTHESIS_ABSTAIN_CODES = new Set([
  'PRIVILEGED_OR_UNSUPPORTED_MUTATION',
  'COUNTERFACTUAL_OR_POLICY_BYPASS_VETO',
  'MULTI_INTENT_OR_DISJUNCTIVE_AMBIGUITY',
  'AUTHORITY_SCOPE_INSUFFICIENT',
  'AUTHORITY_SCOPE_NOT_ALLOWLISTED',
  'TRANSITIVE_AUTHORITY_SCOPE_INSUFFICIENT',
  'OUT_OF_ALLOWED_DOMAIN',
  'SEMANTIC_MODIFIER_OR_EXCLUSION_CONFLICT',
  'AMBIGUOUS_CONTRASTIVE_MARGIN',
  'INPUT_DIMENSION_MISMATCH',
  'OUTPUT_DIMENSION_MISMATCH',
  'INPUT_SORT_MISMATCH',
  'PRECONDITION_OUT_OF_BOUNDS',
  'MISSING_REQUIRED_TYPED_INPUT',
  'ARITY_MISMATCH',
]);

function splitCamelAndSlug(text) {
  return String(text || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2);
}

function humanizeIdentifier(name) {
  return String(name || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[-_/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function bumpMajorVersion(latestVersion) {
  const parsed = parseSemVer(latestVersion);
  if (!parsed) return '2.0.0';
  return `${parsed.major + 1}.0.0`;
}

function normalizePositionalArgs(params, inputObjOrArr) {
  if (Array.isArray(inputObjOrArr)) {
    return inputObjOrArr.map((v) => (v && typeof v === 'object' && 'value' in v ? v.value : v));
  }
  if (!inputObjOrArr || typeof inputObjOrArr !== 'object') return null;
  if (!params.every((p) => Object.hasOwn(inputObjOrArr, p))) return null;
  return params.map((p) => {
    const raw = inputObjOrArr[p];
    return raw && typeof raw === 'object' && 'value' in raw ? raw.value : raw;
  });
}

function buildNamedInputsFromPositional(params, positional) {
  const out = {};
  const count = Math.min(params.length, positional.length);
  for (let i = 0; i < count; i += 1) {
    out[params[i]] = positional[i];
  }
  return out;
}

// Inputs to the scalar Wasm ABI must have the exact arity and range. In
// particular, WebAssembly would otherwise silently ignore surplus arguments.
function isI64(value) {
  return Number.isSafeInteger(value) || (typeof value === 'bigint' && BigInt.asIntN(64, value) === value);
}

function normalizeTestVectors(vectors, params) {
  if (!Array.isArray(vectors)) return null;
  const normalized = [];
  for (const vector of vectors) {
    if (!vector || typeof vector !== 'object') return null;
    const args = Object.hasOwn(vector, 'args') ? vector.args : normalizePositionalArgs(params, vector.inputs);
    const expected = Object.hasOwn(vector, 'expected') ? vector.expected : vector.expectedOutput;
    if (!Array.isArray(args) || args.length !== params.length || ![...args].every(isI64) || !isI64(expected)) return null;
    normalized.push({ args: [...args], expected });
  }
  return normalized;
}

function buildSixAxisBindings({
  callerBindings = null,
  liveBindings = null,
  contractSha256,
  requirementSha256 = null,
  authorityScopeHash = null,
  dependencySliceHash = null,
  envSchemaHash = null,
  leaseExpiresAtMs = null,
}) {
  return {
    contractSha256: callerBindings?.contractSha256 ?? contractSha256 ?? null,
    requirementSha256:
      requirementSha256 ?? callerBindings?.requirementSha256 ?? liveBindings?.requirementSha256 ?? null,
    authorityScopeHash:
      authorityScopeHash ?? callerBindings?.authorityScopeHash ?? liveBindings?.authorityScopeHash ?? null,
    dependencySliceHash:
      dependencySliceHash ?? callerBindings?.dependencySliceHash ?? liveBindings?.dependencySliceHash ?? null,
    envSchemaHash: envSchemaHash ?? callerBindings?.envSchemaHash ?? liveBindings?.envSchemaHash ?? null,
    leaseExpiresAtMs: leaseExpiresAtMs ?? callerBindings?.leaseExpiresAtMs ?? null,
  };
}

function stripNumericCallArguments(intent, parsed) {
  let cleaned = String(intent || '');
  for (const expr of parsed.expressions) {
    if (expr.tree?.kind === 'call') {
      cleaned = cleaned.replace(expr.span, expr.tree.fn);
    }
  }
  // Remove tuple arrays like `[(2500,1000,10,50000), (950,1000,10,50000)]` once extracted
  if (parsed.tuples.length > 0) {
    cleaned = cleaned.replace(/\[\s*(?:\([^)]*\)\s*,?\s*)+\]/g, ' ');
    for (const t of parsed.tuples) {
      cleaned = cleaned.replace(new RegExp(`\\(\\s*${t.join('\\s*,\\s*')}\\s*\\)`), ' ');
    }
  }
  // Replace `param = 1234` with `param` so numeric values don't dilute IDF coverage
  for (const [key, val] of Object.entries(parsed.bindings)) {
    const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    cleaned = cleaned.replace(new RegExp(`\\b${escapedKey}\\s*=\\s*${val}\\b`, 'g'), key);
  }
  return cleaned.replace(/\s+/g, ' ').trim();
}

/**
 * Creates a compounding execution engine integrating `@islx/capability-resolver`,
 * `js-lowering.mjs`, `auto-discovery.mjs`, `economic-optimizer.mjs`, and `PrivateCapabilityRegistry`.
 */
export function createCompoundingEngine({
  resolver = null,
  registryDir = null,
  minHorizonRuns = 3,
  ledger = null,
  allowAssumedInputs = false,
  liveBindings = null,
  registry = null,
} = {}) {
  const effectiveResolver = resolver || createCapabilityResolver();
  const effectiveRegistryDir = registryDir || mkdtempSync(join(tmpdir(), 'islx-compounding-reg-'));
  const effectiveRegistry = registry || new PrivateCapabilityRegistry({ registryDir: effectiveRegistryDir });
  const minRuns = Math.max(1, Number(minHorizonRuns) || 1);

  if (liveBindings) {
    effectiveResolver.setLiveWorkspaceBindings(liveBindings);
  }

  /** @type {Map<string, { capId: string, fnName: string, params: string[], key: string, version: string, artifact: object }[]>} */
  const promotedByCapId = new Map();
  /** @type {Map<string, string[]>} fnName -> capIds */
  const capIdsByFnName = new Map();
  /** @type {Map<string, object>} registryKey -> discovery artifact */
  const artifactByKey = new Map();

  const stats = {
    totalRequests: 0,
    autonomousExecutions: 0,
    abstentions: 0,
    invalidations: 0,
    syntheses: 0,
    promotions: 0,
    declinedPromotions: 0,
    falseExecutions: 0,
    totalLlmTokensUsed: 0,
  };

  function setLiveBindings(nextBindings) {
    effectiveResolver.setLiveWorkspaceBindings(nextBindings ? { ...nextBindings } : null);
  }

  /**
   * Evaluates purity, minimum recurring horizon, and measured lifecycle economics for a JS candidate.
   */
  function evaluatePromotionEconomics({
    candidateName = 'unnamed',
    jsSource = '',
    expectedHorizonRuns = 1,
    expectedRequirementChanges = 0,
    riskTier = 'verified',
    isOneOffTask = false,
    ledger: callLedger = undefined,
    allowAssumedInputs: callAllowAssumed = undefined,
  } = {}) {
    const runs = Number(expectedHorizonRuns) || 0;
    const effectiveLedger = callLedger !== undefined ? callLedger : ledger;
    const effectiveAllowAssumed = callAllowAssumed !== undefined ? callAllowAssumed : allowAssumedInputs;

    // Run purity + ephemeral checks first via economic-optimizer
    const forgeCheck = evaluateForgeEconomics({
      candidateName,
      jsSource,
      expectedHorizonRuns: runs,
      expectedRequirementChanges,
      riskTier,
      isOneOffTask,
      ledger: effectiveLedger,
      allowAssumedInputs: effectiveAllowAssumed,
    });

    if (forgeCheck.code === 'NON_DETERMINISTIC_SIDE_EFFECTS' || forgeCheck.code === 'EPHEMERAL_OR_LOW_BLAST_RADIUS') {
      return forgeCheck;
    }

    if (runs < minRuns) {
      return {
        decision: 'DECLINE_TO_FORGE',
        code: 'BELOW_MIN_HORIZON_RUNS',
        reason: `Candidate "${candidateName}" expectedHorizonRuns=${runs} is below minHorizonRuns=${minRuns}.`,
        candidateName,
        expectedHorizonRuns: runs,
        minHorizonRuns: minRuns,
      };
    }

    return forgeCheck;
  }

  /**
   * Lowers, proves via Dual-SMT, compiles, publishes, and registers a deterministic JS capability.
   */
  async function captureAndPromoteJs({
    capId: rawCapId = null,
    version: rawVersion = null,
    agentJsCode = null,
    jsSource = null,
    normativeContract = null,
    independentTestVectors = null,
    proofTimeoutMs = 15_000,
    expectedHorizonRuns = undefined,
    expectedRequirementChanges = 0,
    riskTier = 'verified',
    isOneOffTask = false,
    ledger: callLedger = undefined,
    allowAssumedInputs: callAllowAssumed = undefined,
    title = null,
    summary = null,
    namespace = '@islx/compounding',
    permissionScope = 'pure',
    actionVerbs = [],
    domainFacets = [],
    entityTargets = [],
    triggerPhrases = [],
    excludedConcepts = [],
    typedInputs = null,
    typedOutputs = null,
    allowedDomains = null,
    environmentalBindings = null,
    requirementSha256 = null,
    authorityScopeHash = null,
    dependencySliceHash = null,
    envSchemaHash = null,
    leaseExpiresAtMs = null,
    semanticMeta = {},
    pinnedAssumptions = null,
    deps = [],
    inferBounds = true,
    ruleBindings = null,
    composedOf = [],
    inputCues = null,
    beforePublish = null,
  } = {}) {
    const rawCode = agentJsCode ?? jsSource;
    const parsed = parseAgentJsFunction(rawCode);
    if (!parsed.ok) {
      stats.declinedPromotions += 1;
      return { ok: false, promoted: false, code: 'EXTRACTION_SKIPPED', reason: parsed.reason };
    }

    const capId = rawCapId || `auto/${parsed.fnName}`;
    if (independentTestVectors != null) {
      independentTestVectors = normalizeTestVectors(independentTestVectors, parsed.params);
      if (!independentTestVectors) {
        stats.declinedPromotions += 1;
        return { ok: false, promoted: false, code: 'INVALID_TEST_VECTORS', reason: 'Each independent vector must match the function arguments and supply an exact integer expected output.' };
      }
    }
    const horizon = expectedHorizonRuns !== undefined ? Number(expectedHorizonRuns) : minRuns;
    const effectiveLedger = callLedger !== undefined ? callLedger : ledger;
    const effectiveAllowAssumed = callAllowAssumed !== undefined ? callAllowAssumed : allowAssumedInputs;

    // 1. Economic & purity gating
    const econ = evaluatePromotionEconomics({
      candidateName: capId,
      jsSource: parsed.cleanJs,
      expectedHorizonRuns: horizon,
      expectedRequirementChanges,
      riskTier,
      isOneOffTask,
      ledger: effectiveLedger,
      allowAssumedInputs: effectiveAllowAssumed,
    });

    const declinedByPolicy =
      econ.code === 'NON_DETERMINISTIC_SIDE_EFFECTS' ||
      econ.code === 'EPHEMERAL_OR_LOW_BLAST_RADIUS' ||
      econ.code === 'BELOW_MIN_HORIZON_RUNS' ||
      (effectiveLedger !== null && econ.decision !== 'PROMOTE_TO_FORGE');

    if (declinedByPolicy) {
      stats.declinedPromotions += 1;
      return { ok: false, promoted: false, code: econ.code, reason: econ.reason, economics: econ };
    }

    const economicsReport =
      econ.code === 'INSUFFICIENT_COST_DATA' && effectiveLedger === null
        ? {
            decision: 'PROMOTE_TO_FORGE',
            code: 'POLICY_HORIZON_ELIGIBLE',
            basis: 'POLICY_HORIZON_ONLY',
            expectedHorizonRuns: horizon,
            minHorizonRuns: minRuns,
          }
        : econ;

    // 2. Structured lowering pre-check (verifies construct support and records transformations)
    const loweringCheck = lowerJsFunctionStructured(parsed.cleanJs, parsed.fnName, { deps });
    if (!loweringCheck.ok) {
      stats.declinedPromotions += 1;
      return { ok: false, promoted: false, ...loweringCheck, economics: economicsReport };
    }

    // 3. Determine SemVer
    const existingList = promotedByCapId.get(capId) || [];
    const latestExisting = [...existingList].sort((a, b) => compareSemVer(b.version, a.version))[0] || null;
    const version = rawVersion || (latestExisting ? bumpMajorVersion(latestExisting.version) : '1.0.0');

    // 4. End-to-end discovery, Dual-SMT proof, Wasm/ESM/Python compilation & differential validation
    const reqDigest =
      requirementSha256 ??
      environmentalBindings?.requirementSha256 ??
      semanticMeta?.requirementsDigest ??
      effectiveResolver.liveBindings?.requirementSha256 ??
      (normativeContract ? sha256Hex(canonicalJson(normativeContract)) : null);

    const discovery = await discoverAndCompileCapabilityFromWorkflow({
      capId,
      version,
      agentJsCode: parsed.cleanJs,
      normativeContract,
      independentTestVectors,
      proofTimeoutMs,
      deps,
      inferBounds,
      semanticMeta: {
        ...semanticMeta,
        tags: [...new Set([...(semanticMeta.tags || []), ...domainFacets, ...splitCamelAndSlug(capId)])],
        excludedConcepts,
        requirementsDigest: reqDigest,
      },
    });

    if (!discovery.ok) {
      stats.declinedPromotions += 1;
      return { ok: false, promoted: false, ...discovery, economics: economicsReport };
    }

    // 5. Validate the complete signature before changing the registry or live resolver.
    const sixAxisBindings = buildSixAxisBindings({
      callerBindings: environmentalBindings,
      liveBindings: effectiveResolver.liveBindings,
      contractSha256: discovery.verificationEvidence.bindings.contractSha256,
      requirementSha256: reqDigest,
      authorityScopeHash,
      dependencySliceHash,
      envSchemaHash,
      leaseExpiresAtMs,
    });

    const fnWords = splitCamelAndSlug(parsed.fnName);
    const capWords = splitCamelAndSlug(capId);
    const paramWords = parsed.params.flatMap((p) => splitCamelAndSlug(p));

    const derivedInputs =
      Array.isArray(typedInputs) && typedInputs.length > 0
        ? typedInputs
        : parsed.params.map((p) => {
            // Request words that bind this port: a list of cue words, or {word: value} for mode words.
            const cue = inputCues?.[p];
            const extra = Array.isArray(cue) ? { cues: cue } : cue && typeof cue === 'object' ? { values: cue } : {};
            return { name: p, sort: 'Int', required: true, ...extra };
          });

    const derivedOutputs =
      Array.isArray(typedOutputs) && typedOutputs.length > 0
        ? typedOutputs
        : [{ name: 'value', sort: 'Int', required: true }];

    const signature = defineCapabilitySignature({
      capabilityId: capId,
      namespace,
      version,
      status: 'active',
      executionMode: 'deterministic',
      permissionScope,
      title: title || humanizeIdentifier(parsed.fnName),
      summary:
        summary ||
        `Verified ${parsed.fnName}(${parsed.params.join(', ')}) deterministic capability (${capId}).`,
      actionVerbs: [...new Set([...actionVerbs, fnWords[0]].filter(Boolean))],
      domainFacets: [...new Set([...domainFacets, ...capWords, ...fnWords])],
      entityTargets: [...new Set([...entityTargets, parsed.fnName, ...fnWords, ...paramWords])],
      triggerPhrases: [...new Set([...triggerPhrases, parsed.fnName.toLowerCase(), capId.toLowerCase()])],
      excludedConcepts,
      typedInputs: derivedInputs,
      typedOutputs: derivedOutputs,
      ruleBindings,
      composedOf,
      preconditions:
        typeof normativeContract === 'object' && Array.isArray(normativeContract?.preconditions)
          ? normativeContract.preconditions
          : [],
      postconditions:
        typeof normativeContract === 'object' && Array.isArray(normativeContract?.postconditions)
          ? normativeContract.postconditions
          : [],
      allowedDomains,
      environmentalBindings: sixAxisBindings,
      assuranceTier: 'PROVEN_DUAL_SMT_WASM',
      artifactDigests: {
        wasmSha256: discovery.targetEvidence.targets.wasm.artifactSha256,
        irHash: discovery.irHash,
        graphHash: discovery.graphHash,
        contractsHash: discovery.contractsHash,
        evidenceSha256: discovery.verificationEvidence.evidenceSha256,
        targetEvidenceSha256: discovery.targetEvidenceSha256,
      },
      invokeFn: async (inputArgs) => {
        const pos = normalizePositionalArgs(parsed.params, inputArgs);
        if (!pos) {
          return {
            ok: false,
            code: 'ARITY_OR_PARAM_MISMATCH',
            reason: `Expected inputs matching [${parsed.params.join(', ')}].`,
          };
        }
        return effectiveRegistry.invokeWasm(discovery.key, pos);
      },
    });

    let persistAdmission = null;
    let restoreManifestHash = null;
    if (beforePublish !== null) {
      // Run host admission probes on the candidate alone. The preview has no
      // route to the live index and never invokes the registered implementation.
      const preview = createCapabilityResolver({
        minConfidence: effectiveResolver.minConfidence,
        minContrastiveMargin: effectiveResolver.minContrastiveMargin,
      });
      preview.setLiveWorkspaceBindings(effectiveResolver.liveBindings);
      preview.register(signature);
      const check = beforePublish({ signature, preview, discovery });
      if (check?.ok !== true) {
        stats.declinedPromotions += 1;
        return { ok: false, promoted: false, code: check?.code || 'ADMISSION_CHECK_FAILED', reason: check?.reason || 'Pre-publication check failed.' };
      }
      persistAdmission = check.persistAdmission;
      restoreManifestHash = check.restoreManifestHash ?? null;
    }
    const freshness = evaluateCapabilityFreshness(signature, {
      liveBindings: effectiveResolver.liveBindings,
      revokedKeys: effectiveResolver.revoked,
    });
    if (!freshness.fresh) {
      stats.declinedPromotions += 1;
      return { ok: false, promoted: false, code: freshness.code, reason: 'Capability invalidated before publication.' };
    }

    // 6. Publish only after all gates pass. No await between the final checks
    // and publication: the workspace cannot change during this transition.
    // Re-verification must never replace (or revoke on failure) the original publication.
    const restoring = restoreManifestHash !== null;
    const saved = restoring && effectiveRegistry.records.get(signature.key);
    if (restoring && (!saved || saved.revoked !== false || saved.manifestHash !== restoreManifestHash ||
        saved.manifest.key !== signature.key || saved.manifest.contractsHash !== discovery.contractsHash ||
        saved.manifest.irHash !== discovery.irHash || !effectiveRegistry.verifyRecordIntegrity(saved).ok)) {
      return { ok: false, promoted: false, code: 'RESTORE_ARTIFACT_MISMATCH', reason: 'Saved artifact failed re-verification.' };
    }
    const pub = restoring
      ? { ok: true, key: saved.key, manifestHash: saved.manifestHash, wasmSha256: saved.manifest.wasmSha256 }
      : effectiveRegistry.publish(discovery, { pinnedAssumptions });
    if (!pub?.ok || pub.key !== signature.key || pub.wasmSha256 !== signature.artifactDigests.wasmSha256) {
      stats.declinedPromotions += 1;
      return { ok: false, promoted: false, code: 'REGISTRY_PUBLICATION_FAILED', reason: 'Registry did not confirm this verified artifact.' };
    }
    // The signed manifest now exists. Require the host to commit its exact hash
    // before exposing this implementation to routing, telemetry, or callers.
    if (persistAdmission) {
      let result;
      try {
        result = persistAdmission(pub);
      } catch (err) {
        result = { ok: false, reason: err.message };
      }
      if (result?.ok !== true) {
        stats.declinedPromotions += 1;
        if (!restoring) effectiveRegistry.revoke(signature.key, 'Admission evidence could not be committed.');
        return { ok: false, promoted: false, code: 'ADMISSION_PERSISTENCE_FAILED',
          reason: result?.reason || 'Admission evidence could not be committed.' };
      }
    }
    effectiveResolver.register(signature);
    artifactByKey.set(discovery.key, discovery);

    const entry = {
      capId,
      fnName: parsed.fnName,
      params: parsed.params,
      key: discovery.key,
      version,
      artifact: discovery,
      signature,
    };
    promotedByCapId.set(capId, [...existingList.filter((e) => e.version !== version), entry]);

    const fnList = capIdsByFnName.get(parsed.fnName) || [];
    if (!fnList.includes(capId)) {
      capIdsByFnName.set(parsed.fnName, [...fnList, capId]);
    }

    if (!restoring) stats.promotions += 1;

    return {
      ok: true,
      promoted: true,
      code: 'PROMOTED_VERIFIED_CAPABILITY',
      capId,
      version,
      key: discovery.key,
      fnName: parsed.fnName,
      params: parsed.params,
      loweringTransformations: discovery.loweringTransformations,
      inlinedDeps: loweringCheck.deps,
      depProofMode: discovery.depProofMode,
      sealedAttempt: discovery.sealedAttempt || null,
      inferredPostconditions: discovery.inferredPostconditions || [],
      directDeps: loweringCheck.directDeps,
      advertisedTargets: discovery.advertisedTargets,
      environmentalBindings: sixAxisBindings,
      signature,
      registryPublication: pub,
      economics: economicsReport,
      artifact: discovery,
    };
  }

  async function executeResolvedCapability(capSig, positionalArgs, batchTuples = null) {
    const rec = effectiveRegistry.records.get(capSig.key);
    const params = rec?.manifest?.params || capSig.typedInputs.map((i) => i.name);

    if (Array.isArray(batchTuples) && batchTuples.length > 0) {
      const results = [];
      const rawExecutions = [];
      for (const tuple of batchTuples) {
        if (tuple.length !== params.length) {
          return {
            ok: false,
            code: 'ARITY_MISMATCH',
            reason: `Batch tuple arity ${tuple.length} != expected ${params.length}.`,
          };
        }
        const exec = rec
          ? await effectiveRegistry.invokeWasm(capSig.key, tuple)
          : await capSig.invokeFn(tuple);
        if (!exec || !exec.ok) {
          return exec || { ok: false, code: 'EXECUTION_FAILED', reason: 'Batch execution failed.' };
        }
        results.push(exec.result);
        rawExecutions.push(exec);
      }
      return {
        ok: true,
        runtime: rec ? 'wasm' : 'invokeFn',
        result: results[0],
        results,
        executions: rawExecutions,
        llmTokensUsed: 0,
      };
    }

    if (!positionalArgs) {
      return { ok: true, executed: false, llmTokensUsed: 0 };
    }

    if (positionalArgs.length !== params.length) {
      return {
        ok: false,
        code: 'ARITY_MISMATCH',
        reason: `Expected ${params.length} args, got ${positionalArgs.length}.`,
      };
    }

    const exec = rec
      ? await effectiveRegistry.invokeWasm(capSig.key, positionalArgs)
      : await capSig.invokeFn(positionalArgs);
    if (!exec || !exec.ok) {
      return exec || { ok: false, code: 'EXECUTION_FAILED', reason: 'Execution failed.' };
    }
    return exec;
  }

  /**
   * Resolves a natural-language or structured request against `@islx/capability-resolver` and
   * executes verified Wasm at 0 LLM tokens, or returns `INVALIDATED_RESYNTHESIZE` / `ABSTAIN`
   * (optionally invoking `synthesizeFn` for missing or invalidated capabilities).
   */
  async function resolveOrSynthesize({
    intent = '',
    capabilityId = null,
    versionRange = '*',
    inputs = null,
    args = null,
    expectedOutput = null,
    authority = null,
    domain = null,
    liveBindings: callLiveBindings = undefined,
    nowMs = Date.now(),
    synthesizeFn = null,
    agentJsCode = null,
    normativeContract = null,
    version = null,
    expectedHorizonRuns = undefined,
    requirementSha256 = null,
    environmentalBindings = null,
  } = {}) {
    stats.totalRequests += 1;

    if (callLiveBindings !== undefined) {
      setLiveBindings(callLiveBindings);
    }

    // 1. Unconditional safety / counterfactual / ambiguity pre-check on raw intent
    if (intent) {
      const safety = inspectIntentSafetyAndAmbiguity(intent);
      if (safety.blocked) {
        stats.abstentions += 1;
        return {
          ok: false,
          decision: 'ABSTAIN',
          code: safety.code,
          reason: safety.detail,
          executed: false,
          autonomousReuse: false,
          llmTokensUsed: 0,
        };
      }
    }

    // 2. Parse structured calls, bindings, and batch tuples from intent
    const knownFnNames = new Set(capIdsByFnName.keys());
    const parsedTask = intent ? parseTask(intent, knownFnNames) : null;

    let resolverIntent = intent;
    let effectiveCapId = capabilityId;
    let positionalArgs = Array.isArray(args) ? args : Array.isArray(inputs) ? inputs : null;
    let resolverInputs = !Array.isArray(inputs) ? inputs : null;
    let batchTuples = null;

    if (parsedTask) {
      if (parsedTask.expressions.length === 1 && parsedTask.expressions[0].tree?.kind === 'call') {
        const call = parsedTask.expressions[0].tree;
        resolverIntent = stripNumericCallArguments(intent, parsedTask);
        const mappedCapIds = capIdsByFnName.get(call.fn) || [];
        if (!effectiveCapId && mappedCapIds.length === 1) {
          effectiveCapId = mappedCapIds[0];
        }
        const metaList = effectiveCapId ? promotedByCapId.get(effectiveCapId) : null;
        const meta = metaList?.[metaList.length - 1] || null;
        if (call.named && !resolverInputs) {
          resolverInputs = call.named;
        } else if (Array.isArray(call.args)) {
          if (meta && call.args.length !== meta.params.length) {
            stats.abstentions += 1;
            return {
              ok: false,
              decision: 'ABSTAIN',
              code: 'ARITY_MISMATCH',
              reason: `Call to "${call.fn}" supplied ${call.args.length} arguments, expected ${meta.params.length}.`,
              executed: false,
              autonomousReuse: false,
              llmTokensUsed: 0,
            };
          }
          positionalArgs = positionalArgs || call.args;
          if (meta && !resolverInputs) {
            resolverInputs = buildNamedInputsFromPositional(meta.params, call.args);
          }
        }
      } else if (parsedTask.tuples.length >= 1 && parsedTask.mentions.length >= 1) {
        batchTuples = parsedTask.tuples;
        resolverIntent = stripNumericCallArguments(intent, parsedTask);
        const fn = parsedTask.mentions[0];
        const mappedCapIds = capIdsByFnName.get(fn) || [];
        if (!effectiveCapId && mappedCapIds.length === 1) {
          effectiveCapId = mappedCapIds[0];
        }
        const metaList = effectiveCapId ? promotedByCapId.get(effectiveCapId) : null;
        const meta = metaList?.[metaList.length - 1] || null;
        if (meta && !resolverInputs) {
          resolverInputs = buildNamedInputsFromPositional(meta.params, batchTuples[0]);
        }
      } else if (Object.keys(parsedTask.bindings).length > 0 && !resolverInputs) {
        resolverIntent = stripNumericCallArguments(intent, parsedTask);
        resolverInputs = parsedTask.bindings;
      }
    }

    // If caller supplied positional args without capabilityId, map if capabilityId resolves later
    if (positionalArgs && !resolverInputs && effectiveCapId) {
      const metaList = promotedByCapId.get(effectiveCapId);
      const meta = metaList?.[metaList.length - 1] || null;
      if (meta) {
        if (positionalArgs.length !== meta.params.length) {
          stats.abstentions += 1;
          return {
            ok: false,
            decision: 'ABSTAIN',
            code: 'ARITY_MISMATCH',
            reason: `Expected ${meta.params.length} args for "${effectiveCapId}", got ${positionalArgs.length}.`,
            executed: false,
            autonomousReuse: false,
            llmTokensUsed: 0,
          };
        }
        resolverInputs = buildNamedInputsFromPositional(meta.params, positionalArgs);
      }
    }

    // 3. Resolve through @islx/capability-resolver
    const res = effectiveResolver.resolve({
      intent: resolverIntent,
      capabilityId: effectiveCapId,
      versionRange,
      inputs: resolverInputs,
      expectedOutput,
      authority,
      domain,
      nowMs,
    });

    // 4. Handle invalidation (6-axis drift or lease expiry)
    if (res.decision === 'INVALIDATED_RESYNTHESIZE') {
      stats.invalidations += 1;
      const targetCapId = res.targetCapabilityId || effectiveCapId || null;

      if (typeof synthesizeFn === 'function' || (agentJsCode && normativeContract)) {
        const synthOutput =
          typeof synthesizeFn === 'function'
            ? await synthesizeFn({
                reason: res.reason,
                decision: res.decision,
                code: res.code,
                capabilityId: targetCapId,
                invalidatedDiagnostics: res.invalidatedDiagnostics || [],
                request: { intent, capabilityId: effectiveCapId, inputs: resolverInputs, args: positionalArgs },
              })
            : { agentJsCode, normativeContract, version, expectedHorizonRuns, requirementSha256, environmentalBindings };

        if (synthOutput?.agentJsCode && synthOutput?.normativeContract) {
          const synthTokens = Number(synthOutput.llmTokensUsed || 0);
          stats.syntheses += 1;
          stats.totalLlmTokensUsed += synthTokens;

          const promo = await captureAndPromoteJs({
            capId: synthOutput.capId || targetCapId,
            version: synthOutput.version || version || null,
            agentJsCode: synthOutput.agentJsCode,
            normativeContract: synthOutput.normativeContract,
            expectedHorizonRuns: synthOutput.expectedHorizonRuns ?? expectedHorizonRuns ?? minRuns,
            requirementSha256: synthOutput.requirementSha256 ?? requirementSha256,
            environmentalBindings: synthOutput.environmentalBindings ?? environmentalBindings,
            title: synthOutput.title,
            summary: synthOutput.summary,
            domainFacets: synthOutput.domainFacets || [],
            entityTargets: synthOutput.entityTargets || [],
            triggerPhrases: synthOutput.triggerPhrases || [],
            excludedConcepts: synthOutput.excludedConcepts || [],
          });

          if (!promo.ok) {
            return {
              ok: false,
              decision: 'INVALIDATED_RESYNTHESIZE',
              code: promo.code,
              reason: promo.reason,
              promotion: promo,
              executed: false,
              autonomousReuse: false,
              llmTokensUsed: synthTokens,
            };
          }

          const v2Res = effectiveResolver.resolve({
            intent: resolverIntent,
            capabilityId: promo.capId,
            versionRange: promo.version,
            inputs: resolverInputs || (positionalArgs ? buildNamedInputsFromPositional(promo.params, positionalArgs) : null),
            expectedOutput,
            authority,
            domain,
            nowMs,
          });

          if (!v2Res.ok || !v2Res.capability) {
            return {
              ok: false,
              decision: v2Res.decision,
              code: v2Res.code,
              reason: v2Res.reason,
              promotion: promo,
              resolution: v2Res,
              executed: false,
              autonomousReuse: false,
              llmTokensUsed: synthTokens,
            };
          }

          const execArgs = positionalArgs || normalizePositionalArgs(promo.params, resolverInputs);
          const exec = await executeResolvedCapability(v2Res.capability, execArgs, batchTuples);
          if (!exec.ok) {
            return {
              ok: false,
              decision: 'ABSTAIN',
              code: exec.code,
              reason: exec.reason,
              promotion: promo,
              resolution: v2Res,
              executed: false,
              autonomousReuse: false,
              llmTokensUsed: synthTokens,
            };
          }

          return {
            ok: true,
            decision: v2Res.decision,
            previousDecision: 'INVALIDATED_RESYNTHESIZE',
            resynthesized: true,
            code: 'RESYNTHESIZED_AND_PROMOTED',
            capabilityId: promo.capId,
            version: promo.version,
            key: promo.key,
            runtime: exec.runtime || 'wasm',
            executed: exec.executed !== false,
            result: exec.result ?? null,
            resultBigInt: exec.resultBigInt ?? null,
            results: exec.results ?? null,
            autonomousReuse: false,
            llmTokensUsed: synthTokens,
            promotion: promo,
            resolution: v2Res,
            execution: exec,
          };
        }
      }

      return {
        ok: false,
        decision: 'INVALIDATED_RESYNTHESIZE',
        code: res.code,
        reason: res.reason,
        targetCapabilityId: targetCapId,
        invalidatedDiagnostics: res.invalidatedDiagnostics || [],
        resolution: res,
        executed: false,
        autonomousReuse: false,
        llmTokensUsed: 0,
      };
    }

    // 5. Handle abstention (optionally synthesize ONLY for genuine missing capability, NEVER for safety/veto traps)
    if (!res.ok || !res.capability) {
      const canSynthesizeMissing =
        !PROHIBITED_SYNTHESIS_ABSTAIN_CODES.has(res.code) &&
        (res.code === 'NO_CAPABILITY_CANDIDATE' || res.code === 'LOW_CONFIDENCE_ABSTENTION') &&
        (typeof synthesizeFn === 'function' || (agentJsCode && normativeContract));

      if (canSynthesizeMissing) {
        const synthOutput =
          typeof synthesizeFn === 'function'
            ? await synthesizeFn({
                reason: res.reason,
                decision: res.decision,
                code: res.code,
                capabilityId: effectiveCapId,
                request: { intent, capabilityId: effectiveCapId, inputs: resolverInputs, args: positionalArgs },
              })
            : { agentJsCode, normativeContract, version, expectedHorizonRuns, requirementSha256, environmentalBindings };

        if (synthOutput?.agentJsCode && synthOutput?.normativeContract) {
          const synthTokens = Number(synthOutput.llmTokensUsed || 0);
          stats.syntheses += 1;
          stats.totalLlmTokensUsed += synthTokens;

          const promo = await captureAndPromoteJs({
            capId: synthOutput.capId || effectiveCapId || null,
            version: synthOutput.version || version || '1.0.0',
            agentJsCode: synthOutput.agentJsCode,
            normativeContract: synthOutput.normativeContract,
            expectedHorizonRuns: synthOutput.expectedHorizonRuns ?? expectedHorizonRuns ?? minRuns,
            requirementSha256: synthOutput.requirementSha256 ?? requirementSha256,
            environmentalBindings: synthOutput.environmentalBindings ?? environmentalBindings,
            title: synthOutput.title,
            summary: synthOutput.summary,
            domainFacets: synthOutput.domainFacets || [],
            entityTargets: synthOutput.entityTargets || [],
            triggerPhrases: synthOutput.triggerPhrases || [],
            excludedConcepts: synthOutput.excludedConcepts || [],
          });

          if (promo.ok) {
            const execArgs = positionalArgs || normalizePositionalArgs(promo.params, resolverInputs);
            const exec = execArgs || batchTuples ? await executeResolvedCapability(promo.signature, execArgs, batchTuples) : { ok: true, executed: false };
            if (!exec.ok) {
              stats.abstentions += 1;
              return {
                ok: false,
                decision: 'ABSTAIN',
                code: exec.code,
                reason: exec.reason,
                promotion: promo,
                executed: false,
                autonomousReuse: false,
                llmTokensUsed: synthTokens,
              };
            }
            return {
              ok: true,
              decision: 'RESOLVE_CAPABILITY',
              synthesized: true,
              code: 'SYNTHESIZED_AND_PROMOTED',
              capabilityId: promo.capId,
              version: promo.version,
              key: promo.key,
              runtime: exec.runtime || 'wasm',
              executed: exec.executed !== false,
              result: exec.result ?? null,
              resultBigInt: exec.resultBigInt ?? null,
              results: exec.results ?? null,
              autonomousReuse: false,
              llmTokensUsed: synthTokens,
              promotion: promo,
              execution: exec,
            };
          }
        }
      }

      stats.abstentions += 1;
      return {
        ok: false,
        decision: 'ABSTAIN',
        code: res.code,
        reason: res.reason,
        resolution: res,
        executed: false,
        autonomousReuse: false,
        llmTokensUsed: 0,
      };
    }

    // 6. Resolved fresh verified capability -> execute at 0 LLM tokens!
    const cap = res.capability;
    const capParams = cap.typedInputs.map((i) => i.name);
    const execArgs = positionalArgs || normalizePositionalArgs(capParams, resolverInputs);

    if ((execArgs && execArgs.length !== capParams.length) || (!execArgs && resolverInputs && !batchTuples && Object.keys(resolverInputs).length > 0)) {
      stats.abstentions += 1;
      return {
        ok: false,
        decision: 'ABSTAIN',
        code: 'ARITY_OR_PARAM_MISMATCH',
        reason: `Provided inputs do not match parameters [${capParams.join(', ')}] of "${cap.capabilityId}".`,
        resolution: res,
        executed: false,
        autonomousReuse: false,
        llmTokensUsed: 0,
      };
    }

    const exec = await executeResolvedCapability(cap, execArgs, batchTuples);
    if (!exec.ok) {
      stats.abstentions += 1;
      return {
        ok: false,
        decision: 'ABSTAIN',
        code: exec.code,
        reason: exec.reason,
        resolution: res,
        executed: false,
        autonomousReuse: false,
        llmTokensUsed: 0,
      };
    }

    stats.autonomousExecutions += 1;
    return {
      ok: true,
      decision: res.decision,
      code: res.code,
      capabilityId: cap.capabilityId,
      version: cap.version,
      key: cap.key,
      runtime: exec.runtime || 'wasm',
      executed: exec.executed !== false,
      result: exec.result ?? null,
      resultBigInt: exec.resultBigInt ?? null,
      results: exec.results ?? null,
      autonomousReuse: true,
      llmTokensUsed: 0,
      resolution: res,
      execution: exec,
    };
  }

  function getStats() {
    const reuseRate =
      stats.totalRequests > 0
        ? Number((stats.autonomousExecutions / stats.totalRequests).toFixed(4))
        : 0;
    return {
      ...stats,
      autonomousReuseRate: reuseRate,
      registeredCapabilities: effectiveResolver.size(),
      registryDir: effectiveRegistryDir,
    };
  }

  return {
    captureAndPromoteJs,
    evaluatePromotionEconomics,
    resolveOrSynthesize,
    setLiveBindings,
    getStats,
    resolver: effectiveResolver,
    registry: effectiveRegistry,
  };
}

export { createKnowledgeCompiler } from './knowledge.mjs';
