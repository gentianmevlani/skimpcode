import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyFix, recallFixes, recordFix, similarity } from '../src/fix-memory.mjs';

const TEST = "import test from 'node:test'; import assert from 'node:assert'; import { add } from '../add.mjs';\ntest('add', () => assert.equal(add(2, 3), 5));\n";

function repo() {
  const d = mkdtempSync(join(tmpdir(), 'fixmem-ws-'));
  writeFileSync(join(d, 'add.mjs'), 'export const add = (a, b) => a - b;\n');
  mkdirSync(join(d, 'tests'));
  writeFileSync(join(d, 'tests', 'add.test.mjs'), TEST);
  for (const a of [['init', '-q'], ['add', '-A'], ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init']]) execFileSync('git', a, { cwd: d });
  return d;
}

const TASK = 'add() in add.mjs subtracts instead of adding; make it return the sum.';
const RUN = ['node', '--test', 'tests/add.test.mjs'];

test('saves only a change whose tests pass, then recalls and applies it in a fresh copy', () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'fixmem-state-'));
  const ws = repo();
  assert.equal(recordFix({ stateDir, workspaceRoot: ws, task: TASK, testCommand: RUN }).code, 'NO_CHANGE');
  writeFileSync(join(ws, 'add.mjs'), 'export const add = (a, b) => a * b;\n');
  assert.equal(recordFix({ stateDir, workspaceRoot: ws, task: TASK, testCommand: RUN }).code, 'TESTS_FAILED');
  assert.equal(recordFix({ stateDir, workspaceRoot: ws, task: TASK, testCommand: ['sh', '-c', 'true'] }).code, 'BAD_TEST_COMMAND');
  writeFileSync(join(ws, 'add.mjs'), 'export const add = (a, b) => a + b;\n');
  writeFileSync(join(ws, 'tests', 'more.test.mjs'), TEST); // new files are part of the fix
  const both = [...RUN, 'tests/more.test.mjs'];
  const saved = recordFix({ stateDir, workspaceRoot: ws, task: TASK, testCommand: both });
  assert.equal(saved.code, 'FIX_SAVED');
  assert.deepEqual(saved.files.sort(), ['add.mjs', 'tests/more.test.mjs']);
  assert.equal(execFileSync('git', ['diff', '--cached', '--name-only'], { cwd: ws, encoding: 'utf8' }), ''); // real index untouched

  const fresh = repo();
  assert.equal(recallFixes({ stateDir, task: 'Write a README for the project' }).code, 'NO_MATCH');
  const { matches } = recallFixes({ stateDir, task: TASK });
  assert.equal(matches[0].id, saved.id);
  assert.equal(applyFix({ stateDir, workspaceRoot: fresh, id: saved.id }).code, 'FIX_APPLIED');
  assert.equal(readFileSync(join(fresh, 'add.mjs'), 'utf8'), 'export const add = (a, b) => a + b;\n');
  execFileSync(both[0], both.slice(1), { cwd: fresh, stdio: 'pipe' });
  assert.equal(applyFix({ stateDir, workspaceRoot: fresh, id: saved.id }).code, 'DOES_NOT_APPLY'); // already applied
  assert.equal(applyFix({ stateDir, workspaceRoot: fresh, id: 'nope' }).code, 'UNKNOWN_FIX');
});

test('similarity ignores filler words', () => {
  assert.equal(similarity(TASK, TASK), 1);
  assert.ok(similarity('Fix the bug in the tests', 'Make the tests pass, fix the code') === 0);
});
