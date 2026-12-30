import type { AgentRun, CommitCall, RuleDecision, RulesState } from './agent-rules.mjs';
export interface GateRun extends AgentRun {
  /** What the user knows this run by, such as the chat's title. */
  readonly title?: string;
  readonly conversationId?: string;
  /** The user's project, when the agent works in a copy of it. */
  readonly project?: string;
  /** Nobody is there to ask, so a step that needs a yes is skipped at once. */
  readonly alone?: boolean;
  /** The user already said yes to the internet for this run: Night Shift, or `--network`. Don't Allow still closes it. */
  readonly internet?: boolean;
  /** Pass an Allow on to Claude Code as a yes. Not in plan mode, and not for a run nobody watches outside a sandbox. */
  readonly mayAllow: boolean;
  /** Plan mode: no file changes, and with `mayAllow` a step the rules allow is still a question. */
  readonly planning?: boolean;
}
export interface GateQuestion {
  readonly run: GateRun;
  readonly tool: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly decision: RuleDecision;
  /** Aborted when the question is over: answered, out of time, or the agent stopped. */
  readonly signal: AbortSignal;
}
export type GateAnswer = 'allow' | 'deny' | 'timeout';
export interface GateEvent {
  readonly run: GateRun;
  readonly tool: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly decision: RuleDecision;
  readonly outcome: 'allowed' | 'denied';
  readonly by: 'rule' | 'user' | 'timeout';
}
export interface GateVerdict {
  /** `pass`: the rules have nothing to say, so the agent's own checks apply. */
  readonly verdict: 'allow' | 'deny' | 'pass';
  /** For the agent. Empty unless denied. */
  readonly reason: string;
}
/** What an agent tells its PreToolUse hook. */
export interface HookCall { readonly hook_event_name?: string; readonly tool_name: string; readonly tool_input: Readonly<Record<string, unknown>>; readonly cwd?: string }
export interface GateHook {
  readonly command: string;
  /** What a sandbox around this run must keep read-only. */
  readonly lockedPaths: readonly string[];
  release(): void;
}
export interface RulesGate {
  check(run: GateRun, tool: string, input: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<GateVerdict>;
  /**
   * `then` looks at a step the rules let through, and returns why it may not happen after all. It has to come second:
   * a check that expects the change on disk must not see a change the user said no to.
   */
  hook(run: GateRun, then?: (call: HookCall) => Promise<string | null | undefined>): Promise<GateHook>;
  close(): void;
}
export function createRulesGate(opts: {
  readonly rules: () => RulesState;
  readonly ask: (question: GateQuestion) => Promise<GateAnswer>;
  /** Looks at what a `git commit` would save, and returns why it may not. Empty: go on. */
  readonly committing?: (run: GateRun, commit: CommitCall) => Promise<string>;
  readonly record?: (event: GateEvent) => void;
  readonly askMs?: number;
  readonly dir?: string;
}): RulesGate;
/** The protected files and folders in a project, as absolute paths. */
export function protectedIn(root: string, patterns: readonly string[]): string[];
export interface HookCommand { readonly matcher: string; readonly command: string; readonly timeout: number }
export function claudeSettings(command: string): { readonly disableAllHooks: false; readonly hooks: { readonly PreToolUse: readonly { readonly matcher: string; readonly hooks: readonly { readonly type: 'command'; readonly command: string; readonly timeout: number }[] }[] } };
export function codexHookArgs(bin: string, commands: readonly HookCommand[]): string[];
