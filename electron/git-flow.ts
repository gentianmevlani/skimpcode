/**
 * Source control for the open project: status with ahead/behind, stage and unstage (whole files or one hunk),
 * discard, commit, fetch/pull/push, history, stash, and merge/rebase conflict state.
 * Every call takes a repository root the caller already resolved; confirmation for destructive or
 * outward-facing moves (discard, push, stash drop) is the caller's job.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { git } from './workspace-repo.js';

export interface GitChange {
  readonly path: string;
  readonly oldPath?: string;
  /** Index (staged) and worktree (unstaged) codes from `git status --porcelain=v2`: M A D R T U, or '.' for none. */
  readonly index: string;
  readonly worktree: string;
  readonly untracked: boolean;
  readonly conflicted: boolean;
}

export interface GitState {
  readonly branch: string;
  readonly detached: boolean;
  readonly upstream: string | null;
  readonly ahead: number;
  readonly behind: number;
  readonly hasRemote: boolean;
  readonly changes: readonly GitChange[];
  readonly stashes: number;
  /** A merge, rebase, cherry-pick or revert waiting on conflicts or a continue. */
  readonly operation: 'merge' | 'rebase' | 'cherry-pick' | 'revert' | null;
}

export interface GitCommitInfo {
  readonly hash: string;
  readonly short: string;
  readonly subject: string;
  readonly author: string;
  readonly date: string;
  readonly refs: string;
}

export interface GitStash { readonly index: number; readonly message: string; readonly date: string }

async function must(root: string, args: string[], timeout?: number): Promise<string> {
  const r = await git(root, args, timeout);
  if (r.code !== 0) throw new Error(r.err.trim().split('\n').filter(Boolean).slice(-3).join(' ') || `git ${args[0]} failed.`);
  return r.out;
}

/** Paths come from the renderer: keep them relative, inside the repo, and free of option-looking prefixes. */
export function safePaths(paths: unknown): string[] {
  if (!Array.isArray(paths) || !paths.length) throw new Error('Choose at least one file.');
  return paths.map((p) => {
    if (typeof p !== 'string' || !p || p.startsWith('/') || p.startsWith('-') || p.split('/').includes('..') || /[\u0000-\u001f]/.test(p)) {
      throw new Error(`Not a project path: ${String(p)}`);
    }
    return p;
  });
}

export function parseStatus(out: string): Omit<GitState, 'stashes' | 'operation' | 'hasRemote'> {
  let branch = 'HEAD', upstream: string | null = null, ahead = 0, behind = 0;
  const changes: GitChange[] = [];
  const records = out.split('\0');
  for (let i = 0; i < records.length; i++) {
    const line = records[i]!;
    if (!line) continue;
    if (line.startsWith('# branch.head ')) branch = line.slice(14);
    else if (line.startsWith('# branch.upstream ')) upstream = line.slice(18);
    else if (line.startsWith('# branch.ab ')) {
      const m = line.match(/\+(\d+) -(\d+)/);
      if (m) { ahead = Number(m[1]); behind = Number(m[2]); }
    } else if (line.startsWith('1 ')) {
      const f = line.split(' ');
      changes.push({ path: f.slice(8).join(' '), index: f[1]![0]!, worktree: f[1]![1]!, untracked: false, conflicted: false });
    } else if (line.startsWith('2 ')) {
      const f = line.split(' ');
      changes.push({ path: f.slice(9).join(' '), oldPath: records[++i], index: f[1]![0]!, worktree: f[1]![1]!, untracked: false, conflicted: false });
    } else if (line.startsWith('u ')) {
      const f = line.split(' ');
      changes.push({ path: f.slice(10).join(' '), index: 'U', worktree: 'U', untracked: false, conflicted: true });
    } else if (line.startsWith('? ')) {
      changes.push({ path: line.slice(2), index: '.', worktree: '?', untracked: true, conflicted: false });
    }
  }
  return { branch: branch === '(detached)' ? 'HEAD' : branch, detached: branch === '(detached)', upstream, ahead, behind, changes };
}

export async function gitState(root: string): Promise<GitState> {
  const base = parseStatus(await must(root, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all']));
  const stashes = (await git(root, ['stash', 'list'])).out.split('\n').filter(Boolean).length;
  const hasRemote = (await git(root, ['remote'])).out.trim().length > 0;
  const gitDir = (await must(root, ['rev-parse', '--absolute-git-dir'])).trim();
  const operation = existsSync(join(gitDir, 'MERGE_HEAD')) ? 'merge' as const
    : existsSync(join(gitDir, 'rebase-merge')) || existsSync(join(gitDir, 'rebase-apply')) ? 'rebase' as const
    : existsSync(join(gitDir, 'CHERRY_PICK_HEAD')) ? 'cherry-pick' as const
    : existsSync(join(gitDir, 'REVERT_HEAD')) ? 'revert' as const : null;
  return { ...base, stashes, hasRemote, operation };
}

export async function stage(root: string, paths: unknown) { await must(root, ['add', '-A', '--', ...safePaths(paths)]); }
export async function stageAll(root: string) { await must(root, ['add', '-A']); }
export async function unstage(root: string, paths: unknown) {
  const files = safePaths(paths);
  const hasHead = (await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])).code === 0;
  await must(root, hasHead ? ['restore', '--staged', '--', ...files] : ['rm', '--cached', '-r', '-q', '--', ...files]);
}
export async function unstageAll(root: string) {
  const hasHead = (await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])).code === 0;
  await must(root, hasHead ? ['reset', '-q'] : ['rm', '--cached', '-r', '-q', '.']);
}

/** Throws away worktree and index changes for tracked files and deletes untracked ones. */
export async function discard(root: string, paths: unknown) {
  const files = safePaths(paths);
  const state = await gitState(root);
  const untracked = files.filter((p) => state.changes.some((c) => c.untracked && c.path === p));
  const tracked = files.filter((p) => !untracked.includes(p));
  if (tracked.length) await must(root, ['restore', '--source=HEAD', '--staged', '--worktree', '--', ...tracked]);
  if (untracked.length) await must(root, ['clean', '-f', '-q', '--', ...untracked]);
}

/** The patch for one file, staged (index vs HEAD) or unstaged (worktree vs index); untracked files diff against nothing. */
export async function fileDiff(root: string, path: unknown, staged: boolean): Promise<string> {
  const [file] = safePaths([path]);
  const tracked = (await git(root, ['ls-files', '--error-unmatch', '--', file!])).code === 0;
  if (!tracked && !staged) return (await git(root, ['diff', '--no-index', '--', '/dev/null', file!])).out;
  return must(root, ['diff', ...(staged ? ['--cached'] : []), '-M', '--', file!]);
}

/** Splits a one-file patch into its header and hunks, so one hunk can be staged on its own. */
export function splitHunks(patch: string): { header: string; hunks: string[] } {
  const at = patch.search(/^@@ /m);
  if (at < 0) return { header: patch, hunks: [] };
  return { header: patch.slice(0, at), hunks: patch.slice(at).split(/^(?=@@ )/m) };
}

/** Stages (or with `reverse`, unstages) a single hunk: header + that hunk applied to the index. */
export async function applyHunk(root: string, patch: unknown, index: unknown, reverse: boolean) {
  if (typeof patch !== 'string' || !Number.isInteger(index)) throw new Error('Choose a hunk.');
  const { header, hunks } = splitHunks(patch);
  const hunk = hunks[index as number];
  if (!hunk) throw new Error('That hunk is gone; refresh.');
  const dir = mkdtempSync(join(tmpdir(), 'skimpcode-hunk-'));
  const file = join(dir, 'hunk.patch');
  writeFileSync(file, header + (hunk.endsWith('\n') ? hunk : hunk + '\n'));
  const r = await git(root, ['apply', '--cached', '--whitespace=nowarn', ...(reverse ? ['-R'] : []), file]).finally(() => rmSync(dir, { recursive: true, force: true }));
  if (r.code !== 0) throw new Error(r.err.trim() || 'Could not apply that hunk.');
}

export async function commit(root: string, message: unknown, opts: { amend?: boolean; all?: boolean } = {}): Promise<GitCommitInfo> {
  const msg = typeof message === 'string' ? message.trim() : '';
  if (!msg) throw new Error('Write a commit message.');
  if (opts.all) await stageAll(root);
  const staged = (await git(root, ['diff', '--cached', '--quiet'])).code !== 0;
  if (!staged && !opts.amend) throw new Error('Nothing staged to commit.');
  await must(root, ['commit', '-q', ...(opts.amend ? ['--amend'] : []), '-m', msg.slice(0, 20_000)]);
  return (await log(root, 1))[0]!;
}

/** Staged diff (or everything when nothing is staged) for writing a commit message. */
export async function messageSource(root: string, cap = 60_000): Promise<string> {
  const staged = (await git(root, ['diff', '--cached', '--stat', '-p', '-M'])).out;
  const diff = staged.trim() ? staged : (await git(root, ['diff', 'HEAD', '--stat', '-p', '-M'])).out;
  return diff.slice(0, cap);
}

/** A plain-text fallback message when no agent is available: names what changed. */
export function heuristicMessage(changes: readonly GitChange[]): string {
  const staged = changes.filter((c) => c.index !== '.' && !c.untracked);
  const set = staged.length ? staged : changes;
  if (!set.length) return '';
  const verb = set.every((c) => c.untracked || c.index === 'A') ? 'Add' : set.every((c) => c.index === 'D' || c.worktree === 'D') ? 'Remove' : 'Update';
  const names = set.map((c) => c.path.split('/').pop()!);
  return `${verb} ${names.length <= 3 ? names.join(', ') : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`}`;
}

export const COMMIT_PROMPT = 'Write a git commit message for the diff below. First line: imperative summary under 72 characters. Then, only if useful, a blank line and a short body explaining why. Output only the message, no code fences or commentary.';

export async function fetchAll(root: string) { await must(root, ['fetch', '--all', '--prune', '-q'], 120_000); }

export async function pull(root: string, mode: 'ff-only' | 'rebase' | 'merge' = 'ff-only') {
  const flag = mode === 'rebase' ? '--rebase' : mode === 'merge' ? '--no-rebase' : '--ff-only';
  await must(root, ['pull', flag, '-q'], 120_000);
}

/** Pushes the current branch, setting upstream to origin on first push. */
export async function push(root: string, opts: { force?: boolean } = {}) {
  const state = await gitState(root);
  if (state.detached) throw new Error('Check out a branch before pushing.');
  if (!state.hasRemote) throw new Error('This project has no remote.');
  const args = ['push', '-q', ...(opts.force ? ['--force-with-lease'] : [])];
  if (!state.upstream) args.push('-u', 'origin', state.branch);
  await must(root, args, 120_000);
}

const SEP = '\u001f';
export async function log(root: string, limit = 50, ref = 'HEAD'): Promise<GitCommitInfo[]> {
  const r = await git(root, ['log', `-n${Math.min(Math.max(1, limit), 500)}`, `--format=%H${SEP}%h${SEP}%s${SEP}%an${SEP}%aI${SEP}%D`, ref, '--']);
  if (r.code !== 0) return [];
  return r.out.split('\n').filter(Boolean).map((line) => {
    const [hash, short, subject, author, date, refs] = line.split(SEP);
    return { hash: hash!, short: short!, subject: subject!, author: author!, date: date!, refs: refs ?? '' };
  });
}

export async function showCommit(root: string, hash: unknown): Promise<string> {
  if (typeof hash !== 'string' || !/^[0-9a-f]{4,64}$/i.test(hash)) throw new Error('Not a commit.');
  return (await must(root, ['show', '--stat', '-p', '-M', '--format=fuller', hash])).slice(0, 2_000_000);
}

export async function stashList(root: string): Promise<GitStash[]> {
  return (await git(root, ['stash', 'list', `--format=%gd${SEP}%gs${SEP}%cI`])).out.split('\n').filter(Boolean).map((line) => {
    const [ref, message, date] = line.split(SEP);
    return { index: Number(ref!.match(/\{(\d+)\}/)?.[1] ?? 0), message: message ?? '', date: date ?? '' };
  });
}
const stashRef = (i: unknown) => { if (!Number.isInteger(i) || (i as number) < 0) throw new Error('Choose a stash.'); return `stash@{${i as number}}`; };
export async function stashPush(root: string, message: unknown) {
  const msg = typeof message === 'string' && message.trim() ? ['-m', message.trim().slice(0, 200)] : [];
  await must(root, ['stash', 'push', '--include-untracked', '-q', ...msg]);
}
export async function stashPop(root: string, index: unknown) { await must(root, ['stash', 'pop', '-q', stashRef(index)]); }
export async function stashApply(root: string, index: unknown) { await must(root, ['stash', 'apply', '-q', stashRef(index)]); }
export async function stashDrop(root: string, index: unknown) { await must(root, ['stash', 'drop', '-q', stashRef(index)]); }

/** Continue or abort the merge/rebase/cherry-pick/revert in progress. */
export async function operation(root: string, action: 'continue' | 'abort') {
  const op = (await gitState(root)).operation;
  if (!op) throw new Error('No merge or rebase in progress.');
  const r = await git(root, ['-c', 'core.editor=true', op, `--${action}`], 120_000);
  if (r.code !== 0) throw new Error(r.err.trim().split('\n').slice(-3).join(' ') || `${op} --${action} failed.`);
}

export async function merge(root: string, branch: unknown) {
  if (typeof branch !== 'string' || !/^[\w./-]{1,200}$/.test(branch) || branch.startsWith('-')) throw new Error('Choose a branch.');
  const r = await git(root, ['merge', '--no-edit', branch], 120_000);
  if (r.code !== 0 && (await gitState(root)).operation !== 'merge') throw new Error(r.err.trim().split('\n').slice(-3).join(' ') || 'Merge failed.');
}
