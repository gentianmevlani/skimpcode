// Only signed, project-relative files cross the worker boundary. The worker
// receives text, no workspace root, callbacks, or authority to publish edits.
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { sha256Hex } from '../../sdk/src/receipt.mjs';
import { hasUnlinkedSource, readEditText } from './edit-atomic.mjs';
import { unsafeReview } from './saved-functions.mjs';

const key = path => ['darwin', 'win32'].includes(process.platform) ? path.toLowerCase() : path;
const filesOf = guard => [guard.file, ...guard.deps];
const stem = path => key(path).replace(/(?:\.d)?\.[jt]sx?$|\/package\.json$/i, '');

// Each file has one contiguous substitution. Keep surrounding lines for
// git apply --check, including CRLF and files with no trailing newline.
export function unifiedDiff({ path, before, after }) {
  const lines = text => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const old = lines(before);
  const next = lines(after);
  let start = 0;
  let tail = 0;
  while (start < old.length && old[start] === next[start]) start++;
  while (tail < Math.min(old.length, next.length) - start && old.at(-1-tail) === next.at(-1-tail)) tail++;
  const from = Math.max(0, start - 3);
  const skip = Math.max(0, tail - 3);
  const range = rows => (from + 1) + ',' + (rows.length - from - skip);
  const emit = (prefix, rows) => rows.map(line => prefix + line +
    (line.endsWith('\n') ? '' : '\n\\ No newline at end of file\n')).join('');
  return 'diff --git a/' + path + ' b/' + path + '\n--- a/' + path + '\n+++ b/' + path +
    '\n@@ -' + range(old) + ' +' + range(next) + ' @@\n' +
    emit(' ', old.slice(from, start)) + emit('-', old.slice(start, old.length - tail)) +
    emit('+', next.slice(start, next.length - tail)) + emit(' ', old.slice(old.length - tail, old.length - skip));
}

// A helper may have several consumers. Check the connected set, including
// other guards that protect a dependency the search might change.
export function moduleGuards(guards, paths) {
  const targets = new Set(paths.map(key));
  const changedStems = new Set(paths.map(stem));
  const touched = path => targets.has(key(path)) || changedStems.has(stem(path)) ||
    (stem(path).endsWith('/index') && changedStems.has(stem(path).slice(0, -6)));
  const groups = new Set();
  const pending = new Set([...guards.values()].flat().filter(g => g.group));
  const result = [];
  let changed = true;
  while (changed) {
    changed = false;
    for (const g of pending) {
      if (!groups.has(g.group) && !filesOf(g).some(touched)) continue;
      pending.delete(g);
      result.push(g);
      groups.add(g.group);
      for (const p of filesOf(g)) targets.add(key(p));
      changed = true;
    }
  }
  return result;
}

function runWorker(input) {
  return new Promise(resolve => {
    const worker = new Worker(new URL('./module-repair-worker.mjs', import.meta.url), {
      workerData: input, execArgv: [], env: {}, resourceLimits: { maxOldGenerationSizeMb: 192 },
    });
    const timer = setTimeout(() => finish({ status: 'SEARCH_LIMIT' }), input.extendedSearch ? 135_000 : 15_000);
    function finish(result) {
      clearTimeout(timer);
      resolve(result);
      void worker.terminate();
    }
    worker.once('message', finish);
    worker.once('error', () => finish({ status: 'MODULE_UNVERIFIED' }));
    worker.once('exit', () => { clearTimeout(timer); resolve({ status: 'MODULE_UNVERIFIED' }); });
  });
}

export async function checkModules(root, canRead, guards, edits = null, capture, searchFiles, extendedSearch = false) {
  const paths = new Set(guards.flatMap(filesOf));
  const overlay = new Map(edits?.map(e => [key(e.path), e]));
  const sources = new Map();
  const refused = status => ({ status, current: () => true });
  if (paths.size > 96 || guards.reduce((sum, g) => sum + g.probes.length, 0) > 128 ||
      new Set([...paths].map(key)).size !== paths.size) return refused('UNSUPPORTED_GRAPH');
  let budget = 1024 * 1024;
  try {
    for (const path of paths) {
      if (!canRead(path)) return refused('AUTHORITY_DENIED');
      const edit = overlay.get(key(path));
      if (!edit && !hasUnlinkedSource(root, path)) return refused('GUARD_TARGET_MISSING');
      const size = edit ? Buffer.byteLength(edit.after ?? '') : lstatSync(join(root, path)).size;
      if (size > 128 * 1024 || (budget -= size) < 0) return refused('UNSUPPORTED_GRAPH');
      const text = edit ? edit.after : readEditText(root, path);
      if (text == null) return refused('GUARD_TARGET_MISSING');
      if (Buffer.byteLength(text) !== size || unsafeReview([text])) return refused('UNSAFE_SOURCE');
      sources.set(path, text);
    }
    const { absent = [], ...result } = await runWorker({ sources, guards, replay: !!edits, searchFiles, extendedSearch });
    const unambiguous = () => absent.every(path => {
      if (!canRead(path)) return false;
      const edit = overlay.get(key(path));
      return edit ? edit.after === null : !hasUnlinkedSource(root, path);
    });
    if (!unambiguous()) return refused('UNSUPPORTED_GRAPH');
    const current = () => {
      try {
        // The transaction separately validates edited files, including after
        // a native write. Pin every other input through that readback.
        for (const [path, text] of sources)
          if (!canRead(path) || (!overlay.has(key(path)) && readEditText(root, path) !== text)) return false;
        return unambiguous();
      } catch { return false; }
    };
    if (!current()) return { status: 'STALE', current };
    if (result.status === 'NO_VERIFIED_CANDIDATE') capture?.(new Map(sources));
    if (result.status !== 'CANDIDATE') return { ...result, current };
    const changes = [];
    const batch = [];
    for (const change of result.changes) {
      const { path, start, end, after } = change;
      const before = sources.get(path);
      const proposal = before.slice(0, start) + after + before.slice(end);
      if (unsafeReview([proposal])) return refused('UNSAFE_SOURCE');
      batch.push({ path, before, after: proposal });
      changes.push({ ...change, before: before.slice(start, end),
        sourceHash: sha256Hex(before), proposalHash: sha256Hex(proposal) });
    }
    const patch = batch.map(unifiedDiff).join('');
    if (patch.length > 65536) return refused('UNSUPPORTED_SOURCE');
    return { ...result, current, batch, changes, patch, moduleCount: paths.size };
  } catch { return refused('UNSUPPORTED_GRAPH'); }
}
