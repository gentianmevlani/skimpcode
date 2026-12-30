import type {
  CapabilityResolutionEngine,
  CapabilitySignature,
} from '../../capability-resolver/src/index';

export declare const DEFAULT_MANIFEST_PATH: string;
export declare const ABILITY_PACK_SCHEMA = 'islx.ability-pack/v1';
export declare const ABILITY_RECEIPT_SCHEMA = 'islx.ability-receipt/v1';
export declare const STUDIO3D_CAPABILITY_IDS: readonly [
  'studio3d.blueprint',
  'studio3d.scaffold_landing',
  'studio3d.audit_anti_slop',
  'studio3d.perf_budget',
  'studio3d.visual_witness',
  'studio3d.ship_gate',
];

export declare const DEFAULT_STUDIO3D_BUDGETS: {
  readonly maxTriangles: number;
  readonly maxSplats: number;
  readonly maxSogsMb: number;
  readonly maxDrawCalls: number;
  readonly maxTextureVramMb: number;
  readonly maxShaderPasses: number;
  readonly minTargetFps: number;
};

export interface Studio3dKeyPair {
  readonly keyId: string;
  readonly publicKeyPem: string;
  readonly privateKeyPem: string;
}

export interface Studio3dSignatureBlock {
  readonly algorithm: 'ed25519';
  readonly keyId: string;
  readonly payloadSha256: string;
  readonly signatureBase64: string;
}

export interface Studio3dAbilityReceipt {
  readonly schema: 'islx.ability-receipt/v1';
  readonly packId: string;
  readonly packVersion: string;
  readonly abilityId: string;
  readonly abilityVersion: string;
  readonly contractDigest: string;
  readonly permissionScope: 'read_only' | 'propose_only' | 'approval_gated';
  readonly executionMode: 'deterministic';
  readonly completionStatus: string;
  readonly provenanceClass: string;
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
  readonly signature: Studio3dSignatureBlock | null;
}

export interface Studio3dBriefInput {
  readonly brief?: string | Record<string, unknown>;
  readonly productName?: string;
  readonly domain?: string;
  readonly tagline?: string;
  readonly ctaLabel?: string;
  readonly ctaHref?: string;
  readonly secondaryCtaLabel?: string;
  readonly secondaryCtaHref?: string;
  readonly themeMode?: 'obsidian-dark' | 'paper-light';
  readonly accentColor?: string;
  readonly splatUrl?: string;
  readonly targetFps?: number;
  readonly chapters?: readonly Record<string, unknown>[];
}

export interface Studio3dBlueprintOutput {
  readonly schema: 'islx.studio3d.blueprint/v1';
  readonly blueprintId: string;
  readonly product: Record<string, unknown>;
  readonly layoutGrid: Record<string, unknown>;
  readonly designTokens: Record<string, unknown>;
  readonly cameraRig: Record<string, unknown> & { readonly dprCap: number };
  readonly scrollStorytelling: Record<string, unknown> & { readonly reducedMotionContract: Record<string, unknown> };
  readonly sirManifest: Record<string, unknown> & { readonly sceneId: string; readonly entities: readonly Record<string, unknown>[] };
  readonly budgetTargets: Record<string, unknown> & { readonly estimatedSceneMetrics: Record<string, number> };
  readonly tokensUsed: 0;
  readonly evidenceHash: string;
}

export interface Studio3dScaffoldOutput {
  readonly schema: 'islx.studio3d.scaffold-bundle/v1';
  readonly blueprintId: string;
  readonly files: {
    readonly 'index.html': string;
    readonly 'styles.css': string;
    readonly 'scene-runtime.mjs': string;
    readonly 'sir-manifest.json': string;
  };
  readonly html: string;
  readonly css: string;
  readonly js: string;
  readonly sirManifest: Record<string, unknown>;
  readonly sceneMetrics: Record<string, number>;
  readonly tokensUsed: 0;
  readonly evidenceHash: string;
}

export interface Studio3dAntiSlopCheck {
  readonly ruleId: string;
  readonly severity: 'critical' | 'major' | 'minor';
  readonly category: string;
  readonly passed: boolean;
  readonly detail: string;
  readonly remediation: string;
}

export interface Studio3dAntiSlopOutput {
  readonly schema: 'islx.studio3d.anti-slop-audit/v1';
  readonly passed: boolean;
  readonly score: number;
  readonly totalChecks: number;
  readonly passedCount: number;
  readonly failedCount: number;
  readonly criticalFailures: number;
  readonly majorFailures: number;
  readonly minorFailures: number;
  readonly defects: readonly Studio3dAntiSlopCheck[];
  readonly checks: readonly Studio3dAntiSlopCheck[];
  readonly tokensUsed: 0;
  readonly evidenceHash: string;
}

export interface Studio3dPerfBudgetOutput {
  readonly schema: 'islx.studio3d.perf-budget/v1';
  readonly withinBudget: boolean;
  readonly status: 'WITHIN_BUDGET' | 'BUDGET_EXCEEDED';
  readonly metrics: Record<string, { readonly value: number; readonly unit: string }>;
  readonly ceilings: typeof DEFAULT_STUDIO3D_BUDGETS;
  readonly violations: readonly Record<string, unknown>[];
  readonly unitInvariantsVerified: true;
  readonly tokensUsed: 0;
  readonly evidenceHash: string;
}

export interface Studio3dVisualWitnessOutput {
  readonly schema: 'islx.studio3d.visual-witness/v1';
  readonly passed: boolean;
  readonly code: string;
  readonly checks: {
    readonly nonBlankWebglFrame: boolean;
    readonly ctaHitTestReachable: boolean;
    readonly wcagCtaContrastOk: boolean;
    readonly spatialSceneObserved: boolean;
    readonly b7WitnessSignatureVerified: boolean;
  };
  readonly metrics: Record<string, unknown>;
  readonly witnessReceipt: Record<string, unknown> | null;
  readonly witnessVerification: Record<string, unknown> | null;
  readonly failures: readonly Record<string, unknown>[];
  readonly tokensUsed: 0;
  readonly evidenceHash: string;
}

export interface Studio3dShipGateOutput {
  readonly schema: 'islx.studio3d.ship-gate/v1';
  readonly decision: 'MERIDIAN_READY' | 'BLOCKED_SLOP_OR_BUDGET';
  readonly ready: boolean;
  readonly blueprintId: string | null;
  readonly gates: {
    readonly blueprint: boolean;
    readonly antiSlop: boolean;
    readonly perfBudget: boolean;
    readonly visualWitness: boolean;
  };
  readonly blockers: readonly Record<string, unknown>[];
  readonly upstreamDigests: Record<string, string | null>;
  readonly sealedAt: string;
  readonly tokensUsed: 0;
  readonly evidenceHash: string;
}

export interface Studio3dPipelineResult {
  readonly packId: string;
  readonly packVersion: string;
  readonly manifestDigest: string;
  readonly contractDigest: string;
  readonly blueprint: Studio3dBlueprintOutput;
  readonly scaffold: Studio3dScaffoldOutput;
  readonly antiSlopAudit: Studio3dAntiSlopOutput;
  readonly perfBudget: Studio3dPerfBudgetOutput;
  readonly visualWitness: Studio3dVisualWitnessOutput;
  readonly shipGate: Studio3dShipGateOutput;
  readonly receipts: readonly Studio3dAbilityReceipt[];
}

export interface Studio3dAbilityPack {
  readonly manifest: Record<string, unknown>;
  readonly manifestDigest: string;
  readonly contractDigest: string;
  readonly publicKeyPem: string | null;
  readonly keyId: string | null;
  listAbilities(): readonly Record<string, unknown>[];
  invoke<T = Record<string, unknown>>(
    abilityId: string,
    input?: Record<string, unknown>,
    opts?: { readonly requestedAction?: string; readonly modelInvokeFn?: unknown; readonly bypassCache?: boolean },
  ): Promise<{ readonly output: T; readonly receipt: Studio3dAbilityReceipt }>;
  runPipeline(input?: Record<string, unknown>): Promise<Studio3dPipelineResult>;
  getReceipts(): readonly Studio3dAbilityReceipt[];
  verifyReceipt(receipt: Studio3dAbilityReceipt, publicKeyPem?: string | null): { readonly valid: boolean; readonly reason: string | null };
  clearCache(): void;
}

export interface CreateStudio3dPackOptions {
  readonly manifestPath?: string;
  readonly pinnedContractDigest?: string | null;
  readonly receiptSigner?: Studio3dKeyPair | false;
  readonly onReceipt?: ((receipt: Studio3dAbilityReceipt) => void) | null;
  readonly enableDeterministicCache?: boolean;
  readonly customExecutors?: Record<string, (input: Record<string, unknown>) => unknown> | null;
}

export declare class AbilityContractError extends Error {
  readonly code: string;
  readonly detail: Record<string, unknown>;
  constructor(code: string, message: string, detail?: Record<string, unknown>);
}

export declare function createStudio3dAbilityPack(options?: CreateStudio3dPackOptions): Studio3dAbilityPack;
export declare function exportStudio3dResolverSignatures(
  options?: CreateStudio3dPackOptions & { readonly pack?: Studio3dAbilityPack },
): CapabilitySignature[];
export declare function registerStudio3dPack(
  resolverOrSdk: CapabilityResolutionEngine | { readonly capabilities: { readonly register: (...args: unknown[]) => unknown } },
  options?: CreateStudio3dPackOptions & { readonly pack?: Studio3dAbilityPack },
): {
  readonly pack: Studio3dAbilityPack;
  readonly signatures: CapabilitySignature[];
  readonly capabilityIds: readonly string[];
};

export declare function runStudio3dBlueprint(input?: Studio3dBriefInput): Promise<Studio3dBlueprintOutput>;
export declare function runStudio3dScaffoldLanding(input?: Record<string, unknown>): Promise<Studio3dScaffoldOutput>;
export declare function runStudio3dAuditAntiSlop(input?: Record<string, unknown>): Promise<Studio3dAntiSlopOutput>;
export declare function runStudio3dPerfBudget(input?: Record<string, unknown>): Promise<Studio3dPerfBudgetOutput>;
export declare function runStudio3dVisualWitness(input?: Record<string, unknown>): Promise<Studio3dVisualWitnessOutput>;
export declare function runStudio3dShipGate(input?: Record<string, unknown>): Promise<Studio3dShipGateOutput>;

export declare function canonicalJson(value: unknown): string;
export declare function sha256Hex(value: unknown): string;
export declare function generateEd25519KeyPair(keyId?: string): Studio3dKeyPair;
export declare function signCanonicalPayload(payload: unknown, privateKeyPem: string, keyId: string): Studio3dSignatureBlock;
export declare function verifyCanonicalSignature(
  payload: unknown,
  signatureBlock: Studio3dSignatureBlock,
  publicKeyPem: string,
): { readonly valid: boolean; readonly reason: string | null };
export declare function validateAbilityPackManifest(
  manifest: Record<string, unknown>,
  manifestPath?: string | null,
): { readonly valid: boolean; readonly errors: readonly string[]; readonly manifestDigest: string };
export declare function loadAbilityPackManifest(manifestPath: string): {
  readonly manifest: Record<string, unknown>;
  readonly manifestPath: string;
  readonly manifestDigest: string;
  readonly contractPath: string;
  readonly contractDigest: string;
};
export declare function createAbilityReceipt(params: Record<string, unknown>): Studio3dAbilityReceipt;
export declare function verifyAbilityReceipt(
  receipt: Studio3dAbilityReceipt,
  publicKeyPem?: string | null,
): { readonly valid: boolean; readonly reason: string | null };
