import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { normalizeSigningKeyPair } from '../../sdk/src/receipt.mjs';
import { acquireEditHook, observeNativeEdits } from '../src/edit-hook.mjs';
import { nativeEditHistory } from '../src/native-edit-history.mjs';
import { createWorkspaceHost } from '../src/index.mjs';

const modelId = 'offline-fixture';
const providerId = 'claude-code';
const file = 'private-notes.txt';

// Only the agent response is local test input. Go through the real hook socket,
// file authorization, readback, host signer and persistent state ledger.
async function publish(root, content, mixed = false) {
  const hook = await acquireEditHook(root, 0);
  const propose = async (tool_name, tool_input) => {
    const socket = createConnection({ path: hook.env.SKIMPCODE_EDIT_SOCKET });
    socket.end(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name, tool_input, cwd: root }));
    const chunks = [];
    for await (const chunk of socket) chunks.push(chunk);
    assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString('utf8')), {});
  };
  try {
    await propose('Write', { file_path: file, content });
    writeFileSync(join(root, file), content);
    if (mixed) {
      await propose('Edit', { file_path: file, old_string: content, new_string: content + '!' });
      writeFileSync(join(root, file), content + '!');
    }
    return hook.finish();
  } finally {
    hook.release();
  }
}

async function setup(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'skimp-edit-history-')));
  const root = join(dir, 'project');
  mkdirSync(root);
  execFileSync('git', ['-c', 'core.hooksPath=/dev/null', 'init', '-q'], { cwd: root });
  let host;
  let run;
  const options = {
    workspaceRoot: root, stateDir: join(dir, 'state'), loadEcosystem: false,
    signingKeyPair: normalizeSigningKeyPair(), providers: { [providerId]: () => run() },
  };
  const open = async () => {
    await host?.close();
    host = await createWorkspaceHost(options);
    assert.equal((await host.openProject(root, { waitForReflexes: false })).ok, true);
  };
  t.after(async () => { await host?.close(); rmSync(dir, { recursive: true, force: true }); });
  await open();
  const command = (type, payload) => host.handleBridgeCommand({ type: 'workspace.' + type, payload });
  const { conversationId } = (await command('createConversation', { providerId, modelId })).conversation;
  return {
    root, open, conversationId, command, get host() { return host; },
    history: async () => (await host.getGovernanceAndEconomics()).economics.editHistory,
    send(fn) {
      run = async () => ({ text: 'Fixture output', modelId, providerId, ...await fn() });
      return command('sendMessage', { conversationId, prompt: 'Write this private message to the notes file.' });
    },
  };
}

test('native edit history accepts only this invocation’s original report, once, in its original checkout', async t => {
  const f = await setup(t);
  const a = observeNativeEdits();
  const b = observeNativeEdits();
  const report = await a.run(() => publish(f.root, 'one'));
  assert.equal(a.consume(f.root, structuredClone(report)), false);
  assert.equal(b.consume(f.root, report), false);
  assert.equal(a.consume(f.root, report), true);
  assert.equal(a.consume(f.root, report), false);
  const altered = await a.run(() => publish(f.root, 'two'));
  altered.protocol = 'apply_patch';
  assert.equal(a.consume(f.root, altered), false);
  const moved = await a.run(() => publish(f.root, 'three'));
  renameSync(f.root, f.root + '-old');
  mkdirSync(f.root);
  assert.equal(a.consume(f.root, moved), false);
});

test('native edits survive restart with checked counts, source privacy and unknown prices preserved', async t => {
  const f = await setup(t);
  const first = await f.send(async () => ({
    editVerification: await publish(f.root, 'private body'), tokensUsed: 45, usage: { costUsd: 0.002 },
  }));
  assert.equal(first.ok, true, first.reason);
  const second = await f.send(async () => ({ editVerification: await publish(f.root, 'updated', true) }));
  assert.equal(second.ok, true, second.reason);
  const history = await f.history();
  const row = { providerId, modelId, outcome: 'published', rejected: 0, typeRejections: 0, contractRejections: 0 };
  assert.deepEqual(history.runs.map(({ at, ...rest }) => rest), [
    { ...row, checks: 2, protocol: 'mixed', tokensUsed: null, inferenceUsd: null },
    { ...row, checks: 1, protocol: 'write', tokensUsed: 45, inferenceUsd: 0.002 },
  ]);
  assert.ok(!JSON.stringify(history).includes('private'));
  const copy = structuredClone(history);
  history.runs[1].checks = 500;
  const conv = f.host.conversations.get(f.conversationId);
  conv.turns[0].tokensUsed = 1;
  conv.turns[0].executedModelId = 'forged';
  assert.deepEqual(await f.history(), copy);
  await f.open();
  assert.deepEqual(await f.history(), copy);
  const ledger = f.host.runtime.state.verifyLedger();
  for (const changes of [{ valid: false }, { signaturesVerified: 0 }, { lastEventHash: 'wrong' }]) {
    const data = nativeEditHistory(f.host, { ...ledger, ...changes });
    assert.equal(data.status, 'unavailable');
    assert.deepEqual(data.runs, []);
  }
  const { conversationId } = f;
  assert.ok((await f.command('setConversationArchived', { conversationId, archived: true })).ok);
  assert.deepEqual((await f.history()).runs, []);
  assert.ok((await f.command('setConversationArchived', { conversationId, archived: false })).ok);
  assert.deepEqual(await f.history(), copy);
  const restored = f.host.conversations.get(conversationId);
  assert.ok((await f.command('deleteConversation', { conversationId })).ok);
  f.host.conversations.set(conversationId, restored);
  assert.deepEqual((await f.history()).runs, []);
});

test('sidecar drift after relay readback blocks signing and does not become a verified outcome', async t => {
  const f = await setup(t);
  const result = await f.send(async () => {
    const report = await publish(f.root, 'exact text');
    assert.equal(report.ok, true);
    writeFileSync(join(f.root, file + '.islx'), 'new contract');
    return { text: 'Wrote the file. Run it next.', editVerification: report, tokensUsed: 11 };
  });
  assert.equal(result.code, 'NATIVE_EDIT_UNVERIFIED');
  assert.equal(result.ok, false);
  // The agent's own answer survives; the reason is the turn's error.
  assert.equal(result.turn.assistantText, 'Wrote the file. Run it next.');
  assert.match(result.turn.error, /changed before verification/);
  assert.equal(result.turn.receiptVerified, false);
  assert.equal(result.turn.receipt, undefined);
  assert.equal(result.turn.verification.nativeEdits.unconfirmed, true);
  assert.equal(readFileSync(join(f.root, file), 'utf8'), 'exact text');
  assert.ok((await f.history()).runs.every(row => row.outcome === 'unverified'));
});

test('copied or pre-recorded reports do not become model evidence, even when disk still matches', async t => {
  const f = await setup(t);
  const previous = await publish(f.root, 'first');
  for (const fn of [async () => previous, async () => structuredClone(await publish(f.root, 'second'))]) {
    const result = await f.send(async () => ({ editVerification: await fn(), tokensUsed: 10 }));
    assert.ok(result.turn?.verification?.nativeEdits);
    assert.equal(result.code, 'NATIVE_EDIT_UNVERIFIED');
    assert.equal(result.ok, false);
    assert.equal(result.turn.receiptVerified, false);
    assert.equal(result.turn.receipt, undefined);
    assert.deepEqual((await f.history()).runs, []);
  }
});

test('ledger updates, rollback and replacing the checkout with the same path remove edit evidence', async t => {
  const f = await setup(t);
  const write = value => f.send(async () => ({ editVerification: await publish(f.root, value), tokensUsed: 6 }));
  const original = await write('first');
  const state = f.host.runtime.state;
  const entity = state.getEntity('turn', original.turn.turnId);
  assert.equal((await f.history()).runs.length, 1);
  assert.ok(f.host._upsertWorkspaceEntity('turn', entity.entityId, { ...entity.state, tokensUsed: 100 }).ok);
  assert.deepEqual((await f.history()).runs, []);
  await write('second');
  const before = f.host.runtime.stateRuntime.seq;
  await write('third');
  assert.equal((await f.history()).runs.length, 2);
  assert.equal((await f.host.rollbackWorkspace(before)).ok, true);
  assert.deepEqual((await f.history()).runs, []);
  await write('fourth');
  assert.equal((await f.history()).runs.length, 1);
  renameSync(f.root, f.root + '-moved');
  mkdirSync(f.root);
  assert.deepEqual((await f.history()).runs, []);
});

test('rechecks the signed ledger after a same-length rewrite and limits history to the last 256 turns', async t => {
  const f = await setup(t);
  await f.send(async () => ({ editVerification: await publish(f.root, 'fixture example'), tokensUsed: 13 }));
  const history = await f.history();
  assert.equal(history.runs[0].tokensUsed, 13);
  const log = join(f.host.stateDir, 'state', 'events.jsonl');
  const original = readFileSync(log, 'utf8');
  const altered = original.replaceAll('"tokensUsed":13', '"tokensUsed":17');
  assert.notEqual(altered, original);
  assert.equal(altered.length, original.length);
  try {
    writeFileSync(log, altered);
    const corrupted = await f.history();
    assert.equal(corrupted.status, 'unavailable');
    assert.deepEqual(corrupted.runs, []);
  } finally {
    writeFileSync(log, original);
  }
  assert.deepEqual(await f.history(), history);
  const anotherTurn = i => f.host._upsertWorkspaceEntity('turn', 'plain-' + i, { turnId: 'plain-' + i });
  for (let i = 1; i <= 255; i++) assert.ok(anotherTurn(i).ok);
  assert.deepEqual(await f.history(), history);
  assert.ok(anotherTurn(256).ok);
  const cutoff = await f.history();
  assert.equal(cutoff.limited, true);
  assert.deepEqual(cutoff.runs, []);
});
