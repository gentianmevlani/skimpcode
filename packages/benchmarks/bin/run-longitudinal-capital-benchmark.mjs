#!/usr/bin/env node
/**
 * CLI Runner for Phase 2: 1,000-Task Longitudinal Computational Capital Benchmark
 * (`packages/benchmarks/bin/run-longitudinal-capital-benchmark.mjs`).
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LONGITUDINAL_MATURITY_SCALES,
  formatLongitudinalReportMarkdown,
  runLongitudinalCapitalBenchmark,
} from '../src/longitudinal-capital-benchmark.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = resolve(HERE, '..');
const ARTIFACTS_DIR = resolve(PKG_ROOT, 'artifacts');

const args = process.argv.slice(2);
const getOpt = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
};

const scalesRaw = getOpt('--scales', null);
const scales = scalesRaw
  ? scalesRaw.split(',').map((s) => Number(s.trim())).filter(Boolean)
  : LONGITUDINAL_MATURITY_SCALES;
const provider = getOpt('--provider', 'openai');
const model = getOpt('--model', 'gpt-5.4');
const live = args.includes('--live');
const authorizeLiveUsd = Number(getOpt('--authorize-live-usd', '0'));

const envKeyMap = {
  openai: process.env.OPENAI_API_KEY,
  anthropic: process.env.ANTHROPIC_API_KEY,
  google: process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY,
  cerebras: process.env.CEREBRAS_API_KEY,
};

const report = await runLongitudinalCapitalBenchmark({
  scales,
  provider,
  model,
  live,
  authorizeLiveUsd,
  apiKey: envKeyMap[provider] || null,
});

mkdirSync(ARTIFACTS_DIR, { recursive: true });
const jsonPath = resolve(ARTIFACTS_DIR, 'longitudinal-1000-capital-report.json');
const mdPath = resolve(ARTIFACTS_DIR, 'longitudinal-1000-capital-report.md');

writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
writeFileSync(mdPath, `${formatLongitudinalReportMarkdown(report)}\n`, 'utf8');

console.log(
  JSON.stringify(
    {
      ok: true,
      schema: report.schema,
      wallDurationMs: report.wallDurationMs,
      scales: report.maturityScalesEvaluated,
      taskCountPerScale: report.taskCountPerScale,
      offlinePopulated: report.measurementSeparation.offlineSimulation.populated,
      livePopulated: report.measurementSeparation.liveProviderMeasurements.populated,
      jsonPath,
      mdPath,
    },
    null,
    2,
  ),
);
