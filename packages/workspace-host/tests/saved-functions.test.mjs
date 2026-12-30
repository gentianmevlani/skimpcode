import test from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { normalizeSigningKeyPair } from '../../sdk/src/receipt.mjs';
import { createWorkspaceHost } from '../src/index.mjs';

const source = 'export function double(x: number): number { return x * 2; }';
const contract = {
  fnName: 'double',
  params: ['x'],
  normativeContract: {
    preconditions: ['input.x >= 0', 'input.x <= 10000'],
    postconditions: ['result.value == input.x * 2'],
  },
  independentTestVectors: [
    { args: [3], expected: 6 },
    { args: [9], expected: 18 },
  ],
};
const request = { path: 'price.ts', title: 'Compute double cents' };
async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'skimp-save-'));
  const root = join(dir, 'project');
  mkdirSync(root);
  const write = (name, text) => writeFileSync(join(root, name), text);
  write(request.path, source);
  write('price.islx.json', JSON.stringify(contract));
  write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, skipLibCheck: true, types: [] } }));
  const calls = [];
  const provider = async (input) => {
    calls.push(input);
    throw new Error('Unexpected model invocation.');
  };
  const options = {
    workspaceRoot: root,
    stateDir: join(dir, 'state'),
    signingKeyPair: normalizeSigningKeyPair(),
    loadEcosystem: false,
    providers: { 'claude-code': provider, default: provider },
    providerExecutor: provider,
    reverifySavedOnOpen: true,
  };
  let host;
  const restart = async (editSnapshot) => {
    await host?.close();
    if (editSnapshot) {
      const file = join(options.stateDir, 'conversations.json');
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      editSnapshot(saved.conversations.find(c => c.conversationId === saved.activeConversationId));
      writeFileSync(file, JSON.stringify(saved));
    }
    host = await createWorkspaceHost(options);
    const result = await host.openProject(root, { waitForReflexes: false });
    assert.equal(result.ok, true);
    return result;
  };
  const send = (op, payload = {}) => host.handleBridgeCommand({ type: 'workspace.' + op, payload });
  t.after(async () => {
    await host?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await restart();
  async function save() {
    const r = await send('reviewFunction', request);
    assert.equal(r.ok, true, JSON.stringify(r));
    const res = await send('saveFunction', { ...request, reviewHash: r.review.reviewHash });
    assert.equal(res.ok, true, JSON.stringify(res));
    return res.capabilityId;
  }
  return {
    root,
    dir,
    send,
    write,
    get host() {
      return host;
    },
    restart,
    save,
    calls,
  };
}

async function regressed(t) {
  const f = await fixture(t);
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-C', f.root, ...args], {
    env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'test@example.invalid' },
  });
  git('init', '-q');
  git('add', '--', request.path);
  const capabilityId = await f.save();
  await f.send('createConversation', { providerId: 'claude-code' });
  const broken = source.replace('* 2', '* 3');
  f.write(request.path, broken);
  const read = () => readFileSync(join(f.root, request.path), 'utf8');
  const review = () => f.send('reviewFunctionRepair', { capabilityId });
  const apply = (reviewHash, extra = {}) => f.send('applyFunctionRepair', { capabilityId, reviewHash, ...extra });
  return { f, git, capabilityId, broken, read, review, apply };
}

test('approved expression repair requires current review, earns a signed checkpoint and survives restart', async t => {
  const { f, capabilityId, broken, read, review, apply } = await regressed(t);
  await f.restart();
  const preview = await review();
  assert.equal(preview.ok, true, preview.reason);
  const { reviewHash, ...shown } = preview.review;
  assert.deepEqual(shown, { capabilityId, ...request, contractPath: 'price.islx.json', source: 'index',
    conversationId: f.host.activeConversationId, beforeExpression: 'x * 3', afterExpression: 'x * 2', failed: 2, tests: 2 });
  assert.equal(read(), broken);
  assert.equal((await apply(reviewHash, { content: 'injected' })).code, 'INVALID_FUNCTION_REQUEST');
  assert.equal((await apply('0'.repeat(64))).ok, false);
  assert.equal(read(), broken);
  const current = await review();
  const result = await apply(current.review.reviewHash);
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.restored, true);
  assert.equal(read(), source);
  assert.equal((await apply(current.review.reviewHash)).ok, false);
  const checkpoint = f.host.recoveryEngine.getCheckpoint(result.checkpointId);
  assert.equal(checkpoint.status, 'COMMITTED');
  assert.equal(checkpoint.verification.precheck.contracts, 'VERIFIED');
  assert.equal(checkpoint.verification.repair.modelInvoked, false);
  const stored = f.host.runtime.state.getEntity('checkpoint', result.checkpointId).state;
  assert.equal(stored.repair.capabilityId, capabilityId);
  assert.equal(stored.repair.reviewHash, current.review.reviewHash);
  assert.equal(stored.repair.failed, 2);
  assert.equal(stored.repair.tokensUsed, 0);
  assert.ok(!JSON.stringify(stored).includes('x *'));
  assert.ok(f.host.runtime.state.verifyLedger().valid);
  await f.restart();
  const answer = await f.send('sendMessage', { prompt: '/local double(47)' });
  assert.equal(answer.receiptVerified, true, answer.reason);
  assert.equal(answer.output.result, 94);
  assert.equal(f.calls.length, 0);
});

test('approved expression repair stops on file, project, conversation and authority changes', async t => {
  const { f, capabilityId, broken, read, review, apply } = await regressed(t);
  const preview = await review();
  assert.ok(preview.ok, preview.reason);
  const stale = preview.review.reviewHash;
  await f.restart();
  assert.equal((await apply(stale)).ok, false, 'review cannot travel to another host');
  const hash = async () => (await review()).review.reviewHash;
  const previous = await hash();
  assert.notEqual(previous, stale);
  await f.send('createConversation', { providerId: 'claude-code' });
  assert.equal((await apply(previous)).ok, false);
  const old = await hash();
  f.write(request.path, source.replace('* 2', '* 4'));
  assert.equal((await apply(old)).ok, false);
  assert.equal(read(), source.replace('* 2', '* 4'));
  f.write(request.path, broken);
  const settings = await hash();
  f.write('package.json', '{}');
  assert.equal((await apply(settings)).ok, false);
  assert.equal((await review()).ok, false);
  rmSync(join(f.root, 'package.json'));
  const locked = await hash();
  const conv = f.host.conversations.get(f.host.activeConversationId);
  conv.locks = { scope: ['other'] };
  assert.equal((await apply(locked)).ok, false);
  conv.locks = null;
  const strict = await hash();
  f.host.flowAuthority.setMode('strict');
  assert.equal((await apply(strict)).ok, false);
  f.host.flowAuthority.setMode('flow');
  const revoked = await hash();
  assert.ok((await f.send('forgetFunction', { capabilityId })).ok);
  assert.equal((await apply(revoked)).ok, false);
  assert.equal((await review()).ok, false);
  assert.equal(read(), broken);
  assert.equal(f.calls.length, 0);
});

test('approved expression repair binds staged changes under HEAD and permits same-session undo', async t => {
  const { f, git, capabilityId, broken, read, review, apply } = await regressed(t);
  git('commit', '-qm', 'approved in disposable project');
  const stage = n => {
    f.write(request.path, source.replace('* 2', '* ' + n));
    git('add', request.path);
    f.write(request.path, broken);
  };
  stage(4);
  const previous = await review();
  assert.equal(previous.review.source, 'HEAD');
  stage(5);
  assert.equal((await apply(previous.review.reviewHash)).code, 'REVIEW_CHANGED');
  assert.equal(read(), broken);
  const fresh = await review();
  const result = await apply(fresh.review.reviewHash);
  assert.ok(result.ok, result.reason);
  assert.equal(read(), source);
  assert.equal(git('show', ':' + request.path).toString(), source.replace('* 2', '* 5'));
  const payload = { checkpointId: result.checkpointId };
  const conv = f.host.conversations.get(f.host.activeConversationId);
  conv.locks = { scope: ['other'] };
  assert.equal((await f.send('previewRollback', payload)).canRollback, false);
  assert.equal((await f.send('executeRollback', payload)).ok, false);
  assert.equal(read(), source);
  conv.locks = null;
  assert.equal((await f.send('previewRollback', payload)).canRollback, true);
  const undone = await f.send('executeRollback', payload);
  assert.equal(undone.ok, true, undone.reason);
  assert.equal(read(), broken);
  assert.equal((await f.send('sendMessage', { prompt: '/local double(6)' })).ok, false);
  assert.equal((await apply(fresh.review.reviewHash)).ok, false);
  assert.ok((await f.send('forgetFunction', { capabilityId })).ok);
  assert.equal((await f.send('redoRecovery', { rollbackId: undone.rollbackId })).code, 'REPAIR_REVIEW_REQUIRED');
  assert.equal(read(), broken);
  assert.equal(f.calls.length, 0);
});

test('approved expression repair checks expiry at publication and reports uncertain checkpoint writes', async t => {
  const { f, broken, read, review, apply } = await regressed(t);
  const recovery = f.host.recoveryEngine;
  const first = (await review()).review.reviewHash;
  const now = Date.now();
  const begin = recovery.beginCheckpoint.bind(recovery);
  let clock;
  const expire = t.mock.method(recovery, 'beginCheckpoint', input => {
    const id = begin(input);
    clock = t.mock.method(Date, 'now', () => now + 301_000);
    return id;
  });
  try {
    assert.equal((await apply(first)).ok, false);
    assert.equal(expire.mock.callCount(), 1);
    assert.equal(read(), broken);
    assert.equal(recovery.listCheckpoints().length, 0);
  } finally {
    clock?.mock.restore();
    expire.mock.restore();
  }
  const next = (await review()).review.reviewHash;
  t.mock.method(recovery, 'finalizeCheckpoint', () => { throw new Error('local storage unavailable'); });
  const result = await apply(next);
  assert.equal(result.code, 'REPAIR_UNCONFIRMED');
  assert.equal(result.ok, false);
  assert.match(result.checkpointId, /^ckpt_/);
  assert.equal(read(), source);
  assert.equal(result.restored, undefined);
  assert.equal(f.calls.length, 0);
});

test('verified local source survives restart, receives new input and earns a fresh signed zero-inference receipt', async (t) => {
  const f = await fixture(t);
  const id = await f.save();
  const saved = await f.send('listSavedFunctions');
  assert.equal(saved.items.length, 1, JSON.stringify(saved));
  assert.deepEqual(saved.items[0].params, ['x']);
  assert.equal(saved.items[0].active, true);
  const call = (x) =>
    f.send('sendMessage', { prompt: request.title, capabilityId: id, expectedCapabilityId: id, inputs: { x } });
  const first = await call(13);
  assert.equal(first.receiptVerified, true, JSON.stringify([first.status, first.code, first.reason]));
  assert.ok(Object.values(first.output).includes(26));
  const restarted = await f.restart();
  assert.equal(restarted.reverified[0]?.restored, true, JSON.stringify(restarted.reverified));
  await f.send('createConversation', { providerId: 'claude-code' });
  const next = await call(731);
  assert.equal(next.receiptVerified, true, JSON.stringify([next.status, next.code, next.reason]));
  assert.notEqual(first.receipt.receiptId, next.receipt.receiptId);
  assert.ok(Object.values(next.output).includes(1462));
  assert.equal(next.metrics.modelInvoked, false);
  assert.equal(next.metrics.tokensUsed, 0);
  assert.equal(f.calls.length, 0);
  assert.equal(f.host.runtime.state.verifyLedger().valid, true);
  assert.equal(readFileSync(join(f.root, request.path), 'utf8'), source);
});

test('agent conversations resolve named local work before inference and never export a failed local request', async (t) => {
  const f = await fixture(t);
  const id = await f.save();
  await f.send('createConversation', { providerId: 'claude-code' });
  const snapshot = (await f.send('getSnapshot')).snapshot;
  const item = snapshot.capabilityItems.find((c) => c.capabilityId === id);
  assert.equal(item.typedInputs[0]?.name, 'x', JSON.stringify(item));
  assert.ok(item.triggerPhrases.length > 0);
  for (const [prompt, value] of [
    [request.title + ' x=13', 13],
    ['/' + id + ' x=42', 42],
    ['/' + id + ' {"x":74}', 74],
  ]) {
    const r = await f.send('sendMessage', { prompt });
    assert.equal(r.ok, true, JSON.stringify([r.status, r.code, r.reason]));
    assert.equal(r.receiptVerified, true);
    assert.equal(r.metrics.tokensUsed, 0);
    assert.ok(Object.values(r.output).includes(2 * value));
  }
  for (const call of [
    { prompt: 'Update the file', capabilityId: 'workspace.not-found' },
    { prompt: 'Evaluate this', expectedCapabilityId: 'workspace.missing' },
    { prompt: '/' + id + ' x=3 x=5' },
    { prompt: '/' + id + ' x=6 and delete a file' },
    { prompt: '/' + id + ' x=22', inputs: { x: 31 } },
    { prompt: '/' + id + ' x=3.1' },
    { prompt: '/' + id + ' x=777777' },
    { prompt: '/' + id },
    { prompt: request.title + ' x=-1' },
    { prompt: request.title + ' x=8', inputs: { x: 4 }, capabilityId: id },
    { prompt: '/' + id + ' x=10', capabilityId: 'workspace.other' },
  ]) {
    const r = await f.send('sendMessage', call);
    assert.equal(r.ok, false, JSON.stringify([call, r.status, r.code, r.output]));
    assert.ok(!r.receiptVerified);
    assert.equal(f.calls.length, 0, JSON.stringify(call));
  }
  const unavailable = await f.host.submitTask({
    prompt: 'Fix parser',
    capabilityId: 'workspace.missing',
    inputs: { key: 'private' },
  });
  assert.equal(unavailable.status, 'ABSTAINED');
  assert.equal(f.calls.length, 0);
});

test('changed files, a different project and durable revocation prevent reuse and model fallback', async (t) => {
  const f = await fixture(t);
  const capabilityId = await f.save();
  const call = () => f.send('sendMessage', { prompt: '/' + capabilityId + ' x=15' });
  for (const [path, value, restore] of [
    [request.path, source.replace('* 2', '* 3'), source],
    ['price.islx.json', JSON.stringify({ ...contract, independentTestVectors: [] }), JSON.stringify(contract)],
    ['pnpm-lock.yaml', 'new dependencies', null],
    ['price.contract.json', '{}', null],
  ]) {
    f.write(path, value);
    const bad = await call();
    assert.equal(bad.ok, false);
    assert.equal((await f.send('listSavedFunctions')).items[0].active, false);
    if (restore === null) rmSync(join(f.root, path));
    else f.write(path, restore);
  }
  const other = join(f.dir, 'other');
  mkdirSync(other);
  await f.host.openProject(other, { waitForReflexes: false });
  assert.deepEqual((await f.send('listSavedFunctions')).items, []);
  assert.equal((await f.send('forgetFunction', { capabilityId })).ok, false);
  assert.equal((await call()).ok, false);
  await f.host.openProject(f.root, { waitForReflexes: false });
  const forgotten = await f.send('forgetFunction', { capabilityId });
  assert.equal(forgotten.ok, true, JSON.stringify(forgotten));
  assert.equal((await call()).ok, false);
  await f.restart();
  await f.send('createConversation', { providerId: 'claude-code' });
  assert.deepEqual((await f.send('listSavedFunctions')).items, []);
  assert.equal((await call()).ok, false);
  assert.equal((await f.send('sendMessage', { prompt: request.title + ' x=3' })).ok, false);
  assert.equal((await f.send('reverifyFunction', { capabilityId })).ok, false);
  assert.equal(f.calls.length, 0);
});

test('review is read-only, bound to exact files, and rejects untrusted evidence or weak examples', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.send('reviewFunction', { ...request, testsValidated: true })).ok, false);
  assert.equal((await f.send('reviewFunction', { ...request, path: '../outside.ts' })).ok, false);
  const reviewed = await f.send('reviewFunction', request);
  assert.equal(reviewed.ok, true, JSON.stringify(reviewed));
  assert.equal(reviewed.review.expression, 'x * 2');
  assert.deepEqual((await f.send('listSavedFunctions')).items, []);
  const save = { ...request, reviewHash: reviewed.review.reviewHash };
  assert.equal((await f.send('saveFunction', { ...save, candidateJs: source })).ok, false);
  f.write(request.path, source.replace('x * 2', 'x + x'));
  assert.equal((await f.send('saveFunction', save)).code, 'REVIEW_CHANGED');
  f.write(
    'price.islx.json',
    JSON.stringify({
      ...contract,
      independentTestVectors: [
        { args: [3], expected: 6 },
        { args: [3], expected: 6 },
      ],
    }),
  );
  assert.equal((await f.send('reviewFunction', request)).ok, false);
  f.write('price.islx.json', JSON.stringify(contract));
  f.write(request.path, source.replace('x * 2', 'x * 3'));
  assert.equal((await f.send('reviewFunction', request)).ok, false);
  assert.equal(f.host.runtime.capabilities.size().uniqueCapabilities, 0);
  assert.equal(f.calls.length, 0);
});

test('a file change after runtime execution invalidates the user-facing result and preview', async (t) => {
  const f = await fixture(t);
  const id = await f.save();
  const original = f.host.runtime.execute.bind(f.host.runtime);
  const prompt = '/' + id + ' x=18';
  const preview = async () => (await f.send('resolvePreview', { prompt })).preview;
  assert.equal((await preview()).decision, 'RESOLVE_CAPABILITY');
  t.mock.method(f.host.runtime, 'execute', async (input) => {
    const result = await original(input);
    f.write(request.path, source.replace('* 2', '* 3'));
    return result;
  });
  const result = await f.send('sendMessage', { prompt });
  assert.equal(result.code, 'SAVED_FUNCTION_CHANGED', JSON.stringify([result.code, result.reason]));
  assert.equal(result.status, 'UNVERIFIED');
  assert.ok(!result.receiptVerified && !result.receipt && !result.output);
  assert.equal((await preview()).decision, 'ABSTAIN');
  assert.equal(
    (await f.send('getSnapshot')).snapshot.capabilityItems.some((c) => c.capabilityId === id),
    false,
  );
  assert.equal(f.calls.length, 0);
});

test('local arguments and outputs stay out of titles, live steering and later model context even on a miss', async (t) => {
  const f = await fixture(t);
  const id = await f.save();
  const titles = [];
  f.host.sessionManager.titleWriter = async (prompt) => {
    titles.push(prompt);
    return 'Ordinary task';
  };
  const conversation = await f.send('createConversation', { providerId: 'claude-code', title: 'New thread' });
  const conversationId = conversation.conversation.conversationId;
  const secret = request.title + ' x=7543';
  const first = await f.send('sendMessage', { conversationId, prompt: secret });
  assert.equal(first.ok, true, first.reason);
  assert.equal(first.turn.localOnly, true);
  assert.equal(first.output.result, 15086);
  const symbol = 'What is double(9731)?';
  const local = await f.send('sendMessage', { conversationId, prompt: symbol });
  assert.equal(local.output?.result, 19462);
  assert.equal(local.turn.localOnly, true);
  for (const prompt of ['Please /' + id + ' x=7551', '/workspace.missing x=7351', 'double(8721 + 3)', '/local unknown(8231)']) {
    const r = await f.send('sendMessage', { conversationId, prompt });
    assert.equal(r.ok, false);
    assert.equal(r.turn.localOnly, true);
  }
  for (const mode of ['steer', 'queue', 'interrupt']) {
    assert.equal((await f.send('steerSession', { conversationId, prompt: symbol, mode })).code, 'LOCAL_FUNCTION_REQUIRES_TURN');
    const r = await f.send('steerSession', { conversationId, prompt: secret, mode });
    assert.equal(r.code, 'LOCAL_FUNCTION_REQUIRES_TURN');
  }
  const conflict = await f.send('sendMessage', {
    conversationId,
    prompt: secret,
    proposedEdits: [{ path: 'new.txt', content: 'test' }],
  });
  assert.equal(conflict.code, 'CONFLICTING_REQUEST');
  assert.deepEqual(titles, []);
  assert.deepEqual(f.calls, []);
  await f.restart();
  const contexts = [];
  const ordinary = await f.host.submitConversationTurn({
    conversationId,
    prompt: 'Write docs about JavaScript promises',
    customRunner: async (ctx) => {
      contexts.push(ctx);
      return { text: 'Done', tokensUsed: 3 };
    },
  });
  assert.equal(ordinary.ok, true, ordinary.reason);
  assert.equal(contexts.length, 1);
  const { prompt, freshPrompt, session } = contexts[0];
  assert.doesNotMatch(
    JSON.stringify([prompt, freshPrompt, session.messages, session.title, session.pendingQueue]),
    /7543|15086|7551|7351|9731|19462|8721|8231|workspace\.missing|Compute double cents/,
  );
  assert.match(freshPrompt, /JavaScript promises/);
});

test('pinned task inputs reject ambiguity and unsafe values before execution', async (t) => {
  const f = await fixture(t);
  const capabilityId = await f.save();
  const spy = t.mock.method(f.host.runtime, 'execute');
  for (const [suffix, inputs] of [
    [' x=9', { x: 8 }],
    [' x=2 x=2', {}],
    [' x=2, extra=4', {}],
    [' x=1.5', {}],
    [' x=9007199254740992', {}],
    ['', { x: '9' }],
    ['', { x: 2, y: 3 }],
    ['', {}],
    [' {"x":1,"x":2}', {}],
  ]) {
    const r = await f.host.submitTask({ prompt: request.title + suffix, capabilityId, inputs });
    assert.equal(r.status, 'ABSTAINED', JSON.stringify([suffix, inputs, r.code]));
    assert.equal(r.code, 'INVALID_FUNCTION_INPUT');
  }
  assert.equal(spy.mock.callCount(), 0);
  assert.equal(f.calls.length, 0);
});

test('fresh review renews expired evidence under a new id without reactivating the old lease', async (t) => {
  const f = await fixture(t);
  const original = await f.send('reviewFunction', request);
  assert.equal(original.ok, true, original.reason);
  const id = await f.save();
  const now = Date.now();
  const clock = t.mock.method(Date, 'now', () => now + 86_410_000);
  assert.equal((await f.send('sendMessage', { prompt: '/' + id + ' x=8', nowMs: now })).code, 'UNTRUSTED_CLOCK');
  assert.equal(
    (await f.host.submitTask({ capabilityId: id, prompt: request.title, inputs: { x: 8 }, nowMs: now })).ok,
    false,
  );
  await f.restart();
  assert.equal((await f.send('reverifyFunction', { capabilityId: id })).ok, false);
  assert.equal(
    (await f.send('saveFunction', { ...request, reviewHash: original.review.reviewHash })).code,
    'REVIEW_CHANGED',
  );
  const renewed = await f.save();
  assert.notEqual(renewed, id);
  await f.restart();
  const r = await f.send('sendMessage', { prompt: request.title + ' x=84' });
  assert.equal(r.receiptVerified, true, JSON.stringify([r.code, r.reason]));
  assert.equal(r.receipt.core.capabilityId, renewed);
  assert.equal((await f.send('sendMessage', { prompt: '/' + id + ' x=8' })).ok, false);
  assert.equal(f.calls.length, 0);
  clock.mock.restore();
});

async function saveParents(t) {
  const f = await fixture(t);
  const first = await f.save();
  const fee = { path: 'fee.ts', title: 'Add fixed fee' };
  f.write(fee.path, 'export function addFee(x: number): number { return x + 5; }');
  f.write(
    'fee.islx.json',
    JSON.stringify({
      ...contract,
      fnName: 'addFee',
      normativeContract: { ...contract.normativeContract, postconditions: ['result.value == input.x + 5'] },
      independentTestVectors: [
        { args: [3], expected: 8 },
        { args: [12], expected: 17 },
      ],
    }),
  );
  const reviewed = await f.send('reviewFunction', fee);
  assert.equal(reviewed.ok, true, reviewed.reason);
  const second = await f.send('saveFunction', { ...fee, reviewHash: reviewed.review.reviewHash });
  assert.equal(second.ok, true, second.reason);
  return { f, first, second: second.capabilityId };
}

test('a proven composite rechecks its file-backed parents at restore and after revocation', async (t) => {
  const { f, first, second } = await saveParents(t);
  const capabilityId = 'workspace.checkout';
  const result = await f.host.composeCapabilities({
    capabilityId,
    title: 'Compute checkout total',
    parts: [first, second],
    normativeContract: {
      preconditions: ['input.x >= 0', 'input.x <= 5000'],
      postconditions: ['result.value == input.x * 2 + 5'],
    },
    independentTestVectors: [
      { args: [10], expected: 25 },
      { args: [25], expected: 55 },
    ],
  });
  assert.equal(result.admitted, true, result.reason);
  const start = await f.restart();
  assert.equal(start.reverified.filter((r) => r.restored).length, 3, JSON.stringify(start.reverified));
  const run = () => f.send('sendMessage', { prompt: '/' + capabilityId + ' x=115' });
  const ok = await run();
  assert.equal(ok.receiptVerified, true, ok.reason);
  assert.equal(ok.output.result, 235);
  assert.equal((await f.send('forgetFunction', { capabilityId: first })).ok, true);
  assert.equal((await run()).ok, false);
  assert.equal(f.calls.length, 0);
});

async function discover(t) {
  const { f, first, second } = await saveParents(t);
  const list = async () => (await f.send('listFunctionSuggestions')).combinations;
  const receipts = [];
  const completions = [];
  f.host.eventStream.subscribe(({ type, payload }) => {
    if (type === 'turn_completed') completions.push(payload.turn);
  });
  const observe = async (extra = {}) => {
    receipts.length = 0;
    completions.length = 0;
    const turns = [];
    for (const x of [7, 19, 100]) {
      const a = await f.send('sendMessage', { prompt: '/' + first + ' x=' + x, ...extra });
      const b = await f.send('sendMessage', { prompt: '/' + second + ' x=' + a.output.result, ...extra });
      assert.equal(a.receiptVerified && b.receiptVerified, true);
      assert.equal(b.output.result, x * 2 + 5);
      for (const result of [a, b]) {
        assert.equal(Object.hasOwn(result, 'abstractionProposal'), false);
        assert.equal(result.receiptPairs, undefined);
        turns.push(result.turn);
      }
      receipts.push([a.receipt.receiptId, b.receipt.receiptId]);
    }
    const [review] = await list();
    const snapshot = (await f.send('getSnapshot')).snapshot;
    const thread = snapshot.conversations.find((entry) => entry.conversationId === turns.at(-1).conversationId);
    assert.equal(thread.localPairInputs, undefined);
    for (const view of [turns, completions, thread.turns.slice(-turns.length)]) {
      assert.equal(view.length, 6);
      for (const [index, entry] of view.entries()) {
        assert.equal(entry.turnId, turns[index].turnId);
        assert.equal(entry.functionSuggestion, review && index === 5 ? 'combination' : undefined);
        assert.equal(entry.functionSuggestionRef, index === 5 ? review?.proposalId : undefined);
        assert.equal(entry.abstractionProposal, undefined);
        assert.equal(entry.receiptPairs, undefined);
        assert.equal(entry.observedPairHash, undefined);
        assert.equal(entry.independentTestVectors, undefined);
        assert.equal(entry.normativeContract, undefined);
      }
    }
    return review;
  };
  return { f, first, second, list, receipts, observe };
}

test('only completed local pairs survive reopening, including inputs supplied outside the prompt', async t => {
  const { f, first, second, list } = await discover(t);
  const call = (id, x, extra) => f.send('sendMessage', { prompt: '/' + id, inputs: { x }, ...extra });
  const pair = async (x, extra) => {
    const a = await call(first, x, extra);
    const b = await call(second, a.output.result, extra);
    assert.equal(a.receiptVerified && b.receiptVerified, true);
    return b.turn.turnId;
  };
  await pair(2, { actor: 'someone-else' });
  await call(first, 3);
  assert.equal((await call(second, 6, { taintedContext: true })).code, 'TAINTED_CONTEXT_MUTATION_GUARD');
  await call(second, 6);
  await call(first, 4);
  await f.restart();
  await call(second, 8);
  const persisted = [];
  for (const x of [7, 19, 100]) {
    assert.deepEqual(await list(), []);
    persisted.push([await pair(x), x]);
    await f.restart(thread => assert.deepEqual(thread.localPairInputs, persisted));
  }
  const [review] = await list();
  assert.ok(review, 'third completed pair should produce a review after restart');
  assert.deepEqual(review.examples, [7, 19, 100].map(x => ({ args: [x], expected: 2 * x + 5 })));
  const snapshot = (await f.send('getSnapshot')).snapshot;
  assert.doesNotMatch(JSON.stringify(snapshot.conversations), /localPairInputs|observedPairHash|observedPatternHash/);
  assert.equal(f.calls.length, 0);
});

test('recovered pairs require fresh review in their original thread and expire on deletion', async t => {
  const { f, list, observe } = await discover(t);
  const prior = await observe();
  const conversationId = f.host.activeConversationId;
  const save = ({ proposalId, reviewHash }) => f.send('saveCombination', { proposalId, reviewHash });
  await f.restart();
  const [fresh] = await list();
  assert.ok(fresh, 'verified pairs should survive restart');
  assert.deepEqual(fresh.examples, prior.examples);
  assert.notEqual(fresh.proposalId, prior.proposalId);
  assert.notEqual(fresh.reviewHash, prior.reviewHash);
  const { snapshot } = await f.send('getSnapshot');
  const chat = snapshot.conversations.find(c => c.conversationId === conversationId);
  assert.equal(chat.turns.at(-1).functionSuggestionRef, fresh.proposalId);
  assert.equal(chat.turns.at(-1).functionSuggestion, 'combination');
  assert.equal((await save(prior)).code, 'REVIEW_CHANGED');
  assert.equal((await f.send('createConversation')).ok, true);
  assert.deepEqual(await list(), []);
  assert.equal((await f.send('switchConversation', { conversationId })).ok, true);
  assert.equal((await save(fresh)).code, 'REVIEW_CHANGED');
  const [back] = await list();
  assert.ok(back, 'returning to the original thread should restore its pairs');
  assert.deepEqual(back.examples, prior.examples);
  for (const archived of [true, false]) {
    assert.equal((await f.send('setConversationArchived', { conversationId, archived })).ok, true);
    assert.equal((await list()).length, archived ? 0 : 1);
  }
  assert.equal((await save(back)).code, 'REVIEW_CHANGED');
  assert.equal((await f.send('deleteConversation', { conversationId })).ok, true);
  assert.equal((await f.send('createConversation', { conversationId })).ok, true);
  await f.restart();
  assert.deepEqual(await list(), []);
  assert.equal(f.host.runtime.state.getEntity('capability', prior.capabilityId), null);
  assert.equal(f.calls.length, 0);
});

test('a lagging snapshot cannot hide later observations or resurrect a deleted session', async t => {
  const { f, first, second, observe, list } = await discover(t);
  const prior = await observe();
  let earlier;
  await f.restart(thread => { earlier = structuredClone(thread); });
  const a = await f.send('sendMessage', { prompt: '/' + first + ' x=55' });
  assert.equal((await f.send('sendMessage', { prompt: '/' + second + ' x=' + a.output.result })).receiptVerified, true);
  let latest;
  await f.restart(thread => {
    latest = structuredClone(thread);
    assert.equal(thread.localPairInputs.length, earlier.localPairInputs.length + 1);
    Object.assign(thread, earlier);
  });
  assert.deepEqual(await list(), []);
  await f.restart(thread => Object.assign(thread, structuredClone(latest)));
  assert.deepEqual((await list())[0]?.examples, [...prior.examples, { args: [55], expected: 115 }]);
  const { conversationId } = latest;
  assert.equal((await f.send('deleteConversation', { conversationId })).ok, true);
  assert.equal((await f.send('createConversation', { conversationId })).ok, true);
  await f.restart(thread => Object.assign(thread, latest));
  assert.deepEqual(await list(), []);
  assert.equal(f.calls.length, 0);
});

test('verified pairs refresh the pending review across restarts without extending saved or revoked authority', async t => {
  const { f, first, second, observe, list, receipts } = await discover(t);
  const save = ({ proposalId, reviewHash }) => f.send('saveCombination', { proposalId, reviewHash });
  const pair = async x => {
    const a = await f.send('sendMessage', { prompt: '/' + first + ' x=' + x });
    const b = await f.send('sendMessage', { prompt: '/' + second + ' x=' + a.output.result });
    assert.equal(a.receiptVerified && b.receiptVerified, true);
    assert.equal(b.output.result, 2 * x + 5);
    return { turn: b.turn, ids: [a.receipt.receiptId, b.receipt.receiptId] };
  };
  const prior = await observe();
  const interior = await pair(55);
  receipts.push(interior.ids);
  const [newer] = await list();
  assert.equal(interior.turn.functionSuggestionRef, newer.proposalId);
  assert.notEqual(prior.proposalId, newer.proposalId);
  assert.notEqual(prior.reviewHash, newer.reviewHash);
  assert.deepEqual(newer.preconditions, prior.preconditions);
  assert.equal((await save(prior)).code, 'REVIEW_CHANGED');
  await pair(55);
  assert.deepEqual(await list(), [newer]);
  const extended = await pair(180);
  receipts.push(extended.ids);
  const [wider] = await list();
  assert.equal(wider.capabilityId, prior.capabilityId);
  assert.equal(extended.turn.functionSuggestionRef, wider.proposalId);
  assert.deepEqual(wider.preconditions, ['input.x >= 7', 'input.x <= 180']);
  assert.deepEqual(wider.examples, [7, 19, 100, 55, 180].map(x => ({ args: [x], expected: 2 * x + 5 })));
  assert.equal((await save(newer)).code, 'REVIEW_CHANGED');
  assert.equal((await save({ ...wider, reviewHash: newer.reviewHash })).code, 'REVIEW_CHANGED');
  assert.equal(f.host.runtime.state.getEntity('capability', prior.capabilityId), null);
  // An older client could persist a verified pair without a review link
  // when the inferred formula stayed the same.
  await f.restart(thread => {
    delete thread.turns.at(-1).functionSuggestion;
    delete thread.turns.at(-1).functionSuggestionRef;
  });
  const [restored] = await list();
  const latest = f.host.conversations.get(f.host.activeConversationId).turns.at(-1);
  assert.equal(latest.functionSuggestion, 'combination');
  assert.equal(latest.functionSuggestionRef, restored.proposalId);
  assert.deepEqual(restored.examples, wider.examples);
  assert.deepEqual(restored.preconditions, wider.preconditions);
  assert.equal((await save(wider)).code, 'REVIEW_CHANGED');
  assert.equal((await save(restored)).ok, true);
  const { capabilityId } = restored;
  const saved = f.host.runtime.state.getEntity('capability', capabilityId);
  const [event] = f.host.runtime.stateRuntime.readEvents({ fromSeq: saved.updatedAtSeq, toSeq: saved.updatedAtSeq });
  assert.deepEqual(event.metadata.replay.receiptPairs, receipts);
  const call = x => f.send('sendMessage', { prompt: 'addFee(double(' + x + '))' });
  const fresh = await call(150);
  assert.equal(fresh.receiptVerified, true, fresh.reason);
  assert.equal(fresh.output.result, 305);
  assert.equal(fresh.metrics.modelInvoked, false);
  await pair(200);
  assert.deepEqual(await list(), []);
  assert.equal((await call(195)).code, 'OUT_OF_VERIFIED_DOMAIN');
  assert.equal((await f.send('forgetFunction', { capabilityId })).ok, true);
  await pair(250);
  assert.deepEqual(await list(), []);
  assert.equal((await call(150)).ok, false);
  assert.equal(f.calls.length, 0);
});

test('rollback invalidates pending reviews even when both parents remain approved', async t => {
  const { f, list, observe } = await discover(t);
  const before = f.host.runtime.stateRuntime.seq;
  const { proposalId, reviewHash } = await observe();
  assert.equal((await f.host.rollbackWorkspace(before)).ok, true);
  assert.equal((await f.send('listSavedFunctions')).items.filter(item => item.active).length, 2);
  assert.deepEqual(await list(), []);
  assert.equal((await f.send('saveCombination', { proposalId, reviewHash })).code, 'REVIEW_CHANGED');
  await f.restart(thread => assert.equal(thread.localPairInputs, undefined));
  assert.deepEqual(await list(), []);
  assert.equal(f.calls.length, 0);
});

test('edited transcript data and replaced signed turn records cannot seed a review', async t => {
  const { f, list, observe } = await discover(t);
  const prior = await observe();
  let original;
  await f.restart(thread => { original = structuredClone(thread); });
  assert.deepEqual((await list())[0]?.examples, prior.examples);
  for (const change of [
    thread => { delete thread.localPairInputs; },
    thread => { thread.localPairInputs.at(-1)[1]++; },
    thread => { thread.turns.at(-1).output.result++; },
    thread => { thread.turns.at(-1).receipt.signatureBase64 = 'invalid'; },
    thread => { thread.turns.at(-1).turnId = thread.turns[1].turnId; },
    thread => { thread.turns.push(...thread.turns.splice(0, 2)); },
    thread => { thread.session.sessionId += '-other'; },
  ]) {
    await f.restart(thread => {
      Object.assign(thread, structuredClone(original));
      change(thread);
    });
    assert.deepEqual(await list(), [], String(change));
  }
  const id = original.turns.at(-1).turnId;
  const turn = f.host.runtime.state.getEntity('turn', id);
  assert.match(turn.state.observedPairHash, /^[a-f0-9]{64}$/);
  f.host._upsertWorkspaceEntity('turn', id, { ...turn.state, latencyMs: turn.state.latencyMs + 1 });
  assert.equal(f.host.runtime.state.getEntity('turn', id).version, 2);
  assert.equal(f.host.runtime.state.verifyLedger().valid, true);
  await f.restart(thread => Object.assign(thread, original));
  assert.deepEqual(await list(), []);
  assert.equal(f.calls.length, 0);
});

test('suggestions retain verified parent receipt IDs and require explicit approval of the exact review', async t => {
  const { f, first, second, list, receipts, observe } = await discover(t);
  const review = await observe();
  const { proposalId, reviewHash, capabilityId } = review;
  const approve = { proposalId, reviewHash };
  assert.deepEqual(review.parts, [first, second]);
  assert.equal(review.receiptPairs, undefined);
  assert.deepEqual(review.examples, [
    { args: [7], expected: 19 }, { args: [19], expected: 43 }, { args: [100], expected: 205 },
  ]);
  assert.deepEqual(review.preconditions, ['input.x >= 7', 'input.x <= 100']);
  assert.match(reviewHash, /^[a-f0-9]{64}$/);
  assert.equal(f.host.runtime.state.getEntity('capability', capabilityId), null);
  assert.equal((await f.send('saveCombination', { ...approve, parts: [second, first] })).code, 'INVALID_FUNCTION_REQUEST');
  assert.equal((await f.send('saveCombination', { ...approve, reviewHash: '0'.repeat(64) })).code, 'REVIEW_CHANGED');
  review.postconditions[0] = 'result.value == 0';
  assert.deepEqual((await list())[0].postconditions, ['result.value == input.x * 2 + 5']);
  const admitted = await f.send('saveCombination', approve);
  assert.equal(admitted.ok, true, JSON.stringify(admitted));
  assert.equal(admitted.capabilityId, capabilityId);
  assert.deepEqual(await list(), []);
  assert.equal((await f.send('saveCombination', approve)).ok, false);
  const saved = f.host.runtime.state.getEntity('capability', capabilityId);
  const [event] = f.host.runtime.stateRuntime.readEvents({ fromSeq: saved.updatedAtSeq, toSeq: saved.updatedAtSeq });
  assert.equal(event.metadata.replay.exampleOrigin, 'observed');
  assert.deepEqual(event.metadata.replay.receiptPairs, receipts);
  assert.equal(new Set(receipts.flat()).size, 6);
  const ledger = f.host.runtime.state.verifyLedger();
  assert.ok(ledger.valid);
  assert.equal(ledger.signaturesVerified, ledger.lastSeq);
  const items = (await f.send('listSavedFunctions')).items;
  assert.deepEqual(items.find((item) => item.capabilityId === capabilityId).parts, [first, second]);
  assert.equal(items.find((item) => item.capabilityId === first).parts, undefined);
  const run = await f.send('sendMessage', { prompt: review.title + ' x=21' });
  assert.equal(run.output.result, 47);
  assert.equal(run.crossModelInherited, false);
  assert.equal(run.turn.executedModelId, null);
  assert.equal(run.turn.capital.executedModelId, null);
  assert.equal(run.turn.localOnly, true);
  assert.equal(f.calls.length, 0);
});

test('learning stays scoped and a stale approval cannot survive drift or a switch during a proof', async t => {
  const { f, list, observe } = await discover(t);
  assert.equal(await observe({ actor: 'someone-else' }), undefined);
  const review = await observe();
  const save = () => f.send('saveCombination', { proposalId: review.proposalId, reviewHash: review.reviewHash });
  f.write('price.ts', source + '\n');
  assert.deepEqual(await list(), []);
  assert.equal((await save()).code, 'REVIEW_CHANGED');
  f.write('price.ts', source);
  assert.equal((await list()).length, 1);
  const firstChat = f.host.activeConversationId;
  const engine = f.host.runtime.compoundingEngine;
  const promote = engine.captureAndPromoteJs.bind(engine);
  let switched = false;
  engine.captureAndPromoteJs = async (...args) => {
    switched = (await f.send('createConversation')).ok;
    return promote(...args);
  };
  assert.equal((await save()).ok, false);
  assert.equal(switched, true);
  assert.deepEqual(await list(), []);
  await f.send('switchConversation', { conversationId: firstChat });
  assert.equal((await save()).code, 'REVIEW_CHANGED');
  assert.equal(f.host.runtime.state.getEntity('capability', review.capabilityId), null);
  assert.equal(f.host.runtime.resolver.byCapabilityId.has(review.capabilityId), false);
  assert.equal(f.calls.length, 0);
});

test('direct acceptance also expires when the active conversation changes during proof', async t => {
  const { f, observe } = await discover(t);
  const review = await observe();
  const engine = f.host.runtime.compoundingEngine;
  const promote = engine.captureAndPromoteJs.bind(engine);
  let switched = false;
  engine.captureAndPromoteJs = async (...args) => {
    switched = (await f.send('createConversation')).ok;
    return promote(...args);
  };
  const result = await f.host.acceptAbstraction(review.proposalId);
  assert.equal(switched, true);
  assert.equal(result.admitted, false);
  assert.equal(f.host.runtime.state.getEntity('capability', review.capabilityId), null);
  assert.equal(f.host.runtime.resolver.byCapabilityId.has(review.capabilityId), false);
  assert.equal(f.calls.length, 0);
});

test('source calls and natural questions resolve only the exact signed symbol, without running during preview', async t => {
  const f = await fixture(t);
  const id = await f.save();
  const execute = t.mock.method(f.host.runtime, 'execute');
  const item = (await f.send('listSavedFunctions')).items[0];
  assert.equal(item.symbol, 'double');
  const snapshot = (await f.send('getSnapshot')).snapshot;
  assert.equal(snapshot.capabilityItems.find(c => c.capabilityId === id).symbol, item.symbol);
  for (const prompt of ['double(17)', '/local double(17)', 'What does double(17) return?', 'Evaluate double(17)']) {
    const preview = (await f.send('resolvePreview', { prompt })).preview;
    assert.equal(preview.decision, 'RESOLVE_CAPABILITY', preview.reason);
    assert.equal(preview.capability.capabilityId, id);
  }
  for (const prompt of ['double(-1)', 'What is double(10001)?', '/' + id + ' x=10001', request.title + ' x=-1']) {
    const preview = (await f.send('resolvePreview', { prompt })).preview;
    assert.equal(preview.code, 'OUT_OF_VERIFIED_DOMAIN', prompt);
    assert.equal(preview.capability, null);
    assert.equal(preview.decision, 'ABSTAIN');
    assert.equal(preview.routeTier, null);
  }
  assert.equal(execute.mock.callCount(), 0);
  for (const payload of [
    { prompt: 'DOUBLE(17)' }, { prompt: '/local unknown(1)' }, { prompt: 'Calculate double(17) and send it' },
    { prompt: 'double(3); double(4)' }, { prompt: 'double(3+4)' }, { prompt: 'double(17)', inputs: { x: 22 } },
    { prompt: 'double(17)', capabilityId: id }, { prompt: 'double(17)', proposedCommand: 'echo 1' },
    { prompt: 'double(17)', externalSideEffects: ['publish'] }, { prompt: 'double(17)', executionMode: 'isolated' },
  ]) {
    const result = await f.send('sendMessage', payload);
    assert.equal(result.ok, false, JSON.stringify(payload));
    assert.equal(result.turn.localOnly, true);
    assert.ok(!result.receiptVerified && result.output == null);
    assert.equal((await f.host.submitTask(payload)).status, 'ABSTAINED');
  }
  assert.equal(execute.mock.callCount(), 0);
  const result = await f.host.submitTask({ prompt: 'What is double(87)?' });
  assert.equal(result.receiptVerified, true, result.reason);
  assert.equal(result.output.result, 174);
  assert.equal(result.metrics.modelInvoked, false);
  assert.equal(f.calls.length, 0);
});

test('a nested call requires approved order, exact parents and a fresh proof across restart', async t => {
  const { f, observe, second } = await discover(t);
  const preview = async prompt => (await f.send('resolvePreview', { prompt })).preview;
  const prompt = 'What does addFee(double(18)) return?';
  const reverse = 'double(addFee(18))';
  const review = await observe();
  const ask = text => f.send('sendMessage', { prompt: text });
  for (const text of [prompt, reverse]) {
    assert.equal((await preview(text)).code, 'UNAPPROVED_COMBINATION');
    const blocked = await ask(text);
    assert.equal(blocked.code, 'UNAPPROVED_COMBINATION');
    assert.equal(blocked.turn.localOnly, true);
  }
  const { proposalId, reviewHash, capabilityId } = review;
  const saved = await f.send('saveCombination', { proposalId, reviewHash });
  assert.equal(saved.ok, true, saved.reason);
  assert.equal((await preview(prompt)).capability?.capabilityId, capabilityId);
  assert.equal((await preview('addFee(double(5))')).code, 'OUT_OF_VERIFIED_DOMAIN');
  assert.equal((await ask(reverse)).code, 'UNAPPROVED_COMBINATION');
  const first = await ask(prompt);
  assert.equal(first.output?.result, 41, first.reason);
  assert.equal(first.receiptVerified, true);
  assert.equal(first.receipt.core.capabilityId, capabilityId);
  assert.equal(first.turn.localOnly, true);
  assert.equal(first.metrics.tokensUsed, 0);
  assert.equal(first.metrics.modelInvoked, false);
  await f.restart();
  const next = await ask('/local addFee(double(87))');
  assert.equal(next.output?.result, 179, next.reason);
  assert.equal(next.receiptVerified, true);
  assert.equal(next.receipt.core.capabilityId, capabilityId);
  assert.notEqual(first.receipt.receiptId, next.receipt.receiptId);
  assert.equal((await f.send('forgetFunction', {capabilityId: second})).ok, true);
  const blocked = await ask(prompt);
  assert.equal(blocked.ok, false);
  assert.ok(!blocked.receiptVerified && blocked.output == null);
  assert.equal(f.calls.length, 0);
});


test('a pre-symbol revision cannot authorize execution or hide a same-name collision', async t => {
  const f = await fixture(t);
  const id = await f.save();
  const state = f.host.runtime.state;
  const old = structuredClone(state.getEntity('capability', id));
  old.entityId = old.state.capabilityId = 'workspace.double.abcdef0123456789.r2';
  delete old.state.symbol;
  // Signed historical state without a live registration can withhold a shortcut only.
  const write = f.host._upsertWorkspaceEntity('capability', old.entityId, old.state, 'workspace-host', 'OBSERVED');
  assert.equal(write.ok, true);
  assert.equal(state.verifyLedger().valid, true);
  const preview = await f.send('resolvePreview', { prompt: 'double(25)' });
  assert.equal(preview.preview.code, 'AMBIGUOUS_LOCAL_FUNCTION');
  assert.equal(preview.preview.capability, null);
  assert.equal(f.calls.length, 0);
});

test('quadratic combination from saved TypeScript functions survives bridge approval and restart', async t => {
  const f = await fixture(t);
  const twice = await f.save();
  const area = { path: 'area.ts', title: 'Count texture pixels' };
  f.write(area.path, 'export function area(x: number): number { return x * x; }');
  f.write('area.islx.json', JSON.stringify({
    ...contract, fnName: 'area',
    normativeContract: { preconditions: ['input.x >= 0', 'input.x <= 100'], postconditions: ['result.value == input.x * input.x'] },
    independentTestVectors: [{ args: [3], expected: 9 }, { args: [9], expected: 81 }],
  }));
  const reviewed = await f.send('reviewFunction', area);
  assert.equal(reviewed.ok, true, reviewed.reason);
  const saved = await f.send('saveFunction', { ...area, reviewHash: reviewed.review.reviewHash });
  assert.equal(saved.ok, true, saved.reason);
  const run = (id, x) => f.send('sendMessage', { prompt: '/' + id + ' x=' + x });
  for (const x of [4, 8, 16, 64]) {
    const first = await run(saved.capabilityId, x);
    const second = await run(twice, first.output.result);
    assert.equal(second.receiptVerified, true);
    assert.equal(second.output.result, 2 * x * x);
    if (x === 8) {
      assert.deepEqual((await f.send('listFunctionSuggestions')).combinations, []);
      await f.restart();
    }
  }
  const [review] = (await f.send('listFunctionSuggestions')).combinations;
  assert.equal(review.examples.length, 4);
  assert.deepEqual(review.parts, [saved.capabilityId, twice]);
  const { proposalId, reviewHash } = review;
  const accepted = await f.send('saveCombination', { proposalId, reviewHash });
  assert.equal(accepted.ok, true, accepted.reason);
  await f.restart();
  const unseen = await run(accepted.capabilityId, 32);
  assert.equal(unseen.receiptVerified, true, unseen.reason);
  assert.equal(unseen.output.result, 2048);
  assert.equal(f.calls.length, 0);
});

test('title questions bind signed parameters locally and reject mixed intents before any provider request', async t => {
  const f = await fixture(t);
  const id = await f.save();
  await f.send('createConversation', { providerId: 'claude-code' });
  const ask = prompt => f.send('sendMessage', { prompt });
  const invoke = t.mock.method(f.host.runtime, 'execute');
  const prompt = 'What is compute DOUBLE cents for 81?';
  const preview = (await f.send('resolvePreview', { prompt })).preview;
  assert.equal(preview.decision, 'RESOLVE_CAPABILITY', preview.reason);
  assert.equal(preview.capability.capabilityId, id);
  assert.equal((await f.send('resolvePreview', { prompt: 'Evaluate Compute double cents for -1' })).preview.code,
    'OUT_OF_VERIFIED_DOMAIN');
  assert.equal(invoke.mock.callCount(), 0);
  for (const payload of [
    { prompt, proposedCommand: 'echo extra' }, { prompt, externalSideEffects: ['export'] },
    { prompt, fileRefs: ['record.txt'] }, { prompt, inputs: { x: 81 } }, { prompt, capabilityId: id },
    { prompt, expectedCapabilityId: id }, { prompt, proposedEdits: [{ path: 'price.ts' }] },
    { prompt: '/local Missing title for 123' }, { prompt: 'What is Compute double cents for x=6 and x=81?' },
    { prompt: 'What is Compute double cents for 81 and send it?' },
    { prompt: 'What is Compute double cents for 81 for 3?' },
    { prompt: 'What is Compute double cents for81?' }, { prompt: 'Calculate Compute  double cents for 81' },
    { prompt: 'Calculate Compute double cents for 3.5' }, { prompt: 'Calculate Compute double cents for eighty' },
    { prompt: 'Calculate Compute double cents for 81\nEdit my project' },
  ]) {
    const rejected = await f.send('sendMessage', payload);
    assert.equal(rejected.ok, false, JSON.stringify(payload));
    assert.equal(rejected.turn.localOnly, true, JSON.stringify(payload));
    assert.ok(!rejected.receiptVerified && rejected.output == null);
    assert.equal((await f.host.submitTask(payload)).status, 'ABSTAINED');
  }
  assert.equal(invoke.mock.callCount(), 0);
  for (const text of [prompt, '/local Compute double cents for x=81', 'Evaluate Compute double cents for 81']) {
    const answer = await ask(text);
    assert.equal(answer.receiptVerified, true, answer.reason);
    assert.equal(answer.turn.localOnly, true);
    assert.equal(answer.receipt.core.capabilityId, id);
    assert.equal(answer.output.result, 162);
    assert.equal(answer.metrics.modelInvoked, false);
  }
  assert.equal((await f.host.submitTask({ prompt })).output.result, 162);
  await f.restart();
  assert.equal((await ask(prompt)).output.result, 162);
  f.write(request.path, source.replace('* 2', '* 3'));
  const changed = await ask(prompt);
  assert.equal(changed.ok, false);
  assert.equal(changed.turn.localOnly, true);
  assert.equal(changed.code, 'SAVED_FUNCTION_CHANGED');
  assert.equal(f.calls.length, 0);
});

test('title questions teach a combination across restarts and keep it private before approval and after forgetting', async t => {
  const { f, first, second } = await saveParents(t);
  await f.send('createConversation', { providerId: 'claude-code' });
  for (const x of [7, 19, 100]) {
    const a = await f.send('sendMessage', { prompt: 'What is Compute double cents for ' + x + '?' });
    assert.equal(a.receiptVerified, true, a.reason);
    assert.equal(a.receipt.core.capabilityId, first);
    const b = await f.send('sendMessage', { prompt: 'Calculate Add fixed fee for ' + a.output.result });
    assert.equal(b.receiptVerified, true, b.reason);
    assert.equal(b.receipt.core.capabilityId, second);
    assert.equal(b.output.result, x * 2 + 5);
    assert.ok(a.turn.localOnly && b.turn.localOnly);
    await f.restart();
    assert.equal((await f.send('listFunctionSuggestions')).combinations.length, x === 100 ? 1 : 0);
  }
  const [suggestion] = (await f.send('listFunctionSuggestions')).combinations;
  const prompt = 'What is ' + suggestion.title + ' for 77?';
  const ask = () => f.send('sendMessage', { prompt });
  const before = await ask();
  assert.equal(before.ok, false);
  assert.equal(before.turn.localOnly, true);
  const approved = await f.send('saveCombination', { proposalId: suggestion.proposalId, reviewHash: suggestion.reviewHash });
  assert.equal(approved.ok, true, approved.reason);
  await f.restart();
  const active = await ask();
  assert.equal(active.receiptVerified, true, active.reason);
  assert.ok(active.turn.localOnly);
  assert.equal(active.output.result, 159);
  assert.equal(active.receipt.core.capabilityId, approved.capabilityId);
  assert.ok((await f.send('forgetFunction', { capabilityId: second })).ok);
  await f.restart();
  const forgotten = await ask();
  assert.equal(forgotten.ok, false);
  assert.equal(forgotten.turn.localOnly, true);
  assert.equal(f.calls.length, 0);
});

test('a verified chat example can support a reviewed repair when every independent example still passes', async t => {
  const { f, capabilityId, read, review, apply } = await regressed(t);
  f.write(request.path, source);
  // The change agrees at both independent examples and one historical point.
  const different = source.replace('x * 2', 'x * 2 + (x - 3) * (x - 9) * (x - 11)');
  const ask = async prompt => {
    const result = await f.send('sendMessage', { prompt });
    assert.equal(result.receiptVerified, true, result.reason);
    assert.equal(result.metrics.modelInvoked, false);
    return result;
  };
  await ask('/local double(3)');
  await ask('What is Compute double cents for 11?');
  f.write(request.path, different);
  assert.equal((await review()).code, 'NO_CONFIRMED_REGRESSION');
  f.write(request.path, source);
  const original = await ask('/local double(1729)');
  await ask('/local double(1729)');
  assert.ok(!JSON.stringify(original.turn).includes('repairObservationHash'));
  f.write(request.path, different);
  await f.restart();
  const preview = await review();
  assert.ok(preview.ok, preview.reason);
  assert.equal(preview.review.failed, 0);
  assert.equal(preview.review.tests, 2);
  assert.deepEqual(preview.review.observed, { tests: 2, failed: 1 });
  assert.deepEqual(Object.keys(preview.review).sort(), [
    'afterExpression', 'beforeExpression', 'capabilityId', 'contractPath', 'conversationId', 'failed',
    'observed', 'path', 'reviewHash', 'source', 'tests', 'title',
  ]);
  assert.equal(read(), different);
  const result = await apply(preview.review.reviewHash);
  assert.ok(result.ok, result.reason);
  assert.equal(read(), source);
  assert.equal(result.restored, true);
  const { repair } = f.host.runtime.state.getEntity('checkpoint', result.checkpointId).state;
  assert.equal(repair.capabilityId, capabilityId);
  assert.deepEqual(repair.observed, preview.review.observed);
  assert.match(repair.observationHash, /^[a-f0-9]{64}$/);
  assert.equal(repair.failed, 0);
  assert.equal(repair.modelInvoked, false);
  assert.ok(!JSON.stringify(repair).includes(original.receipt.receiptId));
  const after = await ask('/local double(1729)');
  assert.equal(after.output.result, 3458);
  assert.notEqual(after.receipt.receiptId, original.receipt.receiptId);
  assert.equal(f.calls.length, 0);
});

test('losing the supporting signed call before commit cancels the reviewed repair', async t => {
  const { f, read, review, apply } = await regressed(t);
  f.write(request.path, source);
  const call = await f.send('sendMessage', { prompt: '/local double(59)' });
  assert.equal(call.receiptVerified, true);
  const changed = source.replace('x * 2', 'x * 2 + (x - 3) * (x - 9)');
  f.write(request.path, changed);
  const preview = await review();
  assert.ok(preview.ok, preview.reason);
  const { recoveryEngine, conversations, activeConversationId } = f.host;
  const turns = conversations.get(activeConversationId).turns;
  const begin = recoveryEngine.beginCheckpoint.bind(recoveryEngine);
  const intercept = t.mock.method(recoveryEngine, 'beginCheckpoint', input => {
    const id = begin(input);
    turns.find(turn => turn.turnId === call.turn.turnId).output.result++;
    return id;
  });
  assert.equal((await apply(preview.review.reviewHash)).ok, false);
  assert.equal(intercept.mock.callCount(), 1);
  assert.equal(read(), changed);
  assert.equal(recoveryEngine.listCheckpoints().length, 0);
  assert.equal(f.calls.length, 0);
});

test('a review expiring during the final signed history check cannot publish a repair', async t => {
  const { f, read, review, apply } = await regressed(t);
  f.write(request.path, source);
  const call = await f.send('sendMessage', { prompt: '/local double(17)' });
  assert.equal(call.receiptVerified, true);
  assert.equal(call.output.result, 34);
  const changed = source.replace('x * 2', 'x * 2 + (x - 3) * (x - 9)');
  f.write(request.path, changed);
  const preview = await review();
  assert.ok(preview.ok, preview.reason);
  assert.deepEqual(preview.review.observed, { tests: 1, failed: 1 });

  const { recoveryEngine, runtime: { stateRuntime } } = f.host;
  const begin = recoveryEngine.beginCheckpoint.bind(recoveryEngine);
  const events = stateRuntime.readEvents.bind(stateRuntime);
  let clock;
  t.mock.method(recoveryEngine, 'beginCheckpoint', input => {
    const id = begin(input);
    // Expire the review only after the final scan starts, past the initial
    // permission and file checks but before returning the signed events.
    t.mock.method(stateRuntime, 'readEvents', options => {
      const result = events(options);
      if (!clock && options?.fromSeq && !options.toSeq) {
        const later = Date.now() + 301_000;
        clock = t.mock.method(Date, 'now', () => later);
      }
      return result;
    });
    return id;
  });
  try {
    const result = await apply(preview.review.reviewHash);
    assert.ok(clock, 'the signed history was checked at publication');
    assert.equal(read(), changed);
    assert.equal(result.code, 'AUTHORITY_DENIED');
    assert.equal(recoveryEngine.listCheckpoints().length, 0);
    assert.equal(f.calls.length, 0);
  } finally {
    clock?.mock.restore();
  }
});

test('recent use follows the active chat, verifies original receipts and never grants a new run', async t => {
  const f = await fixture(t);
  const capabilityId = await f.save();
  const usage = async () => (await f.send('listSavedFunctions')).items[0].recentUse;
  const ask = prompt => f.send('sendMessage', { prompt });
  const first = await f.send('sendMessage', { prompt: request.title, capabilityId, inputs: { x: 7341 } });
  assert.equal(first.receiptVerified, true);
  assert.equal((await ask('/local double(7341)')).receiptVerified, true);
  assert.equal((await ask('What does double(17) return?')).receiptVerified, true);
  assert.equal((await ask('/local double(10001)')).ok, false);
  const expected = { verifiedCalls: 3, distinctInputs: 2, rank: 0 };
  const active = f.host.activeConversationId;
  const execute = t.mock.method(f.host.runtime, 'execute');
  assert.deepEqual(await usage(), expected);
  assert.equal(execute.mock.callCount(), 0);
  execute.mock.restore();
  const signed = f.host.runtime.state.getEntity('turn', first.turn.turnId).state;
  assert.match(signed.savedUseHash, /^[a-f0-9]{64}$/);
  assert.ok(!Object.hasOwn(signed, 'inputs'));
  assert.ok(!Object.hasOwn(signed, 'output'));
  assert.equal((await f.send('createConversation', { providerId: 'claude-code' })).ok, true);
  assert.equal(await usage(), undefined);
  assert.equal((await f.send('switchConversation', { conversationId: active })).ok, true);
  await f.restart();
  assert.deepEqual(await usage(), expected);
  const turns = f.host.conversations.get(active).turns;
  const valid = structuredClone(turns);
  for (const change of [
    () => { turns[1].receipt = turns[0].receipt; },
    () => { turns[1].output.result++; },
    () => { turns[1].receiptVerified = false; },
    () => { turns[1].receipt.signatureBase64 = turns[0].receipt.signatureBase64; },
    () => { turns[1].receipt.coreSha256 = turns[0].receipt.coreSha256; },
    () => { turns[1].prompt = 'altered'; },
    () => { turns.splice(0, 1); },
    () => { turns.push(turns[1]); },
    () => { turns.reverse(); },
  ]) {
    change();
    assert.equal(await usage(), undefined, String(change));
    turns.splice(0, turns.length, ...structuredClone(valid));
  }
  assert.deepEqual(await usage(), expected);
  f.write(request.path, source.replace('x * 2', 'x + 1'));
  assert.equal(await usage(), undefined);
  assert.equal((await ask('/local double(17)')).ok, false);
  assert.equal(f.calls.length, 0);
});

test('recent saved calls cannot cross a rollback or rely on a mutable execution entity', async t => {
  const f = await fixture(t);
  const id = await f.save();
  const usage = async () => (await f.send('listSavedFunctions')).items.find(item => item.capabilityId === id)?.recentUse;
  const call = x => f.send('sendMessage', { prompt: '/local double(' + x + ')' });
  const first = await call(234);
  assert.equal(first.receiptVerified, true);
  assert.deepEqual(await usage(), { verifiedCalls: 1, distinctInputs: 1, rank: 0 });
  const { state, stateRuntime } = f.host.runtime;
  const seq = stateRuntime.seq;
  const execution = stateRuntime.readEvents({ fromSeq: first.receipt.core.stateEventSeq })[0];
  const entityId = Object.values(execution.deltas).find(d => d.entityType === 'execution').entityId;
  const stored = state.getEntity('execution', entityId);
  assert.equal(f.host._upsertWorkspaceEntity('execution', entityId, { ...stored.state, status: 'INVALID' }).ok, true);
  assert.equal(await usage(), undefined);
  assert.equal((await f.host.rollbackWorkspace(seq)).ok, true);
  assert.equal(await usage(), undefined);
  assert.equal((await call(732)).receiptVerified, true);
  assert.deepEqual(await usage(), { verifiedCalls: 1, distinctInputs: 1, rank: 0 });
  assert.equal(f.calls.length, 0);
});

test('recent use excludes other actors, changed sessions and rewritten ledger evidence', async t => {
  const f = await fixture(t);
  const id = await f.save();
  const list = () => f.send('listSavedFunctions');
  const call = extra => f.host.submitConversationTurn({ prompt: '/' + id, inputs: { x: 51 }, ...extra });
  const foreign = await call({ actor: 'someone-else' });
  assert.equal(foreign.receiptVerified, true);
  assert.equal((await list()).items[0].recentUse, undefined);
  assert.equal(f.host.runtime.state.getEntity('turn', foreign.turn.turnId).state.savedUseHash, undefined);
  const own = await call();
  assert.equal(own.receiptVerified, true);
  const expected = { verifiedCalls: 1, distinctInputs: 1, rank: 0 };
  assert.deepEqual((await list()).items[0].recentUse, expected);

  const path = join(f.host.stateDir, 'state', 'events.jsonl');
  const original = readFileSync(path, 'utf8');
  const changed = original.replace(/"savedUseHash":"[a-f0-9]{64}"/, '"savedUseHash":"' + '0'.repeat(64) + '"');
  assert.notEqual(changed, original);
  assert.equal(changed.length, original.length);
  try {
    writeFileSync(path, changed);
    const denied = await list();
    assert.equal(denied.code, 'INVALID_LEDGER');
    assert.equal(denied.items, undefined);
  } finally {
    writeFileSync(path, original);
  }
  assert.deepEqual((await list()).items[0].recentUse, expected);
  await f.restart(chat => { chat.session.sessionId += '-replacement'; });
  const restored = (await list()).items[0];
  assert.equal(restored.active, true);
  assert.equal(restored.recentUse, undefined);
  assert.equal(f.calls.length, 0);
});

test('recent use stops after 256 signed turns in this conversation', async t => {
  const f = await fixture(t);
  await f.save();
  const call = await f.send('sendMessage', { prompt: '/local double(54)' });
  assert.equal(call.receiptVerified, true);
  const usage = async () => (await f.send('listSavedFunctions')).items[0].recentUse;
  const { activeConversationId: conversationId } = f.host;
  const next = i => {
    const turnId = 'later-' + i;
    assert.ok(f.host._upsertWorkspaceEntity('turn', turnId, { turnId, conversationId }).ok);
  };
  for (let i = 1; i <= 255; i++) next(i);
  assert.deepEqual(await usage(), { verifiedCalls: 1, distinctInputs: 1, rank: 0 });
  next(256);
  assert.equal(await usage(), undefined);
  assert.equal(f.calls.length, 0);
});

test('reuse proves the destination contract, binds confirmation and supports checkpoint undo without model calls', async t => {
  const f = await fixture(t);
  const path = 'refund.ts';
  const before = source.replace('double','refund').replace('* 2','+ 2');
  const after = source.replace('double','refund');
  const sidecar = JSON.stringify({...contract,fnName:'refund'});
  f.write(path,before);
  f.write('refund.islx.json',sidecar);
  const capabilityId = await f.save();
  const read = () => readFileSync(join(f.root,path),'utf8');
  const review = () => f.send('reviewFunctionReuse',{capabilityId,path});
  const apply = reviewHash => f.send('applyFunctionReuse',{capabilityId,reviewHash});
  const r = await review();
  assert.ok(r.ok,JSON.stringify(r));
  assert.equal(r.review.beforeExpression,'x + 2');
  assert.equal(r.review.afterExpression,'x * 2');
  assert.equal(r.review.tests,2);
  assert.equal(read(),before);
  assert.equal((await f.send('applyFunctionReuse',{capabilityId,path,reviewHash:r.review.reviewHash})).ok,false);
  f.write(path,before+'\n');
  assert.equal((await apply(r.review.reviewHash)).ok,false);
  f.write(path,before);
  const next = await review();
  const result = await apply(next.review.reviewHash);
  assert.ok(result.ok,JSON.stringify(result));
  assert.equal(read(),after);
  assert.equal((await apply(next.review.reviewHash)).ok,false);
  const undone = await f.send('executeRollback',{checkpointId:result.checkpointId});
  assert.ok(undone.ok,JSON.stringify(undone));
  assert.equal(read(),before);
  assert.equal(f.calls.length,0);
});

test('reuse refuses a different contract, missing vectors, locked target, or stale source', async t => {
  const f = await fixture(t);
  const path = 'other.ts';
  const before = source.replace('double','other').replace('* 2','+ 1');
  f.write(path,before);
  const capabilityId = await f.save();
  const review = () => f.send('reviewFunctionReuse',{capabilityId,path});
  assert.equal((await review()).ok,false);
  const spec = {...contract,fnName:'other'};
  f.write('other.islx.json',JSON.stringify({...spec,normativeContract:{...spec.normativeContract,postconditions:['result.value == input.x + 1']}}));
  assert.equal((await review()).ok,false);
  f.write('other.islx.json',JSON.stringify(spec));
  const conv=f.host.conversations.get(f.host.activeConversationId);
  conv.locks={scope:['price.ts']};
  assert.equal((await review()).ok,false);
  conv.locks=null;
  const r=await review();
  assert.ok(r.ok,JSON.stringify(r));
  f.write('price.ts',source+'\n');
  assert.equal((await f.send('applyFunctionReuse',{capabilityId,reviewHash:r.review.reviewHash})).ok,false);
  assert.equal(readFileSync(join(f.root,path),'utf8'),before);
  assert.equal(f.calls.length,0);
});

test('a signed Wasm result must also agree with the source for this exact input', async t => {
  const f = await fixture(t);
  await f.save();
  const registry = f.host.runtime.compoundingEngine.registry;
  const original = registry.invokeWasm.bind(registry);
  // Simulate a bad lowering before the real execution signer sees the result.
  const runtime = t.mock.method(registry, 'invokeWasm', async (...args) => {
    const result = await original(...args);
    return { ...result, result: 99, resultBigInt: 99n };
  });
  const failed = await f.send('sendMessage', { prompt: '/local double(5)' });
  assert.equal(runtime.mock.callCount(), 1);
  runtime.mock.restore();
  assert.equal(failed.code, 'SOURCE_RESULT_MISMATCH');
  assert.ok(!failed.receiptVerified && failed.output == null);
  assert.equal((await f.host.getGovernanceAndEconomics()).economics.zeroTokenHits, 0);
  assert.equal((await f.send('listSavedFunctions')).items[0].recentUse, undefined);
  const good = await f.send('sendMessage', { prompt: '/local double(5)' });
  assert.equal(good.turn.sourceChecked, true);
  assert.equal(good.turn.savings, null);
  assert.equal(good.output.result, 10);
  assert.equal(f.calls.length, 0);
});

test('restore checks receipt, answer, turn binding and savings before crediting local answers', async t => {
  const f = await fixture(t);
  await f.save();
  for (const x of [0, 17, 18, 19, 20, 21]) {
    const result = await f.send('sendMessage', { prompt: '/local double(' + x + ')' });
    assert.equal(result.turn.sourceChecked, true);
  }
  await f.restart(chat => {
    const turns = chat.turns;
    turns[1].assistantText = 'Incorrect answer';
    turns[2].output.result = 999;
    turns[3].receipt = turns[0].receipt;
    turns[4].savings = { reason: 'islx-answered', tokens: 1000000, basedOn: 4 };
    turns[5].receipt.signatureBase64 = 'invalid';
    turns.push(structuredClone(turns[0]));
  });
  const chat = f.host.conversations.get(f.host.activeConversationId);
  assert.equal(chat.turns[0].receiptVerified, true);
  assert.equal(chat.turns[0].sourceChecked, true);
  for (const turn of chat.turns.slice(1)) {
    assert.equal(turn.receiptVerified, false);
    assert.ok(!turn.sourceChecked && !turn.savings && !turn.capital);
    assert.equal(turn.localOnly, true);
    assert.doesNotMatch(turn.assistantText, /Incorrect answer/);
  }
  assert.equal(f.calls.length, 0);
});

test('restore strips forged sourceChecked and savings on failed or model-assisted turns and reverifies parents before compositions', async t => {
  const { f, first, second } = await saveParents(t);
  const comboId = 'workspace.checkout_ordered';
  const composed = await f.host.composeCapabilities({
    capabilityId: comboId,
    title: 'Checkout ordered total',
    parts: [first, second],
    normativeContract: {
      preconditions: ['input.x >= 0', 'input.x <= 5000'],
      postconditions: ['result.value == input.x * 2 + 5'],
    },
    independentTestVectors: [
      { args: [10], expected: 25 },
      { args: [25], expected: 55 },
    ],
  });
  assert.equal(composed.admitted, true, composed.reason);

  await f.restart((chat) => {
    chat.turns.push({
      turnId: 'turn_failed_forged',
      requestId: 'req_failed_forged',
      conversationId: chat.conversationId,
      prompt: 'hi',
      lifecycleState: 'FAILED',
      sourceChecked: true,
      avoidedTokensEstimate: 42000,
      savings: { reason: 'fresh-thread', tokens: 42000 },
    });
    chat.turns.push({
      turnId: 'turn_model_forged',
      requestId: 'req_model_forged',
      conversationId: chat.conversationId,
      prompt: 'hi',
      lifecycleState: 'COMPLETED',
      receiptVerified: true,
      sourceChecked: true,
      avoidedTokensEstimate: 55000,
      capital: { kind: 'model_assisted', meteredTokens: 100 },
      savings: { reason: 'fresh-thread', tokens: 55000 },
    });
  });

  const chat = f.host.conversations.get(f.host.activeConversationId);
  for (const id of ['turn_failed_forged', 'turn_model_forged']) {
    const forged = chat.turns.find((entry) => entry.turnId === id);
    assert.ok(forged);
    assert.equal(forged.sourceChecked, undefined);
    assert.equal(forged.savings, null);
    assert.equal(forged.avoidedTokensEstimate, 0);
  }

  // Even when reverifyCapabilities lists the composite ID BEFORE its atomic parents, openProject restores parents first:
  const hostOptions = f.host.options;
  await f.host.close();
  const reopened = await createWorkspaceHost({ ...hostOptions, reverifySavedOnOpen: false });
  t.after(async () => { await reopened.close(); });
  const openRes = await reopened.openProject(f.root, {
    waitForReflexes: false,
    reverifyCapabilities: [comboId, second, first],
  });
  assert.equal(openRes.ok, true);
  const items = (await reopened.handleBridgeCommand({ type: 'workspace.listSavedFunctions', payload: {} })).items;
  assert.equal(items.find((i) => i.capabilityId === comboId)?.active, true);
});
