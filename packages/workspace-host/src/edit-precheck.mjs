import { existsSync, realpathSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { Worker } from 'node:worker_threads';
import { AsyncLocalStorage } from 'node:async_hooks';
import { repairChoices as builtInChoices } from './repair-library.mjs';
import { guardEdits, readEditText } from './edit-atomic.mjs';
import { current, digest } from './edit-versions.mjs';
import { awaitingPublication } from './edit-publication.mjs';
import { closeRepairSession, repairSession } from './proof-ratchet.mjs';
import { callerFailure, callerResult, callerResultCurrent, sourceIssue } from './caller-result.mjs';
import { rejectionTracker } from './edit-rejections.mjs';

const rejections = rejectionTracker();
const native = Symbol('native publication');
export const consumeRejection = rejections.consume;

export { readEditText } from './edit-atomic.mjs';
export { parseWorkspacePatch } from './edit-patch.mjs';
// Make the checked proposal available to this provider invocation only.
// Detached work, other worktrees and newer snapshots get the base library.
const repairScope = new AsyncLocalStorage();
export async function withRepairChoice({ root, path, original }, suggestion, invoke) {
  const { lesson, target, replacement, scope, line } = suggestion;
  const entry = { root, path, hash: original.binding.sourceHash, choice: { lesson, target, replacement, scope, line } };
  try {
    return await repairScope.run(entry, invoke);
  } finally {
    entry.choice = null;
  }
}

export function repairChoices(path, text, prompt, root) {
  const entry = repairScope.getStore();
  if (entry?.choice && entry.root === root && entry.path === path && entry.hash === digest(text)) {
    return [{ ...entry.choice }];
  }
  return builtInChoices(path, text, prompt);
}

const source = /\.[cm]?[jt]sx?$/i;
const configuration =
  /(?:^|\/)(?:[tj]sconfig(?:\.[^/]*)?\.json|package\.json|pnpm-lock\.yaml|package-lock\.json|yarn\.lock)$/i;
function hasProject(root, path) {
  for (let dir = dirname(join(root, path)); ; dir = dirname(dir)) {
    if (['tsconfig.json', 'jsconfig.json'].some((name) => existsSync(join(dir, name)))) return true;
    if (dir === root || dir === dirname(dir)) return false;
  }
}

const refused = (status, code, reason, extra = {}) => ({ ok: false, status, code, reason, diagnostics: [], ...extra });
const stale = () =>
  refused('STALE', 'STALE', 'Workspace changed during diagnostics. Read the current sources and retry.');
const offline = () =>
  refused('UNVERIFIED', 'LANGUAGE_UNAVAILABLE', 'Language service stopped. Retry after it restarts.');
const pending = () =>
  refused('PENDING', 'DIAGNOSTICS_PENDING', 'Diagnostics are still pending. Retry this exact edit after warmup.');
const cancelled = () => refused('UNVERIFIED', 'CANCELLED', 'Edit cancelled.');

function bounded(promise, ms, signal) {
  return new Promise((resolve) => {
    const finish = (result) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      resolve(result);
    };
    const abort = () => finish(cancelled());
    const timer = setTimeout(() => finish(pending()), Math.max(0, ms));
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort, { once: true });
    promise.then(finish, () => finish(offline()));
  });
}

export function createEditPrecheck({
  workerURL = new URL('./edit-language-worker.mjs', import.meta.url),
  idleMs = 120_000,
  maxWorkers = 3,
  recoveryMs = 30_000,
} = {}) {
  const workspaces = new Map();
  let sequence = 0;

  function dispose(slot) {
    if (workspaces.get(slot.root) === slot) workspaces.delete(slot.root);
    clearTimeout(slot.idle);
    slot.closed = true;
    if (slot.task) slot.task.finish(offline());
    return slot.worker?.terminate();
  }

  function keep(slot) {
    clearTimeout(slot.idle);
    if (slot.closed || slot.task || slot.writing) return;
    slot.worker?.unref();
    slot.idle = setTimeout(() => dispose(slot), idleMs);
    slot.idle.unref();
  }

  function acquire(root) {
    const slot = workspaces.get(root) ?? { root };
    workspaces.delete(root);
    workspaces.set(root, slot);
    clearTimeout(slot.idle);
    return slot;
  }

  function invalidate(slot) {
    slot.completed = null;
    slot.view = null;
    if (!slot.closed) slot.worker?.postMessage({ op: 'invalidate' });
    return stale();
  }

  function launch(slot) {
    if (slot.worker) return;
    const active = [...workspaces.values()].filter((s) => s.worker);
    if (active.length >= maxWorkers) {
      const free = active.find((s) => !s.task && !s.writing);
      if (!free) return false;
      dispose(free);
    }
    const worker = new Worker(workerURL, {
      workerData: { root: slot.root },
      execArgv: [],
      // SkimpCode's own project already runs plain Node out of memory at 1024.
      resourceLimits: { maxOldGenerationSizeMb: 2048 },
    });
    slot.worker = worker;
    worker.on('message', (response) => {
      if (!slot.task || response?.id !== slot.task.id) return;
      if (Object.hasOwn(response, 'progress')) {
        if (Object.keys(response).length === 2) slot.task.progress(response.progress);
        return;
      }
      if (response.viewId !== undefined) {
        if (slot.view?.id !== response.viewId) return dispose(slot);
        response.view = slot.view;
      }
      if (response.view) slot.view = response.view;
      slot.task.finish(response);
    });
    const stop = () => {
      if (!slot.closed) dispose(slot);
    };
    worker.once('error', stop);
    worker.once('exit', stop);
  }

  function request(slot, edits, paths, key = digest(JSON.stringify([edits, paths])), query) {
    if (slot.task) return slot.task.key === key ? slot.task.result : null;
    // One entry per workspace. Opening more sources can change the scope of
    // diagnostics, so a warmup or a different proposal evicts the entry.
    const cached = slot.completed;
    slot.completed = null;
    if (edits.length && cached?.key === key) {
      const { response, repeat } = cached;
      if (!response.view) return Promise.resolve(response);
      return Promise.resolve({
        ...response,
        diagnosticReuse: repeat ? 'repeat' : 'pending',
        workerMs: repeat ? 0 : response.workerMs,
      });
    }
    if (launch(slot) === false) return null;
    const id = ++sequence;
    slot.worker.ref();
    const result = new Promise((resolve) => {
      // A cold baseline can be slow under load. Only forward compiler work
      // resets its stall timer. Keep a separate hard stop even then.
      const warming = !edits.length && !query;
      const stop = () => dispose(slot);
      const limit = warming ? setTimeout(stop, 3 * recoveryMs) : undefined;
      let timer = setTimeout(stop, recoveryMs);
      let completed = 0;
      slot.task = {
        key,
        id,
        warming,
        progress(count) {
          if (!warming || !Number.isSafeInteger(count) || count <= completed) return;
          completed = count;
          clearTimeout(timer);
          timer = setTimeout(stop, recoveryMs);
        },
        finish(response) {
          clearTimeout(timer);
          clearTimeout(limit);
          if (slot.task.expired && !slot.closed && (response.view || response.status === 'UNVERIFIED'))
            slot.completed = { key, response };
          slot.task = null;
          if (response.view) slot.ready = true;
          resolve(response);
          keep(slot);
        },
      };
    });
    slot.task.result = result;
    slot.worker.postMessage({ id, op: query ? 'callers' : 'check', paths, edits, query, viewId: slot.view?.id });
    return result;
  }

  async function warmWorkspace(workspaceRoot, paths = []) {
    try {
      const root = realpathSync(workspaceRoot);
      if (
        !paths.some((p) => source.test(p)) &&
        !['tsconfig.json', 'jsconfig.json'].some((p) => existsSync(join(root, p)))
      )
        return { status: 'NOT_APPLICABLE' };
      if (paths.some((p) => !resolve(root, p).startsWith(root + sep)))
        return refused('UNVERIFIED', 'UNSAFE_PATH', 'Invalid source path.');
      const slot = acquire(root);
      if (slot.writing) return pending();
      if (slot.task?.warming && slot.task.key !== digest(JSON.stringify([[], paths]))) {
        await slot.task.result;
        if (slot.closed) return offline();
        if (slot.writing) return pending();
      }
      const result = request(slot, [], paths);
      keep(slot);
      if (!result) return pending();
      // Transfer the baseline while warming. The first interactive proposal
      // can then reference it by ID. The version maps stay private.
      const { view, viewId, ...ready } = await result;
      return ready;
    } catch {
      return offline();
    }
  }

  /** Whether an edit to these files would have to build the project's baseline first. */
  function needsWarmup(root, paths) {
    let canonical = root;
    try {
      canonical = realpathSync(root);
    } catch {}
    return !workspaces.get(canonical)?.ready && paths.some((p) => source.test(p));
  }

  async function findWorkspaceCallers({ workspaceRoot, symbol, path = null, mode = 'callers', timeoutMs = 25_000, signal }) {
    const deadline = performance.now() + Math.max(0, Math.min(Number(timeoutMs) || 0, 30_000));
    const busy = () => callerFailure('DIAGNOSTICS_PENDING');
    let slot;
    try {
      if (signal?.aborted) return callerFailure('CANCELLED');
      if (typeof symbol !== 'string' || !/^[A-Za-z_$][\w$]{0,127}$/.test(symbol))
        return callerFailure('INVALID_CALLER_QUERY');
      const root = realpathSync(workspaceRoot);
      if (path !== null) {
        const issue = sourceIssue(root, path);
        if (issue) return callerFailure(issue);
      }
      if (!hasProject(root, path ?? 'index.ts')) return callerFailure('UNSUPPORTED_PROJECT');
      if (!['callers', 'definition', 'references', 'affected-tests'].includes(mode))
        return callerFailure('INVALID_CALLER_QUERY');
      const key = digest(JSON.stringify([mode, symbol, path]));
      slot = acquire(root);
      // Coalesce identical requests and serialize distinct queries within the deadline.
      // Never read an in-flight edit overlay.
      if (slot.writing) return busy();
      const query = { symbol, path, mode };
      let task;
      for (;;) {
        if (signal?.aborted) return callerFailure('CANCELLED');
        if (slot.closed) return callerFailure('LANGUAGE_UNAVAILABLE');
        if (slot.writing || performance.now() >= deadline) return busy();
        if (slot.task && slot.task.key !== key) {
          await bounded(slot.task.result, deadline - performance.now(), signal);
          continue;
        }
        task = request(slot, [], path ? [path] : [], key, query);
        if (task) break;
        return busy();
      }
      const response = await bounded(task, deadline - performance.now(), signal);
      if (signal?.aborted) return callerFailure('CANCELLED');
      if (slot.closed) return callerFailure('LANGUAGE_UNAVAILABLE');
      const result = callerResult(root, query, response);
      if (result.ok && !callerResultCurrent(result, workspaceRoot)) {
        invalidate(slot);
        return callerFailure('STALE');
      }
      return performance.now() >= deadline ? busy() : result;
    } catch (error) {
      return callerFailure(error.code);
    } finally {
      if (slot) keep(slot);
    }
  }

  async function run({ workspaceRoot, edits, signal, timeoutMs = 100, checkAuthority, [native]: publication }, write) {
    if (signal?.aborted) return cancelled();
    let slot;
    const started = performance.now();
    try {
      const root = realpathSync(workspaceRoot);
      if ((write || publication) && awaitingPublication(root))
        return refused('PENDING', 'WORKSPACE_BUSY', 'Waiting for the previous native edit to reach disk.');
      if (workspaces.get(root)?.writing) return refused('PENDING', 'WORKSPACE_BUSY', 'Another edit is being checked.');
      edits = edits.map(({ path, before, after }) => ({ path, before, after }));
      const transaction = guardEdits(root, edits);
      slot = acquire(root);
      slot.writing = true;
      const paths = edits.map((e) => e.path);
      if (paths.some((p) => configuration.test(p))) {
        return refused('UNVERIFIED', 'CONFIG_EDIT', 'Changes to project configuration need an independent build.');
      }
      const typecheck = paths.some((p) => source.test(p) || (/\.json$/i.test(p) && hasProject(root, p)));
      let checked;
      let key;
      const budget = Math.min(100, Math.max(0, Number(timeoutMs) || 0));
      const deadline = started + budget;
      const defer = () => {
        slot.completed = { key, response: checked };
        return pending();
      };
      if (typecheck) {
        key = digest(JSON.stringify([edits, paths]));
        const result = request(slot, edits, paths, key);
        if (!result) return pending();
        checked = await bounded(result, deadline - performance.now(), signal);
        // An earlier poll can expire while this call still awaits the same
        // task. Consume its late result once, including on cancellation.
        if (slot.completed?.key === key) slot.completed = null;
        if (signal?.aborted) return cancelled();
        if (checked.status === 'PENDING' || performance.now() >= deadline) {
          if (slot.task?.result === result) slot.task.expired = true;
          else if (checked.view) return defer();
          return pending();
        }
        if (slot.closed) return offline();
        if (checked.diagnosticScope !== undefined &&
            (!['region', 'syntax'].includes(checked.diagnosticScope) || checked.status !== 'REJECTED' ||
             !Array.isArray(checked.diagnostics) || !checked.diagnostics.length)) {
          invalidate(slot);
          return refused('UNVERIFIED', 'INVALID_DIAGNOSTICS', 'Incomplete or contradictory language diagnostics.');
        }
        if (checked.status === 'REJECTED') {
          if (checkAuthority && checkAuthority() !== true)
            return refused('UNVERIFIED', 'AUTHORITY_DENIED', 'Edit authorization expired.');
          if (signal?.aborted || slot.closed) return cancelled();
          if (!current(checked.view)) return invalidate(slot);
          if (edits.some((edit) => readEditText(root, edit.path) !== edit.before)) return stale();
          if (performance.now() >= deadline) return defer();
          slot.completed = { key, response: checked, repeat: true };
          const { diagnosticScope } = checked;
          const reason = diagnosticScope === 'syntax'
            ? 'TypeScript found new syntax errors. Project checks stopped early.'
            : diagnosticScope === 'region'
              ? 'TypeScript found new errors in the changed region. Project checks stopped early.'
              : 'Proposed changes introduce TypeScript errors.';
          const rejection = refused('REJECTED', 'NEW_DIAGNOSTICS', reason, {
            ...(diagnosticScope ? { diagnosticScope } : {}),
            diagnostics: checked.diagnostics.map((item) => ({ ...item })),
            count: checked.count,
            baselineErrors: checked.baselineErrors,
            revision: checked.revision,
            languageMs: performance.now() - started,
            workerMs: checked.workerMs,
            diagnosticReuse: checked.diagnosticReuse,
            warm: checked.warm,
            baseVersions: { ...checked.baseVersions },
            proposedVersions: { ...checked.proposedVersions },
          });
          // Partial results can guide repairs but cannot earn an automatic tier upgrade.
          return diagnosticScope ? rejection : rejections.remember(root, rejection, edits);
        }
        if (checked.status !== 'CHECKED') return refused(checked.status, checked.code, checked.reason);
        if (write) {
          if (!current(checked.view)) return invalidate(slot);
          if (performance.now() >= deadline) return defer();
        }
      }
      const languageMs = performance.now() - started;
      const { checkEditContracts } = await import('./edit-contracts.mjs');
      const contractStarted = performance.now();
      const retainProbes = Boolean((write || publication) && repairSession(root)?.learning());
      const contracts = await checkEditContracts({ workspaceRoot: root, edits, signal, retainProbes });
      const session = repairSession(root);
      const ratchet = contracts.ok && session ? await session.check(edits, contracts.evidence) : null;
      const timings = {
        languageMs, workerMs: checked?.workerMs, warm: checked?.warm, revision: checked?.revision,
        diagnosticReuse: checked?.diagnosticReuse,
        contractMs: performance.now() - contractStarted,
      };
      if (signal?.aborted) return cancelled();
      if (slot.closed) return offline();
      const validate = (created = []) => {
        if (write && awaitingPublication(root))
          throw Object.assign(new Error('A native write is pending.'), { code: 'STALE' });
        if (checkAuthority && checkAuthority() !== true)
          throw Object.assign(new Error('Edit authorization expired.'), { code: 'AUTHORITY_DENIED' });
        if (repairSession(root) !== session || (ratchet && !ratchet.current()))
          throw Object.assign(new Error('Repair evidence changed.'), { code: 'STALE' });
        if (slot.closed || signal?.aborted) throw Object.assign(new Error('Edit cancelled.'), { code: 'CANCELLED' });
        if (checked && !current(checked.view, created))
          throw Object.assign(new Error('Source versions changed.'), { code: 'STALE' });
        for (const file of contracts.files ?? []) {
          if (readEditText(root, file.path) !== file.before)
            throw Object.assign(new Error('Contract changed.'), { code: 'STALE' });
        }
      };
      // Preview and proof failure cannot publish. Confirm freshness once,
      // after sidecar work, before releasing any result. Charge validation
      // to the language deadline, including on an exact replay.
      if (!write || contracts.acceptance || ratchet?.code) {
        const validateStart = performance.now();
        validate();
        if (edits.some((edit) => readEditText(root, edit.path) !== edit.before)) return stale();
        if (checked && !write) {
          timings.languageMs += performance.now() - validateStart;
          if (timings.languageMs >= budget) return defer();
        }
      }
      if (!contracts.ok) {
        if (!contracts.acceptance) return refused(contracts.status, contracts.code, contracts.reason, timings);
        const { tests, failed } = contracts.acceptance;
        const reason = contracts.reason + ' The proposed change failed ' + failed + ' of ' + tests +
          ' existing examples. The original implementation passed all of them.';
        return rejections.remember(root, refused(contracts.status, contracts.code, reason, {
          ...timings,
          acceptance: contracts.acceptance,
        }), edits);
      }
      if (ratchet?.code) {
        ratchet.rejected();
        const regression = ratchet.code === 'RATCHET_REGRESSION';
        return refused(regression ? 'REJECTED' : 'UNVERIFIED', ratchet.code,
          regression ? 'This edit breaks pinned behavior. Review the file in Repair Lab.'
            : 'Cannot verify the pinned behavior. Review the file in Repair Lab.', timings);
      }
      if (write) {
        transaction.commit(validate);
        ratchet?.published();
        if (checked) slot.worker.postMessage({ op: 'sync', id: checked.id });
      } else {
        if (publication && !publication.capture(edits, checked?.view, contracts.files, ratchet))
          return refused('UNVERIFIED', 'NATIVE_EDIT_UNVERIFIED', 'A previously checked native edit is no longer current.');
        if (checked) slot.completed = { key, response: checked, repeat: true };
      }
      return {
        ok: true,
        status: write ? 'APPLIED' : 'CHECKED',
        code: write ? 'APPLIED' : 'CHECKED',
        diagnostics: [],
        language: checked ? 'NO_NEW_ERRORS' : 'NOT_APPLICABLE',
        ...timings,
        baselineErrors: checked?.baselineErrors,
        baseVersions: checked && { ...checked.baseVersions },
        proposedVersions: checked && { ...checked.proposedVersions },
        contracts: contracts.status,
        evidence: contracts.evidence,
        functionalCorrectness: 'UNVERIFIED',
      };
    } catch (error) {
      if (error.code === 'STALE') return slot ? invalidate(slot) : stale();
      return refused(
        'UNVERIFIED',
        error.code || 'EDIT_ERROR',
        error.code && !error.syscall ? error.message : 'Could not verify or apply the edit.',
      );
    } finally {
      if (slot) {
        slot.writing = false;
        keep(slot);
      }
    }
  }

  async function closeWorkspace(root) {
    let canonical;
    try {
      canonical = realpathSync(root);
    } catch {
      canonical = resolve(root);
    }
    const slot = workspaces.get(canonical);
    closeRepairSession(canonical);
    if (slot) await dispose(slot);
  }
  return {
    warmWorkspace,
    needsWarmup,
    findWorkspaceCallers,
    closeWorkspace,
    applyWorkspaceEdits: (input) => run(input, true),
    precheckWorkspaceEdits: (input) => run(input, false),
  };
}

export const { warmWorkspace, needsWarmup, findWorkspaceCallers, closeWorkspace, applyWorkspaceEdits, precheckWorkspaceEdits } = createEditPrecheck();

// Internal relay only. Never expose the worker's mutable version maps on
// a public result or pass them to callbacks supplied by preview clients.
export const precheckNativeEdits = (input, publication) => precheckWorkspaceEdits({ ...input, [native]: publication });
