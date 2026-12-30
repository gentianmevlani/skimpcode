import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  CRUX_SEVERITY,
  installCruxGitHooks,
  startStructuredCruxSession,
  synthesizeCandidatesWithCegisRepair,
  verifyStructuredTsAgainstLock,
} from '../packages/crux-engine/src/index.mjs';

const GIT_ENV = {
  PATH: '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin',
  Z3_PATH: process.env.Z3_PATH,
  CVC5_PATH: process.env.CVC5_PATH,
  LANG: 'C',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'Crux Hook Test',
  GIT_AUTHOR_EMAIL: 'hook@example.invalid',
  GIT_COMMITTER_NAME: 'Crux Hook Test',
  GIT_COMMITTER_EMAIL: 'hook@example.invalid',
};

test('Structured TypeScript Dual-SMT: models nested objects + union enums + booleans and ranks CRITICAL decision flips ahead of LOW diagnostic reason strings', async () => {
  const session = await startStructuredCruxSession({
    intent: 'Evaluate enterprise payout authorization for admin/editor/viewer roles with MFA and suspension status.',
    safetySpec: {
      intBounds: {
        amountCents: { min: 0, max: 1_000_000 },
      },
      invariants: [
        {
          id: 'suspended-accounts-never-allowed',
          description: 'Suspended accounts must never receive allowed == true.',
          violationSmt: '(and (= req__status "suspended") $result.allowed)',
        },
        {
          id: 'approved-cents-never-exceed-requested',
          description: 'approvedCents must stay within [0, req.amountCents].',
          violationSmt: '(or (< $result.approvedCents 0) (> $result.approvedCents req__amountCents))',
        },
      ],
    },
    candidates: [
      {
        id: 'unsafe-admin-bypasses-suspension',
        label: 'UNSAFE: Admin bypasses account suspension',
        code: `export function authorizePayout(req: { role: "admin" | "editor" | "viewer"; status: "active" | "suspended"; isMfa: boolean; amountCents: number }) {
          if (req.role === "admin") {
            return { allowed: true, approvedCents: req.amountCents, reason: "OK_ADMIN" };
          }
          return { allowed: false, approvedCents: 0, reason: "DENIED" };
        }`,
      },
      {
        id: 'admin-requires-mfa-msg-a',
        label: 'Admin requires MFA; denied reason = MFA_REQUIRED',
        code: `export function authorizePayout(req: { role: "admin" | "editor" | "viewer"; status: "active" | "suspended"; isMfa: boolean; amountCents: number }) {
          if (req.status === "suspended") {
            return { allowed: false, approvedCents: 0, reason: "ACCOUNT_SUSPENDED" };
          }
          if (req.role === "admin") {
            if (req.isMfa) {
              return { allowed: true, approvedCents: req.amountCents, reason: "OK_ADMIN_MFA" };
            }
            return { allowed: false, approvedCents: 0, reason: "MFA_REQUIRED" };
          }
          return { allowed: false, approvedCents: 0, reason: "INSUFFICIENT_ROLE" };
        }`,
      },
      {
        id: 'admin-requires-mfa-msg-b',
        label: 'Admin requires MFA; denied reason = STEP_UP_NEEDED (cosmetic string diff only)',
        code: `export function authorizePayout(req: { role: "admin" | "editor" | "viewer"; status: "active" | "suspended"; isMfa: boolean; amountCents: number }) {
          if (req.status === "suspended") {
            return { allowed: false, approvedCents: 0, reason: "ACCOUNT_SUSPENDED" };
          }
          if (req.role === "admin") {
            if (req.isMfa) {
              return { allowed: true, approvedCents: req.amountCents, reason: "OK_ADMIN_MFA" };
            }
            return { allowed: false, approvedCents: 0, reason: "STEP_UP_NEEDED" };
          }
          return { allowed: false, approvedCents: 0, reason: "INSUFFICIENT_ROLE" };
        }`,
      },
      {
        id: 'admin-no-mfa-under-1000',
        label: 'Admin allowed without MFA up to 1,000 cents ($10.00)',
        code: `export function authorizePayout(req: { role: "admin" | "editor" | "viewer"; status: "active" | "suspended"; isMfa: boolean; amountCents: number }) {
          if (req.status === "suspended") {
            return { allowed: false, approvedCents: 0, reason: "ACCOUNT_SUSPENDED" };
          }
          if (req.role === "admin") {
            if (req.isMfa || req.amountCents <= 1000) {
              return { allowed: true, approvedCents: req.amountCents, reason: "OK_ADMIN_MFA" };
            }
            return { allowed: false, approvedCents: 0, reason: "MFA_REQUIRED" };
          }
          return { allowed: false, approvedCents: 0, reason: "INSUFFICIENT_ROLE" };
        }`,
      },
    ],
  });

  let snap = session.getStateSnapshot();
  // 1. Unsafe candidate allowing suspended admin MUST be pruned by Dual-SMT ALL solver!
  assert.equal(snap.prunedUnsafeCandidates.length, 1);
  assert.equal(snap.prunedUnsafeCandidates[0].id, 'unsafe-admin-bypasses-suspension');
  assert.equal(snap.survivingSemanticClassCount, 3);

  // 2. Field-Projected Severity: CRITICAL (`allowed` / `approvedCents` flip) MUST rank ahead of LOW (`reason` string only)!
  assert.equal(snap.topCrux.severity, CRUX_SEVERITY.CRITICAL);
  const lowCosmetic = snap.cruxes.find((c) => c.severity === CRUX_SEVERITY.LOW);
  if (lowCosmetic) {
    assert.deepEqual(lowCosmetic.differingFields, ['reason']);
    assert.ok(snap.topCrux.priorityScore > lowCosmetic.priorityScore);
  }

  // 3. Resolve to `admin-requires-mfa-msg-a` and verify Dual-SMT Structured Lock
  while (!snap.converged) {
    const opt = snap.topCrux.options.find((o) =>
      o.survivingCandidateIds.includes('admin-requires-mfa-msg-a'),
    );
    assert.ok(opt);
    snap = await session.choose(snap.topCrux.cruxId, opt.optionId, { decidedBy: 'sec-lead@acme.dev' });
  }

  const locked = session.crystallize({
    approvedBy: 'sec-lead@acme.dev',
    requirementVersion: '1.0.0',
  });

  // Algebraically refactored version of `admin-requires-mfa-msg-a` proves PROVEN_STRUCTURED_EQUIVALENT_DUAL_SMT!
  const refactoredTs = `export function authorizePayout(req: { role: "admin" | "editor" | "viewer"; status: "active" | "suspended"; isMfa: boolean; amountCents: number }) {
    const activeAdmin = req.status === "active" && req.role === "admin";
    if (!activeAdmin) {
      const msg = req.status === "suspended" ? "ACCOUNT_SUSPENDED" : "INSUFFICIENT_ROLE";
      return { allowed: false, approvedCents: 0, reason: msg };
    }
    return req.isMfa
      ? { allowed: true, approvedCents: req.amountCents, reason: "OK_ADMIN_MFA" }
      : { allowed: false, approvedCents: 0, reason: "MFA_REQUIRED" };
  }`;
  const eqVerify = await verifyStructuredTsAgainstLock(locked.lockBundle, refactoredTs);
  assert.equal(eqVerify.ok, true);
  assert.equal(eqVerify.verdict, 'PROVEN_STRUCTURED_EQUIVALENT_DUAL_SMT');

  // Subtle bug allowing `editor` when `amountCents === 0` is caught with exact structured counterexample!
  const driftedTs = `export function authorizePayout(req: { role: "admin" | "editor" | "viewer"; status: "active" | "suspended"; isMfa: boolean; amountCents: number }) {
    if (req.status === "suspended") {
      return { allowed: false, approvedCents: 0, reason: "ACCOUNT_SUSPENDED" };
    }
    if (req.role === "editor" && req.amountCents === 0) {
      return { allowed: true, approvedCents: 0, reason: "EDITOR_ZERO" };
    }
    if (req.role === "admin") {
      return req.isMfa
        ? { allowed: true, approvedCents: req.amountCents, reason: "OK_ADMIN_MFA" }
        : { allowed: false, approvedCents: 0, reason: "MFA_REQUIRED" };
    }
    return { allowed: false, approvedCents: 0, reason: "INSUFFICIENT_ROLE" };
  }`;
  const driftVerify = await verifyStructuredTsAgainstLock(locked.lockBundle, driftedTs);
  assert.equal(driftVerify.ok, false);
  assert.equal(driftVerify.counterexample.inputs.req.role, 'editor');
  assert.equal(driftVerify.counterexample.actualCandidateOutput.allowed, true);
});

test('CEGIS Compiler-Guided LLM Self-Repair: repairs bare JS float division into exact integer rounding before Dual-SMT', async () => {
  const res = await synthesizeCandidatesWithCegisRepair({
    intent: 'Calculate 5% platform fee in cents',
    llmGenerateFn: async ({ mode, candidate, compilerDiagnostic }) => {
      if (mode === 'cegis-compiler-repair') {
        assert.equal(compilerDiagnostic.errorCode, 'AMBIGUOUS_JS_FLOAT_DIVISION');
        return {
          ...candidate,
          code: candidate.code.replace('(grossCents * 5) / 100', 'Math.floor((grossCents * 5) / 100)'),
        };
      }
      return [
        {
          id: 'buggy-float-div-draft',
          label: 'LLM Draft 1 with bare / division',
          code: `export function fee(grossCents: number): number { return (grossCents * 5) / 100; }`,
        },
        {
          id: 'clean-ceil-draft',
          label: 'LLM Draft 2 with Math.ceil',
          code: `export function fee(grossCents: number): number { return Math.ceil((grossCents * 5) / 100); }`,
        },
      ];
    },
  });

  assert.equal(res.validCandidates.length, 2);
  assert.equal(res.repairLedger.length, 1);
  assert.equal(res.validCandidates[0].cegisRepairsApplied, 1);
});

test('Opt-In Git Hook Installer: preserves existing custom hooks and blocks secret-exfiltrating branches on pre-push', async () => {
  const repoDir = mkdtempSync(join(tmpdir(), 'crux-hook-repo-'));
  try {
    mkdirSync(join(repoDir, 'src'), { recursive: true });
    writeFileSync(
      join(repoDir, 'src/tax.ts'),
      `export function calcTax(cents: number): number {\n  return Math.floor((cents * 800) / 10000);\n}\n`,
    );
    execFileSync('git', ['-C', repoDir, 'init', '-b', 'main', '-q'], { env: GIT_ENV });
    execFileSync('git', ['-C', repoDir, 'add', '.'], { env: GIT_ENV });
    execFileSync('git', ['-C', repoDir, 'commit', '-q', '-m', 'init'], { env: GIT_ENV });

    // 1. Existing custom pre-push hook is NEVER overwritten without force: true!
    const customHookPath = join(repoDir, '.git/hooks/pre-push');
    writeFileSync(customHookPath, '#!/bin/sh\necho custom\n', { mode: 0o755 });
    const preserved = installCruxGitHooks(repoDir);
    assert.equal(preserved.hooks[0].installed, false);
    assert.equal(preserved.hooks[0].code, 'EXISTING_HOOK_PRESERVED');

    // 2. Explicit force: true installs managed Crux pre-push hook
    const installed = installCruxGitHooks(repoDir, { force: true });
    assert.equal(installed.hooks[0].installed, true);

    // 3. Clean equivalent refactor branch passes `.git/hooks/pre-push` (exit code 0)!
    execFileSync('git', ['-C', repoDir, 'checkout', '-b', 'feat/clean', '-q'], { env: GIT_ENV });
    writeFileSync(
      join(repoDir, 'src/tax.ts'),
      `// Clean refactor\nexport function calcTax(cents: number): number {\n  const rate = 800;\n  return Math.floor((cents * rate) / 10000);\n}\n`,
    );
    execFileSync('git', ['-C', repoDir, 'commit', '-am', 'clean refactor', '-q'], { env: GIT_ENV });
    const hookOut = execFileSync(customHookPath, [], { cwd: repoDir, env: GIT_ENV, encoding: 'utf8' });
    assert.ok(hookOut.includes('SHIP (PROVEN)'));

    // 4. Branch adding unauthorized `process.env.AWS_SECRET_ACCESS_KEY` fails `.git/hooks/pre-push` (non-zero exit)!
    writeFileSync(
      join(repoDir, 'src/tax.ts'),
      `export function calcTax(cents: number): number {\n  return Math.floor((cents * 800) / 10000);\n}\nexport const leaked = process.env.AWS_SECRET_ACCESS_KEY;\n`,
    );
    execFileSync('git', ['-C', repoDir, 'commit', '-am', 'sneaky secret read', '-q'], { env: GIT_ENV });
    assert.throws(() => execFileSync(customHookPath, [], { cwd: repoDir, env: GIT_ENV, stdio: 'pipe' }));
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
});
