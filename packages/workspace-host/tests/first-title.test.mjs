import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PersistentSessionManager } from '../src/session-manager.mjs';

test('the first conversation takes the name of its first request', async () => {
  const manager = new PersistentSessionManager({ workspaceRoot: process.cwd() });
  await manager.ensureSession('conv_main', { title: 'Main Workspace Thread' });
  const session = manager.sessions.get('conv_main');
  manager.appendMessage(session, { role: 'user', text: 'Fix the footer links' });
  assert.equal(session.title, 'Fix the footer links');
});
