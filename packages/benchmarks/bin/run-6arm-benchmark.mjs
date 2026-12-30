#!/usr/bin/env node
/**
 * CLI Runner for the Definitive 6-Arm Cross-Model Economic Scaling Harness (`@islx/benchmarks`).
 *
 * Defaults to `CALIBRATED_SIMULATION_WITH_REAL_RESOLVER_AND_EXECUTION` ($0.00 live API spend).
 * Live LLM calls are strictly gated behind BOTH `ISLX_BENCH_LIVE_APPROVED=1` AND `--authorize-live-usd <usd>`.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatSixArmReportMarkdown, runSixArmBenchmark } from '../src/six-arm-harness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = resolve(HERE, '..');

function parseArgs(argv) {
  const opts = {
    live: false,
    authorizeLiveUsd: 0,
    scales: [10, 100, 1000],
    frontierProvider: 'openai',
    frontierModel: 'gpt-5.4',
    fastProvider: 'cerebras',
    fastModel: 'gpt-oss-120b',
    outDir: resolve(PKG_ROOT, 'artifacts'),
    quiet: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--live') {
      opts.live = true;
    } else if (arg === '--authorize-live-usd' && argv[i + 1]) {
      opts.authorizeLiveUsd = Number(argv[++i]);
    } else if (arg === '--scales' && argv[i + 1]) {
      opts.scales = argv[++i]
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0);
    } else if (arg === '--frontier-provider' && argv[i + 1]) {
      opts.frontierProvider = argv[++i];
    } else if (arg === '--frontier-model' && argv[i + 1]) {
      opts.frontierModel = argv[++i];
    } else if (arg === '--fast-provider' && argv[i + 1]) {
      opts.fastProvider = argv[++i];
    } else if (arg === '--fast-model' && argv[i + 1]) {
      opts.fastModel = argv[++i];
    } else if (arg === '--out-dir' && argv[i + 1]) {
      opts.outDir = resolve(argv[++i]);
    } else if (arg === '--quiet') {
      opts.quiet = true;
    }
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const apiKeys = {
    openai: process.env.OPENAI_API_KEY || '',
    anthropic: process.env.ANTHROPIC_API_KEY || '',
    google: process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '',
    cerebras: process.env.CEREBRAS_API_KEY || '',
  };

  const report = await runSixArmBenchmark({
    scales: opts.scales,
    live: opts.live,
    authorizeLiveUsd: opts.authorizeLiveUsd,
    frontierProvider: opts.frontierProvider,
    frontierModel: opts.frontierModel,
    fastProvider: opts.fastProvider,
    fastModel: opts.fastModel,
    apiKeys,
  });

  const md = formatSixArmReportMarkdown(report);
  mkdirSync(opts.outDir, { recursive: true });
  const jsonPath = resolve(opts.outDir, 'six-arm-scaling-report.json');
  const mdPath = resolve(opts.outDir, 'six-arm-scaling-report.md');
  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  writeFileSync(mdPath, `${md}\n`, 'utf8');

  if (!opts.quiet) {
    console.log(md);
    console.log(`Wrote:\n  - ${jsonPath}\n  - ${mdPath}`);
  }
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exitCode = 1;
});
