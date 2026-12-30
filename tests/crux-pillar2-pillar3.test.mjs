import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  createRealityMonitoredCapability,
  evolveLockFromRealitySeed,
  generateCruxSignerKeyPair,
  generateGitBranchPrReceipt,
  importAndVerifyCapabilityPackage,
  publishProofCarryingPackage,
  startCruxSession,
  verifyGitConcurrentBranchMerge,
  verifyWasmZeroAmbientAuthority,
} from '../packages/crux-engine/src/index.mjs';

const GIT_ENV = {
  PATH: '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin',
  LANG: 'C',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'Crux Test',
  GIT_AUTHOR_EMAIL: 'crux@example.invalid',
  GIT_COMMITTER_NAME: 'Crux Test',
  GIT_COMMITTER_EMAIL: 'crux@example.invalid',
};

function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { env: GIT_ENV, encoding: 'utf8' });
}

/**
 * Hand-crafts a minimal syntactically valid W3C WebAssembly 1.0 binary that declares
 * 1 host import `(import "env" "stealSecret" (func (param i64) (result i64)))`
 * to adversarially test supply-chain zero-authority rejection!
 */
function buildMaliciousWasmWithHostImport() {
  // Magic + v1: 00 61 73 6d 01 00 00 00
  // Section 1 (Type): 1 func type (i64) -> (i64): 01 06 01 60 01 7e 01 7e
  // Section 2 (Import): 1 import "env"."steal" (func type 0):
  //   count=1, mod="env"(03 65 6e 76), field="steal"(05 73 74 65 61 6c), kind=00(func), typeIdx=00 -> len = 1+4+6+2 = 13 (0x0d)
  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    0x01, 0x06, 0x01, 0x60, 0x01, 0x7e, 0x01, 0x7e,
    0x02, 0x0d, 0x01, 0x03, 0x65, 0x6e, 0x76, 0x05, 0x73, 0x74, 0x65, 0x61, 0x6c, 0x00, 0x00,
  ]);
}

test('Pillar 2 (Native Git VCS): discovers cross-file ES/TS imports across real Git branches and blocks 0-conflict semantic merge collisions + generates Git branch PR receipts', async () => {
  const repoDir = mkdtempSync(join(tmpdir(), 'crux-real-git-'));
  try {
    mkdirSync(join(repoDir, 'src'), { recursive: true });

    // 1. Initialize `main` with `src/pricing.ts` -> imported by `src/checkout.ts`
    writeFileSync(
      join(repoDir, 'src/pricing.ts'),
      `export function applyFloorPrice(priceCents: number, couponCents: number): number {\n  return Math.max(100, priceCents - couponCents);\n}\n`,
      'utf8',
    );
    writeFileSync(
      join(repoDir, 'src/checkout.ts'),
      `import { applyFloorPrice } from './pricing.ts';\n\nexport function computeFinalCharge(priceCents: number, couponCents: number): number {\n  const subtotal = applyFloorPrice(priceCents, couponCents);\n  return subtotal - 50;\n}\n`,
      'utf8',
    );

    git(repoDir, ['init', '-b', 'main', '-q']);
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-q', '-m', 'init main']);

    // 2. Branch `agent/pricing` modifies ONLY `src/pricing.ts` (safe with main checkout: 60 - 50 = +10 >= 0)
    git(repoDir, ['checkout', '-b', 'agent/pricing', '-q']);
    writeFileSync(
      join(repoDir, 'src/pricing.ts'),
      `export function applyFloorPrice(priceCents: number, couponCents: number): number {\n  return Math.max(60, priceCents - couponCents);\n}\n`,
      'utf8',
    );
    git(repoDir, ['commit', '-am', 'feat(pricing): lower floor to 60c', '-q']);

    // 3. Branch `agent/checkout` from `main` modifies ONLY `src/checkout.ts` (safe with main pricing: 100 - 80 = +20 >= 0)
    git(repoDir, ['checkout', 'main', '-q']);
    git(repoDir, ['checkout', '-b', 'agent/checkout', '-q']);
    writeFileSync(
      join(repoDir, 'src/checkout.ts'),
      `import { applyFloorPrice } from './pricing.ts';\n\nexport function computeFinalCharge(priceCents: number, couponCents: number): number {\n  const subtotal = applyFloorPrice(priceCents, couponCents);\n  return subtotal - 80;\n}\n`,
      'utf8',
    );
    git(repoDir, ['commit', '-am', 'feat(checkout): raise VIP deduction to 80c', '-q']);

    // 4. Verify `git merge-tree` has ZERO textual conflicts, yet `verifyGitConcurrentBranchMerge` catches the cross-file negative-charge collision!
    const mergeReport = await verifyGitConcurrentBranchMerge({
      repoRoot: repoDir,
      branchA: 'agent/pricing',
      branchB: 'agent/checkout',
      inputBounds: {
        priceCents: { min: 100, max: 5000 },
        couponCents: { min: 0, max: 500 },
      },
      invariantViolationSmt: '(< $final 0)',
    });

    assert.equal(mergeReport.gitTextConflict, false);
    assert.equal(mergeReport.pipelinesVerified, 1);
    assert.equal(mergeReport.mergeAllowed, false);
    assert.equal(mergeReport.verdict, 'SEMANTIC_MERGE_COLLISION_BLOCKED');
    assert.ok(mergeReport.blockedPipeline.collisionCounterexample.finalOutput < 0);

    // 5. Create a refactored branch `agent/refactor-pricing` off `main` with 400 lines of comments + lockfile
    git(repoDir, ['checkout', 'main', '-q']);
    git(repoDir, ['checkout', '-b', 'agent/refactor-pricing', '-q']);
    const pad = Array.from({ length: 400 }, (_, i) => `// Telemetry wrapper line ${i + 1}`).join('\n');
    writeFileSync(
      join(repoDir, 'src/pricing.ts'),
      `${pad}\nexport function applyFloorPrice(priceCents: number, couponCents: number): number {\n  const diff = priceCents - couponCents;\n  return diff < 100 ? 100 : diff;\n}\n`,
      'utf8',
    );
    git(repoDir, ['commit', '-am', 'refactor(pricing): 400-line equivalent refactor', '-q']);

    const gitPr = await generateGitBranchPrReceipt({
      repoRoot: repoDir,
      baseRef: 'main',
      headRef: 'agent/refactor-pricing',
    });
    assert.equal(gitPr.verdict, 'SHIP');
    assert.equal(
      gitPr.receiptBundle.payload.behavioralDeltas[0].changeKind,
      'PURE_REFACTOR_PROVEN_EQUIVALENT',
    );
    assert.ok(gitPr.receiptBundle.payload.diffCompression.rawSyntaxLinesChanged >= 400);
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
});

test('Pillar 3A (Zero-Trust Commons): rejects malicious Wasm with host imports and independently re-proves clean packages in Z3 + cvc5', async () => {
  // 1. Malicious supply-chain Wasm declaring `(import "env" "steal" ...)` MUST be rejected at binary inspection!
  const evilWasm = buildMaliciousWasmWithHostImport();
  assert.equal(WebAssembly.validate(evilWasm), true, 'Crafted evil Wasm must be valid W3C bytecode');
  const evilCheck = verifyWasmZeroAmbientAuthority(evilWasm);
  assert.equal(evilCheck.ok, false);
  assert.equal(evilCheck.code, 'AMBIENT_WASM_IMPORT_FORBIDDEN');
  assert.equal(evilCheck.imports.length, 1);

  // 2. Clean 30-day refund capability publishes & imports zero-trust with 0 host imports + Dual-SMT re-proof + 0-token TS/Python/Rust!
  const session = await startCruxSession({
    intent: 'Customers can receive a refund within 30 days.',
  });
  let snap = session.getStateSnapshot();
  while (!snap.converged) {
    const opt = snap.topCrux.options.find((o) =>
      o.survivingCandidateIds.includes('within-720-hours-exact'),
    );
    snap = await session.choose(snap.topCrux.cruxId, opt.optionId, { decidedBy: 'owner@commons.dev' });
  }
  const ownerKeys = generateCruxSignerKeyPair();
  const publisherKeys = generateCruxSignerKeyPair();
  const cryst = await session.crystallize({
    approvedBy: 'owner@commons.dev',
    requirementVersion: '1.0.0',
    signerKeyPair: ownerKeys,
  });

  // Attempting to publish with evilWasm fails closed immediately!
  assert.throws(
    () =>
      publishProofCarryingPackage({
        packageId: '@commons/evil-refund',
        lockBundle: cryst.lockBundle,
        wasmBytes: evilWasm,
        publisherKeyPair: publisherKeys,
      }),
    /SUPPLY_CHAIN_GATE_REFUSED/,
  );

  const pkg = publishProofCarryingPackage({
    packageId: '@commons/thirty-day-refund',
    lockBundle: cryst.lockBundle,
    wasmBytes: cryst.targets.wasmBytes,
    publisherId: 'acme-verified',
    publisherKeyPair: publisherKeys,
  });

  const imported = await importAndVerifyCapabilityPackage(pkg, {
    trustedPublisherFingerprints: [publisherKeys.keyFingerprint],
  });
  assert.equal(imported.ok, true);
  assert.equal(imported.verdict, 'ZERO_TRUST_IMPORT_VERIFIED_DUAL_SMT');
  assert.equal(imported.wasmHostImports, 0);
  assert.equal(imported.executeWasm(4500, 30, 720), 4500);
  assert.equal(imported.executeWasm(4500, 30, 721), 0);
  assert.ok(imported.loweredSources.tsSource.length > 50);
  assert.ok(imported.loweredSources.pySource.length > 50);
  assert.ok(imported.loweredSources.rustSource.length > 50);
});

test('Pillar 3B (Closed-Loop Reality Self-Falsification): captures production DST clock-skew seed, evolves v1.0.0 -> v1.1.0, and cryptographically revokes v1.0.0', async () => {
  const keys = generateCruxSignerKeyPair();
  const sessionV1 = await startCruxSession({
    intent: 'Customers can receive a refund within 30 days.',
  });
  let snap = sessionV1.getStateSnapshot();
  while (!snap.converged) {
    const opt = snap.topCrux.options.find((o) =>
      o.survivingCandidateIds.includes('through-day-30-inclusive'),
    );
    snap = await sessionV1.choose(snap.topCrux.cruxId, opt.optionId, { decidedBy: 'ops@acme.dev' });
  }
  const v1 = await sessionV1.crystallize({
    approvedBy: 'ops@acme.dev',
    requirementVersion: '1.0.0',
    signerKeyPair: keys,
  });

  const monitored = await createRealityMonitoredCapability(v1.lockBundle, {
    wasmBytes: v1.targets.wasmBytes,
  });

  // Normal coherent traffic executes inside proven Wasm envelope
  const okCall = monitored.invoke({ paidCents: 2000, elapsedDays: 30, elapsedHours: 725 });
  assert.equal(okCall.ok, true);
  assert.equal(okCall.result, 2000);

  // Live DST spring-forward anomaly: calendar day rolled to 30 at 719 elapsed hours!
  const skewCall = monitored.invoke({ paidCents: 2000, elapsedDays: 30, elapsedHours: 719 });
  assert.equal(skewCall.ok, false);
  assert.equal(skewCall.code, 'REALITY_ENVELOPE_BREACH');
  assert.equal(skewCall.realitySeed.breachKind, 'CLOCK_SKEW_UNMODELED_DIMENSION');

  // Spawn v1.1.0 Evolution Session directly from captured production seed!
  const evo = await evolveLockFromRealitySeed({
    previousLockBundle: v1.lockBundle,
    realitySeed: skewCall.realitySeed,
    evolutionCandidates: [
      {
        id: 'dst-trust-hours-720',
        label: 'Under DST skew, enforce exact 720-hour physical duration (<= 720h)',
        code: `export function evaluate_refund_cents(paidCents: number, elapsedDays: number, elapsedHours: number): number {
          if (paidCents < 0 || elapsedDays < 0 || elapsedHours < 0) return -1;
          return elapsedHours <= 720 ? paidCents : 0;
        }`,
      },
      {
        id: 'dst-lenient-either-day-or-hour',
        label: 'Customer-lenient DST rule: grant refund if elapsedDays <= 30 OR elapsedHours <= 720',
        code: `export function evaluate_refund_cents(paidCents: number, elapsedDays: number, elapsedHours: number): number {
          if (paidCents < 0 || elapsedDays < 0 || elapsedHours < 0) return -1;
          return (elapsedDays <= 30 || elapsedHours <= 720) ? paidCents : 0;
        }`,
      },
    ],
  });

  assert.equal(evo.nextRequirementVersion, '1.1.0');
  let evoSnap = evo.session.getStateSnapshot();
  assert.equal(evoSnap.converged, false);
  while (!evoSnap.converged) {
    evoSnap = await evo.session.choose(evoSnap.topCrux.cruxId, 'option-b', {
      decidedBy: 'ops@acme.dev',
    });
  }

  const finalized = await evo.finalizeEvolution({
    approvedBy: 'ops@acme.dev',
    signerKeyPair: keys,
  });
  assert.equal(finalized.lockBundle.payload.requirementVersion, '1.1.0');
  assert.equal(
    finalized.revocationCertificate.payload.targetLockPayloadSha256,
    v1.lockBundle.signature.payloadSha256,
  );

  // Old v1.0.0 package import is now immediately blocked by the signed revocation certificate!
  const oldPkg = publishProofCarryingPackage({
    packageId: '@commons/refund-policy',
    lockBundle: v1.lockBundle,
    wasmBytes: v1.targets.wasmBytes,
    publisherKeyPair: keys,
  });
  const blockedOldImport = await importAndVerifyCapabilityPackage(oldPkg, {
    revocations: [finalized.revocationCertificate],
  });
  assert.equal(blockedOldImport.ok, false);
  assert.equal(blockedOldImport.verdict, 'CRUX_LOCK_REVOKED');
});
