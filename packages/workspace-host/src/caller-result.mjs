import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { hasUnlinkedSource, isProtectedEditPath } from './edit-atomic.mjs';
import { current, digest } from './edit-versions.mjs';
import { sourcePath } from './caller-query.mjs';

// Workspace stamps and absolute paths stay in the host. Only a fresh report
// issued by this service can be used for a conversational inspection.
const views = new WeakMap();
const hashes = new WeakMap();
const failures = new Map(Object.entries({
  INVALID_CALLER_QUERY: 'Use /callers, /definition, /references or /affected-tests with a name or src/file.ts#name.',
  AMBIGUOUS_SYMBOL: 'Multiple declarations match. Specify the declaration as src/file.ts#name.',
  SYMBOL_NOT_FOUND: 'No matching declaration was found in the checked TypeScript project.',
  UNSUPPORTED_SYMBOL: 'Choose a named top-level TypeScript function or a supported function variable.',
  UNSAFE_PATH: 'Caller lookup requires unprotected, unlinked TypeScript sources inside the workspace.',
  UNSUPPORTED_PROJECT: 'Choose a TypeScript project with a supported configuration.',
  CONFIG_ERROR: 'TypeScript could not load this project configuration.',
  STALE: 'Project changed during caller lookup. Try again.',
  CANCELLED: 'Caller lookup cancelled.',
  DIAGNOSTICS_PENDING: 'TypeScript is busy. Retry the caller lookup after warmup.',
  AUTHORITY_DENIED: 'Caller lookup requires read access to the project.',
  LANGUAGE_UNAVAILABLE: 'TypeScript caller lookup unavailable. Check the project and retry.',
}));

export function callerFailure(code) {
  if (!failures.has(code)) code = 'LANGUAGE_UNAVAILABLE';
  const status = code === 'DIAGNOSTICS_PENDING' ? 'PENDING' : code === 'STALE' ? 'STALE' : 'UNVERIFIED';
  return { ok: false, status, code, reason: failures.get(code) };
}

function safeSource(path) {
  return typeof path === 'string' && sourcePath(path) && !isProtectedEditPath(path);
}

// Do not read entire source buffers on the main thread. The worker tracks
// content changes and the host only needs file identity and link checks.
export function sourceIssue(root, path) {
  if (!safeSource(path)) return 'UNSAFE_PATH';
  return hasUnlinkedSource(root, path) ? null : 'SYMBOL_NOT_FOUND';
}

export function callerResultCurrent(result, workspaceRoot) {
  try {
    const { root, view } = views.get(result);
    return root === realpathSync(workspaceRoot) && current(view);
  } catch {
    return false;
  }
}

const count = n => Number.isSafeInteger(n) && n >= 0;

export function callerResult(root, query, response) {
  const { status, code, report, view, warm, revision, baselineErrors, workerMs } = response;
  if (status !== 'CALLERS') return callerFailure(code);
  const position = p => safeSource(p?.path) && count(p.line) && p.line > 0 && count(p.column) && p.column > 0 &&
    Boolean(view?.files.get(join(root, p.path)));
  if ((report?.mode ?? 'callers') !== (query.mode ?? 'callers') ||
      !view || !count(revision) || !count(baselineErrors) || typeof warm !== 'boolean' ||
      !Number.isFinite(workerMs) || workerMs < 0 || report?.symbol !== query.symbol || !position(report.declaration) ||
      (query.path && report.declaration.path !== query.path) || !Array.isArray(report.calls) ||
      !count(report.total) || !count(report.files) || report.files > report.total ||
      typeof report.indexed !== 'boolean' || report.calls.length !== Math.min(50, report.total) ||
      report.truncated !== (report.total > 50) ||
      !report.calls.every(c => position(c) && (c.caller === null ||
        (typeof c.caller === 'string' && /^[A-Za-z_$][\w$]*$/.test(c.caller)))))
    return callerFailure('LANGUAGE_UNAVAILABLE');
  const paths = new Set(report.calls.map(c => c.path));
  if (report.files < paths.size || (!report.truncated && report.files !== paths.size))
    return callerFailure('LANGUAGE_UNAVAILABLE');
  paths.add(report.declaration.path);
  for (const path of paths) if (sourceIssue(root, path)) return callerFailure('STALE');
  if (!hashes.has(view)) hashes.set(view, digest(JSON.stringify([[...view.files], [...view.directories]])));
  const result = { ok: true, status, report, warm, revision, baselineErrors, workerMs, snapshotHash: hashes.get(view) };
  views.set(result, { root, view });
  return result;
}
