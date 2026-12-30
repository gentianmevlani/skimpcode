/**
 * Ability 4: `vibecheck.impact_radius` (`deterministic`, `read_only`)
 *
 * Computes transitive reverse-import blast radius, affected routes/IPC surfaces,
 * and required test files from the VibeCheck code graph.
 */
import { sha256Hex } from '../pack-schema.mjs';
import { stemBasename, TEST_FILE_RE, toPosixRel } from '../repo-walk.mjs';
import { AbilityContractError } from '../security.mjs';
import { getVibecheckVendor } from '../vendor-bridge.mjs';
import { runVibecheckArchitectureRoutes } from './architecture-routes.mjs';
import { runVibecheckCodeGraph } from './code-graph.mjs';

function buildReverseImportAdjacency(codeGraph) {
  const rev = new Map();
  for (const imp of codeGraph.imports || []) {
    if (!imp.resolved || !imp.to || imp.from === imp.to) continue;
    let set = rev.get(imp.to);
    if (!set) {
      set = new Set();
      rev.set(imp.to, set);
    }
    set.add(imp.from);
  }
  return rev;
}

function riskForDepth(depth) {
  if (depth <= 1) return 'WILL_BREAK';
  if (depth === 2) return 'LIKELY_AFFECTED';
  return 'MAY_NEED_TESTING';
}

export async function runVibecheckImpactRadius(input = {}) {
  const {
    repoRoot,
    changedPaths = [],
    symbolName = null,
    maxDepth = 5,
  } = input;

  let codeGraph =
    input.codeGraph ||
    input.code_graphResult ||
    input.upstreamOutputs?.['vibecheck.code_graph'] ||
    null;

  if (!codeGraph) {
    if (!repoRoot) {
      throw new AbilityContractError('PRECONDITION_FAILED', 'vibecheck.impact_radius requires repoRoot or codeGraph.');
    }
    codeGraph = await runVibecheckCodeGraph({ repoRoot });
  }

  const effectiveRoot = codeGraph.repoRoot || repoRoot;
  let archRoutes =
    input.routes
      ? { routes: input.routes, ipcChannels: input.ipcChannels || [] }
      : input.architecture_routesResult ||
        input.upstreamOutputs?.['vibecheck.architecture_routes'] ||
        null;

  if (!archRoutes && effectiveRoot) {
    archRoutes = await runVibecheckArchitectureRoutes({ repoRoot: effectiveRoot, codeGraph });
  }

  const normalizedPaths = (Array.isArray(changedPaths) ? changedPaths : [])
    .filter((p) => typeof p === 'string' && p.trim())
    .map((p) => (effectiveRoot && p.startsWith('/') ? toPosixRel(effectiveRoot, p) : p.replace(/^\.\//, '').split('\\').join('/')));

  const matchedSymbols = [];
  if (symbolName && typeof symbolName === 'string' && symbolName.trim()) {
    const targetName = symbolName.trim();
    for (const sym of codeGraph.exportedSymbols || []) {
      if (sym.name === targetName || sym.id === targetName) {
        matchedSymbols.push(sym);
      }
    }
    if (matchedSymbols.length === 0 && codeGraph._rawGraph) {
      const vc = await getVibecheckVendor();
      for (const hit of vc.searchCodeGraph(codeGraph._rawGraph, targetName, 10)) {
        if (hit.name === targetName) {
          matchedSymbols.push({
            id: hit.symbolId,
            name: hit.name,
            kind: String(hit.kind),
            file: hit.file,
            line: hit.line,
          });
        }
      }
    }
  }

  const seedFiles = [...new Set([...normalizedPaths, ...matchedSymbols.map((s) => s.file)])].sort();
  if (seedFiles.length === 0 && !symbolName) {
    throw new AbilityContractError(
      'PRECONDITION_FAILED',
      'vibecheck.impact_radius requires at least one changedPaths entry or a symbolName.',
    );
  }

  const vc = codeGraph._rawGraph ? await getVibecheckVendor() : null;
  const revAdj = buildReverseImportAdjacency(codeGraph);

  // BFS reverse-import traversal combined with VibeCheck impactOf when rawGraph is available
  const depthByFile = new Map();
  const viaByFile = new Map();
  const impactedSymbolsMap = new Map();

  const queue = [];
  for (const f of seedFiles) {
    depthByFile.set(f, 0);
    queue.push({ file: f, depth: 0 });
  }

  while (queue.length > 0) {
    const { file, depth } = queue.shift();
    if (depth >= maxDepth) continue;
    const dependents = [...(revAdj.get(file) || [])].sort();
    for (const dep of dependents) {
      const nextDepth = depth + 1;
      const prev = depthByFile.get(dep);
      if (prev === undefined || nextDepth < prev) {
        depthByFile.set(dep, nextDepth);
        viaByFile.set(dep, file);
        queue.push({ file: dep, depth: nextDepth });
      }
    }
  }

  if (vc && codeGraph._rawGraph) {
    for (const f of seedFiles) {
      const view = vc.impactOf(codeGraph._rawGraph, { file: f }, { direction: 'upstream', maxDepth, includeTests: true });
      if (view?.found) {
        for (const node of view.impacted || []) {
          if (node.file && !seedFiles.includes(node.file)) {
            const prev = depthByFile.get(node.file);
            if (prev === undefined || node.depth < prev) {
              depthByFile.set(node.file, node.depth);
              viaByFile.set(node.file, viaByFile.get(node.file) || f);
            }
          }
          if (node.kind !== 'file') {
            const prevSym = impactedSymbolsMap.get(node.symbolId);
            if (!prevSym || node.depth < prevSym.depth) {
              impactedSymbolsMap.set(node.symbolId, {
                symbolId: node.symbolId,
                name: node.name,
                kind: String(node.kind),
                file: node.file,
                line: node.line,
                depth: node.depth,
                risk: node.risk,
              });
            }
          }
        }
      }
    }
    for (const sym of matchedSymbols) {
      const view = vc.impactOf(codeGraph._rawGraph, { symbolId: sym.id }, { direction: 'upstream', maxDepth, includeTests: true });
      if (view?.found) {
        for (const node of view.impacted || []) {
          if (node.file && !seedFiles.includes(node.file)) {
            const prev = depthByFile.get(node.file);
            if (prev === undefined || node.depth < prev) {
              depthByFile.set(node.file, node.depth);
              viaByFile.set(node.file, viaByFile.get(node.file) || sym.file);
            }
          }
          if (node.kind !== 'file') {
            impactedSymbolsMap.set(node.symbolId, {
              symbolId: node.symbolId,
              name: node.name,
              kind: String(node.kind),
              file: node.file,
              line: node.line,
              depth: node.depth,
              risk: node.risk,
            });
          }
        }
      }
    }
  }

  const impactedFiles = [...depthByFile.entries()]
    .filter(([file, depth]) => depth > 0 && !TEST_FILE_RE.test(file))
    .map(([file, depth]) => ({
      file,
      depth,
      risk: riskForDepth(depth),
      via: viaByFile.get(file) || null,
    }))
    .sort((a, b) => a.depth - b.depth || a.file.localeCompare(b.file));

  const impactedSymbols = [...impactedSymbolsMap.values()].sort(
    (a, b) => a.depth - b.depth || a.file.localeCompare(b.file) || a.name.localeCompare(b.name),
  );

  const coneFiles = new Set([...seedFiles, ...impactedFiles.map((f) => f.file)]);
  const affectedRoutes = (archRoutes?.routes || [])
    .filter((r) => coneFiles.has(r.file))
    .map((r) => ({
      framework: r.framework,
      kind: r.kind,
      path: r.path,
      methods: r.methods,
      file: r.file,
      line: r.line,
      status: r.status,
    }))
    .sort((a, b) => a.path.localeCompare(b.path) || a.file.localeCompare(b.file));

  const affectedIpcChannels = (archRoutes?.ipcChannels || [])
    .filter((c) => coneFiles.has(c.file))
    .sort((a, b) => a.channel.localeCompare(b.channel) || a.file.localeCompare(b.file));

  // Required tests: any test file in the reverse-import cone OR stem-matched to a cone file
  const coneStems = new Set([...coneFiles].map((f) => stemBasename(f)));
  const requiredTestsSet = new Set();
  for (const [file, depth] of depthByFile.entries()) {
    if (depth >= 0 && TEST_FILE_RE.test(file)) requiredTestsSet.add(file);
  }
  for (const tf of codeGraph.testFiles || []) {
    if (coneStems.has(stemBasename(tf))) {
      requiredTestsSet.add(tf);
    }
  }
  const requiredTests = [...requiredTestsSet].sort();

  const byRisk = { WILL_BREAK: 0, LIKELY_AFFECTED: 0, MAY_NEED_TESTING: 0 };
  for (const item of impactedFiles) {
    byRisk[item.risk] = (byRisk[item.risk] || 0) + 1;
  }

  let riskTier = 'NONE';
  if (affectedRoutes.length > 0 || byRisk.WILL_BREAK >= 3) riskTier = 'CRITICAL';
  else if (byRisk.WILL_BREAK > 0) riskTier = 'HIGH';
  else if (byRisk.LIKELY_AFFECTED > 0) riskTier = 'MEDIUM';
  else if (impactedFiles.length > 0 || seedFiles.length > 0) riskTier = 'LOW';

  const coreOutput = {
    repoRoot: effectiveRoot || null,
    targets: {
      changedPaths: normalizedPaths,
      symbolName: symbolName || null,
      matchedSymbols,
      seedFiles,
    },
    impactedFiles,
    impactedSymbols,
    affectedRoutes,
    affectedIpcChannels,
    requiredTests,
    byRisk,
    riskTier,
    tokensUsed: 0,
    inferenceCalls: 0,
  };

  return {
    ...coreOutput,
    evidenceHash: sha256Hex(coreOutput),
  };
}
