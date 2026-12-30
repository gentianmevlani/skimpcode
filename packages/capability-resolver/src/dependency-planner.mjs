/**
 * Dependency DAG & Verified Semantic Adapter Planner
 * (`@islx/capability-resolver/dependency-planner`).
 *
 * Resolves:
 *   1. Topological multi-stage execution plans for capabilities with upstream `dependencies`
 *      (e.g., `growth.report` -> `[growth.audit, growth.search, growth.claims]` -> `growth.opportunities` -> `growth.report`),
 *      computing parallelizable waves, cycle detection, and transitive permission scopes.
 *   2. Verified Semantic Adapter chains when caller input/output units or accounting bases differ
 *      (e.g., caller supplies `lb`, capability requires `kg`, bridged automatically via verified `lb -> kg` adapter
 *      or multi-hop `crates -> kg -> g -> tariff` pipeline with range/bound compatibility verification).
 */

import { PERMISSION_SCOPE_RANK } from './signature.mjs';
import { canonicalUnit } from './contrastive-matcher.mjs';

const RANK_TO_SCOPE = Object.freeze(
  Object.fromEntries(Object.entries(PERMISSION_SCOPE_RANK).map(([k, v]) => [v, k])),
);

/**
 * Resolves an explicit dependency DAG rooted at `targetSignature`, returning ordered stages & steps.
 */
export function buildDependencyExecutionPlan(targetSignature, resolveVersionFn) {
  const visited = new Map(); // capabilityId -> resolved signature
  const visiting = new Set();
  const edges = []; // { from: depCapId, to: consumerCapId }
  const missing = [];

  function dfs(sig) {
    if (visited.has(sig.capabilityId)) return true;
    if (visiting.has(sig.capabilityId)) {
      missing.push({
        capabilityId: sig.capabilityId,
        code: 'DEPENDENCY_CYCLE_DETECTED',
        reason: `Cyclic capability dependency involving "${sig.capabilityId}".`,
      });
      return false;
    }
    visiting.add(sig.capabilityId);

    for (const dep of sig.dependencies || []) {
      const depRes = resolveVersionFn(dep.capabilityId, dep.versionRange || '*');
      if (!depRes.selected) {
        if (dep.optional) continue;
        missing.push({
          capabilityId: dep.capabilityId,
          code: depRes.status || 'MISSING_DEPENDENCY',
          reason: `Required dependency "${dep.capabilityId}@${dep.versionRange || '*'}" unavailable (${depRes.status}).`,
        });
        visiting.delete(sig.capabilityId);
        return false;
      }
      edges.push({ from: depRes.selected.capabilityId, to: sig.capabilityId });
      if (!dfs(depRes.selected)) {
        visiting.delete(sig.capabilityId);
        return false;
      }
    }

    visiting.delete(sig.capabilityId);
    visited.set(sig.capabilityId, sig);
    return true;
  }

  const ok = dfs(targetSignature);
  if (!ok || missing.length > 0) {
    return {
      ok: false,
      code: missing[0]?.code || 'DEPENDENCY_RESOLUTION_FAILED',
      missing,
      steps: [],
      parallelWaves: [],
    };
  }

  // Compute topological waves (Kahn's algorithm) so independent upstream capabilities can run in parallel
  const inDegree = new Map();
  const dependents = new Map();
  for (const capId of visited.keys()) {
    inDegree.set(capId, 0);
    dependents.set(capId, []);
  }
  for (const { from, to } of edges) {
    inDegree.set(to, (inDegree.get(to) || 0) + 1);
    dependents.get(from).push(to);
  }

  const parallelWaves = [];
  const steps = [];
  let frontier = [...inDegree.entries()]
    .filter(([, deg]) => deg === 0)
    .map(([id]) => id)
    .sort();

  while (frontier.length > 0) {
    parallelWaves.push(frontier.map((id) => visited.get(id).key));
    const nextFrontier = [];
    for (const id of frontier) {
      const sig = visited.get(id);
      steps.push({
        capabilityId: sig.capabilityId,
        key: sig.key,
        version: sig.version,
        executionMode: sig.executionMode,
        permissionScope: sig.permissionScope,
        assuranceTier: sig.assuranceTier,
      });
      for (const childId of dependents.get(id) || []) {
        const nextDeg = (inDegree.get(childId) || 1) - 1;
        inDegree.set(childId, nextDeg);
        if (nextDeg === 0) nextFrontier.push(childId);
      }
    }
    frontier = nextFrontier.sort();
  }

  let maxRank = 0;
  for (const sig of visited.values()) {
    maxRank = Math.max(maxRank, PERMISSION_SCOPE_RANK[sig.permissionScope] ?? 0);
  }

  const allProven = [...visited.values()].every((s) => s.executionMode === 'deterministic' || s.executionMode === 'adapter');

  return {
    ok: true,
    code: steps.length > 1 ? 'RESOLVED_DEPENDENCY_DAG' : 'SINGLE_CAPABILITY',
    steps,
    parallelWaves,
    edges,
    transitivePermissionScope: RANK_TO_SCOPE[maxRank] || 'read_only',
    transitiveAssuranceTier: allProven ? 'PROVEN_OR_DETERMINISTIC_DAG' : 'HYBRID_CONTRACT_GATED_DAG',
  };
}

function portsTypeCompatible(outPort, inPort) {
  if (outPort.sort !== 'Any' && inPort.sort !== 'Any' && outPort.sort !== inPort.sort) return false;
  if (outPort.dimension && inPort.dimension && outPort.dimension !== inPort.dimension) return false;
  if (outPort.unit && inPort.unit && canonicalUnit(outPort.unit) !== canonicalUnit(inPort.unit)) return false;
  if (outPort.accountingBasis && inPort.accountingBasis && outPort.accountingBasis !== inPort.accountingBasis) {
    return false;
  }
  // Link-time range inclusion check: if producer guarantees [out.min, out.max] and consumer requires [in.min, in.max],
  // verify Post_out => Pre_in (`out.min >= in.min && out.max <= in.max`) when both bounds are declared!
  if (outPort.min !== null && inPort.min !== null && outPort.min < inPort.min) return false;
  if (outPort.max !== null && inPort.max !== null && outPort.max > inPort.max) return false;
  return true;
}

/**
 * Searches active verified adapters (`executionMode === 'adapter'`) to bridge a typed input or output
 * unit/accounting-basis mismatch for `targetSignature` (bounded up to 2 adapter hops).
 */
export function findVerifiedAdapterBridge(
  targetSignature,
  activeSignatures,
  { callerInputs = null, expectedOutput = null } = {},
) {
  const adapters = activeSignatures.filter((s) => s.executionMode === 'adapter' && s.typedInputs.length === 1 && s.typedOutputs.length === 1);
  if (adapters.length === 0) return null;

  const preAdapters = [];
  if (callerInputs && typeof callerInputs === 'object') {
    for (const targetPort of targetSignature.typedInputs) {
      const rawVal = callerInputs[targetPort.name];
      if (!rawVal || typeof rawVal !== 'object') continue;
      const callerPort = {
        sort: typeof rawVal.value === 'number' && Number.isInteger(rawVal.value) ? 'Int' : targetPort.sort,
        dimension: rawVal.dimension ? String(rawVal.dimension).toLowerCase() : targetPort.dimension,
        unit: canonicalUnit(rawVal.unit),
        accountingBasis: rawVal.accountingBasis ? String(rawVal.accountingBasis).toLowerCase() : targetPort.accountingBasis,
        min: typeof rawVal.value === 'number' ? rawVal.value : null,
        max: typeof rawVal.value === 'number' ? rawVal.value : null,
      };
      if (portsTypeCompatible(callerPort, targetPort)) continue;

      // 1-hop adapter search
      const oneHop = adapters.find(
        (ad) => portsTypeCompatible(callerPort, ad.typedInputs[0]) && portsTypeCompatible(ad.typedOutputs[0], targetPort),
      );
      if (oneHop) {
        preAdapters.push({ inputPort: targetPort.name, chain: [oneHop] });
        continue;
      }

      // 2-hop adapter search
      let foundTwoHop = null;
      for (const ad1 of adapters) {
        if (!portsTypeCompatible(callerPort, ad1.typedInputs[0])) continue;
        for (const ad2 of adapters) {
          if (ad1.capabilityId === ad2.capabilityId) continue;
          if (portsTypeCompatible(ad1.typedOutputs[0], ad2.typedInputs[0]) && portsTypeCompatible(ad2.typedOutputs[0], targetPort)) {
            foundTwoHop = [ad1, ad2];
            break;
          }
        }
        if (foundTwoHop) break;
      }
      if (!foundTwoHop) return null;
      preAdapters.push({ inputPort: targetPort.name, chain: foundTwoHop });
    }
  }

  const postAdapters = [];
  if (expectedOutput && typeof expectedOutput === 'object' && targetSignature.typedOutputs.length > 0) {
    const outPort = targetSignature.typedOutputs[0];
    const desiredPort = {
      sort: expectedOutput.sort || outPort.sort,
      dimension: expectedOutput.dimension ? String(expectedOutput.dimension).toLowerCase() : outPort.dimension,
      unit: canonicalUnit(expectedOutput.unit),
      accountingBasis: expectedOutput.accountingBasis ? String(expectedOutput.accountingBasis).toLowerCase() : outPort.accountingBasis,
      min: expectedOutput.min ?? null,
      max: expectedOutput.max ?? null,
    };
    if (!portsTypeCompatible(outPort, desiredPort)) {
      const oneHop = adapters.find(
        (ad) => portsTypeCompatible(outPort, ad.typedInputs[0]) && portsTypeCompatible(ad.typedOutputs[0], desiredPort),
      );
      if (!oneHop) return null;
      postAdapters.push(oneHop);
    }
  }

  if (preAdapters.length === 0 && postAdapters.length === 0) return null;

  const steps = [
    ...preAdapters.flatMap((pa) =>
      pa.chain.map((ad) => ({
        role: 'input_adapter',
        forPort: pa.inputPort,
        capabilityId: ad.capabilityId,
        key: ad.key,
        version: ad.version,
        executionMode: ad.executionMode,
        permissionScope: ad.permissionScope,
      })),
    ),
    {
      role: 'primary_capability',
      capabilityId: targetSignature.capabilityId,
      key: targetSignature.key,
      version: targetSignature.version,
      executionMode: targetSignature.executionMode,
      permissionScope: targetSignature.permissionScope,
    },
    ...postAdapters.map((ad) => ({
      role: 'output_adapter',
      capabilityId: ad.capabilityId,
      key: ad.key,
      version: ad.version,
      executionMode: ad.executionMode,
      permissionScope: ad.permissionScope,
    })),
  ];

  return {
    ok: true,
    code: 'RESOLVED_WITH_VERIFIED_ADAPTERS',
    steps,
    preAdapters,
    postAdapters,
  };
}
