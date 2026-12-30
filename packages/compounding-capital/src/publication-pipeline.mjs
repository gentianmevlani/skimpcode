/**
 * Pillar 4: Private-by-Default Capture & Controlled Publication Security Boundary
 * (`packages/compounding-capital/src/publication-pipeline.mjs`).
 *
 * Enforces strict epistemic and security boundaries across three distribution scopes:
 *   1. `WORKSPACE_LOCAL` — Default destination for all automatic capture (`publicationCleared: false`).
 *   2. `ORG_PRIVATE`     — Shared within an organization; requires workspace-path stripping, secret
 *                          scanning, independent vector validation, and org-owner signature.
 *   3. `PUBLIC_COMMONS`  — Worldwide distribution; additionally requires proprietary constant/term
 *                          hygiene, symbolic parameterization audit, and explicit separate publication
 *                          authorization (`approverKey !== captureKey`).
 *
 * Explicitly treats de-specialization as a necessary mechanical transformation, NEVER as sufficient
 * proof that proprietary business logic has been cleared for public release.
 */

import {
  canonicalJson,
  sha256Hex,
  signDomainDigest,
} from '../../../islx-agent-runtime/src/crypto-canon.mjs';
import { executeCapabilityBundle, verifyCapabilityBundleIntegrity } from './computational-graph.mjs';
import {
  compileSemanticCapability,
  defineSemanticCapabilityContract,
} from './semantic-contracts.mjs';

export const VISIBILITY_TIERS = Object.freeze({
  WORKSPACE_LOCAL: 'WORKSPACE_LOCAL',
  ORG_PRIVATE: 'ORG_PRIVATE',
  PUBLIC_COMMONS: 'PUBLIC_COMMONS',
});

export const PUBLICATION_AUTH_DOMAIN = 'IslxPublicationAuthorization.v1\0';

const FILESYSTEM_PATH_PATTERNS = [
  /\/Users\/[A-Za-z0-9._-]+/g,
  /\/home\/[A-Za-z0-9._-]+/g,
  /\/private\/var\/folders\/[A-Za-z0-9._/-]+/g,
  /[A-Za-z]:\\[Users|Projects|Workspace][\\A-Za-z0-9._-]+/g,
];

const SECRET_AND_TOKEN_PATTERNS = [
  { id: 'PRIVATE_KEY_PEM', rx: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { id: 'API_SECRET_TOKEN', rx: /\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|csk-[A-Za-z0-9_-]{16,})\b/ },
  { id: 'PROCESS_ENV_ACCESS', rx: /\bprocess\.env\.[A-Za-z0-9_]+\b/ },
  { id: 'DOTENV_REFERENCE', rx: /(?:^|[\s"'/])\.env(?:\.[A-Za-z0-9_-]+)?\b/ },
];

const INTERNAL_HOST_PATTERNS = [
  /\b[a-z0-9.-]+\.(?:internal|corp|lan|localdomain)\b/i,
  /\b[A-Za-z0-9._%+-]+@(?!example\.com\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/,
];

const ALLOWED_STANDARD_CONSTANTS = new Set([-1, 0, 1, 2, 10, 60, 100, 1000, 10000, 1000000]);

/**
 * Symbolic De-Specialization Pass (`parameterizeProprietaryConstants`):
 *
 * Lifts proprietary hardcoded numeric constants inside a workspace-captured JS capability into
 * explicit typed semantic input parameters, recompiles & re-proves the generalized capability in
 * Dual-SMT (`Z3` + `cvc5` + 0-import Wasm), and explicitly marks `proprietaryRemovalGuaranteed: false`
 * so human/owner publication approval is still mandatory!
 */
export async function parameterizeProprietaryConstants({
  sourceBundle,
  newCapId,
  newVersion = '1.0.0',
  parameterizations = [], // [{ literalValue: number, paramName: string, semanticType, islPreconditionClause, smtPreconditionClause }]
  updatedIslNormativeContract,
  updatedPostconditionsSmt = null,
  updatedConservationLawsSmt = null,
  publisherId = 'sanitized-publisher',
  publisherKeys,
} = {}) {
  if (!Array.isArray(parameterizations) || parameterizations.length === 0) {
    throw new Error('parameterizeProprietaryConstants requires at least one constant parameterization.');
  }
  const rawEsm = String(sourceBundle?.artifacts?.portableEsmJs || '').replace(/^export\s+/, '');
  if (!rawEsm) {
    throw new Error('Source bundle does not contain portableEsmJs source for symbolic parameterization.');
  }

  // Parse header `function fnName(p1, p2) { ... }`
  const headerMatch = rawEsm.match(/^(\s*function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*\{)([\s\S]*)\}\s*$/);
  if (!headerMatch) {
    throw new Error('Unable to parse function signature for symbolic parameterization.');
  }

  const fnName = headerMatch[2];
  const existingParams = headerMatch[3]
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  let body = headerMatch[4];

  const addedParams = [];
  for (const spec of parameterizations) {
    if (!spec?.paramName || typeof spec.literalValue !== 'number') {
      throw new Error('Each parameterization requires numeric `literalValue` and `paramName`.');
    }
    if (existingParams.includes(spec.paramName) || addedParams.includes(spec.paramName)) {
      throw new Error(`Duplicate symbolic parameter name "${spec.paramName}".`);
    }
    const litRx = new RegExp(`(?<![A-Za-z0-9_.])${spec.literalValue}(?![A-Za-z0-9_.])`, 'g');
    if (!litRx.test(body)) {
      return {
        ok: false,
        code: 'PROPRIETARY_CONSTANT_NOT_FOUND',
        reason: `Expected literal ${spec.literalValue} was not found in "${fnName}" body.`,
      };
    }
    body = body.replace(litRx, spec.paramName);
    addedParams.push(spec.paramName);
  }

  const generalizedJs = `function ${fnName}(${[...existingParams, ...addedParams].join(', ')}) {${body}}`;
  const oldSc = sourceBundle.manifest.semanticContract;

  const generalizedSemanticContract = defineSemanticCapabilityContract({
    capId: newCapId || oldSc.capId,
    version: newVersion,
    inputs: [
      ...oldSc.inputs,
      ...parameterizations.map((p) => ({
        name: p.paramName,
        semanticType: p.semanticType,
      })),
    ],
    output: oldSc.output,
    assumptions: oldSc.assumptions,
    preconditionsSmt: [
      ...oldSc.preconditionsSmt,
      ...parameterizations.map((p) => p.smtPreconditionClause).filter(Boolean),
    ],
    postconditionsSmt: updatedPostconditionsSmt || oldSc.postconditionsSmt,
    conservationLawsSmt: updatedConservationLawsSmt || oldSc.conservationLawsSmt,
    stateDependencies: oldSc.stateDependencies,
    authority: oldSc.authority,
  });

  const recompiled = await compileSemanticCapability({
    capId: newCapId || oldSc.capId,
    version: newVersion,
    candidateJs: generalizedJs,
    islNormativeContract: updatedIslNormativeContract,
    semanticContract: generalizedSemanticContract,
    publisherId,
    publisherKeys,
  });

  if (!recompiled.ok) return recompiled;

  return {
    ok: true,
    generalizedBundle: recompiled,
    deSpecializationReport: {
      liftedConstantsCount: parameterizations.length,
      addedParameters: addedParams,
      deSpecialized: true,
      proprietaryRemovalGuaranteed: false,
      publicationClearanceStatus: 'REQUIRES_LEAKAGE_SCAN_AND_EXPLICIT_OWNER_APPROVAL',
    },
  };
}

/**
 * Scans a capability bundle for workspace paths, secrets, internal hostnames/emails,
 * forbidden organization terms, and unparameterized proprietary constants.
 */
export function scanCapabilityForPublicationBoundary(
  bundle,
  {
    targetTier = VISIBILITY_TIERS.PUBLIC_COMMONS,
    forbiddenTerms = [],
    enforceConstantHygiene = targetTier === VISIBILITY_TIERS.PUBLIC_COMMONS,
    allowedDomainConstants = [],
  } = {},
) {
  const findings = [];
  const serializedForScan = JSON.stringify({
    manifest: bundle?.manifest,
    portableEsmJs: bundle?.artifacts?.portableEsmJs || '',
    portablePython: bundle?.artifacts?.portablePython || '',
    normativeContractSource: bundle?.artifacts?.normativeContractSource || '',
  });

  for (const rx of FILESYSTEM_PATH_PATTERNS) {
    const matches = serializedForScan.match(rx);
    if (matches && matches.length > 0) {
      findings.push({
        code: 'WORKSPACE_FILESYSTEM_PATH_LEAK',
        detail: `Detected local path fingerprint: ${matches[0]}`,
      });
    }
  }

  for (const { id, rx } of SECRET_AND_TOKEN_PATTERNS) {
    if (rx.test(serializedForScan)) {
      findings.push({
        code: `SECRET_OR_ENV_LEAK:${id}`,
        detail: `Detected secret/credential pattern (${id}).`,
      });
    }
  }

  for (const rx of INTERNAL_HOST_PATTERNS) {
    const m = serializedForScan.match(rx);
    if (m) {
      findings.push({
        code: 'INTERNAL_IDENTITY_OR_HOST_LEAK',
        detail: `Detected internal hostname or email address: ${m[0]}`,
      });
    }
  }

  for (const term of forbiddenTerms) {
    if (term && serializedForScan.toLowerCase().includes(String(term).toLowerCase())) {
      findings.push({
        code: 'PROPRIETARY_TERM_DETECTED',
        detail: `Detected restricted organization identifier "${term}".`,
      });
    }
  }

  if (enforceConstantHygiene && bundle?.artifacts?.portableEsmJs) {
    const allowedSet = new Set([...ALLOWED_STANDARD_CONSTANTS, ...allowedDomainConstants]);
    const esmBody = String(bundle.artifacts.portableEsmJs);
    const numLiterals = [...esmBody.matchAll(/(?<![A-Za-z0-9_])(-?\d+)(?![A-Za-z0-9_])/g)].map((m) =>
      Number(m[1]),
    );
    for (const num of numLiterals) {
      if (!allowedSet.has(num) && Math.abs(num) > 10) {
        findings.push({
          code: 'UNPARAMETERIZED_MAGIC_CONSTANT',
          detail: `Hardcoded numeric constant ${num} in implementation must be symbolically parameterized or explicitly whitelisted as a public constant.`,
        });
      }
    }
  }

  return {
    ok: findings.length === 0,
    targetTier,
    findings,
  };
}

/**
 * Multi-Tier Controlled Capability Registry (`TieredPublicationPipeline`):
 *   - Stores `WORKSPACE_LOCAL` captures privately by default.
 *   - Requires leakage scan + independent behavioral validation + separate cryptographic
 *     publication authorization (`approverKey !== captureKey`) before promoting to
 *     `ORG_PRIVATE` or `PUBLIC_COMMONS`.
 *   - Appends every release to an immutable SHA-256 hash-chained version history ledger.
 */
export class TieredPublicationPipeline {
  constructor() {
    this.tiers = {
      [VISIBILITY_TIERS.WORKSPACE_LOCAL]: new Map(),
      [VISIBILITY_TIERS.ORG_PRIVATE]: new Map(),
      [VISIBILITY_TIERS.PUBLIC_COMMONS]: new Map(),
    };
    this.versionLineageLedger = []; // append-only SHA-256 hash chain
  }

  captureWorkspaceLocal(bundle, { captureAgentPublicKeyPem = null } = {}) {
    const check = verifyCapabilityBundleIntegrity(bundle);
    if (!check.ok) {
      throw new Error(`Cannot capture invalid bundle: ${check.reason}`);
    }
    const entry = {
      bundle,
      visibility: VISIBILITY_TIERS.WORKSPACE_LOCAL,
      publicationCleared: false,
      captureAgentPublicKeyPem: captureAgentPublicKeyPem || bundle.publisherPublicKeyPem,
      capturedAtIso: new Date().toISOString(),
    };
    this.tiers[VISIBILITY_TIERS.WORKSPACE_LOCAL].set(bundle.key, entry);
    return entry;
  }

  exportFromTier(key, tier = VISIBILITY_TIERS.PUBLIC_COMMONS) {
    if (tier === VISIBILITY_TIERS.WORKSPACE_LOCAL) {
      return {
        ok: false,
        code: 'WORKSPACE_LOCAL_EXPORT_FORBIDDEN',
        reason: 'Workspace-local capabilities are private by default and cannot be exported externally without publication clearance.',
      };
    }
    const entry = this.tiers[tier]?.get(key);
    if (!entry || !entry.publicationCleared) {
      return {
        ok: false,
        code: 'PUBLICATION_NOT_AUTHORIZED',
        reason: `Capability "${key}" is not authorized in tier "${tier}".`,
      };
    }
    return {
      ok: true,
      tier,
      publishedBundle: entry.bundle,
      publicationCertificate: entry.publicationCertificate,
      lineageEntryHash: entry.lineageEntryHash,
    };
  }

  /**
   * Promotes a capability across the publication security boundary into `ORG_PRIVATE` or `PUBLIC_COMMONS`.
   */
  async authorizeAndPublish({
    bundle,
    targetTier = VISIBILITY_TIERS.PUBLIC_COMMONS,
    independentTestVectors = [], // [{ inputs: { ... }, expectedOutput }]
    forbiddenTerms = [],
    allowedDomainConstants = [],
    enforceConstantHygiene = targetTier === VISIBILITY_TIERS.PUBLIC_COMMONS,
    captureAgentPublicKeyPem = null,
    publicationApproverId,
    publicationApproverKeys,
  } = {}) {
    if (targetTier !== VISIBILITY_TIERS.ORG_PRIVATE && targetTier !== VISIBILITY_TIERS.PUBLIC_COMMONS) {
      return {
        ok: false,
        code: 'INVALID_PUBLICATION_TIER',
        reason: `Target tier must be ORG_PRIVATE or PUBLIC_COMMONS (got "${targetTier}").`,
      };
    }

    // 1. Cryptographic & Dual-SMT bundle verification
    const integrity = verifyCapabilityBundleIntegrity(bundle);
    if (!integrity.ok) return integrity;

    // 2. Explicit Human / Owner Publication Authorization Boundary (`approver !== captureSession`)
    if (!publicationApproverId || !publicationApproverKeys?.privateKeyPem || !publicationApproverKeys?.publicKeyPem) {
      return {
        ok: false,
        code: 'PUBLICATION_AUTHORIZATION_REQUIRED',
        reason: 'Publishing beyond WORKSPACE_LOCAL requires explicit `publicationApproverId` and Ed25519 `publicationApproverKeys`.',
      };
    }
    const originCaptureKey = captureAgentPublicKeyPem || bundle.publisherPublicKeyPem;
    if (originCaptureKey && publicationApproverKeys.publicKeyPem === originCaptureKey) {
      return {
        ok: false,
        code: 'SEPARATE_PUBLICATION_AUTHORITY_REQUIRED',
        reason: 'Publication approver key must be distinct from the automatic capture session key.',
      };
    }

    // 3. Secret, workspace path, internal identity & magic-constant leakage gate
    const scan = scanCapabilityForPublicationBoundary(bundle, {
      targetTier,
      forbiddenTerms,
      allowedDomainConstants,
      enforceConstantHygiene,
    });
    if (!scan.ok) {
      return {
        ok: false,
        code: 'PUBLICATION_LEAKAGE_GATE_BLOCKED',
        reason: `Publication blocked by ${scan.findings.length} security/privacy finding(s).`,
        findings: scan.findings,
      };
    }

    // 4. Independent clean-room behavioral vector validation
    if (!Array.isArray(independentTestVectors) || independentTestVectors.length < 3) {
      return {
        ok: false,
        code: 'INDEPENDENT_BEHAVIORAL_VECTORS_REQUIRED',
        reason: 'Publication requires at least 3 independent behavioral validation vectors.',
      };
    }
    for (let i = 0; i < independentTestVectors.length; i += 1) {
      const vec = independentTestVectors[i];
      const exec = await executeCapabilityBundle(bundle, vec.inputs);
      if (!exec.ok || exec.result !== vec.expectedOutput) {
        return {
          ok: false,
          code: 'INDEPENDENT_BEHAVIORAL_VALIDATION_FAILED',
          reason: `Vector #${i} failed: expected ${JSON.stringify(vec.expectedOutput)}, got ${exec.ok ? JSON.stringify(exec.result) : exec.reason}.`,
          failedVectorIndex: i,
        };
      }
    }

    // 5. Sign Publication Authorization Certificate & append to immutable SHA-256 lineage ledger
    const prevLineageHash =
      this.versionLineageLedger.length > 0
        ? this.versionLineageLedger[this.versionLineageLedger.length - 1].entryHash
        : '0'.repeat(64);

    const certPayload = {
      schema: 'islx.publication-authorization/v1',
      capKey: bundle.key,
      bundleSha256: bundle.bundleSha256,
      targetTier,
      approvedBy: publicationApproverId,
      approverFingerprint: sha256Hex(publicationApproverKeys.publicKeyPem).slice(0, 16),
      publisherFingerprint: bundle.manifest.publisherFingerprint,
      independentVectorsVerified: independentTestVectors.length,
      leakageFindingsCount: 0,
      prevLineageHash,
      authorizedAtIso: new Date().toISOString(),
    };
    const certHash = sha256Hex(canonicalJson(certPayload));
    const signature = signDomainDigest(
      PUBLICATION_AUTH_DOMAIN,
      certHash,
      publicationApproverKeys.privateKeyPem,
      publicationApproverKeys.publicKeyPem,
    );

    const publicationCertificate = {
      payload: certPayload,
      certHash,
      approverPublicKeyPem: publicationApproverKeys.publicKeyPem,
      signature,
    };

    const lineageEntry = {
      seq: this.versionLineageLedger.length,
      prevLineageHash,
      capKey: bundle.key,
      version: bundle.manifest.version,
      bundleSha256: bundle.bundleSha256,
      targetTier,
      certHash,
    };
    const entryHash = sha256Hex(canonicalJson(lineageEntry));
    const sealedLineageEntry = Object.freeze({ ...lineageEntry, entryHash });
    this.versionLineageLedger.push(sealedLineageEntry);

    const publishedRecord = {
      bundle,
      visibility: targetTier,
      publicationCleared: true,
      publicationCertificate,
      lineageEntryHash: entryHash,
    };
    this.tiers[targetTier].set(bundle.key, publishedRecord);

    return {
      ok: true,
      targetTier,
      capKey: bundle.key,
      bundleSha256: bundle.bundleSha256,
      publicationCertificate,
      lineageEntry: sealedLineageEntry,
    };
  }

  verifyVersionLineageChain() {
    let expectedPrev = '0'.repeat(64);
    for (let i = 0; i < this.versionLineageLedger.length; i += 1) {
      const item = this.versionLineageLedger[i];
      if (item.seq !== i || item.prevLineageHash !== expectedPrev) {
        return { ok: false, brokenAtSeq: i, reason: 'Broken prevLineageHash link.' };
      }
      const { entryHash, ...rest } = item;
      if (sha256Hex(canonicalJson(rest)) !== entryHash) {
        return { ok: false, brokenAtSeq: i, reason: 'Tampered lineage entry digest.' };
      }
      expectedPrev = entryHash;
    }
    return { ok: true, entriesVerified: this.versionLineageLedger.length };
  }
}
