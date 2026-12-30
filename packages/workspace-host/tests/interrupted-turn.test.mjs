import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { normalizeSigningKeyPair } from '../../sdk/src/receipt.mjs';
import { createWorkspaceHost } from '../src/index.mjs';

// The app is killed while an agent works: a second host opens what was on disk at that moment.
test('a request that was running when the app was killed is still there, and says so', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'interrupted-'));
  const repo = join(root, 'repo');
  mkdirSync(repo);
  const stateDir = join(root, 'state');
  const signingKeyPair = normalizeSigningKeyPair();
  const make = (dir) => createWorkspaceHost({ workspaceRoot: repo, stateDir: dir, signingKeyPair, loadEcosystem: false });
  const first = await make(stateDir);
  let release;
  const running = first.submitConversationTurn({
    conversationId: 'conv_main', prompt: 'Document the export settings',
    customRunner: () => new Promise((r) => { release = () => r({ text: 'Draft', tokensUsed: 9, modelInvoked: true }); }),
  });
  const saved = () => { try { return readFileSync(join(stateDir, 'conversations.json'), 'utf8'); } catch { return ''; } };
  for (let i = 0; i < 100 && !(release && saved().includes('Document the export settings')); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(release, 'the agent started');
  const copy = join(root, 'after');
  cpSync(stateDir, copy, { recursive: true });
  release();
  await running;

  const second = await make(copy);
  t.after(async () => { await first.close(); await second.close(); });
  const turns = second.conversations.get('conv_main').turns;
  assert.equal(turns.length, 1);
  assert.equal(turns[0].prompt, 'Document the export settings');
  assert.equal(turns[0].lifecycleState, 'FAILED');
  assert.match(turns[0].error, /SkimpCode closed before this finished/);
  assert.ok(turns[0].completedAt);
});
