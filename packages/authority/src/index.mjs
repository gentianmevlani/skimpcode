/**
 * @islx/authority — Consolidated Authority Boundaries & Containment (`src/index.mjs`).
 *
 * Unifies SkimpCode's four production security boundaries:
 *   1. Durable append-only hash-chained (`prevHash -> entryHash`) fsynced JSONL ledger
 *      for single-use Ed25519 approval grants (TTL + replay nonce) and revocations.
 *   2. Process Sandbox Runner (`runSandboxedPackStep`) combining Node `--permission`
 *      / `--experimental-permission` with macOS `sandbox-exec` Seatbelt profiles.
 *   3. TOCTOU-free Pinned-IP HTTP/HTTPS Egress (`pinnedFetch`) blocking private/loopback/
 *      link-local/cloud-metadata IPv4 & IPv6 addresses and DNS rebinding across redirects.
 *   4. 6-Axis Sentinel Bindings (`checkSentinel`) & Volition Protected-Path Guard
 *      (`checkVolitionPaths`) blocking/quarantining protected test & `FROZEN-*` writes.
 */

import { createPublicKey } from 'node:crypto';
import { resolve } from 'node:path';
import {
  APPROVAL_GRANT_SCHEMA,
  DurableSecurityLedger,
  GENESIS_HASH,
  canonicalJson,
  generateEd25519KeyPair,
  issueApprovalGrant as issueRawApprovalGrant,
  keyFingerprint,
  normalizeTrustedPublicKeys,
  sha256Hex,
  signCanonicalPayload,
  verifyAndConsumeGrantWithLedger,
  verifyCanonicalSignature,
} from './durable-ledger.mjs';
import {
  isDomainAllowed,
  isPrivateOrReservedIp,
  pinnedFetch as executePinnedFetch,
  singlePinnedSocketRequest,
  validatePublicTargetUrl,
} from './pinned-egress.mjs';
import {
  SEATBELT_BIN,
  buildSeatbeltProfile,
  getNodePermissionFlag,
  isSeatbeltAvailable,
  isSensitivePath,
  runSandboxedPackStep as executeSandboxedPackStep,
} from './sandbox-runner.mjs';
import {
  DEFAULT_PROTECTED_GLOBS,
  SENTINEL_AXES,
  checkSentinel as evaluateSentinel,
  checkVolitionPaths as evaluateVolitionPaths,
  computeWorkspaceBindings,
  matchGlob,
} from './sentinel-volition.mjs';

function resolveSigningPair(signingKeyPair) {
  if (!signingKeyPair) {
    return generateEd25519KeyPair('authority-default');
  }
  if (signingKeyPair.publicKeyPem && signingKeyPair.privateKeyPem) {
    return {
      keyId: signingKeyPair.keyId || keyFingerprint(signingKeyPair.publicKeyPem),
      publicKeyPem: signingKeyPair.publicKeyPem,
      privateKeyPem: signingKeyPair.privateKeyPem,
      publicKey: signingKeyPair.publicKey || createPublicKey(signingKeyPair.publicKeyPem),
      privateKey: signingKeyPair.privateKey || signingKeyPair.privateKeyPem,
    };
  }
  const pubPem = signingKeyPair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const privPem = signingKeyPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  return {
    keyId: signingKeyPair.keyId || keyFingerprint(pubPem),
    publicKeyPem: pubPem,
    privateKeyPem: privPem,
    publicKey: signingKeyPair.publicKey,
    privateKey: signingKeyPair.privateKey,
  };
}

/**
 * Creates a consolidated SkimpCode Authority Engine.
 */
export function createAuthorityEngine({
  ledgerDir = null,
  trustedPublicKeys = null,
  workspaceRoot = process.cwd(),
  allowedDomains = null,
  protectedGlobs = DEFAULT_PROTECTED_GLOBS,
  signingKeyPair = null,
  quarantineDir = null,
  throwOnCorruptInit = true,
} = {}) {
  const resolvedWorkspace = resolve(workspaceRoot || process.cwd());
  const resolvedProtectedGlobs =
    Array.isArray(protectedGlobs) && protectedGlobs.length > 0
      ? [...protectedGlobs]
      : [...DEFAULT_PROTECTED_GLOBS];

  const defaultKeys = resolveSigningPair(signingKeyPair);
  const trustedKeys = normalizeTrustedPublicKeys(trustedPublicKeys);

  // Register the engine's own signing key as trusted if caller passed signingKeyPair
  // or did not pass an explicit trustedPublicKeys list (keeps standalone SDK ergonomics).
  const hasExplicitTrusted =
    (Array.isArray(trustedPublicKeys) && trustedPublicKeys.length > 0) ||
    (trustedPublicKeys instanceof Map && trustedPublicKeys.size > 0) ||
    (trustedPublicKeys &&
      typeof trustedPublicKeys === 'object' &&
      !Array.isArray(trustedPublicKeys) &&
      Object.keys(trustedPublicKeys).length > 0);

  if (signingKeyPair || !hasExplicitTrusted) {
    trustedKeys.byKeyId.set(defaultKeys.keyId, defaultKeys.publicKeyPem);
    trustedKeys.byKeyId.set(keyFingerprint(defaultKeys.publicKeyPem), defaultKeys.publicKeyPem);
    trustedKeys.pemSet.add(defaultKeys.publicKeyPem);
  }

  const ledger = new DurableSecurityLedger({
    ledgerDir,
    throwOnCorruptInit,
  });

  return {
    publicKeyPem: defaultKeys.publicKeyPem,
    keyId: defaultKeys.keyId,
    workspaceRoot: resolvedWorkspace,
    allowedDomains: allowedDomains ? [...allowedDomains] : null,
    protectedGlobs: resolvedProtectedGlobs,
    ledger,

    issueApprovalGrant(opts = {}) {
      return issueRawApprovalGrant({
        ...opts,
        privateKeyPem: opts.privateKeyPem || defaultKeys.privateKeyPem,
        keyId: opts.keyId || (opts.privateKeyPem ? null : defaultKeys.keyId),
      });
    },

    verifyAndConsumeGrant(grantOrOpts, maybeOpts = {}) {
      return verifyAndConsumeGrantWithLedger({
        ledger,
        trustedKeys,
        grantOrOpts,
        maybeOpts,
      });
    },

    revokeCapabilityOrKey(targetOrOpts, maybeReason = 'revoked_by_authority') {
      let targetType = 'any';
      let targetId = null;
      let reason = maybeReason;

      if (typeof targetOrOpts === 'string') {
        targetId = targetOrOpts;
      } else if (targetOrOpts && typeof targetOrOpts === 'object') {
        reason = targetOrOpts.reason || maybeReason;
        if (targetOrOpts.targetId) {
          targetType = targetOrOpts.targetType || 'any';
          targetId = targetOrOpts.targetId;
        } else if (targetOrOpts.keyId) {
          targetType = 'key';
          targetId = targetOrOpts.keyId;
        } else if (targetOrOpts.packId) {
          targetType = 'pack';
          targetId = targetOrOpts.packId;
        } else if (targetOrOpts.abilityId) {
          targetType = 'ability';
          targetId = targetOrOpts.abilityId;
        } else if (targetOrOpts.capabilityId) {
          targetType = 'capability';
          targetId = targetOrOpts.capabilityId;
        }
      }

      const entry = ledger.recordRevocation({ targetType, targetId, reason });
      return {
        ok: true,
        revoked: true,
        targetType,
        targetId,
        target: targetId,
        reason,
        entryHash: entry.entryHash,
        seq: entry.seq,
      };
    },

    isRevoked(queryOrId) {
      return ledger.isRevoked(queryOrId);
    },

    checkRevocation(queryOrId) {
      return ledger.checkRevocation(queryOrId);
    },

    verifyLedgerIntegrity() {
      return ledger.verifyIntegrity();
    },

    captureWorkspaceBindings(opts = {}) {
      return computeWorkspaceBindings({
        workspaceRoot: resolvedWorkspace,
        allowedDomains,
        protectedGlobs: resolvedProtectedGlobs,
        ...opts,
      });
    },

    checkSentinel(opts = {}) {
      return evaluateSentinel({
        workspaceRoot: resolvedWorkspace,
        allowedDomains,
        protectedGlobs: resolvedProtectedGlobs,
        ...opts,
      });
    },

    pinnedFetch(url, opts = {}) {
      return executePinnedFetch(url, {
        allowedDomains: opts.allowedDomains !== undefined ? opts.allowedDomains : allowedDomains,
        ...opts,
      });
    },

    runSandboxedPackStep(opts = {}) {
      return executeSandboxedPackStep(opts);
    },

    checkVolitionPaths(pathsOrOpts, maybeOpts = {}) {
      return evaluateVolitionPaths(pathsOrOpts, {
        workspaceRoot: resolvedWorkspace,
        protectedGlobs: resolvedProtectedGlobs,
        quarantineDir,
        ...maybeOpts,
      });
    },
  };
}

export {
  APPROVAL_GRANT_SCHEMA,
  DEFAULT_PROTECTED_GLOBS,
  DurableSecurityLedger,
  GENESIS_HASH,
  SEATBELT_BIN,
  SENTINEL_AXES,
  buildSeatbeltProfile,
  canonicalJson,
  computeWorkspaceBindings,
  evaluateSentinel as checkSentinel,
  evaluateVolitionPaths as checkVolitionPaths,
  executePinnedFetch as pinnedFetch,
  executeSandboxedPackStep as runSandboxedPackStep,
  generateEd25519KeyPair,
  getNodePermissionFlag,
  isDomainAllowed,
  isPrivateOrReservedIp,
  isSeatbeltAvailable,
  isSensitivePath,
  issueRawApprovalGrant as issueApprovalGrant,
  keyFingerprint,
  matchGlob,
  normalizeTrustedPublicKeys,
  sha256Hex,
  signCanonicalPayload,
  singlePinnedSocketRequest,
  validatePublicTargetUrl,
  verifyCanonicalSignature,
};
