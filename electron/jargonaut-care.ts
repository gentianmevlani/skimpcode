/**
 * Jargonaut in the Work panel: the open project's worktrees, what each agent session left in them, the pull
 * request on each branch, and the heavy build folders. Read-only, except three actions the owner confirms in a
 * dialog first: `git worktree remove` on a clean, merged worktree, moving a build folder to the Trash, and the auto
 * sweep, which first joins finished sessions on a branch of its own and then does the other two.
 */
import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { basename, isAbsolute, join, relative } from 'node:path';

export interface CareWorktree {
  readonly path: string;
  readonly branch: string | null;
  readonly head: string;
  readonly main: boolean;
  readonly staged: number;
  readonly unstaged: number;
  readonly untracked: number;
  /** `git status --porcelain` lines, at most 40. */
  readonly files: readonly string[];
  readonly merged: boolean;
  readonly lastCommit: string | null;
  readonly lastSubject: string | null;
}

export interface CarePr {
  readonly number: number;
  readonly title: string;
  readonly branch: string;
  readonly state: string;
  readonly review: string | null;
  readonly checks: 'passing' | 'failing' | 'pending' | null;
  readonly url: string;
}

export interface CareHeavy {
  readonly path: string;
  readonly kind: string;
  readonly worktree: string;
  readonly kb: number;
}

export interface CareScan {
  readonly root: string;
  readonly base: string;
  readonly worktrees: readonly CareWorktree[];
  readonly prs: readonly CarePr[] | null;
  /** Why pull requests are missing (no gh, not signed in, no GitHub remote). */
  readonly prNote: string | null;
  readonly at: string;
}

const HEAVY = ['node_modules', 'dist', 'dist-desktop', 'build', 'out', '.next', '.turbo', '.cache', 'coverage', 'target', '.vite'];

const run = (cmd: string, args: readonly string[], cwd: string, timeout = 20_000) =>
  new Promise<string>((ok, fail) => {
    execFile(cmd, [...args], { cwd, timeout, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }, (err, out) =>
      err ? fail(err) : ok(String(out)));
  });
const git = (cwd: string, ...args: string[]) => run('git', args, cwd);
const quiet = <T>(p: Promise<T>, fallback: T) => p.catch(() => fallback);

async function repoRoot(root: unknown): Promise<string> {
  if (typeof root !== 'string' || !isAbsolute(root) || !existsSync(root)) throw new Error('Open a project folder first.');
  const top = await git(root, 'rev-parse', '--show-toplevel').catch((err: Error) => {
    throw /not a git repository/i.test(err.message) ? new Error('This folder is not a Git repository.') : err;
  });
  return realpathSync(top.trim());
}

async function baseBranch(root: string): Promise<string> {
  const remote = await quiet(git(root, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD'), '');
  if (remote.trim()) return remote.trim();
  for (const name of ['main', 'master']) if (await quiet(git(root, 'rev-parse', '--verify', '--quiet', name).then(() => true), false)) return name;
  return 'HEAD';
}

function parseList(text: string): { path: string; head: string; branch: string | null }[] {
  return text.split('\n\n').map((block) => {
    const line = (k: string) => block.split('\n').find((l) => l.startsWith(k + ' '))?.slice(k.length + 1) ?? null;
    return { path: line('worktree') ?? '', head: line('HEAD') ?? '', branch: line('branch')?.replace(/^refs\/heads\//, '') ?? null };
  }).filter((w) => w.path);
}

async function worktree(root: string, base: string, w: { path: string; head: string; branch: string | null }, mainPath: string): Promise<CareWorktree> {
  const main = w.path === mainPath;
  const status = existsSync(w.path) ? await quiet(git(w.path, 'status', '--porcelain=v1'), '') : '';
  const lines = status.split('\n').filter(Boolean);
  const staged = lines.filter((l) => l[0] !== ' ' && l[0] !== '?').length;
  const unstaged = lines.filter((l) => l[1] !== ' ' && l[0] !== '?').length;
  const untracked = lines.filter((l) => l.startsWith('??')).length;
  const merged = !main && Boolean(w.head) && await quiet(git(root, 'merge-base', '--is-ancestor', w.head, base).then(() => true), false);
  const log = await quiet(git(root, 'log', '-1', '--format=%cI%x00%s', w.head || 'HEAD'), '');
  const [lastCommit, lastSubject] = log.trim() ? log.trim().split('\0') : [null, null];
  return { path: w.path, branch: w.branch, head: w.head.slice(0, 12), main, staged, unstaged, untracked, files: lines.slice(0, 40), merged, lastCommit: lastCommit ?? null, lastSubject: lastSubject ?? null };
}

async function prs(root: string): Promise<{ prs: CarePr[] | null; note: string | null }> {
  try {
    const text = await run('gh', ['pr', 'list', '--state', 'all', '--limit', '60', '--json', 'number,title,headRefName,state,reviewDecision,statusCheckRollup,url'], root, 15_000);
    const rows = JSON.parse(text) as { number: number; title: string; headRefName: string; state: string; reviewDecision: string | null; url: string; statusCheckRollup?: { conclusion?: string; state?: string; status?: string }[] }[];
    return {
      note: null,
      prs: rows.map((r) => {
        const checks = r.statusCheckRollup ?? [];
        const verdict = (c: { conclusion?: string; state?: string; status?: string }) => (c.conclusion || c.state || c.status || '').toUpperCase();
        const status: CarePr['checks'] = !checks.length ? null
          : checks.some((c) => ['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED'].includes(verdict(c))) ? 'failing'
          : checks.every((c) => ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(verdict(c))) ? 'passing' : 'pending';
        return { number: r.number, title: r.title, branch: r.headRefName, state: r.state, review: r.reviewDecision || null, checks: status, url: r.url };
      }),
    };
  } catch (err) {
    const msg = String((err as { stderr?: string }).stderr || (err as Error).message || err);
    const note = /ENOENT/.test(msg) ? 'Install the GitHub CLI (gh) to see pull requests.'
      : /auth|login/i.test(msg) ? 'Sign in with `gh auth login` to see pull requests.'
      : /remote|repository/i.test(msg) ? 'This project has no GitHub remote.'
      : 'Pull requests could not be read.';
    return { prs: null, note };
  }
}

export async function careScan(rootIn: unknown): Promise<CareScan> {
  const root = await repoRoot(rootIn);
  const base = await baseBranch(root);
  const list = parseList(await git(root, 'worktree', 'list', '--porcelain'));
  // git lists the main checkout first; the open folder may itself be a linked worktree.
  const mainPath = list[0]?.path ?? root;
  const [worktrees, pr] = await Promise.all([Promise.all(list.map((w) => worktree(root, base, w, mainPath))), prs(root)]);
  return { root: mainPath, base, worktrees, prs: pr.prs, prNote: pr.note, at: new Date().toISOString() };
}

/** Sizes are separate from the scan: `du` over many node_modules folders takes seconds. */
export async function careStorage(rootIn: unknown): Promise<CareHeavy[]> {
  const root = await repoRoot(rootIn);
  const list = parseList(await git(root, 'worktree', 'list', '--porcelain'));
  const found = list.flatMap((w) => HEAVY.map((kind) => ({ path: join(w.path, kind), kind, worktree: w.path }))).filter((h) => existsSync(h.path));
  // ponytail: one du per folder, all at once; a queue if this ever hits hundreds of worktrees.
  const sized = await Promise.all(found.map(async (h) => {
    const out = await quiet(run('du', ['-sk', h.path], root, 60_000), '0');
    return { ...h, kb: Number.parseInt(out, 10) || 0 };
  }));
  return sized.filter((h) => h.kb > 0).sort((a, b) => b.kb - a.kb);
}

const isAncestor = (root: string, commit: string, ref: string) => quiet(git(root, 'merge-base', '--is-ancestor', commit, ref).then(() => true), false);

/** Its work is already on one of these refs. Only for a worktree with a branch: that branch stays when the folder goes. */
async function landedIn(root: string, w: { head: string; branch: string | null }, refs: readonly string[]): Promise<boolean> {
  if (w.branch && w.head) for (const ref of refs) if (await isAncestor(root, w.head, ref)) return true;
  return false;
}

/** The action checks again here, never trusting what the page showed: a path must be a listed, clean, merged worktree. */
export async function careRemoveWorktree(rootIn: unknown, path: unknown, confirm: (message: string, detail: string) => Promise<boolean>, landed: readonly string[] = []): Promise<{ ok: boolean; reason?: string }> {
  const root = await repoRoot(rootIn);
  const base = await baseBranch(root);
  const list = parseList(await git(root, 'worktree', 'list', '--porcelain'));
  const w = list.find((x) => x.path === path);
  if (!w || w.path === root || w.path === list[0]?.path) return { ok: false, reason: 'That is not a removable worktree of this project.' };
  const info = await worktree(root, base, w, list[0]?.path ?? root);
  if (!info.merged && !(await landedIn(root, w, landed))) return { ok: false, reason: `Its branch is not merged into ${base}. Merge or delete it in git first.` };
  if (info.staged + info.unstaged + info.untracked > 0) return { ok: false, reason: 'It has unsaved changes. Commit or discard them first.' };
  if (!(await confirm(`Remove the worktree ${basename(w.path)}?`, `${w.path}\nBranch ${w.branch ?? 'detached'} is merged into ${base} and has no changes. The branch itself stays.`))) return { ok: false };
  await git(root, 'worktree', 'remove', w.path);
  return { ok: true };
}

export async function careTrash(rootIn: unknown, path: unknown, confirm: (message: string, detail: string) => Promise<boolean>, trash: (p: string) => Promise<void>): Promise<{ ok: boolean; reason?: string }> {
  const root = await repoRoot(rootIn);
  const trees = parseList(await git(root, 'worktree', 'list', '--porcelain')).map((w) => w.path);
  const p = typeof path === 'string' ? path : '';
  const tree = trees.find((t) => HEAVY.some((k) => join(t, k) === p));
  if (!tree || !existsSync(p) || relative(tree, realpathSync(p)).startsWith('..')) return { ok: false, reason: 'Only build and dependency folders inside this project can be moved to the Trash.' };
  if (!(await confirm(`Move ${relative(root, p) || basename(p)} to the Trash?`, `${p}\nIt is rebuilt by your next install or build. You can put it back from the Trash.`))) return { ok: false };
  await trash(p);
  return { ok: true };
}

/* ---------------- Tidy: the optional clean-up after a night ---------------- */

/** Folders some running program is working in: an agent session's worktree looks clean and merged until it writes something. */
async function workingFolders(): Promise<string[]> {
  // Without this answer nothing can be called unused, so a failure stops the tidy instead of guessing.
  const out = await run('/usr/sbin/lsof', ['-a', '-u', String(process.getuid?.() ?? ''), '-d', 'cwd', '-Fn'], '/', 30_000)
    .catch((e: { stdout?: string }) => { if (e.stdout) return e.stdout; throw new Error('Could not tell which folders are in use, so nothing was cleaned up.'); });
  return out.split('\n').filter((l) => l.startsWith('n/')).map((l) => l.slice(1));
}
const within = (dir: string, p: string) => p === dir || p.startsWith(`${dir}/`);

/** Files git ignores that no build makes again (.env and the like): `git worktree remove` would delete them for good. */
async function keepsakes(dir: string): Promise<boolean> {
  const out = await git(dir, 'ls-files', '--others', '--ignored', '--exclude-standard', '--directory');
  return out.split('\n').map((l) => l.replace(/\/$/, '')).filter(Boolean).some((p) => !p.split('/').some((part) => HEAVY.includes(part) || part === '.DS_Store'));
}

export interface TidyPlan {
  readonly root: string;
  readonly worktrees: readonly string[];
  readonly folders: readonly CareHeavy[];
  /** Left alone because a program is working in them. */
  readonly inUse: number;
  /** Finished, but holding files git ignores that no build makes again. */
  readonly kept: readonly string[];
  readonly sweep: SweepPlan | null;
}
interface SweepPlan {
  /** The commit that holds every joined session, already built but on no branch until the owner says yes. */
  readonly join: { readonly branch: string; readonly tip: string; readonly old: string; readonly sessions: readonly string[] } | null;
  /** Where a session's work may already be, besides the base branch. */
  readonly landed: readonly string[];
  readonly conflicts: readonly string[];
  readonly unsaved: readonly string[];
}
export interface TidyDone {
  readonly removed: number; readonly trashed: number; readonly kb: number; readonly inUse: number; readonly declined?: boolean;
  /** Auto sweep only: sessions joined on `branch`, and those left because they conflict or have unsaved changes. */
  readonly joined?: number; readonly branch?: string; readonly conflicts?: number; readonly unsaved?: number; readonly kept?: number;
}

const JOINED = 'combined-sessions';

/** `tip` with `commit` merged in, or null when they conflict. Writes objects only: no branch, index or checkout changes. */
async function joinCommit(root: string, tip: string, commit: string, name: string): Promise<string | null> {
  if (await isAncestor(root, commit, tip)) return tip;
  if (await isAncestor(root, tip, commit)) return commit;
  try {
    const tree = (await git(root, 'merge-tree', '--write-tree', tip, commit)).split('\n')[0]!.trim();
    return (await git(root, 'commit-tree', tree, '-p', tip, '-p', commit, '-m', `Merge ${name} into ${JOINED}`)).trim();
  } catch { return null; }
}

/** Builds the joined branch on top of the open checkout's commit, so no session is ever merged into a branch someone uses. */
async function planSweep(root: string, trees: readonly CareWorktree[], idle: readonly CareWorktree[]): Promise<SweepPlan> {
  const existing = (await git(root, 'for-each-ref', '--format=%(refname:short) %(objectname)', `refs/heads/${JOINED}`, `refs/heads/${JOINED}-*`))
    .split('\n').filter(Boolean).map((l) => l.split(' ') as [string, string]);
  const landed = ['HEAD', ...existing.map(([name]) => name)];
  const dirty = (w: CareWorktree) => w.staged + w.unstaged + w.untracked > 0;
  const open: CareWorktree[] = [];
  for (const w of idle) if (w.branch && !w.merged && !dirty(w) && !(await landedIn(root, w, landed))) open.push(w);
  const unsaved = idle.filter(dirty).map((w) => w.branch ?? w.path);
  if (!open.length) return { join: null, landed, conflicts: [], unsaved };

  const head = (await git(root, 'rev-parse', 'HEAD')).trim();
  let branch = '', old = '', tip = '';
  for (let n = 1; !tip; n++) {
    branch = n === 1 ? JOINED : `${JOINED}-${n}`;
    if (trees.some((w) => w.branch === branch)) continue; // Moving a checked-out branch would upset that checkout.
    old = existing.find(([name]) => name === branch)?.[1] ?? '';
    tip = old ? (await joinCommit(root, old, head, 'the open branch')) ?? '' : head;
  }
  const sessions: string[] = [], conflicts: string[] = [];
  for (const w of open.sort((a, b) => Date.parse(a.lastCommit ?? '') - Date.parse(b.lastCommit ?? ''))) {
    const next = await joinCommit(root, tip, w.head, w.branch!);
    if (next) { tip = next; sessions.push(w.branch!); } else conflicts.push(w.branch!);
  }
  return { join: sessions.length ? { branch, tip, old, sessions } : null, landed, conflicts, unsaved };
}

/**
 * What can go: merged, clean worktrees nobody works in, and the build folders of the other idle worktrees. Never the
 * main checkout: its build folders are the ones in use, by the owner and by SkimpCode itself.
 */
export async function careTidyPlan(rootIn: unknown, folders = workingFolders, join = false): Promise<TidyPlan> {
  const [scan, heavy, busy] = await Promise.all([careScan(rootIn), careStorage(rootIn), folders()]);
  const linked = scan.worktrees.filter((w) => !w.main && existsSync(w.path));
  const idle = linked.filter((w) => { const real = realpathSync(w.path); return !busy.some((p) => within(w.path, p) || within(real, p)); });
  const sweep = join ? await planSweep(scan.root, scan.worktrees, idle) : null;
  const refs = sweep ? [...sweep.landed, ...(sweep.join ? [sweep.join.tip] : [])] : [];
  const finished = await Promise.all(idle.map(async (w) => w.merged || await landedIn(scan.root, w, refs)));
  const clean = idle.filter((w, i) => finished[i] && w.staged + w.unstaged + w.untracked === 0);
  const removable = (await Promise.all(clean.map(async (w) => ((await quiet(keepsakes(w.path), true)) ? null : w.path)))).filter((p): p is string => p !== null);
  return {
    root: scan.root, sweep, worktrees: removable, kept: clean.filter((w) => !removable.includes(w.path)).map((w) => w.branch ?? w.path), inUse: linked.length - idle.length,
    folders: heavy.filter((h) => idle.some((w) => w.path === h.worktree) && !removable.includes(h.worktree)),
  };
}

const sizeText = (kb: number) => (kb >= 1024 * 1024 ? `${(kb / 1024 / 1024).toFixed(1)} GB` : `${Math.max(1, Math.round(kb / 1024))} MB`);
const some = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Asks once for everything, then does each through the single actions above, which check it all again. */
export async function careTidy(
  rootIn: unknown, confirm: (message: string, detail: string) => Promise<boolean>, trash: (p: string) => Promise<void>, folders = workingFolders, join = false,
): Promise<TidyDone> {
  const plan = await careTidyPlan(rootIn, folders, join);
  const nothing = { removed: 0, trashed: 0, kb: 0, inUse: plan.inUse, ...(plan.sweep ? { joined: 0, conflicts: plan.sweep.conflicts.length, unsaved: plan.sweep.unsaved.length, kept: plan.kept.length } : {}) };
  const joining = plan.sweep?.join ?? null;
  if (!joining && !plan.worktrees.length && !plan.folders.length) return nothing;
  const kb = plan.folders.reduce((sum, h) => sum + h.kb, 0);
  const lines = [
    ...(joining?.sessions ?? []).map((name) => `Join session  ${name}`),
    ...plan.worktrees.map((p) => `Remove worktree  ${relative(plan.root, p)}`),
    ...plan.folders.map((h) => `Move to Trash  ${relative(plan.root, h.path)}  (${sizeText(h.kb)})`),
  ];
  const detail = [
    ...lines.slice(0, 14), ...(lines.length > 14 ? [`and ${lines.length - 14} more`] : []), '',
    ...(joining ? [`Sessions are joined on the branch ${joining.branch}. Your open branch does not change, and each session keeps its own branch.`] : []),
    'Worktrees: merged, no changes, not in use. Their branches stay. Build folders are made again by your next build.',
    ...(plan.inUse ? [`${some(plan.inUse, 'worktree')} left alone because something is working there.`] : []),
    ...(plan.sweep?.conflicts.length ? [`Left for you to merge: ${plan.sweep.conflicts.join(', ')}.`] : []),
    ...(plan.sweep?.unsaved.length ? [`Left because of unsaved changes: ${plan.sweep.unsaved.join(', ')}.`] : []),
    ...(plan.sweep && plan.kept.length ? [`Kept because of files git does not track: ${plan.kept.join(', ')}.`] : []),
  ].join('\n');
  const what = [plan.worktrees.length && some(plan.worktrees.length, 'finished worktree'), plan.folders.length && `${some(plan.folders.length, 'build folder')} (${sizeText(kb)})`].filter(Boolean).join(' and ');
  const steps = [
    joining && `join ${some(joining.sessions.length, 'session')}`,
    plan.worktrees.length && `remove ${some(plan.worktrees.length, 'finished worktree')}`,
    plan.folders.length && `move ${some(plan.folders.length, 'build folder')} to the Trash (${sizeText(kb)})`,
  ].filter(Boolean).join(', ');
  if (!(await confirm(plan.sweep ? `Auto sweep: ${steps}?` : `Clean up ${what}?`, detail))) return { ...nothing, declined: true };
  // First, so no worktree goes before its work is on the branch. Refused if that branch moved while the question was open.
  if (joining) await git(plan.root, 'update-ref', '-m', 'housekeeping: join sessions', `refs/heads/${joining.branch}`, joining.tip, joining.old);
  const landed = plan.sweep ? [...plan.sweep.landed, ...(joining ? [joining.branch] : [])] : [];
  // Someone may have started working in one while the question was open.
  const busy = await folders();
  const free = (dir: string) => !busy.some((p) => within(dir, p) || within(quietReal(dir), p));
  let removed = 0, trashed = 0, freed = 0;
  for (const p of plan.worktrees) if (free(p) && (await quiet(careRemoveWorktree(plan.root, p, async () => true, landed), { ok: false })).ok) removed++;
  for (const h of plan.folders) if (free(h.worktree) && (await quiet(careTrash(plan.root, h.path, async () => true, trash), { ok: false })).ok) { trashed++; freed += h.kb; }
  return { ...nothing, removed, trashed, kb: freed, ...(joining ? { joined: joining.sessions.length, branch: joining.branch } : {}) };
}
const quietReal = (p: string) => { try { return realpathSync(p); } catch { return p; } };

/** The result in one spoken sentence. */
export function tidyLine(d: TidyDone): string {
  if (d.declined) return 'Okay, I left everything as it is.';
  const did = [d.joined && `joined ${some(d.joined, 'session')} on the branch ${d.branch}`, d.removed && `removed ${some(d.removed, 'finished worktree')}`, d.trashed && `moved ${some(d.trashed, 'build folder')} to the Trash, ${sizeText(d.kb)} in all`].filter((x): x is string => Boolean(x));
  const left = d.inUse ? ` ${some(d.inUse, 'worktree')} ${d.inUse === 1 ? 'is' : 'are'} in use, so I left ${d.inUse === 1 ? 'it' : 'them'} alone.` : '';
  const kept = [
    d.conflicts && ` ${some(d.conflicts, 'session')} ${d.conflicts === 1 ? 'needs' : 'need'} a merge by hand.`,
    d.unsaved && ` ${some(d.unsaved, 'session')} ${d.unsaved === 1 ? 'has' : 'have'} unsaved changes, so I left ${d.unsaved === 1 ? 'it' : 'them'} alone.`,
    d.kept && ` ${some(d.kept, 'worktree')} ${d.kept === 1 ? 'has' : 'have'} files git does not track, so I kept ${d.kept === 1 ? 'it' : 'them'}.`,
  ].filter(Boolean).join('');
  const text = did.length > 2 ? `${did.slice(0, -1).join(', ')}, and ${did.at(-1)}` : did.join(' and ');
  return text ? `I ${text}.${left}${kept}` : `Nothing to clean up in this project.${left}${kept}`;
}
