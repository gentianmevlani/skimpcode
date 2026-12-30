import { lineChange } from './line-change.mjs';
import { isProtectedEditPath, readEditText } from './edit-atomic.mjs';
import { digest } from './edit-versions.mjs';
import { physicalWorkspaceBinding } from './flow-authority.mjs';
import { lockReason, normalizeLocks } from './scope-guard.mjs';

// A locator for the latest checked change, never the original or replacement
// text. Hooks and the workspace host share object identity in this process.
const ranges = new WeakMap();
const recent = new WeakMap();
const safePath = (path) =>
  typeof path === 'string' &&
  path.length < 180 &&
  /^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.[cm]?[jt]sx?$/i.test(path) &&
  !isProtectedEditPath(path);

export function markEditRange(target, before, after) {
  if (
    typeof before !== 'string' ||
    typeof after !== 'string' ||
    before.length + after.length > 200000 ||
    before === after
  )
    return;
  const { firstLine, deleteLines, insertLines } = lineChange(before, after);
  ranges.set(target, { at: firstLine, removed: deleteLines, added: insertLines.length });
}

// Only called with the host's authenticated native-history marker. Nothing
// from a conversation JSON file or renderer payload can mint one of these.
export function rememberEdit(session, marker, report, workspace) {
  if (!session) return;
  recent.delete(session);
  if (!workspace || !['published', 'repaired', 'stopped'].includes(marker?.outcome) || !report?.targets)
    return;
  const stopped = marker.outcome === 'stopped';
  const files = report.targets
    .filter((t) => safePath(t.path) && t.afterSha256 && (stopped || t.beforeSha256 !== t.afterSha256))
    .slice(0, 4)
    .map((t) => ({
      path: t.path,
      hash: t.afterSha256,
      change: stopped ? null : ranges.get(t),
    }));
  const errors = stopped
    ? (report.diagnostics ?? [])
        .filter((d) => [d.line, d.column, d.code].every((n) => Number.isSafeInteger(n) && n > 0))
        .slice(0, 4)
    : [];
  if (files.length) recent.set(session, { workspace, provider: marker.providerId, files, stopped, errors });
}

export function editHandoff(session, { root, provider, locks, canRead }) {
  const prior = recent.get(session);
  if (!prior || prior.provider !== provider || prior.workspace !== physicalWorkspaceBinding(root)) return '';
  const lines = [];
  for (const { path, hash, change } of prior.files) {
    try {
      if (lockReason({ path, status: 'M' }, normalizeLocks(locks)) || !canRead(path)) continue;
      if (digest(readEditText(root, path)) !== hash) continue;
      const errors = prior.errors
        .filter((d) => d.path === path)
        .map((d) => 'TS' + d.code + ' at ' + d.line + ':' + d.column);
      const span = change
        ? ' last edit at line ' + change.at + ' (−' + change.removed + ' +' + change.added + ')'
        : '';
      lines.push([path + ' @' + hash.slice(0, 12) + span, ...errors].join(' · '));
    } catch {
      /* Changed access, deleted file or missing binding. Omit it. */
    }
  }
  if (!lines.length) return '';
  return [
    prior.stopped
      ? 'Last edit attempt failed. Locations refer to the rejected proposal.'
      : 'Last checked changes. Read the indicated lines if needed.',
    ...lines,
  ].join('\n');
}
