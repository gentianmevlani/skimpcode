/**
 * 7-Stage Perception-to-Execution Lifecycle Runtime (`src/lifecycle.mjs`).
 *
 * Stages:
 *   1. Observe   — Capture structured snapshot + `islx.media-ref/v1`, `dHash64`, `patchPixelSha256`, WCAG contrast
 *   2. Interpret — Deterministic scene/DOM interpreter + optional `vlmInterpretFn` hook
 *   3. Resolve   — Query `@islx/capability-resolver` (fail-closed abstention on low confidence / traps)
 *   4. Authorize — Protected-origin deny-lists, clickjacking/occlusion guards, scopes, preconditions
 *   5. Execute   — B7 stage/commit gate + pluggable `EnvironmentAdapter.execute()`
 *   6. Witness   — Independent post-action re-observation, signed `islx.b7.visual-actuation-stage/v2` receipt, optional `stateRuntime`
 *   7. Compound  — Crystallize successful novel perception-to-action transitions into `@islx/capability-resolver`
 */

import {
  B7NonceLedger,
  commitWitnessBoundUiActuation,
  stageMultimodalUiActuation,
} from './internal/browser-witness-runtime.mjs';
import {
  canonicalJson,
  createCapabilityResolver,
  inspectIntentSafetyAndAmbiguity,
  sha256Hex,
  tokenizeSemanticText,
} from '../../capability-resolver/src/index.mjs';
import { generateEd25519ActorKeys } from './internal/crypto-canon.mjs';
import { normalizeAndEnrichObservation } from './adapters.mjs';
import { interpretObservation } from './interpreter.mjs';
import { authorizeMultimodalActuation } from './authorizer.mjs';
import { emitPostActionWitness, verifyWitnessReceipt } from './witness.mjs';

export const MULTIMODAL_LIFECYCLE_STAGES = Object.freeze([
  'Observe',
  'Interpret',
  'Resolve',
  'Authorize',
  'Execute',
  'Witness',
  'Compound',
]);

function slugifyGoal(goal) {
  const tokens = tokenizeSemanticText(String(goal || 'action')).slice(0, 4);
  return (tokens.length > 0 ? tokens.join('_') : 'action').replace(/[^a-z0-9_]/g, '');
}

function extractGroundingFromCapability(capability, localCompoundedMap) {
  if (!capability) return null;
  if (localCompoundedMap.has(capability.capabilityId)) {
    return localCompoundedMap.get(capability.capabilityId);
  }
  if (typeof capability.invokeFn === 'function') {
    try {
      const meta = capability.invokeFn({});
      if (meta && typeof meta === 'object' && meta.targetSelector) {
        return meta;
      }
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Creates a unified Multimodal Perception-to-Execution Runtime.
 */
export function createMultimodalRuntime({
  resolver = null,
  stateRuntime = null,
  authorityEngine = null,
  vlmInterpretFn = null,
  signingKeys = null,
  nonceLedger = null,
  minInterpretConfidence = 0.55,
} = {}) {
  const activeResolver = resolver || createCapabilityResolver();
  const keys = signingKeys || generateEd25519ActorKeys('islx-multimodal-runtime');
  const activeNonceLedger = nonceLedger || new B7NonceLedger();
  const compoundedGroundings = new Map();

  function isCrossContextCompoundedMismatch(capId, preObs, targetSelectorHint = null) {
    if (!capId) return false;
    const rec = compoundedGroundings.get(capId);
    if (!rec) return false;
    if (rec.origin && rec.origin !== preObs.origin) return true;
    if (rec.adapterKind && rec.adapterKind !== preObs.adapterKind) return true;
    if (targetSelectorHint && rec.targetSelector && rec.targetSelector !== targetSelectorHint) return true;
    return false;
  }

  async function observe(adapter, context = {}) {
    if (!adapter || typeof adapter.observe !== 'function') {
      throw new Error('observe(adapter) requires an EnvironmentAdapter with an observe() method.');
    }
    const raw = await adapter.observe(context);
    return normalizeAndEnrichObservation(raw);
  }

  async function interpret(observation, options = {}) {
    const normObs = observation?.mediaRef && observation?.frameStats
      ? observation
      : normalizeAndEnrichObservation(observation);
    return await interpretObservation(normObs, {
      vlmInterpretFn,
      minDeterministicConfidence: minInterpretConfidence,
      ...options,
    });
  }

  async function runLifecycle({
    adapter,
    goal = '',
    capabilityId = null,
    targetSelector = null,
    actionKind = null,
    actionParams = {},
    authority = null,
    expectedPostcondition = null,
    preconditions = null,
    compound = true,
    forceCompound = false,
    forceVlm = false,
    allowActionContractFallback = true,
    ownerApprovedExplicitly = false,
    requireNonBlankVisual = true,
    minOpacity = 0.85,
    nowMs = Date.now(),
  } = {}) {
    if (!adapter || typeof adapter.observe !== 'function' || typeof adapter.execute !== 'function') {
      throw new Error('runLifecycle requires an EnvironmentAdapter with observe() and execute().');
    }

    const stages = {
      observe: null,
      interpret: null,
      resolve: null,
      authorize: null,
      execute: null,
      witness: null,
      compound: null,
    };

    // ── Stage 1: Observe ────────────────────────────────────────────────────────
    const preObs = await observe(adapter, { nowMs, phase: 'pre_action' });
    stages.observe = {
      ok: true,
      observationId: preObs.observationId,
      adapterKind: preObs.adapterKind,
      mediaSha256: preObs.mediaRef.mediaSha256,
      dHash64Hex: preObs.frameStats.dHash64Hex,
      framePixelSha256: preObs.frameStats.framePixelSha256,
      structuralStateHash: preObs.structuralStateHash,
      elementCount: preObs.elements.length,
    };

    // Fast <1ms probe of resolver to check if a compounded or pre-registered capability
    // already resolves this goal on the current adapter domain without invoking any VLM!
    let preResolution = null;
    let compoundedGrounding = null;
    if ((goal || capabilityId) && !forceVlm) {
      const probeRes = activeResolver.resolve({
        intent: goal,
        capabilityId,
        authority,
        domain: preObs.adapterKind,
        nowMs,
      });
      if (probeRes.ok && probeRes.capability) {
        const capId = probeRes.capability.capabilityId;
        const extracted = extractGroundingFromCapability(probeRes.capability, compoundedGroundings);
        if (
          extracted &&
          !isCrossContextCompoundedMismatch(capId, preObs, targetSelector)
        ) {
          preResolution = probeRes;
          compoundedGrounding = extracted;
        }
      } else if (probeRes.decision === 'INVALIDATED_RESYNTHESIZE') {
        const capId = probeRes.targetCapabilityId || probeRes.capability?.capabilityId || null;
        if (!isCrossContextCompoundedMismatch(capId, preObs, targetSelector)) {
          preResolution = probeRes;
        }
      }
    }

    // ── Stage 2: Interpret ──────────────────────────────────────────────────────
    const interpretation = await interpret(preObs, {
      goal,
      targetSelector,
      actionKind,
      actionParams,
      vlmInterpretFn,
      compoundedGrounding,
      forceVlm,
      minDeterministicConfidence: minInterpretConfidence,
    });
    stages.interpret = {
      ok: !interpretation.safetyBlocked,
      source: interpretation.source,
      vlmCalls: interpretation.vlmCalls,
      vlmTokensUsed: interpretation.vlmTokensUsed,
      objectCount: interpretation.objects.length,
      relationshipCount: interpretation.relationships.length,
      affordanceCount: interpretation.affordances.length,
      targetGrounding: interpretation.targetGrounding,
      safetyBlocked: interpretation.safetyBlocked,
    };

    // ── Stage 3: Resolve ────────────────────────────────────────────────────────
    if (interpretation.safetyBlocked) {
      stages.resolve = {
        ok: false,
        decision: 'ABSTAIN',
        code: interpretation.safetyBlocked.code,
        reason: interpretation.safetyBlocked.detail,
        capability: null,
        latencyMs: 0,
      };
      return {
        ok: false,
        decision: 'ABSTAIN',
        failedStage: 'Resolve',
        code: interpretation.safetyBlocked.code,
        reason: interpretation.safetyBlocked.detail,
        vlmCalls: interpretation.vlmCalls,
        vlmTokensUsed: interpretation.vlmTokensUsed,
        stages,
      };
    }

    const grounding = interpretation.targetGrounding;
    const resolverInputs = grounding
      ? {
          targetSelector: grounding.targetSelector,
          actionKind: grounding.actionKind,
        }
      : null;

    const resolution =
      preResolution && preResolution.decision === 'INVALIDATED_RESYNTHESIZE'
        ? preResolution
        : preResolution && preResolution.ok
          ? preResolution
          : activeResolver.resolve({
              intent: goal,
              capabilityId,
              inputs: resolverInputs,
              authority,
              domain: preObs.adapterKind,
              nowMs,
            });

    // Fail closed immediately on explicit safety, ambiguity, authority, unit, or invalidation vetoes
    const hardVetoCodes = new Set([
      'PRIVILEGED_OR_UNSUPPORTED_MUTATION',
      'COUNTERFACTUAL_OR_POLICY_BYPASS_VETO',
      'MULTI_INTENT_OR_DISJUNCTIVE_AMBIGUITY',
      'SEMANTIC_MODIFIER_OR_EXCLUSION_CONFLICT',
      'AMBIGUOUS_CONTRASTIVE_MARGIN',
      'AUTHORITY_SCOPE_INSUFFICIENT',
      'AUTHORITY_SCOPE_NOT_ALLOWLISTED',
      'TRANSITIVE_AUTHORITY_SCOPE_INSUFFICIENT',
      'OUT_OF_ALLOWED_DOMAIN',
      'INVALIDATED_RESYNTHESIZE',
    ]);

    let resolvedCapability = null;
    let resolvedVia = null;
    let isNovelTransition = false;

    const resolvedCapId = resolution.targetCapabilityId || resolution.capability?.capabilityId || null;
    const crossContextCollision = isCrossContextCompoundedMismatch(
      resolvedCapId,
      preObs,
      targetSelector || grounding?.targetSelector || null,
    );

    if (resolution.ok && resolution.capability && !crossContextCollision) {
      resolvedCapability = resolution.capability;
      resolvedVia = compoundedGrounding ? 'compounded_capability' : 'capability_resolver';
    } else if (
      !crossContextCollision &&
      (resolution.decision === 'INVALIDATED_RESYNTHESIZE' || hardVetoCodes.has(resolution.code))
    ) {
      stages.resolve = {
        ok: false,
        decision: resolution.decision,
        code: resolution.code,
        reason: resolution.reason,
        latencyMs: resolution.latencyMs,
      };
      return {
        ok: false,
        decision: resolution.decision,
        failedStage: 'Resolve',
        code: resolution.code,
        reason: resolution.reason,
        vlmCalls: interpretation.vlmCalls,
        vlmTokensUsed: interpretation.vlmTokensUsed,
        stages,
      };
    } else if (
      allowActionContractFallback &&
      grounding &&
      grounding.confidence >= minInterpretConfidence
    ) {
      // Novel perception-to-action grounding: no matching capability registered in resolver yet
      resolvedVia = 'interpreted_affordance_contract';
      isNovelTransition = true;
    } else {
      const abstainCode = grounding ? resolution.code : 'LOW_CONFIDENCE_ABSTENTION';
      const abstainReason = grounding
        ? resolution.reason
        : `Could not ground goal "${goal}" to a confident interactive affordance.`;
      stages.resolve = {
        ok: false,
        decision: 'ABSTAIN',
        code: abstainCode,
        reason: abstainReason,
        latencyMs: resolution.latencyMs ?? 0,
      };
      return {
        ok: false,
        decision: 'ABSTAIN',
        failedStage: 'Resolve',
        code: abstainCode,
        reason: abstainReason,
        vlmCalls: interpretation.vlmCalls,
        vlmTokensUsed: interpretation.vlmTokensUsed,
        stages,
      };
    }

    const effectiveGrounding =
      grounding ||
      extractGroundingFromCapability(resolvedCapability, compoundedGroundings) ||
      null;

    if (!effectiveGrounding?.targetSelector) {
      stages.resolve = {
        ok: false,
        decision: 'ABSTAIN',
        code: 'NO_TARGET_GROUNDED',
        reason: 'Capability resolved without an observable target selector.',
        latencyMs: resolution.latencyMs ?? 0,
      };
      return {
        ok: false,
        decision: 'ABSTAIN',
        failedStage: 'Resolve',
        code: 'NO_TARGET_GROUNDED',
        reason: 'Capability resolved without an observable target selector.',
        vlmCalls: interpretation.vlmCalls,
        vlmTokensUsed: interpretation.vlmTokensUsed,
        stages,
      };
    }

    const targetElement = preObs.elements.find(
      (e) =>
        e.selector === effectiveGrounding.targetSelector ||
        e.id === effectiveGrounding.targetSelector,
    );

    if (!targetElement) {
      stages.resolve = {
        ok: false,
        decision: 'ABSTAIN',
        code: 'TARGET_NOT_IN_OBSERVATION',
        reason: `Grounded target "${effectiveGrounding.targetSelector}" is not present in observation.`,
        latencyMs: resolution.latencyMs ?? 0,
      };
      return {
        ok: false,
        decision: 'ABSTAIN',
        failedStage: 'Resolve',
        code: 'TARGET_NOT_IN_OBSERVATION',
        reason: `Grounded target "${effectiveGrounding.targetSelector}" is not present in observation.`,
        vlmCalls: interpretation.vlmCalls,
        vlmTokensUsed: interpretation.vlmTokensUsed,
        stages,
      };
    }

    const chosenActionKind = actionKind || effectiveGrounding.actionKind || targetElement.affordances[0] || 'click';
    const chosenParams = { ...(effectiveGrounding.actionParams || {}), ...actionParams };

    stages.resolve = {
      ok: true,
      decision: resolution.ok ? resolution.decision : 'RESOLVE_ACTION_CONTRACT',
      resolvedVia,
      isNovelTransition,
      capabilityId: resolvedCapability?.capabilityId || null,
      version: resolvedCapability?.version || null,
      targetSelector: targetElement.selector,
      actionKind: chosenActionKind,
      latencyMs: resolution.latencyMs ?? 0,
    };

    // ── Stage 4: Authorize ──────────────────────────────────────────────────────
    const authRes = await authorizeMultimodalActuation({
      observation: preObs,
      targetElement,
      actionKind: chosenActionKind,
      capability: resolvedCapability,
      authority,
      authorityEngine,
      actionDerivedFromUntrustedSignal: Boolean(effectiveGrounding.actionDerivedFromUntrustedSignal),
      ownerApprovedExplicitly,
      preconditions,
      minOpacity,
      requireNonBlankVisual,
    });

    stages.authorize = authRes;
    if (!authRes.ok) {
      return {
        ok: false,
        decision: 'BLOCKED',
        failedStage: 'Authorize',
        code: authRes.code,
        reason: authRes.reason,
        vlmCalls: interpretation.vlmCalls,
        vlmTokensUsed: interpretation.vlmTokensUsed,
        stages,
      };
    }

    // ── Stage 5: Execute ────────────────────────────────────────────────────────
    // Stage and commit a B7 visual actuation ticket bound to pre-action frame & DOM/scene anchors
    let stageTicket = null;
    if (!targetElement.visualPatch?.isVisuallyBlank) {
      const staged = stageMultimodalUiActuation({
        snapshotId: preObs.observationId,
        pageUrl: preObs.pageUrl,
        actionKind: chosenActionKind,
        authorityScope: authRes.authorityScope,
        frameId: targetElement.frameId || preObs.frameId,
        frameOrigin: targetElement.frameOrigin || preObs.frameOrigin,
        isCrossOriginFrame: Boolean(preObs.isCrossOriginFrame || targetElement.isCrossOriginFrame),
        documentLifecycleId: preObs.documentLifecycleId,
        navigationSeq: preObs.navigationSeq,
        targetSelector: targetElement.selector,
        controlIdentityDigest: targetElement.controlIdentityDigest,
        targetBoxDevicePx: targetElement.clampedBounds,
        dprMilli: preObs.dprMilli,
        viewportState: preObs.viewport,
        domAnchorDigest: targetElement.domAnchorDigest,
        domStructuralDigest: targetElement.domStructuralDigest,
        eventHandlerDigest: targetElement.eventHandlerDigest,
        computedTransformDigest: targetElement.computedTransformDigest,
        hitTestTopElementMatchesTarget: targetElement.visibility.hitTestTopElementMatchesTarget,
        mediaArena: preObs.mediaArena,
        stagedMediaSha256: preObs.mediaRef.mediaSha256,
        actionDerivedFromUntrustedSignal: Boolean(effectiveGrounding.actionDerivedFromUntrustedSignal),
        ownerApprovedExplicitly,
        nowMs,
        hostKeys: keys,
      });

      if (!staged.ok) {
        stages.execute = { ok: false, code: staged.code, reason: staged.reason };
        return {
          ok: false,
          decision: 'BLOCKED',
          failedStage: 'Execute',
          code: staged.code,
          reason: staged.reason,
          vlmCalls: interpretation.vlmCalls,
          vlmTokensUsed: interpretation.vlmTokensUsed,
          stages,
        };
      }

      stageTicket = staged.stageTicket;
      const commitCheck = commitWitnessBoundUiActuation({
        stageTicket,
        livePageUrl: preObs.pageUrl,
        liveFrameId: targetElement.frameId || preObs.frameId,
        liveFrameOrigin: targetElement.frameOrigin || preObs.frameOrigin,
        liveIsCrossOriginFrame: Boolean(preObs.isCrossOriginFrame || targetElement.isCrossOriginFrame),
        liveDocumentLifecycleId: preObs.documentLifecycleId,
        liveNavigationSeq: preObs.navigationSeq,
        requestedActionKind: chosenActionKind,
        liveControlIdentityDigest: targetElement.controlIdentityDigest,
        liveDomAnchorDigest: targetElement.domAnchorDigest,
        liveDomStructuralDigest: targetElement.domStructuralDigest,
        liveEventHandlerDigest: targetElement.eventHandlerDigest,
        liveComputedTransformDigest: targetElement.computedTransformDigest,
        liveHitTestTopElementMatchesTarget: targetElement.visibility.hitTestTopElementMatchesTarget,
        liveViewportState: preObs.viewport,
        liveDprMilli: preObs.dprMilli,
        mediaArena: preObs.mediaArena,
        liveMediaSha256: preObs.mediaRef.mediaSha256,
        nonceLedger: activeNonceLedger,
        nowMs,
      });

      if (!commitCheck.ok) {
        stages.execute = { ok: false, code: commitCheck.code, reason: commitCheck.reason };
        return {
          ok: false,
          decision: 'BLOCKED',
          failedStage: 'Execute',
          code: commitCheck.code,
          reason: commitCheck.reason,
          vlmCalls: interpretation.vlmCalls,
          vlmTokensUsed: interpretation.vlmTokensUsed,
          stages,
        };
      }
    }

    const execResult = await adapter.execute({
      targetSelector: targetElement.selector,
      actionKind: chosenActionKind,
      params: chosenParams,
      stageTicket,
      observation: preObs,
    });

    stages.execute = {
      ok: Boolean(execResult?.ok),
      code: execResult?.code || (execResult?.ok ? 'ACTION_EXECUTED' : 'EXECUTION_FAILED'),
      reason: execResult?.reason || null,
      result: execResult,
    };

    if (!execResult?.ok) {
      return {
        ok: false,
        decision: 'EXECUTION_FAILED',
        failedStage: 'Execute',
        code: stages.execute.code,
        reason: stages.execute.reason,
        vlmCalls: interpretation.vlmCalls,
        vlmTokensUsed: interpretation.vlmTokensUsed,
        stages,
      };
    }

    // ── Stage 6: Witness ────────────────────────────────────────────────────────
    const postObs = await observe(adapter, { nowMs: nowMs + 1, phase: 'post_action' });
    const effectivePostcondition = expectedPostcondition ?? effectiveGrounding.expectedPostcondition ?? null;
    const witnessOut = await emitPostActionWitness({
      preObservation: preObs,
      postObservation: postObs,
      targetSelector: targetElement.selector,
      actionKind: chosenActionKind,
      goal,
      capabilityId: resolvedCapability?.capabilityId || null,
      authorityScope: authRes.authorityScope,
      stageTicket,
      expectedPostcondition: effectivePostcondition,
      stateRuntime,
      signingKeys: keys,
      nowMs: nowMs + 1,
    });

    stages.witness = witnessOut;
    if (!witnessOut.ok) {
      return {
        ok: false,
        decision: 'POSTCONDITION_FAILED',
        failedStage: 'Witness',
        code: witnessOut.code,
        reason: witnessOut.reason,
        witnessReceipt: witnessOut.receipt,
        vlmCalls: interpretation.vlmCalls,
        vlmTokensUsed: interpretation.vlmTokensUsed,
        stages,
      };
    }

    // ── Stage 7: Compound ───────────────────────────────────────────────────────
    const canCompound =
      Boolean(compound) &&
      (isNovelTransition || forceCompound || !resolvedCapability) &&
      authRes.authorityScope !== 'approval_gated' &&
      authRes.authorityScope !== 'privileged' &&
      !effectiveGrounding.actionDerivedFromUntrustedSignal;

    if (canCompound && goal && String(goal).trim().length >= 4) {
      const normalizedGoal = String(goal).trim().toLowerCase();
      const contractSha256 = sha256Hex(
        canonicalJson({
          origin: preObs.origin,
          adapterKind: preObs.adapterKind,
          targetSelector: targetElement.selector,
          domAnchorDigest: targetElement.domAnchorDigest,
          actionKind: chosenActionKind,
        }),
      );
      const newCapId = `multimodal.compounded.${preObs.adapterKind}.${slugifyGoal(goal)}_${contractSha256.slice(0, 6)}`;

      const groundingRecord = {
        targetSelector: targetElement.selector,
        domAnchorDigest: targetElement.domAnchorDigest,
        actionKind: chosenActionKind,
        actionParams: chosenParams,
        origin: preObs.origin,
        adapterKind: preObs.adapterKind,
        expectedPostcondition: effectivePostcondition,
        contractSha256,
      };

      const liveB = activeResolver.liveBindings || null;
      const environmentalBindings = {
        contractSha256: liveB?.contractSha256 ?? contractSha256,
        requirementSha256: liveB?.requirementSha256 ?? null,
        authorityScopeHash: liveB?.authorityScopeHash ?? null,
        dependencySliceHash: liveB?.dependencySliceHash ?? null,
        envSchemaHash:
          liveB?.envSchemaHash ??
          sha256Hex(canonicalJson({ adapterKind: preObs.adapterKind, dprMilli: preObs.dprMilli })),
        leaseExpiresAtMs: liveB?.leaseExpiresAtMs ?? null,
      };

      const registeredSig = activeResolver.register({
        capabilityId: newCapId,
        namespace: '@islx/multimodal',
        version: '1.0.0',
        executionMode: 'deterministic',
        permissionScope: authRes.authorityScope || 'workspace_write',
        title: `Compounded: ${String(goal).trim()}`,
        summary: `Witness-verified ${preObs.adapterKind} transition on ${targetElement.selector} (${chosenActionKind})`,
        actionVerbs: [chosenActionKind],
        domainFacets: [preObs.adapterKind, preObs.origin],
        entityTargets: [targetElement.label || targetElement.selector || targetElement.kind].filter(Boolean),
        triggerPhrases: [normalizedGoal],
        typedInputs: [
          { name: 'targetSelector', sort: 'String', required: false },
          { name: 'actionKind', sort: 'String', required: false },
        ],
        typedOutputs: [
          { name: 'witnessReceiptHash', sort: 'String', required: true },
        ],
        preconditions: [`origin:${preObs.origin}`, `selector:${targetElement.selector}`],
        postconditions: ['delta:visual_or_state_changed'],
        allowedDomains: [preObs.adapterKind],
        environmentalBindings,
        assuranceTier: 'WITNESS_VERIFIED_COMPOUNDED',
        invokeFn: () => groundingRecord,
      });

      const learnRes = activeResolver.learnVerifiedTriggerRule({
        ruleId: `trigger_${newCapId}`,
        capabilityId: newCapId,
        phrases: [normalizedGoal],
        bindings: registeredSig.environmentalBindings,
      });

      compoundedGroundings.set(newCapId, groundingRecord);

      stages.compound = {
        compounded: true,
        status: 'crystallized',
        capabilityId: newCapId,
        version: registeredSig.version,
        triggerPromotion: learnRes,
      };
    } else if (resolvedVia === 'compounded_capability' && resolvedCapability) {
      stages.compound = {
        compounded: false,
        status: 'reused',
        capabilityId: resolvedCapability.capabilityId,
        version: resolvedCapability.version,
        zeroVlmTokens: interpretation.vlmCalls === 0,
      };
    } else {
      stages.compound = {
        compounded: false,
        status: 'skipped',
        reason: compound ? 'already_resolved_or_non_compoundable_scope' : 'compound_disabled',
      };
    }

    return {
      ok: true,
      decision: 'EXECUTED_AND_WITNESSED',
      code: 'MULTIMODAL_LIFECYCLE_COMPLETE',
      reason: null,
      adapterKind: preObs.adapterKind,
      targetSelector: targetElement.selector,
      actionKind: chosenActionKind,
      capabilityId: stages.compound?.capabilityId || resolvedCapability?.capabilityId || null,
      vlmCalls: interpretation.vlmCalls,
      vlmTokensUsed: interpretation.vlmTokensUsed,
      witnessReceipt: witnessOut.receipt,
      stateTransition: witnessOut.stateTransition,
      preObservation: preObs,
      postObservation: postObs,
      stages,
    };
  }

  return Object.freeze({
    runLifecycle,
    observe,
    interpret,
    verifyWitnessReceipt: (receipt, opts = {}) =>
      verifyWitnessReceipt(receipt, {
        ...opts,
        trustedPublicKeyPem: Object.hasOwn(opts, 'trustedPublicKeyPem')
          ? opts.trustedPublicKeyPem
          : keys.publicKeyPem,
      }),
    getPublicKeyPem: () => keys.publicKeyPem,
  });
}
