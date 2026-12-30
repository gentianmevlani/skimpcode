import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAuthorityEngine } from '../../authority/src/index.mjs';
import { FlowAuthorityCoordinator } from '../src/flow-authority.mjs';
import { TransactionalRecoveryEngine } from '../src/transactional-recovery.mjs';

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'skimp-isolation-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const a = join(base, 'a');
  const b = join(base, 'b');
  const alias = join(base, 'active');
  for (const root of [a, b]) mkdirSync(root);
  symlinkSync(a, alias, 'dir');
  const recovery = new TransactionalRecoveryEngine({ workspaceRoot: alias });
  const flow = new FlowAuthorityCoordinator({ workspaceRoot: alias, authorityEngine: createAuthorityEngine({ workspaceRoot: a }) });
  const select = root => { recovery.setWorkspaceRoot(root); flow.setWorkspaceRoot(root); };
  const ask = (command = 'pnpm test', approvalGrant) => flow.evaluateBoundary({
    operation: 'shell.exec', targetResource: command, requiredScope: 'workspace_write', approvalGrant,
  });
  const write = (root, text) => writeFileSync(join(root, 'file.txt'), text);
  const read = root => readFileSync(join(root, 'file.txt'), 'utf8');
  const checkpoint = () => {
    write(a, 'before');
    const id = recovery.beginCheckpoint({ targetPaths: ['file.txt'] });
    write(a, 'after');
    recovery.finalizeCheckpoint(id);
    return id;
  };
  return { a, b, alias, select, flow, recovery, ask, write, read, checkpoint };
}

test('rollback and redo cannot target a different workspace even with identical file contents', t => {
  const { a, b, select, recovery, checkpoint, write, read } = fixture(t);
  const id = checkpoint();
  write(b, 'after');
  select(b);
  assert.equal(recovery.executeRollback(id).code, 'WORKSPACE_CHANGED');
  assert.equal(read(b), 'after');
  assert.equal(read(a), 'after');
  assert.equal(recovery.previewRollback(id).canRollback, false);
  assert.equal(recovery.getCheckpoint(id), null);
  assert.deepEqual(recovery.listCheckpoints(), []);
  assert.equal(recovery.findCheckpointByTurnOffset(), null);
  select(a);
  assert.equal(recovery.findCheckpointByTurnOffset().checkpointId, id);
  const undo = recovery.executeRollback(id);
  assert.equal(undo.ok, true);
  assert.equal(read(a), 'before');
  write(b, 'before');
  select(b);
  assert.equal(recovery.redoRecovery(undo.rollbackId).code, 'WORKSPACE_CHANGED');
  assert.equal(read(b), 'before');
  select(a);
  assert.equal(recovery.redoRecovery(undo.rollbackId).ok, true);
  assert.equal(read(a), 'after');
  assert.equal(read(b), 'before');
});

test('an open checkpoint cannot capture another workspace during a switch', t => {
  const { a, b, select, recovery, write } = fixture(t);
  const id = recovery.beginCheckpoint({ targetPaths: ['file.txt'] });
  select(b);
  assert.throws(() => recovery.trackFileBeforeWrite(id, 'other.txt'), { code: 'WORKSPACE_CHANGED' });
  assert.throws(() => recovery.finalizeCheckpoint(id), { code: 'WORKSPACE_CHANGED' });
  select(a);
  write(a, 'new');
  assert.equal(recovery.finalizeCheckpoint(id).affectedFiles.length, 1);
});

test('redo preserves edits made while the workspace was inactive', t => {
  const { a, b, select, recovery, checkpoint, write, read } = fixture(t);
  const { rollbackId } = recovery.executeRollback(checkpoint());
  select(b);
  write(a, 'owner change');
  select(a);
  assert.equal(recovery.redoRecovery(rollbackId).code, 'REDO_DIVERGENCE_BLOCKED');
  assert.equal(read(a), 'owner change');
});

test('redo cannot follow a replacement hard link to an identical file in another workspace', t => {
  const { a, b, select, recovery, checkpoint, write, read } = fixture(t);
  const { rollbackId } = recovery.executeRollback(checkpoint());
  select(b);
  write(b, 'before');
  unlinkSync(join(a, 'file.txt'));
  linkSync(join(b, 'file.txt'), join(a, 'file.txt'));
  select(a);
  assert.equal(recovery.redoRecovery(rollbackId).ok, false);
  assert.equal(read(b), 'before');
});

test('redo cannot create a file in another workspace through a dangling link', t => {
  const { a, b, select, recovery, write, flow } = fixture(t);
  const id = recovery.beginCheckpoint({ targetPaths: ['file.txt'] });
  write(a, 'created');
  recovery.finalizeCheckpoint(id);
  const { rollbackId } = recovery.executeRollback(id);
  select(b);
  symlinkSync(join(b, 'file.txt'), join(a, 'file.txt'));
  select(a);
  assert.equal(recovery.redoRecovery(rollbackId).ok, false);
  assert.equal(existsSync(join(b, 'file.txt')), false);
  assert.equal(flow.evaluateBoundary({ operation: 'filesystem.write', targetResource: 'file.txt' }).status, 'DENIED');
});

test('pending approvals stay in the physical workspace and cannot be approved or denied elsewhere', t => {
  const { a, b, flow, ask, select } = fixture(t);
  const { approvalCard, proposalHash } = ask();
  select(b);
  assert.deepEqual(flow.listPending(), []);
  assert.deepEqual(flow.listHistory(), []);
  for (const approve of [true, false]) {
    assert.equal(flow.resolveApprovalCard(approvalCard.approvalId, { approve }).code, 'WORKSPACE_CHANGED');
  }
  assert.notEqual(ask().proposalHash, proposalHash);
  select(a);
  assert.deepEqual(flow.listPending(), [approvalCard]);
  const { grant } = flow.resolveApprovalCard(approvalCard.approvalId, { approve: true });
  select(b);
  assert.equal(ask('pnpm test', grant).allowed, false);
  select(a);
  assert.equal(ask('pnpm test', grant).status, 'ALLOWED_WITH_GRANT');
  assert.equal(ask('pnpm test', grant).allowed, false);
});

test('a session prefix grant follows its physical workspace across aliases only', t => {
  const { a, b, alias, flow, ask, select, checkpoint, recovery } = fixture(t);
  const id = checkpoint();
  const { approvalId } = ask().approvalCard;
  assert.equal(flow.resolveApprovalCard(approvalId, { approve: true, grantScopeMode: 'session' }).ok, true);
  assert.equal(ask('pnpm test --filter auth').allowed, true);
  unlinkSync(alias);
  symlinkSync(b, alias, 'dir');
  assert.equal(ask('pnpm test --filter auth').status, 'APPROVAL_REQUIRED');
  assert.equal(recovery.previewRollback(id).code, 'WORKSPACE_CHANGED');
  select(a);
  assert.equal(ask('pnpm test --filter math').status, 'ALLOWED_WITH_SCOPED_GRANT');
  assert.equal(recovery.previewRollback(id).canRollback, true);
});

test('replacing the directory at the same path does not transfer prior authority or checkpoints', t => {
  const { a, flow, ask, checkpoint, recovery } = fixture(t);
  const id = checkpoint();
  const card = ask().approvalCard;
  renameSync(a, a + '-old');
  mkdirSync(a);
  assert.equal(flow.resolveApprovalCard(card.approvalId, { approve: true }).code, 'WORKSPACE_CHANGED');
  assert.equal(recovery.executeRollback(id).code, 'WORKSPACE_CHANGED');
});
