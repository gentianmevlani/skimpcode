import type {
  CapabilitySignature,
  CapabilitySignatureDefinition,
  EnvironmentalBindings,
  PermissionScope,
} from '../../capability-resolver/src/index.js';

export declare const EXO_SKILL_SCHEMA = 'islx.exo-skill/v1';
export declare const EXO_SKILL_RECEIPT_SCHEMA = 'islx.exo-skill-receipt/v1';
export declare const REFLEX_RULE_SCHEMA = 'islx.reflex-rule/v1';
export declare const REFLEX_EXECUTION_SCHEMA = 'islx.reflex-execution/v1';
export declare const REFLEX_APPROVAL_SCHEMA = 'islx.reflex-approval-queued/v1';
export declare const ECOSYSTEM_INVENTORY_SCHEMA = 'islx.ecosystem-inventory/v1';
export declare const DEFAULT_PACKAGES_ROOT: string;

export interface WorkspaceFactsCheckResult {
  readonly ok: boolean;
  readonly valid: boolean;
  readonly code: string;
  readonly reason: string | null;
  readonly workspaceRoot: string;
  readonly requirementsLock: {
    readonly path: string;
    readonly present: boolean;
    readonly valid: boolean;
    readonly code: string;
    readonly reason: string | null;
    readonly checkedFiles: number;
    readonly mismatchedFiles: readonly Record<string, unknown>[];
    readonly pinnedBindings: EnvironmentalBindings | null;
  };
  readonly sentinel: Record<string, unknown>;
  readonly liveBindings: EnvironmentalBindings;
  readonly checkedAtMs: number;
  readonly factsDigest: string;
}

export interface ExoSkillStepDefinition {
  readonly stepId?: string;
  readonly id?: string;
  readonly capabilityId?: string | null;
  readonly intent?: string | null;
  readonly run?: ((ctx: Record<string, unknown>) => unknown | Promise<unknown>) | null;
  readonly inputWiring?: Record<string, unknown> | ((ctx: Record<string, unknown>) => Record<string, unknown>) | null;
  readonly inputs?: Record<string, unknown> | ((ctx: Record<string, unknown>) => Record<string, unknown>) | null;
  readonly when?: boolean | Record<string, unknown> | ((ctx: Record<string, unknown>) => boolean) | null;
  readonly branchCondition?: boolean | Record<string, unknown> | ((ctx: Record<string, unknown>) => boolean) | null;
  readonly fallback?: Record<string, unknown> | ((ctx: Record<string, unknown>) => unknown | Promise<unknown>) | null;
  readonly onFailure?: 'abort' | 'continue' | 'fallback';
  readonly optional?: boolean;
  readonly description?: string;
}

export interface ExoSkillDefinition {
  readonly skillId: string;
  readonly version?: string;
  readonly title?: string;
  readonly summary?: string;
  readonly domainFacets?: readonly string[];
  readonly entityTargets?: readonly string[];
  readonly actionVerbs?: readonly string[];
  readonly triggerIntents?: readonly string[];
  readonly excludedConcepts?: readonly string[];
  readonly preconditions?: readonly (string | ((ctx: Record<string, unknown>) => boolean | { ok: boolean; reason?: string }) | { name: string; check: (ctx: Record<string, unknown>) => boolean | { ok: boolean; reason?: string } })[];
  readonly steps: readonly ExoSkillStepDefinition[];
  readonly postconditions?: readonly (string | ((ctx: Record<string, unknown>) => boolean | { ok: boolean; reason?: string }) | { name: string; check: (ctx: Record<string, unknown>) => boolean | { ok: boolean; reason?: string } })[];
  readonly maxPermissionScope?: PermissionScope;
  readonly requiresWorkspaceFacts?: boolean;
  readonly allowDriftOnFactCheck?: boolean;
  readonly typedInputs?: readonly Record<string, unknown>[];
  readonly typedOutputs?: readonly Record<string, unknown>[];
  readonly outputComposer?: ((ctx: Record<string, unknown>) => unknown) | null;
}

export interface NormalizedExoSkill extends Required<Omit<ExoSkillDefinition, 'steps'>> {
  readonly schema: 'islx.exo-skill/v1';
  readonly steps: readonly ExoSkillStepDefinition[];
}

export interface ExoSkillExecutionResult {
  readonly ok: boolean;
  readonly schema?: 'islx.exo-skill-receipt/v1';
  readonly status: string;
  readonly code: string;
  readonly reason: string | null;
  readonly skillId: string;
  readonly version?: string;
  readonly failedStepId?: string;
  readonly workspaceFacts?: WorkspaceFactsCheckResult | null;
  readonly stepOutputs: Readonly<Record<string, unknown>>;
  readonly stepResults: readonly Record<string, unknown>[];
  readonly output: unknown;
  readonly receipts: readonly Record<string, unknown>[];
  readonly tokensUsed: number;
  readonly latencyMs?: number;
  readonly stateEventSeq?: number | null;
  readonly stateEventHash?: string | null;
  readonly executionHash?: string;
}

export interface ExoSkillEngine {
  readonly schema: 'islx.exo-skill/v1';
  registerSkill(rawSkill: ExoSkillDefinition | NormalizedExoSkill, opts?: { readonly registerInResolver?: boolean }): NormalizedExoSkill;
  registerInResolver(target?: unknown): CapabilitySignature[];
  getSkill(skillId: string): NormalizedExoSkill | null;
  listSkills(): readonly NormalizedExoSkill[];
  verifyWorkspaceFacts(opts?: Record<string, unknown>): WorkspaceFactsCheckResult;
  runSkill(
    skillIdOrIntent: string,
    opts?: {
      readonly inputs?: Record<string, unknown>;
      readonly authority?: Record<string, unknown> | null;
      readonly workspaceRoot?: string | null;
      readonly expectedBindings?: EnvironmentalBindings | null;
      readonly liveBindings?: EnvironmentalBindings | null;
      readonly requirementsLockPath?: string | null;
      readonly requireLockFile?: boolean;
      readonly skipWorkspaceFacts?: boolean;
      readonly actor?: string;
      readonly metadata?: Record<string, unknown>;
      readonly nowMs?: number;
    },
  ): Promise<ExoSkillExecutionResult>;
  getHistory(): readonly Record<string, unknown>[];
}

export interface ReflexRuleDefinition {
  readonly reflexId: string;
  readonly title?: string;
  readonly summary?: string;
  readonly enabled?: boolean;
  readonly watchEntityType?: string | readonly string[] | null;
  readonly watchTransitionTypes?: string | readonly string[] | null;
  readonly whenPredicate?: ((event: Record<string, unknown>, entities: readonly Record<string, unknown>[], ctx: Record<string, unknown>) => boolean) | null;
  readonly targetCapabilityOrSkillId: string;
  readonly targetPermissionScope?: PermissionScope | null;
  readonly inputMapper?: ((event: Record<string, unknown>, entities: readonly Record<string, unknown>[], ctx: Record<string, unknown>) => Record<string, unknown>) | null;
  readonly autonomousMaxScope?: PermissionScope;
  readonly cooldownMs?: number;
  readonly maxCascadeDepth?: number;
}

export interface NormalizedReflexRule extends Omit<Required<ReflexRuleDefinition>, 'watchEntityType' | 'watchTransitionTypes'> {
  readonly schema: 'islx.reflex-rule/v1';
  readonly watchEntityType: readonly string[] | null;
  readonly watchTransitionTypes: readonly string[] | null;
}

export interface ReflexRuntime {
  readonly schema: 'islx.reflex-rule/v1';
  registerRule(rawRule: ReflexRuleDefinition | NormalizedReflexRule): NormalizedReflexRule;
  getRule(reflexId: string): NormalizedReflexRule | null;
  listRules(): readonly NormalizedReflexRule[];
  enableReflex(reflexId: string): NormalizedReflexRule | null;
  disableReflex(reflexId: string): NormalizedReflexRule | null;
  toggleReflex(reflexId: string): NormalizedReflexRule | null;
  start(): boolean;
  stop(): boolean;
  isSubscribed(): boolean;
  handleStateEvent(event: Record<string, unknown>, opts?: { readonly nowMs?: number }): Promise<readonly Record<string, unknown>[]>;
  waitForIdle(): Promise<void>;
  listExecutions(): readonly Record<string, unknown>[];
  listSuppressed(): readonly Record<string, unknown>[];
  listPendingApprovals(): readonly Record<string, unknown>[];
  listApprovals(): readonly Record<string, unknown>[];
  approveQueuedReflex(
    approvalId: string,
    opts?: { readonly approvalGrant?: Record<string, unknown> | null; readonly actor?: string },
  ): Promise<Record<string, unknown>>;
}

export interface EcosystemInventoryReport {
  readonly schema: 'islx.ecosystem-inventory/v1';
  readonly ok: boolean;
  readonly partial: boolean;
  readonly loadedAt: string;
  readonly workspaceRoot: string;
  readonly packs: {
    readonly growth: Record<string, unknown>;
    readonly vibecheck: Record<string, unknown>;
    readonly studio3d: Record<string, unknown>;
    readonly exoReflexes: Record<string, unknown>;
  };
  readonly counts: {
    readonly packAbilities: number;
    readonly exoSkills: number;
    readonly totalCapabilities: number;
    readonly reflexes: number;
    readonly enabledReflexes: number;
    readonly loadedPacks: number;
    readonly unavailablePacks: number;
  };
  readonly capabilityIds: readonly string[];
  readonly skillIds: readonly string[];
  readonly reflexIds: readonly string[];
  readonly loadedPacks: readonly string[];
  readonly unavailablePacks: readonly string[];
  readonly inventoryHash: string;
  readonly engines: {
    readonly skillEngine: ExoSkillEngine;
    readonly reflexRuntime: ReflexRuntime;
  };
}

export declare const BUILTIN_EXO_SKILLS: readonly NormalizedExoSkill[];
export declare const BUILTIN_WORKSPACE_REFLEXES: readonly NormalizedReflexRule[];

export declare function verifyWorkspaceFacts(opts?: {
  readonly workspaceRoot?: string;
  readonly authorityEngine?: Record<string, unknown> | null;
  readonly expectedBindings?: EnvironmentalBindings | null;
  readonly liveBindings?: EnvironmentalBindings | null;
  readonly requirementsLockPath?: string | null;
  readonly requireLockFile?: boolean;
  readonly nowMs?: number;
}): WorkspaceFactsCheckResult;

export declare function defineExoSkill(raw: ExoSkillDefinition): NormalizedExoSkill;
export declare function toExoCapabilitySignature(skill: NormalizedExoSkill, engine: ExoSkillEngine): CapabilitySignatureDefinition;
export declare function createExoSkillEngine(options?: {
  readonly sdkRuntime?: Record<string, unknown> | null;
  readonly resolver?: Record<string, unknown> | null;
  readonly stateRuntime?: Record<string, unknown> | null;
  readonly authorityEngine?: Record<string, unknown> | null;
  readonly compoundingEngine?: Record<string, unknown> | null;
  readonly multimodalRuntime?: Record<string, unknown> | null;
  readonly workspaceRoot?: string | null;
  readonly includeBuiltinSkills?: boolean;
  readonly skills?: readonly ExoSkillDefinition[];
  readonly autoRegisterInResolver?: boolean;
}): ExoSkillEngine;

export declare function defineReflexRule(raw: ReflexRuleDefinition): NormalizedReflexRule;
export declare function createReflexRuntime(options?: {
  readonly sdkRuntime?: Record<string, unknown> | null;
  readonly stateRuntime?: Record<string, unknown> | null;
  readonly resolver?: Record<string, unknown> | null;
  readonly authorityEngine?: Record<string, unknown> | null;
  readonly exoSkillEngine?: ExoSkillEngine | null;
  readonly includeBuiltinReflexes?: boolean;
  readonly rules?: readonly ReflexRuleDefinition[];
  readonly autoSubscribe?: boolean;
  readonly nowFn?: () => number;
}): ReflexRuntime;

export declare function resolveFirstPartyPackPaths(packagesRoot?: string): {
  readonly growthManifest: string;
  readonly growthEntry: string;
  readonly vibecheckManifest: string;
  readonly vibecheckEntry: string;
  readonly studio3dManifest: string;
  readonly studio3dEntry: string;
};

export declare function loadFirstPartyEcosystem(
  sdkRuntime: Record<string, unknown>,
  options?: {
    readonly packagesRoot?: string;
    readonly packPaths?: Partial<ReturnType<typeof resolveFirstPartyPackPaths>>;
    readonly growth?: Record<string, unknown>;
    readonly vibecheck?: Record<string, unknown>;
    readonly studio3d?: Record<string, unknown>;
    readonly skills?: Record<string, unknown>;
    readonly reflexes?: Record<string, unknown>;
    readonly autoSubscribe?: boolean;
  },
): Promise<EcosystemInventoryReport>;
