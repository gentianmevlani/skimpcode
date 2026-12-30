import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { editHookTurn } from '../src/edit-hook-turn.mjs';
import { checkTool } from '../src/edit-hook.mjs';
import { closeWorkspace, warmWorkspace } from '../src/edit-precheck.mjs';

// Each edit passes on the original files. Together they introduce TS2322.
const original = 'export const price: number = 1;\n';
const updated = 'export const price: string = "one";\n';
const consumer = (type) => `import { price } from "./price"; const value: ${type} = price;\n`;

async function fixture(t) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'skimp-hook-overlap-')));
  t.after(async () => {
    await closeWorkspace(cwd);
    rmSync(cwd, { recursive: true, force: true });
  });
  const publish = (path, text) => writeFileSync(join(cwd, path), text);
  publish('tsconfig.json', '{"compilerOptions":{"strict":true,"types":[],"skipLibCheck":true}}');
  publish('price.ts', original);
  publish('consumer.ts', consumer('any'));
  assert.equal((await warmWorkspace(cwd)).status, 'READY');
  const turn = editHookTurn(cwd);
  const check = (tool_name, tool_input) =>
    checkTool(cwd, { cwd, hook_event_name: 'PreToolUse', tool_name, tool_input }, turn);
  const write = (file_path, content) => check('Write', { file_path, content });
  return { cwd, publish, turn, write, check };
}

test('a second native check cannot rely on a baseline missing the first checked write', async (t) => {
  const { write, publish, turn } = await fixture(t);
  assert.deepEqual(await write('price.ts', updated), {});
  const second = await write('consumer.ts', consumer('number'));
  // Even a CLI that publishes both exact byte sequences cannot earn success.
  publish('price.ts', updated);
  publish('consumer.ts', consumer('number'));
  const report = turn.finish();
  assert.equal(report.ok, false);
  assert.equal(second.hookSpecificOutput?.permissionDecision, 'deny');
  assert.equal(report.repaired, 0);
  assert.equal(report.proofs, undefined);
});

test('overlapping native checks cannot pass independently during a local diagnostic retry', async (t) => {
  const { cwd, write, turn, publish } = await fixture(t);
  // A different request keeps the first proposal waiting for its local retry.
  const warming = warmWorkspace(cwd, ['consumer.ts']);
  const first = write('price.ts', updated);
  await warming;
  const second = write('consumer.ts', consumer('number'));
  const results = await Promise.all([first, second]);
  publish('price.ts', updated);
  publish('consumer.ts', consumer('number'));
  assert.equal(results[1].hookSpecificOutput?.permissionDecision, 'deny');
  assert.equal(turn.finish().ok, false);
});

test('a sequential native check sees the first published change when validating its importer', async (t) => {
  const { cwd, write, publish, turn } = await fixture(t);
  assert.deepEqual(await write('price.ts', updated), {});
  publish('price.ts', updated);
  const second = await write('consumer.ts', consumer('number'));
  assert.equal(second.hookSpecificOutput?.permissionDecision, 'deny');
  assert.match(second.hookSpecificOutput.permissionDecisionReason, /consumer\.ts.*TS2322/);
  assert.equal(readFileSync(join(cwd, 'consumer.ts'), 'utf8'), consumer('any'));
  assert.deepEqual(await write('consumer.ts', consumer('string')), {});
  publish('consumer.ts', consumer('string'));
  const report = turn.finish();
  assert.equal(report.ok, true, report.reason);
  assert.equal(report.repaired, 1);
});

for (const [name, externalFile, externalText, target, before] of [
  ['editing a changed importer', 'consumer.ts', consumer('number'), 'consumer.ts', consumer('number')],
  ['revisiting the original export', 'consumer.ts', consumer('number'), 'price.ts', updated],
  ['adding a new source externally', 'extra.ts', 'const extra: number = "bad";\n', 'price.ts', updated],
]) {
  test(`a later native check cannot adopt external drift by ${name}`, async (t) => {
    const { write, publish, turn } = await fixture(t);
    assert.deepEqual(await write('price.ts', updated), {});
    publish('price.ts', updated);
    // A fresh baseline for the comment alone would accept the external TS2322.
    publish(externalFile, externalText);
    const after = before + '// comment\n';
    const verdict = await write(target, after);
    if (!verdict.hookSpecificOutput) publish(target, after);
    else assert.equal(verdict.hookSpecificOutput.permissionDecision, 'deny');
    const report = turn.finish();
    assert.equal(report.ok, false);
    if (!verdict.hookSpecificOutput) assert.equal(report.unconfirmed, true);
    assert.equal(report.repaired, 0);
    assert.equal(report.proofs, undefined);
  });
}

test('one native apply_patch checks both files together and allows a coordinated repair', async (t) => {
  const { check, publish, turn } = await fixture(t);
  const patch = (type) => check('apply_patch', {
    command: '*** Begin Patch\n' +
      `*** Update File: price.ts\n@@\n-${original}+${updated}` +
      `*** Update File: consumer.ts\n@@\n-${consumer('any')}+${consumer(type)}` +
      '*** End Patch',
  });
  const denied = await patch('number');
  assert.equal(denied.hookSpecificOutput?.permissionDecision, 'deny');
  assert.match(denied.hookSpecificOutput.permissionDecisionReason, /consumer\.ts.*TS2322/);
  assert.deepEqual(await patch('string'), {});
  publish('price.ts', updated);
  publish('consumer.ts', consumer('string'));
  const report = turn.finish();
  assert.equal(report.ok, true, report.reason);
  assert.equal(report.repaired, 1);
  assert.equal(report.protocol, 'apply_patch');
});
