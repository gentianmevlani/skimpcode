/**
 * The shared contract every coding agent runs behind. A runtime is an *agent runtime* (it plans and
 * uses tools itself), not a raw model. The hub only lists a runtime as selectable when its probe
 * finds a real executable and the adapter for it exists in this build; everything else is reported
 * with the reason it cannot run, never hidden behind a plausible-looking entry.
 */
import type { Governor } from '../governance.js';

/**
 * How Jargonaut governs what the agent does while it runs.
 *   mediated  – the agent speaks a protocol (ACP) that routes its permission requests and file
 *               access through Jargonaut, so each routed action is decided by Volition live
 *   sandboxed – the agent runs its own tools confined to the task worktree by the vendor's own
 *               permission system; Jargonaut authorizes the *resulting* changes and the commands
 *               the agent reports before anything leaves the worktree
 * Both are followed by the same post-run path authorization. The receipt states which applied.
 */
export type Governance = 'mediated' | 'sandboxed';

export type RuntimeState = 'ready' | 'needs-auth' | 'not-installed' | 'unsupported';

export interface RuntimeStatus {
  readonly id: string;
  readonly name: string;
  readonly vendor: string;
  readonly kind: 'acp' | 'cli-headless' | 'test';
  readonly state: RuntimeState;
  /** Why it is not ready, or how it was found. Shown to the owner as is. */
  readonly detail: string;
  readonly version: string | null;
  readonly governance: Governance;
  /**
   * How the agent authenticates. Jargonaut never reads, copies or forwards these credentials; the
   * vendor's own client owns them (vendor-login) or the owner opted one env var through (api-key).
   */
  readonly auth: { readonly method: 'vendor-login' | 'api-key-env' | 'none'; readonly detail: string };
  readonly features: {
    readonly streaming: boolean;
    readonly sessionResume: boolean;
    readonly reportsUsage: boolean;
    readonly reportsCost: boolean;
    readonly cancel: boolean;
    readonly mediatedPermissions: boolean;
  };
  readonly models: readonly string[];
  /** True only when state is ready and the adapter can run a task right now. */
  readonly executable: boolean;
}

export interface Usage {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cachedTokens: number | null;
  /** Provider-reported dollars; null when the provider reports none. Never estimated. */
  readonly costUsd: number | null;
  readonly costBasis: 'provider-reported' | 'none';
  readonly wallMs: number;
  /** False when the agent reported no usage at all (the nulls above mean unknown, not zero). */
  readonly reported: boolean;
  /** Reasoning / thinking tokens, where the provider reports them. `null` = unknown. */
  readonly reasoningTokens?: number | null;
  /** Cache-creation / cache-write tokens, where the provider reports them. `null` = unknown. */
  readonly cacheCreationTokens?: number | null;
  /** Provider-reported subscription usage / credit consumption unit + amount, when available. */
  readonly providerUsageUnit?: string | null;
  readonly providerUsageAmount?: number | null;
  readonly providerCreditConsumption?: number | null;
  /** Provider-specific raw usage snapshot, verbatim. */
  readonly providerDetail?: Record<string, unknown> | null;
}

export interface Budget {
  readonly maxUsd?: number;
  readonly maxWallMs: number;
  /** Stall watchdog for streaming agents: stop an attempt after this long without any agent event. 0 turns it off. */
  readonly maxIdleMs?: number;
  readonly maxTokens?: number;
}

export type AgentEvent =
  | { readonly type: 'message'; readonly text: string }
  /** A streamed piece of the message in progress; the full text follows as one `message` event. */
  | { readonly type: 'delta'; readonly text: string }
  | { readonly type: 'tool'; readonly name: string; readonly detail: string }
  | { readonly type: 'command'; readonly command: string }
  | { readonly type: 'denied'; readonly detail: string }
  | { readonly type: 'status'; readonly detail: string };

export interface RunInput {
  readonly prompt: string;
  /** Absolute task worktree; the agent's working directory. */
  readonly worktree: string;
  readonly model?: string;
  readonly reasoningEffort?: string;
  readonly governor: Governor;
  readonly budget: Budget;
  readonly signal: AbortSignal;
  readonly onEvent: (e: AgentEvent) => void;
  /** Asked when Volition escalates a mediated action. Absent or false means the action is refused. */
  readonly askOwner?: (question: string, signal?: AbortSignal) => Promise<boolean>;
  /** The agent's own session to continue, when it has one and the owner chose to resume. */
  readonly resumeSessionId?: string;
}

export interface RunOutcome {
  readonly ok: boolean;
  readonly stopReason: 'completed' | 'cancelled' | 'timeout' | 'budget' | 'error' | 'refused';
  readonly finalMessage: string | null;
  readonly usage: Usage;
  readonly sessionId: string | null;
  readonly model: string | null;
  /** Commands the agent ran that Jargonaut could observe (reported by the agent). */
  readonly commandsObserved: readonly string[];
  readonly error?: string;
}

export interface AgentRuntime {
  readonly id: string;
  probe(): Promise<RuntimeStatus>;
  run(input: RunInput): Promise<RunOutcome>;
}

export function emptyUsage(wallMs: number): Usage {
  return { inputTokens: null, outputTokens: null, cachedTokens: null, costUsd: null, costBasis: 'none', wallMs, reported: false };
}
