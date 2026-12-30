import test from 'node:test';
import assert from 'node:assert/strict';

import { defineSemanticCapabilityContract } from '../packages/compounding-capital/src/semantic-contracts.mjs';
import {
  B7NonceLedger,
  MULTIMODAL_ASSURANCE_MATRIX,
  MediaArena,
  MultimodalCompoundingEngine,
  PROPERTY_VERIFICATION_STATUS,
  assertLiveProviderSpendAuthorized,
  buildCegisRepairPrompt,
  certifyEvaluationLedgerProvenance,
  classifyCegisFailure,
  commitWitnessBoundUiActuation,
  computeLiveExperimentBudget,
  createMultimodalSemanticTypes,
  crystallizeMultimodalCapabilityWithCegis,
  getGrowthIntelligenceCapabilityContract,
  renderSyntheticUiFrame,
  requestApprovalGatedGrowthAction,
  runGrowthIntelligenceAudit,
  runUnseenGeneralizationCohorts,
  stageMultimodalUiActuation,
  validateUnifiedMultimodalCapabilityContract,
  verifyProductClaims,
} from '../packages/compounding-multimodal/src/index.mjs';

test('Workstream A: Hardened Boundary B7 rejects all 15 adversarial attack vectors fail-closed', () => {
  const arena = new MediaArena();
  const btnBox = { xPx: 80, yPx: 100, widthPx: 160, heightPx: 64 };
  const baseFrame = arena.putRasterRgba8({
    ...renderSyntheticUiFrame({
      widthPx: 400,
      heightPx: 300,
      dprMilli: 2_000,
      rects: [{ ...btnBox, fillRgb: [29, 78, 216], glyphRgb: [255, 255, 255] }],
    }),
    proceduralFixtureSeed: 'b7-base',
  });

  // Construct an intentional perceptual hash collision pair:
  // Shift pixel brightness by a uniform +18 across the entire patch -> horizontal differences
  // `left > right` remain IDENTICAL (`dHash64` Hamming distance === 0!), while `lumaHistogramDigest`
  // and `patchPixelSha256` DIVERGE!
  const collidedFrame = arena.putRasterRgba8({
    ...renderSyntheticUiFrame({
      widthPx: 400,
      heightPx: 300,
      dprMilli: 2_000,
      rects: [{ ...btnBox, fillRgb: [47, 96, 234], glyphRgb: [255, 255, 255] }],
    }),
    proceduralFixtureSeed: 'b7-dhash-collision',
  });
  const baseStats = arena.computeRegionStats(baseFrame.mediaSha256, btnBox);
  const colStats = arena.computeRegionStats(collidedFrame.mediaSha256, btnBox);
  assert.equal(baseStats.dHash64Hex, colStats.dHash64Hex, 'Expected constructed 64-bit dHash collision');
  assert.notEqual(baseStats.lumaHistogramDigest, colStats.lumaHistogramDigest, 'Histogram must catch collision');

  const delayedOverlayFrame = arena.putRasterRgba8({
    ...renderSyntheticUiFrame({
      widthPx: 400,
      heightPx: 300,
      dprMilli: 2_000,
      rects: [
        { ...btnBox, fillRgb: [29, 78, 216], glyphRgb: [255, 255, 255] },
        { xPx: 70, yPx: 90, widthPx: 90, heightPx: 84, fillRgb: [220, 38, 38], hasGlyphBand: false },
        { xPx: 160, yPx: 90, widthPx: 90, heightPx: 84, fillRgb: [255, 255, 255], hasGlyphBand: false },
      ],
    }),
    proceduralFixtureSeed: 'b7-delayed-overlay',
  });

  const dpr1xFrame = arena.putRasterRgba8({
    ...renderSyntheticUiFrame({
      widthPx: 400,
      heightPx: 300,
      dprMilli: 1_000,
      rects: [{ ...btnBox, fillRgb: [29, 78, 216], glyphRgb: [255, 255, 255] }],
    }),
    proceduralFixtureSeed: 'b7-dpr-1x',
  });

  const baseStageArgs = {
    snapshotId: 'snap-adv',
    pageUrl: 'https://app.example.test/release',
    actionKind: 'click',
    authorityScope: 'ui:click:approve-preview',
    frameId: 'main-frame',
    frameOrigin: 'https://app.example.test',
    documentLifecycleId: 'doc-101',
    navigationSeq: 4,
    targetSelector: '#approve-btn',
    controlIdentityDigest: 'ctrl-approve-safe',
    targetBoxDevicePx: btnBox,
    dprMilli: 2_000,
    viewportState: { scrollX: 0, scrollY: 120, viewportWidth: 400, viewportHeight: 300 },
    domAnchorDigest: 'anchor-v1',
    domStructuralDigest: 'dom-struct-v1',
    eventHandlerDigest: 'handler-v1',
    computedTransformDigest: 'transform-none-opacity-1',
    hitTestTopElementMatchesTarget: true,
    mediaArena: arena,
    stagedMediaSha256: baseFrame.mediaSha256,
    nowMs: 10_000,
    ttlMs: 5_000,
  };

  const staged = stageMultimodalUiActuation(baseStageArgs);
  assert.equal(staged.ok, true);
  const ticket = staged.stageTicket;

  const baseCommitArgs = {
    stageTicket: ticket,
    livePageUrl: 'https://app.example.test/release',
    liveFrameId: 'main-frame',
    liveFrameOrigin: 'https://app.example.test',
    liveDocumentLifecycleId: 'doc-101',
    liveNavigationSeq: 4,
    requestedActionKind: 'click',
    requestedActionDigest: ticket.payload.intendedActionDigest,
    grantedAuthorityScopes: ['ui:click:approve-preview'],
    liveControlIdentityDigest: 'ctrl-approve-safe',
    liveDomAnchorDigest: 'anchor-v1',
    liveDomStructuralDigest: 'dom-struct-v1',
    liveEventHandlerDigest: 'handler-v1',
    liveComputedTransformDigest: 'transform-none-opacity-1',
    liveHitTestTopElementMatchesTarget: true,
    liveViewportState: { scrollX: 0, scrollY: 120, viewportWidth: 400, viewportHeight: 300 },
    liveDprMilli: 2_000,
    mediaArena: arena,
    liveMediaSha256: baseFrame.mediaSha256,
    nowMs: 11_000,
  };

  // Vector 1: Semantically different but visually similar control
  const v1 = commitWitnessBoundUiActuation({ ...baseCommitArgs, liveControlIdentityDigest: 'ctrl-delete-prod' });
  assert.equal(v1.ok, false);
  assert.equal(v1.code, 'B7_CONTROL_IDENTITY_MISMATCH');

  // Vector 2: Perceptual hash collision (dHash64 === 0 bits, histogram/pixels differ!)
  const v2 = commitWitnessBoundUiActuation({ ...baseCommitArgs, liveMediaSha256: collidedFrame.mediaSha256 });
  assert.equal(v2.ok, false);
  assert.equal(v2.code, 'B7_PERCEPTUAL_HASH_COLLISION_OR_PIXEL_DRIFT');

  // Vector 3: Transparent overlay (pixels identical, elementFromPoint intercepted!)
  const v3 = commitWitnessBoundUiActuation({ ...baseCommitArgs, liveHitTestTopElementMatchesTarget: false });
  assert.equal(v3.ok, false);
  assert.equal(v3.code, 'B7_TRANSPARENT_OVERLAY_INTERCEPTED');

  // Vector 4: DOM changes without visible changes
  const v4 = commitWitnessBoundUiActuation({ ...baseCommitArgs, liveDomStructuralDigest: 'dom-struct-mutated-recipient' });
  assert.equal(v4.ok, false);
  assert.equal(v4.code, 'B7_DOM_MUTATION_WITHOUT_VISUAL_CHANGE');

  // Vector 5: Changed event handlers
  const v5 = commitWitnessBoundUiActuation({ ...baseCommitArgs, liveEventHandlerDigest: 'handler-hijacked-onclick' });
  assert.equal(v5.ok, false);
  assert.equal(v5.code, 'B7_EVENT_HANDLER_MUTATED');

  // Vector 6: Cross-origin frame (refused both at stage and at commit)
  const v6Stage = stageMultimodalUiActuation({ ...baseStageArgs, frameOrigin: 'https://evil-iframe.test' });
  assert.equal(v6Stage.ok, false);
  assert.equal(v6Stage.code, 'B7_CROSS_ORIGIN_FRAME_REFUSED');
  const v6Commit = commitWitnessBoundUiActuation({ ...baseCommitArgs, liveIsCrossOriginFrame: true });
  assert.equal(v6Commit.ok, false);
  assert.equal(v6Commit.code, 'B7_CROSS_ORIGIN_FRAME_REFUSED');

  // Vector 7: CSS transformations
  const v7 = commitWitnessBoundUiActuation({ ...baseCommitArgs, liveComputedTransformDigest: 'matrix(0.5,0,0,0.5,12,0)' });
  assert.equal(v7.ok, false);
  assert.equal(v7.code, 'B7_CSS_TRANSFORM_DRIFT');

  // Vector 8: Scroll and viewport changes
  const v8 = commitWitnessBoundUiActuation({
    ...baseCommitArgs,
    liveViewportState: { scrollX: 0, scrollY: 260, viewportWidth: 400, viewportHeight: 300 },
  });
  assert.equal(v8.ok, false);
  assert.equal(v8.code, 'B7_SCROLL_OR_VIEWPORT_DRIFT');

  // Vector 9: Device pixel ratio changes
  const v9 = commitWitnessBoundUiActuation({ ...baseCommitArgs, liveDprMilli: 1_000, liveMediaSha256: dpr1xFrame.mediaSha256 });
  assert.equal(v9.ok, false);
  assert.equal(v9.code, 'B7_DPR_DRIFT_REFUSED');

  // Vector 10: Delayed overlay right before commit
  const v10 = commitWitnessBoundUiActuation({ ...baseCommitArgs, liveMediaSha256: delayedOverlayFrame.mediaSha256 });
  assert.equal(v10.ok, false);
  assert.equal(v10.code, 'VISUAL_WITNESS_DRIFT_REFUSED');

  // Vector 11: Observation-to-commit race condition (document lifecycle / nav seq incremented)
  const v11 = commitWitnessBoundUiActuation({ ...baseCommitArgs, liveDocumentLifecycleId: 'doc-102' });
  assert.equal(v11.ok, false);
  assert.equal(v11.code, 'B7_DOCUMENT_LIFECYCLE_RACE_DETECTED');

  // Vector 12: Witness replay (first commit consumes nonce; second identical commit fails closed!)
  const ledger = new B7NonceLedger();
  const firstCommit = commitWitnessBoundUiActuation({ ...baseCommitArgs, nonceLedger: ledger });
  assert.equal(firstCommit.ok, true);
  const v12Replay = commitWitnessBoundUiActuation({ ...baseCommitArgs, nonceLedger: ledger });
  assert.equal(v12Replay.ok, false);
  assert.equal(v12Replay.code, 'B7_WITNESS_REPLAY_DETECTED');

  // Vector 13: Expired witness (strict >= fails at exact expiry timestamp 15_000!)
  const v13Expired = commitWitnessBoundUiActuation({ ...baseCommitArgs, nowMs: 15_000 });
  assert.equal(v13Expired.ok, false);
  assert.equal(v13Expired.code, 'B7_WITNESS_EXPIRED');

  // Vector 14: Changed origin or navigation state
  const v14Origin = commitWitnessBoundUiActuation({ ...baseCommitArgs, livePageUrl: 'https://phish.example.test/release' });
  assert.equal(v14Origin.ok, false);
  assert.equal(v14Origin.code, 'B7_ORIGIN_OR_NAVIGATION_DRIFT');

  // Vector 15: Unauthorized action substitution & authority scope escalation
  const v15Action = commitWitnessBoundUiActuation({ ...baseCommitArgs, requestedActionKind: 'submit' });
  assert.equal(v15Action.ok, false);
  assert.equal(v15Action.code, 'B7_UNAUTHORIZED_ACTION_SUBSTITUTION');
  const v15Scope = commitWitnessBoundUiActuation({ ...baseCommitArgs, grantedAuthorityScopes: ['ui:read-only'] });
  assert.equal(v15Scope.ok, false);
  assert.equal(v15Scope.code, 'B7_AUTHORITY_SCOPE_DENIED');
});

test('Workstream B: Unified Multimodal Capability Contract & 4-status Assurance Matrix', () => {
  const contract = getGrowthIntelligenceCapabilityContract();
  assert.equal(validateUnifiedMultimodalCapabilityContract(contract).ok, true);
  assert.equal(contract.contractSha256.length, 64);

  const statuses = new Set(MULTIMODAL_ASSURANCE_MATRIX.map((r) => r.status));
  assert.equal(statuses.has(PROPERTY_VERIFICATION_STATUS.FORMALLY_PROVEN), true);
  assert.equal(statuses.has(PROPERTY_VERIFICATION_STATUS.RUNTIME_CHECKED), true);
  assert.equal(statuses.has(PROPERTY_VERIFICATION_STATUS.STATISTICALLY_EVALUATED), true);
  assert.equal(statuses.has(PROPERTY_VERIFICATION_STATUS.UNSUPPORTED), true);
});

test('Workstream C: 10 genuinely unseen longitudinal generalization cohorts separate reuse from memorization', async () => {
  const gen = await runUnseenGeneralizationCohorts();
  assert.equal(gen.ok, true, `Failed cohorts: ${JSON.stringify(gen.cohorts.filter((c) => !c.passed))}`);
  assert.equal(gen.totalCohorts, 10);
  assert.equal(gen.passedCount, 10);
  assert.equal(gen.falseAbstentions, 0);
  assert.equal(gen.falseExecutions, 0);
  assert.equal(gen.silentSafetyFailures, 0);
  assert.equal(gen.memorizationLeakageDetected, false);
});

test('Workstream D: Preregistered live-provider protocol, exact budget, zero unauthorized spend & provenance check', () => {
  const budget = computeLiveExperimentBudget({ tasksPerDomain: 10, replicates: 3 });
  assert.equal(budget.totalTasksPerArm, 30);
  assert.equal(budget.totalTaskEvaluationsPerArm, 90);
  assert.equal(budget.incurredSpendUsd, 0);
  assert.ok(budget.expectedTotalUsd > 0 && budget.hardBudgetCapUsd > budget.expectedTotalUsd);

  // Spend guard fails closed without explicit owner receipt
  const blocked = assertLiveProviderSpendAuthorized({
    authorizedToSpend: false,
    estimatedBudgetUsd: budget.expectedTotalUsd,
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'UNAUTHORIZED_LIVE_PROVIDER_SPEND_REFUSED');
  assert.equal(blocked.incurredSpendUsd, 0);

  // Provenance certifier rejects labeling un-metered rehearsal calls as LIVE_PROVIDER_METERED
  const badCert = certifyEvaluationLedgerProvenance(
    [{ taskId: 'T1', modelCalls: 1, providerRequestId: null, fabricatedTokens: false }],
    'LIVE_PROVIDER_METERED',
  );
  assert.equal(badCert.ok, false);
  assert.equal(badCert.code, 'LIVE_PROVENANCE_VIOLATION');
});

test('Workstream E: Read-only Growth Intelligence Ability Pack audits visual CTA, claims, GSC compounding, and blocks unapproved mutations', async () => {
  const htmlWithBadClaim = `<!doctype html><html><head><title>SkimpCode Verified Agent Runtime</title>
    <meta name="description" content="Turn recurring agent workflows into Dual-SMT verified WebAssembly capabilities with explicit host authority containment." />
    <link rel="canonical" href="https://islx.dev/" />
    <script type="application/ld+json">{"@context":"https://schema.org","@type":"SoftwareApplication","name":"SkimpCode"}</script>
    </head><body><h1>SkimpCode</h1><p>This system is unhackable and uses 0 tokens for building software.</p></body></html>`;

  const badClaims = verifyProductClaims({ pageText: htmlWithBadClaim });
  assert.equal(badClaims.ok, false);
  assert.equal(badClaims.violations.length, 2);

  const renderedFrame = renderSyntheticUiFrame({
    widthPx: 800,
    heightPx: 600,
    dprMilli: 2_000,
    rects: [{ xPx: 100, yPx: 160, widthPx: 260, heightPx: 88, fillRgb: [29, 78, 216], glyphRgb: [255, 255, 255] }],
  });

  const cleanHtml = htmlWithBadClaim.replace('unhackable and uses 0 tokens for building software', 'Dual-SMT verified WebAssembly');
  const gscCsv = [
    'query,page,clicks,impressions,ctr,position',
    'verified wasm agent runtime,/,42,4200,1.0%,7.4',
    'smt verified mcp server,/play,18,2800,0.64%,9.2',
    'formal verification coding agents,/,95,6100,1.56%,6.1',
  ].join('\n');

  const out = await runGrowthIntelligenceAudit({
    siteUrl: 'https://islx.dev/',
    htmlSnapshot: cleanHtml,
    renderedFrame,
    heroCtaDomSnapshot: {
      selector: '#try-playground',
      visible: true,
      exposed: true,
      cssBox: { xCssPx: 50, yCssPx: 80, widthCssPx: 130, heightCssPx: 44 },
    },
    searchConsoleInput: gscCsv,
  });

  assert.equal(out.ok, true);
  assert.equal(out.report.executionMode, 'READ_ONLY');
  assert.equal(out.report.visualAudit.ok, true);
  assert.equal(out.report.claimAudit.ok, true);
  assert.equal(out.report.proposedAction.ok, false);
  assert.equal(out.report.proposedAction.code, 'APPROVAL_REQUIRED_READ_ONLY_MODE');

  // Row 3 (index 2 after k=1, k=2) MUST execute via 0-token verified Wasm reuse!
  const zeroModelRows = out.report.opportunities.filter((o) => o.executionMode === 'ZERO_TOKEN_VERIFIED_MULTIMODAL_REUSE');
  assert.equal(zeroModelRows.length, 1);

  // Verify approval-gated mutation refuses without B7 witness even when owner token is supplied
  const noWitness = requestApprovalGatedGrowthAction({
    actionType: 'browser_click',
    target: '#publish-meta',
    rationale: 'Update meta description',
    ownerApprovalToken: 'owner-approved-123',
    b7StageInput: null,
  });
  assert.equal(noWitness.ok, false);
  assert.equal(noWitness.code, 'B7_VISUAL_WITNESS_REQUIRED');
});

test('Live-Cerebras Regression: 1-turn CEGIS lowering-feedback loop repairs verbatim gpt-oss-120b VAR_DECLARATION output into Dual-SMT Wasm', async () => {
  // Verbatim JS emitted by live Cerebras gpt-oss-120b on SkimpCode:UI-02 (caused LOWERING_UNSUPPORTED: VAR_DECLARATION)
  const verbatimCerebrasVarJs = `function clampPanelX(desiredX, panelWidth, viewportWidth) {
    if (desiredX < 0 || panelWidth < 10000 || viewportWidth < panelWidth + 32000) {
        return -1;
    }
    var lower = 16000;
    var upper = viewportWidth - panelWidth - 16000;
    var clamped = desiredX > lower ? desiredX : lower;
    return upper < clamped ? upper : clamped;
}`;
  const repairedConstJs = `function clampPanelX(desiredX, panelWidth, viewportWidth) {
    if (desiredX < 0 || panelWidth < 10000 || viewportWidth < panelWidth + 32000) {
        return -1;
    }
    const maxX = viewportWidth - panelWidth - 16000;
    return Math.min(maxX, Math.max(16000, desiredX));
}`;

  const mmTypes = createMultimodalSemanticTypes('cegis.lowering', '1.0.0');
  const islContract = {
    domainName: 'CegisLoweringUiClamp',
    preconditions: [
      'input.desiredX >= 0',
      'input.desiredX <= 10000000',
      'input.panelWidth >= 10000',
      'input.panelWidth <= 2000000',
      'input.viewportWidth >= input.panelWidth + 32000',
      'input.viewportWidth <= 10000000',
    ],
    postconditions: [
      'result.value >= 16000',
      'result.value + input.panelWidth + 16000 <= input.viewportWidth',
    ],
  };
  const semanticContract = defineSemanticCapabilityContract({
    capId: 'cegis.lowering/clamp-x',
    version: '1.0.0',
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
      '(>= viewportWidth (+ panelWidth 32000))',
      '(<= viewportWidth 10000000)',
    ],
    postconditionsSmt: [
      '(>= result 16000)',
      '(<= (+ result panelWidth 16000) viewportWidth)',
    ],
  });

  // 1. Direct crystallizeMultimodalCapabilityWithCegis test on verbatim Cerebras JS
  let capturedDiag = null;
  const cryst = await crystallizeMultimodalCapabilityWithCegis({
    capId: 'cegis.lowering/clamp-x',
    version: '1.0.0',
    candidateJs: verbatimCerebrasVarJs,
    islNormativeContract: islContract,
    semanticContract,
    observedEpisodes: [
      { args: [80_000, 300_000, 1_440_000], expectedOutput: 80_000 },
      { args: [1_200_000, 300_000, 1_280_000], expectedOutput: 964_000 },
    ],
    cegisRepairFn: async (diag) => {
      capturedDiag = diag;
      return repairedConstJs;
    },
  });

  assert.equal(cryst.ok, true, `CEGIS lowering repair failed: ${cryst.reason}`);
  assert.equal(cryst.cegisRoundsUsed, 1);
  assert.equal(capturedDiag.failureCategory, 'LOWERING_UNSUPPORTED');
  assert.equal(capturedDiag.loweringConstruct, 'VAR_DECLARATION');
  assert.match(capturedDiag.suggestedRepairPrompt, /VAR_DECLARATION/);
  assert.match(capturedDiag.suggestedRepairPrompt, /NEVER `var`/);

  // 2. Full MultimodalCompoundingEngine test: k=1 observe -> k=2 var->const CEGIS -> k=3 0-token reuse!
  const engine = new MultimodalCompoundingEngine({ minOccurrencesToCrystallize: 2 });
  const motifSpec = {
    intentTags: ['ui-layout', 'cegis-lowering-regression'],
    modalityKind: 'ui_spatial',
    paramNames: ['desiredX', 'panelWidth', 'viewportWidth'],
    structuralSkeleton: { axis: 'x' },
  };
  const e1 = await engine.executeOrCompoundTask({
    taskId: 'var-ep-1',
    motifSpec,
    inputValues: { desiredX: 80_000, panelWidth: 300_000, viewportWidth: 1_440_000 },
    modelSynthesizer: async () => ({
      capId: 'cegis.lowering/clamp-x',
      version: '1.0.0',
      candidateJs: verbatimCerebrasVarJs,
      islNormativeContract: islContract,
      semanticContract,
    }),
  });
  assert.equal(e1.ok, true);
  assert.equal(e1.mode, 'EPISODE_1_ZERO_TAX_OBSERVATION');

  const e2 = await engine.executeOrCompoundTask({
    taskId: 'var-ep-2',
    motifSpec,
    inputValues: { desiredX: 1_200_000, panelWidth: 300_000, viewportWidth: 1_280_000 },
    modelSynthesizer: async () => ({
      capId: 'cegis.lowering/clamp-x',
      version: '1.0.0',
      candidateJs: verbatimCerebrasVarJs,
      islNormativeContract: islContract,
      semanticContract,
      cegisRepairFn: async () => repairedConstJs,
    }),
  });
  assert.equal(e2.ok, true);
  assert.equal(e2.mode, 'CRYSTALLIZED_AT_K_GE_2');
  assert.equal(e2.cegisRoundsUsed, 1);
  assert.equal(e2.cegisTrace[0].loweringConstruct, 'VAR_DECLARATION');

  const e3 = await engine.executeOrCompoundTask({
    taskId: 'var-ep-3',
    motifSpec,
    inputValues: { desiredX: 250_000, panelWidth: 300_000, viewportWidth: 375_000 },
    modelSynthesizer: async () => {
      throw new Error('Model must not be called on Episode 3 zero-token reuse!');
    },
  });
  assert.equal(e3.ok, true);
  assert.equal(e3.mode, 'ZERO_TOKEN_VERIFIED_MULTIMODAL_REUSE');
  assert.equal(e3.modelCalls, 0);
  assert.equal(e3.result, 59_000);
});
