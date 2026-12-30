// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { WorkspaceHostClient } from '../src/workspace-product/workspaceClient';

it('deleting the active thread opens the most recent remaining one, then a new one when none remain', async () => {
  const client = new WorkspaceHostClient();
  const ids = () => client.getSnapshot().conversations.map((c) => c.conversationId);
  const older = await client.createConversation('Older');
  await new Promise((r) => setTimeout(r, 5));
  const newer = await client.createConversation('Newer');
  await client.deleteConversation(newer);
  expect(ids()).not.toContain(newer);
  expect(client.getSnapshot().activeConversationId).toBe(older);

  for (const id of ids()) await client.deleteConversation(id);
  expect(ids()).toHaveLength(1);
  expect(client.getSnapshot().activeConversationId).toBe(ids()[0]);
  expect(client.getSnapshot().conversations[0]!.title).toBe('New thread');
});
