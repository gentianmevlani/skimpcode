/**
 * Pillar 7: Expanded First Public Milestone Verification Suite
 * (`packages/compounding-capital/src/public-milestone-runner.mjs`).
 *
 * Establishes all 12 expanded acceptance criteria in a clean-room multi-publisher run:
 *   1. Independent publishers with separate Ed25519 signing keys.
 *   2. Clean-machine discovery and installation in an isolated empty directory.
 *   3. Semantic composition without shared implementation assumptions (distinct publisher namespaces
 *      proven compatible via Dual-SMT `Z3` + `cvc5`).
 *   4. Correct execution on 8 unseen logistics inputs verified by an independent grader.
 *   5. Zero model calls during eligible execution (with explicit host CPU/wall measurement).
 *   6. Rejection of structurally compatible (`Int`) but semantically incompatible capabilities
 *      (`lb` vs `kg`, `physical_on_hand` vs `net_allocatable`, and postcondition range violation).
 *   7. Transitive permission enforcement (blocking unauthorized callers before execution).
 *   8. Assumption-based invalidation (halting when dispatch policy changes).
 *   9. Revocation of cached effectful capabilities in `LIVE_EFFECTFUL` mode (both epoch revocation
 *      and expired execution lease fail-closed checks).
 *  10. Preservation of deterministic `RESEARCH_REPLAY` offline with explicit subsequent-revocation warnings.
 *  11. Registration of the verified composite graph as a reusable capability (`COMPOSITE_VERIFIED_GRAPH`).
 *  12. Successful reuse of that composite capability inside a subsequent 4-publisher higher-order workflow.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateEd25519ActorKeys } from '../../../islx-agent-runtime/src/crypto-canon.mjs';
import {
  executeComputationalGraph,
  promoteVerifiedGraphToCapability,
  verifyCapabilityBundleIntegrity,
  verifyComputationalGraph,
} from './computational-graph.mjs';
import {
  TieredPublicationPipeline,
  VISIBILITY_TIERS,
} from './publication-pipeline.mjs';
import {
  compileSemanticCapability,
  defineSemanticCapabilityContract,
  defineSemanticType,
} from './semantic-contracts.mjs';
import {
  EXECUTION_MODES,
  TransparencyEpochAuthority,
  createSignedRevocationCertificate,
} from './trust-and-invalidation.mjs';

/**
 * Independent reference oracle authored separately from capability implementations.
 */
export function independentLogisticsAndFinanceGrader({
  demandUnits,
  safetyStockUnits,
  usableOnHandUnits,
  warehouseAvailableUnits,
  maxAllocationCapUnits,
  unitExpediteCostCents = null,
}) {
  const effectiveDemand = demandUnits + safetyStockUnits;
  const shortage = Math.max(0, effectiveDemand - usableOnHandUnits);
  const allocated = Math.min(shortage, warehouseAvailableUnits, maxAllocationCapUnits);
  const unfulfilledShortfall = shortage - allocated;
  const expediteCostCents =
    unitExpediteCostCents !== null ? unfulfilledShortfall * unitExpediteCostCents : null;
  return {
    shortage,
    allocated,
    unfulfilledShortfall,
    expediteCostCents,
  };
}

export async function runExpandedPublicMilestone() {
  const cleanRoomDir = fs.mkdtempSync(path.join(os.tmpdir(), 'islx-public-milestone-clean-'));

  try {
    // Separate Ed25519 cryptographic identities for 4 independent publishers + separate publication approvers
    const publisherAlphaKeys = generateEd25519ActorKeys('publisher-alpha');
    const approverAlphaKeys = generateEd25519ActorKeys('approver-alpha');

    const publisherBetaKeys = generateEd25519ActorKeys('publisher-beta');
    const approverBetaKeys = generateEd25519ActorKeys('approver-beta');

    const publisherGammaKeys = generateEd25519ActorKeys('consumer-composer-gamma');
    const publisherOmegaKeys = generateEd25519ActorKeys('publisher-omega');
    const adversarialPublisherKeys = generateEd25519ActorKeys('publisher-adversarial');

    const publicCommons = new TieredPublicationPipeline();
    const epochAuthority = new TransparencyEpochAuthority({ defaultLeaseTtlMs: 30_000 });

    // =========================================================================
    // Publisher Alpha: `alpha.logistics/calc-net-shortage@1.0.0`
    // Uses Alpha's own semantic namespace (`alpha.inventory/*`)
    // =========================================================================
    const alphaQtyType = defineSemanticType({
      namespace: 'alpha.inventory',
      concept: 'shortage-net-units',
      version: '1.0.0',
      primitiveSort: 'Int',
      dimension: 'inventory_qty',
      unit: 'units',
      accountingBasis: 'net_allocatable',
      precisionScale: 1,
      roundingMode: 'exact',
      domainInvariantsSmt: ['(>= val 0)', '(<= val 100000000)'],
    });

    const alphaContract = defineSemanticCapabilityContract({
      capId: 'alpha.logistics/calc-net-shortage',
      version: '1.0.0',
      inputs: [
        { name: 'demandUnits', semanticType: alphaQtyType, maxStalenessMs: 60_000 },
        { name: 'safetyStockUnits', semanticType: alphaQtyType, maxStalenessMs: 60_000 },
        { name: 'usableOnHandUnits', semanticType: alphaQtyType, maxStalenessMs: 60_000 },
      ],
      output: {
        name: 'shortageUnits',
        semanticType: alphaQtyType,
        guaranteedFreshnessMs: 15_000,
      },
      assumptions: [
        {
          id: 'dispatchRuleVersion',
          sort: 'Int',
          expectedValue: 1,
          description: 'Standard FIFO safety-buffered shortage rule v1',
        },
      ],
      preconditionsSmt: [
        '(<= (+ demandUnits safetyStockUnits) 100000000)',
      ],
      postconditionsSmt: [
        '(=> (> (+ demandUnits safetyStockUnits) usableOnHandUnits) (= result (- (+ demandUnits safetyStockUnits) usableOnHandUnits)))',
        '(=> (<= (+ demandUnits safetyStockUnits) usableOnHandUnits) (= result 0))',
      ],
      authority: {
        effects: [],
        permissions: [],
        maxSpendCents: 0,
        networkAllowed: false,
      },
    });

    const alphaBundle = await compileSemanticCapability({
      capId: 'alpha.logistics/calc-net-shortage',
      version: '1.0.0',
      candidateJs: `function calcNetShortage(demandUnits, safetyStockUnits, usableOnHandUnits) {
        if (demandUnits < 0 || safetyStockUnits < 0 || usableOnHandUnits < 0) return 0;
        const required = demandUnits + safetyStockUnits;
        if (required > usableOnHandUnits) return required - usableOnHandUnits;
        return 0;
      }`,
      islNormativeContract: {
        domainName: 'AlphaNetShortage',
        preconditions: [
          'input.demandUnits >= 0',
          'input.demandUnits <= 50000000',
          'input.safetyStockUnits >= 0',
          'input.safetyStockUnits <= 50000000',
          'input.usableOnHandUnits >= 0',
          'input.usableOnHandUnits <= 100000000',
        ],
        postconditions: [
          'result.value >= 0',
          'result.value <= input.demandUnits + input.safetyStockUnits',
        ],
      },
      semanticContract: alphaContract,
      publisherId: 'publisher-alpha',
      publisherKeys: publisherAlphaKeys,
    });
    if (!alphaBundle.ok) throw new Error(`Alpha compile failed: ${alphaBundle.reason}`);

    // Publish Alpha through security boundary to PUBLIC_COMMONS
    const alphaPub = await publicCommons.authorizeAndPublish({
      bundle: alphaBundle,
      targetTier: VISIBILITY_TIERS.PUBLIC_COMMONS,
      publicationApproverId: 'alpha-release-officer',
      publicationApproverKeys: approverAlphaKeys,
      independentTestVectors: [
        { inputs: { demandUnits: 100, safetyStockUnits: 20, usableOnHandUnits: 50 }, expectedOutput: 70 },
        { inputs: { demandUnits: 40, safetyStockUnits: 10, usableOnHandUnits: 90 }, expectedOutput: 0 },
        { inputs: { demandUnits: 0, safetyStockUnits: 0, usableOnHandUnits: 0 }, expectedOutput: 0 },
      ],
    });
    if (!alphaPub.ok) throw new Error(`Alpha public release failed: ${alphaPub.reason}`);

    // =========================================================================
    // Publisher Beta: `beta.fulfillment/allocate-available-stock@1.0.0`
    // Uses Beta's own INDEPENDENT semantic namespace (`beta.warehouse/*`)
    // and declares effectful reservation permissions!
    // =========================================================================
    const betaQtyType = defineSemanticType({
      namespace: 'beta.warehouse',
      concept: 'allocatable-demand-units',
      version: '1.0.0',
      primitiveSort: 'Int',
      dimension: 'inventory_qty',
      unit: 'units',
      accountingBasis: 'net_allocatable',
      precisionScale: 1,
      roundingMode: 'exact',
      domainInvariantsSmt: ['(>= val 0)', '(<= val 100000000)'],
    });

    const betaContract = defineSemanticCapabilityContract({
      capId: 'beta.fulfillment/allocate-available-stock',
      version: '1.0.0',
      inputs: [
        { name: 'requestedShortage', semanticType: betaQtyType, maxStalenessMs: 30_000 },
        { name: 'warehouseAvailableUnits', semanticType: betaQtyType, maxStalenessMs: 30_000 },
        { name: 'maxAllocationCapUnits', semanticType: betaQtyType, maxStalenessMs: 30_000 },
      ],
      output: {
        name: 'allocatedUnits',
        semanticType: betaQtyType,
        guaranteedFreshnessMs: 15_000,
        stateWriteKey: 'warehouse.reservations',
      },
      assumptions: [
        {
          id: 'allowPartialAllocation',
          sort: 'Bool',
          expectedValue: true,
          description: 'Partial allocation permitted up to available stock and order cap',
        },
      ],
      postconditionsSmt: [
        '(>= result 0)',
        '(<= result requestedShortage)',
        '(<= result warehouseAvailableUnits)',
        '(<= result maxAllocationCapUnits)',
      ],
      authority: {
        effects: ['warehouse:stage_stock_reservation'],
        permissions: ['inventory:allocate_stock'],
        maxSpendCents: 0,
        networkAllowed: false,
      },
    });

    const betaBundle = await compileSemanticCapability({
      capId: 'beta.fulfillment/allocate-available-stock',
      version: '1.0.0',
      candidateJs: `function allocateAvailableStock(requestedShortage, warehouseAvailableUnits, maxAllocationCapUnits) {
        if (requestedShortage <= 0 || warehouseAvailableUnits <= 0 || maxAllocationCapUnits <= 0) return 0;
        let alloc = requestedShortage;
        if (warehouseAvailableUnits < alloc) alloc = warehouseAvailableUnits;
        if (maxAllocationCapUnits < alloc) alloc = maxAllocationCapUnits;
        return alloc;
      }`,
      islNormativeContract: {
        domainName: 'BetaStockAllocation',
        preconditions: [
          'input.requestedShortage >= 0',
          'input.requestedShortage <= 100000000',
          'input.warehouseAvailableUnits >= 0',
          'input.warehouseAvailableUnits <= 100000000',
          'input.maxAllocationCapUnits >= 0',
          'input.maxAllocationCapUnits <= 100000000',
        ],
        postconditions: [
          'result.value >= 0',
          'result.value <= input.requestedShortage',
          'result.value <= input.warehouseAvailableUnits',
          'result.value <= input.maxAllocationCapUnits',
        ],
      },
      semanticContract: betaContract,
      publisherId: 'publisher-beta',
      publisherKeys: publisherBetaKeys,
    });
    if (!betaBundle.ok) throw new Error(`Beta compile failed: ${betaBundle.reason}`);

    const betaPub = await publicCommons.authorizeAndPublish({
      bundle: betaBundle,
      targetTier: VISIBILITY_TIERS.PUBLIC_COMMONS,
      publicationApproverId: 'beta-release-officer',
      publicationApproverKeys: approverBetaKeys,
      independentTestVectors: [
        { inputs: { requestedShortage: 70, warehouseAvailableUnits: 100, maxAllocationCapUnits: 80 }, expectedOutput: 70 },
        { inputs: { requestedShortage: 70, warehouseAvailableUnits: 50, maxAllocationCapUnits: 80 }, expectedOutput: 50 },
        { inputs: { requestedShortage: 70, warehouseAvailableUnits: 100, maxAllocationCapUnits: 40 }, expectedOutput: 40 },
      ],
    });
    if (!betaPub.ok) throw new Error(`Beta public release failed: ${betaPub.reason}`);

    // =========================================================================
    // Criterion 2: Clean-Machine Discovery & Installation (Consumer Gamma)
    // =========================================================================
    const discoveredAlpha = publicCommons.exportFromTier(alphaBundle.key, VISIBILITY_TIERS.PUBLIC_COMMONS);
    const discoveredBeta = publicCommons.exportFromTier(betaBundle.key, VISIBILITY_TIERS.PUBLIC_COMMONS);

    fs.writeFileSync(
      path.join(cleanRoomDir, 'alpha.bundle.json'),
      JSON.stringify(discoveredAlpha.publishedBundle),
      'utf8',
    );
    fs.writeFileSync(
      path.join(cleanRoomDir, 'beta.bundle.json'),
      JSON.stringify(discoveredBeta.publishedBundle),
      'utf8',
    );

    const installedAlpha = JSON.parse(fs.readFileSync(path.join(cleanRoomDir, 'alpha.bundle.json'), 'utf8'));
    const installedBeta = JSON.parse(fs.readFileSync(path.join(cleanRoomDir, 'beta.bundle.json'), 'utf8'));

    const alphaCleanVerify = verifyCapabilityBundleIntegrity(installedAlpha);
    const betaCleanVerify = verifyCapabilityBundleIntegrity(installedBeta);

    // =========================================================================
    // Criterion 3: Semantic Composition Across Distinct Namespaces (`alpha.* -> beta.*`)
    // =========================================================================
    const composedGraphSpec = {
      graphId: 'gamma-cleanroom-shortage-allocation',
      version: '1.0.0',
      rootInputs: [
        { name: 'demandUnits', semanticType: alphaQtyType, guaranteedFreshnessMs: 10_000 },
        { name: 'safetyStockUnits', semanticType: alphaQtyType, guaranteedFreshnessMs: 10_000 },
        { name: 'usableOnHandUnits', semanticType: alphaQtyType, guaranteedFreshnessMs: 10_000 },
        { name: 'warehouseAvailableUnits', semanticType: betaQtyType, guaranteedFreshnessMs: 10_000 },
        { name: 'maxAllocationCapUnits', semanticType: betaQtyType, guaranteedFreshnessMs: 10_000 },
      ],
      nodes: [
        {
          nodeId: 'shortageStep',
          kind: 'VERIFIED_CAPABILITY',
          bundle: installedAlpha,
          rootBindings: {
            demandUnits: 'demandUnits',
            safetyStockUnits: 'safetyStockUnits',
            usableOnHandUnits: 'usableOnHandUnits',
          },
        },
        {
          nodeId: 'allocationStep',
          kind: 'VERIFIED_CAPABILITY',
          bundle: installedBeta,
          rootBindings: {
            warehouseAvailableUnits: 'warehouseAvailableUnits',
            maxAllocationCapUnits: 'maxAllocationCapUnits',
          },
        },
      ],
      edges: [
        {
          fromNodeId: 'shortageStep',
          toNodeId: 'allocationStep',
          toInputPort: 'requestedShortage',
        },
      ],
      outputNodeId: 'allocationStep',
    };

    const compositionProof = await verifyComputationalGraph(composedGraphSpec, {
      compositePostconditionsSmt: [
        '(>= result 0)',
        '(<= result warehouseAvailableUnits)',
        '(<= result maxAllocationCapUnits)',
      ],
    });

    // =========================================================================
    // Criterion 6: Negative Controls — Reject Semantically Incompatible Capabilities
    // =========================================================================
    // 6A. Unit mismatch (`lb` vs `kg`) with identical `Int` scalar signature
    const poundsType = defineSemanticType({
      namespace: 'imperial.freight',
      concept: 'payload-mass',
      primitiveSort: 'Int',
      dimension: 'mass',
      unit: 'lb',
      domainInvariantsSmt: ['(>= val 0)', '(<= val 1000000)'],
    });
    const kilogramsType = defineSemanticType({
      namespace: 'si.freight',
      concept: 'payload-mass',
      primitiveSort: 'Int',
      dimension: 'mass',
      unit: 'kg',
      domainInvariantsSmt: ['(>= val 0)', '(<= val 1000000)'],
    });
    const lbProducer = await compileSemanticCapability({
      capId: 'neg/lb-producer',
      candidateJs: 'function emitPounds(x) { return x < 0 ? 0 : x; }',
      islNormativeContract: {
        domainName: 'LbProducer',
        preconditions: ['input.x >= 0', 'input.x <= 1000000'],
        postconditions: ['result.value >= 0'],
      },
      semanticContract: defineSemanticCapabilityContract({
        capId: 'neg/lb-producer',
        inputs: [{ name: 'x', semanticType: poundsType }],
        output: { name: 'massOut', semanticType: poundsType },
        postconditionsSmt: ['(= result x)'],
      }),
      publisherKeys: adversarialPublisherKeys,
    });
    const kgConsumer = await compileSemanticCapability({
      capId: 'neg/kg-consumer',
      candidateJs: 'function consumeKg(m) { return m < 0 ? 0 : m * 2; }',
      islNormativeContract: {
        domainName: 'KgConsumer',
        preconditions: ['input.m >= 0', 'input.m <= 1000000'],
        postconditions: ['result.value >= 0'],
      },
      semanticContract: defineSemanticCapabilityContract({
        capId: 'neg/kg-consumer',
        inputs: [{ name: 'm', semanticType: kilogramsType }],
        output: { name: 'doubledKg', semanticType: kilogramsType },
        preconditionsSmt: ['(<= m 500000)'],
        postconditionsSmt: ['(= result (* m 2))'],
      }),
      publisherKeys: adversarialPublisherKeys,
    });

    const unitMismatchRejection = await verifyComputationalGraph({
      graphId: 'neg-lb-into-kg',
      rootInputs: [{ name: 'x', semanticType: poundsType }],
      nodes: [
        { nodeId: 'n1', kind: 'VERIFIED_CAPABILITY', bundle: lbProducer, rootBindings: { x: 'x' } },
        { nodeId: 'n2', kind: 'VERIFIED_CAPABILITY', bundle: kgConsumer },
      ],
      edges: [{ fromNodeId: 'n1', toNodeId: 'n2', toInputPort: 'm' }],
      outputNodeId: 'n2',
    });

    // 6B. Accounting basis mismatch (`physical_on_hand` vs `net_allocatable`) with identical `units`!
    const grossPhysicalUnitsType = defineSemanticType({
      namespace: 'epsilon.warehouse',
      concept: 'raw-bin-count',
      primitiveSort: 'Int',
      dimension: 'inventory_qty',
      unit: 'units',
      accountingBasis: 'physical_on_hand',
      domainInvariantsSmt: ['(>= val 0)', '(<= val 100000000)'],
    });
    const grossProducer = await compileSemanticCapability({
      capId: 'neg/gross-bin-count',
      candidateJs: 'function countBins(b) { return b < 0 ? 0 : b; }',
      islNormativeContract: {
        domainName: 'GrossBins',
        preconditions: ['input.b >= 0', 'input.b <= 100000000'],
        postconditions: ['result.value >= 0'],
      },
      semanticContract: defineSemanticCapabilityContract({
        capId: 'neg/gross-bin-count',
        inputs: [{ name: 'b', semanticType: grossPhysicalUnitsType }],
        output: { name: 'binUnits', semanticType: grossPhysicalUnitsType, guaranteedFreshnessMs: 5_000 },
        postconditionsSmt: ['(= result b)'],
      }),
      publisherKeys: adversarialPublisherKeys,
    });

    const basisMismatchRejection = await verifyComputationalGraph({
      graphId: 'neg-gross-into-net-allocatable',
      rootInputs: [
        { name: 'b', semanticType: grossPhysicalUnitsType },
        { name: 'warehouseAvailableUnits', semanticType: betaQtyType, guaranteedFreshnessMs: 5_000 },
        { name: 'maxAllocationCapUnits', semanticType: betaQtyType, guaranteedFreshnessMs: 5_000 },
      ],
      nodes: [
        { nodeId: 'grossNode', kind: 'VERIFIED_CAPABILITY', bundle: grossProducer, rootBindings: { b: 'b' } },
        {
          nodeId: 'allocNode',
          kind: 'VERIFIED_CAPABILITY',
          bundle: installedBeta,
          rootBindings: {
            warehouseAvailableUnits: 'warehouseAvailableUnits',
            maxAllocationCapUnits: 'maxAllocationCapUnits',
          },
        },
      ],
      edges: [{ fromNodeId: 'grossNode', toNodeId: 'allocNode', toInputPort: 'requestedShortage' }],
      outputNodeId: 'allocNode',
    });

    // =========================================================================
    // Criterion 7: Transitive Permission Enforcement
    // =========================================================================
    const sharedWasmCache = new Map();
    const nowEpoch0Ms = 1_796_000_000_000;
    const betaLease = epochAuthority.issueExecutionLease(installedBeta, { nowMs: nowEpoch0Ms });
    const leasesMap = new Map([[installedBeta.bundleSha256, betaLease.lease]]);

    const unauthorizedAttempt = await executeComputationalGraph(
      composedGraphSpec,
      {
        demandUnits: 500,
        safetyStockUnits: 100,
        usableOnHandUnits: 250,
        warehouseAvailableUnits: 400,
        maxAllocationCapUnits: 300,
      },
      {
        verifiedReceipt: compositionProof.receipt,
        wasmModuleCache: sharedWasmCache,
        executionContext: {
          enforceAuthority: true,
          grantedPermissions: [], // Missing `inventory:allocate_stock` required transitively by Beta!
          grantedEffects: ['warehouse:stage_stock_reservation'],
          trustGateFn: epochAuthority.createExecutionTrustGate({
            mode: EXECUTION_MODES.LIVE_EFFECTFUL,
            leasesByBundleSha: leasesMap,
            nowMs: nowEpoch0Ms + 1_000,
          }),
        },
      },
    );

    // =========================================================================
    // Criteria 4 & 5: Correct Execution on 8 Unseen Inputs at Zero Model Calls
    // =========================================================================
    const unseenLogisticsCases = [
      { demandUnits: 500, safetyStockUnits: 100, usableOnHandUnits: 250, warehouseAvailableUnits: 400, maxAllocationCapUnits: 300 },
      { demandUnits: 500, safetyStockUnits: 100, usableOnHandUnits: 250, warehouseAvailableUnits: 200, maxAllocationCapUnits: 500 },
      { demandUnits: 500, safetyStockUnits: 100, usableOnHandUnits: 700, warehouseAvailableUnits: 400, maxAllocationCapUnits: 300 },
      { demandUnits: 0, safetyStockUnits: 50, usableOnHandUnits: 10, warehouseAvailableUnits: 100, maxAllocationCapUnits: 100 },
      { demandUnits: 12_500, safetyStockUnits: 2_500, usableOnHandUnits: 5_000, warehouseAvailableUnits: 10_000, maxAllocationCapUnits: 10_000 },
      { demandUnits: 900, safetyStockUnits: 100, usableOnHandUnits: 1_000, warehouseAvailableUnits: 500, maxAllocationCapUnits: 500 },
      { demandUnits: 850, safetyStockUnits: 150, usableOnHandUnits: 0, warehouseAvailableUnits: 0, maxAllocationCapUnits: 500 },
      { demandUnits: 2_400, safetyStockUnits: 600, usableOnHandUnits: 1_100, warehouseAvailableUnits: 5_000, maxAllocationCapUnits: 1_250 },
    ];

    const unseenCaseResults = [];
    let totalModelCalls = 0;
    for (const inputs of unseenLogisticsCases) {
      const exec = await executeComputationalGraph(composedGraphSpec, inputs, {
        verifiedReceipt: compositionProof.receipt,
        wasmModuleCache: sharedWasmCache,
        executionContext: {
          enforceAuthority: true,
          grantedPermissions: ['inventory:allocate_stock'],
          grantedEffects: ['warehouse:stage_stock_reservation'],
          liveAssumptions: { dispatchRuleVersion: 1, allowPartialAllocation: true },
          trustGateFn: epochAuthority.createExecutionTrustGate({
            mode: EXECUTION_MODES.LIVE_EFFECTFUL,
            leasesByBundleSha: leasesMap,
            nowMs: nowEpoch0Ms + 2_000,
          }),
        },
      });
      const oracle = independentLogisticsAndFinanceGrader(inputs);
      totalModelCalls += exec.modelCalls || 0;
      unseenCaseResults.push({
        inputs,
        actualAllocated: exec.result,
        expectedAllocated: oracle.allocated,
        passed: exec.ok && exec.result === oracle.allocated,
        modelCalls: exec.modelCalls,
      });
    }

    // =========================================================================
    // Criterion 8: Assumption-Based Invalidation (Flip `dispatchRuleVersion` 1 -> 2)
    // =========================================================================
    const assumptionFlipHalt = await executeComputationalGraph(composedGraphSpec, unseenLogisticsCases[0], {
      verifiedReceipt: compositionProof.receipt,
      wasmModuleCache: sharedWasmCache,
      executionContext: {
        enforceAuthority: true,
        grantedPermissions: ['inventory:allocate_stock'],
        grantedEffects: ['warehouse:stage_stock_reservation'],
        liveAssumptions: { dispatchRuleVersion: 2, allowPartialAllocation: true },
      },
    });

    // =========================================================================
    // Criterion 9: Revocation of Cached Effectful Capability (Stops Cached Wasm!)
    // =========================================================================
    // First verify lease expiration fail-closed even BEFORE revocation
    const expiredLeaseHalt = await executeComputationalGraph(composedGraphSpec, unseenLogisticsCases[0], {
      verifiedReceipt: compositionProof.receipt,
      wasmModuleCache: sharedWasmCache, // Beta Wasm is ALREADY cached in memory!
      executionContext: {
        enforceAuthority: true,
        grantedPermissions: ['inventory:allocate_stock'],
        grantedEffects: ['warehouse:stage_stock_reservation'],
        trustGateFn: epochAuthority.createExecutionTrustGate({
          mode: EXECUTION_MODES.LIVE_EFFECTFUL,
          leasesByBundleSha: leasesMap,
          nowMs: nowEpoch0Ms + 90_000, // Past 30s TTL!
        }),
      },
    });

    // Now Publisher Beta revokes `beta.fulfillment/allocate-available-stock@1.0.0` in Epoch #1
    const betaRevocationCert = createSignedRevocationCertificate({
      bundle: betaBundle,
      publisherKeys: publisherBetaKeys,
      reason: 'Warehouse reservation lock table schema migrated; v1.0.0 revoked for live dispatch',
      supersededByKey: 'beta.fulfillment/allocate-available-stock@2.0.0',
    });
    epochAuthority.publishRevocation(betaRevocationCert, { nowMs: nowEpoch0Ms + 5_000 });

    const revokedCachedLiveHalt = await executeComputationalGraph(composedGraphSpec, unseenLogisticsCases[0], {
      verifiedReceipt: compositionProof.receipt,
      wasmModuleCache: sharedWasmCache, // Cached copy in `sharedWasmCache` + `cleanRoomDir`!
      executionContext: {
        enforceAuthority: true,
        grantedPermissions: ['inventory:allocate_stock'],
        grantedEffects: ['warehouse:stage_stock_reservation'],
        trustGateFn: epochAuthority.createExecutionTrustGate({
          mode: EXECUTION_MODES.LIVE_EFFECTFUL,
          leasesByBundleSha: leasesMap,
          nowMs: nowEpoch0Ms + 6_000, // Even within original 30s lease window, Epoch #1 revocation halts it!
        }),
      },
    });

    // =========================================================================
    // Criterion 10: Preservation of Deterministic Research Replay at Pinned Epoch #0
    // =========================================================================
    const replayAtEpoch0 = await executeComputationalGraph(composedGraphSpec, unseenLogisticsCases[0], {
      verifiedReceipt: compositionProof.receipt,
      wasmModuleCache: sharedWasmCache,
      executionContext: {
        enforceAuthority: false, // Research replay prohibits live external authority
        liveAssumptions: { dispatchRuleVersion: 1, allowPartialAllocation: true },
        trustGateFn: epochAuthority.createExecutionTrustGate({
          mode: EXECUTION_MODES.RESEARCH_REPLAY,
          pinnedEpochSeq: 0,
        }),
      },
    });
    const replayRevocationWarnings = [
      ...epochAuthority.auditSubsequentRevocationsForReplay(installedAlpha, 0),
      ...epochAuthority.auditSubsequentRevocationsForReplay(installedBeta, 0),
    ];

    // =========================================================================
    // Criteria 11 & 12: Register Verified Composite Graph as Reusable Capability
    // & Reuse It Inside a Subsequent Higher-Order 4-Publisher Workflow!
    // =========================================================================
    // Publisher Beta releases v2.0.0 (unrevoked) so the promoted composite is clean in Epoch #1
    const betaV2Bundle = await compileSemanticCapability({
      capId: 'beta.fulfillment/allocate-available-stock',
      version: '2.0.0',
      candidateJs: `function allocateAvailableStockV2(requestedShortage, warehouseAvailableUnits, maxAllocationCapUnits) {
        if (requestedShortage <= 0 || warehouseAvailableUnits <= 0 || maxAllocationCapUnits <= 0) return 0;
        let alloc = requestedShortage;
        if (warehouseAvailableUnits < alloc) alloc = warehouseAvailableUnits;
        if (maxAllocationCapUnits < alloc) alloc = maxAllocationCapUnits;
        return alloc;
      }`,
      islNormativeContract: {
        domainName: 'BetaStockAllocationV2',
        preconditions: [
          'input.requestedShortage >= 0',
          'input.requestedShortage <= 100000000',
          'input.warehouseAvailableUnits >= 0',
          'input.warehouseAvailableUnits <= 100000000',
          'input.maxAllocationCapUnits >= 0',
          'input.maxAllocationCapUnits <= 100000000',
        ],
        postconditions: [
          'result.value >= 0',
          'result.value <= input.requestedShortage',
          'result.value <= input.warehouseAvailableUnits',
          'result.value <= input.maxAllocationCapUnits',
        ],
      },
      semanticContract: defineSemanticCapabilityContract({
        ...betaContract,
        version: '2.0.0',
      }),
      publisherId: 'publisher-beta',
      publisherKeys: publisherBetaKeys,
    });

    const v2GraphSpec = {
      ...composedGraphSpec,
      graphId: 'gamma-shortage-allocation-v2',
      nodes: [
        composedGraphSpec.nodes[0],
        {
          ...composedGraphSpec.nodes[1],
          bundle: betaV2Bundle,
        },
      ],
    };

    const promotedComposite = await promoteVerifiedGraphToCapability({
      capId: 'gamma.supply/shortage-and-allocation-plan',
      version: '1.0.0',
      graphSpec: v2GraphSpec,
      outputPortName: 'allocatedUnits',
      boundaryPreconditionsSmt: ['(<= (+ demandUnits safetyStockUnits) 100000000)'],
      boundaryPostconditionsSmt: [
        '(>= result 0)',
        '(<= result warehouseAvailableUnits)',
        '(<= result maxAllocationCapUnits)',
        '(<= result (+ demandUnits safetyStockUnits))',
        '(=> (> (+ demandUnits safetyStockUnits) usableOnHandUnits) (<= result (- (+ demandUnits safetyStockUnits) usableOnHandUnits)))',
        '(=> (<= (+ demandUnits safetyStockUnits) usableOnHandUnits) (= result 0))',
      ],
      publisherId: 'composer-gamma',
      publisherKeys: publisherGammaKeys,
    });
    if (!promotedComposite.ok) {
      throw new Error(`Composite capability promotion failed: ${promotedComposite.reason}`);
    }

    // Publisher Omega (4th independent signing key!) publishes financial expedite cost calculator
    const omegaCentsType = defineSemanticType({
      namespace: 'omega.finance',
      concept: 'expedite-cost-cents',
      version: '1.0.0',
      primitiveSort: 'Int',
      dimension: 'currency',
      unit: 'usd_cents',
      accountingBasis: 'accrual',
      precisionScale: 100,
      roundingMode: 'exact',
      domainInvariantsSmt: ['(>= val 0)', '(<= val 1000000000000)'],
    });

    const omegaBundle = await compileSemanticCapability({
      capId: 'omega.finance/calc-unfulfilled-expedite-cost',
      version: '1.0.0',
      candidateJs: `function calcUnfulfilledExpediteCost(shortageUnits, allocatedUnits, unitExpediteCostCents) {
        if (shortageUnits <= allocatedUnits || unitExpediteCostCents <= 0) return 0;
        if (unitExpediteCostCents > 10000) return 0;
        return (shortageUnits - allocatedUnits) * unitExpediteCostCents;
      }`,
      islNormativeContract: {
        domainName: 'OmegaExpediteCost',
        preconditions: [
          'input.shortageUnits >= 0',
          'input.shortageUnits <= 100000000',
          'input.allocatedUnits >= 0',
          'input.allocatedUnits <= 100000000',
          'input.allocatedUnits <= input.shortageUnits',
          'input.unitExpediteCostCents >= 0',
          'input.unitExpediteCostCents <= 10000',
        ],
        postconditions: ['result.value >= 0'],
      },
      semanticContract: defineSemanticCapabilityContract({
        capId: 'omega.finance/calc-unfulfilled-expedite-cost',
        version: '1.0.0',
        inputs: [
          { name: 'shortageUnits', semanticType: alphaQtyType },
          { name: 'allocatedUnits', semanticType: betaQtyType },
          { name: 'unitExpediteCostCents', semanticType: omegaCentsType },
        ],
        output: { name: 'expediteCostCents', semanticType: omegaCentsType, guaranteedFreshnessMs: 15_000 },
        preconditionsSmt: [
          '(<= allocatedUnits shortageUnits)',
          '(<= unitExpediteCostCents 10000)',
        ],
        postconditionsSmt: [
          '(= result (* (- shortageUnits allocatedUnits) unitExpediteCostCents))',
        ],
      }),
      publisherId: 'publisher-omega',
      publisherKeys: publisherOmegaKeys,
    });
    if (!omegaBundle.ok) throw new Error(`Omega compile failed: ${omegaBundle.reason}`);

    // Higher-order workflow reusing `promotedComposite` as a single node!
    const higherOrderGraphSpec = {
      graphId: 'enterprise-shortage-allocation-and-expedite-settlement',
      version: '1.0.0',
      rootInputs: [
        { name: 'demandUnits', semanticType: alphaQtyType, guaranteedFreshnessMs: 10_000 },
        { name: 'safetyStockUnits', semanticType: alphaQtyType, guaranteedFreshnessMs: 10_000 },
        { name: 'usableOnHandUnits', semanticType: alphaQtyType, guaranteedFreshnessMs: 10_000 },
        { name: 'warehouseAvailableUnits', semanticType: betaQtyType, guaranteedFreshnessMs: 10_000 },
        { name: 'maxAllocationCapUnits', semanticType: betaQtyType, guaranteedFreshnessMs: 10_000 },
        { name: 'unitExpediteCostCents', semanticType: omegaCentsType, guaranteedFreshnessMs: 10_000 },
      ],
      nodes: [
        {
          nodeId: 'shortageCalc',
          kind: 'VERIFIED_CAPABILITY',
          bundle: installedAlpha,
          rootBindings: {
            demandUnits: 'demandUnits',
            safetyStockUnits: 'safetyStockUnits',
            usableOnHandUnits: 'usableOnHandUnits',
          },
        },
        {
          nodeId: 'registeredCompositeAllocator',
          kind: 'VERIFIED_CAPABILITY',
          bundle: promotedComposite,
          rootBindings: {
            demandUnits: 'demandUnits',
            safetyStockUnits: 'safetyStockUnits',
            usableOnHandUnits: 'usableOnHandUnits',
            warehouseAvailableUnits: 'warehouseAvailableUnits',
            maxAllocationCapUnits: 'maxAllocationCapUnits',
          },
        },
        {
          nodeId: 'expediteFinancialSettlement',
          kind: 'VERIFIED_CAPABILITY',
          bundle: omegaBundle,
          rootBindings: {
            unitExpediteCostCents: 'unitExpediteCostCents',
          },
        },
      ],
      edges: [
        {
          fromNodeId: 'shortageCalc',
          toNodeId: 'expediteFinancialSettlement',
          toInputPort: 'shortageUnits',
        },
        {
          fromNodeId: 'registeredCompositeAllocator',
          toNodeId: 'expediteFinancialSettlement',
          toInputPort: 'allocatedUnits',
        },
      ],
      outputNodeId: 'expediteFinancialSettlement',
    };

    const higherOrderProof = await verifyComputationalGraph(higherOrderGraphSpec, {
      compositePostconditionsSmt: ['(>= result 0)'],
    });
    if (!higherOrderProof.ok) {
      throw new Error(`Higher-order composite reuse proof failed: ${higherOrderProof.reason}`);
    }

    const betaV2Lease = epochAuthority.issueExecutionLease(betaV2Bundle, { nowMs: nowEpoch0Ms + 7_000 });
    const compositeLease = epochAuthority.issueExecutionLease(promotedComposite, { nowMs: nowEpoch0Ms + 7_000 });
    const higherOrderInput = {
      demandUnits: 1_500,
      safetyStockUnits: 300,
      usableOnHandUnits: 600, // shortage = 1,200
      warehouseAvailableUnits: 750, // allocated = 750 (unfulfilled = 450)
      maxAllocationCapUnits: 1_000,
      unitExpediteCostCents: 420, // expected cost = 450 * 420 = 189,000 cents
    };

    const higherOrderExec = await executeComputationalGraph(higherOrderGraphSpec, higherOrderInput, {
      verifiedReceipt: higherOrderProof.receipt,
      wasmModuleCache: sharedWasmCache,
      executionContext: {
        enforceAuthority: true,
        grantedPermissions: ['inventory:allocate_stock'],
        grantedEffects: ['warehouse:stage_stock_reservation'],
        liveAssumptions: { dispatchRuleVersion: 1, allowPartialAllocation: true },
        trustGateFn: epochAuthority.createExecutionTrustGate({
          mode: EXECUTION_MODES.LIVE_EFFECTFUL,
          leasesByBundleSha: new Map([
            [betaV2Bundle.bundleSha256, betaV2Lease.lease],
            [promotedComposite.bundleSha256, compositeLease.lease],
          ]),
          nowMs: nowEpoch0Ms + 8_000,
        }),
      },
    });
    const higherOrderOracle = independentLogisticsAndFinanceGrader(higherOrderInput);

    const criteria = {
      independentPublisherKeys:
        installedAlpha.manifest.publisherFingerprint !== installedBeta.manifest.publisherFingerprint &&
        installedBeta.manifest.publisherFingerprint !== promotedComposite.manifest.publisherFingerprint &&
        promotedComposite.manifest.publisherFingerprint !== omegaBundle.manifest.publisherFingerprint,
      cleanMachineDiscoveryAndInstall: alphaCleanVerify.ok && betaCleanVerify.ok,
      semanticCompositionWithoutSharedImplementation:
        compositionProof.ok &&
        installedAlpha.manifest.semanticContract.output.semanticType.namespace !==
          installedBeta.manifest.semanticContract.inputs[0].semanticType.namespace,
      unseenInputsAllCorrect:
        unseenCaseResults.length === 8 && unseenCaseResults.every((c) => c.passed),
      zeroModelCallsDuringExecution:
        totalModelCalls === 0 && (higherOrderExec.modelCalls || 0) === 0,
      semanticallyIncompatibleRejected:
        !unitMismatchRejection.ok &&
        unitMismatchRejection.code === 'SEMANTIC_UNIT_MISMATCH' &&
        !basisMismatchRejection.ok &&
        basisMismatchRejection.code === 'SEMANTIC_BASIS_MISMATCH',
      transitivePermissionsEnforced:
        !unauthorizedAttempt.ok &&
        unauthorizedAttempt.code === 'TRANSITIVE_PERMISSION_DENIED' &&
        unauthorizedAttempt.missingPermissions.includes('inventory:allocate_stock'),
      assumptionInvalidationHalted:
        !assumptionFlipHalt.ok &&
        assumptionFlipHalt.code === 'TARGETED_ASSUMPTION_INVALIDATION' &&
        assumptionFlipHalt.affectedNodeIds.includes('shortageStep'),
      revocationStopsCachedEffectfulExecution:
        !expiredLeaseHalt.ok &&
        expiredLeaseHalt.code === 'EXECUTION_LEASE_EXPIRED_FAIL_CLOSED' &&
        !revokedCachedLiveHalt.ok &&
        revokedCachedLiveHalt.code === 'CACHED_CAPABILITY_REVOKED_HALT',
      deterministicResearchReplayPreserved:
        replayAtEpoch0.ok &&
        replayAtEpoch0.result === independentLogisticsAndFinanceGrader(unseenLogisticsCases[0]).allocated &&
        replayRevocationWarnings.length === 1 &&
        replayRevocationWarnings[0].warningCode === 'HISTORICAL_REPLAY_SUBSEQUENTLY_REVOKED_DEPENDENCY',
      verifiedCompositeRegisteredAsCapability:
        promotedComposite.ok && verifyCapabilityBundleIntegrity(promotedComposite).ok,
      compositeReusedInHigherOrderWorkflow:
        higherOrderProof.ok &&
        higherOrderExec.ok &&
        higherOrderExec.result === higherOrderOracle.expediteCostCents &&
        higherOrderExec.modelCalls === 0,
    };

    const allPassed = Object.values(criteria).every(Boolean);

    return {
      ok: allPassed,
      criteria,
      metrics: {
        initialCompositionVerifyCpuMs: compositionProof.verificationCpuMs,
        initialCompositionVerifyWallMs: compositionProof.verificationWallMs,
        higherOrderVerifyCpuMs: higherOrderProof.verificationCpuMs,
        higherOrderVerifyWallMs: higherOrderProof.verificationWallMs,
        higherOrderExecCpuMs: higherOrderExec.executionCpuMs,
        higherOrderExecWallMs: higherOrderExec.executionWallMs,
        unseenLogisticsCasesPassed: unseenCaseResults.filter((x) => x.passed).length,
        totalUnseenLogisticsCases: unseenCaseResults.length,
        higherOrderExpectedCents: higherOrderOracle.expediteCostCents,
        higherOrderActualCents: higherOrderExec.result,
      },
      lineageIntegrity: publicCommons.verifyVersionLineageChain(),
    };
  } finally {
    fs.rmSync(cleanRoomDir, { recursive: true, force: true });
  }
}
