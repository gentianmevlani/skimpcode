/**
 * Ability 6: `vibecheck.release_readiness` (`deterministic`, `propose_only`)
 *
 * Topological DAG depending on:
 *   - `vibecheck.code_graph`
 *   - `vibecheck.architecture_routes`
 *   - `vibecheck.security_scan`
 *   - `vibecheck.regression_delta`
 *
 * Emits a sealed `SHIP` / `NO_SHIP` repository assurance verdict + remediation plan.
 */
import { sha256Hex } from '../pack-schema.mjs';
import { AbilityContractError } from '../security.mjs';
import { runVibecheckArchitectureRoutes } from './architecture-routes.mjs';
import { runVibecheckCodeGraph } from './code-graph.mjs';
import { runVibecheckRegressionDelta } from './regression-delta.mjs';
import { runVibecheckSecurityScan } from './security-scan.mjs';

export async function runVibecheckReleaseReadiness(input = {}) {
  const {
    repoRoot,
    baseline = null,
    baselineRoot = null,
    changedPaths = [],
    testsExecuted = null,
    allowHighFindings = false,
    allowBrokenRoutes = false,
  } = input;

  const upstream = input.upstreamOutputs || {};
  let codeGraph = input.codeGraph || input.code_graphResult || upstream['vibecheck.code_graph'] || null;
  let archRoutes = input.archRoutes || input.architecture_routesResult || upstream['vibecheck.architecture_routes'] || null;
  let securityScan = input.securityScan || input.security_scanResult || upstream['vibecheck.security_scan'] || null;
  let regressionDelta = input.regressionDelta || input.regression_deltaResult || upstream['vibecheck.regression_delta'] || null;

  if (!codeGraph || !archRoutes || !securityScan) {
    if (!repoRoot) {
      throw new AbilityContractError(
        'PRECONDITION_FAILED',
        'vibecheck.release_readiness requires repoRoot or all upstream stage results.',
      );
    }
    const [cg, ar, ss] = await Promise.all([
      codeGraph ? Promise.resolve(codeGraph) : runVibecheckCodeGraph({ repoRoot }),
      archRoutes ? Promise.resolve(archRoutes) : runVibecheckArchitectureRoutes({ repoRoot }),
      securityScan ? Promise.resolve(securityScan) : runVibecheckSecurityScan({ repoRoot }),
    ]);
    codeGraph = cg;
    archRoutes = ar;
    securityScan = ss;
  }

  if (!regressionDelta) {
    regressionDelta = await runVibecheckRegressionDelta({
      repoRoot: codeGraph.repoRoot || repoRoot,
      baseline,
      baselineRoot,
      changedPaths,
      testsExecuted,
      codeGraph,
      securityScan,
      architecture_routesResult: archRoutes,
    });
  }

  const blockers = [];
  const warnings = [];
  const remediationPlan = [];
  let priorityCounter = 0;

  const nextPriority = () => {
    priorityCounter += 1;
    return priorityCounter;
  };

  // Gate 1: Security critical/high findings
  const blockingFindings = (securityScan.findings || []).filter(
    (f) => f.severity === 'critical' || (!allowHighFindings && f.severity === 'high'),
  );
  for (const f of blockingFindings) {
    blockers.push({
      code: 'SECURITY_FINDING_BLOCK',
      severity: f.severity,
      file: f.file,
      line: f.line,
      message: `[${f.engine}${f.ruleId ? `:${f.ruleId}` : ''}] ${f.message}`,
      remediation: f.suggestion || 'Resolve static security/reliability finding and re-scan.',
    });
    remediationPlan.push({
      priority: nextPriority(),
      action: 'fix_security_finding',
      file: f.file,
      line: f.line,
      reason: f.message,
      suggestion: f.suggestion || 'Remediate security flaw.',
      requiresApproval: false,
    });
  }

  for (const f of (securityScan.findings || []).filter((x) => x.severity === 'medium' || x.severity === 'low')) {
    warnings.push({
      code: 'NON_BLOCKING_STATIC_FINDING',
      severity: f.severity,
      file: f.file,
      line: f.line,
      message: f.message,
    });
  }

  // Gate 2: Unresolved local imports & parse errors
  for (const u of codeGraph.unresolvedImports || []) {
    blockers.push({
      code: 'UNRESOLVED_LOCAL_IMPORT',
      severity: 'high',
      file: u.from,
      line: u.line,
      message: `Unresolved local import "${u.specifier}" in "${u.from}"`,
      remediation: `Restore or correct the target module path "${u.specifier}".`,
    });
    remediationPlan.push({
      priority: nextPriority(),
      action: 'repair_broken_import',
      file: u.from,
      line: u.line,
      reason: `Missing module for import "${u.specifier}"`,
      suggestion: `Fix import specifier "${u.specifier}" or restore target file.`,
      requiresApproval: false,
    });
  }

  for (const pe of codeGraph.summary?.parseErrors || []) {
    blockers.push({
      code: 'PARSE_ERROR_BLOCK',
      severity: 'high',
      file: pe.file,
      line: pe.line ?? 1,
      message: `Syntax/parse error: ${pe.message}`,
      remediation: 'Fix syntax error so static analysis and compilation succeed.',
    });
    remediationPlan.push({
      priority: nextPriority(),
      action: 'fix_parse_error',
      file: pe.file,
      line: pe.line ?? 1,
      reason: pe.message,
      suggestion: 'Fix syntax error.',
      requiresApproval: false,
    });
  }

  // Gate 3: Broken routes & IPC contracts
  if (!allowBrokenRoutes) {
    for (const br of archRoutes.brokenRoutes || []) {
      blockers.push({
        code: 'BROKEN_ROUTE_OR_IPC',
        severity: 'high',
        file: br.file,
        line: br.line,
        message: br.message,
        remediation: `Fix missing route dependency or IPC handler for "${br.specifier}".`,
      });
      remediationPlan.push({
        priority: nextPriority(),
        action: 'repair_route_wiring',
        file: br.file,
        line: br.line,
        reason: br.message,
        suggestion: `Ensure "${br.specifier}" resolves cleanly.`,
        requiresApproval: false,
      });
    }
  }

  // Gate 4: Regression delta (broken symbol contracts, newly introduced defects, unverified high blast)
  for (const bc of regressionDelta.brokenSymbolContracts || []) {
    blockers.push({
      code: 'BROKEN_SYMBOL_CONTRACT',
      severity: 'high',
      file: bc.consumerFile,
      line: bc.consumerLine,
      message: bc.message,
      remediation: `Restore export "${bc.symbolName}" in "${bc.targetFile}" or update consumer "${bc.consumerFile}".`,
    });
    remediationPlan.push({
      priority: nextPriority(),
      action: 'repair_symbol_contract',
      file: bc.targetFile,
      line: 1,
      reason: bc.message,
      suggestion: `Restore "${bc.symbolName}" or migrate "${bc.consumerFile}".`,
      requiresApproval: false,
    });
  }

  for (const inf of regressionDelta.introducedFindings || []) {
    if (!blockingFindings.some((b) => b.fingerprint === inf.fingerprint)) {
      blockers.push({
        code: 'INTRODUCED_REGRESSION_FINDING',
        severity: inf.severity,
        file: inf.file,
        line: inf.line,
        message: `Newly introduced ${inf.severity} finding: ${inf.message}`,
        remediation: inf.suggestion || 'Resolve regression finding before shipping.',
      });
      remediationPlan.push({
        priority: nextPriority(),
        action: 'resolve_introduced_defect',
        file: inf.file,
        line: inf.line,
        reason: inf.message,
        suggestion: inf.suggestion || 'Fix newly introduced finding.',
        requiresApproval: false,
      });
    }
  }

  for (const ub of regressionDelta.unverifiedHighBlastRadiusChanges || []) {
    const isRouteBlocking = ub.affectedRoutes.length > 0;
    if (isRouteBlocking) {
      blockers.push({
        code: 'UNVERIFIED_HIGH_BLAST_CHANGE',
        severity: 'high',
        file: ub.file,
        line: 1,
        message: ub.reason,
        remediation: 'Add or update tests covering the affected routes and dependents before shipping.',
      });
      remediationPlan.push({
        priority: nextPriority(),
        action: 'add_or_run_blast_radius_tests',
        file: ub.file,
        line: 1,
        reason: ub.reason,
        suggestion: `Cover routes [${ub.affectedRoutes.join(', ')}] with deterministic tests.`,
        requiresApproval: false,
      });
    } else {
      warnings.push({
        code: 'UNVERIFIED_HIGH_BLAST_CHANGE',
        severity: 'medium',
        file: ub.file,
        line: 1,
        message: ub.reason,
      });
    }
  }

  const gates = [
    {
      id: 'security_scan_gate',
      passed: blockingFindings.length === 0,
      count: blockingFindings.length,
      detail: `${securityScan.criticalCount} critical, ${securityScan.highCount} high findings`,
    },
    {
      id: 'code_graph_integrity_gate',
      passed: (codeGraph.unresolvedImports?.length || 0) === 0 && (codeGraph.summary?.parseErrors?.length || 0) === 0,
      count: (codeGraph.unresolvedImports?.length || 0) + (codeGraph.summary?.parseErrors?.length || 0),
      detail: `${codeGraph.unresolvedImports?.length || 0} unresolved imports, ${codeGraph.summary?.parseErrors?.length || 0} parse errors`,
    },
    {
      id: 'architecture_routes_gate',
      passed: allowBrokenRoutes || (archRoutes.brokenRoutes?.length || 0) === 0,
      count: archRoutes.brokenRoutes?.length || 0,
      detail: `${archRoutes.routes?.length || 0} routes, ${archRoutes.ipcChannels?.length || 0} IPC, ${archRoutes.brokenRoutes?.length || 0} broken`,
    },
    {
      id: 'regression_delta_gate',
      passed:
        (regressionDelta.brokenSymbolContracts?.length || 0) === 0 &&
        (regressionDelta.newlyUnresolvedImports?.length || 0) === 0 &&
        (regressionDelta.introducedFindings?.length || 0) === 0 &&
        !(regressionDelta.unverifiedHighBlastRadiusChanges || []).some((u) => u.affectedRoutes.length > 0),
      count:
        (regressionDelta.brokenSymbolContracts?.length || 0) +
        (regressionDelta.newlyUnresolvedImports?.length || 0) +
        (regressionDelta.introducedFindings?.length || 0),
      detail: regressionDelta.hasBaseline ? 'Compared baseline vs candidate' : 'Single-snapshot integrity verification',
    },
  ];

  const verdict = blockers.length === 0 ? 'SHIP' : 'NO_SHIP';

  const coreOutput = {
    repoRoot: codeGraph.repoRoot || repoRoot,
    vendorEngineMode: securityScan.vendorEngineMode || codeGraph.vendorEngineMode || 'vendored',
    verdict,
    decision: verdict,
    gates,
    blockers,
    warnings,
    remediationPlan,
    metrics: {
      filesIndexed: codeGraph.summary?.files ?? 0,
      exportedSymbolsCount: codeGraph.exportedSymbols?.length ?? 0,
      routesCount: archRoutes.routes?.length ?? 0,
      ipcChannelsCount: archRoutes.ipcChannels?.length ?? 0,
      modelsCount: archRoutes.models?.length ?? 0,
      criticalFindings: securityScan.criticalCount ?? 0,
      highFindings: securityScan.highCount ?? 0,
      totalFindings: securityScan.findings?.length ?? 0,
      healthScore: securityScan.health?.score ?? 100,
      healthGrade: securityScan.health?.grade ?? 'A',
      regressionsCount:
        (regressionDelta.introducedFindings?.length || 0) +
        (regressionDelta.brokenSymbolContracts?.length || 0) +
        (regressionDelta.newlyUnresolvedImports?.length || 0),
      tokensUsed: 0,
    },
    tokensUsed: 0,
    inferenceCalls: 0,
  };

  return {
    ...coreOutput,
    evidenceHash: sha256Hex(coreOutput),
  };
}
