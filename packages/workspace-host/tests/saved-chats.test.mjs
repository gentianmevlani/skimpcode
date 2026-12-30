import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { IslxWorkspaceController } from '../src/index.mjs';

const open = async (t, options = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'saved-chats-'));
  const stateDir = join(dir, 'state');
  mkdirSync(join(dir, 'repo'));
  mkdirSync(stateDir);
  const file = join(stateDir, 'conversations.json');
  if (options.saved) writeFileSync(file, options.saved);
  const problems = [];
  const host = new IslxWorkspaceController({ workspaceRoot: join(dir, 'repo'), stateDir, onSaveProblem: (why) => problems.push(why) });
  t.after(async () => { await host.close(); rmSync(dir, { recursive: true, force: true }); });
  await host.init();
  return { host, file, problems, stateDir };
};

test('chats that could not be read are never written over', async (t) => {
  const { host, file, problems } = await open(t, { saved: '{broken' });
  assert.equal(host._saveConversations(), false);
  host._saveConversationsAsync();
  await host._conversationSaveInFlight;
  assert.equal(readFileSync(file, 'utf8'), '{broken');
  assert.equal(problems.length, 1); // said once, not after every message
});

test('a failed save is reported once, and again only after a good one', async (t) => {
  const { host, problems, stateDir } = await open(t);
  const good = host._conversationsFile;
  const bad = () => join(stateDir, 'missing', 'conversations.json');
  host._conversationsFile = bad;
  assert.equal(host._saveConversations(), false);
  assert.equal(host._saveConversations(), false);
  assert.deepEqual(problems, ['ENOENT']);
  host._conversationsFile = good;
  assert.equal(host._saveConversations(), true);
  host._conversationsFile = bad;
  host._scheduleConversationSave();
  for (let i = 0; i < 100 && problems.length < 2; i += 1) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(problems, ['ENOENT', 'ENOENT']);
  host._conversationsFile = good;
});
