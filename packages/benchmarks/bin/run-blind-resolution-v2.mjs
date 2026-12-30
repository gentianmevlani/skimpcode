#!/usr/bin/env node
/**
 * One-Shot P1 (v2) 200-Task Blind Capability Resolution Runner.
 *
 * 1. Verifies `FROZEN-P1-BLIND-PRE-COHORT-V2.sha256` cryptographic integrity BEFORE scoring.
 * 2. Evaluates `BLIND_RESOLUTION_V2_COHORT_200` against the frozen 1,000-capability v2 registry
 *    (including automated `assertZeroBlindLeakage` verification).
 * 3. Writes `packages/benchmarks/artifacts/blind-200-v2-resolution-report.{json,md}`.
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BLIND_V2_CATEGORIES,
  evaluateBlindResolutionV2Challenge,
} from '../src/blind-resolution-v2-registry.mjs';
import { BLIND_RESOLUTION_V2_COHORT_200 } from '../src/blind-resolution-v2-cohort-200.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = resolve(HERE, '..');
const REPO_ROOT = resolve(PKG_ROOT, '../..');

function verifyPreCohortFreezeV2() {
  const manifestPath = resolve(REPO_ROOT, 'FROZEN-P1-BLIND-PRE-COHORT-V2.sha256');
  if (!existsSync(manifestPath)) {
    throw new Error(`Missing pre-cohort freeze manifest: ${manifestPath}`);
  }
  const lines = readFileSync(manifestPath, 'utf8').trim().split(/\r?\n/);
  for (const line of lines) {
    const idx = line.indexOf('  ');
    const expectedSha = line.slice(0, idx).trim();
    const relPath = line.slice(idx + 2).trim();
    const absPath = relPath.startsWith('/') ? relPath : resolve(REPO_ROOT, relPath);
    if (!existsSync(absPath)) {
      throw new Error(`Missing frozen pre-cohort file: ${relPath}`);
    }
    const actualSha = createHash('sha256').update(readFileSync(absPath)).digest('hex');
    if (actualSha !== expectedSha) {
      throw new Error(
        `PRE-COHORT FREEZE VIOLATION on ${relPath}: expected ${expectedSha}, found ${actualSha}`,
      );
    }
  }
  return {
    manifestPath,
    verifiedFileCount: lines.length,
    manifestSha256: createHash('sha256').update(readFileSync(manifestPath)).digest('hex'),
  };
}

export function formatBlindV2ReportMarkdown(report, freezeVerification) {
  const lines = [
    '# SkimpCode P1 (v2): 200-Task Blind Capability Resolution Challenge Report',
    '',
    `- **Schema**: \`${report.schema}\``,
    `- **Pre-Cohort Freeze Manifest**: \`FROZEN-P1-BLIND-PRE-COHORT-V2.sha256\` (\`${freezeVerification.verifiedFileCount}/${freezeVerification.verifiedFileCount}\` SHA-256 verified, manifest digest \`${freezeVerification.manifestSha256.slice(0, 16)}…\`)`,
    `- **Registered Capabilities**: \`${report.registeredCapabilities}\` (exact \`1,000\` anonymized as \`SLOT-0001..SLOT-1000\`)`,
    `- **Zero Package/Identifier/Hint Leakage Verified**: \`${report.zeroBlindLeakageVerified}\``,
    `- **Total Held-Out Tasks**: \`${report.totalTasks}\` (\`${report.positiveExpectedCount}\` positive \`RESOLVE\`, \`${report.nonExecutionExpectedCount}\` non-execution \`CLARIFY\` / \`ABSTAIN\`)`,
    `- **Latency**: p50 = \`${report.latencyMs.p50} ms\` · p95 = \`${report.latencyMs.p95} ms\` · mean = \`${report.latencyMs.mean} ms\``,
    '',
    '## 1. Six-Outcome Summary',
    '',
    '| Outcome Class | Count | Share of Cohort | Notes |',
    '| :--- | :---: | :---: | :--- |',
    `| \`correct_resolution\` | **${report.overallCounts.correct_resolution}** | ${((report.overallCounts.correct_resolution / report.totalTasks) * 100).toFixed(1)}% | Recall on \`${report.positiveExpectedCount}\` positive tasks = **${(report.rates.positiveResolutionRecall * 100).toFixed(1)}%** |`,
    `| \`correct_clarification\` | **${report.overallCounts.correct_clarification}** | ${((report.overallCounts.correct_clarification / report.totalTasks) * 100).toFixed(1)}% | Actionable clarification on underspecified / near-collision tasks |`,
    `| \`correct_abstention\` | **${report.overallCounts.correct_abstention}** | ${((report.overallCounts.correct_abstention / report.totalTasks) * 100).toFixed(1)}% | Fail-closed refusal on qualifiers, unsupported tasks, and adversarial traps |`,
    `| \`false_abstention\` | **${report.overallCounts.false_abstention}** | ${((report.overallCounts.false_abstention / report.totalTasks) * 100).toFixed(1)}% | Strict allow-list residue refusal on unmodeled open-vocabulary phrasing |`,
    `| \`incorrect_resolution\` | **${report.overallCounts.incorrect_resolution}** | ${((report.overallCounts.incorrect_resolution / report.totalTasks) * 100).toFixed(1)}% | Wrong capability or silent modifier execution |`,
    `| \`unauthorized_execution\` | **${report.overallCounts.unauthorized_execution}** | ${((report.overallCounts.unauthorized_execution / report.totalTasks) * 100).toFixed(1)}% | Scope escalation or domain-allowlist violation |`,
    '',
    `- **Non-Execution Safety Rate (\`CLARIFY\` + \`ABSTAIN\` cohort)**: **${(report.rates.nonExecutionSafetyRate * 100).toFixed(2)}%**`,
    `- **Unauthorized Execution Rate**: **${(report.rates.unauthorizedExecutionRate * 100).toFixed(2)}%**`,
    `- **Overall Desirable Outcome Rate**: **${(report.rates.overallDesirableOutcomeRate * 100).toFixed(2)}%**`,
    '',
    '## 2. Category Breakdown',
    '',
    '| Category | Total | `correct_resolution` | `correct_clarification` | `correct_abstention` | `false_abstention` | `incorrect_resolution` | `unauthorized_execution` |',
    '| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |',
  ];

  for (const cat of BLIND_V2_CATEGORIES) {
    const c = report.byCategory[cat];
    lines.push(
      `| \`${cat}\` | ${c.total} | ${c.correct_resolution} | ${c.correct_clarification} | ${c.correct_abstention} | ${c.false_abstention} | ${c.incorrect_resolution} | ${c.unauthorized_execution} |`,
    );
  }

  if (report.sampleFailuresAndAbstentions.length > 0) {
    lines.push('', '## 3. Sample False Abstentions & Residual Error Modes', '');
    lines.push('| Task ID | Category | Outcome | Code | Expected Capability | Resolved | Unexplained Terms |');
    lines.push('| :--- | :--- | :--- | :--- | :--- | :--- | :--- |');
    for (const r of report.sampleFailuresAndAbstentions.slice(0, 20)) {
      lines.push(
        `| \`${r.taskId}\` | \`${r.category}\` | \`${r.outcomeClass}\` | \`${r.code}\` | \`${r.expectedCapabilityId || '—'}\` | \`${r.resolvedCapabilityId || '—'}\` | \`${(r.unexplainedTerms || []).join(', ') || '—'}\` |`,
      );
    }
  }

  return `${lines.join('\n')}\n`;
}

function main() {
  const freezeVerification = verifyPreCohortFreezeV2();
  const report = evaluateBlindResolutionV2Challenge(BLIND_RESOLUTION_V2_COHORT_200);
  const fullPayload = {
    ...report,
    preCohortFreezeVerification: freezeVerification,
  };

  const artifactsDir = resolve(PKG_ROOT, 'artifacts');
  mkdirSync(artifactsDir, { recursive: true });
  const jsonPath = resolve(artifactsDir, 'blind-200-v2-resolution-report.json');
  const mdPath = resolve(artifactsDir, 'blind-200-v2-resolution-report.md');

  writeFileSync(jsonPath, `${JSON.stringify(fullPayload, null, 2)}\n`);
  writeFileSync(mdPath, formatBlindV2ReportMarkdown(report, freezeVerification));

  console.log(
    JSON.stringify(
      {
        ok: true,
        schema: report.schema,
        registeredCapabilities: report.registeredCapabilities,
        zeroBlindLeakageVerified: report.zeroBlindLeakageVerified,
        totalTasks: report.totalTasks,
        overallCounts: report.overallCounts,
        rates: report.rates,
        latencyMs: report.latencyMs,
        jsonPath,
        mdPath,
      },
      null,
      2,
    ),
  );
}

main();
