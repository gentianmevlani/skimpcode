/**
 * Pillar 2: Proof-Carrying Computational Graphs & Recursive Composition
 * (`packages/compounding-capital/src/computational-graph.mjs`).
 *
 * Ensures language models act strictly as candidate generators—never final execution authorities:
 *   1. Validates every node (Ed25519 provenance, Dual-SMT implementation proof, Wasm 0-host-import
 *      supply-chain gate, or recursive composite receipt) and every connecting edge (`Post_u => Pre_v`).
 *   2. Discharges a whole-graph Dual-SMT consistency obligation across shared root inputs, internal
 *      wires, and assumptions to catch diamond/cross-branch contradictions.
 *   3. Computes exact transitive permissions, side effects, spend bounds, state dependencies, and
 *      environmental assumptions.
 *   4. Tracks epistemic assurance across a strict taint lattice so `UNVERIFIED_MODEL_SYNTHESIS` gap
 *      nodes can NEVER silently inherit verified status or promote to autonomous capabilities.
 *   5. Produces reproducible, independently inspectable Ed25519 Composition Receipts recording host
 *      verification CPU/wall costs (`verificationCpuMs`, `verificationWallMs`).
 *   6. Promotes verified graphs into first-class reusable capabilities (`COMPOSITE_VERIFIED_GRAPH`),
 *      enabling recursive composition (capabilities -> workflows -> capabilities).
 */

import vm from 'node:vm';
import {
  canonicalJson,
  generateEd25519ActorKeys,
  sha256Hex,
  signDomainDigest,
  verifyDomainDigest,
} from '../../../islx-agent-runtime/src/crypto-canon.mjs';
import { parseAgentJsFunction } from '../../../islx-agent-runtime/executable-intelligence/src/auto-discovery.mjs';
import { verifyWasmZeroAmbientAuthority } from '../../crux-engine/src/federated-commons.mjs';
import { verifyBoundVerificationEvidence } from '../../prover-smt/index.mjs';
import { detectSmtSolvers } from '../../prover-smt/solvers.mjs';
import {
  SEMANTIC_CONTRACT_SCHEMA,
  defineSemanticCapabilityContract,
  detectLogicForFormulas,
  executeDualSmtObligation,
  measureAsyncCompute,
  proveEdgeSemanticCompatibility,
  proveSemanticTypeRefinement,
  smtBoolLiteral,
  smtIntLiteral,
  substituteSmtSymbols,
  verifySemanticRefinementCertificate,
} from './semantic-contracts.mjs';

export const COMPOSITION_RECEIPT_SCHEMA = 'islx.composition-receipt/v1';
export const COMPOSITION_RECEIPT_DOMAIN = 'IslxCompositionReceipt.v1\0';
export const COMPOSITE_BUNDLE_DOMAIN = 'IslxCompositeCapabilityBundle.v1\0';

export const ASSURANCE_TIERS = Object.freeze({
  PROVEN_DUAL_SMT_GRAPH: 'PROVEN_DUAL_SMT_GRAPH',
  TAINTED_BY_UNVERIFIED_SYNTHESIS: 'TAINTED_BY_UNVERIFIED_SYNTHESIS',
  REJECTED_INVALID: 'REJECTED_INVALID',
});

function sanitizeIdent(s) {
  const clean = String(s || 'x').replace(/[^A-Za-z0-9_]/g, '_');
  return /^[0-9]/.test(clean) ? `n_${clean}` : clean;
}

function detectFormulaLogic(formulas = []) {
  return detectLogicForFormulas(formulas);
}

function executionGraphHash(graph) {
  if (!Array.isArray(graph?.nodes) || graph.nodes.some(n => !n || typeof n.nodeId !== 'string')) return null;
  return sha256Hex(canonicalJson({
    graphId: graph.graphId, rootInputs: graph.rootInputs || [], edges: graph.edges || [], outputNodeId: graph.outputNodeId,
    nodes: graph.nodes.map(n => ({
      nodeId: n.nodeId, kind: n.kind, rootBindings: n.rootBindings || {},
      pin: n.kind === 'UNVERIFIED_MODEL_SYNTHESIS'
        ? sha256Hex(canonicalJson([n.candidateJs, n.proposedContract]))
        : n.bundle?.bundleSha256 ?? n.bundleSha256,
    })),
  }));
}

/** Verify bundle signatures, artifact identity and nested membership against caller trust. */
export function verifyCapabilityBundleIntegrity(bundle, trust = {}) {
  if (!bundle || !bundle.manifest || !bundle.signature || !bundle.publisherPublicKeyPem) {
    return { ok: false, code: 'MALFORMED_CAPABILITY_BUNDLE', reason: 'Missing manifest, signature, or public key.' };
  }

  if (trust.publisherKeys && !trust.publisherKeys.has(bundle.publisherPublicKeyPem)) {
    return { ok: false, code: 'UNAUTHORIZED_PUBLISHER', reason: 'Publisher key outside the caller trust set.' };
  }
  const kind = bundle.manifest.capabilityKind;
  if (kind === 'ATOMIC_VERIFIED_KERNEL' || kind === 'VERIFIED_SEMANTIC_ADAPTER') {
    const expectedHash = sha256Hex(canonicalJson(bundle.manifest));
    if (expectedHash !== bundle.bundleSha256) {
      return { ok: false, code: 'BUNDLE_MANIFEST_TAMPERED', reason: 'Atomic manifest SHA-256 mismatch.' };
    }
    const sigOk = verifyDomainDigest(
      'IslxSemanticCapabilityBundle.v1\0',
      bundle.bundleSha256,
      bundle.signature,
      bundle.publisherPublicKeyPem,
    );
    if (sigOk.valid !== true) {
      return { ok: false, code: 'INVALID_PUBLISHER_SIGNATURE', reason: 'Ed25519 signature verification failed.' };
    }

    const wasmBytes = Buffer.from(bundle.artifacts?.wasmBytesBase64 || '', 'base64');
    if (sha256Hex(wasmBytes) !== bundle.manifest.wasmSha256) {
      return { ok: false, code: 'WASM_DIGEST_TAMPERED', reason: 'WebAssembly binary SHA-256 mismatch.' };
    }
    const zeroAuth = verifyWasmZeroAmbientAuthority(wasmBytes);
    if (!zeroAuth.ok) {
      return { ok: false, code: zeroAuth.code, reason: 'WebAssembly binary contains forbidden host imports.' };
    }

    const boundCheck = verifyBoundVerificationEvidence(bundle.manifest.islVerificationEvidence, {
      expectedContractSource: bundle.artifacts?.normativeContractSource,
      expectedContractsHash: bundle.manifest.contractsHash,
      expectedGraphHash: bundle.manifest.graphHash,
      expectedExecutableIrHash: bundle.manifest.irHash,
      expectedWasmBytes: wasmBytes,
      expectedEsmSource: bundle.artifacts?.portableEsmJs,
      requireFormalImplementationProof: true,
    });
    if (!boundCheck.ok) {
      return { ok: false, code: 'BOUND_SMT_EVIDENCE_INVALID', reason: boundCheck.reason };
    }
    return { ok: true, kind };
  }

  if (kind === 'COMPOSITE_VERIFIED_GRAPH') {
    const expectedHash = sha256Hex(canonicalJson(bundle.manifest));
    if (expectedHash !== bundle.bundleSha256) {
      return { ok: false, code: 'COMPOSITE_MANIFEST_TAMPERED', reason: 'Composite manifest SHA-256 mismatch.' };
    }
    const sigOk = verifyDomainDigest(
      COMPOSITE_BUNDLE_DOMAIN,
      bundle.bundleSha256,
      bundle.signature,
      bundle.publisherPublicKeyPem,
    );
    if (sigOk.valid !== true) {
      return { ok: false, code: 'INVALID_COMPOSITE_SIGNATURE', reason: 'Composite Ed25519 signature invalid.' };
    }
    const receiptCheck = verifyCompositionReceipt(bundle.manifest.compositionReceipt, trust);
    if (!receiptCheck.ok) {
      return { ok: false, code: 'COMPOSITE_RECEIPT_INVALID', reason: receiptCheck.reason };
    }
    if (bundle.manifest.compositionReceipt.payload.assuranceTier !== ASSURANCE_TIERS.PROVEN_DUAL_SMT_GRAPH) {
      return {
        ok: false,
        code: 'COMPOSITE_TAINTED_ASSURANCE',
        reason: 'Composite capability receipt does not hold PROVEN_DUAL_SMT_GRAPH standing.',
      };
    }
    const members = bundle.manifest.serializedGraphTopology?.nodes;
    const attested = bundle.manifest.compositionReceipt.payload.nodes;
    const embedded = bundle.embeddedBundles;
    if (!Array.isArray(members) || !Array.isArray(attested) || !embedded || !members.length ||
        members.length !== attested.length || members.length !== Object.keys(embedded).length ||
        new Set(members.map(n => n?.nodeId)).size !== members.length) {
      return { ok: false, code: 'COMPOSITE_MEMBERS_INVALID', reason: 'Incomplete composite membership.' };
    }
    if (executionGraphHash(bundle.manifest.serializedGraphTopology) !== bundle.manifest.compositionReceipt.payload.executionGraphSha256) {
      return { ok: false, code: 'COMPOSITE_TOPOLOGY_UNBOUND', reason: 'Topology differs from signed kernel receipt.' };
    }
    for (const member of members) {
      const subBundle = embedded[member.nodeId];
      const pin = attested.find(n => n?.nodeId === member.nodeId);
      if (!subBundle || !pin || pin.bundleSha256 !== subBundle.bundleSha256 ||
          member.bundleSha256 !== subBundle.bundleSha256 || member.bundleKey !== subBundle.key) {
        return { ok: false, code: 'COMPOSITE_MEMBER_PIN_MISMATCH', reason: 'Nested package identity mismatch.' };
      }
      const subCheck = verifyCapabilityBundleIntegrity(subBundle, trust);
      if (!subCheck.ok) {
        return {
          ok: false,
          code: `EMBEDDED_DEPENDENCY_INVALID:${subCheck.code}`,
          reason: `Embedded dependency "${subBundle?.key}" failed verification: ${subCheck.reason}`,
        };
      }
    }
    return { ok: true, kind };
  }

  return { ok: false, code: 'UNSUPPORTED_CAPABILITY_KIND', reason: `Unsupported capabilityKind "${kind}".` };
}

/**
 * Independently verifies a signed Composition Receipt (`islx.composition-receipt/v1`).
 */
export function verifyCompositionReceipt(receipt, trust = {}) {
  if (!receipt?.payload || receipt.payload.schema !== COMPOSITION_RECEIPT_SCHEMA || !receipt.signature || !receipt.kernelPublicKeyPem || !Array.isArray(receipt.payload.nodes) || !receipt.payload.nodes.length) {
    return { ok: false, code: 'MALFORMED_RECEIPT', reason: 'Missing composition receipt payload or signature.' };
  }
  if (trust.kernelKeys && !trust.kernelKeys.has(receipt.kernelPublicKeyPem)) {
    return { ok: false, code: 'UNAUTHORIZED_RECEIPT_SIGNER', reason: 'Kernel signer outside the caller trust set.' };
  }
  const p = receipt.payload;
  const proven = p.assuranceTier === ASSURANCE_TIERS.PROVEN_DUAL_SMT_GRAPH;
  if (typeof p.graphId !== 'string' || !/^[a-f0-9]{64}$/.test(p.executionGraphSha256) ||
      ![ASSURANCE_TIERS.PROVEN_DUAL_SMT_GRAPH, ASSURANCE_TIERS.TAINTED_BY_UNVERIFIED_SYNTHESIS].includes(p.assuranceTier) ||
      !Array.isArray(p.transitiveAuthority?.permissions) || !Array.isArray(p.transitiveAuthority?.effects) ||
      !Number.isFinite(p.transitiveAuthority.maxSpendCents) || p.transitiveAuthority.maxSpendCents < 0 ||
      typeof p.transitiveAuthority.networkAllowed !== 'boolean' || !Array.isArray(p.transitiveAuthority.allowedRecipients) ||
      !Array.isArray(p.transitiveAssumptions) || !Array.isArray(p.topologicalOrder) || !Array.isArray(p.taintedNodeIds) ||
      p.eligibleForCapabilityPromotion !== proven || p.eligibleForZeroModelAutonomousExecution !== proven) {
    return { ok: false, code: 'MALFORMED_RECEIPT', reason: 'Missing signed execution or authority fields.' };
  }
  const nodeIds = new Set(p.topologicalOrder);
  const taintedIds = new Set(p.taintedNodeIds);
  if (p.nodes.length !== nodeIds.size || p.nodes.length !== p.topologicalOrder.length ||
      proven !== (taintedIds.size === 0) || taintedIds.size !== p.taintedNodeIds.length ||
      p.taintedNodeIds.some(id => !nodeIds.has(id)) ||
      p.nodes.some((n, i) => typeof n?.nodeId !== 'string' || n.nodeId !== p.topologicalOrder[i] ||
        !/^[a-f0-9]{64}$/.test(n.bundleSha256) || n.tainted !== taintedIds.has(n.nodeId) ||
        (n.kind === 'UNVERIFIED_MODEL_SYNTHESIS' ? n.verified !== false || !n.tainted : n.verified !== true))) {
    return { ok: false, code: 'MALFORMED_RECEIPT', reason: 'Inconsistent signed membership, order or assurance.' };
  }
  const expectedHash = sha256Hex(canonicalJson(receipt.payload));
  if (expectedHash !== receipt.receiptHash) {
    return { ok: false, code: 'RECEIPT_HASH_TAMPERED', reason: 'Composition receipt SHA-256 mismatch.' };
  }
  const validSig = verifyDomainDigest(
    COMPOSITION_RECEIPT_DOMAIN,
    receipt.receiptHash,
    receipt.signature,
    receipt.kernelPublicKeyPem,
  );
  if (validSig.valid !== true) {
    return { ok: false, code: 'RECEIPT_SIGNATURE_INVALID', reason: 'Composition receipt Ed25519 signature invalid.' };
  }
  return { ok: true };
}

/**
 * Topologically sorts a computational graph and rejects cycles or unknown node references.
 */
export function topologicalSortGraph(nodes = [], edges = []) {
  const nodeMap = new Map();
  for (const n of nodes) {
    if (!n?.nodeId) {
      return { ok: false, code: 'INVALID_NODE_ID', reason: 'Every graph node requires a unique `nodeId`.' };
    }
    if (nodeMap.has(n.nodeId)) {
      return { ok: false, code: 'DUPLICATE_NODE_ID', reason: `Duplicate nodeId "${n.nodeId}".` };
    }
    nodeMap.set(n.nodeId, n);
  }

  const inDegree = new Map([...nodeMap.keys()].map((id) => [id, 0]));
  const adj = new Map([...nodeMap.keys()].map((id) => [id, []]));

  for (const e of edges) {
    if (!nodeMap.has(e.fromNodeId)) {
      return { ok: false, code: 'UNKNOWN_EDGE_SOURCE', reason: `Edge references unknown source node "${e.fromNodeId}".` };
    }
    if (!nodeMap.has(e.toNodeId)) {
      return { ok: false, code: 'UNKNOWN_EDGE_TARGET', reason: `Edge references unknown target node "${e.toNodeId}".` };
    }
    if (e.fromNodeId === e.toNodeId) {
      return { ok: false, code: 'SELF_LOOP_FORBIDDEN', reason: `Self-loop on node "${e.fromNodeId}" is forbidden.` };
    }
    adj.get(e.fromNodeId).push(e.toNodeId);
    inDegree.set(e.toNodeId, inDegree.get(e.toNodeId) + 1);
  }

  const queue = [...inDegree.entries()]
    .filter(([, deg]) => deg === 0)
    .map(([id]) => id)
    .sort();
  const order = [];

  while (queue.length > 0) {
    const curr = queue.shift();
    order.push(curr);
    const neighbors = [...adj.get(curr)].sort();
    for (const nxt of neighbors) {
      const nextDeg = inDegree.get(nxt) - 1;
      inDegree.set(nxt, nextDeg);
      if (nextDeg === 0) {
        queue.push(nxt);
        queue.sort();
      }
    }
  }

  if (order.length !== nodeMap.size) {
    return {
      ok: false,
      code: 'CYCLIC_COMPUTATIONAL_GRAPH',
      reason: 'Computational graph contains a dependency cycle.',
    };
  }
  return { ok: true, order, nodeMap };
}

/**
 * Encodes the entire DAG of node contracts, root input domains, internal edges, and assumptions
 * into a single SMT-LIB 2.6 query to prove global joint satisfiability (catching diamond contradictions)
 * and optionally prove end-to-end composite postconditions!
 */
async function proveGlobalGraphSmtObligations({
  order,
  nodeContracts,
  rootInputs,
  inputBindings, // Map<`${nodeId}.${portName}`, { sourceKind: 'ROOT'|'NODE', refName: string }>
  edges,
  mergedAssumptions,
  environmentAssumptions,
  outputNodeId,
  graphPreconditionsSmt = [],
  explicitBoundaryPreconditionsSmt = null,
  inducedRootPreconditionsSmt = [],
  compositePostconditionsSmt = [],
  compositeConservationLawsSmt = [],
}) {
  const solverInfo = detectSmtSolvers();
  const decls = [];
  const rootAndAssumeAssertions = [];
  const assertions = [];
  const rootSymMap = {};
  const nodeOutSymMap = {};

  for (const [id, a] of mergedAssumptions.entries()) {
    const aSym = `g_assume__${sanitizeIdent(id)}`;
    decls.push(`(declare-const ${aSym} ${a.sort})`);
    const val = Object.hasOwn(environmentAssumptions, id) ? environmentAssumptions[id] : a.expectedValue;
    if (val !== undefined && val !== null) {
      const eq = `(= ${aSym} ${a.sort === 'Bool' ? smtBoolLiteral(val) : smtIntLiteral(val)})`;
      rootAndAssumeAssertions.push(eq);
      assertions.push(eq);
    }
  }

  for (const rInp of rootInputs) {
    const rSym = `g_root__${sanitizeIdent(rInp.name)}`;
    rootSymMap[rInp.name] = rSym;
    decls.push(`(declare-const ${rSym} ${rInp.semanticType.primitiveSort})`);
    for (const inv of rInp.semanticType.domainInvariantsSmt) {
      const domExpr = substituteSmtSymbols(inv, { val: rSym });
      rootAndAssumeAssertions.push(domExpr);
      assertions.push(domExpr);
    }
  }

  const rootPreMap = { ...rootSymMap };
  for (const [id] of mergedAssumptions.entries()) {
    const aSym = `g_assume__${sanitizeIdent(id)}`;
    rootPreMap[`assume_${id}`] = aSym;
    rootPreMap[id] = aSym;
  }

  for (const gp of graphPreconditionsSmt) {
    assertions.push(substituteSmtSymbols(gp, rootPreMap));
  }

  const nonCircularPremiseAssertions = [...assertions];
  const edgeTouchingPreconditionGoals = [];

  for (const nodeId of order) {
    const contract = nodeContracts.get(nodeId);
    const localMap = {};
    const edgeBoundPortSyms = new Set();

    for (const [id] of mergedAssumptions.entries()) {
      const aSym = `g_assume__${sanitizeIdent(id)}`;
      localMap[`assume_${id}`] = aSym;
      localMap[id] = aSym;
    }

    for (const inp of contract.inputs) {
      const bind = inputBindings.get(`${nodeId}.${inp.name}`);
      const boundSym =
        bind.sourceKind === 'ROOT' ? rootSymMap[bind.refName] : nodeOutSymMap[bind.refName];
      localMap[inp.name] = boundSym;
      if (bind.sourceKind === 'NODE') {
        edgeBoundPortSyms.add(boundSym);
      }
    }

    const outSym = `g_node_out__${sanitizeIdent(nodeId)}`;
    nodeOutSymMap[nodeId] = outSym;
    decls.push(`(declare-const ${outSym} ${contract.output.semanticType.primitiveSort})`);
    localMap.result = outSym;
    localMap[contract.output.name] = outSym;

    for (const inv of contract.output.semanticType.domainInvariantsSmt) {
      const outDom = substituteSmtSymbols(inv, { val: outSym });
      assertions.push(outDom);
      nonCircularPremiseAssertions.push(outDom);
    }

    for (const pre of contract.preconditionsSmt) {
      const translatedPre = substituteSmtSymbols(pre, localMap);
      assertions.push(translatedPre);
      const touchesInternalEdge = [...edgeBoundPortSyms].some((s) =>
        new RegExp(`\\b${s}\\b`).test(translatedPre),
      );
      if (touchesInternalEdge) {
        edgeTouchingPreconditionGoals.push(translatedPre);
      } else {
        nonCircularPremiseAssertions.push(translatedPre);
      }
    }

    for (const f of [
      ...contract.postconditionsSmt,
      ...contract.conservationLawsSmt,
      ...contract.invariantsSmt,
    ]) {
      const tr = substituteSmtSymbols(f, localMap);
      assertions.push(tr);
      nonCircularPremiseAssertions.push(tr);
    }
  }

  const logic = detectFormulaLogic(assertions);
  const consistency = await executeDualSmtObligation({
    logic,
    declarations: decls,
    assertions,
    expectSat: true,
    solverInfo,
  });

  if (!consistency.ok) {
    return {
      ok: false,
      code: 'CONTRADICTORY_GRAPH_CONTRACTS',
      reason: `Whole-graph contract & assumption conjunction is unsatisfiable across branches (${consistency.verdict}).`,
      consistency,
      cpuMs: consistency.cpuMs,
      wallMs: consistency.wallMs,
    };
  }

  // Non-circular relational precondition obligation across multi-input edges
  let relCpu = 0;
  let relWall = 0;
  if (edgeTouchingPreconditionGoals.length > 0) {
    const relGoalConj = `(and ${edgeTouchingPreconditionGoals.join(' ')})`;
    const relCheck = await executeDualSmtObligation({
      logic: detectFormulaLogic([...nonCircularPremiseAssertions, relGoalConj]),
      declarations: decls,
      assertions: [...nonCircularPremiseAssertions, `(not ${relGoalConj})`],
      expectSat: false,
      solverInfo,
    });
    relCpu = relCheck.cpuMs;
    relWall = relCheck.wallMs;
    if (!relCheck.ok) {
      return {
        ok: false,
        code: 'RELATIONAL_NODE_PRECONDITION_FALSIFIED',
        reason: 'Upstream node postconditions do not jointly satisfy multi-port downstream relational preconditions.',
        counterexample: relCheck.counterexample,
        cpuMs: Number((consistency.cpuMs + relCpu).toFixed(3)),
        wallMs: Number((consistency.wallMs + relWall).toFixed(3)),
      };
    }
  }

  let preCpu = relCpu;
  let preWall = relWall;
  if (
    Array.isArray(explicitBoundaryPreconditionsSmt) &&
    explicitBoundaryPreconditionsSmt.length > 0 &&
    inducedRootPreconditionsSmt.length > 0
  ) {
    const boundaryPremises = [
      ...rootAndAssumeAssertions,
      ...explicitBoundaryPreconditionsSmt.map((bp) => substituteSmtSymbols(bp, rootPreMap)),
    ];
    const inducedGoals = inducedRootPreconditionsSmt.map((ip) => substituteSmtSymbols(ip, rootPreMap));
    const inducedConj = `(and ${inducedGoals.join(' ')})`;
    const preEntail = await executeDualSmtObligation({
      logic: detectFormulaLogic([...boundaryPremises, inducedConj]),
      declarations: decls,
      assertions: [...boundaryPremises, `(not ${inducedConj})`],
      expectSat: false,
      solverInfo,
    });
    preCpu = preEntail.cpuMs;
    preWall = preEntail.wallMs;
    if (!preEntail.ok) {
      return {
        ok: false,
        code: 'COMPOSITE_BOUNDARY_PRECONDITION_INSUFFICIENT',
        reason: 'Declared composite boundary preconditions do not entail all internal entry-node preconditions.',
        counterexample: preEntail.counterexample,
        cpuMs: Number((consistency.cpuMs + preCpu).toFixed(3)),
        wallMs: Number((consistency.wallMs + preWall).toFixed(3)),
      };
    }
  }

  let compositeEntailment = null;
  let extraCpu = preCpu;
  let extraWall = preWall;

  if (compositePostconditionsSmt.length > 0 || compositeConservationLawsSmt.length > 0) {
    const compMap = { ...rootSymMap };
    for (const [id] of mergedAssumptions.entries()) {
      const aSym = `g_assume__${sanitizeIdent(id)}`;
      compMap[`assume_${id}`] = aSym;
      compMap[id] = aSym;
    }
    compMap.result = nodeOutSymMap[outputNodeId];
    const outContract = nodeContracts.get(outputNodeId);
    if (outContract) {
      compMap[outContract.output.name] = nodeOutSymMap[outputNodeId];
    }

    const compGoals = [...compositePostconditionsSmt, ...compositeConservationLawsSmt].map((g) =>
      substituteSmtSymbols(g, compMap),
    );
    const goalConj = `(and ${compGoals.join(' ')})`;
    const compLogic = detectFormulaLogic([...assertions, goalConj]);

    compositeEntailment = await executeDualSmtObligation({
      logic: compLogic,
      declarations: decls,
      assertions: [...assertions, `(not ${goalConj})`],
      expectSat: false,
      solverInfo,
    });
    extraCpu += compositeEntailment.cpuMs;
    extraWall += compositeEntailment.wallMs;

    if (!compositeEntailment.ok) {
      return {
        ok: false,
        code: 'COMPOSITE_BOUNDARY_POSTCONDITION_FALSIFIED',
        reason: 'Composed DAG does not entail the declared composite boundary postconditions/conservation laws.',
        counterexample: compositeEntailment.counterexample,
        compositeEntailment,
        cpuMs: Number((consistency.cpuMs + extraCpu).toFixed(3)),
        wallMs: Number((consistency.wallMs + extraWall).toFixed(3)),
      };
    }
  }

  return {
    ok: true,
    consistency,
    compositeEntailment,
    cpuMs: Number((consistency.cpuMs + extraCpu).toFixed(3)),
    wallMs: Number((consistency.wallMs + extraWall).toFixed(3)),
  };
}

/**
 * Graph-Level Verification Kernel (`verifyComputationalGraph`):
 *
 * Input `graphSpec`:
 *   - `graphId`: string
 *   - `version`: string (default `'1.0.0'`)
 *   - `rootInputs`: `[{ name, semanticType, maxStalenessMs }]`
 *   - `nodes`: Array of:
 *       * `{ nodeId, kind: 'VERIFIED_CAPABILITY', bundle, rootBindings?: { [inputPort]: rootInputName } }`
 *       * `{ nodeId, kind: 'UNVERIFIED_MODEL_SYNTHESIS', candidateJs, proposedContract, rootBindings?: { ... } }`
 *   - `edges`: `[{ fromNodeId, toNodeId, toInputPort }]`
 *   - `outputNodeId`: string (sink node producing the graph output)
 */
export async function verifyComputationalGraph(
  graphSpec,
  {
    equivalenceCertificates = [],
    trust = {},
    environmentAssumptions = {},
    kernelKeys = null,
    compositePreconditionsSmt = null,
    compositePostconditionsSmt = [],
    compositeConservationLawsSmt = [],
  } = {},
) {
  const cpu0 = process.cpuUsage();
  const wall0 = performance.now();

  const finishError = (code, reason, details = {}) => {
    const dCpu = process.cpuUsage(cpu0);
    return {
      ok: false,
      code,
      reason,
      assuranceTier: ASSURANCE_TIERS.REJECTED_INVALID,
      ...details,
      verificationCpuMs: Number(((dCpu.user + dCpu.system) / 1000).toFixed(3)),
      verificationWallMs: Number((performance.now() - wall0).toFixed(3)),
    };
  };

  if (!graphSpec?.graphId || !Array.isArray(graphSpec.nodes) || graphSpec.nodes.length === 0) {
    return finishError('EMPTY_OR_INVALID_GRAPH', 'Computational graph requires `graphId` and at least 1 node.');
  }

  const topo = topologicalSortGraph(graphSpec.nodes, graphSpec.edges || []);
  if (!topo.ok) return finishError(topo.code, topo.reason);

  const { order, nodeMap } = topo;
  if (!graphSpec.outputNodeId || !nodeMap.has(graphSpec.outputNodeId)) {
    return finishError('INVALID_OUTPUT_NODE', `Output node "${graphSpec.outputNodeId}" does not exist in graph.`);
  }

  const rootInputMap = new Map();
  for (const r of graphSpec.rootInputs || []) {
    if (!r?.name || !r?.semanticType) {
      return finishError('INVALID_ROOT_INPUT', 'Every rootInput requires `name` and `semanticType`.');
    }
    rootInputMap.set(r.name, r);
  }

  const nodeContracts = new Map();
  const nodeAssuranceRecords = [];
  const taintedNodeIds = new Set();
  const mergedAssumptions = new Map();
  const transitivePermissions = new Set();
  const transitiveEffects = new Set();
  const transitiveStateReads = new Set();
  const transitiveStateWrites = new Set();
  const transitiveAllowedRecipients = new Set();
  let transitiveMaxSpendCents = 0;
  let transitiveNetworkAllowed = false;

  // 1. Validate every node individually
  for (const nodeId of order) {
    const node = nodeMap.get(nodeId);
    if (node.kind === 'UNVERIFIED_MODEL_SYNTHESIS') {
      if (!node.proposedContract || node.proposedContract.schema !== SEMANTIC_CONTRACT_SCHEMA) {
        return finishError(
          'MISSING_PROPOSED_CONTRACT_ON_SYNTHESIS_NODE',
          `Unverified synthesis node "${nodeId}" must still declare a typed port schema (` + 'proposedContract' + `).`,
        );
      }
      const parsed = parseAgentJsFunction(node.candidateJs || '');
      if (!parsed.ok) {
        return finishError('INVALID_SYNTHESIS_CANDIDATE_JS', `Synthesis node "${nodeId}": ${parsed.reason}`);
      }
      taintedNodeIds.add(nodeId);
      nodeContracts.set(nodeId, node.proposedContract);
      nodeAssuranceRecords.push({
        nodeId,
        kind: 'UNVERIFIED_MODEL_SYNTHESIS',
        capKey: null,
        bundleSha256: sha256Hex(String(node.candidateJs)),
        publisherFingerprint: 'unverified-model-candidate',
        verified: false,
        tainted: true,
      });
    } else if (node.kind === 'VERIFIED_CAPABILITY') {
      const check = verifyCapabilityBundleIntegrity(node.bundle, trust);
      if (!check.ok) {
        return finishError(check.code, `Node "${nodeId}" failed bundle verification: ${check.reason}`, { nodeId });
      }
      const sc = node.bundle.manifest.semanticContract;
      nodeContracts.set(nodeId, sc);
      nodeAssuranceRecords.push({
        nodeId,
        kind: node.bundle.manifest.capabilityKind,
        capKey: node.bundle.key,
        bundleSha256: node.bundle.bundleSha256,
        publisherId: node.bundle.manifest.publisherId,
        publisherFingerprint: node.bundle.manifest.publisherFingerprint,
        verified: true,
        tainted: false,
      });
    } else {
      return finishError('UNKNOWN_NODE_KIND', `Unsupported node kind "${node.kind}" on "${nodeId}".`);
    }

    const sc = nodeContracts.get(nodeId);
    for (const p of sc.authority.permissions) transitivePermissions.add(p);
    for (const ef of sc.authority.effects) transitiveEffects.add(ef);
    for (const sr of sc.stateDependencies.reads) transitiveStateReads.add(sr);
    for (const sw of sc.stateDependencies.writes) transitiveStateWrites.add(sw);
    for (const rec of sc.authority.allowedRecipients) transitiveAllowedRecipients.add(rec);
    transitiveMaxSpendCents += sc.authority.maxSpendCents;
    if (sc.authority.networkAllowed) transitiveNetworkAllowed = true;

    for (const a of sc.assumptions) {
      const envVal = Object.hasOwn(environmentAssumptions, a.id) ? environmentAssumptions[a.id] : undefined;
      if (envVal !== undefined && a.expectedValue !== undefined && envVal !== a.expectedValue) {
        return finishError(
          'ASSUMPTION_ENVIRONMENT_VIOLATION',
          `Node "${nodeId}" (${sc.capId}) requires assumption "${a.id}" === ${JSON.stringify(a.expectedValue)}, got ${JSON.stringify(envVal)}.`,
          { nodeId, assumptionId: a.id, affectedCapId: sc.capId },
        );
      }
      if (mergedAssumptions.has(a.id)) {
        const prev = mergedAssumptions.get(a.id);
        if (
          prev.sort !== a.sort ||
          (prev.expectedValue !== undefined &&
            a.expectedValue !== undefined &&
            prev.expectedValue !== a.expectedValue)
        ) {
          return finishError(
            'CONTRADICTORY_GRAPH_ASSUMPTIONS',
            `Graph nodes "${prev.ownerNodeId}" and "${nodeId}" hold contradictory assumptions on "${a.id}".`,
            { assumptionId: a.id, nodes: [prev.ownerNodeId, nodeId] },
          );
        }
        prev.dependentNodeIds.push(nodeId);
      } else {
        mergedAssumptions.set(a.id, {
          ...a,
          ownerNodeId: nodeId,
          dependentNodeIds: [nodeId],
        });
      }
    }
  }

  // 2. Validate port bindings (root bindings + incoming edges) & propagate taint forward
  const inputBindings = new Map();
  const incomingEdgeByPort = new Map();
  for (const e of graphSpec.edges || []) {
    const portKey = `${e.toNodeId}.${e.toInputPort}`;
    if (incomingEdgeByPort.has(portKey)) {
      return finishError('DUPLICATE_PORT_BINDING', `Port "${portKey}" has multiple incoming edges.`);
    }
    incomingEdgeByPort.set(portKey, e);
  }

  for (const nodeId of order) {
    const node = nodeMap.get(nodeId);
    const sc = nodeContracts.get(nodeId);
    const rootBindings = node.rootBindings || {};

    for (const inp of sc.inputs) {
      const portKey = `${nodeId}.${inp.name}`;
      const hasEdge = incomingEdgeByPort.has(portKey);
      const hasRoot = Object.hasOwn(rootBindings, inp.name);
      if (hasEdge && hasRoot) {
        return finishError(
          'DUPLICATE_PORT_BINDING',
          `Port "${portKey}" is bound to both an upstream edge and root input "${rootBindings[inp.name]}".`,
        );
      }
      if (!hasEdge && !hasRoot) {
        return finishError('UNBOUND_NODE_INPUT', `Port "${portKey}" (${sc.capId}) is unbound.`);
      }
      if (hasRoot) {
        const rootName = rootBindings[inp.name];
        const rootSpec = rootInputMap.get(rootName);
        if (!rootSpec) {
          return finishError('UNKNOWN_ROOT_INPUT', `Port "${portKey}" references undeclared rootInput "${rootName}".`);
        }
        // 2a. Semantic type compatibility from rootInput into node input port
        const srcType = rootSpec.semanticType;
        const dstType = inp.semanticType;
        if (srcType.semanticTypeSha256 !== dstType.semanticTypeSha256) {
          const matchingCert = equivalenceCertificates.find(
            (c) =>
              c?.payload?.sourceTypeSha256 === srcType.semanticTypeSha256 &&
              c?.payload?.targetTypeSha256 === dstType.semanticTypeSha256 &&
              verifySemanticRefinementCertificate(c, trust.refinementKeys ?? new Set()).ok,
          );
          if (!matchingCert) {
            const ref = await proveSemanticTypeRefinement(srcType, dstType);
            if (!ref.ok) {
              return finishError(
                ref.code,
                `Root input "${rootName}" incompatible with "${portKey}": ${ref.reason}`,
                { rootInput: rootName, targetPort: portKey, requiresVerifiedAdapter: Boolean(ref.requiresVerifiedAdapter) },
              );
            }
          }
        }
        // 2b. Temporal freshness check on rootInput
        if (inp.maxStalenessMs !== null) {
          const rootFresh = Number.isFinite(rootSpec.guaranteedFreshnessMs)
            ? Number(rootSpec.guaranteedFreshnessMs)
            : 0;
          if (rootFresh > inp.maxStalenessMs) {
            return finishError(
              'TEMPORAL_FRESHNESS_VIOLATION',
              `Root input "${rootName}" freshness (${rootFresh}ms) exceeds "${portKey}" limit (${inp.maxStalenessMs}ms).`,
              { rootInput: rootName, targetPort: portKey },
            );
          }
        }
        inputBindings.set(portKey, { sourceKind: 'ROOT', refName: rootName });
      } else {
        const edge = incomingEdgeByPort.get(portKey);
        if (taintedNodeIds.has(edge.fromNodeId)) {
          taintedNodeIds.add(nodeId);
        }
        inputBindings.set(portKey, { sourceKind: 'NODE', refName: edge.fromNodeId });
      }
    }
  }

  // Update taint status on assurance records after topological propagation
  for (const rec of nodeAssuranceRecords) {
    if (taintedNodeIds.has(rec.nodeId)) {
      rec.tainted = true;
    }
  }

  const effectiveGraphPreconditionsSmt = [
    ...(graphSpec.preconditionsSmt || []),
    ...(compositePreconditionsSmt || []),
  ];

  // Collect induced root preconditions from clauses whose referenced ports are 100% bound to root inputs
  const inducedRootPreconditionsSmt = [];
  for (const nodeId of order) {
    const node = nodeMap.get(nodeId);
    const sc = nodeContracts.get(nodeId);
    const rootBindings = node.rootBindings || {};
    if (sc.preconditionsSmt.length > 0 && Object.keys(rootBindings).length > 0) {
      const portToRoot = {};
      const nonRootPorts = [];
      for (const i of sc.inputs) {
        if (Object.hasOwn(rootBindings, i.name)) portToRoot[i.name] = rootBindings[i.name];
        else nonRootPorts.push(i.name);
      }
      for (const pre of sc.preconditionsSmt) {
        const mentionsEdgePort = nonRootPorts.some((p) => new RegExp(`\\b${p}\\b`).test(pre));
        if (!mentionsEdgePort) {
          inducedRootPreconditionsSmt.push(substituteSmtSymbols(pre, portToRoot));
        }
      }
    }
  }

  // 3. Verify every connecting edge in Dual-SMT (`Z3` + `cvc5`)
  const edgeProofs = [];
  for (const e of graphSpec.edges || []) {
    const upNode = nodeMap.get(e.fromNodeId);
    const upSc = nodeContracts.get(e.fromNodeId);
    const downSc = nodeContracts.get(e.toNodeId);

    // Propagate graph-level preconditions over upstream's root-bound ports into upstream edge context
    const upstreamContextAssertionsSmt = [];
    const upRootBindings = upNode.rootBindings || {};
    if (Object.keys(upRootBindings).length > 0 && effectiveGraphPreconditionsSmt.length > 0) {
      const rootToUpPort = {};
      for (const [portName, rootName] of Object.entries(upRootBindings)) {
        rootToUpPort[rootName] = portName;
      }
      for (const gp of effectiveGraphPreconditionsSmt) {
        // Include only clauses whose root identifiers are bound on `upNode`
        const mentionsUnboundRoot = [...rootInputMap.keys()].some(
          (rKey) => !Object.hasOwn(rootToUpPort, rKey) && new RegExp(`\\b${rKey}\\b`).test(gp),
        );
        if (!mentionsUnboundRoot) {
          upstreamContextAssertionsSmt.push(substituteSmtSymbols(gp, rootToUpPort));
        }
      }
    }

    const edgeCheck = await proveEdgeSemanticCompatibility({
      upstreamContract: upSc,
      downstreamContract: downSc,
      targetInputName: e.toInputPort,
      equivalenceCertificates,
      trustedRefinementKeys: trust.refinementKeys,
      environmentAssumptions,
      upstreamContextAssertionsSmt,
      deferMultiPortPreconditionsToGraphKernel: true,
    });
    if (!edgeCheck.ok) {
      return finishError(edgeCheck.code, edgeCheck.reason, {
        failedEdge: e,
        requiresVerifiedAdapter: edgeCheck.requiresVerifiedAdapter,
        counterexample: edgeCheck.counterexample || null,
        edgeCheck,
      });
    }
    edgeProofs.push({
      fromNodeId: e.fromNodeId,
      toNodeId: e.toNodeId,
      toInputPort: e.toInputPort,
      code: edgeCheck.code,
      upstreamTypeUri: edgeCheck.upstreamTypeUri,
      downstreamTypeUri: edgeCheck.downstreamTypeUri,
      usedEquivalenceCertHash: edgeCheck.usedEquivalenceCertHash,
      nonVacuitySmt2Sha256: edgeCheck.nonVacuitySmt2Sha256,
      entailmentSmt2Sha256: edgeCheck.entailmentSmt2Sha256,
      cpuMs: edgeCheck.cpuMs,
      wallMs: edgeCheck.wallMs,
    });
  }

  // 4. Whole-graph global consistency & composite postcondition proof
  const globalProof = await proveGlobalGraphSmtObligations({
    order,
    nodeContracts,
    rootInputs: graphSpec.rootInputs || [],
    inputBindings,
    edges: graphSpec.edges || [],
    mergedAssumptions,
    environmentAssumptions,
    outputNodeId: graphSpec.outputNodeId,
    graphPreconditionsSmt: effectiveGraphPreconditionsSmt,
    explicitBoundaryPreconditionsSmt: compositePreconditionsSmt,
    inducedRootPreconditionsSmt,
    compositePostconditionsSmt,
    compositeConservationLawsSmt,
  });
  if (!globalProof.ok) {
    return finishError(globalProof.code, globalProof.reason, {
      counterexample: globalProof.counterexample || null,
      globalProof,
    });
  }

  const hasUnverifiedSynthesis = taintedNodeIds.size > 0;
  const assuranceTier = hasUnverifiedSynthesis
    ? ASSURANCE_TIERS.TAINTED_BY_UNVERIFIED_SYNTHESIS
    : ASSURANCE_TIERS.PROVEN_DUAL_SMT_GRAPH;

  const cpuDelta = process.cpuUsage(cpu0);
  const verificationCpuMs = Number(((cpuDelta.user + cpuDelta.system) / 1000).toFixed(3));
  const verificationWallMs = Number((performance.now() - wall0).toFixed(3));

  const solverInfo = detectSmtSolvers();
  const canonicalGraphDescriptor = {
    graphId: graphSpec.graphId,
    version: graphSpec.version || '1.0.0',
    topologicalOrder: order,
    rootInputs: (graphSpec.rootInputs || []).map((r) => ({
      name: r.name,
      semanticTypeSha256: r.semanticType.semanticTypeSha256,
      typeUri: r.semanticType.typeUri,
    })),
    nodes: nodeAssuranceRecords,
    edges: (graphSpec.edges || []).map((e) => ({
      fromNodeId: e.fromNodeId,
      toNodeId: e.toNodeId,
      toInputPort: e.toInputPort,
    })),
    outputNodeId: graphSpec.outputNodeId,
  };
  const graphContentSha256 = sha256Hex(canonicalJson(canonicalGraphDescriptor));

  const receiptPayload = {
    schema: COMPOSITION_RECEIPT_SCHEMA,
    graphId: graphSpec.graphId,
    version: graphSpec.version || '1.0.0',
    graphContentSha256,
    executionGraphSha256: executionGraphHash(graphSpec),
    assuranceTier,
    taintedNodeIds: [...taintedNodeIds].sort(),
    eligibleForZeroModelAutonomousExecution: !hasUnverifiedSynthesis,
    eligibleForCapabilityPromotion: !hasUnverifiedSynthesis,
    topologicalOrder: order,
    nodes: nodeAssuranceRecords,
    edgeProofs,
    globalConsistencySmt2Sha256: globalProof.consistency.smt2Sha256,
    compositeBoundaryEntailmentSmt2Sha256: globalProof.compositeEntailment?.smt2Sha256 || null,
    solvers: {
      z3Version: solverInfo.z3Version,
      cvc5Version: solverInfo.cvc5Version,
    },
    transitiveAuthority: {
      permissions: [...transitivePermissions].sort(),
      effects: [...transitiveEffects].sort(),
      maxSpendCents: transitiveMaxSpendCents,
      allowedRecipients: [...transitiveAllowedRecipients].sort(),
      networkAllowed: transitiveNetworkAllowed,
    },
    transitiveStateDependencies: {
      reads: [...transitiveStateReads].sort(),
      writes: [...transitiveStateWrites].sort(),
    },
    transitiveAssumptions: [...mergedAssumptions.values()].map((a) => ({
      id: a.id,
      sort: a.sort,
      expectedValue: a.expectedValue,
      dependentNodeIds: a.dependentNodeIds,
    })),
    verificationComputeMetrics: {
      verificationCpuMs,
      verificationWallMs,
      modelInferenceCalls: 0,
      note: 'Zero model calls during kernel verification; host SMT solver CPU and wall-clock time measured explicitly.',
    },
    verifiedAtIso: new Date().toISOString(),
  };

  const keys = kernelKeys || generateEd25519ActorKeys('islx-graph-verification-kernel');
  const receiptHash = sha256Hex(canonicalJson(receiptPayload));
  const signature = signDomainDigest(
    COMPOSITION_RECEIPT_DOMAIN,
    receiptHash,
    keys.privateKeyPem,
    keys.publicKeyPem,
  );

  return {
    ok: true,
    assuranceTier,
    eligibleForZeroModelAutonomousExecution: !hasUnverifiedSynthesis,
    eligibleForCapabilityPromotion: !hasUnverifiedSynthesis,
    taintedNodeIds: [...taintedNodeIds].sort(),
    inducedRootPreconditionsSmt,
    graphContentSha256,
    receipt: {
      payload: receiptPayload,
      receiptHash,
      kernelPublicKeyPem: keys.publicKeyPem,
      signature,
    },
    verificationCpuMs,
    verificationWallMs,
  };
}

/**
 * Recursive Composition (`promoteVerifiedGraphToCapability`):
 *
 * Packages a proven, untainted computational graph into a first-class reusable capability
 * (`COMPOSITE_VERIFIED_GRAPH`) with a Dual-SMT-proven boundary `SemanticCapabilityContract`.
 * Tainted graphs containing any `UNVERIFIED_MODEL_SYNTHESIS` node fail closed!
 */
export async function promoteVerifiedGraphToCapability({
  capId,
  version = '1.0.0',
  graphSpec,
  outputPortName = 'compositeResult',
  boundaryPreconditionsSmt = [],
  boundaryPostconditionsSmt = [],
  boundaryConservationLawsSmt = [],
  equivalenceCertificates = [],
  publisherId = 'composite-publisher',
  publisherKeys = null,
} = {}) {
  // Preliminary check: explicitly forbid promoting any graph with unverified synthesis nodes
  if ((graphSpec?.nodes || []).some((n) => n.kind === 'UNVERIFIED_MODEL_SYNTHESIS')) {
    return {
      ok: false,
      code: 'UNVERIFIED_SYNTHESIS_PROMOTION_FORBIDDEN',
      reason: 'Graphs containing unverified model-synthesized nodes cannot be promoted to verified capabilities.',
    };
  }

  const verified = await verifyComputationalGraph(graphSpec, {
    equivalenceCertificates,
    compositePreconditionsSmt: boundaryPreconditionsSmt,
    compositePostconditionsSmt: boundaryPostconditionsSmt,
    compositeConservationLawsSmt: boundaryConservationLawsSmt,
  });

  if (!verified.ok) {
    return {
      ok: false,
      code: verified.code,
      reason: verified.reason,
      details: verified,
    };
  }

  if (!verified.eligibleForCapabilityPromotion) {
    return {
      ok: false,
      code: 'UNVERIFIED_SYNTHESIS_PROMOTION_FORBIDDEN',
      reason: 'Graph assurance tier does not permit capability promotion.',
    };
  }

  const sinkNode = graphSpec.nodes.find((n) => n.nodeId === graphSpec.outputNodeId);
  const sinkContract = sinkNode.bundle.manifest.semanticContract;
  const rPayload = verified.receipt.payload;

  const effectiveBoundaryPreconditions = [
    ...new Set([...boundaryPreconditionsSmt, ...(verified.inducedRootPreconditionsSmt || [])]),
  ];

  const boundaryContract = defineSemanticCapabilityContract({
    capId,
    version,
    inputs: graphSpec.rootInputs,
    output: {
      name: outputPortName,
      semanticType: sinkContract.output.semanticType,
      guaranteedFreshnessMs: sinkContract.output.guaranteedFreshnessMs,
      stateWriteKey: sinkContract.output.stateWriteKey,
    },
    assumptions: rPayload.transitiveAssumptions.map((a) => ({
      id: a.id,
      sort: a.sort,
      expectedValue: a.expectedValue,
    })),
    preconditionsSmt: effectiveBoundaryPreconditions,
    postconditionsSmt:
      boundaryPostconditionsSmt.length > 0
        ? boundaryPostconditionsSmt
        : sinkContract.output.semanticType.domainInvariantsSmt.map((inv) =>
            substituteSmtSymbols(inv, { val: 'result' }),
          ),
    conservationLawsSmt: boundaryConservationLawsSmt,
    stateDependencies: rPayload.transitiveStateDependencies,
    authority: rPayload.transitiveAuthority,
  });

  const embeddedBundles = {};
  const directDependencyKeys = [];
  for (const n of graphSpec.nodes) {
    embeddedBundles[n.nodeId] = n.bundle;
    directDependencyKeys.push(n.bundle.key);
  }

  const keys = publisherKeys || generateEd25519ActorKeys(publisherId);
  const publisherFingerprint = sha256Hex(keys.publicKeyPem).slice(0, 16);

  const serializedGraphTopology = {
    graphId: graphSpec.graphId,
    version: graphSpec.version || version,
    rootInputs: graphSpec.rootInputs,
    nodes: graphSpec.nodes.map((n) => ({
      nodeId: n.nodeId,
      kind: 'VERIFIED_CAPABILITY',
      bundleKey: n.bundle.key,
      bundleSha256: n.bundle.bundleSha256,
      rootBindings: n.rootBindings || {},
    })),
    edges: graphSpec.edges || [],
    outputNodeId: graphSpec.outputNodeId,
  };

  const manifest = {
    schema: 'islx.composite-capability-bundle/v1',
    key: `${capId}@${version}`,
    capId,
    version,
    capabilityKind: 'COMPOSITE_VERIFIED_GRAPH',
    publisherId,
    publisherFingerprint,
    params: (graphSpec.rootInputs || []).map((r) => r.name),
    arity: (graphSpec.rootInputs || []).length,
    directDependencyKeys: [...new Set(directDependencyKeys)].sort(),
    semanticContract: boundaryContract,
    compositionReceipt: verified.receipt,
    serializedGraphTopology,
    publishedAtIso: new Date().toISOString(),
  };

  const bundleSha256 = sha256Hex(canonicalJson(manifest));
  const signature = signDomainDigest(
    COMPOSITE_BUNDLE_DOMAIN,
    bundleSha256,
    keys.privateKeyPem,
    keys.publicKeyPem,
  );

  return {
    ok: true,
    key: manifest.key,
    bundleSha256,
    manifest,
    publisherPublicKeyPem: keys.publicKeyPem,
    signature,
    embeddedBundles,
    verificationCpuMs: verified.verificationCpuMs,
    verificationWallMs: verified.verificationWallMs,
  };
}

/**
 * Executes an atomic, adapter, or recursively composed capability bundle on concrete ordered or named inputs.
 */
export async function executeCapabilityBundle(
  bundle,
  namedInputs,
  { wasmModuleCache = new Map(), executionContext = {} } = {},
) {
  const integrity = verifyCapabilityBundleIntegrity(bundle, executionContext.trust);
  if (!integrity.ok) {
    return { ok: false, code: integrity.code, reason: integrity.reason };
  }

  const sc = bundle.manifest.semanticContract;

  // Enforce live assumptions on this bundle
  const liveAssumptions = executionContext.liveAssumptions || {};
  for (const a of sc.assumptions) {
    if (Object.hasOwn(liveAssumptions, a.id) && a.expectedValue !== undefined && liveAssumptions[a.id] !== a.expectedValue) {
      return {
        ok: false,
        code: 'ASSUMPTION_INVALIDATED_AT_EXECUTION',
        reason: `Capability "${bundle.key}" halted: assumption "${a.id}" expected ${JSON.stringify(a.expectedValue)}, got ${JSON.stringify(liveAssumptions[a.id])}.`,
        affectedCapKey: bundle.key,
        assumptionId: a.id,
      };
    }
  }

  // Enforce permission & authority boundary if caller supplies an explicit authority policy
  if (executionContext.enforceAuthority) {
    const grantedPerms = new Set(executionContext.grantedPermissions || []);
    const missingPerms = sc.authority.permissions.filter((p) => !grantedPerms.has(p));
    if (missingPerms.length > 0) {
      return {
        ok: false,
        code: 'TRANSITIVE_PERMISSION_DENIED',
        reason: `Capability "${bundle.key}" requires ungranted permission(s): ${missingPerms.join(', ')}.`,
        missingPermissions: missingPerms,
        affectedCapKey: bundle.key,
      };
    }
    const grantedEffects = new Set(executionContext.grantedEffects || []);
    const forbiddenEffects = sc.authority.effects.filter((ef) => !grantedEffects.has(ef));
    if (forbiddenEffects.length > 0) {
      return {
        ok: false,
        code: 'TRANSITIVE_EFFECT_DENIED',
        reason: `Capability "${bundle.key}" requires unauthorized effect(s): ${forbiddenEffects.join(', ')}.`,
        forbiddenEffects,
        affectedCapKey: bundle.key,
      };
    }
    if (
      Number.isFinite(executionContext.maxSpendCents) &&
      sc.authority.maxSpendCents > executionContext.maxSpendCents
    ) {
      return {
        ok: false,
        code: 'SPEND_AUTHORITY_EXCEEDED',
        reason: `Capability "${bundle.key}" maxSpendCents (${sc.authority.maxSpendCents}) exceeds caller limit (${executionContext.maxSpendCents}).`,
        affectedCapKey: bundle.key,
      };
    }
  }

  // Optional external trust / epoch-lease evaluator hook (Pillar 5)
  if (typeof executionContext.trustGateFn === 'function') {
    const trustRes = executionContext.trustGateFn(bundle);
    if (!trustRes.ok) {
      return trustRes;
    }
  }

  const kind = bundle.manifest.capabilityKind;
  if (kind === 'ATOMIC_VERIFIED_KERNEL' || kind === 'VERIFIED_SEMANTIC_ADAPTER') {
    let exports = wasmModuleCache.get(bundle.bundleSha256);
    if (!exports) {
      const wasmBytes = Buffer.from(bundle.artifacts.wasmBytesBase64, 'base64');
      const instantiated = await WebAssembly.instantiate(wasmBytes, Object.freeze({}));
      exports = instantiated.instance.exports;
      wasmModuleCache.set(bundle.bundleSha256, exports);
    }
    const fn = exports[bundle.manifest.fnName];
    const orderedArgs = bundle.manifest.params.map((p) => {
      if (!Object.hasOwn(namedInputs, p)) {
        throw new Error(`Missing required input "${p}" for capability "${bundle.key}".`);
      }
      return BigInt(Math.trunc(Number(namedInputs[p])));
    });
    const rawOut = fn(...orderedArgs);
    const outType = sc.output.semanticType.primitiveSort;
    return {
      ok: true,
      result: outType === 'Bool' ? Boolean(Number(rawOut)) : Number(rawOut),
      modelCalls: 0,
    };
  }

  if (kind === 'COMPOSITE_VERIFIED_GRAPH') {
    const topo = bundle.manifest.serializedGraphTopology;
    const rehydratedSpec = {
      graphId: topo.graphId,
      version: topo.version,
      rootInputs: topo.rootInputs,
      nodes: topo.nodes.map((n) => ({
        nodeId: n.nodeId,
        kind: 'VERIFIED_CAPABILITY',
        bundle: bundle.embeddedBundles[n.nodeId],
        rootBindings: n.rootBindings,
      })),
      edges: topo.edges,
      outputNodeId: topo.outputNodeId,
    };
    const subExec = await executeComputationalGraph(rehydratedSpec, namedInputs, {
      verifiedReceipt: bundle.manifest.compositionReceipt,
      wasmModuleCache,
      executionContext,
    });
    if (!subExec.ok) return subExec;
    return {
      ok: true,
      result: subExec.result,
      modelCalls: subExec.modelCalls,
      nodeOutputs: subExec.nodeOutputs,
      warnings: subExec.warnings || [],
    };
  }

  return { ok: false, code: 'UNSUPPORTED_EXECUTION_KIND', reason: `Cannot execute kind "${kind}".` };
}

/**
 * Executes a verified (or explicitly permitted hybrid/tainted) computational graph deterministically.
 *
 * Enforces:
 *   1. Composition receipt cryptographic integrity.
 *   2. Autonomous zero-model gate (`allowTaintedExecution` defaults to `false`: unverified synthesis
 *      nodes are BLOCKED unless caller explicitly opts into supervised hybrid execution!).
 *   3. Transitive permission, effect, and spend boundaries BEFORE executing a single node.
 *   4. Live assumption & epoch-revocation checks across all nodes (including nested composite dependencies).
 */
export async function executeComputationalGraph(
  graphSpec,
  rootInputValues = {},
  {
    verifiedReceipt = null,
    allowTaintedExecution = false,
    wasmModuleCache = new Map(),
    executionContext = {},
  } = {},
) {
  const { value: outcome, cpuMs, wallMs } = await measureAsyncCompute(async () => {
    let receipt = verifiedReceipt;
    if (!receipt) {
      const ver = await verifyComputationalGraph(graphSpec, {
        environmentAssumptions: executionContext.liveAssumptions || {},
        trust: executionContext.trust,
      });
      if (!ver.ok) return ver;
      receipt = ver.receipt;
    } else {
      const rCheck = verifyCompositionReceipt(receipt, executionContext.trust);
      if (!rCheck.ok) return rCheck;
    }

    if (!Array.isArray(graphSpec?.nodes) || executionGraphHash(graphSpec) !== receipt.payload.executionGraphSha256) {
      return { ok: false, code: 'RECEIPT_GRAPH_MISMATCH', reason: 'Receipt does not bind this execution graph.' };
    }
    const rPayload = receipt.payload;
    if (
      rPayload.assuranceTier === ASSURANCE_TIERS.TAINTED_BY_UNVERIFIED_SYNTHESIS &&
      !allowTaintedExecution
    ) {
      return {
        ok: false,
        code: 'TAINTED_GRAPH_AUTONOMOUS_EXECUTION_BLOCKED',
        reason: `Graph "${graphSpec.graphId}" contains unverified synthesis node(s) [${rPayload.taintedNodeIds.join(', ')}] and cannot execute in autonomous verified mode.`,
        taintedNodeIds: rPayload.taintedNodeIds,
      };
    }

    // Graph-level pre-flight transitive authority enforcement
    if (executionContext.enforceAuthority) {
      const grantedPerms = new Set(executionContext.grantedPermissions || []);
      const missingPerms = rPayload.transitiveAuthority.permissions.filter((p) => !grantedPerms.has(p));
      if (missingPerms.length > 0) {
        return {
          ok: false,
          code: 'TRANSITIVE_PERMISSION_DENIED',
          reason: `Graph "${graphSpec.graphId}" requires transitive permission(s) [${missingPerms.join(', ')}] not granted to caller.`,
          missingPermissions: missingPerms,
        };
      }
      const grantedEffects = new Set(executionContext.grantedEffects || []);
      const forbiddenEffects = rPayload.transitiveAuthority.effects.filter((ef) => !grantedEffects.has(ef));
      if (forbiddenEffects.length > 0) {
        return {
          ok: false,
          code: 'TRANSITIVE_EFFECT_DENIED',
          reason: `Graph "${graphSpec.graphId}" performs unauthorized transitive effect(s) [${forbiddenEffects.join(', ')}].`,
          forbiddenEffects,
        };
      }
      if (
        Number.isFinite(executionContext.maxSpendCents) &&
        rPayload.transitiveAuthority.maxSpendCents > executionContext.maxSpendCents
      ) {
        return {
          ok: false,
          code: 'TRANSITIVE_SPEND_EXCEEDED',
          reason: `Graph "${graphSpec.graphId}" transitive spend bound (${rPayload.transitiveAuthority.maxSpendCents}) exceeds limit (${executionContext.maxSpendCents}).`,
        };
      }
    }

    // Check live assumptions against receipt's transitive assumptions before touching any state
    const liveAssumptions = executionContext.liveAssumptions || {};
    const invalidatedNodes = [];
    for (const a of rPayload.transitiveAssumptions) {
      if (
        Object.hasOwn(liveAssumptions, a.id) &&
        a.expectedValue !== undefined &&
        liveAssumptions[a.id] !== a.expectedValue
      ) {
        invalidatedNodes.push({
          assumptionId: a.id,
          expected: a.expectedValue,
          actual: liveAssumptions[a.id],
          dependentNodeIds: a.dependentNodeIds,
        });
      }
    }
    if (invalidatedNodes.length > 0) {
      return {
        ok: false,
        code: 'TARGETED_ASSUMPTION_INVALIDATION',
        reason: `Graph halted due to invalidated assumption(s): ${invalidatedNodes.map((x) => `${x.assumptionId} (${x.expected} != ${x.actual})`).join('; ')}`,
        invalidatedAssumptions: invalidatedNodes,
        affectedNodeIds: [...new Set(invalidatedNodes.flatMap((x) => x.dependentNodeIds))],
      };
    }

    const nodeById = new Map(graphSpec.nodes.map((n) => [n.nodeId, n]));
    const incomingEdges = new Map();
    for (const e of graphSpec.edges || []) {
      incomingEdges.set(`${e.toNodeId}.${e.toInputPort}`, e.fromNodeId);
    }

    const nodeOutputs = {};
    const warnings = [];
    let modelCalls = 0;

    for (const nodeId of rPayload.topologicalOrder) {
      const node = nodeById.get(nodeId);
      const sc =
        node.kind === 'VERIFIED_CAPABILITY'
          ? node.bundle.manifest.semanticContract
          : node.proposedContract;

      const resolvedInputs = {};
      const rootBindings = node.rootBindings || {};
      for (const inp of sc.inputs) {
        const portKey = `${nodeId}.${inp.name}`;
        if (incomingEdges.has(portKey)) {
          resolvedInputs[inp.name] = nodeOutputs[incomingEdges.get(portKey)];
        } else {
          const rName = rootBindings[inp.name];
          if (!Object.hasOwn(rootInputValues, rName)) {
            return {
              ok: false,
              code: 'MISSING_ROOT_INPUT_VALUE',
              reason: `Missing runtime root input "${rName}" for node "${nodeId}.${inp.name}".`,
            };
          }
          resolvedInputs[inp.name] = rootInputValues[rName];
        }
      }

      if (node.kind === 'VERIFIED_CAPABILITY') {
        const stepOut = await executeCapabilityBundle(node.bundle, resolvedInputs, {
          wasmModuleCache,
          executionContext: {
            ...executionContext,
            onReplayWarning: (w) => warnings.push(w),
          },
        });
        if (!stepOut.ok) {
          return {
            ...stepOut,
            failedNodeId: nodeId,
          };
        }
        if (Array.isArray(stepOut.warnings)) warnings.push(...stepOut.warnings);
        nodeOutputs[nodeId] = stepOut.result;
      } else {
        // Quarantined unverified synthesis node executed inside zero-privilege VM sandbox
        const parsed = parseAgentJsFunction(node.candidateJs);
        const orderedArgs = parsed.params.map((p) => resolvedInputs[p]);
        const script = new vm.Script(`${parsed.cleanJs}\n__out = ${parsed.fnName}(...__args);`);
        const ctx = vm.createContext({ Math, Number, __args: orderedArgs, __out: null });
        script.runInContext(ctx, { timeout: 250 });
        nodeOutputs[nodeId] = ctx.__out;
      }
    }

    return {
      ok: true,
      assuranceTier: rPayload.assuranceTier,
      receiptHash: receipt.receiptHash,
      result: nodeOutputs[graphSpec.outputNodeId],
      nodeOutputs,
      modelCalls,
      warnings,
    };
  });

  return {
    ...outcome,
    executionCpuMs: cpuMs,
    executionWallMs: wallMs,
  };
}
