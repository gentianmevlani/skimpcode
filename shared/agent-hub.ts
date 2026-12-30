import type { ExecutionReceipt, ProjectBaseline, ProjectModel, RuntimeStatus } from '../agent-hub/contracts.js';
import { WORKSPACE_AGENTS, type ModelSelection } from './agent-chat.js';
import { shipgateHolds } from '../agent-hub/shipgate-gate.js';

export const AGENT_HUB_CHANNELS = { request: 'agent-hub:request' } as const;
export const HUB_AGENT_LIMIT_MINUTES = 15;
/** Missions that run at once; the rest wait in the queue. */
export const HUB_CONCURRENCY = 2;
/** A running agent that reports nothing for this long is shown as stalled. */
export const HUB_STALL_MS = 3 * 60_000;
/** Missions do not start with less free disk than this. */
export const HUB_MIN_FREE_BYTES = 2_000_000_000;

/** Agents whose confinement this build has been checked against. The rest are listed, with the reason they cannot launch. */
export const HUB_LAUNCHABLE: readonly string[] = [...Object.values(WORKSPACE_AGENTS).map(agent => agent.runtime), 'freehand'];
/** Agents that report no dollar cost run under the time limit instead of a dollar cap; only Claude reports cost. */
export function hubTimeLimited(agentId: string): boolean {
  return agentId !== WORKSPACE_AGENTS.claude.runtime && HUB_LAUNCHABLE.includes(agentId);
}
export function hubAgentRunnable(agent: RuntimeStatus): boolean {
  return agent.executable && HUB_LAUNCHABLE.includes(agent.id) && (agent.features.reportsCost || hubTimeLimited(agent.id));
}

export interface HubTaskInput extends ModelSelection {
  readonly projectId: string;
  readonly objective: string;
  readonly agentId: string;
  /** Null explicitly selects a time-limited Codex or Gemini run with no Jargonaut dollar cap. */
  readonly maxUsd: number | null;
  readonly acceptancePage?: string;
  readonly acceptanceText?: string;
  /** Start only after this mission is applied. Its launch is approved then, against the code as it is then. */
  readonly after?: string;
  /** Continue an earlier mission on this project with this agent. */
  readonly continueFrom?: string;
  /** A text answer can complete the task when the agent leaves the worktree unchanged. */
  readonly allowAnswer?: true;
  /** The workspace browser turn may answer or propose an action. Its worktree cannot produce an applicable patch. */
  readonly browserAnswerOnly?: true;
  /** The agent must answer without changing files; any change fails the task. */
  readonly answerOnly?: true;
}

export type HubRequest =
  | { readonly op: 'projects' | 'agents' | 'runs' | 'pick-folder' | 'resources' }
  | { readonly op: 'import'; readonly source: string }
  | { readonly op: 'open' | 'receipts'; readonly projectId: string }
  | { readonly op: 'receipt'; readonly projectId: string; readonly taskId: string }
  | { readonly op: 'start'; readonly input: HubTaskInput }
  | { readonly op: 'status' | 'cancel' | 'launch' | 'dismiss'; readonly taskId: string }
  | { readonly op: 'accept' | 'reject' | 'undo' | 'undo-plan'; readonly projectId: string; readonly taskId: string };

export interface HubProject { readonly baseline: ProjectBaseline; readonly model: ProjectModel }
export interface HubRun {
  readonly taskId: string;
  readonly projectId: string;
  /** waiting: on another mission · ready: needs your approval to start · queued: approved, waiting for a slot */
  readonly state: 'waiting' | 'ready' | 'queued' | 'running' | 'completed' | 'failed';
  readonly objective: string;
  readonly agentId: string;
  readonly after?: string;
  readonly startedAt: string | null;
  readonly answerOnly?: true;
  readonly lastEventAt: string | null;
  readonly stalled: boolean;
  readonly phase: string;
  readonly events: readonly string[];
  readonly error: string | null;
}
export interface HubReceipt {
  readonly receipt: ExecutionReceipt;
  readonly integrity: { readonly ok: boolean; readonly problem?: string };
  readonly patch: string | null;
  readonly patchIntegrity: boolean;
}

export function hubReceiptCanApply(detail: HubReceipt): boolean {
  const { body, lifecycle } = detail.receipt;
  return detail.integrity.ok && detail.patchIntegrity && body.changes.files.length > 0 && (body.verdict.status === 'verified' || body.verdict.status === 'verified-with-limits')
    && shipgateHolds(body.verification.shipgate.baseline, body.verification.shipgate.after) && !lifecycle.some(entry => ['rejected', 'discarded', 'merged', 'pushed'].includes(entry.type));
}
export interface HubReceiptSummary {
  readonly taskId: string;
  readonly objective: string;
  readonly verdict: string;
  readonly createdAt: string;
  readonly costUsd: number | null;
  readonly integrityOk: boolean;
  /** Where the owner's review stands: a pending change can still be applied or discarded. */
  readonly outcome?: 'pending-review' | 'accepted' | 'rejected' | 'discarded' | 'pushed' | 'undone';
  /** Files the change touches. */
  readonly files?: number;
}

export interface HubResources { readonly running: number; readonly queued: number; readonly limit: number; readonly cpus: number; readonly load1: number; readonly freeBytes: number; readonly minFreeBytes: number }
export interface HubUndoPlan { readonly possible: boolean; readonly reason: string; readonly head: string; readonly commit: string }

export interface AgentHubBridge {
  resources(): Promise<HubResources>;
  /** Approve and start a planned mission whose dependency is done, or that lost its approval when Jargonaut quit. */
  launch(taskId: string): Promise<HubRun>;
  dismiss(taskId: string): Promise<boolean>;
  undoPlan(projectId: string, taskId: string): Promise<HubUndoPlan>;
  undo(projectId: string, taskId: string): Promise<HubAccept>;
  projects(): Promise<ProjectBaseline[]>;
  import(source: string): Promise<HubProject>;
  open(projectId: string): Promise<HubProject>;
  agents(): Promise<RuntimeStatus[]>;
  start(input: HubTaskInput): Promise<HubRun>;
  runs(): Promise<HubRun[]>;
  status(taskId: string): Promise<HubRun>;
  cancel(taskId: string): Promise<boolean>;
  receipts(projectId: string): Promise<HubReceiptSummary[]>;
  receipt(projectId: string, taskId: string): Promise<HubReceipt>;
  pickFolder(): Promise<string | null>;
  /** Put a finished task's change into the owner's checkout (the runner merges its branch; conflicts refuse). */
  accept?(projectId: string, taskId: string): Promise<HubAccept>;
  /** Discard a finished task's change: its worktree and branch are removed. */
  reject?(projectId: string, taskId: string): Promise<boolean>;
}

export type HubAccept = { readonly ok: true; readonly detail: string } | { readonly ok: false; readonly detail: string };

declare global {
  interface Window { wholestackAgentHub?: AgentHubBridge }
}
