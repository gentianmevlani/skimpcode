/**
 * Ability 5: `vibecheck.regression_delta` (`deterministic`, `read_only`)
 *
 * Depends on `vibecheck.code_graph` and `vibecheck.security_scan`.
 * Compares baseline vs candidate snapshot to flag newly introduced defects,
 * broken symbol contracts, unresolved imports, and unverified high-blast-radius changes.
 */
import { sha256Hex } from '../pack-schema.mjs';
import { TEST_FILE_RE } from '../repo-walk.mjs';
import { AbilityContractError } from '../security.mjs';
import { runVibecheckCodeGraph } from './code-graph.mjs';
import { runVibecheckImpactRadius } from './impact-radius.mjs';
import { runVibecheckSecurityScan } from './security-scan.mjs';

function findingKey(f) {
  return f.fingerprint || `${f.engine}:${f.ruleId || ''}:${f.file}:${f.message}`;
}

function diffFileMaps(baseFiles = {}, candFiles = {}) {
  const added = [];
  const modified = [];
  const removed = [];
  for (const [path, hash] of Object.entries(candFiles)) {
    if (!Object.hasOwn(baseFiles, path)) added.push(path);
    else if (baseFiles[path] !== hash) modified.push(path);
  }
  for (const path of Object.keys(baseFiles)) {
    if (!Object.hasOwn(candFiles, path)) removed.push(path);
  }
  return {
    added: added.sort(),
    modified: modified.sort(),
    removed: removed.sort(),
  };
}

function detectBrokenSymbolContracts(baselineGraph, candidateGraph) {
  const broken = [];
  if (!baselineGraph) return broken;

  const baseExportsByFile = new Map();
  for (const sym of baselineGraph.exportedSymbols || []) {
    const map = baseExportsByFile.get(sym.file) || new Map();
    map.set(sym.name, sym);
    baseExportsByFile.set(sym.file, map);
  }

  const candExportsByFile = new Map();
  for (const sym of candidateGraph.exportedSymbols || []) {
    const map = candExportsByFile.get(sym.file) || new Map();
    map.set(sym.name, sym);
    candExportsByFile.set(sym.file, map);
  }

  const candFileSet = new Set((candidateGraph.files || []).map((f) => f.path));

  // Check if any surviving candidate file imports a named symbol from a file where it no longer exists
  for (const imp of candidateGraph.imports || []) {
    if (!imp.isLocal || !imp.resolved || !imp.to) continue;
    const baseExports = baseExportsByFile.get(imp.to);
    const candExports = candExportsByFile.get(imp.to) || new Map();
    for (const name of imp.names || []) {
      if (name === '*' || name === 'default') continue;
      if (baseExports?.has(name) && !candExports.has(name)) {
        broken.push({
          kind: 'removed_exported_symbol',
          targetFile: imp.to,
          symbolName: name,
          consumerFile: imp.from,
          consumerLine: imp.line,
          message: `Consumer "${imp.from}:${imp.line}" imports "${name}" from "${imp.to}", but "${name}" was removed or unexported.`,
        });
      }
    }
  }

  // Also flag exported symbols with baseline consumers whose defining file was deleted
  for (const [file, symMap] of baseExportsByFile.entries()) {
    if (candFileSet.has(file)) continue;
    const consumers = (baselineGraph.imports || []).filter((i) => i.to === file);
    if (consumers.length > 0) {
      for (const sym of symMap.values()) {
        broken.push({
          kind: 'deleted_exported_module',
          targetFile: file,
          symbolName: sym.name,
          consumerFile: consumers[0].from,
          consumerLine: consumers[0].line,
          message: `Exported symbol "${sym.name}" in deleted file "${file}" was depended on by "${consumers[0].from}".`,
        });
      }
    }
  }

  return broken.sort((a, b) => a.targetFile.localeCompare(b.targetFile) || a.symbolName.localeCompare(b.symbolName));
}

export async function runVibecheckRegressionDelta(input = {}) {
  const {
    repoRoot,
    baseline = null,
    baselineRoot = null,
    changedPaths = [],
    testsExecuted = null,
  } = input;

  let candidateCodeGraph =
    input.codeGraph ||
    input.code_graphResult ||
    input.upstreamOutputs?.['vibecheck.code_graph'] ||
    null;

  let candidateSecurityScan =
    input.securityScan ||
    input.security_scanResult ||
    input.upstreamOutputs?.['vibecheck.security_scan'] ||
    null;

  if (!candidateCodeGraph) {
    if (!repoRoot) {
      throw new AbilityContractError('PRECONDITION_FAILED', 'vibecheck.regression_delta requires repoRoot or code_graphResult.');
    }
    candidateCodeGraph = await runVibecheckCodeGraph({ repoRoot });
  }
  if (!candidateSecurityScan) {
    if (!repoRoot) {
      throw new AbilityContractError('PRECONDITION_FAILED', 'vibecheck.regression_delta requires repoRoot or security_scanResult.');
    }
    candidateSecurityScan = await runVibecheckSecurityScan({ repoRoot });
  }

  let resolvedBaseline = baseline;
  if (!resolvedBaseline && baselineRoot) {
    const [baseGraph, baseScan] = await Promise.all([
      runVibecheckCodeGraph({ repoRoot: baselineRoot }),
      runVibecheckSecurityScan({ repoRoot: baselineRoot }),
    ]);
    resolvedBaseline = {
      codeGraph: baseGraph,
      securityScan: baseScan,
    };
  }

  const baseGraph = resolvedBaseline?.codeGraph || null;
  const baseScan = resolvedBaseline?.securityScan || null;
  const hasBaseline = Boolean(baseGraph || baseScan);

  const fileDelta = baseGraph
    ? diffFileMaps(baseGraph.fingerprint?.files || {}, candidateCodeGraph.fingerprint?.files || {})
    : {
        added: [],
        modified: [...new Set(changedPaths)].sort(),
        removed: [],
      };

  // 1. Newly introduced vs resolved static findings
  const baseFindingMap = new Map((baseScan?.findings || []).map((f) => [findingKey(f), f]));
  const candFindingMap = new Map((candidateSecurityScan.findings || []).map((f) => [findingKey(f), f]));

  const introducedFindings = hasBaseline
    ? (candidateSecurityScan.findings || []).filter((f) => !baseFindingMap.has(findingKey(f)))
    : [];
  const resolvedFindings = hasBaseline
    ? (baseScan?.findings || []).filter((f) => !candFindingMap.has(findingKey(f)))
    : [];

  // 2. Broken symbol contracts & unresolved local imports
  const brokenSymbolContracts = detectBrokenSymbolContracts(baseGraph, candidateCodeGraph);
  const baseUnresolvedSet = new Set(
    (baseGraph?.unresolvedImports || []).map((u) => `${u.from}:${u.specifier}`),
  );
  const unresolvedImports = candidateCodeGraph.unresolvedImports || [];
  const newlyUnresolvedImports = hasBaseline
    ? unresolvedImports.filter((u) => !baseUnresolvedSet.has(`${u.from}:${u.specifier}`))
    : unresolvedImports;

  // 3. Unverified high-blast-radius changes
  const changedSourceFiles = [...new Set([...fileDelta.added, ...fileDelta.modified, ...changedPaths])]
    .filter((p) => !TEST_FILE_RE.test(p))
    .sort();
  const changedTestSet = new Set([...fileDelta.added, ...fileDelta.modified].filter((p) => TEST_FILE_RE.test(p)));
  const unverifiedHighBlastRadiusChanges = [];

  if (changedSourceFiles.length > 0) {
    for (const file of changedSourceFiles) {
      const impact = await runVibecheckImpactRadius({
        repoRoot: candidateCodeGraph.repoRoot,
        changedPaths: [file],
        codeGraph: candidateCodeGraph,
        routes: input.architecture_routesResult?.routes || input.upstreamOutputs?.['vibecheck.architecture_routes']?.routes,
        ipcChannels:
          input.architecture_routesResult?.ipcChannels ||
          input.upstreamOutputs?.['vibecheck.architecture_routes']?.ipcChannels,
      });

      const isHighBlast = impact.impactedFiles.length >= 2 || impact.affectedRoutes.length > 0;
      if (!isHighBlast) continue;

      const hasTestCoverage = impact.requiredTests.length > 0;
      const testWasUpdated = impact.requiredTests.some((t) => changedTestSet.has(t));
      const unverified = !hasTestCoverage || testsExecuted === false || (hasBaseline && !testWasUpdated && testsExecuted !== true);

      if (unverified) {
        unverifiedHighBlastRadiusChanges.push({
          file,
          impactedFileCount: impact.impactedFiles.length,
          affectedRoutes: impact.affectedRoutes.map((r) => r.path),
          requiredTests: impact.requiredTests,
          riskTier: impact.riskTier,
          reason: !hasTestCoverage
            ? `High-blast-radius change to "${file}" has zero covering test files.`
            : testsExecuted === false
              ? `High-blast-radius change to "${file}" has unexecuted required tests.`
              : `High-blast-radius change to "${file}" modified no required test files (${impact.requiredTests.join(', ')}).`,
        });
      }
    }
  }

  const hasRegressions =
    introducedFindings.length > 0 ||
    brokenSymbolContracts.length > 0 ||
    newlyUnresolvedImports.length > 0 ||
    unverifiedHighBlastRadiusChanges.length > 0;

  const coreOutput = {
    repoRoot: candidateCodeGraph.repoRoot,
    hasBaseline,
    baselineTree: baseGraph?.fingerprint?.tree || null,
    candidateTree: candidateCodeGraph.fingerprint?.tree || null,
    fileDelta,
    introducedFindings,
    resolvedFindings,
    brokenSymbolContracts,
    unresolvedImports,
    newlyUnresolvedImports,
    unverifiedHighBlastRadiusChanges,
    hasRegressions,
    summary: {
      introducedCount: introducedFindings.length,
      resolvedCount: resolvedFindings.length,
      brokenContractCount: brokenSymbolContracts.length,
      newlyUnresolvedImportCount: newlyUnresolvedImports.length,
      unverifiedHighBlastCount: unverifiedHighBlastRadiusChanges.length,
    },
    tokensUsed: 0,
    inferenceCalls: 0,
  };

  return {
    ...coreOutput,
    evidenceHash: sha256Hex(coreOutput),
  };
}
