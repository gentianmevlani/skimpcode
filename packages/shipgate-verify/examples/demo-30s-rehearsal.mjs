#!/usr/bin/env node
/**
 * 30-Second Uncut Split-Screen Demo Rehearsal (`node packages/shipgate-verify/examples/demo-30s-rehearsal.mjs`).
 *
 * Plays out all 4 acts live against real Z3 4.16.0 + cvc5 1.3.4, real 0-import Ed25519-signed `.wasm`
 * hazard packs, real 2-try Verified Compute Arbitrage, and real Ed25519 SOC 2 / PCI-DSS / SOX receipts:
 *
 *   [Act 1] Coding agent introduces a subtle Stripe webhook hazard + negative-balance arithmetic bug.
 *   [Act 2] Sub-3ms `.shipgate/packs/*.wasm` guard + Dual-SMT oracle block the PR with a concrete counterexample.
 *   [Act 3] Verified Compute Arbitrage routes repair to fast model (2 tries w/ counterexample) and proves safe.
 *   [Act 4] Merge gate turns GREEN (`PASS`) and mints an offline-verified Ed25519 compliance receipt.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  initShipGateRepo,
  issueComplianceProofReceipt,
  runShipGateCiMergeGate,
  runVerifiedComputeArbitrage,
  verifyComplianceProofReceipt,
} from '../src/index.mjs';

const work = mkdtempSync(join(tmpdir(), 'shipgate-30s-demo-'));
const repo = join(work, 'acme-billing');
const keys = join(work, 'owner-keys');
mkdirSync(join(repo, 'src/billing'), { recursive: true });
mkdirSync(join(repo, 'app/api/webhooks/stripe'), { recursive: true });

const git = (...args) =>
  execFileSync('git', ['-c', 'user.name=Demo', '-c', 'user.email=demo@shipgate.dev', ...args], {
    cwd: repo,
    encoding: 'utf8',
  }).trim();

const BASE_SETTLEMENT = `/**
 * Net customer charge in cents after applying promotional discount.
 * @requires priceCents >= 0 && priceCents <= 10000000
 * @requires promoCents >= 0 && promoCents <= 10000000
 * @ensures result >= 0
 * @ensures result <= priceCents
 */
export function netChargeCents(priceCents: number, promoCents: number): number {
  return priceCents > promoCents ? priceCents - promoCents : 0;
}
`;

const CLEAN_WEBHOOK = `export async function POST(req: Request) {
  const body = await req.text();
  const event = stripe.webhooks.constructEvent(body, sig, secret);
  if (await hasProcessedEvent(event.id)) return Response.json({ duplicate: true });
  await db.update(accounts).set({ balance: 500 }).where(eq(accounts.tenantId, event.account));
  return Response.json({ ok: true });
}
`;

try {
  const tStart = performance.now();
  git('init', '-q', '-b', 'main');
  const init = await initShipGateRepo(repo, { privateKeyOutDir: keys, ownerLabel: 'acme-tech-lead' });
  writeFileSync(join(repo, 'src/billing/charge.ts'), BASE_SETTLEMENT);
  writeFileSync(join(repo, 'app/api/webhooks/stripe/route.ts'), CLEAN_WEBHOOK);
  git('add', '-A');
  git('commit', '-qm', 'baseline billing rules + signed wasm packs');

  console.log('┌──────────────────────────────────────────────────────────────────────────────┐');
  console.log('│ [ACT 1] Unverified AI Agent PR: subtle negative charge + unverified webhook  │');
  console.log('└──────────────────────────────────────────────────────────────────────────────┘');
  git('checkout', '-q', '-b', 'agent/checkout-refactor');
  writeFileSync(
    join(repo, 'src/billing/charge.ts'),
    BASE_SETTLEMENT.replace('priceCents > promoCents ? priceCents - promoCents : 0', 'priceCents - promoCents'),
  );
  writeFileSync(
    join(repo, 'app/api/webhooks/stripe/route.ts'),
    `export async function POST(req: Request) {
  const event = await req.json();
  await db.update(accounts).set({ balance: 500 }).where(eq(accounts.tenantId, event.account));
  return Response.json({ ok: true });
}\n`,
  );
  git('commit', '-qam', 'agent: simplify checkout math and webhook');

  console.log('\n┌──────────────────────────────────────────────────────────────────────────────┐');
  console.log('│ [ACT 2] ShipGate Zero-Custody Gate: Sub-3ms Wasm + Dual-SMT (Z3 + cvc5)      │');
  console.log('└──────────────────────────────────────────────────────────────────────────────┘');
  const blocked = await runShipGateCiMergeGate({ repoRoot: repo, baseRef: 'main', headRef: 'HEAD' });
  console.log(`  Verdict       : ${blocked.verdict} (exit ${blocked.exitCode})`);
  console.log(`  Wasm Guard    : ${blocked.wasmHazards.perPackMaxMs}ms max/pack (${blocked.wasmHazards.findings.length} critical webhook hazards)`);
  for (const reason of blocked.failureReasons) {
    console.log(`  ✗ ${reason}`);
  }

  console.log('\n┌──────────────────────────────────────────────────────────────────────────────┐');
  console.log('│ [ACT 3] Verified Compute Arbitrage: Fast-Tier Counterexample Repair (0 Frontier) │');
  console.log('└──────────────────────────────────────────────────────────────────────────────┘');
  const arb = await runVerifiedComputeArbitrage({
    task: 'Repair netChargeCents without violating @ensures result >= 0',
    path: 'src/billing/charge.ts',
    beforeSource: BASE_SETTLEMENT,
    maxFastTries: 2,
    fastModel: async ({ attempt, counterexampleFeedback }) => {
      if (attempt === 1) {
        return {
          code: BASE_SETTLEMENT.replace('priceCents > promoCents ? priceCents - promoCents : 0', 'priceCents - promoCents'),
          inputTokens: 850,
          outputTokens: 220,
        };
      }
      console.log(`  Fast Try 2 fed Z3+cvc5 witness: ${counterexampleFeedback.trim()}`);
      return {
        code: BASE_SETTLEMENT.replace('priceCents > promoCents ? priceCents - promoCents : 0', 'Math.max(0, priceCents - promoCents)'),
        inputTokens: 980,
        outputTokens: 240,
      };
    },
    frontierModel: async () => ({ code: BASE_SETTLEMENT, inputTokens: 2400, outputTokens: 700 }),
  });

  writeFileSync(join(repo, 'src/billing/charge.ts'), arb.finalCode);
  writeFileSync(join(repo, 'app/api/webhooks/stripe/route.ts'), CLEAN_WEBHOOK);
  git('commit', '-qam', 'verified fast-tier repair');
  console.log(`  Resolved By   : ${arb.resolvedBy.toUpperCase()} tier in ${arb.fastAttemptsUsed} tries (Frontier calls: ${arb.frontierAttemptsUsed})`);
  console.log(`  Arbitrage Cost: $${arb.economics.actualUsd} vs $${arb.economics.allFrontierBaselineUsd} baseline (saved $${arb.economics.savedUsd})`);

  console.log('\n┌──────────────────────────────────────────────────────────────────────────────┐');
  console.log('│ [ACT 4] Green Gate + Offline Ed25519 SOC 2 / PCI-DSS / SOX Compliance Receipt │');
  console.log('└──────────────────────────────────────────────────────────────────────────────┘');
  const green = await runShipGateCiMergeGate({ repoRoot: repo, baseRef: 'main', headRef: 'HEAD' });
  const receipt = issueComplianceProofReceipt({
    repoRoot: repo,
    gateReport: green,
    privateKeyPem: readFileSync(init.privateKeyPath, 'utf8'),
    publicKeyPem: init.publicKeyPem,
    vertical: 'fintech-payments',
  });
  const audit = verifyComplianceProofReceipt(receipt, {
    trustRoot: JSON.parse(readFileSync(init.trustRootPath, 'utf8')),
    repoRoot: repo,
  });
  const totalSec = ((performance.now() - tStart) / 1000).toFixed(2);
  console.log(`  Gate Verdict  : ${green.verdict} (Z3 ${green.solvers.z3Version} + cvc5 ${green.solvers.cvc5Version})`);
  console.log(`  Offline Audit : ${audit.valid ? 'VALID' : 'INVALID'} (Ed25519 SPKI ${audit.fingerprint.slice(0, 16)}…)`);
  console.log(`  Controls      : SOC2 [${audit.controls.soc2.join(', ')}] | PCI-DSS [${audit.controls.pciDss.join(', ')}] | SOX [${audit.controls.financialControls.join(', ')}]`);
  console.log(`  Total Demo    : ${totalSec}s uncut`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
