/**
 * Unified Execution Engine API: Shared contracts for processes, sessions, and logs across
 * WholeStack Desktop (Terminal, Morph Agent, ISL Compiler, ShipGate, Dev Servers).
 *
 * All process execution flows through this unified interface with strictly separated
 * authorization rules, environment sanitization (no secret leakage), and structured
 * diagnostic extraction for Morph-assisted repair.
 */

export const EXECUTION_CHANNELS = {
  spawn: 'execution:spawn',
  kill: 'execution:kill',
  write: 'execution:write',
  resize: 'execution:resize',
  list: 'execution:list',
  get: 'execution:get',
  stateChanged: 'execution:state-changed',
  output: 'execution:output',
  diagnostic: 'execution:diagnostic',
  requestZetaRepair: 'execution:request-zeta-repair',
} as const;

export type ExecutionSessionKind =
  | 'shell'       // Direct interactive developer shell (xterm/node-pty)
  | 'agent'       // Morph or role-preset agent execution (gated by Volition)
  | 'compiler'    // Native ISL compiler / code generator
  | 'verifier'    // ShipGate verification / test runner
  | 'dev-server'  // Repo dev server / preview loopback
  | 'task';       // Non-interactive build/cli script (e.g. npm run build, git status)

export type ExecutionSessionState = 'idle' | 'running' | 'exited' | 'terminated';

export interface ExecutionSessionInfo {
  readonly id: string;
  readonly kind: ExecutionSessionKind;
  readonly title: string;
  readonly cwd: string;
  readonly command: string;
  readonly argv: readonly string[];
  readonly pid: number | null;
  readonly state: ExecutionSessionState;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly pty: boolean;
}

export interface ExecutionSpawnOptions {
  readonly sessionId?: string;
  readonly kind: ExecutionSessionKind;
  readonly title?: string;
  readonly command: string;
  readonly argv?: readonly string[];
  readonly cwd: string;
  readonly extraEnv?: Record<string, string>;
  readonly pty?: boolean;
  readonly cols?: number;
  readonly rows?: number;
  /** Role identity when spawned by an agent (e.g. 'zeta', 'builder', 'marketing'). */
  readonly agentRole?: string;
}

export interface ExecutionOutputChunk {
  readonly sessionId: string;
  readonly stream: 'stdout' | 'stderr' | 'pty';
  readonly data: string;
  readonly timestamp: string;
}

export type FailureCategory =
  | 'compilation'
  | 'typecheck'
  | 'test'
  | 'dependency'
  | 'runtime'
  | 'permission'
  | 'unknown';

export interface ExecutionDiagnostic {
  readonly sessionId: string;
  readonly sessionTitle: string;
  readonly kind: ExecutionSessionKind;
  readonly exitCode: number;
  readonly category: FailureCategory;
  readonly summary: string;
  readonly errorSnippet: string;
  readonly where: string | null;
  readonly timestamp: string;
  readonly canZetaRepair: boolean;
}

export interface ZetaRepairRequest {
  readonly diagnostic: ExecutionDiagnostic;
  readonly projectRoot: string;
  readonly intentSlug?: string;
}

export interface ZetaRepairResponse {
  readonly accepted: boolean;
  readonly message: string;
  readonly proposalId?: string;
}

export interface ExecutionEngineBridge {
  spawn(options: ExecutionSpawnOptions): Promise<ExecutionSessionInfo>;
  kill(sessionId: string, signal?: string): Promise<boolean>;
  write(sessionId: string, data: string): Promise<boolean>;
  resize(sessionId: string, cols: number, rows: number): Promise<boolean>;
  list(): Promise<readonly ExecutionSessionInfo[]>;
  get(sessionId: string): Promise<ExecutionSessionInfo | null>;
  onOutput(listener: (chunk: ExecutionOutputChunk) => void): () => void;
  onStateChanged(listener: (info: ExecutionSessionInfo) => void): () => void;
  onDiagnostic(listener: (diagnostic: ExecutionDiagnostic) => void): () => void;
  requestZetaRepair(request: ZetaRepairRequest): Promise<ZetaRepairResponse>;
}

