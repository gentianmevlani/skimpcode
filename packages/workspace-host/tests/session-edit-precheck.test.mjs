import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { warmWorkspace } from '../src/edit-precheck.mjs';
import { createWorkspaceHost } from '../src/index.mjs';

const source = 'export const value = 1;\n';
const replacement = 'export const value = "one";\n';
const consumer = 'import { value } from "./api";\nexport const result: number = value;\n';

async function fixture(t, typescript = false) {
  const base = mkdtempSync(join(tmpdir(), 'skimp-host-edits-'));
  const root = join(base, 'workspace');
  mkdirSync(root);
  const write = (path, content) => writeFileSync(join(root, path), content);
  const read = path => readFileSync(join(root, path), 'utf8');
  if (typescript) {
    write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, types: [], skipLibCheck: true } }));
    write('api.ts', source);
    write('notes.txt', 'draft');
    write('consumer.ts', consumer);
    write('legacy.ts', 'export const existing: number = false;\n');
  }
  const host = await createWorkspaceHost({
    workspaceRoot: root, stateDir: join(base, 'state'), loadEcosystem: false,
    providerExecutor: async () => assert.fail('No external provider should run.'),
  });
  t.after(async () => {
    await host.close();
    rmSync(base, { force: true, recursive: true });
  });
  await host.openProject(root, { waitForReflexes: false });
  if (typescript) {
    const warm = await warmWorkspace(root);
    assert.equal(warm.status, 'READY', warm.reason);
  }
  const manager = host.sessionManager;
  const events = [];
  host.eventStream.subscribe(event => events.push(event.type));
  const run = payload => host.handleBridgeCommand({
    type: 'workspace.sendMessage', payload: { prompt: 'Update the export settings', manualEdit: true, ...payload },
  });
  return { host, root, write, read, manager, events, run };
}

// A busy worker can legitimately miss the interactive deadline. Each retry
// is a fresh user request. Pending attempts must leave no side effects.
async function checkWhenReady(host, read, attempt) {
  for (let i = 0; i < 30; i++) {
    const result = await attempt(i);
    if (result.status !== 'PENDING' || result.code !== 'DIAGNOSTICS_PENDING') return result;
    assert.ok(!result.receipt && !result.turn?.receipt && !result.receiptVerified);
    assert.equal(read('api.ts'), source);
    assert.equal(read('consumer.ts'), consumer);
    assert.equal(read('notes.txt'), 'draft');
    assert.deepEqual(host.recoveryEngine.listCheckpoints(), []);
    assert.deepEqual(host.sessionManager.mutationCoordinator.snapshotActiveLeases(), []);
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  assert.fail('Language diagnostics did not become available.');
}

test('editor saves report only new errors, preserve all originals, and retry as a coordinated batch', async t => {
  const { host, manager, events, read, run: save } = await fixture(t, true);
  const run = payload => checkWhenReady(host, read, () => save(payload));
  const edit = { path: 'api.ts', content: replacement };
  const bad = await run({ proposedEdits: [{ path: 'notes.txt', content: 'new' }, edit] });
  assert.equal(bad.status, 'REJECTED', bad.reason);
  assert.equal(bad.code, 'NEW_DIAGNOSTICS');
  assert.deepEqual(bad.diagnostics.map(d => d.path), ['consumer.ts']);
  assert.match(bad.reason, /consumer\.ts:2:/);
  assert.equal(bad.receiptVerified, false);
  assert.equal(bad.turn.receipt, undefined);
  assert.equal(bad.turn.assuranceClass, 'UNVERIFIED');
  assert.equal(bad.turn.tokensUsed, 0);
  assert.equal(read('api.ts'), source);
  assert.equal(read('notes.txt'), 'draft');
  assert.deepEqual(host.recoveryEngine.listCheckpoints(), []);
  assert.deepEqual(manager.mutationCoordinator.snapshotActiveLeases(), []);
  assert.equal(events.includes('file_modified'), false);
  assert.equal(events.includes('snapshot_created'), false);

  const good = await run({ proposedEdits: [edit, { path: 'consumer.ts', target: ': number', replacement: ': string' }] });
  assert.equal(good.ok, true, good.reason);
  assert.equal(good.turn.verification.precheck.status, 'APPLIED');
  assert.equal(good.turn.verification.precheck.functionalCorrectness, 'UNVERIFIED');
  assert.equal(good.turn.assuranceClass, 'STATIC_ANALYSIS');
  assert.equal(good.turn.tokensUsed, 0);
  assert.equal(read('api.ts'), replacement);
  assert.equal(read('consumer.ts'), consumer.replace(': number', ': string'));
  const checkpoints = host.recoveryEngine.listCheckpoints();
  assert.equal(checkpoints.length, 1);
  assert.equal(checkpoints[0].affectedFiles.length, 2);
  assert.equal(host.recoveryEngine.executeRollback(checkpoints[0].checkpointId).ok, true);
  assert.equal(read('api.ts'), source);
  assert.equal(read('consumer.ts'), consumer);
  assert.equal(manager.telemetry.interactiveWorktreesCreated, 0);
  assert.equal(manager.telemetry.interactiveDependencyCopies, 0);
});

test('host rejects stale and unauthorized batches before a provider runs and folds sequential snippet edits', async t => {
  const { manager, host, read, write, root } = await fixture(t);
  write('notes.txt', 'draft');
  let calls = 0;
  const run = proposedEdits => manager.executeInteractiveTurn({
    requestId: 'req_notes', prompt: 'Change notes', proposedEdits,
    customRunner: async () => { calls++; return { text: 'done' }; },
  });
  const draft = { path: 'notes.txt', target: 'draft', replacement: 'review' };
  for (const [edit, code] of [
    [{ path: 'new.txt', target: 'missing', replacement: 'x' }, 'EDIT_TARGET_NOT_FOUND'],
    [{ path: 'new.txt', before: '', content: 'stale' }, 'STALE'],
    [{ path: 'notes.txt', target: 'review', replacement: 'draft' }, 'NO_CHANGES'],
    [{ path: '.git/config', content: 'x' }, 'GIT_INTERNALS_FORBIDDEN'],
  ]) {
    assert.equal((await run([draft, edit])).code, code);
    assert.equal(read('notes.txt'), 'draft');
    assert.equal(existsSync(join(root, 'new.txt')), false);
    assert.deepEqual(host.recoveryEngine.listCheckpoints(), []);
  }
  assert.equal(calls, 0);
  const good = await run([draft, { path: 'notes.txt', target: 'review', replacement: 'literal $&' }]);
  assert.equal(good.ok, true, good.reason);
  assert.equal(read('notes.txt'), 'literal $&');
  assert.equal(calls, 1);
  assert.deepEqual(good.modifiedRelPaths, ['notes.txt']);
});

test('cancellation or a new scope lock before commit releases the lease and discards the open checkpoint', async t => {
  const { host, manager, read, write, run, events } = await fixture(t);
  write('notes.txt', 'draft');
  const save = () => run({ proposedEdits: [{ path: 'notes.txt', content: 'updated' }] });
  let interrupt = () => manager.steerSession('conv_main', { mode: 'cancel' });
  host.eventStream.subscribe(({ type }) => {
    if (type === 'tool_invocation') queueMicrotask(interrupt);
  });
  const cancelled = await save();
  assert.equal(cancelled.status, 'CANCELLED', cancelled.reason);
  interrupt = () => { host.conversations.get('conv_main').locks = { scope: ['src'] }; };
  const revoked = await save();
  assert.equal(revoked.code, 'AUTHORITY_DENIED', revoked.reason);
  assert.equal((await save()).code, 'SCOPE_LOCKED');
  assert.equal(read('notes.txt'), 'draft');
  assert.deepEqual(host.recoveryEngine.listCheckpoints(), []);
  assert.deepEqual(manager.mutationCoordinator.snapshotActiveLeases(), []);
  assert.equal(events.includes('file_modified'), false);
});

test('a stale precheck cannot attribute a concurrent owner edit to the provider and revert it', async t => {
  const { host, root, read, write, run } = await fixture(t);
  execFileSync('git', ['-c', 'core.hooksPath=/dev/null', 'init', '-q'], { cwd: root });
  write('notes.txt', 'draft');
  write('owner.txt', 'original');
  host.conversations.get('conv_main').locks = { scope: ['notes.txt'] };
  host.eventStream.subscribe(({ type }) => {
    if (type === 'tool_invocation') queueMicrotask(() => {
      write('notes.txt', 'concurrent edit');
      write('owner.txt', 'concurrent owner edit');
    });
  });
  const stale = await run({ proposedEdits: [{ path: 'notes.txt', content: 'agent' }] });
  assert.equal(stale.status, 'STALE', stale.reason);
  assert.equal(read('notes.txt'), 'concurrent edit');
  assert.equal(read('owner.txt'), 'concurrent owner edit');
  assert.deepEqual(host.recoveryEngine.listCheckpoints(), []);
});

test('provider proposals check every target and owner approval resumes without invoking the provider again', async t => {
  const { host, read, write, root } = await fixture(t);
  write('obsolete.txt', 'old');
  let calls = 0;
  const request = proposed => host.submitConversationTurn({
    prompt: 'Update the export settings',
    customRunner: async () => { calls++; return { text: 'Done', tokensUsed: 11, ...proposed }; },
  });
  const writeNotes = { path: 'notes.txt', content: 'new' };
  const denied = await request({ proposedEdits: [writeNotes, { path: '.git/config', content: 'x' }] });
  assert.equal(denied.status, 'AUTHORITY_DENIED', denied.reason);
  assert.equal(denied.turn.tokensUsed, 11);
  assert.equal(existsSync(join(root, 'notes.txt')), false);
  const approval = await request({ proposedEdits: [writeNotes], proposedDeletions: ['obsolete.txt'] });
  assert.equal(approval.status, 'AWAITING_APPROVAL', approval.reason);
  assert.equal(read('obsolete.txt'), 'old');
  assert.equal(existsSync(join(root, 'notes.txt')), false);
  const approved = await host.respondToApproval(approval.approvalRequired.approvalId, { approve: true });
  assert.equal(approved.ok, true, approved.execution?.reason || approved.reason);
  assert.equal(calls, 2);
  assert.equal(approved.turn.tokensUsed, 11);
  assert.equal(approved.turn.receipt.core.tokensUsed, 11);
  assert.equal(host.economics.getSummary().totalTokensUsed, 22);
  assert.equal(existsSync(join(root, 'obsolete.txt')), false);
  assert.equal(read('notes.txt'), 'new');
  assert.equal(host.recoveryEngine.listCheckpoints()[0].affectedFiles.length, 2);
});

test('isolated promotion repeats checks against the active checkout and protects files created after staging', async t => {
  const { manager, host, read, write } = await fixture(t, true);
  const worker = await checkWhenReady(host, read, i => manager.launchIsolatedBackgroundTask({
    requestId: 'req_isolated_' + i, prompt: 'Change the API', proposedEdits: [{ path: 'api.ts', content: replacement }],
  }));
  assert.equal(worker.status, 'READY_TO_REVIEW', worker.reason);
  assert.equal(worker.usedGitWorktree, false);
  const result = await checkWhenReady(host, read, () => manager.applyIsolatedWorker(worker.workerId));
  assert.equal(result.status, 'REJECTED', result.reason);
  assert.deepEqual(result.diagnostics.map(d => d.path), ['consumer.ts']);
  assert.equal(worker.appliedToCheckout, false);
  assert.equal(read('api.ts'), source);
  assert.deepEqual(host.recoveryEngine.listCheckpoints(), []);

  const notes = await manager.launchIsolatedBackgroundTask({
    requestId: 'req_other', prompt: 'Add notes', proposedEdits: [{ path: 'notes.txt', content: 'background' }],
  });
  assert.equal(notes.status, 'READY_TO_REVIEW', notes.reason);
  write('notes.txt', '');
  assert.equal((await manager.applyIsolatedWorker(notes.workerId)).code, 'BACKGROUND_CONFLICT_WITH_INTERACTIVE_WORK');
  assert.equal(read('notes.txt'), '');
  assert.deepEqual(host.recoveryEngine.listCheckpoints(), []);

  const approved = await manager.launchIsolatedBackgroundTask({
    requestId: 'req_approved', prompt: 'Update notes', proposedEdits: [{ path: 'notes.txt', content: 'promoted' }],
  });
  const promoted = await manager.applyIsolatedWorker(approved.workerId);
  assert.equal(promoted.ok, true, promoted.reason);
  assert.equal(promoted.verification.precheck.status, 'APPLIED');
  assert.equal(read('notes.txt'), 'promoted');
  assert.equal(host.recoveryEngine.executeRollback(promoted.checkpoint.checkpointId).ok, true);
  assert.equal(read('notes.txt'), '');
});

test('isolated validation failure does not create a reviewable worker or a success receipt', async t => {
  const { manager, run } = await fixture(t);
  const refused = await run({ executionMode: 'isolated', proposedEdits: [{ path: 'tsconfig.json', content: '{}' }] });
  assert.equal(refused.status, 'UNVERIFIED', refused.reason);
  assert.equal(refused.code, 'CONFIG_EDIT');
  assert.equal(refused.receiptVerified, false);
  assert.equal(manager.isolatedWorkers.size, 0);
});
