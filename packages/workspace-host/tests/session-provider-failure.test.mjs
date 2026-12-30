import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { FlowAuthorityCoordinator } from '../src/flow-authority.mjs';
import { PersistentSessionManager } from '../src/session-manager.mjs';
import { TransactionalRecoveryEngine } from '../src/transactional-recovery.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'skimp-session-'));
  const workspaceRoot = join(dir, 'repo');
  const stateDir = join(dir, 'state');
  mkdirSync(workspaceRoot);
  const path = join(workspaceRoot, 'sample.txt');
  writeFileSync(path, 'original');
  const manager = new PersistentSessionManager({
    workspaceRoot, stateDir,
    flowAuthority: new FlowAuthorityCoordinator({ workspaceRoot }),
    recoveryEngine: new TransactionalRecoveryEngine({ workspaceRoot, stateDir }),
  });
  t.after(async () => { await manager.close(); rmSync(dir, { force: true, recursive: true }); });
  const run = customRunner => manager.executeInteractiveTurn({
    requestId: 'req_test', prompt: 'Update sample.txt', proposedEdits: [{ path: 'sample.txt', content: 'changed' }], customRunner,
  });
  return { manager, run, read: () => readFileSync(path, 'utf8'), path };
}

test('provider failure cannot roll back a concurrent editor change as its own', async t => {
  const { run, read, path } = fixture(t);
  await assert.rejects(run(async () => {
    assert.equal(read(), 'changed');
    writeFileSync(path, 'edited independently');
    throw new Error('Provider stopped');
  }), err => {
    assert.equal(err.rollback.code, 'ROLLBACK_CONFLICT_BLOCKED');
    return true;
  });
  assert.equal(read(), 'edited independently');
});

test('a structured failure rolls back host edits without saving a provider thread or committing a successful turn', async t => {
  const { manager, run, read } = fixture(t);
  const usage = { input: 5, output: 3, cacheRead: 2, cacheWrite: 1, costUsd: 0.01 };
  await assert.rejects(run(async ({ onDelta }) => {
    assert.equal(read(), 'changed');
    onDelta('Partial');
    return { ok: false, code: 'INCOMPLETE', reason: 'Provider stopped', text: 'Partial', tokensUsed: 11, cachedTokens: 2,
      usage, providerSessionId: 'failed-thread', providerUsage: { total: 11 } };
  }), err => {
    assert.equal(err.message, 'Provider stopped');
    assert.equal(err.code, 'INCOMPLETE');
    assert.equal(err.tokensUsed, 11);
    assert.equal(err.cachedTokens, 2);
    assert.deepEqual(err.usage, usage);
    assert.equal(err.rollback.ok, true);
    assert.equal(err.toolCalls[0].name, 'write_file');
    return true;
  });
  assert.equal(read(), 'original');
  const session = await manager.ensureSession();
  assert.equal(session.activeRun, null);
  assert.equal(session.providerSessionId, null);
  assert.equal(session.providerUsage, undefined);
  assert.deepEqual(session.checkpointIds, []);
  assert.equal((await run(async () => ({ text: 'OK', tokensUsed: 2 }))).ok, true);
  assert.equal(read(), 'changed');
});

test('custom runners cannot assert native edit verification', async t => {
  const { run } = fixture(t);
  const out = await run(async () => ({
    text: 'OK', tokensUsed: 2, editVerification: { ok: true, checks: 1, paths: ['sample.txt'] },
  }));
  assert.equal(out.ok, true);
  assert.equal(out.verification?.nativeEdits, undefined);
});

test('explicit negative statuses and missing terminal results cannot be upgraded to success', async t => {
  const { run, read } = fixture(t);
  for (const result of [{ status: 'failed' }, { status: 'EXECUTION_FAILED' }, { status: 'UNVERIFIED' }, { status: 'BLOCKED' },
    { success: false }, { is_error: true }, { isError: true }, { decision: 'REFUSED' }, null, undefined]) {
    await assert.rejects(run(async () => result));
    assert.equal(read(), 'original');
  }
  await assert.rejects(run(async () => ({
    tokensUsed: 0, output: { ok: false, code: 'ERROR', tokensUsed: 17, cachedTokens: 2 },
  })), { code: 'ERROR', tokensUsed: 17, cachedTokens: 2 });
  assert.equal(read(), 'original');
});

test('thrown errors carry billed tokens and latest streamed usage without double counting', async t => {
  const { run, read } = fixture(t);
  const usage = { input: 4, output: 2, cacheRead: 4, cacheWrite: 1, costUsd: 0.012 };
  await assert.rejects(run(async ({ onUsage }) => {
    onUsage({ ...usage, output: 1 });
    onUsage(usage);
    throw Object.freeze(new Error('Connection closed'));
  }), { message: 'Connection closed', usage, tokensUsed: 11, cachedTokens: 4 });
  assert.equal(read(), 'original');
  await assert.rejects(run(async () => {
    throw Object.assign(new Error('Failed after billing'), { metrics: { tokensUsed: 13 } });
  }), { message: 'Failed after billing', tokensUsed: 13 });
  assert.equal(read(), 'original');
});

for (const next of [
  { providerId: 'claude-code', modelId: 'auto' },
  { providerId: 'codex', modelId: 'login:other' },
]) {
  test(`late reply cannot reclaim a thread after switching to ${next.providerId}/${next.modelId} and back`, async t => {
    const { manager } = fixture(t);
    const original = { providerId: 'codex', modelId: 'login:first' };
    await manager.configureSessionModel(undefined, original);
    const send = (requestId, customRunner) => manager.executeInteractiveTurn({ requestId, prompt: 'Discuss design', customRunner });
    const out = await send('old', async ({ session }) => {
      assert.equal(session.modelId, original.modelId);
      await manager.configureSessionModel(undefined, next);
      await manager.configureSessionModel(undefined, original);
      return { text: 'First answer', providerSessionId: 'stale', providerUsage: { sessionId: 'stale', lastContext: 123456 } };
    });
    assert.equal(out.ok, true);
    // The controller records the completed exchange before the next turn.
    manager.appendMessage(await manager.ensureSession(), { requestId: 'old', role: 'assistant', text: out.text });
    let captured;
    await send('new', async ({ session, prompt }) => {
      captured = { session, prompt };
      return { text: 'Second answer', providerSessionId: 'new' };
    });
    assert.equal(captured.session.providerSessionId, null);
    assert.equal(captured.session.providerUsage, null);
    assert.match(captured.prompt, /First answer/);
    assert.equal((await manager.ensureSession()).providerSessionId, 'new');
  });
}

test('fresh-thread estimate deducts measured input for every call and ignores incomplete readings', async t => {
  const { manager } = fixture(t);
  const session = await manager.ensureSession();
  for (const [calls, expected] of [[[2000, 180000, 230000], 188000], [[1, 400000], 0], [[5, null], 0], [[-1], 0]]) {
    session.providerSessionId = 'large';
    session.providerUsage = { sessionId: 'large', lastContext: 200000 };
    const out = await manager.executeInteractiveTurn({
      requestId: 'estimate' + calls[0], prompt: 'Summarize',
      customRunner: async () => ({ text: 'Summary', calls, tokensUsed: 500000 }),
    });
    assert.equal(out.savings?.tokens ?? 0, expected);
  }
});
