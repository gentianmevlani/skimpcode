import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { closeWorkspace } from '../src/edit-precheck.mjs';
import { reviewFunction } from '../src/saved-functions.mjs';

const request = { path: 'price.ts', title: 'Double cents' };
const source = 'export function double(x: number): number { return x * 2; }';
function setup(t, onCheck) {
  const root = mkdtempSync(join(tmpdir(), 'skimp-saved-diagnostics-'));
  const host = {
    workspaceRoot: root,
    liveBindings: { leaseExpiresAtMs: Date.now() + 60_000 },
    runtime: { state: { getEntity: () => null } },
  };
  writeFileSync(join(root, request.path), source);
  writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, types: [], skipLibCheck: true } }));
  writeFileSync(join(root, 'price.islx.json'), JSON.stringify({
    fnName: 'double', params: ['x'],
    normativeContract: { preconditions: ['input.x >= 0', 'input.x <= 100'], postconditions: ['result.value == input.x * 2'] },
    independentTestVectors: [{ args: [3], expected: 6 }, { args: [9], expected: 18 }],
  }));

  // Delay only delivery. The actual worker, disk checks, sidecar, and ISLX
  // proof still run on the first captured proposal.
  const sent = [];
  const send = Worker.prototype.postMessage;
  t.mock.method(Worker.prototype, 'postMessage', function (message, ...rest) {
    if (message?.op !== 'check') return send.call(this, message, ...rest);
    sent.push(message.edits.length ? 'preview' : 'warm');
    if (!message.edits.length) return send.call(this, message, ...rest);
    onCheck(host, () => send.call(this, message, ...rest));
  });
  t.after(async () => {
    await closeWorkspace(root);
    rmSync(root, { recursive: true, force: true });
  });
  return { run: () => reviewFunction(host, request), root, sent };
}

test('Saved collects a late answer without another warmup or overlay and still checks the sidecar', async t => {
  const { run, root, sent } = setup(t, (_, deliver) => setTimeout(deliver, 160));
  const result = await run();
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(result.review.examples, [{ args: [3], expected: 6 }, { args: [9], expected: 18 }]);
  assert.deepEqual(sent, ['warm', 'preview']);
  assert.equal(readFileSync(join(root, request.path), 'utf8'), source);
});

test('Saved stops polling when the captured sidecar changes or project lease expires', async t => {
  let expire = false;
  const { run, root } = setup(t, host => {
    if (expire) host.liveBindings.leaseExpiresAtMs = 0;
    else writeFileSync(join(root, 'price.islx.json'), '{}');
  });
  assert.equal((await run()).code, 'SAVED_FUNCTION_CHANGED');
  await closeWorkspace(root);
  expire = true;
  assert.equal((await run()).code, 'PROJECT_EXPIRED');
});

test('Saved reports an explicit pending reason and cannot issue a review when the worker stalls', async t => {
  const { run, sent } = setup(t, () => {});
  const result = await run();
  assert.equal(result.ok, false);
  assert.equal(result.code, 'DIAGNOSTICS_PENDING');
  assert.match(result.reason, /review/i);
  assert.equal(result.review, undefined);
  assert.deepEqual(sent, ['warm', 'preview']);
});
