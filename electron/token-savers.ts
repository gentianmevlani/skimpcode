// Token savers SkimpCode applies to Claude Code turns without the user doing anything. Each one is measured in
// benchmarks/token-savings before it is turned on: one that costs pass rate stays off.
import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Steers the agent toward what it needs: search before reading, test after each edit, quiet test output. */
export const SAVINGS_GUIDE = [
  'Working efficiently:',
  '- Find code with Grep or Glob before reading it, and read only the part of a large file you need (offset and limit). Open a whole file whenever you need it.',
  '- After each edit, run the tests that cover it. If a step fails the same way twice, change approach instead of repeating it.',
  '- Run tests and builds with quiet output that still shows every failure in full, for example `vitest run --reporter=dot`, `pytest -q`, `node --test --test-reporter=dot`, `go test ./...`.',
].join('\n');

/** A Haiku helper the main model asks where things are, so the big model reads less. */
const SCOUT = {
  description: 'Finds where things are in the codebase. Use it before reading files yourself.',
  prompt:
    'Locate the code relevant to the question. Reply with file paths, line numbers and the few lines that matter. ' +
    'Do not edit anything. Keep the reply short.',
  model: 'haiku',
};
export const SCOUT_NOTE = 'Before reading files yourself, ask the scout agent where the relevant code is.';

/**
 * Writes one hard file in a fresh context, so repo search, tool output and earlier attempts don't dilute it.
 * The main agent hands over the path, the task and the signatures the file must keep or call.
 */
const CRAFT = {
  description:
    'Writes one hard, self-contained file (parser, state machine, async or concurrency logic, algorithm) in a clean context. ' +
    'Give it the file path, the task, and the exact signatures it must keep or call.',
  prompt:
    'You write one file. Read only that file and the signatures you were given; open another file only to settle a compile error. ' +
    'Keep every exported signature unless told otherwise. Cover edge cases. ' +
    'Then run the typecheck or the tests that cover this file and fix what fails. ' +
    'Reply with what changed and the check result, nothing else.',
  model: 'opus',
};
export const CRAFT_NOTE =
  'For a hard, self-contained file (parser, state machine, async or concurrency logic, algorithm), hand it to the craft agent ' +
  'with the file path, the task and the exact signatures it must keep or call. Write wiring, config and plumbing yourself.';

/** The --agents JSON for the helper agents that are on, or '' when none are. benchmarks/token-savings passes its own set. */
export function saverAgents(savers: Partial<typeof SAVERS> = SAVERS): string {
  const on = { ...(savers.scout ? { scout: SCOUT } : {}), ...(savers.craft ? { craft: CRAFT } : {}) };
  return Object.keys(on).length ? JSON.stringify(on) : '';
}

const CODE_FILE = /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|rb|php|swift|cs)$/;
const outlines = new Map<string, string>();
const outlinesInFlight = new Map<string, Promise<string>>();

const execGit = (root: string, args: readonly string[], maxBuffer?: number): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile('git', [...args], { cwd: root, encoding: 'utf8', maxBuffer }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });

function formatOutlineLine(f: string, text: string): string {
  const names = [...text.matchAll(/^export (?:default )?(?:async )?(?:function|class|const|interface|type) (\w+)/gm)].map((m) => m[1]);
  return `- ${f} (${text.split('\n').length} lines)${names.length ? `: ${names.slice(0, 12).join(', ')}` : ''}`;
}

export async function repoOutlineAsync(root: string, maxFiles = 300): Promise<string> {
  let head = '';
  try {
    head = (await execGit(root, ['rev-parse', 'HEAD'])).trim();
  } catch {
    return '';
  }
  const key = `${root}@${head}`;
  const cached = outlines.get(key);
  if (cached !== undefined) return cached;
  const pending = outlinesInFlight.get(key);
  if (pending) return pending;
  const task = (async () => {
    let files: string[] = [];
    try {
      files = (await execGit(root, ['ls-files'], 64 << 20)).split('\n').filter((f) => CODE_FILE.test(f));
    } catch {
      return '';
    }
    const slice = files.slice(0, maxFiles);
    const lines: (string | null)[] = new Array(slice.length).fill(null);
    const concurrency = 24;
    let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(concurrency, slice.length) }, async () => {
      while (cursor < slice.length) {
        const idx = cursor++;
        const f = slice[idx]!;
        try {
          lines[idx] = formatOutlineLine(f, await readFile(join(root, f), 'utf8'));
        } catch {
          lines[idx] = null;
        }
      }
    }));
    const out = files.length
      ? `Repository outline${files.length > maxFiles ? ` (first ${maxFiles} of ${files.length} code files)` : ''}:\n${lines.filter(Boolean).join('\n')}`
      : '';
    outlines.set(key, out);
    return out;
  })().finally(() => {
    if (outlinesInFlight.get(key) === task) outlinesInFlight.delete(key);
  });
  outlinesInFlight.set(key, task);
  return task;
}

/**
 * A short map of the repository: each code file, its size and what it exports. Same text for the same commit,
 * so it stays in the prompt cache. Capped so a big repository doesn't cost more than it saves.
 */
export function repoOutline(root: string, maxFiles = 300): string {
  let head = '';
  try {
    head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
  const key = `${root}@${head}`;
  const cached = outlines.get(key);
  if (cached !== undefined) return cached;
  let files: string[] = [];
  try {
    files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }).split('\n').filter((f) => CODE_FILE.test(f));
  } catch {
    return '';
  }
  const lines = files.slice(0, maxFiles).map((f) => {
    let text = '';
    try {
      text = readFileSync(join(root, f), 'utf8');
    } catch {
      return null;
    }
    const names = [...text.matchAll(/^export (?:default )?(?:async )?(?:function|class|const|interface|type) (\w+)/gm)].map((m) => m[1]);
    return `- ${f} (${text.split('\n').length} lines)${names.length ? `: ${names.slice(0, 12).join(', ')}` : ''}`;
  });
  const out = files.length
    ? `Repository outline${files.length > maxFiles ? ` (first ${maxFiles} of ${files.length} code files)` : ''}:\n${lines.filter(Boolean).join('\n')}`
    : '';
  outlines.set(key, out);
  return out;
}

/**
 * Which savers are on. One turns on only when benchmarks/token-savings shows it passes every task Auto alone
 * passes, costs less than Auto alone, and is at most 20% slower.
 */
export const SAVERS = {
  guide: true,
  scout: true,
  outline: true,
  // Off until benchmarks/token-savings shows the clean-context writer meets the bar above.
  craft: false,
};
