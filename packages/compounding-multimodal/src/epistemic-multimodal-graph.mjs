import {
  canonicalJson, generateEd25519ActorKeys, sha256Hex, signDomainDigest, verifyDomainDigest,
} from '../../../islx-agent-runtime/src/crypto-canon.mjs';
import {
  ASSURANCE_TIERS, COMPOSITE_BUNDLE_DOMAIN, COMPOSITION_RECEIPT_DOMAIN, executeComputationalGraph, verifyComputationalGraph,
} from '../../compounding-capital/src/computational-graph.mjs';
import { computeHostUsd } from '../../compounding-capital/src/model-independence-experiment.mjs';
import {
  detectLogicForFormulas, executeDualSmtObligation, measureAsyncCompute,
  proveSemanticTypeRefinement, smtIntLiteral, substituteSmtSymbols,
} from '../../compounding-capital/src/semantic-contracts.mjs';
import { MediaArena, createMultimodalSemanticTypes, hammingDistance64 } from './media-arena-and-types.mjs';

export const MULTIMODAL_RECEIPT_SCHEMA = 'islx.multimodal-execution-receipt/v1';
export const MULTIMODAL_RECEIPT_DOMAIN = 'IslxMultimodalExecutionReceipt.v1\0';

export const MULTIMODAL_ASSURANCE_TIERS = Object.freeze({
  ...ASSURANCE_TIERS,
  VERIFIED_DUAL_SENSOR_PERCEPTUAL: 'VERIFIED_DUAL_SENSOR_PERCEPTUAL',
  CONTRACT_CALIBRATED_TRANSDUCER: 'CONTRACT_CALIBRATED_TRANSDUCER',
});
const tiers = MULTIMODAL_ASSURANCE_TIERS;
const ordered = [
  tiers.REJECTED_INVALID, tiers.TAINTED_BY_UNVERIFIED_SYNTHESIS,
  tiers.CONTRACT_CALIBRATED_TRANSDUCER, tiers.VERIFIED_DUAL_SENSOR_PERCEPTUAL, tiers.PROVEN_DUAL_SMT_GRAPH,
];

export function assuranceTierRank(tier) {
  return Math.max(0, ordered.indexOf(tier));
}

export function computeEpistemicLatticeMeet(inputs) {
  if (!Array.isArray(inputs) || !inputs.length) return tiers.REJECTED_INVALID;
  let rank = ordered.length - 1;
  for (const tier of inputs) rank = Math.min(rank, assuranceTierRank(tier));
  return ordered[rank];
}

// Host approval, publication and capability promotion have their own gates.
// A protected UI or external mutation needs a dual-sensor (or proven) observation and a B7 pre-commit
// witness; commitWitnessBoundUiActuation still verifies that witness against a live capture.
export function isAssuranceTierPermittedForRole(tier, role, { hasPreCommitVisualWitness = false } = {}) {
  if (role === 'PROTECTED_UI_OR_EXTERNAL_MUTATION') {
    return hasPreCommitVisualWitness === true
      && assuranceTierRank(tier) >= assuranceTierRank(tiers.VERIFIED_DUAL_SENSOR_PERCEPTUAL);
  }
  return ['PURE_COMPUTE', 'READ_EXTRACT', 'NON_DESTRUCTIVE_STAGE'].includes(role)
    && assuranceTierRank(tier) >= assuranceTierRank(tiers.CONTRACT_CALIBRATED_TRANSDUCER);
}

const stages = new WeakMap();
function register(stage, outputTypes) {
  stages.set(stage, structuredClone(outputTypes));
  return Object.freeze(stage);
}

const boundedInt = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const validName = name => typeof name === 'string' && /^[A-Za-z][A-Za-z_0-9]*$/.test(name)
  && !Object.hasOwn(Object.prototype, name);
const validScalar = (sort, value) => sort === 'Int' ? Number.isSafeInteger(value)
  : sort === 'Bool' && typeof value === 'boolean';
const literal = value => typeof value === 'boolean' ? String(value) : smtIntLiteral(value);
const disagreement = subcode => ({ ok: false, code: 'SENSOR_DISAGREEMENT_HALT', subcode });
const t = createMultimodalSemanticTypes();
const uiTypes = {
  dprMilli: t.dprMilli, cssXMilli: t.cssPxMilli, cssYMilli: t.cssPxMilli, cssWidthMilli: t.cssPxMilli,
  cssHeightMilli: t.cssPxMilli, centerCssXMilli: t.cssPxMilli, centerCssYMilli: t.cssPxMilli,
  deviceXMilli: t.physicalDevicePxMilli, deviceYMilli: t.physicalDevicePxMilli,
  deviceWidthMilli: t.physicalDevicePxMilli, deviceHeightMilli: t.physicalDevicePxMilli,
  peakContrastMilli: t.contrastRatioMilli, lumaSpreadU1e6: t.relativeLuminanceU1e6,
};

/** Read a hit-tested DOM box and the fully covered device pixels in the paired opaque RGBA frame. */
export function createUiDualSensorExtractor({
  extractorId, version = '1.0.0', minLumaSpreadU1e6 = 25_000, minContrastMilli = 3000,
  minTapTargetCssPx = 24, maxReferenceDHashHamming = null,
} = {}) {
  if (!extractorId || !boundedInt(minLumaSpreadU1e6, 0, 1_000_000)
      || !boundedInt(minContrastMilli, 1000, 21_000) || !boundedInt(minTapTargetCssPx, 1, 100_000)
      || (maxReferenceDHashHamming !== null && !boundedInt(maxReferenceDHashHamming, 0, 64))) {
    throw new RangeError('Invalid UI extractor identity or thresholds.');
  }
  return register({
    extractorId, version, kind: 'EXO_PERCEPTUAL_EXTRACTOR', assuranceTier: tiers.VERIFIED_DUAL_SENSOR_PERCEPTUAL,
    policySha256: sha256Hex({ extractorId, version, minLumaSpreadU1e6, minContrastMilli, minTapTargetCssPx, maxReferenceDHashHamming }),
    extract({ mediaArena, mediaSha256, domControlSnapshot: dom, referencePatchDHash64 = null } = {}) {
      const ref = mediaArena instanceof MediaArena && mediaArena.getRef(mediaSha256);
      if (!ref || ref.modality !== 'raster_rgba8') return disagreement('MISSING_RASTER_FRAME');
      if (dom?.mediaSha256 !== mediaSha256 || typeof dom.selector !== 'string' || !dom.selector.trim()) {
        return disagreement('UNPAIRED_DOM_SNAPSHOT');
      }
      if (dom.visible !== true || dom.exposed !== true) return disagreement('DOM_ELEMENT_HIDDEN_OR_OCCLUDED');
      const { xCssPx: x, yCssPx: y, widthCssPx: w, heightCssPx: h } = dom.cssBox ?? {};
      if (![x, y, w, h].every(n => Number.isFinite(n) && n >= 0)) return disagreement('MALFORMED_DOM_BOX');
      if (w < minTapTargetCssPx || h < minTapTargetCssPx) return disagreement('SUB_MINIMUM_TAP_TARGET');

      const scale = ref.dprMilli / 1000;
      if ((x + w) * scale > ref.widthPx || (y + h) * scale > ref.heightPx) return disagreement('MEDIA_REGION_OUT_OF_BOUNDS');
      const xPx = Math.ceil(x * scale);
      const yPx = Math.ceil(y * scale);
      const widthPx = Math.floor((x + w) * scale) - xPx;
      const heightPx = Math.floor((y + h) * scale) - yPx;
      const stats = mediaArena.computeRegionStats(mediaSha256, { xPx, yPx, widthPx, heightPx });
      if (!stats.ok) return disagreement(stats.code);
      if (stats.isVisuallyBlank || stats.lumaSpreadU1e6 < minLumaSpreadU1e6) return disagreement('RASTER_REGION_VISUALLY_BLANK');
      if (stats.peakContrastMilli < minContrastMilli) return disagreement('INSUFFICIENT_RENDERED_CONTRAST');
      if (maxReferenceDHashHamming !== null && (typeof referencePatchDHash64 !== 'string'
          || !/^[a-f0-9]{16}$/i.test(referencePatchDHash64)
          || hammingDistance64(stats.dHash64Hex, referencePatchDHash64) > maxReferenceDHashHamming)) {
        return disagreement('VISUAL_OCCLUSION_OR_APPEARANCE_DRIFT');
      }
      return {
        ok: true, assuranceTier: tiers.VERIFIED_DUAL_SENSOR_PERCEPTUAL, sourceSha256: mediaSha256, llmTokensUsed: 0, untrustedExternalSignal: true,
        observation: {
          mediaSha256, selector: dom.selector, dprMilli: ref.dprMilli,
          cssXMilli: Math.round(x * 1000), cssYMilli: Math.round(y * 1000),
          cssWidthMilli: Math.round(w * 1000), cssHeightMilli: Math.round(h * 1000),
          centerCssXMilli: Math.round((x + w / 2) * 1000), centerCssYMilli: Math.round((y + h / 2) * 1000),
          deviceXMilli: xPx * 1000, deviceYMilli: yPx * 1000, deviceWidthMilli: widthPx * 1000, deviceHeightMilli: heightPx * 1000,
          peakContrastMilli: stats.peakContrastMilli, lumaSpreadU1e6: stats.lumaSpreadU1e6,
          patchDHash64Hex: stats.dHash64Hex, patchSha256: stats.patchSha256,
          domAnchorDigest: sha256Hex({ selector: dom.selector, role: dom.role, tag: dom.tag, hint: dom.hint }),
        },
      };
    },
  }, uiTypes);
}

/** Compare independent, host-produced integer fields from the same document. */
export function createDocumentDualSensorExtractor({ extractorId, fieldTypes = {}, fieldNames = Object.keys(fieldTypes) } = {}) {
  if (!extractorId || !Array.isArray(fieldNames) || !fieldNames.length || !fieldNames.every(validName)
      || new Set(fieldNames).size !== fieldNames.length) throw new TypeError('Expected unique document field names.');
  const fields = Object.freeze([...fieldNames]);
  return register({
    extractorId, kind: 'EXO_PERCEPTUAL_EXTRACTOR', assuranceTier: tiers.VERIFIED_DUAL_SENSOR_PERCEPTUAL, fieldNames: fields,
    policySha256: sha256Hex({ extractorId, fields, fieldTypes }),
    extract({ vectorStreamFields, rasterOcrFields, vectorMediaSha256, rasterSourceSha256 } = {}) {
      if (!isDigest(vectorMediaSha256) || vectorMediaSha256 !== rasterSourceSha256
          || !vectorStreamFields || !rasterOcrFields || vectorStreamFields === rasterOcrFields) {
        return disagreement('MISSING_DOCUMENT_CHANNEL');
      }
      const observation = {};
      for (const f of fields) {
        if (!Object.hasOwn(vectorStreamFields, f) || !Object.hasOwn(rasterOcrFields, f)
            || !Number.isSafeInteger(vectorStreamFields[f]) || vectorStreamFields[f] !== rasterOcrFields[f]) {
          return { ...disagreement('VECTOR_OCR_MISMATCH'), field: f };
        }
        observation[f] = vectorStreamFields[f];
      }
      return { ok: true, observation, sourceSha256: vectorMediaSha256, assuranceTier: tiers.VERIFIED_DUAL_SENSOR_PERCEPTUAL, llmTokensUsed: 0, untrustedExternalSignal: true };
    },
  }, fieldTypes);
}

/**
 * Local host supplies the inference implementation and its calibrated operating point.
 * Check the exact weight and preprocessing bytes before invoking it. The host is
 * responsible for loading those bytes and establishing calibration on held-out data.
 */
export function createGuardedPerceptualTransducer({
  transducerId, version = '1.0.0', pinnedWeightsSha256, pinnedPreprocessorSha256, calibrationThresholdMilli,
  calibrationSha256, outputFields, postFilterInvariantsSmt = [], transduceFn,
} = {}) {
  if (!transducerId || typeof transduceFn !== 'function' || !boundedInt(calibrationThresholdMilli, 0, 1000)
      || ![pinnedWeightsSha256, pinnedPreprocessorSha256, calibrationSha256].every(isDigest)) {
    throw new TypeError('Expected pinned local artifacts, calibration digest and explicit threshold.');
  }
  if (!Array.isArray(outputFields) || !outputFields.length || !outputFields.every(f =>
    validName(f?.name) && ['Int', 'Bool'].includes(f.semanticType?.primitiveSort) && Array.isArray(f.semanticType.domainInvariantsSmt))
      || new Set(outputFields.map(f => f.name)).size !== outputFields.length) throw new TypeError('Invalid transducer output schema.');
  const fields = structuredClone(outputFields);
  const guards = [...postFilterInvariantsSmt];
  const symbols = Object.fromEntries(fields.map(({ name }) => [name, 'tr__' + name]));
  const declarations = fields.map(({ name, semanticType }) => `(declare-const ${symbols[name]} ${semanticType.primitiveSort})`);
  const invariants = [
    ...fields.flatMap(({ name, semanticType }) => semanticType.domainInvariantsSmt.map(inv => substituteSmtSymbols(inv, { val: symbols[name] }))),
    ...guards.map(inv => substituteSmtSymbols(inv, symbols)),
  ];
  return register({
    transducerId, version, kind: 'GUARDED_PERCEPTUAL_TRANSDUCER', assuranceTier: tiers.CONTRACT_CALIBRATED_TRANSDUCER,
    policySha256: sha256Hex({ transducerId, version, pinnedWeightsSha256, pinnedPreprocessorSha256, calibrationSha256, calibrationThresholdMilli, fields, guards }),
    async invoke(input, { weights, preprocessor, calibration } = {}) {
      const buffers = {};
      for (const [key, bytes, pin] of [['weights', weights, pinnedWeightsSha256],
        ['preprocessor', preprocessor, pinnedPreprocessorSha256], ['calibration', calibration, calibrationSha256]]) {
        if (!(bytes instanceof Uint8Array)) return { ok: false, code: 'TRANSDUCER_ARTIFACT_DRIFT' };
        buffers[key] = Buffer.from(bytes);
        if (sha256Hex(buffers[key]) !== pin) return { ok: false, code: 'TRANSDUCER_ARTIFACT_DRIFT' };
      }
      let profile;
      try {
        profile = JSON.parse(buffers.calibration.toString('utf8'));
      } catch {
        return { ok: false, code: 'INVALID_CALIBRATION_PROFILE' };
      }
      if (profile?.schema !== 'islx.transducer-calibration/v1' || !isDigest(profile.validationSetSha256)
          || profile.weightsSha256 !== pinnedWeightsSha256 || profile.preprocessorSha256 !== pinnedPreprocessorSha256
          || profile.confidenceThresholdMilli !== calibrationThresholdMilli) {
        return { ok: false, code: 'INVALID_CALIBRATION_PROFILE' };
      }
      if (!(input instanceof Uint8Array)) return { ok: false, code: 'INVALID_TRANSDUCER_MEDIA' };
      const media = Buffer.from(input);
      const sourceSha256 = sha256Hex(media);
      const raw = await transduceFn(media, buffers);
      if (!boundedInt(raw?.confidenceMilli, calibrationThresholdMilli, 1000)) return { ok: false, code: 'CONFORMAL_UNCERTAINTY_ABSTAIN' };
      const observation = {};
      const assertions = [...invariants];
      for (const { name, semanticType } of fields) {
        const value = raw.values?.[name];
        if (!Object.hasOwn(raw.values ?? {}, name) || !validScalar(semanticType.primitiveSort, value)) {
          return { ok: false, code: 'TRANSDUCER_OUTPUT_SORT_INVALID' };
        }
        observation[name] = value;
        assertions.push(`(= ${symbols[name]} ${literal(value)})`);
      }
      const proof = await executeDualSmtObligation({ declarations, assertions, expectSat: true, logic: detectLogicForFormulas(assertions) });
      if (!proof.ok) {
        // Both solvers refuting the reading is a definite violation; unknown or split verdicts stay unconfirmed.
        const code = proof.verdict === 'VACUOUS_UNSAT' ? 'TRANSDUCER_INVARIANT_FALSIFIED' : 'TRANSDUCER_INVARIANT_UNCONFIRMED';
        return { ok: false, code, verdict: proof.verdict };
      }
      const tokens = raw.vlmTokensUsed ?? 0;
      if (!boundedInt(tokens, 0, Number.MAX_SAFE_INTEGER)) return { ok: false, code: 'INVALID_MODEL_USAGE' };
      return { ok: true, observation, assuranceTier: tiers.CONTRACT_CALIBRATED_TRANSDUCER, untrustedExternalSignal: true,
        confidenceMilli: raw.confidenceMilli, sourceSha256, vlmTokensUsed: tokens, smtPostFilterSha256: proof.smt2Sha256 };
    },
  }, Object.fromEntries(fields.map(f => [f.name, f.semanticType])));
}

// Verify the signatures with the existing domain verifier's explicit boolean verdict.
function authenticBundle(bundle) {
  const manifest = bundle?.manifest;
  if (!manifest || !bundle.publisherPublicKeyPem || manifest.key !== bundle.key ||
      sha256Hex(manifest) !== bundle.bundleSha256) return false;
  const composite = manifest.capabilityKind === 'COMPOSITE_VERIFIED_GRAPH';
  const domain = composite ? COMPOSITE_BUNDLE_DOMAIN : 'IslxSemanticCapabilityBundle.v1\0';
  if (!verifyDomainDigest(domain, bundle.bundleSha256, bundle.signature, bundle.publisherPublicKeyPem).valid) return false;
  if (!composite) return true;
  const { compositionReceipt: receipt, serializedGraphTopology: topology } = manifest;
  const payload = receipt?.payload;
  if (!receipt?.kernelPublicKeyPem || !payload || sha256Hex(payload) !== receipt.receiptHash || !verifyDomainDigest(COMPOSITION_RECEIPT_DOMAIN,
    receipt.receiptHash, receipt.signature, receipt.kernelPublicKeyPem).valid) return false;
  const children = bundle.embeddedBundles;
  if (!children || !Array.isArray(topology?.nodes) || !Array.isArray(topology.rootInputs) ||
      !Array.isArray(topology.edges) || !Array.isArray(payload.nodes) ||
      topology.graphId !== payload.graphId || topology.nodes.length !== payload.nodes.length ||
      Object.keys(children).length !== topology.nodes.length) return false;
  // Match the descriptor signed by verifyComputationalGraph to the topology that the executor loads.
  const descriptor = {
    graphId: topology.graphId, version: payload.version, topologicalOrder: payload.topologicalOrder,
    rootInputs: topology.rootInputs.map(port => ({
      name: port?.name, semanticTypeSha256: port?.semanticType?.semanticTypeSha256, typeUri: port?.semanticType?.typeUri,
    })),
    nodes: payload.nodes, edges: topology.edges.map(edge => ({
      fromNodeId: edge?.fromNodeId, toNodeId: edge?.toNodeId, toInputPort: edge?.toInputPort,
    })),
    outputNodeId: topology.outputNodeId,
  };
  if (sha256Hex(descriptor) !== payload.graphContentSha256) return false;
  const records = new Map(payload.nodes.map(node => [node?.nodeId, node]));
  for (const node of topology.nodes) {
    if (!node || !Object.hasOwn(children, node.nodeId)) return false;
    const child = children[node.nodeId];
    const record = records.get(node.nodeId);
    if (!record || !child || node.kind !== 'VERIFIED_CAPABILITY' || record.verified !== true ||
        record.kind !== child.manifest?.capabilityKind ||
        node.bundleKey !== child.key || record.capKey !== child.key ||
        node.bundleSha256 !== child.bundleSha256 || record.bundleSha256 !== child.bundleSha256 ||
        !authenticBundle(child)) return false;
    records.delete(node.nodeId);
  }
  return records.size === 0;
}

/** Execute trusted graph code on untrusted observations. rootBindings maps graph input names to observation field names. */
export async function executeMultimodalWorkflow({
  workflowId, perceptualBindings = [], staticRootInputValues = {}, symbolicGraphSpec,
  environmentAssumptions = {}, executionContext = {}, receiptSignerKeys = null,
} = {}) {
  const keys = receiptSignerKeys ?? generateEd25519ActorKeys('islx-multimodal-kernel');
  // Snapshot host-owned graph and scalar inputs before running asynchronous stages.
  const graph = structuredClone(symbolicGraphSpec);
  const roots = Object.assign(Object.create(null), staticRootInputValues);
  const ports = new Map((graph?.rootInputs ?? []).map(p => [p.name, p.semanticType]));
  const { value: outcome, cpuMs, wallMs } = await measureAsyncCompute(async () => {
    const records = [];
    const boundRoots = [];
    let totalVlmTokensUsed = 0;
    const stageIds = new Set();
    for (const binding of perceptualBindings) {
      const stage = binding?.stage;
      if (!stages.has(stage) || typeof binding.id !== 'string' || !binding.id || stageIds.has(binding.id)) {
        return { ok: false, code: 'INVALID_PERCEPTUAL_STAGE' };
      }
      stageIds.add(binding.id);
      const out = stage.kind === 'EXO_PERCEPTUAL_EXTRACTOR' ? stage.extract(binding.input) : await stage.invoke(binding.input, binding.liveEnv);
      if (!out.ok) return { ...out, failedPerceptualStageId: binding.id };
      const mappings = binding.rootBindings ? { ...binding.rootBindings } : Object.fromEntries(Object.keys(out.observation).map(name => [name, name]));
      if (binding.mapObservationToRootInputs || !Object.keys(mappings).length) return { ok: false, code: 'INVALID_ROOT_BINDING' };
      for (const [root, field] of Object.entries(mappings)) {
        if (!validName(root) || typeof field !== 'string' || !Object.hasOwn(out.observation, field) || Object.hasOwn(roots, root)) {
          return { ok: false, code: 'INVALID_ROOT_BINDING', root };
        }
        const sourceType = stages.get(stage)[field];
        const targetType = ports.get(root);
        if (!sourceType || !targetType) return { ok: false, code: 'UNTYPED_OBSERVATION_BINDING', root };
        const refinement = await proveSemanticTypeRefinement(sourceType, targetType);
        if (!refinement.ok) return { ok: false, code: refinement.code, root, field };
        boundRoots.push(...sourceType.domainInvariantsSmt.map(inv => substituteSmtSymbols(inv, { val: root })));
        roots[root] = out.observation[field];
      }
      totalVlmTokensUsed += out.vlmTokensUsed ?? out.llmTokensUsed;
      if (!Number.isSafeInteger(totalVlmTokensUsed)) return { ok: false, code: 'INVALID_MODEL_USAGE' };
      records.push({
        id: binding.id, kind: stage.kind, policySha256: stage.policySha256, assuranceTier: stage.assuranceTier,
        observationDigest: sha256Hex(out.observation), rootBindings: { ...mappings }, sourceSha256: out.sourceSha256,
        modelTokens: out.vlmTokensUsed ?? out.llmTokensUsed,
        ...(out.confidenceMilli !== undefined && { confidenceMilli: out.confidenceMilli }),
        ...(out.smtPostFilterSha256 && { smtPostFilterSha256: out.smtPostFilterSha256 }),
      });
    }

    if (ports.size !== (graph?.rootInputs?.length ?? 0) || Object.keys(roots).length !== ports.size) {
      return { ok: false, code: 'INVALID_ROOT_BINDING' };
    }
    for (const [name, semanticType] of ports) {
      if (!validName(name) || !Object.hasOwn(roots, name) || !validScalar(semanticType?.primitiveSort, roots[name])) {
        return { ok: false, code: 'INVALID_ROOT_INPUT', root: name };
      }
      boundRoots.push(`(= ${name} ${literal(roots[name])})`);
    }
    if (graph?.nodes?.some(n => n.kind === 'VERIFIED_CAPABILITY' && !authenticBundle(n.bundle))) {
      return { ok: false, code: 'INVALID_BUNDLE_SIGNATURE' };
    }
    const liveAssumptions = { ...environmentAssumptions, ...executionContext.liveAssumptions };
    const verified = await verifyComputationalGraph(graph, {
      // Reprove semantic refinements locally when type hashes differ.
      kernelKeys: keys, environmentAssumptions: liveAssumptions, compositePreconditionsSmt: boundRoots,
    });
    if (!verified.ok) return { ok: false, code: verified.code, reason: verified.reason };
    const { transitiveAuthority, transitiveStateDependencies } = verified.receipt.payload;
    if (records.length && (transitiveAuthority.effects.length || transitiveAuthority.networkAllowed
        || transitiveAuthority.maxSpendCents > 0 || transitiveStateDependencies.writes.length)) {
      return { ok: false, code: 'PERCEPTUAL_EFFECT_REQUIRES_HOST_AUTHORITY' };
    }
    const exec = await executeComputationalGraph(graph, roots, {
      verifiedReceipt: verified.receipt, executionContext: { ...executionContext, enforceAuthority: true, liveAssumptions },
    });
    if (!exec.ok) return { ok: false, code: exec.code, reason: exec.reason };
    return { ok: true, exec, verified, records, totalVlmTokensUsed };
  });
  const hostComputeMetrics = { cpuMs, wallMs, hostUsd: computeHostUsd(cpuMs, wallMs) };
  if (!outcome.ok) return { ...outcome, assuranceTier: tiers.REJECTED_INVALID, hostComputeMetrics };
  const { exec, verified, records, totalVlmTokensUsed } = outcome;
  const assuranceTier = computeEpistemicLatticeMeet([verified.assuranceTier, ...records.map(r => r.assuranceTier)]);
  const payload = {
    schema: MULTIMODAL_RECEIPT_SCHEMA, workflowId: workflowId ?? graph.graphId,
    overallAssuranceTier: assuranceTier, symbolicAssuranceTier: verified.assuranceTier, untrustedSignalTainted: records.length > 0,
    totalVlmTokensUsed, perceptualDigests: records, rootInputsSha256: sha256Hex(roots),
    symbolicCompositionReceiptHash: verified.receipt.receiptHash, outputSummarySha256: sha256Hex(exec.result),
    hostComputeMetrics, issuedAtIso: new Date().toISOString(),
  };
  const receiptHash = sha256Hex(canonicalJson(payload));
  return {
    ok: true, result: exec.result, nodeOutputs: exec.nodeOutputs, assuranceTier, untrustedSignalTainted: payload.untrustedSignalTainted,
    totalVlmTokensUsed, hostComputeMetrics, perceptualReceipts: records, symbolicReceipt: verified.receipt,
    receipt: { payload, receiptHash, signerPublicKeyPem: keys.publicKeyPem,
      signature: signDomainDigest(MULTIMODAL_RECEIPT_DOMAIN, receiptHash, keys.privateKeyPem, keys.publicKeyPem) },
  };
}

export function verifyMultimodalExecutionReceipt(receipt, trustedPublicKeyPem) {
  if (receipt?.payload?.schema !== MULTIMODAL_RECEIPT_SCHEMA || !receipt.signerPublicKeyPem || !receipt.signature) {
    return { ok: false, code: 'MALFORMED_MULTIMODAL_RECEIPT' };
  }
  if (sha256Hex(receipt.payload) !== receipt.receiptHash) return { ok: false, code: 'MULTIMODAL_RECEIPT_TAMPERED' };
  if ((trustedPublicKeyPem !== undefined && trustedPublicKeyPem !== receipt.signerPublicKeyPem)
      || !verifyDomainDigest(MULTIMODAL_RECEIPT_DOMAIN, receipt.receiptHash, receipt.signature, receipt.signerPublicKeyPem).valid) {
    return { ok: false, code: 'MULTIMODAL_RECEIPT_BAD_SIG' };
  }
  return { ok: true };
}
