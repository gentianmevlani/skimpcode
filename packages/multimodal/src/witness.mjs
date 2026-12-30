/**
 * Stage 6: Independent Post-Action Witness & Cryptographic Receipt Verification (`src/witness.mjs`).
 *
 * Independently re-observes the post-action environment, verifies visual & structural
 * postcondition deltas (explicitly pairing `patchPixelSha256` + `structuralStateHash`,
 * never claiming `dHash64` alone is cryptographic proof), emits a signed
 * `islx.b7.visual-actuation-stage/v2` witness receipt, and optionally records the
 * state transition into `stateRuntime`.
 */

import {
  VISUAL_WITNESS_DOMAIN,
  VISUAL_WITNESS_STAGE_SCHEMA,
  hammingDistance64,
} from './internal/browser-witness-runtime.mjs';
import {
  canonicalJson,
  generateEd25519ActorKeys,
  sha256Hex,
  signDomainDigest,
  verifyDomainDigest,
} from './internal/crypto-canon.mjs';

function evaluateExpectedPostcondition({
  expectedPostcondition,
  preObs,
  postObs,
  preTarget,
  postTarget,
  deltaSummary,
}) {
  const checks = [];

  if (typeof expectedPostcondition === 'function') {
    const res = expectedPostcondition({
      preObservation: preObs,
      postObservation: postObs,
      preTarget,
      postTarget,
      delta: deltaSummary,
    });
    const ok = res === true || Boolean(res && res.ok !== false && res !== false);
    checks.push({
      name: 'custom_postcondition_fn',
      passed: ok,
      detail: typeof res === 'object' && res?.reason ? res.reason : ok ? 'passed' : 'returned false',
    });
    return { verified: ok, checks };
  }

  const spec = expectedPostcondition && typeof expectedPostcondition === 'object' ? expectedPostcondition : {};
  const requireAnyDelta = spec.requireAnyDelta !== false;
  const requireVisualDelta = Boolean(spec.requireVisualDelta);
  const requireStateDelta = Boolean(spec.requireStateDelta);

  if (requireAnyDelta) {
    const anyDelta = deltaSummary.visualPixelChanged || deltaSummary.structuralStateChanged;
    checks.push({
      name: 'observable_post_action_delta',
      passed: anyDelta,
      detail: anyDelta
        ? 'Verified visual pixel or structural state delta after actuation.'
        : 'No visual pixel or structural state change observed after actuation.',
    });
  }

  if (requireVisualDelta) {
    checks.push({
      name: 'visual_pixel_delta',
      passed: deltaSummary.visualPixelChanged,
      detail: deltaSummary.visualPixelChanged
        ? 'patchPixelSha256 / framePixelSha256 changed.'
        : 'Expected visual pixel change was not observed.',
    });
  }

  if (requireStateDelta) {
    checks.push({
      name: 'structural_state_delta',
      passed: deltaSummary.structuralStateChanged,
      detail: deltaSummary.structuralStateChanged
        ? 'structuralStateHash changed.'
        : 'Expected structural state hash change was not observed.',
    });
  }

  if (spec.targetState && typeof spec.targetState === 'object') {
    for (const [k, expectedVal] of Object.entries(spec.targetState)) {
      const actualVal = postTarget?.state?.[k];
      const passed = canonicalJson(actualVal) === canonicalJson(expectedVal);
      checks.push({
        name: `target_state.${k}`,
        passed,
        detail: passed
          ? `state.${k} === ${JSON.stringify(expectedVal)}`
          : `Expected state.${k}=${JSON.stringify(expectedVal)}, got ${JSON.stringify(actualVal)}`,
      });
    }
  }

  if (spec.targetTransformChanged) {
    const changed = canonicalJson(preTarget?.spatial3d || null) !== canonicalJson(postTarget?.spatial3d || null);
    checks.push({
      name: 'spatial_transform_changed',
      passed: changed,
      detail: changed ? '3D spatial transform updated.' : '3D spatial transform unchanged.',
    });
  }

  if (Number.isFinite(spec.minDHashHamming)) {
    const passed = deltaSummary.dHashHammingBits >= spec.minDHashHamming;
    checks.push({
      name: 'min_dhash_hamming_bits',
      passed,
      detail: `dHashHammingBits=${deltaSummary.dHashHammingBits} (min=${spec.minDHashHamming})`,
    });
  }

  const verified = checks.length > 0 && checks.every((c) => c.passed);
  return { verified, checks };
}

async function recordIntoStateRuntime({
  stateRuntime,
  preObs,
  postObs,
  preTarget,
  postTarget,
  targetSelector,
  actionKind,
  goal,
  capabilityId,
  authorityScope,
  receiptHash,
  actor = 'multimodal-runtime',
}) {
  if (!stateRuntime) return null;

  const entityType = preObs.adapterKind === 'spatial_3d' ? 'spatial_entity' : 'ui_control';
  const entityId = String(targetSelector);

  if (typeof stateRuntime.applyTransition === 'function') {
    if (typeof stateRuntime.getEntity === 'function' && typeof stateRuntime.upsertEntity === 'function') {
      const existing = stateRuntime.getEntity(entityType, entityId);
      if (!existing) {
        stateRuntime.upsertEntity({
          entityType,
          entityId,
          state: {
            selector: entityId,
            label: preTarget?.label || '',
            kind: preTarget?.kind || 'element',
            state: preTarget?.state || {},
            spatial3d: preTarget?.spatial3d || null,
            structuralStateHash: preObs.structuralStateHash,
            patchPixelSha256: preTarget?.visualPatch?.patchPixelSha256 || preObs.frameStats.framePixelSha256,
          },
          actor,
          assuranceTier: 'WITNESS_VERIFIED',
        });
      }
    }

    const txRes = await stateRuntime.applyTransition({
      transitionType: 'multimodal.actuation',
      actor,
      authorityScope: authorityScope || 'workspace_write',
      assuranceTier: 'WITNESS_VERIFIED',
      targets: [{ entityType, entityId }],
      mutateFn: (_draft, ctx) => {
        const nextEntityState = {
          selector: entityId,
          label: postTarget?.label || preTarget?.label || '',
          kind: postTarget?.kind || preTarget?.kind || 'element',
          state: postTarget?.state || {},
          spatial3d: postTarget?.spatial3d || null,
          structuralStateHash: postObs.structuralStateHash,
          patchPixelSha256: postTarget?.visualPatch?.patchPixelSha256 || postObs.frameStats.framePixelSha256,
          lastAction: actionKind,
        };
        if (ctx && typeof ctx.setState === 'function') {
          ctx.setState(entityType, entityId, nextEntityState);
          return undefined;
        }
        return {
          [`${entityType}:${entityId}`]: nextEntityState,
          [entityId]: nextEntityState,
        };
      },
      metadata: {
        goal,
        capabilityId,
        adapterKind: preObs.adapterKind,
        witnessReceiptHash: receiptHash,
        preStructuralStateHash: preObs.structuralStateHash,
        postStructuralStateHash: postObs.structuralStateHash,
      },
    });
    return txRes;
  }

  if (typeof stateRuntime.recordTransition === 'function') {
    return await stateRuntime.recordTransition({
      transitionType: 'multimodal.actuation',
      entityType,
      entityId,
      preState: preTarget?.state || null,
      postState: postTarget?.state || null,
      witnessReceiptHash: receiptHash,
    });
  }

  return null;
}

/**
 * Stage 6: Emits a signed `islx.b7.visual-actuation-stage/v2` post-action witness receipt
 * and optionally persists the verified state transition into `stateRuntime`.
 */
export async function emitPostActionWitness({
  preObservation,
  postObservation,
  targetSelector,
  actionKind,
  goal,
  capabilityId = null,
  authorityScope = 'workspace_write',
  stageTicket,
  expectedPostcondition = null,
  stateRuntime = null,
  signingKeys = null,
  nowMs = Date.now(),
} = {}) {
  const preTarget =
    preObservation.elements.find((e) => e.selector === targetSelector || e.id === targetSelector) || null;
  const postTarget =
    postObservation.elements.find((e) => e.selector === targetSelector || e.id === targetSelector) || null;

  const prePatchSha = preTarget?.visualPatch?.patchPixelSha256 || preObservation.frameStats.framePixelSha256;
  const postPatchSha = postTarget?.visualPatch?.patchPixelSha256 || postObservation.frameStats.framePixelSha256;
  const preDHash = preTarget?.visualPatch?.dHash64Hex || preObservation.frameStats.dHash64Hex;
  const postDHash = postTarget?.visualPatch?.dHash64Hex || postObservation.frameStats.dHash64Hex;
  const preLumaHist = preTarget?.visualPatch?.lumaHistogramDigest || preObservation.frameStats.lumaHistogramDigest;
  const postLumaHist = postTarget?.visualPatch?.lumaHistogramDigest || postObservation.frameStats.lumaHistogramDigest;

  const patchPixelChanged = prePatchSha !== postPatchSha;
  const framePixelChanged =
    preObservation.frameStats.framePixelSha256 !== postObservation.frameStats.framePixelSha256;
  const visualPixelChanged = patchPixelChanged || framePixelChanged;
  const structuralStateChanged =
    preObservation.structuralStateHash !== postObservation.structuralStateHash;
  const dHashHammingBits = hammingDistance64(preDHash, postDHash);

  const deltaSummary = {
    visualPixelChanged,
    patchPixelChanged,
    framePixelChanged,
    structuralStateChanged,
    dHashHammingBits,
  };

  const postEval = evaluateExpectedPostcondition({
    expectedPostcondition,
    preObs: preObservation,
    postObs: postObservation,
    preTarget,
    postTarget,
    deltaSummary,
  });

  const keys = signingKeys || generateEd25519ActorKeys('islx-multimodal-witness');
  const payload = {
    schema: VISUAL_WITNESS_STAGE_SCHEMA,
    receiptKind: 'multimodal-post-action-witness',
    proofModel: {
      perceptualHashIsCryptographicProof: false,
      cryptographicBindings: [
        'patchPixelSha256',
        'framePixelSha256',
        'lumaHistogramDigest',
        'structuralStateHash',
      ],
      perceptualFeatures: ['dHash64'],
    },
    stageTicketHash: stageTicket?.stageHash || null,
    nonce: stageTicket?.payload?.nonce || null,
    issuedAtMs: Math.trunc(nowMs),
    adapterKind: postObservation.adapterKind,
    goal: String(goal || ''),
    capabilityId: capabilityId ? String(capabilityId) : null,
    actionKind: String(actionKind),
    targetSelector: String(targetSelector),
    origin: postObservation.origin,
    pageUrl: postObservation.pageUrl,
    pre: {
      observationId: preObservation.observationId,
      mediaSha256: preObservation.mediaRef.mediaSha256,
      framePixelSha256: preObservation.frameStats.framePixelSha256,
      patchPixelSha256: prePatchSha,
      patchDHash64: preDHash,
      lumaHistogramDigest: preLumaHist,
      structuralStateHash: preObservation.structuralStateHash,
      wcagContrastMilli: preTarget?.wcagContrastMilli ?? preObservation.frameStats.peakContrastMilli,
    },
    post: {
      observationId: postObservation.observationId,
      mediaSha256: postObservation.mediaRef.mediaSha256,
      framePixelSha256: postObservation.frameStats.framePixelSha256,
      patchPixelSha256: postPatchSha,
      patchDHash64: postDHash,
      lumaHistogramDigest: postLumaHist,
      structuralStateHash: postObservation.structuralStateHash,
      wcagContrastMilli: postTarget?.wcagContrastMilli ?? postObservation.frameStats.peakContrastMilli,
    },
    delta: {
      ...deltaSummary,
      postconditionVerified: postEval.verified,
      postconditionChecks: postEval.checks,
    },
  };

  const receiptHash = sha256Hex(canonicalJson(payload));
  const signature = signDomainDigest(VISUAL_WITNESS_DOMAIN, receiptHash, keys.privateKeyPem, keys.publicKeyPem);

  const stateTransition = postEval.verified
    ? await recordIntoStateRuntime({
        stateRuntime,
        preObs: preObservation,
        postObs: postObservation,
        preTarget,
        postTarget,
        targetSelector,
        actionKind,
        goal,
        capabilityId,
        authorityScope,
        receiptHash,
      })
    : null;

  const receipt = Object.freeze({
    payload,
    receiptHash,
    hostPublicKeyPem: keys.publicKeyPem,
    signature,
  });

  return {
    ok: postEval.verified,
    code: postEval.verified ? 'WITNESS_POSTCONDITION_VERIFIED' : 'WITNESS_POSTCONDITION_FAILED',
    reason: postEval.verified
      ? null
      : postEval.checks.filter((c) => !c.passed).map((c) => c.detail).join('; '),
    receipt,
    stateTransition,
  };
}

/**
 * Cryptographically verifies a signed `islx.b7.visual-actuation-stage/v2` witness receipt.
 */
export function verifyWitnessReceipt(
  receipt,
  { trustedPublicKeyPem = null, requirePostconditionVerified = true } = {},
) {
  if (!receipt || typeof receipt !== 'object' || !receipt.payload) {
    return { ok: false, valid: false, code: 'MALFORMED_WITNESS_RECEIPT', reason: 'Missing receipt payload.' };
  }
  const p = receipt.payload;
  if (p.schema !== VISUAL_WITNESS_STAGE_SCHEMA) {
    return {
      ok: false,
      valid: false,
      code: 'UNSUPPORTED_WITNESS_SCHEMA',
      reason: `Expected schema "${VISUAL_WITNESS_STAGE_SCHEMA}", got "${p.schema}".`,
    };
  }
  if (p.proofModel?.perceptualHashIsCryptographicProof !== false) {
    return {
      ok: false,
      valid: false,
      code: 'INVALID_PROOF_MODEL',
      reason: 'Witness receipt must explicitly attest that dHash64 is not cryptographic proof.',
    };
  }
  if (!p.pre?.patchPixelSha256 || !p.pre?.structuralStateHash || !p.post?.patchPixelSha256 || !p.post?.structuralStateHash) {
    return {
      ok: false,
      valid: false,
      code: 'MISSING_CRYPTOGRAPHIC_BINDINGS',
      reason: 'Witness receipt must pair patchPixelSha256 with structuralStateHash in pre and post.',
    };
  }

  const expectedHash = sha256Hex(canonicalJson(p));
  if (expectedHash !== receipt.receiptHash) {
    return {
      ok: false,
      valid: false,
      code: 'WITNESS_HASH_MISMATCH',
      reason: 'Witness receipt payload SHA-256 mismatch (receipt tampered).',
    };
  }

  const keyToVerify = trustedPublicKeyPem || receipt.hostPublicKeyPem;
  const sigCheck = verifyDomainDigest(VISUAL_WITNESS_DOMAIN, receipt.receiptHash, receipt.signature, keyToVerify);
  if (!sigCheck || sigCheck.valid !== true) {
    return {
      ok: false,
      valid: false,
      code: 'WITNESS_SIGNATURE_INVALID',
      reason: sigCheck?.reason || 'Ed25519 witness signature verification failed.',
    };
  }

  if (requirePostconditionVerified && p.delta?.postconditionVerified !== true) {
    return {
      ok: false,
      valid: false,
      code: 'WITNESS_POSTCONDITION_UNVERIFIED',
      reason: 'Witness receipt recorded failed postcondition checks.',
    };
  }

  return {
    ok: true,
    valid: true,
    code: 'WITNESS_RECEIPT_VERIFIED',
    receiptHash: receipt.receiptHash,
    payload: p,
  };
}
