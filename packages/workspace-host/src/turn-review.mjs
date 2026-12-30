/**
 * Intent-ordered review of what one agent turn changed, for any agent.
 *
 * The scope guard snapshots the working tree before a turn (scope-guard.mjs); a second snapshot after it gives the
 * turn's exact change set, even for agents that write straight to disk. This module orders that change set the way
 * a reviewer should read it:
 *   1. Interface: contracts other code depends on (exported declarations, types, schemas, migrations, manifests).
 *   2. Implementation.
 *   3. Tests.
 *   4. Docs and everything else.
 * and groups files that import one another, dependencies first, so each group reads as one cause and its effects.
 */
import { createHash } from 'node:crypto';
import { dirname, join, normalize } from 'node:path';
import { blob, diffTrees, snapshotTree, TEST_FILE } from './scope-guard.mjs';
import { computeStructuredFileDiff } from './transactional-recovery.mjs';

export const ROLES = ['interface', 'implementation', 'test', 'docs'];

const DOCS = /\.(md|mdx|txt|rst|adoc|png|jpe?g|gif|svg|webp|ico)$/i;
const CONTRACT_FILE =
  /(\.d\.ts|\.proto|\.graphql|\.gql|\.prisma|\.sql)$|(^|\/)(openapi|swagger|schema)[^/]*\.(json|ya?ml)$|(^|\/)migrations?\/|(^|\/)(package\.json|tsconfig[^/]*\.json|pyproject\.toml|Cargo\.toml|go\.mod)$/i;
/** A declaration other files can depend on: a changed line like this makes the file part of the interface. */
const PUBLIC_DECL =
  /^\s*(export\s+(default\s+)?(async\s+)?(function|class|interface|type|enum|const|let|var|abstract|declare|\{|\*)|module\.exports|exports\.\w+\s*=|pub\s+(fn|struct|enum|trait|type)|def\s+[a-zA-Z]\w*\s*\(|class\s+[A-Z]\w*|func\s+[A-Z]\w*)/;
const CODE_EXT = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.py'];
const MAX_TEXT = 1_000_000;

const text = async (root, tree, path) => {
  try {
    const buf = await blob(root, tree, path);
    if (buf.length > MAX_TEXT || buf.includes(0)) return null; // binary or huge: listed, not diffed
    return buf.toString('utf8');
  } catch {
    return null;
  }
};

/** Relative imports in a JS/TS/Python file, as written. */
export function importsOf(source) {
  const out = new Set();
  for (const m of source.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)['"](\.{1,2}\/[^'"]+)['"]/gm)) out.add(m[1]);
  for (const m of source.matchAll(/^\s*from\s+(\.+)([\w.]*)\s+import\b/gm)) {
    const up = m[1].length - 1;
    out.add(`${up ? '../'.repeat(up) : './'}${m[2].replace(/\./g, '/')}`);
  }
  return [...out];
}

/** The changed file an import points at, if any. */
function resolveImport(from, spec, changed) {
  const base = normalize(join(dirname(from), spec)).replace(/\\/g, '/');
  const stem = base.replace(/\.(js|jsx|mjs|cjs)$/, '');
  const candidates = [base, ...CODE_EXT.map((e) => stem + e), ...CODE_EXT.map((e) => `${base}/index${e}`), `${base}/__init__.py`];
  return candidates.find((c) => changed.has(c)) ?? null;
}

export function roleOf(path, diff) {
  if (TEST_FILE.test(path)) return 'test';
  if (DOCS.test(path)) return 'docs';
  if (CONTRACT_FILE.test(path)) return 'interface';
  // A public declaration whose head (name, parameters, type: the text before its body) was added, removed or changed.
  // A changed body on the same line (`export const f = (x) => g(x, 2)`) is not an interface change.
  const heads = (type) =>
    new Set(
      (diff?.hunks ?? []).flatMap((h) =>
        h.lines.filter((l) => l.type === type && PUBLIC_DECL.test(l.text)).map((l) => l.text.split(/\{|=>/)[0].replace(/\s+/g, ' ').trim()),
      ),
    );
  const [gone, added] = [heads('del'), heads('add')];
  const differs = [...gone].some((x) => !added.has(x)) || [...added].some((x) => !gone.has(x));
  return differs ? 'interface' : 'implementation';
}

/**
 * Groups files linked by imports (connected components) and orders each group dependencies-first.
 * Groups come in the order of their most fundamental file's role, then by size.
 */
export function orderFiles(files) {
  const byPath = new Map(files.map((f) => [f.path, f]));
  const parent = new Map(files.map((f) => [f.path, f.path]));
  const find = (p) => (parent.get(p) === p ? p : find(parent.get(p)));
  for (const f of files) for (const d of f.dependsOn) parent.set(find(f.path), find(d));
  const groups = new Map();
  for (const f of files) {
    const k = find(f.path);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(f);
  }
  const rank = (f) => ROLES.indexOf(f.role);
  const ordered = [...groups.values()].map((members) => {
    // Kahn's algorithm, picking the lowest role (then path) among the ready files; cycles fall back to that order.
    const left = new Set(members.map((f) => f.path));
    const out = [];
    while (left.size) {
      const ready = [...left].map((p) => byPath.get(p)).filter((f) => !f.dependsOn.some((d) => left.has(d) && d !== f.path));
      const pool = ready.length ? ready : [...left].map((p) => byPath.get(p));
      pool.sort((a, b) => rank(a) - rank(b) || a.path.localeCompare(b.path));
      out.push(pool[0]);
      left.delete(pool[0].path);
    }
    return out;
  });
  ordered.sort((a, b) => Math.min(...a.map(rank)) - Math.min(...b.map(rank)) || b.length - a.length || a[0].path.localeCompare(b[0].path));
  return ordered.map((g) => g.map((f) => f.path));
}

/** Everything the reviewer needs for one turn: ordered, grouped files with their diffs. */
export async function buildTurnReview(root, before, after) {
  const changes = await diffTrees(root, before, after);
  const changed = new Set(changes.map((c) => c.path));
  const files = [];
  for (const c of changes) {
    const old = c.status === 'A' ? '' : await text(root, before, c.path);
    const now = c.status === 'D' ? '' : await text(root, after, c.path);
    const diff = old === null || now === null ? null : computeStructuredFileDiff(c.status === 'A' ? null : old, c.status === 'D' ? null : now, c.path);
    const dependsOn = now ? importsOf(now).map((s) => resolveImport(c.path, s, changed)).filter((d) => d && d !== c.path) : [];
    files.push({
      path: c.path,
      status: c.status,
      role: roleOf(c.path, diff),
      dependsOn: [...new Set(dependsOn)],
      binary: diff === null,
      diff,
    });
  }
  return { before, after, groups: orderFiles(files), files };
}

/** What a turn record keeps: the two snapshots and a count. The diffs are rebuilt on demand. */
export async function turnReviewRef(root, before, { overlapped = false, after: suppliedAfter = undefined } = {}) {
  if (!before) return null;
  const after = suppliedAfter !== undefined ? suppliedAfter : await snapshotTree(root);
  if (!after || after === before) return null;
  const files = (await diffTrees(root, before, after)).length;
  return files ? { before, after, files, overlapped } : null;
}

// Bind the command and its captured output before redaction. An exit code
// records process status only. The runner may already have bounded output.
export async function makeReceipt(root, review, {
  command, code, durationMs, output, treeAtRun, ok, timedOut, error, workspaceBinding, redactReviewText,
}) {
  const treeNow = await snapshotTree(root);
  const clean = redactReviewText ?? (() => '[preview withheld]');
  const captured = [output, error].filter(Boolean).join('\n');
  const receipt = {
    kind: 'command',
    workspaceBinding,
    command: clean(command).slice(0, 2000),
    commandSha256: createHash('sha256').update(command).digest('hex'),
    capturedOutputSha256: createHash('sha256').update(captured).digest('hex'),
    exitCode: typeof code === 'number' ? code : null,
    passed: ok === true && code === 0 && !timedOut && !error,
    timedOut: Boolean(timedOut),
    durationMs: Math.max(0, Number(durationMs) || 0),
    outputTail: clean(captured).slice(-4000),
    tree: treeAtRun || null,
    // Snapshot equality only covers files visible to the Git snapshot.
    matchesTurn: Boolean(treeAtRun && treeAtRun === review.after && treeNow === treeAtRun),
    at: new Date().toISOString(),
  };
  return { ...receipt, sha256: createHash('sha256').update(JSON.stringify(receipt)).digest('hex') };
}
