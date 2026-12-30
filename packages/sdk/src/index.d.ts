import type {
  CapabilityResolutionEngine,
  CapabilitySignature,
  CapabilitySignatureDefinition,
  EnvironmentalBindings,
  PermissionScope,
  ResolutionDecision,
  ResolutionResult,
  ResolveRequest,
} from '../../capability-resolver/src/index.js';
import type {
  EcosystemInventoryReport,
  ExoSkillDefinition,
  ExoSkillEngine,
  ExoSkillExecutionResult,
  NormalizedExoSkill,
  NormalizedReflexRule,
  ReflexRuleDefinition,
  ReflexRuntime,
  WorkspaceFactsCheckResult,
} from '../../exo-reflexes/src/index.js';

export declare const ISLX_SDK_API_VERSION = '1.0.0';
export declare const EXECUTION_RECEIPT_SCHEMA = 'islx.execution-receipt/v1';
export declare const COMPOUNDING_EVENT_SCHEMA = 'islx.compounding-event/v1';
export declare const COMPOUNDING_SCORECARD_SCHEMA = 'islx.compounding-scorecard/v1';
export declare const COMMONS_CAPABILITY_SCHEMA = 'islx.commons-capability/v1';
export declare const KEY_ROTATION_CERT_SCHEMA = 'islx.key-rotation/v1';
export declare const MAX_SCORECARD_BUNDLE_BYTES: number;
export declare const MAX_COMMONS_ENVELOPE_BYTES: number;
export declare const DEFAULT_ENVELOPE_TTL_MS: number;
export declare const MAX_CLOCK_SKEW_MS: number;

export type SubsystemBindingStatus =
  | 'bound-package'
  | 'injected'
  | 'standalone-fallback'
  | 'unavailable';

export interface SigningKeyPair {
  readonly publicKey: unknown;
  readonly privateKey: unknown;
  readonly publicKeyPem?: string;
  readonly keyId?: string;
}

export interface AuthorityContext {
  readonly scope?: PermissionScope;
  readonly maxScope?: PermissionScope;
  readonly allowedScopes?: readonly PermissionScope[];
  readonly actor?: string;
  readonly approvalGrant?: Record<string, unknown> | null;
  readonly ledgerDir?: string | null;
  readonly trustedPublicKeys?: readonly string[];
  readonly allowedDomains?: readonly string[] | null;
  readonly protectedGlobs?: readonly string[] | null;
  readonly sentinelBindings?: EnvironmentalBindings | null;
}

export interface ProviderFallbackResult {
  readonly output: unknown;
  readonly tokensUsed?: number;
  readonly modelId?: string;
  readonly candidateJs?: string;
  readonly normativeContract?: string | Record<string, unknown>;
  readonly capabilityId?: string;
  readonly title?: string;
  readonly expectedHorizonRuns?: number;
  readonly allowAssumedInputs?: boolean;
}

export type ProviderAdapterFn = (context: {
  readonly intent: string;
  readonly capabilityId: string | null;
  readonly inputs: Readonly<Record<string, unknown>> | null;
  readonly expectedOutput: Readonly<Record<string, unknown>> | null;
  readonly domain: string | null;
  readonly catalog?: readonly Record<string, unknown>[];
  readonly decision: ResolutionDecision;
  readonly code?: string;
  readonly invalidatedDiagnostics?: unknown;
  readonly fallbackModel: string | null;
}) => unknown | ProviderFallbackResult | Promise<unknown | ProviderFallbackResult>;

export type ProvidersConfig =
  | ProviderAdapterFn
  | {
      readonly invokeModel?: ProviderAdapterFn;
      readonly default?: ProviderAdapterFn;
      readonly vlmInterpret?: (...args: unknown[]) => unknown;
      readonly [modelName: string]: unknown;
    };

export interface CreateIslxRuntimeOptions {
  readonly workspaceRoot?: string;
  readonly stateDir?: string | null;
  readonly snapshotEvery?: number;
  readonly signingKeyPair?: SigningKeyPair | null;
  readonly providers?: ProvidersConfig | null;
  readonly authority?: AuthorityContext | null;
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
  readonly resolver?: CapabilityResolutionEngine;
  readonly stateRuntime?: Record<string, unknown>;
  readonly authorityEngine?: Record<string, unknown>;
  readonly compoundingEngine?: Record<string, unknown>;
  readonly multimodalRuntime?: Record<string, unknown>;
  readonly exoReflexesModule?: Record<string, unknown>;
  readonly skillEngine?: ExoSkillEngine;
  readonly reflexRuntime?: ReflexRuntime;
  readonly loadEcosystem?: boolean;
  readonly ecosystem?: boolean | Record<string, unknown>;
  readonly ecosystemOptions?: Record<string, unknown>;
  readonly vlmInterpretFn?: ((...args: unknown[]) => unknown) | null;
}

export interface ExecutionMetrics {
  readonly latencyMs: number;
  readonly tokensUsed: number;
  readonly fabricatedTokens: false;
  readonly isCrossWorkspaceTransfer?: boolean;
  readonly modelInvoked: boolean;
  readonly modelId: string | null;
  readonly deterministic: boolean;
}

export interface ExecutionReceipt {
  readonly schema: 'islx.execution-receipt/v1';
  readonly apiVersion: '1.0.0';
  readonly receiptId: string;
  readonly issuedAt: string;
  readonly core: Readonly<Record<string, unknown>>;
  readonly coreSha256: string;
  readonly signer: {
    readonly algorithm: 'Ed25519';
    readonly keyId: string;
    readonly publicKeyPem: string;
  };
  readonly signatureBase64: string;
}

export interface ReceiptVerificationResult {
  readonly valid: boolean;
  readonly code: string;
  readonly reason: string | null;
  readonly coreSha256: string | null;
  readonly keyId: string | null;
}

export interface ExecuteRequest {
  readonly intent?: string;
  readonly capabilityId?: string | null;
  readonly versionRange?: string;
  readonly inputs?: Readonly<Record<string, unknown>> | null;
  readonly expectedOutput?: Readonly<Record<string, unknown>> | null;
  readonly authority?: AuthorityContext | null;
  readonly domain?: string | null;
  readonly fallbackModel?: string | false | ProviderAdapterFn;
  readonly crystallize?: boolean;
  readonly candidateJs?: string | null;
  readonly normativeContract?: string | Record<string, unknown> | null;
  readonly actor?: string | null;
  readonly nowMs?: number;
  readonly targetEntity?: readonly [string, string] | null;
}

export interface ExecuteResult {
  readonly ok: boolean;
  readonly status: string;
  readonly decision: ResolutionDecision;
  readonly code: string;
  readonly reason: string | null;
  readonly capability: CapabilitySignature | null;
  readonly output: unknown;
  readonly stepOutputs: Readonly<Record<string, unknown>> | null;
  readonly receipt: ExecutionReceipt;
  readonly metrics: ExecutionMetrics;
}

export interface CapabilitySummary {
  readonly capabilityId: string;
  readonly key: string;
  readonly version: string;
  readonly versions?: readonly string[];
  readonly title: string;
  readonly executionMode: string;
  readonly permissionScope: PermissionScope;
  readonly status: string;
  readonly assuranceTier: string;
}

export declare class IslxRuntime {
  readonly apiVersion: '1.0.0';
  readonly sdkVersion: string;
  readonly workspaceRoot: string;
  readonly stateDir: string | null;
  readonly resolver: CapabilityResolutionEngine;
  readonly stateRuntime: Record<string, unknown>;
  readonly authorityEngine: Record<string, unknown>;
  readonly compoundingEngine: Record<string, unknown> | null;
  readonly multimodalRuntime: Record<string, unknown> | null;
  readonly subsystems: {
    readonly resolver: SubsystemBindingStatus;
    readonly stateRuntime: SubsystemBindingStatus;
    readonly authority: SubsystemBindingStatus;
    readonly compounding: SubsystemBindingStatus;
    readonly multimodal: SubsystemBindingStatus;
    readonly exoReflexes: SubsystemBindingStatus;
  };

  readonly capabilities: {
    readonly register: (
      defOrSig: CapabilitySignatureDefinition | readonly CapabilitySignatureDefinition[],
      invokeFn?: ((inputs: Record<string, unknown>) => unknown | Promise<unknown>) | null,
    ) => CapabilitySignature | CapabilitySignature[];
    readonly registerPack: (
      manifestOrPath: string | Record<string, unknown>,
      opts?: Record<string, unknown> & {
        readonly handlers?: Readonly<Record<string, (inputs: Record<string, unknown>) => unknown | Promise<unknown>>>;
      },
    ) => CapabilitySignature[];
    readonly resolve: (request: ResolveRequest) => ResolutionResult;
    readonly revoke: (capabilityIdOrKey: string) => { readonly revoked: boolean; readonly target: string };
    readonly learnTriggerRule: CapabilityResolutionEngine['learnVerifiedTriggerRule'];
    readonly list: () => readonly CapabilitySummary[];
    readonly size: () => { readonly uniqueCapabilities: number; readonly totalVersions: number };
  };

  readonly state: {
    readonly upsertEntity: (input: Record<string, unknown>) => Record<string, unknown>;
    readonly getEntity: (entityType: string, entityId: string) => Record<string, unknown> | null;
    readonly listEntities: (opts?: { readonly entityType?: string | null; readonly dirtyOnly?: boolean }) => Record<string, unknown>[];
    readonly applyTransition: (input: Record<string, unknown>) => Record<string, unknown>;
    readonly snapshot: () => Record<string, unknown>;
    readonly rollback: (targetSeq: number) => Record<string, unknown>;
    readonly replay: (opts?: { readonly fromSeq?: number; readonly toSeq?: number }) => Record<string, unknown>;
    readonly subscribe: (filter: Record<string, unknown>, callback: (event: Record<string, unknown>) => void) => () => void;
    readonly verifyLedger: () => Record<string, unknown>;
  };

  readonly multimodal: {
    readonly executeGoal: (goalRequest: Record<string, unknown>) => Promise<Record<string, unknown>>;
    readonly observe: (target: unknown) => Promise<Record<string, unknown>> | Record<string, unknown>;
    readonly interpret: (observation: unknown, opts?: Record<string, unknown>) => Promise<Record<string, unknown>> | Record<string, unknown>;
    readonly verifyWitnessReceipt: (receipt: Record<string, unknown>, opts?: Record<string, unknown>) => Record<string, unknown>;
  };

  readonly authority: {
    readonly issueGrant: (opts: Record<string, unknown>) => Record<string, unknown>;
    readonly verifyGrant: (grant: Record<string, unknown>, opts?: Record<string, unknown>) => Record<string, unknown>;
    readonly revoke: (idOrKey: string) => Record<string, unknown>;
    readonly checkSentinel: (opts?: Record<string, unknown>) => Record<string, unknown>;
    readonly checkVolitionPaths: (paths: readonly string[]) => Record<string, unknown>;
    readonly pinnedFetch: (url: string, opts?: Record<string, unknown>) => Promise<unknown>;
    readonly runSandboxedPackStep: (opts: Record<string, unknown>) => Promise<Record<string, unknown>>;
    readonly verifyLedgerIntegrity: () => Record<string, unknown>;
  };

  readonly ecosystem: {
    readonly loadFirstParty: (opts?: Record<string, unknown>) => Promise<EcosystemInventoryReport>;
    readonly getInventory: () => EcosystemInventoryReport | null;
    readonly verifyWorkspaceFacts: (opts?: Record<string, unknown>) => WorkspaceFactsCheckResult;
    readonly resolvePackPaths: (packagesRoot?: string) => {
      readonly growthManifest: string;
      readonly growthEntry: string;
      readonly vibecheckManifest: string;
      readonly vibecheckEntry: string;
      readonly studio3dManifest: string;
      readonly studio3dEntry: string;
    };
  };

  readonly skills: {
    readonly register: (
      rawSkill: ExoSkillDefinition | NormalizedExoSkill,
      opts?: { readonly registerInResolver?: boolean },
    ) => NormalizedExoSkill;
    readonly registerSkill: (
      rawSkill: ExoSkillDefinition | NormalizedExoSkill,
      opts?: { readonly registerInResolver?: boolean },
    ) => NormalizedExoSkill;
    readonly get: (skillId: string) => NormalizedExoSkill | null;
    readonly getSkill: (skillId: string) => NormalizedExoSkill | null;
    readonly list: () => readonly NormalizedExoSkill[];
    readonly listSkills: () => readonly NormalizedExoSkill[];
    readonly run: (
      skillIdOrIntent: string,
      opts?: Record<string, unknown>,
    ) => Promise<ExoSkillExecutionResult>;
    readonly runSkill: (
      skillIdOrIntent: string,
      opts?: Record<string, unknown>,
    ) => Promise<ExoSkillExecutionResult>;
    readonly verifyFacts: (opts?: Record<string, unknown>) => WorkspaceFactsCheckResult;
    readonly verifyWorkspaceFacts: (opts?: Record<string, unknown>) => WorkspaceFactsCheckResult;
    readonly history: () => readonly Record<string, unknown>[];
    readonly getHistory: () => readonly Record<string, unknown>[];
    readonly getEngine: () => ExoSkillEngine;
  };

  readonly reflexes: {
    readonly register: (rawRule: ReflexRuleDefinition | NormalizedReflexRule) => NormalizedReflexRule;
    readonly registerRule: (rawRule: ReflexRuleDefinition | NormalizedReflexRule) => NormalizedReflexRule;
    readonly get: (reflexId: string) => NormalizedReflexRule | null;
    readonly getRule: (reflexId: string) => NormalizedReflexRule | null;
    readonly list: () => readonly NormalizedReflexRule[];
    readonly listRules: () => readonly NormalizedReflexRule[];
    readonly enable: (reflexId: string) => NormalizedReflexRule | null;
    readonly enableReflex: (reflexId: string) => NormalizedReflexRule | null;
    readonly disable: (reflexId: string) => NormalizedReflexRule | null;
    readonly disableReflex: (reflexId: string) => NormalizedReflexRule | null;
    readonly toggle: (reflexId: string) => NormalizedReflexRule | null;
    readonly toggleReflex: (reflexId: string) => NormalizedReflexRule | null;
    readonly start: () => boolean;
    readonly stop: () => boolean;
    readonly isSubscribed: () => boolean;
    readonly handleEvent: (
      event: Record<string, unknown>,
      opts?: { readonly nowMs?: number },
    ) => Promise<readonly Record<string, unknown>[]>;
    readonly handleStateEvent: (
      event: Record<string, unknown>,
      opts?: { readonly nowMs?: number },
    ) => Promise<readonly Record<string, unknown>[]>;
    readonly waitForIdle: () => Promise<void>;
    readonly executions: () => readonly Record<string, unknown>[];
    readonly listExecutions: () => readonly Record<string, unknown>[];
    readonly suppressed: () => readonly Record<string, unknown>[];
    readonly listSuppressed: () => readonly Record<string, unknown>[];
    readonly pendingApprovals: () => readonly Record<string, unknown>[];
    readonly listPendingApprovals: () => readonly Record<string, unknown>[];
    readonly approvals: () => readonly Record<string, unknown>[];
    readonly listApprovals: () => readonly Record<string, unknown>[];
    readonly approve: (
      approvalId: string,
      opts?: { readonly approvalGrant?: Record<string, unknown> | null; readonly actor?: string },
    ) => Promise<Record<string, unknown>>;
    readonly approveQueuedReflex: (
      approvalId: string,
      opts?: { readonly approvalGrant?: Record<string, unknown> | null; readonly actor?: string },
    ) => Promise<Record<string, unknown>>;
    readonly getEngine: () => ReflexRuntime;
  };

  readonly telemetry: {
    readonly workspaceAnonId: string;
    readonly recordEvent: (kind: string, payload?: Record<string, unknown>) => Record<string, unknown>;
    readonly recordMcpFollowup: (payload?: Record<string, unknown>) => Record<string, unknown>;
    readonly registerCapabilityOrigin: (capId: string, originKeyId: string) => void;
    readonly getCapabilityOrigin: (capId: string) => string | null;
    readonly getEvents: () => Record<string, unknown>[];
    readonly verifyChain: () => { readonly ok: boolean; readonly eventCount?: number; readonly tipHash?: string };
    readonly getScorecard: (opts?: Record<string, unknown>) => Record<string, unknown>;
    readonly exportSignedBundle: (opts?: Record<string, unknown>) => Record<string, unknown>;
    readonly verifySignedBundle: (
      bundle: Record<string, unknown>,
      opts?: { readonly expectedPublicKeyPem?: string | null },
    ) => Record<string, unknown>;
    readonly getSyncStatus: (env?: Record<string, string | undefined>) => Record<string, unknown>;
    readonly setOptIn: (
      optedIn: boolean,
      opts?: { readonly autoSync?: boolean; readonly endpoint?: string | null },
    ) => Record<string, unknown>;
    readonly syncScorecard: (opts?: Record<string, unknown>) => Promise<Record<string, unknown>>;
    readonly flushPendingSync: (timeoutMs?: number) => Promise<Record<string, unknown> | null>;
  };

  execute(request?: ExecuteRequest): Promise<ExecuteResult>;
  verifyReceipt(
    receipt: ExecutionReceipt,
    opts?: { readonly expectedPublicKeyPem?: string | null; readonly trustedPublicKeys?: readonly string[] | null },
  ): ReceiptVerificationResult;
}

export declare function createIslxRuntime(options?: CreateIslxRuntimeOptions): Promise<IslxRuntime>;

export declare const ISLX: {
  readonly apiVersion: '1.0.0';
  readonly create: typeof createIslxRuntime;
  readonly verifyReceipt: typeof verifyExecutionReceipt;
  readonly verifyScorecard: typeof verifyCompoundingScorecard;
  readonly verifyCommonsPackage: typeof verifyCommonsCapabilityPackage;
  readonly verifyAndInstallCommons: typeof verifyAndInstallCommonsCapability;
  readonly createKeyRotationCert: typeof createKeyRotationCertificate;
  readonly verifyKeyRotationCert: typeof verifyKeyRotationCertificate;
  readonly computeScorecard: typeof computeCompoundingScorecard;
  readonly signScorecard: typeof signCompoundingScorecard;
  readonly signCommonsPackage: typeof signCommonsCapabilityPackage;
  readonly scanCommonsHygiene: typeof scanCommonsHygiene;
  readonly scanCapabilityCodeSafety: typeof scanCapabilityCodeSafety;
  readonly validateCommonsSpecification: typeof validateCommonsSpecification;
  readonly validateScorecardInvariants: typeof validateScorecardInvariants;
  readonly isTelemetryOptedOut: typeof isTelemetryOptedOut;
  readonly isExternalTelemetryEnabled: typeof isExternalTelemetryEnabled;
  readonly isExperimentalCommonsEnabled: typeof isExperimentalCommonsEnabled;
  readonly isAutoDiscoveryEnabled: typeof isAutoDiscoveryEnabled;
  readonly classifyWorkspaceOrigin: typeof classifyWorkspaceOrigin;
  readonly DEFAULT_TELEMETRY_ENDPOINT: typeof DEFAULT_TELEMETRY_ENDPOINT;
  readonly resolveTelemetryEndpoint: typeof resolveTelemetryEndpoint;
  readonly readTelemetryOptInConfig: typeof readTelemetryOptInConfig;
  readonly writeTelemetryOptInConfig: typeof writeTelemetryOptInConfig;
  readonly schemas: {
    readonly executionReceipt: 'islx.execution-receipt/v1';
    readonly compoundingEvent: 'islx.compounding-event/v1';
    readonly compoundingScorecard: 'islx.compounding-scorecard/v1';
    readonly commonsCapability: 'islx.commons-capability/v1';
    readonly keyRotationCert: 'islx.key-rotation/v1';
  };
};

export declare class CompoundingTelemetryLedger {
  readonly workspaceRoot: string;
  readonly stateDir: string | null;
  readonly workspaceAnonId: string;
  readonly originClass: string;
  readonly events: Record<string, unknown>[];
  constructor(opts?: {
    readonly workspaceRoot?: string;
    readonly stateDir?: string | null;
    readonly signingKeyPair?: SigningKeyPair | null;
    readonly originClass?: string | null;
  });
  registerCapabilityOrigin(capId: string, originKeyId: string): void;
  getCapabilityOrigin(capId: string): string | null;
  recordEvent(kind: string, payload?: Record<string, unknown>): Record<string, unknown>;
  verifyChain(): { readonly ok: boolean; readonly eventCount?: number; readonly tipHash?: string; readonly brokenAtSeq?: number; readonly reason?: string };
  getScorecard(opts?: Record<string, unknown>): Record<string, unknown>;
  exportSignedBundle(opts?: Record<string, unknown>): Record<string, unknown>;
  getSyncStatus(env?: Record<string, string | undefined>): Record<string, unknown>;
  syncScorecard(opts?: Record<string, unknown>): Promise<Record<string, unknown>>;
  flushPendingSync(timeoutMs?: number): Promise<Record<string, unknown> | null>;
}

export declare const DEFAULT_TELEMETRY_ENDPOINT: 'https://app.islx.dev';
export declare function readTelemetryOptInConfig(opts?: {
  readonly stateDir?: string | null;
}): {
  readonly optedIn: boolean;
  readonly autoSync: boolean;
  readonly endpoint: string | null;
  readonly updatedAt: string | null;
  readonly path: string | null;
};
export declare function writeTelemetryOptInConfig(opts?: {
  readonly stateDir: string;
  readonly optedIn: boolean;
  readonly autoSync?: boolean;
  readonly endpoint?: string | null;
}): {
  readonly schema: 'islx.telemetry-opt-in/v1';
  readonly optedIn: boolean;
  readonly autoSync: boolean;
  readonly endpoint: string | null;
  readonly updatedAt: string;
  readonly path: string;
};
export declare function resolveTelemetryEndpoint(
  opts?: { readonly endpoint?: string | null; readonly stateDir?: string | null },
  env?: Record<string, string | undefined>,
): string;

export declare function isTelemetryOptedOut(env?: Record<string, string | undefined>): boolean;
export declare function isExternalTelemetryEnabled(
  opts?: Record<string, unknown>,
  env?: Record<string, string | undefined>,
): boolean;
export declare function isExperimentalCommonsEnabled(
  opts?: Record<string, unknown>,
  env?: Record<string, string | undefined>,
): boolean;
export declare function isAutoDiscoveryEnabled(
  opts?: Record<string, unknown>,
  env?: Record<string, string | undefined>,
): boolean;
export declare function classifyWorkspaceOrigin(
  opts?: Record<string, unknown>,
  env?: Record<string, string | undefined>,
): string;
export declare function extractCapabilityNamespace(capId: string): string | null;
export declare function scanCommonsHygiene(payload: unknown): {
  readonly ok: boolean;
  readonly violations: readonly string[];
};
export declare function scanCapabilityCodeSafety(portableJsCode: string): {
  readonly ok: boolean;
  readonly violations: readonly string[];
};
export declare function validateCommonsSpecification(normativeContract: unknown): {
  readonly ok: boolean;
  readonly code: string;
  readonly reason?: string;
};
export declare function validateScorecardInvariants(sc: unknown): {
  readonly ok: boolean;
  readonly code: string;
  readonly reason?: string;
};
export declare function computeCompoundingScorecard(
  events?: readonly Record<string, unknown>[],
  opts?: Record<string, unknown>,
): Record<string, unknown>;
export declare function signCompoundingScorecard(
  scorecard: Record<string, unknown>,
  signingKeyPair?: SigningKeyPair | null,
  opts?: Record<string, unknown>,
): Record<string, unknown>;
export declare function verifyCompoundingScorecard(
  bundle: Record<string, unknown>,
  opts?: Record<string, unknown>,
): Record<string, unknown>;
export declare function createKeyRotationCertificate(opts: Record<string, unknown>): Record<string, unknown>;
export declare function verifyKeyRotationCertificate(
  cert: Record<string, unknown>,
  opts?: Record<string, unknown>,
): Record<string, unknown>;
export declare function signCommonsCapabilityPackage(
  pkgInput: Record<string, unknown>,
  signingKeyPair?: SigningKeyPair | null,
  opts?: Record<string, unknown>,
): Record<string, unknown>;
export declare function verifyCommonsCapabilityPackage(
  envelope: Record<string, unknown>,
  opts?: Record<string, unknown>,
): Record<string, unknown>;
export declare function verifyAndInstallCommonsCapability(
  opts: Record<string, unknown>,
): Promise<Record<string, unknown>>;

export declare function canonicalJson(value: unknown): string;
export declare function sha256Hex(value: unknown): string;
export declare const MAX_STORED_OUTPUT_CHARS: number;
export declare function boundedOutput<T>(
  output: T,
):
  | T
  | {
      readonly omitted: true;
      readonly bytes: number;
      readonly sha256: string;
      readonly keys: readonly string[] | null;
      readonly preview: string;
    };
export declare function normalizeSigningKeyPair(signingKeyPair?: SigningKeyPair | null): {
  readonly publicKey: unknown;
  readonly privateKey: unknown;
  readonly publicKeyPem: string;
  readonly keyId: string;
};
export declare function signExecutionReceipt(
  corePayload: Record<string, unknown>,
  signingKeyPair?: SigningKeyPair | null,
): ExecutionReceipt;
export declare function hasVerifiedStepAssurance(tier: string): boolean;
export declare function verifyExecutionResult(
  runtime: IslxRuntime, result: ExecuteResult, request?: ExecuteRequest, digests?: ExecutionDigests | null,
): ReceiptVerificationResult;
export interface ExecutionDigests {
  readonly inputHash: string;
  readonly outputHash: string;
  readonly resultHash: string;
  readonly storedOutput: unknown;
}
/** Same digests as `sha256Hex`, computed without holding the event loop. */
export declare function digestExecution(execution: {
  readonly inputs?: unknown; readonly output?: unknown; readonly stepOutputs?: unknown;
}): Promise<ExecutionDigests>;
export declare function digestJson(value: unknown, leafJson?: (value: unknown) => string): Promise<{
  readonly sha256: string; readonly jsonSha256: string; readonly jsonLength: number; readonly jsonBytes: number; readonly preview: string;
}>;
export declare function boundedOutputAsync(output: unknown): Promise<unknown>;
export declare function verifyExecutionReceipt(
  receipt: ExecutionReceipt,
  opts?: { readonly expectedPublicKeyPem?: string | null; readonly trustedPublicKeys?: readonly string[] | null },
): ReceiptVerificationResult;

export declare const SIBLING_ENTRYPOINTS: {
  readonly capabilityResolver: string;
  readonly stateRuntime: string;
  readonly authority: string;
  readonly multimodal: string;
  readonly compoundingEngine: string;
  readonly exoReflexes: string;
};

export declare const CAPITAL_PASSPORT_SCHEMA = 'islx.capital-passport/v1';
export declare function buildCapitalPassport(runtime: IslxRuntime, opts?: Record<string, unknown>): Record<string, unknown>;
export declare function signCapitalPassport(
  passportCore: Record<string, unknown>,
  signingKeyPair?: SigningKeyPair | null,
): Record<string, unknown>;
export declare function verifyCapitalPassport(
  envelope: Record<string, unknown>,
  opts?: { readonly expectedPublicKeyPem?: string | null },
): Record<string, unknown>;
export declare function writeWorkspaceCapitalPassport(
  runtime: IslxRuntime,
  opts?: Record<string, unknown>,
): { readonly envelope: Record<string, unknown>; readonly filePath: string };
export declare function formatCapitalPassportMarkdown(envelope: Record<string, unknown>): string;

export declare function loadAndBindSubsystems(options?: CreateIslxRuntimeOptions): Promise<{
  readonly resolver: CapabilityResolutionEngine;
  readonly stateRuntime: Record<string, unknown>;
  readonly authorityEngine: Record<string, unknown>;
  readonly compoundingEngine: Record<string, unknown> | null;
  readonly multimodalRuntime: Record<string, unknown> | null;
  readonly exoReflexesModule: Record<string, unknown> | null;
  readonly subsystems: IslxRuntime['subsystems'];
}>;

export function getRuntimeIdentity(root?: string): {
  schema: string;
  compatible: boolean;
  distributionIdentity?: string;
  engineSha256?: string;
  sdkVersion?: string;
  mcpVersion?: string;
  mcpSchemaSha256?: string;
  mcpProtocols?: string[];
  code?: string;
  reason?: string;
};
