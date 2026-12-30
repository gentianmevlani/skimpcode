import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  applyHunk, commit, discard, fileDiff, gitState, heuristicMessage, log, merge, operation, push, safePaths,
  splitHunks, stage, stashList, stashPop, stashPush, unstage,
} from '../electron/git-flow';

let root = '';
let remote = '';
const sh = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'gitflow-'));
  remote = mkdtempSync(join(tmpdir(), 'gitflow-remote-'));
  execFileSync('git', ['init', '-q', '--bare', remote]);
  sh('init', '-q', '-b', 'main');
  sh('config', 'user.email', 't@t'); sh('config', 'user.name', 'T'); sh('config', 'commit.gpgsign', 'false');
  writeFileSync(join(root, 'a.txt'), Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n') + '\n');
  sh('add', '.'); sh('commit', '-q', '-m', 'init');
  sh('remote', 'add', 'origin', remote);
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); rmSync(remote, { recursive: true, force: true }); });

describe('git-flow', () => {
  it('rejects paths that escape the repo or look like options', () => {
    expect(() => safePaths(['../x'])).toThrow();
    expect(() => safePaths(['-rf'])).toThrow();
    expect(() => safePaths(['/etc/passwd'])).toThrow();
    expect(safePaths(['src/a b.ts'])).toEqual(['src/a b.ts']);
  });

  it('stages, unstages, commits, and reads history', async () => {
    writeFileSync(join(root, 'a.txt'), 'changed\n');
    writeFileSync(join(root, 'new file.md'), 'hi\n');
    let s = await gitState(root);
    expect(s.branch).toBe('main');
    expect(s.changes.map(c => [c.path, c.index, c.worktree])).toEqual([['a.txt', '.', 'M'], ['new file.md', '.', '?']]);
    await stage(root, ['new file.md']);
    s = await gitState(root);
    expect(s.changes.find(c => c.path === 'new file.md')!.index).toBe('A');
    expect(heuristicMessage(s.changes)).toBe('Add new file.md');
    await unstage(root, ['new file.md']);
    expect((await gitState(root)).changes.find(c => c.path === 'new file.md')!.untracked).toBe(true);
    await expect(commit(root, 'nothing')).rejects.toThrow(/Nothing staged/);
    const c = await commit(root, 'Update a', { all: true });
    expect(c.subject).toBe('Update a');
    expect((await gitState(root)).changes).toEqual([]);
    expect((await log(root)).map(l => l.subject)).toEqual(['Update a', 'init']);
  });

  it('stages a single hunk', async () => {
    const lines = readFileSync(join(root, 'a.txt'), 'utf8').split('\n');
    lines[1] = 'TOP'; lines[28] = 'BOTTOM';
    writeFileSync(join(root, 'a.txt'), lines.join('\n'));
    const patch = await fileDiff(root, 'a.txt', false);
    expect(splitHunks(patch).hunks).toHaveLength(2);
    await applyHunk(root, patch, 1, false);
    const staged = await fileDiff(root, 'a.txt', true);
    expect(staged).toContain('+BOTTOM');
    expect(staged).not.toContain('+TOP');
    await applyHunk(root, staged, 0, true);
    expect((await fileDiff(root, 'a.txt', true)).trim()).toBe('');
  });

  it('discards tracked and untracked changes', async () => {
    writeFileSync(join(root, 'a.txt'), 'oops\n');
    writeFileSync(join(root, 'junk.txt'), 'x');
    await discard(root, ['a.txt', 'junk.txt']);
    expect((await gitState(root)).changes).toEqual([]);
  });

  it('pushes with upstream, then tracks ahead', async () => {
    await push(root);
    let s = await gitState(root);
    expect(s.upstream).toBe('origin/main');
    writeFileSync(join(root, 'b.txt'), 'b');
    await commit(root, 'b', { all: true });
    s = await gitState(root);
    expect([s.ahead, s.behind]).toEqual([1, 0]);
  });

  it('stashes and pops', async () => {
    writeFileSync(join(root, 'a.txt'), 'wip\n');
    await stashPush(root, 'wip');
    expect((await gitState(root)).changes).toEqual([]);
    expect((await stashList(root))[0]!.message).toContain('wip');
    await stashPop(root, 0);
    expect((await gitState(root)).changes).toHaveLength(1);
  });

  it('reports a conflicted merge and aborts it', async () => {
    sh('switch', '-q', '-c', 'other');
    writeFileSync(join(root, 'a.txt'), 'other\n'); sh('commit', '-qam', 'other');
    sh('switch', '-q', 'main');
    writeFileSync(join(root, 'a.txt'), 'mine\n'); sh('commit', '-qam', 'mine');
    await merge(root, 'other');
    const s = await gitState(root);
    expect(s.operation).toBe('merge');
    expect(s.changes[0]!.conflicted).toBe(true);
    await operation(root, 'abort');
    expect((await gitState(root)).operation).toBeNull();
  });
});
