// One native CLI turn. The CLI owns publication. A passed PreToolUse check
// only clears a previous refusal after exact readback of every affected file.
import { resolve } from 'node:path';
import { readEditText } from './edit-atomic.mjs';
import { digest } from './edit-versions.mjs';
import { consumeRejection } from './edit-precheck.mjs';
import { nativePublication } from './edit-publication.mjs';
import { rejectionTracker } from './edit-rejections.mjs';
import { verifiedEditProofs } from './edit-suggestions.mjs';
import { physicalWorkspaceBinding } from './flow-authority.mjs';
import { markEditRange } from './edit-handoff.mjs';

const limits = rejectionTracker();
export const consumeRepairLimit = limits.consume;

// Only implementation failures are eligible for a model repair. A policy
// denial, a malformed contract or an unavailable verifier cannot buy a retry.
const repairable = new Set(['NEW_DIAGNOSTICS', 'SMT_COUNTEREXAMPLE_FALSIFIED', 'TARGET_PARITY_OR_SMOKE_FAILURE']);

// Rules about where an edit may go, not about its content. The CLI never writes a refused edit, so the refusal
// costs that one edit: the job goes on and its answer is kept.
const declinable = new Set(['CONFIG_EDIT']);

const mismatch = {
  code: 'NATIVE_EDIT_UNVERIFIED',
  reason: 'The workspace does not match the checked native edit. Review the files before continuing.',
};

export function editHookTurn(root, onLimit) {
  const binding = physicalWorkspaceBinding(root);
  const publication = nativePublication(root);
  const initial = new Map();
  const allowed = new Map();
  const locations = new Map();
  const proofs = new Map();
  const refusals = [];
  const declined = new Set();
  let added = [];
  const regressions = [];
  let trustedRejections = 0;
  let checks = 0;
  let protocol;
  let rejected = 0;
  let pending = 0;
  let localPolls = 0;
  let stale;
  let stopped;
  let finished;
  let inFlight = 0;
  let checking = false;
  let lastRequest;
  const current = () => binding && binding === physicalWorkspaceBinding(root);

  function stop(issue, notify = false) {
    if (!stopped) {
      stopped = issue;
      if (notify) onLimit?.(issue.code);
    }
    return stopped;
  }

  function checkPublished() {
    if (finished || stopped) return stopped || mismatch;
    if (checking || !current()) return stop(mismatch);
    // A second, disjoint proposal can depend on an earlier target. Never
    // check it against a project missing any previously accepted writes.
    try {
      for (const [path, hash] of allowed)
        if (digest(readEditText(root, path)) !== hash) return stop(mismatch);
    } catch {
      return stop(mismatch);
    }
    return null;
  }

  // The CLI owns the write. A successful precheck alone cannot establish replay.
  function replay(request) {
    if (!request || request !== lastRequest) return null;
    return checkPublished() ?? {
      code: 'ALREADY_APPLIED',
      reason: 'This exact change is already on disk. Skip this duplicate and verify the remaining task.',
    };
  }

  function begin(edits, tool) {
    const blocked = checkPublished();
    if (blocked) return blocked;
    lastRequest = undefined;
    checking = true;
    added = [];
    checks++;
    const format = tool === 'Edit' ? 'edit' : tool === 'Write' ? 'write' : tool === 'MultiEdit' ? 'multi_edit'
      : tool === 'apply_patch' ? 'apply_patch' : 'other';
    protocol = protocol && protocol !== format ? 'mixed' : format;
    for (const { path, before } of edits) {
      const actual = digest(before);
      if (!initial.has(path)) {
        initial.set(path, actual);
        added.push(path);
      }
      // Avoid crediting an unchecked intervening write as part of a repair.
      const expected = allowed.has(path) ? allowed.get(path) : initial.get(path);
      if (expected !== actual) return stop(mismatch);
    }
    return null;
  }

  /** Edits refused for where they go. Kept out of the signed report, which must not name paths outside the folder. */
  function decline(paths) {
    for (const path of paths) declined.add(path);
  }

  function record(edits, result, request) {
    checking = false;
    if (finished || stopped) return stopped || mismatch;
    if (result.code === mismatch.code) return stop(mismatch);
    if (declinable.has(result.code)) {
      // Not this turn's edit, so what happens to the file later is not checked against it.
      checks--;
      for (const path of added) initial.delete(path);
      decline(edits.map(({ path }) => resolve(root, path)));
      return null;
    }
    const changes = edits.filter((e) => e.after !== e.before);
    if (result.ok) {
      if (changes.length) lastRequest = request;
      const checked = verifiedEditProofs(result, 'CHECKED');
      for (const { path, before, after } of changes) {
        const hash = digest(after);
        allowed.set(path, hash);
        const location = { path, beforeSha256: initial.get(path), afterSha256: hash };
        markEditRange(location, before, after);
        locations.set(path, location);
        // Never carry evidence across a later check of the same target.
        proofs.delete(path);
        const proof = checked.find((p) => p.path === path && p.sourceHash === hash);
        if (proof) proofs.set(path, proof);
      }
      for (const refusal of refusals) {
        for (const { path } of changes) refusal.remaining.delete(path);
      }
      return null;
    }
    const issue = {
      code: result.code && result.code !== 'REPAIR_LIMIT' ? result.code : 'EDIT_CHECK_UNAVAILABLE',
      reason: result.reason,
      diagnostics: (result.diagnostics ?? []).map(({ path, code, line, column }) => ({ path, code, line, column })),
    };
    const deterministic = result.status === 'REJECTED' && repairable.has(issue.code);
    const transient = result.status === 'PENDING' || result.status === 'STALE';
    if (!changes.length || (!deterministic && !transient)) return stop(issue);
    if (result.status === 'STALE') stale = issue;
    refusals.push({
      issue,
      deterministic,
      remaining: new Set(changes.map((e) => e.path)),
      before: changes.map(({ path, before }) => [path, digest(before)]),
    });
    if (deterministic) {
      if (consumeRejection(root, result, edits)) {
        trustedRejections++;
        if (result.acceptance) regressions.push({ rejection: rejected + 1, ...result.acceptance });
      }
      if (++rejected >= 3)
        return stop(
          stale ?? {
            ...issue,
            code: 'REPAIR_LIMIT',
            reason: 'Stopped after three rejected proposals in this turn.',
          },
          true,
        );
    } else if (++pending >= 6) {
      return stop({ ...issue, reason: 'Workspace diagnostics remained pending or stale. Retry in a new turn.' }, true);
    }
    return null;
  }

  function finish() {
    if (finished) return finished;
    let changed = false;
    const canRead = current();
    let unconfirmed = stopped === mismatch || checking || inFlight > 0 || !canRead || !publication.matches();
    publication.release();
    const published = new Set();
    // Include rejected targets too. Null means the file was observed absent.
    // Never turn a failed read into absence or substitute proposed bytes.
    const targets = [];
    if (canRead) {
      for (const [path, before] of initial) {
        try {
          const actual = digest(readEditText(root, path));
          const location = locations.get(path);
          targets.push(location && location.afterSha256 === actual ? location : { path, beforeSha256: before, afterSha256: actual });
          if (actual !== before) changed = true;
          const expected = allowed.has(path) ? allowed.get(path) : before;
          if (actual !== expected) unconfirmed = true;
          if (allowed.has(path) && actual !== before && actual === allowed.get(path)) published.add(path);
        } catch {
          unconfirmed = true;
        }
      }
    }
    // An edit earlier in this turn may already have changed the file.
    // Reverting a tentative fix to that exact refused baseline is no repair.
    const resolved = (r) =>
      !r.remaining.size && r.before.every(([path, before]) => published.has(path) && allowed.get(path) !== before);
    const unresolved = refusals.filter((r) => !resolved(r));
    const repaired = unconfirmed ? 0 : rejected - unresolved.filter((r) => r.deterministic).length;
    const rejectionCodes = refusals.filter((r) => r.deterministic).map((r) => r.issue.code);
    const issue = unconfirmed
      ? { ...stopped, ...mismatch }
      : stopped ||
        unresolved.at(-1)?.issue ||
        (checks && !changed ? { code: 'NO_CHANGES', reason: 'The checked edits left the files unchanged.' } : null);
    const publishedProofs = issue ? [] : [...proofs.values()].filter((p) => published.has(p.path));
    finished = {
      ok: !issue,
      checks,
      ...(protocol ? { protocol } : {}),
      rejected,
      repaired,
      pending,
      localPolls,
      paths: [...initial.keys()],
      targets,
      ...(publishedProofs.length ? { proofs: publishedProofs } : {}),
      changed,
      unconfirmed,
      rejectionCodes,
      ...(regressions.length ? { regressions } : {}),
      ...issue,
    };
    if (finished.ok && changed) publication.bind(finished);
    if (finished.code === 'REPAIR_LIMIT' && trustedRejections === 3 && !unconfirmed && !changed && !repaired)
      limits.remember(root, finished);
    return finished;
  }

  return {
    begin,
    replay,
    publication,
    poll() {
      if (finished || stopped || !current()) return false;
      localPolls++;
      return true;
    },
    record,
    decline,
    declined: () => [...declined],
    stop,
    finish,
    open() {
      inFlight++;
    },
    close() {
      inFlight--;
    },
  };
}
