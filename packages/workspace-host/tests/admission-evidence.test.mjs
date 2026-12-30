import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createCompoundingEngine } from '../../compounding-engine/src/index.mjs';
import { normalizeSigningKeyPair } from '../../sdk/src/receipt.mjs';
import { CompoundingFlywheelEngine } from '../src/compounding-flywheel.mjs';
import { createWorkspaceHost } from '../src/index.mjs';

const candidate = {
  capabilityId: 'workspace.double',
  candidateJs: 'function double(cents) { return cents * 2; }',
  title: 'Compute double cents',
  normativeContract: {
    preconditions: ['input.cents >= 0', 'input.cents <= 10000'],
    postconditions: ['result.value == input.cents * 2'],
  },
  independentTestVectors: [{ args: [3], expected: 6 }, { args: [14], expected: 28 }],
};

function fixture(t) {
  const registryDir = mkdtempSync(join(tmpdir(), 'islx-admission-'));
  t.after(() => rmSync(registryDir, { recursive: true, force: true }));
  const compoundingEngine = createCompoundingEngine({ registryDir });
  const { resolver, registry } = compoundingEngine;
  const sdkRuntime = { compoundingEngine, resolver, capabilities: resolver };
  const events = [];
  const flywheel = new CompoundingFlywheelEngine({
    sdkRuntime, workspaceRoot: registryDir, onEvent: (...args) => events.push(args),
  });
  function assertEmpty() {
    assert.deepEqual(flywheel.listProvenance(), []);
    assert.equal(resolver.size().totalVersions, 0);
    assert.equal(resolver.revoked.size, 0);
    assert.equal(registry.records.size, 0);
    assert.equal(compoundingEngine.getStats().promotions, 0);
    assert.deepEqual(readdirSync(registryDir), []);
    assert.deepEqual(events, []);
  }
  return { flywheel, sdkRuntime, resolver, registry, events, assertEmpty };
}

test('unavailable, failed, or unsupported verification cannot turn into a local JS registration', async t => {
  const { flywheel, sdkRuntime, assertEmpty } = fixture(t);
  for (const engine of [
    null,
    { captureAndPromoteJs: async () => { throw new Error('Missing solver'); } },
    { captureAndPromoteJs: async () => ({ promoted: false, code: 'PROOF_FAILED' }) },
    { captureAndPromoteJs: async () => ({ ok: true, promoted: true, signature: { capabilityId: candidate.capabilityId } }) },
  ]) {
    sdkRuntime.compoundingEngine = engine;
    const res = await flywheel.admitCandidateCapability({ ...candidate, independentTestVectors: null });
    assert.equal(res.ok, false);
    assert.equal(res.admitted, false);
    assertEmpty();
  }
});

test('missing contracts, unsafe scope, and malformed vectors are rejected before admission', async t => {
  const { flywheel, assertEmpty } = fixture(t);
  for (const patch of [
    { normativeContract: null }, { namespace: 'external' }, { namespace: '@islx/commons' }, { permissionScope: 'privileged' },
    { independentTestVectors: [{ args: [3] }] }, { independentTestVectors: [{ args: [3, 4], expected: 6 }] },
  ]) {
    const result = await flywheel.admitCandidateCapability({ ...candidate, ...patch });
    assert.equal(result.ok, false);
    assertEmpty();
  }
});

test('an incorrect constant cannot pass a weak contract with contradictory held-out results', async t => {
  const { flywheel, assertEmpty } = fixture(t);
  const res = await flywheel.admitCandidateCapability({
    ...candidate, candidateJs: 'function double(cents) { return 0; }',
    normativeContract: { ...candidate.normativeContract, postconditions: ['result.value >= 0'] },
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'BEHAVIORAL_TEST_FAILED', res.reason);
  assertEmpty();
});

test('a negative routing probe rejects before publication and leaves the version available', async t => {
  const { flywheel, assertEmpty, resolver, registry, events } = fixture(t);
  const res = await flywheel.admitCandidateCapability({
    ...candidate, negativeProbes: [{ intent: candidate.title, inputs: { cents: 3 } }],
  });
  assert.equal(res.code, 'ADVERSARIAL_PROBE_FALSE_EXECUTION', res.reason);
  assertEmpty();
  const good = await flywheel.admitCandidateCapability(candidate);
  assert.equal(good.admitted, true, good.reason);
  assert.equal(good.key, 'workspace.double@1.0.0');
  assert.equal(good.steps.length, 12);
  assert.equal(good.capability.assuranceTier, 'PROVEN_DUAL_SMT_WASM');
  assert.equal(good.capability.namespace, '@islx/workspace-local');
  assert.equal(good.provenance.wasmSha256, registry.records.get(good.key).manifest.wasmSha256);
  assert.equal(resolver.size().totalVersions, 1);
  assert.equal(events.length, 1);
  const execution = await good.capability.invokeFn({ cents: 17 });
  assert.equal(execution.ok, true, execution.reason);
  assert.equal(execution.result, 34);
});

test('workspace changes during verification abort publication', async t => {
  const { flywheel, assertEmpty } = fixture(t);
  const pending = flywheel.admitCandidateCapability(candidate);
  flywheel.setWorkspaceRoot(join(flywheel.workspaceRoot, 'other'));
  const result = await pending;
  assert.equal(result.code, 'ADMISSION_WORKSPACE_CHANGED', result.reason);
  assertEmpty();
});

test('a local candidate cannot replace a previously registered external capability', async t => {
  const { flywheel, resolver, registry } = fixture(t);
  const existing = resolver.register({ capabilityId: candidate.capabilityId, title: 'Existing implementation' });
  const result = await flywheel.admitCandidateCapability(candidate);
  assert.equal(result.code, 'CAPABILITY_ID_CONFLICT');
  assert.equal(resolver.size().totalVersions, 1);
  assert.equal(resolver.byCapabilityId.get(candidate.capabilityId)[0], existing);
  assert.equal(registry.records.size, 0);
  assert.deepEqual(flywheel.listProvenance(), []);
});

async function openHost(t, loadEcosystem = false) {
  const base = mkdtempSync(join(tmpdir(), 'islx-host-admission-'));
  const root = join(base, 'repo');
  mkdirSync(root);
  const options = { workspaceRoot: root, stateDir: join(base, 'state'), signingKeyPair: normalizeSigningKeyPair(), loadEcosystem };
  let current;
  const restart = async () => {
    await current?.close();
    current = await createWorkspaceHost(options);
    await current.openProject(root, { waitForReflexes: false });
    return current;
  };
  t.after(async () => { await current?.close(); rmSync(base, { recursive: true, force: true }); });
  return { base, host: await restart(), restart };
}

const request = { capabilityId: candidate.capabilityId, prompt: candidate.title, inputs: { cents: 17 } };
const skillId = 'exo.crystallize_verified_hotpath';
const skillInputs = {
  capId: candidate.capabilityId, agentJsCode: candidate.candidateJs, title: candidate.title,
  normativeContract: candidate.normativeContract, independentTestVectors: candidate.independentTestVectors,
};

test('desktop Exo aliases and skill IDs use host admission with the default ecosystem', async t => {
  const { host } = await openHost(t, true);
  const run = payload => host.handleBridgeCommand({ type: 'workspace.runExoSkill', payload });
  const missing = await run({ skillId, inputs: { ...skillInputs, normativeContract: null } });
  assert.equal(missing.code, 'INDEPENDENT_CONTRACT_REQUIRED');
  const wrong = await run({
    intent: 'lower and dual smt verify pure js hotpath',
    inputs: { ...skillInputs, independentTestVectors: [{ args: [3], expected: 7 }] },
  });
  assert.equal(wrong.code, 'BEHAVIORAL_TEST_FAILED');
  assert.equal(host.runtime.compoundingEngine.registry.records.size, 0);
  const aliases = host.runtime.skills.get(skillId).triggerIntents;
  for (const [index, name] of [skillId, ...aliases].entries()) {
    const capId = 'workspace.double' + index;
    const inputs = { ...skillInputs, capId, ...(index ? {} : { testInputs: request.inputs }) };
    const result = await run(index ? { intent: name, inputs } : { skillId: name, inputs });
    assert.equal(result.ok, true, result.reason);
    assert.equal(result.output.promoted, true);
    assert.equal(result.output.resolverVerification.smokeExecution?.result, index ? undefined : 34);
    const stored = host.runtime.state.getEntity('capability', capId).state;
    assert.equal(stored.namespace, '@islx/workspace-local');
    assert.equal(stored.manifestHash, host.flywheel.getProvenance(capId).manifestHash);
    assert.equal(stored.wasmSha256, result.output.wasmSha256);
    const execution = await host.submitTask({ ...request, capabilityId: capId });
    assert.equal(execution.verifiedReuse, true, execution.reason);
    assert.equal(execution.output.result, 34);
  }
});

test('renderer cannot choose Exo authority, workspace bindings, or an alternate way to publish', async t => {
  const { host } = await openHost(t, true);
  const run = payload => host.handleBridgeCommand({ type: 'workspace.runExoSkill', payload });
  for (const override of [
    { workspaceRoot: '/' }, { liveBindings: null }, { expectedBindings: {} }, { skipWorkspaceFacts: true },
    { environmentalBindings: {} }, { authority: { scope: 'privileged' } }, { approvalGrant: {} }, { repoRoot: '/' },
  ]) {
    for (const payload of [{ skillId, inputs: skillInputs, ...override }, { skillId, inputs: { ...skillInputs, ...override } }]) {
      assert.equal((await run(payload)).code, 'UNTRUSTED_SKILL_CONTEXT');
    }
  }
  const drift = await run({ skillId: 'exo.drift_recovery_and_resynthesize', inputs: skillInputs });
  assert.equal(drift.code, 'PRECONDITION_FAILED');
  const direct = await host.handleBridgeCommand({
    type: 'workspace.sendMessage', payload: { prompt: 'run exo crystallize verified hotpath', capabilityId: skillId, inputs: skillInputs },
  });
  assert.equal(direct.code, 'ADMISSION_COMMAND_REQUIRED', direct.reason);
  assert.equal(host.runtime.compoundingEngine.registry.records.size, 0);
  assert.equal(host.runtime.resolver.byCapabilityId.has(candidate.capabilityId), false);
});

test('an SDK-only compiled capability cannot earn workspace reuse directly or as a dependency', async t => {
  const { host } = await openHost(t, true);
  const raw = await host.runtime.compoundingEngine.captureAndPromoteJs({ ...skillInputs, expectedHorizonRuns: 5 });
  assert.equal(raw.promoted, true, raw.reason);
  assert.equal(raw.signature.namespace, '@islx/compounding');
  host.runtime.capabilities.register({
    capabilityId: 'workspace.wrapper', title: 'Wrap cents', permissionScope: 'pure',
    executionMode: 'deterministic', dependencies: [candidate.capabilityId], invokeFn: () => ({ result: 34 }),
  });
  const spy = t.mock.method(host.runtime, 'execute');
  for (const run of [
    () => host.submitTask(request), () => host.submitConversationTurn(request),
    () => host.submitTask({ ...request, capabilityId: 'workspace.wrapper' }),
  ]) {
    const denied = await run();
    assert.equal(denied.code, 'ADMISSION_EVIDENCE_MISMATCH', denied.reason);
  }
  assert.equal(spy.mock.callCount(), 0);
});

test('the real host reuses the approved Wasm artifact with signed zero-inference receipts', async t => {
  const { host, base } = await openHost(t);
  const admitted = await host.admitCapability({
    ...candidate, independentTestVectors: [{ inputs: { cents: 4 }, expectedOutput: 8 }],
  });
  assert.equal(admitted.admitted, true, admitted.reason);
  for (const run of [() => host.submitTask(request), () => host.submitConversationTurn(request)]) {
    const execution = await run();
    assert.equal(execution.ok, true, execution.reason);
    assert.equal(execution.receiptVerified, true);
    assert.equal(execution.output.result, 34);
    assert.equal(execution.receipt.core.assuranceTier, 'PROVEN_DUAL_SMT_WASM');
    assert.equal(execution.receipt.core.metrics.tokensUsed, 0);
    assert.equal(execution.receipt.core.metrics.modelInvoked, false);
  }

  const other = join(base, 'other');
  mkdirSync(other);
  await host.openProject(other, { waitForReflexes: false });
  const spy = t.mock.method(host.runtime, 'execute');
  for (const run of [
    () => host.submitTask(request),
    () => host.submitConversationTurn(request),
    () => host.submitConversationTurn({ prompt: 'Describe a melody', inputs: request.inputs, subCapabilityId: candidate.capabilityId }),
  ]) {
    const result = await run();
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CROSS_WORKSPACE_CAPABILITY_ISOLATED');
  }
  assert.equal(spy.mock.callCount(), 0);
  const foreign = await host.admitCapability(candidate);
  assert.equal(foreign.code, 'CAPABILITY_ID_CONFLICT');
  assert.equal(host.runtime.compoundingEngine.registry.records.size, 1);
});

test('an admission survives a signed restart as evidence without reauthorizing execution', async t => {
  const { host, restart } = await openHost(t);
  const admission = await host.admitCapability(candidate);
  assert.equal(admission.admitted, true, admission.reason);
  const stored = host.runtime.state.getEntity('capability', candidate.capabilityId);
  const { state } = stored;
  const record = host.runtime.compoundingEngine.registry.records.get(admission.key);
  assert.equal(state.manifestHash, record.manifestHash);
  assert.equal(state.wasmSha256, record.manifest.wasmSha256);
  assert.equal(state.sourceSha256, createHash('sha256').update(candidate.candidateJs).digest('hex'));
  assert.equal(state.publisherKeySha256, createHash('sha256').update(record.publisherPublicKeyPem).digest('hex'));
  assert.equal(state.signatureSha256, admission.capability.signatureSha256);
  assert.equal(state.workspaceNamespaceHash, host.flywheel.workspaceNamespaceHash);
  assert.equal(state.namespace, '@islx/workspace-local');
  assert.equal(state.permissionScope, 'pure');
  assert.equal(state.internalAssuranceTier, 'PROVEN_DUAL_SMT_WASM');
  assert.equal(state.candidateJs, undefined);
  assert.equal((await host.getWorkspaceSnapshot()).releaseGate.dualSmtVerifiedContracts, 1);
  const reopened = await restart();
  const ledger = reopened.runtime.state.verifyLedger();
  assert.equal(ledger.valid, true);
  assert.equal(ledger.signaturesVerified, ledger.lastSeq);
  assert.deepEqual(reopened.runtime.state.getEntity('capability', candidate.capabilityId), stored);
  const registry = reopened.runtime.compoundingEngine.registry;
  const persisted = registry.records.get(admission.key);
  assert.equal(persisted.manifestHash, state.manifestHash);
  assert.equal(registry.verifyRecordIntegrity(persisted).ok, true);
  assert.equal(reopened.runtime.resolver.byCapabilityId.has(candidate.capabilityId), false);
  assert.equal(reopened.flywheel.getProvenance(candidate.capabilityId), null);
  assert.equal((await reopened.getWorkspaceSnapshot()).releaseGate.dualSmtVerifiedContracts, 0);
  assert.equal((await reopened.reverifyCapability(candidate.capabilityId)).restored, false);
  reopened.runtime.capabilities.register(admission.capability);
  const spy = t.mock.method(reopened.runtime, 'execute');
  const denied = await reopened.submitTask(request);
  assert.equal(denied.code, 'ADMISSION_EVIDENCE_MISMATCH', denied.reason);
  assert.equal(spy.mock.callCount(), 0);
});

test('a failed admission write revokes the staged artifact before resolver registration', async t => {
  const { host, restart } = await openHost(t);
  const runtime = host.runtime.stateRuntime;
  const transition = runtime.applyTransition.bind(runtime);
  t.mock.method(runtime, 'applyTransition', input => input.transitionType === 'islx.workspace.capability_admitted'
    ? { ok: false, reason: 'simulated write failure' } : transition(input));
  const result = await host.admitCapability({ ...candidate, persistAdmission: () => ({ ok: true }) });
  assert.equal(result.code, 'ADMISSION_PERSISTENCE_FAILED', result.reason);
  assert.equal(result.admitted, false);
  assert.equal(host.runtime.state.getEntity('capability', candidate.capabilityId), null);
  assert.equal(host.runtime.resolver.byCapabilityId.has(candidate.capabilityId), false);
  assert.equal(host.flywheel.getProvenance(candidate.capabilityId), null);
  assert.equal(host.runtime.compoundingEngine.getStats().promotions, 0);
  const reopened = await restart();
  const registry = reopened.runtime.compoundingEngine.registry;
  assert.equal(registry.records.get('workspace.double@1.0.0').revoked, true);
  assert.equal((await reopened.admitCapability(candidate)).code, 'CAPABILITY_REVOKED');
});

test('a verified source task and its admission commit in one signed transition', async t => {
  const { host } = await openHost(t);
  const source = await host.submitTask({
    prompt: candidate.title,
    fallbackModel: async () => ({
      output: 'Prepared a candidate', candidateJs: candidate.candidateJs, tokensUsed: 7, modelId: 'offline-fixture',
    }),
  });
  assert.equal(source.canCrystallize, true, source.reason);
  const result = await host.crystallizeFromTask({ ...candidate, taskId: source.taskId });
  assert.equal(result.admitted, true, result.reason);
  const task = host.runtime.state.getEntity('task', source.taskId);
  const capability = host.runtime.state.getEntity('capability', candidate.capabilityId);
  assert.equal(task.updatedAtSeq, capability.updatedAtSeq);
  assert.equal(task.assuranceTier, 'OBSERVED');
  assert.equal(task.state.canCrystallize, false);
  assert.equal(task.state.crystallizedCapabilityId, candidate.capabilityId);
  assert.equal(capability.state.sourceTaskId, source.taskId);
  assert.equal(capability.state.originModelId, 'offline-fixture');
  assert.equal(host.runtime.state.verifyLedger().valid, true);
  assert.equal(host._verifyCapabilityArtifactIntegrity(result.capability).ok, true);
});

test('invalid ledger heads and registry revocation both block local execution', async t => {
  const { host } = await openHost(t);
  const admission = await host.admitCapability(candidate);
  assert.equal(admission.admitted, true, admission.reason);
  const spy = t.mock.method(host.runtime, 'execute');
  const ledger = host.runtime.state.verifyLedger();
  const mock = t.mock.method(host.runtime.stateRuntime, 'verifyLedger', () => ({ ...ledger, lastEventHash: 'stale' }));
  assert.equal((await host.submitTask(request)).code, 'ADMISSION_EVIDENCE_MISMATCH');
  mock.mock.restore();
  assert.equal(host._verifyCapabilityArtifactIntegrity(admission.capability).ok, true);
  const { environmentalBindings } = admission.capability;
  const original = environmentalBindings.authorityScopeHash;
  environmentalBindings.authorityScopeHash = 'changed';
  assert.equal(host._verifyCapabilityArtifactIntegrity(admission.capability).ok, false);
  environmentalBindings.authorityScopeHash = original;
  assert.equal(host._verifyCapabilityArtifactIntegrity(admission.capability).ok, true);
  const registry = host.runtime.compoundingEngine.registry;
  assert.equal(registry.revoke(admission.key).ok, true);
  assert.equal((await host.submitTask(request)).code, 'ADMISSION_EVIDENCE_MISMATCH');
  assert.equal(spy.mock.callCount(), 0);
});

test('a validly signed ledger edit cannot replace the admission originally checked in this host', async t => {
  const { host } = await openHost(t);
  const admission = await host.admitCapability(candidate);
  assert.equal(admission.admitted, true, admission.reason);
  const state = host.runtime.state.getEntity('capability', candidate.capabilityId).state;
  const update = host._upsertWorkspaceEntity('capability', candidate.capabilityId, { ...state, sourceSha256: 'a'.repeat(64) });
  assert.equal(update.ok, true);
  assert.equal(host.runtime.state.verifyLedger().valid, true);
  const spy = t.mock.method(host.runtime, 'execute');
  assert.equal((await host.submitConversationTurn(request)).code, 'ADMISSION_EVIDENCE_MISMATCH');
  assert.equal(spy.mock.callCount(), 0);
});

async function learnForRestart(t) {
  const { host, restart } = await openHost(t);
  const task = await host.submitTask({
    prompt: candidate.title,
    fallbackModel: async () => ({
      output: 'Candidate', candidateJs: candidate.candidateJs, tokensUsed: 7, modelId: 'offline-teacher',
    }),
  });
  const admitted = await host.crystallizeFromTask({ ...candidate, taskId: task.taskId, persistForReuse: true });
  assert.equal(admitted.admitted, true, admitted.reason);
  return { restart, admitted };
}

test('restart reuse re-proves a signed task and executes unseen input without another acquisition', async t => {
  const { restart, admitted } = await learnForRestart(t);
  const host = await restart();
  const id = candidate.capabilityId;
  assert.equal(host.runtime.resolver.byCapabilityId.has(id), false);
  const original = host.runtime.state.getEntity('capability', id);
  const registry = host.runtime.compoundingEngine.registry;
  const publish = t.mock.method(registry, 'publish');
  const restore = await host.reverifyCapability(id);
  assert.equal(restore.restored, true, JSON.stringify(restore));
  assert.equal(restore.key, admitted.key);
  assert.equal(publish.mock.callCount(), 0);
  assert.equal(host.runtime.compoundingEngine.getStats().promotions, 0);
  assert.deepEqual(host.runtime.state.getEntity('capability', id), original);
  assert.equal((await host.reverifyCapability(id)).restored, false);
  const fallbackModel = t.mock.fn();
  const result = await host.submitTask({ prompt: candidate.title, inputs: { cents: 731 }, fallbackModel });
  assert.equal(result.verifiedReuse, true, result.reason);
  assert.equal(result.output.result, 1462);
  assert.equal(fallbackModel.mock.callCount(), 0);
});

test('restart reuse refuses drift, invalid ledger, stale leases and revoked artifacts', async t => {
  const { restart, admitted } = await learnForRestart(t);
  const host = await restart();
  const id = candidate.capabilityId;
  const root = host.workspaceRoot;
  const registry = host.runtime.compoundingEngine.registry;
  const publish = t.mock.method(registry, 'publish');
  const check = async (options = {}, expected = false) => {
    const opened = await host.openProject(root, { waitForReflexes: false, reverifyCapabilities: [id], ...options });
    assert.equal(opened.reverified[0].restored, expected, JSON.stringify(opened.reverified));
    assert.equal(host.runtime.resolver.byCapabilityId.has(id), expected);
    assert.equal(publish.mock.callCount(), 0);
  };
  await check({ requirements: 'changed' });
  await check({ leaseExpiresAtMs: Date.now() - 1000 });
  const ledger = t.mock.method(host.runtime.stateRuntime, 'verifyLedger', () => ({ valid: false }));
  await check();
  ledger.mock.restore();
  const record = registry.records.get(admitted.key);
  const wasm = record.artifacts.wasmBytesBase64;
  record.artifacts.wasmBytesBase64 = 'AA==';
  await check();
  record.artifacts.wasmBytesBase64 = wasm;
  assert.equal(registry.revoke(admitted.key).ok, true);
  await check();
  const fresh = await restart();
  assert.equal((await fresh.reverifyCapability(id)).restored, false);
  assert.equal(fresh.runtime.resolver.byCapabilityId.has(id), false);
});

test('restart reuse can be requested at project open and preserves the original proof across restarts', async t => {
  const { restart } = await learnForRestart(t);
  const id = candidate.capabilityId;
  for (let i = 0; i < 2; i++) {
    const host = await restart();
    const opened = await host.openProject(host.workspaceRoot, { waitForReflexes: false, reverifyCapabilities: [id, id] });
    assert.equal(opened.reverified.length, 1);
    assert.equal(opened.reverified[0].restored, true, JSON.stringify(opened.reverified));
    assert.equal(host.flywheel.getProvenance(id).originModelId, 'offline-teacher');
  }
});

test('restart reuse can retry after proof failure without overwriting or revoking the original', async t => {
  const { restart, admitted } = await learnForRestart(t);
  const host = await restart();
  const engine = host.runtime.compoundingEngine;
  const id = candidate.capabilityId;
  const original = structuredClone(engine.registry.records.get(admitted.key));
  const failure = t.mock.method(engine, 'captureAndPromoteJs', async () => {
    throw new Error('Solver unavailable');
  });
  assert.equal((await host.reverifyCapability(id)).restored, false);
  assert.equal(failure.mock.callCount(), 1);
  assert.equal(host.runtime.resolver.byCapabilityId.has(id), false);
  assert.equal(host.flywheel.getProvenance(id), null);
  assert.deepEqual(engine.registry.records.get(admitted.key), original);
  failure.mock.restore();
  assert.equal((await host.reverifyCapability(id)).restored, true);
  assert.deepEqual(engine.registry.records.get(admitted.key), original);
});

test('restart reuse requires explicit opt-in and rejects a later replacement of the signed task', async t => {
  const { host } = await openHost(t);
  assert.equal((await host.admitCapability({ ...candidate, persistForReuse: true })).code, 'REPLAY_INPUT_REQUIRED');
  const { restart, admitted } = await learnForRestart(t);
  const reopened = await restart();
  const taskId = admitted.provenance.sourceTaskId;
  const task = reopened.runtime.state.getEntity('task', taskId);
  const write = reopened._upsertWorkspaceEntity('task', taskId, { ...task.state, candidateJs: 'function double(cents) { return 0; }' });
  assert.equal(write.ok, true);
  assert.equal(reopened.runtime.state.verifyLedger().valid, true);
  assert.equal((await reopened.reverifyCapability(candidate.capabilityId)).restored, false);
  assert.equal(reopened.runtime.resolver.byCapabilityId.has(candidate.capabilityId), false);
});

async function compositionFixture(t) {
  const { host, restart } = await openHost(t);
  const fee = {
    capabilityId: 'workspace.fee', title: 'Apply fixed service fee',
    candidateJs: 'function addFee(cents) { return cents + 5; }',
    normativeContract: { preconditions: candidate.normativeContract.preconditions, postconditions: ['result.value == input.cents + 5'] },
    independentTestVectors: [{ args: [3], expected: 8 }, { args: [14], expected: 19 }],
  };
  const extra = {
    capabilityId: 'workspace.increment', title: 'Increment counter',
    candidateJs: 'function increment(cents) { return cents + 1; }',
    normativeContract: { preconditions: candidate.normativeContract.preconditions, postconditions: ['result.value == input.cents + 1'] },
    independentTestVectors: [{ args: [3], expected: 4 }, { args: [14], expected: 15 }],
  };
  for (const leaf of [extra, fee, candidate]) {
    const task = await host.submitTask({
      prompt: leaf.title,
      fallbackModel: async () => ({ output: 'Candidate', candidateJs: leaf.candidateJs, tokensUsed: 7, modelId: 'offline-teacher' }),
    });
    const admission = await host.crystallizeFromTask({ ...leaf, taskId: task.taskId, persistForReuse: true });
    assert.equal(admission.admitted, true, admission.reason);
  }
  const goal = {
    capabilityId: 'workspace.checkout', title: 'Calculate checkout total',
    normativeContract: { preconditions: ['input.x >= 0', 'input.x <= 5000'], postconditions: ['result.value == input.x * 2 + 5'] },
    independentTestVectors: [{ args: [10], expected: 25 }, { args: [25], expected: 55 }],
  };
  const parents = [fee.capabilityId, candidate.capabilityId];
  return { host, restart, goal, parents, extra, fee };
}

test('composition learns order, proves the chain, restores it and respects parent revocation', async t => {
  const { host, restart, goal, parents, extra, fee } = await compositionFixture(t);
  const attempt = patch => host.composeCapabilities({ ...goal, ...patch });
  assert.equal((await attempt({ parts: [fee.capabilityId, 'missing'] })).code, 'COMPOSITION_STALE');
  assert.equal((await attempt({ independentTestVectors: [{ args: [10], expected: 16 }] })).code, 'AMBIGUOUS_COMPOSITION');
  assert.equal((await attempt({ independentTestVectors: [{ args: [10], expected: 88 }] })).code, 'NO_MATCHING_COMPOSITION');
  const ambiguous = {
    parts: [fee.capabilityId, extra.capabilityId],
    normativeContract: { ...goal.normativeContract, postconditions: ['result.value == input.x + 6'] },
    independentTestVectors: [{ args: [10], expected: 16 }],
  };
  assert.equal((await attempt(ambiguous)).code, 'AMBIGUOUS_COMPOSITION');
  assert.equal((await attempt({ ...ambiguous, independentTestVectors: [{ args: [10001], expected: 10007 }] })).code,
    'NO_MATCHING_COMPOSITION');
  // Both orders add six. Losing evidence for either step must not make the other order unique.
  const registry = host.runtime.compoundingEngine.registry;
  for (const index of [0, 1]) {
    const probe = t.mock.method(registry, 'invokeWasm');
    probe.mock.mockImplementationOnce(async () => ({ ok: false, code: 'WASM_BINARY_TAMPERED' }), index);
    try {
      const refused = await attempt(ambiguous);
      assert.equal(refused.admitted, false);
      assert.equal(refused.code, 'COMPOSITION_PROBE_FAILED');
      assert.equal(registry.records.size, 3);
      assert.equal(host.runtime.state.getEntity('capability', goal.capabilityId), null);
    } finally {
      probe.mock.restore();
    }
  }
  // Matching examples cannot justify a false universal law or a broken intermediate precondition.
  for (const contract of [
    { ...goal.normativeContract, postconditions: ['result.value == input.x * 2 + 6'] },
    { ...goal.normativeContract, preconditions: ['input.x >= 0', 'input.x <= 6000'] },
  ]) {
    const denied = await attempt({ normativeContract: contract });
    assert.equal(denied.admitted, false, denied.reason);
    assert.equal(denied.code, 'DUAL_SMT_FAILED', denied.reason);
    assert.equal(host.runtime.resolver.byCapabilityId.has(goal.capabilityId), false);
    assert.equal(host.runtime.state.getEntity('capability', goal.capabilityId), null);
    assert.equal(host.runtime.compoundingEngine.registry.records.size, 3);
  }
  const learned = await host.composeCapabilities(goal);
  assert.equal(learned.admitted, true, learned.code + ' ' + learned.reason);
  assert.deepEqual(learned.capability.composedOf, [...parents].sort());
  assert.equal((await host.composeCapabilities(goal)).code, 'CAPABILITY_ID_CONFLICT');
  const initial = await host.submitTask({ prompt: goal.title, inputs: { x: 5000 } });
  assert.equal(initial.verifiedReuse, true, initial.reason);
  assert.equal(initial.output.result, 10005);
  const next = await restart();
  assert.equal((await next.reverifyCapability(goal.capabilityId)).restored, false);
  for (const id of [...parents, goal.capabilityId]) {
    const restored = await next.reverifyCapability(id);
    assert.equal(restored.restored, true, id + JSON.stringify(restored));
  }
  const fallbackModel = t.mock.fn();
  const result = await next.submitTask({ prompt: goal.title, inputs: { x: 731 }, fallbackModel });
  assert.equal(result.verifiedReuse, true, result.reason);
  assert.equal(result.output.result, 1467);
  assert.equal(fallbackModel.mock.callCount(), 0);
  next.runtime.compoundingEngine.registry.revoke('workspace.fee@1.0.0');
  const denied = await next.submitTask({ prompt: goal.title, capabilityId: goal.capabilityId, inputs: { x: 731 } });
  assert.equal(denied.code, 'ADMISSION_EVIDENCE_MISMATCH');
});

test('recursive composition discovers a chain, shares ancestors and blocks revoked grandparents', async t => {
  const { host, restart, goal, parents, extra, fee } = await compositionFixture(t);
  const checkout = await host.composeCapabilities(goal);
  assert.equal(checkout.admitted, true, checkout.reason);
  const adjusted = {
    capabilityId: 'workspace.adjusted', title: 'Compute adjusted balance',
    normativeContract: { preconditions: goal.normativeContract.preconditions, postconditions: ['result.value == input.x * 2 + 6'] },
    independentTestVectors: [{ args: [10], expected: 26 }, { args: [25], expected: 56 }],
  };
  const invalid = await host.composeCapabilities(adjusted);
  assert.equal(invalid.code, 'DUAL_SMT_FAILED', invalid.reason);
  assert.equal(host.runtime.state.getEntity('capability', adjusted.capabilityId), null);
  adjusted.normativeContract.preconditions = ['input.x >= 0', 'input.x <= 4997'];
  const result = await host.composeCapabilities(adjusted);
  assert.equal(result.admitted, true, result.code + ' ' + result.reason);
  assert.deepEqual(result.capability.composedOf, [extra.capabilityId, goal.capabilityId].sort());
  // Applying checkout, then adjusted, evaluates checkout twice through a shared branch.
  const combined = {
    capabilityId: 'workspace.combined', title: 'Evaluate combined amount',
    normativeContract: { preconditions: ['input.x >= 0', 'input.x <= 2496'], postconditions: ['result.value == input.x * 4 + 16'] },
    independentTestVectors: [{ args: [10], expected: 56 }, { args: [25], expected: 116 }],
  };
  const final = await host.composeCapabilities(combined);
  assert.equal(final.admitted, true, final.code + ' ' + final.reason);
  assert.deepEqual(final.capability.composedOf, [goal.capabilityId, adjusted.capabilityId].sort());
  const next = await restart();
  for (const id of [...parents, extra.capabilityId, goal.capabilityId, adjusted.capabilityId, combined.capabilityId]) {
    const restored = await next.reverifyCapability(id);
    assert.equal(restored.restored, true, id + JSON.stringify(restored));
  }
  const fallbackModel = t.mock.fn();
  const query = { prompt: combined.title, inputs: { x: 731 }, fallbackModel };
  const run = await next.submitTask(query);
  assert.equal(run.verifiedReuse, true, run.reason);
  assert.equal(run.output.result, 2940);
  assert.equal(next.runtime.compoundingEngine.registry.revoke(fee.capabilityId + '@1.0.0').ok, true);
  const denied = await next.submitTask(query);
  assert.equal(denied.code, 'ADMISSION_EVIDENCE_MISMATCH');
  assert.equal(fallbackModel.mock.callCount(), 0);
});

test('autonomous abstraction proposes an observed chain, proves on acceptance and restores it', async t => {
  const { host, restart, fee } = await compositionFixture(t);
  const fallbackModel = t.mock.fn();
  async function checkout(cents) {
    const run = (cap, input) => host.submitTask({
      prompt: cap.title, capabilityId: cap.capabilityId, inputs: { cents: input }, fallbackModel,
    });
    const first = await run(candidate, cents);
    assert.equal(first.verifiedReuse, true, first.reason);
    const second = await run(fee, first.output.result);
    assert.equal(second.verifiedReuse, true, second.reason);
    return second.abstractionProposal;
  }
  for (const input of [0, 0, 5000]) assert.equal(await checkout(input), undefined);
  const proposal = await checkout(100);
  assert.ok(proposal);
  assert.deepEqual(proposal.parts, [candidate.capabilityId, fee.capabilityId]);
  assert.deepEqual(proposal.normativeContract.postconditions, ['result.value == input.x * 2 + 5']);
  assert.equal(host.runtime.state.getEntity('capability', proposal.capabilityId), null);
  assert.equal(await checkout(120), undefined);
  const id = proposal.capabilityId;
  proposal.normativeContract.postconditions[0] = 'result.value == 0';
  const accepted = await host.acceptAbstraction(proposal.proposalId);
  assert.equal(accepted.admitted, true, accepted.code + ' ' + accepted.reason);
  const next = await restart();
  for (const parent of [...proposal.parts, id]) {
    const restored = await next.reverifyCapability(parent);
    assert.equal(restored.restored, true, restored.reason);
  }
  const result = await next.submitTask({ prompt: proposal.title, inputs: { x: 731 }, fallbackModel });
  assert.equal(result.verifiedReuse, true, result.reason);
  assert.equal(result.output.result, 1467);
  assert.equal(fallbackModel.mock.callCount(), 0);
});

test('autonomous abstraction in conversation blocks acceptance after parent revocation', async t => {
  const { host, fee } = await compositionFixture(t);
  let proposal;
  for (const cents of [1, 100, 700]) {
    for (const [cap, input] of [[candidate, cents], [fee, 2 * cents]]) {
      const turn = await host.submitConversationTurn({
        capabilityId: cap.capabilityId, prompt: cap.title, inputs: { cents: input },
      });
      assert.equal(turn.receiptVerified, true, turn.reason);
      proposal = turn.abstractionProposal;
    }
  }
  assert.ok(proposal);
  host.runtime.compoundingEngine.registry.revoke(fee.capabilityId + '@1.0.0');
  assert.equal((await host.acceptAbstraction(proposal.proposalId)).code, 'ABSTRACTION_UNAVAILABLE');
  assert.equal(host.runtime.state.getEntity('capability', proposal.capabilityId), null);
});

test('autonomous abstraction cannot publish a coincidental fit with an unseen exception', async t => {
  const { host } = await compositionFixture(t);
  const special = {
    capabilityId: 'workspace.special', title: 'Calculate special surcharge',
    candidateJs: 'function special(cents) { if (cents == 42) { return 0; } return cents + 7; }',
    normativeContract: { preconditions: candidate.normativeContract.preconditions, postconditions: ['result.value >= 0'] },
    independentTestVectors: [{ args: [42], expected: 0 }, { args: [14], expected: 21 }],
  };
  const task = await host.submitTask({
    prompt: special.title,
    fallbackModel: async () => ({ output: 'Candidate', candidateJs: special.candidateJs, tokensUsed: 7, modelId: 'offline-teacher' }),
  });
  const admission = await host.crystallizeFromTask({ ...special, taskId: task.taskId, persistForReuse: true });
  assert.equal(admission.admitted, true, admission.reason);
  let proposal;
  for (const x of [1, 100, 700]) {
    for (const [cap, cents] of [[candidate, x], [special, 2 * x]]) {
      const result = await host.submitTask({ prompt: cap.title, capabilityId: cap.capabilityId, inputs: { cents } });
      assert.equal(result.verifiedReuse, true, result.reason);
      proposal = result.abstractionProposal;
    }
  }
  assert.ok(proposal);
  const rejected = await host.acceptAbstraction(proposal.proposalId);
  assert.equal(rejected.code, 'DUAL_SMT_FAILED', rejected.reason);
  assert.equal(host.runtime.resolver.byCapabilityId.has(proposal.capabilityId), false);
  assert.equal(host.runtime.state.getEntity('capability', proposal.capabilityId), null);
});

async function learnBufferRule(t, parts, samples) {
  const { host, restart } = await openHost(t);
  for (const part of parts) {
    const task = await host.submitTask({
      prompt: part.title,
      fallbackModel: async () => ({ output: 'Candidate', candidateJs: part.candidateJs, tokensUsed: 7, modelId: 'offline-teacher' }),
    });
    const admitted = await host.crystallizeFromTask({ ...part, taskId: task.taskId, persistForReuse: true });
    assert.equal(admitted.admitted, true, admitted.code + ' ' + admitted.reason);
  }
  let proposal;
  for (const sample of samples) {
    let x = sample;
    for (const part of parts) {
      const task = await host.submitTask({ capabilityId: part.capabilityId, prompt: part.title, inputs: { x } });
      assert.equal(task.verifiedReuse, true, task.reason);
      x = task.output.result;
      proposal = task.abstractionProposal;
    }
  }
  assert.ok(proposal);
  const admitted = await host.acceptAbstraction(proposal.proposalId);
  assert.equal(admitted.admitted, true, admitted.code + ' ' + admitted.reason);
  const next = await restart();
  for (const id of [...proposal.parts, proposal.capabilityId]) {
    const restored = await next.reverifyCapability(id);
    assert.equal(restored.restored, true, id + ' ' + restored.reason);
  }
  return async (x, expected) => {
    const task = await next.submitTask({ prompt: proposal.title, inputs: { x }, fallbackModel: false });
    assert.equal(task.verifiedReuse, true, task.reason);
    assert.equal(task.output.result, expected);
  };
}

test('quadratic buffer sizing learns square texture bytes from four executions', async t => {
  const check = await learnBufferRule(t, [
    {
      capabilityId: 'workspace.area', title: 'Count square texture pixels',
      candidateJs: 'function area(x) { return x * x; }',
      normativeContract: { preconditions: ['input.x >= 0', 'input.x <= 512'], postconditions: ['result.value == input.x * input.x'] },
      independentTestVectors: [{ args: [3], expected: 9 }, { args: [14], expected: 196 }],
    },
    {
      capabilityId: 'workspace.rgba', title: 'Compute RGBA bytes',
      candidateJs: 'function rgba(x) { return x * 4; }',
      normativeContract: { preconditions: ['input.x >= 0', 'input.x <= 262144'], postconditions: ['result.value == input.x * 4'] },
      independentTestVectors: [{ args: [3], expected: 12 }, { args: [14], expected: 56 }],
    },
  ], [16, 64, 128, 512]);
  await check(256, 262144);
});

test('conditional buffer sizing learns format overhead and reuses both branches', async t => {
  const check = await learnBufferRule(t, [
    {
      capabilityId: 'workspace.pad', title: 'Add packet prefix',
      candidateJs: 'function prefix(x) { return x + 4; }',
      normativeContract: { preconditions: ['input.x >= 0', 'input.x <= 4096'], postconditions: ['result.value == input.x + 4'] },
      independentTestVectors: [{ args: [3], expected: 7 }, { args: [14], expected: 18 }],
    },
    {
      capabilityId: 'workspace.frame', title: 'Calculate framed bytes',
      candidateJs: 'function frame(x) { if (x <= 255) { return x + 1; } return x + 3; }',
      normativeContract: {
        preconditions: ['input.x >= 0', 'input.x <= 4100'],
        postconditions: ['(input.x <= 255) implies (result.value == input.x + 1)', '(input.x > 255) implies (result.value == input.x + 3)'],
      },
      independentTestVectors: [{ args: [255], expected: 256 }, { args: [256], expected: 259 }],
    },
  ], [1, 1024, 251, 252, 128, 768]);
  await check(250, 255);
  await check(253, 260);
});
