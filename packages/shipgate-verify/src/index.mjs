/**
 * `@shipgate/verify` — Unified Public API Across All 5 Horizons.
 *
 *   - Horizon 1: Stateful Idempotency, Cross-File TS Authority Diffs & Headless Multi-Viewport UI+Backend Co-Verification
 *   - Horizon 2: Zero-Custody GitHub / GitLab CI Merge Gate, Sub-3ms Ed25519-Signed `.shipgate/*.wasm` Guards & Touch ID Receipts
 *   - Horizon 3: Verified Compute Arbitrage (Fast-First -> 2-Try Dual-SMT Counterexample Repair -> Frontier Escalation)
 *   - Horizon 4: Regulated Tamper-Evident Ed25519 Compliance Receipts (SOC 2 / PCI-DSS / SOX Financial Controls)
 *   - Horizon 5: Hard-Ceiling 5-10% Critical-Path Scoper & Zero-Math-Homework Rule Bootstrapper
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  proveCrossFileAuthorityDiff,
  proveStatefulTransitionSystem,
  verifyUiAndBackendGate,
} from './horizon1-stateful.mjs';
import {
  SHIPGATE_SOLVER_RELEASES,
  TRUST_ROOT_SCHEMA,
  ensurePinnedSolvers,
  initShipGateRepo,
  describeCoverage,
  runShipGateCiMergeGate,
} from './horizon2-ci-gate.mjs';
import {
  DEFAULT_ARBITRAGE_RATES,
  evaluateArbitragePortfolio,
  runVerifiedComputeArbitrage,
} from './horizon3-arbitrage.mjs';
import {
  COMPLIANCE_RECEIPT_SCHEMA,
  issueComplianceProofReceipt,
  verifyComplianceProofReceipt,
} from './horizon4-regulated.mjs';
import {
  bootstrapRepoCriticalRules,
  classifyCriticalPathScope,
  draftSpecsFromDeadEnds,
  lockBootstrappedRules,
} from './horizon5-ceiling.mjs';
import {
  APPROVALS_FILE_SCHEMA,
  OWNER_AMENDMENT_SCHEMA,
  computeIdentityBindingHash,
  computePackVersionDigest,
  computeRepoSpecHash,
  hasGitConflictMarkers,
  loadAndVerifyRepoAmendmentReceipts,
  loadRepoTrustRoot,
  mergeConflictedApprovalsJson,
  mintOwnerAmendmentReceipt,
  verifyOwnerAmendmentReceipt,
  watchRepoApprovalsDebounced,
  writeOwnerAmendmentToRepo,
} from './owner-amendments.mjs';
import {
  WASM_PACK_SIG_SCHEMA,
  compileAndSignBuiltinWasmPacks,
  extractAstHazardSignals,
  runSignedWasmHazardPacks,
} from './wasm-hazard-packs.mjs';

export {
  // Horizon 1
  proveStatefulTransitionSystem,
  proveCrossFileAuthorityDiff,
  verifyUiAndBackendGate,
  // Horizon 2
  SHIPGATE_SOLVER_RELEASES,
  TRUST_ROOT_SCHEMA,
  WASM_PACK_SIG_SCHEMA,
  OWNER_AMENDMENT_SCHEMA,
  APPROVALS_FILE_SCHEMA,
  ensurePinnedSolvers,
  initShipGateRepo,
  compileAndSignBuiltinWasmPacks,
  extractAstHazardSignals,
  runSignedWasmHazardPacks,
  mintOwnerAmendmentReceipt,
  verifyOwnerAmendmentReceipt,
  computePackVersionDigest,
  computeRepoSpecHash,
  computeIdentityBindingHash,
  hasGitConflictMarkers,
  mergeConflictedApprovalsJson,
  watchRepoApprovalsDebounced,
  loadRepoTrustRoot,
  loadAndVerifyRepoAmendmentReceipts,
  writeOwnerAmendmentToRepo,
  describeCoverage,
  runShipGateCiMergeGate,
  // Horizon 3
  DEFAULT_ARBITRAGE_RATES,
  runVerifiedComputeArbitrage,
  evaluateArbitragePortfolio,
  // Horizon 4
  COMPLIANCE_RECEIPT_SCHEMA,
  issueComplianceProofReceipt,
  verifyComplianceProofReceipt,
  // Horizon 5
  classifyCriticalPathScope,
  draftSpecsFromDeadEnds,
  bootstrapRepoCriticalRules,
  lockBootstrappedRules,
};

/**
 * Deterministic end-to-end live verification across all 5 Horizons in an isolated temporary workspace.
 */
export async function runAllFiveHorizonsVerification({ workDir = null } = {}) {
  const ownsDir = !workDir;
  const baseDir = workDir ? resolve(workDir) : mkdtempSync(join(tmpdir(), 'shipgate-verify-all5-'));
  mkdirSync(baseDir, { recursive: true });

  const git = (cwd, ...args) =>
    execFileSync('git', ['-c', 'user.name=ShipGate', '-c', 'user.email=gate@shipgate.local', ...args], {
      cwd,
      encoding: 'utf8',
    }).trim();

  try {
    // 1. Horizon 1: Stateful idempotency + cross-file authority diff + UI & Backend co-verification
    const h1State = await proveStatefulTransitionSystem({
      source: `
        export function applyWebhook(
          state: { balanceCents: number; lastEventId: string },
          event: { eventId: string; amountCents: number; authenticated: boolean }
        ) {
          if (!event.authenticated) return { balanceCents: state.balanceCents, lastEventId: state.lastEventId };
          if (event.eventId === state.lastEventId) return { balanceCents: state.balanceCents, lastEventId: state.lastEventId };
          return { balanceCents: state.balanceCents + event.amountCents, lastEventId: event.eventId };
        }
      `,
      fnName: 'applyWebhook',
      initialState: { balanceCents: 0, lastEventId: 'none' },
      invariants: [
        { id: 'idempotent', kind: 'idempotent_replay', eventKeyField: 'eventId', protectedStateFields: ['balanceCents'] },
        { id: 'auth_guard', kind: 'guard_blocks_mutation', guardCondition: { field: 'authenticated', equals: false }, protectedStateFields: ['balanceCents'] },
      ],
    });

    const h1Auth = await proveCrossFileAuthorityDiff({
      beforeFiles: {
        'src/api/payout.ts': `
          export function POST(ctx: { authenticated: boolean; role: string; tenantId: number }, targetTenantId: number) {
            if (!ctx.authenticated) throw new Error('401');
            if (ctx.tenantId !== targetTenantId) throw new Error('403');
            if (ctx.role !== 'owner') throw new Error('403');
            return stripe.payouts.create({ amount: 100 });
          }
        `,
      },
      afterFiles: {
        'src/api/payout.ts': `
          export function POST(ctx: { authenticated: boolean; role: string; tenantId: number }, targetTenantId: number) {
            if (ctx.tenantId !== targetTenantId || !ctx.authenticated) throw new Error('403');
            if (ctx.role !== 'owner') throw new Error('403');
            return stripe.payouts.create({ amount: 100 });
          }
        `,
      },
    });

    const discountRule = `/**\n * @requires price >= 0 && price <= 100000\n * @requires off >= 0 && off <= 100000\n * @ensures result >= 0\n * @ensures result <= price\n */\nexport function discount(price: number, off: number): number {\n  return price > off ? price - off : 0;\n}\n`;
    const h1UiBackend = await verifyUiAndBackendGate({
      codeFiles: [{ path: 'src/price.ts', before: discountRule, after: discountRule.replace('price > off', 'off < price') }],
      htmlContent: '<!doctype html><html><body style="padding:16px"><button data-shipgate-target="checkout" style="width:200px;height:44px">Checkout</button></body></html>',
    });

    const horizon1Passed = h1State.ok && h1Auth.ok && h1UiBackend.ok;

    // 2. Horizon 2 & Horizon 5: Bootstrap rules into a fresh repo, init signed Wasm packs, run zero-custody CI gate
    const repoDir = join(baseDir, 'repo');
    const keyDir = join(baseDir, 'keys');
    mkdirSync(join(repoDir, 'src/billing'), { recursive: true });
    mkdirSync(join(repoDir, 'src/styles'), { recursive: true });
    writeFileSync(join(repoDir, 'src/styles/app.css'), '.btn { color: #fff; }\n');
    writeFileSync(
      join(repoDir, 'src/billing/fee.ts'),
      'export function netPayoutCents(grossCents: number, feeCents: number): number {\n  return grossCents > feeCents ? grossCents - feeCents : 0;\n}\n',
    );
    git(repoDir, 'init', '-q', '-b', 'main');
    const init = await initShipGateRepo(repoDir, { privateKeyOutDir: keyDir });
    const boot = await bootstrapRepoCriticalRules({ repoRoot: repoDir });
    const locked = await lockBootstrappedRules({ repoRoot: repoDir, candidates: boot.candidates });
    git(repoDir, 'add', '-A');
    git(repoDir, 'commit', '-qm', 'bootstrap critical rules and signed wasm packs');

    git(repoDir, 'checkout', '-q', '-b', 'feat/verified-refactor');
    const lockedFee = readFileSync(join(repoDir, 'src/billing/fee.ts'), 'utf8');
    writeFileSync(
      join(repoDir, 'src/billing/fee.ts'),
      lockedFee.replace('grossCents > feeCents ? grossCents - feeCents : 0', 'Math.max(0, grossCents - feeCents)'),
    );
    git(repoDir, 'commit', '-qam', 'refactor payout math');

    const h2Gate = await runShipGateCiMergeGate({ repoRoot: repoDir, baseRef: 'main', headRef: 'HEAD' });
    const horizon2Passed = h2Gate.ok && h2Gate.wasmHazards.perPackMaxMs < 3;
    const horizon5Passed = boot.skippedGlueCount === 1 && locked.lockedCount === 1;

    // 3. Horizon 3: Verified Compute Arbitrage
    const h3Arb = await runVerifiedComputeArbitrage({
      task: 'Refactor discount safely',
      path: 'src/price.ts',
      beforeSource: discountRule,
      maxFastTries: 2,
      fastModel: async ({ attempt }) => ({
        code:
          attempt === 1
            ? discountRule.replace('price > off ? price - off : 0', 'price - off')
            : discountRule.replace('price > off ? price - off : 0', 'Math.max(0, price - off)'),
        inputTokens: 800,
        outputTokens: 250,
      }),
      frontierModel: async () => ({ code: discountRule, inputTokens: 2000, outputTokens: 600 }),
    });
    const horizon3Passed = h3Arb.ok && h3Arb.resolvedBy === 'fast' && !h3Arb.escalatedToFrontier;

    // 4. Horizon 4: Regulated Ed25519 Compliance Receipt + Offline Audit
    const h4Receipt = issueComplianceProofReceipt({
      repoRoot: repoDir,
      gateReport: h2Gate,
      privateKeyPem: readFileSync(init.privateKeyPath, 'utf8'),
      publicKeyPem: init.publicKeyPem,
      vertical: 'fintech-payments',
    });
    const h4Audit = verifyComplianceProofReceipt(h4Receipt, {
      trustRoot: JSON.parse(readFileSync(init.trustRootPath, 'utf8')),
      repoRoot: repoDir,
    });
    const horizon4Passed = h4Audit.valid && h4Audit.isPinned;

    const horizons = {
      horizon1: { passed: horizon1Passed, statefulTier: h1State.tier, authorityVerdict: h1Auth.verdict, viewportsVerified: h1UiBackend.viewports.length },
      horizon2: { passed: horizon2Passed, verdict: h2Gate.verdict, wasmMaxMs: h2Gate.wasmHazards.perPackMaxMs },
      horizon3: { passed: horizon3Passed, resolvedBy: h3Arb.resolvedBy, fastAttemptsUsed: h3Arb.fastAttemptsUsed, savedUsd: h3Arb.economics.savedUsd },
      horizon4: { passed: horizon4Passed, controls: h4Audit.controls, signerFingerprint: h4Audit.fingerprint },
      horizon5: { passed: horizon5Passed, lockedRules: locked.lockedCount, skippedGlueCount: boot.skippedGlueCount },
    };
    const horizonsPassed = Object.values(horizons).filter((h) => h.passed).length;

    return {
      ok: horizonsPassed === 5,
      horizonsPassed,
      horizons,
    };
  } finally {
    if (ownsDir) {
      rmSync(baseDir, { recursive: true, force: true });
    }
  }
}
