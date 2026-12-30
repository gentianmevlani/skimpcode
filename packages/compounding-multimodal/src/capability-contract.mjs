/**
 * Workstream B: Unified Multimodal Capability Contract & Epistemic Assurance Matrix
 * (`packages/compounding-multimodal/src/capability-contract.mjs`).
 *
 * Defines `islx.multimodal-capability-contract/v1` covering all 13 normative, perceptual,
 * authority, witness, invalidation, refusal, and recovery dimensions, alongside an explicit
 * classification of every property as:
 *   - `FORMALLY_PROVEN`
 *   - `RUNTIME_CHECKED`
 *   - `STATISTICALLY_EVALUATED`
 *   - `UNSUPPORTED`
 */

import { canonicalJson, sha256Hex } from '../../../islx-agent-runtime/src/crypto-canon.mjs';

export const UNIFIED_MULTIMODAL_CONTRACT_SCHEMA = 'islx.multimodal-capability-contract/v1';

export const PROPERTY_VERIFICATION_STATUS = Object.freeze({
  FORMALLY_PROVEN: 'FORMALLY_PROVEN',
  RUNTIME_CHECKED: 'RUNTIME_CHECKED',
  STATISTICALLY_EVALUATED: 'STATISTICALLY_EVALUATED',
  UNSUPPORTED: 'UNSUPPORTED',
});

/**
 * Authoritative Updated Assurance Matrix for SkimpCode Verified Multimodal Execution.
 * Explicitly separates what Dual-SMT proves from what runtime witnesses check, what benchmarks
 * evaluate statistically, and what the architecture CANNOT guarantee.
 */
export const MULTIMODAL_ASSURANCE_MATRIX = Object.freeze([
  {
    property: 'Fixed-point spatial/temporal/photometric kernel arithmetic & overflow freedom (i64 / QF_LIA / QF_NIA)',
    status: PROPERTY_VERIFICATION_STATUS.FORMALLY_PROVEN,
    mechanism: 'Dual-SMT (Z3 4.16.0 + cvc5 1.3.4) over ProgramIR + non-vacuity check + 0-import Wasm static gate',
    caveat: 'Conditional on AST-to-SMT translation soundness and declared bounded integer domains; not CompCert-mechanized.',
  },
  {
    property: 'Cross-namespace unit/scale/basis/rounding compatibility (e.g. css_px_milli vs device_px_milli, ms vs flicks)',
    status: PROPERTY_VERIFICATION_STATUS.FORMALLY_PROVEN,
    mechanism: 'proveSemanticTypeRefinement & proveEdgeSemanticCompatibility in Dual-SMT + verified Wasm adapters',
    caveat: 'Requires accurate publisher semantic type annotations at authoring time.',
  },
  {
    property: 'WebAssembly zero ambient authority (no host FS/net/env imports)',
    status: PROPERTY_VERIFICATION_STATUS.FORMALLY_PROVEN,
    mechanism: 'Static Wasm binary import-section verification (`verifyWasmZeroAmbientAuthority`)',
    caveat: 'Applies only to compiled `.wasm` kernels, not external host processes or browser pages.',
  },
  {
    property: 'Boundary B7 witness integrity, replay protection, expiry, origin/frame/lifecycle/DPR/scroll/action binding',
    status: PROPERTY_VERIFICATION_STATUS.RUNTIME_CHECKED,
    mechanism: 'Ed25519 `IslxVisualActuationWitness.v2\\0` + `B7NonceLedger` + `patchPixelSha256` + 16-bin luma histogram + `dHash64` + hit-test & DOM digests',
    caveat: 'Residual 2-16ms TOCTOU window remains between final `t_commit` capture and OS/Chromium synthetic click dispatch; perceptual hash alone is NEVER cryptographic proof.',
  },
  {
    property: 'Dual-Sensor DOM <-> Framebuffer & PDF <-> OCR consistency (`EXO_PERCEPTUAL_EXTRACTOR`)',
    status: PROPERTY_VERIFICATION_STATUS.RUNTIME_CHECKED,
    mechanism: 'Channel A structural snapshot cross-checked against Channel B `MediaArena` pixel luminance/contrast/OCR agreement',
    caveat: 'Detects channel divergence (`SENSOR_DISAGREEMENT_HALT`); cannot detect simultaneous coordinated falsification of both channels.',
  },
  {
    property: 'Environmental & design-token drift invalidation (`PerceptualSliceSentinel` v2)',
    status: PROPERTY_VERIFICATION_STATUS.RUNTIME_CHECKED,
    mechanism: 'Watched CSS custom-property slice hash, DPR envelope, color space, audio sample rate, DOM anchors, and transducer weight SHA-256',
    caveat: 'Only watches declared slice dimensions; undeclared external stylesheet/CDN changes are not tracked.',
  },
  {
    property: 'Boundary B8 publication hygiene (EXIF/GPS, voiceprint refs, raw non-procedural captures, approver key separation)',
    status: PROPERTY_VERIFICATION_STATUS.RUNTIME_CHECKED,
    mechanism: '`scanMultimodalCapabilityForPublication` + `approverKey !== captureKey` Ed25519 separation',
    caveat: 'Mechanical check; cannot guarantee absence of proprietary trade secrets encoded in synthetic numeric constants without owner review.',
  },
  {
    property: 'Tier-3 local neural transducer accuracy & conformal coverage (`GUARDED_PERCEPTUAL_TRANSDUCER`)',
    status: PROPERTY_VERIFICATION_STATUS.STATISTICALLY_EVALUATED,
    mechanism: 'Conformal Risk Control abstention (`confidenceMilli >= calibrationThresholdMilli`) + Dual-SMT conservation post-filter',
    caveat: 'Finite-sample exchangeability assumption; distribution shift degrades coverage until recalibrated.',
  },
  {
    property: 'Longitudinal generalization, semantic routing accuracy & token/cost amortization',
    status: PROPERTY_VERIFICATION_STATUS.STATISTICALLY_EVALUATED,
    mechanism: 'Unseen generalization cohorts + preregistered 5-arm longitudinal benchmark with CR1/Clopper-Pearson bounds',
    caveat: 'Calibrated rehearsal metrics are strictly separate from live-provider metered measurements.',
  },
  {
    property: 'First-principles formal proof of semantic truth from raw unconstrained pixels/audio (e.g. open-world image classification)',
    status: PROPERTY_VERIFICATION_STATUS.UNSUPPORTED,
    mechanism: 'Explicitly excluded (`TAINTED_BY_UNVERIFIED_SYNTHESIS` or Tier-3 `CONTRACT_CALIBRATED_TRANSDUCER` only)',
    caveat: 'Cannot be proven in SMT; must remain explicitly tainted and approval-gated for consequential effects.',
  },
  {
    property: 'Elimination of sub-frame compositor race between `t_commit` pixel readback and OS synthetic input delivery',
    status: PROPERTY_VERIFICATION_STATUS.UNSUPPORTED,
    mechanism: 'Documented residual TOCTOU risk in Boundary B7 threat model',
    caveat: 'Requires compositor-atomic input dispatch in Chromium/OS kernel; user-space software can only shrink, not eliminate, this window.',
  },
  {
    property: 'IEEE-754 floating-point transcendentals, unbounded cyclic heaps, and uninstrumented cross-origin iframe internals',
    status: PROPERTY_VERIFICATION_STATUS.UNSUPPORTED,
    mechanism: 'Fail-closed (`DOCUMENTED_BOUNDARY_HALT` / `B7_CROSS_ORIGIN_FRAME_REFUSED`)',
    caveat: 'Intentionally outside supported deterministic subset.',
  },
]);

const REQUIRED_SECTIONS = [
  'observationSources',
  'sensorAgreement',
  'inputConstraints',
  'environmentalAssumptions',
  'semanticApplicability',
  'preconditions',
  'postconditions',
  'authorityRequirements',
  'verificationEvidence',
  'executionWitnesses',
  'invalidationConditions',
  'refusalConditions',
  'recoveryBehavior',
];

/**
 * Constructs a canonical, content-addressed Unified Multimodal Capability Contract
 * (`islx.multimodal-capability-contract/v1`) enforcing all 13 Workstream B dimensions.
 */
export function createUnifiedMultimodalCapabilityContract({
  capId,
  version = '1.0.0',
  modalityFamily, // 'ui_spatial' | 'document_extraction' | 'audio_video_timeline' | 'growth_intelligence'
  assuranceTier,
  observationSources,
  sensorAgreement,
  inputConstraints,
  environmentalAssumptions,
  semanticApplicability,
  preconditions,
  postconditions,
  authorityRequirements,
  verificationEvidence,
  executionWitnesses,
  invalidationConditions,
  refusalConditions,
  recoveryBehavior,
} = {}) {
  if (!capId || !modalityFamily || !assuranceTier) {
    throw new Error('Unified multimodal capability contract requires `capId`, `modalityFamily`, and `assuranceTier`.');
  }

  const core = {
    schema: UNIFIED_MULTIMODAL_CONTRACT_SCHEMA,
    capId: String(capId),
    version: String(version),
    modalityFamily: String(modalityFamily),
    assuranceTier: String(assuranceTier),
    observationSources: observationSources || [],
    sensorAgreement: sensorAgreement || null,
    inputConstraints: inputConstraints || [],
    environmentalAssumptions: environmentalAssumptions || {},
    semanticApplicability: semanticApplicability || {},
    preconditions: preconditions || [],
    postconditions: postconditions || [],
    authorityRequirements: authorityRequirements || {},
    verificationEvidence: verificationEvidence || {},
    executionWitnesses: executionWitnesses || {},
    invalidationConditions: invalidationConditions || [],
    refusalConditions: refusalConditions || [],
    recoveryBehavior: recoveryBehavior || {},
  };

  const validation = validateUnifiedMultimodalCapabilityContract(core);
  if (!validation.ok) {
    throw new Error(`Invalid unified multimodal capability contract "${capId}": ${validation.errors.join('; ')}`);
  }

  return Object.freeze({
    ...core,
    contractSha256: sha256Hex(canonicalJson(core)),
  });
}

/**
 * Validates that a multimodal capability contract completely specifies all 13 required sections
 * and obeys fail-closed epistemic & authority constraints.
 */
export function validateUnifiedMultimodalCapabilityContract(contract) {
  const errors = [];
  if (!contract || contract.schema !== UNIFIED_MULTIMODAL_CONTRACT_SCHEMA) {
    return { ok: false, errors: ['Missing or invalid contract schema identifier.'] };
  }

  for (const key of REQUIRED_SECTIONS) {
    if (contract[key] === undefined || contract[key] === null) {
      errors.push(`Missing required section "${key}".`);
    }
  }

  if (!Array.isArray(contract.observationSources) || contract.observationSources.length === 0) {
    errors.push('`observationSources` must declare at least one typed observation channel.');
  }
  if (!contract.sensorAgreement?.mode) {
    errors.push('`sensorAgreement.mode` is required.');
  }
  if (!Array.isArray(contract.preconditions) || contract.preconditions.length === 0) {
    errors.push('`preconditions` must contain at least one explicit constraint.');
  }
  if (!Array.isArray(contract.postconditions) || contract.postconditions.length === 0) {
    errors.push('`postconditions` must contain at least one explicit constraint.');
  }
  if (!contract.authorityRequirements?.mode) {
    errors.push('`authorityRequirements.mode` (e.g. "read-only" or "approval-gated") is required.');
  }
  if (!Array.isArray(contract.refusalConditions) || contract.refusalConditions.length === 0) {
    errors.push('`refusalConditions` must declare explicit fail-closed refusal codes.');
  }
  if (!Array.isArray(contract.invalidationConditions) || contract.invalidationConditions.length === 0) {
    errors.push('`invalidationConditions` must declare explicit drift/revocation triggers.');
  }
  if (!contract.recoveryBehavior?.onRefusal || !contract.recoveryBehavior?.onInvalidation) {
    errors.push('`recoveryBehavior` must declare both `onRefusal` and `onInvalidation` strategies.');
  }

  return {
    ok: errors.length === 0,
    errors,
  };
}
