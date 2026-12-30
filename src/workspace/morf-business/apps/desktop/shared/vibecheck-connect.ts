/**
 * Scan › Connect: VibeCheck synced into a repository, the way the VS Code
 * extension does it. Connecting runs the VibeCheck CLI in the repo
 * (`vibecheck init --no-guided`, then `vibecheck truthpack --json`), which
 * writes the truthpack (routes, env, auth, contracts) under `.vibecheck/` and
 * the agent preset (rules and context AI tools read on their own).
 *
 * Types and channel names only; main (electron/vibecheck-connect.ts) and the
 * renderer (src/components/scan/ConnectGate.tsx) share them.
 */

export const VIBECHECK_CONNECT_CHANNELS = {
  vibecheckConnectStatus: 'hub:vibecheck-connect-status',
  vibecheckConnect: 'hub:vibecheck-connect',
  vibecheckDisconnect: 'hub:vibecheck-disconnect',
  truthpackGet: 'hub:truthpack-get',
  truthpackRefresh: 'hub:truthpack-refresh',
  vibecheckContextSync: 'hub:vibecheck-context-sync',
  vibecheckIgnoreList: 'hub:vibecheck-ignore-list',
  vibecheckUnignore: 'hub:vibecheck-unignore',
  vibecheckHookInstall: 'hub:vibecheck-hook-install',
  vibecheckHookRemove: 'hub:vibecheck-hook-remove',
  vibecheckMcpStatus: 'hub:vibecheck-mcp-status',
  vibecheckMcpSetup: 'hub:vibecheck-mcp-setup',
  vibecheckMcpRemove: 'hub:vibecheck-mcp-remove',
} as const;

/** Where the VibeCheck CLI was found, or why it was not. */
export interface VibecheckCliState {
  readonly available: boolean;
  /** Absolute path of the bundle that will run. */
  readonly path: string | null;
  /** Plain-language reason and the fix, when unavailable. */
  readonly message: string | null;
}

export interface TruthpackCounts {
  readonly routes: number;
  readonly envVars: number;
  readonly authRules: number;
  readonly contracts: number;
}

export interface VibecheckConnectStatus {
  readonly root: string;
  /** Config and truthpack both present: the Scan views open without the Connect screen. */
  readonly connected: boolean;
  /**
   * connected: config and truthpack. partial: the setup step ran (config and the agent preset are there)
   * but the truthpack is missing, so only "Write the truthpack" needs retrying. none: not connected.
   */
  readonly stage: 'connected' | 'partial' | 'none';
  readonly cli: VibecheckCliState;
  /** `.vibecheck/config.json` (or a legacy root config) exists. */
  readonly config: boolean;
  readonly truthpack: { readonly present: boolean; readonly generatedAt: string | null; readonly counts: TruthpackCounts | null };
  readonly agentPreset: {
    /** `.vibecheck/agents.lock.json` exists. */
    readonly installed: boolean;
    /** Files the lock lists (excluding the CLAUDE.md block). */
    readonly files: number;
    /** Of those, still present on disk. */
    readonly present: number;
    /** CLAUDE.md carries the managed VibeCheck block. */
    readonly managedBlock: boolean;
  };
  /** Context files written by Sync context, recognised by the VibeCheck embed marker. */
  readonly context: { readonly agentsMd: boolean; readonly cursorRule: boolean };
  /** `.gitignore` keeps `.vibecheck/` out of commits. */
  readonly gitignored: boolean;
  readonly hook: CommitHookState;
}

export interface CommitHookState {
  /** False when the repo has no `.git` directory (worktree files or none). */
  readonly supported: boolean;
  /** A pre-commit hook exists. */
  readonly exists: boolean;
  /** That hook is the CommitShield one this app writes. */
  readonly ours: boolean;
  /** Why the hook cannot be installed here, when it cannot. */
  readonly blockedReason: string | null;
  /** The exact script Install would write, shown before the owner clicks. */
  readonly preview: string | null;
}

export interface VibecheckConnectOptions {
  /** Install the agent preset (.claude, .cursor, Copilot, CLAUDE.md block). Default true. */
  readonly agentPreset?: boolean;
  /** Add the VibeCheck MCP server to these clients' configs in this repo. Default none. */
  readonly mcpClients?: readonly McpClient[];
}

/** AI tools whose per-repo MCP config Morf can add VibeCheck to. */
export type McpClient = 'cursor' | 'vscode' | 'claude';

export interface McpClientState {
  readonly client: McpClient;
  readonly label: string;
  /** Repo-relative config file. */
  readonly file: string;
  /**
   * configured: our pinned entry is there. other: a `vibecheck` server someone else wrote.
   * outdated: an older entry Morf wrote, untouched since; Add rewrites it.
   * absent: no entry (or no file). unreadable: not plain JSON, a link, or outside the repo.
   */
  readonly state: 'configured' | 'outdated' | 'other' | 'absent' | 'unreadable';
  /** Morf wrote it (listed in .vibecheck/mcp.lock.json), so Disconnect takes it out. */
  readonly recorded: boolean;
  readonly message: string | null;
}

export interface VibecheckMcpStatus {
  /** The exact package and version the entry runs, e.g. @vibecheck-ai/mcp@26.1.0. */
  readonly package: string;
  readonly clients: readonly McpClientState[];
}

export interface McpSetupOutcome {
  readonly client: McpClient;
  readonly file: string;
  readonly outcome: 'added' | 'updated' | 'already' | 'left-alone' | 'refused' | 'removed';
  readonly message: string;
}

export interface VibecheckMcpResult {
  readonly outcomes: readonly McpSetupOutcome[];
  readonly status: VibecheckMcpStatus;
}

export interface VibecheckConnectStep {
  /** gitignore: the `.vibecheck/` line Connect adds to `.gitignore` (creating the file when there is none). */
  readonly id: 'init' | 'gitignore' | 'truthpack' | 'mcp';
  readonly ok: boolean;
  /** Repo-relative files this step created or changed. */
  readonly written: readonly string[];
  /** The CLI's own words when the step failed. */
  readonly error?: string;
}

export interface VibecheckConnectResult {
  readonly ok: boolean;
  readonly steps: readonly VibecheckConnectStep[];
  readonly status: VibecheckConnectStatus;
}

export interface VibecheckDisconnectResult {
  readonly removed: readonly string[];
  /** Listed files left in place because they were changed after install, with the reason. */
  readonly kept: readonly { readonly path: string; readonly reason: string }[];
  readonly status: VibecheckConnectStatus;
}

export interface TruthpackRoute {
  readonly method: string;
  readonly path: string;
  readonly file: string | null;
  readonly line: number | null;
  /** True: the scanner saw auth on it. Null: it could not tell. */
  readonly auth: boolean | null;
}

/** Names only. A value, default or example in env.json never crosses to the renderer. */
export interface TruthpackEnvVar {
  readonly name: string;
  readonly required: boolean | null;
  readonly sensitive: boolean | null;
  readonly type: string | null;
  readonly usedIn: number;
}

export interface TruthpackAuth {
  readonly providers: readonly string[];
  readonly roles: readonly string[];
  readonly protected: readonly { readonly method: string; readonly path: string; readonly roles: readonly string[] }[];
  readonly publicPaths: readonly string[];
}

export interface TruthpackContract {
  readonly method: string;
  readonly path: string;
  readonly file: string | null;
}

export interface TruthpackView {
  readonly generatedAt: string | null;
  readonly generator: string | null;
  readonly routes: readonly TruthpackRoute[];
  readonly env: readonly TruthpackEnvVar[];
  readonly auth: TruthpackAuth;
  readonly contracts: readonly TruthpackContract[];
  /** Section totals as found; a list shorter than its total was capped. */
  readonly totals: TruthpackCounts;
  /** Files that were missing, too large or not the expected shape. */
  readonly problems: readonly string[];
}

export interface TruthpackRefreshOptions {
  readonly incremental?: boolean;
}

export interface TruthpackRefreshResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly truthpack: TruthpackView | null;
  readonly status: VibecheckConnectStatus;
}

export interface VibecheckContextSyncResult {
  readonly written: readonly string[];
  /** Files left alone, with why (for example: an owner-written AGENTS.md is only extended, never replaced). */
  readonly notes: readonly string[];
  readonly status: VibecheckConnectStatus;
}

export interface VibecheckIgnoreList {
  /** Repo-relative file in force, or null when none exists. */
  readonly file: string | null;
  /** Active entries, comments removed, in file order. */
  readonly entries: readonly string[];
}

export interface CommitHookResult {
  readonly ok: boolean;
  readonly message: string;
  readonly hook: CommitHookState;
}

/** The bridge half; HubBridge extends it. */
export interface VibecheckConnectBridge {
  /** Read-only: what VibeCheck has written into this repo, and whether the CLI is installed. */
  vibecheckConnectStatus(root: string): Promise<VibecheckConnectStatus>;
  /** Runs `vibecheck init` and `vibecheck truthpack` in the repo; output streams as `vibecheck-connect`. */
  vibecheckConnect(root: string, options?: VibecheckConnectOptions): Promise<VibecheckConnectResult>;
  /** Removes the agent preset files the lock lists (unchanged ones only), the CLAUDE.md block, the lock and the truthpack. */
  vibecheckDisconnect(root: string): Promise<VibecheckDisconnectResult>;
  /** Reads `.vibecheck/truthpack/*.json`, shape-checked and capped. Null when there is none. */
  truthpackGet(root: string): Promise<TruthpackView | null>;
  /** Runs `vibecheck truthpack --json`; output streams as `vibecheck-truthpack`. */
  truthpackRefresh(root: string, options?: TruthpackRefreshOptions): Promise<TruthpackRefreshResult>;
  /** Writes AGENTS.md (marked block) and a Cursor rule from the truthpack and the code map's context report. */
  vibecheckContextSync(root: string): Promise<VibecheckContextSyncResult>;
  vibecheckIgnoreList(root: string): Promise<VibecheckIgnoreList>;
  /** Removes one active entry from the ignore file; comments and other lines stay. */
  vibecheckUnignore(root: string, entry: string): Promise<VibecheckIgnoreList>;
  /** Writes `.git/hooks/pre-commit` running CommitShield; refuses to replace a hook it did not write. */
  vibecheckHookInstall(root: string): Promise<CommitHookResult>;
  /** Removes the hook only when it is the one this app wrote. */
  vibecheckHookRemove(root: string): Promise<CommitHookResult>;
  /** Read-only: which of this repo's MCP configs list the VibeCheck server. */
  vibecheckMcpStatus(root: string): Promise<VibecheckMcpStatus>;
  /** Merges the pinned VibeCheck server into these clients' repo configs; other servers stay. */
  vibecheckMcpSetup(root: string, clients: readonly McpClient[]): Promise<VibecheckMcpResult>;
  /** Removes only the entries Morf wrote and nobody changed since. */
  vibecheckMcpRemove(root: string, clients?: readonly McpClient[]): Promise<VibecheckMcpResult>;
}
