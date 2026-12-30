/**
 * Repository helpers shared by the Jargonaut workspace (`workspace.ts`) and the SkimpCode desktop main:
 * git plumbing, the git bar's diff and worktree list, and the per-repository Morf canvas store.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { readSaved, writeSaved } from '../shared/saved-data.mjs';
import { emptyCanvas, parseCanvas, type CanvasState } from '../src/workspace/morf/apps/desktop/shared/canvas-artifacts.js';

export const absolute = (v: unknown): string => {
  if (typeof v !== 'string' || !isAbsolute(v) || /[\u0000-\u001f\u007f]/.test(v) || !existsSync(v)) throw new Error('Choose an existing folder.');
  return v;
};

export function git(root: string, args: string[], timeout = 30_000): Promise<{ code: number; out: string; err: string }> {
  const isWin = process.platform === 'win32';
  const gitBin = isWin ? 'git' : '/usr/bin/git';
  const gitEnv: NodeJS.ProcessEnv = isWin
    ? { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }
    : { PATH: '/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin', HOME: process.env.HOME ?? '', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };
  return new Promise((resolve) => {
    execFile(gitBin, ['-C', root, ...args], { timeout, maxBuffer: 32 * 1024 * 1024, env: gitEnv },
    (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, out: stdout, err: stderr }));
  });
}

export async function repositoryRoot(input: unknown): Promise<string> {
  const root = realpathSync(absolute(input));
  const top = await git(root, ['rev-parse', '--show-toplevel']);
  if (top.code !== 0 || realpathSync(top.out.trim()) !== root) throw new Error('Open the root of a Git repository.');
  return root;
}

// ── Canvas notes (Morf's reducer, stored per repository in the app's state) ──

export const canvasFile = (stateRoot: string, key: string) => join(stateRoot, 'canvas', createHash('sha256').update(key).digest('hex') + '.json');
export function loadCanvas(stateRoot: string, key: string): CanvasState {
  const valid = (raw: unknown) => { try { parseCanvas(raw, key); return true; } catch { return false; } };
  const saved = readSaved<unknown>(canvasFile(stateRoot, key), 'Canvas notes', valid);
  return saved ? parseCanvas(saved, key).state : emptyCanvas(key);
}
export const saveCanvas = (stateRoot: string, key: string, state: CanvasState) => writeSaved(canvasFile(stateRoot, key), state, { indent: 0 });

// ── Git (the workspace's git bar) ──

export async function gitDiff(root: string) {
  const branch = (await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])).out.trim() || 'HEAD';
  const numstat = (await git(root, ['diff', 'HEAD', '--numstat', '-M'])).out.trim().split('\n').filter(Boolean);
  const names = (await git(root, ['diff', 'HEAD', '--name-status', '-M'])).out.trim().split('\n').filter(Boolean);
  const raw = (await git(root, ['diff', 'HEAD', '-M'])).out;
  const untracked = (await git(root, ['ls-files', '--others', '--exclude-standard'])).out.trim().split('\n').filter(Boolean);
  const patches = new Map<string, string>();
  for (const chunk of raw.split(/^(?=diff --git )/m)) {
    const m = chunk.match(/^diff --git a\/(.+?) b\/(.+?)\n/);
    if (m) patches.set(m[2]!, chunk);
  }
  const files = numstat.map((line, i) => {
    const [add, del, ...rest] = line.split('\t');
    const path = rest[rest.length - 1]!;
    const code = names[i]?.[0] ?? 'M';
    const status = code === 'A' ? 'added' as const : code === 'D' ? 'deleted' as const : code === 'R' ? 'renamed' as const : 'modified' as const;
    return { path, ...(status === 'renamed' ? { oldPath: rest[0] } : {}), status, additions: Number(add) || 0, deletions: Number(del) || 0, patch: patches.get(path) ?? '' };
  });
  for (const path of untracked.slice(0, 200)) {
    let lines = 0;
    try { lines = readFileSync(join(root, path), 'utf8').split('\n').length; } catch { /* binary or unreadable */ }
    files.push({ path, status: 'added', additions: lines, deletions: 0, patch: '' });
  }
  const totalAdditions = files.reduce((n, f) => n + f.additions, 0);
  const totalDeletions = files.reduce((n, f) => n + f.deletions, 0);
  return { root, branch, clean: files.length === 0, totalAdditions, totalDeletions, files, rawDiff: raw.slice(0, 2_000_000),
    diffHash: createHash('sha256').update(raw + untracked.join('\n')).digest('hex') };
}

/** Local and remote branches, newest first, plus whether origin points at GitHub. */
export async function gitBranches(root: string) {
  const current = (await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])).out.trim() || 'HEAD';
  const refs = (await git(root, ['for-each-ref', '--sort=-committerdate', '--format=%(refname)', 'refs/heads', 'refs/remotes'])).out.trim().split('\n').filter(Boolean);
  const local = refs.filter((r) => r.startsWith('refs/heads/')).map((r) => r.slice(11));
  const remote = refs.filter((r) => r.startsWith('refs/remotes/') && !r.endsWith('/HEAD')).map((r) => r.slice(13))
    .filter((r) => !local.includes(r.slice(r.indexOf('/') + 1)));
  const origin = (await git(root, ['remote', 'get-url', 'origin'])).out.trim();
  return { current, local, remote, github: /github\.com[:/]/.test(origin) };
}

const BRANCH_NAME = /^(?!-)(?!.*\.\.)(?!.*\/\/)[\w./-]{1,120}(?<![./])$/;

/** Switch to a branch (a remote one gets a tracking branch), or create one from the current HEAD. */
export async function gitSwitch(root: string, branch: unknown, create: unknown) {
  if (typeof branch !== 'string' || !BRANCH_NAME.test(branch)) throw new Error('Use a valid branch name.');
  const isLocal = (await git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])).code === 0;
  const args = create === true ? ['switch', '-c', branch] : isLocal ? ['switch', branch] : ['switch', '--track', branch];
  const res = await git(root, args);
  if (res.code !== 0) throw new Error(res.err.trim().split('\n').slice(-2).join(' ') || 'git switch failed.');
  return gitBranches(root);
}

export async function listWorktrees(root: string) {
  const out = (await git(root, ['worktree', 'list', '--porcelain'])).out;
  return out.split('\n\n').filter(Boolean).map((block, i) => {
    const f: Record<string, string> = {};
    for (const line of block.split('\n')) { const [k, ...v] = line.split(' '); if (k) f[k] = v.join(' '); }
    const path = f.worktree ?? '';
    return { path, name: basename(path) || path, branch: f.branch ? f.branch.replace('refs/heads/', '') : null, head: f.HEAD ?? '',
      isMain: i === 0, prunable: 'prunable' in f, listed: false, guarded: false };
  }).filter((t) => t.path);
}
