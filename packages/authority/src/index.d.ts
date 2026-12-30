export type PermissionScope =
  | 'pure'
  | 'read_only'
  | 'propose_only'
  | 'workspace_write'
  | 'approval_gated'
  | 'privileged';

export interface Ed25519KeyPair {
  readonly keyId: string;
  readonly publicKey: unknown;
  readonly privateKey: unknown;
  readonly publicKeyPem: string;
  readonly privateKeyPem: string;
  readonly spkiBase64: string;
}

export interface ApprovalGrantInput {
  readonly packId?: string | null;
  readonly abilityId?: string | null;
  readonly capabilityId?: string;
  readonly scope?: PermissionScope | string;
  readonly actionType?: string;
  readonly targetDigest?: string | null;
  readonly approverId?: string | null;
  readonly actor?: string;
  readonly ttlMs?: number;
  readonly nowMs?: number;
  readonly nonce?: string | null;
  readonly privateKeyPem?: string | unknown;
  readonly keyId?: string | null;
}

export interface SignedApprovalGrant {
  readonly schema: 'islx.approval-grant/v1';
  readonly grantId: string;
  readonly nonce: string;
  readonly packId: string | null;
  readonly abilityId: string | null;
  readonly capabilityId: string;
  readonly scope: string;
  readonly actionType: string;
  readonly targetDigest: string | null;
  readonly approverId: string;
  readonly actor: string;
  readonly keyId: string;
  readonly issuerPublicKeyPem: string;
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly grant: Readonly<Record<string, unknown>>;
  readonly signature: {
    readonly algorithm: 'ed25519';
    readonly keyId: string;
    readonly payloadSha256: string;
    readonly signatureBase64: string;
  };
  readonly signatureBase64: string;
}

export interface VerifyGrantOptions {
  readonly expectedPackId?: string | null;
  readonly expectedAbilityId?: string | null;
  readonly expectedCapabilityId?: string | null;
  readonly capabilityId?: string | null;
  readonly expectedActionType?: string | null;
  readonly expectedTargetDigest?: string | null;
  readonly requiredScope?: PermissionScope | string | null;
  readonly consume?: boolean;
  readonly nowMs?: number;
}

export interface VerifyGrantResult {
  readonly ok: boolean;
  readonly valid: boolean;
  readonly code: string;
  readonly reason: string | null;
  readonly grantId?: string;
  readonly nonce?: string;
  readonly keyId?: string;
  readonly entryHash?: string | null;
  readonly seq?: number | null;
}

export interface RevocationTargetInput {
  readonly targetType?: 'key' | 'pack' | 'ability' | 'capability' | 'any';
  readonly targetId?: string;
  readonly keyId?: string;
  readonly packId?: string;
  readonly abilityId?: string;
  readonly capabilityId?: string;
  readonly reason?: string;
}

export interface RevocationQuery {
  readonly keyId?: string;
  readonly capabilityId?: string;
  readonly packId?: string;
  readonly abilityId?: string;
}

export interface LedgerIntegrityResult {
  readonly ok: boolean;
  readonly valid: boolean;
  readonly code: string;
  readonly reason?: string;
  readonly corruptedLine?: number;
  readonly entriesCount: number;
  readonly lastHash: string;
  readonly ledgerPath: string | null;
}

export interface SentinelBindings {
  readonly schema: 'islx.sentinel-bindings/v1';
  readonly workspaceRoot: string;
  readonly capturedAtMs: number;
  readonly contractSha256: string;
  readonly requirementSha256: string;
  readonly authorityScopeHash: string;
  readonly dependencySliceHash: string;
  readonly envSchemaHash: string;
  readonly leaseExpiresAtMs: number;
}

export interface SentinelCheckResult {
  readonly ok: boolean;
  readonly valid: boolean;
  readonly status: 'ASSUMPTIONS_HOLD' | 'ASSUMPTION_INVALIDATED';
  readonly code: string;
  readonly invalidatedAxes: readonly string[];
  readonly drifts: readonly string[];
  readonly expectedBindings: Partial<SentinelBindings> | null;
  readonly liveBindings: SentinelBindings | null;
}

export interface PinnedFetchOptions {
  readonly timeoutMs?: number;
  readonly method?: string;
  readonly maxRedirects?: number;
  readonly maxResponseBytes?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Buffer | null;
  readonly allowedDomains?: readonly string[] | null;
  readonly resolveDnsFn?: ((hostname: string) => Promise<readonly string[]>) | null;
  readonly transportRequestFn?: ((req: Record<string, unknown>) => Promise<{ status: number; headers: Record<string, string>; body: string }>) | null;
}

export interface PinnedFetchResult {
  readonly ok: boolean;
  readonly status: number;
  readonly finalUrl: string;
  readonly redirected: boolean;
  readonly durationMs: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly code: string;
  readonly error: string | null;
  readonly ssrfBlocked: boolean;
  readonly pinnedHops: readonly { url: string; pinnedIp: string; pinnedFamily: 4 | 6 }[];
}

export interface SandboxedPackStepOptions {
  readonly entryPath?: string | null;
  readonly moduleCode?: string | null;
  readonly exportName?: string;
  readonly input?: unknown;
  readonly allowedReadPaths?: readonly string[];
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly useSeatbelt?: boolean;
  readonly env?: Readonly<Record<string, string>>;
  readonly nodeExecPath?: string;
}

export interface SandboxedPackStepResult {
  readonly ok: boolean;
  readonly code: string;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly result: unknown;
  readonly durationMs: number;
  readonly sandboxMode: string;
  readonly reason: string | null;
}

export interface VolitionPathViolation {
  readonly path: string;
  readonly relPath: string;
  readonly verdict: string;
  readonly code: string;
  readonly reason: string;
  readonly matchedGlob: string | null;
  readonly quarantineArtifactPath?: string;
}

export interface VolitionCheckResult {
  readonly ok: boolean;
  readonly allowed: boolean;
  readonly verdict: string;
  readonly code: string;
  readonly permitted: readonly unknown[];
  readonly blocked: readonly VolitionPathViolation[];
  readonly quarantined: readonly VolitionPathViolation[];
}

export interface AuthorityEngineOptions {
  readonly ledgerDir?: string | null;
  readonly trustedPublicKeys?:
    | readonly (string | { keyId?: string; id?: string; publicKeyPem?: string; publicKey?: string; pem?: string })[]
    | Readonly<Record<string, string>>
    | ReadonlyMap<string, string>
    | null;
  readonly workspaceRoot?: string;
  readonly allowedDomains?: readonly string[] | null;
  readonly protectedGlobs?: readonly string[] | null;
  readonly signingKeyPair?: Partial<Ed25519KeyPair> | null;
  readonly quarantineDir?: string | null;
  readonly throwOnCorruptInit?: boolean;
}

export interface AuthorityEngine {
  readonly publicKeyPem: string;
  readonly keyId: string;
  readonly workspaceRoot: string;
  readonly allowedDomains: readonly string[] | null;
  readonly protectedGlobs: readonly string[];
  readonly ledger: DurableSecurityLedger;
  issueApprovalGrant(opts?: ApprovalGrantInput): SignedApprovalGrant;
  verifyAndConsumeGrant(
    grantOrOpts: SignedApprovalGrant | ({ signedGrant: SignedApprovalGrant } & VerifyGrantOptions),
    maybeOpts?: VerifyGrantOptions,
  ): VerifyGrantResult;
  revokeCapabilityOrKey(
    targetOrOpts: string | RevocationTargetInput,
    maybeReason?: string,
  ): {
    ok: boolean;
    revoked: boolean;
    targetType: string;
    targetId: string;
    target: string;
    reason: string;
    entryHash: string;
    seq: number;
  };
  isRevoked(queryOrId: string | RevocationQuery): boolean;
  checkRevocation(queryOrId: string | RevocationQuery): {
    ok: boolean;
    revoked: boolean;
    code: string;
    matches: readonly Record<string, unknown>[];
  };
  verifyLedgerIntegrity(): LedgerIntegrityResult;
  captureWorkspaceBindings(opts?: Record<string, unknown>): SentinelBindings;
  checkSentinel(opts?: {
    expectedBindings?: Partial<SentinelBindings> | null;
    pinnedBindings?: Partial<SentinelBindings> | null;
    liveBindings?: SentinelBindings | null;
    nowMs?: number;
  }): SentinelCheckResult;
  pinnedFetch(url: string, opts?: PinnedFetchOptions): Promise<PinnedFetchResult>;
  runSandboxedPackStep(opts?: SandboxedPackStepOptions): Promise<SandboxedPackStepResult>;
  checkVolitionPaths(
    pathsOrOpts:
      | string
      | readonly (string | { path: string; content?: string })[]
      | {
          paths?: readonly string[];
          proposedFiles?: readonly { path: string; content?: string }[];
          path?: string;
          content?: string;
          workspaceRoot?: string;
          protectedGlobs?: readonly string[];
          quarantineDir?: string | null;
          quarantine?: boolean;
          taskId?: string;
        },
    maybeOpts?: {
      workspaceRoot?: string;
      protectedGlobs?: readonly string[];
      quarantineDir?: string | null;
      quarantine?: boolean;
      taskId?: string;
    },
  ): VolitionCheckResult;
}

export declare const APPROVAL_GRANT_SCHEMA: 'islx.approval-grant/v1';
export declare const GENESIS_HASH: string;
export declare const SEATBELT_BIN: string;
export declare const SENTINEL_AXES: readonly string[];
export declare const DEFAULT_PROTECTED_GLOBS: readonly string[];

export declare class DurableSecurityLedger {
  constructor(opts?: { ledgerDir?: string | null; ledgerFileName?: string; throwOnCorruptInit?: boolean });
  verifyIntegrity(): LedgerIntegrityResult;
  isRevoked(queryOrId: string | RevocationQuery): boolean;
  checkRevocation(queryOrId: string | RevocationQuery): {
    ok: boolean;
    revoked: boolean;
    code: string;
    matches: readonly Record<string, unknown>[];
  };
}

export declare function createAuthorityEngine(opts?: AuthorityEngineOptions): AuthorityEngine;
export declare function generateEd25519KeyPair(keyId?: string | null): Ed25519KeyPair;
export declare function issueApprovalGrant(opts: ApprovalGrantInput): SignedApprovalGrant;
export declare function canonicalJson(value: unknown): string;
export declare function sha256Hex(value: unknown): string;
export declare function keyFingerprint(publicKeyPemOrKeyObject: unknown): string;
export declare function normalizeTrustedPublicKeys(
  trustedPublicKeys: AuthorityEngineOptions['trustedPublicKeys'],
): { byKeyId: Map<string, string>; pemSet: Set<string> };
export declare function signCanonicalPayload(
  payload: unknown,
  privateKeyPemOrObj: unknown,
  keyId?: string | null,
): { algorithm: 'ed25519'; keyId: string; payloadSha256: string; signatureBase64: string };
export declare function verifyCanonicalSignature(
  payload: unknown,
  signatureBlock: { algorithm?: string; keyId?: string; payloadSha256?: string; signatureBase64?: string } | null,
  publicKeyPem: string,
): { valid: boolean; reason: string | null };
export declare function isPrivateOrReservedIp(ip: string): boolean;
export declare function isDomainAllowed(hostname: string, allowedDomains: readonly string[] | null): boolean;
export declare function validatePublicTargetUrl(
  rawUrl: string,
  opts?: { allowedDomains?: readonly string[] | null; resolveDnsFn?: ((hostname: string) => Promise<readonly string[]>) | null },
): Promise<{ ok: boolean; code: string; reason?: string; host?: string; resolvedIps?: readonly string[]; pinnedIp?: string; pinnedFamily?: 4 | 6 }>;
export declare function singlePinnedSocketRequest(opts: {
  url: string;
  pinnedIp: string;
  pinnedFamily: 4 | 6;
  method?: string;
  timeoutMs?: number;
  maxResponseBytes?: number;
  headers?: Readonly<Record<string, string>>;
  body?: string | Buffer | null;
}): Promise<{ status: number; headers: Record<string, string>; body: string }>;
export declare function pinnedFetch(url: string, opts?: PinnedFetchOptions): Promise<PinnedFetchResult>;
export declare function buildSeatbeltProfile(opts?: { homeDir?: string; extraDeniedSubpaths?: readonly string[] }): string;
export declare function getNodePermissionFlag(nodeVersion?: string): '--permission' | '--experimental-permission';
export declare function isSeatbeltAvailable(): boolean;
export declare function isSensitivePath(targetPath: string): boolean;
export declare function runSandboxedPackStep(opts?: SandboxedPackStepOptions): Promise<SandboxedPackStepResult>;
export declare function computeWorkspaceBindings(opts?: Record<string, unknown>): SentinelBindings;
export declare function checkSentinel(opts?: Record<string, unknown>): SentinelCheckResult;
export declare function checkVolitionPaths(pathsOrOpts: unknown, maybeOpts?: Record<string, unknown>): VolitionCheckResult;
export declare function matchGlob(relPath: string, pattern: string): boolean;
