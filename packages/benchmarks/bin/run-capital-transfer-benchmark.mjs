#!/usr/bin/env node
/**
 * CLI Runner for P3: 7-Arm Computational Capital Transfer Benchmark (`Arms A–G`).
 * Writes `packages/benchmarks/artifacts/capital-transfer-7arm-report.{json,md}`.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  formatCapitalTransferReportMarkdown,
  runCapitalTransferBenchmark,
} from '../src/capital-transfer-benchmark.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = resolve(HERE, '..');

async function main() {
  const args = process.argv.slice(2);
  const live = args.includes('--live');
  const usdIdx = args.indexOf('--authorize-live-usd');
  const authorizeLiveUsd = usdIdx >= 0 ? Number(args[usdIdx + 1] || 0) : 0;

  const report = await runCapitalTransferBenchmark({
    live,
    authorizeLiveUsd,
  });

  const artifactsDir = resolve(PKG_ROOT, 'artifacts');
  mkdirSync(artifactsDir, { recursive: true });
  const jsonPath = resolve(artifactsDir, 'capital-transfer-7arm-report.json');
  const mdPath = resolve(artifactsDir, 'capital-transfer-7arm-report.md');

  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(mdPath, formatCapitalTransferReportMarkdown(report));

  console.log(
    JSON.stringify(
      {
        ok: true,
        schema: report.schema,
        executionMode: report.executionMode,
        liveProviderVerified: report.liveProviderVerified,
        liveSpendUsd: report.liveSpendUsd,
        wallDurationMs: report.wallDurationMs,
        crossModelTransferSummary: report.crossModelTransferSummary,
        armDCompetitorComparison: report.armDCompetitorComparison,
        jsonPath,
        mdPath,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
