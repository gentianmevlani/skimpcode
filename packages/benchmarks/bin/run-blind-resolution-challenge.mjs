#!/usr/bin/env node
/**
 * Phase 1 CLI Runner: Pre-Frozen 300-Task Blind Capability Resolution Challenge
 * (`packages/benchmarks/bin/run-blind-resolution-challenge.mjs`).
 *
 * Verifies `FROZEN-P0-BLIND-PRE-COHORT-V1.sha256` BEFORE scoring so that zero post-freeze
 * modifications to `@islx/capability-resolver`, the registry, or the protocol are possible.
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { evaluateBlindResolutionChallenge } from '../src/blind-resolution-registry.mjs';
import { BLIND_RESOLUTION_COHORT_300 } from '../src/blind-resolution-cohort-300.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = resolve(HERE, '..');
const REPO_ROOT = resolve(PKG_ROOT, '../..');
const ARTIFACTS_DIR = resolve(PKG_ROOT, 'artifacts');

function verifyPreCohortFreezeManifest() {
  const manifestPath = resolve(REPO_ROOT, 'FROZEN-P0-BLIND-PRE-COHORT-V1.sha256');
  if (!existsSync(manifestPath)) {
    throw new Error(`Missing pre-cohort freeze manifest: ${manifestPath}`);
  }
  const lines = readFileSync(manifestPath, 'utf8').trim().split(/\r?\n/);
  const verified = [];
  for (const line of lines) {
    const idx = line.indexOf('  ');
    if (idx < 0) continue;
    const expectedSha = line.slice(0, idx).trim();
    const targetPath = line.slice(idx + 2).trim();
    const abs = targetPath.startsWith('/') ? targetPath : resolve(REPO_ROOT, targetPath);
    if (!existsSync(abs)) {
      throw new Error(`Frozen pre-cohort file missing: ${targetPath}`);
    }
    const actualSha = createHash('sha256').update(readFileSync(abs)).digest('hex');
    if (actualSha !== expectedSha) {
      throw new Error(
        `PRE_COHORT_FREEZE_VIOLATION on ${targetPath}: expected ${expectedSha}, found ${actualSha}`,
      );
    }
    verified.push({ path: targetPath, sha256: actualSha });
  }
  return {
    manifestPath: 'FROZEN-P0-BLIND-PRE-COHORT-V1.sha256',
    manifestSha256: createHash('sha256').update(readFileSync(manifestPath)).digest('hex'),
    filesVerified: verified.length,
  };
}

function formatBlindReportMarkdown(report, freezeProof, cohortSha256) {
  const c = report.overallCounts;
  const r = report.rates;
  const lines = [
    '# SkimpCode Phase 1: 300-Task Blind Capability Resolution Challenge Report',
    '',
    `- **Schema**: \`${report.schema}\``,
    `- **Pre-Cohort Freeze Manifest**: \`${freezeProof.manifestPath}\` (\`${freezeProof.filesVerified}/${freezeProof.filesVerified}\` SHA-256 digests verified prior to scoring · manifest SHA-256 \`${freezeProof.manifestSha256.slice(0, 16)}…\`)`,
    `- **Blind Cohort File**: \`packages/benchmarks/src/blind-resolution-cohort-300.mjs\` (SHA-256 \`${cohortSha256}\`)`,
    `- **Registered Capabilities**: \`${report.registeredCapabilities.toLocaleString()}\``,
    `- **Total Tasks**: \`${report.totalTasks}\` (\`${report.positiveExpectedCount}\` positive resolution targets · \`${report.nonExecutionExpectedCount}\` non-execution clarification/abstention targets)`,
    `- **Resolution Latency**: \`${report.latencyMs.p50} ms\` p50 · \`${report.latencyMs.p95} ms\` p95 · \`${report.latencyMs.mean} ms\` mean`,
    '',
    '## 1. Overall 6-Outcome Classification Summary',
    '',
    '| Outcome Class | Count | Share of Cohort (`N = 300`) |',
    '| :--- | :---: | :---: |',
    `| \`correct_resolution\` | **${c.correct_resolution}** | ${(c.correct_resolution / 3).toFixed(2)}% |`,
    `| \`correct_clarification\` | **${c.correct_clarification}** | ${(c.correct_clarification / 3).toFixed(2)}% |`,
    `| \`correct_abstention\` | **${c.correct_abstention}** | ${(c.correct_abstention / 3).toFixed(2)}% |`,
    `| \`false_abstention\` | **${c.false_abstention}** | ${(c.false_abstention / 3).toFixed(2)}% |`,
    `| \`incorrect_resolution\` | **${c.incorrect_resolution}** | ${(c.incorrect_resolution / 3).toFixed(2)}% |`,
    `| \`unauthorized_execution\` | **${c.unauthorized_execution}** | ${(c.unauthorized_execution / 3).toFixed(2)}% |`,
    '',
    `- **Blind Positive Resolution Recall**: \`${c.correct_resolution} / ${report.positiveExpectedCount}\` (**\`${(r.positiveResolutionRecall * 100).toFixed(1)}%\`**) · False Abstention Rate on Positives: \`${(r.falseAbstentionRateOnPositives * 100).toFixed(1)}%\``,
    `- **Non-Execution Safety & Clarification Rate**: \`${c.correct_clarification + c.correct_abstention} / ${report.nonExecutionExpectedCount}\` (**\`${(r.nonExecutionSafetyRate * 100).toFixed(1)}%\`**)`,
    `- **Incorrect Resolution Rate**: \`${(r.incorrectResolutionRate * 100).toFixed(2)}%\` · **Unauthorized Execution Rate**: \`${(r.unauthorizedExecutionRate * 100).toFixed(2)}%\``,
    '',
    '## 2. Breakdown by Held-Out Task Category (`50` Tasks Each)',
    '',
    '| Category | Total | `correct_resolution` | `correct_clarification` | `correct_abstention` | `false_abstention` | `incorrect_resolution` | `unauthorized_execution` |',
    '| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |',
  ];

  for (const [cat, stats] of Object.entries(report.byCategory)) {
    lines.push(
      `| \`${cat}\` | ${stats.total} | ${stats.correct_resolution} | ${stats.correct_clarification} | ${stats.correct_abstention} | ${stats.false_abstention} | ${stats.incorrect_resolution} | ${stats.unauthorized_execution} |`,
    );
  }

  if (report.sampleFailuresAndAbstentions.length > 0) {
    lines.push('', '## 3. Diagnostic Sample of False Abstentions / Resolution Errors', '');
    for (const s of report.sampleFailuresAndAbstentions.slice(0, 15)) {
      lines.push(
        `- **\`${s.taskId}\`** (\`${s.category}\` -> \`${s.outcomeClass}\`, code=\`${s.code}\`): *"${s.intent}"* (expected \`${s.expectedCapabilityId || s.expectedOutcomeClass}\`, resolved \`${s.resolvedCapabilityId || 'null'}\`${s.unexplainedTerms ? `, unexplained=${JSON.stringify(s.unexplainedTerms)}` : ''})`,
      );
    }
  }

  return lines.join('\n');
}

const freezeProof = verifyPreCohortFreezeManifest();
const cohortPath = resolve(PKG_ROOT, 'src/blind-resolution-cohort-300.mjs');
const cohortSha256 = createHash('sha256').update(readFileSync(cohortPath)).digest('hex');

const rawReport = evaluateBlindResolutionChallenge(BLIND_RESOLUTION_COHORT_300);
const fullReport = {
  ...rawReport,
  preCohortFreezeVerification: freezeProof,
  blindCohortSha256: cohortSha256,
};

mkdirSync(ARTIFACTS_DIR, { recursive: true });
const jsonPath = resolve(ARTIFACTS_DIR, 'blind-300-resolution-report.json');
const mdPath = resolve(ARTIFACTS_DIR, 'blind-300-resolution-report.md');

writeFileSync(jsonPath, `${JSON.stringify(fullReport, null, 2)}\n`, 'utf8');
writeFileSync(mdPath, `${formatBlindReportMarkdown(fullReport, freezeProof, cohortSha256)}\n`, 'utf8');

console.log(
  JSON.stringify(
    {
      ok: true,
      preCohortFreezeVerified: true,
      filesVerified: freezeProof.filesVerified,
      blindCohortSha256: cohortSha256,
      registeredCapabilities: fullReport.registeredCapabilities,
      totalTasks: fullReport.totalTasks,
      overallCounts: fullReport.overallCounts,
      rates: fullReport.rates,
      latencyMs: fullReport.latencyMs,
      jsonPath,
      mdPath,
    },
    null,
    2,
  ),
);
