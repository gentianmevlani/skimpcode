/**
 * `@islx/rea-swarm` — Public SDK & Orchestrator Entrypoint.
 *
 * Runs the 5-stage REA Swarm pipeline:
 *   Stage 1: Parallel Read-Only REA Dissection (`rea-surface`, `rea-dissector-pure`, `rea-dissector-domain`)
 *   Stage 2: Two-Wall Cleanroom Firewall & Decision Gate (`exportCleanRoomGraph`, `renderCleanRoomBundle`)
 *   Stage 3: Dual-SMT (`Z3` + `cvc5`) + Challenger + Zero-Ambient-Authority Wasm Proof
 *   Stage 4: Polyglot Compilation (`rust`, `typescript`, `python`, `wasm`) + Differential Vector Parity
 *   Stage 5: Knowledge Library Crystallization (`.islx/knowledge-library` + `@islx/capability-resolver`)
 */

import { join, resolve } from 'node:path';
import {
  REA_EVIDENCE_SCHEMA,
  inspectBinaryReadOnly,
  isBinaryMagic,
  resolveAppBundleExecutable,
} from './binary-inspector.mjs';
import {
  DEFAULT_POLYGLOT_TARGETS,
  KNOWLEDGE_LIBRARY_SCHEMA,
  compileAndVerifyDomainUnit,
  compileAndVerifyPureUnit,
  crystallizeIntoKnowledgeLibrary,
  executeFromKnowledgeLibrary,
  loadKnowledgeLibrary,
  loadKnowledgeLibraryResolver,
  verifyCleanroomSeparation,
} from './crystallizer.mjs';
import {
  deriveCleanroomSemanticMetadata,
  dissectTargetWithReaSwarm,
  synthesizeBinaryBlueprintIslx,
} from './dissector.mjs';

export {
  REA_EVIDENCE_SCHEMA,
  KNOWLEDGE_LIBRARY_SCHEMA,
  DEFAULT_POLYGLOT_TARGETS,
  isBinaryMagic,
  resolveAppBundleExecutable,
  inspectBinaryReadOnly,
  deriveCleanroomSemanticMetadata,
  synthesizeBinaryBlueprintIslx,
  dissectTargetWithReaSwarm,
  verifyCleanroomSeparation,
  compileAndVerifyPureUnit,
  compileAndVerifyDomainUnit,
  crystallizeIntoKnowledgeLibrary,
  loadKnowledgeLibrary,
  loadKnowledgeLibraryResolver,
  executeFromKnowledgeLibrary,
};

/**
 * Executes the end-to-end REA Swarm over `targetPath` at **0 LLM tokens**.
 */
export async function runReaSwarm({
  targetPath,
  workspaceRoot = null,
  targets = DEFAULT_POLYGLOT_TARGETS,
  crystallize = false,
  approvedBy = null,
  cruxChoices = {},
  decisions = null,
  lockRecommendedDecisions = false,
  verifyBinaryParity = true,
  forbiddenCleanroomMarkers = [],
  outDir = null,
  timeoutMs = 3500,
} = {}) {
  const startedAt = performance.now();
  const absTarget = resolve(String(targetPath));
  const effectiveWorkspace = workspaceRoot ? resolve(workspaceRoot) : null;

  // Enforce human authority upfront when `crystallize: true`
  if (crystallize && (!approvedBy || !String(approvedBy).trim())) {
    return {
      ok: false,
      status: 'HUMAN_AUTHORITY_REQUIRED',
      reason: 'Pass `approvedBy` (or `--approve-by <owner>`) to crystallize capabilities into the Knowledge Library.',
      tokensUsed: 0,
      modelInvoked: false,
    };
  }

  // Stage 1: Parallel Read-Only REA Swarm Dissection
  const dissected = await dissectTargetWithReaSwarm(absTarget, { timeoutMs });

  // Stage 2–4 (Pure Kernels): Cleanroom `.islx`, Dual-SMT, 0-Import Wasm & Polyglot Parity
  const pureResults = [];
  for (const unit of dissected.pureUnits) {
    const unitOutDir = outDir ? join(resolve(outDir), unit.fnName) : null;
    const res = await compileAndVerifyPureUnit(unit, {
      approvedBy: approvedBy && String(approvedBy).trim() ? String(approvedBy).trim() : 'rea-preview-sandbox',
      cruxChoices,
      targets,
      verifyBinaryParity,
      outDir: unitOutDir,
    });
    pureResults.push(res);
  }

  // Stage 2–4 (Stateful Domains): Cleanroom `.islx`, Challenger & Polyglot Codegen
  const domainResults = [];
  for (const dom of dissected.domainUnits) {
    const domOutDir = outDir ? join(resolve(outDir), dom.domainName) : null;
    const res = await compileAndVerifyDomainUnit(dom, {
      decisions,
      lockRecommended: lockRecommendedDecisions || Boolean(approvedBy),
      targets,
      outDir: domOutDir,
    });
    domainResults.push(res);
  }

  // Two-Wall Cleanroom Audit across all emitted `.islx` and polyglot target sources
  const allArtifactsForAudit = {};
  for (const p of pureResults) {
    if (!p.sources) continue;
    for (const [k, v] of Object.entries(p.sources)) {
      if (k !== 'wasmBase64') allArtifactsForAudit[`${p.fnName}.${k}`] = v;
    }
  }
  for (const d of domainResults) {
    if (!d.sources) continue;
    for (const [k, v] of Object.entries(d.sources)) {
      if (k !== 'wasmBase64') allArtifactsForAudit[`${d.domainName}.${k}`] = v;
    }
  }
  const cleanroomAudit = verifyCleanroomSeparation(allArtifactsForAudit, forbiddenCleanroomMarkers);
  if (!cleanroomAudit.clean) {
    return {
      ok: false,
      status: 'CLEANROOM_WALL_BREACH_BLOCKED',
      cleanroomAudit,
      tokensUsed: 0,
      modelInvoked: false,
    };
  }

  // Stage 5: Optional Crystallization into Workspace Knowledge Library
  let crystallization = null;
  if (crystallize && effectiveWorkspace) {
    crystallization = crystallizeIntoKnowledgeLibrary(effectiveWorkspace, {
      provenPureUnits: pureResults.filter((r) => r.ok),
      provenDomainUnits: domainResults.filter((r) => r.ok && r.status === 'PROVEN_DOMAIN_CLEANROOM'),
      approvedBy,
    });
  }

  const provenPureCount = pureResults.filter((r) => r.ok).length;
  const provenDomainCount = domainResults.filter((r) => r.ok && r.status === 'PROVEN_DOMAIN_CLEANROOM').length;
  const decisionsRequiredCount = domainResults.filter((r) => r.status === 'DECISIONS_REQUIRED').length;
  const cruxBearingPureCount = dissected.pureUnits.filter((u) => u.cruxCount > 0).length;

  const status = crystallization?.ok
    ? 'CRYSTALLIZED'
    : decisionsRequiredCount > 0
      ? 'HARVEST_REVIEW_DECISIONS_REQUIRED'
      : 'HARVEST_PREVIEW_READY';

  return {
    ok: true,
    status,
    targetPath: absTarget,
    elapsedMs: Math.round(performance.now() - startedAt),
    tokensUsed: 0,
    modelInvoked: false,
    solvers: dissected.solvers,
    workers: dissected.workers,
    surface: {
      surfaceEvidenceId: dissected.surface.surfaceEvidenceId,
      topologySummary: dissected.surface.topologySummary,
      binaryReceipts: dissected.surface.binaryReceipts.map((b) => ({
        evidenceId: b.evidenceId,
        targetLabel: b.targetLabel,
        format: b.format,
        architectures: b.architectures,
        frameworks: b.frameworks || [],
        facets: b.facets,
        zeroAmbientAuthority: b.zeroAmbientAuthority ?? null,
      })),
    },
    summary: {
      dissectedPureUnits: dissected.pureUnits.length,
      provenPureUnits: provenPureCount,
      cruxBearingPureUnits: cruxBearingPureCount,
      dissectedDomainUnits: dissected.domainUnits.length,
      provenDomainUnits: provenDomainCount,
      decisionsRequiredDomainUnits: decisionsRequiredCount,
      targetsEmitted: [...targets],
    },
    cleanroomAudit,
    pureUnits: pureResults.map((p) => ({
      ok: p.ok,
      status: p.status,
      unitId: p.unitId,
      evidenceId: p.evidenceId,
      fnName: p.fnName,
      params: p.params,
      originLanguage: p.originLanguage,
      relPath: p.relPath,
      capabilityId: p.semanticMeta?.capabilityId || null,
      zeroAmbientAuthority: p.zeroAmbientAuthority || null,
      cleanRoomGraphHash: p.cleanRoomGraphHash || null,
      irHash: p.irHash || null,
      mutantKillRatio: p.mutantKillRatio ?? null,
      runtimeParity: p.runtimeParity || null,
      sources: p.sources || null,
    })),
    domainUnits: domainResults.map((d) => ({
      ok: d.ok,
      status: d.status,
      unitId: d.unitId,
      evidenceId: d.evidenceId,
      domainName: d.domainName,
      archetype: d.archetype,
      relPath: d.relPath,
      remediatedDefects: d.remediatedDefects || [],
      unresolvedHazards: d.unresolvedHazards || [],
      recommendedDecisions: d.recommendedDecisions || {},
      cleanRoomGraphHash: d.cleanRoomGraphHash || null,
      irHash: d.irHash || null,
      challenger: d.challenger || null,
      sources: d.sources || null,
    })),
    crystallization,
  };
}

/**
 * Formats an `runReaSwarm` result into a concise, scannable Markdown report for chat and CLI.
 */
export function formatReaSwarmReportMarkdown(report) {
  if (!report.ok) {
    return `**REA Swarm halted (${report.status}):** ${report.reason || 'Verification failed.'}`;
  }

  const solverQuorumLine =
    report.solvers && (!report.solvers.z3Available || !report.solvers.cvc5Available)
      ? ` · **Solvers:** Missing ${[!report.solvers.z3Available ? '`z3`' : null, !report.solvers.cvc5Available ? '`cvc5`' : null].filter(Boolean).join(' + ')} (install Z3 and cvc5 to formally prove pure kernels)`
      : report.solvers?.z3Version && report.solvers?.cvc5Version
        ? ` · **Solvers:** Z3 ${report.solvers.z3Version} + cvc5 ${report.solvers.cvc5Version}`
        : '';

  const lines = [
    `### REA Swarm Cleanroom Harvest (\`${report.status}\`)`,
    `- **Surface Evidence:** \`${report.surface.surfaceEvidenceId}\` · **Workers:** ${report.workers.map((w) => `\`${w.workerId}\` (${w.elapsedMs} ms)`).join(', ')}`,
    `- **Dissected:** ${report.summary.dissectedPureUnits} pure kernel(s) (${report.summary.provenPureUnits} Dual-SMT proven) · ${report.summary.dissectedDomainUnits} stateful domain(s) (${report.summary.provenDomainUnits} Challenger-proven, ${report.summary.decisionsRequiredDomainUnits} awaiting decisions)`,
    `- **Polyglot Targets:** ${report.summary.targetsEmitted.map((t) => `\`${t}\``).join(', ')} · **Elapsed:** ${report.elapsedMs} ms · **0 model tokens**${solverQuorumLine}`,
  ];

  if (report.surface.binaryReceipts.length > 0) {
    lines.push('', '#### Binary & Bundle REA Evidence');
    for (const b of report.surface.binaryReceipts) {
      const arch = b.architectures.join(', ');
      const fws = b.frameworks.length > 0 ? ` · frameworks: ${b.frameworks.slice(0, 6).join(', ')}` : '';
      lines.push(`- \`${b.targetLabel}\` (${b.format}, ${arch}) — \`${b.evidenceId}\`${fws}`);
    }
  }

  if (report.pureUnits.length > 0) {
    lines.push('', '#### Cleanroom Pure Kernels (Dual-SMT + 0-Import Wasm + Polyglot)');
    for (const u of report.pureUnits) {
      if (!u.ok) {
        lines.push(`- \`${u.fnName}\` — **${u.status}**`);
        continue;
      }
      const parity = [
        u.runtimeParity?.wasmVerified ? 'wasm' : null,
        u.runtimeParity?.typescriptVerified ? 'ts' : null,
        u.runtimeParity?.pythonVerified ? 'py' : null,
        u.runtimeParity?.rustBinaryVerified ? 'rust' : null,
      ]
        .filter(Boolean)
        .join('/');
      lines.push(
        `- **\`${u.capabilityId}\`** (\`${u.fnName}(${(u.params || []).join(', ')})\` from ${u.originLanguage}) — \`${u.zeroAmbientAuthority}\` · parity: \`${parity || 'wasm'}\` (${u.runtimeParity?.vectorCount ?? 0} vectors)`,
      );
    }
  }

  if (report.domainUnits.length > 0) {
    lines.push('', '#### Cleanroom Stateful Domains (`.islx` + Challenger)');
    for (const d of report.domainUnits) {
      if (d.status === 'DECISIONS_REQUIRED') {
        const hazards = d.unresolvedHazards.map((h) => h.id || h).join(', ');
        const defects = (d.remediatedDefects || [])
          .map((x) => (typeof x === 'object' && x !== null ? x.code || x.title : String(x)))
          .join(', ');
        lines.push(
          `- **\`${d.domainName}\`** (${d.archetype}) — \`DECISIONS_REQUIRED\` on hazards: \`${hazards}\` (fixed defects: ${defects || 'none'})`,
        );
      } else {
        lines.push(
          `- **\`${d.domainName}\`** (${d.archetype}) — \`${d.status}\` · loopholes: ${d.challenger?.loopholeCount ?? 0} · graph \`${(d.cleanRoomGraphHash || '').slice(0, 12)}\``,
        );
      }
    }
  }

  if (report.crystallization?.ok) {
    lines.push(
      '',
      `#### Knowledge Library Crystallized (\`.islx/knowledge-library\`)`,
      `- **Promoted:** ${report.crystallization.promoted.length} · **Deduplicated:** ${report.crystallization.deduplicated.length} · **Total Active Capabilities:** ${report.crystallization.totalLibraryEntries}`,
    );
  } else {
    lines.push(
      '',
      `_Preview mode: pass \`--approve-by <owner>\` (or \`/swarm rea <path> --approve-by <owner>\`) to sign and crystallize into \`.islx/knowledge-library\`._`,
    );
  }

  return lines.join('\n');
}
