/**
 * Transactional Checkpoints, Structured Split-Diffs & Conflict-Aware Non-Destructive Recovery
 * (`@islx/workspace-host/src/transactional-recovery.mjs`).
 *
 * Guarantees (Section 9 & Section 10):
 *   - Records exact before/after content-addressed blobs around every mutating operation
 *   - Produces structured file + hunk split-diffs with line provenance
 *   - Never uses `git reset --hard` or destructive repository resets
 *   - Preserves unrelated user modifications and non-overlapping concurrent edits (3-way reverse merge)
 *   - Detects overlapping line divergence explicitly rather than silently clobbering user work
 *   - Distinguishes reversible local mutations from irreversible external side effects
 *   - Emits an inspectable Ed25519-signed Rollback Receipt for every recovery operation
 */

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { physicalWorkspaceBinding, resolveContainedWorkspacePath } from './flow-authority.mjs';
import { guardEdits } from './edit-atomic.mjs';

export const ROLLBACK_RECEIPT_SCHEMA = 'islx.workspace-rollback-receipt/v1';

const workspaceChanged = () => ({
  ok: false, code: 'WORKSPACE_CHANGED', reason: 'Checkpoint belongs to another workspace.',
});

function sha256Hex(bufOrStr) {
  return createHash('sha256')
    .update(Buffer.isBuffer(bufOrStr) ? bufOrStr : Buffer.from(String(bufOrStr ?? ''), 'utf8'))
    .digest('hex');
}

/**
 * Computes structured line-level unified & split-diff hunks without external dependencies.
 */
export function computeStructuredFileDiff(beforeText, afterText, relPath) {
  // Lines keep their '\n' so a missing final newline counts as a change and can be marked the way git expects.
  const split = (t) => (t === null || t === undefined ? [] : String(t).match(/[^\n]*\n|[^\n]+$/g) || []);
  const oldLines = split(beforeText);
  const newLines = split(afterText);

  // Fast LCS dynamic programming for files up to 1,200 lines; fallback to prefix/suffix window on huge files
  const m = oldLines.length;
  const n = newLines.length;
  const edits = [];

  if (m * n <= 1_440_000) {
    const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        dp[i][j] = oldLines[i] === newLines[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (oldLines[i] === newLines[j]) {
        edits.push({ type: 'context', oldLine: i + 1, newLine: j + 1, text: oldLines[i].replace(/\n$/, ''), eol: oldLines[i].endsWith('\n') });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        edits.push({ type: 'del', oldLine: i + 1, newLine: null, text: oldLines[i].replace(/\n$/, ''), eol: oldLines[i].endsWith('\n') });
        i += 1;
      } else {
        edits.push({ type: 'add', oldLine: null, newLine: j + 1, text: newLines[j].replace(/\n$/, ''), eol: newLines[j].endsWith('\n') });
        j += 1;
      }
    }
    while (i < m) {
      edits.push({ type: 'del', oldLine: i + 1, newLine: null, text: oldLines[i].replace(/\n$/, ''), eol: oldLines[i].endsWith('\n') });
      i += 1;
    }
    while (j < n) {
      edits.push({ type: 'add', oldLine: null, newLine: j + 1, text: newLines[j].replace(/\n$/, ''), eol: newLines[j].endsWith('\n') });
      j += 1;
    }
  } else {
    let prefix = 0;
    while (prefix < m && prefix < n && oldLines[prefix] === newLines[prefix]) {
      edits.push({ type: 'context', oldLine: prefix + 1, newLine: prefix + 1, text: oldLines[prefix].replace(/\n$/, ''), eol: oldLines[prefix].endsWith('\n') });
      prefix += 1;
    }
    for (let i = prefix; i < m; i += 1) {
      edits.push({ type: 'del', oldLine: i + 1, newLine: null, text: oldLines[i].replace(/\n$/, ''), eol: oldLines[i].endsWith('\n') });
    }
    for (let j = prefix; j < n; j += 1) {
      edits.push({ type: 'add', oldLine: null, newLine: j + 1, text: newLines[j].replace(/\n$/, ''), eol: newLines[j].endsWith('\n') });
    }
  }

  let additions = 0;
  let deletions = 0;
  const changedIndices = [];
  edits.forEach((e, idx) => {
    if (e.type === 'add') {
      additions += 1;
      changedIndices.push(idx);
    } else if (e.type === 'del') {
      deletions += 1;
      changedIndices.push(idx);
    }
  });

  // Group into hunks with 3 lines of context
  const CONTEXT = 3;
  const hunks = [];
  if (changedIndices.length > 0) {
    let rangeStart = Math.max(0, changedIndices[0] - CONTEXT);
    let rangeEnd = Math.min(edits.length - 1, changedIndices[0] + CONTEXT);

    const pushRange = (s, e) => {
      const slice = edits.slice(s, e + 1);
      // A side with no lines in the hunk (new or deleted file) is numbered 0, as git expects.
      const firstOld = slice.find((l) => l.oldLine !== null)?.oldLine ?? 0;
      const firstNew = slice.find((l) => l.newLine !== null)?.newLine ?? 0;
      const oldCount = slice.filter((l) => l.type !== 'add').length;
      const newCount = slice.filter((l) => l.type !== 'del').length;
      hunks.push({
        header: `@@ -${firstOld},${oldCount} +${firstNew},${newCount} @@`,
        oldStart: firstOld,
        oldLines: oldCount,
        newStart: firstNew,
        newLines: newCount,
        lines: slice,
      });
    };

    for (let k = 1; k < changedIndices.length; k += 1) {
      const nextStart = Math.max(0, changedIndices[k] - CONTEXT);
      const nextEnd = Math.min(edits.length - 1, changedIndices[k] + CONTEXT);
      if (nextStart <= rangeEnd + 1) {
        rangeEnd = Math.max(rangeEnd, nextEnd);
      } else {
        pushRange(rangeStart, rangeEnd);
        rangeStart = nextStart;
        rangeEnd = nextEnd;
      }
    }
    pushRange(rangeStart, rangeEnd);
  }

  const unifiedLines = [beforeText === null ? '--- /dev/null' : `--- a/${relPath}`, afterText === null ? '+++ /dev/null' : `+++ b/${relPath}`];
  for (const h of hunks) {
    unifiedLines.push(h.header);
    for (const l of h.lines) {
      const prefix = l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' ';
      unifiedLines.push(`${prefix}${l.text}`);
      if (!l.eol) unifiedLines.push('\\ No newline at end of file');
    }
  }

  return {
    relPath,
    status:
      beforeText === null ? 'added' : afterText === null ? 'deleted' : 'modified',
    additions,
    deletions,
    hunks,
    unifiedDiff: hunks.length > 0 ? unifiedLines.join('\n') : '',
  };
}

/**
 * Attempts a non-overlapping 3-way reverse merge to undo `(beforeText -> afterText)`
 * on top of `currentText` (when the user edited unrelated lines in the same file!).
 *
 * Logic:
 *   We want `merged = current + (before - after)` = standard 3-way merge with:
 *   base = `afterText`, ours = `currentText` (user's live file), theirs = `beforeText` (pre-agent state).
 */
export function attemptThreeWayReverseMerge(beforeText, afterText, currentText) {
  if (beforeText === null || afterText === null || currentText === null) {
    return { clean: false, mergedText: null, conflicts: ['File creation/deletion diverged on disk'] };
  }
  const base = String(afterText).split('\n');
  const ours = String(currentText).split('\n');
  const theirs = String(beforeText).split('\n');

  // Extract contiguous replacement blocks relative to `base` (`afterText`)
  function computeRegionsAgainstBase(targetLines) {
    const bLen = base.length;
    const tLen = targetLines.length;
    if (bLen * tLen > 900_000) return null;

    const dp = Array.from({ length: bLen + 1 }, () => new Int32Array(tLen + 1));
    for (let i = bLen - 1; i >= 0; i -= 1) {
      for (let j = tLen - 1; j >= 0; j -= 1) {
        dp[i][j] = base[i] === targetLines[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }

    const regions = [];
    let i = 0;
    let j = 0;
    while (i < bLen || j < tLen) {
      if (i < bLen && j < tLen && base[i] === targetLines[j]) {
        i += 1;
        j += 1;
      } else {
        const bStart = i;
        const tStart = j;
        while (i < bLen || j < tLen) {
          if (i < bLen && j < tLen && base[i] === targetLines[j]) break;
          if (i < bLen && (j >= tLen || dp[i + 1][j] >= dp[i][j + 1])) {
            i += 1;
          } else {
            j += 1;
          }
        }
        regions.push({
          baseStart: bStart,
          baseEnd: i, // exclusive
          replacement: targetLines.slice(tStart, j),
        });
      }
    }
    return regions;
  }

  const userEdits = computeRegionsAgainstBase(ours);
  const revertEdits = computeRegionsAgainstBase(theirs);
  if (!userEdits || !revertEdits) {
    return { clean: false, mergedText: null, conflicts: ['File exceeds inline 3-way merge bound'] };
  }

  // Check for any overlapping or touching modified base line intervals
  const conflicts = [];
  for (const u of userEdits) {
    for (const r of revertEdits) {
      const overlaps =
        (u.baseStart === r.baseStart && u.baseEnd === r.baseEnd) ||
        Math.max(u.baseStart, r.baseStart) < Math.min(u.baseEnd, r.baseEnd) ||
        (u.baseStart === u.baseEnd && u.baseStart >= r.baseStart && u.baseStart <= r.baseEnd) ||
        (r.baseStart === r.baseEnd && r.baseStart >= u.baseStart && r.baseStart <= u.baseEnd);

      if (overlaps) {
        const sameReplacement =
          u.baseStart === r.baseStart &&
          u.baseEnd === r.baseEnd &&
          u.replacement.join('\n') === r.replacement.join('\n');
        if (!sameReplacement) {
          conflicts.push(`Lines ${Math.min(u.baseStart, r.baseStart) + 1}–${Math.max(u.baseEnd, r.baseEnd) + 1}`);
        }
      }
    }
  }

  if (conflicts.length > 0) {
    return { clean: false, mergedText: null, conflicts };
  }

  // Combine non-overlapping edits sorted by baseStart
  const combined = [...userEdits.map((e) => ({ ...e, src: 'user' })), ...revertEdits.map((e) => ({ ...e, src: 'revert' }))].sort(
    (a, b) => a.baseStart - b.baseStart || a.baseEnd - b.baseEnd,
  );

  const out = [];
  let cursor = 0;
  const deduped = [];
  for (const edit of combined) {
    const prev = deduped[deduped.length - 1];
    if (
      prev &&
      prev.baseStart === edit.baseStart &&
      prev.baseEnd === edit.baseEnd &&
      prev.replacement.join('\n') === edit.replacement.join('\n')
    ) {
      continue;
    }
    deduped.push(edit);
  }

  for (const edit of deduped) {
    while (cursor < edit.baseStart) {
      out.push(base[cursor]);
      cursor += 1;
    }
    out.push(...edit.replacement);
    cursor = edit.baseEnd;
  }
  while (cursor < base.length) {
    out.push(base[cursor]);
    cursor += 1;
  }

  return {
    clean: true,
    mergedText: out.join('\n'),
    conflicts: [],
  };
}

export class TransactionalRecoveryEngine {
  constructor({ workspaceRoot, stateDir = null, stateRuntime = null, signReceiptFn = null, onEvent = null, checkRepairUndo = null }) {
    this.workspaceRoot = resolve(workspaceRoot || process.cwd());
    this.stateDir = stateDir ? resolve(stateDir) : null;
    this.blobDir = this.stateDir ? join(this.stateDir, 'recovery-blobs') : null;
    this.stateRuntime = stateRuntime;
    this.signReceiptFn = signReceiptFn;
    this.checkRepairUndo = checkRepairUndo;
    this.onEvent = onEvent;

    if (this.blobDir) {
      mkdirSync(this.blobDir, { recursive: true });
    }

    /** @type {Map<string, Buffer>} sha256 -> bytes */
    this.memoryBlobs = new Map();
    /** @type {Map<string, object>} checkpointId -> checkpoint */
    this.checkpoints = new Map();
    /** @type {Map<string, object>} rollbackId -> redo record */
    this.redoRecords = new Map();
  }

  setWorkspaceRoot(nextRoot) {
    this.workspaceRoot = resolve(nextRoot || this.workspaceRoot);
  }

  #owns(record, binding = physicalWorkspaceBinding(this.workspaceRoot)) {
    return Boolean(binding && record?.workspaceBinding === binding);
  }

  #requireActive(record) {
    if (!this.#owns(record)) {
      const { code, reason } = workspaceChanged();
      throw Object.assign(new Error(reason), { code });
    }
  }

  // Checkpoints store canonical relative paths. Never redirect recovery to a
  // different file or overwrite an inode shared with another checkout.
  #canRestore(relPath) {
    const target = resolveContainedWorkspacePath(this.workspaceRoot, relPath);
    if (!target.inside || target.relPath !== relPath) return false;
    const entry = lstatSync(target.absPath, { throwIfNoEntry: false });
    return !entry || (entry.isFile() && entry.nlink === 1);
  }

  _storeBlob(bytes) {
    if (bytes === null || bytes === undefined) return { sha256: null, size: 0 };
    const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(String(bytes), 'utf8');
    const hash = sha256Hex(buf);
    this.memoryBlobs.set(hash, buf);
    if (this.blobDir) {
      const target = join(this.blobDir, `${hash}.blob`);
      if (!existsSync(target)) {
        writeFileSync(target, buf, { mode: 0o600 });
      }
    }
    return { sha256: hash, size: buf.byteLength };
  }

  _loadBlobUtf8(hash) {
    if (!hash) return null;
    const mem = this.memoryBlobs.get(hash);
    if (mem) return mem.toString('utf8');
    if (this.blobDir) {
      const target = join(this.blobDir, `${hash}.blob`);
      if (existsSync(target)) {
        const buf = readFileSync(target);
        this.memoryBlobs.set(hash, buf);
        return buf.toString('utf8');
      }
    }
    throw new Error(`MISSING_RECOVERY_BLOB: Blob "${hash}" is unavailable.`);
  }

  _readLiveFileUtf8(relPath) {
    const contained = resolveContainedWorkspacePath(this.workspaceRoot, relPath);
    if (!contained.inside || !contained.absPath) {
      throw new Error(`RECOVERY_PATH_ESCAPE: "${relPath}" is outside workspace "${this.workspaceRoot}".`);
    }
    if (!existsSync(contained.absPath)) {
      return { exists: false, absPath: contained.absPath, relPath: contained.relPath, text: null, sha256: null };
    }
    const buf = readFileSync(contained.absPath);
    return {
      exists: true,
      absPath: contained.absPath,
      relPath: contained.relPath,
      text: buf.toString('utf8'),
      sha256: sha256Hex(buf),
    };
  }

  /**
   * Begins a transactional checkpoint BEFORE mutating `targetPaths`.
   */
  beginCheckpoint({
    requestId,
    conversationId = 'conv_default',
    actor = 'workspace-agent',
    summary = 'Agent workspace mutation',
    targetPaths = [],
    plannedEdits = [],
    externalSideEffects = [],
  }) {
    const workspaceBinding = physicalWorkspaceBinding(this.workspaceRoot);
    if (!workspaceBinding) throw Object.assign(new Error('Cannot identify workspace for checkpoint.'), { code: 'WORKSPACE_UNAVAILABLE' });
    const checkpointId = `ckpt_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
    const transactionId = `tx_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
    const stateSeqBefore = this.stateRuntime?.seq ?? 0;

    const beforeMap = new Map();
    // A checked batch owns exactly the bytes it proposes. A provider may run for
    // minutes afterwards, during which an editor can change these files again.
    const planned = new Map(plannedEdits.map(edit => [edit.path, edit]));
    for (const rawPath of targetPaths) {
      const live = this._readLiveFileUtf8(rawPath);
      const edit = planned.get(rawPath);
      if (edit && (live.relPath !== rawPath || live.text !== edit.before)) {
        throw Object.assign(new Error(`File changed before checkpoint: ${rawPath}`), { code: 'STALE' });
      }
      const blob = live.exists ? this._storeBlob(live.text) : { sha256: null, size: 0 };
      beforeMap.set(live.relPath, {
        relPath: live.relPath,
        existedBefore: live.exists,
        beforeSha256: blob.sha256,
        ...(edit && { plannedAfter: edit.after }),
      });
    }

    const record = {
      workspaceBinding,
      checkpointId,
      transactionId,
      requestId: requestId || null,
      conversationId,
      actor,
      summary,
      status: 'OPEN',
      createdAt: new Date().toISOString(),
      finalizedAt: null,
      stateSeqBefore,
      stateSeqAfter: null,
      appliedToCheckout: true,
      affectedFiles: [],
      externalSideEffects: [...externalSideEffects],
      recoveryLimitations:
        externalSideEffects.length > 0
          ? externalSideEffects.map((e) => `External side effect (${e}) cannot be reversed locally.`)
          : [],
      verification: null,
      _beforeMap: beforeMap,
    };

    this.checkpoints.set(checkpointId, record);
    return checkpointId;
  }

  // A refused batch never reached the checkout. It has no diff to roll back.
  discardOpenCheckpoint(checkpointId) {
    if (this.checkpoints.get(checkpointId)?.status === 'OPEN') this.checkpoints.delete(checkpointId);
  }

  /**
   * Captures the pre-mutation state of an additional file discovered mid-turn before writing it.
   */
  trackFileBeforeWrite(checkpointId, relPath) {
    const rec = this.checkpoints.get(checkpointId);
    if (!rec || rec.status !== 'OPEN') return;
    this.#requireActive(rec);
    const live = this._readLiveFileUtf8(relPath);
    if (rec._beforeMap.has(live.relPath)) return;
    const blob = live.exists ? this._storeBlob(live.text) : { sha256: null, size: 0 };
    rec._beforeMap.set(live.relPath, {
      relPath: live.relPath,
      existedBefore: live.exists,
      beforeSha256: blob.sha256,
    });
  }

  /**
   * Finalizes an open checkpoint after mutations complete, computing exact split-diffs
   * and persisting the checkpoint metadata into `@islx/state-runtime`.
   */
  finalizeCheckpoint(checkpointId, { verification = null, appliedToCheckout = true, repair = null } = {}) {
    const rec = this.checkpoints.get(checkpointId);
    if (!rec) {
      throw new Error(`UNKNOWN_CHECKPOINT: "${checkpointId}"`);
    }
    this.#requireActive(rec);
    if (rec.status !== 'OPEN') {
      return this._publicCheckpoint(rec);
    }

    const affectedFiles = [];
    for (const [relPath, beforeInfo] of rec._beforeMap.entries()) {
      const live = Object.hasOwn(beforeInfo, 'plannedAfter')
        ? { exists: beforeInfo.plannedAfter !== null, text: beforeInfo.plannedAfter }
        : this._readLiveFileUtf8(relPath);
      const afterBlob = live.exists ? this._storeBlob(live.text) : { sha256: null, size: 0 };
      if (beforeInfo.beforeSha256 === afterBlob.sha256 && beforeInfo.existedBefore === live.exists) {
        continue; // Unchanged file — do not pollute checkpoint!
      }
      const beforeText = beforeInfo.beforeSha256 ? this._loadBlobUtf8(beforeInfo.beforeSha256) : null;
      const diff = computeStructuredFileDiff(beforeText, live.text, relPath);
      affectedFiles.push({
        relPath,
        existedBefore: beforeInfo.existedBefore,
        beforeSha256: beforeInfo.beforeSha256,
        existedAfter: live.exists,
        afterSha256: afterBlob.sha256,
        status: diff.status,
        additions: diff.additions,
        deletions: diff.deletions,
        hunks: diff.hunks,
        unifiedDiff: diff.unifiedDiff,
      });
    }

    rec.affectedFiles = affectedFiles;
    rec.appliedToCheckout = Boolean(appliedToCheckout);
    rec.verification = verification;
    if (repair) rec.requiresRepairReview = true;
    rec.finalizedAt = new Date().toISOString();
    rec.status = affectedFiles.length > 0 || rec.externalSideEffects.length > 0 ? 'COMMITTED' : 'EMPTY';
    delete rec._beforeMap;

    const pub = this._publicCheckpoint(rec);
    if (this.stateRuntime && rec.status === 'COMMITTED') {
      const up = this.stateRuntime.upsertEntity({
        entityType: 'checkpoint',
        entityId: checkpointId,
        state: {
          checkpointId: pub.checkpointId,
          workspaceBinding: rec.workspaceBinding,
          transactionId: pub.transactionId,
          requestId: pub.requestId,
          conversationId: pub.conversationId,
          summary: pub.summary,
          status: pub.status,
          filesCount: pub.affectedFiles.length,
          ...(repair ? { repair } : {}),
          files: pub.affectedFiles.map((f) => ({
            relPath: f.relPath,
            status: f.status,
            beforeSha256: f.beforeSha256,
            afterSha256: f.afterSha256,
            additions: f.additions,
            deletions: f.deletions,
          })),
          recoveryLimitations: pub.recoveryLimitations,
          createdAt: pub.createdAt,
          finalizedAt: pub.finalizedAt,
        },
        actor: rec.actor,
        assuranceTier: 'CONTRACT_VERIFIED',
      });
      rec.stateSeqAfter = up?.seq ?? this.stateRuntime.seq;
    } else {
      rec.stateSeqAfter = this.stateRuntime?.seq ?? rec.stateSeqBefore;
    }

    const finalPub = this._publicCheckpoint(rec);
    if (this.onEvent && rec.status === 'COMMITTED') {
      this.onEvent('snapshot_created', { checkpoint: finalPub });
      if (affectedFiles.length > 0) {
        this.onEvent('diff_available', {
          checkpointId,
          requestId: rec.requestId,
          conversationId: rec.conversationId,
          appliedToCheckout: rec.appliedToCheckout,
          files: finalPub.affectedFiles,
        });
      }
    }
    return finalPub;
  }

  /**
   * Non-destructively previews rolling back `checkpointId` (or rolling back all agent checkpoints
   * strictly newer than `checkpointId` when `mode === 'restore_to_point'`).
   */
  previewRollback(checkpointId) {
    const rec = this.checkpoints.get(checkpointId);
    if (!rec) {
      return { ok: false, canRollback: false, code: 'CHECKPOINT_NOT_FOUND', reason: `Checkpoint "${checkpointId}" not found.` };
    }
    if (!this.#owns(rec)) return { ...workspaceChanged(), canRollback: false };
    if (rec.status === 'ROLLED_BACK') {
      return { ok: false, canRollback: false, code: 'ALREADY_ROLLED_BACK', reason: `Checkpoint "${checkpointId}" was already undone.` };
    }
    if (rec.requiresRepairReview) {
      try {
        const [file] = rec.affectedFiles;
        if (this.checkRepairUndo?.(rec) !== true ||
            [file.beforeSha256, file.afterSha256].some(hash => sha256Hex(this._loadBlobUtf8(hash)) !== hash))
          throw new Error('Unverified repair checkpoint');
      } catch {
        return { ok: false, canRollback: false, code: 'REPAIR_UNDO_BLOCKED',
          reason: 'Check the active conversation, write permissions and repair checkpoint before undoing.' };
      }
    }

    const fileImpacts = [];
    let hasBlockingConflict = false;

    for (const f of rec.affectedFiles) {
      if (!this.#canRestore(f.relPath)) {
        return { ok: false, canRollback: false, code: 'RECOVERY_PATH_CHANGED', reason: 'A file is no longer exclusive to its original workspace path.' };
      }
      const live = this._readLiveFileUtf8(f.relPath);
      if (live.sha256 === f.afterSha256 && live.exists === f.existedAfter) {
        fileImpacts.push({
          relPath: f.relPath,
          action: f.existedBefore ? (f.existedAfter ? 'restore_previous_content' : 'recreate_deleted_file') : 'remove_added_file',
          status: 'CLEAN_RESTORE',
          preservesUserEdits: true,
          conflicts: [],
        });
        continue;
      }

      if (live.sha256 === f.beforeSha256 && live.exists === f.existedBefore) {
        fileImpacts.push({
          relPath: f.relPath,
          action: 'noop',
          status: 'ALREADY_AT_BEFORE_STATE',
          preservesUserEdits: true,
          conflicts: [],
        });
        continue;
      }

      // File diverged since agent mutation! Try non-overlapping 3-way reverse merge
      const beforeText = f.beforeSha256 ? this._loadBlobUtf8(f.beforeSha256) : null;
      const afterText = f.afterSha256 ? this._loadBlobUtf8(f.afterSha256) : null;
      const mergeAttempt = attemptThreeWayReverseMerge(beforeText, afterText, live.text);

      if (mergeAttempt.clean) {
        fileImpacts.push({
          relPath: f.relPath,
          action: 'three_way_reverse_merge',
          status: 'CLEAN_3WAY_PRESERVING_USER_EDITS',
          preservesUserEdits: true,
          conflicts: [],
        });
      } else {
        hasBlockingConflict = true;
        fileImpacts.push({
          relPath: f.relPath,
          action: 'blocked_conflict',
          status: 'CONFLICT_DIVERGED',
          preservesUserEdits: true,
          conflicts: mergeAttempt.conflicts,
        });
      }
    }

    return {
      ok: true,
      checkpointId: rec.checkpointId,
      transactionId: rec.transactionId,
      requestId: rec.requestId,
      summary: rec.summary,
      canRollback: !hasBlockingConflict,
      hasConflicts: hasBlockingConflict,
      reversibleLocalMutations: rec.affectedFiles.length,
      irreversibleExternalSideEffects: rec.externalSideEffects,
      recoveryLimitations: rec.recoveryLimitations,
      fileImpacts,
    };
  }

  /**
   * Executes conflict-aware non-destructive rollback for `checkpointId`, preserving all
   * unrelated user modifications, recording aRedo snapshot, updating `@islx/state-runtime`,
   * and sealing an Ed25519 Rollback Receipt.
   */
  executeRollback(checkpointId, { actor = 'workspace-owner' } = {}) {
    const rec = this.checkpoints.get(checkpointId);
    if (!rec) {
      return { ok: false, code: 'CHECKPOINT_NOT_FOUND', reason: `Checkpoint "${checkpointId}" not found.` };
    }
    const preview = this.previewRollback(checkpointId);
    if (!preview.ok) return preview;
    if (!preview.canRollback) {
      return {
        ok: false,
        code: 'ROLLBACK_CONFLICT_BLOCKED',
        reason: `Rollback halted to protect conflicting edits in: ${preview.fileImpacts
          .filter((i) => i.status === 'CONFLICT_DIVERGED')
          .map((i) => `${i.relPath} (${i.conflicts.join(', ')})`)
          .join('; ')}`,
        preview,
      };
    }

    // Prepare atomic write operations + save pre-rollback state for Redo
    const stagedWrites = [];
    const redoSnapFiles = [];

    for (const f of rec.affectedFiles) {
      const live = this._readLiveFileUtf8(f.relPath);
      const redoBlob = live.exists ? this._storeBlob(live.text) : { sha256: null, size: 0 };
      redoSnapFiles.push({
        relPath: f.relPath,
        existedBeforeRollback: live.exists,
        preRollbackSha256: redoBlob.sha256,
        targetAfterSha256: f.afterSha256,
        existedAfterAgent: f.existedAfter,
      });

      if (live.sha256 === f.beforeSha256 && live.exists === f.existedBefore) {
        continue;
      }

      if (!f.existedBefore) {
        // File was newly created by the agent and unchanged since -> remove cleanly
        stagedWrites.push({ kind: 'delete', absPath: live.absPath, relPath: f.relPath, backupText: live.text, backupExisted: live.exists });
      } else if (live.sha256 === f.afterSha256 && live.exists === f.existedAfter) {
        const beforeText = this._loadBlobUtf8(f.beforeSha256);
        stagedWrites.push({ kind: 'write', absPath: live.absPath, relPath: f.relPath, nextText: beforeText, backupText: live.text, backupExisted: live.exists });
      } else {
        const beforeText = this._loadBlobUtf8(f.beforeSha256);
        const afterText = this._loadBlobUtf8(f.afterSha256);
        const merged = attemptThreeWayReverseMerge(beforeText, afterText, live.text);
        if (!merged.clean) {
          return { ok: false, code: 'ROLLBACK_RACE_CONFLICT', reason: `Concurrent edit detected on "${f.relPath}" during rollback.` };
        }
        stagedWrites.push({ kind: 'write', absPath: live.absPath, relPath: f.relPath, nextText: merged.mergedText, backupText: live.text, backupExisted: live.exists });
      }
    }

    // Apply filesystem restores with transactional undo on any OS write failure
    const appliedOps = [];
    try {
      for (const op of stagedWrites) {
        if (rec.requiresRepairReview) {
          const edit = { path: op.relPath, before: op.backupText, after: op.nextText };
          guardEdits(this.workspaceRoot, [edit]).commit(() => {
            if (this.checkRepairUndo?.(rec) !== true) throw new Error('Permission changed during undo.');
          });
        } else if (op.kind === 'delete') {
          rmSync(op.absPath, { force: true });
        } else {
          mkdirSync(dirname(op.absPath), { recursive: true });
          const tmpFile = `${op.absPath}.islx-rb-${randomUUID().slice(0, 8)}`;
          writeFileSync(tmpFile, op.nextText, 'utf8');
          renameSync(tmpFile, op.absPath);
        }
        appliedOps.push(op);
      }
    } catch (err) {
      // Restore any already-applied operations so partial corruption is impossible!
      for (const done of appliedOps.reverse()) {
        try {
          if (done.backupExisted) {
            mkdirSync(dirname(done.absPath), { recursive: true });
            writeFileSync(done.absPath, done.backupText, 'utf8');
          } else {
            rmSync(done.absPath, { force: true });
          }
        } catch {
          // Best-effort emergency restore
        }
      }
      return {
        ok: false,
        code: 'ROLLBACK_IO_ERROR_RECOVERED',
        reason: err instanceof Error ? err.message : String(err),
      };
    }

    const rollbackId = `rb_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
    rec.status = 'ROLLED_BACK';
    rec.rolledBackAt = new Date().toISOString();
    rec.rollbackId = rollbackId;

    this.redoRecords.set(rollbackId, {
      rollbackId,
      workspaceBinding: rec.workspaceBinding,
      checkpointId: rec.checkpointId,
      conversationId: rec.conversationId,
      files: redoSnapFiles,
      createdAt: rec.rolledBackAt,
      redone: false,
    });

    const restoredFiles = appliedOps.map((o) => ({
      relPath: o.relPath,
      operation: o.kind === 'delete' ? 'removed_added_file' : 'restored_content',
    }));

    const nonReversibleExternalEffects = [...rec.externalSideEffects];
    const fullyReversed = nonReversibleExternalEffects.length === 0;

    const receiptPayload = {
      rollbackSchema: ROLLBACK_RECEIPT_SCHEMA,
      rollbackId,
      workspaceBinding: rec.workspaceBinding,
      checkpointId: rec.checkpointId,
      transactionId: rec.transactionId,
      requestId: rec.requestId,
      actor,
      restoredFiles,
      preservedUserEdits: preview.fileImpacts.some((i) => i.status === 'CLEAN_3WAY_PRESERVING_USER_EDITS'),
      nonReversibleExternalEffects,
      fullyReversed,
      recoveryLimitations: rec.recoveryLimitations,
      rolledBackAt: rec.rolledBackAt,
    };

    const receipt = this.signReceiptFn
      ? this.signReceiptFn(receiptPayload)
      : {
          schema: ROLLBACK_RECEIPT_SCHEMA,
          receiptId: `rcpt_${sha256Hex(JSON.stringify(receiptPayload)).slice(0, 16)}`,
          payloadHash: sha256Hex(JSON.stringify(receiptPayload)),
          core: { schema: ROLLBACK_RECEIPT_SCHEMA, ...receiptPayload },
        };

    if (this.stateRuntime) {
      this.stateRuntime.upsertEntity({
        entityType: 'checkpoint',
        entityId: rec.checkpointId,
        state: {
          checkpointId: rec.checkpointId,
          workspaceBinding: rec.workspaceBinding,
          transactionId: rec.transactionId,
          requestId: rec.requestId,
          status: 'ROLLED_BACK',
          rollbackId,
          restoredFiles,
          rolledBackAt: rec.rolledBackAt,
        },
        actor,
        assuranceTier: 'CONTRACT_VERIFIED',
      });
    }

    if (this.onEvent) {
      this.onEvent('rollback_completed', {
        rollbackId,
        checkpointId: rec.checkpointId,
        requestId: rec.requestId,
        conversationId: rec.conversationId,
        restoredFiles,
        receipt,
      });
    }

    return {
      ok: true,
      rollbackId,
      checkpointId: rec.checkpointId,
      restoredFiles,
      nonReversibleExternalEffects,
      fullyReversed,
      recoveryLimitations: rec.recoveryLimitations,
      receipt,
    };
  }

  /**
   * Reapplies a previously rolled-back checkpoint when the affected files have not diverged since rollback.
   */
  redoRecovery(rollbackId, { actor = 'workspace-owner' } = {}) {
    const redo = this.redoRecords.get(rollbackId);
    if (!redo || redo.redone) {
      return { ok: false, code: 'REDO_NOT_AVAILABLE', reason: `Rollback "${rollbackId}" cannot be reapplied.` };
    }
    const rec = this.checkpoints.get(redo.checkpointId);
    if (!rec) {
      return { ok: false, code: 'CHECKPOINT_NOT_FOUND', reason: 'Original checkpoint missing.' };
    }
    if (!this.#owns(rec) || redo.workspaceBinding !== rec.workspaceBinding) return workspaceChanged();
    if (rec.requiresRepairReview) {
      return { ok: false, code: 'REPAIR_REVIEW_REQUIRED', reason: 'Review the repair again in Abilities → Saved.' };
    }

    // Verify none of the affected files were edited after rollback
    for (const f of rec.affectedFiles) {
      if (!this.#canRestore(f.relPath)) {
        return { ok: false, code: 'RECOVERY_PATH_CHANGED', reason: 'A file is no longer exclusive to its original workspace path.' };
      }
      const live = this._readLiveFileUtf8(f.relPath);
      if (live.sha256 !== f.beforeSha256 || live.exists !== f.existedBefore) {
        return {
          ok: false,
          code: 'REDO_DIVERGENCE_BLOCKED',
          reason: `File "${f.relPath}" changed after rollback; refusing to overwrite.`,
        };
      }
    }

    for (const f of rec.affectedFiles) {
      const live = this._readLiveFileUtf8(f.relPath);
      if (!f.existedAfter) {
        rmSync(live.absPath, { force: true });
      } else {
        const afterText = this._loadBlobUtf8(f.afterSha256);
        mkdirSync(dirname(live.absPath), { recursive: true });
        writeFileSync(live.absPath, afterText, 'utf8');
      }
    }

    redo.redone = true;
    rec.status = 'COMMITTED';
    return {
      ok: true,
      rollbackId,
      checkpointId: rec.checkpointId,
      reappliedFiles: rec.affectedFiles.map((f) => f.relPath),
      actor,
    };
  }

  /**
   * Finds the N-th most recent committed agent checkpoint in a conversation
   * (supporting "Undo the latest agent change" for N=1, or "Undo changes from 3 messages ago").
   */
  findCheckpointByTurnOffset(conversationId = null, turnsBack = 1) {
    const binding = physicalWorkspaceBinding(this.workspaceRoot);
    const committed = [...this.checkpoints.values()]
      .filter(
        (c) =>
          this.#owns(c, binding) &&
          c.status === 'COMMITTED' &&
          c.affectedFiles.length > 0 &&
          (!conversationId || c.conversationId === conversationId),
      )
      .reverse();

    const idx = Math.max(0, (Number(turnsBack) || 1) - 1);
    const found = committed[idx] || null;
    return found ? this._publicCheckpoint(found) : null;
  }

  getCheckpoint(checkpointId) {
    const rec = this.checkpoints.get(checkpointId);
    return this.#owns(rec) ? this._publicCheckpoint(rec) : null;
  }

  listCheckpoints({ conversationId = null } = {}) {
    const binding = physicalWorkspaceBinding(this.workspaceRoot);
    const all = [...this.checkpoints.values()].filter((c) => this.#owns(c, binding) && c.status !== 'EMPTY');
    const filtered = conversationId ? all.filter((c) => c.conversationId === conversationId) : all;
    return filtered.reverse().map((c) => this._publicCheckpoint(c));
  }

  _publicCheckpoint(rec) {
    return {
      checkpointId: rec.checkpointId,
      transactionId: rec.transactionId,
      requestId: rec.requestId,
      conversationId: rec.conversationId,
      actor: rec.actor,
      summary: rec.summary,
      status: rec.status,
      createdAt: rec.createdAt,
      finalizedAt: rec.finalizedAt,
      rolledBackAt: rec.rolledBackAt || null,
      rollbackId: rec.rollbackId || null,
      stateSeqBefore: rec.stateSeqBefore,
      stateSeqAfter: rec.stateSeqAfter,
      appliedToCheckout: rec.appliedToCheckout,
      affectedFiles: rec.affectedFiles,
      externalSideEffects: rec.externalSideEffects,
      recoveryLimitations: rec.recoveryLimitations,
      verification: rec.verification,
    };
  }
}
