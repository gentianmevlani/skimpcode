import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createWorkspaceHost } from '../src/index.mjs';

// Context X-Ray: usage the agent reports reaches the turn, and arrives live while it runs.
test('agent-reported usage lands on the turn and streams as turn_usage', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ws-usage-'));
  const repo = join(dir, 'repo');
  mkdirSync(repo, { recursive: true });
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'usage-repo', version: '1.0.0' }));
  const usage = { input: 20, cacheRead: 80, cacheWrite: 0, output: 20, costUsd: 0.0123, contextTokens: 100, contextWindow: 200000, calls: 1 };
  const events = [];
  let host = null;
  try {
    host = await createWorkspaceHost({
      workspaceRoot: repo,
      stateDir: join(dir, 'state'),
      loadEcosystem: false,
      providers: {
        'claude-code': async (ctx) => {
          ctx.onUsage?.({ ...usage, costUsd: null });
          ctx.onDelta?.('Done.');
          return { text: 'Done.', modelInvoked: true, tokensUsed: 120, usage, providerId: 'claude-code', modelId: 'default', providerSessionId: 's1' };
        },
      },
    });
    await host.openProject(repo, { waitForReflexes: false });
    host.eventStream.subscribe((ev) => events.push(ev));
    const created = await host.handleBridgeCommand({ type: 'workspace.createConversation', payload: { title: 'Usage', providerId: 'claude-code', modelId: 'default' } });
    const res = await host.handleBridgeCommand({ type: 'workspace.sendMessage', payload: { conversationId: created.activeConversationId, prompt: 'hi' } });
    assert.equal(res.ok, true);
    assert.equal(res.turn.usage?.costUsd, 0.0123);
    assert.equal(res.turn.usage?.contextWindow, 200000);
    assert.ok(events.some((e) => e.type === 'turn_usage' && e.payload?.usage?.contextTokens === 100), 'expected a live turn_usage event');
  } finally {
    await host?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('local savings use only signed, completed model turns from this project across restarts', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'ws-measured-'));
  const repo = join(dir, 'repo');
  const other = join(dir, 'other');
  mkdirSync(repo);
  mkdirSync(other);
  const { normalizeSigningKeyPair } = await import('../../sdk/src/receipt.mjs');
  const options = {
    workspaceRoot: repo, stateDir: join(dir, 'state'), loadEcosystem: false,
    signingKeyPair: normalizeSigningKeyPair(),
    providerExecutor: async ({ request }) => {
      if (request === 'fail') throw Object.assign(new Error('provider stopped'), { tokensUsed: 10000 });
      return { text: 'Done.', modelInvoked: true, tokensUsed: Number(request) };
    },
  };
  let host = await createWorkspaceHost(options);
  t.after(async () => { await host.close(); rmSync(dir, { recursive: true, force: true }); });
  const open = async root => {
    await host.openProject(root, { waitForReflexes: false });
    await host.handleBridgeCommand({ type: 'workspace.createConversation', payload: { providerId: 'codex' } });
  };
  const ask = prompt => host.submitConversationTurn({ prompt });
  await open(other);
  await ask('50000');
  await open(repo);
  assert.equal(host._answeredWithoutModelSavings(), null);
  await ask('100');
  await ask('300');
  await ask('fail');
  await host.submitConversationTurn({ prompt: 'custom', customRunner: async () => ({ text: 'Done', tokensUsed: 9000 }) });
  const estimate = { tokens: 200, basedOn: 2, reason: 'islx-answered' };
  assert.deepEqual(host._answeredWithoutModelSavings(), estimate);
  await host.close();
  host = await createWorkspaceHost(options);
  await host.openProject(repo, { waitForReflexes: false });
  assert.deepEqual(host._answeredWithoutModelSavings(), estimate);
});
