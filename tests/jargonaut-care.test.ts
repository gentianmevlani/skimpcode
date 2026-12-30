import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { careRemoveWorktree, careScan, careStorage } from '../electron/jargonaut-care';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString();

function repo() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'care-')));
  git(root, 'init', '-q', '-b', 'main');
  git(root, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'first');
  git(root, 'branch', 'done');
  git(root, 'worktree', 'add', '-q', join(root, 'wt-done'), 'done');
  git(root, 'worktree', 'add', '-q', '-b', 'open', join(root, 'wt-open'));
  writeFileSync(join(root, 'wt-open', 'new.txt'), 'x');
  return root;
}

describe('Housekeeping worktrees', () => {
  it('names the main checkout even when opened from a linked worktree, and reads merged and unsaved', async () => {
    const root = repo();
    const scan = await careScan(join(root, 'wt-done'));
    expect(scan.root).toBe(root);
    const by = Object.fromEntries(scan.worktrees.map((w) => [w.branch, w]));
    expect(by.main!.main).toBe(true);
    expect(by.done).toMatchObject({ main: false, merged: true, untracked: 0 });
    expect(by.open!.untracked).toBe(1);
  });

  it('says plainly that a folder is not a Git repository', async () => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'care-plain-')));
    for (const read of [careScan, careStorage]) await expect(read(folder)).rejects.toThrow(/^This folder is not a Git repository\.$/);
  });

  it('removes only a clean merged worktree, and only after the owner says yes', async () => {
    const root = repo();
    const yes = async () => true;
    expect((await careRemoveWorktree(root, root, yes)).ok).toBe(false);
    expect((await careRemoveWorktree(root, join(root, 'wt-open'), yes)).reason).toMatch(/unsaved/);
    expect((await careRemoveWorktree(root, join(root, 'wt-done'), async () => false)).ok).toBe(false);
    expect((await careRemoveWorktree(root, join(root, 'wt-done'), yes)).ok).toBe(true);
    expect(git(root, 'worktree', 'list')).not.toContain('wt-done');
  });
});
