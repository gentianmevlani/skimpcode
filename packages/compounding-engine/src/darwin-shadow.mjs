/**
 * SkimpCode Commercial Integration — Experimental Default-Off Darwin Shadow-Mode Repair Engine
 *
 * SAFETY & AUTHORITY INVARIANTS:
 *  1. Default-OFF (`enabled === false` on creation; requires explicit user opt-in).
 *  2. Shadow-mode ONLY (`autonomousProductionChangesAuthorized === false`, permanently hard-locked).
 *     This module NEVER writes to workspace source files, NEVER invokes git commit/push, and
 *     explicitly rejects any production apply request (`AUTONOMOUS_PRODUCTION_CHANGES_PROHIBITED`).
 *  3. Counts only workspace observations. Preview and verified publication are distinct events.
 */

import crypto from 'node:crypto';

function sha256Hex(s) {
  return crypto.createHash('sha256').update(String(s), 'utf8').digest('hex');
}

function logGamma(z) {
  const p = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  z -= 1;
  let x = p[0];
  for (let i = 1; i < p.length; i++) x += p[i] / (z + i);
  const t = z + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}

function binomCdf(k, n, p) {
  if (p <= 0) return 1;
  if (p >= 1) return k >= n ? 1 : 0;
  let sum = 0;
  for (let i = 0; i <= k; i++) {
    const lc = logGamma(n + 1) - logGamma(i + 1) - logGamma(n - i + 1);
    sum += Math.exp(lc + i * Math.log(p) + (n - i) * Math.log(1 - p));
  }
  return Math.min(1, sum);
}

export function clopperPearsonUpperBound(k, n, alpha = 0.05) {
  if (n <= 0) return 1;
  if (k >= n) return 1;
  if (k === 0) return Number((1 - Math.pow(alpha, 1 / n)).toFixed(6));
  let lo = k / n;
  let hi = 1.0;
  for (let iter = 0; iter < 64; iter++) {
    const mid = (lo + hi) / 2;
    if (binomCdf(k, n, mid) > alpha) lo = mid;
    else hi = mid;
  }
  return Number(hi.toFixed(6));
}

export const DARWIN_SEMANTIC_DOMAINS = Object.freeze([
  'state_transition',
  'api_contract',
  'date_timezone',
  'url_path_norm',
  'data_transform_invariant',
  'boundary_lifecycle',
  'cross_function_consistency',
]);

export const DARWIN_EXTRACTION_BLOCKER_CLASSES = Object.freeze([
  'FREE_VARIABLE_CAPTURE',
  'MISSING_ALGEBRAIC_POSTCONDITION',
  'STATEFUL_SIDE_EFFECT',
  'CROSS_FILE_SYMBOL_DEPENDENCY',
]);

const FAMILY_TO_SEMANTIC_DOMAIN = Object.freeze({
  state_transition: 'state_transition',
  api_contract: 'api_contract',
  date_timezone: 'date_timezone',
  url_path_norm: 'url_path_norm',
  data_transform_invariant: 'data_transform_invariant',
  boundary_lifecycle: 'boundary_lifecycle',
  cross_function_consistency: 'cross_function_consistency',
  immutability: 'data_transform_invariant',
  comparison: 'data_transform_invariant',
  bounds: 'boundary_lifecycle',
  nullish_coalescing: 'api_contract',
  uri_parsing: 'url_path_norm',
});

export const DARWIN_SHADOW_DEFAULT_SLICE = Object.freeze({
  contractSha256: sha256Hex('contract:ts-pure-default-return-v1'),
  requirementSha256: sha256Hex('req:ecma2022-strict-pure-v1'),
  authorityScopeHash: sha256Hex('auth:pure-ast-no-io-v1'),
  dependencySliceHash: sha256Hex('deps:ts5.9-node20-v1'),
  envSchemaHash: sha256Hex('env:posix-utf8-v1'),
  leaseExpiresAtMs: Number.MAX_SAFE_INTEGER,
});

export function createDarwinShadowEngine(options = {}) {
  const {
    verifyRepair,
    maxActiveSkills = 50,
    initialSlice = DARWIN_SHADOW_DEFAULT_SLICE,
    telemetryWindowSize = 200,
    maxAmbiguousWitnesses = 25,
  } = options ?? {};

  // HARD SAFETY INVARIANT: autonomous production changes are permanently prohibited!
  if (options && options.autonomousProductionChangesAuthorized === true) {
    throw new Error('AUTONOMOUS_PRODUCTION_CHANGES_PROHIBITED');
  }

  // Strictly default-OFF; ignores any constructor attempt to pre-enable without explicit setEnabled(true)
  let enabled = false;
  let liveSlice = { ...DARWIN_SHADOW_DEFAULT_SLICE, ...(initialSlice ?? {}) };
  const recentShadowPreviews = [];

  // Bounded zero-mutation rolling telemetry window
  const safeWindowSize = Math.max(1, Math.floor(Number(telemetryWindowSize) || 200));
  const safeWitnessRingCapacity = Math.max(1, Math.floor(Number(maxAmbiguousWitnesses) || 25));
  const observationWindow = [];
  const witnessRing = [];

  const capabilities = new Map();
  const invalidations = [];
  const limit = Math.max(1, Math.min(50, Math.floor(Number(maxActiveSkills) || 50)));
  const axes = Object.keys(DARWIN_SHADOW_DEFAULT_SLICE);
  let epoch = 0;
  let nextSkill = 0;
  let verifiedPreviews = 0;
  let totalReuses = 0;
  let historyReuses = 0;
  let composedReuses = 0;

  // Only the workspace verifier may admit an operator. Hold the operator's
  // data privately in the host, never expose it to the renderer as authority.
  function admitSkill(signature, family = 'data_transform_invariant') {
    if (!enabled || !signature) return;
    const previous = capabilities.get(signature);
    if (previous?.state === 'ACTIVE') return;
    const active = [...capabilities.values()].filter(c => c.state === 'ACTIVE');
    if (active.length >= limit) {
      active.sort((a, b) => a.reuseCount - b.reuseCount || a.acquiredAtExp - b.acquiredAtExp);
      active[0].state = 'ARCHIVED';
    }
    capabilities.delete(signature);
    capabilities.set(signature, {
      id: sha256Hex(signature).slice(0, 12), signature, family, sourceRepo: 'workspace',
      acquiredAtExp: ++nextSkill, reuseCount: 0, crossRepoReuseCount: 0,
      state: 'ACTIVE', watchedAxes: axes, envSlice: { ...liveSlice },
    });
    while (capabilities.size > limit + 100) {
      const drop = [...capabilities.values()].find(c => c.state !== 'ACTIVE');
      capabilities.delete(drop.signature);
    }
  }

  function invalidateSkill(signature, axis, label = 'workspace') {
    const cap = capabilities.get(signature);
    if (!enabled || !cap || cap.state === 'INVALIDATED') return;
    cap.state = 'INVALIDATED';
    const event = { recordedAt: new Date().toISOString(), label, skillSig: signature,
      invalidatedAxis: axis, reason: 'SLICE_DRIFT:' + axis, permanent: true };
    invalidations.push(event);
    if (invalidations.length > 25) invalidations.shift();
    return event;
  }

  function computeRollingTelemetry() {
    const totalObservations = observationWindow.length;
    let zeroAiHits = 0;
    const semanticDomainHits = Object.fromEntries(DARWIN_SEMANTIC_DOMAINS.map((d) => [d, 0]));
    let abstainAmbiguousCount = 0;
    let cruxCompiled = 0;
    let cruxEligible = 0;
    let cruxBlocked = 0;
    const blockerBreakdown = Object.fromEntries(DARWIN_EXTRACTION_BLOCKER_CLASSES.map((c) => [c, 0]));
    let totalAcquisitionCost = 0;
    let totalReuseSavings = 0;
    let reuseObservations = 0;

    for (const obs of observationWindow) {
      if (obs.zeroAiHit) {
        zeroAiHits++;
        for (const dom of obs.semanticDomains) {
          if (Object.prototype.hasOwnProperty.call(semanticDomainHits, dom)) {
            semanticDomainHits[dom]++;
          }
        }
      }
      if (obs.abstainedAmbiguous) {
        abstainAmbiguousCount++;
      }
      if (obs.cruxEligible) {
        cruxEligible++;
        if (obs.cruxCompiled) {
          cruxCompiled++;
        } else {
          cruxBlocked++;
          const blocker = DARWIN_EXTRACTION_BLOCKER_CLASSES.includes(obs.primaryBlocker)
            ? obs.primaryBlocker
            : 'MISSING_ALGEBRAIC_POSTCONDITION';
          blockerBreakdown[blocker]++;
        }
      }
      if (obs.acquisitionCost > 0) {
        totalAcquisitionCost += obs.acquisitionCost;
      }
      if (obs.reuseSavings > 0) {
        totalReuseSavings += obs.reuseSavings;
        reuseObservations++;
      }
    }

    const zeroAiHitRate =
      totalObservations > 0 ? Number((zeroAiHits / totalObservations).toFixed(4)) : 0;
    const yieldRate = cruxEligible > 0 ? Number((cruxCompiled / cruxEligible).toFixed(4)) : 0;
    const yieldPct = cruxEligible > 0 ? Number(((cruxCompiled / cruxEligible) * 100).toFixed(2)) : 0;

    const meanSavingsPerReuse =
      reuseObservations > 0 ? Number((totalReuseSavings / reuseObservations).toFixed(2)) : 0;
    const rollingQStarBreakEven =
      totalAcquisitionCost > 0 && reuseObservations > 0 && meanSavingsPerReuse > 0
        ? Number((totalAcquisitionCost / meanSavingsPerReuse).toFixed(2))
        : null;

    return {
      schema: 'skimpcode.darwin-shadow-telemetry/v1',
      windowSize: safeWindowSize,
      totalObservations,
      zeroAiHits,
      zeroAiHitRate,
      semanticDomainHits,
      abstainAmbiguousWitnesses: {
        count: abstainAmbiguousCount,
        ringCapacity: safeWitnessRingCapacity,
        witnesses: witnessRing.map((w) => ({ ...w })),
      },
      cruxCompilationYield: {
        compiled: cruxCompiled,
        eligibleVerifiedRepairs: cruxEligible,
        blocked: cruxBlocked,
        yieldRate,
        yieldPct,
        blockerBreakdown,
      },
      rollingQStarBreakEven,
      qStarDetails: {
        totalAcquisitionCost: Number(totalAcquisitionCost.toFixed(2)),
        totalReuseSavings: Number(totalReuseSavings.toFixed(2)),
        reuseObservations,
        meanSavingsPerReuse,
      },
    };
  }

  function pushShadowObservationInternal({
    zeroAiHit = false,
    semanticDomain = null,
    semanticDomains = [],
    abstainedAmbiguous = false,
    witness = null,
    cruxEligible = false,
    cruxCompiled = false,
    primaryBlocker = null,
    acquisitionCost = 0,
    reuseSavings = 0,
    filePath = null,
    taskId = null,
  }) {
    const resolvedDomains = new Set();
    const candidates = [semanticDomain, ...(Array.isArray(semanticDomains) ? semanticDomains : [])];
    for (const d of candidates) {
      if (!d) continue;
      const mapped = FAMILY_TO_SEMANTIC_DOMAIN[d] ?? d;
      if (DARWIN_SEMANTIC_DOMAINS.includes(mapped)) {
        resolvedDomains.add(mapped);
      }
    }

    const entry = {
      recordedAt: new Date().toISOString(),
      taskId: taskId ?? null,
      filePath: filePath ?? null,
      zeroAiHit: Boolean(zeroAiHit),
      semanticDomains: [...resolvedDomains],
      abstainedAmbiguous: Boolean(abstainedAmbiguous || witness),
      cruxEligible: Boolean(cruxEligible),
      cruxCompiled: Boolean(cruxCompiled),
      primaryBlocker: primaryBlocker ?? null,
      acquisitionCost: Number.isFinite(Number(acquisitionCost)) && Number(acquisitionCost) > 0 ? Number(acquisitionCost) : 0,
      reuseSavings: Number.isFinite(Number(reuseSavings)) && Number(reuseSavings) > 0 ? Number(reuseSavings) : 0,
    };

    observationWindow.push(entry);
    while (observationWindow.length > safeWindowSize) {
      observationWindow.shift();
    }

    if (entry.abstainedAmbiguous) {
      const witnessRecord = {
        recordedAt: entry.recordedAt,
        taskId: witness?.taskId ?? entry.taskId,
        filePath: witness?.filePath ?? entry.filePath,
        domain: witness?.domain ?? entry.semanticDomains[0] ?? 'unknown',
        inputClass: witness?.inputClass ?? 'unspecified_edge_case',
        reason: witness?.reason ?? 'ABSTAIN_AMBIGUOUS',
        probeArgs: witness?.probeArgs ?? null,
        divergingOutputs: witness?.divergingOutputs ?? null,
      };
      witnessRing.push(witnessRecord);
      while (witnessRing.length > safeWitnessRingCapacity) {
        witnessRing.shift();
      }
    }
  }

  function getState() {
    const capList = [...capabilities.values()];
    const activeCount = capList.filter((c) => c.state === 'ACTIVE').length;
    const archivedCount = capList.filter((c) => c.state === 'ARCHIVED').length;
    const invalidatedCount = capList.filter((c) => c.state === 'INVALIDATED').length;
    const stateObj = {
      schema: 'skimpcode.darwin-shadow-state/v1',
      experimental: true,
      enabled,
      authorityNotice:
        'Experimental shadow mode ONLY. Default OFF. Autonomous production file writes, commits, and deployments are permanently prohibited.',
      sourceEvidence: 'workspace',
      verifiedPreviews,
      counts: {
        active: activeCount,
        archived: archivedCount,
        invalidated: invalidatedCount,
        totalRetained: capList.length,
      },
      reuseCounts: {
        totalReuses,
        history: historyReuses,
        composed: composedReuses,
        crossRepoReuses: 0,
        archiveRecoveries: 0,
      },
      acquiredCapabilities: capList.map(({ envSlice: _s, ...pub }) => ({ ...pub, watchedAxes: [...pub.watchedAxes] })),
      // A preview does not demonstrate an avoided model call or silent-error rate.
      verifiedSavings: { symbolicRepairs: 0, llmCallsAvoided: 0, tokensSaved: 0,
        tokenReductionPct: 0, wallMsSaved: 0, archiveRecoveries: 0 },
      confidenceBoundaries: {
        verifiedEvaluations: 0, observedSilentIncorrect: 0, clopperPearson95UpperFailureRatePct: 100,
        disclaimer: 'No independently graded trials. Clopper-Pearson failure bound unavailable.',
      },
      knowledgeInvalidations: invalidations.slice(-25),
      recentShadowPreviews: recentShadowPreviews.slice(-10),
      rollingTelemetry: computeRollingTelemetry(),
    };

    // Permanently hard-lock autonomousProductionChangesAuthorized to false on every state snapshot
    Object.defineProperty(stateObj, 'autonomousProductionChangesAuthorized', {
      value: false,
      writable: false,
      configurable: false,
      enumerable: true,
    });

    return stateObj;
  }

  function setEnabled(nextEnabled, opts = null) {
    if (
      (nextEnabled && typeof nextEnabled === 'object' && nextEnabled.autonomousProductionChangesAuthorized === true) ||
      (opts && typeof opts === 'object' && opts.autonomousProductionChangesAuthorized === true)
    ) {
      throw new Error('AUTONOMOUS_PRODUCTION_CHANGES_PROHIBITED');
    }
    const resolved =
      nextEnabled && typeof nextEnabled === 'object' ? Boolean(nextEnabled.enabled) : Boolean(nextEnabled);
    if (enabled !== resolved) epoch++;
    enabled = resolved;
    if (!enabled) {
      capabilities.clear();
      invalidations.length = recentShadowPreviews.length = observationWindow.length = witnessRing.length = 0;
      nextSkill = verifiedPreviews = totalReuses = historyReuses = composedReuses = 0;
    }
    return getState();
  }

  /**
   * Hard-locked guard: NEVER allows autonomous production modifications.
   */
  function applyToProduction() {
    return Object.freeze({
      ok: false,
      code: 'AUTONOMOUS_PRODUCTION_CHANGES_PROHIBITED',
      autonomousProductionChangesAuthorized: false,
      writtenToDisk: false,
      message: 'Darwin operates strictly in read-only shadow mode inside SkimpCode. Autonomous production edits are disabled.',
    });
  }

  /**
   * Zero-mutation rolling shadow observation recorder.
   * Strictly refuses with zero state mutation when `enabled === false`.
   */
  function recordShadowObservation(observation = {}) {
    if (observation && observation.autonomousProductionChangesAuthorized === true) {
      throw new Error('AUTONOMOUS_PRODUCTION_CHANGES_PROHIBITED');
    }
    if (!enabled) {
      return Object.freeze({
        ok: false,
        code: 'SHADOW_MODE_DISABLED',
        mutated: false,
        writtenToDisk: false,
        autonomousProductionChangesAuthorized: false,
        message: 'Darwin experimental shadow mode is OFF by default. Zero telemetry or store state was mutated.',
      });
    }

    const crux = observation.cruxCompilation ?? null;
    pushShadowObservationInternal({
      zeroAiHit:
        observation.zeroAiHit === true ||
        observation.symbolicHit === true ||
        observation.outcome === 'ZERO_AI_HIT',
      semanticDomain: observation.semanticDomain ?? observation.domain ?? null,
      semanticDomains: observation.semanticDomains ?? [],
      abstainedAmbiguous:
        observation.abstainedAmbiguous === true ||
        observation.verdict === 'ABSTAIN_AMBIGUOUS' ||
        Boolean(observation.witness),
      witness: observation.witness ?? null,
      cruxEligible: Boolean(crux?.eligible ?? observation.eligibleVerifiedRepair ?? false),
      cruxCompiled: Boolean(crux?.compiled ?? observation.compiled ?? false),
      primaryBlocker: crux?.primaryBlocker ?? observation.primaryBlocker ?? null,
      acquisitionCost: observation.acquisitionCost ?? observation.acquisitionCostTokens ?? 0,
      reuseSavings: observation.reuseSavings ?? observation.reuseSavingsTokens ?? 0,
      filePath: observation.filePath ?? null,
      taskId: observation.taskId ?? null,
    });

    return {
      ok: true,
      writtenToDisk: false,
      autonomousProductionChangesAuthorized: false,
      rollingTelemetry: computeRollingTelemetry(),
    };
  }

  /**
   * Simulates or applies a 6-axis ISLX environmental slice shift (e.g. dependency upgrade or contract shift),
   * quarantining affected skills while preserving unrelated healthy skills.
   * Refuses with zero capability store mutation when `enabled === false`.
   */
  function recordEnvironmentalSliceShift(nextSlicePartial, label = 'env_shift') {
    if (!enabled) {
      return {
        ok: false,
        code: 'SHADOW_MODE_DISABLED',
        mutated: false,
        autonomousProductionChangesAuthorized: false,
        quarantined: [],
        state: getState(),
      };
    }
    liveSlice = { ...liveSlice, ...nextSlicePartial };
    const quarantined = [];
    for (const cap of capabilities.values()) {
      if (cap.state === 'INVALIDATED') continue;
      const axis = axes.find(key => key === 'leaseExpiresAtMs'
        ? Math.min(cap.envSlice[key], liveSlice[key]) <= Date.now()
        : cap.envSlice[key] !== liveSlice[key]);
      if (axis) quarantined.push(invalidateSkill(cap.signature, axis, label));
    }
    if (quarantined.length) epoch++;
    return { ok: true, quarantined, state: getState() };
  }

  async function previewShadowRepair({ filePath } = {}) {
    const refuse = (code, witness) => ({ ok: false, code, writtenToDisk: false, mutated: false,
      autonomousProductionChangesAuthorized: false, ...(witness ? { witness } : {}) });
    if (!enabled) return refuse('SHADOW_MODE_DISABLED');
    if (!verifyRepair) return refuse('NO_WORKSPACE_VERIFIER');
    const start = epoch;
    const result = await verifyRepair({ filePath });
    if (start !== epoch || !enabled) return refuse('STALE');
    const changed = result.status === 'VERIFIED';
    const ambiguous = result.status === 'ABSTAIN_AMBIGUOUS';
    // Only the current request may see concrete arguments and results.
    pushShadowObservationInternal({
      zeroAiHit: changed && !result.ascension?.calls, filePath, semanticDomain: result.family, abstainedAmbiguous: ambiguous,
    });
    if (!changed) return refuse(result.status, result.witness);
    verifiedPreviews++;
    const { signature } = result;
    if (result.route === 'history' || result.ascension?.route === 'transfer') {
      historyReuses++;
      totalReuses++;
    } else if (signature) {
      const cap = capabilities.get(signature);
      if (cap?.state === 'ACTIVE' && (result.route === 'learned' || result.route === 'composed')) {
        cap.reuseCount++;
        if (result.route === 'composed') composedReuses++;
        totalReuses++;
      }
    }
    const preview = {
      ...result, previewId: 'shadow-' + verifiedPreviews, timestamp: new Date().toISOString(),
      filePath, changed, writtenToDisk: false, autonomousProductionChangesAuthorized: false,
    };
    // Do not retain source or probe values in the history.
    recentShadowPreviews.push({ previewId: preview.previewId, timestamp: preview.timestamp,
      filePath, tier: result.tier, route: result.route });
    if (recentShadowPreviews.length > 10) recentShadowPreviews.shift();
    return { ok: true, preview, state: getState() };
  }

  const handle = {
    getState,
    admitSkill,
    invalidateSkill,
    getRollingTelemetry: computeRollingTelemetry,
    setEnabled,
    applyToProduction,
    recordShadowObservation,
    recordEnvironmentalSliceShift,
    previewShadowRepair,
  };

  Object.defineProperty(handle, 'autonomousProductionChangesAuthorized', {
    value: false,
    writable: false,
    configurable: false,
    enumerable: true,
  });

  return Object.freeze(handle);
}
