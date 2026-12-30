import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { normalizeSigningKeyPair } from '../../sdk/src/receipt.mjs';
import { createWorkspaceHost } from '../src/index.mjs';

test('messages queued before the agent has even started run in order, and none fails because the chat is busy', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ws-queued-'));
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  writeFileSync(join(repo, 'package.json'), '{"name":"queued","version":"1.0.0"}');
  const prompts = [];
  const host = await createWorkspaceHost({
    workspaceRoot: repo, stateDir: join(dir, 'state'), loadEcosystem: false, signingKeyPair: normalizeSigningKeyPair(),
    providers: { 'claude-code': async (ctx) => { prompts.push(ctx.request); await wait(50); return { ok: true, text: 'Done.' }; } },
  });
  t.after(async () => { await host.close(); rmSync(dir, { recursive: true, force: true }); });
  await host.openProject(repo, { waitForReflexes: false });
  const send = (type, payload) => host.handleBridgeCommand({ type, payload });
  const { activeConversationId: conversationId } = await send('workspace.createConversation', { title: 'Queue', providerId: 'claude-code', modelId: 'default' });

  const first = send('workspace.sendMessage', { conversationId, prompt: 'First thing' });
  while (!host.conversations.get(conversationId).turns.length && !prompts.length && !host.lifecycleTracker.list?.().length) {
    await new Promise(setImmediate);
    if (host.sessionManager.sessions.get(conversationId)?.messages?.length) break;
  }
  assert.equal(prompts.length, 0, 'the agent has not started yet');
  const second = await send('workspace.steerSession', { conversationId, mode: 'steer', prompt: 'Second thing' });
  const third = await send('workspace.steerSession', { conversationId, mode: 'queue', prompt: 'Third thing' });
  assert.deepEqual([second.mode, third.mode], ['queue', 'queue']);
  await first;
  for (let i = 0; i < 300 && (prompts.length < 3 || host.isBusy(conversationId)); i++) await wait(20);
  await wait(200);
  assert.deepEqual(prompts, ['First thing', 'Second thing', 'Third thing']);
  const states = host.conversations.get(conversationId).turns.map((x) => x.lifecycleState);
  assert.equal(states.length, 3);
  assert.ok(!states.includes('FAILED'), states.join());
});
