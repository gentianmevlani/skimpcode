/**
 * Scope locks and test-tampering protection for agent turns.
 *
 * Native agents (Claude Code, Codex) write straight to disk, so the guard works from the outside: before a turn
 * it records the whole working tree as a git tree object (through a temporary index, so the user's index and
 * files are never touched); after the turn it diffs against that tree, restores what the conversation's locks
 * forbid, and flags test changes that weaken the suite.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';

/** Test files by the usual conventions (JS/TS, Python, Go, Ruby, Java/Kotlin, snapshots). */
export const TEST_FILE =
  /(^|\/)(__tests__|__snapshots__|tests?|spec)\/|\.(test|spec)\.[cm]?[jt]sx?$|_(test|spec)\.(go|py|rb)$|(^|\/)test_[^/]*\.py$|(Test|Tests|Spec)\.(java|kt)$|\.snap$/i;

const SKIP = /\.(skip|only)\s*\(|\bx(it|describe|test)\s*\(|@pytest\.mark\.(skip|xfail)|\bt\.Skip(Now|f)?\s*\(|@(Disabled|Ignore)\b|\bpending\s*\(/g;
const ASSERT = /\bexpect\s*\(|\bassert\w*\s*[(.]|\bassert\s|\.should\b|\bt\.(Error|Errorf|Fatal|Fatalf)\s*\(|\brefute\w*\b/g;
const count = (text, re) => (String(text || '').match(re) || []).length;

const run = promisify(execFile);
/** What git sets for its hooks. Passed on, it points every git command at that repository, whatever folder it runs in. */
const HOOK_ENV = Object.fromEntries(['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR', 'GIT_PREFIX'].map((name) => [name, undefined]));

// Async: this runs in the app's main process around every turn and must not block it.
export async function git(root, args, env, options) {
  const { stdout } = await run('git', args, {
    cwd: root,
    env: { ...process.env, ...HOOK_ENV, ...env },
    maxBuffer: 256 * 1024 * 1024,
    timeout: 30_000,
    ...options,
    encoding: 'buffer',
  });
  return stdout;
}

/** The working tree, ignored files excepted, as a git tree id; null outside a git repository. */
export async function snapshotTree(root) {
  let tmp = null;
  try {
    const gitDir = (await git(root, ['rev-parse', '--absolute-git-dir'])).toString().trim();
    tmp = mkdtempSync(join(tmpdir(), 'islx-guard-'));
    const index = join(tmp, 'index');
    // Seeding from the real index lets git skip re-hashing files whose stat has not changed.
    const real = join(gitDir, 'index');
    if (existsSync(real)) {
      copyFileSync(real, index);
      // Keep the original's timestamp: git re-hashes entries written in the same second as the index ("racy"
      // entries) only if it can tell, and a fresh copy's mtime hides them, so a quick same-size edit would be missed.
      const { atime, mtime } = statSync(real);
      utimesSync(index, atime, mtime);
    }
    const env = { GIT_INDEX_FILE: index };
    await git(root, ['add', '-A', '--', '.'], env);
    return (await git(root, ['write-tree'], env)).toString().trim() || null;
  } catch {
    return null;
  } finally {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }
}

/** Files added (A), modified (M) or deleted (D) since `tree`. */
export async function changedSince(root, tree) {
  return diffTrees(root, tree, await snapshotTree(root));
}

/** Files added (A), modified (M) or deleted (D) between two snapshots. */
export async function diffTrees(root, tree, now) {
  if (!tree || !now || now === tree) return [];
  const out = (await git(root, ['diff-tree', '-r', '--no-renames', '--name-status', '-z', tree, now])).toString();
  const parts = out.split('\0').filter(Boolean);
  const changes = [];
  for (let i = 0; i + 1 < parts.length; i += 2) changes.push({ status: parts[i][0], path: parts[i + 1] });
  return changes;
}

export const blob = (root, tree, path) => git(root, ['cat-file', 'blob', `${tree}:${path}`]);

function contained(root, rel) {
  const abs = resolve(root, rel);
  if (!abs.startsWith(resolve(root) + sep)) throw new Error(`Path escapes the workspace: ${rel}`);
  return abs;
}

/** Puts files back as they were in `tree`: added files are removed, others get their old content. */
export async function restore(root, tree, changes) {
  for (const c of changes) {
    const abs = contained(root, c.path);
    if (c.status === 'A') rmSync(abs, { force: true });
    else {
      mkdirSync(dirname(abs), { recursive: true });
      // ponytail: content only; a changed file mode is not restored.
      writeFileSync(abs, await blob(root, tree, c.path));
    }
  }
}

/** Locks as stored on a conversation, cleaned: folders or files (workspace-relative) and the test lock. */
export function normalizeLocks(raw) {
  const scope = Array.isArray(raw?.scope)
    ? [...new Set(raw.scope
        .filter((s) => typeof s === 'string')
        .map((s) => s.trim().replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, ''))
        .filter((s) => s && !s.startsWith('/') && !s.split('/').includes('..')))].slice(0, 50)
    : [];
  return { scope, protectTests: raw?.protectTests === true };
}

export const hasLocks = (locks) => locks.scope.length > 0 || locks.protectTests;

export const inScope = (path, scope) => scope.some((s) => path === s || path.startsWith(`${s}/`));

/** Why a change breaks the locks, or null. New test files are fine: adding tests never weakens the suite. */
export function lockReason(change, locks) {
  if (locks.protectTests && change.status !== 'A' && TEST_FILE.test(change.path)) return 'test-file';
  if (locks.scope.length && !inScope(change.path, locks.scope)) return 'outside-scope';
  return null;
}

/**
 * Whether git has the file, or its last commit did (it is no longer listed after `git rm` or a commit that deletes it).
 * Files git never tracked are scratch, whatever folder they are in: a snapshot has them too.
 */
async function wasTracked(root, path) {
  const spec = ['--', `:(top,literal)${path}`];
  try {
    return (await git(root, ['ls-files', ...spec])).length > 0 || (await git(root, ['log', '-1', '--format=%H', 'HEAD', ...spec])).length > 0;
  } catch {
    return false; // No commits yet, for one. Without proof there is nothing to accuse anyone of.
  }
}

/** Signs a test was weakened: skips added, assertions removed, or a file git tracked deleted. */
export async function tamperSignals(root, tree, changes) {
  const signals = [];
  for (const c of changes) {
    if (!c.path?.trim() || c.status === 'A' || !TEST_FILE.test(c.path) || c.path.endsWith('.snap')) continue;
    if (c.status === 'D') {
      if (await wasTracked(root, c.path)) signals.push({ path: c.path, kind: 'deleted', detail: 'Test file deleted' });
      continue;
    }
    let before = '';
    let after = '';
    try {
      before = (await blob(root, tree, c.path)).toString('utf8');
      after = readFileSync(contained(root, c.path), 'utf8');
    } catch {
      continue;
    }
    const skips = count(after, SKIP) - count(before, SKIP);
    const asserts = count(before, ASSERT) - count(after, ASSERT);
    if (skips > 0) signals.push({ path: c.path, kind: 'skip-added', detail: `${skips} skip/only marker${skips === 1 ? '' : 's'} added` });
    if (asserts > 0) signals.push({ path: c.path, kind: 'assertions-removed', detail: `${asserts} assertion${asserts === 1 ? '' : 's'} removed` });
  }
  return signals;
}

/** What the agent is told before it starts, so it works inside the locks instead of having work undone. */
export function lockNote(locks) {
  const lines = [];
  if (locks.scope.length) lines.push(`Only create, edit or delete files under: ${locks.scope.join(', ')}. Changes anywhere else are reverted after your turn.`);
  if (locks.protectTests) lines.push('Do not edit or delete existing test files (you may add new ones). If a test fails, fix the code, not the test; changes to existing tests are reverted after your turn.');
  return lines.length ? `[Scope lock set by the user]\n${lines.join('\n')}` : '';
}

const touchedBy = (path, toolCalls) =>
  (toolCalls || []).some((t) => typeof t?.target === 'string' && t.target && (t.target === path || t.target.endsWith(`/${path}`) || t.target.includes(path)));

/** Tools that cannot change a file, by the names Claude Code, Codex and Agent SKIM1.0 give them. A shell is not one of them. */
const READS = /^(?:read(?:_?file)?|notebookread|view|glob|grep|ls|list_dir|search|web_?search|web_?fetch|todowrite|update_plan|symbol_lookup|git_inspect|islx_(?:resolve|status|state_query|reflexes_status|compounding_report)|skimmer · local ast)$/i;
/** Entries that are no tool: they do not say what the agent did. */
const STEPS = /^(?:thought|handoff|skimmer(?: · (?:scout|files))?)$/i;

/** Whether the turn used tools, and only ones that read. Without any on record it may still have changed files. */
function onlyRead(toolCalls) {
  const tools = (toolCalls || []).map((t) => t?.name ?? '').filter((name) => !STEPS.test(name));
  return tools.length > 0 && tools.every((name) => READS.test(name));
}

/**
 * After a turn: restores changes the locks forbid and reports test tampering. When another turn ran at the same
 * time, only files this turn's own tools named are reverted; the rest may be the other agent's and are reported.
 * A turn that only read did not weaken a test, whoever changed files meanwhile.
 * Returns null when there is nothing to report.
 */
export async function enforceLocks(root, tree, rawLocks, { overlapped = false, toolCalls = [], afterTree = undefined } = {}) {
  if (!tree) return null;
  const locks = normalizeLocks(rawLocks);
  let changes;
  try {
    changes = afterTree !== undefined ? await diffTrees(root, tree, afterTree) : await changedSince(root, tree);
  } catch {
    return null;
  }
  if (!changes.length) return null;
  const blocked = changes.map((c) => ({ ...c, reason: lockReason(c, locks) })).filter((c) => c.reason);
  const revert = overlapped ? blocked.filter((c) => touchedBy(c.path, toolCalls)) : blocked;
  const unsure = blocked.filter((c) => !revert.includes(c));
  const reverted = [];
  const failed = [];
  for (const c of revert) {
    try {
      await restore(root, tree, [c]);
      reverted.push({ path: c.path, status: c.status, reason: c.reason });
    } catch (err) {
      failed.push({ path: c.path, status: c.status, reason: c.reason, error: String(err?.message || err) });
    }
  }
  const kept = changes.filter((c) => !reverted.some((r) => r.path === c.path));
  const own = overlapped ? kept.filter((c) => touchedBy(c.path, toolCalls)) : kept;
  const signals = onlyRead(toolCalls) ? [] : await tamperSignals(root, tree, own);
  if (!reverted.length && !failed.length && !unsure.length && !signals.length) return null;
  return {
    locks,
    reverted,
    failed,
    notReverted: unsure.map((c) => ({ path: c.path, status: c.status, reason: c.reason })),
    signals,
  };
}
