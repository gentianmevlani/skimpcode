// Desktop wire types from ISLX Core d779188. No runtime implementations are bundled here.
export interface WorktreeInfo {
  readonly path: string;
  /** Folder name, e.g. `.wt-h5-telemetry`. */
  readonly name: string;
  /** null = detached HEAD. */
  readonly branch: string | null;
  readonly head: string;
  readonly isMain: boolean;
  /** The folder is gone; `git worktree prune` would drop it. */
  readonly prunable: boolean;
  /** The hub watches this checkout. */
  readonly listed: boolean;
  readonly guarded: boolean;
  /** When the guard last logged a decision here (an agent acted in this checkout). */
  readonly lastAgentActivity?: string;
}

export interface CodeMapHit {
  readonly symbolId: string;
  readonly name: string;
  readonly kind: string;
  readonly file: string;
  readonly line: number;
  readonly exported: boolean;
  readonly score: number;
}

export interface CodeMapImpact {
  readonly target: { readonly file?: string; readonly symbolId?: string };
  readonly direction: 'upstream' | 'downstream' | 'both';
  /** False when the target names no file or symbol in the map. */
  readonly found: boolean;
  readonly fileCount: number;
  readonly impacted: readonly { readonly symbolId: string; readonly name: string; readonly kind: string; readonly file: string; readonly line: number; readonly depth: number; readonly risk: string }[];
  readonly total: number;
  readonly byRisk: Readonly<Record<string, number>>;
  readonly files: readonly string[];
}

export interface GitFileDiff {
  readonly path: string;
  readonly oldPath?: string;
  readonly status: 'added' | 'modified' | 'deleted' | 'renamed';
  readonly additions: number;
  readonly deletions: number;
  readonly patch: string;
}

export interface GitDiffSummary {
  readonly root: string;
  readonly branch: string;
  readonly clean: boolean;
  readonly totalAdditions: number;
  readonly totalDeletions: number;
  readonly files: readonly GitFileDiff[];
  readonly rawDiff: string;
  readonly diffHash: string;
}

export interface PreviewRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface HubBridge {
  listWorktrees(root: string): Promise<WorktreeInfo[]>;
  gitDiff(root: string, options?: { staged?: boolean }): Promise<GitDiffSummary>;
}
