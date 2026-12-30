/**
 * Repo safety for AI sessions: checkpoints (a snapshot of the working tree
 * you can go back to) and locked paths (files and folders agents must not
 * touch, written as ordinary Volition rules).
 *
 * Types and channel names only; main (electron/checkpoints.ts,
 * electron/locked-paths.ts, electron/repo-safety.ts) and the renderer share them.
 */

export const REPO_SAFETY_CHANNELS = {
  checkpointList: 'hub:checkpoint-list',
  checkpointCreate: 'hub:checkpoint-create',
  checkpointRestore: 'hub:checkpoint-restore',
  checkpointDelete: 'hub:checkpoint-delete',
  checkpointDiff: 'hub:checkpoint-diff',
  lockedPathsGet: 'hub:locked-paths-get',
  lockedPathAdd: 'hub:locked-path-add',
  lockedPathRemove: 'hub:locked-path-remove',
  lockedPathPick: 'hub:locked-path-pick',
} as const;

// ── Checkpoints ──────────────────────────────────────────────────────────────

export type CheckpointKind = 'manual' | 'before-restore';

export interface Checkpoint {
  /** Lowercase letters, digits and dashes; the ref is refs/wholestack/checkpoints/<id>. */
  readonly id: string;
  readonly label: string;
  /** ISO time it was saved. */
  readonly createdAt: string;
  readonly kind: CheckpointKind;
  /** The snapshot commit (never on a branch). */
  readonly commit: string;
  /** HEAD when it was saved, or null in a repo with no commits yet. */
  readonly head: string | null;
}

export interface CheckpointList {
  /** False when the folder is not inside a Git repository; `reason` says why. */
  readonly supported: boolean;
  readonly reason?: string;
  /** Newest first. */
  readonly checkpoints: readonly Checkpoint[];
}

export type CheckpointFileChange = 'restore' | 'change' | 'remove';

export interface CheckpointDiff {
  readonly id: string;
  /**
   * What going back would do to each file, relative to now:
   *   restore: it is gone now and comes back
   *   change:  its content goes back to the checkpoint's
   *   remove:  it did not exist at the checkpoint and is deleted
   */
  readonly files: readonly { readonly path: string; readonly change: CheckpointFileChange }[];
  /** Totals before the list was capped. */
  readonly totals: { readonly restore: number; readonly change: number; readonly remove: number };
  readonly truncated: boolean;
}

export interface CheckpointRestoreResult {
  readonly ok: boolean;
  readonly message: string;
  /** The checkpoint of the state just before going back. */
  readonly safety: Checkpoint | null;
  readonly restored: number;
  readonly removed: number;
}

// ── Locked paths ─────────────────────────────────────────────────────────────

export type LockedPathKind = 'file' | 'folder' | 'glob';

export interface LockedPath {
  /** Repo-relative, `/` separators, no trailing slash. `*` and `**` only for globs. */
  readonly pattern: string;
  readonly kind: LockedPathKind;
}

export interface LockedPathsView {
  readonly ok: boolean;
  /** Why the last change was refused, or why the rules cannot be read. Nothing was saved. */
  readonly error?: string;
  readonly locks: readonly LockedPath[];
  /** The rule actions each lock is written onto (edit_file, delete_recursive). */
  readonly actions: readonly string[];
  /** "edit code" is blocked outright, so locks add nothing. */
  readonly editBlocked: boolean;
}

/** The bridge half; HubBridge extends it. */
export interface RepoSafetyBridge {
  checkpointList(root: string): Promise<CheckpointList>;
  /** Snapshots tracked and untracked files (respecting .gitignore) without touching the index, HEAD or branches. */
  checkpointCreate(root: string, label: string): Promise<Checkpoint>;
  /** Saves a "before going back" checkpoint, then puts files back as they were. HEAD and branches never move. */
  checkpointRestore(root: string, id: string): Promise<CheckpointRestoreResult>;
  checkpointDelete(root: string, id: string): Promise<CheckpointList>;
  /** What going back to this checkpoint would change, file by file. Read-only. */
  checkpointDiff(root: string, id: string): Promise<CheckpointDiff>;
  lockedPathsGet(root: string): Promise<LockedPathsView>;
  /** `kind` is a hint from the picker; typed paths are classified on disk. */
  lockedPathAdd(root: string, pattern: string, kind?: LockedPathKind): Promise<LockedPathsView>;
  lockedPathRemove(root: string, lock: LockedPath): Promise<LockedPathsView>;
  /** Native picker opened in the repo; returns a repo-relative path, or null when cancelled or outside the repo. */
  lockedPathPick(root: string, kind: 'file' | 'folder'): Promise<string | null>;
}
