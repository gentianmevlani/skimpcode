import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWorkspaceHost } from '../src/index.mjs';

test('a corrected Model step is saved with the model that answered', async () => {
  const root = mkdtempSync(join(tmpdir(), 'islx-step-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'islx-step-state-'));
  writeFileSync(join(root, 'a.txt'), 'a\n');
  let host = null;
  try {
    host = await createWorkspaceHost({
      workspaceRoot: root,
      stateDir,
      loadEcosystem: false,
      providers: {
        codex: async (ctx) => {
          ctx.onTool?.({ id: 'm1', name: 'Model', target: 'GPT-6.1 Terra · ordinary edit', done: true, ok: true });
          ctx.onTool?.({ id: 'm1', name: 'Model', target: 'GPT-6-Luna · corrected', done: true, ok: true });
          // A thought grows while the agent thinks.
          ctx.onTool?.({ id: 'th', name: 'Thought', target: 'The file' });
          ctx.onTool?.({ id: 'th', name: 'Thought', target: 'The file holds one line.', done: true, ok: true });
          // Any other step keeps the target it started with.
          ctx.onTool?.({ id: 't1', name: 'Read', target: 'a.txt' });
          ctx.onTool?.({ id: 't1', name: 'Read', target: 'elsewhere', done: true, ok: true });
          return { text: 'Done.', modelInvoked: true, tokensUsed: 1, providerId: 'codex', modelId: 'gpt-6-luna' };
        },
      },
    });
    await host.openProject(root, { waitForReflexes: false });
    const created = await host.handleBridgeCommand({
      type: 'workspace.createConversation',
      payload: { title: 'Label', providerId: 'codex', modelId: 'auto' },
    });
    const res = await host.handleBridgeCommand({
      type: 'workspace.sendMessage',
      payload: { conversationId: created.activeConversationId, prompt: 'What is in a.txt?' },
    });
    const saved = res.turn.toolCalls.filter((c) => c.source === 'provider').map((c) => `${c.name} ${c.target}`);
    assert.deepEqual(saved, ['Model GPT-6-Luna · corrected', 'Thought The file holds one line.', 'Read a.txt']);
  } finally {
    await host?.close?.();
    rmSync(root, { recursive: true, force: true });
    rmSync(stateDir, { recursive: true, force: true });
  }
});
