export type PermissionScope =
  | 'pure'
  | 'read_only'
  | 'propose_only'
  | 'workspace_write'
  | 'approval_gated'
  | 'privileged';

export type ExecutionMode = 'deterministic' | 'hybrid' | 'adapter' | 'composite';
export type CapabilityStatus = 'active' | 'deprecated' | 'revoked';

export interface PortDescriptorInput {
  readonly name: string;
  readonly sort?: 'Int' | 'Float' | 'Bool' | 'String' | 'Object' | 'Array' | 'Any';
  readonly dimension?: string | null;
  readonly unit?: string | null;
  readonly accountingBasis?: string | null;
  readonly roundingMode?: string | null;
  readonly min?: number | null;
  readonly max?: number | null;
  readonly required?: boolean;
}

export interface EnvironmentalBindings {
  readonly contractSha256?: string | null;
  readonly requirementSha256?: string | null;
  readonly authorityScopeHash?: string | null;
  readonly dependencySliceHash?: string | null;
  readonly envSchemaHash?: string | null;
  readonly leaseExpiresAtMs?: number | null;
}

export interface CapabilityDependency {
  readonly capabilityId: string;
  readonly versionRange?: string;
  readonly optional?: boolean;
}

export interface CapabilitySignatureDefinition {
  readonly capabilityId: string;
  readonly namespace?: string;
  readonly version?: string;
  readonly status?: CapabilityStatus;
  readonly executionMode?: ExecutionMode;
  readonly permissionScope?: PermissionScope;
  readonly title?: string;
  readonly summary?: string;
  readonly actionVerbs?: readonly string[];
  readonly domainFacets?: readonly string[];
  readonly entityTargets?: readonly string[];
  readonly triggerPhrases?: readonly string[];
  readonly excludedConcepts?: readonly string[];
  readonly typedInputs?: readonly (string | PortDescriptorInput)[];
  readonly typedOutputs?: readonly (string | PortDescriptorInput)[];
  readonly preconditions?: readonly string[];
  readonly postconditions?: readonly string[];
  readonly invariants?: readonly string[];
  readonly dependencies?: readonly (string | CapabilityDependency)[];
  readonly allowedDomains?: readonly string[] | null;
  readonly environmentalBindings?: EnvironmentalBindings | null;
  readonly assuranceTier?: string;
  readonly publisherId?: string | null;
  readonly invokeFn?: ((inputs: Record<string, unknown>) => unknown | Promise<unknown>) | null;
}

export interface CapabilitySignature extends Required<Omit<CapabilitySignatureDefinition, 'typedInputs' | 'typedOutputs' | 'dependencies'>> {
  readonly schema: 'islx.capability-signature/v1';
  readonly key: string;
  readonly signatureSha256: string;
  readonly typedInputs: readonly Required<PortDescriptorInput>[];
  readonly typedOutputs: readonly Required<PortDescriptorInput>[];
  readonly dependencies: readonly Required<CapabilityDependency>[];
}

export interface ResolveRequest {
  readonly intent?: string;
  readonly capabilityId?: string | null;
  readonly versionRange?: string;
  readonly inputs?: Readonly<Record<string, unknown>> | null;
  readonly expectedOutput?: Readonly<Record<string, unknown>> | null;
  readonly authority?: {
    readonly scope?: PermissionScope;
    readonly maxScope?: PermissionScope;
    readonly allowedScopes?: readonly PermissionScope[];
    readonly approvalGrant?: unknown;
  } | null;
  readonly domain?: string | null;
  readonly nowMs?: number;
}

export type ResolutionDecision =
  | 'RESOLVE_CAPABILITY'
  | 'RESOLVE_PIPELINE'
  | 'INVALIDATED_RESYNTHESIZE'
  | 'ABSTAIN';

export interface ResolutionResult {
  readonly ok: boolean;
  readonly decision: ResolutionDecision;
  readonly code: string;
  readonly reason: string | null;
  readonly capability: CapabilitySignature | null;
  readonly executionPlan: {
    readonly ok: boolean;
    readonly code: string;
    readonly steps: readonly {
      readonly capabilityId: string;
      readonly key: string;
      readonly version: string;
      readonly executionMode: ExecutionMode;
      readonly permissionScope: PermissionScope;
    }[];
    readonly parallelWaves?: readonly (readonly string[])[];
    readonly transitivePermissionScope?: PermissionScope;
  } | null;
  readonly confidence: number;
  readonly contrastiveMargin: number;
  readonly latencyMs: number;
  readonly receiptHash: string;
  readonly unexplainedTerms?: readonly string[];
  readonly nearMisses: readonly Record<string, unknown>[];
}

export declare class CapabilityResolutionEngine {
  constructor(options?: {
    readonly minConfidence?: number;
    readonly minContrastiveMargin?: number;
  });
  setLiveWorkspaceBindings(bindings: EnvironmentalBindings | null): void;
  register(def: CapabilitySignatureDefinition | readonly CapabilitySignatureDefinition[]): CapabilitySignature | CapabilitySignature[];
  registerAbilityPack(manifest: Record<string, unknown>, opts?: Record<string, unknown>): CapabilitySignature[];
  registerSemanticBundle(bundle: Record<string, unknown>): CapabilitySignature;
  revoke(capabilityIdOrKey: string): void;
  size(): { uniqueCapabilities: number; totalVersions: number };
  learnVerifiedTriggerRule(input: {
    readonly ruleId?: string;
    readonly capabilityId: string;
    readonly phrases: readonly string[];
    readonly bindings?: EnvironmentalBindings | null;
    readonly negativeRegressionProbes?: readonly (string | ResolveRequest)[];
    readonly expiresAtMs?: number | null;
  }): { promoted: boolean; code: string; reason?: string; ruleId?: string; phraseCount?: number };
  exportDiscoveryCatalog(opts?: {
    readonly maxPermissionScope?: PermissionScope;
    readonly domain?: string | null;
  }): Record<string, unknown>[];
  resolve(request: ResolveRequest): ResolutionResult;
}

export declare function createCapabilityResolver(options?: {
  readonly minConfidence?: number;
  readonly minContrastiveMargin?: number;
}): CapabilityResolutionEngine;
export declare function defineCapabilitySignature(raw: CapabilitySignatureDefinition): CapabilitySignature;
export declare function importAbilityPackManifest(manifest: Record<string, unknown>, opts?: Record<string, unknown>): CapabilitySignature[];
export declare function importSemanticCapabilityBundle(bundle: Record<string, unknown>): CapabilitySignature;
export declare function satisfiesSemVerRange(version: string, range?: string): boolean;
export declare function compareSemVer(a: string, b: string): number;

// ---- Project Zero Trip: number-masked retrieval & 5-gate execution eligibility ----
export interface RuleConstant { family: string; value: string; token: string }
export interface ExtractedQuantity {
  value: number; raw: string; unit: string | null; rawUnit?: string | null;
  precedingCue: string | null; index: number; fromCallSyntax?: boolean;
}
export interface DeparameterizedText {
  rawText: string;
  deparameterizedText: string;
  namedBindings: Record<string, unknown>;
  extractedQuantities: ExtractedQuantity[];
  ruleConstants: RuleConstant[];
  ruleConstantsByFamily: Map<string, Set<string>>;
  callInvocation: { fnName: string; args: number[] } | null;
}
export declare function deparameterizeText(
  rawText: string,
  opts?: { knownPortNames?: string[]; preserveRuleConstants?: boolean; stripExamples?: boolean },
): DeparameterizedText;
export declare function normalizeQuantityUnit(rawUnit: string | null | undefined): string | null;
export declare function groupRuleConstantsByFamily(ruleConstants?: RuleConstant[]): Map<string, Set<string>>;
export declare function detectRuleConstantConflict(
  queryConstantsByFamily: Map<string, Set<string>> | null | undefined,
  sigConstantsByFamily: Map<string, Set<string>> | null | undefined,
): string | null;
export declare function evaluatePreconditionClause(
  rawClause: string,
  boundInputs?: Record<string, unknown>,
): { valid: boolean; error?: string };
export declare function bindParametersToSignature(
  signature: CapabilitySignature,
  opts?: { rawPrompt?: string; explicitInputs?: Record<string, unknown> | null; deparam?: DeparameterizedText | null },
): { ok: boolean; code: string; reason?: string; boundInputs: Record<string, unknown>; missingInputs?: string[]; deparam?: DeparameterizedText };
export declare function checkInstitutionalRuleFreshness(
  signature: CapabilitySignature,
  activeRuleVersions?: Record<string, unknown> | null,
): { fresh: boolean; staleRules: Array<{ ruleId: string; pinned: string; live: string }> };
export interface ExecutionEligibilityGates {
  semanticIdentity: boolean;
  parameterConstraints: boolean;
  preconditions: boolean;
  authorityAndIntegrity: boolean;
  institutionalRuleVersions: boolean;
}
export interface ExecutionEligibility {
  eligible: boolean;
  decision: string;
  code: string;
  reason: string | null;
  gates: ExecutionEligibilityGates;
  boundInputs: Record<string, unknown> | null;
  [key: string]: unknown;
}
export declare function validateExecutionEligibility(opts: {
  resolver?: unknown;
  resolution: unknown;
  rawPrompt?: string;
  explicitCapabilityId?: string | null;
  explicitInputs?: Record<string, unknown> | null;
  expectedOutput?: Record<string, unknown> | null;
  authority?: Record<string, unknown> | null;
  domain?: string | null;
  activeRuleVersions?: Record<string, unknown> | null;
  verifyReceiptIntegrity?: ((signature: CapabilitySignature) => boolean) | null;
  requireAutonomousSafeScope?: boolean;
  nowMs?: number;
}): ExecutionEligibility;
