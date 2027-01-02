export type AgentCli = 'claude' | 'codex' | 'agy' | 'opencode';

/** What one turn used, as the agent reports it. `input` is new input only: cache reads and writes are counted apart. */
export interface AgentUsage {
  readonly input: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly output: number;
  readonly costUsd: number | null;
  /** The largest prompt one model call of the turn sent. */
  readonly contextTokens: number | null;
  readonly contextWindow: number | null;
  readonly calls: number;
}

/** A tool call. The step that ends one may leave out the name and target, which stay as they were. */
export interface AgentStep {
  readonly id: string;
  readonly name?: string;
  readonly target?: string;
  /** What the agent gave the tool, for a preview of the edit or the plan. */
  readonly input?: unknown;
  readonly done: boolean;
  readonly ok: boolean;
  readonly summary?: string;
  readonly output?: string;
}

/** What one line of output says. */
export interface AgentLine {
  readonly sessionId?: string;
  /** More of the reply. */
  readonly delta?: string;
  /** A whole message, whether or not it also came as deltas. */
  readonly message?: string;
  readonly thinking?: string;
  readonly thinkingDelta?: string;
  /** Progress the agent tells the user about, apart from its reply. */
  readonly note?: string;
  /** Tool calls the agent is still writing. The same ids come again in `tools` once they run. */
  readonly starts?: readonly AgentStep[];
  readonly tools?: readonly AgentStep[];
  /** Files the agent edits; null when it does not say which. */
  readonly edits?: readonly (string | null | undefined)[];
  /** The reply as the agent repeats it at the end. */
  readonly finalText?: string;
  readonly failure?: string;
  /** An error the agent may get over. It counts only if the turn then does not complete. */
  readonly warning?: string;
  readonly usage?: AgentUsage;
  /** How many of those tokens are this turn's for certain. The rest may be the conversation's running total. */
  readonly own?: number;
  readonly done?: boolean;
}

/** A conversation's running totals. */
export interface AgentTotals {
  readonly total: number;
  readonly cached?: number;
  readonly cacheWrite?: number;
  readonly output?: number;
  readonly costUsd?: number | null;
}

export interface AgentTurn {
  readonly text: string;
  readonly sessionId: string | null;
  /** Tool steps, starts and ends counted apart. */
  readonly steps: number;
  /** Whether any text, thinking or step arrived. */
  readonly started: boolean;
  readonly done: boolean;
  /** What this turn added. */
  readonly usage: AgentUsage | null;
  /** The conversation's totals after this turn, to give as `before` next time. */
  readonly total: AgentTotals | null;
  readonly tokensUsed: number;
  readonly cachedTokens: number;
  /** After a good end: why the work is not done although the agent stopped, or ''. */
  readonly unfinished: string;
}

/** A thread's checklist, by item id. `open` marks the items the current job touched. */
export type AgentTasks = Map<string, { content: string; status: string; open?: boolean }>;

type ClaudeCallUsage = Record<string, number | undefined>;

export function clipToolOutput(raw: unknown): string | undefined;
export function failureReason(output: string | undefined): string;
export function toolTarget(input: unknown, cwd?: string): string;
export function claudeRunningUsage(perCall: ReadonlyMap<string, ClaudeCallUsage>): AgentUsage;
export function claudeResultUsage(ev: Record<string, unknown>, perCall: ReadonlyMap<string, ClaudeCallUsage>): AgentUsage;
/** Reads an agent's output line by line. An agent without a reader prints plain text. */
export function agentReader(agent: AgentCli | 'text', cwd?: string, tasks?: AgentTasks): (line: string) => AgentLine | null;
export function loopGuard(limit?: number): (tool: Partial<AgentStep> & { readonly id: string }) => string | null;
export function agentTurn(options: {
  readonly agent: AgentCli | 'text';
  /** How errors name the agent. */
  readonly name?: string;
  readonly cwd?: string;
  readonly resumeId?: string | null;
  readonly before?: AgentTotals | null;
  readonly onDelta?: (delta: string) => void;
  readonly onThinking?: (text: string, isDelta: boolean) => void;
  readonly onNote?: (text: string) => void;
  readonly onStart?: (tool: AgentStep) => void;
  readonly onTool?: (tool: AgentStep) => void;
  readonly onEdit?: (path: string | null | undefined) => void;
  readonly onUsage?: (usage: AgentUsage) => void;
  readonly onStop?: () => void;
  /** The checklist this thread already has. It is changed in place, for the next turn. */
  readonly tasks?: AgentTasks;
}): {
  readonly turn: AgentTurn;
  /** Takes one line of output. True once the agent says the turn is complete. */
  line(raw: string): boolean;
  /** How the turn went, from the exit code (null when a signal ended it) and stderr. */
  end(exit?: { readonly code?: number | null; readonly stderr?: string }): { readonly ok: boolean; readonly error: string };
};

/** Extracts a complete or still-streaming JSON string field from a partial tool-call JSON buffer. */
export function extractPartialJsonString(buf: string, field: string): string | null;

/** A diff still being written: its newest lines, after a count of the ones above. */
export function newestLines(lines: readonly string[], max?: number): string | undefined;

/** The edits written so far in a partial edit or multi-edit call. */
export function partialEdits(buf: string): { old_string: string; new_string: string }[];
