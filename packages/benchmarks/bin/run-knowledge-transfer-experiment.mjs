#!/usr/bin/env node
/**
 * Reproducible CLI runner for P3: 10-Workspace Independent Knowledge Transfer Experiment & CID
 * (`packages/benchmarks/bin/run-knowledge-transfer-experiment.mjs`).
 *
 * Writes:
 *   - `packages/benchmarks/artifacts/p3-knowledge-transfer-report.json`
 *   - `packages/benchmarks/artifacts/p3-knowledge-transfer-report.md`
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  formatKnowledgeTransferMarkdown,
  runKnowledgeTransferExperiment,
} from '../src/knowledge-transfer-experiment.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ARTIFACTS_DIR = resolve(HERE, '../artifacts');

const report = await runKnowledgeTransferExperiment();
mkdirSync(ARTIFACTS_DIR, { recursive: true });

const jsonPath = join(ARTIFACTS_DIR, 'p3-knowledge-transfer-report.json');
const mdPath = join(ARTIFACTS_DIR, 'p3-knowledge-transfer-report.md');

writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
writeFileSync(mdPath, formatKnowledgeTransferMarkdown(report), 'utf8');

console.log(
  JSON.stringify(
    {
      ok: true,
      schema: report.schema,
      originGovernance: report.originGovernance,
      topology: report.topology,
      collectiveIntelligenceDividend: report.collectiveIntelligenceDividend,
      serverWitnessedEvidence: report.serverWitnessedEvidence,
      armSummaries: report.arms.map((a) => ({
        armKey: a.armKey,
        positiveAccuracyRate: a.positiveAccuracyRate,
        totalLifecycleCostUsd: a.totalLifecycleCostUsd,
        coldStartTimeToFirstCorrectMs: a.metrics.coldStartTimeToFirstCorrectMs,
        crossWorkspaceUnseenReuseAmongEligible: a.metrics.crossWorkspaceUnseenReuseAmongEligible,
        crossWorkspaceUnseenReuseAcrossAllTasks: a.metrics.crossWorkspaceUnseenReuseAcrossAllTasks,
        blindResolutionAccuracyOnEligible: a.metrics.blindResolutionAccuracyOnEligible,
        incorrectVerifiedExecutions: a.metrics.incorrectVerifiedExecutions,
        unauthorizedExecutions: a.metrics.unauthorizedExecutions,
        revocationPropagationRate: a.metrics.revocationPropagationRate,
        postRevocationExecutions: a.metrics.postRevocationExecutions,
      })),
      artifacts: { jsonPath, mdPath },
    },
    null,
    2,
  ),
);
