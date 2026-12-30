export interface WeakerPayload {
  readonly key: string;
  readonly was: readonly string[];
  readonly is: readonly string[];
}

export interface OwnerAmendmentReceipt {
  readonly schema: string;
  readonly payload: {
    readonly path: string;
    readonly functionName: string;
    readonly weakerKey: string;
    readonly wasRules: readonly string[];
    readonly isRules: readonly string[];
    readonly commitTreeHash: string;
    readonly specHash: string;
    readonly packVersionDigest: string;
    readonly identityBindingHash: string;
    readonly approvedBy: string;
    readonly biometricVerified: boolean;
    readonly approvedAt: string;
  };
  readonly attestation: {
    readonly payloadSha256: string;
    readonly publicKeyPem: string;
    readonly publicKeyFingerprint: string;
    readonly signatureBase64: string;
  };
}

export function hasGitConflictMarkers(text: string): boolean;
export function computePackVersionDigest(repoRoot: string): string;
export function computeRepoSpecHash(repoRoot: string, opts?: { readonly path?: string; readonly weaker?: { readonly key: string } | null }): string;
export function computeIdentityBindingHash(opts: { readonly commitTreeHash: string; readonly specHash: string; readonly packVersionDigest: string }): string;

export function mintOwnerAmendmentReceipt(opts: {
  readonly path: string;
  readonly functionName: string;
  readonly weaker: WeakerPayload;
  readonly repoRoot?: string | null;
  readonly commitTreeHash?: string | null;
  readonly specHash?: string | null;
  readonly packVersionDigest?: string | null;
  readonly approvedBy?: string;
  readonly biometricVerified?: boolean;
  readonly approvedAt?: string;
  readonly privateKeyPem: string;
  readonly publicKeyPem?: string | null;
}): OwnerAmendmentReceipt;

export function verifyOwnerAmendmentReceipt(
  receipt: unknown,
  opts: {
    readonly trustRoot: unknown;
    readonly repoRoot?: string | null;
    readonly requireBiometric?: boolean;
    readonly expectedPath?: string | null;
    readonly expectedWeakerKey?: string | null;
    readonly checkDrift?: boolean;
  },
): {
  readonly valid: boolean;
  readonly isPinned: boolean;
  readonly fingerprint: string | null;
  readonly reasons: readonly string[];
};

export function loadRepoTrustRoot(repoRoot: string): Record<string, unknown> | null;

export function loadAndVerifyRepoAmendmentReceipts(
  repoRoot: string,
  opts?: { readonly trustRoot?: unknown; readonly checkDrift?: boolean },
): {
  readonly trustRootPresent: boolean;
  readonly hasConflict?: boolean;
  readonly approvedByPath: Readonly<Record<string, readonly string[]>>;
  readonly verifiedReceipts: readonly Record<string, unknown>[];
  readonly rejectedReceipts: readonly { readonly path: string | null; readonly functionName: string | null; readonly reason: string }[];
};

export function mergeConflictedApprovalsJson(
  conflictedText: string,
  opts: { readonly trustRoot: unknown; readonly repoRoot?: string | null; readonly checkDrift?: boolean },
): {
  readonly schema: string;
  readonly receipts: readonly OwnerAmendmentReceipt[];
  readonly discardedCount: number;
};

export function writeOwnerAmendmentToRepo(repoRoot: string, receipt: OwnerAmendmentReceipt, opts?: { readonly trustRoot?: unknown }): string;

export function watchRepoApprovalsDebounced(
  repoRoot: string,
  onInvalidate: () => void,
  opts?: { readonly debounceMs?: number },
): { close(): void };
