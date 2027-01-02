/**
 * Canonical Workspace Client (`src/workspace-product/workspaceClient.ts`).
 *
 * Connects directly to `window.islxWorkspace` (`islx.workspace-bridge/v1`,
 * `islx.workspace-contract/v1`) when running inside the Electron shell:
 *   - Dispatches canonical envelopes via `window.islxWorkspace.invoke(...)`
 *   - Subscribes via `window.islxWorkspace.onEvent(...)` with monotonic `seq` tracking,
 *     duplicate `eventId`/`seq` rejection, automatic `workspace.replayEventsSince` gap
 *     recovery, stream epoch reset handling, and `8ms` batching for `model_output` deltas.
 *
 * Standalone preview supports in-memory editing, approval and rollback.
 * Only the host can verify receipts, run capabilities or admit new ones.
 */

import { z } from 'zod';
import { matchesTitleQuestion, parseFunctionCall, parseTitleQuestion } from '../../packages/workspace-host/src/function-calls.mjs';
import { localCheckId, localCheckRequest } from '../../shared/local-workspace-checks.js';
import { parseCallerQuery, sourcePath } from '../../packages/workspace-host/src/caller-query.mjs';
import { RULES, decide, defaultRules, isProtected, normalizeRules, type AgentRule, type RuleMode, type RulesState } from '../../shared/agent-rules.mjs';
import type { RulesView } from '../../electron/agent-control';

export const WORKSPACE_CONTRACT_VERSION = 'islx.workspace-contract/v1' as const;
export const WORKSPACE_BRIDGE_SCHEMA = 'islx.workspace-bridge/v1' as const;

export const EXECUTION_PATHS = {
  VERIFIED_DIRECT: 'VERIFIED_DIRECT',
  VERIFIED_COMPOSITION: 'VERIFIED_COMPOSITION',
  HYBRID_EXECUTION: 'HYBRID_EXECUTION',
  PERSISTENT_CODING: 'PERSISTENT_CODING',
  CLARIFICATION_OR_ABSTENTION: 'CLARIFICATION_OR_ABSTENTION',
} as const;

export type ExecutionPath = (typeof EXECUTION_PATHS)[keyof typeof EXECUTION_PATHS];

export const ASSURANCE_CLASSES = {
  FORMALLY_PROVEN: 'FORMALLY_PROVEN',
  BOUNDED_VERIFICATION: 'BOUNDED_VERIFICATION',
  STATIC_ANALYSIS: 'STATIC_ANALYSIS',
  RUNTIME_WITNESSED: 'RUNTIME_WITNESSED',
  TEST_VALIDATED: 'TEST_VALIDATED',
  UNVERIFIED: 'UNVERIFIED',
} as const;

export type AssuranceClass = (typeof ASSURANCE_CLASSES)[keyof typeof ASSURANCE_CLASSES];

export const ASSURANCE_CLASS_LABELS: Readonly<Record<AssuranceClass, string>> = {
  FORMALLY_PROVEN: 'Formally proven',
  BOUNDED_VERIFICATION: 'Bounded verification',
  STATIC_ANALYSIS: 'Static analysis',
  RUNTIME_WITNESSED: 'Runtime witnessed',
  TEST_VALIDATED: 'Test validated',
  UNVERIFIED: 'Unverified',
};

/** Pill tone per assurance class: colour is earned by evidence strength, never applied by default. */
export function assuranceToneClass(cls: AssuranceClass): 'is-proven' | 'is-bounded' | 'is-unverified' {
  switch (cls) {
    case 'FORMALLY_PROVEN':
    case 'RUNTIME_WITNESSED':
      return 'is-proven';
    case 'BOUNDED_VERIFICATION':
    case 'TEST_VALIDATED':
    case 'STATIC_ANALYSIS':
      return 'is-bounded';
    default:
      return 'is-unverified';
  }
}

export type RequestLifecycleState =
  | 'RECEIVED'
  | 'RESOLVING'
  | 'AUTHORITY_EVALUATION'
  | 'AWAITING_APPROVAL'
  | 'EXECUTING'
  | 'VERIFYING'
  | 'COMPLETED'
  | 'ABSTAINED'
  | 'CLARIFICATION_REQUIRED'
  | 'CANCELLED'
  | 'FAILED'
  | 'RECOVERED';

export type WorkspaceSurfaceId = 'stage' | 'capabilities' | 'timeline' | 'assurance';

export type ModelTierId = 'zero_token_wasm' | 'fast_islx' | 'frontier';

export type PermissionScope =
  | 'pure'
  | 'read_only'
  | 'propose_only'
  | 'workspace_write'
  | 'approval_gated'
  | 'privileged';

/** `flow`: follow the rules. `strict`: ask about everything. */
export type FlowPolicyMode = 'strict' | 'flow';
export type VolitionRuleMode = RuleMode;
export type VolitionRuleItem = AgentRule;
export type VolitionRuleCategory = AgentRule['category'];

export interface VolitionAuditItem {
  readonly id: string;
  readonly decision: string;
  readonly resource: string;
  readonly actor: string;
  readonly time: string;
}

export interface VolitionCommandCheckResult {
  readonly verdict: VolitionRuleMode;
  readonly summary: string;
  readonly matchedAction: string;
  readonly matchedLabel: string;
  readonly reason: string;
}

// Validate the bridge projection before showing an approval. Only the displayed
// fields are retained here. Source files and proof material stay in the host.
const functionIdentity = z.object({
  symbol: z.string().regex(/^[A-Za-z_]\w*$/).optional(),
  capabilityId: z.string().min(1),
  title: z.string().min(1),
  params: z.array(z.string().min(1)),
});
const functionPair = z.tuple([z.string().min(1), z.string().min(1)]).refine(([first, second]) => first !== second);
const savedFunction = functionIdentity.extend({
  path: z.string().nullable(),
  active: z.boolean(),
  expiresAtMs: z.number().finite(),
  parts: functionPair.optional(),
  recentUse: z.object({
    verifiedCalls: z.number().int().min(1).max(256),
    distinctInputs: z.number().int().min(1),
    rank: z.number().int().min(0).max(255),
  }).refine((usage) => usage.distinctInputs <= usage.verifiedCalls).optional(),
});
const safeInteger = z.number().int().safe();
const reviewHash = z.string().regex(/^[a-f0-9]{64}$/);
const functionReview = functionIdentity.extend({
  params: functionIdentity.shape.params.nonempty(),
  path: z.string().min(1),
  contractPath: z.string().min(1),
  expression: z.string().min(1),
  preconditions: z.array(z.string()).nonempty(),
  postconditions: z.array(z.string()).nonempty(),
  examples: z.array(z.object({ args: z.array(safeInteger), expected: safeInteger })).min(2),
  reviewHash,
}).refine((r) => r.examples.every((x) => x.args.length === r.params.length));
const editedFunction = z.object({
  title: z.string().min(3).max(90),
  path: z.string().min(1).max(320),
  contractPath: z.string().min(1),
});
const repairExpression = z.string().max(1000).refine((s) => s.trim().length > 0 && !/[^A-Za-z0-9_ ()+*-]/.test(s));
const functionReuseReview = editedFunction.extend({
  capabilityId: z.string().min(1),
  conversationId: z.string().min(1),
  from: z.string().min(1),
  beforeExpression: repairExpression,
  afterExpression: repairExpression,
  tests: safeInteger.min(2),
  reviewHash,
}).refine(r => r.from !== r.path && r.beforeExpression !== r.afterExpression);
export type FunctionReuseReview = Readonly<z.infer<typeof functionReuseReview>>;
const functionRepairReview = editedFunction.extend({
  capabilityId: z.string().min(1),
  conversationId: z.string().min(1),
  source: z.enum(['HEAD', 'index']),
  beforeExpression: repairExpression,
  afterExpression: repairExpression,
  tests: safeInteger.min(2),
  failed: safeInteger.nonnegative(),
  // A signed call records past behavior. Keep its counts separate from the
  // independent examples and immutable through the confirmation recheck.
  observed: z.object({
    tests: safeInteger.min(1).max(16),
    failed: safeInteger.nonnegative(),
  }).refine((o) => o.failed <= o.tests).readonly().optional(),
  reviewHash,
}).refine((r) => r.failed <= r.tests && (r.failed > 0 || (r.observed?.failed ?? 0) > 0) &&
  r.beforeExpression !== r.afterExpression);
const combinationReview = z.object({
  proposalId: z.string().min(1),
  capabilityId: z.string().min(1),
  title: z.string().min(1),
  parts: functionPair,
  preconditions: z.array(z.string().min(1)).nonempty(),
  postconditions: z.array(z.string().min(1)).nonempty(),
  examples: z.array(z.object({ args: z.tuple([safeInteger]), expected: safeInteger })).min(3),
  reviewHash,
}).refine((r) => !r.parts.includes(r.capabilityId) && new Set(r.examples.map((ex) => ex.args[0])).size === r.examples.length);
const functionSuggestions = z.object({
  edits: z.array(editedFunction),
  combinations: z.array(combinationReview),
}).refine(({ edits, combinations }) =>
  new Set(edits.map((e) => e.path)).size === edits.length &&
  new Set(combinations.map((c) => c.proposalId)).size === combinations.length);
export type SavedFunction = z.infer<typeof savedFunction>;
export type FunctionReview = z.infer<typeof functionReview>;
export type FunctionRepairReview = Readonly<z.infer<typeof functionRepairReview>>;
export type FunctionSuggestions = z.infer<typeof functionSuggestions>;
export type CombinationReview = z.infer<typeof combinationReview>;

/** A repair writes into one checkout under the current chat's authority and locks. */
export function functionRepairScope({ activeConversationId, conversations, project, streamEpoch, flowPolicy }: WorkspaceSnapshot) {
  const chat = conversations.find((c) => c.conversationId === activeConversationId);
  if (flowPolicy !== 'flow' || !chat || chat.archivedAt || chat.isWorking ||
      (chat.projectRoot && chat.projectRoot !== project.repoPath)) return null;
  return JSON.stringify([project.repoPath, project.projectId, project.openedAt, streamEpoch, chat.conversationId, chat.sessionId]);
}

export interface DirectCapabilityRunResult {
  readonly ok: boolean;
  readonly capabilityKey: string;
  readonly latencyMs: number;
  readonly receiptId: string;
  readonly receiptHash: string;
  readonly output: unknown;
}

export type ConnectedAgentId = 'claude-code' | 'cursor' | 'codex' | 'antigravity' | 'git-ci';
export type ConnectedAgentPosture = 'UNVERIFIED' | 'ENFORCED' | 'MCP_ONLY_UNENFORCED' | 'UNCONFIGURED';

export interface ConnectedAgentChannel {
  readonly id: ConnectedAgentId;
  readonly label: string;
  readonly surface: string;
  readonly posture: ConnectedAgentPosture;
  readonly mcpConfigured: boolean;
  readonly hookEnforced: boolean;
  readonly guidanceConfigured: boolean;
  readonly configFiles: readonly string[];
  readonly receiptsCount: number;
  readonly lastHeartbeatAt: string | null;
  readonly note: string;
}

export interface AgentCanaryProbeItem {
  readonly id: 'volition_guardrail_canary' | 'zero_token_skill_canary' | 'boundary_regression_canary';
  readonly title: string;
  readonly ok: boolean;
  readonly verdict: string;
  readonly detail: string;
  readonly latencyMs: number;
  readonly receiptHash: string;
}

export interface AgentCanaryReport {
  readonly runId: string;
  readonly ok: boolean;
  readonly passedProbes: number;
  readonly totalProbes: number;
  readonly totalWallMs: number;
  readonly enforcedCount: number;
  readonly totalChannels: number;
  readonly probes: readonly AgentCanaryProbeItem[];
  readonly checkedAt: string;
}

export type SteeringMode = 'queue' | 'steer' | 'interrupt' | 'cancel' | 'unqueue';

export type ApprovalGrantScopeMode = 'single_use' | 'turn_scoped' | 'session_scoped';

/** Provider thinking effort; `null` keeps the provider default. */
export type ReasoningEffort = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';

import { pickerOptions } from '../../shared/picker-models';

export interface WorkspaceModelOption {
  readonly id: string;
  readonly label: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly sessionLifecycle: 'warm-in-process' | 'logical-cli-resume' | 'stateless-context-managed' | 'warm-persistent-acp';
  readonly billingMode: 'deterministic-local' | 'local-model' | 'cloud-seat' | 'subscription-cli' | 'metered-api';
}

export const WORKSPACE_MODEL_OPTIONS: readonly WorkspaceModelOption[] = [
  {
    id: 'claude-code',
    label: 'Claude Code',
    providerId: 'claude-code',
    // Auto picks the model per task: same results as always using the biggest model on
    // benchmarks/token-savings, at about a third of the cost.
    modelId: 'auto',
    sessionLifecycle: 'logical-cli-resume',
    billingMode: 'subscription-cli',
  },
  {
    id: 'codex',
    label: 'Codex',
    providerId: 'codex',
    // Auto picks the model per task: same results as always using the biggest model on
    // benchmarks/token-savings, at about a third of the cost.
    modelId: 'auto',
    sessionLifecycle: 'logical-cli-resume',
    billingMode: 'subscription-cli',
  },
  {
    id: 'gemini-cli',
    label: 'Antigravity',
    providerId: 'gemini-cli',
    modelId: 'gemini-4-neon',
    sessionLifecycle: 'warm-persistent-acp',
    billingMode: 'subscription-cli',
  },
  {
    id: 'tokenpass',
    label: 'Vercel Token Pass',
    providerId: 'tokenpass',
    modelId: 'zai/glm-5.3',
    sessionLifecycle: 'stateless-context-managed',
    billingMode: 'metered-api',
  },
  {
    id: 'groq',
    label: 'Groq',
    providerId: 'groq',
    modelId: 'llama-3.3-70b-versatile',
    sessionLifecycle: 'stateless-context-managed',
    billingMode: 'metered-api',
  },
  {
    id: 'fireworks',
    label: 'Fireworks',
    providerId: 'fireworks',
    modelId: 'accounts/fireworks/models/deepseek-v3p1',
    sessionLifecycle: 'stateless-context-managed',
    billingMode: 'metered-api',
  },
  {
    id: 'cerebras',
    label: 'Cerebras',
    providerId: 'cerebras',
    modelId: 'gpt-oss-120b',
    sessionLifecycle: 'stateless-context-managed',
    billingMode: 'metered-api',
  },
  {
    id: 'together',
    label: 'Together AI',
    providerId: 'together',
    modelId: 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
    sessionLifecycle: 'stateless-context-managed',
    billingMode: 'metered-api',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    providerId: 'deepseek',
    modelId: 'deepseek-chat',
    sessionLifecycle: 'stateless-context-managed',
    billingMode: 'metered-api',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    providerId: 'openrouter',
    modelId: 'z-ai/glm-5.3:free',
    sessionLifecycle: 'stateless-context-managed',
    billingMode: 'metered-api',
  },
  {
    id: 'openai',
    label: 'OpenAI API',
    providerId: 'openai',
    modelId: 'gpt-5.2',
    sessionLifecycle: 'stateless-context-managed',
    billingMode: 'metered-api',
  },
  {
    id: 'anthropic',
    label: 'Anthropic API',
    providerId: 'anthropic',
    modelId: 'claude-sonnet-4-6',
    sessionLifecycle: 'stateless-context-managed',
    billingMode: 'metered-api',
  },
  {
    id: 'google',
    label: 'Gemini API',
    providerId: 'google',
    modelId: 'gemini-2.5-pro',
    sessionLifecycle: 'stateless-context-managed',
    billingMode: 'metered-api',
  },
  {
    id: 'grok',
    label: 'Grok',
    providerId: 'grok',
    modelId: 'grok-4.7',
    sessionLifecycle: 'stateless-context-managed',
    billingMode: 'metered-api',
  },
] as const;

export interface IslxCanonicalWorkspaceBridge {
  readonly schema: 'islx.workspace-bridge/v1';
  readonly contractVersion: 'islx.workspace-contract/v1';
  invoke: (commandEnvelope: Record<string, unknown>) => Promise<Record<string, unknown>>;
  onEvent: (listener: (eventEnvelope: unknown) => void) => () => void;
}

declare global {
  interface Window {
    islxWorkspace?: IslxCanonicalWorkspaceBridge;
  }
}

export interface SentinelBindings {
  readonly contractSha256: string;
  readonly requirementSha256: string;
  readonly authorityScopeHash: string;
  readonly dependencySliceHash: string;
  readonly envSchemaHash: string;
  readonly leaseExpiresAtMs: number;
}

export interface CapabilityProvenanceInfo {
  readonly capabilityId: string;
  readonly version: string;
  readonly originModelId: string;
  readonly originProviderId: string;
  readonly sourceSha256: string | null;
  readonly wasmSha256: string | null;
  readonly artifactSha256: string | null;
  readonly assuranceClass: AssuranceClass;
  readonly reuseCount: number;
  readonly crossModelReuseCount: number;
  readonly admittedAt: string | null;
}

export interface WorkspaceCapability {
  readonly symbol?: string;
  readonly capabilityId: string;
  readonly key: string;
  readonly version: string;
  readonly title: string;
  readonly summary: string;
  readonly executionMode: 'deterministic' | 'hybrid' | 'adapter' | 'composite';
  readonly permissionScope: PermissionScope;
  readonly domainFacets: readonly string[];
  readonly entityTargets: readonly string[];
  readonly triggerPhrases: readonly string[];
  readonly excludedConcepts?: readonly string[];
  readonly dependencies?: readonly string[];
  readonly typedInputs?: readonly { readonly name: string; readonly sort?: string; readonly required?: boolean }[];
  readonly assuranceTier: string;
  readonly assuranceClass?: AssuranceClass;
  readonly wasmSha256?: string | null;
  readonly artifactSha256?: string | null;
  readonly provenance?: CapabilityProvenanceInfo | null;
  readonly packId?: string;
  readonly sourceTaskId?: string | null;
  readonly invokeFn?: (inputs: Record<string, unknown>) => unknown;
}

function isSavedCall(prompt: string, capabilities: readonly WorkspaceCapability[]): boolean {
  const call = parseFunctionCall(prompt);
  if (call?.reserved) return true;
  if (call) {
    const names = new Set(call.names.map(name => name.toLowerCase()));
    if (capabilities.some(c => c.symbol && names.has(c.symbol.toLowerCase()))) return true;
  }
  return capabilities.some(c => c.capabilityId.startsWith('workspace.') && matchesTitleQuestion(prompt, c.title));
}

/** Mirror the local command syntax while a draft or an optimistic turn has no host classification yet. */
export function isLocalFunctionPrompt(prompt: string, capabilities: readonly WorkspaceCapability[] = []): boolean {
  if (localCheckId(prompt) || isSavedCall(prompt, capabilities)) return true;
  if (/(?:^|\s)\/workspace\./i.test(prompt)) return true;
  const title = prompt.trim().split(/\s+(?=[A-Za-z_]\w*\s*[=:]|\{)/, 1)[0]?.toLowerCase();
  return capabilities.some((c) => c.capabilityId.startsWith('workspace.') && c.title.toLowerCase() === title);
}

// A draft can refer to an inactive or revoked function missing from the
// renderer snapshot. Keep call-shaped text out of localStorage and prompt
// enhancement until the host decides how to route a submitted turn.
export function isPrivateFunctionDraft(prompt: string, capabilities: readonly WorkspaceCapability[]): boolean {
  // Typing "from" after a symbol temporarily interrupts the complete question.
  const partialFrom = /[ \t](?:f(?:ro?)?|i)$/i.exec(prompt);
  if (partialFrom && localCheckId(prompt.slice(0, partialFrom.index)) === 'ts-callers') return true;
  return Boolean(parseFunctionCall(prompt) || parseTitleQuestion(prompt)) || isLocalFunctionPrompt(prompt, capabilities);
}

/** A local function's registry key can differ from its command ID. */
export function capabilitySlashToken({ capabilityId, key }: WorkspaceCapability): string {
  return capabilityId.startsWith('workspace.') ? `/${capabilityId}` : `/${(key.split('@')[0] ?? key).replace(/[^a-z0-9_.-]+/gi, '-')}`;
}

export interface ResolutionPreview {
  readonly ok: boolean;
  readonly decision: 'RESOLVE_CAPABILITY' | 'RESOLVE_PIPELINE' | 'LOCAL_INSPECTION' | 'INVALIDATED_RESYNTHESIZE' | 'ABSTAIN';
  readonly code: string;
  readonly reason: string | null;
  readonly capability: WorkspaceCapability | null;
  readonly confidence: number;
  readonly contrastiveMargin: number;
  readonly latencyMs: number;
  readonly pipelineWaves: readonly (readonly string[])[];
  readonly sentinelFresh: boolean;
}

export interface PendingApprovalItem {
  readonly approvalId: string;
  readonly taskId: string;
  readonly requestId?: string | null;
  readonly conversationId?: string | null;
  readonly operation?: string;
  readonly capabilityId: string;
  readonly capabilityKey: string;
  readonly affectedResource?: string;
  readonly title: string;
  readonly callerScope: PermissionScope;
  readonly requiredScope: PermissionScope;
  readonly behavioralSummary: string;
  readonly reason?: string;
  readonly consequences?: string;
  readonly alternatives?: readonly string[];
  readonly proposalHash?: string;
  readonly supportsScopedGrant?: boolean;
  readonly taintedOriginWarning?: string | null;
  readonly status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'EXPIRED';
  readonly createdAt: string;
  readonly decidedAt?: string | null;
  readonly grantScopeMode?: ApprovalGrantScopeMode;
  readonly grantId?: string | null;
  readonly inputs: Record<string, unknown> | null;
  readonly prompt: string;
  readonly kind?: 'TASK' | 'REFLEX' | 'INLINE_FLOW';
  readonly reflexId?: string;
  readonly tag?: string;
}

export interface StructuredDiffLine {
  readonly type: 'context' | 'add' | 'del';
  readonly oldLine: number | null;
  readonly newLine: number | null;
  readonly text: string;
}

export interface StructuredDiffHunk {
  readonly header: string;
  readonly oldStart: number;
  readonly oldLines: number;
  readonly newStart: number;
  readonly newLines: number;
  readonly lines: readonly StructuredDiffLine[];
}

export interface StructuredFileDiff {
  readonly relPath: string;
  readonly status: 'added' | 'modified' | 'deleted' | 'isolated_pending_apply';
  readonly additions: number;
  readonly deletions: number;
  readonly beforeSha256?: string | null;
  readonly afterSha256?: string | null;
  readonly hunks: readonly StructuredDiffHunk[];
  readonly unifiedDiff: string;
}

export interface CheckpointSummary {
  readonly checkpointId: string;
  readonly transactionId?: string;
  readonly requestId: string | null;
  readonly conversationId: string;
  readonly summary: string;
  readonly status: 'OPEN' | 'COMMITTED' | 'ROLLED_BACK' | 'EMPTY' | 'AWAITING_APPROVAL';
  readonly appliedToCheckout: boolean;
  readonly affectedFiles: readonly StructuredFileDiff[];
  readonly recoveryLimitations: readonly string[];
  readonly nonReversibleExternalEffects?: readonly string[];
  readonly rollbackId?: string | null;
  readonly createdAt: string;
  readonly finalizedAt?: string | null;
  readonly rolledBackAt?: string | null;
}

export interface RollbackFileImpact {
  readonly relPath: string;
  readonly action: string;
  readonly status: 'CLEAN_RESTORE' | 'ALREADY_AT_BEFORE_STATE' | 'CLEAN_3WAY_PRESERVING_USER_EDITS' | 'CONFLICT_DIVERGED';
  readonly preservesUserEdits: boolean;
  readonly conflicts: readonly string[];
}

export interface RollbackPreviewReport {
  readonly ok: boolean;
  readonly checkpointId: string;
  readonly summary?: string;
  readonly canRollback: boolean;
  readonly hasConflicts: boolean;
  readonly reason?: string;
  readonly reversibleLocalMutations: number;
  readonly irreversibleExternalSideEffects: readonly string[];
  readonly recoveryLimitations: readonly string[];
  readonly fileImpacts: readonly RollbackFileImpact[];
}

export interface RollbackRecord {
  readonly rollbackId: string;
  readonly checkpointId: string;
  readonly requestId: string | null;
  readonly conversationId: string;
  readonly restoredFiles: readonly { readonly relPath: string; readonly operation: string }[];
  readonly preservedUserEdits: boolean;
  readonly recoveryLimitations: readonly string[];
  readonly nonReversibleExternalEffects: readonly string[];
  readonly receiptId: string | null;
  readonly receiptHash: string | null;
  readonly receipt: Record<string, unknown> | null;
  readonly redone: boolean;
  readonly rolledBackAt: string;
}

export type CapitalIndicatorKind =
  | 'verified_wasm_zero_token'
  | 'reused_verified_capability'
  | 'acquired_new_capability'
  | 'model_assisted'
  | 'cross_model_reuse'
  | 'browser_witnessed';

export interface TurnCapitalMetadata {
  readonly kind: CapitalIndicatorKind;
  readonly label: string;
  readonly secondaryLabel?: string | null;
  readonly capabilityId: string | null;
  readonly capabilityVersion: string | null;
  readonly wasmSha256: string | null;
  readonly artifactSha256: string | null;
  readonly originModelId: string | null;
  readonly executedModelId: string | null;
  readonly crossModelInherited: boolean;
  readonly lookupMs: number;
  readonly inputBindingMs: number;
  readonly authorityEvalMs: number;
  readonly executionMs: number;
  readonly verificationMs: number;
  readonly receiptMs: number;
  readonly totalWallMs: number;
  readonly meteredTokens: number;
  /** Of meteredTokens, input read from the agent's prompt cache. */
  readonly cachedTokens?: number;
  readonly avoidedTokensEstimate: number;
  readonly fabricatedTokens: false;
  readonly receiptId: string | null;
  readonly receiptHash: string | null;
  readonly receiptVerified: boolean;
  readonly receipt: Record<string, unknown> | null;
}

export interface ClarificationPrompt {
  readonly code: string;
  readonly question: string;
  readonly missingFields: readonly string[];
  readonly candidates: readonly string[];
  readonly suggestedReplies: readonly string[];
}

export type { PlanItem } from '../../shared/tool-preview';
import type { PlanItem } from '../../shared/tool-preview';

/** The diff or checklist a host event or saved tool call carries. */
function stepPreview(p: Record<string, unknown>): Pick<TurnStepTraceItem, 'diff' | 'todos'> {
  return {
    ...(typeof p.diff === 'string' && p.diff ? { diff: p.diff } : {}),
    ...(Array.isArray(p.todos) ? { todos: p.todos as PlanItem[] } : {}),
  };
}

export interface TurnStepTraceItem {
  readonly id: string;
  readonly kind: 'route' | 'tool' | 'authority' | 'verification' | 'lifecycle';
  readonly label: string;
  readonly detail: string;
  readonly durationMs?: number;
  readonly ok?: boolean;
  /** Length of the reply text when the step started: where it sits between the agent's paragraphs. */
  readonly at?: number;
  /** What the tool printed or returned (command output, full thought), clipped by the host. */
  readonly output?: string;
  /** The change an edit or write makes: lines starting "-", "+" or "@" (hunk break). */
  readonly diff?: string;
  /** The agent's checklist, when the step is a plan update. */
  readonly todos?: readonly PlanItem[];
}

/** An agent plan's usage limits, as the agent logs them (Codex: 5-hour and weekly windows). */
export interface PlanLimit {
  readonly id: 'primary' | 'secondary';
  readonly usedPercent: number;
  readonly windowMinutes: number;
  readonly resetsAt: string | null;
}
export interface PlanUsage {
  readonly accountId?: string;
  readonly providerId: string;
  readonly plan: string | null;
  readonly limits: readonly PlanLimit[];
  readonly observedAt: string;
}
/** Tokens SkimpCode kept the agent from spending on a turn, and how it worked that out. */
export interface TurnSavings {
  readonly tokens: number;
  readonly reason: string;
  readonly fromContext?: number;
  readonly calls?: number;
  /** For 'islx-answered': how many measured agent turns the credited median comes from. */
  readonly basedOn?: number;
}

const asPlan = (v: unknown): PlanUsage | null =>
  v && typeof v === 'object' && Array.isArray((v as PlanUsage).limits) ? (v as PlanUsage) : null;

const inspectedLocation = z.object({
  path: z.string().refine(sourcePath),
  line: safeInteger.positive(),
  column: safeInteger.positive(),
});
const inspectedCode = z.object({
  status: z.literal('CALLERS'),
  baselineErrors: safeInteger.nonnegative(),
  snapshotHash: z.string().min(1),
  callers: z.object({
    symbol: z.string().min(1).max(128),
    mode: z.enum(['definition','references','affected-tests']).optional(),
    declaration: inspectedLocation,
    calls: z.array(inspectedLocation.extend({caller: z.string().nullable()})).max(50),
    total: safeInteger.nonnegative(),
    files: safeInteger.nonnegative(),
    truncated: z.boolean(),
  }),
});
export type CodeInspection = z.infer<typeof inspectedCode>;

function readInspection(t: Record<string, unknown>, core: unknown): CodeInspection | undefined {
  if (t.localOnly !== true || t.tokensUsed !== 0 || t.status !== 'EXECUTED') return;
  const signed = core as Record<string,unknown> | null;
  if (signed?.localCheck !== 'ts-callers' || signed.modelInvoked !== false || !signed.callerReportSha256) return;
  const query = parseCallerQuery(String(t.prompt ?? ''));
  const parsed = inspectedCode.safeParse(t.verification);
  if (!query?.valid || !parsed.success) return;
  const {callers, baselineErrors, snapshotHash} = parsed.data;
  if (callers.symbol !== query.symbol || callers.mode !== query.mode ||
      (query.path && query.path !== callers.declaration.path) || baselineErrors !== signed.baselineErrors ||
      snapshotHash !== signed.projectSnapshotSha256 || callers.calls.length !== Math.min(50,callers.total)) return;
  return parsed.data;
}

const repairTests = z.number().int().min(2).max(128);
const repairLesson = z.union([
  z.object({ status: z.literal('promoted'), tests: repairTests, failedBefore: z.number().int().positive() })
    .refine(value => value.failedBefore <= value.tests),
  z.object({
    status: z.enum(['suggested', 'reproduced']), tests: repairTests,
    lesson: z.string().regex(/^learned-[a-f0-9]{12}$/), sourceReceipt: z.string().min(1).max(256),
  }),
]);

export interface ConversationTurn {
  readonly repairLesson?: z.infer<typeof repairLesson>;
  readonly inspection?: CodeInspection;
  readonly turnId: string;
  readonly code?: string;
  readonly localOnly?: boolean;
  readonly functionSuggestion?: 'edit' | 'combination';
  readonly functionSuggestionRef?: string;
  readonly requestId: string;
  readonly conversationId: string;
  readonly prompt: string;
  readonly assistantText: string;
  readonly lifecycleState: RequestLifecycleState;
  readonly executionPath: ExecutionPath | null;
  readonly assuranceClass: AssuranceClass;
  readonly routeTier: ModelTierId | null;
  readonly routeReason: string;
  readonly inputBindings: Readonly<Record<string, unknown>> | null;
  readonly lookupMs: number;
  readonly executionMs: number;
  readonly totalWallMs: number;
  readonly steps: readonly TurnStepTraceItem[];
  readonly fileRefs: readonly string[];
  readonly checkpoint: CheckpointSummary | null;
  readonly clarification: ClarificationPrompt | null;
  readonly approvalId: string | null;
  readonly capital: TurnCapitalMetadata | null;
  readonly output: unknown;
  readonly receiptId: string | null;
  readonly receiptHash: string | null;
  readonly receiptVerified: boolean;
  readonly receipt: Record<string, unknown> | null;
  /** The host independently reproduced this Wasm result from the reviewed source. */
  readonly sourceChecked?: boolean;
  readonly witness: WitnessPreviewResult | null;
  readonly canCrystallize: boolean;
  readonly candidateJs: string | null;
  readonly error: string | null;
  /** Agent that answered this turn; a thread can switch agents mid-conversation. */
  readonly providerId?: string | null;
  readonly planUsage?: PlanUsage | null;
  readonly planUsageBefore?: PlanUsage | null;
  readonly savings?: TurnSavings | null;
  /** Tokens by kind, cost and context fill, as the agent reported them; live while the turn runs. */
  readonly usage?: TurnTokenUsage | null;
  readonly scopeGuard?: ScopeGuardResult | null;
  readonly review?: TurnReviewRef | null;
  readonly receipts?: readonly TurnReceipt[];
  readonly createdAt: string;
  readonly completedAt: string | null;
}

/** See electron/workspace-host-ipc.ts: measured by the agent, never estimated. `input` excludes cache reads/writes. */
export interface TurnTokenUsage {
  readonly input: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly output: number;
  readonly costUsd: number | null;
  readonly contextTokens: number | null;
  readonly contextWindow: number | null;
  readonly calls: number;
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

export function asTokenUsage(raw: unknown): TurnTokenUsage | null {
  if (!raw || typeof raw !== 'object') return null;
  const u = raw as Record<string, unknown>;
  return {
    input: num(u.input),
    cacheRead: num(u.cacheRead),
    cacheWrite: num(u.cacheWrite),
    output: num(u.output),
    costUsd: numOrNull(u.costUsd),
    contextTokens: numOrNull(u.contextTokens) || null,
    contextWindow: numOrNull(u.contextWindow) || null,
    calls: num(u.calls),
  };
}

/** Titles a conversation has before its first request names it. */
const UNNAMED: ReadonlySet<string> = new Set(['Workspace Thread', 'Main Workspace Thread', 'New thread']);

export interface QueuedSteeringMessage {
  readonly queueId: string;
  readonly prompt: string;
  readonly queuedAt: string;
  readonly fromSteerFallback?: boolean;
  readonly fromInterrupt?: boolean;
}

/** What a conversation's agent may change: only these folders/files (empty = anywhere), and whether existing tests are off limits. */
export interface ConversationLocks {
  readonly scope: readonly string[];
  readonly protectTests: boolean;
}

/** What the scope guard did after a turn (packages/workspace-host/src/scope-guard.mjs). */
export interface ScopeGuardResult {
  readonly reverted: readonly { readonly path: string; readonly status: string; readonly reason: 'outside-scope' | 'test-file' }[];
  readonly failed: readonly { readonly path: string; readonly reason: string; readonly error: string }[];
  /** Changes that broke a lock while another chat's agent was also running, so may not be this agent's: left in place. */
  readonly notReverted: readonly { readonly path: string; readonly status: string; readonly reason: 'outside-scope' | 'test-file' }[];
  readonly signals: readonly { readonly path: string; readonly kind: 'deleted' | 'skip-added' | 'assertions-removed'; readonly detail: string }[];
}

/** A turn's exact change set: git snapshots of the project before and after it (packages/workspace-host/src/turn-review.mjs). */
export interface TurnReviewRef {
  readonly before: string;
  readonly after: string;
  readonly files: number;
  /** Another chat's agent ran at the same time, so the change set may include its edits. */
  readonly overlapped: boolean;
}

/** A check the app itself ran (not the agent), bound to the exact code it ran on. */
export interface TurnReceipt {
  readonly kind?: 'command';
  readonly commandSha256?: string;
  readonly capturedOutputSha256?: string;
  readonly workspaceBinding?: string;
  readonly attestation?: {
    readonly signatureBase64?: string;
    readonly core?: { readonly reviewHash?: string };
  };
  readonly timedOut?: boolean;
  readonly unverified?: boolean;
  readonly command: string;
  readonly exitCode: number | null;
  readonly passed: boolean;
  readonly durationMs: number;
  readonly outputTail: string;
  readonly tree: string | null;
  /** Git snapshots at both ends of the command match the recorded turn result. */
  readonly matchesTurn: boolean;
  readonly at: string;
  readonly sha256: string;
}

export type ReviewRole = 'interface' | 'implementation' | 'test' | 'docs';

export interface TurnReviewFile {
  readonly path: string;
  readonly status: 'A' | 'M' | 'D';
  readonly role: ReviewRole;
  /** Other files in this change set it imports. */
  readonly dependsOn: readonly string[];
  readonly binary: boolean;
  readonly diff: StructuredFileDiff | null;
}

export interface TurnReviewDetail {
  /** Files linked by imports, each group dependencies-first; groups with interface changes first. */
  readonly groups: readonly (readonly string[])[];
  readonly files: readonly TurnReviewFile[];
  readonly overlapped: boolean;
  /** The project's snapshot right now; equal to the turn's "after" while nothing has changed since. */
  readonly treeNow: string | null;
  readonly current: boolean;
  readonly after: string;
  readonly receipts: readonly TurnReceipt[];
}

const asReviewRef = (v: unknown): TurnReviewRef | null => {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  return typeof o.before === 'string' && typeof o.after === 'string'
    ? { before: o.before, after: o.after, files: Number(o.files) || 0, overlapped: o.overlapped === true }
    : null;
};
const asReceipts = (v: unknown): readonly TurnReceipt[] =>
  Array.isArray(v) ? (v.filter((r) => r && typeof r === 'object' && typeof (r as { command?: unknown }).command === 'string') as TurnReceipt[]) : [];

const asLocks = (v: unknown): ConversationLocks | null => {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const scope = Array.isArray(o.scope) ? o.scope.filter((x): x is string => typeof x === 'string') : [];
  return scope.length || o.protectTests === true ? { scope, protectTests: o.protectTests === true } : null;
};

const asList = <T,>(v: unknown): readonly T[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object' && typeof (x as { path?: unknown }).path === 'string') as T[]) : []);
const asScopeGuard = (v: unknown): ScopeGuardResult | null => {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  return { reverted: asList(o.reverted), failed: asList(o.failed), notReverted: asList(o.notReverted), signals: asList(o.signals) };
};

export interface ConversationThread {
  readonly conversationId: string;
  readonly sessionId: string;
  readonly title: string;
  readonly archivedAt?: string | null;
  readonly locks?: ConversationLocks | null;
  readonly providerId: string;
  readonly modelId: string;
  readonly sessionLifecycle: string;
  readonly supportsLiveMidTurnSteer: boolean;
  readonly checkoutPath: string;
  /** Project the thread was started in (sessions themselves follow the open project). */
  readonly projectRoot?: string | null;
  readonly reasoningEffort?: ReasoningEffort | null;
  /** Fast mode: Claude Code's fastMode setting, Codex's fast service tier. */
  readonly fastMode?: boolean;
  readonly branch: string;
  readonly isWorking: boolean;
  readonly activeRequestId: string | null;
  readonly activePhaseLabel: string | null;
  readonly activeStartedAt: string | null;
  readonly pendingQueue: readonly QueuedSteeringMessage[];
  readonly turns: readonly ConversationTurn[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ReceiptVerifyResponse {
  readonly ok: boolean;
  readonly valid: boolean;
  readonly code: string;
  readonly reason: string | null;
  readonly receiptId: string | null;
  readonly payloadHash: string | null;
  readonly signatureAlgorithm: string;
  readonly checkedAt: string;
}

// The route records an attempt. Only the host can confirm that it actually
// reused a checked capability and consumed no model tokens.
export function isVerifiedReuseTurn(turn: ConversationTurn): boolean {
  return turn.lifecycleState === 'COMPLETED' && turn.receiptVerified && turn.capital?.meteredTokens === 0 &&
    ['reused_verified_capability', 'verified_wasm_zero_token', 'cross_model_reuse'].includes(turn.capital.kind);
}

export function isSourceCheckedAnswer(turn: ConversationTurn): boolean {
  return turn.sourceChecked === true && !!turn.completedAt && !turn.error && !!turn.receiptId &&
    turn.assuranceClass === ASSURANCE_CLASSES.FORMALLY_PROVEN && !!turn.capital?.wasmSha256 &&
    isVerifiedReuseTurn(turn);
}

function taskFromTurn(turn: ConversationTurn): WorkspaceTaskCard {
  return {
    taskId: turn.requestId,
    prompt: turn.prompt,
    domain: null,
    status: turn.lifecycleState === 'COMPLETED' ? 'EXECUTED' : turn.lifecycleState,
    decision: turn.lifecycleState === 'ABSTAINED' ? 'ABSTAIN' : turn.executionPath ?? turn.lifecycleState,
    approvalId: turn.approvalId ?? undefined,
    routeTier: turn.routeTier,
    routeReason: turn.routeReason,
    capabilityId: turn.capital?.capabilityId ?? null,
    capabilityKey:
      turn.capital?.capabilityId && turn.capital.capabilityVersion
        ? `${turn.capital.capabilityId}@${turn.capital.capabilityVersion}`
        : turn.capital?.capabilityId ?? null,
    assuranceClass: turn.assuranceClass,
    executionPath: turn.executionPath,
    tokensUsed: turn.capital?.meteredTokens ?? 0,
    fabricatedTokens: false,
    latencyMs: turn.totalWallMs,
    receiptId: turn.receiptId,
    receiptHash: turn.receiptHash,
    receiptVerified: turn.receiptVerified,
    verifiedReuse: isVerifiedReuseTurn(turn),
    receipt: turn.receipt,
    output: turn.output,
    candidateJs: turn.candidateJs,
    canCrystallize: turn.canCrystallize,
    createdAt: turn.createdAt,
  };
}

export interface WorkspaceTaskCard {
  readonly taskId: string;
  readonly prompt: string;
  readonly domain: string | null;
  readonly status: string;
  readonly verifiedReuse?: boolean;
  readonly decision: string;
  readonly routeTier: ModelTierId | null;
  readonly routeReason: string;
  readonly capabilityId: string | null;
  readonly capabilityKey: string | null;
  readonly assuranceClass?: AssuranceClass;
  readonly executionPath?: ExecutionPath | null;
  readonly tokensUsed: number;
  readonly fabricatedTokens: false;
  readonly latencyMs: number;
  readonly receiptId: string | null;
  readonly receiptHash: string | null;
  readonly receiptVerified: boolean;
  readonly receipt?: Record<string, unknown> | null;
  readonly output: unknown;
  readonly candidateJs: string | null;
  readonly canCrystallize: boolean;
  readonly approvalId?: string;
  readonly blockedPaths?: readonly string[];
  readonly createdAt: string;
}

export interface ReflexRuleItem {
  readonly reflexId: string;
  readonly name: string;
  readonly description: string;
  readonly enabled: boolean;
  readonly entityTypes: readonly string[];
  readonly transitionTypes: readonly string[];
  readonly executionsCount: number;
  readonly lastStatus: string;
  readonly lastExecutedAt: string | null;
  readonly lastLatencyMs: number | null;
}

export interface ReflexExecutionItem {
  readonly executionId: string;
  readonly reflexId: string;
  readonly status: 'REFLEX_EXECUTED' | 'REFLEX_APPROVAL_QUEUED' | 'REFLEX_BLOCKED' | 'REFLEX_SKIPPED';
  readonly summary: string;
  readonly triggerSeq: number;
  readonly latencyMs: number;
  readonly executedAt: string;
  readonly approvalId?: string;
}

export interface VibecheckRepoReport {
  readonly decision: 'SHIP' | 'SHIP_WITH_WARNINGS' | 'NO_SHIP';
  readonly repoRoot: string;
  readonly filesIndexed: number;
  readonly routesCount: number;
  readonly modelsCount: number;
  readonly highSeverityFindings: number;
  readonly mediumSeverityFindings: number;
  readonly securityFindings: readonly {
    readonly ruleId: string;
    readonly severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
    readonly path: string;
    readonly message: string;
  }[];
  readonly topHotspots: readonly string[];
  readonly regressionSummary: string;
  readonly checkedAt: string;
  readonly latencyMs: number;
  readonly receiptHash: string;
}

export interface Meridian3dReport {
  readonly brandName: string;
  readonly title: string;
  readonly preset: 'obsidian-gold' | 'cobalt-glass' | 'alabaster-architect';
  readonly tokens: {
    readonly bg: string;
    readonly surface: string;
    readonly accent: string;
    readonly typography: string;
  };
  readonly fileCount: number;
  readonly antiSlopScore: number;
  readonly antiSlopPassed: boolean;
  readonly antiSlopViolations: readonly string[];
  readonly perfBudgetPassed: boolean;
  readonly estimatedFps: number;
  readonly estimatedSogsMb: number;
  readonly visualWitnessPassed: boolean;
  readonly shipGateDecision: 'MERIDIAN_READY' | 'MERIDIAN_BLOCKED';
  readonly shipGateChecks: readonly { readonly id: string; readonly passed: boolean; readonly detail: string }[];
  readonly generatedFiles: readonly string[];
  readonly scaffoldPreviewCode: string;
  readonly checkedAt: string;
  readonly latencyMs: number;
}

export interface ExoSkillRunResult {
  readonly skillId: string;
  readonly title: string;
  readonly status: 'EXECUTED' | 'APPROVAL_QUEUED';
  readonly stepsCompleted: number;
  readonly totalSteps: number;
  readonly durationMs: number;
  readonly zeroTokenRatio: number;
  readonly summary: string;
  readonly outputs: Record<string, unknown>;
  readonly receiptHash: string;
  readonly executedAt: string;
}

export interface WitnessStageOutcome {
  readonly stage: 'Observe' | 'Interpret' | 'Resolve' | 'Authorize' | 'Execute' | 'Witness' | 'Compound';
  readonly ok: boolean;
  readonly detail: string;
}

export interface WitnessPreviewResult {
  readonly witnessId: string;
  readonly url: string;
  readonly goal: string;
  readonly targetSelector: string;
  readonly ok: boolean;
  readonly decision: string;
  readonly code: string;
  readonly vlmCalls: number;
  readonly vlmTokensUsed: number;
  readonly patchPixelSha256: string;
  readonly structuralStateHash: string;
  readonly receiptHash: string;
  readonly receipt?: Record<string, unknown> | null;
  readonly stages: readonly WitnessStageOutcome[];
  readonly checkedAt: string;
}

export interface TimelineEntity {
  readonly entityType: string;
  readonly entityId: string;
  readonly version: number;
  readonly state: Record<string, unknown>;
  readonly stateHash: string;
  readonly updatedAtSeq: number;
  readonly dirty: boolean;
  readonly assuranceTier: string;
}

export interface TimelineEvent {
  readonly seq: number;
  readonly prevEventHash: string;
  readonly eventHash: string;
  readonly timestamp: string;
  readonly transitionType: string;
  readonly actor: string;
  readonly authorityScope: string;
  readonly assuranceTier: string;
  readonly changedEntities: readonly {
    readonly entityType: string;
    readonly entityId: string;
    readonly action: string;
    readonly fromVersion: number;
    readonly toVersion: number | null;
  }[];
  readonly deltas: Readonly<
    Record<
      string,
      {
        readonly prevState: Record<string, unknown> | null;
        readonly nextState: Record<string, unknown> | null;
      }
    >
  >;
  readonly rootStateHash: string;
  readonly receiptSignature: string;
}

// Keep raw reports, paths and provider payloads out of the renderer and its
// export. Reject inconsistent rows as a group so failures cannot disappear
// from a model's denominator.
const editCount = safeInteger.nonnegative();
const nativeEditRun = z.object({
  at: z.string().datetime(),
  providerId: z.enum(['codex', 'claude-code']),
  modelId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,159}$/).refine(id => id !== 'auto'),
  protocol: z.enum(['apply_patch', 'edit', 'write', 'multi_edit', 'mixed', 'other']),
  outcome: z.enum(['published', 'repaired', 'stopped', 'unverified']),
  checks: safeInteger.positive(),
  rejected: editCount,
  typeRejections: editCount,
  contractRejections: editCount,
  tokensUsed: editCount.nullable(),
  inferenceUsd: z.number().finite().nonnegative().nullable(),
}).refine(r => {
  if (r.rejected > r.checks || r.rejected !== r.typeRejections + r.contractRejections) return false;
  if (r.outcome === 'published') return r.rejected === 0;
  if (r.outcome === 'repaired') return r.checks > r.rejected && r.rejected > 0 && r.rejected < 3;
  if (r.outcome === 'stopped') return r.rejected === 3;
  return r.rejected <= 3;
});
const nativeEditHistory = z.object({
  schema: z.literal('islx.native-edit-history/v1'),
  status: z.enum(['ready', 'unavailable']),
  limited: z.boolean(),
  runs: z.array(nativeEditRun).max(256),
});
export type NativeEditHistory = z.infer<typeof nativeEditHistory>;

export function parseEditHistory(value: unknown): NativeEditHistory | undefined {
  if (value === undefined) return undefined;
  const result = nativeEditHistory.safeParse(value);
  if (result.success && result.data.status === 'ready') return result.data;
  return { schema: 'islx.native-edit-history/v1', status: 'unavailable', limited: false, runs: [] };
}

export interface EconomicsSummary {
  readonly editHistory?: NativeEditHistory;
  readonly fabricatedTokens: false;
  readonly liveSpendUsd?: number | null;
  readonly rehearsedCounterfactualSavingsTokens?: number;
  readonly crossModelReuseHits?: number;
  readonly totalRuns: number;
  readonly zeroTokenHits: number;
  readonly autonomousReuseRate: number;
  readonly crystallizedCount: number;
  readonly verifiedReceiptsCount: number;
  readonly totalTokensUsed: number;
  readonly totalInferenceUsd: number | null;
  readonly totalHostComputeUsd: number | null;
  readonly totalUsd: number | null;
  readonly reportedInferenceUsd: number | null;
  readonly estimatedInferenceUsd: number | null;
  readonly unpricedRuns: number;
  readonly byTier: Readonly<
    Record<
      ModelTierId,
      {
        readonly count: number;
        readonly tokensUsed: number;
        readonly inferenceUsd: number | null;
        readonly avgLatencyMs: number;
      }
    >
  >;
}

export interface BridgeMigrationStatusItem {
  readonly bridgeGlobal: string;
  readonly role: string;
  readonly status: string;
  readonly consumers: readonly string[];
  readonly removalCondition: string;
}

export interface WorkspaceSnapshot {
  readonly contractVersion: typeof WORKSPACE_CONTRACT_VERSION;
  readonly bridgeMode: 'electron-live' | 'standalone-local';
  readonly streamEpoch: string;
  readonly lastSeq: number;
  readonly flowPolicy: FlowPolicyMode;
  readonly activeModelConfig: WorkspaceModelOption;
  readonly activeConversationId: string;
  readonly conversations: readonly ConversationThread[];
  readonly repoFiles: readonly string[];
  readonly recoveryCheckpoints: readonly CheckpointSummary[];
  readonly rollbackHistory: readonly RollbackRecord[];
  readonly bridgeMigration: readonly BridgeMigrationStatusItem[];
  readonly project: {
    readonly projectId: string;
    readonly name: string;
    readonly repoPath: string;
    readonly branch: string;
    readonly openedAt: string;
  };
  readonly sentinel: {
    readonly valid: boolean;
    readonly code: string;
    readonly axes: SentinelBindings;
  };
  readonly capabilities: readonly WorkspaceCapability[];
  readonly tasks: readonly WorkspaceTaskCard[];
  readonly pendingApprovals: readonly PendingApprovalItem[];
  readonly approvalHistory: readonly PendingApprovalItem[];
  readonly witnessHistory: readonly WitnessPreviewResult[];
  readonly timeline: {
    readonly seq: number;
    readonly rootStateHash: string;
    readonly ledgerValid: boolean;
    readonly events: readonly TimelineEvent[];
    readonly entities: readonly TimelineEntity[];
  };
  readonly economics: EconomicsSummary;
  readonly protectedGlobs: readonly string[];
  readonly crystallizationQueue: readonly {
    readonly taskId: string;
    readonly prompt: string;
    readonly suggestedCapabilityId: string;
    readonly candidateJs: string;
  }[];
  readonly reflexes: readonly ReflexRuleItem[];
  readonly reflexHistory: readonly ReflexExecutionItem[];
  readonly latestVibecheckReport: VibecheckRepoReport | null;
  readonly latestMeridianReport: Meridian3dReport | null;
  readonly latestSkillResult: ExoSkillRunResult | null;
}

/* ---------------- Deterministic Hashes & Diff Utilities ---------------- */

function fnv1aHex(input: string, length = 64): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  let out = '';
  let seed = input;
  while (out.length < length) {
    for (let i = 0; i < seed.length; i += 1) {
      const code = seed.charCodeAt(i);
      h1 ^= code;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= (code + i) & 0xff;
      h2 = Math.imul(h2, 0x85ebca6b);
    }
    out += (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
    seed = out;
  }
  return out.slice(0, length);
}

async function webSha256Hex(value: unknown): Promise<string> {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? null);
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const bytes = new TextEncoder().encode(text);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return fnv1aHex(text, 64);
}

let reqCounter = 0;
function nextClientId(prefix: string): string {
  reqCounter += 1;
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${reqCounter}_${rand}`;
}

export function mapAssuranceTierToClass(
  assuranceTier: string | null | undefined,
  opts?: { readonly isUnprovedComposition?: boolean; readonly hasTestsPassed?: boolean },
): AssuranceClass {
  const raw = String(assuranceTier ?? '').toUpperCase();
  if (raw in ASSURANCE_CLASSES) {
    return raw as AssuranceClass;
  }
  if ((raw === 'PROVEN_DUAL_SMT_WASM' || raw === 'SMT_PROVED') && !opts?.isUnprovedComposition) {
    return ASSURANCE_CLASSES.FORMALLY_PROVEN;
  }
  if (raw === 'PROVEN_DUAL_SMT_WASM' && opts?.isUnprovedComposition) {
    return ASSURANCE_CLASSES.BOUNDED_VERIFICATION;
  }
  if (raw === 'WITNESS_VERIFIED') {
    return ASSURANCE_CLASSES.RUNTIME_WITNESSED;
  }
  if (raw === 'BOUNDED_VERIFICATION' || raw === 'CONTRACT_VERIFIED') {
    return opts?.hasTestsPassed ? ASSURANCE_CLASSES.TEST_VALIDATED : ASSURANCE_CLASSES.BOUNDED_VERIFICATION;
  }
  if (raw === 'STATIC_ANALYSIS') {
    return ASSURANCE_CLASSES.STATIC_ANALYSIS;
  }
  if (raw === 'TEST_VALIDATED') {
    return ASSURANCE_CLASSES.TEST_VALIDATED;
  }
  return opts?.hasTestsPassed ? ASSURANCE_CLASSES.TEST_VALIDATED : ASSURANCE_CLASSES.UNVERIFIED;
}

/** `@islx/state-runtime` signs events as `{ algorithm, keyId, signatureBase64, ... }`; show it, never `[object Object]`. */
function formatReceiptSignature(signature: unknown): string {
  if (signature && typeof signature === 'object') {
    const sig = signature as { algorithm?: unknown; keyId?: unknown; signatureBase64?: unknown };
    const b64 = typeof sig.signatureBase64 === 'string' ? sig.signatureBase64 : '';
    if (!b64) return '';
    return [String(sig.algorithm ?? 'signature'), sig.keyId ? String(sig.keyId) : '', b64 ? `sig ${b64.slice(0, 24)}...` : '']
      .filter(Boolean)
      .join(' · ');
  }
  return typeof signature === 'string' ? signature : '';
}

export function computeClientFileDiff(
  beforeText: string | null,
  afterText: string | null,
  relPath: string,
): StructuredFileDiff {
  const oldLines = beforeText === null ? [] : beforeText.split('\n');
  const newLines = afterText === null ? [] : afterText.split('\n');
  const m = oldLines.length;
  const n = newLines.length;
  const edits: StructuredDiffLine[] = [];

  if (m * n <= 400_000) {
    const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        dp[i]![j] =
          oldLines[i] === newLines[j]
            ? dp[i + 1]![j + 1]! + 1
            : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (oldLines[i] === newLines[j]) {
        edits.push({ type: 'context', oldLine: i + 1, newLine: j + 1, text: oldLines[i]! });
        i += 1;
        j += 1;
      } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
        edits.push({ type: 'del', oldLine: i + 1, newLine: null, text: oldLines[i]! });
        i += 1;
      } else {
        edits.push({ type: 'add', oldLine: null, newLine: j + 1, text: newLines[j]! });
        j += 1;
      }
    }
    while (i < m) {
      edits.push({ type: 'del', oldLine: i + 1, newLine: null, text: oldLines[i]! });
      i += 1;
    }
    while (j < n) {
      edits.push({ type: 'add', oldLine: null, newLine: j + 1, text: newLines[j]! });
      j += 1;
    }
  } else {
    for (let i = 0; i < m; i += 1) edits.push({ type: 'del', oldLine: i + 1, newLine: null, text: oldLines[i]! });
    for (let j = 0; j < n; j += 1) edits.push({ type: 'add', oldLine: null, newLine: j + 1, text: newLines[j]! });
  }

  let additions = 0;
  let deletions = 0;
  const changedIdx: number[] = [];
  edits.forEach((line, idx) => {
    if (line.type === 'add') {
      additions += 1;
      changedIdx.push(idx);
    } else if (line.type === 'del') {
      deletions += 1;
      changedIdx.push(idx);
    }
  });

  const hunks: StructuredDiffHunk[] = [];
  if (changedIdx.length > 0) {
    let start = Math.max(0, changedIdx[0]! - 3);
    let end = Math.min(edits.length - 1, changedIdx[0]! + 3);
    const flushHunk = (s: number, e: number) => {
      const slice = edits.slice(s, e + 1);
      const oldStart = slice.find((l) => l.oldLine !== null)?.oldLine ?? 1;
      const newStart = slice.find((l) => l.newLine !== null)?.newLine ?? 1;
      const oldCount = slice.filter((l) => l.type !== 'add').length;
      const newCount = slice.filter((l) => l.type !== 'del').length;
      hunks.push({
        header: `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`,
        oldStart,
        oldLines: oldCount,
        newStart,
        newLines: newCount,
        lines: slice,
      });
    };
    for (let k = 1; k < changedIdx.length; k += 1) {
      const ns = Math.max(0, changedIdx[k]! - 3);
      const ne = Math.min(edits.length - 1, changedIdx[k]! + 3);
      if (ns <= end + 1) {
        end = Math.max(end, ne);
      } else {
        flushHunk(start, end);
        start = ns;
        end = ne;
      }
    }
    flushHunk(start, end);
  }

  const unified = [`--- a/${relPath}`, `+++ b/${relPath}`];
  for (const h of hunks) {
    unified.push(h.header);
    for (const l of h.lines) {
      unified.push(`${l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' '}${l.text}`);
    }
  }

  return {
    relPath,
    status: beforeText === null ? 'added' : afterText === null ? 'deleted' : 'modified',
    additions,
    deletions,
    beforeSha256: beforeText === null ? null : fnv1aHex(beforeText, 64),
    afterSha256: afterText === null ? null : fnv1aHex(afterText, 64),
    hunks,
    unifiedDiff: hunks.length > 0 ? unified.join('\n') : '',
  };
}

function attemptClientThreeWayReverseMerge(
  beforeText: string | null,
  afterText: string | null,
  currentText: string | null,
): { readonly clean: boolean; readonly mergedText: string | null; readonly conflicts: readonly string[] } {
  if (beforeText === null || afterText === null || currentText === null) {
    return { clean: false, mergedText: null, conflicts: ['File creation or deletion diverged on disk'] };
  }
  const base = afterText.split('\n');
  const ours = currentText.split('\n');
  const theirs = beforeText.split('\n');

  const regionsAgainstBase = (target: readonly string[]) => {
    const bLen = base.length;
    const tLen = target.length;
    const dp = Array.from({ length: bLen + 1 }, () => new Int32Array(tLen + 1));
    for (let i = bLen - 1; i >= 0; i -= 1) {
      for (let j = tLen - 1; j >= 0; j -= 1) {
        dp[i]![j] = base[i] === target[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
      }
    }
    const regions: { baseStart: number; baseEnd: number; replacement: string[] }[] = [];
    let i = 0;
    let j = 0;
    while (i < bLen || j < tLen) {
      if (i < bLen && j < tLen && base[i] === target[j]) {
        i += 1;
        j += 1;
      } else {
        const bStart = i;
        const tStart = j;
        while (i < bLen || j < tLen) {
          if (i < bLen && j < tLen && base[i] === target[j]) break;
          if (i < bLen && (j >= tLen || dp[i + 1]![j]! >= dp[i]![j + 1]!)) i += 1;
          else j += 1;
        }
        regions.push({ baseStart: bStart, baseEnd: i, replacement: target.slice(tStart, j) });
      }
    }
    return regions;
  };

  const uEdits = regionsAgainstBase(ours);
  const rEdits = regionsAgainstBase(theirs);
  const conflicts: string[] = [];

  for (const u of uEdits) {
    for (const r of rEdits) {
      const overlaps =
        (u.baseStart === r.baseStart && u.baseEnd === r.baseEnd) ||
        Math.max(u.baseStart, r.baseStart) < Math.min(u.baseEnd, r.baseEnd) ||
        (u.baseStart === u.baseEnd && u.baseStart >= r.baseStart && u.baseStart <= r.baseEnd) ||
        (r.baseStart === r.baseEnd && r.baseStart >= u.baseStart && r.baseStart <= u.baseEnd);
      if (overlaps && !(u.baseStart === r.baseStart && u.baseEnd === r.baseEnd && u.replacement.join('\n') === r.replacement.join('\n'))) {
        conflicts.push(`Lines ${Math.min(u.baseStart, r.baseStart) + 1}-${Math.max(u.baseEnd, r.baseEnd) + 1}`);
      }
    }
  }
  if (conflicts.length > 0) {
    return { clean: false, mergedText: null, conflicts };
  }

  const combined = [...uEdits, ...rEdits].sort((a, b) => a.baseStart - b.baseStart || a.baseEnd - b.baseEnd);
  const out: string[] = [];
  let cursor = 0;
  for (const edit of combined) {
    if (edit.baseStart < cursor) continue;
    while (cursor < edit.baseStart) {
      out.push(base[cursor]!);
      cursor += 1;
    }
    out.push(...edit.replacement);
    cursor = edit.baseEnd;
  }
  while (cursor < base.length) {
    out.push(base[cursor]!);
    cursor += 1;
  }
  return { clean: true, mergedText: out.join('\n'), conflicts: [] };
}

/* ---------------- Sequenced Event Receiver (`8ms` Model Output Batching) ---------------- */

export interface WorkspaceStreamEventEnvelope {
  readonly contractVersion: string;
  readonly epoch: string;
  readonly seq: number;
  readonly eventId: string;
  readonly type: string;
  readonly requestId: string | null;
  readonly conversationId: string | null;
  readonly timestamp?: string;
  readonly payload: Record<string, unknown>;
}

class BrowserStreamReceiver {
  epoch: string | null = null;
  lastSeq = 0;
  private readonly seenEventIds = new Set<string>();
  private pending: WorkspaceStreamEventEnvelope[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly batchWindowMs: number;
  private readonly onBatch: (batch: readonly WorkspaceStreamEventEnvelope[]) => void;
  private readonly onGapOrEpochChange: (info: {
    readonly reason: 'EPOCH_CHANGED' | 'SEQUENCE_GAP';
    readonly lastSeq: number;
    readonly receivedSeq: number;
    readonly epoch: string | null;
    readonly receivedEpoch: string;
  }) => void;

  constructor(opts: {
    readonly batchWindowMs?: number;
    readonly onBatch: (batch: readonly WorkspaceStreamEventEnvelope[]) => void;
    readonly onGapOrEpochChange: (info: {
      readonly reason: 'EPOCH_CHANGED' | 'SEQUENCE_GAP';
      readonly lastSeq: number;
      readonly receivedSeq: number;
      readonly epoch: string | null;
      readonly receivedEpoch: string;
    }) => void;
  }) {
    this.batchWindowMs = opts.batchWindowMs ?? 8;
    this.onBatch = opts.onBatch;
    this.onGapOrEpochChange = opts.onGapOrEpochChange;
  }

  syncCursor(epoch: string | null, seq: number): void {
    if (!epoch) return;
    if (this.epoch === null) {
      this.epoch = epoch;
      this.lastSeq = Math.max(0, seq);
      return;
    }
    if (this.epoch !== epoch) {
      this.reset(epoch, seq);
      return;
    }
    if (seq > this.lastSeq) {
      this.lastSeq = seq;
    }
  }

  reset(nextEpoch: string | null, baseSeq = 0): void {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.pending = [];
    this.seenEventIds.clear();
    this.epoch = nextEpoch;
    this.lastSeq = Math.max(0, baseSeq);
  }

  ingest(raw: unknown): boolean {
    if (!raw || typeof raw !== 'object') return false;
    const env = raw as Partial<WorkspaceStreamEventEnvelope>;
    if (env.contractVersion && env.contractVersion !== WORKSPACE_CONTRACT_VERSION) {
      return false;
    }
    const epoch = typeof env.epoch === 'string' ? env.epoch : null;
    const seq = typeof env.seq === 'number' ? env.seq : 0;
    const eventId = typeof env.eventId === 'string' ? env.eventId : `${epoch ?? 'ep'}_${seq}`;
    const type = typeof env.type === 'string' ? env.type : '';
    if (!type) return false;

    if (this.epoch === null && epoch) {
      this.epoch = epoch;
    } else if (this.epoch && epoch && epoch !== this.epoch) {
      this.onGapOrEpochChange({
        reason: 'EPOCH_CHANGED',
        lastSeq: this.lastSeq,
        receivedSeq: seq,
        epoch: this.epoch,
        receivedEpoch: epoch,
      });
      return false;
    }

    if (this.seenEventIds.has(eventId)) {
      return false;
    }
    if (seq > 0 && seq <= this.lastSeq) {
      return false;
    }
    if (this.lastSeq > 0 && seq > this.lastSeq + 1) {
      this.onGapOrEpochChange({
        reason: 'SEQUENCE_GAP',
        lastSeq: this.lastSeq,
        receivedSeq: seq,
        epoch: this.epoch,
        receivedEpoch: epoch ?? this.epoch ?? '',
      });
      return false;
    }

    if (seq > 0) this.lastSeq = seq;
    this.seenEventIds.add(eventId);
    if (this.seenEventIds.size > 4096) {
      const oldest = this.seenEventIds.values().next().value;
      if (oldest) this.seenEventIds.delete(oldest);
    }

    const normalized: WorkspaceStreamEventEnvelope = {
      contractVersion: WORKSPACE_CONTRACT_VERSION,
      epoch: epoch ?? this.epoch ?? 'ep_live',
      seq,
      eventId,
      type,
      requestId: typeof env.requestId === 'string' ? env.requestId : null,
      conversationId: typeof env.conversationId === 'string' ? env.conversationId : null,
      timestamp: typeof env.timestamp === 'string' ? env.timestamp : new Date().toISOString(),
      payload: env.payload && typeof env.payload === 'object' ? (env.payload as Record<string, unknown>) : {},
    };

    const prev = this.pending[this.pending.length - 1];
    if (
      normalized.type === 'model_output' &&
      prev &&
      prev.type === 'model_output' &&
      prev.requestId === normalized.requestId
    ) {
      this.pending[this.pending.length - 1] = {
        ...normalized,
        payload: {
          ...prev.payload,
          ...normalized.payload,
          delta: String(prev.payload.delta ?? '') + String(normalized.payload.delta ?? ''),
        },
      };
    } else {
      this.pending.push(normalized);
    }

    if (normalized.type !== 'model_output' || this.batchWindowMs <= 0) {
      this.flush();
    } else if (this.flushTimer === null) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        this.flush();
      }, this.batchWindowMs);
    }
    return true;
  }

  flush(): void {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.pending.length === 0) return;
    const batch = this.pending;
    this.pending = [];
    this.onBatch(batch);
  }
}

/* ---------------- Standalone Browser Fallback Baseline ---------------- */

const UNSAFE_CANDIDATE_JS =
  /\b(eval|Function|require|import|process|child_process|fs|net|http|https|fetch|XMLHttpRequest|WebSocket|window|document|localStorage|Date\.now|Math\.random|performance\.now|setTimeout|setInterval|__proto__|prototype|constructor|globalThis|Reflect|Proxy)\b/;

const PROTECTED_PATH_RX =
  /(?:^|\/)(?:[^/]+\.test\.[a-z0-9]+|tests?\/|FROZEN-[^/]+\.sha256|vendor\/VENDOR\.sha256|release\/claim-ledger\.json|\.volition\/|\.git(?:\/|$))/i;

const FALLBACK_BRIDGE_MIGRATION: readonly BridgeMigrationStatusItem[] = [
  {
    bridgeGlobal: 'window.islxWorkspace',
    role: 'Canonical single-bridge workspace host contract',
    status: 'CANONICAL_ACTIVE',
    consumers: ['IslxWorkspaceShell', 'StageSurface', 'TimelineSurface', 'CapabilitiesSurface', 'AssuranceEconomicsSurface'],
    removalCondition: 'Permanent canonical Workspace integration boundary.',
  },
  {
    bridgeGlobal: 'window.islx',
    role: 'Living Wallpaper geometry bridge',
    status: 'SCOPED_SURFACE_ADAPTER',
    consumers: ['LivingDesktopApp (?surface=desktop)'],
    removalCondition: 'Retain window-geometry subset for Ambient Wallpaper.',
  },
  {
    bridgeGlobal: 'window.volitionHub',
    role: 'Legacy coding rooms IPC shim',
    status: 'COMPATIBILITY_ADAPTER',
    consumers: ['LegacyHostDrawer'],
    removalCondition: 'Remove when LegacyHostDrawer retires in v4.0.',
  },
];

const INITIAL_FALLBACK_FILES: Readonly<Record<string, string>> = {
  'README.md': [
    '# SkimpCode Unified Workspace',
    '',
    'Deterministic execution substrate combining 0-token verified capabilities,',
    'warm interactive coding sessions, Flow Mode contextual authority, and',
    'conflict-aware transactional rollback.',
  ].join('\n'),
  'src/ledger/settlement.ts': [
    'export interface SettlementInput {',
    '  readonly amountCents: number;',
    '  readonly feeBps: number;',
    '}',
    '',
    'export function computeNetSettlement(input: SettlementInput): number {',
    '  const fee = Math.floor((input.amountCents * input.feeBps) / 10_000);',
    '  return input.amountCents - fee;',
    '}',
  ].join('\n'),
  'src/router/dispatch.ts': [
    'export type RoutePath = "VERIFIED_DIRECT" | "PERSISTENT_CODING" | "CLARIFICATION_OR_ABSTENTION";',
    '',
    'export function describeRoute(path: RoutePath): string {',
    '  return `Active route: ${path}`;',
    '}',
  ].join('\n'),
  'packages/authority/policy.isl': [
    'policy WorkspaceFlowAuthority {',
    '  allow read_only on "src/**";',
    '  require owner_approval on "**/*.test.*";',
    '}',
  ].join('\n'),
  'tests/settlement.test.ts': [
    'import { computeNetSettlement } from "../src/ledger/settlement";',
    '',
    'export function verifySettlementInvariant(): boolean {',
    '  return computeNetSettlement({ amountCents: 100_000, feeBps: 25 }) === 99_750;',
    '}',
  ].join('\n'),
};

function parseInlinePromptContext(rawPrompt: string): {
  readonly cleanedIntent: string;
  readonly fileRefs: readonly string[];
  readonly inputs: Record<string, unknown>;
  readonly url: string | null;
  readonly undoRequested: boolean;
} {
  const text = rawPrompt.trim();
  // The host parses the whole caller query. Never turn its contents into
  // file attachments, domain hints or an undo, even on a syntax error.
  if (localCheckId(text) === 'ts-callers') {
    return { cleanedIntent: text, fileRefs: [], inputs: {}, url: null, undoRequested: false };
  }
  const fileRefs: string[] = [];
  for (const m of text.matchAll(/(?:^|\s)@([a-zA-Z0-9_./-]+\.[a-zA-Z0-9]+)/g)) {
    if (m[1] && !fileRefs.includes(m[1])) fileRefs.push(m[1]);
  }
  const inputs: Record<string, unknown> = {};
  let cleaned = text;

  const kvRx = /\b([a-zA-Z][a-zA-Z0-9_]{0,36})\s*(?:=|:)\s*(true|false|-?\d+(?:\.\d+)?|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[a-zA-Z0-9.-]+\.[a-z]{2,10})\b/g;
  for (const m of cleaned.matchAll(kvRx)) {
    const key = m[1]!;
    const rawVal = m[2]!;
    if (key === 'http' || key === 'https' || key === 'file') continue;
    if (/^-?\d+(?:\.\d+)?$/.test(rawVal)) inputs[key] = Number(rawVal);
    else if (rawVal === 'true' || rawVal === 'false') inputs[key] = rawVal === 'true';
    else if ((rawVal.startsWith('"') && rawVal.endsWith('"')) || (rawVal.startsWith("'") && rawVal.endsWith("'"))) {
      inputs[key] = rawVal.slice(1, -1);
    } else {
      inputs[key] = rawVal;
    }
    cleaned = cleaned.replace(m[0], key);
  }

  const domainMatch = text.match(/\b([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(?:dev|io|ai|com|net|org|app))\b/i);
  if (domainMatch?.[1] && inputs.domain === undefined) {
    inputs.domain = domainMatch[1].toLowerCase();
  }
  const urlMatch = text.match(/\bhttps?:\/\/[^\s)'"`]+/i);
  const undoRequested = /^\s*(?:please\s+)?(?:undo|revert|roll\s*back|restore)\b/i.test(text);

  return {
    cleanedIntent: cleaned.replace(/\s+/g, ' ').trim() || text,
    fileRefs,
    inputs,
    url: urlMatch ? urlMatch[0] : null,
    undoRequested,
  };
}

function tokenizeWords(input: string): string[] {
  return input
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2);
}

/* ---------------- Canonical WorkspaceHostClient ---------------- */

/** What the page of an older version saved for each project. Nothing ever read it. */
const OLD_RULES_KEY = 'islx.v4.volition.';

/** The strictest of what older versions saved, over all projects, or null. */
function oldRules(): { readonly keys: string[]; readonly saved: { modes: Record<string, string>; protected: string[] } } | null {
  if (typeof localStorage === 'undefined') return null;
  const keys = Object.keys(localStorage).filter((key) => key.startsWith(OLD_RULES_KEY));
  if (!keys.length) return null;
  const strictness = ['allow', 'ask', 'block'];
  const modes: Record<string, string> = {};
  const paths = new Set<string>();
  for (const key of keys) {
    try {
      const old = JSON.parse(localStorage.getItem(key) ?? '{}') as { modes?: Record<string, string>; protectedGlobs?: string[] };
      for (const [action, mode] of Object.entries(old.modes ?? {})) {
        if (strictness.indexOf(mode) > strictness.indexOf(modes[action] ?? '')) modes[action] = mode;
      }
      for (const path of old.protectedGlobs ?? []) paths.add(path);
    } catch { /* unreadable: nothing to carry over */ }
  }
  return { keys, saved: { modes, protected: [...paths].sort() } };
}

const ruleRows = (state: RulesState): AgentRule[] => RULES.map((rule) => ({ ...rule, mode: rule.locked ? rule.mode : state.rules[rule.action] ?? rule.mode }));

// Configuration examples are useful offline but say nothing about installed hooks.
const UNVERIFIED_CHANNEL = {
  posture: 'UNVERIFIED', mcpConfigured: false, hookEnforced: false, guidanceConfigured: false,
  receiptsCount: 0, lastHeartbeatAt: null, note: 'Hook installation and enforcement have not been checked.',
} as const;

const DEFAULT_CONNECTED_AGENTS: readonly ConnectedAgentChannel[] = [
  {
    id: 'claude-code',
    label: 'Claude Code',
    surface: 'CLI & IDE Extension',
    ...UNVERIFIED_CHANNEL,
    configFiles: ['.mcp.json', '.claude/settings.json (PreToolUse)', 'CLAUDE.md'],
  },
  {
    id: 'cursor',
    label: 'Cursor',
    surface: 'AI Code Editor',
    ...UNVERIFIED_CHANNEL,
    configFiles: ['.cursor/mcp.json', '.cursor/hooks.json', '.cursor/rules/islx.mdc'],
  },
  {
    id: 'codex',
    label: 'OpenAI Codex',
    surface: 'CLI & Cloud Agent',
    ...UNVERIFIED_CHANNEL,
    configFiles: ['.codex/config.toml', 'AGENTS.md', '.islx/hooks/codex-exec-guard.sh'],
  },
  {
    id: 'antigravity',
    label: 'Antigravity',
    surface: 'Agentic IDE',
    ...UNVERIFIED_CHANNEL,
    configFiles: ['.gemini/islx-mcp.json', 'AGENTS.md', '.islx/hooks/volition-pre-tool.mjs'],
  },
  {
    id: 'git-ci',
    label: 'Git & GitHub PR Gate',
    surface: 'Git and GitHub Actions',
    ...UNVERIFIED_CHANNEL,
    configFiles: ['.git/hooks/pre-commit', '.github/workflows/islx-gate.yml', '.volition/rules.json'],
  },
];

export class WorkspaceHostClient {
  private readonly listeners = new Set<() => void>();
  private readonly repairScopes = new WeakMap<FunctionRepairReview, { scope: string; expiresAt: number }>();
  private readonly reuseScopes = new WeakMap<FunctionReuseReview, { scope: string; expiresAt: number }>();
  private readonly streamReceiver: BrowserStreamReceiver;
  private unsubscribeBridgeEvents: (() => void) | null = null;
  private initPromise: Promise<void> | null = null;
  private isRecoveringGap = false;
  private refreshInFlight: Promise<WorkspaceSnapshot> | null = null;
  private refreshQueued = false;
  private refreshQueuedReset = false;
  private rules: RulesView = { state: defaultRules(), problem: null, granted: [] };
  private volitionRules: readonly VolitionRuleItem[] = ruleRows(this.rules.state);
  private unsubscribeRules: (() => void) | null = null;
  private toldHost = '';
  private volitionAudit: VolitionAuditItem[] = [];
  private readonly connectedAgents = DEFAULT_CONNECTED_AGENTS;

  private snapshot: WorkspaceSnapshot;
  private readonly fallbackFiles = new Map<string, string>(Object.entries(INITIAL_FALLBACK_FILES));
  private readonly fallbackCheckpoints = new Map<
    string,
    {
      summary: CheckpointSummary;
      beforeBlobs: Readonly<Record<string, string | null>>;
      afterBlobs: Readonly<Record<string, string | null>>;
    }
  >();
  private readonly fallbackPendingTurnByApproval = new Map<
    string,
    {
      readonly turnId: string;
      readonly requestId: string;
      readonly conversationId: string;
      readonly prompt: string;
      readonly targetPath?: string;
      readonly nextContent?: string;
    }
  >();

  constructor() {
    const hasLiveBridge = this.hasElectronCanonicalBridge();
    const nowIso = new Date().toISOString();
    const defaultModel = WORKSPACE_MODEL_OPTIONS[0]!;
    const mainConv: ConversationThread = {
      conversationId: 'conv_main',
      sessionId: 'sess_main',
      title: 'Workspace Thread',
      providerId: defaultModel.providerId,
      modelId: defaultModel.modelId,
      sessionLifecycle: defaultModel.sessionLifecycle,
      supportsLiveMidTurnSteer: false,
      checkoutPath: '/workspace',
      branch: 'main',
      isWorking: false,
      activeRequestId: null,
      activePhaseLabel: null,
      activeStartedAt: null,
      pendingQueue: [],
      turns: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const seedHash = fnv1aHex('islx-singularity-seed', 64);
    this.snapshot = {
      contractVersion: WORKSPACE_CONTRACT_VERSION,
      bridgeMode: hasLiveBridge ? 'electron-live' : 'standalone-local',
      streamEpoch: 'ep_local_init',
      lastSeq: 0,
      flowPolicy: 'flow',
      activeModelConfig: defaultModel,
      activeConversationId: mainConv.conversationId,
      conversations: [mainConv],
      repoFiles: Object.keys(INITIAL_FALLBACK_FILES),
      recoveryCheckpoints: [],
      rollbackHistory: [],
      bridgeMigration: FALLBACK_BRIDGE_MIGRATION,
      project: {
        projectId: 'proj_singularity',
        name: 'islx',
        // Placeholder until the host reports the real project (no bridge, e.g. a plain browser preview).
        repoPath: '.',
        branch: 'main',
        openedAt: nowIso,
      },
      sentinel: {
        valid: false,
        code: 'SENTINEL_UNVERIFIED',
        axes: {
          contractSha256: '',
          requirementSha256: '',
          authorityScopeHash: '',
          dependencySliceHash: '',
          envSchemaHash: '',
          leaseExpiresAtMs: 0,
        },
      },
      capabilities: [],
      tasks: [],
      pendingApprovals: [],
      approvalHistory: [],
      witnessHistory: [],
      timeline: {
        seq: 0,
        rootStateHash: seedHash,
        ledgerValid: false,
        events: [],
        entities: [],
      },
      economics: {
        fabricatedTokens: false,
        liveSpendUsd: null,
        reportedInferenceUsd: null,
        estimatedInferenceUsd: null,
        unpricedRuns: 0,
        rehearsedCounterfactualSavingsTokens: 0,
        crossModelReuseHits: 0,
        totalRuns: 0,
        zeroTokenHits: 0,
        autonomousReuseRate: 0,
        crystallizedCount: 0,
        verifiedReceiptsCount: 0,
        totalTokensUsed: 0,
        totalInferenceUsd: null,
        totalHostComputeUsd: null,
        totalUsd: null,
        byTier: {
          zero_token_wasm: { count: 0, tokensUsed: 0, inferenceUsd: null, avgLatencyMs: 0 },
          fast_islx: { count: 0, tokensUsed: 0, inferenceUsd: null, avgLatencyMs: 0 },
          frontier: { count: 0, tokensUsed: 0, inferenceUsd: null, avgLatencyMs: 0 },
        },
      },
      protectedGlobs: defaultRules().protected,
      crystallizationQueue: [],
      reflexes: [
        {
          reflexId: 'reflex.on_release_tag_require_approval',
          name: 'Gate release tag publication via Ed25519 owner approval',
          description: 'Queues an inline behavioral-diff approval before remote tag sealing.',
          enabled: true,
          entityTypes: ['release'],
          transitionTypes: ['RELEASE_TAG_REQUESTED'],
          executionsCount: 0,
          lastStatus: 'IDLE',
          lastExecutedAt: null,
          lastLatencyMs: null,
        },
        {
          reflexId: 'reflex.on_preview_mount_visual_witness',
          name: 'Verify preview DOM & pixel hash via B7 Witness',
          description: 'Runs deterministic B7 witness postconditions on preview checks.',
          enabled: true,
          entityTypes: ['witness'],
          transitionTypes: ['MULTIMODAL_WITNESS_CHECK'],
          executionsCount: 0,
          lastStatus: 'IDLE',
          lastExecutedAt: null,
          lastLatencyMs: null,
        },
      ],
      reflexHistory: [],
      latestVibecheckReport: null,
      latestMeridianReport: null,
      latestSkillResult: null,
    };

    this.streamReceiver = new BrowserStreamReceiver({
      batchWindowMs: 12,
      onBatch: (batch) => this.applyStreamBatch(batch),
      onGapOrEpochChange: (info) => {
        void this.recoverStreamGap(info);
      },
    });
  }

  private getBridge(): IslxCanonicalWorkspaceBridge | null {
    if (typeof window === 'undefined') return null;
    const candidate = window.islxWorkspace;
    if (
      candidate &&
      candidate.schema === WORKSPACE_BRIDGE_SCHEMA &&
      typeof candidate.invoke === 'function' &&
      typeof candidate.onEvent === 'function'
    ) {
      return candidate;
    }
    return null;
  }

  hasElectronCanonicalBridge(): boolean {
    return this.getBridge() !== null;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Keep UI subscriber loop isolated.
      }
    }
  }

  getSnapshot(): WorkspaceSnapshot {
    return this.snapshot;
  }

  async ensureInitialized(): Promise<void> {
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      const bridge = this.getBridge();
      if (bridge) {
        if (!this.unsubscribeBridgeEvents) {
          this.unsubscribeBridgeEvents = bridge.onEvent((ev) => {
            this.streamReceiver.ingest(ev);
          });
        }
        await this.refreshFromBridge();
        await Promise.all([
          this.listWorkspaceFiles(),
          this.loadAgentRules(),
        ]);
      } else {
        this.notify();
      }
    })();
    return this.initPromise;
  }

  /* ---------------- The rules agents follow. The app keeps and enforces them; this shows them. ---------------- */

  private rulesBridge(): { agentRules(op: 'get' | 'change' | 'carryOver', payload?: unknown): Promise<RulesView>; onAgentRules?(cb: (view: RulesView) => void): () => void } | null {
    const islx = typeof window === 'undefined' ? null : (window as unknown as { islx?: { agentRules?: unknown } }).islx;
    return typeof islx?.agentRules === 'function' ? (islx as ReturnType<WorkspaceHostClient['rulesBridge']>) : null;
  }

  private showRules(view: RulesView): void {
    this.rules = view;
    this.volitionRules = ruleRows(view.state);
    this.snapshot = { ...this.snapshot, protectedGlobs: view.state.protected, flowPolicy: view.state.follow ? 'flow' : 'strict' };
    this.notify();
  }

  async loadAgentRules(): Promise<void> {
    const bridge = this.rulesBridge();
    if (!bridge) return;
    try {
      this.unsubscribeRules ??= bridge.onAgentRules?.((view) => this.showRules(view)) ?? null;
      const old = oldRules();
      this.showRules(await (old ? bridge.agentRules('carryOver', old.saved) : bridge.agentRules('get')));
      for (const key of old?.keys ?? []) localStorage.removeItem(key);
      await this.tellHost();
    } catch {
      this.showRules({ ...this.rules, problem: 'The rules could not be loaded from the app, so this page may not show the real ones. Quit and reopen SkimpCode.' });
    }
  }

  /** The workspace host has a setting of its own for "ask about everything", which starts at Flow in every project. */
  private async tellHost(): Promise<void> {
    const mode: FlowPolicyMode = this.rules.state.follow ? 'flow' : 'strict';
    const telling = `${mode} ${this.snapshot.project.repoPath}`;
    if (!this.getBridge() || this.toldHost === telling) return;
    this.toldHost = telling;
    await this.invokeBridge('workspace.setFlowPolicy', { mode, flowMode: mode });
  }

  /** Asks the app for these rules. The app asks the user before it loosens anything, so the answer may be the old rules. */
  private async changeRules(next: RulesState): Promise<void> {
    const bridge = this.rulesBridge();
    this.showRules(bridge ? await bridge.agentRules('change', next) : { ...this.rules, state: normalizeRules(next) });
  }

  getVolitionState(): {
    readonly rules: readonly VolitionRuleItem[];
    /** Why the saved rules are not in use, in plain words. */
    readonly problem: string | null;
    readonly audit: readonly VolitionAuditItem[];
  } {
    return { rules: this.volitionRules, problem: this.rules.problem, audit: this.volitionAudit };
  }

  getConnectedAgentsState(): {
    readonly channels: readonly ConnectedAgentChannel[];
    readonly enforcedCount: number;
    readonly totalChannels: number;
    readonly totalHeartbeats: number;
    readonly latestCanary: AgentCanaryReport | null;
  } {
    const enforcedCount = this.connectedAgents.filter((c) => c.hookEnforced).length;
    const totalHeartbeats = this.connectedAgents.reduce((sum, c) => sum + c.receiptsCount, 0);
    return {
      channels: this.connectedAgents,
      enforcedCount,
      totalChannels: this.connectedAgents.length,
      totalHeartbeats,
      latestCanary: null,
    };
  }

  async enforceAgentChannel(_target: ConnectedAgentId | 'all'): Promise<void> {
    throw new Error('Agent hook installation is unavailable through this workspace bridge.');
  }

  async runAgentCanarySuite(_target: ConnectedAgentId | 'all' = 'all'): Promise<AgentCanaryReport> {
    throw new Error('The workspace bridge does not provide independent hook checks.');
  }

  getAgentHookBundlePreview(agent: ConnectedAgentId): {
    readonly cliCommand: string;
    readonly configPath: string;
    readonly snippet: string;
  } {
    if (agent === 'claude-code') {
      return {
        cliCommand: 'npx islx hook install --client claude-code && npx islx test-agent',
        configPath: '.claude/settings.json + .mcp.json',
        snippet: JSON.stringify(
          {
            hooks: {
              PreToolUse: [
                {
                  matcher: 'Bash|Edit|Write|MultiEdit',
                  hooks: [{ type: 'command', command: 'node "$CLAUDE_PROJECT_DIR/.islx/hooks/volition-pre-tool.mjs" --agent claude-code' }],
                },
              ],
            },
          },
          null,
          2,
        ),
      };
    }
    if (agent === 'cursor') {
      return {
        cliCommand: 'npx islx hook install --client cursor && npx islx test-agent',
        configPath: '.cursor/hooks.json + .cursor/mcp.json',
        snippet: JSON.stringify(
          {
            version: 1,
            hooks: {
              beforeShellExecution: [{ command: 'node .islx/hooks/volition-pre-tool.mjs --agent cursor' }],
              beforeFileEdit: [{ command: 'node .islx/hooks/volition-pre-tool.mjs --agent cursor' }],
            },
          },
          null,
          2,
        ),
      };
    }
    if (agent === 'codex') {
      return {
        cliCommand: 'npx islx hook install --client codex && npx islx test-agent',
        configPath: '.codex/config.toml + AGENTS.md',
        snippet: `[mcp_servers.islx]\ncommand = "npx"\nargs = ["islx", "mcp", "serve"]\n\n# + .islx/hooks/codex-exec-guard.sh enforcing .volition/rules.json`,
      };
    }
    if (agent === 'antigravity') {
      return {
        cliCommand: 'npx islx hook install --client antigravity && npx islx test-agent',
        configPath: '.gemini/islx-mcp.json + AGENTS.md',
        snippet: `<!-- AGENTS.md -->\n1. Query islx_resolve / islx_execute for 0-token verified skills before re-implementing.\n2. Run node .islx/hooks/volition-pre-tool.mjs --agent antigravity before shell/file mutations.`,
      };
    }
    return {
      cliCommand: 'npx islx hook install --client git-ci && npx islx test-agent',
      configPath: '.github/workflows/islx-gate.yml + .git/hooks/pre-commit',
      snippet: `name: SkimpCode Assurance & Volition PR Gate\non: [pull_request]\njobs:\n  islx-assurance:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: npx islx test-agent --install --json`,
    };
  }

  /** False when the user said no, and the rule stayed as it was. */
  async setVolitionRuleMode(action: string, mode: VolitionRuleMode): Promise<boolean> {
    const target = this.volitionRules.find((r) => r.action === action);
    if (!target || target.locked) return false;
    if (target.mode === mode) return true;
    const { state } = this.rules;
    await this.changeRules({ ...state, rules: { ...state.rules, [action]: mode } });
    if (this.rules.state.rules[action] !== mode) return false;
    const modeLabel = mode === 'allow' ? 'Allow' : mode === 'ask' ? 'Ask' : "Don't Allow";
    this.recordVolitionAudit(`Rule → ${modeLabel}`, target.label, 'Owner');
    this.appendLocalLedgerEvent('VOLITION_RULE_UPDATED', 'owner', 'volition_rule', `${action}:${mode}`);
    this.notify();
    return true;
  }

  /** Every rule that can be changed to Allow, in one question. */
  async allowAllRules(): Promise<boolean> {
    const { state } = this.rules;
    await this.changeRules({ ...state, rules: Object.fromEntries(RULES.map((r) => [r.action, r.locked ? r.mode : 'allow'])) });
    if (this.volitionRules.some((r) => !r.locked && r.mode !== 'allow')) return false;
    this.recordVolitionAudit('Every rule → Allow', 'All rules', 'Owner');
    this.notify();
    return true;
  }

  async resetVolitionRules(): Promise<boolean> {
    const start = defaultRules();
    await this.changeRules(start);
    if (JSON.stringify([this.rules.state.rules, this.rules.state.protected]) !== JSON.stringify([start.rules, start.protected])) return false;
    this.recordVolitionAudit('Reset defaults', 'Rules and protected files', 'Owner');
    this.appendLocalLedgerEvent('VOLITION_CONTRACT_RESET', 'owner', 'volition_contract', 'defaults');
    this.notify();
    return true;
  }

  async addProtectedGlob(pattern: string): Promise<{ readonly ok: boolean; readonly error?: string }> {
    const clean = pattern.trim();
    const { state } = this.rules;
    if (!clean) return { ok: false, error: 'Enter a file, a folder or a pattern such as src/payments/**.' };
    if (state.protected.includes(clean)) return { ok: false, error: `"${clean}" is already protected.` };
    await this.changeRules({ ...state, protected: [...state.protected, clean] });
    if (!this.rules.state.protected.includes(clean)) return { ok: false, error: `"${clean}" can't be protected. Use a path inside the project.` };
    this.recordVolitionAudit('Protected', clean, 'Owner');
    this.appendLocalLedgerEvent('VOLITION_PATH_LOCKED', 'owner', 'locked_path', clean);
    this.notify();
    return { ok: true };
  }

  async removeProtectedGlob(pattern: string): Promise<boolean> {
    const { state } = this.rules;
    await this.changeRules({ ...state, protected: state.protected.filter((g) => g !== pattern) });
    if (this.rules.state.protected.includes(pattern)) return false;
    this.recordVolitionAudit('No longer protected', pattern, 'Owner');
    this.appendLocalLedgerEvent('VOLITION_PATH_UNLOCKED', 'owner', 'locked_path', pattern);
    this.notify();
    return true;
  }

  /** What the rules for everyone say about a command: the same check the agents get (shared/agent-rules.mjs). */
  evaluateVolitionCommand(command: string): VolitionCommandCheckResult {
    const { verdict, action, label, what, reason } = decide(
      { ...this.rules.state, exceptions: {} }, { agent: 'claude', root: this.snapshot.project.repoPath || '/' }, 'Bash', { command: command.trim() });
    return {
      verdict: verdict === 'pass' ? 'allow' : verdict,
      matchedAction: action,
      matchedLabel: label,
      reason,
      summary: what && what !== command.trim() ? `${what}: ${reason}` : reason,
    };
  }

  private recordVolitionAudit(decision: string, resource: string, actor: string): void {
    const entry: VolitionAuditItem = {
      id: nextClientId('vaud'),
      decision,
      resource,
      actor,
      time: new Date().toISOString(),
    };
    this.volitionAudit = [entry, ...this.volitionAudit].slice(0, 80);
  }

  private appendLocalLedgerEvent(
    transitionType: string,
    actor: string,
    entityType: string,
    entityId: string,
    assuranceTier = 'UNVERIFIED',
  ): void {
    const prevSeq = this.snapshot.timeline.seq;
    const nextSeq = prevSeq + 1;
    const prevHash = this.snapshot.timeline.events[this.snapshot.timeline.events.length - 1]?.eventHash ?? this.snapshot.timeline.rootStateHash;
    const nowIso = new Date().toISOString();
    const eventHash = fnv1aHex(`${prevHash}:${nextSeq}:${transitionType}:${entityId}:${nowIso}`, 64);
    const rootStateHash = fnv1aHex(`root:${eventHash}:${nextSeq}`, 64);
    const ev: TimelineEvent = {
      seq: nextSeq,
      prevEventHash: prevHash,
      eventHash,
      timestamp: nowIso,
      transitionType,
      actor,
      authorityScope: this.snapshot.flowPolicy,
      assuranceTier,
      changedEntities: [{ entityType, entityId, action: 'update', fromVersion: 0, toVersion: 1 }],
      deltas: {
        [`${entityType}:${entityId}`]: {
          prevState: null,
          nextState: { updatedAt: nowIso },
        },
      },
      rootStateHash,
      receiptSignature: '',
    };
    this.snapshot = {
      ...this.snapshot,
      lastSeq: Math.max(this.snapshot.lastSeq, nextSeq),
      timeline: {
        ...this.snapshot.timeline,
        seq: nextSeq,
        rootStateHash,
        ledgerValid: false,
        events: [...this.snapshot.timeline.events, ev],
      },
    };
  }

  private async functionCommand(type: string, payload: Record<string, unknown>, repairScope?: string) {
    await this.ensureInitialized();
    if (!this.getBridge()) throw new Error('Saved functions require the workspace host.');
    if (repairScope && repairScope !== functionRepairScope(this.snapshot)) {
      throw new Error('The project or chat changed. Review the repair again.');
    }
    const result = await this.invokeBridge(type, payload);
    if (result.ok !== true) throw new Error(String(result.reason ?? result.code ?? 'The host could not confirm this operation.'));
    return result;
  }

  async listSavedFunctions(): Promise<readonly SavedFunction[]> {
    const result = await this.functionCommand('workspace.listSavedFunctions', {});
    const items = z.array(savedFunction).safeParse(result.items);
    if (!items.success) throw new Error('The host returned an invalid list of functions.');
    return items.data;
  }

  async listFunctionSuggestions(): Promise<FunctionSuggestions> {
    const result = await this.functionCommand('workspace.listFunctionSuggestions', {});
    const suggestions = functionSuggestions.safeParse(result);
    if (!suggestions.success) throw new Error('The host returned invalid function suggestions.');
    return suggestions.data;
  }

  async saveCombination(review: CombinationReview): Promise<void> {
    // Re-read what the user saw before asking the host to prove the pinned pair.
    // A renderer can send only the proposal ID and the host's review binding.
    const shown = combinationReview.parse(review);
    const { combinations } = await this.listFunctionSuggestions();
    const current = combinations.find((c) => c.proposalId === shown.proposalId);
    if (!current || JSON.stringify(current) !== JSON.stringify(shown)) {
      throw new Error('This suggestion changed. Review the latest combination before saving.');
    }
    const result = await this.functionCommand('workspace.saveCombination', {
      proposalId: shown.proposalId, reviewHash: shown.reviewHash,
    });
    if (result.capabilityId !== shown.capabilityId) throw new Error('The host did not confirm the reviewed combination.');
    await this.refreshFromBridge();
  }

  async reviewFunction(path: string, title: string): Promise<FunctionReview> {
    const result = await this.functionCommand('workspace.reviewFunction', { path, title });
    const review = functionReview.safeParse(result.review);
    if (!review.success || review.data.path !== path || review.data.title !== title) {
      throw new Error('The host could not confirm the requested file and title.');
    }
    return review.data;
  }

  async saveFunction({ path, title, reviewHash, capabilityId }: FunctionReview): Promise<void> {
    const result = await this.functionCommand('workspace.saveFunction', { path, title, reviewHash });
    if (result.capabilityId !== capabilityId) throw new Error('The host did not confirm the reviewed function.');
    await this.refreshFromBridge();
  }

  async reverifyFunction(capabilityId: string): Promise<void> {
    await this.functionCommand('workspace.reverifyFunction', { capabilityId });
    await this.refreshFromBridge();
  }

  async reviewFunctionReuse(capabilityId: string, path: string): Promise<FunctionReuseReview> {
    const scope = functionRepairScope(this.snapshot);
    if (!scope) throw new Error('Open an idle project chat in Flow mode first.');
    const deadline = Date.now() + 300_000;
    const items = await this.listSavedFunctions();
    const item = items.find(entry => entry.capabilityId === capabilityId);
    const response = await this.functionCommand('workspace.reviewFunctionReuse', {capabilityId, path}, scope);
    const review = functionReuseReview.safeParse(response.review);
    if (!review.success || scope !== functionRepairScope(this.snapshot) ||
        !item?.active || !item.path || item.parts || item.expiresAtMs <= Date.now() ||
        review.data.conversationId !== this.snapshot.activeConversationId || review.data.capabilityId !== capabilityId ||
        review.data.from !== item.path || review.data.path !== path || review.data.title !== item.title) {
      throw new Error('The saved function or chat changed. Review the calculation again.');
    }
    const shown = Object.freeze(review.data);
    this.reuseScopes.set(shown, {scope, expiresAt: Math.min(deadline, item.expiresAtMs)});
    return shown;
  }

  async applyFunctionReuse(shown: FunctionReuseReview): Promise<string> {
    const issued = this.reuseScopes.get(shown);
    this.reuseScopes.delete(shown);
    if (!issued || issued.scope !== functionRepairScope(this.snapshot) || Date.now() >= issued.expiresAt)
      throw new Error('Preview this calculation again in the current chat.');
    const {capabilityId, reviewHash} = shown;
    const result = await this.functionCommand('workspace.applyFunctionReuse', {capabilityId, reviewHash}, issued.scope);
    if (result.capabilityId !== capabilityId || typeof result.checkpointId !== 'string' || !result.checkpointId.trim())
      throw new Error('The host could not confirm the change. Inspect the destination before retrying.');
    await this.refreshFromBridge();
    return result.checkpointId;
  }

  async reviewFunctionRepair(capabilityId: string): Promise<FunctionRepairReview> {
    const scope = functionRepairScope(this.snapshot);
    if (!scope) throw new Error('Review a repair from an idle project chat in Flow mode.');
    const deadline = Date.now() + 5 * 60_000;
    const [items, result] = await Promise.all([
      this.listSavedFunctions(),
      this.functionCommand('workspace.reviewFunctionRepair', { capabilityId }, scope),
    ]);
    const item = items.find((entry) => entry.capabilityId === capabilityId);
    const review = functionRepairReview.safeParse(result.review);
    if (!review.success || scope !== functionRepairScope(this.snapshot) ||
        !item?.path || item.parts || item.active || item.expiresAtMs <= Date.now() ||
        review.data.conversationId !== this.snapshot.activeConversationId || review.data.capabilityId !== capabilityId ||
        review.data.path !== item.path || review.data.title !== item.title) {
      throw new Error('The saved function or chat changed. Reopen Saved to review it.');
    }
    const shown = Object.freeze(review.data);
    // Re-reading the host's preview must never extend the original five-minute review window.
    this.repairScopes.set(shown, { scope, expiresAt: Math.min(deadline, item.expiresAtMs) });
    return shown;
  }

  async applyFunctionRepair(shown: FunctionRepairReview): Promise<{ checkpointId: string; restored: boolean }> {
    const issued = this.repairScopes.get(shown);
    // A confirmation is single use, even if another request arrives during proof.
    this.repairScopes.delete(shown);
    if (!issued || issued.scope !== functionRepairScope(this.snapshot) || Date.now() >= issued.expiresAt) {
      throw new Error('Review the repair in this chat first.');
    }
    const { scope, expiresAt } = issued;
    const { capabilityId, reviewHash } = shown;
    const current = await this.reviewFunctionRepair(capabilityId);
    if (Date.now() >= expiresAt || scope !== functionRepairScope(this.snapshot) || JSON.stringify(current) !== JSON.stringify(shown)) {
      throw new Error('The repair changed. Review the current expression before applying.');
    }
    // No file path, source text or replacement instructions can cross back to the host.
    const result = await this.functionCommand('workspace.applyFunctionRepair', { capabilityId, reviewHash }, scope);
    if (result.capabilityId !== capabilityId || typeof result.checkpointId !== 'string' || !result.checkpointId.trim() ||
        typeof result.restored !== 'boolean') {
      throw new Error('The host did not confirm the repair. Check the file before retrying.');
    }
    await this.refreshFromBridge();
    return { checkpointId: result.checkpointId, restored: result.restored };
  }

  async forgetFunction(capabilityId: string): Promise<void> {
    await this.functionCommand('workspace.forgetFunction', { capabilityId });
    await this.refreshFromBridge();
  }

  async invokeCapabilityDirect(
    capabilityId: string,
    inputs: Readonly<Record<string, unknown>> = {},
  ): Promise<DirectCapabilityRunResult> {
    await this.ensureInitialized();
    const cap = this.snapshot.capabilities.find((c) => c.capabilityId === capabilityId);
    const unavailable = (error: string): DirectCapabilityRunResult => ({
      ok: false, capabilityKey: cap?.key ?? capabilityId, latencyMs: 0, receiptId: '', receiptHash: '', output: { error },
    });
    if (!this.getBridge()) return unavailable('Capability execution requires the workspace host.');
    if (!cap) return unavailable('Skill not found');
    const turn = await this.sendMessage({
      // The selected entry pins the ID even if its title resembles a function call.
      prompt: capabilityId.startsWith('workspace.') ? capabilitySlashToken(cap) : cap.triggerPhrases[0] ?? `Execute ${cap.title}`,
      capabilityId,
      inputs,
    });
    if (!turn?.receiptVerified || !turn.receiptId || !turn.receiptHash || turn.capital?.capabilityId !== capabilityId ||
        !isVerifiedReuseTurn(turn)) {
      return unavailable(turn?.error ?? 'The host did not confirm verified execution of the requested capability.');
    }
    return {
      ok: true, capabilityKey: cap.key, latencyMs: turn.totalWallMs, receiptId: turn.receiptId,
      receiptHash: turn.receiptHash, output: turn.output,
    };
  }

  dispose(): void {
    if (this.unsubscribeBridgeEvents) {
      this.unsubscribeBridgeEvents();
      this.unsubscribeBridgeEvents = null;
    }
    this.listeners.clear();
  }

  private async invokeBridge(
    type: string,
    payload: Record<string, unknown> = {},
    explicitRequestId?: string,
    autoMerge = true,
  ): Promise<Record<string, unknown>> {
    const bridge = this.getBridge();
    if (!bridge) {
      throw new Error('CANONICAL_BRIDGE_UNAVAILABLE');
    }
    const requestId = explicitRequestId ?? nextClientId('req');
    const nowIso = new Date().toISOString();
    const safePayload = { ...payload };
    // Never forward untrusted privilege fields from renderer
    delete safePayload.approvalGrant;
    if (safePayload.authorityScope === 'privileged' || safePayload.authorityScope === 'approval_gated') {
      delete safePayload.authorityScope;
    }

    const envelope = {
      contractVersion: WORKSPACE_CONTRACT_VERSION,
      requestId,
      idempotencyKey: requestId,
      timestamp: nowIso,
      sentAt: nowIso,
      type,
      payload: safePayload,
    };
    const res = await bridge.invoke(envelope);
    if (autoMerge && res && typeof res === 'object') {
      const maybeSnap =
        (res.snapshot as Record<string, unknown> | undefined) ??
        ((res.data as Record<string, unknown> | undefined)?.snapshot as Record<string, unknown> | undefined);
      if (maybeSnap && typeof maybeSnap === 'object') {
        this.mergeRemoteSnapshot(maybeSnap);
      }
    }
    return (res ?? {}) as Record<string, unknown>;
  }

  private async recoverStreamGap(info: {
    readonly reason: 'EPOCH_CHANGED' | 'SEQUENCE_GAP';
    readonly lastSeq: number;
    readonly receivedSeq: number;
    readonly epoch: string | null;
    readonly receivedEpoch: string;
  }): Promise<void> {
    if (this.isRecoveringGap || !this.getBridge()) return;
    this.isRecoveringGap = true;
    try {
      if (info.reason === 'EPOCH_CHANGED') {
        await this.refreshFromBridge(true);
        return;
      }
      const replayRes = await this.invokeBridge('workspace.replayEventsSince', {
        afterSeq: info.lastSeq,
        sinceSeq: info.lastSeq,
        epoch: info.epoch,
        clientEpoch: info.epoch,
      });
      const replayData = (replayRes.replay as Record<string, unknown> | undefined) ?? replayRes;
      const resyncRequired = Boolean(replayData.resyncRequired);
      const events = Array.isArray(replayData.events) ? replayData.events : [];
      if (resyncRequired) {
        await this.refreshFromBridge(true);
      } else {
        for (const ev of events) {
          this.streamReceiver.ingest(ev);
        }
      }
    } catch {
      await this.refreshFromBridge(true).catch(() => undefined);
    } finally {
      this.isRecoveringGap = false;
    }
  }

  async refreshFromBridge(resetEpoch = false): Promise<WorkspaceSnapshot> {
    if (!this.getBridge()) return this.snapshot;
    if (this.refreshInFlight) {
      this.refreshQueued = true;
      if (resetEpoch) this.refreshQueuedReset = true;
      return this.refreshInFlight;
    }
    const run = async (reset: boolean): Promise<WorkspaceSnapshot> => {
      const res = await this.invokeBridge('workspace.getSnapshot', {}, undefined, false);
      const rawSnap =
        (res.snapshot as Record<string, unknown> | undefined) ??
        ((res.data as Record<string, unknown> | undefined)?.snapshot as Record<string, unknown> | undefined) ??
        res;
      this.mergeRemoteSnapshot(rawSnap, reset);
      if (this.refreshQueued) {
        const nextReset = this.refreshQueuedReset;
        this.refreshQueued = false;
        this.refreshQueuedReset = false;
        return run(nextReset);
      }
      return this.snapshot;
    };
    const task = run(resetEpoch).finally(() => {
      if (this.refreshInFlight === task) this.refreshInFlight = null;
      this.refreshQueued = false;
      this.refreshQueuedReset = false;
    });
    this.refreshInFlight = task;
    return task;
  }

  private mergeSingleConversation(
    rawConv: Record<string, unknown>,
    nextActiveId?: string,
    nextActiveModel?: WorkspaceModelOption,
  ): ConversationThread {
    const checkpointById = new Map<string, CheckpointSummary>();
    const checkpointByReq = new Map<string, CheckpointSummary>();
    for (const c of this.snapshot.recoveryCheckpoints) {
      checkpointById.set(c.checkpointId, c);
      if (c.requestId) checkpointByReq.set(c.requestId, c);
    }
    const normalized = this.normalizeConversation(
      rawConv,
      checkpointById,
      checkpointByReq,
      this.snapshot.pendingApprovals,
      this.snapshot.capabilities,
    );
    const exists = this.snapshot.conversations.some((c) => c.conversationId === normalized.conversationId);
    const conversations = exists
      ? this.snapshot.conversations.map((c) => (c.conversationId === normalized.conversationId ? normalized : c))
      : [normalized, ...this.snapshot.conversations];
    this.snapshot = {
      ...this.snapshot,
      ...(nextActiveId ? { activeConversationId: nextActiveId } : {}),
      ...(nextActiveModel ? { activeModelConfig: nextActiveModel } : {}),
      conversations,
    };
    this.notify();
    return normalized;
  }

  /* ---------------- Snapshot Normalization from @islx/workspace-host ---------------- */

  private mergeRemoteSnapshot(raw: Record<string, unknown>, forceResetStream = false): void {
    if (!raw || typeof raw !== 'object') return;

    const streamObj = raw.eventStream && typeof raw.eventStream === 'object' ? (raw.eventStream as Record<string, unknown>) : null;
    const streamEpoch = String(raw.streamEpoch ?? streamObj?.epoch ?? this.snapshot.streamEpoch);
    const lastSeq = Number(raw.lastSeq ?? streamObj?.currentSeq ?? this.snapshot.lastSeq);
    if (forceResetStream) {
      this.streamReceiver.reset(streamEpoch, lastSeq);
    } else {
      this.streamReceiver.syncCursor(streamEpoch, lastSeq);
    }

    const rawFlow = String(
      (raw.flowPolicy as Record<string, unknown> | undefined)?.mode ??
        raw.flowPolicy ??
        raw.flowMode ??
        this.snapshot.flowPolicy,
    ).toLowerCase();
    const hostPolicy: FlowPolicyMode = rawFlow === 'strict' ? 'strict' : 'flow';
    const flowPolicy: FlowPolicyMode = !this.rulesBridge() ? hostPolicy : this.rules.state.follow ? 'flow' : 'strict';
    if (hostPolicy !== flowPolicy) queueMicrotask(() => void this.tellHost().catch(() => undefined)); // another project was opened

    const rawModelCfg =
      raw.activeModelConfig && typeof raw.activeModelConfig === 'object'
        ? (raw.activeModelConfig as Record<string, unknown>)
        : null;
    const activeProviderId = String(rawModelCfg?.providerId ?? this.snapshot.activeModelConfig.providerId);
    const activeModelId = String(rawModelCfg?.modelId ?? this.snapshot.activeModelConfig.modelId);
    const matchedOption =
      [...WORKSPACE_MODEL_OPTIONS, ...pickerOptions].find((m) => m.providerId === activeProviderId || m.id === activeProviderId) ??
      {
        id: activeProviderId,
        label: String(rawModelCfg?.label ?? activeProviderId),
        providerId: activeProviderId,
        modelId: activeModelId,
        sessionLifecycle: (rawModelCfg?.sessionLifecycle as WorkspaceModelOption['sessionLifecycle']) ?? 'logical-cli-resume',
        billingMode: (rawModelCfg?.billingMode as WorkspaceModelOption['billingMode']) ?? 'subscription-cli',
      };
    const activeModelConfig: WorkspaceModelOption = {
      ...matchedOption,
      modelId: activeModelId || matchedOption.modelId,
    };

    // Project normalization
    const rawProj = raw.project && typeof raw.project === 'object' ? (raw.project as Record<string, unknown>) : null;
    const project = rawProj
      ? {
          projectId: String(rawProj.projectId ?? this.snapshot.project.projectId),
          name: String(rawProj.name ?? this.snapshot.project.name),
          repoPath: String(rawProj.repoPath ?? rawProj.rootPath ?? rawProj.workspaceRoot ?? this.snapshot.project.repoPath),
          branch: String(rawProj.branch ?? this.snapshot.project.branch),
          openedAt: String(rawProj.openedAt ?? rawProj.updatedAt ?? this.snapshot.project.openedAt),
        }
      : this.snapshot.project;

    // Capabilities normalization (attaching flywheel provenance by capabilityId when present)
    const rawCapsContainer = raw.capabilities;
    const rawProvList =
      rawCapsContainer &&
      typeof rawCapsContainer === 'object' &&
      Array.isArray((rawCapsContainer as Record<string, unknown>).provenance)
        ? ((rawCapsContainer as Record<string, unknown>).provenance as Record<string, unknown>[])
        : [];
    const provByCapId = new Map<string, Record<string, unknown>>();
    for (const p of rawProvList) {
      if (typeof p.capabilityId === 'string') provByCapId.set(p.capabilityId, p);
    }

    const rawCapItems = Array.isArray(raw.capabilityItems)
      ? raw.capabilityItems
      : Array.isArray(rawCapsContainer)
        ? rawCapsContainer
        : rawCapsContainer && typeof rawCapsContainer === 'object' && Array.isArray((rawCapsContainer as Record<string, unknown>).items)
          ? ((rawCapsContainer as Record<string, unknown>).items as unknown[])
          : null;

    const capabilities: readonly WorkspaceCapability[] = rawCapItems
      ? rawCapItems.map((item) => {
          const obj = item as Record<string, unknown>;
          const cid = String(obj.capabilityId ?? obj.id ?? '');
          const attachedProv = obj.provenance ?? provByCapId.get(cid);
          return this.normalizeCapability(attachedProv ? { ...obj, provenance: attachedProv } : obj);
        })
      : this.snapshot.capabilities;

    // Checkpoints & Rollback History
    const rawCheckpoints = Array.isArray(raw.recoveryCheckpoints)
      ? raw.recoveryCheckpoints
      : Array.isArray(raw.checkpoints)
        ? raw.checkpoints
        : null;
    const recoveryCheckpoints: readonly CheckpointSummary[] = rawCheckpoints
      ? rawCheckpoints.map((c) => this.normalizeCheckpoint(c as Record<string, unknown>))
      : this.snapshot.recoveryCheckpoints;

    const checkpointById = new Map<string, CheckpointSummary>();
    const checkpointByReq = new Map<string, CheckpointSummary>();
    for (const ckpt of recoveryCheckpoints) {
      checkpointById.set(ckpt.checkpointId, ckpt);
      if (ckpt.requestId) checkpointByReq.set(ckpt.requestId, ckpt);
    }

    const rawRollbacks = Array.isArray(raw.rollbackHistory) ? raw.rollbackHistory : null;
    const rollbackHistory: readonly RollbackRecord[] = rawRollbacks
      ? rawRollbacks.map((r) => this.normalizeRollback(r as Record<string, unknown>))
      : this.snapshot.rollbackHistory;

    // Pending & Historical Approvals
    const volitionObj = raw.volition && typeof raw.volition === 'object' ? (raw.volition as Record<string, unknown>) : null;
    const rawInlineApprovals = Array.isArray(raw.pendingInlineApprovals)
      ? raw.pendingInlineApprovals
      : Array.isArray(raw.pendingApprovals)
        ? raw.pendingApprovals
        : Array.isArray(volitionObj?.pendingApprovals)
          ? (volitionObj?.pendingApprovals as unknown[])
          : null;

    const pendingApprovals: readonly PendingApprovalItem[] = rawInlineApprovals
      ? rawInlineApprovals
          .map((a) => this.normalizeApproval(a as Record<string, unknown>))
          .filter((a) => a.status === 'PENDING')
      : this.snapshot.pendingApprovals;

    const rawApprovalHist = Array.isArray(raw.inlineApprovalHistory)
      ? raw.inlineApprovalHistory
      : Array.isArray(raw.approvalHistory)
        ? raw.approvalHistory
        : Array.isArray(volitionObj?.approvalHistory)
          ? (volitionObj?.approvalHistory as unknown[])
          : null;
    const approvalHistory: readonly PendingApprovalItem[] = rawApprovalHist
      ? rawApprovalHist.map((a) => this.normalizeApproval(a as Record<string, unknown>))
      : pendingApprovals.length > 0
        ? pendingApprovals
        : this.snapshot.approvalHistory;

    // Conversations & Turns
    const rawConvs = Array.isArray(raw.conversations) ? raw.conversations : null;
    let conversations: readonly ConversationThread[] = this.snapshot.conversations;
    if (rawConvs && rawConvs.length > 0) {
      conversations = rawConvs.map((c) =>
        this.normalizeConversation(c as Record<string, unknown>, checkpointById, checkpointByReq, pendingApprovals, capabilities),
      );
    }
    const activeConversationId =
      typeof raw.activeConversationId === 'string' && conversations.some((c) => c.conversationId === raw.activeConversationId)
        ? raw.activeConversationId
        : conversations[0]?.conversationId ?? this.snapshot.activeConversationId;

    // Sentinel
    const rawSentinel = raw.sentinel && typeof raw.sentinel === 'object' ? (raw.sentinel as Record<string, unknown>) : null;
    const rawAxes =
      rawSentinel?.axes && typeof rawSentinel.axes === 'object'
        ? (rawSentinel.axes as Record<string, unknown>)
        : null;
    const sentinel = rawSentinel
      ? {
          valid: rawSentinel.valid === true,
          code: String(rawSentinel.code ?? 'SENTINEL_UNVERIFIED'),
          axes: {
            contractSha256: String(rawAxes?.contractSha256 ?? this.snapshot.sentinel.axes.contractSha256),
            requirementSha256: String(rawAxes?.requirementSha256 ?? this.snapshot.sentinel.axes.requirementSha256),
            authorityScopeHash: String(rawAxes?.authorityScopeHash ?? this.snapshot.sentinel.axes.authorityScopeHash),
            dependencySliceHash: String(rawAxes?.dependencySliceHash ?? this.snapshot.sentinel.axes.dependencySliceHash),
            envSchemaHash: String(rawAxes?.envSchemaHash ?? this.snapshot.sentinel.axes.envSchemaHash),
            leaseExpiresAtMs: Number(rawAxes?.leaseExpiresAtMs ?? this.snapshot.sentinel.axes.leaseExpiresAtMs),
          },
        }
      : this.snapshot.sentinel;

    // Timeline
    const rawTimeline = raw.timeline && typeof raw.timeline === 'object' ? (raw.timeline as Record<string, unknown>) : null;
    const timeline = rawTimeline
      ? {
          seq: Number(rawTimeline.seq ?? this.snapshot.timeline.seq),
          rootStateHash: String(rawTimeline.rootStateHash ?? this.snapshot.timeline.rootStateHash),
          ledgerValid: (rawTimeline.ledgerValid ?? rawTimeline.integrityValid) === true,
          events: Array.isArray(rawTimeline.events)
            ? (rawTimeline.events as Record<string, unknown>[]).map((ev) => ({
                seq: Number(ev.seq ?? 0),
                prevEventHash: String(ev.prevEventHash ?? '0'.repeat(64)),
                eventHash: String(ev.eventHash ?? fnv1aHex(JSON.stringify(ev), 64)),
                timestamp: String(ev.timestamp ?? new Date().toISOString()),
                transitionType: String(ev.transitionType ?? ev.type ?? 'STATE_TRANSITION'),
                actor: String(ev.actor ?? 'workspace-host'),
                authorityScope: String(ev.authorityScope ?? 'read_only'),
                assuranceTier: String(ev.assuranceTier ?? 'UNVERIFIED'),
                changedEntities: Array.isArray(ev.changedEntities)
                  ? (ev.changedEntities as TimelineEvent['changedEntities'])
                  : [],
                deltas:
                  ev.deltas && typeof ev.deltas === 'object'
                    ? (ev.deltas as TimelineEvent['deltas'])
                    : {},
                rootStateHash: String(ev.rootStateHash ?? rawTimeline.rootStateHash ?? '0'.repeat(64)),
                receiptSignature: formatReceiptSignature(ev.receiptSignature),
              }))
            : this.snapshot.timeline.events,
          entities: Array.isArray(rawTimeline.entities)
            ? (rawTimeline.entities as Record<string, unknown>[]).map((ent) => ({
                entityType: String(ent.entityType ?? 'entity'),
                entityId: String(ent.entityId ?? 'id'),
                version: Number(ent.version ?? 1),
                state: ent.state && typeof ent.state === 'object' ? (ent.state as Record<string, unknown>) : {},
                stateHash: String(ent.stateHash ?? fnv1aHex(JSON.stringify(ent.state ?? {}), 64)),
                updatedAtSeq: Number(ent.updatedAtSeq ?? 0),
                dirty: Boolean(ent.dirty ?? false),
                assuranceTier: String(ent.assuranceTier ?? 'UNVERIFIED'),
              }))
            : this.snapshot.timeline.entities,
        }
      : this.snapshot.timeline;

    // Economics & Capital Summary
    const rawEcon = raw.economics && typeof raw.economics === 'object' ? (raw.economics as Record<string, unknown>) : null;
    const rawCapSummary =
      raw.capitalSummary && typeof raw.capitalSummary === 'object'
        ? (raw.capitalSummary as Record<string, unknown>)
        : null;
    const rawByTier =
      rawEcon?.byTier && typeof rawEcon.byTier === 'object'
        ? (rawEcon.byTier as Record<string, Record<string, unknown>>)
        : null;
    // v1 used generic token prices in the fields labeled as live spend.
    const reported = rawEcon?.schema === 'islx.workspace-economics/v2';
    const inferenceUsd = reported && rawEcon?.unpricedRuns === 0 ? numOrNull(rawEcon.totalInferenceUsd) : null;
    const normalizeTierBucket = (id: ModelTierId) => {
      const b = rawByTier?.[id];
      return {
        count: Number(b?.count ?? this.snapshot.economics.byTier[id].count),
        tokensUsed: Number(b?.tokensUsed ?? this.snapshot.economics.byTier[id].tokensUsed),
        inferenceUsd: reported && b?.unpricedRuns === 0 ? numOrNull(b.inferenceUsd) : null,
        avgLatencyMs: Number(b?.avgLatencyMs ?? this.snapshot.economics.byTier[id].avgLatencyMs),
      };
    };

    const economics: EconomicsSummary = rawEcon
      ? {
          editHistory: reported ? parseEditHistory(rawEcon.editHistory) : undefined,
          fabricatedTokens: false,
          liveSpendUsd: null,
          reportedInferenceUsd: reported ? numOrNull(rawEcon.reportedInferenceUsd) : null,
          estimatedInferenceUsd: numOrNull(reported ? rawEcon.estimatedInferenceUsd : rawEcon.totalInferenceUsd),
          unpricedRuns: num(reported ? rawEcon.unpricedRuns : rawEcon.totalRuns),
          rehearsedCounterfactualSavingsTokens: Number(
            rawCapSummary?.avoidedTokensEstimateTotal ??
              rawCapSummary?.avoidedTokensEstimate ??
              rawCapSummary?.rehearsedCounterfactualSavingsTokens ??
              0,
          ),
          crossModelReuseHits: Number(rawCapSummary?.crossModelReuseCount ?? rawCapSummary?.crossModelReuseHits ?? 0),
          totalRuns: Number(rawEcon.totalRuns ?? 0),
          zeroTokenHits: Number(rawEcon.zeroTokenHits ?? 0),
          autonomousReuseRate: Number(rawEcon.autonomousReuseRate ?? 0),
          crystallizedCount: Number(rawEcon.crystallizedCount ?? 0),
          verifiedReceiptsCount: Number(rawEcon.verifiedReceiptsCount ?? 0),
          totalTokensUsed: Number(rawEcon.totalTokensUsed ?? 0),
          totalInferenceUsd: inferenceUsd,
          totalHostComputeUsd: numOrNull(rawEcon.totalHostComputeUsd),
          totalUsd: inferenceUsd,
          byTier: {
            zero_token_wasm: normalizeTierBucket('zero_token_wasm'),
            fast_islx: normalizeTierBucket('fast_islx'),
            frontier: normalizeTierBucket('frontier'),
          },
        }
      : { ...this.snapshot.economics, editHistory: undefined };

    // Tasks list (derived from raw.tasks or flattened from conversations)
    const flattenedTurns = conversations.flatMap((c) => c.turns);
    const tasks: readonly WorkspaceTaskCard[] = Array.isArray(raw.tasks)
      ? (raw.tasks as Record<string, unknown>[]).map((t) => ({
          taskId: String(t.taskId ?? t.requestId ?? nextClientId('task')),
          prompt: String(t.prompt ?? ''),
          domain: typeof t.domain === 'string' ? t.domain : null,
          status: String(t.status ?? 'UNVERIFIED'),
          decision: String(t.decision ?? ''),
          approvalId: typeof t.approvalId === 'string' ? t.approvalId : undefined,
          blockedPaths: Array.isArray(t.blockedPaths) ? t.blockedPaths.filter((p): p is string => typeof p === 'string') : [],
          verifiedReuse: t.verifiedReuse === true && t.tokensUsed === 0 && t.fabricatedTokens !== true,
          routeTier: (t.routeTier as ModelTierId | null) ?? null,
          routeReason: String(t.routeReason ?? ''),
          capabilityId: typeof t.capabilityId === 'string' ? t.capabilityId : null,
          capabilityKey: typeof t.capabilityKey === 'string' ? t.capabilityKey : null,
          assuranceClass: mapAssuranceTierToClass(String(t.assuranceClass ?? t.assuranceTier ?? 'UNVERIFIED')),
          executionPath: (t.executionPath as ExecutionPath | null) ?? null,
          tokensUsed: Number(t.tokensUsed ?? 0),
          fabricatedTokens: false,
          latencyMs: Number(t.latencyMs ?? 0),
          receiptId: typeof t.receiptId === 'string' ? t.receiptId : null,
          receiptHash: typeof t.receiptHash === 'string' ? t.receiptHash : null,
          receiptVerified: t.receiptVerified === true && typeof t.receiptId === 'string' && !!t.receiptId,
          receipt: t.receipt && typeof t.receipt === 'object' ? (t.receipt as Record<string, unknown>) : null,
          output: t.output ?? null,
          candidateJs: typeof t.candidateJs === 'string' ? t.candidateJs : null,
          canCrystallize: t.canCrystallize === true && t.receiptVerified === true && !!t.receiptId &&
            (t.status === 'EXECUTED' || t.status === 'EXECUTED_WITH_PROVIDER_FALLBACK'),
          createdAt: String(t.createdAt ?? t.completedAt ?? ''),
        }))
      : flattenedTurns.map(taskFromTurn);

    // Witness History
    const witnessHistory: readonly WitnessPreviewResult[] = Array.isArray(raw.witnessHistory)
      ? (raw.witnessHistory as Record<string, unknown>[]).map((w) => this.normalizeWitness(w))
      : this.snapshot.witnessHistory;

    // Reflexes
    const rawReflexContainer = raw.reflexes;
    const rawReflexRules = Array.isArray(rawReflexContainer)
      ? rawReflexContainer
      : rawReflexContainer && typeof rawReflexContainer === 'object' && Array.isArray((rawReflexContainer as Record<string, unknown>).rules)
        ? ((rawReflexContainer as Record<string, unknown>).rules as unknown[])
        : null;
    const reflexes: readonly ReflexRuleItem[] = rawReflexRules
      ? rawReflexRules.map((rx) => {
          const r = rx as Record<string, unknown>;
          return {
            reflexId: String(r.reflexId ?? r.id ?? 'reflex.rule'),
            name: String(r.name ?? r.title ?? r.reflexId ?? 'Reflex Rule'),
            description: String(r.description ?? r.summary ?? ''),
            enabled: Boolean(r.enabled ?? true),
            entityTypes: Array.isArray(r.entityTypes) ? (r.entityTypes as string[]) : [],
            transitionTypes: Array.isArray(r.transitionTypes) ? (r.transitionTypes as string[]) : [],
            executionsCount: Number(r.executionsCount ?? r.runCount ?? 0),
            lastStatus: String(r.lastStatus ?? 'READY'),
            lastExecutedAt: typeof r.lastExecutedAt === 'string' ? r.lastExecutedAt : null,
            lastLatencyMs: typeof r.lastLatencyMs === 'number' ? r.lastLatencyMs : null,
          };
        })
      : this.snapshot.reflexes;

    const repoFiles = Array.isArray(raw.repoFiles)
      ? (raw.repoFiles as string[])
      : Array.isArray(raw.files)
        ? (raw.files as string[])
        : this.snapshot.repoFiles;

    const rawBridgeMigObj =
      raw.bridgeMigration && typeof raw.bridgeMigration === 'object' && !Array.isArray(raw.bridgeMigration)
        ? (raw.bridgeMigration as Record<string, unknown>)
        : null;
    const bridgeMigration: readonly BridgeMigrationStatusItem[] = Array.isArray(raw.bridgeMigration)
      ? (raw.bridgeMigration as BridgeMigrationStatusItem[])
      : Array.isArray(rawBridgeMigObj?.manifest)
        ? (rawBridgeMigObj.manifest as BridgeMigrationStatusItem[])
        : this.snapshot.bridgeMigration;

    this.snapshot = {
      ...this.snapshot,
      bridgeMode: 'electron-live',
      streamEpoch,
      lastSeq,
      flowPolicy,
      activeModelConfig,
      activeConversationId,
      conversations,
      repoFiles,
      recoveryCheckpoints,
      rollbackHistory,
      bridgeMigration,
      project,
      sentinel,
      capabilities,
      tasks,
      pendingApprovals,
      approvalHistory,
      witnessHistory,
      timeline,
      economics,
      reflexes,
      latestVibecheckReport:
        (raw.latestVibecheckReport as VibecheckRepoReport | null | undefined) ?? this.snapshot.latestVibecheckReport,
      latestMeridianReport:
        (raw.latestMeridianReport as Meridian3dReport | null | undefined) ?? this.snapshot.latestMeridianReport,
      latestSkillResult:
        (raw.latestSkillResult as ExoSkillRunResult | null | undefined) ?? this.snapshot.latestSkillResult,
    };
    this.notify();
  }

  private normalizeCapability(c: Record<string, unknown>): WorkspaceCapability {
    const capId = String(c.capabilityId ?? c.id ?? 'workspace.capability');
    const version = String(c.version ?? '1.0.0');
    const prov = c.provenance && typeof c.provenance === 'object' ? (c.provenance as Record<string, unknown>) : null;
    const digests =
      c.artifactDigests && typeof c.artifactDigests === 'object' ? (c.artifactDigests as Record<string, unknown>) : null;
    const assuranceTier = String(c.assuranceTier ?? prov?.internalAssuranceTier ?? 'UNVERIFIED');
    const assuranceClass = mapAssuranceTierToClass(String(c.assuranceClass ?? prov?.assuranceClass ?? assuranceTier));
    const wasmSha256 =
      typeof c.wasmSha256 === 'string'
        ? c.wasmSha256
        : typeof prov?.wasmSha256 === 'string'
          ? prov.wasmSha256
          : typeof digests?.wasmSha256 === 'string'
            ? digests.wasmSha256
            : null;

    return {
      capabilityId: capId,
      key: String(c.key ?? `${capId}@${version}`),
      version,
      title: String(c.title ?? capId),
      summary: String(c.summary ?? ''),
      executionMode: (c.executionMode as WorkspaceCapability['executionMode']) ?? 'deterministic',
      permissionScope: (c.permissionScope as PermissionScope) ?? 'read_only',
      domainFacets: Array.isArray(c.domainFacets) ? (c.domainFacets as string[]) : [],
      entityTargets: Array.isArray(c.entityTargets) ? (c.entityTargets as string[]) : [],
      ...(capId.startsWith('workspace.') && typeof c.symbol === 'string' && /^[A-Za-z_]\w*$/.test(c.symbol)
        ? { symbol: c.symbol } : {}),
      triggerPhrases: Array.isArray(c.triggerPhrases) ? (c.triggerPhrases as string[]) : [],
      typedInputs: Array.isArray(c.typedInputs)
        ? (c.typedInputs as WorkspaceCapability['typedInputs'])
        : undefined,
      assuranceTier,
      assuranceClass,
      wasmSha256,
      artifactSha256: typeof prov?.artifactSha256 === 'string' ? prov.artifactSha256 : wasmSha256,
      provenance: prov
        ? {
            capabilityId: capId,
            version,
            originModelId: String(prov.originModelId ?? 'first-party-pack'),
            originProviderId: String(prov.originProviderId ?? 'islx'),
            sourceSha256: typeof prov.sourceSha256 === 'string' ? prov.sourceSha256 : null,
            wasmSha256,
            artifactSha256: typeof prov.artifactSha256 === 'string' ? prov.artifactSha256 : wasmSha256,
            assuranceClass,
            reuseCount: Number(prov.reuseCount ?? 0),
            crossModelReuseCount: Number(prov.crossModelReuseCount ?? 0),
            admittedAt: typeof prov.admittedAt === 'string' ? prov.admittedAt : null,
          }
        : null,
      packId:
        typeof c.packId === 'string'
          ? c.packId
          : String(c.namespace ?? '').includes('workspace-local')
            ? 'workspace-crystallized'
            : String(c.namespace ?? '').replace(/^@islx\//, '') || undefined,
      sourceTaskId: typeof c.sourceTaskId === 'string' ? c.sourceTaskId : null,
    };
  }

  private normalizeCheckpoint(c: Record<string, unknown>): CheckpointSummary {
    const rawFiles = Array.isArray(c.affectedFiles) ? c.affectedFiles : Array.isArray(c.files) ? c.files : [];
    return {
      checkpointId: String(c.checkpointId ?? nextClientId('ckpt')),
      transactionId: typeof c.transactionId === 'string' ? c.transactionId : undefined,
      requestId: typeof c.requestId === 'string' ? c.requestId : null,
      conversationId: String(c.conversationId ?? 'conv_main'),
      summary: String(c.summary ?? 'Workspace change checkpoint'),
      status: (c.status as CheckpointSummary['status']) ?? 'COMMITTED',
      appliedToCheckout: Boolean(c.appliedToCheckout ?? true),
      affectedFiles: rawFiles.map((fRaw) => {
        const f = fRaw as Record<string, unknown>;
        return {
          relPath: String(f.relPath ?? f.path ?? ''),
          status: (f.status as StructuredFileDiff['status']) ?? 'modified',
          additions: Number(f.additions ?? 0),
          deletions: Number(f.deletions ?? 0),
          beforeSha256: typeof f.beforeSha256 === 'string' ? f.beforeSha256 : null,
          afterSha256: typeof f.afterSha256 === 'string' ? f.afterSha256 : null,
          hunks: Array.isArray(f.hunks) ? (f.hunks as StructuredDiffHunk[]) : [],
          unifiedDiff: String(f.unifiedDiff ?? ''),
        };
      }),
      recoveryLimitations: Array.isArray(c.recoveryLimitations) ? (c.recoveryLimitations as string[]) : [],
      nonReversibleExternalEffects: Array.isArray(c.nonReversibleExternalEffects)
        ? (c.nonReversibleExternalEffects as string[])
        : Array.isArray(c.externalSideEffects)
          ? (c.externalSideEffects as string[])
          : [],
      rollbackId: typeof c.rollbackId === 'string' ? c.rollbackId : null,
      createdAt: String(c.createdAt ?? new Date().toISOString()),
      finalizedAt: typeof c.finalizedAt === 'string' ? c.finalizedAt : null,
      rolledBackAt: typeof c.rolledBackAt === 'string' ? c.rolledBackAt : null,
    };
  }

  private normalizeRollback(r: Record<string, unknown>): RollbackRecord {
    const rcpt = r.receipt && typeof r.receipt === 'object' ? (r.receipt as Record<string, unknown>) : null;
    return {
      rollbackId: String(r.rollbackId ?? nextClientId('rb')),
      checkpointId: String(r.checkpointId ?? ''),
      requestId: typeof r.requestId === 'string' ? r.requestId : null,
      conversationId: String(r.conversationId ?? 'conv_main'),
      restoredFiles: Array.isArray(r.restoredFiles)
        ? (r.restoredFiles as RollbackRecord['restoredFiles'])
        : [],
      preservedUserEdits: Boolean(r.preservedUserEdits ?? false),
      recoveryLimitations: Array.isArray(r.recoveryLimitations) ? (r.recoveryLimitations as string[]) : [],
      nonReversibleExternalEffects: Array.isArray(r.nonReversibleExternalEffects)
        ? (r.nonReversibleExternalEffects as string[])
        : [],
      receiptId: typeof r.receiptId === 'string' ? r.receiptId : typeof rcpt?.receiptId === 'string' ? rcpt.receiptId : null,
      receiptHash:
        typeof r.receiptHash === 'string'
          ? r.receiptHash
          : typeof rcpt?.coreSha256 === 'string'
            ? rcpt.coreSha256
            : typeof rcpt?.payloadHash === 'string'
              ? rcpt.payloadHash
              : null,
      receipt: rcpt,
      redone: Boolean(r.redone ?? r.redoneAt ?? false),
      rolledBackAt: String(r.rolledBackAt ?? r.createdAt ?? new Date().toISOString()),
    };
  }

  private normalizeApproval(a: Record<string, unknown>): PendingApprovalItem {
    const op = String(a.operation ?? a.capabilityId ?? 'workspace.operation');
    const target = String(a.affectedResource ?? a.capabilityKey ?? a.capabilityId ?? op);
    const reason = String(a.reason ?? a.behavioralSummary ?? `Authorization required for ${target}`);
    const rawReqScope = typeof a.requiredScope === 'string' ? (a.requiredScope as PermissionScope) : null;
    const effectiveRequiredScope: PermissionScope =
      (op === 'filesystem.write' || op === 'filesystem.edit') && (!rawReqScope || rawReqScope === 'read_only')
        ? 'workspace_write'
        : op === 'filesystem.delete' && (!rawReqScope || rawReqScope === 'read_only')
          ? 'approval_gated'
          : (rawReqScope ?? 'approval_gated');
    return {
      approvalId: String(a.approvalId ?? nextClientId('appr')),
      taskId: String(a.taskId ?? a.requestId ?? ''),
      requestId: typeof a.requestId === 'string' ? a.requestId : typeof a.taskId === 'string' ? a.taskId : null,
      conversationId: typeof a.conversationId === 'string' ? a.conversationId : 'conv_main',
      operation: op,
      capabilityId: String(a.capabilityId ?? op),
      capabilityKey: String(a.capabilityKey ?? a.capabilityId ?? op),
      affectedResource: target,
      title: String(a.title ?? `${op} -> ${target}`),
      callerScope: (a.callerScope as PermissionScope) ?? 'read_only',
      requiredScope: effectiveRequiredScope,
      behavioralSummary: String(a.behavioralSummary ?? reason),
      reason,
      consequences: typeof a.consequences === 'string' ? a.consequences : undefined,
      alternatives: Array.isArray(a.alternatives) ? (a.alternatives as string[]) : undefined,
      proposalHash: typeof a.proposalHash === 'string' ? a.proposalHash : undefined,
      supportsScopedGrant: Boolean(a.supportsScopedGrant ?? true),
      taintedOriginWarning: typeof a.taintedOriginWarning === 'string' ? a.taintedOriginWarning : null,
      status: (a.status as PendingApprovalItem['status']) ?? 'PENDING',
      createdAt: String(a.createdAt ?? new Date().toISOString()),
      decidedAt: typeof a.decidedAt === 'string' ? a.decidedAt : null,
      grantId: typeof a.grantId === 'string' ? a.grantId : null,
      inputs: a.inputs && typeof a.inputs === 'object' ? (a.inputs as Record<string, unknown>) : null,
      prompt: String(a.prompt ?? reason),
      kind: (a.kind as PendingApprovalItem['kind']) ?? 'INLINE_FLOW',
      reflexId: typeof a.reflexId === 'string' ? a.reflexId : undefined,
    };
  }

  private normalizeWitness(w: Record<string, unknown>): WitnessPreviewResult {
    const payload = w.witnessReceipt ?? w.receipt;
    const receipt = payload && typeof payload === 'object' ? payload as Record<string, unknown> : null;
    const hash = w.receiptHash ?? receipt?.receiptHash;
    const receiptHash = typeof hash === 'string' ? hash : '';
    const ok = w.ok === true && !!receiptHash && w.decision !== 'ABSTAIN';
    return {
      witnessId: String(w.witnessId ?? nextClientId('wit')),
      url: String(w.url ?? 'http://127.0.0.1:4173'),
      goal: String(w.goal ?? 'Verify preview outcome'),
      targetSelector: String(w.targetSelector ?? '#root'),
      ok,
      decision: ok ? String(w.decision ?? 'EXECUTED_AND_WITNESSED') : 'ABSTAIN',
      code: !ok && w.ok !== false ? 'WITNESS_UNVERIFIED' : String(w.code ?? 'WITNESS_UNVERIFIED'),
      vlmCalls: Number(w.vlmCalls ?? 0),
      vlmTokensUsed: Number(w.vlmTokensUsed ?? 0),
      patchPixelSha256: String(w.patchPixelSha256 ?? receipt?.patchPixelSha256 ?? ''),
      structuralStateHash: String(w.structuralStateHash ?? receipt?.structuralStateHash ?? ''),
      receiptHash,
      receipt,
      stages: Array.isArray(w.stages) ? (w.stages as WitnessStageOutcome[]) : [],
      checkedAt: String(w.checkedAt ?? new Date().toISOString()),
    };
  }

  private normalizeConversation(
    c: Record<string, unknown>,
    checkpointById: ReadonlyMap<string, CheckpointSummary>,
    checkpointByReq: ReadonlyMap<string, CheckpointSummary>,
    pendingApprovals: readonly PendingApprovalItem[],
    capabilities: readonly WorkspaceCapability[],
  ): ConversationThread {
    const convId = String(c.conversationId ?? 'conv_main');
    const rawTurns = Array.isArray(c.turns) ? c.turns : null;
    let turns: ConversationTurn[] = [];

    if (rawTurns) {
      turns = rawTurns.map((t) =>
        this.normalizeTurn(t as Record<string, unknown>, convId, checkpointById, checkpointByReq, pendingApprovals, capabilities),
      );
    } else if (Array.isArray(c.messages)) {
      // Pair user + assistant messages if host stores session messages array
      const msgs = c.messages as Record<string, unknown>[];
      let currentTurn: ConversationTurn | null = null;
      for (const m of msgs) {
        const role = String(m.role ?? 'user');
        if (role === 'user') {
          if (currentTurn) turns.push(currentTurn);
          const reqId = String(m.requestId ?? m.messageId ?? nextClientId('req'));
          currentTurn = this.normalizeTurn(
            { ...m, requestId: reqId, prompt: m.text ?? m.prompt ?? '', assistantText: '' },
            convId,
            checkpointById,
            checkpointByReq,
            pendingApprovals,
            capabilities,
          );
        } else if (currentTurn) {
          const patched = this.normalizeTurn(
            {
              ...currentTurn,
              ...m,
              requestId: m.requestId ?? currentTurn.requestId,
              prompt: currentTurn.prompt,
              assistantText: m.text ?? m.assistantText ?? m.content ?? currentTurn.assistantText,
            },
            convId,
            checkpointById,
            checkpointByReq,
            pendingApprovals,
            capabilities,
          );
          turns.push(patched);
          currentTurn = null;
        }
      }
      if (currentTurn) turns.push(currentTurn);
    }

    const mCfg = c.modelConfig && typeof c.modelConfig === 'object' ? (c.modelConfig as Record<string, unknown>) : null;
    return {
      conversationId: convId,
      sessionId: String(c.sessionId ?? `sess_${convId}`),
      title: String(c.title ?? 'Workspace Thread'),
      archivedAt: typeof c.archivedAt === 'string' ? c.archivedAt : null,
      locks: asLocks(c.locks),
      providerId: String(c.providerId ?? mCfg?.providerId ?? this.snapshot.activeModelConfig.providerId),
      modelId: String(c.modelId ?? mCfg?.modelId ?? this.snapshot.activeModelConfig.modelId),
      sessionLifecycle: String(c.sessionLifecycle ?? mCfg?.sessionLifecycle ?? 'warm-in-process'),
      supportsLiveMidTurnSteer: Boolean(c.supportsLiveMidTurnSteer ?? mCfg?.supportsLiveMidTurnSteer ?? true),
      checkoutPath: String(c.checkoutPath ?? this.snapshot.project.repoPath),
      projectRoot: typeof c.projectRoot === 'string' ? c.projectRoot : null,
      reasoningEffort: (mCfg?.reasoningEffort as ReasoningEffort | null | undefined) ?? null,
      fastMode: mCfg?.fastMode === true,
      branch: String(c.branch ?? this.snapshot.project.branch),
      isWorking: Boolean(c.isWorking ?? c.activeRequestId),
      activeRequestId: typeof c.activeRequestId === 'string' ? c.activeRequestId : null,
      activePhaseLabel: typeof c.activePhaseLabel === 'string' ? c.activePhaseLabel : null,
      activeStartedAt: typeof c.activeStartedAt === 'string' ? c.activeStartedAt : null,
      pendingQueue: Array.isArray(c.pendingQueue) ? (c.pendingQueue as QueuedSteeringMessage[]) : [],
      turns,
      createdAt: String(c.createdAt ?? new Date().toISOString()),
      updatedAt: String(c.updatedAt ?? new Date().toISOString()),
    };
  }

  private normalizeTurn(
    t: Record<string, unknown>,
    convId: string,
    checkpointById: ReadonlyMap<string, CheckpointSummary>,
    checkpointByReq: ReadonlyMap<string, CheckpointSummary>,
    pendingApprovals: readonly PendingApprovalItem[],
    capabilities: readonly WorkspaceCapability[],
  ): ConversationTurn {
    const reqId = String(t.requestId ?? t.turnId ?? t.taskId ?? nextClientId('req'));
    const execPath = (t.executionPath as ExecutionPath | null | undefined) ?? null;
    const rawState = String(t.lifecycleState ?? t.state ?? t.status ?? 'UNVERIFIED').toUpperCase();
    const lifecycleState: RequestLifecycleState =
      rawState === 'EXECUTED' || rawState === 'ROLLED_BACK'
        ? 'COMPLETED'
        : rawState === 'APPROVAL_REQUIRED'
          ? 'AWAITING_APPROVAL'
          : (rawState as RequestLifecycleState);

    const assuranceClass = mapAssuranceTierToClass(String(t.assuranceClass ?? t.assuranceTier ?? 'UNVERIFIED'));
    const timings = t.timingsMs && typeof t.timingsMs === 'object' ? (t.timingsMs as Record<string, unknown>) : null;
    const lookupMs = Number(t.lookupMs ?? timings?.lookupMs ?? 0);
    const executionMs = Number(t.executionMs ?? timings?.executionMs ?? t.latencyMs ?? 0);
    const totalWallMs = Number(t.totalWallMs ?? timings?.totalWallMs ?? t.latencyMs ?? executionMs);

    const ckptRaw = t.checkpoint && typeof t.checkpoint === 'object' ? (t.checkpoint as Record<string, unknown>) : null;
    const ckptId = typeof t.checkpointId === 'string' ? t.checkpointId : typeof ckptRaw?.checkpointId === 'string' ? ckptRaw.checkpointId : null;
    const checkpoint =
      (ckptId ? checkpointById.get(ckptId) ?? null : null) ??
      checkpointByReq.get(reqId) ??
      (ckptRaw ? this.normalizeCheckpoint(ckptRaw) : null) ??
      null;

    const rcpt = t.receipt && typeof t.receipt === 'object' ? (t.receipt as Record<string, unknown>) : null;
    const receiptId =
      typeof t.receiptId === 'string' ? t.receiptId : typeof rcpt?.receiptId === 'string' ? rcpt.receiptId : null;
    const receiptHash =
      typeof t.receiptHash === 'string'
        ? t.receiptHash
        : typeof rcpt?.coreSha256 === 'string'
          ? rcpt.coreSha256
          : typeof rcpt?.payloadHash === 'string'
            ? rcpt.payloadHash
            : typeof rcpt?.hash === 'string'
              ? rcpt.hash
              : null;
    const receiptVerified = t.receiptVerified === true && !!receiptId && rcpt?.receiptId === receiptId &&
      !!receiptHash && rcpt.coreSha256 === receiptHash;

    // Clarification prompt normalization (Path E)
    const clarRaw =
      t.clarification && typeof t.clarification === 'object' ? (t.clarification as Record<string, unknown>) : null;
    const clarification: ClarificationPrompt | null = clarRaw
      ? {
          code: String(clarRaw.code ?? 'CLARIFICATION_REQUIRED'),
          question: String(clarRaw.question ?? 'Please clarify the target operation or required inputs.'),
          missingFields: Array.isArray(clarRaw.missingFields) ? (clarRaw.missingFields as string[]) : [],
          candidates: Array.isArray(clarRaw.candidates) ? (clarRaw.candidates as string[]) : [],
          suggestedReplies: Array.isArray(clarRaw.suggestedReplies)
            ? (clarRaw.suggestedReplies as string[])
            : Array.isArray(clarRaw.candidates) && clarRaw.candidates.length > 0
              ? (clarRaw.candidates as string[]).slice(0, 3).map((cand) => `Run capability ${cand}`)
              : Array.isArray(clarRaw.missingFields) && clarRaw.missingFields.length > 0
                ? [`${String(titleOrPrompt(t))} ${(clarRaw.missingFields as string[]).map((f) => `${f}=100`).join(' ')}`]
                : [],
        }
      : null;

    // Capital indicator normalization
    const capRaw =
      (t.capital && typeof t.capital === 'object' ? (t.capital as Record<string, unknown>) : null) ??
      (t.capitalEvent && typeof t.capitalEvent === 'object' ? (t.capitalEvent as Record<string, unknown>) : null);
    const provenance =
      t.provenance && typeof t.provenance === 'object' ? (t.provenance as Record<string, unknown>) : null;

    const capabilityId =
      typeof capRaw?.capabilityId === 'string'
        ? capRaw.capabilityId
        : typeof t.capabilityId === 'string'
          ? t.capabilityId
          : typeof provenance?.capabilityId === 'string'
            ? provenance.capabilityId
            : null;
    const version = capRaw?.capabilityVersion ?? t.capabilityVersion ?? provenance?.capabilityVersion;
    const capabilityVersion = typeof version === 'string' ? version : null;
    const digest = capRaw?.wasmSha256 ?? t.wasmSha256 ?? provenance?.wasmSha256;
    const wasmSha256 = typeof digest === 'string' && /^[a-f0-9]{64}$/i.test(digest) ? digest : null;
    const reportedTokens = t.tokensUsed ?? capRaw?.meteredTokens ?? capRaw?.tokensUsed;
    const meteredTokens = Number(reportedTokens ?? 0);
    const completed = lifecycleState === 'COMPLETED' && (t.status == null || t.status === 'EXECUTED' || t.status === 'COMPLETED');
    const direct = execPath === EXECUTION_PATHS.VERIFIED_DIRECT || execPath === EXECUTION_PATHS.VERIFIED_COMPOSITION;
    const verifiedReuse = direct && completed && receiptVerified && !!capabilityId && t.routeTier === 'zero_token_wasm' &&
      assuranceClass !== ASSURANCE_CLASSES.UNVERIFIED && reportedTokens === 0 && t.fabricatedTokens !== true &&
      capRaw?.receiptVerified !== false && capRaw?.fabricatedTokens !== true &&
      (capRaw?.meteredTokens ?? 0) === 0 && (capRaw?.tokensUsed ?? 0) === 0 &&
      (capRaw?.receiptId ?? receiptId) === receiptId && (t.capabilityId ?? capabilityId) === capabilityId &&
      ['reused_verified_capability', 'verified_wasm_zero_token', 'cross_model_reuse'].includes(String(capRaw?.kind));
    const crossModelInherited = verifiedReuse && (capRaw?.crossModelInherited ?? provenance?.crossModelInherited) === true;
    const assisted = !direct && (capRaw?.kind === 'model_assisted' || execPath === EXECUTION_PATHS.HYBRID_EXECUTION);
    const witnessed = completed && receiptVerified && capRaw?.kind === 'browser_witnessed' && assuranceClass === ASSURANCE_CLASSES.RUNTIME_WITNESSED;

    let capital: TurnCapitalMetadata | null = null;
    if (verifiedReuse || assisted || witnessed) {
      const kind: CapitalIndicatorKind = verifiedReuse
        ? crossModelInherited ? 'cross_model_reuse'
          : capRaw?.kind === 'verified_wasm_zero_token' && wasmSha256 ? 'verified_wasm_zero_token'
            : 'reused_verified_capability'
        : witnessed ? 'browser_witnessed' : 'model_assisted';
      const displayMs = Number(totalWallMs.toFixed(2));
      const reuseLabel = kind === 'verified_wasm_zero_token' ? 'Verified Wasm'
        : kind === 'cross_model_reuse' ? 'Cross-model capability reuse' : 'Reused verified capability';
      const label = verifiedReuse
        ? `${reuseLabel} · 0 model tokens${displayMs > 0 ? ` · ${displayMs} ms` : ''}`
        : witnessed ? 'Browser outcome witnessed'
          : reportedTokens == null ? 'Model usage unavailable' : `Model usage · ${meteredTokens} tokens`;

      capital = {
        kind,
        label,
        secondaryLabel: crossModelInherited
          ? `Cross-model capability reuse (origin: ${String(capRaw?.originModelId ?? provenance?.originModelId ?? 'prior model')})`
          : null,
        capabilityId,
        capabilityVersion,
        wasmSha256,
        artifactSha256: typeof capRaw?.artifactSha256 === 'string' ? capRaw.artifactSha256 : wasmSha256,
        originModelId:
          typeof capRaw?.originModelId === 'string'
            ? capRaw.originModelId
            : typeof provenance?.originModelId === 'string'
              ? provenance.originModelId
              : null,
        executedModelId:
          typeof capRaw?.executedModelId === 'string'
            ? capRaw.executedModelId
            : typeof provenance?.executedModelId === 'string'
              ? provenance.executedModelId
              : null,
        crossModelInherited,
        lookupMs,
        inputBindingMs: Number(capRaw?.inputBindingMs ?? timings?.inputBindingMs ?? 0),
        authorityEvalMs: Number(capRaw?.authorityEvalMs ?? timings?.authorityEvalMs ?? 0),
        executionMs,
        verificationMs: Number(capRaw?.verificationMs ?? timings?.verificationMs ?? 0),
        receiptMs: Number(capRaw?.receiptMs ?? timings?.receiptMs ?? 0),
        totalWallMs: displayMs,
        meteredTokens,
        cachedTokens: Number(capRaw?.cachedTokens ?? t.cachedTokens ?? 0),
        // The host measures this (what agent turns cost in this workspace); no guess when it did not.
        avoidedTokensEstimate: Number(capRaw?.avoidedTokensEstimate ?? 0),
        fabricatedTokens: false,
        receiptId,
        receiptHash,
        receiptVerified,
        receipt: rcpt,
      };
    }

    // Build step trace
    const rawTools = Array.isArray(t.toolCalls) ? (t.toolCalls as Record<string, unknown>[]) : [];
    const steps: TurnStepTraceItem[] = Array.isArray(t.steps)
      ? (t.steps as TurnStepTraceItem[])
      : [
          ...(execPath
            ? [
                {
                  id: `${reqId}_route`,
                  kind: 'route' as const,
                  label: `Route: ${execPath}`,
                  detail: `Resolver lookup ${lookupMs.toFixed(2)} ms${capabilityId ? ` -> ${capabilityId}` : ''}`,
                  durationMs: lookupMs,
                  ok: true,
                },
              ]
            : []),
          ...rawTools.map((tc, idx) => ({
            id: String(tc.toolId ?? `${reqId}_tc_${idx}`),
            kind: 'tool' as const,
            label: `${String(tc.name ?? tc.toolName ?? 'tool')}(${String(tc.target ?? '')})`,
            detail: tc.ok === false ? (tc.source === 'provider' ? 'Failed' : `Blocked (${String(tc.code ?? 'denied')})`) : `Completed`,
            durationMs: typeof tc.durationMs === 'number' ? tc.durationMs : undefined,
            ok: tc.ok !== false,
            at: typeof tc.at === 'number' ? tc.at : undefined,
            output: typeof tc.output === 'string' ? tc.output : undefined,
            ...stepPreview(tc),
          })),
        ];

    const pendingApprObj =
      t.pendingApproval && typeof t.pendingApproval === 'object'
        ? (t.pendingApproval as Record<string, unknown>)
        : null;
    const linkedApproval =
      (typeof t.approvalId === 'string' ? t.approvalId : null) ??
      (typeof pendingApprObj?.approvalId === 'string' ? pendingApprObj.approvalId : null) ??
      pendingApprovals.find((a) => a.requestId === reqId || a.taskId === reqId)?.approvalId ??
      null;

    const assistantText =
      String(t.assistantText ?? t.text ?? t.summary ?? '') ||
      (clarification
        ? clarification.question
        : verifiedReuse && t.output !== undefined && t.output !== null && typeof t.output === 'object'
          ? `Executed verified capability${capabilityId ? ` \`${capabilityId}\`` : ''} deterministically.`
          : String(t.routeReason ?? ''));

    const lesson = receiptVerified && lifecycleState === 'COMPLETED' && t.status === 'EXECUTED'
      ? repairLesson.safeParse((rcpt?.core as Record<string, unknown> | undefined)?.repairLesson)
      : undefined;
    return {
      turnId: String(t.turnId ?? reqId),
      ...(lesson?.success ? { repairLesson: lesson.data } : {}),
      inspection: receiptVerified && lifecycleState === 'COMPLETED' ? readInspection(t,rcpt?.core) : undefined,
      code: typeof t.code === 'string' ? t.code : undefined,
      ...(receiptVerified && lifecycleState === 'COMPLETED' && t.status === 'EXECUTED' && t.completedAt &&
        (t.functionSuggestion === 'edit' || t.functionSuggestion === 'combination') &&
        typeof t.functionSuggestionRef === 'string' && t.functionSuggestionRef.trim() && t.functionSuggestionRef.length <= 320
        ? { functionSuggestion: t.functionSuggestion, functionSuggestionRef: t.functionSuggestionRef } : {}),
      localOnly: t.localOnly === true || capabilityId?.startsWith('workspace.') === true ||
        isLocalFunctionPrompt(String(t.prompt ?? ''), capabilities),
      requestId: reqId,
      providerId: typeof t.providerId === 'string' ? t.providerId : null,
      planUsage: asPlan(t.planUsage),
      planUsageBefore: asPlan(t.planUsageBefore),
      savings: completed && receiptVerified && t.savings && typeof t.savings === 'object' &&
        Number.isSafeInteger((t.savings as TurnSavings).tokens) && (t.savings as TurnSavings).tokens > 0 &&
        ((t.savings as TurnSavings).reason === 'islx-answered' ? verifiedReuse : (t.savings as TurnSavings).reason === 'fresh-thread')
        ? (t.savings as TurnSavings) : null,
      usage: asTokenUsage(t.usage),
      scopeGuard: asScopeGuard(t.scopeGuard),
      review: asReviewRef(t.review),
      receipts: asReceipts(t.receipts),
      conversationId: convId,
      prompt: String(t.prompt ?? ''),
      assistantText,
      lifecycleState,
      executionPath: execPath,
      assuranceClass,
      routeTier: (t.routeTier as ModelTierId | null | undefined) ?? null,
      routeReason: String(t.routeReason ?? ''),
      inputBindings:
        t.inputBindings && typeof t.inputBindings === 'object'
          ? (t.inputBindings as Record<string, unknown>)
          : t.mergedInputs && typeof t.mergedInputs === 'object'
            ? (t.mergedInputs as Record<string, unknown>)
            : null,
      lookupMs,
      executionMs,
      totalWallMs,
      steps,
      fileRefs: Array.isArray(t.fileRefs) ? t.fileRefs.filter((path): path is string => typeof path === 'string') : [],
      checkpoint,
      clarification,
      approvalId: linkedApproval,
      capital,
      output: t.output ?? null,
      receiptId,
      receiptHash,
      receiptVerified,
      receipt: rcpt,
      sourceChecked: verifiedReuse && t.sourceChecked === true,
      witness:
        t.witness && typeof t.witness === 'object'
          ? this.normalizeWitness(t.witness as Record<string, unknown>)
          : null,
      canCrystallize: completed && receiptVerified && t.canCrystallize === true,
      candidateJs: typeof t.candidateJs === 'string' ? t.candidateJs : null,
      error: typeof t.error === 'string' ? t.error : lifecycleState === 'FAILED' ? String(t.reason ?? 'Execution failed') : null,
      createdAt: String(t.createdAt ?? new Date().toISOString()),
      completedAt: typeof t.completedAt === 'string' ? t.completedAt : null,
    };
  }

  /* ---------------- Real-Time Stream Event Batch Application ---------------- */

  private applyStreamBatch(batch: readonly WorkspaceStreamEventEnvelope[]): void {
    let shouldRefreshHost = false;
    let mutated = false;
    let nextConvs = this.snapshot.conversations;
    let nextPendingApprovals = this.snapshot.pendingApprovals;
    let nextCheckpoints = this.snapshot.recoveryCheckpoints;

    const updateTurnInConv = (
      convId: string | null,
      reqId: string | null,
      updater: (turn: ConversationTurn) => ConversationTurn,
      convPatch?: Partial<ConversationThread>,
    ) => {
      const targetConvId = convId ?? this.snapshot.activeConversationId;
      let changed = false;
      const mapped = nextConvs.map((conv) => {
        if (conv.conversationId !== targetConvId) return conv;
        changed = true;
        let found = false;
        const updatedTurns = conv.turns.map((turn) => {
          if (reqId && turn.requestId === reqId) {
            found = true;
            return updater(turn);
          }
          return turn;
        });
        if (!found && reqId) {
          const placeholder: ConversationTurn = {
            turnId: reqId,
            requestId: reqId,
            conversationId: targetConvId,
            prompt: '',
            assistantText: '',
            lifecycleState: 'EXECUTING',
            executionPath: null,
            assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
            routeTier: null,
            routeReason: '',
            inputBindings: null,
            lookupMs: 0,
            executionMs: 0,
            totalWallMs: 0,
            steps: [],
            fileRefs: [],
            checkpoint: null,
            clarification: null,
            approvalId: null,
            capital: null,
            output: null,
            receiptId: null,
            receiptHash: null,
            receiptVerified: false,
            receipt: null,
            witness: null,
            canCrystallize: false,
            candidateJs: null,
            error: null,
            createdAt: new Date().toISOString(),
            completedAt: null,
          };
          updatedTurns.push(updater(placeholder));
        }
        return {
          ...conv,
          ...(convPatch ?? {}),
          turns: updatedTurns,
          updatedAt: new Date().toISOString(),
        };
      });
      if (changed) {
        nextConvs = mapped;
        mutated = true;
      }
    };

    for (const ev of batch) {
      const p = ev.payload;
      switch (ev.type) {
        case 'model_output': {
          const delta = String(p.delta ?? p.text ?? '');
          if (delta) {
            updateTurnInConv(ev.conversationId, ev.requestId, (turn) => ({
              ...turn,
              assistantText: turn.assistantText + delta,
              lifecycleState: turn.lifecycleState === 'RECEIVED' ? 'EXECUTING' : turn.lifecycleState,
            }));
          }
          break;
        }
        case 'turn_usage': {
          const usage = asTokenUsage(p.usage);
          if (usage) updateTurnInConv(ev.conversationId, ev.requestId, (turn) => ({ ...turn, usage }));
          break;
        }
        case 'agent_status':
        case 'request_lifecycle': {
          const nextState = typeof p.state === 'string' ? (p.state as RequestLifecycleState) : undefined;
          const label = String(p.label ?? p.detail ?? p.phase ?? nextState ?? 'Working');
          const isTerminal =
            nextState === 'COMPLETED' ||
            nextState === 'ABSTAINED' ||
            nextState === 'CLARIFICATION_REQUIRED' ||
            nextState === 'CANCELLED' ||
            nextState === 'FAILED';
          updateTurnInConv(
            ev.conversationId,
            ev.requestId,
            (turn) => ({
              ...turn,
              // A turn the host started itself (a queued message) arrives without a prompt until now.
              prompt: turn.prompt || String(p.prompt ?? ''),
              localOnly: turn.localOnly || p.localOnly === true,
              lifecycleState: nextState ?? turn.lifecycleState,
            }),
            {
              isWorking: !isTerminal,
              activeRequestId: isTerminal ? null : ev.requestId,
              activePhaseLabel: isTerminal ? null : label,
            },
          );
          if (isTerminal) shouldRefreshHost = true;
          break;
        }
        case 'route_decision':
        case 'capability_resolution': {
          const execPath = (p.executionPath as ExecutionPath | undefined) ?? null;
          const lookupMs = Number(p.lookupMs ?? 0);
          updateTurnInConv(ev.conversationId, ev.requestId, (turn) => ({
            ...turn,
            executionPath: execPath ?? turn.executionPath,
            lookupMs: lookupMs || turn.lookupMs,
            steps: [
              ...turn.steps.filter((s) => s.kind !== 'route'),
              {
                id: `${turn.requestId}_route`,
                kind: 'route',
                label: `Route: ${execPath ?? String(p.decision ?? 'RESOLVED')}`,
                detail: `Lookup ${lookupMs.toFixed(2)} ms`,
                durationMs: lookupMs,
                ok: true,
              },
            ],
          }));
          break;
        }
        case 'tool_invocation':
        case 'tool_activity': {
          const toolId = String(p.toolId ?? nextClientId('tc'));
          const toolName = String(p.toolName ?? p.name ?? 'tool');
          const argPath =
            p.args && typeof p.args === 'object' ? String((p.args as Record<string, unknown>).path ?? '') : String(p.target ?? '');
          const preview = stepPreview(p);
          const nextStep: TurnStepTraceItem = {
            id: toolId,
            kind: 'tool',
            label: `${toolName}${argPath ? `(${argPath})` : ''}`,
            detail: 'Running',
            at: typeof p.at === 'number' ? p.at : 0,
            ...(typeof p.output === 'string' ? { output: p.output } : {}),
            ...preview,
          };
          updateTurnInConv(
            ev.conversationId,
            ev.requestId,
            (turn) => ({
              ...turn,
              steps: turn.steps.some((s) => s.id === toolId)
                ? turn.steps.map((s) => (s.id === toolId ? { ...s, ...nextStep, at: s.at ?? nextStep.at } : s))
                : [...turn.steps, { ...nextStep, at: typeof p.at === 'number' ? p.at : turn.assistantText.length }],
            }),
            { activePhaseLabel: toolName === 'Thought' ? 'Thinking' : `${toolName} ${argPath}`.trim() },
          );
          break;
        }
        case 'tool_completion': {
          const toolId = String(p.toolId ?? '');
          const done = {
            detail: String(p.summary ?? 'Done'),
            durationMs: typeof p.durationMs === 'number' ? p.durationMs : undefined,
            ok: p.ok !== false,
            ...(typeof p.output === 'string' ? { output: p.output } : {}),
            ...stepPreview(p),
            // Auto's Model step is corrected when another model ends up answering. A thought gets its final words.
            ...((p.toolName === 'Model' || p.toolName === 'Thought') && p.target ? { label: `${p.toolName}(${String(p.target)})` } : {}),
          };
          updateTurnInConv(ev.conversationId, ev.requestId, (turn) => ({
            ...turn,
            steps: turn.steps.some((s) => s.id === toolId)
              ? turn.steps.map((s) => (s.id === toolId ? { ...s, ...done } : s))
              : p.toolName // a step that finished as it started, such as a thought
                ? [
                    ...turn.steps,
                    {
                      id: toolId,
                      kind: 'tool' as const,
                      label: `${String(p.toolName)}${p.target ? `(${String(p.target)})` : ''}`,
                      at: typeof p.at === 'number' ? p.at : turn.assistantText.length,
                      ...done,
                    },
                  ]
                : turn.steps,
          }));
          break;
        }
        case 'session_updated': {
          if (p.action === 'conversation_archive_changed') {
            const archivedAt = typeof p.archivedAt === 'string' ? p.archivedAt : null;
            nextConvs = nextConvs.map((c) => c.conversationId === ev.conversationId ? { ...c, archivedAt } : c);
            mutated = true;
          }
          if (p.action === 'conversation_deleted') {
            nextConvs = nextConvs.filter((c) => c.conversationId !== ev.conversationId);
            mutated = true;
          }
          // Queue changes: a message queued, sent on, removed or cleared.
          const sess = p.session as Record<string, unknown> | undefined;
          if (Array.isArray(sess?.pendingQueue)) {
            const convId = ev.conversationId ?? this.snapshot.activeConversationId;
            const pendingQueue = sess.pendingQueue as QueuedSteeringMessage[];
            nextConvs = nextConvs.map((c) => (c.conversationId === convId ? { ...c, pendingQueue } : c));
            mutated = true;
          }
          break;
        }
        case 'authority_request':
        case 'approval_requested': {
          const rawAppr = (p.approval as Record<string, unknown> | undefined) ?? p;
          const card = this.normalizeApproval(rawAppr);
          nextPendingApprovals = [
            card,
            ...nextPendingApprovals.filter((a) => a.approvalId !== card.approvalId),
          ];
          mutated = true;
          updateTurnInConv(
            card.conversationId ?? ev.conversationId,
            card.requestId ?? ev.requestId,
            (turn) => ({
              ...turn,
              lifecycleState: 'AWAITING_APPROVAL',
              approvalId: card.approvalId,
            }),
            { activePhaseLabel: 'Awaiting owner approval', isWorking: false },
          );
          break;
        }
        case 'authority_resolved':
        case 'approval_resolved': {
          const rawAppr = (p.approval as Record<string, unknown> | undefined) ?? p;
          const apprId = String(rawAppr.approvalId ?? '');
          nextPendingApprovals = nextPendingApprovals.filter((a) => a.approvalId !== apprId);
          mutated = true;
          shouldRefreshHost = true;
          break;
        }
        case 'snapshot_created':
        case 'diff_available': {
          const rawCkpt = (p.checkpoint as Record<string, unknown> | undefined) ?? p;
          const ckpt = this.normalizeCheckpoint(rawCkpt);
          nextCheckpoints = [ckpt, ...nextCheckpoints.filter((c) => c.checkpointId !== ckpt.checkpointId)];
          mutated = true;
          updateTurnInConv(ckpt.conversationId, ckpt.requestId ?? ev.requestId, (turn) => ({
            ...turn,
            checkpoint: ckpt,
          }));
          break;
        }
        case 'rollback_completed':
        case 'capability_admitted':
        case 'turn_completed':
        case 'execution_completed':
        case 'execution_cancelled':
        case 'execution_error': {
          shouldRefreshHost = true;
          break;
        }
        default:
          break;
      }
    }

    if (mutated) {
      this.snapshot = {
        ...this.snapshot,
        lastSeq: Math.max(this.snapshot.lastSeq, this.streamReceiver.lastSeq),
        conversations: nextConvs,
        pendingApprovals: nextPendingApprovals,
        recoveryCheckpoints: nextCheckpoints,
      };
      this.notify();
    }

    if (shouldRefreshHost && this.getBridge()) {
      void this.refreshFromBridge().catch(() => undefined);
    }
  }

  /* ---------------- Primary Conversational Execution Commands ---------------- */

  async sendMessage(input: {
    readonly prompt: string;
    readonly retryOf?: { turnId: string; requestId: string; sessionId: string; providerId: string; modelId: string };
    readonly capabilityId?: string;
    readonly conversationId?: string;
    readonly executionMode?: 'interactive' | 'isolated';
    readonly preferredModelTier?: 'auto' | 'fast_islx' | 'frontier';
    readonly domain?: string | null;
    readonly inputs?: Readonly<Record<string, unknown>> | null;
    readonly proposedEdits?: readonly { readonly path: string; readonly content?: string; readonly target?: string; readonly replacement?: string }[];
    /** Editor save: the host applies `proposedEdits` under authority and checkpoints without invoking a model. */
    readonly manualEdit?: boolean;
    /** Full-stack app badge: the desktop host builds and starts the app described by `prompt` in this thread's new project. */
    readonly buildApp?: boolean;
  }): Promise<ConversationTurn | null> {
    await this.ensureInitialized();
    const cleanPrompt = input.prompt.trim();
    if (!cleanPrompt) return null;

    const convId = input.conversationId ?? this.snapshot.activeConversationId;
    if (this.snapshot.conversations.find((c) => c.conversationId === convId)?.archivedAt) {
      throw new Error('Restore this conversation before sending a message.');
    }
    // One turn at a time: words sent while the agent works wait in line, where the user sees them. As a turn of their
    // own they would show "Thinking" until the running one ends, and then fail because the conversation is busy.
    const running = this.snapshot.conversations.find((c) => c.conversationId === convId);
    const onlyWords = !input.capabilityId && !input.manualEdit && !input.buildApp && !input.retryOf && !input.inputs &&
      !input.proposedEdits?.length && input.executionMode !== 'isolated' &&
      !isLocalFunctionPrompt(cleanPrompt, this.snapshot.capabilities) && !parseTitleQuestion(cleanPrompt);
    if (running?.isWorking && onlyWords && this.getBridge()) {
      const res = await this.steerActiveSession(running.supportsLiveMidTurnSteer ? 'steer' : 'queue', cleanPrompt, '', convId);
      if (res.ok === false) throw new Error(String(res.reason ?? 'The message could not be queued.'));
      return null;
    }
    const requestId = nextClientId('req');
    const parsed = parseInlinePromptContext(cleanPrompt);

    if (this.getBridge()) {
      // A title question already contains its arguments. Only the host can
      // bind them to the saved declaration. Preserve explicit caller inputs
      // so the host can detect competing selections.
      const inputs = input.inputs ?? (!parseTitleQuestion(cleanPrompt) && Object.keys(parsed.inputs).length ? parsed.inputs : undefined);
      const nowIso = new Date().toISOString();
      const activeConv = this.snapshot.conversations.find((c) => c.conversationId === convId);
      // Optimistically show the in-flight user turn immediately so UI responds in <1 frame
      const optimisticTurn: ConversationTurn = {
        turnId: requestId,
        localOnly: Boolean(input.capabilityId) || isLocalFunctionPrompt(cleanPrompt, this.snapshot.capabilities),
        requestId,
        providerId: localCheckId(cleanPrompt) === 'ts-callers'
          ? 'local-intelligent' : activeConv?.providerId ?? this.snapshot.activeModelConfig.providerId,
        conversationId: convId,
        prompt: cleanPrompt,
        assistantText: '',
        lifecycleState: 'RESOLVING',
        executionPath: null,
        assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
        routeTier: null,
        routeReason: '',
        inputBindings: inputs ?? null,
        lookupMs: 0,
        executionMs: 0,
        totalWallMs: 0,
        steps: [],
        fileRefs: parsed.fileRefs,
        checkpoint: null,
        clarification: null,
        approvalId: null,
        capital: null,
        output: null,
        receiptId: null,
        receiptHash: null,
        receiptVerified: false,
        receipt: null,
        witness: null,
        canCrystallize: false,
        candidateJs: null,
        error: null,
        createdAt: nowIso,
        completedAt: null,
      };

      this.snapshot = {
        ...this.snapshot,
        conversations: this.snapshot.conversations.map((c) =>
          c.conversationId === convId
            ? {
                ...c,
                title: !optimisticTurn.localOnly && !isPrivateFunctionDraft(cleanPrompt, this.snapshot.capabilities) && c.turns.length === 0 && UNNAMED.has(c.title) ? cleanPrompt.slice(0, 52) : c.title,
                isWorking: true,
                activeRequestId: requestId,
                activePhaseLabel: 'Resolving execution path',
                activeStartedAt: nowIso,
                turns: [...c.turns, optimisticTurn],
                updatedAt: nowIso,
              }
            : c,
        ),
      };
      this.notify();


      let res: Record<string, unknown>;
      try {
        res = await this.invokeBridge(
          'workspace.sendMessage',
          {
            prompt: cleanPrompt,
            ...(input.retryOf ? { retryOf: input.retryOf } : {}),
            ...(input.capabilityId ? { capabilityId: input.capabilityId, expectedCapabilityId: input.capabilityId } : {}),
            conversationId: convId,
            requestId,
            fileRefs: parsed.fileRefs,
            executionMode: input.executionMode ?? 'interactive',
            preferredModelTier: input.preferredModelTier ?? 'auto',
            domain: input.domain ?? null,
            inputs,
            proposedEdits: input.proposedEdits,
            ...(input.manualEdit ? { manualEdit: true } : {}),
            ...(input.buildApp ? { buildApp: true } : {}),
          },
          requestId,
        );
        if (res.ok === false && !res.turn && !res.duplicate && typeof res.reason === 'string' && res.reason) {
          throw new Error(res.reason);
        }
      } catch (err) {
        // The host threw (agent crashed, CLI missing): end the turn with the reason instead of spinning forever.
        const reason = err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : String(err);
        this.snapshot = {
          ...this.snapshot,
          conversations: this.snapshot.conversations.map((c) =>
            c.conversationId === convId
              ? {
                  ...c,
                  isWorking: false,
                  activeRequestId: null,
                  turns: c.turns.map((t) =>
                    t.requestId === requestId ? { ...t, lifecycleState: 'FAILED', error: reason, completedAt: new Date().toISOString() } : t,
                  ),
                }
              : c,
          ),
        };
        this.notify();
        const conv = this.snapshot.conversations.find((c) => c.conversationId === convId);
        return conv?.turns.find((t) => t.requestId === requestId) ?? null;
      }

      if (!res.snapshot) {
        await this.refreshFromBridge();
      }
      if (input.retryOf && res.code === 'STALE_TAKEOVER') throw new Error(String(res.reason));
      if (res.checkpoint || (res.turn as Record<string, unknown> | undefined)?.checkpoint) {
        void this.listWorkspaceFiles(true);
      }

      const conv = this.snapshot.conversations.find((c) => c.conversationId === convId);
      return conv?.turns.find((t) => t.requestId === requestId) ?? null;
    }

    return this.executeFallbackTurn({
      requestId,
      conversationId: convId,
      prompt: cleanPrompt,
      parsed,
      proposedEdits: input.proposedEdits,
    });
  }

  /** Returns null for a local rewrite when the selected model is unavailable. */
  async enhancePrompt(
    prompt: string,
    context: {
      readonly providerId: string;
      readonly modelId: string;
      readonly conversationId?: string;
      readonly projectName?: string;
      readonly mode?: string;
      readonly files?: readonly string[];
      readonly recent?: readonly { readonly prompt: string; readonly reply: string; readonly localOnly?: boolean }[];
    },
  ): Promise<string | null> {
    if (!this.getBridge()) return null;
    const local = (text: string) => isPrivateFunctionDraft(text, this.snapshot.capabilities);
    if (local(prompt)) throw new Error('Local requests cannot be enhanced.');
    const conversationId = context.conversationId ?? this.snapshot.activeConversationId;
    const thread = this.snapshot.conversations.find(c => c.conversationId === conversationId);
    const root = this.snapshot.project.repoPath;
    const projectRoot = root && root !== '.' ? root : thread?.projectRoot;
    if ((conversationId && !thread) || (thread?.projectRoot && thread.projectRoot !== projectRoot)) {
      throw new Error('Reopen this project before enhancing the prompt.');
    }
    const res = await this.invokeBridge('workspace.enhancePrompt', {
      prompt,
      ...(projectRoot ? { projectRoot } : {}),
      ...(conversationId ? { conversationId } : {}),
      providerId: context.providerId,
      modelId: context.modelId,
      projectName: context.projectName ?? '',
      mode: context.mode ?? '',
      files: [...(context.files ?? [])],
      recent: (context.recent ?? []).filter((t) => !t.localOnly && !local(t.prompt))
        .map((t) => ({ prompt: t.prompt, reply: t.reply })),
    });
    if (res.ok === true && typeof res.text === 'string' && res.text.trim()) return res.text.trim();
    if (res.code === 'NO_MODEL') return null;
    throw new Error(typeof res.error === 'string' && res.error ? res.error : 'The model returned nothing.');
  }

  /** Warms the host and the model connection while the user types; never throws, never waits. */
  prewarm(providerId: string): void {
    if (!this.getBridge()) return;
    void this.invokeBridge('workspace.prewarm', { providerId }).catch(() => {});
  }

  /** Steers a conversation: the active one, or `conversationId` (a chat pane that is not focused). */
  async steerActiveSession(mode: SteeringMode, prompt = '', queueId = '', conversationId?: string): Promise<Record<string, unknown>> {
    await this.ensureInitialized();
    if (['steer', 'queue', 'interrupt'].includes(mode) &&
        (isLocalFunctionPrompt(prompt, this.snapshot.capabilities) || parseTitleQuestion(prompt))) {
      throw new Error('Wait for the running turn to finish before using a local check or saved function.');
    }
    const convId = conversationId ?? this.snapshot.activeConversationId;
    if (this.getBridge()) {
      if (mode === 'cancel') {
        const conv = this.snapshot.conversations.find((c) => c.conversationId === convId);
        const res = await this.invokeBridge('workspace.cancelRequest', {
          conversationId: convId,
          requestId: conv?.activeRequestId ?? undefined,
        });
        await this.refreshFromBridge();
        return res;
      }
      const res = await this.invokeBridge('workspace.steerSession', {
        conversationId: convId,
        mode,
        prompt,
        ...(queueId ? { queueId } : {}),
      });
      if (res.code === 'LOCAL_FUNCTION_REQUIRES_TURN') {
        throw new Error(String(res.reason ?? 'Run saved functions in a separate turn.'));
      }
      await this.refreshFromBridge();
      return res;
    }

    // Standalone fallback steering
    if (mode === 'cancel') {
      this.snapshot = {
        ...this.snapshot,
        conversations: this.snapshot.conversations.map((c) =>
          c.conversationId === convId
            ? { ...c, isWorking: false, activeRequestId: null, activePhaseLabel: null, pendingQueue: [] }
            : c,
        ),
      };
      this.notify();
      return { ok: true, mode: 'cancel' };
    }
    if (prompt.trim()) {
      await this.sendMessage({ prompt, conversationId: convId });
    }
    return { ok: true, mode };
  }

  /** False when the user said no. */
  async setFlowPolicy(mode: FlowPolicyMode): Promise<boolean> {
    await this.ensureInitialized();
    const follow = mode === 'flow';
    await this.changeRules({ ...this.rules.state, follow });
    if (this.rules.state.follow !== follow) return false;
    await this.tellHost();
    return true;
  }

  /**
   * Sets the active conversation's provider, and optionally its effort and model. Without `modelId`
   * the thread keeps its current model when the provider is unchanged (e.g. an OpenRouter pick
   * survives an effort change), otherwise it takes the provider's default.
   */
  async configureActiveModel(optionIdOrProvider: string, reasoningEffort?: ReasoningEffort | null, modelId?: string, fastMode?: boolean, conversationId?: string): Promise<void> {
    await this.ensureInitialized();
    const base =
      [...WORKSPACE_MODEL_OPTIONS, ...pickerOptions].find((m) => m.id === optionIdOrProvider || m.providerId === optionIdOrProvider) ??
      WORKSPACE_MODEL_OPTIONS[0]!;
    const convId = conversationId ?? this.snapshot.activeConversationId;
    const current = this.snapshot.conversations.find((c) => c.conversationId === convId);
    const currentModel = current?.providerId === base.providerId ? current.modelId : undefined;
    const opt: WorkspaceModelOption = { ...base, modelId: modelId ?? currentModel ?? base.modelId };

    const applyOptimistic = () => {
      this.snapshot = {
        ...this.snapshot,
        ...(convId === this.snapshot.activeConversationId ? { activeModelConfig: opt } : {}),
        conversations: this.snapshot.conversations.map((c) =>
          c.conversationId === convId
            ? {
                ...c,
                providerId: opt.providerId,
                modelId: opt.modelId,
                sessionLifecycle: opt.sessionLifecycle,
                ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
                ...(fastMode !== undefined ? { fastMode } : {}),
                updatedAt: new Date().toISOString(),
              }
            : c,
        ),
      };
      this.notify();
    };

    if (this.getBridge()) {
      const prev = this.snapshot;
      applyOptimistic();
      try {
        const res = await this.invokeBridge('workspace.configureModel', {
          conversationId: convId,
          providerId: opt.providerId,
          modelId: opt.modelId,
          ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
          ...(fastMode !== undefined ? { fastMode } : {}),
        });
        if (res.ok === false) throw new Error(String(res.reason ?? 'Could not configure this conversation.'));
        const rawConv = res.conversation as Record<string, unknown> | undefined;
        if (rawConv && typeof rawConv === 'object') {
          this.mergeSingleConversation(rawConv, undefined, convId === this.snapshot.activeConversationId ? opt : undefined);
        }
      } catch (err) {
        this.snapshot = prev;
        this.notify();
        throw err;
      }
      return;
    }

    applyOptimistic();
  }

  async createConversation(
    title?: string,
    opts?: { readonly providerId?: string; readonly modelId?: string; readonly reasoningEffort?: ReasoningEffort | null; readonly fastMode?: boolean },
  ): Promise<string> {
    await this.ensureInitialized();
    const base = opts?.providerId
      ? ([...WORKSPACE_MODEL_OPTIONS, ...pickerOptions].find((m) => m.id === opts.providerId || m.providerId === opts.providerId) ?? this.snapshot.activeModelConfig)
      : this.snapshot.activeModelConfig;
    const model: WorkspaceModelOption = { ...base, modelId: opts?.modelId ?? base.modelId };
    if (this.getBridge()) {
      const res = await this.invokeBridge('workspace.createConversation', {
        title: title ?? 'New thread',
        providerId: model.providerId,
        modelId: model.modelId,
        ...(opts?.reasoningEffort !== undefined ? { reasoningEffort: opts.reasoningEffort } : {}),
        ...(opts?.fastMode !== undefined ? { fastMode: opts.fastMode } : {}),
      });
      if (res.ok === false) throw new Error(String(res.reason ?? 'Could not start a new conversation.'));
      const rawConv = res.conversation as Record<string, unknown> | undefined;
      if (rawConv && typeof rawConv === 'object') {
        const created = this.mergeSingleConversation(rawConv, String(res.activeConversationId ?? rawConv.conversationId ?? ''), model);
        return created.conversationId;
      }
      await this.refreshFromBridge();
      const createdId = String(res.conversationId ?? this.snapshot.activeConversationId);
      return createdId;
    }

    const convId = nextClientId('conv');
    const nowIso = new Date().toISOString();
    const thread: ConversationThread = {
      conversationId: convId,
      sessionId: `sess_${convId}`,
      title: title ?? 'New thread',
      providerId: model.providerId,
      modelId: model.modelId,
      ...(opts?.reasoningEffort !== undefined ? { reasoningEffort: opts.reasoningEffort } : {}),
      ...(opts?.fastMode !== undefined ? { fastMode: opts.fastMode } : {}),
      sessionLifecycle: model.sessionLifecycle,
      supportsLiveMidTurnSteer: model.sessionLifecycle !== 'logical-cli-resume',
      checkoutPath: this.snapshot.project.repoPath,
      projectRoot: this.snapshot.project.repoPath,
      branch: this.snapshot.project.branch,
      isWorking: false,
      activeRequestId: null,
      activePhaseLabel: null,
      activeStartedAt: null,
      pendingQueue: [],
      turns: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.snapshot = {
      ...this.snapshot,
      activeConversationId: convId,
      activeModelConfig: model,
      conversations: [thread, ...this.snapshot.conversations],
    };
    this.notify();
    return convId;
  }

  async switchConversation(conversationId: string): Promise<void> {
    await this.ensureInitialized();
    const target = this.snapshot.conversations.find((c) => c.conversationId === conversationId);
    if (this.getBridge()) {
      const prevActive = this.snapshot.activeConversationId;
      if (target && prevActive !== conversationId) {
        this.snapshot = { ...this.snapshot, activeConversationId: conversationId };
        this.notify();
      }
      try {
        const res = await this.invokeBridge('workspace.switchConversation', { conversationId });
        if (res.ok === false) throw new Error(String(res.reason ?? 'Could not switch conversation.'));
        const rawConv = res.conversation as Record<string, unknown> | undefined;
        if (rawConv && typeof rawConv === 'object') {
          this.mergeSingleConversation(rawConv, String(res.activeConversationId ?? conversationId));
        } else if (!target) {
          await this.refreshFromBridge();
        }
      } catch (err) {
        if (this.snapshot.activeConversationId === conversationId && prevActive !== conversationId) {
          this.snapshot = { ...this.snapshot, activeConversationId: prevActive };
          this.notify();
        }
        throw err;
      }
      return;
    }
    if (target) {
      this.snapshot = { ...this.snapshot, activeConversationId: conversationId };
      this.notify();
    }
  }

  /** The turn's change set, ordered for review. Null without the desktop host or when the turn changed nothing. */
  async getTurnReview(conversationId: string, turnId: string): Promise<TurnReviewDetail | null> {
    await this.ensureInitialized();
    if (!this.getBridge()) return null;
    const r = await this.invokeBridge('workspace.getTurnReview', { conversationId, turnId });
    if (r.ok !== true || !r.review || typeof r.review !== 'object') return null;
    const review = r.review as Record<string, unknown>;
    return {
      groups: (review.groups as string[][]) ?? [],
      files: (review.files as TurnReviewFile[]) ?? [],
      overlapped: review.overlapped === true,
      after: String(review.after ?? ''),
      treeNow: typeof r.treeNow === 'string' ? r.treeNow : null,
      current: r.current === true,
      receipts: asReceipts(r.receipts),
    };
  }

  async setConversationLocks(conversationId: string, locks: ConversationLocks): Promise<void> {
    await this.ensureInitialized();
    if (this.getBridge()) {
      const result = await this.invokeBridge('workspace.setConversationLocks', { conversationId, locks });
      if (result.ok !== true) throw new Error(String(result.reason ?? 'Could not update the scope lock.'));
      await this.refreshFromBridge();
      return;
    }
    this.snapshot = {
      ...this.snapshot,
      conversations: this.snapshot.conversations.map((c) => (c.conversationId === conversationId ? { ...c, locks: asLocks(locks) } : c)),
    };
    this.notify();
  }

  async setConversationArchived(conversationId: string, archived: boolean): Promise<void> {
    await this.ensureInitialized();
    if (this.getBridge()) {
      const result = await this.invokeBridge('workspace.setConversationArchived', { conversationId, archived });
      if (result.ok !== true) throw new Error(String(result.reason ?? 'Could not update conversation.'));
      await this.refreshFromBridge();
      return;
    }
    this.snapshot = {
      ...this.snapshot,
      conversations: this.snapshot.conversations.map((c) =>
        c.conversationId === conversationId ? { ...c, archivedAt: archived ? new Date().toISOString() : null } : c,
      ),
    };
    this.notify();
  }

  /** Permanently removes a thread. If it was active, opens the project's most recent remaining thread, or a new one. */
  async deleteConversation(conversationId: string): Promise<void> {
    await this.ensureInitialized();
    const wasActive = this.snapshot.activeConversationId === conversationId;
    const root = this.snapshot.project.repoPath;
    const next = this.snapshot.conversations
      .filter((c) => c.conversationId !== conversationId && !c.archivedAt && (c.projectRoot || root) === root)
      .sort((a, b) => (b.updatedAt > a.updatedAt ? 1 : b.updatedAt < a.updatedAt ? -1 : 0))[0];
    if (this.getBridge()) {
      const result = await this.invokeBridge('workspace.deleteConversation', { conversationId });
      if (result.ok !== true) throw new Error(String(result.reason ?? 'Could not delete conversation.'));
    } else {
      this.snapshot = {
        ...this.snapshot,
        conversations: this.snapshot.conversations.filter((c) => c.conversationId !== conversationId),
      };
    }
    if (wasActive) {
      if (next) await this.switchConversation(next.conversationId);
      else await this.createConversation('New thread');
    } else if (this.getBridge()) {
      await this.refreshFromBridge();
    } else {
      this.notify();
    }
  }

  async listWorkspaceFiles(forceRefresh = false): Promise<readonly string[]> {
    if (this.getBridge()) {
      const res = await this.invokeBridge('workspace.listFiles', { maxFiles: 320, forceRefresh });
      const files = Array.isArray(res.files) ? (res.files as string[]) : this.snapshot.repoFiles;
      this.snapshot = { ...this.snapshot, repoFiles: files };
      this.notify();
      return files;
    }
    const files = [...this.fallbackFiles.keys()].sort((a, b) => a.localeCompare(b));
    this.snapshot = { ...this.snapshot, repoFiles: files };
    this.notify();
    return files;
  }

  async readWorkspaceFile(relPath: string): Promise<{ readonly ok: boolean; readonly relPath: string; readonly content: string; readonly error?: string }> {
    const clean = relPath.replace(/^@/, '').trim();
    if (this.getBridge()) {
      const res = await this.invokeBridge('workspace.readFile', { relPath: clean, path: clean });
      if (res.ok === false) {
        return { ok: false, relPath: clean, content: '', error: String(res.reason ?? res.code ?? 'Unable to read file') };
      }
      return {
        ok: true,
        relPath: String(res.relPath ?? clean),
        content: String(res.content ?? res.text ?? ''),
      };
    }
    const content = this.fallbackFiles.get(clean);
    if (content === undefined) {
      return { ok: false, relPath: clean, content: '', error: `File "${clean}" not found in workspace.` };
    }
    return { ok: true, relPath: clean, content };
  }

  /**
   * Responds to an inline Flow Mode approval card.
   * Enforces explicit `inputSource` + `deliberateFocus` safety guard.
   */
  async respondToApproval(
    approvalId: string,
    opts: {
      readonly approve: boolean;
      readonly grantScopeMode?: ApprovalGrantScopeMode;
      readonly inputSource: 'keyboard' | 'pointer';
      readonly deliberateFocus: boolean;
    },
  ): Promise<{ readonly ok: boolean; readonly reason?: string }> {
    await this.ensureInitialized();

    // Client + Host defense-in-depth: unfocused keyboard Enter NEVER approves!
    if (opts.approve && opts.inputSource === 'keyboard' && !opts.deliberateFocus) {
      return {
        ok: false,
        reason: 'Approval requires deliberate focus on the Approve action button.',
      };
    }

    if (this.getBridge()) {
      const res = await this.invokeBridge('workspace.respondApproval', {
        approvalId,
        approve: opts.approve,
        decision: opts.approve ? 'approve' : 'deny',
        grantScopeMode: opts.grantScopeMode ?? 'single_use',
        scopeMode: opts.grantScopeMode ?? 'single_use',
        inputSource: opts.inputSource,
        deliberateFocus: opts.deliberateFocus,
        focusedControlVerified: opts.deliberateFocus,
      });
      await this.refreshFromBridge();
      void this.listWorkspaceFiles(true);
      if (res.ok === false) {
        return { ok: false, reason: String(res.reason ?? res.code ?? 'Approval rejected') };
      }
      return { ok: true };
    }

    return this.resolveFallbackApproval(approvalId, opts.approve, opts.grantScopeMode ?? 'single_use');
  }

  /**
   * Backward-compatible approval helper for Assurance/Reflex surfaces (explicit pointer click).
   */
  async authorizeApproval(approvalId: string, approve: boolean): Promise<void> {
    await this.respondToApproval(approvalId, {
      approve,
      grantScopeMode: 'single_use',
      inputSource: 'pointer',
      deliberateFocus: true,
    });
  }

  async previewRollback(checkpointId: string): Promise<RollbackPreviewReport> {
    await this.ensureInitialized();
    if (this.getBridge()) {
      const res = await this.invokeBridge('workspace.previewRollback', { checkpointId });
      const p = (res.preview as Record<string, unknown> | undefined) ?? res;
      return {
        ok: Boolean(p.ok ?? true),
        checkpointId: String(p.checkpointId ?? checkpointId),
        summary: typeof p.summary === 'string' ? p.summary : undefined,
        canRollback: Boolean(p.canRollback ?? p.ok),
        hasConflicts: Boolean(p.hasConflicts ?? false),
        reason: typeof p.reason === 'string' ? p.reason : undefined,
        reversibleLocalMutations: Number(p.reversibleLocalMutations ?? 0),
        irreversibleExternalSideEffects: Array.isArray(p.irreversibleExternalSideEffects)
          ? (p.irreversibleExternalSideEffects as string[])
          : [],
        recoveryLimitations: Array.isArray(p.recoveryLimitations) ? (p.recoveryLimitations as string[]) : [],
        fileImpacts: Array.isArray(p.fileImpacts) ? (p.fileImpacts as RollbackFileImpact[]) : [],
      };
    }

    const stored = this.fallbackCheckpoints.get(checkpointId);
    if (!stored) {
      return {
        ok: false,
        checkpointId,
        canRollback: false,
        hasConflicts: false,
        reason: `Checkpoint "${checkpointId}" not found.`,
        reversibleLocalMutations: 0,
        irreversibleExternalSideEffects: [],
        recoveryLimitations: [],
        fileImpacts: [],
      };
    }
    const impacts: RollbackFileImpact[] = [];
    let hasConflicts = false;
    for (const f of stored.summary.affectedFiles) {
      const live = this.fallbackFiles.get(f.relPath) ?? null;
      const after = stored.afterBlobs[f.relPath] ?? null;
      const before = stored.beforeBlobs[f.relPath] ?? null;
      if (live === after) {
        impacts.push({
          relPath: f.relPath,
          action: before === null ? 'remove_added_file' : 'restore_previous_content',
          status: 'CLEAN_RESTORE',
          preservesUserEdits: true,
          conflicts: [],
        });
      } else {
        const merged = attemptClientThreeWayReverseMerge(before, after, live);
        if (merged.clean) {
          impacts.push({
            relPath: f.relPath,
            action: 'three_way_reverse_merge',
            status: 'CLEAN_3WAY_PRESERVING_USER_EDITS',
            preservesUserEdits: true,
            conflicts: [],
          });
        } else {
          hasConflicts = true;
          impacts.push({
            relPath: f.relPath,
            action: 'blocked_conflict',
            status: 'CONFLICT_DIVERGED',
            preservesUserEdits: true,
            conflicts: merged.conflicts,
          });
        }
      }
    }
    return {
      ok: true,
      checkpointId,
      summary: stored.summary.summary,
      canRollback: !hasConflicts,
      hasConflicts,
      reversibleLocalMutations: stored.summary.affectedFiles.length,
      irreversibleExternalSideEffects: [],
      recoveryLimitations: stored.summary.recoveryLimitations,
      fileImpacts: impacts,
    };
  }

  async executeRollback(checkpointId: string): Promise<{
    readonly ok: boolean;
    readonly reason?: string;
    readonly rollback?: RollbackRecord;
    readonly preview?: RollbackPreviewReport;
  }> {
    await this.ensureInitialized();
    const preview = await this.previewRollback(checkpointId);
    if (!preview.canRollback) {
      return {
        ok: false,
        reason: preview.reason ?? 'Rollback blocked by conflicting user edits.',
        preview,
      };
    }

    if (this.getBridge()) {
      const res = await this.invokeBridge('workspace.executeRollback', { checkpointId });
      await this.refreshFromBridge();
      void this.listWorkspaceFiles(true);
      if (res.ok === false) {
        return {
          ok: false,
          reason: String(res.reason ?? res.code ?? 'Rollback failed'),
          preview: res.preview ? (res.preview as RollbackPreviewReport) : preview,
        };
      }
      const rb = this.normalizeRollback(res);
      return { ok: true, rollback: rb, preview };
    }

    const stored = this.fallbackCheckpoints.get(checkpointId);
    if (!stored) return { ok: false, reason: 'Checkpoint missing.' };
    const restoredFiles: { relPath: string; operation: string }[] = [];

    for (const f of stored.summary.affectedFiles) {
      const before = stored.beforeBlobs[f.relPath] ?? null;
      const after = stored.afterBlobs[f.relPath] ?? null;
      const live = this.fallbackFiles.get(f.relPath) ?? null;
      if (before === null) {
        this.fallbackFiles.delete(f.relPath);
        restoredFiles.push({ relPath: f.relPath, operation: 'removed_added_file' });
      } else if (live === after) {
        this.fallbackFiles.set(f.relPath, before);
        restoredFiles.push({ relPath: f.relPath, operation: 'restored_content' });
      } else {
        const merged = attemptClientThreeWayReverseMerge(before, after, live);
        if (!merged.clean || merged.mergedText === null) {
          return { ok: false, reason: `Concurrent conflict on ${f.relPath}`, preview };
        }
        this.fallbackFiles.set(f.relPath, merged.mergedText);
        restoredFiles.push({ relPath: f.relPath, operation: 'three_way_reverse_merge' });
      }
    }

    const nowIso = new Date().toISOString();
    const rollbackId = nextClientId('rb');
    const record: RollbackRecord = {
      rollbackId,
      checkpointId,
      requestId: stored.summary.requestId,
      conversationId: stored.summary.conversationId,
      restoredFiles,
      preservedUserEdits: preview.fileImpacts.some((i) => i.status === 'CLEAN_3WAY_PRESERVING_USER_EDITS'),
      recoveryLimitations: stored.summary.recoveryLimitations,
      nonReversibleExternalEffects: [],
      receiptId: null,
      receiptHash: null,
      receipt: null,
      redone: false,
      rolledBackAt: nowIso,
    };

    const updatedCkpt: CheckpointSummary = {
      ...stored.summary,
      status: 'ROLLED_BACK',
      rollbackId,
      rolledBackAt: nowIso,
    };
    this.fallbackCheckpoints.set(checkpointId, { ...stored, summary: updatedCkpt });

    this.snapshot = {
      ...this.snapshot,
      repoFiles: [...this.fallbackFiles.keys()].sort(),
      recoveryCheckpoints: this.snapshot.recoveryCheckpoints.map((c) =>
        c.checkpointId === checkpointId ? updatedCkpt : c,
      ),
      rollbackHistory: [record, ...this.snapshot.rollbackHistory],
      conversations: this.snapshot.conversations.map((conv) => ({
        ...conv,
        turns: conv.turns.map((t) =>
          t.checkpoint?.checkpointId === checkpointId ? { ...t, checkpoint: updatedCkpt } : t,
        ),
      })),
    };
    this.notify();
    return { ok: true, rollback: record, preview };
  }

  async redoRecovery(rollbackId: string): Promise<{ readonly ok: boolean; readonly reason?: string }> {
    await this.ensureInitialized();
    if (this.getBridge()) {
      const res = await this.invokeBridge('workspace.redoRecovery', { rollbackId });
      await this.refreshFromBridge();
      void this.listWorkspaceFiles(true);
      if (res.ok === false) {
        return { ok: false, reason: String(res.reason ?? res.code ?? 'Redo unavailable') };
      }
      return { ok: true };
    }

    const rb = this.snapshot.rollbackHistory.find((r) => r.rollbackId === rollbackId);
    if (!rb || rb.redone) return { ok: false, reason: 'Rollback record already redone or unavailable.' };
    const stored = this.fallbackCheckpoints.get(rb.checkpointId);
    if (!stored) return { ok: false, reason: 'Checkpoint unavailable.' };

    for (const f of stored.summary.affectedFiles) {
      const after = stored.afterBlobs[f.relPath] ?? null;
      if (after === null) this.fallbackFiles.delete(f.relPath);
      else this.fallbackFiles.set(f.relPath, after);
    }
    const restoredCkpt: CheckpointSummary = { ...stored.summary, status: 'COMMITTED', rolledBackAt: null };
    this.fallbackCheckpoints.set(rb.checkpointId, { ...stored, summary: restoredCkpt });
    this.snapshot = {
      ...this.snapshot,
      repoFiles: [...this.fallbackFiles.keys()].sort(),
      recoveryCheckpoints: this.snapshot.recoveryCheckpoints.map((c) =>
        c.checkpointId === rb.checkpointId ? restoredCkpt : c,
      ),
      rollbackHistory: this.snapshot.rollbackHistory.map((r) =>
        r.rollbackId === rollbackId ? { ...r, redone: true } : r,
      ),
      conversations: this.snapshot.conversations.map((conv) => ({
        ...conv,
        turns: conv.turns.map((t) =>
          t.checkpoint?.checkpointId === rb.checkpointId ? { ...t, checkpoint: restoredCkpt } : t,
        ),
      })),
    };
    this.notify();
    return { ok: true };
  }

  async verifyExecutionReceipt(
    receipt: Record<string, unknown> | null,
    receiptId?: string | null,
  ): Promise<ReceiptVerifyResponse> {
    await this.ensureInitialized();
    const checkedAt = new Date().toISOString();
    if (this.getBridge() && (receipt || receiptId)) {
      const res = await this.invokeBridge('workspace.verifyReceipt', {
        receipt: receipt ?? undefined,
        receiptId: receiptId ?? undefined,
      });
      const v = (res.verification as Record<string, unknown> | undefined) ?? res;
      const valid = res.ok !== false && v.valid === true;
      return {
        ok: valid,
        valid,
        code: String(v.code ?? (valid ? 'RECEIPT_SIGNATURE_VALID' : 'RECEIPT_VERIFICATION_FAILED')),
        reason: typeof v.reason === 'string' ? v.reason : null,
        receiptId: String(v.receiptId ?? receipt?.receiptId ?? receiptId ?? ''),
        payloadHash: String(
          v.coreSha256 ?? v.payloadHash ?? receipt?.coreSha256 ?? receipt?.payloadHash ?? receipt?.hash ?? '',
        ),
        signatureAlgorithm: 'Ed25519 + SHA-256',
        checkedAt,
      };
    }

    if (!receipt && !receiptId) {
      return {
        ok: false,
        valid: false,
        code: 'MISSING_RECEIPT',
        reason: 'No cryptographic receipt payload attached to this turn.',
        receiptId: null,
        payloadHash: null,
        signatureAlgorithm: 'Ed25519 + SHA-256',
        checkedAt,
      };
    }
    return {
      ok: false,
      valid: false,
      code: 'WORKSPACE_HOST_UNAVAILABLE',
      reason: 'Receipt verification requires the workspace host.',
      receiptId: typeof receipt?.receiptId === 'string' ? receipt.receiptId : receiptId ?? null,
      payloadHash: null,
      signatureAlgorithm: '',
      checkedAt,
    };
  }

  /* ---------------- Existing Surface Operations (Project, Capabilities, Timeline, Assurance) ---------------- */

  resolveIntentPreview(
    prompt: string,
    opts?: { readonly callerScope?: PermissionScope; readonly domain?: string | null },
  ): ResolutionPreview {
    const clean = prompt.trim();
    const inspection = localCheckRequest(clean);
    if (inspection?.id === 'ts-callers' && !inspection.valid) {
      return {
        ok: false, decision: 'ABSTAIN', code: 'INVALID_CALLER_QUERY',
        reason: 'Enter a TypeScript name or path and symbol, for example src/file.ts#double.',
        capability: null, confidence: 0, contrastiveMargin: 0, latencyMs: 0, pipelineWaves: [],
        sentinelFresh: this.snapshot.sentinel.valid,
      };
    }
    const check = inspection?.id;
    if (!check && (parseTitleQuestion(clean) || isSavedCall(clean, this.snapshot.capabilities))) {
      // Only the host can check the signed title or symbol, input domain and live files.
      return {
        ok: false, decision: 'ABSTAIN', code: 'LOCAL_VERIFICATION_REQUIRED',
        reason: 'SkimpCode will check this call against the saved functions in this project.',
        capability: null, confidence: 0, contrastiveMargin: 0, latencyMs: 0, pipelineWaves: [],
        sentinelFresh: this.snapshot.sentinel.valid,
      };
    }
    if (!clean || check) {
      return {
        ok: Boolean(check),
        decision: check ? 'LOCAL_INSPECTION' : 'ABSTAIN',
        code: check ?? 'EMPTY_INTENT',
        reason: null,
        capability: null,
        confidence: 0,
        contrastiveMargin: 0,
        latencyMs: 0,
        pipelineWaves: [],
        sentinelFresh: this.snapshot.sentinel.valid,
      };
    }
    const t0 = performance.now();
    const tokens = tokenizeWords(clean);
    let best: { cap: WorkspaceCapability; score: number } | null = null;
    let secondScore = 0;

    for (const cap of this.snapshot.capabilities) {
      if (opts?.domain && opts.domain !== 'all' && !cap.domainFacets.includes(opts.domain)) {
        continue;
      }
      const hay = new Set([
        ...tokenizeWords(cap.title),
        ...cap.domainFacets.flatMap(tokenizeWords),
        ...cap.entityTargets.flatMap(tokenizeWords),
        ...cap.triggerPhrases.flatMap(tokenizeWords),
      ]);
      const hits = tokens.filter((t) => hay.has(t)).length;
      const phraseBonus = cap.triggerPhrases.some((p) => clean.toLowerCase().includes(p.toLowerCase())) ? 0.35 : 0;
      const score = Math.min(0.99, Number((hits / Math.max(2, tokens.length) + phraseBonus).toFixed(3)));
      if (!best || score > best.score) {
        if (best) secondScore = best.score;
        best = { cap, score };
      } else if (score > secondScore) {
        secondScore = score;
      }
    }

    const latencyMs = Math.max(0.05, Number((performance.now() - t0).toFixed(3)));
    const margin = best ? Number((best.score - secondScore).toFixed(3)) : 0;
    if (!best || best.score < 0.58) {
      return {
        ok: false,
        decision: 'ABSTAIN',
        code: 'NO_CANDIDATE_MATCH',
        reason: 'Routes to persistent workspace coding or hybrid execution.',
        capability: null,
        confidence: best?.score ?? 0,
        contrastiveMargin: margin,
        latencyMs,
        pipelineWaves: [],
        sentinelFresh: this.snapshot.sentinel.valid,
      };
    }
    if (margin < 0.08 && this.snapshot.capabilities.length > 1 && secondScore >= 0.5) {
      return {
        ok: false,
        decision: 'ABSTAIN',
        code: 'AMBIGUOUS_CONTRASTIVE_MARGIN',
        reason: 'Multiple capabilities match within contrastive margin; clarification required.',
        capability: best.cap,
        confidence: best.score,
        contrastiveMargin: margin,
        latencyMs,
        pipelineWaves: [],
        sentinelFresh: this.snapshot.sentinel.valid,
      };
    }
    if (!this.snapshot.sentinel.valid) {
      return {
        ok: false,
        decision: 'INVALIDATED_RESYNTHESIZE',
        code: this.snapshot.sentinel.code,
        reason: '6-axis Sentinel invalidated; requires re-verification.',
        capability: best.cap,
        confidence: best.score,
        contrastiveMargin: margin,
        latencyMs,
        pipelineWaves: [],
        sentinelFresh: false,
      };
    }
    return {
      ok: true,
      decision: 'RESOLVE_CAPABILITY',
      code: 'MATCHED_VERIFIED_CAPABILITY',
      reason: null,
      capability: best.cap,
      confidence: best.score,
      contrastiveMargin: margin,
      latencyMs,
      pipelineWaves: [[best.cap.capabilityId]],
      sentinelFresh: true,
    };
  }

  async openProject(repoPath: string): Promise<void> {
    await this.ensureInitialized();
    const clean = repoPath.trim();
    if (!clean) return;
    if (this.getBridge()) {
      const opened = await this.invokeBridge('workspace.openProject', { repoPath: clean });
      if (opened.ok === false) throw Object.assign(new Error(String(opened.reason ?? opened.code ?? 'Could not open project.')), { code: opened.code });
      const hadSnap = Boolean(
        (opened.snapshot && typeof opened.snapshot === 'object') ||
        ((opened.data as Record<string, unknown> | undefined)?.snapshot && typeof (opened.data as Record<string, unknown>).snapshot === 'object'),
      );
      if (!hadSnap) await this.refreshFromBridge();
      await this.listWorkspaceFiles(true);
      return;
    }
    const name = clean.split('/').filter(Boolean).pop() ?? 'workspace';
    this.snapshot = {
      ...this.snapshot,
      economics: { ...this.snapshot.economics, editHistory: undefined },
      project: {
        ...this.snapshot.project,
        name,
        repoPath: clean,
        openedAt: new Date().toISOString(),
      },
    };
    this.notify();
  }

  async submitTask(request: {
    readonly prompt: string;
    readonly domain?: string | null;
    readonly authorityScope?: PermissionScope;
    readonly preferredModelTier?: 'auto' | 'fast_islx' | 'frontier';
    readonly inputs?: Readonly<Record<string, unknown>> | null;
    readonly targetPaths?: readonly string[];
  }): Promise<WorkspaceTaskCard> {
    const turn = await this.sendMessage({
      prompt: request.prompt,
      domain: request.domain,
      preferredModelTier: request.preferredModelTier,
      inputs: request.inputs,
      proposedEdits: request.targetPaths?.map((path) => ({ path, content: '// Guard probe' })),
    });
    // The task ledger can lag behind the conversation. Never credit an
    // unrelated earlier task when this request has no corresponding row.
    if (!turn) throw new Error('No matching execution record for this request.');
    return this.snapshot.tasks.find((t) => t.taskId === turn.requestId) ?? taskFromTurn(turn);
  }

  async crystallizeFromTask(input: {
    readonly taskId?: string | null;
    readonly capabilityId: string;
    readonly title: string;
    readonly candidateJs: string;
    readonly normativeContract?: string | Readonly<Record<string, unknown>> | null;
    readonly independentTestVectors?: readonly (
      | { readonly args: readonly (number | bigint)[]; readonly expected: number | bigint }
      | { readonly inputs: Readonly<Record<string, number | bigint>>; readonly expectedOutput: number | bigint }
    )[] | null;
    readonly domainFacets?: readonly string[];
    readonly triggerPhrases?: readonly string[];
    readonly pureEvaluator?: (inputs: Record<string, unknown>) => unknown;
  }): Promise<{ readonly ok: boolean; readonly error?: string; readonly capability?: WorkspaceCapability }> {
    await this.ensureInitialized();
    const code = input.candidateJs.trim();
    if (!code || UNSAFE_CANDIDATE_JS.test(code)) {
      return {
        ok: false,
        error: 'Candidate rejected by 12-step admission gate: impure, non-deterministic, or global mutator symbol detected.',
      };
    }
    const contract = input.normativeContract;
    if (!contract || (typeof contract === 'string' ? !contract.trim() : !Object.keys(contract).length)) {
      return { ok: false, error: 'Admission requires an independent contract describing the expected behavior of this function.' };
    }

    if (this.getBridge()) {
      const res = await this.invokeBridge('workspace.admitCapability', {
        taskId: input.taskId ?? null,
        capabilityId: input.capabilityId.trim() || undefined,
        title: input.title.trim(),
        candidateJs: code,
        normativeContract: input.normativeContract,
        independentTestVectors: input.independentTestVectors,
        domainFacets: input.domainFacets,
        triggerPhrases: input.triggerPhrases,
        permissionScope: 'pure',
      });
      await this.refreshFromBridge();
      if (res.ok !== true || res.admitted !== true) {
        return { ok: false, error: String(res.reason ?? res.code ?? 'Capability admission rejected.') };
      }
      const cap = res.capability ? this.normalizeCapability(res.capability as Record<string, unknown>) : undefined;
      return { ok: true, capability: cap };
    }

    return { ok: false, error: 'Capability admission requires independent checks by the workspace host.' };
  }

  async runWitnessedPreviewCheck(input: {
    readonly url: string;
    readonly goal: string;
    readonly targetSelector: string;
  }): Promise<WitnessPreviewResult> {
    await this.ensureInitialized();
    if (this.getBridge()) {
      const res = await this.invokeBridge('workspace.runBrowserWitness', {
        url: input.url,
        goal: input.goal,
        targetSelector: input.targetSelector,
      });
      await this.refreshFromBridge();
      const rawW = (res.witness as Record<string, unknown> | undefined) ?? res;
      return this.normalizeWitness(rawW);
    }

    return this.normalizeWitness({ ...input, ok: false, decision: 'ABSTAIN', code: 'WORKSPACE_HOST_UNAVAILABLE' });
  }

  async runVibecheckRepoAssurance(opts?: { readonly repoRoot?: string }): Promise<VibecheckRepoReport | null> {
    await this.ensureInitialized();
    if (this.getBridge()) {
      await this.invokeBridge('workspace.runVibecheck', { repoRoot: opts?.repoRoot ?? this.snapshot.project.repoPath });
      await this.refreshFromBridge();
      return this.snapshot.latestVibecheckReport;
    }
    return null;
  }

  async runExoSkill(skillId: string): Promise<void> {
    await this.ensureInitialized();
    if (this.getBridge()) {
      const result = await this.invokeBridge('workspace.runExoSkill', { skillId, intent: skillId });
      await this.refreshFromBridge();
      if (result.ok !== true) throw new Error(String(result.reason ?? result.code ?? 'Skill execution unconfirmed.'));
      return;
    }
    throw new Error('Skill execution requires the workspace host.');
  }

  async generateMeridian3dLanding(input: {
    readonly brandName: string;
    readonly preset: Meridian3dReport['preset'];
  }): Promise<void> {
    await this.ensureInitialized();
    if (this.getBridge()) {
      await this.sendMessage({
        prompt: `Run Meridian ship gate brandName="${input.brandName}" preset="${input.preset}"`,
      });
      return;
    }
    throw new Error('Scene generation and verification require the workspace host.');
  }

  async toggleReflex(reflexId: string): Promise<void> {
    await this.ensureInitialized();
    if (this.getBridge()) {
      const current = this.snapshot.reflexes.find((r) => r.reflexId === reflexId);
      await this.invokeBridge('workspace.toggleReflex', {
        reflexId,
        enabled: current ? !current.enabled : true,
      });
      await this.refreshFromBridge();
      return;
    }
    this.snapshot = {
      ...this.snapshot,
      reflexes: this.snapshot.reflexes.map((r) =>
        r.reflexId === reflexId ? { ...r, enabled: !r.enabled } : r,
      ),
    };
    this.notify();
  }

  async triggerReleaseTagReflex(tag: string): Promise<void> {
    await this.sendMessage({ prompt: `Publish verified release tag tag="${tag}"` });
  }

  toggleSentinelDrift(): void {
    const valid = !this.snapshot.sentinel.valid;
    this.snapshot = {
      ...this.snapshot,
      sentinel: {
        ...this.snapshot.sentinel,
        valid,
        code: valid ? 'SENTINEL_FRESH' : 'CONTRACT_DIGEST_DRIFT',
      },
    };
    this.notify();
  }

  async replayTimeline(): Promise<{
    readonly ok: boolean;
    readonly matched: boolean;
    readonly replayedRootStateHash: string;
    readonly liveRootStateHash: string;
    readonly eventsReplayed: number;
  }> {
    await this.ensureInitialized();
    if (this.getBridge()) {
      const res = await this.invokeBridge('workspace.replayTimeline', {});
      const r = (res.replay as Record<string, unknown> | undefined) ?? res;
      return {
        ok: r.ok === true,
        matched: r.ok === true && r.matched === true,
        replayedRootStateHash: String(r.replayedRootStateHash ?? this.snapshot.timeline.rootStateHash),
        liveRootStateHash: String(r.liveRootStateHash ?? this.snapshot.timeline.rootStateHash),
        eventsReplayed: Number(r.eventsReplayed ?? this.snapshot.timeline.events.length),
      };
    }
    return {
      ok: false,
      matched: false,
      replayedRootStateHash: '',
      liveRootStateHash: this.snapshot.timeline.rootStateHash,
      eventsReplayed: 0,
    };
  }

  async rollbackWorkspace(targetSeq: number): Promise<{
    readonly ok: boolean;
    readonly targetSeq: number;
    readonly rootStateHash: string;
  }> {
    await this.ensureInitialized();
    const latestCkpt = this.snapshot.recoveryCheckpoints.find((c) => c.status === 'COMMITTED');
    if (latestCkpt) {
      await this.executeRollback(latestCkpt.checkpointId);
    }
    return {
      ok: true,
      targetSeq,
      rootStateHash: this.snapshot.timeline.rootStateHash,
    };
  }

  /* ---------------- Standalone preview edits and rollback ---------------- */

  private async executeFallbackTurn(params: {
    readonly requestId: string;
    readonly conversationId: string;
    readonly prompt: string;
    readonly parsed: ReturnType<typeof parseInlinePromptContext>;
    readonly proposedEdits?: readonly { readonly path: string; readonly content?: string; readonly target?: string; readonly replacement?: string }[];
  }): Promise<ConversationTurn> {
    const t0 = performance.now();
    const { requestId, conversationId, prompt, parsed, proposedEdits } = params;
    const nowIso = new Date().toISOString();
    // Preview can undo its own in-memory edits. No host means no signed evidence.
    if (parsed.undoRequested) {
      const latestCkpt = this.snapshot.recoveryCheckpoints.find((c) => c.status === 'COMMITTED');
      if (latestCkpt) {
        const rbRes = await this.executeRollback(latestCkpt.checkpointId);
        const wallMs = Number((performance.now() - t0).toFixed(2));
        const turn: ConversationTurn = {
          turnId: requestId,
          requestId,
          conversationId,
          prompt,
          assistantText: rbRes.ok
            ? `Rolled back checkpoint \`${latestCkpt.checkpointId}\` (${rbRes.rollback?.restoredFiles.map((f) => f.relPath).join(', ')}) in the preview.`
            : `Rollback halted safely: ${rbRes.reason ?? 'conflicting edits detected'}.`,
          lifecycleState: rbRes.ok ? 'COMPLETED' : 'ABSTAINED',
          executionPath: EXECUTION_PATHS.PERSISTENT_CODING,
          assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
          routeTier: null,
          routeReason: 'Non-destructive transactional checkpoint rollback.',
          inputBindings: null,
          lookupMs: 0,
          executionMs: wallMs,
          totalWallMs: wallMs,
          steps: [
            { id: `${requestId}_rb`, kind: 'lifecycle', label: 'Transactional rollback', detail: latestCkpt.checkpointId, durationMs: wallMs, ok: rbRes.ok },
          ],
          fileRefs: [],
          checkpoint: this.fallbackCheckpoints.get(latestCkpt.checkpointId)?.summary ?? latestCkpt,
          clarification: null,
          approvalId: null,
          capital: null,
          output: rbRes.rollback ?? null,
          receiptId: rbRes.rollback?.receiptId ?? null,
          receiptHash: rbRes.rollback?.receiptHash ?? null,
          receiptVerified: false,
          receipt: rbRes.rollback?.receipt ?? null,
          witness: null,
          canCrystallize: false,
          candidateJs: null,
          error: rbRes.ok ? null : rbRes.reason ?? null,
          createdAt: nowIso,
          completedAt: new Date().toISOString(),
        };
        this.appendFallbackTurn(conversationId, turn);
        return turn;
      }
    }

    // A chat prompt cannot run a model or tests without the host. Only apply
    // explicit single-file content that the preview can checkpoint and undo.
    const localOnly = isPrivateFunctionDraft(prompt, this.snapshot.capabilities);
    const edit = !localOnly && proposedEdits?.length === 1 ? proposedEdits[0] : undefined;
    if (edit?.path && typeof edit.content === 'string') {
      const cleanTarget = edit.path.replace(/^@/, '');
      const beforeText = this.fallbackFiles.get(cleanTarget) ?? null;
      const nextContent = edit.content;
      const editRule = this.volitionRules.find((r) => r.action === 'edit_file');
      const matchedProtectedGlob = isProtected(cleanTarget, this.snapshot.protectedGlobs);

      if (editRule?.mode === 'block') {
        const wallMs = Number((performance.now() - t0).toFixed(2));
        this.recordVolitionAudit("Blocked by Volition", cleanTarget, 'Volition Guard');
        const blockedTurn: ConversationTurn = {
          turnId: requestId,
          requestId,
          conversationId,
          prompt,
          assistantText: `Blocked by Volition rule **Edit & create code files** (\`Don't Allow\`): \`${cleanTarget}\` was left untouched. Switch \`edit_file\` to \`Allow\` or \`Ask\` in **Authority** to permit edits.`,
          lifecycleState: 'ABSTAINED',
          executionPath: EXECUTION_PATHS.CLARIFICATION_OR_ABSTENTION,
          assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
          routeTier: null,
          routeReason: 'Volition rule edit_file = block',
          inputBindings: null,
          lookupMs: 0,
          executionMs: 0,
          totalWallMs: wallMs,
          steps: [
            { id: `${requestId}_vblock`, kind: 'authority', label: `Volition blocked write(${cleanTarget})`, detail: "Rule set to Don't Allow", ok: false },
          ],
          fileRefs: [cleanTarget],
          checkpoint: null,
          clarification: null,
          approvalId: null,
          capital: null,
          output: null,
          receiptId: null,
          receiptHash: null,
          receiptVerified: false,
          receipt: null,
          witness: null,
          canCrystallize: false,
          candidateJs: null,
          error: 'VOLITION_RULE_DENIED',
          createdAt: nowIso,
          completedAt: new Date().toISOString(),
        };
        this.appendFallbackTurn(conversationId, blockedTurn);
        return blockedTurn;
      }

      const needsApproval =
        this.snapshot.flowPolicy === 'strict' ||
        editRule?.mode === 'ask' ||
        matchedProtectedGlob ||
        PROTECTED_PATH_RX.test(cleanTarget);

      if (needsApproval) {
        const approvalId = nextClientId('appr');
        const proposalHash = await webSha256Hex({ path: cleanTarget, nextContent });
        const pendingDiff = computeClientFileDiff(beforeText, nextContent, cleanTarget);
        const pendingCkpt: CheckpointSummary = {
          checkpointId: nextClientId('ckpt_pending'),
          requestId,
          conversationId,
          summary: prompt.slice(0, 100),
          status: 'AWAITING_APPROVAL',
          appliedToCheckout: false,
          affectedFiles: [pendingDiff],
          recoveryLimitations: [],
          createdAt: nowIso,
        };
        const card: PendingApprovalItem = {
          approvalId,
          taskId: requestId,
          requestId,
          conversationId,
          operation: 'filesystem.write',
          capabilityId: 'filesystem.write',
          capabilityKey: cleanTarget,
          affectedResource: cleanTarget,
          title: `Modify ${cleanTarget}`,
          callerScope: 'workspace_write',
          requiredScope: 'approval_gated',
          behavioralSummary: PROTECTED_PATH_RX.test(cleanTarget)
            ? `"${cleanTarget}" matches protected test/governance globs.`
            : `Strict Mode requires approval before modifying "${cleanTarget}".`,
          reason: PROTECTED_PATH_RX.test(cleanTarget)
            ? `Protected path "${cleanTarget}" requires explicit owner approval.`
            : `Strict Mode requires approval before writing "${cleanTarget}".`,
          consequences: `Writes +${pendingDiff.additions} / -${pendingDiff.deletions} lines to ${cleanTarget} with transactional checkpoint.`,
          proposalHash,
          supportsScopedGrant: !PROTECTED_PATH_RX.test(cleanTarget),
          status: 'PENDING',
          createdAt: nowIso,
          inputs: null,
          prompt,
          kind: 'INLINE_FLOW',
        };
        this.fallbackPendingTurnByApproval.set(approvalId, {
          turnId: requestId,
          requestId,
          conversationId,
          prompt,
          targetPath: cleanTarget,
          nextContent,
        });
        const turn: ConversationTurn = {
          turnId: requestId,
          requestId,
          conversationId,
          prompt,
          assistantText: `Proposed modification to \`${cleanTarget}\` is staged and awaiting inline approval.`,
          lifecycleState: 'AWAITING_APPROVAL',
          executionPath: EXECUTION_PATHS.PERSISTENT_CODING,
          assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
          routeTier: null,
          routeReason: card.reason ?? card.behavioralSummary,
          inputBindings: null,
          lookupMs: 0,
          executionMs: 0,
          totalWallMs: Number((performance.now() - t0).toFixed(2)),
          steps: [
            { id: `${requestId}_gate`, kind: 'authority', label: `Gate write(${cleanTarget})`, detail: 'Awaiting approval', ok: true },
          ],
          fileRefs: [cleanTarget],
          checkpoint: pendingCkpt,
          clarification: null,
          approvalId,
          capital: null,
          output: null,
          receiptId: null,
          receiptHash: null,
          receiptVerified: false,
          receipt: null,
          witness: null,
          canCrystallize: false,
          candidateJs: null,
          error: null,
          createdAt: nowIso,
          completedAt: null,
        };
        this.snapshot = {
          ...this.snapshot,
          pendingApprovals: [card, ...this.snapshot.pendingApprovals],
          approvalHistory: [card, ...this.snapshot.approvalHistory],
        };
        this.appendFallbackTurn(conversationId, turn);
        return turn;
      }

      return this.applyFallbackFileEditTurn(requestId, conversationId, prompt, cleanTarget, nextContent, t0);
    }

    const reason = 'Agent execution and verification require the workspace host. No changes were made.';
    const turn: ConversationTurn = {
      turnId: requestId,
      localOnly,
      requestId,
      conversationId,
      prompt,
      assistantText: reason,
      lifecycleState: 'ABSTAINED',
      executionPath: EXECUTION_PATHS.CLARIFICATION_OR_ABSTENTION,
      assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
      routeTier: null,
      routeReason: reason,
      inputBindings: null,
      lookupMs: 0,
      executionMs: 0,
      totalWallMs: performance.now() - t0,
      steps: [],
      fileRefs: parsed.fileRefs,
      checkpoint: null,
      clarification: null,
      approvalId: null,
      capital: null,
      output: null,
      receiptId: null,
      receiptHash: null,
      receiptVerified: false,
      receipt: null,
      witness: null,
      canCrystallize: false,
      candidateJs: null,
      error: null,
      createdAt: nowIso,
      completedAt: new Date().toISOString(),
    };
    this.appendFallbackTurn(conversationId, turn);
    return turn;
  }

  private async applyFallbackFileEditTurn(
    requestId: string,
    conversationId: string,
    prompt: string,
    relPath: string,
    nextContent: string,
    t0: number,
  ): Promise<ConversationTurn> {
    const beforeText = this.fallbackFiles.get(relPath) ?? null;
    this.fallbackFiles.set(relPath, nextContent);
    const diff = computeClientFileDiff(beforeText, nextContent, relPath);
    const ckptId = nextClientId('ckpt');
    const nowIso = new Date().toISOString();
    const ckpt: CheckpointSummary = {
      checkpointId: ckptId,
      requestId,
      conversationId,
      summary: prompt.slice(0, 100),
      status: 'COMMITTED',
      appliedToCheckout: false,
      affectedFiles: [diff],
      recoveryLimitations: [],
      createdAt: nowIso,
      finalizedAt: nowIso,
    };
    this.fallbackCheckpoints.set(ckptId, {
      summary: ckpt,
      beforeBlobs: { [relPath]: beforeText },
      afterBlobs: { [relPath]: nextContent },
    });

    const wallMs = Number((performance.now() - t0).toFixed(2));
    const turn: ConversationTurn = {
      turnId: requestId,
      requestId,
      conversationId,
      prompt,
      assistantText: `Updated \`${relPath}:1\` in the preview (+${diff.additions} / -${diff.deletions} lines). Checks have not run.`,
      lifecycleState: 'COMPLETED',
      executionPath: EXECUTION_PATHS.PERSISTENT_CODING,
      assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
      routeTier: null,
      routeReason: 'In-memory preview edit.',
      inputBindings: null,
      lookupMs: 0,
      executionMs: wallMs,
      totalWallMs: wallMs,
      steps: [
        { id: `${requestId}_wr`, kind: 'tool', label: `Preview edit (${relPath})`, detail: `+${diff.additions} / -${diff.deletions}`, ok: true },
      ],
      fileRefs: [relPath],
      checkpoint: ckpt,
      clarification: null,
      approvalId: null,
      capital: null,
      output: null,
      receiptId: null,
      receiptHash: null,
      receiptVerified: false,
      receipt: null,
      witness: null,
      canCrystallize: false,
      candidateJs: null,
      error: null,
      createdAt: nowIso,
      completedAt: nowIso,
    };

    this.snapshot = {
      ...this.snapshot,
      repoFiles: [...this.fallbackFiles.keys()].sort(),
      recoveryCheckpoints: [ckpt, ...this.snapshot.recoveryCheckpoints],
    };
    this.appendFallbackTurn(conversationId, turn);
    return turn;
  }

  private async resolveFallbackApproval(
    approvalId: string,
    approve: boolean,
    grantScopeMode: ApprovalGrantScopeMode,
  ): Promise<{ readonly ok: boolean; readonly reason?: string }> {
    const pending = this.snapshot.pendingApprovals.find((a) => a.approvalId === approvalId);
    if (!pending) return { ok: false, reason: 'Approval card not found or already resolved.' };

    const decidedAt = new Date().toISOString();
    const updatedCard: PendingApprovalItem = {
      ...pending,
      status: approve ? 'APPROVED' : 'REJECTED',
      grantScopeMode,
      decidedAt,
    };
    this.snapshot = {
      ...this.snapshot,
      pendingApprovals: this.snapshot.pendingApprovals.filter((a) => a.approvalId !== approvalId),
      approvalHistory: this.snapshot.approvalHistory.map((a) => (a.approvalId === approvalId ? updatedCard : a)),
    };

    const deferred = this.fallbackPendingTurnByApproval.get(approvalId);
    this.fallbackPendingTurnByApproval.delete(approvalId);

    if (!approve) {
      if (deferred) {
        this.replaceFallbackTurn(deferred.conversationId, deferred.requestId, (t) => ({
          ...t,
          lifecycleState: 'ABSTAINED',
          assistantText: `Owner denied \`${pending.affectedResource ?? pending.capabilityId}\`; workspace state kept unchanged.`,
          completedAt: decidedAt,
        }));
      }
      this.notify();
      return { ok: true };
    }

    if (deferred?.targetPath && deferred.nextContent !== undefined) {
      const completed = await this.applyFallbackFileEditTurn(
        deferred.requestId,
        deferred.conversationId,
        deferred.prompt,
        deferred.targetPath,
        deferred.nextContent,
        performance.now(),
      );
      this.dedupeFallbackTurns(deferred.conversationId, deferred.requestId, completed);
    }
    this.notify();
    return { ok: true };
  }

  private appendFallbackTurn(conversationId: string, turn: ConversationTurn): void {
    const card = taskFromTurn(turn);
    this.snapshot = {
      ...this.snapshot,
      tasks: [card, ...this.snapshot.tasks.filter((t) => t.taskId !== card.taskId)],
      conversations: this.snapshot.conversations.map((c) =>
        c.conversationId === conversationId
          ? {
              ...c,
              title: !turn.localOnly && c.turns.length === 0 && UNNAMED.has(c.title)
                ? turn.prompt.slice(0, 52)
                : c.title,
              isWorking: false,
              activeRequestId: null,
              activePhaseLabel: null,
              turns: [...c.turns.filter((x) => x.requestId !== turn.requestId), turn],
              updatedAt: new Date().toISOString(),
            }
          : c,
      ),
    };
    this.notify();
  }

  private replaceFallbackTurn(
    conversationId: string,
    requestId: string,
    updater: (t: ConversationTurn) => ConversationTurn,
  ): void {
    this.snapshot = {
      ...this.snapshot,
      conversations: this.snapshot.conversations.map((c) =>
        c.conversationId === conversationId
          ? {
              ...c,
              turns: c.turns.map((t) => (t.requestId === requestId ? updater(t) : t)),
            }
          : c,
      ),
    };
  }

  private dedupeFallbackTurns(conversationId: string, requestId: string, finalTurn: ConversationTurn): void {
    this.snapshot = {
      ...this.snapshot,
      conversations: this.snapshot.conversations.map((c) =>
        c.conversationId === conversationId
          ? {
              ...c,
              turns: c.turns.map((t) => (t.requestId === requestId ? finalTurn : t)),
            }
          : c,
      ),
    };
  }
}

function titleOrPrompt(t: Record<string, unknown>): string {
  return String(t.prompt ?? 'Compute');
}

export type WorkspaceClient = WorkspaceHostClient;
