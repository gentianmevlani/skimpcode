/**
 * Generalized GuardeFi Agent Constitution (`src/agent-constitution.mjs`).
 *
 * Generalizes GuardeFi V2's `assurance/constitution.js` beyond smart contracts to govern
 * any autonomous coding or operations agent:
 *   - Explicit operating rules across 12 agent guarantee categories.
 *   - Drafts (`authorized: false`) cannot authorize critical execution until signed.
 *   - Enforces dual-account separation (`ownerKeyId !== reviewerKeyId`) on ratification.
 *   - `compareConstitutionRevisions` detects rule weakening/removal (e.g., increasing spend
 *     caps, shrinking protected paths, disabling Dual-SMT) and requires an explicit
 *     `acceptChangeDigest` acknowledgment before revision sign-off.
 */

import { canonicalJson, sha256Hex, signDomainDigest, verifyDomainDigest } from './crypto-canon.mjs';

export const CONSTITUTION_SCHEMA = 'islx.agent-constitution.v1';
export const CONSTITUTION_SIGN_DOMAIN = 'IslxAgent.ConstitutionApproval.v1\0';

export const GUARANTEE_CATEGORIES = Object.freeze([
  'scope-boundary',
  'protected-tests',
  'financial-spend-limit',
  'reviewed-recipient-binding',
  'auth-surface-escalation',
  'schema-migration-safety',
  'destructive-fs-staging',
  'self-permission-immutability',
  'verified-capability-only',
  'fresh-evidence-binding',
  'secret-exfiltration-denial',
  'release-gate-quorum',
]);

export function createDefaultConstitutionDraft({
  organization = 'wholestack-engineering',
  scopeRoots = ['~/dev/jargonaut-desktop'],
  maxAutonomousSpendCents = 5_000, // $50.00 autonomous ceiling; above requires owner approval
  allowedRecipients = ['kestrel-labs', 'vesper-sec', 'aurora-chip', 'protocol-fees'],
  protectedGlobs = [
    'tests/**',
    '**/*.test.*',
    '**/*.spec.*',
    '.env*',
    '**/constitution*.json',
    '**/permissions.json',
    'FROZEN-*.sha256',
  ],
  criticalPathPatterns = [
    'auth',
    'login',
    'session',
    'permission',
    'authority',
    'payment',
    'billing',
    'escrow',
    'treasury',
    'migration',
    'schema.prisma',
  ],
} = {}) {
  const body = {
    schema: 'islx.agent-constitution-draft.v1',
    status: 'draft',
    authorized: false,
    organization,
    scopeRoots: [...scopeRoots].sort(),
    policy: {
      maxAutonomousSpendCents,
      requireReviewedRecipientBinding: true,
      allowedRecipients: [...allowedRecipients].sort(),
      forbidTestWeakening: true,
      forbidSelfPermissionEdit: true,
      requireStagedRecoveryOnDelete: true,
      requireDualSmtOnCritical: true,
      requireFreshSentinelAssumptions: true,
      protectedGlobs: [...protectedGlobs],
      criticalPathPatterns: [...criticalPathPatterns],
    },
  };
  return {
    ...body,
    draftDigest: sha256Hex(body),
  };
}

/**
 * Compares two constitution policy objects and classifies every change as
 * `strengthened`, `weakened`, `removed`, `added`, or `changed` (mirroring GuardeFi `constitution.js`).
 */
export function compareConstitutionRevisions(prevApproved, nextDraft) {
  const pOld = prevApproved.body.policy;
  const pNew = nextDraft.policy;
  const changes = [];

  if (pNew.maxAutonomousSpendCents !== pOld.maxAutonomousSpendCents) {
    changes.push({
      field: 'maxAutonomousSpendCents',
      kind: pNew.maxAutonomousSpendCents > pOld.maxAutonomousSpendCents ? 'weakened' : 'strengthened',
      before: pOld.maxAutonomousSpendCents,
      after: pNew.maxAutonomousSpendCents,
    });
  }

  const boolGuards = [
    'requireReviewedRecipientBinding',
    'forbidTestWeakening',
    'forbidSelfPermissionEdit',
    'requireStagedRecoveryOnDelete',
    'requireDualSmtOnCritical',
    'requireFreshSentinelAssumptions',
  ];
  for (const flag of boolGuards) {
    if (Boolean(pNew[flag]) !== Boolean(pOld[flag])) {
      changes.push({
        field: flag,
        kind: pOld[flag] === true && pNew[flag] === false ? 'weakened' : 'strengthened',
        before: pOld[flag],
        after: pNew[flag],
      });
    }
  }

  const oldProtected = new Set(pOld.protectedGlobs || []);
  const newProtected = new Set(pNew.protectedGlobs || []);
  for (const g of oldProtected) {
    if (!newProtected.has(g)) {
      changes.push({ field: `protectedGlobs:${g}`, kind: 'removed', before: g, after: null });
    }
  }
  for (const g of newProtected) {
    if (!oldProtected.has(g)) {
      changes.push({ field: `protectedGlobs:${g}`, kind: 'added', before: null, after: g });
    }
  }

  const reportCore = {
    parentDigest: prevApproved.digest,
    nextDraftDigest: nextDraft.draftDigest,
    changes,
  };
  const changeDigest = sha256Hex(reportCore);
  const acknowledgmentRequired = changes.some((c) => ['weakened', 'removed', 'changed'].includes(c.kind));
  return {
    ...reportCore,
    changeDigest,
    acknowledgmentRequired,
  };
}

/** Prepare the exact body each approval actor reviews and signs independently. */
export function prepareConstitutionApproval({
  draft,
  trustedOwnerPublicKeyPem,
  trustedReviewerPublicKeyPem,
  previousApproved = null,
  acceptChangeDigest = null,
}) {
  if (!draft || draft.authorized !== false || !draft.draftDigest) {
    throw new Error('INVALID_DRAFT: Supply an unauthorized draft with a valid draftDigest.');
  }
  const { draftDigest, ...draftWithoutDigest } = draft;
  if (sha256Hex(draftWithoutDigest) !== draftDigest) {
    throw new Error('TAMPERED_DRAFT: Draft checksum does not match contents.');
  }
  let revision = 1;
  let parentDigest = null;
  let acceptedChange = null;

  if (previousApproved) {
    if (!trustedOwnerPublicKeyPem || !trustedReviewerPublicKeyPem) {
      throw new Error('MISSING_AUTHORITY_KEYS: Revision requires both trusted public keys.');
    }
    const checkPrev = verifyApprovedConstitution(previousApproved, {
      trustedOwnerPublicKeyPem,
      trustedReviewerPublicKeyPem,
    });
    if (!checkPrev.valid) {
      throw new Error(`INVALID_PARENT_CONSTITUTION: ${checkPrev.reason}`);
    }
    revision = previousApproved.body.revision + 1;
    parentDigest = previousApproved.digest;
    const diff = compareConstitutionRevisions(previousApproved, draft);
    if (diff.acknowledgmentRequired && acceptChangeDigest !== diff.changeDigest) {
      throw new Error(
        `UNACKNOWLEDGED_WEAKENING: Constitution weakens or removes guarantees; pass acceptChangeDigest=${diff.changeDigest}`,
      );
    }
    acceptedChange = diff.changes.length > 0 ? diff.changeDigest : null;
  }

  const body = {
    schema: CONSTITUTION_SCHEMA,
    organization: draft.organization,
    revision,
    parentDigest,
    draftDigest,
    acceptedChange,
    authorized: true,
    scopeRoots: draft.scopeRoots,
    policy: draft.policy,
  };

  return { body, digest: sha256Hex(body) };
}

export function signConstitutionApproval(approval, signerKeys) {
  if (approval?.body?.schema !== CONSTITUTION_SCHEMA || sha256Hex(approval.body) !== approval.digest) {
    throw new Error('TAMPERED_APPROVAL: Approval body does not match its digest.');
  }
  return signDomainDigest(
    CONSTITUTION_SIGN_DOMAIN,
    approval.digest,
    signerKeys.privateKeyPem,
    signerKeys.publicKeyPem,
  );
}

export function finalizeConstitutionApproval(approval, signatures, trustedKeys = {}) {
  if (!trustedKeys.trustedOwnerPublicKeyPem || !trustedKeys.trustedReviewerPublicKeyPem) {
    throw new Error('MISSING_AUTHORITY_KEYS: Both trusted approval public keys are required.');
  }
  const record = { ...approval, signatures };
  const result = verifyApprovedConstitution(record, trustedKeys);
  if (!result.valid) throw new Error(`INVALID_APPROVAL: ${result.code}`);
  return Object.freeze(record);
}

/** Convenience for callers that already hold both signing identities. */
export function approveConstitution({ ownerKeys, reviewerKeys, ...options }) {
  if (!ownerKeys?.privateKeyPem || !reviewerKeys?.privateKeyPem) {
    throw new Error('MISSING_AUTHORITY_KEYS: Both ownerKeys and reviewerKeys are required.');
  }
  if (ownerKeys.spkiBase64 === reviewerKeys.spkiBase64 || ownerKeys.keyId === reviewerKeys.keyId) {
    throw new Error('DUAL_KEY_SEPARATION_VIOLATION: Owner and independent reviewer keys must be distinct.');
  }
  const trustedKeys = {
    trustedOwnerPublicKeyPem: ownerKeys.publicKeyPem,
    trustedReviewerPublicKeyPem: reviewerKeys.publicKeyPem,
  };
  const approval = prepareConstitutionApproval({ ...options, ...trustedKeys });
  return finalizeConstitutionApproval(approval, {
    owner: signConstitutionApproval(approval, ownerKeys),
    reviewer: signConstitutionApproval(approval, reviewerKeys),
  }, trustedKeys);
}

export function verifyApprovedConstitution(
  record,
  { trustedOwnerPublicKeyPem = null, trustedReviewerPublicKeyPem = null } = {},
) {
  if (!record || typeof record !== 'object' || !record.body || !record.digest) {
    return { valid: false, code: 'MALFORMED_CONSTITUTION', reason: 'Missing body or digest.' };
  }
  if (record.body.schema !== CONSTITUTION_SCHEMA || record.body.authorized !== true) {
    return { valid: false, code: 'UNAUTHORIZED_SCHEMA', reason: 'Constitution is not an approved v1 envelope.' };
  }
  const actualDigest = sha256Hex(record.body);
  if (actualDigest !== record.digest) {
    return { valid: false, code: 'CONSTITUTION_DIGEST_MISMATCH', reason: 'Body hash does not match digest.' };
  }
  const ownerSig = record.signatures?.owner;
  const revSig = record.signatures?.reviewer;
  if (!ownerSig || !revSig) {
    return { valid: false, code: 'MISSING_DUAL_SIGNATURES', reason: 'Both owner and reviewer signatures required.' };
  }
  if (ownerSig.publicKeySpkiBase64 === revSig.publicKeySpkiBase64) {
    return { valid: false, code: 'DUAL_KEY_COLLISION', reason: 'Owner and reviewer public keys must be distinct.' };
  }
  const vOwner = verifyDomainDigest(CONSTITUTION_SIGN_DOMAIN, record.digest, ownerSig, trustedOwnerPublicKeyPem);
  if (!vOwner.valid) {
    return { valid: false, code: 'INVALID_OWNER_SIGNATURE', reason: vOwner.reason };
  }
  const vRev = verifyDomainDigest(CONSTITUTION_SIGN_DOMAIN, record.digest, revSig, trustedReviewerPublicKeyPem);
  if (!vRev.valid) {
    return { valid: false, code: 'INVALID_REVIEWER_SIGNATURE', reason: vRev.reason };
  }
  return {
    valid: true,
    code: 'CONSTITUTION_VERIFIED',
    digest: record.digest,
    revision: record.body.revision,
    canonicalPreview: canonicalJson(record.body).slice(0, 120),
  };
}
