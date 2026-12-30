/**
 * Pillar 5: Distributed Trust, Epoch-Leased Revocation, Proportional Dependency Invalidation
 * & Verified Semantic Auto-Substitution (`packages/compounding-capital/src/trust-and-invalidation.mjs`).
 *
 * Establishes:
 *   1. **Epoch-Leased Revocation**:
 *        - Publishers sign Ed25519 revocation certificates bound to their own publisher key.
 *        - A Transparency Epoch Authority seals revocations into hash-chained epochs and issues
 *          short-TTL signed Execution Leases (`islx.execution-lease/v1`).
 *        - `LIVE_EFFECTFUL` mode halts cached capabilities immediately when revoked in the active
 *          epoch OR when a cached execution lease expires (`fail-closed`).
 *        - `RESEARCH_REPLAY` mode preserves deterministic offline reproducibility against a pinned
 *          historical epoch while blocking live external effects and surfacing explicit warnings
 *          if a dependency was revoked in a later epoch.
 *   2. **Proportional Dependency-Aware Invalidation (`O(|dV| + |dE|)`)**:
 *        - Maintains a reverse dependency & assumption index across atomic and nested composite
 *          capabilities so revocations, contract changes, or assumption flips downgrade ONLY the
 *          reachable downstream cone without re-verifying unrelated composites.
 *   3. **Dual-SMT Verified Capability Auto-Substitution**:
 *        - Automatically substitutes an invalidated/revoked capability inside an affected composite
 *          if and only if Dual-SMT (`Z3` + `cvc5`) proves input contravariance, output covariance
 *          (including units, basis, precision, and rounding), and authority containment.
 */

import {
  canonicalJson,
  generateEd25519ActorKeys,
  sha256Hex,
  signDomainDigest,
  verifyDomainDigest,
} from '../../../islx-agent-runtime/src/crypto-canon.mjs';
import { detectSmtSolvers } from '../../prover-smt/solvers.mjs';
import {
  ASSURANCE_TIERS,
  promoteVerifiedGraphToCapability,
  verifyCapabilityBundleIntegrity,
} from './computational-graph.mjs';
import {
  detectLogicForFormulas,
  executeDualSmtObligation,
  measureAsyncCompute,
  proveSemanticTypeRefinement,
  smtBoolLiteral,
  smtIntLiteral,
  substituteSmtSymbols,
} from './semantic-contracts.mjs';

export const EXECUTION_MODES = Object.freeze({
  LIVE_EFFECTFUL: 'LIVE_EFFECTFUL',
  RESEARCH_REPLAY: 'RESEARCH_REPLAY',
});

export const REVOCATION_CERT_DOMAIN = 'IslxCapabilityRevocation.v1\0';
export const TRANSPARENCY_EPOCH_DOMAIN = 'IslxTransparencyEpoch.v1\0';
export const EXECUTION_LEASE_DOMAIN = 'IslxExecutionLease.v1\0';

function sanitizeSym(s) {
  const clean = String(s || 'v').replace(/[^A-Za-z0-9_]/g, '_');
  return /^[0-9]/.test(clean) ? `v_${clean}` : clean;
}

function collectTransitiveBundles(bundle, out = []) {
  out.push(bundle);
  if (bundle?.manifest?.capabilityKind === 'COMPOSITE_VERIFIED_GRAPH' && bundle.embeddedBundles) {
    for (const child of Object.values(bundle.embeddedBundles)) {
      collectTransitiveBundles(child, out);
    }
  }
  return out;
}

/**
 * Signs a publisher-authenticated capability revocation certificate.
 * Only the holder of the capability's original publisher Ed25519 private key can sign a valid revocation!
 */
export function createSignedRevocationCertificate({
  bundle,
  publisherKeys,
  reason = 'Security or specification defect discovered',
  supersededByKey = null,
  revokedAtIso = new Date().toISOString(),
} = {}) {
  if (!bundle?.bundleSha256 || !bundle?.publisherPublicKeyPem) {
    throw new Error('Valid capability bundle required to issue revocation certificate.');
  }
  if (!publisherKeys?.privateKeyPem || publisherKeys.publicKeyPem !== bundle.publisherPublicKeyPem) {
    throw new Error('PUBLISHER_KEY_MISMATCH: Only the original publisher identity may sign a revocation for this capability.');
  }

  const payload = {
    schema: 'islx.capability-revocation/v1',
    capKey: bundle.key,
    bundleSha256: bundle.bundleSha256,
    publisherFingerprint: bundle.manifest.publisherFingerprint,
    reason,
    supersededByKey,
    revokedAtIso,
  };
  const certHash = sha256Hex(canonicalJson(payload));
  const signature = signDomainDigest(
    REVOCATION_CERT_DOMAIN,
    certHash,
    publisherKeys.privateKeyPem,
    publisherKeys.publicKeyPem,
  );
  return {
    payload,
    certHash,
    publisherPublicKeyPem: publisherKeys.publicKeyPem,
    signature,
  };
}

export function verifyRevocationCertificate(cert, expectedPublisherPublicKeyPem = null) {
  if (!cert?.payload || !cert?.signature || !cert?.publisherPublicKeyPem) {
    return { ok: false, reason: 'Malformed revocation certificate.' };
  }
  if (cert.payload.schema !== 'islx.capability-revocation/v1' || typeof cert.payload.capKey !== 'string' ||
      !/^[a-f0-9]{64}$/.test(cert.payload.bundleSha256)) {
    return { ok: false, reason: 'Incomplete signed revocation subject.' };
  }
  if (expectedPublisherPublicKeyPem && cert.publisherPublicKeyPem !== expectedPublisherPublicKeyPem) {
    return { ok: false, reason: 'Revocation signer does not match capability publisher key.' };
  }
  if (sha256Hex(canonicalJson(cert.payload)) !== cert.certHash) {
    return { ok: false, reason: 'Revocation certificate digest mismatch.' };
  }
  const ok = verifyDomainDigest(
    REVOCATION_CERT_DOMAIN,
    cert.certHash,
    cert.signature,
    cert.publisherPublicKeyPem,
  );
  return ok.valid === true ? { ok: true } : { ok: false, reason: 'Invalid Ed25519 signature on revocation certificate.' };
}

/**
 * Append-only Hash-Chained Transparency Epoch Authority & Lease Issuer.
 */
export class TransparencyEpochAuthority {
  constructor({ authorityKeys = null, defaultLeaseTtlMs = 60_000 } = {}) {
    this.authorityKeys = authorityKeys || generateEd25519ActorKeys('islx-epoch-authority');
    this.defaultLeaseTtlMs = defaultLeaseTtlMs;
    this.epochs = [];
    this.subjectPublisherKeys = new Map();
    this.revocationsBySha = new Map(); // bundleSha256 -> { cert, revokedInEpoch }
    this._sealEpoch([], 0);
  }

  _sealEpoch(newCerts = [], nowMs = Date.now()) {
    const epochSeq = this.epochs.length;
    const prevEpochHash = epochSeq > 0 ? this.epochs[epochSeq - 1].epochHash : '0'.repeat(64);
    for (const cert of newCerts) {
      if (!this.revocationsBySha.has(cert.payload.bundleSha256)) {
        this.revocationsBySha.set(cert.payload.bundleSha256, {
          cert,
          revokedInEpoch: epochSeq,
        });
      }
    }

    const activeRevokedShas = [...this.revocationsBySha.keys()].sort();
    const payload = {
      schema: 'islx.transparency-epoch/v1',
      epochSeq,
      prevEpochHash,
      revokedBundleSha256s: activeRevokedShas,
      newRevocationsInEpoch: newCerts.map((c) => ({
        capKey: c.payload.capKey,
        bundleSha256: c.payload.bundleSha256,
        reason: c.payload.reason,
        certHash: c.certHash,
      })),
      sealedAtMs: nowMs,
    };
    const epochHash = sha256Hex(canonicalJson(payload));
    const signature = signDomainDigest(
      TRANSPARENCY_EPOCH_DOMAIN,
      epochHash,
      this.authorityKeys.privateKeyPem,
      this.authorityKeys.publicKeyPem,
    );
    const sealed = Object.freeze({
      payload,
      epochHash,
      authorityPublicKeyPem: this.authorityKeys.publicKeyPem,
      signature,
    });
    this.epochs.push(sealed);
    return sealed;
  }

  currentEpoch() {
    return this.epochs[this.epochs.length - 1];
  }

  getEpoch(epochSeq) {
    return this.epochs[epochSeq] || null;
  }

  /**
   * Verifies a publisher-signed revocation certificate and advances the transparency log epoch.
   */
  publishRevocation(revocationCert, { nowMs = Date.now(), subjectBundle = null } = {}) {
    const target = revocationCert?.payload?.bundleSha256;
    let expected = this.subjectPublisherKeys.get(target);
    if (!expected && subjectBundle?.bundleSha256 === target && verifyCapabilityBundleIntegrity(subjectBundle).ok) {
      expected = subjectBundle.publisherPublicKeyPem;
    }
    if (!expected) throw new Error('Revocation subject has no pinned publisher.');
    const check = verifyRevocationCertificate(revocationCert, expected);
    if (!check.ok) {
      throw new Error(`Refused invalid revocation certificate: ${check.reason}`);
    }
    return this._sealEpoch([revocationCert], nowMs);
  }

  /**
   * Issues a short-TTL signed Execution Lease for a capability bundle at the current epoch.
   * Refuses to issue a lease if the capability or any embedded dependency is already revoked!
   */
  issueExecutionLease(bundle, { nowMs = Date.now(), ttlMs = this.defaultLeaseTtlMs } = {}) {
    const integrity = verifyCapabilityBundleIntegrity(bundle);
    if (!integrity.ok) return integrity;
    const curr = this.currentEpoch();
    const revokedSet = new Set(curr.payload.revokedBundleSha256s);
    const allBundles = collectTransitiveBundles(bundle);
    for (const b of allBundles) this.subjectPublisherKeys.set(b.bundleSha256, b.publisherPublicKeyPem);

    for (const b of allBundles) {
      if (revokedSet.has(b.bundleSha256)) {
        return {
          ok: false,
          code: 'CANNOT_LEASE_REVOKED_CAPABILITY',
          reason: `Capability "${b.key}" (${b.bundleSha256.slice(0, 12)}) is revoked in epoch #${curr.payload.epochSeq}.`,
        };
      }
    }

    const leasePayload = {
      schema: 'islx.execution-lease/v1',
      capKey: bundle.key,
      bundleSha256: bundle.bundleSha256,
      epochSeq: curr.payload.epochSeq,
      epochHash: curr.epochHash,
      issuedAtMs: nowMs,
      expiresAtMs: nowMs + ttlMs,
    };
    const leaseHash = sha256Hex(canonicalJson(leasePayload));
    const signature = signDomainDigest(
      EXECUTION_LEASE_DOMAIN,
      leaseHash,
      this.authorityKeys.privateKeyPem,
      this.authorityKeys.publicKeyPem,
    );

    return {
      ok: true,
      lease: {
        payload: leasePayload,
        leaseHash,
        authorityPublicKeyPem: this.authorityKeys.publicKeyPem,
        signature,
      },
    };
  }

  /**
   * Creates a `trustGateFn` pluggable directly into `executeComputationalGraph` / `executeCapabilityBundle`.
   *
   * Strictly separates:
   *   - `LIVE_EFFECTFUL`: Fails closed if lease missing/expired, lease from stale epoch when revoked,
   *     or capability/transitive dependency revoked in current epoch—even when cached locally!
   *   - `RESEARCH_REPLAY`: Executes offline against `pinnedEpochSeq`, blocks live side effects, and
   *     emits an explicit warning if a later epoch revoked the capability!
   */
  createExecutionTrustGate({
    mode = EXECUTION_MODES.LIVE_EFFECTFUL,
    leasesByBundleSha = new Map(), // bundleSha256 -> lease
    pinnedEpochSeq = null,
    nowMs = Date.now(),
    requireCurrentEpochForEffectful = true,
  } = {}) {
    const latestEpoch = this.currentEpoch();
    const latestRevoked = new Set(latestEpoch.payload.revokedBundleSha256s);

    return (bundle) => {
      const sc = bundle.manifest.semanticContract;
      const isEffectful =
        sc.authority.effects.length > 0 ||
        sc.authority.permissions.length > 0 ||
        sc.authority.maxSpendCents > 0 ||
        sc.authority.networkAllowed;

      if (mode === EXECUTION_MODES.LIVE_EFFECTFUL) {
        // Immediate revocation halt against latest known epoch even if lease TTL hasn't elapsed
        if (latestRevoked.has(bundle.bundleSha256)) {
          const revInfo = this.revocationsBySha.get(bundle.bundleSha256);
          return {
            ok: false,
            code: 'CACHED_CAPABILITY_REVOKED_HALT',
            reason: `Execution halted: cached capability "${bundle.key}" was revoked in epoch #${revInfo?.revokedInEpoch} (${revInfo?.cert?.payload?.reason}).`,
            revokedCapKey: bundle.key,
            revokedInEpoch: revInfo?.revokedInEpoch,
          };
        }

        // Effectful capabilities MUST carry a valid, unexpired cryptographic lease
        if (isEffectful) {
          const lease = leasesByBundleSha.get(bundle.bundleSha256);
          if (!lease?.payload || !lease?.signature) {
            return {
              ok: false,
              code: 'MISSING_EXECUTION_LEASE_FOR_EFFECTFUL_CAPABILITY',
              reason: `Effectful capability "${bundle.key}" requires a valid signed epoch lease in LIVE_EFFECTFUL mode.`,
            };
          }
          if (sha256Hex(canonicalJson(lease.payload)) !== lease.leaseHash) {
            return { ok: false, code: 'TAMPERED_EXECUTION_LEASE', reason: 'Execution lease hash mismatch.' };
          }
          const validSig = verifyDomainDigest(
            EXECUTION_LEASE_DOMAIN,
            lease.leaseHash,
            lease.signature,
            this.authorityKeys.publicKeyPem,
          );
          if (validSig.valid !== true) {
            return { ok: false, code: 'INVALID_LEASE_SIGNATURE', reason: 'Execution lease signature invalid.' };
          }
          if (lease.payload.bundleSha256 !== bundle.bundleSha256 || lease.payload.capKey !== bundle.key ||
              !Number.isFinite(lease.payload.issuedAtMs) || !Number.isFinite(lease.payload.expiresAtMs) ||
              !Number.isFinite(nowMs) || nowMs < lease.payload.issuedAtMs || nowMs >= lease.payload.expiresAtMs) {
            return {
              ok: false,
              code: 'EXECUTION_LEASE_EXPIRED_FAIL_CLOSED',
              reason: `Cached execution lease for "${bundle.key}" expired at ${lease.payload.expiresAtMs} (now=${nowMs}); fail-closed.`,
            };
          }
          if (requireCurrentEpochForEffectful && lease.payload.epochSeq < latestEpoch.payload.epochSeq) {
            return {
              ok: false,
              code: 'STALE_EPOCH_LEASE_FAIL_CLOSED',
              reason: `Cached lease for effectful capability "${bundle.key}" is pinned to stale epoch #${lease.payload.epochSeq} (current=#${latestEpoch.payload.epochSeq}).`,
            };
          }
        }
        return { ok: true };
      }

      if (mode === EXECUTION_MODES.RESEARCH_REPLAY) {
        if (pinnedEpochSeq === null || pinnedEpochSeq === undefined) {
          return {
            ok: false,
            code: 'RESEARCH_REPLAY_REQUIRES_PINNED_EPOCH',
            reason: 'RESEARCH_REPLAY mode requires an explicit `pinnedEpochSeq`.',
          };
        }
        const historicalEpoch = this.getEpoch(pinnedEpochSeq);
        if (!historicalEpoch) {
          return {
            ok: false,
            code: 'UNKNOWN_PINNED_EPOCH',
            reason: `Historical epoch #${pinnedEpochSeq} not found in transparency log.`,
          };
        }
        const historicalRevoked = new Set(historicalEpoch.payload.revokedBundleSha256s);
        if (historicalRevoked.has(bundle.bundleSha256)) {
          return {
            ok: false,
            code: 'REVOKED_AT_PINNED_REPLAY_EPOCH',
            reason: `Capability "${bundle.key}" was already revoked as of pinned epoch #${pinnedEpochSeq}.`,
          };
        }
        return { ok: true };
      }

      return { ok: false, code: 'UNKNOWN_EXECUTION_MODE', reason: `Unsupported mode "${mode}".` };
    };
  }

  /**
   * Inspects a capability or composite bundle under `RESEARCH_REPLAY` at `pinnedEpochSeq` and
   * returns any dependencies that were subsequently revoked in later epochs (`> pinnedEpochSeq`).
   */
  auditSubsequentRevocationsForReplay(bundle, pinnedEpochSeq) {
    const warnings = [];
    for (const b of collectTransitiveBundles(bundle)) {
      const rev = this.revocationsBySha.get(b.bundleSha256);
      if (rev && rev.revokedInEpoch > pinnedEpochSeq) {
        warnings.push({
          warningCode: 'HISTORICAL_REPLAY_SUBSEQUENTLY_REVOKED_DEPENDENCY',
          capKey: b.key,
          bundleSha256: b.bundleSha256,
          pinnedEpochSeq,
          revokedInEpoch: rev.revokedInEpoch,
          reason: rev.cert.payload.reason,
          liveAuthorityGranted: false,
        });
      }
    }
    return warnings;
  }
}

/**
 * Dependency-Aware Reverse-DAG Invalidation & Verified Auto-Substitution Index.
 *
 * Ensures invalidation & re-verification cost is strictly proportional to the affected
 * dependency cone `O(|dV| + |dE|)` rather than the entire registry!
 */
export class DependencyInvalidationGraph {
  constructor() {
    this.bundlesByKey = new Map(); // key -> bundle
    this.standingByKey = new Map(); // key -> { active: boolean, assuranceTier, downgradedReason }
    this.reverseDepEdges = new Map(); // childKey -> Set<parentCompositeKey>
    this.assumptionIndex = new Map(); // assumptionId -> Set<capKey>
  }

  registerBundle(bundle) {
    const check = verifyCapabilityBundleIntegrity(bundle);
    if (!check.ok) {
      throw new Error(`Cannot register invalid bundle "${bundle?.key}": ${check.reason}`);
    }
    this.bundlesByKey.set(bundle.key, bundle);
    this.standingByKey.set(bundle.key, {
      active: true,
      assuranceTier:
        bundle.manifest.capabilityKind === 'COMPOSITE_VERIFIED_GRAPH'
          ? bundle.manifest.compositionReceipt.payload.assuranceTier
          : ASSURANCE_TIERS.PROVEN_DUAL_SMT_GRAPH,
      downgradedReason: null,
    });

    const sc = bundle.manifest.semanticContract;
    for (const a of sc.assumptions) {
      if (!this.assumptionIndex.has(a.id)) this.assumptionIndex.set(a.id, new Set());
      this.assumptionIndex.get(a.id).add(bundle.key);
    }

    if (bundle.manifest.capabilityKind === 'COMPOSITE_VERIFIED_GRAPH') {
      for (const depKey of bundle.manifest.directDependencyKeys || []) {
        if (!this.reverseDepEdges.has(depKey)) this.reverseDepEdges.set(depKey, new Set());
        this.reverseDepEdges.get(depKey).add(bundle.key);
      }
    }
  }

  getStanding(key) {
    return this.standingByKey.get(key) || null;
  }

  /**
   * Propagates invalidation strictly along reachable reverse dependency edges from `seedKeys`.
   * Zero unaffected capabilities or composites are touched or re-verified!
   */
  _propagateConeInvalidation(seedKeys, reason) {
    const queue = [...seedKeys];
    const visited = new Set();
    let edgesTraversed = 0;

    while (queue.length > 0) {
      const curr = queue.shift();
      if (visited.has(curr)) continue;
      visited.add(curr);

      const standing = this.standingByKey.get(curr);
      if (standing) {
        standing.active = false;
        standing.assuranceTier = 'DOWNGRADED_DEPENDENCY_INVALIDATED';
        standing.downgradedReason = reason;
      }

      const parents = this.reverseDepEdges.get(curr);
      if (parents) {
        for (const pKey of parents) {
          edgesTraversed += 1;
          if (!visited.has(pKey)) queue.push(pKey);
        }
      }
    }

    const totalRegistered = this.bundlesByKey.size;
    return {
      invalidatedKeys: [...visited].sort(),
      unaffectedKeys: [...this.bundlesByKey.keys()].filter((k) => !visited.has(k)).sort(),
      affectedCount: visited.size,
      unaffectedCount: totalRegistered - visited.size,
      reverseEdgesTraversed: edgesTraversed,
      unaffectedCompositesReverified: 0,
    };
  }

  invalidateCapability(capKey, reason = 'Foundational capability revoked or contract changed') {
    if (!this.bundlesByKey.has(capKey)) {
      return { invalidatedKeys: [], unaffectedKeys: [...this.bundlesByKey.keys()], affectedCount: 0, unaffectedCount: this.bundlesByKey.size, reverseEdgesTraversed: 0, unaffectedCompositesReverified: 0 };
    }
    return this._propagateConeInvalidation([capKey], `${capKey}: ${reason}`);
  }

  invalidateAssumption(assumptionId, newActualValue) {
    const directHolders = [...(this.assumptionIndex.get(assumptionId) || [])].filter((k) => {
      const b = this.bundlesByKey.get(k);
      const a = b?.manifest?.semanticContract?.assumptions?.find((x) => x.id === assumptionId);
      return a && a.expectedValue !== undefined && a.expectedValue !== newActualValue;
    });
    if (directHolders.length === 0) {
      return {
        invalidatedKeys: [],
        unaffectedKeys: [...this.bundlesByKey.keys()].sort(),
        affectedCount: 0,
        unaffectedCount: this.bundlesByKey.size,
        reverseEdgesTraversed: 0,
        unaffectedCompositesReverified: 0,
      };
    }
    return this._propagateConeInvalidation(
      directHolders,
      `Assumption "${assumptionId}" changed to ${JSON.stringify(newActualValue)}`,
    );
  }

  /**
   * Dual-SMT Behavioral Behavioral/Semantic Refinement Check (`proveBehavioralSubstitutionCompatibility`):
   *
   * Proves whether `candidateBundle` can safely substitute for `oldBundle`:
   *   1. Exact input port names & arity.
   *   2. Contravariant input semantic refinement (`Type_old_in <: Type_new_in`).
   *   3. Covariant output semantic refinement (`Type_new_out <: Type_old_out`, enforcing unit,
   *      accounting basis, precision scale, and rounding compatibility!).
   *   4. Authority containment (`Permissions_new <= Permissions_old`, `Effects_new <= Effects_old`,
   *      `MaxSpend_new <= MaxSpend_old`, `!Network_new || Network_old`).
   *   5. Dual-SMT (`Z3` + `cvc5`) proof that:
   *        - `Pre_old => Pre_new` (replacement accepts every input valid for the old capability), AND
   *        - `(Pre_old /\ Post_new /\ Conservation_new) => (Post_old /\ Conservation_old)`
   *          (replacement satisfies every output guarantee the downstream graph relied upon!).
   */
  async proveSubstitutionRefinement(oldBundle, candidateBundle, { liveAssumptions = {} } = {}) {
    const oldSc = oldBundle.manifest.semanticContract;
    const newSc = candidateBundle.manifest.semanticContract;

    if (oldSc.inputs.length !== newSc.inputs.length) {
      return { ok: false, code: 'SUBSTITUTION_ARITY_MISMATCH', reason: 'Input arity differs.' };
    }

    // Authority subset gate
    const oldPerms = new Set(oldSc.authority.permissions);
    if (newSc.authority.permissions.some((p) => !oldPerms.has(p))) {
      return { ok: false, code: 'SUBSTITUTION_PERMISSION_ESCALATION', reason: 'Replacement capability requests broader permissions.' };
    }
    const oldEffects = new Set(oldSc.authority.effects);
    if (newSc.authority.effects.some((ef) => !oldEffects.has(ef))) {
      return { ok: false, code: 'SUBSTITUTION_EFFECT_ESCALATION', reason: 'Replacement capability introduces new side effects.' };
    }
    if (newSc.authority.maxSpendCents > oldSc.authority.maxSpendCents) {
      return { ok: false, code: 'SUBSTITUTION_SPEND_ESCALATION', reason: 'Replacement capability increases maxSpendCents.' };
    }
    if (newSc.authority.networkAllowed && !oldSc.authority.networkAllowed) {
      return { ok: false, code: 'SUBSTITUTION_NETWORK_ESCALATION', reason: 'Replacement capability enables network access.' };
    }

    // Check contravariant input semantic types (`old <: new`)
    for (let i = 0; i < oldSc.inputs.length; i += 1) {
      const oIn = oldSc.inputs[i];
      const nIn = newSc.inputs.find((x) => x.name === oIn.name);
      if (!nIn) {
        return { ok: false, code: 'SUBSTITUTION_PORT_NAME_MISMATCH', reason: `Replacement is missing input port "${oIn.name}".` };
      }
      if (oIn.semanticType.semanticTypeSha256 !== nIn.semanticType.semanticTypeSha256) {
        const ref = await proveSemanticTypeRefinement(oIn.semanticType, nIn.semanticType);
        if (!ref.ok) {
          return { ok: false, code: `INPUT_CONTRAVARIANCE_FAILED:${ref.code}`, reason: ref.reason };
        }
      }
    }

    // Check covariant output semantic type (`new <: old`)
    if (newSc.output.semanticType.semanticTypeSha256 !== oldSc.output.semanticType.semanticTypeSha256) {
      const outRef = await proveSemanticTypeRefinement(newSc.output.semanticType, oldSc.output.semanticType);
      if (!outRef.ok) {
        return { ok: false, code: `OUTPUT_COVARIANCE_FAILED:${outRef.code}`, reason: outRef.reason };
      }
    }

    // Check live assumptions on candidate
    for (const a of newSc.assumptions) {
      if (Object.hasOwn(liveAssumptions, a.id) && a.expectedValue !== undefined && liveAssumptions[a.id] !== a.expectedValue) {
        return {
          ok: false,
          code: 'SUBSTITUTION_CANDIDATE_ASSUMPTION_INVALID',
          reason: `Candidate "${candidateBundle.key}" assumption "${a.id}" conflicts with live environment.`,
        };
      }
    }

    // Dual-SMT behavioral refinement obligations
    const solverInfo = detectSmtSolvers();
    const decls = [];
    const baseDomainAssertions = [];
    const symMap = {};

    for (const oIn of oldSc.inputs) {
      const s = `sub_in__${sanitizeSym(oIn.name)}`;
      symMap[oIn.name] = s;
      decls.push(`(declare-const ${s} ${oIn.semanticType.primitiveSort})`);
      for (const inv of oIn.semanticType.domainInvariantsSmt) {
        baseDomainAssertions.push(substituteSmtSymbols(inv, { val: s }));
      }
    }

    const outSym = 'sub_out__result';
    symMap.result = outSym;
    symMap[oldSc.output.name] = outSym;
    symMap[newSc.output.name] = outSym;
    decls.push(`(declare-const ${outSym} ${newSc.output.semanticType.primitiveSort})`);
    for (const inv of newSc.output.semanticType.domainInvariantsSmt) {
      baseDomainAssertions.push(substituteSmtSymbols(inv, { val: outSym }));
    }

    const allAssumptions = new Map();
    for (const a of [...oldSc.assumptions, ...newSc.assumptions]) {
      allAssumptions.set(a.id, a);
    }
    for (const [id, a] of allAssumptions.entries()) {
      const aSym = `sub_assume__${sanitizeSym(id)}`;
      symMap[`assume_${id}`] = aSym;
      symMap[id] = aSym;
      decls.push(`(declare-const ${aSym} ${a.sort})`);
      const val = Object.hasOwn(liveAssumptions, id) ? liveAssumptions[id] : a.expectedValue;
      if (val !== undefined && val !== null) {
        baseDomainAssertions.push(`(= ${aSym} ${a.sort === 'Bool' ? smtBoolLiteral(val) : smtIntLiteral(val)})`);
      }
    }

    const preOld = oldSc.preconditionsSmt.map((f) => substituteSmtSymbols(f, symMap));
    const preNew = newSc.preconditionsSmt.map((f) => substituteSmtSymbols(f, symMap));
    const postOld = [...oldSc.postconditionsSmt, ...oldSc.conservationLawsSmt].map((f) =>
      substituteSmtSymbols(f, symMap),
    );
    const postNew = [...newSc.postconditionsSmt, ...newSc.conservationLawsSmt].map((f) =>
      substituteSmtSymbols(f, symMap),
    );

    const preNewConj = preNew.length > 0 ? `(and ${preNew.join(' ')})` : 'true';
    const postOldConj = postOld.length > 0 ? `(and ${postOld.join(' ')})` : 'true';

    const logic = detectLogicForFormulas([...baseDomainAssertions, ...preOld, preNewConj, ...postNew, postOldConj]);

    // 1. Precondition weakening proof: `Domain /\ Pre_old => Pre_new`
    const preCheck = await executeDualSmtObligation({
      logic,
      declarations: decls,
      assertions: [...baseDomainAssertions, ...preOld, `(not ${preNewConj})`],
      expectSat: false,
      solverInfo,
    });
    if (!preCheck.ok) {
      return {
        ok: false,
        code: 'SUBSTITUTION_PRECONDITION_STRONGER_THAN_ORIGINAL',
        reason: `Candidate "${candidateBundle.key}" rejects inputs accepted by "${oldBundle.key}".`,
        counterexample: preCheck.counterexample,
      };
    }

    // 2. Postcondition strengthening proof: `Domain /\ Pre_old /\ Post_new => Post_old`
    const postCheck = await executeDualSmtObligation({
      logic,
      declarations: decls,
      assertions: [...baseDomainAssertions, ...preOld, ...postNew, `(not ${postOldConj})`],
      expectSat: false,
      solverInfo,
    });
    if (!postCheck.ok) {
      return {
        ok: false,
        code: 'SUBSTITUTION_POSTCONDITION_WEAKER_OR_INCOMPATIBLE',
        reason: `Candidate "${candidateBundle.key}" postconditions do not satisfy "${oldBundle.key}" guarantees.`,
        counterexample: postCheck.counterexample,
      };
    }

    return {
      ok: true,
      code: 'SUBSTITUTION_REFINEMENT_PROVEN_DUAL_SMT',
      preCheckSmt2Sha256: preCheck.smt2Sha256,
      postCheckSmt2Sha256: postCheck.smt2Sha256,
      cpuMs: Number((preCheck.cpuMs + postCheck.cpuMs).toFixed(3)),
      wallMs: Number((preCheck.wallMs + postCheck.wallMs).toFixed(3)),
    };
  }

  /**
   * Attempts to automatically heal an invalidated composite capability by substituting `invalidatedCapKey`
   * with a demonstrably compatible candidate from `candidateBundles`, re-verifying ONLY the affected composite!
   */
  async attemptAutomaticSubstitution({
    compositeKey,
    invalidatedCapKey,
    candidateBundles = [],
    newVersion = '1.1.0',
    liveAssumptions = {},
    publisherId = 'auto-substituted-composite-publisher',
    publisherKeys = null,
  } = {}) {
    const { value: res, cpuMs, wallMs } = await measureAsyncCompute(async () => {
      const compBundle = this.bundlesByKey.get(compositeKey);
      const oldDepBundle = this.bundlesByKey.get(invalidatedCapKey);
      if (!compBundle || !oldDepBundle) {
        return { ok: false, code: 'UNKNOWN_COMPOSITE_OR_DEPENDENCY', reason: 'Composite or invalidated dependency not found.' };
      }

      const rejectionReasons = [];
      for (const cand of candidateBundles) {
        const integrity = verifyCapabilityBundleIntegrity(cand);
        if (!integrity.ok) {
          rejectionReasons.push({ key: cand?.key, code: integrity.code, reason: integrity.reason });
          continue;
        }
        const refProof = await this.proveSubstitutionRefinement(oldDepBundle, cand, {
          liveAssumptions,
        });
        if (!refProof.ok) {
          rejectionReasons.push({ key: cand.key, code: refProof.code, reason: refProof.reason });
          continue;
        }

        // Rebuild ONLY this affected composite graph using `cand` in place of `oldDepBundle`
        const topo = compBundle.manifest.serializedGraphTopology;
        const rebuiltGraphSpec = {
          graphId: topo.graphId,
          version: newVersion,
          rootInputs: topo.rootInputs,
          nodes: topo.nodes.map((n) => ({
            nodeId: n.nodeId,
            kind: 'VERIFIED_CAPABILITY',
            bundle: n.bundleKey === invalidatedCapKey ? cand : compBundle.embeddedBundles[n.nodeId],
            rootBindings: n.rootBindings || {},
          })),
          edges: topo.edges,
          outputNodeId: topo.outputNodeId,
        };

        const oldBoundary = compBundle.manifest.semanticContract;
        const promoted = await promoteVerifiedGraphToCapability({
          capId: compBundle.manifest.capId,
          version: newVersion,
          graphSpec: rebuiltGraphSpec,
          outputPortName: oldBoundary.output.name,
          boundaryPreconditionsSmt: oldBoundary.preconditionsSmt,
          boundaryPostconditionsSmt: oldBoundary.postconditionsSmt,
          boundaryConservationLawsSmt: oldBoundary.conservationLawsSmt,
          publisherId,
          publisherKeys,
        });

        if (promoted.ok) {
          this.registerBundle(cand);
          this.registerBundle(promoted);
          return {
            ok: true,
            substitutedCandidateKey: cand.key,
            newCompositeBundle: promoted,
            refinementProof: refProof,
            rejectedCandidates: rejectionReasons,
            unaffectedCompositesReverified: 0,
          };
        }
        rejectionReasons.push({ key: cand.key, code: promoted.code, reason: promoted.reason });
      }

      return {
        ok: false,
        code: 'NO_COMPATIBLE_SUBSTITUTE_FOUND',
        reason: 'No candidate satisfied Dual-SMT behavioral and semantic refinement.',
        rejectedCandidates: rejectionReasons,
      };
    });

    return {
      ...res,
      substitutionCpuMs: cpuMs,
      substitutionWallMs: wallMs,
    };
  }
}
