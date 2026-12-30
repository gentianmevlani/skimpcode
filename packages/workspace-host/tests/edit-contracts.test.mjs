import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { checkEditContracts, compareRepairOutcomes } from '../src/edit-contracts.mjs';
import { digest } from '../src/edit-versions.mjs';

const norm = {
  preconditions: ['input.x >= 0', 'input.x <= 10000'],
  postconditions: ['result.value == input.x * 2'],
};
const spec = {
  schema: 'islx.offline-replay.independent-contract.v1',
  fnName: 'double',
  params: ['x'],
  normativeContract: norm,
  independentTestVectors: [
    { args: [3], expected: 6 },
    { inputs: { x: 9 }, expected: 18 },
  ],
};
const domain = `domain Cents {
  version: "1.0.0"
  entity ScalarResult { value: Int }
  behavior double [effects: "pure-numeric"] {
    input { x: Int }
    output { success: ScalarResult }
    preconditions { (input.x >= 0) and (input.x <= 10000) }
    postconditions { success implies { result.value == input.x * 2 } }
  }
}`;
const executable =
  domain +
  `
implementation {
  export fn double(x) {
    let __in_x = i64(x);
    return (__in_x * 2n);
  }
}`;
const proposed = 'export function double(x: number): number { return x * 2; }';
const edit = { path: 'src/cents.ts', before: null, after: proposed };

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'skimp-contract-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const check = (...edits) => checkEditContracts({ workspaceRoot: root, edits });
  return { root, write, check };
}

test('no matching contract reports its own status and binds absent paths for the final stale check', async (t) => {
  const { check, write } = fixture(t);
  write('src/unrelated.islx', 'invalid');
  const result = await check(edit, { path: 'lib.js', before: null, after: 'export const x = 1' });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'NOT_APPLICABLE');
  assert.deepEqual(result.evidence, []);
  for (const path of [
    'src/cents.islx',
    'src/cents.ts.contract.json',
    'specs/lib.islx.json',
    '.islx/contracts/lib.js.islx',
  ]) {
    assert.deepEqual(
      result.files.find((file) => file.path === path),
      { path, before: null },
    );
  }
});

test('proves the proposed function even when its executable sidecar contains a known-good implementation', async (t) => {
  const { check, write, root } = fixture(t);
  write('src/cents.islx', executable);
  const good = await check(edit);
  assert.equal(good.status, 'VERIFIED', good.reason);
  const [proof] = good.evidence;
  assert.equal(proof.scope, 'ISLX_PROGRAM_IR');
  assert.equal(proof.sourceHash, digest(edit.after));
  assert.equal(proof.contractHash, digest(executable));
  assert.equal(proof.tier, 'PROVEN_DUAL_SMT');
  assert.match(proof.wasmHash, /^[a-f0-9]{64}$/);
  assert.ok(proof.obligations > 0 && proof.parityTests > 0);
  assert.equal(proof.expressionParityTests, proof.parityTests);
  assert.equal(good.files.find((file) => file.path === 'src/cents.islx').before, executable);
  const bad = await check({ ...edit, after: proposed.replace('* 2', '* 3') });
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 'REJECTED');
  assert.equal(bad.code, 'SMT_COUNTEREXAMPLE_FALSIFIED');
  assert.equal(existsSync(join(root, edit.path)), false);
  assert.equal(readFileSync(join(root, 'src/cents.islx'), 'utf8'), executable);
});

test('checks JSON vectors independently of proof and requires in-domain arguments', async (t) => {
  const { check, write } = fixture(t);
  const path = '.islx/contracts/src/cents.ts.contract.json';
  write(path, JSON.stringify(spec));
  const good = await check(edit);
  assert.equal(good.status, 'VERIFIED', good.reason);
  assert.equal(good.evidence[0].independentTests, 2);
  assert.equal(good.evidence[0].contract, path);
  write(path, JSON.stringify({ ...spec, independentTestVectors: [{ args: [3], expected: 9 }] }));
  const bad = await check(edit);
  assert.equal(bad.status, 'REJECTED');
  assert.equal(bad.code, 'TARGET_PARITY_OR_SMOKE_FAILURE');
  write(path, JSON.stringify({ ...spec, independentTestVectors: [{ args: [-1], expected: -2 }] }));
  assert.equal((await check(edit)).code, 'INVALID_CONTRACT_TEST');
  write(path, JSON.stringify({ ...spec, independentTestVectors: [{ fn: 'other', args: [3], expected: 6 }] }));
  assert.equal((await check(edit)).code, 'INVALID_CONTRACT_TEST');
});

test('a proven baseline exposes only counts and bindings for genuinely regressed JSON examples', async (t) => {
  const { check, write } = fixture(t);
  const contract = '.islx/contracts/src/cents.ts.contract.json';
  const source = JSON.stringify({
    ...spec,
    independentTestVectors: [...spec.independentTestVectors, { inputs: { x: 3 }, expected: 6 }, { args: [0], expected: 0 }],
  });
  write(contract, source);
  write(edit.path, proposed);
  const baseline = await check(edit);
  assert.equal(baseline.status, 'VERIFIED', baseline.reason);
  assert.equal(baseline.acceptance, undefined);
  const after = proposed.replace('* 2', '* 3');
  const bad = await check({ ...edit, before: proposed, after });
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 'REJECTED');
  assert.equal(bad.code, 'SMT_COUNTEREXAMPLE_FALSIFIED');
  assert.deepEqual(bad.acceptance, {
    path: edit.path,
    contract,
    sourceHash: digest(proposed),
    contractHash: digest(source),
    proposalHash: digest(after),
    baselineWasmHash: baseline.evidence[0].wasmHash,
    tests: 3,
    failed: 2,
  });
  assert.deepEqual(bad.files, baseline.files);
  assert.ok(bad.files.some((f) => f.before === null));
  assert.equal(bad.evidence, undefined);
});

test('an independent example can regress even if the candidate still satisfies the broad contract', async (t) => {
  const { check, write } = fixture(t);
  write(edit.path, proposed);
  write(
    'src/cents.islx.json',
    JSON.stringify({
      ...spec,
      normativeContract: { ...norm, postconditions: ['result.value >= input.x * 2', 'result.value <= input.x * 3'] },
    }),
  );
  const bad = await check({ ...edit, before: proposed, after: proposed.replace('* 2', '* 3') });
  assert.equal(bad.status, 'REJECTED');
  assert.equal(bad.code, 'TARGET_PARITY_OR_SMOKE_FAILURE');
  assert.equal(bad.acceptance?.tests, 2);
  assert.equal(bad.acceptance.failed, 2);
});

test('inconclusive or already failing examples never authorize a repair or change the proposal rejection', async (t) => {
  const { check, write } = fixture(t);
  const path = 'src/cents.islx.json';
  const after = proposed.replace('* 2', '* 3');
  const change = { ...edit, before: proposed, after };
  const agreesOnExamples = proposed.replace('x * 2', 'x * 2 + (x - 3) * (x - 9)');
  async function rejected(...edits) {
    const result = await check(...edits);
    assert.equal(result.status, 'REJECTED', result.reason);
    assert.equal(result.code, 'SMT_COUNTEREXAMPLE_FALSIFIED');
    assert.equal(result.acceptance, undefined);
    assert.equal(result.files, undefined);
  }
  write(path, JSON.stringify(spec));
  await rejected({ ...change, before: null });
  // Passing the examples cannot substitute for a proof of the original code.
  write(edit.path, agreesOnExamples);
  await rejected({ ...change, before: agreesOnExamples });
  write(edit.path, proposed);
  await rejected({ ...change, after: agreesOnExamples });
  await rejected(change, { path: 'notes.txt', before: null, after: 'other' });
  for (const independentTestVectors of [
    [],
    [{ args: [3], expected: 6 }, { inputs: { x: 3 }, expected: 6 }],
    [{ args: [3], expected: 6 }, { args: [9], expected: 19 }],
    [...spec.independentTestVectors, { inputs: { x: 3 }, expected: 7 }],
  ]) {
    write(path, JSON.stringify({ ...spec, independentTestVectors }));
    await rejected(change);
  }
  write(path, JSON.stringify(spec));
  write('specs/src/cents.contract.json', JSON.stringify(spec));
  await rejected(change);
});

test('checks executable edits against the original terms, blocks weakening, removal and simultaneous replacement', async (t) => {
  const { check, write } = fixture(t);
  const path = 'src/cents.islx';
  const broken = executable.replace('* 2n', '* 3n');
  write(path, broken);
  const repair = { path, before: broken, after: executable };
  const result = await check(repair);
  assert.equal(result.status, 'VERIFIED', result.reason);
  assert.equal(result.evidence[0].expressionParityTests, 0);
  assert.equal((await check({ ...repair, after: broken + '\n' })).status, 'REJECTED');
  for (const after of [null, domain, executable.replace('== input.x * 2', '>= 0')]) {
    assert.equal((await check({ ...repair, after })).ok, false);
  }
  assert.equal((await check(edit, repair)).code, 'CONTRACT_CHANGE_REQUIRES_REVIEW');
  assert.equal((await check({ ...repair, path: 'src/cents.contract.json' })).ok, false);
  write('src/cents.islx.contract.json', JSON.stringify(spec));
  assert.equal((await check(repair)).code, 'EXTERNAL_CONTRACT_REQUIRES_REVIEW');
});

test('fails closed on unsupported source, dependencies, ambiguous authority and unsafe Number intermediates', async (t) => {
  const { check, write, root } = fixture(t);
  const path = 'contracts/src/cents.islx.json';
  write(path, JSON.stringify(spec));
  const marker = join(root, 'executed');
  for (const after of [
    null,
    proposed + ' process.exit(1)',
    proposed.replace('double', 'other'),
    proposed.replace('x * 2', 'helper(x)'),
    proposed.replace('x * 2', 'x * 2.5'),
    proposed.replace('x * 2', 'x * 9007199254740991 - x * 9007199254740989'),
    proposed.replace('x * 2', `require("node:fs").writeFileSync("${marker}", "ran")`),
  ]) {
    const result = await check({ ...edit, after });
    assert.equal(result.status, 'UNVERIFIED', after);
    assert.equal(result.ok, false);
  }
  assert.equal(
    (await check({ ...edit, before: proposed, after: proposed.replace('export ', '') })).code,
    'CONTRACT_SIGNATURE_MISMATCH',
  );
  for (const invalid of [
    '{',
    JSON.stringify({ ...spec, schema: 'unknown' }),
    JSON.stringify({ ...spec, tests: ['npm run test'] }),
    JSON.stringify({ ...spec, approvals: { all: true } }),
  ]) {
    write(path, invalid);
    assert.equal((await check(edit)).status, 'UNVERIFIED');
  }
  assert.equal(existsSync(marker), false);
});

test('a second invalid contract blocks the entire batch without leaking its content', async (t) => {
  const { check, write } = fixture(t);
  const js = { ...edit, path: 'src/cents.js', after: 'function double(x) { return x + x; }' };
  write('specs/src/cents.islx', domain);
  const valid = await check(js);
  assert.equal(valid.status, 'VERIFIED', valid.reason);
  write('src/cents.js.contract.json', 'private invalid content');
  const invalid = await check({ ...edit, path: 'other.ts' }, js);
  assert.equal(invalid.status, 'UNVERIFIED');
  assert.doesNotMatch(JSON.stringify(invalid), /private invalid content/);
});

test('an implementation proof covers an expression change and preserves the rest of an existing module', async (t) => {
  const { check, write } = fixture(t);
  write('src/cents.islx', domain);
  const repair = { ...edit, before: proposed.replace('x * 2', 'x * 3') };
  const good = await check(repair);
  assert.equal(good.status, 'VERIFIED', good.reason);
  for (const before of [
    "import './init';\n" + repair.before,
    repair.before + '\nexport const unrelated = 3;',
    '// Keep this file header\n' + repair.before,
    repair.before.replace('double', 'other'),
    repair.before.replace('return ', 'recordUsage(); return '),
  ]) {
    assert.equal((await check({ ...repair, before })).status, 'UNVERIFIED');
  }
  for (const after of [
    proposed.replace('x: number', 'x: string'),
    proposed.replace('x: number', 'x: any'),
    proposed.replace('x * 2', '(x as number) * 2'),
    proposed.replace('x * 2', 'Math.max(0, x) * 2'),
    proposed.replace('x * 2', 'x * RATE'),
    "import { RATE } from './rate';\n" + proposed.replace('x * 2', 'x * RATE'),
    'const RATE = 2;\n' + proposed.replace('x * 2', 'x * RATE'),
    proposed.replace('x: number', 'x: number = 0'),
    proposed.replace('x: number', 'x?: number'),
  ]) {
    assert.equal((await check({ ...edit, after })).status, 'UNVERIFIED', after);
  }
  for (const name of ['Math', 'Infinity', 'undefined', '__in_x']) {
    const after = proposed.replace(/\bx\b/g, name);
    assert.equal((await check({ ...edit, after })).code, 'UNSUPPORTED_CONTRACT_BINDING');
  }
});

test('does not follow sidecar symlinks and never reports success after cancellation', async (t) => {
  const { check, root, write } = fixture(t);
  write('src/target', domain);
  symlinkSync('target', join(root, 'src/cents.islx'));
  assert.equal((await check(edit)).status, 'UNVERIFIED');
  const result = await checkEditContracts({ workspaceRoot: root, edits: [edit], signal: AbortSignal.abort() });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'PENDING');
});

test('a missing second solver cannot produce proof from one solver and successful vectors', async (t) => {
  const { root, check, write } = fixture(t);
  const { detectSmtSolvers } = await import('../../prover-smt/solvers.mjs');
  const previous = process.env.CVC5_PATH;
  try {
    // A directory is present but cannot be executed as a solver.
    process.env.CVC5_PATH = root;
    assert.equal(detectSmtSolvers({ refresh: true }).cvc5Available, false);
    write('src/cents.islx', domain);
    const result = await check(edit);
    assert.equal(result.ok, false);
    assert.equal(result.status, 'UNVERIFIED');
    write('src/other.islx.json', JSON.stringify(spec));
    write('src/other.ts', proposed);
    const rejected = await check({ path: 'src/other.ts', before: proposed, after: proposed.replace('* 2', '* 3') });
    assert.equal(rejected.status, 'REJECTED');
    assert.equal(rejected.acceptance, undefined);
    assert.equal(rejected.files, undefined);
  } finally {
    if (previous === undefined) delete process.env.CVC5_PATH;
    else process.env.CVC5_PATH = previous;
    detectSmtSolvers({ refresh: true });
  }
});

test('past calls are checked against the approved expression, domain and Wasm but never become independent tests', async t => {
  const { write, check } = fixture(t);
  const contractPath = 'src/cents.islx.json';
  const contract = JSON.stringify({
    ...spec,
    normativeContract: { ...norm, postconditions: ['result.value >= -100'] },
  });
  write(contractPath, contract);
  const workingText = proposed.replace('x * 2', 'x * 2 + (x - 3) * (x - 9)');
  const base = { path: edit.path, approvedText: proposed, workingText, contractPath, contract };
  const prior = { args: [7], expected: 14 };
  const result = await compareRepairOutcomes({
    ...base, observations: [prior, prior, { args: [3], expected: 6 }, { args: [9], expected: 18 }],
  });
  assert.deepEqual(result?.observed, { tests: 1, failed: 1 });
  assert.equal(result.failed, 0);
  assert.equal(result.tests, 2);
  assert.equal(result.proposalHash, digest(workingText));
  assert.equal(result.baselineWasmHash, (await check(edit)).evidence[0].wasmHash);
  const normal = await check({ ...edit, before: proposed, after: workingText, compare: { observations: [prior] } });
  assert.equal(normal.code, 'EDIT_CONTRACT_VERIFIED');
  assert.equal(normal.acceptance, undefined);
  assert.equal(normal.evidence[0].independentTests, 2);
  assert.equal(normal.evidence[0].comparison, undefined);
  for (const observations of [
    [], [prior, { args: [7], expected: 15 }], [{ args: [-1], expected: -2 }],
    [{ args: [0.5], expected: 1 }], [{ args: [9], expected: 18 }], Array(17).fill(prior),
  ]) assert.equal(await compareRepairOutcomes({ ...base, observations }), null);
  for (const text of [proposed, workingText.replace('double', 'other'), proposed.replace('x * 2', 'x * 3'),
    proposed.replace('x * 2', 'x * 9007199254740991'), proposed.replace('x * 2', 'unexpected(x)')]) {
    assert.equal(await compareRepairOutcomes({ ...base, workingText: text, observations: [prior] }), null);
  }
});
