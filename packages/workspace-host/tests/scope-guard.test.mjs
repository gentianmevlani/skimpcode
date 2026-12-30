import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { enforceLocks, lockNote, lockReason, normalizeLocks, snapshotTree } from '../src/scope-guard.mjs';
import { createWorkspaceHost } from '../src/index.mjs';

const write = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text, 'utf8');
};
const read = (root, rel) => readFileSync(join(root, rel), 'utf8');

function repo() {
  const root = mkdtempSync(join(tmpdir(), 'islx-guard-test-'));
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  git('init', '-q');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  write(root, 'src/app.js', 'export const x = 1;\n');
  write(root, 'docs/guide.md', '# Guide\n');
  write(root, 'tests/app.test.js', "it('works', () => { expect(x).toBe(1); expect(x).toBeTruthy(); });\n");
  write(root, '.gitignore', 'dist/\n');
  git('add', '-A');
  git('commit', '-qm', 'init');
  // Uncommitted work the user had before the turn must come back exactly, not as it is in HEAD.
  write(root, 'docs/guide.md', '# Guide\nUnsaved notes.\n');
  return root;
}

test('locks: cleaned input, reasons and the note the agent gets', () => {
  const locks = normalizeLocks({ scope: ['./src/', '../etc', '/abs', 'src', 7], protectTests: true });
  assert.deepEqual(locks, { scope: ['src'], protectTests: true });
  assert.equal(lockReason({ status: 'M', path: 'src/app.js' }, locks), null);
  assert.equal(lockReason({ status: 'M', path: 'srcx/app.js' }, locks), 'outside-scope');
  assert.equal(lockReason({ status: 'M', path: 'src/__tests__/a.test.ts' }, locks), 'test-file');
  assert.equal(lockReason({ status: 'A', path: 'src/new.test.ts' }, locks), null, 'adding a test is allowed');
  assert.match(lockNote(locks), /Only create, edit or delete files under: src/);
  assert.equal(lockNote(normalizeLocks(null)), '');
});

test('enforceLocks restores what the locks forbid and keeps the rest', async () => {
  const root = repo();
  try {
    const tree = await snapshotTree(root);
    assert.ok(tree);
    write(root, 'src/app.js', 'export const x = 2;\n'); // in scope
    write(root, 'docs/guide.md', 'rewritten\n'); // outside scope, had uncommitted changes
    write(root, 'notes.txt', 'stray\n'); // new file outside scope
    write(root, 'tests/app.test.js', "it.skip('works', () => {});\n"); // existing test
    write(root, 'src/new.test.js', "it('new', () => { expect(1).toBe(1); });\n"); // new test, in scope
    write(root, 'dist/bundle.js', 'ignored\n'); // gitignored: not the guard's business

    const result = await enforceLocks(root, tree, { scope: ['src'], protectTests: true });
    assert.deepEqual(result.reverted.map((r) => `${r.status} ${r.path} ${r.reason}`).sort(), [
      'A notes.txt outside-scope',
      'M docs/guide.md outside-scope',
      'M tests/app.test.js test-file',
    ]);
    assert.equal(read(root, 'docs/guide.md'), '# Guide\nUnsaved notes.\n');
    assert.equal(existsSync(join(root, 'notes.txt')), false);
    assert.match(read(root, 'tests/app.test.js'), /expect\(x\)\.toBe\(1\)/);
    assert.equal(read(root, 'src/app.js'), 'export const x = 2;\n');
    assert.ok(existsSync(join(root, 'src/new.test.js')));
    assert.ok(existsSync(join(root, 'dist/bundle.js')));
    assert.deepEqual(result.signals, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('without locks, a weakened test is flagged but left alone', async () => {
  const root = repo();
  try {
    const tree = await snapshotTree(root);
    write(root, 'tests/app.test.js', "it.skip('works', () => { expect(x).toBe(1); });\n");
    const result = await enforceLocks(root, tree, null);
    assert.deepEqual(result.reverted, []);
    assert.deepEqual(result.signals.map((s) => s.kind).sort(), ['assertions-removed', 'skip-added']);
    assert.match(read(root, 'tests/app.test.js'), /it\.skip/);
    assert.equal(await enforceLocks(root, await snapshotTree(root), null), null, 'no changes, nothing to report');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** Runs one turn: `during` changes the files, and `toolCalls` is what the agent used. */
async function turn(during, toolCalls, before = () => {}, options = {}) {
  const root = repo();
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  try {
    before(root, git);
    const tree = await snapshotTree(root);
    during(root, git);
    return await enforceLocks(root, tree, null, { toolCalls, ...options });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
const shell = [{ name: 'Bash', target: 'node --test' }];

test('a turn that only read is never said to have weakened tests, whoever changed them meanwhile', async () => {
  const gone = (root) => rmSync(join(root, 'tests/app.test.js'));
  assert.equal(await turn(gone, [{ name: 'Read', target: 'tests/app.test.js' }, { name: 'Grep', target: 'expect' }, { name: 'git_inspect', target: 'git status' }]), null);
  // Agent SKIM1.0 also lists its own steps. They say nothing about what an agent it handed the job to did.
  const steps = [{ name: 'Skimmer', target: 'Fast' }, { name: 'Skimmer · Scout', target: 'Fast' }, { name: 'Thought', target: '' }];
  assert.equal(await turn(gone, [...steps, { name: 'read_file', target: 'src/app.js' }]), null);
  assert.equal((await turn(gone, steps)).signals.length, 1);
  assert.equal((await turn(gone, [...steps, { name: 'read_file', target: 'src/app.js' }, { name: 'Skimmer · Verify', target: '1 file' }])).signals.length, 1);
  assert.equal(await turn(() => {}, shell), null, 'nothing changed');
  // With another chat at work, only what this agent named counts as its own.
  assert.equal(await turn(gone, shell, undefined, { overlapped: true }), null);
  assert.equal((await turn(gone, [{ name: 'Bash', target: 'rm tests/app.test.js' }], undefined, { overlapped: true })).signals.length, 1);
});

test('a file that git never tracked is no deleted test, and neither is a script without tests', async () => {
  const live = 'tests/native/parallel/.live.mjs';
  const scratch = (root) => { write(root, live, 'console.log("no tests in here");\n'); write(root, 'tests/script.mjs', 'console.log(1);\n'); };
  assert.equal(await turn((root) => rmSync(join(root, live)), shell, scratch), null);
});

test('a deleted test that git tracked is named, also when the deletion was staged or committed', async () => {
  const path = 'tests/app.test.js';
  const deleted = [{ path, kind: 'deleted', detail: 'Test file deleted' }];
  assert.deepEqual((await turn((root) => rmSync(join(root, path)), shell)).signals, deleted);
  assert.deepEqual((await turn((_, git) => git('rm', '-q', path), shell)).signals, deleted);
  assert.deepEqual((await turn((_, git) => { git('rm', '-q', path); git('commit', '-qm', 'gone'); }, shell)).signals, deleted);
  const staged = 'tests/staged.test.js';
  assert.deepEqual((await turn((root) => rmSync(join(root, staged)), shell, (root, git) => { write(root, staged, 'x\n'); git('add', staged); })).signals.map((s) => s.path), [staged]);
});

test('when another turn overlapped, only files this agent named are reverted', async () => {
  const root = repo();
  try {
    const tree = await snapshotTree(root);
    write(root, 'docs/guide.md', 'mine\n');
    write(root, 'notes.txt', 'maybe the other chat\n');
    const result = await enforceLocks(root, tree, { scope: ['src'] }, { overlapped: true, toolCalls: [{ name: 'Edit', target: 'docs/guide.md' }] });
    assert.deepEqual(result.reverted.map((r) => r.path), ['docs/guide.md']);
    assert.deepEqual(result.notReverted.map((r) => r.path), ['notes.txt']);
    assert.ok(existsSync(join(root, 'notes.txt')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('outside a git repository the guard stays out of the way', async () => {
  const root = mkdtempSync(join(tmpdir(), 'islx-guard-nogit-'));
  try {
    assert.equal(await snapshotTree(root), null);
    assert.equal(await enforceLocks(root, null, { scope: ['src'] }), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a locked conversation: the agent is told, forbidden changes are undone, the turn says so', async () => {
  const root = repo();
  const stateDir = mkdtempSync(join(tmpdir(), 'islx-guard-state-'));
  let seenPrompt = '';
  let host = null;
  try {
    host = await createWorkspaceHost({
      workspaceRoot: root,
      stateDir,
      loadEcosystem: false,
      providers: {
        'claude-code': async (ctx) => {
          seenPrompt = String(ctx.prompt || '');
          write(root, 'src/app.js', 'export const x = 3;\n');
          write(root, 'tests/app.test.js', "it.skip('works', () => {});\n");
          ctx.onTool?.({ id: 't1', name: 'Edit', target: 'tests/app.test.js' });
          ctx.onTool?.({ id: 't1', name: '', done: true, ok: true });
          return { text: 'Done.', modelInvoked: true, tokensUsed: 10, providerId: 'claude-code', modelId: 'claude-sonnet-4-5' };
        },
      },
    });
    await host.openProject(root, { waitForReflexes: false });
    const created = await host.handleBridgeCommand({
      type: 'workspace.createConversation',
      payload: { title: 'Locked', providerId: 'claude-code', modelId: 'claude-sonnet-4-5' },
    });
    const conversationId = created.activeConversationId;
    const set = await host.handleBridgeCommand({ type: 'workspace.setConversationLocks', payload: { conversationId, locks: { scope: ['src'], protectTests: true } } });
    assert.equal(set.ok, true);
    assert.deepEqual(set.locks, { scope: ['src'], protectTests: true });

    const res = await host.handleBridgeCommand({ type: 'workspace.sendMessage', payload: { conversationId, prompt: 'Make x three and get the tests passing.' } });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'SCOPE_WRITE_REVERTED');
    assert.equal(res.receiptVerified, false);
    assert.equal(res.turn.receipt, undefined);
    assert.equal(res.turn.tokensUsed, 10);
    assert.match(seenPrompt, /\[Scope lock set by the user\]/);
    assert.equal(read(root, 'src/app.js'), 'export const x = 3;\n');
    assert.match(read(root, 'tests/app.test.js'), /expect\(x\)\.toBe\(1\)/);
    assert.deepEqual(res.turn.scopeGuard.reverted.map((r) => r.path), ['tests/app.test.js']);

    const snap = await host.handleBridgeCommand({ type: 'workspace.getSnapshot', payload: {} });
    const conv = (snap.conversations ?? snap.snapshot?.conversations ?? []).find((c) => c.conversationId === conversationId);
    assert.deepEqual(conv.locks, { scope: ['src'], protectTests: true });
  } finally {
    await host?.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(stateDir, { recursive: true, force: true });
  }
});
