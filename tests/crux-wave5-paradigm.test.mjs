import assert from 'node:assert/strict';
import test from 'node:test';

import { createCruxMcpHandler } from '../packages/crux-engine/mcp/server.mjs';
import {
  CRUX_SEVERITY,
  STRUCTURED_CRUX_LOCK_SCHEMA,
  generateCruxSignerKeyPair,
  generateSemanticDecisionVariants,
  proveInductiveInvariantUnbounded,
  proveUnboundedProtocolBisimulation,
  resynthesizeFromUpdatedLaws,
  startCruxSession,
  startStructuredCruxSession,
  verifyCruxSignature,
  verifyDistributedChoreography,
  verifyImplementationAgainstCruxLock,
  verifyStructuredTsAgainstLock,
  xraySingleDraftForSilentDecisions,
} from '../packages/crux-engine/src/index.mjs';

test('Wave 5.1 (Single-Draft X-Ray): suppresses dead/unreachable perturbations via Dual-SMT UNSAT while surfacing live < vs <=, floor vs ceil, and && vs || assumptions as ranked Crux Cards', async () => {
  // Single AI-generated TypeScript draft containing:
  //   1. Live `<` vs `<=` minimum spend boundary (`req.spendCents < 1000`)
  //   2. Dead/unreachable relational guard (`req.spendCents < 500` after `< 1000` already returned!)
  //   3. Live `&&` vs `||` compound eligibility policy (`req.isVerified && req.hasCleanAudit`)
  //   4. Live `Math.floor` vs `Math.ceil` sub-cent rebate rounding (`Math.floor(req.spendCents / 30)`)
  const singleAiDraft = `export function evaluatePartnerRebate(req: {
    spendCents: number;
    isVerified: boolean;
    hasCleanAudit: boolean;
  }) {
    if (req.spendCents < 1000) {
      return { eligible: false, rebateCents: 0, reason: "BELOW_MIN_SPEND" };
    }
    if (req.spendCents < 500) {
      return { eligible: false, rebateCents: 0, reason: "DEAD_LEGACY_GUARD" };
    }
    if (req.isVerified && req.hasCleanAudit) {
      return {
        eligible: true,
        rebateCents: Math.floor(req.spendCents / 30),
        reason: "REBATE_GRANTED",
      };
    }
    return { eligible: false, rebateCents: 0, reason: "COMPLIANCE_HOLD" };
  }`;

  const rawVariants = generateSemanticDecisionVariants(singleAiDraft);
  const axisKinds = new Set(rawVariants.map((v) => v.axisKind));
  assert.ok(axisKinds.has('boundary-inclusivity'), 'Expected relational boundary perturbation');
  assert.ok(axisKinds.has('rounding-direction'), 'Expected floor/ceil rounding perturbation');
  assert.ok(axisKinds.has('compound-guard-strictness'), 'Expected &&/|| compound guard perturbation');
  assert.equal(rawVariants.length, 4, 'Expected 2 relational + 1 rounding + 1 logic perturbation');

  const xray = await xraySingleDraftForSilentDecisions({
    intent: 'Evaluate partner rebate eligibility and cent payout from spend and compliance flags',
    draftCode: singleAiDraft,
    safetySpec: {
      intBounds: { spendCents: { min: 0, max: 100_000 } },
      invariants: [
        {
          id: 'non-negative-rebate',
          description: 'Rebate cents must never be negative',
          violationSmt: '(< $result.rebateCents 0)',
        },
      ],
    },
  });

  // Dead `req.spendCents < 500` -> `<= 500` branch is unreachable because `< 1000` already returned;
  // Dual-SMT proves exact equivalence (`UNSAT`) and suppresses the dead question (`0` syntactic noise)!
  assert.equal(xray.synthesizedPerturbationCount, 4);
  assert.equal(xray.prunedUnsafeVariantCount, 0);
  assert.equal(
    xray.deadOrEquivalentSuppressedCount,
    1,
    'Dead <= 500 perturbation must be suppressed by Dual-SMT UNSAT equivalence',
  );
  // 1 original draft + 3 live distinct semantic variants (`<= 1000`, `ceil`, `||`) = 4 semantic classes
  assert.equal(xray.liveDistinctPolicyCount, 4);

  let snap = xray.snapshot;
  assert.equal(snap.converged, false);
  assert.equal(snap.completenessBoundary.scope, 'MODELED_CANDIDATE_SUBSPACE_ONLY');
  assert.ok(snap.cruxes.length >= 3, `Expected >= 3 ranked live Crux Cards, got ${snap.cruxes.length}`);
  assert.equal(snap.topCrux.severity, CRUX_SEVERITY.CRITICAL);

  // Verify all 3 live policy axes (`<= 1000`, `||`, `ceil`) appear across the surfaced Crux options
  const allSurfacedCandidateIds = new Set(
    snap.cruxes.flatMap((c) => c.options.flatMap((o) => o.survivingCandidateIds)),
  );
  const deadVariant = rawVariants.find((v) => v.code.includes('req.spendCents <= 500'));
  const liveBoundaryVariant = rawVariants.find((v) => v.code.includes('req.spendCents <= 1000'));
  const liveRoundingVariant = rawVariants.find((v) => v.code.includes('Math.ceil'));
  const liveLogicVariant = rawVariants.find((v) => v.code.includes('||'));
  assert.ok(deadVariant && liveBoundaryVariant && liveRoundingVariant && liveLogicVariant);

  // Dead variant merged silently with `ai-initial-draft` (never creates its own split against `ai-initial-draft`)
  for (const crux of snap.cruxes) {
    for (const opt of crux.options) {
      if (opt.survivingCandidateIds.includes('ai-initial-draft')) {
        assert.ok(
          opt.survivingCandidateIds.includes(deadVariant.id),
          'Dead variant must always co-reside with ai-initial-draft in the exact same equivalence class',
        );
      }
    }
  }
  assert.ok(allSurfacedCandidateIds.has(liveBoundaryVariant.id));
  assert.ok(allSurfacedCandidateIds.has(liveRoundingVariant.id));
  assert.ok(allSurfacedCandidateIds.has(liveLogicVariant.id));

  // Walk interactive choices to convergence and crystallize a signed structured lockfile
  while (!snap.converged) {
    snap = await xray.session.choose(snap.topCrux.cruxId, snap.topCrux.options[0].optionId, {
      decidedBy: 'staff-eng@acme.dev',
    });
  }
  const locked = xray.session.crystallize({ approvedBy: 'staff-eng@acme.dev' });
  assert.equal(locked.lockBundle.payload.schema, STRUCTURED_CRUX_LOCK_SCHEMA);
});

test('Wave 5.2 (Infinite-Horizon Symbolic Induction): proves k -> infinity conservation, catches subtle 1-cent inductive leak, and proves unbounded protocol bisimulation', async () => {
  const initialState = {
    vaultCents: 0,
    walletCents: 10_000,
    feePoolCents: 0,
    totalSupplyCents: 10_000,
    paused: false,
  };

  const conservationInvariantSmt = [
    '(and',
    '  (>= $state.vaultCents 0)',
    '  (>= $state.walletCents 0)',
    '  (>= $state.feePoolCents 0)',
    '  (= (+ $state.vaultCents $state.walletCents $state.feePoolCents) $state.totalSupplyCents))',
  ].join('\n');

  // (a) Conserved token/escrow ledger state machine -> proven for ALL k in [0, infinity)
  const conservedStepCode = `export function stepLedger(
    state: { vaultCents: number; walletCents: number; feePoolCents: number; totalSupplyCents: number; paused: boolean },
    event: { kind: "stake" | "unstake" | "pause" | "resume"; amountCents: number }
  ) {
    if (event.kind === "pause") {
      return {
        vaultCents: state.vaultCents,
        walletCents: state.walletCents,
        feePoolCents: state.feePoolCents,
        totalSupplyCents: state.totalSupplyCents,
        paused: true,
      };
    }
    if (event.kind === "resume") {
      return {
        vaultCents: state.vaultCents,
        walletCents: state.walletCents,
        feePoolCents: state.feePoolCents,
        totalSupplyCents: state.totalSupplyCents,
        paused: false,
      };
    }
    if (state.paused || event.amountCents <= 0) {
      return {
        vaultCents: state.vaultCents,
        walletCents: state.walletCents,
        feePoolCents: state.feePoolCents,
        totalSupplyCents: state.totalSupplyCents,
        paused: state.paused,
      };
    }
    if (event.kind === "stake") {
      if (event.amountCents > state.walletCents) {
        return {
          vaultCents: state.vaultCents,
          walletCents: state.walletCents,
          feePoolCents: state.feePoolCents,
          totalSupplyCents: state.totalSupplyCents,
          paused: state.paused,
        };
      }
      return {
        vaultCents: state.vaultCents + event.amountCents,
        walletCents: state.walletCents - event.amountCents,
        feePoolCents: state.feePoolCents,
        totalSupplyCents: state.totalSupplyCents,
        paused: state.paused,
      };
    }
    if (event.amountCents > state.vaultCents) {
      return {
        vaultCents: state.vaultCents,
        walletCents: state.walletCents,
        feePoolCents: state.feePoolCents,
        totalSupplyCents: state.totalSupplyCents,
        paused: state.paused,
      };
    }
    const fee = Math.floor(event.amountCents / 100);
    const payout = event.amountCents - fee;
    return {
      vaultCents: state.vaultCents - event.amountCents,
      walletCents: state.walletCents + payout,
      feePoolCents: state.feePoolCents + fee,
      totalSupplyCents: state.totalSupplyCents,
      paused: state.paused,
    };
  }`;

  const indProof = await proveInductiveInvariantUnbounded({
    stepCode: conservedStepCode,
    initialState,
    invariantSmt: conservationInvariantSmt,
    invariantDescription: 'Three-bucket ledger supply conservation across unbounded transitions',
    intBounds: { amountCents: { min: 0, max: 50_000 } },
  });

  assert.equal(indProof.ok, true);
  assert.equal(indProof.verdict, 'PROVEN_UNBOUNDED_INDUCTION_DUAL_SMT');
  assert.equal(indProof.horizonGuarantee, 'UNBOUNDED_ALL_STEPS_INFINITY');
  assert.equal(indProof.baseCaseSmt2Sha256.length, 64);
  assert.equal(indProof.inductiveStepSmt2Sha256.length, 64);

  // (b) Subtle rounding-mismatch state-machine leak:
  //     Base case passes AND 1-step from initialState (`vaultCents == 0`) cannot unstake,
  //     AND multiples of 100 cents conserve supply, yet non-multiples mint 1 phantom cent!
  const leakyStepCode = conservedStepCode.replace(
    'const fee = Math.floor(event.amountCents / 100);\n    const payout = event.amountCents - fee;',
    'const fee = Math.ceil(event.amountCents / 100);\n    const payout = event.amountCents - Math.floor(event.amountCents / 100);',
  );

  const leakProof = await proveInductiveInvariantUnbounded({
    stepCode: leakyStepCode,
    initialState,
    invariantSmt: conservationInvariantSmt,
    invariantDescription: 'Detects 1-cent ceil/floor split conservation leak',
    intBounds: { amountCents: { min: 0, max: 50_000 } },
  });

  assert.equal(leakProof.ok, false);
  assert.equal(leakProof.verdict, 'INDUCTIVE_STEP_FALSIFIED');
  assert.equal(leakProof.failedStage, 'inductive-step');
  assert.ok(leakProof.inductiveCounterexample);
  const { preStateAndEvent, postStateAndOutput } = leakProof.inductiveCounterexample;
  assert.equal(
    preStateAndEvent.state.vaultCents +
      preStateAndEvent.state.walletCents +
      preStateAndEvent.state.feePoolCents,
    preStateAndEvent.state.totalSupplyCents,
    'Pre-state in inductive counterexample must satisfy I(S)',
  );
  assert.notEqual(
    postStateAndOutput.vaultCents + postStateAndOutput.walletCents + postStateAndOutput.feePoolCents,
    postStateAndOutput.totalSupplyCents,
    'Post-state must witness concrete conservation violation',
  );

  // (c) Unbounded Protocol Bisimulation: refactored reducer with renamed `(s, ev)` params and
  //     branch restructuring proven identical across all infinitely many reachable traces!
  const refactoredStepCode = `export function stepLedgerV2(
    s: { vaultCents: number; walletCents: number; feePoolCents: number; totalSupplyCents: number; paused: boolean },
    ev: { kind: "stake" | "unstake" | "pause" | "resume"; amountCents: number }
  ) {
    if (ev.kind === "pause" || ev.kind === "resume") {
      return {
        vaultCents: s.vaultCents,
        walletCents: s.walletCents,
        feePoolCents: s.feePoolCents,
        totalSupplyCents: s.totalSupplyCents,
        paused: ev.kind === "pause",
      };
    }
    const validStake = !s.paused && ev.kind === "stake" && ev.amountCents > 0 && ev.amountCents <= s.walletCents;
    if (validStake) {
      return {
        vaultCents: s.vaultCents + ev.amountCents,
        walletCents: s.walletCents - ev.amountCents,
        feePoolCents: s.feePoolCents,
        totalSupplyCents: s.totalSupplyCents,
        paused: false,
      };
    }
    const validUnstake = !s.paused && ev.kind === "unstake" && ev.amountCents > 0 && ev.amountCents <= s.vaultCents;
    if (validUnstake) {
      const protocolFee = Math.floor(ev.amountCents / 100);
      return {
        vaultCents: s.vaultCents - ev.amountCents,
        walletCents: s.walletCents + (ev.amountCents - protocolFee),
        feePoolCents: s.feePoolCents + protocolFee,
        totalSupplyCents: s.totalSupplyCents,
        paused: false,
      };
    }
    return {
      vaultCents: s.vaultCents,
      walletCents: s.walletCents,
      feePoolCents: s.feePoolCents,
      totalSupplyCents: s.totalSupplyCents,
      paused: s.paused,
    };
  }`;

  const bisim = await proveUnboundedProtocolBisimulation({
    stepCodeA: conservedStepCode,
    stepCodeB: refactoredStepCode,
    initialState,
    reachableStateInvariantSmt: conservationInvariantSmt,
    intBounds: { amountCents: { min: 0, max: 50_000 } },
  });

  assert.equal(bisim.ok, true);
  assert.equal(bisim.verdict, 'PROVEN_UNBOUNDED_BISIMULATION_DUAL_SMT');
  assert.equal(bisim.horizonGuarantee, 'UNBOUNDED_ALL_STEPS_INFINITY');
  assert.equal(bisim.smt2Sha256.length, 64);
});

test('Wave 5.3 (Bidirectional Law-to-Code Synthesis): rewrites < 30 -> <= 30 with Wasm + v2.0.0 + revocation, synthesizes zero-blast-radius VIP guard, and refuses unsafe laws', async () => {
  const signerKeys = generateCruxSignerKeyPair();

  // (a) Strategy A: Toggle `< 30` -> `<= 30` on a signed v1.0.0 scalar lock
  const s1 = await startCruxSession({
    intent: 'Customers can receive a refund within 30 days.',
  });
  let snap1 = s1.getStateSnapshot();
  while (!snap1.converged) {
    const exclusiveOpt = snap1.topCrux.options.find((o) =>
      o.survivingCandidateIds.includes('before-day-30-exclusive'),
    );
    assert.ok(exclusiveOpt, 'Expected before-day-30-exclusive option');
    snap1 = await s1.choose(snap1.topCrux.cruxId, exclusiveOpt.optionId, {
      decidedBy: 'pm@acme.dev',
    });
  }

  const v1 = await s1.crystallize({
    approvedBy: 'pm@acme.dev',
    requirementVersion: '1.0.0',
    lowerIslxTargets: true,
    signerKeyPair: signerKeys,
  });
  assert.equal(v1.lockBundle.payload.crystallizedWinner.candidateId, 'before-day-30-exclusive');
  assert.equal(v1.targets.wasmExports.evaluate_refund_cents(500n, 30n, 725n), 0n);

  // Human toggles Day-30 policy in `.islx-crux.lock.json` so calendar Day 30 (even at Hour 725) grants full refund!
  const toggledRes = await resynthesizeFromUpdatedLaws({
    previousLockBundle: v1.lockBundle,
    updatedLaws: [
      {
        cruxId: 'crux-day30-policy',
        severity: 'CRITICAL',
        inputs: { paidCents: 500, elapsedDays: 30, elapsedHours: 725 },
        expectedOutput: 500,
      },
    ],
    approvedBy: 'vp-product@acme.dev',
    reason: 'Include full calendar Day 30 in customer refund window',
    signerKeyPair: signerKeys,
    lowerIslxTargets: true,
  });

  assert.equal(toggledRes.ok, true);
  assert.equal(toggledRes.synthesisStrategy, 'idiomatic-ast-switch-1edit');
  assert.ok(
    toggledRes.synthesizedCode.includes('elapsedDays <= 30'),
    `Expected idiomatic <= 30 AST rewrite, got:\n${toggledRes.synthesizedCode}`,
  );
  assert.equal(toggledRes.newRequirementVersion, '2.0.0');
  assert.equal(toggledRes.newLockBundle.payload.requirementVersion, '2.0.0');
  assert.equal(
    verifyCruxSignature(toggledRes.newLockBundle.payload, toggledRes.newLockBundle.signature).valid,
    true,
  );

  // Verify newly compiled WebAssembly binary executes updated `<= 30` law accurately
  assert.ok(toggledRes.targets && toggledRes.targets.wasmBytes.length > 60);
  const wasmV2 = toggledRes.targets.wasmExports.evaluate_refund_cents;
  assert.equal(wasmV2(500n, 30n, 725n), 500n);
  assert.equal(wasmV2(500n, 31n, 744n), 0n);
  assert.equal(wasmV2(-5n, 10n, 240n), -1n);

  // Verify v1.0.0 revocation certificate invalidates stale v1.0.0 lock immediately
  const staleV1Check = await verifyImplementationAgainstCruxLock(
    v1.lockBundle,
    v1.lockBundle.payload.crystallizedWinner.canonicalCode,
    { revocations: [toggledRes.revocationCertificate] },
  );
  assert.equal(staleV1Check.ok, false);
  assert.equal(staleV1Check.verdict, 'CRUX_LOCK_REVOKED');

  // (b) Strategy B: Append novel VIP exception law to a structured lock -> proves Zero Collateral Blast Radius,
  //     and refuses unsafe law violating domain safety invariants!
  const structSess = await startStructuredCruxSession({
    intent: 'Authorize corporate payout request',
    candidates: [
      {
        id: 'strict-admin-mfa',
        label: 'Only active admins with MFA approved',
        code: `export function authorizePayout(req: {
          role: "admin" | "viewer";
          status: "active" | "suspended";
          isMfa: boolean;
          amountCents: number;
        }) {
          if (req.status === "suspended") {
            return { allowed: false, approvedCents: 0, reason: "SUSPENDED" };
          }
          if (req.role === "admin" && req.isMfa) {
            return { allowed: true, approvedCents: req.amountCents, reason: "ADMIN_OK" };
          }
          return { allowed: false, approvedCents: 0, reason: "DENIED" };
        }`,
      },
    ],
    safetySpec: {
      intBounds: { amountCents: { min: 0, max: 100_000 } },
      invariants: [
        {
          id: 'never-approve-suspended',
          description: 'Suspended accounts must never receive allowed == true',
          violationSmt: '(and (= req__status "suspended") $result.allowed)',
        },
        {
          id: 'never-exceed-requested-amount',
          description: 'Approved cents must never exceed requested amountCents',
          violationSmt: '(> $result.approvedCents req__amountCents)',
        },
      ],
    },
  });

  const structV1 = structSess.crystallize({
    approvedBy: 'ciso@acme.dev',
    requirementVersion: '1.0.0',
    signerKeyPair: signerKeys,
  });

  const vipExceptionRes = await resynthesizeFromUpdatedLaws({
    previousLockBundle: structV1.lockBundle,
    updatedLaws: [
      {
        cruxId: 'crux-vip-micro-stipend',
        severity: 'HIGH',
        inputs: {
          req: { role: 'viewer', status: 'active', isMfa: true, amountCents: 250 },
        },
        expectedOutput: {
          allowed: true,
          approvedCents: 250,
          reason: 'VIP_MICRO_PERK',
        },
      },
    ],
    approvedBy: 'ciso@acme.dev',
    reason: 'Grant MFA-verified active viewers exact $2.50 micro-perk stipend',
    signerKeyPair: signerKeys,
  });

  assert.equal(vipExceptionRes.ok, true);
  assert.equal(vipExceptionRes.synthesisStrategy, 'guarded-clause-zero-blast-radius-proven');
  assert.equal(typeof vipExceptionRes.zeroBlastRadiusProofSha256, 'string');
  assert.equal(vipExceptionRes.zeroBlastRadiusProofSha256.length, 64);
  assert.equal(vipExceptionRes.newRequirementVersion, '2.0.0');

  const structV2Compliance = await verifyStructuredTsAgainstLock(
    vipExceptionRes.newLockBundle,
    vipExceptionRes.synthesizedCode,
  );
  assert.equal(structV2Compliance.ok, true);
  assert.equal(structV2Compliance.verdict, 'PROVEN_STRUCTURED_EQUIVALENT_DUAL_SMT');

  // Unsafe law update attempting to approve a suspended account MUST be refused by Dual-SMT!
  await assert.rejects(
    () =>
      resynthesizeFromUpdatedLaws({
        previousLockBundle: structV1.lockBundle,
        updatedLaws: [
          {
            inputs: {
              req: { role: 'admin', status: 'suspended', isMfa: true, amountCents: 500 },
            },
            expectedOutput: {
              allowed: true,
              approvedCents: 500,
              reason: 'EMERGENCY_SUSPENDED_BYPASS',
            },
          },
        ],
        approvedBy: 'rogue-actor@acme.dev',
        signerKeyPair: signerKeys,
      }),
    /UNSAFE_LAW_UPDATE_REFUSED/,
  );

  // Mandatory human authority check
  await assert.rejects(
    () =>
      resynthesizeFromUpdatedLaws({
        previousLockBundle: structV1.lockBundle,
        updatedLaws: [],
        approvedBy: '   ',
      }),
    /HUMAN_AUTHORITY_REQUIRED/,
  );
});

test('Wave 5.4 (Distributed Multi-Service Choreography): catches "partially_refunded" cross-service enum drift across auth-svc -> checkout-svc -> ledger-svc and proves fixed DAG in Dual-SMT', async () => {
  const authSvcCode = `export function authorizeOrder(req: {
    accountStatus: "active" | "suspended";
    hasValidSession: boolean;
  }) {
    if (req.accountStatus === "suspended" || !req.hasValidSession) {
      return { authorized: false };
    }
    return { authorized: true };
  }`;

  const checkoutSvcCode = `export function settleCheckout(input: {
    authorized: boolean;
    orderCents: number;
    refundCents: number;
  }) {
    if (!input.authorized || input.orderCents <= 0) {
      return {
        status: "failed",
        capturedCents: 0,
        refundedCents: 0,
        netSettledCents: 0,
      };
    }
    if (input.refundCents <= 0) {
      return {
        status: "settled",
        capturedCents: input.orderCents,
        refundedCents: 0,
        netSettledCents: input.orderCents,
      };
    }
    if (input.refundCents < input.orderCents) {
      return {
        status: "partially_refunded",
        capturedCents: input.orderCents,
        refundedCents: input.refundCents,
        netSettledCents: input.orderCents - input.refundCents,
      };
    }
    return {
      status: "refunded",
      capturedCents: input.orderCents,
      refundedCents: input.orderCents,
      netSettledCents: 0,
    };
  }`;

  // Buggy `ledger-svc`: only handles `"settled"` vs `else`, silently zeroing net revenue on `"partially_refunded"`!
  const buggyLedgerSvcCode = `export function recordSettlement(webhook: {
    status: "settled" | "failed";
    capturedCents: number;
    refundedCents: number;
    netSettledCents: number;
  }) {
    if (webhook.status === "settled") {
      return {
        ledgerStatus: "POSTED",
        bookedNetCents: webhook.netSettledCents,
        bookedRefundCents: 0,
      };
    }
    return {
      ledgerStatus: "DROPPED",
      bookedNetCents: 0,
      bookedRefundCents: webhook.refundedCents,
    };
  }`;

  const globalInvariants = [
    {
      id: 'unauthorized-never-captures-or-books',
      description: 'Unauthorized requests must never capture or book positive funds across any service',
      violationSmt:
        '(and (not $auth-svc.authorized) (or (> $checkout-svc.capturedCents 0) (> $ledger-svc.bookedNetCents 0)))',
    },
    {
      id: 'checkout-to-ledger-net-conservation',
      description:
        'Ledger bookedNetCents + bookedRefundCents must conserve checkout capturedCents and netSettledCents across all statuses',
      violationSmt:
        '(or (not (= $ledger-svc.bookedNetCents $checkout-svc.netSettledCents)) (not (= (+ $ledger-svc.bookedNetCents $ledger-svc.bookedRefundCents) $checkout-svc.capturedCents)))',
    },
  ];

  const brokenReport = await verifyDistributedChoreography({
    choreographyName: 'CommerceSettlementPipeline',
    intBounds: {
      orderCents: { min: 0, max: 50_000 },
      refundCents: { min: 0, max: 50_000 },
    },
    services: [
      { serviceId: 'auth-svc', code: authSvcCode },
      {
        serviceId: 'checkout-svc',
        code: checkoutSvcCode,
        bindings: { 'input.authorized': 'auth-svc.authorized' },
      },
      {
        serviceId: 'ledger-svc',
        code: buggyLedgerSvcCode,
        bindings: {
          'webhook.status': 'checkout-svc.status',
          'webhook.capturedCents': 'checkout-svc.capturedCents',
          'webhook.refundedCents': 'checkout-svc.refundedCents',
          'webhook.netSettledCents': 'checkout-svc.netSettledCents',
        },
      },
    ],
    globalInvariants,
  });

  assert.equal(brokenReport.ok, false);
  assert.equal(brokenReport.servicesCount, 3);
  assert.equal(brokenReport.verdict, 'DISTRIBUTED_CHOREOGRAPHY_INVARIANT_VIOLATED');
  assert.ok(brokenReport.firstViolation);
  assert.equal(brokenReport.firstViolation.invariantId, 'checkout-to-ledger-net-conservation');

  const trace = brokenReport.firstViolation.distributedCounterexampleTrace;
  assert.ok(trace, 'Expected complete 3-service payload counterexample trace');
  assert.ok(trace.servicePayloads['auth-svc']);
  assert.ok(trace.servicePayloads['checkout-svc']);
  assert.ok(trace.servicePayloads['ledger-svc']);
  assert.equal(trace.servicePayloads['auth-svc'].authorized, true);
  assert.equal(trace.servicePayloads['checkout-svc'].status, 'partially_refunded');
  assert.ok(trace.servicePayloads['checkout-svc'].netSettledCents > 0);
  assert.equal(trace.servicePayloads['ledger-svc'].bookedNetCents, 0);

  // Fixed `ledger-svc` explicitly handles `"settled"`, `"partially_refunded"`, `"refunded"`, and `"failed"`!
  const fixedLedgerSvcCode = `export function recordSettlement(webhook: {
    status: "settled" | "partially_refunded" | "refunded" | "failed";
    capturedCents: number;
    refundedCents: number;
    netSettledCents: number;
  }) {
    if (webhook.status === "settled" || webhook.status === "partially_refunded") {
      return {
        ledgerStatus: "POSTED",
        bookedNetCents: webhook.netSettledCents,
        bookedRefundCents: webhook.refundedCents,
      };
    }
    if (webhook.status === "refunded") {
      return {
        ledgerStatus: "REFUNDED_IN_FULL",
        bookedNetCents: 0,
        bookedRefundCents: webhook.refundedCents,
      };
    }
    return {
      ledgerStatus: "FAILED_NO_OP",
      bookedNetCents: 0,
      bookedRefundCents: 0,
    };
  }`;

  const fixedReport = await verifyDistributedChoreography({
    choreographyName: 'CommerceSettlementPipeline',
    intBounds: {
      orderCents: { min: 0, max: 50_000 },
      refundCents: { min: 0, max: 50_000 },
    },
    services: [
      { serviceId: 'auth-svc', code: authSvcCode },
      {
        serviceId: 'checkout-svc',
        code: checkoutSvcCode,
        bindings: { 'input.authorized': 'auth-svc.authorized' },
      },
      {
        serviceId: 'ledger-svc',
        code: fixedLedgerSvcCode,
        bindings: {
          'webhook.status': 'checkout-svc.status',
          'webhook.capturedCents': 'checkout-svc.capturedCents',
          'webhook.refundedCents': 'checkout-svc.refundedCents',
          'webhook.netSettledCents': 'checkout-svc.netSettledCents',
        },
      },
    ],
    globalInvariants,
  });

  assert.equal(fixedReport.ok, true);
  assert.equal(fixedReport.verdict, 'PROVEN_DISTRIBUTED_CHOREOGRAPHY_DUAL_SMT');
  assert.equal(fixedReport.firstViolation, null);
  assert.equal(fixedReport.invariantResults.length, 2);
  assert.ok(fixedReport.invariantResults.every((r) => r.ok && r.tier === 'PROVEN_DUAL_SMT'));
});

test('Wave 5.5 (MCP Server Wave 5 Tools): executes crux_xray_draft, crux_prove_inductive, crux_resynthesize_laws, and crux_verify_choreography over JSON-RPC 2.0', async () => {
  const mcp = createCruxMcpHandler();
  const listResp = await mcp.handleJsonRpc({ jsonrpc: '2.0', id: 10, method: 'tools/list' });
  const toolNames = new Set(listResp.result.tools.map((t) => t.name));
  assert.equal(listResp.result.tools.length, 13);
  assert.ok(toolNames.has('crux_xray_draft'));
  assert.ok(toolNames.has('crux_prove_inductive'));
  assert.ok(toolNames.has('crux_resynthesize_laws'));
  assert.ok(toolNames.has('crux_verify_choreography'));

  // 1. crux_xray_draft + crux_resolve round-trip
  const xrayRpc = await mcp.handleJsonRpc({
    jsonrpc: '2.0',
    id: 11,
    method: 'tools/call',
    params: {
      name: 'crux_xray_draft',
      arguments: {
        draftCode: `export function calcFee(amount: number): number { return amount < 100 ? 0 : 25; }`,
        safetySpec: { intBounds: { amount: { min: 0, max: 1000 } } },
      },
    },
  });
  const xrayPayload = JSON.parse(xrayRpc.result.content[0].text);
  assert.ok(xrayPayload.sessionId);
  assert.equal(xrayPayload.liveDistinctPolicyCount, 2);

  const resolveRpc = await mcp.handleJsonRpc({
    jsonrpc: '2.0',
    id: 12,
    method: 'tools/call',
    params: {
      name: 'crux_resolve',
      arguments: {
        sessionId: xrayPayload.sessionId,
        choices: [{ cruxId: xrayPayload.snapshot.topCrux.cruxId, optionId: 'option-a' }],
        approvedBy: 'lead@acme.dev',
        lowerIslxTargets: false,
      },
    },
  });
  const resolved = JSON.parse(resolveRpc.result.content[0].text);
  assert.equal(resolved.converged, true);

  // 2. crux_resynthesize_laws
  const resynthRpc = await mcp.handleJsonRpc({
    jsonrpc: '2.0',
    id: 13,
    method: 'tools/call',
    params: {
      name: 'crux_resynthesize_laws',
      arguments: {
        previousLockBundle: resolved.lockBundle,
        updatedLaws: [{ inputs: { amount: 100 }, expectedOutput: 0 }],
        approvedBy: 'lead@acme.dev',
      },
    },
  });
  const resynthPayload = JSON.parse(resynthRpc.result.content[0].text);
  assert.equal(resynthPayload.ok, true);
  assert.equal(resynthPayload.newRequirementVersion, '2.0.0');

  // 3. crux_prove_inductive
  const indRpc = await mcp.handleJsonRpc({
    jsonrpc: '2.0',
    id: 14,
    method: 'tools/call',
    params: {
      name: 'crux_prove_inductive',
      arguments: {
        stepCode: `export function step(s: { a: number; b: number }, e: { delta: number }) {
          if (e.delta > 0 && e.delta <= s.a) return { a: s.a - e.delta, b: s.b + e.delta };
          return { a: s.a, b: s.b };
        }`,
        initialState: { a: 500, b: 500 },
        invariantSmt: '(and (>= $state.a 0) (>= $state.b 0) (= (+ $state.a $state.b) 1000))',
        intBounds: { delta: { min: 0, max: 500 } },
      },
    },
  });
  const indPayload = JSON.parse(indRpc.result.content[0].text);
  assert.equal(indPayload.verdict, 'PROVEN_UNBOUNDED_INDUCTION_DUAL_SMT');

  // 4. crux_verify_choreography
  const chorRpc = await mcp.handleJsonRpc({
    jsonrpc: '2.0',
    id: 15,
    method: 'tools/call',
    params: {
      name: 'crux_verify_choreography',
      arguments: {
        services: [
          { serviceId: 's1', code: `export function f1(req: { ok: boolean }) { return { pass: req.ok }; }` },
          {
            serviceId: 's2',
            code: `export function f2(inp: { pass: boolean }) { return { code: inp.pass ? 200 : 403 }; }`,
            bindings: { 'inp.pass': 's1.pass' },
          },
        ],
        globalInvariants: [
          {
            id: 'deny-is-403',
            description: 'Denied pass must return 403',
            violationSmt: '(and (not $s1.pass) (not (= $s2.code 403)))',
          },
        ],
      },
    },
  });
  const chorPayload = JSON.parse(chorRpc.result.content[0].text);
  assert.equal(chorPayload.verdict, 'PROVEN_DISTRIBUTED_CHOREOGRAPHY_DUAL_SMT');
});
