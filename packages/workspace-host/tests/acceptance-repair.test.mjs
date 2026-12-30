import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { normalizeSigningKeyPair } from '../../sdk/src/receipt.mjs';
import { editHookTurn, consumeRepairLimit } from '../src/edit-hook-turn.mjs';
import { acquireEditHook } from '../src/edit-hook.mjs';
import { applyWorkspaceEdits, precheckWorkspaceEdits, warmWorkspace } from '../src/edit-precheck.mjs';
import { validateWorkspaceCommand } from '../src/contracts.mjs';
import { createWorkspaceHost } from '../src/index.mjs';

const file = 'price.ts';
const sidecar = 'price.islx.json';
const before = 'export function double(x: number): number { return x * 2; }';
const spec = JSON.stringify({
  fnName: 'double',
  params: ['x'],
  normativeContract: {
    preconditions: ['input.x >= 0', 'input.x <= 10000'],
    postconditions: ['result.value == input.x * 2'],
  },
  independentTestVectors: [
    { args: [181], expected: 362 },
    { args: [37], expected: 74 },
  ],
});
const prompt = 'Simplify the return expression in price.ts';
const modelId = 'claude-sonnet-5-5';

// READY describes the baseline. A proposed edit has its own bounded worker
// request. Only poll that exact request while its diagnostics are pending.
async function completeDiagnostics(run, request) {
  for (let poll = 0; poll < 32; poll++) {
    const result = await run(request);
    if (result.code !== 'DIAGNOSTICS_PENDING') return result;
    assert.equal(result.status, 'PENDING');
    assert.equal(result.acceptance, undefined);
    assert.deepEqual(result.diagnostics, []);
  }
  assert.fail('diagnostics never completed for the pending edit');
}

async function project(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'skimp-examples-')));
  const root = join(dir, 'repo');
  mkdirSync(root);
  const write = (path, text) => writeFileSync(join(root, path), text);
  execFileSync('git', ['-c', 'core.hooksPath=/dev/null', 'init', '-q'], { cwd: root });
  write(file, before);
  write(sidecar, spec);
  // Approval must remain bound even for sidecars outside the Git tree.
  write('.gitignore', '*.islx.json\n*.contract.json\n');
  write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, types: [], skipLibCheck: true } }));
  const contexts = [];
  const proposals = [3, 4, 5].map((n) => before.replace('x * 2', 'x * ' + n));
  async function reject() {
    const hook = await acquireEditHook(root, 0);
    try {
      for (const content of proposals) {
        const socket = createConnection({ path: hook.env.SKIMPCODE_EDIT_SOCKET });
        socket.end(JSON.stringify({
          hook_event_name: 'PreToolUse',
          tool_name: 'Write',
          cwd: root,
          tool_input: { file_path: file, content },
        }));
        const chunks = [];
        for await (const chunk of socket) chunks.push(chunk);
        const info = JSON.parse(Buffer.concat(chunks).toString('utf8')).hookSpecificOutput;
        assert.equal(info.permissionDecision, 'deny');
        assert.doesNotMatch(info.permissionDecisionReason, /181|362|x \* [345]/);
      }
      return hook.finish();
    } finally {
      hook.release();
    }
  }
  let attempt = reject;
  const provider = async (input) => {
    contexts.push(input.previousVerification);
    const report = await attempt();
    if (!report) return { text: 'No changes', modelId, tokensUsed: 0, modelInvoked: false };
    throw Object.assign(new Error(report.reason), { code: report.code, modelId, editVerification: report });
  };
  const options = {
    workspaceRoot: root,
    stateDir: join(dir, 'state'),
    reverifySavedOnOpen: true,
    loadEcosystem: false,
    signingKeyPair: normalizeSigningKeyPair(),
    providers: { 'claude-code': provider },
  };
  let host;
  const open = async () => {
    await host?.close();
    host = await createWorkspaceHost(options);
    const opened = await host.openProject(root, { waitForReflexes: false });
    assert.equal(opened.ok, true);
    assert.equal((await warmWorkspace(root, [file])).status, 'READY');
  };
  t.after(async () => {
    await host?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await open();
  const bridge = (type, payload) => host.handleBridgeCommand({ type: 'workspace.' + type, payload });
  const chat = await bridge('createConversation', { providerId: 'claude-code', modelId: 'auto' });
  const send = () => bridge('sendMessage', { conversationId: chat.conversation.conversationId, prompt });
  const save = async () => {
    const request = { title: 'Double cents', path: file };
    const review = await bridge('reviewFunction', request);
    assert.equal(review.ok, true, review.reason);
    const saved = await bridge('saveFunction', { ...request, reviewHash: review.review.reviewHash });
    assert.equal(saved.ok, true, saved.reason);
    return saved.capabilityId;
  };
  return {
    root,
    write,
    contexts,
    proposals,
    open,
    send,
    save,
    bridge,
    reject,
    get host() {
      return host;
    },
    next(fn = async () => null) {
      attempt = fn;
    },
  };
}

test('approved examples detect real regressions, survive restart, and supply only a count to Auto', async (t) => {
  const f = await project(t);
  const capabilityId = await f.save();
  const failure = await f.send();
  assert.equal(failure.code, 'REPAIR_LIMIT', failure.reason);
  assert.equal(failure.receiptVerified, false);
  assert.equal(failure.turn.repairEvidence.pins.length, 3);
  assert.ok(failure.turn.repairEvidence.pins.every((p) => p.capabilityId === capabilityId));
  const saved = f.host.runtime.state.getEntity('turn', failure.turn.turnId);
  assert.equal(saved.dirty, false);
  const regressions = saved.state.nativeEdits.regressions;
  assert.deepEqual(
    regressions.map((r) => [r.rejection, r.tests, r.failed]),
    [
      [1, 2, 2],
      [2, 2, 2],
      [3, 2, 2],
    ],
  );
  const wasm = f.host.flywheel.getProvenance(capabilityId).wasmSha256;
  assert.match(wasm, /^[0-9a-f]{64}$/);
  for (const entry of regressions) assert.equal(entry.baselineWasmHash, wasm);
  assert.equal(new Set(regressions.map((r) => r.proposalHash)).size, 3);
  const history = (await f.host.getGovernanceAndEconomics()).economics.editHistory;
  assert.equal(history.status, 'ready');
  assert.equal(history.runs.length, 1);
  const [event] = f.host.runtime.stateRuntime.readEvents({ fromSeq: saved.updatedAtSeq, toSeq: saved.updatedAtSeq });
  assert.deepEqual(history.runs[0], {
    at: event.timestamp,
    providerId: 'claude-code', modelId, protocol: 'write', outcome: 'stopped',
    checks: 3, rejected: 3, typeRejections: 0, contractRejections: 3, tokensUsed: null, inferenceUsd: null,
  });
  assert.equal(f.host.runtime.state.verifyLedger().valid, true);
  assert.equal(readFileSync(join(f.root, file), 'utf8'), before);
  assert.deepEqual(f.contexts, [undefined]);
  f.next();
  await f.open();
  assert.deepEqual((await f.host.getGovernanceAndEconomics()).economics.editHistory, history);
  assert.equal(f.contexts.length, 1);
  const retry = await f.send();
  assert.equal(retry.ok, true, retry.reason);
  assert.deepEqual(f.contexts[1], {
    code: 'REPAIR_LIMIT',
    previousModel: modelId,
    rejected: 3,
    regressionCount: 3,
    diagnostics: [],
  });
  assert.equal(f.contexts.length, 2);
  await f.send();
  assert.equal(f.contexts[2], undefined);
});

for (const invalidation of [
  'unapproved',
  'revoked',
  'changed ignored contract',
  'new ignored contract',
  'copied report',
  'pre-recorded original report',
]) {
  test('no increase from ' + invalidation, async (t) => {
    const f = await project(t);
    const id = invalidation === 'unapproved' ? null : await f.save();
    if (invalidation === 'copied report') f.next(async () => structuredClone(await f.reject()));
    if (invalidation === 'pre-recorded original report') {
      // This is a real, unused repair limit for the same checkout. It was
      // reached before the provider was invoked for the turn below.
      const prior = await f.reject();
      assert.equal(prior.code, 'REPAIR_LIMIT');
      assert.equal(prior.regressions.length, 3);
      f.next(async () => prior);
    }
    const failure = await f.send();
    assert.equal(failure.code, 'REPAIR_LIMIT', failure.reason);
    // Approval after the failed turn cannot retroactively establish the baseline.
    if (invalidation === 'unapproved') await f.save();
    if (invalidation === 'revoked') assert.equal((await f.bridge('forgetFunction', { capabilityId: id })).ok, true);
    if (invalidation === 'changed ignored contract') f.write(sidecar, spec + '\n');
    if (invalidation === 'new ignored contract') f.write('price.contract.json', spec);
    const replay = invalidation === 'copied report' || invalidation === 'pre-recorded original report';
    assert.equal(Boolean(failure.turn.repairBinding), invalidation !== 'unapproved' && !replay);
    if (replay) assert.deepEqual((await f.host.getGovernanceAndEconomics()).economics.editHistory.runs, []);
    f.next();
    await f.send();
    assert.deepEqual(f.contexts, [undefined, undefined]);
  });
}

test('a failed comparison cannot outlive authority, source bytes or the set of matching sidecars', async (t) => {
  const f = await project(t);
  const edits = [{ path: file, before, after: f.proposals[0] }];
  const request = { workspaceRoot: f.root, edits };
  const apply = (checkAuthority) => completeDiagnostics(applyWorkspaceEdits, { ...request, checkAuthority });
  // Force the slow-worker path on every run, independent of system load.
  let calls = 0;
  const deny = () => { calls++; return false; };
  const pending = await applyWorkspaceEdits({ ...request, checkAuthority: deny, timeoutMs: 0 });
  assert.equal(pending.code, 'DIAGNOSTICS_PENDING');
  assert.equal(pending.acceptance, undefined);
  assert.equal(calls, 0);
  assert.equal(readFileSync(join(f.root, file), 'utf8'), before);
  const denied = await apply(deny);
  assert.equal(denied.code, 'AUTHORITY_DENIED', denied.reason);
  assert.equal(calls, 1);
  assert.equal(denied.acceptance, undefined);
  const changed = await apply(() => {
    f.write('price.contract.json', spec);
    return true;
  });
  assert.equal(changed.code, 'STALE');
  assert.equal(changed.acceptance, undefined);
  rmSync(join(f.root, 'price.contract.json'));
  await warmWorkspace(f.root, [file]);
  const moved = await apply(() => {
    f.write(file, before + '\n');
    return true;
  });
  assert.equal(moved.code, 'STALE');
  assert.equal(moved.acceptance, undefined);
  assert.equal(readFileSync(join(f.root, file), 'utf8'), before + '\n');
});

test('one rejected comparison cannot be replayed three times and a modified report cannot be redeemed', async (t) => {
  const f = await project(t);
  const edits = [{ path: file, before, after: f.proposals[0] }];
  // Force a delayed diagnostic. Only the completed comparison can issue
  // evidence, regardless of how many times the hook polls the same edit.
  const request = { workspaceRoot: f.root, edits };
  const pending = await precheckWorkspaceEdits({ ...request, timeoutMs: 0 });
  assert.equal(pending.code, 'DIAGNOSTICS_PENDING');
  assert.equal(pending.acceptance, undefined);
  const result = await completeDiagnostics(precheckWorkspaceEdits, request);
  assert.equal(result.status, 'REJECTED', result.code);
  assert.ok(result.acceptance, result.code);
  assert.equal(result.acceptance.failed, 2);
  const tracker = editHookTurn(f.root);
  for (let i = 0; i < 3; i++) {
    tracker.begin(edits);
    tracker.record(edits, result);
  }
  const report = tracker.finish();
  assert.equal(report.code, 'REPAIR_LIMIT');
  assert.equal(report.regressions.length, 1);
  assert.equal(consumeRepairLimit(f.root, report), false);
  const genuine = await f.reject();
  genuine.regressions[0].failed = 1;
  assert.equal(consumeRepairLimit(f.root, genuine), false);
  genuine.regressions[0].failed = 2;
  assert.equal(consumeRepairLimit(f.root, genuine), false);
});

test('renderer cannot supply acceptance data or its binding on a chat turn', () => {
  for (const field of ['repairEvidence', 'acceptance', 'regressions', 'regressionCount']) {
    const result = validateWorkspaceCommand({
      type: 'workspace.sendMessage',
      payload: { conversationId: 'chat', prompt, [field]: 3 },
    });
    assert.equal(result.code, 'UNTRUSTED_REPAIR_EVIDENCE', field);
  }
});

test('a changed dependency invalidates a TypeScript rejection before it can count for escalation', async (t) => {
  const f = await project(t);
  f.write('other.ts', 'export const other: number = 12;');
  await warmWorkspace(f.root, [file, 'other.ts']);
  const result = await completeDiagnostics(precheckWorkspaceEdits, {
    workspaceRoot: f.root,
    edits: [{ path: file, before, after: before.replace('x * 2', '"wrong"') }],
    checkAuthority: () => {
      f.write('other.ts', 'export const other: number = 13;');
      return true;
    },
  });
  assert.equal(result.code, 'STALE');
  assert.deepEqual(result.diagnostics, []);
});

test('mixed language errors and example failures carry only the example count to Auto', async (t) => {
  const f = await project(t);
  await f.save();
  f.proposals[1] = before.replace('x * 2', '"bad"');
  const result = await f.send();
  assert.equal(result.code, 'REPAIR_LIMIT');
  const state = f.host.runtime.state.getEntity('turn', result.turn.turnId).state;
  assert.deepEqual(state.nativeEdits.regressions.map((r) => r.rejection), [1, 3]);
  assert.equal(state.nativeEdits.rejectionCodes[1], 'NEW_DIAGNOSTICS');
  const [run] = (await f.host.getGovernanceAndEconomics()).economics.editHistory.runs;
  assert.equal(run.typeRejections, 1);
  assert.equal(run.contractRejections, 2);
  f.next();
  await f.send();
  assert.equal(f.contexts[1]?.regressionCount, 2);
});
