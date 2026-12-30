import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { agentDiff, applyAgent, discardAgent, listAgents, parseEvent, startAgent, stopAgent, type BackgroundAgent } from '../electron/background-agents';

const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });

describe('background agents', () => {
  it('reads Claude and Codex stream events', () => {
    expect(parseEvent(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: 'a.ts' } }] } }), 'claude')).toEqual({ activity: 'Edit a.ts' });
    expect(parseEvent(JSON.stringify({ type: 'result', result: 'Done.' }), 'claude')).toEqual({ summary: 'Done.' });
    expect(parseEvent(JSON.stringify({ type: 'result', is_error: true, result: 'boom' }), 'claude')).toEqual({ failed: 'boom' });
    expect(parseEvent(JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', command: 'npm test' } }), 'codex')).toEqual({ activity: '$ npm test' });
    expect(parseEvent(JSON.stringify({ type: 'turn.failed', error: { message: 'limit' } }), 'codex')).toEqual({ failed: 'limit' });
    expect(parseEvent('not json', 'codex')).toEqual({});
  });

  it('works in its own worktree, then applies to the checkout and is discarded', async () => {
    const tmp = mkdtempSync(join(os.tmpdir(), 'bga-'));
    const root = join(tmp, 'repo');
    sh(tmp, 'init', '-q', root);
    sh(root, 'config', 'user.name', 'T');
    sh(root, 'config', 'user.email', 't@t');
    writeFileSync(join(root, 'a.txt'), 'one\n');
    sh(root, 'add', '-A');
    sh(root, 'commit', '-qm', 'init');
    // A stand-in agent CLI: edits a file in its cwd and reports like Claude Code.
    const bin = join(tmp, 'fake-claude');
    writeFileSync(bin, `#!/bin/sh\necho two >> a.txt\necho '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Edit","input":{"file_path":"a.txt"}}]}}'\necho '{"type":"result","result":"Added two."}'\n`);
    chmodSync(bin, 0o755);
    const state = join(tmp, 'state');

    const ended = new Promise<BackgroundAgent>((resolve) => {
      void startAgent(state, root, 'add a line', 'claude', (a) => { if (a.status !== 'running' && a.endedAt) resolve(a); }, bin);
    });
    const a = await ended;
    expect(a.status).toBe('done');
    expect(a.summary).toBe('Added two.');
    expect(a.activity).toEqual(['Edit a.txt']);
    expect(a.files).toBe(1);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('one\n'); // the checkout is untouched
    expect(await agentDiff(state, a.id)).toContain('+two');
    expect(listAgents(state, root).map((x) => x.id)).toEqual([a.id]);

    await applyAgent(state, a.id);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('one\ntwo\n');

    await discardAgent(state, a.id);
    expect(existsSync(a.dir)).toBe(false);
    expect(sh(root, 'branch', '--list', a.branch).trim()).toBe('');
    expect(listAgents(state, root)).toEqual([]);
  });
});

/** A repository with one commit and a stand-in agent that runs `script` in its own folder. */
function fixture(script: string) {
  const tmp = mkdtempSync(join(os.tmpdir(), 'bga-'));
  const root = join(tmp, 'repo');
  sh(tmp, 'init', '-q', root);
  sh(root, 'config', 'user.name', 'T');
  sh(root, 'config', 'user.email', 't@t');
  writeFileSync(join(root, 'a.txt'), 'one\n');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-qm', 'init');
  const bin = join(tmp, 'fake-claude');
  writeFileSync(bin, `#!/bin/sh\n${script}\n`);
  chmodSync(bin, 0o755);
  const state = join(tmp, 'state');
  const seen: BackgroundAgent['status'][] = [];
  const run = () => new Promise<{ a: BackgroundAgent; ended: Promise<BackgroundAgent> }>((ready) => {
    let end: (a: BackgroundAgent) => void;
    const ended = new Promise<BackgroundAgent>((r) => { end = r; });
    void startAgent(state, root, 'task', 'claude', (a) => { seen.push(a.status); if (a.endedAt) end(a); }, bin).then((a) => ready({ a, ended }));
  });
  return { root, state, seen, run };
}

describe('stopping', () => {
  it('says Stopping until the process is really gone, even one that ignores being asked', async () => {
    const f = fixture("trap '' TERM\necho '{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"on it\"}]}}'\necho half > half.txt\nfor i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do sleep 1; done");
    const { a, ended } = await f.run();
    await expect.poll(() => f.seen.length, { timeout: 8_000 }).toBeGreaterThan(0);
    await expect.poll(() => existsSync(join(a.dir, 'half.txt')), { timeout: 8_000 }).toBe(true);
    expect(stopAgent(f.state, a.id, 300).status).toBe('stopping');
    const done = await ended;
    expect(done.status).toBe('stopped');
    // What it had written is kept, to look at or discard.
    expect(done.files).toBe(1);
  }, 25_000);
});

describe('clashing edits', () => {
  it('names the file two agents changed differently, and leaves both versions marked', async () => {
    const f = fixture('echo $$ > a.txt\necho \'{"type":"result","result":"ok"}\'');
    const [x, y] = [await (await f.run()).ended, await (await f.run()).ended];
    await applyAgent(f.state, x.id);
    sh(f.root, 'commit', '-qam', 'first');
    await expect(applyAgent(f.state, y.id)).rejects.toThrow('a.txt was also changed in your project. Both versions are marked in the file: choose one there. Nothing was lost.');
    expect(readFileSync(join(f.root, 'a.txt'), 'utf8')).toContain('<<<<<<<');
  });
});

describe('readablePatch', () => {
  it('turns git file headers into one path line', async () => {
    const { readablePatch } = await import('../src/workspace-product/v4/background-agents');
    const patch = 'diff --git a/x.ts b/x.ts\nindex 1..2 100644\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-a\n+b';
    expect(readablePatch(patch)).toBe(' x.ts\n@@ -1 +1 @@\n-a\n+b');
  });
});

describe('login failover', () => {
  it('moves to the next login when one is out of usage before changing anything', async () => {
    const tmp = mkdtempSync(join(os.tmpdir(), 'bga-'));
    const root = join(tmp, 'repo');
    sh(tmp, 'init', '-q', root);
    sh(root, 'config', 'user.name', 'T');
    sh(root, 'config', 'user.email', 't@t');
    writeFileSync(join(root, 'a.txt'), 'one\n');
    sh(root, 'add', '-A');
    sh(root, 'commit', '-qm', 'init');
    // The normal login is out of usage; the second login (CLAUDE_CONFIG_DIR set) does the work.
    const bin = join(tmp, 'fake-claude');
    writeFileSync(bin, `#!/bin/sh\nif [ -z "$CLAUDE_CONFIG_DIR" ]; then echo '{"type":"result","is_error":true,"result":"You\\u0027ve hit your 5-hour limit · resets 2:50pm"}'; exit 1; fi\necho two >> a.txt\necho '{"type":"result","result":"Done on second login."}'\n`);
    chmodSync(bin, 0o755);
    const seen: string[] = [];
    const logins = {
      order: () => [{ id: 'default', label: 'Your login' }, { id: 'b', label: 'Second', dir: join(tmp, 'b') }],
      env: (acc: { dir?: string }) => (acc.dir ? { CLAUDE_CONFIG_DIR: acc.dir } : {}),
      out: (id: string) => seen.push(`out:${id}`),
      signedOut: (id: string) => seen.push(`signedOut:${id}`),
      good: (id: string) => seen.push(`good:${id}`),
    };
    const a = await new Promise<BackgroundAgent>((resolve) => {
      void startAgent(join(tmp, 'state'), root, 'add a line', 'claude', (x) => { if (x.endedAt) resolve(x); }, bin, logins);
    });
    expect(a.status).toBe('done');
    expect(a.summary).toBe('Done on second login.');
    expect(a.files).toBe(1);
    expect(seen).toEqual(['out:default', 'good:b']);
    expect(a.activity).toContain('Your login is out of usage; trying Second.');
  });
});
