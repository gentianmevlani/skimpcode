/**
 * Morf Agent Orchestrator & Command Center API
 *
 * Coordinates hundreds of logical agents sharing a bounded pool of execution
 * workers (ISL compilation, LLM reasoning, sandboxed tools, Volition + ShipGate verification).
 *
 * Mandatory multi-agent coordination rules:
 * 1. Single-writer ownership: Only one agent modifies an artifact at a time.
 * 2. Dependency-aware execution: Prerequisites must pass before downstream tasks begin.
 * 3. Scoped isolation: Independent sandboxes/worktrees for code-changing tasks.
 * 4. Volition authorization: Agents cannot exceed their role capabilities.
 * 5. ShipGate acceptance: Generated changes require verification before approval.
 * 6. Budget enforcement: Token, time, and financial limits suspend runaway tasks.
 */

export type ResourceQueueType = 'isl' | 'llm' | 'tool' | 'verify';

export interface QueueConcurrencyLimit {
  readonly maxConcurrency: number;
  readonly running: number;
  readonly queued: number;
}

export interface ArtifactLock {
  readonly artifactId: string;
  readonly ownerAgentId: string;
  readonly planId?: string;
  readonly taskId?: string;
  readonly acquiredAt: string;
  readonly expiresAt?: string;
}

export type CoordinatedTaskStatus =
  | 'pending'
  | 'waiting_lock'
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'suspended';

export interface CoordinatedTask {
  readonly id: string;
  readonly title: string;
  readonly agentId: string;
  readonly queueType: ResourceQueueType;
  readonly targetArtifacts: readonly string[];
  readonly dependencies: readonly string[];
  readonly status: CoordinatedTaskStatus;
  readonly budget?: {
    readonly maxTokens?: number;
    readonly maxSeconds?: number;
    readonly maxCostUsd?: number;
  };
  readonly error?: string;
  readonly startedAt?: string;
  readonly completedAt?: string;
  readonly resultSummary?: string;
  readonly tokensUsed?: number;
  readonly costUsd?: number;
}

export interface CoordinatedPlan {
  readonly id: string;
  readonly goal: string;
  readonly orchestratorId: 'zeta';
  readonly status: 'planning' | 'running' | 'completed' | 'failed' | 'paused';
  readonly createdAt: string;
  readonly tasks: readonly CoordinatedTask[];
  readonly activeLocks: readonly ArtifactLock[];
  readonly totalTokensUsed: number;
  readonly totalCostUsd: number;
}

export interface CoordinatedPlanRequest {
  readonly goal: string;
  readonly root?: string | null;
  readonly project?: string | null;
  readonly tasks?: readonly Omit<CoordinatedTask, 'status' | 'startedAt' | 'completedAt' | 'error' | 'resultSummary' | 'tokensUsed' | 'costUsd'>[];
}

export interface AgentOrchestratorStatus {
  readonly logicalAgentsCount: number;
  readonly queues: Record<ResourceQueueType, QueueConcurrencyLimit>;
  readonly activeLocks: readonly ArtifactLock[];
  readonly activePlansCount: number;
  readonly runningTasksCount: number;
  readonly completedTasksCount: number;
  readonly failedTasksCount: number;
  readonly totalTokensUsed: number;
  readonly totalCostUsd: number;
}
