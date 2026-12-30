import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';

/** Runs a program in the project folder and gives back stdout; rejects with stderr's first line. */
export type Run = (bin: string, args: readonly string[], cwd: string, stdin?: string) => Promise<string>;

export const run: Run = (bin, args, cwd, stdin) => new Promise((resolve, reject) => {
  const child = execFile(bin, [...args], { cwd, maxBuffer: 32 * 1024 * 1024, timeout: 120_000 }, (err, stdout, stderr) => {
    if (err) reject(new Error((stderr || err.message).trim().split('\n').slice(-3).join(' ') || 'Command failed.'));
    else resolve(stdout);
  });
  if (stdin !== undefined) { child.stdin?.end(stdin); }
});

/** The GitHub CLI; an app opened from the Dock has no Homebrew PATH, so look in the usual places. */
export function ghBinary(): string | null {
  return [process.env.ISLX_GH_BIN || '', '/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/usr/bin/gh'].find(p => p && existsSync(p)) ?? null;
}

export interface PrCheck { readonly name: string; readonly state: 'pass' | 'fail' | 'pending' | 'skipped'; readonly url: string | null }
export interface PrInfo {
  readonly number: number;
  readonly url: string;
  readonly title: string;
  readonly state: string;
  readonly isDraft: boolean;
  readonly reviewDecision: string;
  readonly checks: readonly PrCheck[];
}
export interface PrStatus {
  readonly branch: string;
  readonly defaultBranch: string;
  readonly uncommitted: number;
  readonly hasRemote: boolean;
  readonly gh: boolean;
  readonly pr: PrInfo | null;
}

/** GitHub's status rollup (check runs and commit statuses) in four plain states. */
export function checkState(c: { status?: string; conclusion?: string; state?: string }): PrCheck['state'] {
  const v = String(c.conclusion || c.state || c.status || '').toUpperCase();
  if (['SUCCESS', 'NEUTRAL'].includes(v)) return 'pass';
  if (['SKIPPED', 'STALE'].includes(v)) return 'skipped';
  if (['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(v)) return 'fail';
  return 'pending';
}

export async function prStatus(root: string, exec: Run = run, gh = ghBinary()): Promise<PrStatus> {
  const branch = (await exec('git', ['rev-parse', '--abbrev-ref', 'HEAD'], root)).trim();
  const uncommitted = (await exec('git', ['status', '--porcelain'], root)).split('\n').filter(Boolean).length;
  const hasRemote = await exec('git', ['remote', 'get-url', 'origin'], root).then(() => true, () => false);
  let defaultBranch = 'main';
  let pr: PrInfo | null = null;
  if (gh && hasRemote) {
    defaultBranch = (await exec(gh, ['repo', 'view', '--json', 'defaultBranchRef', '-q', '.defaultBranchRef.name'], root).catch(() => '')).trim() || 'main';
    const raw = await exec(gh, ['pr', 'view', '--json', 'number,url,title,state,isDraft,reviewDecision,statusCheckRollup'], root).catch(() => '');
    if (raw.trim()) {
      const p = JSON.parse(raw) as Record<string, any>;
      pr = {
        number: Number(p.number), url: String(p.url), title: String(p.title), state: String(p.state),
        isDraft: p.isDraft === true, reviewDecision: String(p.reviewDecision ?? ''),
        checks: (Array.isArray(p.statusCheckRollup) ? p.statusCheckRollup : []).map((c: Record<string, any>) => ({
          name: String(c.name || c.context || 'check'), state: checkState(c), url: (c.detailsUrl || c.targetUrl || null) as string | null,
        })),
      };
    }
  }
  return { branch, defaultBranch, uncommitted, hasRemote, gh: Boolean(gh), pr };
}

/** A title and description from what the branch holds: its commit subjects and a diff summary. */
export async function prDraft(root: string, base: string, exec: Run = run): Promise<{ title: string; body: string }> {
  const range = `origin/${base}..HEAD`;
  const subjects = (await exec('git', ['log', '--format=%s', range], root).catch(() => '')).split('\n').map(s => s.trim()).filter(Boolean);
  const stat = (await exec('git', ['diff', '--stat', `origin/${base}...HEAD`], root).catch(() => '')).trim();
  const pending = (await exec('git', ['status', '--porcelain'], root)).split('\n').filter(Boolean).length;
  const branch = (await exec('git', ['rev-parse', '--abbrev-ref', 'HEAD'], root)).trim();
  const title = subjects.length === 1 ? subjects[0]!
    : branch && branch !== base && branch !== 'HEAD' ? branch.replace(/^[^/]+\//, '').replace(/[-_]+/g, ' ').replace(/^\w/, c => c.toUpperCase())
    : subjects[0] ?? 'Update';
  const body = [
    '## Changes',
    ...(subjects.length ? subjects.reverse().map(s => `- ${s}`) : ['- (describe the change)']),
    ...(pending ? ['', `Includes ${pending} uncommitted file${pending === 1 ? '' : 's'}, committed when the PR is opened.`] : []),
    ...(stat ? ['', '```', stat.split('\n').slice(-40).join('\n'), '```'] : []),
  ].join('\n');
  return { title: title.slice(0, 120), body };
}

export function branchSlug(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'update';
}

/**
 * Opens the pull request: a branch if the work is on the default branch, a commit for uncommitted files,
 * a push, then `gh pr create`. The caller has already asked the user.
 */
export async function openPullRequest(
  root: string,
  input: { title: string; body: string; draft: boolean },
  exec: Run = run,
  gh = ghBinary(),
): Promise<{ url: string; branch: string }> {
  if (!gh) throw new Error('Install the GitHub CLI (brew install gh) and sign in with gh auth login.');
  const title = input.title.trim();
  if (!title) throw new Error('Give the pull request a title.');
  const status = await prStatus(root, exec, gh);
  if (!status.hasRemote) throw new Error('This project has no GitHub remote (origin).');
  if (status.pr) return { url: status.pr.url, branch: status.branch };
  let branch = status.branch;
  if (branch === status.defaultBranch || branch === 'HEAD') {
    branch = `skimpcode/${branchSlug(title)}`;
    await exec('git', ['switch', '-c', branch], root);
  }
  if (status.uncommitted) {
    await exec('git', ['add', '-A'], root);
    await exec('git', ['commit', '-m', title], root);
  }
  await exec('git', ['push', '-u', 'origin', 'HEAD'], root);
  const out = await exec(gh, ['pr', 'create', '--title', title, '--body-file', '-', '--base', status.defaultBranch, '--head', branch, ...(input.draft ? ['--draft'] : [])], root, input.body);
  const url = out.trim().split('\n').reverse().find(l => /^https?:\/\//.test(l.trim()))?.trim() ?? '';
  return { url, branch };
}

export const REVIEW_PROMPT = [
  'You are reviewing a pull request diff. Report only real problems: bugs, broken edge cases, security issues,',
  'data loss, race conditions, missing error handling at trust boundaries, and tests that do not test what they claim.',
  'Skip style and naming. For each finding give: severity (high/medium/low), file:line, what breaks and in what situation,',
  'and the fix in one or two lines. Most severe first, as a Markdown list. If nothing is wrong, say "No issues found." and stop.',
].join(' ');

/** The diff a review reads: the open PR's, or the branch against the default branch, capped for the model. */
export async function reviewDiff(root: string, status: PrStatus, exec: Run = run, gh = ghBinary(), cap = 150_000): Promise<string> {
  const diff = status.pr && gh
    ? await exec(gh, ['pr', 'diff', String(status.pr.number)], root)
    : await exec('git', ['diff', `origin/${status.defaultBranch}...HEAD`], root).catch(() => exec('git', ['diff', 'HEAD'], root));
  if (!diff.trim()) throw new Error('There is no diff to review.');
  return diff.length > cap ? `${diff.slice(0, cap)}\n\n[diff cut at ${cap} characters]` : diff;
}

export async function postReviewComment(root: string, number: number, body: string, exec: Run = run, gh = ghBinary()): Promise<void> {
  if (!gh) throw new Error('Install the GitHub CLI first.');
  await exec(gh, ['pr', 'comment', String(number), '--body-file', '-'], root, `### SkimpCode review\n\n${body}`);
}
