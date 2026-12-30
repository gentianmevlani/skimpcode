import test from 'node:test';
import assert from 'node:assert/strict';
import { generateEd25519ActorKeys, sha256Hex } from '../islx-agent-runtime/src/crypto-canon.mjs';
import {
  compileSemanticCapability, defineSemanticCapabilityContract, defineSemanticType,
} from '../packages/compounding-capital/src/semantic-contracts.mjs';
import {
  MediaArena, MULTIMODAL_ASSURANCE_TIERS as tier, compileVerifiedRetinaDprAdapter, computeEpistemicLatticeMeet,
  createDocumentDualSensorExtractor, createGuardedPerceptualTransducer, createMultimodalSemanticTypes,
  createUiDualSensorExtractor, executeMultimodalWorkflow, isAssuranceTierPermittedForRole, renderSyntheticUiFrame,
  verifyMultimodalExecutionReceipt,
} from '../packages/compounding-multimodal/src/index.mjs';

const types = createMultimodalSemanticTypes();
const keys = generateEd25519ActorKeys('test-host');

test('assurance meet is monotone, idempotent and fail-closed', () => {
  const order = [tier.TAINTED_BY_UNVERIFIED_SYNTHESIS, tier.CONTRACT_CALIBRATED_TRANSDUCER,
    tier.VERIFIED_DUAL_SENSOR_PERCEPTUAL, tier.PROVEN_DUAL_SMT_GRAPH];
  for (const [a, left] of order.entries()) {
    for (const [b, right] of order.entries()) {
      assert.equal(computeEpistemicLatticeMeet([left, right, left]), order[Math.min(a, b)]);
    }
    assert.equal(isAssuranceTierPermittedForRole(left, 'PROTECTED_UI_OR_EXTERNAL_MUTATION'), false);
    assert.equal(isAssuranceTierPermittedForRole(left, 'READ_EXTRACT'), a > 0);
  }
  assert.equal(computeEpistemicLatticeMeet([]), tier.REJECTED_INVALID);
  assert.equal(computeEpistemicLatticeMeet([order[3], 'UNKNOWN']), tier.REJECTED_INVALID);
});

function captureTarget() {
  const mediaArena = new MediaArena();
  const { mediaSha256 } = mediaArena.putRasterRgba8(renderSyntheticUiFrame({
    widthPx: 160, heightPx: 100, dprMilli: 2000, rects: [{ xPx: 16, yPx: 10, widthPx: 96, heightPx: 64 }],
  }));
  return { mediaArena, mediaSha256, domControlSnapshot: { mediaSha256, selector: '#save', role: 'button',
    visible: true, exposed: true, cssBox: { xCssPx: 8, yCssPx: 5, widthCssPx: 48, heightCssPx: 32 } } };
}

async function retinaGraph() {
  const bundle = await compileVerifiedRetinaDprAdapter({
    cssPxType: types.cssPxMilli, dprType: types.dprMilli, devicePxType: types.physicalDevicePxMilli,
  });
  assert.equal(bundle.ok, true, bundle.reason);
  return {
    graphId: 'target-width-in-device-pixels', rootInputs: [{ name: 'width', semanticType: types.cssPxMilli },
      { name: 'scale', semanticType: types.dprMilli }],
    nodes: [{ nodeId: 'retina', kind: 'VERIFIED_CAPABILITY', bundle, rootBindings: { cssPxMilli: 'width', dprMilli: 'scale' } }],
    edges: [], outputNodeId: 'retina',
  };
}

test('UI observation flows through verified Wasm, preserving units, authority and origin in signed receipt', async () => {
  const graph = await retinaGraph();
  const stage = createUiDualSensorExtractor({ extractorId: 'visible-control' });
  const input = captureTarget();
  const binding = { id: 'target', stage, input, rootBindings: { width: 'cssWidthMilli', scale: 'dprMilli' } };
  const run = (overrides = {}) => executeMultimodalWorkflow({
    symbolicGraphSpec: graph, perceptualBindings: [binding], receiptSignerKeys: keys, ...overrides,
  });
  const first = await run();
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.result, 96000);
  assert.equal(first.totalVlmTokensUsed, 0);
  assert.equal(first.untrustedSignalTainted, true);
  assert.equal(first.assuranceTier, tier.VERIFIED_DUAL_SENSOR_PERCEPTUAL);
  assert.equal(first.receipt.payload.symbolicAssuranceTier, tier.PROVEN_DUAL_SMT_GRAPH);
  assert.equal(first.receipt.payload.symbolicCompositionReceiptHash, first.symbolicReceipt.receiptHash);
  assert.equal(first.receipt.payload.perceptualDigests[0].sourceSha256, input.mediaSha256);
  assert.equal(verifyMultimodalExecutionReceipt(first.receipt, keys.publicKeyPem).ok, true);
  assert.equal(verifyMultimodalExecutionReceipt(first.receipt, generateEd25519ActorKeys().publicKeyPem).ok, false);
  const altered = structuredClone(first.receipt);
  altered.signature.valueBase64 = Buffer.alloc(64).toString('base64');
  assert.equal(verifyMultimodalExecutionReceipt(altered).code, 'MULTIMODAL_RECEIPT_BAD_SIG');
  altered.payload.untrustedSignalTainted = false;
  assert.equal(verifyMultimodalExecutionReceipt(altered).code, 'MULTIMODAL_RECEIPT_TAMPERED');

  const denied = await run({ executionContext: { trustGateFn: () => ({ ok: false, code: 'LEASE_REVOKED' }) } });
  assert.equal(denied.code, 'LEASE_REVOKED');
  const confused = await run({ perceptualBindings: [{ ...binding, rootBindings: { width: 'deviceWidthMilli', scale: 'dprMilli' } }] });
  assert.equal(confused.code, 'SEMANTIC_UNIT_MISMATCH');
  assert.equal((await run({ staticRootInputValues: { width: 2 } })).code, 'INVALID_ROOT_BINDING');
  assert.equal((await run({ perceptualBindings: [{ ...binding, stage: { ...stage } }] })).code, 'INVALID_PERCEPTUAL_STAGE');
  const staticRun = await run({ perceptualBindings: [], staticRootInputValues: { width: 48000, scale: 2000 } });
  assert.equal(staticRun.assuranceTier, tier.PROVEN_DUAL_SMT_GRAPH);
  assert.equal(staticRun.untrustedSignalTainted, false);
  const outOfRange = await run({ perceptualBindings: [], staticRootInputValues: { width: 50000001, scale: 2000 } });
  assert.equal(outOfRange.ok, false);
  assert.equal(outOfRange.assuranceTier, tier.REJECTED_INVALID);
});

test('pinned host transducer checks profile, confidence, exact output sorts and concrete SMT guards', async () => {
  const weights = Buffer.from('local fixture weights');
  const preprocessor = Buffer.from('fixture preprocessor');
  const profile = { schema: 'islx.transducer-calibration/v1', weightsSha256: sha256Hex(weights),
    preprocessorSha256: sha256Hex(preprocessor), validationSetSha256: sha256Hex('fixture evaluation set'), confidenceThresholdMilli: 900 };
  const calibration = Buffer.from(JSON.stringify(profile));
  const env = { weights, preprocessor, calibration };
  const input = Buffer.from('fixture input');
  let calls = 0;
  let confidenceMilli = 910;
  let width = 48000;
  const config = { transducerId: 'fixture-width', pinnedWeightsSha256: profile.weightsSha256,
    pinnedPreprocessorSha256: profile.preprocessorSha256, calibrationThresholdMilli: 900, calibrationSha256: sha256Hex(calibration),
    outputFields: [{ name: 'width', semanticType: types.cssPxMilli }],
    postFilterInvariantsSmt: ['(>= width 24000)'],
    transduceFn(bytes, artifacts) {
      calls++;
      assert.deepEqual(bytes, input);
      assert.deepEqual(artifacts.weights, weights);
      return { values: { width, unexpectedField: 'ignore' }, confidenceMilli };
    } };
  const stage = createGuardedPerceptualTransducer(config);
  assert.equal((await stage.invoke(input, { ...env, weights: Buffer.from('drift') })).code, 'TRANSDUCER_ARTIFACT_DRIFT');
  const inconsistent = createGuardedPerceptualTransducer({ ...config, calibrationThresholdMilli: 890 });
  assert.equal((await inconsistent.invoke(input, env)).code, 'INVALID_CALIBRATION_PROFILE');
  assert.equal(calls, 0);
  assert.deepEqual((await stage.invoke(input, env)).observation, { width });
  const result = await executeMultimodalWorkflow({ symbolicGraphSpec: await retinaGraph(),
    staticRootInputValues: { scale: 2000 }, perceptualBindings: [{ id: 'estimate', stage, input, liveEnv: env }] });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.assuranceTier, tier.CONTRACT_CALIBRATED_TRANSDUCER);
  assert.equal(result.result, 96000);
  assert.equal(result.untrustedSignalTainted, true);
  assert.equal(result.perceptualReceipts[0].confidenceMilli, confidenceMilli);
  assert.equal(result.perceptualReceipts[0].sourceSha256, sha256Hex(input));
  confidenceMilli = 899;
  assert.equal((await stage.invoke(input, env)).code, 'CONFORMAL_UNCERTAINTY_ABSTAIN');
  confidenceMilli = 1001;
  assert.equal((await stage.invoke(input, env)).ok, false);
  confidenceMilli = 900;
  width = '48000';
  assert.equal((await stage.invoke(input, env)).code, 'TRANSDUCER_OUTPUT_SORT_INVALID');
  width = 12;
  assert.equal((await stage.invoke(input, env)).code, 'TRANSDUCER_INVARIANT_FALSIFIED');
});

test('document field comparator needs both host channels on the same source', () => {
  const stage = createDocumentDualSensorExtractor({ extractorId: 'invoice-fixture', fieldNames: ['cents'] });
  const digest = sha256Hex('page fixture');
  const input = { vectorStreamFields: { cents: 123 }, rasterOcrFields: { cents: 123 }, vectorMediaSha256: digest, rasterSourceSha256: digest };
  assert.deepEqual(stage.extract(input).observation, { cents: 123 });
  assert.equal(stage.extract({ ...input, rasterSourceSha256: sha256Hex('other') }).ok, false);
  assert.equal(stage.extract({ ...input, rasterOcrFields: { cents: 124 } }).subcode, 'VECTOR_OCR_MISMATCH');
  assert.equal(stage.extract({ ...input, rasterOcrFields: input.vectorStreamFields }).ok, false);
});

test('a sensor cannot outgrow its declared range or authorize an effect', async () => {
  const narrow = defineSemanticType({ ...types.cssPxMilli, concept: 'narrow-control',
    domainInvariantsSmt: ['(>= val 0)', '(<= val 40000)'] });
  const stage = createDocumentDualSensorExtractor({ extractorId: 'fixture-layout', fieldTypes: { width: narrow } });
  const graph = await retinaGraph();
  const source = sha256Hex('layout document');
  const run = (width, overrides = {}) => executeMultimodalWorkflow({
    symbolicGraphSpec: graph, staticRootInputValues: { scale: 2000 },
    perceptualBindings: [{ id: 'layout', stage, input: {
      vectorStreamFields: { width }, rasterOcrFields: { width }, vectorMediaSha256: source, rasterSourceSha256: source,
    } }], ...overrides,
  });
  assert.equal((await run(32000)).result, 64000);
  assert.equal((await run(48000)).ok, false);
  const capId = 'test/protected-width';
  const rootInputs = [{ name: 'width', semanticType: types.cssPxMilli }];
  const bundle = await compileSemanticCapability({
    capId, candidateJs: 'function protectedWidth(width) { return width; }',
    islNormativeContract: { domainName: 'ProtectedWidth', preconditions: ['input.width >= 0', 'input.width <= 100000000'],
      postconditions: ['result.value == input.width'] },
    semanticContract: defineSemanticCapabilityContract({ capId, inputs: rootInputs, output: { name: 'out', semanticType: types.cssPxMilli },
      postconditionsSmt: ['(= result width)'], authority: { effects: ['write'] } }),
  });
  assert.equal(bundle.ok, true, bundle.reason);
  const protectedGraph = { graphId: 'protected', rootInputs,
    nodes: [{ nodeId: 'width', kind: 'VERIFIED_CAPABILITY', bundle, rootBindings: { width: 'width' } }], edges: [], outputNodeId: 'width' };
  const denied = await run(32000, { symbolicGraphSpec: protectedGraph, staticRootInputValues: {},
    executionContext: { grantedEffects: ['write'] } });
  assert.equal(denied.code, 'PERCEPTUAL_EFFECT_REQUIRES_HOST_AUTHORITY');
});

test('candidate kernels run without reaching host objects, loops or code generation', async () => {
  const { evalMultimodalJsInSandbox: run } = await import('../packages/compounding-multimodal/src/multimodal-ratchet.mjs');
  assert.equal(run('function clamp(x, lo) { return Math.max(lo, Math.min(x, 10)) * 2; }', [5, -1]), 10);
  for (const body of [
    "return Math.constructor.constructor('return process')().pid;",
    "return this.constructor.constructor('return process')().pid;",
    "try { null.x } catch (e) { return e.constructor.constructor('return process')().pid }",
    'while (true) {}',
    'return { valueOf() { while (true) {} } };',
  ]) {
    assert.throws(() => run(`function f(a) { ${body} }`, [1]), body);
  }
  assert.equal(run('function f(a) { return typeof process + typeof require; }', [1]), 'undefinedundefined');
  assert.throws(() => run('function f(a) { return 1; }', [{ constructor: Function }]), TypeError);
});
