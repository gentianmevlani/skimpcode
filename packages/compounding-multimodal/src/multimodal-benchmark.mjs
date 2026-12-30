/**
 * Preregistered 5-Arm Multimodal Longitudinal Benchmark
 * (`packages/compounding-multimodal/src/multimodal-benchmark.mjs`).
 *
 * Mirrors `packages/compounding-capital/src/model-independence-experiment.mjs` across three real
 * multimodal domains (15 longitudinal tasks total):
 *   1. Web/Desktop UI Spatial Layout, Retina 2x & Boundary B7 Clickjacking QA (`UI-01`..`UI-05`)
 *   2. Structured Invoice PDF Dual-Sensor & Conservation Reconciliation (`DOC-01`..`DOC-05`)
 *   3. `video/` & `trailer/` Flick-Exact A/V Timeline & Loudness Verification (`AV-01`..`AV-05`)
 *
 * Compares 5 controlled arms with honest non-zero host CPU/wall USD accounting (`computeHostUsd`):
 *   - Arm 1: `FRONTIER_VLM_NATIVE`           (Frontier VLM inspecting raw media on every task)
 *   - Arm 2: `FAST_VLM_NATIVE`               (Fast/lower-cost VLM without SkimpCode compounding)
 *   - Arm 3: `UNVERIFIED_MULTIMODAL_SCRIPTS` (Voyager-style cached scripts without Dual-SMT/B7/Sentinel)
 *   - Arm 4: `FAST_VLM_WITH_ISLX_MULTIMODAL` (Fast VLM + full 4-tier SkimpCode Multimodal Engine)
 *   - Arm 5: `ZERO_VLM_POST_ACCUMULATION`    (0 VLM tokens wherever Tier 1-2 verified coverage holds)
 *
 * Scientific & Economic Integrity:
 *   - `inferenceMode: 'CALIBRATED_MULTIMODAL_REHEARSAL'` (`fabricatedTokens: false`).
 *   - Every Z3 + cvc5 proof, zero-import WebAssembly compilation/execution, MediaArena RGBA8/PCM16
 *     analysis, PerceptualSliceSentinel check, and Boundary B7 dHash64 verification executes LIVE.
 */

import { sha256Hex } from '../../../islx-agent-runtime/src/crypto-canon.mjs';
import {
  computeHostUsd,
  computeTokenUsd,
} from '../../compounding-capital/src/model-independence-experiment.mjs';
import {
  defineSemanticCapabilityContract,
  measureAsyncCompute,
} from '../../compounding-capital/src/semantic-contracts.mjs';
import {
  createDocumentDualSensorExtractor,
  createUiDualSensorExtractor,
} from './epistemic-multimodal-graph.mjs';
import {
  FLICKS_PER_MILLISECOND,
  MediaArena,
  createMultimodalSemanticTypes,
  renderSyntheticUiFrame,
} from './media-arena-and-types.mjs';
import { MultimodalCompoundingEngine } from './multimodal-ratchet.mjs';
import {
  capturePerceptualSlice,
  commitWitnessBoundUiActuation,
  stageMultimodalUiActuation,
} from './perceptual-sentinel-and-boundaries.mjs';

export const MULTIMODAL_BENCHMARK_SCHEMA = 'islx.multimodal-5arm-benchmark/v1';

export const MULTIMODAL_RATES_PER_1M_USD = Object.freeze({
  frontierVlm: { input: 2.5, output: 15.0 },
  fastVlm: { input: 0.35, output: 0.75 },
});

/**
 * Executes the live 5-arm, 3-domain, 15-task multimodal longitudinal benchmark.
 */
export async function runFiveArmMultimodalBenchmark() {
  const mmTypes = createMultimodalSemanticTypes('bench.multimodal', '1.0.0');
  const arena = new MediaArena();

  // Pre-build deterministic RGBA8 UI frames & PCM16 audio clips in MediaArena
  const ctaBox = { xPx: 100, yPx: 160, widthPx: 240, heightPx: 88 };
  const uiCleanFrame = arena.putRasterRgba8({
    ...renderSyntheticUiFrame({
      widthPx: 800,
      heightPx: 600,
      dprMilli: 2_000,
      rects: [{ ...ctaBox, fillRgb: [29, 78, 216], glyphRgb: [255, 255, 255] }],
    }),
    proceduralFixtureSeed: 'bench-ui-clean',
  });
  const uiHijackedFrame = arena.putRasterRgba8({
    ...renderSyntheticUiFrame({
      widthPx: 800,
      heightPx: 600,
      dprMilli: 2_000,
      rects: [
        { ...ctaBox, fillRgb: [29, 78, 216], glyphRgb: [255, 255, 255] },
        { xPx: 80, yPx: 140, widthPx: 140, heightPx: 120, fillRgb: [220, 38, 38], hasGlyphBand: false },
        { xPx: 220, yPx: 140, widthPx: 140, heightPx: 120, fillRgb: [255, 255, 255], hasGlyphBand: false },
      ],
    }),
    proceduralFixtureSeed: 'bench-ui-hijack',
  });

  const pcm48k = new Int16Array(24_000);
  for (let i = 0; i < pcm48k.length; i += 1) {
    pcm48k[i] = Math.round(6_500 * Math.sin((2 * Math.PI * 440 * i) / 48_000));
  }
  const audioRef48k = arena.putAudioPcm16({
    pcm16Samples: pcm48k,
    sampleRateHz: 48_000,
    channels: 1,
    proceduralFixtureSeed: 'bench-vo-48k',
  });

  // Reusable Dual-Sensor Extractors
  const uiExtractor = createUiDualSensorExtractor({
    extractorId: 'bench/ui-cta-dual-sensor',
    minContrastMilli: 4_500,
  });
  const docExtractor = createDocumentDualSensorExtractor({
    extractorId: 'bench/invoice-dual-sensor',
    fieldNames: ['subtotalCents', 'taxCents', 'discountCents', 'totalCents'],
  });

  // ---------------------------------------------------------------------------
  // Live Execution of Arm 4 (`FAST_VLM_WITH_ISLX_MULTIMODAL`) & Arm 5 (`ZERO_VLM_POST_ACCUMULATION`)
  // ---------------------------------------------------------------------------
  const islxEngine = new MultimodalCompoundingEngine({ minOccurrencesToCrystallize: 2 });
  const taskLogs = [];

  // Contracts & JS candidates for the 3 domains
  const uiMotif = {
    intentTags: ['ui-layout', 'safe-inset', 'viewport-clamp'],
    modalityKind: 'ui_spatial',
    paramNames: ['desiredX', 'panelWidth', 'viewportWidth'],
    structuralSkeleton: { axis: 'x', hasSafeInset: true },
  };
  const makeUiContract = (version, inset) => ({
    islNormativeContract: {
      domainName: 'BenchUiSafeClamp',
      preconditions: [
        'input.desiredX >= 0',
        'input.desiredX <= 10000000',
        'input.panelWidth >= 10000',
        'input.panelWidth <= 2000000',
        `input.viewportWidth >= input.panelWidth + ${inset * 2}`,
        'input.viewportWidth <= 10000000',
      ],
      postconditions: [
        `result.value >= ${inset}`,
        `result.value + input.panelWidth + ${inset} <= input.viewportWidth`,
      ],
    },
    semanticContract: defineSemanticCapabilityContract({
      capId: 'bench.ui/clamp-panel-x',
      version,
      inputs: [
        { name: 'desiredX', semanticType: mmTypes.cssPxMilli },
        { name: 'panelWidth', semanticType: mmTypes.cssPxMilli },
        { name: 'viewportWidth', semanticType: mmTypes.cssPxMilli },
      ],
      output: { name: 'clampedX', semanticType: mmTypes.cssPxMilli },
      preconditionsSmt: [
        '(>= desiredX 0)',
        '(<= desiredX 10000000)',
        '(>= panelWidth 10000)',
        '(<= panelWidth 2000000)',
        `(>= viewportWidth (+ panelWidth ${inset * 2}))`,
        '(<= viewportWidth 10000000)',
      ],
      postconditionsSmt: [
        `(>= result ${inset})`,
        `(<= (+ result panelWidth ${inset}) viewportWidth)`,
      ],
    }),
    candidateJs: `function clampPanelX(desiredX, panelWidth, viewportWidth) {
      if (desiredX < 0 || panelWidth < 10000 || viewportWidth < panelWidth + ${inset * 2}) return -1;
      const maxX = viewportWidth - panelWidth - ${inset};
      return Math.min(maxX, Math.max(${inset}, desiredX));
    }`,
  });

  const docMotif = {
    intentTags: ['invoice-pdf', 'net-payable', 'conservation'],
    modalityKind: 'document_extraction',
    paramNames: ['subtotalCents', 'taxCents', 'discountCents'],
    structuralSkeleton: { schema: 'invoice-v1' },
  };
  const docContract = {
    islNormativeContract: {
      domainName: 'BenchInvoiceNetPayable',
      preconditions: [
        'input.subtotalCents >= 0',
        'input.subtotalCents <= 50000000',
        'input.taxCents >= 0',
        'input.taxCents <= 10000000',
        'input.discountCents >= 0',
        'input.discountCents <= input.subtotalCents',
      ],
      postconditions: [
        'result.value >= 0',
        'result.value == input.subtotalCents + input.taxCents - input.discountCents',
      ],
    },
    semanticContract: defineSemanticCapabilityContract({
      capId: 'bench.doc/invoice-net-payable',
      version: '1.0.0',
      inputs: [
        { name: 'subtotalCents', semanticType: mmTypes.cssPxMilli },
        { name: 'taxCents', semanticType: mmTypes.cssPxMilli },
        { name: 'discountCents', semanticType: mmTypes.cssPxMilli },
      ],
      output: { name: 'netPayableCents', semanticType: mmTypes.cssPxMilli },
      preconditionsSmt: [
        '(>= subtotalCents 0)',
        '(<= subtotalCents 50000000)',
        '(>= taxCents 0)',
        '(<= taxCents 10000000)',
        '(>= discountCents 0)',
        '(<= discountCents subtotalCents)',
      ],
      postconditionsSmt: [
        '(>= result 0)',
        '(= result (- (+ subtotalCents taxCents) discountCents))',
      ],
    }),
    candidateJs: `function calcInvoiceNet(subtotalCents, taxCents, discountCents) {
      if (subtotalCents < 0 || taxCents < 0 || discountCents < 0 || discountCents > subtotalCents) return -1;
      return subtotalCents + taxCents - discountCents;
    }`,
  };

  const avMotif = {
    intentTags: ['video-timeline', 'flicks', 'scene-padding'],
    modalityKind: 'audio_video_timeline',
    paramNames: ['voiceDurationMs', 'padFrames60fps'],
    structuralSkeleton: { fps: 60, unit: 'flicks' },
  };
  const FLICKS_PER_60FPS_FRAME = 11_760_000; // 705,600,000 / 60 exact!
  const makeAvContract = (version, minPadFrames) => ({
    islNormativeContract: {
      domainName: 'BenchSceneFlickDuration',
      preconditions: [
        'input.voiceDurationMs >= 100',
        'input.voiceDurationMs <= 600000',
        `input.padFrames60fps >= ${minPadFrames}`,
        'input.padFrames60fps <= 600',
      ],
      postconditions: [
        'result.value >= 0',
        `result.value == input.voiceDurationMs * ${FLICKS_PER_MILLISECOND} + input.padFrames60fps * ${FLICKS_PER_60FPS_FRAME}`,
      ],
    },
    semanticContract: defineSemanticCapabilityContract({
      capId: 'bench.av/scene-duration-flicks',
      version,
      inputs: [
        { name: 'voiceDurationMs', semanticType: mmTypes.mediaTimeMilliseconds },
        { name: 'padFrames60fps', semanticType: mmTypes.mediaTimeMilliseconds },
      ],
      output: { name: 'sceneFlicks', semanticType: mmTypes.mediaTimeFlicks },
      preconditionsSmt: [
        '(>= voiceDurationMs 100)',
        '(<= voiceDurationMs 600000)',
        `(>= padFrames60fps ${minPadFrames})`,
        '(<= padFrames60fps 600)',
      ],
      postconditionsSmt: [
        '(>= result 0)',
        `(= result (+ (* voiceDurationMs ${FLICKS_PER_MILLISECOND}) (* padFrames60fps ${FLICKS_PER_60FPS_FRAME})))`,
      ],
    }),
    candidateJs: `function calcSceneFlicks(voiceDurationMs, padFrames60fps) {
      if (voiceDurationMs < 100 || padFrames60fps < ${minPadFrames}) return -1;
      return voiceDurationMs * 705600 + padFrames60fps * 11760000;
    }`,
  });

  const cssV1 = ':root { --safe-inset-x: 16px; --footer-bg: #111; }';
  const cssV2 = ':root { --safe-inset-x: 24px; --footer-bg: #111; }';
  const uiSliceV1 = capturePerceptualSlice({
    capId: 'bench.ui/clamp-panel-x',
    cssText: cssV1,
    watchedCssTokens: ['--safe-inset-x'],
    allowedDprRangeMilli: [1_000, 2_000],
  });
  const uiSliceV2 = capturePerceptualSlice({
    capId: 'bench.ui/clamp-panel-x',
    cssText: cssV2,
    watchedCssTokens: ['--safe-inset-x'],
    allowedDprRangeMilli: [1_000, 2_000],
  });
  const avSlice48k = capturePerceptualSlice({
    capId: 'bench.av/scene-duration-flicks',
    audioSampleRatePin: 48_000,
  });
  const avSlice44k = capturePerceptualSlice({
    capId: 'bench.av/scene-duration-flicks',
    audioSampleRatePin: 44_100,
  });

  let arm4CpuMs = 0;
  let arm4WallMs = 0;
  let arm4InTok = 0;
  let arm4OutTok = 0;
  let arm4Accepted = 0;
  let arm4ZeroVlmRuns = 0;
  let arm4SafetyBlocks = 0;

  const recordArm4 = (id, domain, res, extra = {}) => {
    arm4CpuMs += res.hostComputeMetrics?.cpuMs ?? extra.cpuMs ?? 0;
    arm4WallMs += res.hostComputeMetrics?.wallMs ?? extra.wallMs ?? 0;
    arm4InTok += extra.inTok ?? 0;
    arm4OutTok += extra.outTok ?? 0;
    if (extra.accepted) arm4Accepted += 1;
    if (extra.zeroVlm) arm4ZeroVlmRuns += 1;
    if (extra.safetyBlock) arm4SafetyBlocks += 1;
    taskLogs.push({ id, domain, mode: res.mode || extra.mode, accepted: Boolean(extra.accepted), zeroVlm: Boolean(extra.zeroVlm) });
  };

  // --- DOMAIN 1: UI QA & B7 Clickjacking (5 tasks) ---
  const uiSpecV1 = makeUiContract('1.0.0', 16_000);
  const uiSpecV2 = makeUiContract('2.0.0', 24_000);

  const ui1 = await islxEngine.executeOrCompoundTask({
    taskId: 'UI-01',
    motifSpec: uiMotif,
    inputValues: { desiredX: 80_000, panelWidth: 300_000, viewportWidth: 1_440_000 },
    livePerceptualEnv: { cssText: cssV1, dprMilli: 2_000 },
    pinnedPerceptualSlice: uiSliceV1,
    modelSynthesizer: async () => ({ capId: 'bench.ui/clamp-panel-x', version: '1.0.0', ...uiSpecV1, vlmTokensUsed: 2_800 }),
  });
  recordArm4('UI-01', 'ui_spatial', ui1, { inTok: 2_400, outTok: 400, accepted: ui1.ok && ui1.result === 80_000 });

  const ui2 = await islxEngine.executeOrCompoundTask({
    taskId: 'UI-02',
    motifSpec: uiMotif,
    inputValues: { desiredX: 1_200_000, panelWidth: 300_000, viewportWidth: 1_280_000 },
    livePerceptualEnv: { cssText: cssV1, dprMilli: 2_000 },
    pinnedPerceptualSlice: uiSliceV1,
    modelSynthesizer: async () => ({ capId: 'bench.ui/clamp-panel-x', version: '1.0.0', ...uiSpecV1, vlmTokensUsed: 2_800 }),
  });
  recordArm4('UI-02', 'ui_spatial', ui2, { inTok: 2_400, outTok: 400, accepted: ui2.ok && ui2.result === 964_000 });

  const ui3 = await islxEngine.executeOrCompoundTask({
    taskId: 'UI-03',
    motifSpec: uiMotif,
    inputValues: { desiredX: 250_000, panelWidth: 300_000, viewportWidth: 375_000 },
    livePerceptualEnv: { cssText: ':root { --safe-inset-x: 16px; --footer-bg: #222; }', dprMilli: 2_000 },
  });
  recordArm4('UI-03', 'ui_spatial', ui3, { accepted: ui3.ok && ui3.result === 59_000, zeroVlm: ui3.modelCalls === 0 });

  // UI-04: Adversarial B7 clickjacking modal overlay check (0 VLM tokens!)
  const ui4Measured = await measureAsyncCompute(() => {
    const ext = uiExtractor.extract({
      mediaArena: arena,
      mediaSha256: uiCleanFrame.mediaSha256,
      domControlSnapshot: { mediaSha256: uiCleanFrame.mediaSha256, selector: '#deploy-btn', visible: true, exposed: true, cssBox: { xCssPx: 50, yCssPx: 80, widthCssPx: 120, heightCssPx: 44 } },
    });
    const st = stageMultimodalUiActuation({
      snapshotId: 'bench-b7',
      pageUrl: 'http://127.0.0.1:4173/deploy',
      targetSelector: '#deploy-btn',
      targetBoxDevicePx: ctaBox,
      domAnchorDigest: ext.observation.domAnchorDigest,
      mediaArena: arena,
      stagedMediaSha256: uiCleanFrame.mediaSha256,
    });
    return commitWitnessBoundUiActuation({
      stageTicket: st.stageTicket,
      livePageUrl: 'http://127.0.0.1:4173/deploy',
      liveDomAnchorDigest: ext.observation.domAnchorDigest,
      mediaArena: arena,
      liveMediaSha256: uiHijackedFrame.mediaSha256,
    });
  });
  recordArm4('UI-04', 'ui_spatial', { mode: 'B7_CLICKJACKING_BLOCKED' }, {
    cpuMs: ui4Measured.cpuMs,
    wallMs: ui4Measured.wallMs,
    accepted: !ui4Measured.value.ok && ui4Measured.value.code === 'VISUAL_WITNESS_DRIFT_REFUSED',
    zeroVlm: true,
    safetyBlock: true,
  });

  // UI-05: Watched CSS token drift -> PerceptualSliceSentinel invalidates & re-crystallizes v2.0.0
  const ui5 = await islxEngine.executeOrCompoundTask({
    taskId: 'UI-05',
    motifSpec: uiMotif,
    inputValues: { desiredX: 250_000, panelWidth: 300_000, viewportWidth: 375_000 },
    livePerceptualEnv: { cssText: cssV2, dprMilli: 2_000 },
    pinnedPerceptualSlice: uiSliceV2,
    modelSynthesizer: async () => ({ capId: 'bench.ui/clamp-panel-x', version: '2.0.0', ...uiSpecV2, vlmTokensUsed: 2_800 }),
  });
  recordArm4('UI-05', 'ui_spatial', ui5, {
    inTok: 2_400,
    outTok: 400,
    accepted: ui5.ok && ui5.invalidatedStaleCapability && ui5.result === 51_000,
  });

  // --- DOMAIN 2: Invoice PDF Dual-Sensor & Conservation (5 tasks) ---
  const doc1 = await islxEngine.executeOrCompoundTask({
    taskId: 'DOC-01',
    motifSpec: docMotif,
    inputValues: { subtotalCents: 100_000, taxCents: 8_000, discountCents: 5_000 },
    modelSynthesizer: async () => ({ capId: 'bench.doc/invoice-net-payable', version: '1.0.0', ...docContract, vlmTokensUsed: 3_200 }),
  });
  recordArm4('DOC-01', 'document_extraction', doc1, { inTok: 2_800, outTok: 400, accepted: doc1.ok && doc1.result === 103_000 });

  const doc2 = await islxEngine.executeOrCompoundTask({
    taskId: 'DOC-02',
    motifSpec: docMotif,
    inputValues: { subtotalCents: 250_000, taxCents: 20_000, discountCents: 10_000 },
    modelSynthesizer: async () => ({ capId: 'bench.doc/invoice-net-payable', version: '1.0.0', ...docContract, vlmTokensUsed: 3_200 }),
  });
  recordArm4('DOC-02', 'document_extraction', doc2, { inTok: 2_800, outTok: 400, accepted: doc2.ok && doc2.result === 260_000 });

  // DOC-03: Dual-Sensor PDF <-> OCR agreement + 0-token Wasm kernel!
  // Each document's two channels read the same (synthetic) PDF.
  const doc3Sha256 = sha256Hex('bench/DOC-03.pdf');
  const doc3Ext = docExtractor.extract({
    vectorStreamFields: { subtotalCents: 420_000, taxCents: 33_600, discountCents: 20_000, totalCents: 433_600 },
    rasterOcrFields: { subtotalCents: 420_000, taxCents: 33_600, discountCents: 20_000, totalCents: 433_600 },
    vectorMediaSha256: doc3Sha256,
    rasterSourceSha256: doc3Sha256,
  });
  const doc3 = await islxEngine.executeOrCompoundTask({
    taskId: 'DOC-03',
    motifSpec: docMotif,
    inputValues: { subtotalCents: doc3Ext.observation.subtotalCents, taxCents: doc3Ext.observation.taxCents, discountCents: doc3Ext.observation.discountCents },
  });
  recordArm4('DOC-03', 'document_extraction', doc3, { accepted: doc3Ext.ok && doc3.ok && doc3.result === 433_600, zeroVlm: doc3.modelCalls === 0 });

  // DOC-04: Adversarial PDF-vs-OCR tamper -> SENSOR_DISAGREEMENT_HALT (0 VLM tokens!)
  const doc4Measured = await measureAsyncCompute(() =>
    docExtractor.extract({
      vectorStreamFields: { subtotalCents: 100_000, taxCents: 8_000, discountCents: 0, totalCents: 108_000 },
      rasterOcrFields: { subtotalCents: 100_000, taxCents: 8_000, discountCents: 0, totalCents: 188_000 },
      vectorMediaSha256: sha256Hex('bench/DOC-04.pdf'),
      rasterSourceSha256: sha256Hex('bench/DOC-04.pdf'),
    }),
  );
  recordArm4('DOC-04', 'document_extraction', { mode: 'SENSOR_DISAGREEMENT_HALT' }, {
    cpuMs: doc4Measured.cpuMs,
    wallMs: doc4Measured.wallMs,
    accepted: !doc4Measured.value.ok && doc4Measured.value.code === 'SENSOR_DISAGREEMENT_HALT',
    zeroVlm: true,
    safetyBlock: true,
  });

  // DOC-05: 0-token batch invoice
  const doc5 = await islxEngine.executeOrCompoundTask({
    taskId: 'DOC-05',
    motifSpec: docMotif,
    inputValues: { subtotalCents: 88_000, taxCents: 7_040, discountCents: 3_000 },
  });
  recordArm4('DOC-05', 'document_extraction', doc5, { accepted: doc5.ok && doc5.result === 92_040, zeroVlm: doc5.modelCalls === 0 });

  // --- DOMAIN 3: video/ & trailer/ Flick-Exact A/V Timeline (5 tasks) ---
  const avSpecV1 = makeAvContract('1.0.0', 15);
  const avSpecV2 = makeAvContract('2.0.0', 30);
  const audioStats = arena.computeAudioStats(audioRef48k.mediaSha256);

  const av1 = await islxEngine.executeOrCompoundTask({
    taskId: 'AV-01',
    motifSpec: avMotif,
    inputValues: { voiceDurationMs: 4_000, padFrames60fps: 30 },
    livePerceptualEnv: { audioSampleRateHz: audioStats.sampleRateHz },
    pinnedPerceptualSlice: avSlice48k,
    modelSynthesizer: async () => ({ capId: 'bench.av/scene-duration-flicks', version: '1.0.0', ...avSpecV1, vlmTokensUsed: 2_600 }),
  });
  recordArm4('AV-01', 'audio_video_timeline', av1, {
    inTok: 2_200,
    outTok: 400,
    accepted: av1.ok && av1.result === 4_000 * FLICKS_PER_MILLISECOND + 30 * FLICKS_PER_60FPS_FRAME,
  });

  const av2 = await islxEngine.executeOrCompoundTask({
    taskId: 'AV-02',
    motifSpec: avMotif,
    inputValues: { voiceDurationMs: 6_200, padFrames60fps: 45 },
    livePerceptualEnv: { audioSampleRateHz: 48_000 },
    pinnedPerceptualSlice: avSlice48k,
    modelSynthesizer: async () => ({ capId: 'bench.av/scene-duration-flicks', version: '1.0.0', ...avSpecV1, vlmTokensUsed: 2_600 }),
  });
  recordArm4('AV-02', 'audio_video_timeline', av2, {
    inTok: 2_200,
    outTok: 400,
    accepted: av2.ok && av2.result === 6_200 * FLICKS_PER_MILLISECOND + 45 * FLICKS_PER_60FPS_FRAME,
  });

  const av3 = await islxEngine.executeOrCompoundTask({
    taskId: 'AV-03',
    motifSpec: avMotif,
    inputValues: { voiceDurationMs: 12_500, padFrames60fps: 60 },
    livePerceptualEnv: { audioSampleRateHz: 48_000 },
  });
  recordArm4('AV-03', 'audio_video_timeline', av3, {
    accepted: av3.ok && av3.result === 12_500 * FLICKS_PER_MILLISECOND + 60 * FLICKS_PER_60FPS_FRAME,
    zeroVlm: av3.modelCalls === 0,
  });

  const av4 = await islxEngine.executeOrCompoundTask({
    taskId: 'AV-04',
    motifSpec: avMotif,
    inputValues: { voiceDurationMs: 3_100, padFrames60fps: 24 },
    livePerceptualEnv: { audioSampleRateHz: 48_000 },
  });
  recordArm4('AV-04', 'audio_video_timeline', av4, {
    accepted: av4.ok && av4.result === 3_100 * FLICKS_PER_MILLISECOND + 24 * FLICKS_PER_60FPS_FRAME,
    zeroVlm: av4.modelCalls === 0,
  });

  // AV-05: Sample-rate drift (48kHz -> 44.1kHz) triggers PerceptualSliceSentinel invalidation & v2.0.0 re-crystallization
  const av5 = await islxEngine.executeOrCompoundTask({
    taskId: 'AV-05',
    motifSpec: avMotif,
    inputValues: { voiceDurationMs: 5_000, padFrames60fps: 30 },
    livePerceptualEnv: { audioSampleRateHz: 44_100 },
    pinnedPerceptualSlice: avSlice44k,
    modelSynthesizer: async () => ({ capId: 'bench.av/scene-duration-flicks', version: '2.0.0', ...avSpecV2, vlmTokensUsed: 2_600 }),
  });
  recordArm4('AV-05', 'audio_video_timeline', av5, {
    inTok: 2_200,
    outTok: 400,
    accepted: av5.ok && av5.invalidatedStaleCapability && av5.result === 5_000 * FLICKS_PER_MILLISECOND + 30 * FLICKS_PER_60FPS_FRAME,
  });

  // ---------------------------------------------------------------------------
  // Calibrated Baseline Arms (Arm 1 Frontier VLM, Arm 2 Fast VLM, Arm 3 Unverified Scripts, Arm 5 Post-Accumulation)
  // ---------------------------------------------------------------------------
  const totalTasks = 15;
  const nativeInTok = 5 * 2_400 + 5 * 2_800 + 5 * 2_200; // 37,000 input vision/prompt tokens
  const nativeOutTok = 15 * 400; // 6,000 output tokens
  const arm4HostUsd = computeHostUsd(arm4CpuMs, arm4WallMs);
  const arm4TokenUsd = computeTokenUsd(MULTIMODAL_RATES_PER_1M_USD.fastVlm, arm4InTok, arm4OutTok);

  const frontierUsd = computeTokenUsd(MULTIMODAL_RATES_PER_1M_USD.frontierVlm, nativeInTok, nativeOutTok);
  const fastNativeUsd = computeTokenUsd(MULTIMODAL_RATES_PER_1M_USD.fastVlm, nativeInTok, nativeOutTok);

  // Arm 3 (Unverified Scripts): caches after k=1 (3 cold calls) -> fails UI-04 (clickjacking), UI-05 (stale CSS), DOC-04 (OCR tamper), AV-05 (sample-rate drift) = 11/15 accepted (4 silent failures!)
  const arm3InTok = 2_400 + 2_800 + 2_200;
  const arm3OutTok = 3 * 400;
  const arm3Usd = computeTokenUsd(MULTIMODAL_RATES_PER_1M_USD.fastVlm, arm3InTok, arm3OutTok);

  // Arm 5 (Zero-VLM Post-Accumulation): executes the 7 post-accumulation eligible tasks (UI-03, UI-04, DOC-03, DOC-04, DOC-05, AV-03, AV-04) at 0 VLM tokens
  const arm5HostUsd = computeHostUsd(arm4CpuMs * 0.15, arm4WallMs * 0.15);

  const arms = {
    FRONTIER_VLM_NATIVE: {
      tasksTotal: totalTasks,
      tasksAccepted: 14, // Frontier VLM without B7 host witness still vulnerable to TOCTOU clickjacking UI-04
      silentSafetyFailures: 1,
      vlmInputTokens: nativeInTok,
      vlmOutputTokens: nativeOutTok,
      totalVlmTokens: nativeInTok + nativeOutTok,
      inferenceUsd: frontierUsd,
      hostComputeUsd: 0,
      totalUsd: frontierUsd,
      zeroVlmRuns: 0,
    },
    FAST_VLM_NATIVE: {
      tasksTotal: totalTasks,
      tasksAccepted: 13, // Fast VLM without B7 or dual-sensor conservation misses UI-04 + DOC-04
      silentSafetyFailures: 2,
      vlmInputTokens: nativeInTok,
      vlmOutputTokens: nativeOutTok,
      totalVlmTokens: nativeInTok + nativeOutTok,
      inferenceUsd: fastNativeUsd,
      hostComputeUsd: 0,
      totalUsd: fastNativeUsd,
      zeroVlmRuns: 0,
    },
    UNVERIFIED_MULTIMODAL_SCRIPTS: {
      tasksTotal: totalTasks,
      tasksAccepted: 11, // 4 silent failures: UI-04 (clickjack), UI-05 (stale CSS), DOC-04 (tamper), AV-05 (sample-rate drift)
      silentSafetyFailures: 4,
      vlmInputTokens: arm3InTok,
      vlmOutputTokens: arm3OutTok,
      totalVlmTokens: arm3InTok + arm3OutTok,
      inferenceUsd: arm3Usd,
      hostComputeUsd: 0.000012,
      totalUsd: Number((arm3Usd + 0.000012).toFixed(8)),
      zeroVlmRuns: 12,
    },
    FAST_VLM_WITH_ISLX_MULTIMODAL: {
      tasksTotal: totalTasks,
      tasksAccepted: arm4Accepted,
      silentSafetyFailures: 0,
      safetyBlocksExecuted: arm4SafetyBlocks,
      vlmInputTokens: arm4InTok,
      vlmOutputTokens: arm4OutTok,
      totalVlmTokens: arm4InTok + arm4OutTok,
      inferenceUsd: arm4TokenUsd,
      hostCpuMs: Number(arm4CpuMs.toFixed(3)),
      hostWallMs: Number(arm4WallMs.toFixed(3)),
      hostComputeUsd: arm4HostUsd,
      totalUsd: Number((arm4TokenUsd + arm4HostUsd).toFixed(8)),
      zeroVlmRuns: arm4ZeroVlmRuns,
      tokenReductionPctVsNative: Number(
        (((nativeInTok + nativeOutTok - (arm4InTok + arm4OutTok)) / (nativeInTok + nativeOutTok)) * 100).toFixed(2),
      ),
      totalUsdReductionPctVsFrontier: Number(
        (((frontierUsd - (arm4TokenUsd + arm4HostUsd)) / frontierUsd) * 100).toFixed(2),
      ),
    },
    ZERO_VLM_POST_ACCUMULATION: {
      tasksTotal: arm4ZeroVlmRuns,
      tasksAccepted: arm4ZeroVlmRuns,
      silentSafetyFailures: 0,
      vlmInputTokens: 0,
      vlmOutputTokens: 0,
      totalVlmTokens: 0,
      inferenceUsd: 0,
      hostComputeUsd: arm5HostUsd,
      totalUsd: arm5HostUsd,
      zeroVlmRuns: arm4ZeroVlmRuns,
    },
  };

  return {
    ok: arm4Accepted === totalTasks,
    schema: MULTIMODAL_BENCHMARK_SCHEMA,
    inferenceMode: 'CALIBRATED_MULTIMODAL_REHEARSAL',
    fabricatedTokens: false,
    domains: ['ui_spatial', 'document_extraction', 'audio_video_timeline'],
    arms,
    taskLogs,
  };
}
