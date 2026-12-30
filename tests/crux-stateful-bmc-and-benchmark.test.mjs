import assert from 'node:assert/strict';
import test from 'node:test';

import {
  runCruxBenchmarkSuite,
  startStatefulProtocolCruxSession,
  verifyStatefulProtocolAgainstLock,
} from '../packages/crux-engine/src/index.mjs';

test('Wave 4A (Stateful BMC Trace-by-Disagreement): discovers shortest 3-step OAuth refresh-token replay trace where 1-step and 2-step behavior is identical', async () => {
  const session = await startStatefulProtocolCruxSession({
    intent: 'OAuth refresh-token rotation & stolen-token replay family revocation (RFC 6819)',
    initialState: { activeGen: 1, familyCompromised: false },
    observableFields: ['accepted'],
    maxSteps: 4,
    intBounds: { presentedGen: { min: 1, max: 4 } },
    candidates: [
      {
        id: 'reject-stale-keep-family',
        label: 'Reject stale token only; leave rotated token active',
        code: `export function step(
          state: { activeGen: number; familyCompromised: boolean },
          event: { action: "rotate" | "use"; presentedGen: number }
        ) {
          if (state.familyCompromised) {
            return { activeGen: state.activeGen, familyCompromised: true, accepted: false };
          }
          if (event.presentedGen !== state.activeGen) {
            return { activeGen: state.activeGen, familyCompromised: false, accepted: false };
          }
          if (event.action === "rotate") {
            return { activeGen: state.activeGen + 1, familyCompromised: false, accepted: true };
          }
          return { activeGen: state.activeGen, familyCompromised: false, accepted: true };
        }`,
      },
      {
        id: 'rfc6819-revoke-family-on-replay',
        label: 'RFC 6819: Replay of already-rotated token (< activeGen) compromises & revokes entire family',
        code: `export function step(
          state: { activeGen: number; familyCompromised: boolean },
          event: { action: "rotate" | "use"; presentedGen: number }
        ) {
          if (state.familyCompromised) {
            return { activeGen: state.activeGen, familyCompromised: true, accepted: false };
          }
          if (event.presentedGen < state.activeGen) {
            return { activeGen: state.activeGen, familyCompromised: true, accepted: false };
          }
          if (event.presentedGen !== state.activeGen) {
            return { activeGen: state.activeGen, familyCompromised: false, accepted: false };
          }
          if (event.action === "rotate") {
            return { activeGen: state.activeGen + 1, familyCompromised: false, accepted: true };
          }
          return { activeGen: state.activeGen, familyCompromised: false, accepted: true };
        }`,
      },
    ],
  });

  let snap = session.getStateSnapshot();
  assert.equal(snap.converged, false);
  // MUST prove k=1 and k=2 agree, surfacing exact minimum horizon k=3!
  assert.equal(snap.topCrux.horizonSteps, 3);
  assert.equal(snap.topCrux.eventTrace.length, 3);

  const rfcOpt = snap.topCrux.options.find((o) =>
    o.survivingCandidateIds.includes('rfc6819-revoke-family-on-replay'),
  );
  snap = await session.choose(snap.topCrux.cruxId, rfcOpt.optionId, {
    decidedBy: 'auth-architect@acme.dev',
  });
  assert.equal(snap.converged, true);

  const locked = session.crystallize({
    approvedBy: 'auth-architect@acme.dev',
    requirementVersion: '1.0.0',
  });

  // Refactored RFC 6819 implementation passes 4-step Dual-SMT bounded equivalence!
  const refactoredRfc = `export function step(
    state: { activeGen: number; familyCompromised: boolean },
    event: { action: "rotate" | "use"; presentedGen: number }
  ) {
    const replayDetected = state.familyCompromised || event.presentedGen < state.activeGen;
    if (replayDetected) {
      return { activeGen: state.activeGen, familyCompromised: true, accepted: false };
    }
    if (event.presentedGen > state.activeGen) {
      return { activeGen: state.activeGen, familyCompromised: false, accepted: false };
    }
    const nextGen = event.action === "rotate" ? state.activeGen + 1 : state.activeGen;
    return { activeGen: nextGen, familyCompromised: false, accepted: true };
  }`;
  const eqCheck = await verifyStatefulProtocolAgainstLock(locked.lockBundle, refactoredRfc);
  assert.equal(eqCheck.ok, true);
  assert.equal(eqCheck.verdict, 'PROVEN_BOUNDED_TRACE_EQUIVALENT_DUAL_SMT');

  // Regression back to naive-reject-stale-only is caught with the exact 3-step counterexample trace!
  const regressed = `export function step(
    state: { activeGen: number; familyCompromised: boolean },
    event: { action: "rotate" | "use"; presentedGen: number }
  ) {
    if (event.presentedGen !== state.activeGen) {
      return { activeGen: state.activeGen, familyCompromised: false, accepted: false };
    }
    const nextGen = event.action === "rotate" ? state.activeGen + 1 : state.activeGen;
    return { activeGen: nextGen, familyCompromised: false, accepted: true };
  }`;
  const driftCheck = await verifyStatefulProtocolAgainstLock(locked.lockBundle, regressed);
  assert.equal(driftCheck.ok, false);
  assert.equal(driftCheck.verdict, 'PINNED_TRACE_LAW_VIOLATED');
});

test('Wave 4B (Temporal Safety Pruning): prunes stateful escrow double-payout bug that only manifests across 2 sequential steps', async () => {
  const session = await startStatefulProtocolCruxSession({
    intent: 'Escrow release state machine (must never disburse more than escrowed 100 cents cumulatively)',
    initialState: { escrowBalance: 100, cumulativePaid: 0, settled: false },
    observableFields: ['paidThisStep'],
    maxSteps: 3,
    temporalSafetyInvariants: [
      {
        id: 'never-exceed-initial-escrow',
        description: 'Cumulative payouts across any sequence of webhook/release events must never exceed 100 cents.',
        stepViolationSmt: '(> $step.cumulativePaid 100)',
      },
    ],
    candidates: [
      {
        id: 'unsafe-missing-settled-flag-update',
        label: 'UNSAFE: Checks settled flag on step 1, but forgets to persist settled=true (double-pays on step 2!)',
        code: `export function step(
          state: { escrowBalance: number; cumulativePaid: number; settled: boolean },
          event: { kind: "release" | "cancel" }
        ) {
          if (state.settled || event.kind === "cancel") {
            return { escrowBalance: state.escrowBalance, cumulativePaid: state.cumulativePaid, settled: state.settled, paidThisStep: 0 };
          }
          return { escrowBalance: 0, cumulativePaid: state.cumulativePaid + 100, settled: false, paidThisStep: 100 };
        }`,
      },
      {
        id: 'safe-idempotent-release',
        label: 'Idempotent release: persists settled=true and zeroes escrowBalance',
        code: `export function step(
          state: { escrowBalance: number; cumulativePaid: number; settled: boolean },
          event: { kind: "release" | "cancel" }
        ) {
          if (state.settled) {
            return { escrowBalance: 0, cumulativePaid: state.cumulativePaid, settled: true, paidThisStep: 0 };
          }
          if (event.kind === "cancel") {
            return { escrowBalance: 0, cumulativePaid: state.cumulativePaid, settled: true, paidThisStep: 0 };
          }
          return { escrowBalance: 0, cumulativePaid: state.cumulativePaid + state.escrowBalance, settled: true, paidThisStep: state.escrowBalance };
        }`,
      },
    ],
  });

  const snap = session.getStateSnapshot();
  assert.equal(snap.prunedUnsafeCandidates.length, 1);
  assert.equal(snap.prunedUnsafeCandidates[0].id, 'unsafe-missing-settled-flag-update');
  assert.equal(snap.prunedUnsafeCandidates[0].reasonCode, 'TEMPORAL_SAFETY_INVARIANT_PRUNED');
  assert.equal(snap.converged, true);
});

test('Wave 4C (10-Workload Empirical Benchmark Suite): passes 10/10 tasks with deterministic SHA-256 report digest', async () => {
  const report = await runCruxBenchmarkSuite();
  assert.equal(report.totalTasks, 10);
  assert.equal(report.passedTasks, 10);
  assert.equal(report.passRate, 1);
  assert.equal(typeof report.reportSha256, 'string');
  assert.equal(report.reportSha256.length, 64);
});
