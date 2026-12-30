// Which tests failed, read from what `node --test` and Vitest print, so that nobody runs a whole suite again to find out.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { failureText, readFailures, summarizeFailures } from '../shared/test-failures.mjs';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'test-failures-')));
after(() => rmSync(root, { recursive: true, force: true }));
mkdirSync(join(root, 'tests'));
writeFileSync(join(root, 'tests/a.test.mjs'), `import test, { describe, it } from 'node:test';
import assert from 'node:assert/strict';
test('passes', () => console.log('not ok 9 - printed by a passing test'));
describe('suite', () => { it('adds # two', () => assert.equal(1, 2)); it('fine', () => {}); });
test('throws', () => { throw new TypeError('no such thing'); });
test('later', { todo: true }, () => { throw new Error('not yet'); });
`);
writeFileSync(join(root, 'tests/b.test.mjs'), "import './missing.mjs';\n");

/** What this version of Node really prints. The variable would make it report to the test runner that runs this file. */
const run = (reporter) => {
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  return spawnSync(process.execPath, ['--test', `--test-reporter=${reporter}`, 'tests/a.test.mjs', 'tests/b.test.mjs'], { cwd: root, encoding: 'utf8', env: { ...env, NO_COLOR: '1' } }).stdout;
};

for (const reporter of ['tap', 'spec']) {
  test(`node --test (${reporter}): names each failed test with its file and reason, and nothing else`, () => {
    const found = readFailures(run(reporter), root);
    assert.deepEqual(found.map((f) => `${f.file} :: ${f.name}`).sort(), [
      'tests/a.test.mjs :: adds # two',
      'tests/a.test.mjs :: throws',
      'tests/b.test.mjs :: (whole file)',
    ]);
    const reason = (name) => found.find((f) => f.name === name).reason;
    assert.match(reason('adds # two'), /Expected values to be strictly equal: 1 !== 2$/);
    assert.match(reason('throws'), /no such thing$/);
    assert.match(reason('(whole file)'), /Cannot find module 'tests\/missing\.mjs'/);
    assert.doesNotMatch(JSON.stringify(found), /node:internal|\\u001b/);
  });
}

// From Vitest 3.2.7 with colors on.
const E = '\u001b';
const VITEST = `${E}[1m${E}[46m RUN ${E}[49m${E}[22m ${E}[36mv3.2.7 ${E}[39m${E}[90m/project${E}[39m

 ${E}[31m❯${E}[39m tests/v.test.ts ${E}[2m(${E}[22m${E}[2m3 tests${E}[22m${E}[2m | ${E}[22m${E}[31m2 failed${E}[39m${E}[2m)${E}[22m
   ${E}[32m✓${E}[39m fine${E}[32m 0${E}[2mms${E}[22m${E}[39m
${E}[31m   ${E}[31m×${E}[31m outer${E}[2m > ${E}[22msum > of two${E}[39m
stdout | tests/v.test.ts > fine
 FAIL  printed by a passing test

${E}[31m⎯⎯⎯⎯⎯⎯⎯${E}[39m${E}[1m${E}[41m Failed Suites 1 ${E}[49m${E}[22m${E}[31m⎯⎯⎯⎯⎯⎯⎯${E}[39m

${E}[41m${E}[1m FAIL ${E}[22m${E}[49m tests/w.test.ts${E}[2m [ tests/w.test.ts ]${E}[22m
${E}[31m${E}[1mError${E}[22m: Cannot find module './nope' imported from '/project/tests/w.test.ts'${E}[39m
${E}[36m ${E}[2m❯${E}[22m tests/w.test.ts:${E}[2m1:1${E}[22m${E}[39m

${E}[31m⎯⎯⎯⎯⎯⎯⎯${E}[39m${E}[1m${E}[41m Failed Tests 3 ${E}[49m${E}[22m${E}[31m⎯⎯⎯⎯⎯⎯⎯${E}[39m

${E}[41m${E}[1m FAIL ${E}[22m${E}[49m tests/v.test.ts${E}[2m > ${E}[22mouter${E}[2m > ${E}[22msum > of two
${E}[31m${E}[1mAssertionError${E}[22m: expected 2 to be 3 // Object.is equality${E}[39m

${E}[32m- Expected${E}[39m
${E}[31m+ Received${E}[39m

${E}[36m ${E}[2m❯${E}[22m tests/v.test.ts:${E}[2m3:68${E}[22m${E}[39m
 ❯ node_modules/some-lib/index.js:1:1

${E}[41m${E}[1m FAIL ${E}[22m${E}[49m tests/v.test.ts${E}[2m > ${E}[22mfirst of a pair
${E}[41m${E}[1m FAIL ${E}[22m${E}[49m |web| tests/v.test.ts${E}[2m > ${E}[22msecond of a pair
${E}[31m${E}[1mError${E}[22m: bad${E}[39m

${E}[2m Test Files ${E}[22m ${E}[1m${E}[31m2 failed${E}[39m${E}[22m${E}[90m (2)${E}[39m
${E}[2m      Tests ${E}[22m ${E}[1m${E}[31m3 failed${E}[39m${E}[22m${E}[2m | ${E}[22m${E}[1m${E}[32m1 passed${E}[39m${E}[22m${E}[90m (4)${E}[39m
`;

test('Vitest: names failed tests and files that did not load, without colors, stack frames or passing tests', () => {
  assert.deepEqual(readFailures(VITEST, '/project'), [
    { file: 'tests/w.test.ts', name: '(whole file)', reason: "Error: Cannot find module './nope' imported from 'tests/w.test.ts'" },
    { file: 'tests/v.test.ts', name: 'outer > sum > of two', reason: 'AssertionError: expected 2 to be 3 // Object.is equality' },
    { file: 'tests/v.test.ts', name: 'first of a pair', reason: 'Error: bad' },
    { file: 'tests/v.test.ts', name: 'second of a pair', reason: 'Error: bad' },
  ]);
});

test('output without a failed test gives nothing', () => {
  assert.deepEqual(readFailures('src/a.ts(3,1): error TS2322: Not a number.\n', root), []);
  assert.equal(summarizeFailures([]), null);
});

const many = (n, name = 'fails') => Array.from({ length: n }, (_, i) => ({ file: `tests/${i % 4}.test.ts`, name: `${name} ${i}`, reason: `reason ${i}` }));

test('at most 15 are listed, and the rest are counted', () => {
  const capped = summarizeFailures(many(40));
  assert.deepEqual({ total: capped.total, files: capped.files, listed: capped.tests.length, more: capped.more }, { total: 40, files: 4, listed: 15, more: 25 });
  const text = failureText(capped);
  assert.match(text, /^40 tests failed in 4 files:\n- tests\/0\.test\.ts :: fails 0\n {2}reason 0\n/);
  assert.match(text, /\n\+25 more$/);
  assert.equal(text.match(/ :: /g).length, 15);
  assert.doesNotMatch(failureText(summarizeFailures(many(15))), /more$/);
  assert.match(failureText(summarizeFailures(many(1))), /^1 test failed in 1 file:/);
});

test('a test that fails only with the change is listed first and marked, so it does not pass for an old failure', () => {
  const before = many(20);
  const both = summarizeFailures([...before, { file: 'tests/n.test.ts', name: 'broke now', reason: 'r' }], before);
  assert.deepEqual(both.tests[0], { file: 'tests/n.test.ts', name: 'broke now', reason: 'r', isNew: true });
  assert.equal(both.tests.filter((t) => t.isNew).length, 1);
  assert.match(failureText(both), /- tests\/n\.test\.ts :: broke now \(does not fail without the change\)/);
  // The other run ended before any test did, so it says nothing about which are new.
  assert.equal(summarizeFailures(many(2), []).tests.some((t) => t.isNew), false);
});
