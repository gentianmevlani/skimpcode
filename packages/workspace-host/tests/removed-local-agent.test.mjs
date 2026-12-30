import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { IslxWorkspaceController } from '../src/index.mjs';
import { normalizeSigningKeyPair, sha256Hex, verifyExecutionReceipt } from '../../sdk/src/receipt.mjs';

test('a thread saved on the removed local agent reopens on the default agent; others keep theirs', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'removed-local-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  const signingKeyPair = normalizeSigningKeyPair();
  const open = async (defaults) => {
    const host = new IslxWorkspaceController({ workspaceRoot: repo, stateDir: join(dir, 'state'), signingKeyPair, ...defaults });
    await host.init();
    return host;
  };
  const create = async (host, providerId, modelId) => (await host.handleBridgeCommand({
    type: 'workspace.createConversation', payload: { title: providerId, providerId, modelId },
  })).conversation.conversationId;

  const before = await open({});
  const local = await create(before, 'local-intelligent', 'islx-local-v1');
  const codex = await create(before, 'codex', 'auto');
  before._saveConversations();
  await before.close();

  const after = await open({ defaultProviderId: 'claude-code', defaultModelId: 'auto' });
  t.after(() => after.close());
  const model = (id) => {
    const { providerId, modelId } = after._serializeConversation(after.conversations.get(id)).modelConfig;
    return [providerId, modelId];
  };
  assert.deepEqual(model(local), ['claude-code', 'auto']);
  assert.deepEqual(model(codex), ['codex', 'auto']);
});
