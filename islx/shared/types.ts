/**
 * Shared types across ISLX Engine (CLI/SDK/MCP) and ISLX Living Desktop.
 * Zero Electron or DOM imports — safe in headless Linux/macOS/Windows CI, preload, and renderer.
 */

export type AssuranceTier = 'fast' | 'verified' | 'critical';
export type ReleaseDecision = 'SHIP' | 'REVIEW' | 'NO_SHIP';
export type EpistemicTag =
  | 'PROVEN_DUAL_SMT'
  | 'FALSIFIED_SMT'
  | 'BOUNDED_WORLD'
  | 'STATIC_DETERMINISTIC'
  | 'OBSERVED_RUNTIME'
  | 'INFERRED_CANDIDATE'
  | 'UNKNOWN_SMT'
  | 'SOLVER_UNAVAILABLE'
  | 'UNSUPPORTED';

export type FactProvenance = 'confirmed' | 'inferred' | 'approved';

export interface SourceCitation {
  readonly file: string;
  readonly line?: number;
}

export interface ProvenancedFact<T> {
  readonly value: T;
  readonly provenance: FactProvenance;
  readonly authorized: boolean;
  readonly citations: readonly SourceCitation[];
}

export interface IntegrityFinding {
  readonly ruleId: string;
  readonly engine: string;
  readonly severity: 'critical' | 'high' | 'medium' | 'low';
  readonly blocking: boolean;
  readonly file: string;
  readonly line: number;
  readonly message: string;
  readonly fingerprint: string;
}

export interface AbsorbedModuleCandidate {
  readonly sourceFile: string;
  readonly language: string;
  readonly archetype: string;
  readonly domainName: string;
  readonly provenance: 'inferred' | 'approved';
  readonly authorized: boolean;
  readonly staticDefects: readonly { readonly code: string; readonly message: string; readonly line?: number }[];
  readonly silentAssumptions: readonly { readonly category: string; readonly description: string }[];
  readonly unresolvedHazards: readonly {
    readonly id: string;
    readonly title: string;
    readonly options: readonly string[];
    readonly recommended?: string;
  }[];
  readonly islxDraft: string;
  readonly graphHash: string | null;
}

export interface RepoOnboardingReport {
  readonly schema: 'islx.repo-onboarding.v1';
  readonly repoRoot: string;
  readonly repoName: string;
  readonly headCommit: string | null;
  readonly branch: string | null;
  readonly workingTreeUnchanged: boolean;
  readonly dirtyFilesCount: number;
  readonly architecture: {
    readonly language: ProvenancedFact<string>;
    readonly packageManager: ProvenancedFact<string>;
    readonly framework: ProvenancedFact<string> | null;
    readonly testRunner: ProvenancedFact<string> | null;
    readonly islSpecsFound: readonly string[];
  };
  readonly graphSummary: {
    readonly files: number;
    readonly symbols: number;
    readonly edges: number;
  };
  readonly findings: {
    readonly total: number;
    readonly blockingCount: number;
    readonly highSeverityCount: number;
    readonly items: readonly IntegrityFinding[];
    readonly notScannedCount: number;
  };
  readonly candidateRequirements: readonly AbsorbedModuleCandidate[];
  readonly recommendedNextAction: {
    readonly kind: 'fix-blocking-defect' | 'resolve-hazard' | 'lock-baseline-spec' | 'add-test-harness';
    readonly title: string;
    readonly rationale: string;
    readonly targetFile?: string;
    readonly suggestedPrompt: string;
  };
  readonly timingsMs: {
    readonly gitSnapshot: number;
    readonly codeGraph: number;
    readonly integrityScan: number;
    readonly candidateAbsorb: number;
    readonly total: number;
  };
  readonly observedAt: string;
}

export interface ObligationOutcome {
  readonly id: string;
  readonly title: string;
  readonly epistemic: EpistemicTag;
  readonly passed: boolean;
  readonly detail: string;
}

export interface GateEvaluation {
  readonly schema: 'islx.gate-evaluation.v1';
  readonly tier: AssuranceTier;
  readonly decision: ReleaseDecision;
  readonly repoRoot: string;
  readonly headCommit: string | null;
  readonly treeFingerprint: string;
  readonly specFile: string | null;
  readonly graphHash: string | null;
  readonly ownerApproved: boolean;
  readonly sandboxKind: 'macos-seatbelt' | 'linux-docker' | 'unsandboxed-opt-in' | 'static-only';
  readonly obligations: readonly ObligationOutcome[];
  readonly blockers: readonly string[];
  readonly reviewReasons: readonly string[];
  readonly limits: readonly string[];
  readonly lensMarkdown: string | null;
  readonly evaluatedAt: string;
  readonly elapsedMs: number;
}

export interface SealedReceipt {
  readonly schema: 'islx.receipt.v2';
  readonly receiptId: string;
  readonly payload: GateEvaluation;
  readonly bodySha256: string;
  readonly dsse: {
    readonly payloadType: 'application/vnd.islx.gate-evaluation.v1+json';
    readonly payloadBase64: string;
    readonly signatures: readonly {
      readonly keyid: string;
      readonly publicKeyBase64: string;
      readonly sigBase64: string;
    }[];
  };
  readonly chain: {
    readonly seq: number;
    readonly prevHash: string;
    readonly entryHash: string;
  };
}

/* ---------------- Living Desktop & Permanent Forge Surface Types ---------------- */

export type SurfaceComponentKind =
  | 'cortex-briefing'
  | 'active-agents'
  | 'repo-assurance'
  | 'verification-matrix'
  | 'forge-library'
  | 'token-economics'
  | 'dev-hygiene'
  | 'spec-decisions'
  | 'lens-diff'
  | 'markdown-note';

export type DataPortId =
  | 'cortex.overview'
  | 'agents.live'
  | 'repo.onboarding'
  | 'gate.latest'
  | 'forge.catalog'
  | 'economics.ledger'
  | 'hygiene.storage'
  | 'notes.local';

export type SurfaceScale = 'notch' | 'widget' | 'panel' | 'studio';

export interface SurfaceWidgetSpec {
  readonly id: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly kind: SurfaceComponentKind;
  readonly dataPort: DataPortId;
  readonly refreshSeconds: number;
  readonly defaultSize: { readonly w: number; readonly h: number };
  readonly readOnly: boolean;
  readonly volitionAction?: string;
  readonly config?: Readonly<Record<string, string | number | boolean>>;
}

export interface ForgedSurfaceEnvelope {
  readonly schema: 'islx-surface/v1';
  readonly id: string;
  readonly version: string;
  readonly title: string;
  readonly promptOrigin: string;
  readonly createdAt: string;
  readonly widget: SurfaceWidgetSpec;
  readonly permissions: {
    readonly readPorts: readonly DataPortId[];
    readonly mutatingActions: readonly string[];
    readonly networkAllowed: false;
    readonly scriptEvalAllowed: false;
  };
  readonly verification: {
    readonly registryValidated: boolean;
    readonly volitionChecked: boolean;
    readonly runtimeTokens: 0;
  };
  readonly envelopeSha256: string;
  readonly signatureBase64: string;
  readonly signerPublicKeyBase64: string;
}

export interface WidgetPlacement {
  readonly instanceId: string;
  readonly widgetId: string;
  readonly forgedSurfaceId?: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly pinned: boolean;
  readonly minimized?: boolean;
}

export type SpaceTheme = 'obsidian' | 'blueprint' | 'atelier' | 'paper';

export interface DesktopSpace {
  readonly id: string;
  readonly name: string;
  readonly tagline: string;
  readonly theme: SpaceTheme;
  readonly defaultTier: AssuranceTier;
  readonly placements: readonly WidgetPlacement[];
}

export type DesktopPresentationMode = 'living' | 'studio' | 'passthrough';

export type StudioDomain = 'overview' | 'build' | 'verify' | 'forge' | 'projects';

export interface LivingEnvironmentSnapshot {
  readonly observedAt: string;
  readonly activeSpaceId: string;
  readonly spaces: readonly DesktopSpace[];
  readonly mode: DesktopPresentationMode;
  readonly cortex: {
    readonly attentionCount: number;
    readonly items: readonly {
      readonly id: string;
      readonly title: string;
      readonly detail: string;
      readonly severity: 'info' | 'warn' | 'critical';
      readonly provenance: string;
    }[];
  };
  readonly agents: {
    readonly activeCount: number;
    readonly sessions: readonly {
      readonly id: string;
      readonly provider: string;
      readonly status: 'active' | 'recent' | 'idle';
      readonly cwd: string | null;
      readonly branch: string | null;
      readonly lastActivity: string;
    }[];
  };
  readonly verification: {
    readonly satisfiedCount: number;
    readonly totalCount: number;
    readonly reviewCount: number;
    readonly latestDecision: ReleaseDecision;
    readonly latestReceiptId: string | null;
  };
  readonly system: {
    readonly freeBytes: number | null;
    readonly totalBytes: number | null;
    readonly reclaimableBytes: number;
    readonly worktreeCount: number;
    readonly repoCount: number;
    readonly healthy: boolean;
  };
  readonly forge: {
    readonly totalCapabilities: number;
    readonly forgedSurfaces: readonly ForgedSurfaceEnvelope[];
    readonly builtInCapabilities: readonly {
      readonly id: string;
      readonly title: string;
      readonly kind: 'islxpkg' | 'repo-ability' | 'jability' | 'surface';
      readonly platform: 'cross-platform' | 'darwin';
      readonly summary: string;
      readonly runtimeTokens: 0;
    }[];
  };
  readonly economics: {
    readonly forgeZeroTokenRuns: number;
    readonly receiptCount: number;
    readonly measuredGateAvgMs: number | null;
  };
  readonly primaryRepo: RepoOnboardingReport | null;
  readonly latestGate: GateEvaluation | null;
  readonly receipts: readonly SealedReceipt[];
  readonly orchestration?: {
    readonly runtimes: readonly ConnectedAgentRuntime[];
    readonly tasks: readonly WorktreeTaskRecord[];
  };
  readonly collectiveBriefing?: CollectiveMorningBriefing;
}

/* ---------------- Structural Decision Cards & 0-Token Multi-Target Codegen ---------------- */

export type CodegenTarget = 'typescript' | 'python' | 'rust' | 'wasm' | 'evm';

export interface DecisionCard {
  readonly id: string;
  readonly title: string;
  readonly reason: string;
  readonly options: readonly string[];
  readonly affectedBehaviors: readonly string[];
  readonly selectedChoice: string | null;
  readonly approvalStatus:
    | 'unresolved'
    | 'fixture-only'
    | 'owner-signed'
    | 'signature-replay-rejected'
    | 'invalid-signature';
  readonly approvedBy: string | null;
  readonly signedPayloadHash: string | null;
  readonly signatureError: string | null;
}

export interface DecisionInspectionReport {
  readonly ok: boolean;
  readonly domain: string;
  readonly version: string;
  readonly revision: number;
  readonly intentHash: string | null;
  readonly graphHash: string | null;
  readonly hasExecutableIr: boolean;
  readonly provenance: 'inferred' | 'approved';
  readonly authorized: boolean;
  readonly allResolved: boolean;
  readonly allOwnerSigned: boolean;
  readonly cards: readonly DecisionCard[];
  readonly errors: readonly string[];
}

export interface CompiledTargetArtifact {
  readonly target: CodegenTarget;
  readonly ok: boolean;
  readonly fileName: string;
  readonly sha256: string | null;
  readonly byteLength: number;
  readonly preview: string;
  readonly wasmValid?: boolean;
  readonly erc7201BaseSlot?: string;
  readonly runtimeTokens: 0;
  readonly compileMs: number;
  readonly errors: readonly string[];
}

export interface MultiTargetBuildReport {
  readonly ok: boolean;
  readonly domain: string;
  readonly graphHash: string | null;
  readonly decisionsHash: string | null;
  readonly allOwnerSigned: boolean;
  readonly runtimeTokens: 0;
  readonly targets: readonly CompiledTargetArtifact[];
  readonly errors: readonly string[];
}

/* ---------------- Isolated Worktree Agent Orchestration & Volition Rollback ---------------- */

export interface ConnectedAgentRuntime {
  readonly id: string;
  readonly name: string;
  readonly installed: boolean;
  readonly governance: 'mediated' | 'sandboxed';
  readonly detail: string;
}

export interface WorktreeTaskRecord {
  readonly taskId: string;
  readonly title: string;
  readonly agentId: string;
  readonly repoRoot: string;
  readonly baseCommit: string;
  readonly baseBranch: string | null;
  readonly worktreePath: string;
  readonly branch: string;
  readonly taskCommit: string | null;
  readonly appliedCommit: string | null;
  readonly rolledBackCommit: string | null;
  readonly status: 'staged' | 'blocked' | 'applied' | 'rolled-back';
  readonly patchSha256: string;
  readonly changedFiles: readonly { readonly path: string; readonly status: string }[];
  readonly volition: {
    readonly contractHash: string | null;
    readonly deniedCount: number;
    readonly proposedTestsCount: number;
    readonly violations: readonly { readonly code: string; readonly target: string; readonly reason: string }[];
    readonly journalValid: boolean;
  };
  readonly gateDecision: ReleaseDecision;
  readonly receiptId: string;
  readonly createdAt: string;
}

/* ---------------- Standalone ISLX Enterprise Control Plane ---------------- */

export type EnterpriseRole =
  | 'org_owner'
  | 'security_approver'
  | 'architect'
  | 'developer'
  | 'ci_bot'
  | 'auditor';

export type CommercialTier = 'free' | 'pro' | 'team' | 'enterprise';

export interface OrgAssurancePolicy {
  readonly orgId: string;
  readonly repoSlug: string;
  readonly defaultTier: AssuranceTier;
  readonly criticalPathPrefixes: readonly string[];
  readonly requireOwnerSignedDecisions: boolean;
  readonly allowReviewWaivers: boolean;
  readonly maxWaiverDays: number;
}

/* ---------------- Deep Jargonaut ↔ ISLX Pairings (Pairings 1–6) ---------------- */

export interface CleanRoomTaskOracleReport {
  readonly ok: boolean;
  readonly repoRoot: string;
  readonly targetFile: string;
  readonly routesCount: number;
  readonly ormModelsCount: number;
  readonly symbolsCount: number;
  readonly silentAssumptions: readonly { readonly category: string; readonly description: string }[];
  readonly decisionCards: readonly DecisionCard[];
  readonly declarativeOnly: true;
  readonly implementationOmitted: true;
  readonly cleanRoomGraphHash: string | null;
  readonly cleanRoomIslx: string;
  readonly requirementsEvaluatedBefore: 0;
  readonly requirementsEvaluatedAfter: number;
  readonly smtStatus: SoundSmtStatusSummary;
}

export interface SoundSmtStatusSummary {
  readonly status: 'PROVEN_DUAL_SMT' | 'FALSIFIED_SMT' | 'UNKNOWN_SMT' | 'SOLVER_UNAVAILABLE';
  readonly provenCount: number;
  readonly falsifiedCount: number;
  readonly unknownCount: number;
}

export interface ForgedComposableAbilityReport {
  readonly ok: boolean;
  readonly abilityId: string;
  readonly version: string;
  readonly verdict: ReleaseDecision;
  readonly outDir: string | null;
  readonly packageSha256: string;
  readonly graphHash: string;
  readonly permissionsHash: string;
  readonly derivedSeatbelt: {
    readonly allowNetwork: boolean;
    readonly allowLiveFilesystemWrite: boolean;
    readonly volitionStagedPrimitives: readonly string[];
  };
  readonly challengerKillRate: string | number;
  readonly smtStatus: string;
  readonly linkedCapabilities: readonly string[];
  readonly zeroTokenExecMs: number;
  readonly zeroTokenSampleOutput: Record<string, unknown> | null;
}

export interface StdioEffectInterceptionReport {
  readonly ok: boolean;
  readonly protocol: 'islx-stdio/v1';
  readonly sandboxKind: 'macos-seatbelt' | 'host-confined';
  readonly method: string;
  readonly interceptedEffects: readonly {
    readonly effectId: number;
    readonly effect: string;
    readonly target: string;
    readonly volitionDecision: 'GRANTED' | 'DENIED';
    readonly code: string;
  }[];
  readonly transactionPhase: 'published-atomic' | 'rolled-back-atomic' | 'denied-no-mutation';
  readonly publishedFiles: readonly string[];
  readonly recoveryCheckpointId: string | null;
  readonly kernelResult: unknown;
}

export interface OracleScreeningReport {
  readonly eligibleForOwnerReview: boolean;
  readonly verdict: 'APPROVED_ORACLE_CANDIDATE' | 'REJECTED_BY_CHALLENGER' | 'SAFETY_AXIOM_VIOLATION';
  readonly llmTokensUsed: 0;
  readonly challengerPassed: boolean;
  readonly vacuousAllDetected: boolean;
  readonly loopholesCount: number;
  readonly safetyAxiomViolations: readonly string[];
  readonly reasons: readonly string[];
}

export interface WitnessReplayReport {
  readonly capsuleId: string;
  readonly capsulePath: string | null;
  readonly domain: string;
  readonly seed: number;
  readonly bugCaught: boolean;
  readonly replayMatched: boolean;
  readonly replayMs: number;
  readonly violations: readonly string[];
  readonly repairPrompt: string;
}

export interface BehavioralDiffApprovalDigest {
  readonly riskClassification:
    | 'implementation-only'
    | 'approved-policy-change'
    | 'unapproved-normative-drift'
    | 'safety-axiom-violation';
  readonly isImplementationOnlyReplacement: boolean;
  readonly requiresHumanReapproval: boolean;
  readonly certificationStatement: string;
  readonly beforeGraphHash: string;
  readonly afterGraphHash: string;
  readonly normativeRulesModifiedCount: number;
  readonly semanticChangesCount: number;
}

/* ---------------- Closed-Loop 6-Pairing Mission & Phase 7 Benchmarks ---------------- */

export interface ClosedLoopAttemptTrace {
  readonly attempt: number;
  readonly phase: 'initial-candidate' | 'witness-guided-repair';
  readonly proposedOracleVerdict: OracleScreeningReport['verdict'];
  readonly worldPassed: boolean;
  readonly witnessCapsuleId: string | null;
  readonly witnessReplayMs: number | null;
  readonly violations: readonly string[];
}

export interface ClosedLoopMissionReport {
  readonly schema: 'islx.closed-loop-mission.v1';
  readonly missionId: string;
  readonly ok: boolean;
  readonly finalDecision: ReleaseDecision;
  readonly cortexSwiftActive: boolean;
  readonly requirementsEvaluatedBefore: 0;
  readonly requirementsEvaluatedAfter: number;
  readonly cleanRoomGraphHash: string;
  readonly attempts: readonly ClosedLoopAttemptTrace[];
  readonly worktreeTaskId: string;
  readonly behavioralDiff: BehavioralDiffApprovalDigest;
  readonly graduatedAbilityId: string | null;
  readonly receiptId: string;
  readonly elapsedMs: number;
}

export interface Phase7BenchmarkWorkloadResult {
  readonly id: string;
  readonly name: string;
  readonly passed: boolean;
  readonly measuredMs: number;
  readonly metrics: Readonly<Record<string, string | number | boolean>>;
}

export interface Phase7BenchmarkSuiteReport {
  readonly schema: 'islx.phase7-benchmark.v1';
  readonly executedAt: string;
  readonly allPassed: boolean;
  readonly totalWorkloads: number;
  readonly passedWorkloads: number;
  readonly totalElapsedMs: number;
  readonly workloads: readonly Phase7BenchmarkWorkloadResult[];
  readonly honestScopeNote: string;
}

/* ---------------- ISLX Autonomous Collective (Roles, L0–L5 Autonomy, Packages & Briefing) ---------------- */

export type CollectiveRoleId =
  | 'cortex'
  | 'architect'
  | 'challenger'
  | 'forge'
  | 'volition'
  | 'guardian'
  | 'sentinel'
  | 'morph';

export type AutonomyLevel =
  | 'L0_OBSERVE'
  | 'L1_RECOMMEND'
  | 'L2_REHEARSE'
  | 'L3_OPERATE'
  | 'L4_MANAGE'
  | 'L5_COORDINATE';

export interface CollectiveEvent {
  readonly eventId: string;
  readonly timestamp: string;
  readonly kind:
    | 'REGRESSION_DETECTED'
    | 'ORACLE_PREPARED'
    | 'CANDIDATE_SUBMITTED'
    | 'CHALLENGER_REJECTED'
    | 'CANDIDATE_VERIFIED'
    | 'GUARDIAN_CLEARED'
    | 'GUARDIAN_BLOCKED'
    | 'VOLITION_STAGED'
    | 'AWAITING_OWNER_AUTHORIZATION'
    | 'OWNER_AUTHORIZED_MERGE'
    | 'FORGE_CANDIDATE_PROPOSED'
    | 'FORGE_CAPABILITY_PROMOTED'
    | 'SENTINEL_STATE_VERIFIED'
    | 'ASSUMPTION_DRIFT_DETECTED'
    | 'BRIEFING_UPDATED';
  readonly emittedBy: CollectiveRoleId;
  readonly autonomyLevel: AutonomyLevel;
  readonly deterministic: boolean;
  readonly llmTokensUsed: number;
  readonly summary: string;
  readonly detail?: Readonly<Record<string, unknown>>;
}

export interface PortableAgentPackage {
  readonly schema: 'islx.agent-package.v1';
  readonly id: string;
  readonly version: string;
  readonly name: string;
  readonly objective: string;
  readonly role: CollectiveRoleId;
  readonly autonomyLevel: AutonomyLevel;
  readonly createdAt: string;
  readonly constitutionDigest: string;
  readonly constitutionOrgId: string;
  readonly allowedDataPorts: readonly DataPortId[];
  readonly allowedEffects: readonly string[];
  readonly verifiedCapabilityIds: readonly string[];
  readonly limits: {
    readonly maxSpendUsdPerTask: number;
    readonly maxTokensPerTask: number;
  };
  readonly monitoringTriggers: readonly string[];
  readonly escalationRules: readonly string[];
  readonly verificationPolicy: {
    readonly minTier: 'verified' | 'critical';
    readonly requireChallenger: true;
    readonly requireGuardianFirewall: true;
    readonly forbidSelfEscalation: true;
    readonly forbidUnverifiedSelfPromotion: true;
  };
  readonly dashboardWidget: SurfaceWidgetSpec;
  readonly packageSha256: string;
  readonly signatureBase64: string;
  readonly signerPublicKeyBase64: string;
}

export interface CollectivePendingApproval {
  readonly approvalId: string;
  readonly missionId: string;
  readonly kind: 'worktree-merge' | 'forge-promotion';
  readonly status: 'awaiting-owner' | 'approved' | 'rejected';
  readonly title: string;
  readonly summary: string;
  readonly worktreeTaskId?: string;
  readonly capabilityId?: string;
  readonly receiptId?: string;
  readonly behavioralRisk?: BehavioralDiffApprovalDigest['riskClassification'];
  readonly createdAt: string;
  readonly resolvedAt: string | null;
  readonly resolvedBy: string | null;
}

export interface CollectiveMissionAttempt {
  readonly attempt: number;
  readonly submittedBy: 'architect';
  readonly candidateSummary: string;
  readonly llmTokensUsed: number;
  readonly challengerPassed: boolean;
  readonly challengerVerdict: 'APPROVED' | 'CHALLENGER_REJECTED';
  readonly failingAssertions: readonly string[];
  readonly oracleVerdict: OracleScreeningReport['verdict'];
}

export interface CollectiveMissionReport {
  readonly schema: 'islx.collective-mission.v1';
  readonly missionId: string;
  readonly repoRoot: string;
  readonly targetFile: string;
  readonly ok: boolean;
  readonly status: 'awaiting-owner-authorization' | 'merged-owner-approved' | 'blocked';
  readonly rolesParticipated: readonly CollectiveRoleId[];
  readonly deterministicEventsCount: number;
  readonly llmWokenEventsCount: number;
  readonly totalLlmTokensUsed: number;
  readonly regressionDetected: {
    readonly title: string;
    readonly file: string;
    readonly evidence: string;
  };
  readonly requirementsEvaluatedAfter: number;
  readonly attempts: readonly CollectiveMissionAttempt[];
  readonly guardianVerdict: {
    readonly allowed: boolean;
    readonly code: string;
    readonly behavioralRisk: BehavioralDiffApprovalDigest['riskClassification'];
    readonly twinRollbackSymmetric: boolean;
    readonly sentinelStatus: 'VALID' | 'INVALIDATED' | 'QUORUM_INSUFFICIENT';
  };
  readonly volitionWorktreeTaskId: string | null;
  readonly mergeApprovalId: string | null;
  readonly forgeCandidate: {
    readonly candidateId: string;
    readonly capabilityId: string;
    readonly status: 'candidate-awaiting-owner-promotion' | 'promoted-0-token';
    readonly approvalId: string;
    readonly zeroTokenExecMs: number | null;
  } | null;
  readonly receiptId: string | null;
  readonly events: readonly CollectiveEvent[];
  readonly elapsedMs: number;
}

export interface CollectiveMorningBriefing {
  readonly schema: 'islx.morning-briefing.v1';
  readonly generatedAt: string;
  readonly completedObjectivesCount: number;
  readonly regressionsPreventedCount: number;
  readonly verifiedCapabilitiesProposedCount: number;
  readonly verifiedCapabilitiesPromotedCount: number;
  readonly awaitingOwnerApprovalCount: number;
  readonly idleLlmTokensUsed: 0;
  readonly totalMissionLlmTokensUsed: number;
  readonly pendingApprovals: readonly CollectivePendingApproval[];
  readonly recentMissions: readonly {
    readonly missionId: string;
    readonly status: CollectiveMissionReport['status'];
    readonly regressionTitle: string;
    readonly attemptsCount: number;
    readonly rolesCount: number;
    readonly elapsedMs: number;
  }[];
  readonly installedAgentPackagesCount: number;
}

export interface DarwinShadowCapability {
  readonly id: string;
  readonly signature: string;
  readonly family: string;
  readonly state: 'ACTIVE' | 'PROBATIONARY' | 'ARCHIVED' | 'REDUNDANT' | 'INVALIDATED';
  readonly sourceRepo: string;
  readonly acquiredAtExp: number;
  readonly reuseCount: number;
  readonly crossRepoReuseCount: number;
  readonly watchedAxes: readonly string[];
}

export interface DarwinShadowInvalidation {
  readonly recordedAt: string;
  readonly label: string;
  readonly skillSig: string;
  readonly invalidatedAxis: string;
  readonly reason: string;
  readonly permanent: boolean;
}

export interface DarwinShadowPreview {
  readonly previewId: string;
  readonly timestamp: string;
  readonly filePath: string;
  readonly writtenToDisk: false;
  readonly autonomousProductionChangesAuthorized: false;
  readonly status: 'VERIFIED';
  readonly tier: 'PROVEN_DUAL_SMT' | 'PINNED_PROBES' | 'MODULE_PROBES';
  readonly route: 'algebra' | 'learned' | 'composed' | 'history' | 'module';
  readonly changes?: readonly {
    readonly path: string;
    readonly line: number;
    readonly column: number;
    readonly start: number;
    readonly end: number;
    readonly before: string;
    readonly after: string;
    readonly sourceHash: string;
    readonly proposalHash: string;
  }[];
  readonly patch?: string;
  readonly moduleCount?: number;
  readonly necessaryFiles?: number;
  readonly beforeExpression: string;
  readonly afterExpression: string;
  readonly attempts: number;
  readonly depth: number;
  readonly tests: number;
  readonly failedBefore: number;
  readonly parityTests: number;
  readonly witness: { args: unknown[]; actual: unknown; expected: unknown; file?: string; exportName?: string; threw?: boolean };
}

export type StdlibPreview = {
  code: 'PREVIEW' | 'NO_MANIFEST' | 'ALREADY_PASSING';
  pack: string;
  patch: string;
  states?: number;
  failures?: number;
  images: string[];
  writtenToDisk: false;
};
export interface DarwinShadowBridge {
  previewVerifiedStdlib?(project: string): Promise<StdlibPreview>;
  darwinShadowState(project: string): Promise<DarwinShadowState>;
  darwinShadowSetEnabled(enabled: boolean, project: string): Promise<DarwinShadowState>;
  darwinShadowSetEnforced(enabled: boolean, project: string): Promise<DarwinShadowState>;
  darwinShadowPreview(input: { filePath: string }, project: string): Promise<
    { ok: true; state: DarwinShadowState; preview: DarwinShadowPreview } |
    { ok: false; state: DarwinShadowState; code: string; witness?: { args: unknown[]; outputs?: unknown[] } }
  >;
}

export interface DarwinShadowState {
  readonly schema: 'skimpcode.darwin-shadow-state/v1';
  readonly experimental: true;
  readonly enabled: boolean;
  readonly autonomousProductionChangesAuthorized: false;
  readonly authorityNotice: string;
  readonly sourceEvidence: string;
  readonly counts: {
    readonly active: number;
    readonly archived: number;
    readonly invalidated: number;
    readonly activeGuards: number;
    readonly localGuards: number;
    readonly pendingGuards: number;
    readonly revokedGuards: number;
    readonly invalidGuards: number;
    readonly revokedSigners: number;
    readonly totalRetained: number;
  };
  readonly reuseCounts: {
    readonly totalReuses: number;
    readonly history: number;
    readonly composed: number;
    readonly crossRepoReuses: number;
    readonly archiveRecoveries: number;
  };
  readonly acquiredCapabilities: readonly DarwinShadowCapability[];
  readonly verifiedSavings: {
    readonly symbolicRepairs: number;
    readonly llmCallsAvoided: number;
    readonly tokensSaved: number;
    readonly tokenReductionPct: number;
    readonly wallMsSaved: number;
    readonly archiveRecoveries: number;
  };
  readonly confidenceBoundaries: {
    readonly verifiedEvaluations: number;
    readonly observedSilentIncorrect: number;
    readonly clopperPearson95UpperFailureRatePct: number;
    readonly disclaimer: string;
  };
  readonly knowledgeInvalidations: readonly DarwinShadowInvalidation[];
  readonly recentShadowPreviews: readonly Pick<DarwinShadowPreview, 'previewId' | 'timestamp' | 'filePath' | 'route' | 'tier'>[];
  readonly verifiedPreviews: number;
  readonly enforced: boolean;
  readonly ratchet: { blocked: number; targets: readonly string[] };
  readonly rollingTelemetry: { abstainAmbiguousWitnesses: { count: number } };
}
