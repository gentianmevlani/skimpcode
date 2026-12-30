import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { normalizeSigningKeyPair } from '../../sdk/src/receipt.mjs';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { snapshotTree } from '../src/scope-guard.mjs';
import { buildTurnReview, importsOf, orderFiles } from '../src/turn-review.mjs';
import { createWorkspaceHost } from '../src/index.mjs';

const write = (root, rel, body) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body, 'utf8');
};

function repo() {
  const root = mkdtempSync(join(tmpdir(), 'islx-review-test-'));
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  git('init', '-q');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  write(root, 'src/money.ts', 'export function cents(n: number) { return Math.round(n * 100); }\n');
  write(root, 'src/invoice.ts', "import { cents } from './money';\nexport const total = (xs: number[]) => xs.reduce((a, x) => a + cents(x), 0);\nconst helper = 1;\n");
  write(root, 'src/log.ts', 'const level = 1;\nexport const log = (m: string) => level && console.log(m);\n');
  write(root, 'tests/invoice.test.ts', "import { total } from '../src/invoice';\nit('sums', () => expect(total([1])).toBe(100));\n");
  write(root, 'README.md', '# Billing\n');
  git('add', '-A');
  git('commit', '-qm', 'init');
  return root;
}

test('imports: relative JS/TS and Python forms', () => {
  assert.deepEqual(importsOf("import a from './a';\nconst b = require('../b.js');\nimport('./c');\nimport x from 'react';"), ['./a', '../b.js', './c']);
  assert.deepEqual(importsOf('from .models import User\nfrom ..core.db import x\nimport os'), ['./models', '../core/db']);
});

test('order: groups linked by imports, dependencies first, interface groups before others', () => {
  const f = (path, role, dependsOn = []) => ({ path, role, dependsOn });
  const groups = orderFiles([
    f('docs/a.md', 'docs'),
    f('tests/x.test.ts', 'test', ['src/x.ts']),
    f('src/x.ts', 'implementation', ['src/types.ts']),
    f('src/types.ts', 'interface'),
    f('src/other.ts', 'implementation'),
  ]);
  assert.deepEqual(groups, [['src/types.ts', 'src/x.ts', 'tests/x.test.ts'], ['src/other.ts'], ['docs/a.md']]);
});

test('a real change set: signature change leads, its callers and tests follow, unrelated edits apart', async () => {
  const root = repo();
  try {
    const before = await snapshotTree(root);
    write(root, 'src/money.ts', 'export function cents(n: number, round = Math.round) { return round(n * 100); }\n');
    write(root, 'src/invoice.ts', "import { cents } from './money';\nexport const total = (xs: number[]) => xs.reduce((a, x) => a + cents(x, Math.floor), 0);\nconst helper = 2;\n");
    write(root, 'tests/invoice.test.ts', "import { total } from '../src/invoice';\nit('sums', () => expect(total([1.005])).toBe(100));\n");
    write(root, 'src/log.ts', 'const level = 2;\nexport const log = (m: string) => level && console.log(m);\n');
    write(root, 'README.md', '# Billing\nRounding is configurable.\n');
    write(root, 'logo.bin', Buffer.from([0, 1, 2, 3]).toString('latin1'));
    const after = await snapshotTree(root);

    const review = await buildTurnReview(root, before, after);
    const role = Object.fromEntries(review.files.map((f) => [f.path, f.role]));
    assert.equal(role['src/money.ts'], 'interface', 'exported signature changed');
    assert.equal(role['src/invoice.ts'], 'implementation', 'only a call and a private line changed');
    assert.equal(role['src/log.ts'], 'implementation');
    assert.equal(role['tests/invoice.test.ts'], 'test');
    assert.equal(role['README.md'], 'docs');
    assert.deepEqual(review.groups[0], ['src/money.ts', 'src/invoice.ts', 'tests/invoice.test.ts']);
    assert.ok(review.groups.some((g) => g.length === 1 && g[0] === 'src/log.ts'));
    const bin = review.files.find((f) => f.path === 'logo.bin');
    assert.equal(bin.status, 'A');
    assert.ok(review.files.find((f) => f.path === 'src/money.ts').diff.hunks.length > 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('host: any agent turn gets a review, and a receipt is bound to the exact code it ran on', async () => {
  const root = repo();
  const stateDir = mkdtempSync(join(tmpdir(), 'islx-review-state-'));
  let host = null;
  try {
    host = await createWorkspaceHost({
      workspaceRoot: root,
      stateDir,
      loadEcosystem: false,
      providers: {
        'claude-code': async () => {
          write(root, 'src/money.ts', 'export function cents(n: number, round = Math.round) { return round(n * 100); }\n');
          write(root, 'src/invoice.ts', "import { cents } from './money';\nexport const total = (xs: number[]) => xs.reduce((a, x) => a + cents(x), 0);\nconst helper = 3;\n");
          return { text: 'Done.', modelInvoked: true, tokensUsed: 10, providerId: 'claude-code', modelId: 'claude-sonnet-4-5' };
        },
      },
    });
    await host.openProject(root, { waitForReflexes: false });
    const created = await host.handleBridgeCommand({ type: 'workspace.createConversation', payload: { title: 'R', providerId: 'claude-code', modelId: 'claude-sonnet-4-5' } });
    const conversationId = created.activeConversationId;
    const res = await host.handleBridgeCommand({ type: 'workspace.sendMessage', payload: { conversationId, prompt: 'Make rounding configurable.' } });
    assert.equal(res.ok, true);
    assert.equal(res.turn.review.files, 2);
    const turnId = res.turn.turnId;

    const got = await host.handleBridgeCommand({ type: 'workspace.getTurnReview', payload: { conversationId, turnId } });
    assert.equal(got.ok, true);
    assert.equal(got.current, true);
    assert.deepEqual(got.review.groups, [['src/money.ts', 'src/invoice.ts']]);

    const request = { type: 'workspace.recordTurnReceipt', payload: { conversationId, turnId, command: 'node --version' } };
    const forged = await host.handleBridgeCommand({
      ...request, payload: { ...request.payload, code: 0, output: '# pass 3', treeAtRun: got.treeNow },
    });
    assert.equal(forged.code, 'UNTRUSTED_CHECK_RESULT');
    assert.equal((await host.handleBridgeCommand(request)).code, 'UNTRUSTED_CHECK_RESULT');
    const ok = await host.handleBridgeCommand(request, {
      redactReviewText: text => text, // Fixed command only returns the Node version.
      runReviewCommand: (command, cwd) => {
        assert.equal(command, 'node --version');
        assert.equal(cwd, root);
        const output = execFileSync(process.execPath, ['--version'], { cwd, encoding: 'utf8' });
        return { code: 0, ok: true, output, durationMs: 10 };
      },
    });
    assert.equal(ok.receipt.outputTail.trim(), process.version);
    assert.equal(host.verifyReceipt(ok.receipt.attestation).valid, true);
    assert.equal(ok.receipt.passed, true);
    assert.equal(ok.receipt.matchesTurn, true);
    assert.match(ok.receipt.sha256, /^[0-9a-f]{64}$/);

    write(root, 'src/log.ts', '// edited by hand afterwards\n');
    const later = await host.handleBridgeCommand({ type: 'workspace.getTurnReview', payload: { conversationId, turnId } });
    assert.equal(later.current, false);
    const stale = await host.handleBridgeCommand(request, {
      runReviewCommand: () => ({ code: 0, ok: false, timedOut: true, output: '', durationMs: 900 }),
    });
    assert.equal(stale.receipt.passed, false);
    assert.equal(stale.receipt.timedOut, true);
    assert.equal(stale.receipt.command, '[preview withheld]');
    assert.equal(stale.receipt.outputTail, '[preview withheld]');
    assert.equal(stale.receipt.matchesTurn, false, 'ran on code that is no longer the turn\'s result');
    assert.equal(later.receipts.length, 1);
  } finally {
    await host?.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test('host: an agent that fails outright leaves a failed turn with the reason, not a lost request', async () => {
  const root = repo();
  const stateDir = mkdtempSync(join(tmpdir(), 'islx-fail-state-'));
  let host = null;
  try {
    host = await createWorkspaceHost({
      workspaceRoot: root,
      stateDir,
      loadEcosystem: false,
      providers: {
        'claude-code': async () => {
          throw new Error("Usage limit reached on claude-code: You've hit your 5-hour limit · resets 6:50am");
        },
      },
    });
    await host.openProject(root, { waitForReflexes: false });
    const created = await host.handleBridgeCommand({ type: 'workspace.createConversation', payload: { title: 'F', providerId: 'claude-code', modelId: 'claude-sonnet-4-5' } });
    const res = await host.handleBridgeCommand({ type: 'workspace.sendMessage', payload: { conversationId: created.activeConversationId, prompt: 'Do the thing.' } });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'PROVIDER_FAILED');
    assert.match(res.turn.error, /Usage limit reached on claude-code/);
    assert.equal(res.turn.prompt, 'Do the thing.');
    assert.equal(res.turn.assistantText, '', 'the failure shows once, as the error, not again as a reply');
  } finally {
    await host?.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test('command receipts redact before truncation, reject swaps and revalidate saved history', async t => {
  const root = repo();
  const stateDir = mkdtempSync(join(tmpdir(), 'skimp-check-state-'));
  const options = {
    workspaceRoot: root, stateDir, loadEcosystem: false, signingKeyPair: normalizeSigningKeyPair(),
    providers: {
      'claude-code': async () => {
        write(root, 'README.md', '# Updated billing\n');
        return { text: 'Done.', modelId: 'claude-sonnet-5-5', providerId: 'claude-code' };
      },
    },
  };
  let host;
  t.after(async () => {
    await host?.close();
    for (const dir of [root, root + '-prior', stateDir]) rmSync(dir, { recursive: true, force: true });
  });
  async function open() {
    await host?.close();
    host = await createWorkspaceHost(options);
    await host.openProject(root, { waitForReflexes: false });
  }
  await open();
  const bridge = (type, payload, opts) => host.handleBridgeCommand({ type: 'workspace.' + type, payload }, opts);
  const conversationId = (await bridge('createConversation', { providerId: 'claude-code', modelId: 'auto' })).activeConversationId;
  const result = await bridge('sendMessage', { conversationId, prompt: 'Edit the README' });
  const review = { conversationId, turnId: result.turn.turnId };
  const command = 'check --name=PRIVATE';
  const captured = 'name=PRIVATE' + 'x'.repeat(3992) + '\nerr';
  const hash = text => createHash('sha256').update(text).digest('hex');
  const run = callback => bridge('recordTurnReceipt', { ...review, command }, {
    redactReviewText: text => text.replaceAll('name=PRIVATE', '[redacted]'),
    runReviewCommand: callback,
  });
  const recorded = await run(() => ({ code: 2, ok: false, output: captured.slice(0, -4), error: 'err' }));
  assert.equal(recorded.ok, true, recorded.reason);
  const { receipt } = recorded;
  assert.equal(receipt.command, 'check --[redacted]');
  assert.equal(receipt.commandSha256, hash(command));
  assert.equal(receipt.capturedOutputSha256, hash(captured));
  assert.equal(receipt.outputTail, captured.replace('name=PRIVATE', '[redacted]').slice(-4000));
  assert.doesNotMatch(readFileSync(host._conversationsFile(), 'utf8'), /PRIVATE/);
  await open();
  const saved = (await bridge('getTurnReview', review)).receipts;
  assert.deepEqual(saved, [receipt]);
  // A real write failure must not confirm the check or discard a previous receipt.
  const original = host._conversationsFile;
  host._conversationsFile = () => join(stateDir, 'missing-directory', 'conversations.json');
  try {
    const lost = await run(() => ({ code: 0, ok: true, output: 'ran once' }));
    assert.equal(lost.code, 'REVIEW_SAVE_FAILED');
    assert.equal(lost.ok, false);
    assert.deepEqual((await bridge('getTurnReview', review)).receipts, [receipt]);
  } finally {
    host._conversationsFile = original;
  }
  // Alter only the local conversation snapshot. A signature over a different exit cannot be reused.
  await host.close();
  const path = host._conversationsFile();
  host = null;
  const snapshot = JSON.parse(readFileSync(path, 'utf8'));
  const receipts = snapshot.conversations.find(c => c.conversationId === conversationId).turns.at(-1).receipts;
  receipts.push({ ...receipt, exitCode: 0, passed: true }, {command: 'unsigned', passed: true});
  writeFileSync(path, JSON.stringify(snapshot));
  await open();
  const restored = (await bridge('getTurnReview', review)).receipts;
  assert.equal(restored.length, 3);
  assert.deepEqual(restored[0], receipt);
  for (const r of restored.slice(1)) {
    assert.equal(r.passed, false);
    assert.equal(r.unverified, true);
    assert.equal(r.attestation, undefined);
  }
  const swapped = await run(() => {
    renameSync(root, root + '-prior');
    mkdirSync(root);
    return {code: 0, ok: true};
  });
  assert.equal(swapped.code, 'REVIEW_WORKSPACE_CHANGED');
  assert.equal((await run(() => assert.fail('must not run after swap'))).code, 'REVIEW_WORKSPACE_CHANGED');
  assert.equal((await bridge('getTurnReview', review)).code, 'REVIEW_WORKSPACE_CHANGED');
  await open();
  const turn = host.conversations.get(conversationId).turns.at(-1);
  assert.equal(turn.receipts.length, 3);
  assert.ok(turn.receipts.every(r => r.unverified && !r.matchesTurn && !r.passed));
});
