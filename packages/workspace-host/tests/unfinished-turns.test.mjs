import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { normalizeSigningKeyPair } from '../../sdk/src/receipt.mjs';
import { createWorkspaceHost } from '../src/index.mjs';

// An agent can work for an hour. Its message, and what it has said so far, must outlive a quit, a crash and Stop.
async function working(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ws-unfinished-'));
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  writeFileSync(join(repo, 'package.json'), '{"name":"unfinished","version":"1.0.0"}');
  const prompts = [];
  let speaking;
  const spoke = new Promise((resolve) => { speaking = resolve; });
  const signingKeyPair = normalizeSigningKeyPair();
  const open = (stateDir) => createWorkspaceHost({
    workspaceRoot: repo, stateDir: join(dir, stateDir), loadEcosystem: false, signingKeyPair,
    providers: {
      'claude-code': (ctx) => new Promise((_, reject) => {
        prompts.push(ctx.request);
        ctx.signal.addEventListener('abort', () => reject(new Error('Provider turn cancelled.')), { once: true });
        ctx.onDelta('Half an answer');
        speaking();
      }),
    },
  });
  const host = await open('state');
  await host.openProject(repo, { waitForReflexes: false });
  const send = (type, payload) => host.handleBridgeCommand({ type, payload });
  const created = await send('workspace.createConversation', { title: 'Long', providerId: 'claude-code', modelId: 'default' });
  const conversationId = created.activeConversationId;
  const turn = send('workspace.sendMessage', { conversationId, prompt: 'Refactor everything' });
  await spoke;
  t.after(async () => { await host.close(); rmSync(dir, { recursive: true, force: true }); });
  const reopened = async (stateDir) => {
    const next = await open(stateDir);
    t.after(() => next.close());
    return next.conversations.get(conversationId)?.turns.map((x) => [x.prompt, x.lifecycleState, x.assistantText]);
  };
  return { dir, open, host, send, conversationId, turn, prompts, reopened };
}

test('a crash in the middle of a turn keeps the message, says why it ended, and lets it be sent again', async (t) => {
  const { dir, open, conversationId, prompts } = await working(t);
  await wait(600); // the save that follows a new turn
  cpSync(join(dir, 'state'), join(dir, 'crashed'), { recursive: true });
  const next = await open('crashed');
  t.after(() => next.close());
  const { turns } = next.conversations.get(conversationId);
  assert.equal(turns.length, 1);
  const [{ prompt, lifecycleState, error, turnId, requestId }] = turns;
  assert.deepEqual([prompt, lifecycleState], ['Refactor everything', 'FAILED']);
  assert.match(error, /SkimpCode closed before this finished/);
  const { sessionId, providerId, modelId } = next.sessionManager.sessions.get(conversationId);
  const again = next.handleBridgeCommand({ type: 'workspace.sendMessage', payload: { conversationId, prompt, retryOf: { turnId, requestId, sessionId, providerId, modelId } } });
  for (let i = 0; i < 100 && prompts.length < 2; i++) await wait(20);
  assert.deepEqual(prompts, [prompt, prompt]);
  await next.close();
  await again;
});

test('closing stops the agent, keeps what it said and does not start the queued message', async (t) => {
  const { host, send, conversationId, turn, prompts, reopened } = await working(t);
  assert.equal((await send('workspace.steerSession', { conversationId, mode: 'queue', prompt: 'Then write the tests' })).ok, true);
  await host.close();
  assert.equal((await turn).status, 'CANCELLED');
  assert.deepEqual(prompts, ['Refactor everything']);
  assert.equal((await send('workspace.sendMessage', { conversationId, prompt: 'One more' })).code, 'HOST_CLOSED');
  assert.deepEqual(await reopened('state'), [
    ['Refactor everything', 'CANCELLED', 'Half an answer'],
    ['Then write the tests', 'FAILED', ''],
  ]);
});

test('Stop keeps what the agent had said', async (t) => {
  const { send, conversationId, turn } = await working(t);
  await send('workspace.steerSession', { conversationId, mode: 'cancel' });
  const { status, turn: stopped } = await turn;
  assert.equal(status, 'CANCELLED');
  assert.equal(stopped.assistantText, 'Half an answer');
});
