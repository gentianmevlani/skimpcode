/**
 * Pillar 3: Computational Capital Lifecycle & Subgraph Crystallization
 * (`packages/compounding-capital/src/subgraph-crystallizer.mjs`).
 *
 * Extends the neural-to-formal ratchet beyond single functions to multi-node computational graphs:
 *   1. Matches novel workflows against accumulated verified capabilities (atomic & composite).
 *   2. Calls the model ONLY for unresolved gap nodes (`modelCalls === unresolvedGaps.length`).
 *   3. Evaluates the hybrid graph in the verification kernel (quarantining gap nodes as tainted).
 *   4. Observes Episode 1 at `0` solver crystallization tax (`k = 1`), and at `k >= 2` crystallizes:
 *        - Recurring gap nodes via Dual-SMT (`Z3` + `cvc5`) + 6-operator bidirectional mutant kill + CEGIS,
 *        - Recurring multi-node verified subgraphs via `promoteVerifiedGraphToCapability`.
 *   5. Executes future unseen inputs within the verified domain at `0` model calls.
 *   6. Performs targeted branch invalidation when an assumption changes—re-synthesizing ONLY the
 *      invalidated node(s) while preserving unaffected verified capabilities in the graph.
 */

import { canonicalJson, sha256Hex } from '../../../islx-agent-runtime/src/crypto-canon.mjs';
import { parseAgentJsFunction } from '../../../islx-agent-runtime/executable-intelligence/src/auto-discovery.mjs';
import {
  evalCandidateJsInSandbox,
  runSymbolicCegisCrystallization,
} from '../../verified-inference-compiler/src/neural-formal-ratchet.mjs';
import {
  ASSURANCE_TIERS,
  executeCapabilityBundle,
  executeComputationalGraph,
  promoteVerifiedGraphToCapability,
  verifyCapabilityBundleIntegrity,
  verifyComputationalGraph,
} from './computational-graph.mjs';
import { compileSemanticCapability, measureAsyncCompute } from './semantic-contracts.mjs';

/**
 * Computes a canonical structural + semantic motif signature over a multi-node computational graph
 * independent of concrete input values or publisher-specific variable names.
 */
export function computeSubgraphMotifSignature(graphSpec) {
  const nodeSigs = (graphSpec.nodes || []).map((n) => {
    const sc =
      n.kind === 'VERIFIED_CAPABILITY'
        ? n.bundle.manifest.semanticContract
        : n.proposedContract;
    return {
      nodeId: n.nodeId,
      inTypes: sc.inputs.map((i) => `${i.name}:${i.semanticType.semanticTypeSha256}`),
      outType: sc.output.semanticType.semanticTypeSha256,
      assumptions: sc.assumptions.map((a) => `${a.id}:${JSON.stringify(a.expectedValue)}`),
    };
  });
  const edgeSigs = (graphSpec.edges || []).map(
    (e) => `${e.fromNodeId}->${e.toNodeId}.${e.toInputPort}`,
  );
  return sha256Hex(
    canonicalJson({
      rootIn: (graphSpec.rootInputs || []).map((r) => `${r.name}:${r.semanticType.semanticTypeSha256}`),
      nodes: nodeSigs,
      edges: edgeSigs.sort(),
      outputNodeId: graphSpec.outputNodeId,
    }),
  );
}

/**
 * Checks whether an existing verified capability bundle satisfies a required step slot's
 * semantic input types, output type, and live environment assumptions.
 */
export function matchesVerifiedCapabilitySlot(bundle, slotSpec, liveAssumptions = {}) {
  if (!bundle?.manifest?.semanticContract) return false;
  const sc = bundle.manifest.semanticContract;

  if (
    sc.output.semanticType.semanticTypeSha256 !==
    slotSpec.expectedOutputType.semanticTypeSha256
  ) {
    return false;
  }
  if (sc.inputs.length !== slotSpec.requiredInputs.length) {
    return false;
  }

  for (const reqIn of slotSpec.requiredInputs) {
    const found = sc.inputs.find(
      (i) =>
        i.name === reqIn.name &&
        i.semanticType.semanticTypeSha256 === reqIn.semanticType.semanticTypeSha256,
    );
    if (!found) return false;
  }

  for (const a of sc.assumptions) {
    if (
      Object.hasOwn(liveAssumptions, a.id) &&
      a.expectedValue !== undefined &&
      liveAssumptions[a.id] !== a.expectedValue
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Stateful Compounding Computational Capital Engine (`ComputationalCapitalEngine`).
 *
 * Keeps all automatically captured capabilities in a private workspace store by default
 * (`visibility: 'WORKSPACE_LOCAL'`, `publicationCleared: false`).
 */
export class ComputationalCapitalEngine {
  constructor({
    minOccurrencesToCrystallize = 2,
    localPublisherId = 'workspace-local-capture',
    localPublisherKeys = null,
    trust = {},
  } = {}) {
    this.minOccurrencesToCrystallize = minOccurrencesToCrystallize;
    this.localPublisherId = localPublisherId;
    this.localPublisherKeys = localPublisherKeys;
    this.trust = trust;

    this.capabilities = new Map(); // key -> bundle
    this.gapClusters = new Map(); // gapSignature -> { episodes: [], crystallizedBundleKey: null }
    this.motifClusters = new Map(); // motifSignature -> { count: 0, crystallizedCompositeKey: null }
    this.wasmCache = new Map();
    this.lifecycleHistory = [];
  }

  registerVerifiedCapability(bundle, { visibility = 'WORKSPACE_LOCAL' } = {}) {
    if (visibility === 'PUBLIC_COMMONS' && (!this.trust.publisherKeys || (bundle?.manifest?.capabilityKind === 'COMPOSITE_VERIFIED_GRAPH' && !this.trust.kernelKeys))) {
      throw new Error('Public admission requires an explicit signer policy.');
    }
    const integrity = verifyCapabilityBundleIntegrity(bundle, this.trust);
    if (!integrity.ok) throw new Error('Capability admission denied: ' + integrity.code);
    const record = {
      ...bundle,
      visibility,
      publicationCleared: visibility === 'PUBLIC_COMMONS',
    };
    this.capabilities.set(bundle.key, record);
    return record;
  }

  getActiveCapabilities({ liveAssumptions = {}, isRevokedFn = null } = {}) {
    const out = [];
    for (const cap of this.capabilities.values()) {
      if (typeof isRevokedFn === 'function' && isRevokedFn(cap)) continue;
      const sc = cap.manifest.semanticContract;
      const assumptionBroken = sc.assumptions.some(
        (a) =>
          Object.hasOwn(liveAssumptions, a.id) &&
          a.expectedValue !== undefined &&
          liveAssumptions[a.id] !== a.expectedValue,
      );
      if (!assumptionBroken) out.push(cap);
    }
    return out;
  }

  /**
   * Executes the 6-stage Computational Capital Lifecycle on a structured multi-step workflow problem:
   *   1. Checks if a full composite capability already covers the entire workflow (`0` model calls).
   *   2. Otherwise matches individual workflow steps against verified capabilities and invokes
   *      `modelGapSynthesizer` ONLY for unresolved gap steps.
   *   3. Verifies & executes the graph.
   *   4. Observes (`k = 1`) or crystallizes (`k >= 2`) recurring gaps AND recurring verified subgraphs.
   */
  async solveWorkflowWithCompoundingCapital({
    workflowId,
    rootInputs, // [{ name, semanticType }]
    steps, // [{ nodeId, requiredInputs: [{ name, semanticType }], expectedOutputType, rootBindings, incomingEdges, gapSpec }]
    edges, // [{ fromNodeId, toNodeId, toInputPort }]
    outputNodeId,
    compositeCapId = null,
    compositePostconditionsSmt = [],
    compositeConservationLawsSmt = [],
    inputValues,
    liveAssumptions = {},
    executionContext = {},
    modelGapSynthesizer = null, // async (step) => { candidateJs, islNormativeContract, semanticContract, tokensUsed, cegisRepairFn }
    isRevokedFn = null,
  } = {}) {
    const { value: runResult, cpuMs: totalCpuMs, wallMs: totalWallMs } = await measureAsyncCompute(
      async () => {
        const activeCaps = this.getActiveCapabilities({ liveAssumptions, isRevokedFn });

        // Fast Path: Check if a crystallized composite capability already covers the whole workflow!
        const finalStep = steps.find((s) => s.nodeId === outputNodeId);
        const fullWorkflowSlot = {
          requiredInputs: rootInputs,
          expectedOutputType: finalStep.expectedOutputType,
        };
        const compositeHit = activeCaps.find(
          (c) =>
            c.manifest.capabilityKind === 'COMPOSITE_VERIFIED_GRAPH' &&
            (compositeCapId ? c.manifest.capId === compositeCapId : true) &&
            matchesVerifiedCapabilitySlot(c, fullWorkflowSlot, liveAssumptions),
        );

        if (compositeHit) {
          const fastExec = await executeCapabilityBundle(compositeHit, inputValues, {
            wasmModuleCache: this.wasmCache,
            executionContext: { ...executionContext, liveAssumptions },
          });
          if (fastExec.ok) {
            return {
              ok: true,
              mode: 'FULL_COMPOSITE_ZERO_MODEL_REUSE',
              result: fastExec.result,
              usedCompositeKey: compositeHit.key,
              modelCalls: 0,
              tokensSpent: 0,
              crystallizationEvents: [],
            };
          }
        }

        // Partial Coverage Path: Match each step against verified capabilities; call model ONLY for gaps!
        const assembledNodes = [];
        const unresolvedGapRecords = [];
        let modelCalls = 0;
        let tokensSpent = 0;
        let reusedVerifiedStepCount = 0;

        for (const step of steps) {
          const matchedCap = activeCaps.find((c) =>
            matchesVerifiedCapabilitySlot(c, step, liveAssumptions),
          );
          if (matchedCap) {
            reusedVerifiedStepCount += 1;
            assembledNodes.push({
              nodeId: step.nodeId,
              kind: 'VERIFIED_CAPABILITY',
              bundle: matchedCap,
              rootBindings: step.rootBindings || {},
            });
          } else {
            if (typeof modelGapSynthesizer !== 'function') {
              return {
                ok: false,
                code: 'UNRESOLVED_GAP_WITHOUT_MODEL',
                reason: `Step "${step.nodeId}" has no matching verified capability and no modelGapSynthesizer was provided.`,
                unresolvedNodeId: step.nodeId,
                modelCalls,
                tokensSpent,
              };
            }
            const synth = await modelGapSynthesizer(step, { liveAssumptions });
            modelCalls += 1;
            tokensSpent += Number(synth.tokensUsed || 0);

            assembledNodes.push({
              nodeId: step.nodeId,
              kind: 'UNVERIFIED_MODEL_SYNTHESIS',
              candidateJs: synth.candidateJs,
              proposedContract: synth.semanticContract,
              rootBindings: step.rootBindings || {},
            });
            unresolvedGapRecords.push({
              step,
              synth,
            });
          }
        }

        const graphSpec = {
          graphId: workflowId,
          version: '1.0.0',
          rootInputs,
          nodes: assembledNodes,
          edges,
          outputNodeId,
        };

        const kernelVer = await verifyComputationalGraph(graphSpec, {
          environmentAssumptions: liveAssumptions,
          compositePostconditionsSmt:
            unresolvedGapRecords.length === 0 ? compositePostconditionsSmt : [],
          compositeConservationLawsSmt:
            unresolvedGapRecords.length === 0 ? compositeConservationLawsSmt : [],
        });
        if (!kernelVer.ok) {
          return {
            ...kernelVer,
            modelCalls,
            tokensSpent,
          };
        }

        const execOut = await executeComputationalGraph(graphSpec, inputValues, {
          verifiedReceipt: kernelVer.receipt,
          allowTaintedExecution: unresolvedGapRecords.length > 0,
          wasmModuleCache: this.wasmCache,
          executionContext: { ...executionContext, liveAssumptions },
        });
        if (!execOut.ok) {
          return {
            ...execOut,
            modelCalls,
            tokensSpent,
          };
        }

        const crystallizationEvents = [];

        // Stage 5A: Observe / Crystallize recurring gap nodes (`k = 1` zero-tax -> `k >= 2` Dual-SMT + Mutant-Kill)
        for (const gap of unresolvedGapRecords) {
          const sc = gap.synth.semanticContract;
          const gapSig = sha256Hex(
            canonicalJson({
              inTypes: sc.inputs.map((i) => `${i.name}:${i.semanticType.semanticTypeSha256}`),
              outType: sc.output.semanticType.semanticTypeSha256,
              assumptions: sc.assumptions.map((a) => `${a.id}:${JSON.stringify(a.expectedValue)}`),
            }),
          );
          if (!this.gapClusters.has(gapSig)) {
            this.gapClusters.set(gapSig, { episodes: [], crystallizedKey: null });
          }
          const cluster = this.gapClusters.get(gapSig);

          // Record concrete node input/output from this execution for bidirectional mutant-kill replay
          const parsedFn = parseAgentJsFunction(gap.synth.candidateJs);
          const nodeInputTuple = parsedFn.ok
            ? parsedFn.params.map((pName) => {
                const incoming = edges.find(
                  (e) => e.toNodeId === gap.step.nodeId && e.toInputPort === pName,
                );
                if (incoming) return execOut.nodeOutputs[incoming.fromNodeId];
                const rKey = (gap.step.rootBindings || {})[pName];
                return inputValues[rKey];
              })
            : null;
          const nodeConcreteOutput = execOut.nodeOutputs[gap.step.nodeId];

          if (Array.isArray(nodeInputTuple) && typeof nodeConcreteOutput === 'number') {
            cluster.episodes.push({
              args: nodeInputTuple,
              expectedOutput: nodeConcreteOutput,
            });
          }

          if (cluster.episodes.length < this.minOccurrencesToCrystallize) {
            crystallizationEvents.push({
              kind: 'GAP_OBSERVED_ZERO_TAX',
              nodeId: gap.step.nodeId,
              occurrences: cluster.episodes.length,
              requiredOccurrences: this.minOccurrencesToCrystallize,
            });
          } else if (!cluster.crystallizedKey) {
            // Run Bidirectional Mutant-Kill + Dual-SMT CEGIS before promoting gap to capability!
            const cegisRes = await runSymbolicCegisCrystallization({
              capId: sc.capId,
              version: sc.version,
              candidateJs: gap.synth.candidateJs,
              normativeContract: gap.synth.islNormativeContract,
              historicalEpisodes: cluster.episodes,
              cegisRepairFn: gap.synth.cegisRepairFn || null,
            });
            tokensSpent += Number(cegisRes.cegisTokensSpent || 0);

            if (cegisRes.ok) {
              const repairedJs = cegisRes.compiledArtifact.portableEsmJs.replace(/^export\s+/, '');
              const semanticBundle = await compileSemanticCapability({
                capId: sc.capId,
                version: sc.version,
                candidateJs: repairedJs,
                islNormativeContract: gap.synth.islNormativeContract,
                semanticContract: sc,
                publisherId: this.localPublisherId,
                publisherKeys: this.localPublisherKeys,
              });

              if (semanticBundle.ok) {
                this.registerVerifiedCapability(semanticBundle, { visibility: 'WORKSPACE_LOCAL' });
                cluster.crystallizedKey = semanticBundle.key;
                crystallizationEvents.push({
                  kind: 'GAP_CRYSTALLIZED_TO_CAPABILITY',
                  nodeId: gap.step.nodeId,
                  capKey: semanticBundle.key,
                  mutantKillRate: cegisRes.mutantAudit.killRate,
                  smtDirectKills: cegisRes.mutantAudit.smtDirectKills,
                  selfHealedViaCegis: cegisRes.selfHealedViaCegis,
                  visibility: 'WORKSPACE_LOCAL',
                });
              }
            } else {
              crystallizationEvents.push({
                kind: 'GAP_CRYSTALLIZATION_REJECTED_FAIL_CLOSED',
                nodeId: gap.step.nodeId,
                code: cegisRes.code,
                reason: cegisRes.reason,
              });
            }
          }
        }

        // Stage 5B: Check if all steps NOW have verified capabilities so we can observe/crystallize the composite subgraph!
        const refreshedCaps = this.getActiveCapabilities({ liveAssumptions, isRevokedFn });
        const fullyVerifiedNodes = steps.map((step) => {
          const found = refreshedCaps.find((c) =>
            matchesVerifiedCapabilitySlot(c, step, liveAssumptions),
          );
          return found
            ? {
                nodeId: step.nodeId,
                kind: 'VERIFIED_CAPABILITY',
                bundle: found,
                rootBindings: step.rootBindings || {},
              }
            : null;
        });

        if (steps.length >= 2 && fullyVerifiedNodes.every(Boolean)) {
          const cleanGraphSpec = {
            graphId: workflowId,
            version: '1.0.0',
            rootInputs,
            nodes: fullyVerifiedNodes,
            edges,
            outputNodeId,
          };
          const motifSig = computeSubgraphMotifSignature(cleanGraphSpec);
          if (!this.motifClusters.has(motifSig)) {
            this.motifClusters.set(motifSig, { count: 0, crystallizedCompositeKey: null });
          }
          const mCluster = this.motifClusters.get(motifSig);
          mCluster.count += 1;

          if (
            mCluster.count >= this.minOccurrencesToCrystallize &&
            !mCluster.crystallizedCompositeKey
          ) {
            const promoted = await promoteVerifiedGraphToCapability({
              capId: compositeCapId || `composite/${workflowId}`,
              version: '1.0.0',
              graphSpec: cleanGraphSpec,
              boundaryPostconditionsSmt: compositePostconditionsSmt,
              boundaryConservationLawsSmt: compositeConservationLawsSmt,
              publisherId: this.localPublisherId,
              publisherKeys: this.localPublisherKeys,
            });
            if (promoted.ok) {
              this.registerVerifiedCapability(promoted, { visibility: 'WORKSPACE_LOCAL' });
              mCluster.crystallizedCompositeKey = promoted.key;
              crystallizationEvents.push({
                kind: 'SUBGRAPH_PROMOTED_TO_COMPOSITE_CAPABILITY',
                compositeKey: promoted.key,
                nodeCount: steps.length,
                visibility: 'WORKSPACE_LOCAL',
              });
            }
          }
        }

        return {
          ok: true,
          mode:
            unresolvedGapRecords.length === 0
              ? 'COMPOSED_FROM_VERIFIED_CAPABILITIES_ZERO_MODEL'
              : 'HYBRID_VERIFIED_PLUS_MODEL_GAP_SYNTHESIS',
          assuranceTier: kernelVer.assuranceTier,
          receiptHash: kernelVer.receipt.receiptHash,
          result: execOut.result,
          nodeOutputs: execOut.nodeOutputs,
          reusedVerifiedStepCount,
          unresolvedGapCount: unresolvedGapRecords.length,
          modelCalls,
          tokensSpent,
          crystallizationEvents,
        };
      },
    );

    const record = {
      ...runResult,
      computeMetrics: {
        cpuMs: totalCpuMs,
        wallMs: totalWallMs,
      },
    };
    this.lifecycleHistory.push(record);
    return record;
  }

  /**
   * Targeted Assumption Invalidation & Partial Subgraph Rebuild:
   *
   * When an assumption changes on a composite capability, unrolls the composite's internal DAG,
   * identifies ONLY the node(s) invalidated by the assumption change, retains all unaffected
   * verified sibling/upstream/downstream nodes at `0` model calls, and invokes `modelGapSynthesizer`
   * strictly for the invalidated node(s)!
   */
  async rebuildCompositeUnderTargetedInvalidation({
    compositeBundle,
    newLiveAssumptions,
    inputValues,
    modelGapSynthesizer,
  } = {}) {
    const topo = compositeBundle.manifest.serializedGraphTopology;
    const preservedNodeIds = [];
    const invalidatedNodeIds = [];
    const stepSpecs = [];

    for (const n of topo.nodes) {
      const subBundle = compositeBundle.embeddedBundles[n.nodeId];
      const sc = subBundle.manifest.semanticContract;
      const violated = sc.assumptions.some(
        (a) =>
          Object.hasOwn(newLiveAssumptions, a.id) &&
          a.expectedValue !== undefined &&
          newLiveAssumptions[a.id] !== a.expectedValue,
      );
      if (violated) {
        invalidatedNodeIds.push(n.nodeId);
      } else {
        preservedNodeIds.push(n.nodeId);
      }
      stepSpecs.push({
        nodeId: n.nodeId,
        requiredInputs: sc.inputs,
        expectedOutputType: sc.output.semanticType,
        rootBindings: n.rootBindings || {},
        previousContract: sc,
      });
    }

    const rebuildOut = await this.solveWorkflowWithCompoundingCapital({
      workflowId: `${topo.graphId}-targeted-repair`,
      rootInputs: topo.rootInputs,
      steps: stepSpecs,
      edges: topo.edges,
      outputNodeId: topo.outputNodeId,
      inputValues,
      liveAssumptions: newLiveAssumptions,
      modelGapSynthesizer,
    });

    return {
      ...rebuildOut,
      targetedInvalidationSummary: {
        totalNodesInComposite: topo.nodes.length,
        preservedVerifiedNodeIds: preservedNodeIds,
        invalidatedAndResynthesizedNodeIds: invalidatedNodeIds,
        preservedFraction: Number((preservedNodeIds.length / topo.nodes.length).toFixed(4)),
      },
    };
  }
}
