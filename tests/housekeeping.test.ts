import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { careTidy, careTidyPlan, tidyLine } from '../electron/jargonaut-care';

let base = '', repo = '';
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.t', ...args], { cwd, encoding: 'utf8' });
const tree = (name: string) => { const p = join(base, name); git(repo, 'worktree', 'add', '-q', '-b', name, p); return p; };
const build = (dir: string, kind = 'dist') => { mkdirSync(join(dir, kind), { recursive: true }); writeFileSync(join(dir, kind, 'a.js'), 'x'.repeat(9000)); };
const idle = async () => [] as string[];

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'tidy-')));
  repo = join(base, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, '.gitignore'), 'dist\nnode_modules\n.env\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'first');
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe('housekeeping', () => {
  it('takes finished worktrees and idle build folders, and leaves everything that is not safe to lose', async () => {
    const finished = tree('finished');
    const changed = tree('changed');
    writeFileSync(join(changed, 'draft.txt'), 'unsaved');
    build(changed);
    const unmerged = tree('unmerged');
    writeFileSync(join(unmerged, 'work.txt'), 'w');
    git(unmerged, 'add', '-A');
    git(unmerged, 'commit', '-q', '-m', 'work');
    const secret = tree('secret');
    writeFileSync(join(secret, '.env'), 'KEY=1');
    const busy = tree('busy');
    build(busy);
    build(repo);

    const working = async () => [join(busy, 'src')];
    const plan = await careTidyPlan(repo, working);
    expect(plan.worktrees).toEqual([finished]);
    expect(plan.folders.map((f) => f.path)).toEqual([join(changed, 'dist')]);
    expect(plan.inUse).toBe(1);

    const trashed: string[] = [];
    let asked = '';
    const done = await careTidy(repo, async (message, detail) => { asked = `${message}\n${detail}`; return true; }, async (p) => { trashed.push(p); }, working);
    expect(asked).toContain('1 finished worktree and 1 build folder');
    expect(existsSync(finished)).toBe(false);
    expect(git(repo, 'branch', '--list', 'finished').trim()).toBe('finished');
    expect([changed, unmerged, secret, busy].every(existsSync)).toBe(true);
    expect(trashed).toEqual([join(changed, 'dist')]);
    expect(done).toMatchObject({ removed: 1, trashed: 1, inUse: 1 });
    expect(tidyLine(done)).toMatch(/^I removed 1 finished worktree and moved 1 build folder to the Trash, .+ 1 worktree is in use, so I left it alone\.$/);
  });

  it('does nothing when the owner says no, or when it cannot tell what is in use', async () => {
    const finished = tree('finished');
    const no = await careTidy(repo, async () => false, async () => undefined, idle);
    expect(no.declined).toBe(true);
    await expect(careTidy(repo, async () => true, async () => undefined, async () => { throw new Error('no lsof'); })).rejects.toThrow('no lsof');
    expect(existsSync(finished)).toBe(true);
  });

  it('spares a worktree someone starts working in while the question is open', async () => {
    const finished = tree('finished');
    let calls = 0;
    const done = await careTidy(repo, async () => true, async () => undefined, async () => (calls++ ? [finished] : []));
    expect(done.removed).toBe(0);
    expect(existsSync(finished)).toBe(true);
  });

  describe('auto sweep', () => {
    const commit = (dir: string, file: string, text: string) => { writeFileSync(join(dir, file), text); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', `${file} ${text}`); };
    const has = (ref: string, file: string) => { try { return git(repo, 'show', `${ref}:${file}`); } catch { return null; } };
    const sweep = (confirm = async (_message: string, _detail: string) => true, folders: () => Promise<string[]> = idle) => careTidy(repo, confirm, async () => undefined, folders, true);
    beforeEach(() => { git(repo, 'config', 'user.name', 't'); git(repo, 'config', 'user.email', 't@t.t'); });

    it('joins finished sessions on one new branch, removes their worktrees, and never moves the open branch', async () => {
      const [one, two] = [tree('one'), tree('two')];
      commit(one, 'one.txt', '1');
      commit(two, 'two.txt', '2');
      const before = git(repo, 'rev-parse', 'main');
      let asked = '';
      const done = await sweep(async (message, detail) => { asked = `${message}\n${detail}`; return true; });
      expect(asked).toMatch(/^Auto sweep: join 2 sessions, remove 2 finished worktrees\?/);
      expect(asked).toContain('combined-sessions');
      expect(done).toMatchObject({ joined: 2, branch: 'combined-sessions', removed: 2 });
      expect([has('combined-sessions', 'one.txt'), has('combined-sessions', 'two.txt')]).toEqual(['1', '2']);
      expect([one, two].some(existsSync)).toBe(false);
      expect(git(repo, 'branch', '--list', 'one', 'two').split('\n').filter(Boolean)).toHaveLength(2);
      expect(git(repo, 'rev-parse', 'main')).toBe(before);
      expect(git(repo, 'status', '--porcelain')).toBe('');
      expect(tidyLine(done)).toContain('joined 2 sessions on the branch combined-sessions');
    });

    it('leaves alone sessions that conflict, have unsaved changes, or are in use', async () => {
      const [first, clash, unsaved, busy] = [tree('first'), tree('clash'), tree('unsaved'), tree('busy')];
      commit(first, 'same.txt', 'a');
      commit(clash, 'same.txt', 'b');
      commit(unsaved, 'saved.txt', 's');
      writeFileSync(join(unsaved, 'draft.txt'), 'd');
      commit(busy, 'busy.txt', 'b');
      const done = await sweep(undefined, async () => [busy]);
      expect(done).toMatchObject({ joined: 1, removed: 1, inUse: 1, conflicts: 1, unsaved: 1 });
      expect([unsaved, busy].every(existsSync)).toBe(true);
      expect([first, clash].filter(existsSync)).toHaveLength(1);
      expect([has('combined-sessions', 'saved.txt'), has('combined-sessions', 'busy.txt')]).toEqual([null, null]);
    });

    it('keeps a session worktree that gained a commit, or files git ignores, but still joins its saved work', async () => {
      const [late, secret] = [tree('late'), tree('secret')];
      commit(late, 'late.txt', '1');
      commit(secret, 'secret.txt', '1');
      writeFileSync(join(secret, '.env'), 'KEY=1');
      let asked = '';
      const done = await sweep(async (_message, detail) => { asked = detail; commit(late, 'later.txt', '2'); return true; });
      expect(done).toMatchObject({ joined: 2, removed: 0, kept: 1 });
      expect(asked).toContain('Kept because of files git does not track: secret.');
      expect(tidyLine(done)).toContain('1 worktree has files git does not track, so I kept it.');
      expect([late, secret].every(existsSync)).toBe(true);
    });

    it('adds later sessions to the same branch, and starts another when that one is checked out', async () => {
      commit(tree('one'), 'one.txt', '1');
      await sweep();
      commit(repo, 'main.txt', 'm');
      commit(tree('two'), 'two.txt', '2');
      expect((await sweep()).branch).toBe('combined-sessions');
      expect(['one.txt', 'main.txt', 'two.txt'].map((f) => has('combined-sessions', f))).toEqual(['1', 'm', '2']);
      git(repo, 'checkout', '-q', 'combined-sessions');
      const before = git(repo, 'rev-parse', 'HEAD');
      commit(tree('three'), 'three.txt', '3');
      git(join(base, 'three'), 'commit', '-q', '--allow-empty', '-m', 'more');
      expect((await sweep()).branch).toBe('combined-sessions-2');
      expect(git(repo, 'rev-parse', 'HEAD')).toBe(before);
    });

    it('changes nothing on no, and joins nothing for the night clean-up', async () => {
      const one = tree('one');
      commit(one, 'one.txt', '1');
      expect((await sweep(async () => false)).declined).toBe(true);
      await careTidy(repo, async () => true, async () => undefined, idle);
      expect(existsSync(one)).toBe(true);
      expect(git(repo, 'branch', '--list', 'combined-sessions*')).toBe('');
    });
  });

});
