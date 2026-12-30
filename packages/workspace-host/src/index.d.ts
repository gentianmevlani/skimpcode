import type {
  CapabilitySummary,
  ExecutionMetrics,
  ExecutionReceipt,
  IslxRuntime,
  ReceiptVerificationResult,
  SubsystemBindingStatus,
} from '../../sdk/src/index.js';
import type { CapabilitySignature, EnvironmentalBindings, PermissionScope, ResolutionResult } from '../../capability-resolver/src/index.js';

export type ModelTierId = 'zero_token_wasm' | 'fast_islx' | 'frontier';

export type ExecutionPathId =
  | 'VERIFIED_DIRECT'
  | 'VERIFIED_COMPOSITION'
  | 'HYBRID_EXECUTION'
  | 'PERSISTENT_CODING'
  | 'CLARIFICATION_OR_ABSTENTION';

export type AssuranceClassId =
  | 'FORMALLY_PROVEN'
  | 'BOUNDED_VERIFICATION'
  | 'STATIC_ANALYSIS'
  | 'RUNTIME_WITNESSED'
  | 'TEST_VALIDATED'
  | 'UNVERIFIED';

export type RequestLifecycleStateId =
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

export type WorkspaceCommandType =
  | 'workspace.getSnapshot'
  | 'workspace.openProject'
  | 'workspace.listFiles'
  | 'workspace.readFile'
  | 'workspace.sendMessage'
  | 'workspace.steerSession'
  | 'workspace.cancelRequest'
  | 'workspace.resolvePreview'
  | 'workspace.respondApproval'
  | 'workspace.setFlowPolicy'
  | 'workspace.listConversations'
  | 'workspace.createConversation'
  | 'workspace.switchConversation'
  | 'workspace.setConversationArchived'
  | 'workspace.deleteConversation'
  | 'workspace.setConversationLocks'
  | 'workspace.getTurnReview'
  | 'workspace.recordTurnReceipt'
  | 'workspace.configureModel'
  | 'workspace.previewRollback'
  | 'workspace.executeRollback'
  | 'workspace.redoRecovery'
  | 'workspace.replayTimeline'
  | 'workspace.admitCapability'
  | 'workspace.reviewFunction'
  | 'workspace.reviewFunctionRepair'
  | 'workspace.reviewFunctionReuse'
  | 'workspace.applyFunctionReuse'
  | 'workspace.applyFunctionRepair'
  | 'workspace.saveFunction'
  | 'workspace.listSavedFunctions'
  | 'workspace.listFunctionSuggestions'
  | 'workspace.saveCombination'
  | 'workspace.reverifyFunction'
  | 'workspace.forgetFunction'
  | 'workspace.runVibecheck'
  | 'workspace.runBrowserWitness'
  | 'workspace.runExoSkill'
  | 'workspace.toggleReflex'
  | 'workspace.replayEventsSince'
  | 'workspace.verifyReceipt'
  | 'workspace.getTelemetryStatus'
  | 'workspace.setTelemetryOptIn'
  | 'workspace.syncTelemetryScorecard'
  | 'workspace.getBridgeMigrationStatus';

export type FlowModeId = 'flow' | 'strict' | 'bounded_auto';

export declare const WORKSPACE_CONTRACT_VERSION: 'islx.workspace-contract/v1';
export declare const WORKSPACE_BRIDGE_SCHEMA: 'islx.workspace-bridge/v1';
export declare const ROLLBACK_RECEIPT_SCHEMA: 'islx.workspace-rollback-receipt/v1';

export declare const EXECUTION_PATHS: Readonly<Record<ExecutionPathId, ExecutionPathId>>;
export declare const ASSURANCE_CLASSES: Readonly<Record<AssuranceClassId, AssuranceClassId>>;
export declare const REQUEST_LIFECYCLE_STATES: Readonly<Record<RequestLifecycleStateId, RequestLifecycleStateId>>;
export declare const ALLOWED_LIFECYCLE_TRANSITIONS: Readonly<Record<RequestLifecycleStateId, ReadonlySet<RequestLifecycleStateId>>>;
export declare const WORKSPACE_COMMAND_TYPES: readonly WorkspaceCommandType[];
export declare const WORKSPACE_STREAM_EVENT_TYPES: readonly string[];
export declare const LEGACY_BRIDGE_MIGRATION_MANIFEST: readonly Readonly<Record<string, unknown>>[];
export declare const FLOW_MODES: Readonly<{
  readonly FLOW: 'flow';
  readonly STRICT: 'strict';
  readonly BOUNDED_AUTO: 'bounded_auto';
}>;
export declare const PROVIDER_PROFILES: Readonly<Record<string, Readonly<Record<string, unknown>>>>;

export interface ModelTierSpec {
  readonly id: ModelTierId;
  readonly label: string;
  readonly usdPer1MTokens: number;
  readonly typicalLatencyMs: number;
}

export declare const MODEL_TIERS: Readonly<Record<ModelTierId, ModelTierSpec>>;

export interface WorkspaceHostOptions {
  /** Trusted host configuration only. No teacher runs by default. */
  readonly ascension?: import('./ascension.mjs').AscensionOptions;
  readonly workspaceRoot?: string;
  readonly stateDir?: string | null;
  readonly snapshotEvery?: number;
  readonly protectedGlobs?: readonly string[];
  readonly providers?: Record<string, unknown> | ((ctx: Record<string, unknown>) => unknown) | null;
  readonly providerExecutor?: ((ctx: Record<string, unknown>) => unknown) | null;
  /** Trusted host callbacks. A matched request can never fall through to a provider. */
  readonly localCheckId?: (text: string) => string | null;
  /** Runs a `workspace.sendMessage` turn sent with `buildApp: true`. */
  readonly buildApp?: (ctx: Record<string, unknown>) => unknown;
  readonly runLocalCheck?: (input: {
    readonly prompt: string;
    readonly request: string;
    readonly signal: AbortSignal;
    readonly onDelta: (delta: string) => void;
    readonly onTool: (tool: { id: string; name: string; target?: string; done: boolean; ok: boolean }) => void;
  }, workspaceRoot: string) => Promise<{ text: string; modelInvoked: false; tokensUsed: 0 }>;
  readonly flowMode?: FlowModeId;
  /** Only Skimmer turns get a capability or a repair suggestion SkimpCode picked by itself. One the user picked still runs. */
  readonly skimmerExclusive?: boolean;
  /** True when the user has an active Skimmer seat; gates Skimmer turns and ISL full-stack app builds when set. */
  readonly skimmerSeat?: () => boolean;
  /** Looks the seat up again when `skimmerSeat` says no. Null with a seat, else what to tell the person. */
  readonly skimmerSeatProblem?: () => Promise<string | null>;
  readonly defaultProviderId?: string;
  readonly defaultModelId?: string;
  readonly maxEventBufferSize?: number;
  readonly streamEpoch?: string | null;
  readonly maxRetainedRequests?: number;
  readonly authority?: {
    readonly scope?: PermissionScope;
    readonly actor?: string;
    readonly trustedPublicKeys?: readonly string[];
    readonly allowedDomains?: readonly string[] | null;
  } | null;
  readonly signingKeyPair?: Record<string, unknown> | null;
  readonly resolverOptions?: {
    readonly minConfidence?: number;
    readonly minContrastiveMargin?: number;
  };
  readonly compounding?: {
    readonly enabled?: boolean;
    readonly minHorizonRuns?: number;
    readonly registryDir?: string | null;
  };
  readonly handlers?: Readonly<Record<string, (inputs: Record<string, unknown>) => unknown | Promise<unknown>>>;
  readonly sdkRuntime?: IslxRuntime;
  readonly vlmInterpretFn?: ((...args: unknown[]) => unknown) | null;
  readonly loadEcosystem?: boolean;
}

export interface OpenProjectOptions {
  readonly reverifyCapabilities?: readonly string[];
  readonly projectId?: string;
  readonly name?: string;
  readonly branch?: string;
  readonly abilityPacks?: readonly (string | { readonly manifest: Record<string, unknown>; readonly handlers?: Record<string, unknown> } | Record<string, unknown>)[];
  readonly capabilities?: readonly Record<string, unknown>[];
  readonly contracts?: readonly Record<string, unknown>[];
  readonly requirements?: unknown;
  readonly handlers?: Readonly<Record<string, (inputs: Record<string, unknown>) => unknown | Promise<unknown>>>;
  readonly leaseExpiresAtMs?: number;
  readonly includeTests?: boolean;
  readonly waitForReflexes?: boolean;
  readonly enforceContractSha256?: boolean;
  readonly contractSha256?: string | null;
}

export interface SubmitTaskRequest {
  readonly taskId?: string;
  readonly prompt?: string;
  readonly intent?: string;
  readonly capabilityId?: string | null;
  readonly versionRange?: string;
  readonly domain?: string | null;
  readonly authorityScope?: PermissionScope;
  readonly approvalGrant?: Record<string, unknown> | null;
  readonly preferredModelTier?: 'auto' | 'fast_islx' | 'frontier';
  readonly inputs?: Readonly<Record<string, unknown>> | null;
  readonly expectedOutput?: Readonly<Record<string, unknown>> | null;
  readonly candidateJs?: string | null;
  readonly actor?: string;
  readonly targetPaths?: readonly string[];
  readonly fallbackModel?: string | false | ((ctx: Record<string, unknown>) => unknown);
  readonly authority?: Record<string, unknown> | null;
  readonly nowMs?: number;
}

export interface SubmitConversationTurnRequest {
  readonly requestId?: string | null;
  readonly idempotencyKey?: string | null;
  readonly conversationId?: string;
  readonly prompt?: string;
  readonly intent?: string;
  readonly capabilityId?: string | null;
  readonly expectedCapabilityId?: string | null;
  readonly subCapabilityId?: string | null;
  readonly versionRange?: string;
  readonly domain?: string | null;
  readonly authorityScope?: PermissionScope;
  readonly approvalGrant?: Record<string, unknown> | null;
  readonly authority?: Record<string, unknown> | null;
  readonly preferredModelTier?: 'auto' | 'fast_islx' | 'frontier';
  readonly executionMode?: 'interactive' | 'isolated' | null;
  readonly inputs?: Readonly<Record<string, unknown>> | null;
  readonly expectedOutput?: Readonly<Record<string, unknown>> | null;
  readonly proposedEdits?: readonly Record<string, unknown>[] | null;
  readonly proposedDeletions?: readonly (string | Record<string, unknown>)[] | null;
  readonly proposedCommand?: string | null;
  readonly proposedEgressUrl?: string | null;
  readonly externalSideEffects?: readonly string[];
  readonly toolOutputs?: readonly unknown[] | null;
  readonly untrustedContent?: string | null;
  readonly candidateCapability?: Record<string, unknown> | null;
  readonly testsValidated?: boolean;
  readonly actor?: string;
  readonly customRunner?: ((ctx: Record<string, unknown>) => unknown) | null;
  readonly nowMs?: number;
}

export interface WorkspaceCommandEnvelope {
  readonly contractVersion?: string;
  readonly type: WorkspaceCommandType | string;
  readonly requestId?: string;
  readonly idempotencyKey?: string;
  readonly sentAt?: string;
  readonly payload?: Record<string, unknown>;
}

export interface PendingApproval {
  readonly approvalId: string;
  readonly taskId: string;
  readonly capabilityId: string;
  readonly capabilityKey: string;
  readonly title: string;
  readonly callerScope: PermissionScope;
  readonly requiredScope: PermissionScope;
  readonly behavioralSummary: string;
  readonly status: 'PENDING' | 'APPROVED' | 'REJECTED';
  readonly createdAt: string;
}

export interface AbstractionProposal extends CompositionRequest {
  readonly proposalId: string;
  readonly parts: readonly [string, string];
}

export interface SubmitTaskResult {
  readonly abstractionProposal?: AbstractionProposal;
  readonly ok: boolean;
  readonly taskId: string;
  readonly status: string;
  readonly decision: string;
  readonly code: string;
  readonly reason: string | null;
  readonly routeTier: ModelTierId | null;
  readonly routeReason?: string;
  readonly worktreeRecommended?: boolean;
  readonly capability?: CapabilitySignature | null;
  readonly output: unknown;
  readonly stepOutputs?: Readonly<Record<string, unknown>> | null;
  readonly receipt: ExecutionReceipt | null;
  readonly receiptVerified?: boolean;
  readonly verifiedReuse?: boolean;
  readonly assuranceClass?: string;
  readonly approvalRequired?: PendingApproval;
  readonly resolution?: ResolutionResult;
  readonly canCrystallize?: boolean;
  readonly metrics: ExecutionMetrics;
}

export interface CompositionRequest {
  readonly capabilityId: string;
  readonly title: string;
  readonly parts?: readonly [string, string];
  readonly normativeContract: { readonly preconditions: readonly string[]; readonly postconditions: readonly string[] };
  readonly independentTestVectors: readonly { readonly args: readonly [number]; readonly expected: number }[];
  readonly negativeProbes?: readonly (string | { readonly intent: string; readonly inputs?: Record<string, unknown> })[];
}

export interface CrystallizeRequest {
  readonly persistForReuse?: boolean;
  readonly taskId?: string | null;
  readonly capabilityId?: string | null;
  readonly title?: string | null;
  readonly summary?: string | null;
  readonly candidateJs?: string | null;
  readonly sourceCode?: string | null;
  readonly triggerPhrases?: readonly string[] | null;
  readonly domainFacets?: readonly string[] | null;
  readonly entityTargets?: readonly string[] | null;
  readonly actionVerbs?: readonly string[] | null;
  readonly typedInputs?: readonly Record<string, unknown>[] | null;
  readonly typedOutputs?: readonly Record<string, unknown>[] | null;
  /** Arbitrary handlers cannot be promoted. Supply a candidate and independent evidence. */
  readonly invokeFn?: never;
  readonly permissionScope?: PermissionScope;
  readonly executionMode?: 'deterministic' | 'hybrid' | 'adapter' | 'composite';
  readonly normativeContract?: Record<string, unknown> | null;
  readonly independentTestVectors?: readonly Record<string, unknown>[] | null;
  readonly expectedHorizonRuns?: number;
  readonly ledger?: Record<string, unknown>;
  readonly originModelId?: string | null;
  readonly originProviderId?: string | null;
  readonly namespace?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface WitnessedPreviewCheckRequest {
  readonly url?: string;
  readonly goal?: string;
  readonly frameSnapshot?: Uint8Array | null;
  readonly targetSelector?: string | null;
  readonly actionKind?: string | null;
  readonly actionParams?: Record<string, unknown>;
  readonly adapter?: Record<string, unknown> | null;
  readonly elements?: readonly Record<string, unknown>[];
  readonly expectedPostcondition?: unknown;
  readonly preconditions?: ((ctx: Record<string, unknown>) => boolean | Promise<boolean>) | null;
  readonly authority?: Record<string, unknown> | null;
  readonly compound?: boolean;
}

export interface WorkspaceGovernanceSnapshot {
  readonly schema: 'islx.workspace-governance/v1';
  readonly project: Record<string, unknown> | null;
  readonly subsystems: Readonly<Record<string, SubsystemBindingStatus>>;
  readonly ecosystem?: Record<string, unknown> | null;
  readonly skills?: readonly Record<string, unknown>[];
  readonly reflexes?: {
    readonly subscribed: boolean;
    readonly rules: readonly Record<string, unknown>[];
    readonly executions: readonly Record<string, unknown>[];
    readonly pendingApprovals: readonly Record<string, unknown>[];
  } | null;
  readonly economics: WorkspaceEconomicsSummary;
  readonly modelTiers: Readonly<Record<ModelTierId, ModelTierSpec>>;
  readonly sentinel: {
    readonly valid: boolean;
    readonly code: string;
    readonly invalidatedAxes: readonly string[];
    readonly axes: EnvironmentalBindings | null;
  };
  readonly volition: {
    readonly protectedGlobs: readonly string[];
    readonly pendingApprovals: readonly Record<string, unknown>[];
    readonly approvalHistory: readonly Record<string, unknown>[];
  };
  readonly releaseGate: {
    readonly ledgerIntegrityValid: boolean;
    readonly sentinelHealthy: boolean;
    readonly pendingApprovalsCount: number;
    readonly witnessChecksPassed: number;
    readonly witnessChecksTotal: number;
    readonly dualSmtVerifiedContracts: number;
  };
  readonly capabilities: {
    readonly size: { readonly uniqueCapabilities: number; readonly totalVersions: number };
    readonly items: readonly CapabilitySummary[];
    readonly provenance?: readonly Record<string, unknown>[];
    readonly crystallizationQueue: readonly Record<string, unknown>[];
  };
}

export interface UnifiedWorkspaceSnapshot extends WorkspaceGovernanceSnapshot {
  readonly contractVersion: 'islx.workspace-contract/v1';
  readonly bridgeSchema: 'islx.workspace-bridge/v1';
  readonly streamEpoch: string;
  readonly lastSeq: number;
  readonly flowPolicy: Record<string, unknown>;
  readonly activeModelConfig: Record<string, unknown>;
  readonly activeConversationId: string;
  readonly conversations: readonly Record<string, unknown>[];
  readonly pendingInlineApprovals: readonly Record<string, unknown>[];
  readonly recoveryCheckpoints: readonly Record<string, unknown>[];
  readonly rollbackHistory: readonly Record<string, unknown>[];
  readonly capitalSummary: Record<string, unknown>;
  readonly bridgeMigration: Record<string, unknown>;
}

export declare class WorkspaceEventStream {
  constructor(opts?: { readonly maxBufferSize?: number; readonly epoch?: string | null });
  readonly epoch: string;
  readonly maxBufferSize: number;
  readonly currentSeq: number;
  emit(type: string, payload?: Record<string, unknown>, meta?: { readonly requestId?: string | null; readonly conversationId?: string | null; readonly eventId?: string | null }): Readonly<Record<string, unknown>> | null;
  subscribe(listener: (envelope: Readonly<Record<string, unknown>>) => void): () => void;
  replaySince(afterSeq?: number, clientEpoch?: string | null): Record<string, unknown>;
  getMetrics(): Record<string, unknown>;
}

export declare class WorkspaceStreamReceiver {
  constructor(opts: {
    readonly batchWindowMs?: number;
    readonly maxPendingQueue?: number;
    readonly onBatch: (batch: readonly Record<string, unknown>[]) => void;
    readonly onGapDetected?: ((gap: Record<string, unknown>) => void) | null;
    readonly scheduleFn?: ((cb: () => void) => () => void) | null;
  });
  reset(newEpoch?: string | null, baseSeq?: number): void;
  ingest(envelope: Record<string, unknown>): { readonly accepted: boolean; readonly seq?: number; readonly reason?: string };
  flush(): void;
}

export declare class RequestLifecycleTracker {
  constructor(opts?: { readonly maxRetained?: number });
  begin(opts?: Record<string, unknown>): { readonly created: boolean; readonly duplicate: boolean; readonly record: Record<string, unknown> };
  transition(requestId: string, toState: RequestLifecycleStateId, opts?: Record<string, unknown>): Record<string, unknown>;
  get(requestId: string): Record<string, unknown> | null;
  list(opts?: { readonly conversationId?: string | null }): Record<string, unknown>[];
}

export declare class FlowAuthorityCoordinator {
  constructor(opts: Record<string, unknown>);
  mode: FlowModeId;
  setWorkspaceRoot(nextRoot: string): void;
  setMode(nextMode: FlowModeId | string): FlowModeId;
  computeProposalHash(opts: Record<string, unknown>): string;
  evaluateBoundary(opts: Record<string, unknown>): Record<string, unknown>;
  resolveApprovalCard(approvalId: string, opts?: Record<string, unknown>): Record<string, unknown>;
  listPending(): Record<string, unknown>[];
  listHistory(): Record<string, unknown>[];
}

export declare class TransactionalRecoveryEngine {
  constructor(opts: Record<string, unknown>);
  setWorkspaceRoot(nextRoot: string): void;
  beginCheckpoint(opts: Record<string, unknown>): string;
  trackFileBeforeWrite(checkpointId: string, relPath: string): void;
  finalizeCheckpoint(checkpointId: string, opts?: Record<string, unknown>): Record<string, unknown>;
  previewRollback(checkpointId: string): Record<string, unknown>;
  executeRollback(checkpointId: string, opts?: { readonly actor?: string }): Record<string, unknown>;
  redoRecovery(rollbackId: string, opts?: { readonly actor?: string }): Record<string, unknown>;
  findCheckpointByTurnOffset(conversationId?: string | null, turnsBack?: number): Record<string, unknown> | null;
  getCheckpoint(checkpointId: string): Record<string, unknown> | null;
  listCheckpoints(opts?: { readonly conversationId?: string | null }): Record<string, unknown>[];
}

export declare class CompoundingFlywheelEngine {
  constructor(opts: Record<string, unknown>);
  workspaceNamespaceHash: string;
  setWorkspaceRoot(nextRoot: string): void;
  admitCandidateCapability(opts?: Record<string, unknown>): Promise<Record<string, unknown>>;
  recordCapabilityReuse(capabilityId: string, opts?: Record<string, unknown>): Record<string, unknown>;
  getProvenance(capabilityId: string): Record<string, unknown> | null;
  listProvenance(): Record<string, unknown>[];
}

export declare class WorkspaceMutationCoordinator {
  acquireLease(relPaths: readonly string[], holderId: string, mode?: 'interactive' | 'isolated'): Record<string, unknown>;
  releaseHolder(holderId: string, specificPaths?: readonly string[] | null): void;
  snapshotActiveLeases(): Record<string, unknown>[];
}

export declare class PersistentSessionManager {
  constructor(opts: Record<string, unknown>);
  readonly mutationCoordinator: WorkspaceMutationCoordinator;
  readonly telemetry: Record<string, number>;
  setWorkspaceRoot(nextRoot: string): Promise<Record<string, unknown>>;
  listWorkspaceFiles(opts?: { readonly maxFiles?: number; readonly forceRefresh?: boolean }): string[];
  ensureSession(conversationId?: string, opts?: Record<string, unknown>): Promise<Record<string, unknown>>;
  configureSessionModel(conversationId: string, opts: { readonly providerId: string; readonly modelId?: string | null }): Promise<Record<string, unknown>>;
  steerSession(conversationId: string, opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  executeInteractiveTurn(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  launchIsolatedBackgroundTask(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  applyIsolatedWorker(workerId: string): Promise<Record<string, unknown>>;
  cleanupIsolatedWorkerWorktree(workerId: string): Promise<void>;
  publicSessionView(session: Record<string, unknown>): Record<string, unknown>;
  listSessions(): Record<string, unknown>[];
}

export declare class IslxWorkspaceController {
  constructor(options?: WorkspaceHostOptions);
  readonly runtime: IslxRuntime | null;
  readonly eventStream: WorkspaceEventStream;
  readonly lifecycleTracker: RequestLifecycleTracker;
  readonly flowAuthority: FlowAuthorityCoordinator;
  readonly recoveryEngine: TransactionalRecoveryEngine;
  readonly flywheel: CompoundingFlywheelEngine;
  readonly sessionManager: PersistentSessionManager;
  init(): Promise<this>;
  subscribe(listener: (event: Record<string, unknown>) => void): () => void;
  isLocalFunctionPrompt(prompt: string): boolean;
  enhancementHistory(
    projectRoot: string, conversationId: string,
    requested: readonly { prompt: string; reply: string; localOnly?: boolean }[],
  ): { prompt: string; reply: string }[] | null;
  openProject(repoPath: string, options?: OpenProjectOptions): Promise<Record<string, unknown>>;
  submitConversationTurn(input?: SubmitConversationTurnRequest): Promise<Record<string, unknown> & { readonly abstractionProposal?: AbstractionProposal }>;
  handleBridgeCommand(rawEnvelope: WorkspaceCommandEnvelope | Record<string, unknown>, opts?: {
    readonly trustedInternalCaller?: boolean;
    readonly redactReviewText?: (text: string) => string;
    readonly runReviewCommand?: (command: string, cwd: string) => Promise<{
      ok: boolean; code: number | null; output: string; durationMs: number; timedOut?: boolean; error?: string;
    }>;
  }): Promise<Record<string, unknown>>;
  submitTask(request?: SubmitTaskRequest): Promise<SubmitTaskResult>;
  authorizeApproval(
    approvalId: string,
    opts?: { readonly approve?: boolean; readonly actor?: string },
  ): Promise<{ readonly ok: boolean; readonly status?: string; readonly approval?: PendingApproval | Record<string, unknown>; readonly execution?: Record<string, unknown> | null }>;
  respondToApproval(approvalId: string, opts?: Record<string, unknown>): Promise<Record<string, unknown>>;
  crystallizeFromTask(request?: CrystallizeRequest): Promise<Record<string, unknown>>;
  crystallizeCapability(request?: CrystallizeRequest): Promise<Record<string, unknown>>;
  acceptAbstraction(proposalId: string): Promise<Record<string, unknown>>;
  composeCapabilities(request: CompositionRequest): Promise<Record<string, unknown>>;
  reverifyCapability(capabilityId: string): Promise<{ ok: boolean; restored: boolean; key?: string; code?: string; reason?: string }>;
  admitCapability(request?: Record<string, unknown>): Promise<Record<string, unknown>>;
  configureModel(opts?: { readonly conversationId?: string; readonly providerId?: string; readonly modelId?: string | null }): Promise<Record<string, unknown>>;
  executeCheckpointRollback(checkpointId: string, opts?: { readonly actor?: string; readonly conversationId?: string | null }): Record<string, unknown>;
  redoCheckpointRecovery(rollbackId: string, opts?: { readonly actor?: string }): Record<string, unknown>;
  runWitnessedPreviewCheck(request?: WitnessedPreviewCheckRequest): Promise<Record<string, unknown>>;
  runBrowserWitness(request?: WitnessedPreviewCheckRequest): Promise<Record<string, unknown>>;
  getStateTimeline(opts?: { readonly fromSeq?: number; readonly toSeq?: number }): Promise<Record<string, unknown>>;
  rollbackWorkspace(targetSeq: number, opts?: Record<string, unknown>): Promise<Record<string, unknown>>;
  replayTimeline(opts?: { readonly fromSeq?: number; readonly toSeq?: number }): Promise<Record<string, unknown>>;
  runExoSkill(skillIdOrIntent: string, options?: Record<string, unknown>): Promise<Record<string, unknown>>;
  listReflexesAndToggle(opts?: { readonly reflexId?: string | null; readonly enabled?: boolean | null; readonly subscribed?: boolean | null }): Promise<Record<string, unknown>>;
  setReflexSubscription(opts?: boolean | { readonly reflexId?: string | null; readonly enabled?: boolean | null; readonly subscribed?: boolean | null }): Promise<Record<string, unknown>>;
  generateMeridian3dLanding(briefInput?: Record<string, unknown>): Promise<Record<string, unknown>>;
  runVibecheckRepoAssurance(opts?: { readonly repoRoot?: string; readonly changedPaths?: readonly string[]; readonly includeTests?: boolean; readonly baselineSnapshot?: Record<string, unknown> | null; readonly skipWorkspaceFacts?: boolean }): Promise<Record<string, unknown>>;
  runVibecheckGate(opts?: Record<string, unknown>): Promise<Record<string, unknown>>;
  getGovernanceAndEconomics(): Promise<WorkspaceGovernanceSnapshot>;
  getWorkspaceSnapshot(opts?: Record<string, unknown>): Promise<Record<string, unknown>>;
  getUnifiedSnapshot(opts?: Record<string, unknown>): Promise<UnifiedWorkspaceSnapshot>;
  getCapitalSummary(): Record<string, unknown>;
  getRepairLab(): Promise<{
    getState(): Record<string, unknown>;
    setEnabled(enabled: boolean): Record<string, unknown>;
    setEnforced(enforced: boolean): Record<string, unknown>;
    previewVerifiedStdlib(): Promise<Record<string, unknown>>;
    previewShadowRepair(input: { filePath: string }): Promise<
      | { ok: false; code: string; writtenToDisk: false; state: Record<string, unknown> }
      | { ok: true; state: Record<string, unknown>; preview: Record<string, unknown> & {
          route: string;
          writtenToDisk: false;
          patch?: string;
          ascension?: { route: 'taught' | 'transfer'; calls: number; tokens: number; operatorHash: string };
        } }
    >;
  }>;
  getFlowPolicy(): Record<string, unknown>;
  listConversations(): Record<string, unknown>[];
  verifyReceipt(receipt: Record<string, unknown>, opts?: Record<string, unknown>): ReceiptVerificationResult | Record<string, unknown>;
  close(): Promise<void>;
}

export declare function createWorkspaceHost(options?: WorkspaceHostOptions): Promise<IslxWorkspaceController>;
export declare function calculateMeteredInferenceUsd(tier: ModelTierId, tokensUsed: number): number;
export declare function extractStructuredIntentContext(rawPrompt?: string): Record<string, unknown>;
export declare function classifyTaskRoute(input?: {
  readonly prompt?: string;
  readonly preferredModelTier?: 'auto' | 'fast_islx' | 'frontier';
  readonly resolutionDecision?: string;
  readonly resolutionCode?: string;
}): { readonly tier: ModelTierId; readonly reason: string; readonly worktreeRecommended: boolean };
export declare function routeUnifiedExecution(opts: Record<string, unknown>): Record<string, unknown>;
export declare function mapInternalAssuranceToClass(assuranceTier: string, opts?: { readonly isUnprovedComposition?: boolean; readonly hasTestsPassed?: boolean }): AssuranceClassId;
export declare function validateWorkspaceCommand(rawEnvelope: unknown, opts?: {
    readonly trustedInternalCaller?: boolean;
    readonly redactReviewText?: (text: string) => string;
    readonly runReviewCommand?: (command: string, cwd: string) => Promise<{
      ok: boolean; code: number | null; output: string; durationMs: number; timedOut?: boolean; error?: string;
    }>;
  }): Record<string, unknown>;
export declare function resolveContainedWorkspacePath(workspaceRoot: string, targetPath: string): Record<string, unknown>;
export declare function inspectUntrustedContentForInjection(content: string, source?: string): { readonly tainted: boolean; readonly injectionDetected: boolean; readonly matchedRules: readonly string[]; readonly source: string };
export declare function computeStructuredFileDiff(beforeText: string | null, afterText: string | null, relPath: string): Record<string, unknown>;
export declare function attemptThreeWayReverseMerge(beforeText: string | null, afterText: string | null, currentText: string | null): { readonly clean: boolean; readonly mergedText: string | null; readonly conflicts: readonly string[] };
export declare function runIncrementalStaticCheckOnFiles(workspaceRoot: string, relPaths?: readonly string[]): Record<string, unknown>;

export interface WorkspaceEconomicsSummary extends Record<string, unknown> {
  readonly schema: 'islx.workspace-economics/v2';
  readonly totalRuns: number;
  readonly totalTokensUsed: number;
  /** Totals are unknown if any inference was unpriced. */
  readonly totalInferenceUsd: number | null;
  readonly totalUsd: number | null;
  readonly reportedInferenceUsd: number | null;
  readonly estimatedInferenceUsd: number | null;
  readonly totalHostComputeUsd: number | null;
  readonly unpricedRuns: number;
  readonly byTier: Record<ModelTierId, {
    readonly count: number;
    readonly tokensUsed: number;
    readonly inferenceUsd: number | null;
    readonly estimatedInferenceUsd: number | null;
    readonly reportedInferenceUsd: number | null;
    readonly unpricedRuns: number;
  }>;
}

export declare class WorkspaceEconomicsLedger {
  recordExecution(entry: Record<string, unknown>): Record<string, unknown>;
  recordCrystallization(): void;
  getSummary(): WorkspaceEconomicsSummary;
}

export interface WorkspaceEdit {
  path: string;
  /** Missing files are null. Empty files are empty strings. */
  before: string | null;
  after: string | null;
}

export interface EditCheckInput {
  workspaceRoot: string;
  edits: readonly WorkspaceEdit[];
  signal?: AbortSignal;
  timeoutMs?: number;
  checkAuthority?: () => boolean;
}

export interface EditCheckResult {
  ok: boolean;
  status: 'APPLIED' | 'CHECKED' | 'REJECTED' | 'PENDING' | 'STALE' | 'UNVERIFIED';
  code: string;
  reason?: string;
  diagnostics: {path: string; code: number; line: number; column: number; message: string}[];
  language?: 'NO_NEW_ERRORS' | 'NOT_APPLICABLE';
  contracts?: string;
  evidence?: unknown;
  functionalCorrectness?: 'UNVERIFIED';
  warm?: boolean;
  revision?: number;
  languageMs?: number;
  /** Identifies which diagnostics the current language check could reuse. */
  diagnosticReuse?: 'pending' | 'repeat' | 'alternative' | 'initializer' | 'unchanged-statements';
  /** Early rejection. Count covers only the edited file's syntax or the reported region. */
  diagnosticScope?: 'syntax' | 'region';
  contractMs?: number;
  acceptance?: {
    path: string; contract: string; sourceHash: string; contractHash: string;
    proposalHash: string; baselineWasmHash: string; tests: number; failed: number;
  };
  workerMs?: number;
  count?: number;
  baselineErrors?: number;
  baseVersions?: Record<string, number>;
  proposedVersions?: Record<string, number>;
}

export function parseWorkspacePatch(patch: string, read: (path: string) => string | null): WorkspaceEdit[];
export function readEditText(root: string, path: string): string | null;
export function warmWorkspace(root: string, paths?: readonly string[]): Promise<{
  status: string; code?: string; reason?: string; warm?: boolean; workerMs?: number; baselineErrors?: number;
}>;
export interface CallerLocation { path: string; line: number; column: number }
export interface CallerReport {
  mode?: 'definition' | 'references' | 'affected-tests';
  symbol: string;
  declaration: CallerLocation;
  calls: Array<CallerLocation & { caller: string | null }>;
  total: number;
  files: number;
  truncated: boolean;
  indexed: boolean;
}
/** Trusted host only. Positions are one-based, with UTF-16 columns. */
export function findWorkspaceCallers(input: {
  mode?: CallerReport['mode'] | 'callers';
  workspaceRoot: string; symbol: string; path?: string | null; timeoutMs?: number; signal?: AbortSignal;
}): Promise<
  | { ok: true; status: 'CALLERS'; report: CallerReport; warm: boolean; revision: number;
      baselineErrors: number; workerMs: number; snapshotHash: string }
  | { ok: false; status: 'UNVERIFIED' | 'STALE' | 'PENDING'; code: string; reason: string }
>;
export function closeWorkspace(root: string): Promise<void>;
export function precheckWorkspaceEdits(input: EditCheckInput): Promise<EditCheckResult>;
/** Trusted host only. Callers authorize all targets and supply a synchronous authority recheck. */
export function applyWorkspaceEdits(input: EditCheckInput): Promise<EditCheckResult>;
export function createEditPrecheck(options?: {idleMs?: number; maxWorkers?: number; recoveryMs?: number}): {
  warmWorkspace: typeof warmWorkspace;
  findWorkspaceCallers: typeof findWorkspaceCallers;
  closeWorkspace: typeof closeWorkspace;
  precheckWorkspaceEdits: typeof precheckWorkspaceEdits;
  applyWorkspaceEdits: typeof applyWorkspaceEdits;
};
