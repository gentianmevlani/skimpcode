// Fix memory: remembers code fixes that passed their tests, so the same task later can be recalled and applied at
// 0 model tokens instead of being solved again.
//
// record: ISLX reads the workspace's change itself (git, against HEAD, new files included) and runs the test command;
//   only a non-empty change whose tests pass is saved. The agent's word is never the evidence.
// recall: saved fixes whose task text matches, best first.
// apply: `git apply` a saved fix to the workspace (refused if it does not apply cleanly). Run the tests after.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FILE = 'fix-memory.jsonl';
const MIN_SCORE = 0.5;
const STOP = new Set(['the', 'and', 'for', 'that', 'this', 'with', 'from', 'when', 'into', 'are', 'not', 'but', 'its',
  'was', 'should', 'make', 'fix', 'bug', 'code', 'test', 'tests', 'pass', 'passes']);

export const words = (s) => new Set(String(s).toLowerCase().match(/[a-z0-9_]{3,}/g)?.filter((w) => !STOP.has(w)) || []);

export function similarity(a, b) {
  const A = words(a);
  const B = words(b);
  if (!A.size || !B.size) return 0;
  let both = 0;
  for (const w of A) if (B.has(w)) both++;
  return both / (A.size + B.size - both);
}

const git = (cwd, args, env = {}) =>
  execFileSync('git', args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8', maxBuffer: 16 << 20 });

/** The workspace's change against HEAD, untracked files included, without touching the real index. */
export function workspaceDiff(root) {
  const dir = mkdtempSync(join(tmpdir(), 'islx-fix-'));
  const env = { GIT_INDEX_FILE: join(dir, 'index') };
  try {
    git(root, ['read-tree', 'HEAD'], env);
    git(root, ['add', '-A'], env);
    return git(root, ['diff', '--cached', '--binary', 'HEAD'], env);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Tests run without a shell: node <args> or npm test only, so a recorded command cannot be arbitrary.
function checkTestCommand(cmd) {
  if (!Array.isArray(cmd) || !cmd.length || !cmd.every((a) => typeof a === 'string')) return 'testCommand must be an argv array, e.g. ["npm","test"].';
  if (cmd[0] === 'npm' && cmd.length === 2 && cmd[1] === 'test') return null;
  if (cmd[0] === 'node') return null;
  return 'testCommand must start with "node" or be ["npm","test"].';
}

// A test runner inherited from a parent `node --test` reports to that parent and exits 0 whatever happens.
function testEnv() {
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  return env;
}

export function readFixes(stateDir) {
  const p = join(stateDir, FILE);
  if (!existsSync(p)) return [];
  const byTask = new Map();
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const f = JSON.parse(line);
      byTask.set(f.task, f); // a later record of the same task replaces the earlier one
    } catch {}
  }
  return [...byTask.values()];
}

export function recordFix({ stateDir, workspaceRoot, task, testCommand }) {
  if (!String(task || '').trim()) return { ok: false, code: 'TASK_REQUIRED', reason: 'task is required.' };
  const bad = checkTestCommand(testCommand);
  if (bad) return { ok: false, code: 'BAD_TEST_COMMAND', reason: bad };
  let diff;
  try {
    diff = workspaceDiff(workspaceRoot);
  } catch (e) {
    return { ok: false, code: 'NO_GIT', reason: `cannot read the change with git: ${String(e.message).split('\n')[0]}` };
  }
  if (!diff.trim()) return { ok: false, code: 'NO_CHANGE', reason: 'the workspace has no change against HEAD.' };
  try {
    execFileSync(testCommand[0], testCommand.slice(1), { cwd: workspaceRoot, stdio: 'pipe', timeout: 120_000, env: testEnv() });
  } catch (e) {
    const out = `${e.stdout || ''}${e.stderr || ''}`.slice(-400);
    return { ok: false, code: 'TESTS_FAILED', reason: `tests did not pass; nothing saved. ${out}` };
  }
  const files = [...diff.matchAll(/^diff --git a\/(\S+)/gm)].map((m) => m[1]);
  const fix = {
    id: createHash('sha256').update(diff).digest('hex').slice(0, 12),
    task: String(task).trim(),
    files,
    testCommand,
    diff,
    verifiedAt: new Date().toISOString(),
  };
  mkdirSync(stateDir, { recursive: true });
  appendFileSync(join(stateDir, FILE), `${JSON.stringify(fix)}\n`);
  return { ok: true, code: 'FIX_SAVED', id: fix.id, files };
}

export function recallFixes({ stateDir, task, limit = 3 }) {
  const matches = readFixes(stateDir)
    .map((f) => ({ ...f, score: Number(similarity(task, f.task).toFixed(3)) }))
    .filter((f) => f.score >= MIN_SCORE)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
  return { ok: true, code: matches.length ? 'FIXES_FOUND' : 'NO_MATCH', matches };
}

export function applyFix({ stateDir, workspaceRoot, id }) {
  const fix = readFixes(stateDir).find((f) => f.id === id);
  if (!fix) return { ok: false, code: 'UNKNOWN_FIX', reason: `no saved fix ${id}.` };
  const apply = (args) => execFileSync('git', ['apply', ...args, '-'], { cwd: workspaceRoot, input: fix.diff, stdio: 'pipe' });
  try {
    apply(['--check']);
  } catch (e) {
    return { ok: false, code: 'DOES_NOT_APPLY', reason: String(e.stderr || e.message).slice(0, 400) };
  }
  apply([]);
  return { ok: true, code: 'FIX_APPLIED', id, files: fix.files, testCommand: fix.testCommand };
}
