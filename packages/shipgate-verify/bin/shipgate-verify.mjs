#!/usr/bin/env node
/**
 * Standalone Zero-Custody CLI for `@shipgate/verify` (`npx @shipgate/verify` / `shipgate-verify`).
 *
 * Commands:
 *   shipgate-verify init [--cwd <dir>] [--key-dir <dir>] [--json]
 *   shipgate-verify gate [--cwd <dir>] [--base <ref>] [--head <ref>] [--summary <file>] [--receipt-out <file>] [--key-file <pem>] [--json]
 *   shipgate-verify bootstrap [--cwd <dir>] [--lock] [--json]
 *   shipgate-verify resolve-approvals [--cwd <dir>] [--write] [--json]
 *   shipgate-verify audit-receipt <receipt.json> [--cwd <dir>] [--json]
 *   shipgate-verify install-solvers [--export-github-env] [--json]
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  bootstrapRepoCriticalRules,
  describeCoverage,
  ensurePinnedSolvers,
  initShipGateRepo,
  issueComplianceProofReceipt,
  loadRepoTrustRoot,
  lockBootstrappedRules,
  mergeConflictedApprovalsJson,
  runShipGateCiMergeGate,
  verifyComplianceProofReceipt,
} from '../src/index.mjs';

const { values, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    cwd: { type: 'string' },
    base: { type: 'string' },
    head: { type: 'string' },
    'key-dir': { type: 'string' },
    'key-file': { type: 'string' },
    'receipt-out': { type: 'string' },
    vertical: { type: 'string' },
    summary: { type: 'string' },
    lock: { type: 'boolean' },
    write: { type: 'boolean' },
    'export-github-env': { type: 'boolean' },
    json: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
});

const [cmd = 'gate', arg1] = positionals;
const cwd = resolve(values.cwd || process.cwd());

if (values.help) {
  console.log(
    [
      'ShipGate Zero-Custody Verifier (@shipgate/verify)',
      '',
      'Usage:',
      '  shipgate-verify init [--cwd <dir>] [--key-dir <dir>] [--json]',
      '  shipgate-verify gate [--cwd <dir>] [--base <ref>] [--head <ref>] [--summary <path>] [--receipt-out <path>] [--key-file <pem>] [--json]',
      '  shipgate-verify bootstrap [--cwd <dir>] [--lock] [--json]',
      '  shipgate-verify resolve-approvals [--cwd <dir>] [--write] [--json]',
      '  shipgate-verify audit-receipt <receipt.json> [--cwd <dir>] [--json]',
      '  shipgate-verify install-solvers [--export-github-env] [--json]',
    ].join('\n'),
  );
  process.exit(0);
}

if (cmd === 'install-solvers') {
  const res = ensurePinnedSolvers({ exportGithubEnv: Boolean(values['export-github-env']) });
  console.log(values.json ? JSON.stringify(res, null, 2) : `Solvers ready: Z3 ${res.z3Version}, cvc5 ${res.cvc5Version}`);
  process.exit(res.ok ? 0 : 1);
}

if (cmd === 'init') {
  const res = await initShipGateRepo(cwd, {
    ...(values['key-dir'] ? { privateKeyOutDir: resolve(values['key-dir']) } : {}),
  });
  console.log(
    values.json
      ? JSON.stringify(res, null, 2)
      : `Initialized .shipgate/ in ${res.repoRoot} (fingerprint: ${res.fingerprint.slice(0, 16)}…, ${res.packs.length} signed Wasm packs)`,
  );
  process.exit(0);
}

if (cmd === 'bootstrap') {
  const boot = await bootstrapRepoCriticalRules({ repoRoot: cwd });
  const locked = values.lock
    ? await lockBootstrappedRules({ repoRoot: cwd, candidates: boot.candidates })
    : null;
  const out = { ...boot, ...(locked ? { locked } : {}) };
  console.log(
    values.json
      ? JSON.stringify(out, null, 2)
      : `Bootstrapped ${boot.candidates.length} proven critical-path rule(s) (skipped ${boot.skippedGlueCount} glue file(s)).`,
  );
  process.exit(0);
}

if (cmd === 'resolve-approvals') {
  const approvalsPath = join(cwd, '.shipgate', 'approvals.json');
  if (!existsSync(approvalsPath)) {
    console.error(`No .shipgate/approvals.json found in ${cwd}`);
    process.exit(1);
  }
  const trustRoot = loadRepoTrustRoot(cwd);
  const raw = readFileSync(approvalsPath, 'utf8');
  const merged = mergeConflictedApprovalsJson(raw, { trustRoot, repoRoot: cwd });
  if (values.write) {
    writeFileSync(
      approvalsPath,
      `${JSON.stringify({ schema: merged.schema, receipts: merged.receipts }, null, 2)}\n`,
      'utf8',
    );
  }
  console.log(
    values.json
      ? JSON.stringify(merged, null, 2)
      : `Verified & merged ${merged.receipts.length} signed approval receipt(s) (discarded ${merged.discardedCount} invalid/stale).`,
  );
  process.exit(0);
}

if (cmd === 'audit-receipt') {
  if (!arg1) {
    console.error('Usage: shipgate-verify audit-receipt <receipt.json>');
    process.exit(1);
  }
  const receipt = JSON.parse(readFileSync(resolve(cwd, arg1), 'utf8'));
  const trustRoot = loadRepoTrustRoot(cwd);
  const res = verifyComplianceProofReceipt(receipt, { trustRoot, repoRoot: cwd });
  console.log(values.json ? JSON.stringify(res, null, 2) : res.valid ? ['Compliance receipt VALID.', ...describeCoverage(receipt.payload.coverage)].join('\n') : `INVALID: ${res.reasons.join('; ')}`);
  process.exit(res.valid ? 0 : 1);
}

if (cmd === 'gate') {
  const report = await runShipGateCiMergeGate({
    repoRoot: cwd,
    baseRef: values.base || 'main',
    headRef: values.head || 'HEAD',
    summaryPath: values.summary || null,
  });
  if (report.ok && values['receipt-out'] && values['key-file']) {
    const receipt = issueComplianceProofReceipt({
      repoRoot: cwd,
      gateReport: report,
      privateKeyPem: readFileSync(resolve(values['key-file']), 'utf8'),
      vertical: values.vertical || 'fintech-payments',
    });
    writeFileSync(resolve(cwd, values['receipt-out']), `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
    report.complianceReceiptPath = resolve(cwd, values['receipt-out']);
  }
  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(report.commentMarkdown.trimEnd());
  }
  process.exit(report.exitCode);
}

console.error(`Unknown command "${cmd}". Run \`shipgate-verify --help\`.`);
process.exit(1);
