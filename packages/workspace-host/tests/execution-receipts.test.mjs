import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { normalizeSigningKeyPair, signExecutionReceipt } from '../../sdk/src/receipt.mjs';
import { createWorkspaceHost, validateWorkspaceCommand } from '../src/index.mjs';

const request = {
  prompt: 'Compute double cents',
  capabilityId: 'math.double_cents',
  inputs: { cents: 10 },
};

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ws-receipts-'));
  const root = join(dir, 'repo');
  mkdirSync(root);
  const host = await createWorkspaceHost({ workspaceRoot: root, stateDir: join(dir, 'state'), loadEcosystem: false });
  t.after(async () => { await host.close(); rmSync(dir, { recursive: true, force: true }); });
  await host.openProject(root, {
    waitForReflexes: false,
    capabilities: [{
      capabilityId: request.capabilityId, version: '1.0.0', executionMode: 'deterministic',
      permissionScope: 'pure', assuranceTier: 'CONTRACT_VERIFIED',
      title: 'Compute double cents', actionVerbs: ['compute'], entityTargets: ['double', 'cents'],
      typedInputs: [{ name: 'cents', sort: 'Int', required: true }],
      typedOutputs: [{ name: 'result', sort: 'Int' }],
      invokeFn: ({ cents }) => ({ result: cents * 2 }),
    }],
  });
  return host;
}

for (const entry of ['conversation', 'task']) {
  test(entry + ' checks local execution evidence before crediting capability reuse', async t => {
    const host = await fixture(t);
    const run = () => entry === 'task' ? host.submitTask(request)
      : host.handleBridgeCommand({ type: 'workspace.sendMessage', payload: request });
    const good = await run();
    assert.equal(good.ok, true, good.reason);
    assert.equal(good.receiptVerified, true);
    assert.equal(good.output.result, 20);
    assert.equal(host.economics.getSummary().totalInferenceUsd, 0);
    assert.equal(host.economics.runs.at(-1).costBasis, 'no-inference');
    const before = host.conversations.get('conv_main').capitalItems.length;
    const events = [];
    host.eventStream.subscribe(e => events.push(e));
    const execute = host.runtime.execute.bind(host.runtime);
    for (const [name, change] of Object.entries({
      missing: res => ({ ...res, receipt: null }),
      damaged: res => ({ ...res, receipt: { ...res.receipt, signatureBase64: 'invalid' } }),
      foreign: res => ({ ...res, receipt: signExecutionReceipt(res.receipt.core, normalizeSigningKeyPair()) }),
      replay: res => ({ ...res, receipt: good.receipt }),
      usage: res => ({ ...res, metrics: { ...res.metrics, tokensUsed: 1 } }),
      changed: res => ({ ...res, output: { result: 21 } }),
      mismatched: res => ({ ...res, receipt: { ...res.receipt, receiptId: 'another-turn' } }),
    })) {
      host.runtime.execute = async options => change(await execute(options));
      const result = await run();
      assert.equal(result.ok, false, name);
      assert.equal(result.receiptVerified, false, name);
      assert.equal(result.status, 'UNVERIFIED', name);
      assert.equal(result.output, null, name);
      if (entry === 'conversation') {
        assert.equal(result.turn.assuranceClass, 'UNVERIFIED');
        assert.equal(result.lifecycle.state, 'FAILED');
      }
    }
    assert.equal(host.conversations.get('conv_main').capitalItems.length, before);
    assert.equal(events.some(e => e.type === 'execution_completed' || (e.type === 'tool_completion' && e.payload.ok)), false);
  });
}

test('renderer cannot certify its own test results', () => {
  const res = validateWorkspaceCommand({ type: 'workspace.sendMessage', payload: { prompt: 'hi', testsValidated: true } });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'UNTRUSTED_TEST_CLAIM');
});

test('a fallback with invalid evidence cannot enter the candidate queue', async t => {
  const host = await fixture(t);
  const task = { prompt: 'Document the export settings', fallbackModel: async () => ({ output: 'description', tokensUsed: 4 }) };
  const good = await host.submitTask(task);
  assert.equal(good.receiptVerified, true, good.reason);
  assert.equal(good.output, 'description');
  const before = host.crystallizationQueue.length;
  const execute = host.runtime.execute.bind(host.runtime);
  host.runtime.execute = async options => ({ ...await execute(options), receipt: null });
  const result = await host.submitTask(task);
  assert.equal(result.status, 'UNVERIFIED');
  assert.equal(result.canCrystallize, false);
  assert.equal(host.crystallizationQueue.length, before);
  assert.equal(host.economics.runs.at(-1).tokensUsed, 4);
});

test('an unsigned interactive turn retains usage but cannot admit a capability', async t => {
  const host = await fixture(t);
  const before = host.capitalLedger.length;
  let attempted = false;
  host.admitCapability = async () => { attempted = true; };
  host._signStructuredReceipt = core => ({ core });
  const res = await host.submitConversationTurn({
    prompt: 'Document the export settings',
    customRunner: async () => ({ text: 'Draft', tokensUsed: 9, modelInvoked: true }),
    candidateCapability: { capabilityId: 'test.unsigned' },
  });
  assert.equal(attempted, false);
  assert.equal(res.ok, false);
  assert.equal(res.status, 'UNVERIFIED');
  assert.equal(res.turn.tokensUsed, 9);
  assert.equal(host.capitalLedger.length, before);
  assert.equal(host.economics.runs.at(-1).status, 'UNVERIFIED');
});

test('hybrid turns check the sub-capability receipt before invoking the model', async t => {
  const host = await fixture(t);
  let calls = 0;
  const run = () => host.submitConversationTurn({
    prompt: 'Explain daylight saving time', inputs: request.inputs, subCapabilityId: request.capabilityId,
    customRunner: async () => { calls++; return { text: 'Draft', tokensUsed: 9, modelInvoked: true }; },
  });
  const good = await run();
  assert.equal(good.ok, true, good.reason);
  assert.equal(good.hybridEvidence?.output?.result, 20);
  const execute = host.runtime.execute.bind(host.runtime);
  host.runtime.execute = async options => ({ ...await execute(options), receipt: null });
  const rejected = await run();
  assert.equal(rejected.status, 'UNVERIFIED');
  assert.equal(rejected.receiptVerified, false);
  assert.equal(calls, 1);
});

test('an unsigned isolated worker result stays unverified', async t => {
  const host = await fixture(t);
  host.sessionManager.launchIsolatedBackgroundTask = async () => ({
    workerId: 'example', changedFiles: [], verification: { checkedFiles: 0 },
  });
  host._signStructuredReceipt = core => ({ core });
  const rejected = await host.submitConversationTurn({ prompt: 'Document the export settings', executionMode: 'isolated' });
  assert.equal(rejected.status, 'UNVERIFIED');
  assert.equal(rejected.turn.isolatedWorker.workerId, 'example');
  assert.equal(rejected.receiptVerified, false);
});

test('a valid signature from an earlier interactive turn cannot authorize later reuse', async t => {
  const host = await fixture(t);
  const run = () => host.submitConversationTurn({
    prompt: 'Document the export settings',
    customRunner: async () => ({ text: 'Draft', tokensUsed: 9, modelInvoked: true }),
  });
  const good = await run();
  assert.equal(good.receiptVerified, true);
  host._signStructuredReceipt = () => good.receipt;
  const rejected = await run();
  assert.equal(rejected.status, 'UNVERIFIED');
  assert.equal(rejected.code, 'RECEIPT_BINDING_MISMATCH');
});

test('only successful deterministic receipts with known assurance earn local reuse credit', async t => {
  const host = await fixture(t);
  const result = await host.submitTask(request);
  assert.equal(result.verifiedReuse, true);
  assert.equal(result.assuranceClass, 'BOUNDED_VERIFICATION');
  assert.equal(host.economics.getSummary().zeroTokenHits, 1);
  const hit = { taskId: 'task', capabilityId: request.capabilityId, tier: 'zero_token_wasm', status: 'EXECUTED',
    tokensUsed: 0, verifiedReuse: true, receiptVerified: true };
  for (const invalid of [{tokensUsed: 3}, {tokensUsed: null}, {receiptVerified: false}, {status: 'FAILED'},
    {capabilityId: null}, {verifiedReuse: false}]) {
    host.economics.recordExecution({ ...hit, ...invalid });
  }
  assert.equal(host.economics.getSummary().zeroTokenHits, 1);
  const execute = host.runtime.execute.bind(host.runtime);
  host.runtime.execute = async options => ({ ...await execute(options), receipt: null });
  const bad = await host.submitTask(request);
  const stored = host.runtime.state.getEntity('task', bad.taskId).state;
  assert.equal(stored.status, 'UNVERIFIED');
  assert.equal(stored.output, null);
  assert.equal(stored.receiptVerified, false);
  assert.equal(stored.taskId, bad.taskId);
  assert.equal(host.economics.getSummary().zeroTokenHits, 1);
});

test('renderer cannot replace the local receipt trust root or manufacture a preview witness', async t => {
  const host = await fixture(t);
  const good = await host.submitTask(request);
  const signer = normalizeSigningKeyPair();
  const receipt = signExecutionReceipt(good.receipt.core, signer);
  const check = await host.handleBridgeCommand({ type: 'workspace.verifyReceipt',
    payload: { receipt, options: { expectedPublicKeyPem: signer.publicKeyPem } } });
  assert.equal(check.ok, false);
  const witness = await host.handleBridgeCommand({ type: 'workspace.runBrowserWitness',
    payload: { url: 'http://127.0.0.1:4173', goal: 'Inspect a button' } });
  assert.equal(witness.ok, false);
  assert.equal(witness.assuranceClass, 'UNVERIFIED');
  assert.equal(witness.decision, 'ABSTAIN');
});

test('unexecuted and failed provider tasks cannot seed verified capabilities', async t => {
  const host = await fixture(t);
  const task = { prompt: 'Document the export settings', candidateJs: 'function example(x) { return x; }' };
  const waiting = await host.submitTask(task);
  assert.equal(waiting.ok, false);
  assert.equal(waiting.canCrystallize, false);
  const failed = await host.submitTask({ ...task, fallbackModel: async () => ({
    ok: false, code: 'PROVIDER_FAILED', tokensUsed: 11, output: 'partial', candidateJs: task.candidateJs,
  }) });
  assert.equal(failed.ok, false);
  assert.equal(failed.canCrystallize, false);
  assert.equal(failed.output, null);
  assert.equal(host.economics.getSummary().totalTokensUsed, 11);
  assert.deepEqual(host.crystallizationQueue, []);
  for (const {taskId} of [waiting, failed]) {
    const admitted = await host.crystallizeFromTask({ taskId, candidateJs: task.candidateJs });
    assert.equal(admitted.ok, false);
    assert.equal(admitted.code, 'TASK_NOT_ELIGIBLE');
  }
});

test('crystallization cannot bypass rejection, substitute a handler or claim another workspace', async t => {
  const host = await fixture(t);
  const input = { capabilityId: 'workspace.example', candidateJs: 'function example(x) { return x; }',
    normativeContract: { preconditions: ['input.x >= 0'], postconditions: ['result.value == input.x'] } };
  const before = host.runtime.capabilities.size().uniqueCapabilities;
  for (const engine of [null, { captureAndPromoteJs: async () => ({ ok: false, promoted: false, code: 'TEST_DECLINED' }) }]) {
    host.runtime.compoundingEngine = engine;
    const rejected = await host.crystallizeFromTask(input);
    assert.equal(rejected.ok, false);
    assert.equal(rejected.promoted, false);
    assert.equal(host.runtime.state.getEntity('capability', input.capabilityId), null);
    assert.equal(host.runtime.capabilities.size().uniqueCapabilities, before);
    assert.equal(host.economics.getSummary().crystallizedCount, 0);
  }
  assert.equal((await host.crystallizeFromTask({ ...input, invokeFn: () => 7 })).ok, false);
  const forged = await host.handleBridgeCommand({type: 'workspace.admitCapability',
    payload: { ...input, namespace: '@islx/global', workspaceBindings: null }});
  assert.equal(forged.code, 'UNTRUSTED_ADMISSION_SCOPE');
});

test('hybrid substeps respect workspace scope before running local code or the model', async t => {
  const host = await fixture(t);
  host.flywheel.provenanceByCapabilityId.set(request.capabilityId, {
    namespace: '@islx/workspace-local', workspaceNamespaceHash: 'another-workspace',
  });
  let executions = 0;
  host.runtime.execute = async () => { executions++; throw new Error('unexpected cross-project execution'); };
  const denied = await host.submitConversationTurn({ prompt: 'Explain daylight saving time',
    inputs: request.inputs, subCapabilityId: request.capabilityId,
    customRunner: async () => { executions++; return {text: 'unexpected'}; } });
  assert.equal(denied.code, 'CROSS_WORKSPACE_CAPABILITY_ISOLATED');
  assert.equal(executions, 0);
});

test('bridge rejects resume markers and project-supplied proof or execution overrides', () => {
  for (const field of ['_existingTurnId', '_resumingFromApproval']) {
    const res = validateWorkspaceCommand({ type: 'workspace.sendMessage', payload: { prompt: 'hi', [field]: true } });
    assert.equal(res.code, 'UNTRUSTED_RESUMPTION');
  }
  for (const field of ['capabilities', 'contracts', 'handlers', 'abilityPacks', 'contractSha256', 'requirements']) {
    const res = validateWorkspaceCommand({ type: 'workspace.openProject', payload: { repoPath: '.', [field]: [] } });
    assert.equal(res.code, 'UNTRUSTED_PROJECT_CONFIGURATION');
  }
});

test('workspace change hides prior tasks and candidates and interrupts in-flight publication', async t => {
  const host = await fixture(t);
  const original = host.workspaceRoot;
  const other = join(original, 'other');
  mkdirSync(other);
  const prompt = 'Document export settings';
  const output = { output: 'description', candidateJs: 'return 3', tokensUsed: 6 };
  const prior = await host.submitTask({ prompt, fallbackModel: async () => output });
  assert.equal(prior.canCrystallize, true, prior.reason);
  const before = await host.getWorkspaceSnapshot();
  assert.ok(before.tasks.some(task => task.taskId === prior.taskId));
  assert.equal(before.crystallizationQueue.length, 1);
  const result = await host.submitTask({ prompt, fallbackModel: async () => {
    await host.openProject(other, { waitForReflexes: false, contracts: [{ id: 'unproven' }] });
    return output;
  } });
  assert.equal(result.code, 'WORKSPACE_CHANGED');
  assert.equal(result.ok, false);
  assert.equal(result.output, null);
  const snapshot = await host.getWorkspaceSnapshot();
  assert.equal(snapshot.releaseGate.dualSmtVerifiedContracts, 0);
  assert.deepEqual(snapshot.tasks, []);
  assert.deepEqual(snapshot.crystallizationQueue, []);
  assert.deepEqual(snapshot.capabilities.crystallizationQueue, []);
  assert.equal(host.economics.getSummary().totalTokensUsed, 12);
});

test('task publication needs a confirmed host record even when execution succeeded', async t => {
  const host = await fixture(t);
  const write = host._upsertWorkspaceEntity.bind(host);
  host._upsertWorkspaceEntity = (type, ...args) => type === 'task' ? { ok: true } : write(type, ...args);
  const direct = await host.submitTask(request);
  const fallback = await host.submitTask({ prompt: 'Document export settings',
    fallbackModel: async () => ({ output: 'draft', candidateJs: 'return 3', tokensUsed: 2 }) });
  for (const result of [direct, fallback]) {
    assert.equal(result.ok, false);
    assert.equal(result.code, 'TASK_STATE_UNCONFIRMED');
    assert.equal(result.output, null);
    assert.equal(result.canCrystallize, false);
  }
  assert.deepEqual(host.crystallizationQueue, []);
  assert.equal(host.economics.getSummary().zeroTokenHits, 0);
  assert.equal(host.economics.getSummary().totalTokensUsed, 2);
});

test('failed interactive turns preserve reported usage without earning reuse credit', async t => {
  const host = await fixture(t);
  const result = await host.submitConversationTurn({
    prompt: 'Document export settings', customRunner: async () => ({
      ok: false, code: 'FAILED', reason: 'provider failed', tokensUsed: 27, modelInvoked: true,
    }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'PROVIDER_FAILED');
  assert.equal(result.turn.tokensUsed, 27);
  assert.equal(host.economics.getSummary().totalTokensUsed, 27);
  assert.equal(host.economics.getSummary().zeroTokenHits, 0);
});

test('a project switch cannot retarget an active turn or its scope guard', async t => {
  const host = await fixture(t);
  const original = host.workspaceRoot;
  const other = join(original, 'other');
  mkdirSync(other);
  let switchResult;
  const result = await host.submitConversationTurn({
    prompt: 'Document export settings', customRunner: async () => {
      switchResult = await host.openProject(other, { waitForReflexes: false });
      return { text: 'ready', modelInvoked: true, tokensUsed: 2 };
    },
  });
  assert.equal(switchResult?.code, 'WORKSPACE_BUSY');
  assert.equal(result.ok, true, result.reason);
  assert.equal(host.workspaceRoot, original);
  assert.equal(host.sessionManager.workspaceRoot, original);
  assert.equal((await host.openProject(other, { waitForReflexes: false })).ok, true);
  assert.equal(host.workspaceRoot, other);
});

test('a renderer cannot smuggle elevated scope inside an authority object', () => {
  for (const authority of [{ scope: 'privileged' }, { maxScope: 'approval_gated' }]) {
    const res = validateWorkspaceCommand({ type: 'workspace.sendMessage', payload: { prompt: 'hi', authority } });
    assert.equal(res.code, 'RENDERER_PRIVILEGE_ESCALATION_DENIED');
  }
});

test('hybrid witness totals include both calls and claim no avoided agent turn', async t => {
  const host = await fixture(t);
  const prompt = 'Verify browser preview at http://127.0.0.1:4173';
  for (const vlmTokensUsed of [0, 11]) {
    host.runWitnessedPreviewCheck = async () => ({ ok: true, decision: 'VERIFIED', witnessId: 'wit', vlmCalls: Number(vlmTokensUsed > 0), vlmTokensUsed });
    const result = await host.submitConversationTurn({ prompt,
      customRunner: async () => ({ text: 'verified', modelInvoked: true, tokensUsed: 17 }),
    });
    assert.equal(result.ok, true, result.reason);
    assert.equal(result.turn.tokensUsed, 17 + vlmTokensUsed);
    assert.equal(result.receipt.core.tokensUsed, 17 + vlmTokensUsed);
    assert.equal(host.economics.runs.at(-1).tokensUsed, 17 + vlmTokensUsed);
    assert.equal(host.capitalLedger.at(-1).tokensUsed, 17 + vlmTokensUsed);
    assert.equal(host.capitalLedger.at(-1).avoidedTokensEstimate, 0);
  }
});

test('switching projects cannot resume another project’s conversation, even by ID', async t => {
  const host = await fixture(t);
  const original = host.workspaceRoot;
  const other = join(original, 'other');
  mkdirSync(other);
  const firstId = host.activeConversationId;
  const attempts = [];
  const send = conversationId => host.submitConversationTurn({
    conversationId, prompt: 'Document these pages', customRunner: async input => {
      attempts.push(input.session.checkoutPath);
      return { text: 'Draft', tokensUsed: 1, providerSessionId: 'local-test' };
    },
  });
  assert.equal((await send(firstId)).ok, true);
  await host.openProject(other, { waitForReflexes: false });
  assert.notEqual(host.activeConversationId, firstId);
  assert.equal((await send(firstId)).code, 'CONVERSATION_WORKSPACE_MISMATCH');
  assert.equal((await host.handleBridgeCommand({ type: 'workspace.switchConversation', payload: { conversationId: firstId } })).ok, false);
  assert.deepEqual(attempts, [original]);
  await host.openProject(original, { waitForReflexes: false });
  assert.equal(host.activeConversationId, firstId);
  assert.equal((await send(firstId)).ok, true);
});

test('no matching action or model means abstention with no execution receipt', async t => {
  const host = await fixture(t);
  const waiting = await host.submitConversationTurn({ prompt: 'Document theme configuration' });
  assert.equal(waiting.ok, false);
  assert.equal(waiting.status, 'ABSTAINED');
  assert.equal(waiting.lifecycle.state, 'ABSTAINED');
  assert.equal(waiting.code, 'NO_EXECUTION_PATH');
  assert.equal(waiting.receipt, undefined);
  assert.equal(host.capitalLedger.length, 0);
});
