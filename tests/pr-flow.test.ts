import { describe, expect, it } from 'vitest';
import { branchSlug, checkState, openPullRequest, prStatus, type Run } from '../electron/pr-flow';

function fakeExec(answers: Record<string, string>, calls: string[][]): Run {
  return async (bin, args) => {
    calls.push([bin, ...args]);
    const key = [bin, ...args.slice(0, 2)].join(' ');
    if (key in answers) return answers[key]!;
    if (bin === 'git' || bin === 'gh') return '';
    throw new Error(`unexpected ${key}`);
  };
}

describe('pr-flow', () => {
  it('maps GitHub check rollups to four states', () => {
    expect(checkState({ conclusion: 'SUCCESS' })).toBe('pass');
    expect(checkState({ conclusion: 'FAILURE' })).toBe('fail');
    expect(checkState({ state: 'ERROR' })).toBe('fail');
    expect(checkState({ status: 'IN_PROGRESS' })).toBe('pending');
    expect(checkState({ conclusion: 'SKIPPED' })).toBe('skipped');
  });

  it('reads an open PR and its checks', async () => {
    const pr = JSON.stringify({ number: 7, url: 'https://github.com/o/r/pull/7', title: 'T', state: 'OPEN', isDraft: false, reviewDecision: 'APPROVED',
      statusCheckRollup: [{ name: 'ci', conclusion: 'FAILURE', detailsUrl: 'https://x' }] });
    const s = await prStatus('/r', fakeExec({
      'git rev-parse --abbrev-ref': 'feat/x\n', 'git status --porcelain': ' M a.ts\n', 'git remote get-url': 'git@github.com:o/r.git',
      'gh repo view': 'main\n', 'gh pr view': pr,
    }, []), 'gh');
    expect(s).toMatchObject({ branch: 'feat/x', uncommitted: 1, defaultBranch: 'main', pr: { number: 7, checks: [{ name: 'ci', state: 'fail' }] } });
  });

  it('branches off the default branch, commits, pushes and opens the PR', async () => {
    const calls: string[][] = [];
    const out = await openPullRequest('/r', { title: 'Add login page', body: 'b', draft: true }, fakeExec({
      'git rev-parse --abbrev-ref': 'main\n', 'git status --porcelain': ' M a.ts\n', 'git remote get-url': 'x', 'gh repo view': 'main\n',
      'gh pr create': 'https://github.com/o/r/pull/9\n',
    }, calls), 'gh');
    expect(out).toEqual({ url: 'https://github.com/o/r/pull/9', branch: 'skimpcode/add-login-page' });
    const flat = calls.map(c => c.join(' '));
    expect(flat).toContain('git switch -c skimpcode/add-login-page');
    expect(flat).toContain('git commit -m Add login page');
    expect(flat).toContain('git push -u origin HEAD');
    expect(flat.find(c => c.startsWith('gh pr create'))).toContain('--draft');
    expect(branchSlug('  !!  ')).toBe('update');
  });
});
