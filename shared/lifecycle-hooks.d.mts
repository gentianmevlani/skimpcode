export type LifecycleHookEvent =
  | 'SessionStart'
  | 'UserPromptSubmit'
  | 'PreToolUse'
  | 'PostToolUse'
  | 'Notification'
  | 'Stop';

export const LIFECYCLE_HOOK_EVENTS: readonly LifecycleHookEvent[];

/** Something a repository would have SkimpCode, Claude Code or Antigravity run on this computer, or change about what an agent can reach. */
export interface WorkspaceCommand {
  readonly source: string;
  /** The hook's event, the name of the Claude Code setting, or 'Antigravity' for a whole file of its. */
  readonly name: string;
  readonly command: string;
  readonly hash: string;
}

export interface WorkspaceHooks {
  readonly count: number;
  readonly commands: readonly WorkspaceCommand[];
  /** Files that cannot be read. Nothing can be allowed until they are fixed. */
  readonly problems: readonly string[];
  readonly trusted: boolean;
}

export interface UserHooks {
  readonly commands: readonly WorkspaceCommand[];
  /** Why the file cannot be read, or ''. */
  readonly problem: string;
}

/** What the Permissions page shows. */
export interface HooksView {
  readonly root: string;
  readonly user: UserHooks;
  readonly project: WorkspaceHooks;
}

export function printable(text: string): string;
export function inspectUserHooks(): UserHooks;
export function inspectWorkspaceHooks(root: string): WorkspaceHooks;
export function setWorkspaceHookTrust(root: string, shown: Pick<WorkspaceHooks, 'commands' | 'problems'> | null): void;
export function claudeSettingSources(root: string): 'project,local' | '';
/** Why Antigravity may not start in a folder, or ''. */
export function agyProblem(root: string): string;

export interface LifecycleHookSpec {
  readonly event: LifecycleHookEvent;
  readonly source: string;
  readonly matcher: string;
  readonly type: 'command' | 'http';
  readonly command?: string;
  readonly url?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly timeoutSec: number;
  readonly failClosed: boolean;
}

export interface LifecycleHookResult {
  readonly source: string;
  readonly type: 'command' | 'http';
  readonly ok: boolean;
  readonly blocked: boolean;
  readonly exitCode?: number | null;
  readonly status?: number;
  readonly reason: string;
  readonly additionalContext: string;
  readonly durationMs: number;
}

export interface LifecycleHookRunOutcome {
  readonly allowed: boolean;
  readonly blockedBy?: string;
  readonly reason?: string;
  readonly additionalContext: string[];
  readonly results: LifecycleHookResult[];
}

export interface LoadLifecycleHooksOptions {
  readonly workspaceRoot?: string;
  readonly globalConfigPath?: string;
  readonly includeGlobal?: boolean;
  readonly includeClaude?: boolean;
  /** List repository hooks even when the user has not allowed them. */
  readonly includeUntrusted?: boolean;
}

export interface RunLifecycleHooksOptions extends LoadLifecycleHooksOptions {
  readonly hooks?: Map<LifecycleHookEvent, LifecycleHookSpec[]>;
  readonly fetchFn?: typeof fetch;
  /** Stops the hook that is running; what it guards is then blocked. */
  readonly signal?: AbortSignal;
}

export function loadLifecycleHooks(opts?: LoadLifecycleHooksOptions): Map<LifecycleHookEvent, LifecycleHookSpec[]>;
export function runLifecycleHooks(
  event: LifecycleHookEvent,
  payload?: Record<string, unknown>,
  options?: RunLifecycleHooksOptions,
): Promise<LifecycleHookRunOutcome>;

export interface TurnHooks {
  readonly allowed: boolean;
  /** Why the turn may not start, for the user. */
  readonly reason: string;
  readonly additionalContext: readonly string[];
  readonly end: (ok: boolean, ranStop?: boolean) => Promise<string>;
}
export function runTurnHooks(
  turn: { readonly chatId?: string | null; readonly source: string; readonly provider: string; readonly prompt: string; readonly model?: string; readonly files?: readonly string[] },
  options?: RunLifecycleHooksOptions,
): Promise<TurnHooks>;
