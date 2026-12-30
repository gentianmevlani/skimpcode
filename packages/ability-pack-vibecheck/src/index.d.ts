import type {
  CapabilityResolutionEngine,
  CapabilitySignature,
} from '../../capability-resolver/src/index';
import type { IslxRuntime, SigningKeyPair } from '../../sdk/src/index';

export declare const ABILITY_PACK_SCHEMA = 'islx.ability-pack/v1';
export declare const ABILITY_RECEIPT_SCHEMA = 'islx.ability-receipt/v1';
export declare const DEFAULT_MANIFEST_PATH: string;
export declare const VIBECHECK_CAPABILITY_IDS: readonly [
  'vibecheck.code_graph',
  'vibecheck.architecture_routes',
  'vibecheck.security_scan',
  'vibecheck.impact_radius',
  'vibecheck.regression_delta',
  'vibecheck.release_readiness',
];

export interface AbilityReceipt {
  readonly schema: 'islx.ability-receipt/v1';
  readonly packId: string;
  readonly packVersion: string;
  readonly abilityId: string;
  readonly abilityVersion: string;
  readonly contractDigest: string;
  readonly permissionScope: string;
  readonly executionMode: 'deterministic';
  readonly completionStatus: 'SUCCESS' | 'POSTCONDITION_FAILED';
  readonly provenanceClass: 'PREINSTALLED_DETERMINISTIC';
  readonly inputHash: string;
  readonly outputHash: string;
  readonly tokensUsed: number;
  readonly inferenceCalls: number;
  readonly durationMs: number;
  readonly cacheHit: boolean;
  readonly approvalGrantId: string | null;
  readonly timestamp: string;
  readonly receiptHash: string;
  readonly authenticationStatus: 'ED25519_AUTHENTICATED_RECEIPT' | 'UNSIGNED_INTEGRITY_HASH';
  readonly signature: {
    readonly algorithm: 'ed25519';
    readonly keyId: string;
    readonly publicKeyPem?: string;
    readonly payloadSha256: string;
    readonly signatureBase64: string;
  } | null;
}

export interface CodeGraphOutput {
  readonly repoRoot: string;
  readonly vendorEngineMode: 'vendored' | 'stdlib-fallback';
  readonly fingerprint: {
    readonly head: string | null;
    readonly tree: string;
    readonly fileCount: number;
    readonly files: Readonly<Record<string, string>>;
  };
  readonly modules: readonly {
    readonly id: string;
    readonly files: number;
    readonly symbols: number;
    readonly exports: number;
    readonly filePaths: readonly string[];
  }[];
  readonly files: readonly Record<string, unknown>[];
  readonly imports: readonly {
    readonly from: string;
    readonly to: string | null;
    readonly specifier: string;
    readonly names: readonly string[];
    readonly dynamic: boolean;
    readonly line: number;
    readonly isLocal: boolean;
    readonly resolved: boolean;
  }[];
  readonly unresolvedImports: readonly Record<string, unknown>[];
  readonly exportedSymbols: readonly {
    readonly id: string;
    readonly name: string;
    readonly kind: string;
    readonly file: string;
    readonly line: number;
    readonly fanIn: number;
  }[];
  readonly testFiles: readonly string[];
  readonly roots: readonly Record<string, unknown>[];
  readonly reachability: Record<string, unknown>;
  readonly summary: Record<string, unknown>;
  readonly tokensUsed: 0;
  readonly inferenceCalls: 0;
  readonly evidenceHash: string;
}

export interface ArchitectureRoutesOutput {
  readonly repoRoot: string;
  readonly routes: readonly {
    readonly framework: string;
    readonly router: string;
    readonly kind: string;
    readonly path: string;
    readonly methods: readonly string[];
    readonly file: string;
    readonly line: number;
    readonly status: 'confirmed' | 'inferred';
    readonly evidence: readonly { readonly file: string; readonly line: number }[];
  }[];
  readonly ipcChannels: readonly Record<string, unknown>[];
  readonly models: readonly {
    readonly orm: string;
    readonly name: string;
    readonly fields: readonly string[];
    readonly relations: readonly { readonly field: string; readonly to: string }[];
    readonly file: string;
    readonly line: number;
    readonly status: 'confirmed' | 'inferred';
    readonly evidence: readonly { readonly file: string; readonly line: number }[];
  }[];
  readonly inferredBindings: readonly Record<string, unknown>[];
  readonly brokenRoutes: readonly Record<string, unknown>[];
  readonly provenanceSummary: { readonly confirmed: number; readonly inferred: number };
  readonly evidence: readonly { readonly file: string; readonly line: number }[];
  readonly tokensUsed: 0;
  readonly inferenceCalls: 0;
  readonly evidenceHash: string;
}

export interface SecurityScanOutput {
  readonly repoRoot: string;
  readonly vendorEngineMode: 'vendored' | 'stdlib-fallback';
  readonly filesScanned: number;
  readonly filesSkipped: readonly string[];
  readonly engines: readonly string[];
  readonly engineFailures: readonly Record<string, unknown>[];
  readonly suppressed: number;
  readonly findings: readonly {
    readonly id: string;
    readonly fingerprint: string;
    readonly engine: string;
    readonly severity: 'critical' | 'high' | 'medium' | 'low' | 'info';
    readonly category: string;
    readonly ruleId: string | null;
    readonly file: string;
    readonly line: number;
    readonly column: number;
    readonly message: string;
    readonly evidence: string;
    readonly suggestion: string | null;
    readonly confidence: number;
    readonly autoFixable: boolean;
  }[];
  readonly bySeverity: Readonly<Record<'critical' | 'high' | 'medium' | 'low' | 'info', number>>;
  readonly byEngine: Readonly<Record<string, number>>;
  readonly criticalCount: number;
  readonly highCount: number;
  readonly health: Record<string, unknown>;
  readonly tokensUsed: 0;
  readonly inferenceCalls: 0;
  readonly evidenceHash: string;
}

export interface ImpactRadiusOutput {
  readonly repoRoot: string | null;
  readonly targets: Record<string, unknown>;
  readonly impactedFiles: readonly {
    readonly file: string;
    readonly depth: number;
    readonly risk: 'WILL_BREAK' | 'LIKELY_AFFECTED' | 'MAY_NEED_TESTING';
    readonly via: string | null;
  }[];
  readonly impactedSymbols: readonly Record<string, unknown>[];
  readonly affectedRoutes: readonly Record<string, unknown>[];
  readonly affectedIpcChannels: readonly Record<string, unknown>[];
  readonly requiredTests: readonly string[];
  readonly byRisk: Readonly<Record<'WILL_BREAK' | 'LIKELY_AFFECTED' | 'MAY_NEED_TESTING', number>>;
  readonly riskTier: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'NONE';
  readonly tokensUsed: 0;
  readonly inferenceCalls: 0;
  readonly evidenceHash: string;
}

export interface RegressionDeltaOutput {
  readonly repoRoot: string;
  readonly hasBaseline: boolean;
  readonly baselineTree: string | null;
  readonly candidateTree: string | null;
  readonly fileDelta: {
    readonly added: readonly string[];
    readonly modified: readonly string[];
    readonly removed: readonly string[];
  };
  readonly introducedFindings: readonly Record<string, unknown>[];
  readonly resolvedFindings: readonly Record<string, unknown>[];
  readonly brokenSymbolContracts: readonly Record<string, unknown>[];
  readonly unresolvedImports: readonly Record<string, unknown>[];
  readonly newlyUnresolvedImports: readonly Record<string, unknown>[];
  readonly unverifiedHighBlastRadiusChanges: readonly Record<string, unknown>[];
  readonly hasRegressions: boolean;
  readonly summary: Record<string, number>;
  readonly tokensUsed: 0;
  readonly inferenceCalls: 0;
  readonly evidenceHash: string;
}

export interface ReleaseReadinessOutput {
  readonly repoRoot: string;
  readonly vendorEngineMode: 'vendored' | 'stdlib-fallback';
  readonly verdict: 'SHIP' | 'NO_SHIP';
  readonly decision: 'SHIP' | 'NO_SHIP';
  readonly gates: readonly {
    readonly id: string;
    readonly passed: boolean;
    readonly count: number;
    readonly detail: string;
  }[];
  readonly blockers: readonly Record<string, unknown>[];
  readonly warnings: readonly Record<string, unknown>[];
  readonly remediationPlan: readonly Record<string, unknown>[];
  readonly metrics: Record<string, unknown>;
  readonly abilityReceipt?: AbilityReceipt;
  readonly tokensUsed: 0;
  readonly inferenceCalls: 0;
  readonly evidenceHash: string;
}

export declare class AbilityContractError extends Error {
  readonly code: string;
  readonly detail: Record<string, unknown>;
  constructor(code: string, message: string, detail?: Record<string, unknown>);
}

export declare class ApprovalGrantVerifier {
  constructor(opts?: { readonly trustedApproverKeysByKeyId?: Record<string, string>; readonly ledgerPath?: string | null });
  verifyAndConsume(input: Record<string, unknown>): Record<string, unknown>;
}

export declare class RevocationRegistry {
  constructor(opts?: { readonly ledgerPath?: string | null });
  revokePack(packId: string, reason?: string): void;
  revokeAbility(abilityId: string, reason?: string): void;
  revokeKey(keyId: string, reason?: string): void;
  markStale(abilityId: string, reason?: string): void;
  clearStale(abilityId: string): void;
  check(input: { readonly packId: string; readonly abilityId: string; readonly keyId?: string | null }): Record<string, unknown>;
}

export interface VibecheckAbilityPack {
  readonly manifest: Record<string, unknown>;
  readonly manifestDigest: string;
  readonly contractDigest: string;
  readonly vendorEngineMode: 'vendored' | 'stdlib-fallback';
  readonly publicKeyPem: string;
  readonly keyId: string;
  readonly revocationRegistry: RevocationRegistry;
  readonly approvalVerifier: ApprovalGrantVerifier;
  listAbilities(): readonly Record<string, unknown>[];
  invoke(abilityId: string, input?: Record<string, unknown>, opts?: Record<string, unknown>): Promise<{ readonly output: Record<string, unknown>; readonly receipt: AbilityReceipt }>;
  runPipeline(opts?: Record<string, unknown>): Promise<Record<string, unknown>>;
  verifyReceipt(receipt: AbilityReceipt): Record<string, unknown>;
  getReceipts(): readonly AbilityReceipt[];
  clearCache(): void;
}

export declare function createVibecheckAbilityPack(opts?: {
  readonly manifestPath?: string;
  readonly repoRoot?: string;
  readonly onReceipt?: ((receipt: AbilityReceipt) => void) | null;
  readonly enableDeterministicCache?: boolean;
  readonly pinnedContractDigest?: string | null;
  readonly requireSignedManifest?: boolean;
  readonly signedManifest?: Record<string, unknown> | null;
  readonly trustedPublisherKeysByKeyId?: Record<string, string>;
  readonly revocationRegistry?: RevocationRegistry;
  readonly approvalVerifier?: ApprovalGrantVerifier;
  readonly receiptSigner?: SigningKeyPair | { readonly keyId?: string; readonly publicKeyPem: string; readonly privateKeyPem: string } | null;
  readonly customExecutors?: Record<string, (input: Record<string, unknown>) => unknown | Promise<unknown>> | null;
}): VibecheckAbilityPack;

export declare function exportVibecheckResolverSignatures(opts?: {
  readonly pack?: VibecheckAbilityPack | null;
  readonly contractSha256?: string | null;
  readonly manifestPath?: string;
}): CapabilitySignature[];

export declare function registerVibecheckPack(
  resolverOrSdk: IslxRuntime | CapabilityResolutionEngine,
  opts?: Record<string, unknown>,
): {
  readonly pack: VibecheckAbilityPack;
  readonly signatures: CapabilitySignature[];
  readonly registeredCount: number;
  readonly capabilityIds: readonly string[];
};

export declare function runVibecheckCodeGraph(input?: Record<string, unknown>): Promise<CodeGraphOutput>;
export declare function runVibecheckArchitectureRoutes(input?: Record<string, unknown>): Promise<ArchitectureRoutesOutput>;
export declare function runVibecheckSecurityScan(input?: Record<string, unknown>): Promise<SecurityScanOutput>;
export declare function runVibecheckImpactRadius(input?: Record<string, unknown>): Promise<ImpactRadiusOutput>;
export declare function runVibecheckRegressionDelta(input?: Record<string, unknown>): Promise<RegressionDeltaOutput>;
export declare function runVibecheckReleaseReadiness(input?: Record<string, unknown>): Promise<ReleaseReadinessOutput>;

export declare function canonicalJson(value: unknown): string;
export declare function sha256Hex(value: unknown): string;
export declare function validateAbilityPackManifest(manifest: Record<string, unknown>, manifestPath?: string | null): {
  readonly valid: boolean;
  readonly errors: readonly string[];
  readonly manifestDigest: string | null;
};
export declare function loadAbilityPackManifest(manifestPath: string): {
  readonly manifest: Record<string, unknown>;
  readonly manifestPath: string;
  readonly manifestDigest: string;
  readonly contractPath: string;
  readonly contractDigest: string;
};
export declare function createAbilityReceipt(input: Record<string, unknown>): AbilityReceipt;
export declare function generateEd25519KeyPair(keyId?: string): { readonly keyId: string; readonly publicKeyPem: string; readonly privateKeyPem: string };
export declare function signCanonicalPayload(payload: unknown, privateKeyPem: string, keyId: string, publicKeyPem?: string | null): Record<string, unknown>;
export declare function verifyCanonicalSignature(payload: unknown, signatureBlock: Record<string, unknown>, publicKeyPem?: string): { readonly valid: boolean; readonly reason: string | null };
export declare function verifyAbilityReceipt(receipt: AbilityReceipt, opts?: { readonly expectedPublicKeyPem?: string | null }): Record<string, unknown>;
export declare function signPackManifest(input: Record<string, unknown>): Record<string, unknown>;
export declare function verifyPackManifestSignature(input: Record<string, unknown>): { readonly valid: boolean; readonly reason?: string | null };
export declare function issueApprovalGrant(input: Record<string, unknown>): Record<string, unknown>;
export declare function getLoadedVendorEngineMode(): 'vendored' | 'stdlib-fallback';
export declare function probeVendoredVibecheckStatus(vendorPath?: string): {
  readonly available: boolean;
  readonly reason: string;
  readonly mode: 'vendored' | 'stdlib-fallback';
};
