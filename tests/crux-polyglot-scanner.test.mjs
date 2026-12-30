import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  UnsupportedCandidateSyntaxError,
  compileStructuredTsCandidate,
  parseCandidateFunction,
  startCruxSession,
} from '../packages/crux-engine/src/index.mjs';
import {
  POLYGLOT_DIVERGENCE_VERDICT,
  POLYGLOT_EQUIVALENT_VERDICT,
  proveCrossLanguageEquivalence,
  scanPolyglotRepo,
  transpilePythonFunctionToTs,
  transpileRustFunctionToTs,
} from '../packages/crux-engine/src/polyglot-repo-scanner.mjs';

test('Python transpiler: translates def + elif + and/or/not + True/False + min/max/abs + // floor division and rejects / float division', async () => {
  const pyFeeFloor = `
# Merchant tiered fee calculation in integer minor units
def calc_fee(gross_cents: int, fee_bps: int, is_vip: bool) -> int:
    """Computes platform fee in cents."""
    if gross_cents <= 0 or fee_bps <= 0:
        return 0
    elif is_vip and not (gross_cents > 50_000):
        discounted_bps = max(0, fee_bps - 50)
        return min(gross_cents, (abs(gross_cents) * discounted_bps) // 10_000)
    else:
        return min(gross_cents, (gross_cents * fee_bps) // 10_000)
`;

  const tsCode = transpilePythonFunctionToTs(pyFeeFloor);
  assert.match(tsCode, /export function calc_fee\(gross_cents: number, fee_bps: number, is_vip: boolean\): number/);
  assert.match(tsCode, /else if/);
  assert.match(tsCode, /Math\.floor\(/);
  assert.match(tsCode, /Math\.min\(/);
  assert.match(tsCode, /Math\.max\(/);
  assert.match(tsCode, /Math\.abs\(/);

  // Must compile cleanly in BOTH parseCandidateFunction and compileStructuredTsCandidate!
  const parsedScalar = parseCandidateFunction(tsCode);
  assert.equal(parsedScalar.fnName, 'calc_fee');
  assert.deepEqual(parsedScalar.params, ['gross_cents', 'fee_bps', 'is_vip']);

  const compiledStructured = compileStructuredTsCandidate(tsCode);
  assert.equal(compiledStructured.fnName, 'calc_fee');
  assert.equal(
    compiledStructured.evaluateConcrete({ gross_cents: 10_000, fee_bps: 250, is_vip: true }),
    200,
  );

  // Rejects ambiguous Python float division `a / b` with AMBIGUOUS_PYTHON_FLOAT_DIVISION
  assert.throws(
    () =>
      transpilePythonFunctionToTs(`
def bad_py_div(gross_cents: int, fee_bps: int) -> int:
    return (gross_cents * fee_bps) / 10000
`),
    (err) =>
      err instanceof UnsupportedCandidateSyntaxError &&
      err.code === 'AMBIGUOUS_PYTHON_FLOAT_DIVISION',
  );

  // Live Z3 + cvc5 Spec-by-Disagreement crux discovery directly across competing Python policies!
  const pyStrictWindow = transpilePythonFunctionToTs(`
def refund_cents(paid_cents: int, elapsed_days: int) -> int:
    if paid_cents <= 0:
        return 0
    elif elapsed_days < 30:
        return paid_cents
    else:
        return (paid_cents * 50) // 100
`);

  const pyInclusiveWindow = transpilePythonFunctionToTs(`
def refund_cents(paid_cents: int, elapsed_days: int) -> int:
    if paid_cents <= 0:
        return 0
    elif elapsed_days <= 30:
        return paid_cents
    else:
        return (paid_cents * 50) // 100
`);

  const session = await startCruxSession({
    intent: 'Determine 30-day full vs 50% partial refund cutoff from Python candidates.',
    safetySpec: {
      archetype: 'bounded-refund-or-charge',
      capParam: 'paid_cents',
      requireInvalidSentinel: false,
      inputBounds: {
        paid_cents: { min: 0, max: 100_000 },
        elapsed_days: { min: 0, max: 365 },
      },
      validBounds: {
        paid_cents: { min: 0, max: 100_000 },
        elapsed_days: { min: 0, max: 365 },
      },
    },
    candidates: [
      { id: 'py-strict-lt-30', label: 'Python < 30 days full refund', code: pyStrictWindow },
      { id: 'py-inclusive-lte-30', label: 'Python <= 30 days full refund', code: pyInclusiveWindow },
    ],
  });

  const snap = session.getStateSnapshot();
  assert.equal(snap.survivingSemanticClassCount, 2);
  assert.equal(snap.cruxes.length, 1);
  assert.equal(snap.topCrux.inputs.elapsed_days, 30);
  assert.ok(snap.topCrux.inputs.paid_cents > 0);
});

test('Rust transpiler: translates pub fn + let/let mut + shadowing + if/else if/else + tail expression + .min/.max/.abs + / truncating division', () => {
  const rsSource = `
#[inline]
pub fn calc_fee(gross_cents: i64, fee_bps: i64) -> i64 {
    if gross_cents == 0 || fee_bps <= 0 {
        return 0;
    }
    let abs_gross = gross_cents.abs();
    let mut capped_bps = fee_bps.max(0).min(10_000);
    if abs_gross > 100_000 {
        capped_bps = capped_bps.min(500);
    }
    let raw = gross_cents * capped_bps;
    let raw = raw; // idiomatic Rust shadowing
    if fee_bps >= 10_000 {
        gross_cents
    } else if fee_bps == 5_000 {
        gross_cents / 2
    } else {
        raw / 10_000
    }
}
`;

  const tsCode = transpileRustFunctionToTs(rsSource);
  assert.match(tsCode, /export function calc_fee\(gross_cents: number, fee_bps: number\): number/);
  assert.match(tsCode, /Math\.abs\(gross_cents\)/);
  assert.match(tsCode, /Math\.min\(Math\.max\(fee_bps, 0\), 10000\)/);
  assert.match(tsCode, /return Math\.trunc\(raw \/ 10000\);/);

  // Compatible with both compilers
  const parsedScalar = parseCandidateFunction(tsCode);
  assert.equal(parsedScalar.fnName, 'calc_fee');

  const compiledStructured = compileStructuredTsCandidate(tsCode);
  assert.equal(compiledStructured.evaluateConcrete({ gross_cents: 10_000, fee_bps: 250 }), 250);
  // Truncating division on negative dividend: (-105 * 100) / 10_000 = trunc(-1.05) = -1,
  // whereas (-99 * 100) / 10_000 = trunc(-0.99) = 0!
  const negSubUnit = compiledStructured.evaluateConcrete({ gross_cents: -99, fee_bps: 100 });
  assert.equal(negSubUnit === 0 ? 0 : negSubUnit, 0);
});

test('proveCrossLanguageEquivalence: proves UNSAT equivalence on non-negative domain AND catches negative-dividend Python // (floor) vs Rust / (trunc) drift in Dual-SMT', async () => {
  const pyContract = `
def calc_fee(gross_cents: int, fee_bps: int) -> int:
    if fee_bps <= 0:
        return 0
    elif fee_bps >= 10_000:
        return gross_cents
    else:
        return (gross_cents * fee_bps) // 10_000
`;

  const rsContract = `
pub fn calc_fee(gross_cents: i64, fee_bps: i64) -> i64 {
    if fee_bps <= 0 {
        0
    } else if fee_bps >= 10_000 {
        gross_cents
    } else {
        (gross_cents * fee_bps) / 10_000
    }
}
`;

  const tsContractFloor = `
export function calcFee(grossCents: number, feeBps: number): number {
  if (feeBps <= 0) {
    return 0;
  }
  if (feeBps >= 10000) {
    return grossCents;
  }
  return Math.floor((grossCents * feeBps) / 10000);
}
`;

  // 1. Non-negative domain (gross_cents >= 0, fee_bps >= 0):
  //    Python `//` (floor), Rust `/` (trunc), and TypeScript `Math.floor` are 100% equivalent (`UNSAT` in Z3 + cvc5)!
  const eqNonNeg = await proveCrossLanguageEquivalence({
    pyCode: pyContract,
    rsCode: rsContract,
    tsCode: tsContractFloor,
    safetySpec: {
      inputBounds: {
        gross_cents: { min: 0, max: 1_000_000 },
        fee_bps: { min: 0, max: 10_000 },
      },
    },
  });

  assert.equal(eqNonNeg.ok, true);
  assert.equal(eqNonNeg.equivalent, true);
  assert.equal(eqNonNeg.verdict, POLYGLOT_EQUIVALENT_VERDICT);
  assert.equal(eqNonNeg.solverAgreement, true);
  assert.equal(eqNonNeg.witness, null);
  assert.deepEqual(eqNonNeg.languages, ['python', 'rust', 'typescript']);
  assert.equal(eqNonNeg.pairwiseProofs.length, 3);

  // 2. Signed ledger domain allowing negative adjustments (`gross_cents` in [-100_000, 100_000]):
  //    Dual-SMT (`Z3` + `cvc5`) MUST catch the exact negative-dividend semantic drift where
  //    Python `//` floors toward -infinity (e.g. -1) while Rust `/` truncates toward 0 (e.g. 0)!
  const driftSigned = await proveCrossLanguageEquivalence({
    pyCode: pyContract,
    rsCode: rsContract,
    tsCode: tsContractFloor,
    safetySpec: {
      inputBounds: {
        gross_cents: { min: -100_000, max: 100_000 },
        fee_bps: { min: 0, max: 10_000 },
      },
    },
  });

  assert.equal(driftSigned.ok, false);
  assert.equal(driftSigned.equivalent, false);
  assert.equal(driftSigned.verdict, POLYGLOT_DIVERGENCE_VERDICT);
  assert.equal(driftSigned.solverAgreement, true);
  assert.ok(driftSigned.witness, 'Expected concrete Dual-SMT divergence witness');
  assert.ok(
    driftSigned.witness.inputs.gross_cents < 0,
    `Expected negative dividend witness, got ${JSON.stringify(driftSigned.witness.inputs)}`,
  );
  assert.ok(
    driftSigned.witness.inputs.fee_bps > 0 && driftSigned.witness.inputs.fee_bps < 10_000,
    `Expected fractional fee_bps in (0, 10000), got ${JSON.stringify(driftSigned.witness.inputs)}`,
  );
  // Python (`floor`) must be strictly 1 cent lower than Rust (`trunc`) on non-exact negative quotient!
  assert.equal(driftSigned.witness.outputs.python + 1, driftSigned.witness.outputs.rust);
  assert.equal(driftSigned.witness.outputs.typescript, driftSigned.witness.outputs.python);

  // 3. Cross-language `<` vs `<=` boundary drift + Python branch-hoisted locals + Rust expression-`if`
  const pyTier = `
def discount_bps(spend_cents: int, is_vip: bool) -> int:
    if 0 <= spend_cents < 10_000:
        bps = 100 if is_vip else 0
    else:
        bps = 250
    return bps
`;

  const rsTierDrift = `
pub fn discount_bps(spend_cents: i64, is_vip: bool) -> i64 {
    let bps = if spend_cents >= 0 && spend_cents <= 10_000_i64 {
        if is_vip { 100_i64 } else { 0_i64 }
    } else {
        250_i64
    };
    bps.clamp(0, 10_000)
}
`;

  const boundaryDrift = await proveCrossLanguageEquivalence({
    pyCode: pyTier,
    rsCode: rsTierDrift,
    safetySpec: {
      inputBounds: {
        spend_cents: { min: 0, max: 50_000 },
        is_vip: { min: 0, max: 1 },
      },
    },
  });

  assert.equal(boundaryDrift.equivalent, false);
  assert.equal(boundaryDrift.verdict, POLYGLOT_DIVERGENCE_VERDICT);
  assert.equal(boundaryDrift.witness.inputs.spend_cents, 10_000);
  assert.equal(boundaryDrift.witness.outputs.python, 250);
  assert.notEqual(boundaryDrift.witness.outputs.python, boundaryDrift.witness.outputs.rust);
});

test('scanPolyglotRepo: walks billing.py, ledger.rs, and auth.ts and surfaces Dual-SMT cruxes across all three languages', async () => {
  const tmpRepo = mkdtempSync(join(tmpdir(), 'crux-polyglot-repo-'));
  try {
    mkdirSync(join(tmpRepo, 'services', 'billing'), { recursive: true });
    mkdirSync(join(tmpRepo, 'services', 'ledger'), { recursive: true });
    mkdirSync(join(tmpRepo, 'services', 'auth'), { recursive: true });
    mkdirSync(join(tmpRepo, 'target', 'debug'), { recursive: true });

    // 1. Python microservice (`billing.py`): 30-day window cutoff + floor fee
    writeFileSync(
      join(tmpRepo, 'services', 'billing', 'billing.py'),
      `# Billing service (Python)
def calculate_refund_cents(paid_cents: int, elapsed_days: int) -> int:
    if elapsed_days < 30:
        return paid_cents
    elif elapsed_days < 60:
        return (paid_cents * 50) // 100
    else:
        return 0
`,
      'utf8',
    );

    // 2. Rust microservice (`ledger.rs`): signed ledger adjustment & truncating share split
    writeFileSync(
      join(tmpRepo, 'services', 'ledger', 'ledger.rs'),
      `// Ledger settlement service (Rust)
pub fn prorate_ledger_delta(delta_cents: i64, shard_count: i64) -> i64 {
    if shard_count <= 0 {
        0
    } else {
        delta_cents / shard_count
    }
}
`,
      'utf8',
    );

    // 3. TypeScript microservice (`auth.ts`): admin short-circuits before account suspension
    writeFileSync(
      join(tmpRepo, 'services', 'auth', 'auth.ts'),
      `// Auth service (TypeScript)
export function canAuthorizeTransfer(isAdmin: number, isSuspended: number, hasMfa: number): number {
  if (isAdmin === 1) {
    return 1;
  }
  if (isSuspended === 1) {
    return 0;
  }
  return hasMfa === 1 ? 1 : 0;
}
`,
      'utf8',
    );

    // Ignored build artifact inside `target/` (must be skipped)
    writeFileSync(
      join(tmpRepo, 'target', 'debug', 'ignored_artifact.rs'),
      `pub fn should_not_scan(a: i64, b: i64) -> i64 { a - b }\n`,
      'utf8',
    );

    const report = await scanPolyglotRepo(tmpRepo);
    assert.equal(report.scannedFilesCount, 3);
    assert.deepEqual(report.languagesDetected.sort(), ['python', 'rust', 'typescript']);
    assert.equal(report.unresolvedModuleCount, 3);

    const pyItem = report.items.find((i) => i.language === 'python');
    const rsItem = report.items.find((i) => i.language === 'rust');
    const tsItem = report.items.find((i) => i.language === 'typescript');

    assert.ok(pyItem, 'Expected Python crux item from billing.py');
    assert.ok(rsItem, 'Expected Rust crux item from ledger.rs');
    assert.ok(tsItem, 'Expected TypeScript crux item from auth.ts');

    assert.ok(pyItem.filePath.endsWith('billing.py'));
    assert.ok(rsItem.filePath.endsWith('ledger.rs'));
    assert.ok(tsItem.filePath.endsWith('auth.ts'));

    // Requirement 5: Observed code across all 3 languages is marked OBSERVED_UNAPPROVED_CODE_BEHAVIOR
    for (const item of [pyItem, rsItem, tsItem]) {
      assert.ok(item.snapshot.cruxes.length >= 1, `Expected >=1 crux in ${item.filePath}`);
      const observedCand = item.snapshot.survivingCandidates.find(
        (c) => c.origin === 'observed-repo-code',
      );
      assert.ok(observedCand);
      assert.equal(observedCand.epistemicStatus, 'OBSERVED_UNAPPROVED_CODE_BEHAVIOR');
    }

    // Verify interactive convergence on the Rust `ledger.rs` crux session down to 0 entropy bits!
    let rsSnap = rsItem.snapshot;
    while (!rsSnap.converged) {
      const top = rsSnap.topCrux;
      rsSnap = await rsItem.session.choose(top.cruxId, top.options[0].optionId, {
        decidedBy: 'staff-eng@acme.dev',
      });
    }
    assert.equal(rsSnap.converged, true);
    assert.equal(rsSnap.entropyBits, 0);
  } finally {
    rmSync(tmpRepo, { recursive: true, force: true });
  }
});
