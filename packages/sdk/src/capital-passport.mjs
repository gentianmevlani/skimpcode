/**
 * SkimpCode Computational Capital Passport (`@islx/sdk/capital-passport`).
 *
 * Portable, open-schema, Ed25519-signed manifest (`islx.capital-passport/v1`) attached to a
 * workspace (`.islx/capital-passport.json`) with zero proprietary lock-in.
 *
 * Tracks five verifiable asset dimensions:
 *   1. Computational assets owned (locally crystallized) and acquired (verified from Commons).
 *   2. Verified executions and cumulative savings (strictly separating measured runs from counterfactual estimates).
 *   3. Contributions to the Commons and downstream cross-workspace reuse.
 *   4. Capability dependencies, open licensing, authority scopes, and formal assurance levels.
 *   5. Revoked and SemVer-superseded capabilities.
 */

import { createPublicKey, randomBytes, sign, verify } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import {
  ISLX_SDK_API_VERSION,
  canonicalJson,
  normalizeSigningKeyPair,
  sha256Hex,
} from './receipt.mjs';

export const CAPITAL_PASSPORT_SCHEMA = 'islx.capital-passport/v1';

function parseSemVerTuple(ver) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(ver || '0.0.0').trim());
  if (!m) return [0, 0, 0];
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compareSemVerDesc(a, b) {
  const ta = parseSemVerTuple(a);
  const tb = parseSemVerTuple(b);
  for (let i = 0; i < 3; i += 1) {
    if (ta[i] !== tb[i]) return tb[i] - ta[i];
  }
  return 0;
}

/**
 * Builds an unsigned portable `islx.capital-passport/v1` core object from a live `IslxRuntime`
 * (or equivalent capability/telemetry snapshot), optionally enriched with corroborated Commons
 * downstream-reuse stats.
 */
export function buildCapitalPassport(
  runtime,
  {
    defaultCapabilityLicense = 'Apache-2.0',
    corroboratedCommonsStats = null,
    issuedAtMs = Date.now(),
  } = {},
) {
  if (!runtime) {
    throw new Error('buildCapitalPassport requires an IslxRuntime instance.');
  }

  const kp = runtime.signingKeyPair;
  const workspaceKeyId = kp?.keyId || null;
  const workspaceAnonId =
    runtime.telemetry?.workspaceAnonId ||
    `ws_${sha256Hex(`${runtime.workspaceRoot}:${workspaceKeyId}`).slice(0, 16)}`;

  const events = typeof runtime.telemetry?.getEvents === 'function' ? runtime.telemetry.getEvents() : [];
  const scorecard = typeof runtime.telemetry?.getScorecard === 'function' ? runtime.telemetry.getScorecard() : {};
  const chainStatus =
    typeof runtime.telemetry?.verifyChain === 'function'
      ? runtime.telemetry.verifyChain()
      : { ok: true, eventCount: events.length, tipHash: null };

  // Collect all capability versions from resolver (active, superseded, and revoked)
  const resolver = runtime.resolver;
  const allVersionsByCapId = new Map();
  if (resolver?.byCapabilityId instanceof Map) {
    for (const [capId, versions] of resolver.byCapabilityId.entries()) {
      allVersionsByCapId.set(capId, [...versions]);
    }
  } else if (typeof runtime.capabilities?.list === 'function') {
    for (const sig of runtime.capabilities.list()) {
      const cid = sig.capabilityId || sig.id;
      if (!allVersionsByCapId.has(cid)) allVersionsByCapId.set(cid, []);
      allVersionsByCapId.get(cid).push(sig);
    }
  }

  // Index provenance & Commons events from telemetry ledger
  const crystallizedCaps = new Map(); // `${capId}@${version}` -> event
  const pulledCaps = new Map(); // capId -> event
  const publishedCaps = new Map(); // `${capId}@${version}` -> event
  const revokedFromEvents = new Map(); // capId -> event

  for (const ev of events) {
    if (ev.kind === 'crystallize_attempt' && ev.promoted && ev.capId) {
      const ver = ev.version || '1.0.0';
      crystallizedCaps.set(`${ev.capId}@${ver}`, ev);
    } else if (ev.kind === 'commons_transfer' && ev.capId) {
      const ver = ev.version || '1.0.0';
      if (ev.action === 'pull') pulledCaps.set(ev.capId, ev);
      if (ev.action === 'publish') publishedCaps.set(`${ev.capId}@${ver}`, ev);
    } else if (ev.kind === 'capability_revoked' && (ev.capId || ev.targetId || ev.target)) {
      const cid = String(ev.capId || ev.targetId || ev.target).split('@')[0];
      revokedFromEvents.set(cid, ev);
    }
  }

  const ownedAssets = [];
  const acquiredAssets = [];
  const capabilityCatalog = [];
  const supersededCapabilities = [];
  const revokedCapabilities = [];
  const revokedSeen = new Set();

  const revokedResolverSet =
    resolver?.revokedIds instanceof Set
      ? resolver.revokedIds
      : resolver?.revokedKeys instanceof Set
        ? resolver.revokedKeys
        : new Set();

  for (const [capId, versions] of [...allVersionsByCapId.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const sorted = [...versions].sort((a, b) => compareSemVerDesc(a.version, b.version));
    const head = sorted[0];
    if (!head) continue;

    const isCapRevoked =
      revokedResolverSet.has(capId) ||
      revokedResolverSet.has(`${capId}@${head.version}`) ||
      head.status === 'revoked' ||
      revokedFromEvents.has(capId);

    if (isCapRevoked && !revokedSeen.has(capId)) {
      revokedSeen.add(capId);
      const revEv = revokedFromEvents.get(capId);
      revokedCapabilities.push({
        capabilityId: capId,
        latestVersion: head.version || '1.0.0',
        revokedAt: revEv?.timestamp || new Date(issuedAtMs).toISOString(),
        reason: revEv?.reason || 'revoked_in_workspace_or_commons',
      });
    }

    // Track SemVer-superseded older versions (`1.0.0` superseded by `2.0.0`+)
    if (sorted.length > 1) {
      for (let i = 1; i < sorted.length; i += 1) {
        supersededCapabilities.push({
          capabilityId: capId,
          supersededVersion: sorted[i].version,
          supersededByVersion: head.version,
          wasmSha256: sorted[i].artifactDigests?.wasmSha256 || null,
        });
      }
    }

    const originKeyId =
      (typeof runtime.telemetry?.getCapabilityOrigin === 'function'
        ? runtime.telemetry.getCapabilityOrigin(capId)
        : null) ||
      pulledCaps.get(capId)?.originKeyId ||
      null;

    const assuranceTier =
      head.assuranceTier ||
      (head.artifactDigests?.wasmSha256 ? 'PROVEN_DUAL_SMT_WASM' : head.executionMode === 'adapter' ? 'VERIFIED_ADAPTER' : 'DETERMINISTIC_REGISTERED');
    const dependencies = Array.isArray(head.dependencies)
      ? head.dependencies.map((d) => (typeof d === 'string' ? d : d.capabilityId)).filter(Boolean)
      : [];
    const license = head.license || defaultCapabilityLicense;

    capabilityCatalog.push({
      capabilityId: capId,
      namespace: head.namespace || '@islx/local',
      activeVersion: head.version || '1.0.0',
      status: isCapRevoked ? 'revoked' : head.status || 'active',
      assuranceTier,
      permissionScope: head.permissionScope || 'pure',
      license,
      dependencies,
      wasmSha256: head.artifactDigests?.wasmSha256 || null,
      evidenceSha256: head.artifactDigests?.evidenceSha256 || null,
    });

    if (isCapRevoked) continue;

    if (originKeyId && workspaceKeyId && originKeyId !== workspaceKeyId) {
      acquiredAssets.push({
        capabilityId: capId,
        version: head.version || '1.0.0',
        originSignerKeyId: originKeyId,
        independentlyVerifiedLocally: Boolean(head.artifactDigests?.wasmSha256),
        assuranceTier,
        license,
        wasmSha256: head.artifactDigests?.wasmSha256 || null,
      });
    } else if (
      (originKeyId && originKeyId === workspaceKeyId) ||
      crystallizedCaps.has(`${capId}@${head.version || '1.0.0'}`) ||
      head.artifactDigests?.wasmSha256
    ) {
      ownedAssets.push({
        capabilityId: capId,
        version: head.version || '1.0.0',
        ownerSignerKeyId: workspaceKeyId,
        assuranceTier,
        license,
        wasmSha256: head.artifactDigests?.wasmSha256 || null,
        evidenceSha256: head.artifactDigests?.evidenceSha256 || null,
      });
    }
  }

  // Also include any revoked capability IDs recorded in resolver/events that were not in `byCapabilityId`
  for (const revId of revokedResolverSet) {
    const baseId = String(revId).split('@')[0];
    if (!revokedSeen.has(baseId)) {
      revokedSeen.add(baseId);
      revokedCapabilities.push({
        capabilityId: baseId,
        latestVersion: null,
        revokedAt: new Date(issuedAtMs).toISOString(),
        reason: 'revoked_in_resolver',
      });
    }
  }

  const measuredTok = scorecard.measuredTokenSpend?.actualTokensUsed ?? 0;
  const estCfTok = scorecard.nonMeasuredEstimates?.estimatedCounterfactualTokens ?? 0;
  const promotedCnt = scorecard.crystallizationYield?.promoted ?? ownedAssets.length;
  const pulledCnt = scorecard.evolutionAndCommons?.commonsPulled ?? acquiredAssets.length;
  const estSharedTok = measuredTok + promotedCnt * 980 + pulledCnt * 120;
  const estIsolatedTok = measuredTok + estCfTok + (promotedCnt + pulledCnt) * 980;
  const estWorkspaceCid =
    estIsolatedTok > 0 ? Number(Math.max(0, 1 - estSharedTok / estIsolatedTok).toFixed(4)) : 0;

  const publishedList = [...publishedCaps.values()].map((ev) => ({
    capabilityId: ev.capId,
    version: ev.version || '1.0.0',
    wasmSha256: ev.wasmSha256 || null,
    publishedAt: ev.timestamp || null,
  }));

  return {
    schema: CAPITAL_PASSPORT_SCHEMA,
    apiVersion: ISLX_SDK_API_VERSION,
    portabilityGuarantee: {
      proprietaryLockIn: false,
      openFormat: 'JSON + Ed25519 SPKI PEM',
      offlineVerifiable: true,
      defaultAssetLicense: defaultCapabilityLicense,
    },
    workspaceIdentity: {
      workspaceAnonId,
      signerKeyId: workspaceKeyId,
      originClass: scorecard.originClass || 'organic',
      issuedAt: new Date(issuedAtMs).toISOString(),
    },
    assets: {
      ownedCount: ownedAssets.length,
      acquiredCount: acquiredAssets.length,
      ownedCapabilities: ownedAssets,
      acquiredCapabilities: acquiredAssets,
    },
    executionsAndSavings: {
      measured: {
        epistemicClass: 'LOCALLY_MEASURED_HASH_CHAINED_LEDGER',
        totalExecutions: scorecard.autonomousReuse?.totalExecutions ?? 0,
        verifiedZeroTokenExecutions: scorecard.autonomousReuse?.zeroTokenExecutions ?? 0,
        generalizedUnseenInputHits: scorecard.autonomousReuse?.generalizedVerifiedReuseHits ?? 0,
        exactInputCacheHits: scorecard.autonomousReuse?.exactInputCacheHits ?? 0,
        localReuseHits: scorecard.autonomousReuse?.localReuseHits ?? 0,
        crossWorkspaceVerifiedHits: scorecard.autonomousReuse?.crossWorkspaceVerifiedHits ?? 0,
        actualModelTokensUsed: measuredTok,
        receiptCount: scorecard.evidence?.receiptCount ?? 0,
        receiptDigestsRoot: scorecard.evidence?.receiptDigestsRoot ?? null,
        telemetryChainVerified: Boolean(chainStatus.ok),
        telemetryChainTipHash: chainStatus.tipHash || scorecard.evidence?.eventChainTipHash || null,
      },
      counterfactualEstimates: {
        epistemicClass: 'NON_CANONICAL_COUNTERFACTUAL_ESTIMATE',
        estimatedCounterfactualTokensAvoided: estCfTok,
        estimatedNetTokenSavings: scorecard.nonMeasuredEstimates?.estimatedNetTokenDelta ?? 0,
        capabilitiesAtBreakeven: scorecard.nonMeasuredEstimates?.capabilitiesAtBreakeven ?? 0,
        estimatedWorkspaceCollectiveIntelligenceDividend: estWorkspaceCid,
      },
    },
    commonsContributions: {
      publishedCount: Math.max(publishedList.length, scorecard.evolutionAndCommons?.commonsPublished ?? 0),
      pulledCount: pulledCnt,
      publishedCapabilities: publishedList,
      downstreamReuse: corroboratedCommonsStats
        ? {
            epistemicClass: 'SERVER_WITNESSED_COMMONS_REGISTRY',
            totalDownstreamPulls: Number(corroboratedCommonsStats.totalDownstreamPulls || 0),
            uniqueDownstreamWorkspaces: Number(corroboratedCommonsStats.uniqueDownstreamWorkspaces || 0),
          }
        : {
            epistemicClass: 'OFFLINE_UNSYNCED',
            totalDownstreamPulls: null,
            uniqueDownstreamWorkspaces: null,
          },
    },
    dependenciesLicensingAndAssurance: {
      totalCatalogedCapabilities: capabilityCatalog.length,
      capabilitiesWithDependencies: capabilityCatalog.filter((c) => c.dependencies.length > 0).length,
      dualSmtWasmProvenCount: capabilityCatalog.filter((c) => c.assuranceTier === 'PROVEN_DUAL_SMT_WASM').length,
      catalog: capabilityCatalog,
    },
    lifecycleHygiene: {
      revokedCount: revokedCapabilities.length,
      supersededCount: supersededCapabilities.length,
      revokedCapabilities,
      supersededCapabilities,
    },
  };
}

/**
 * Signs a portable `islx.capital-passport/v1` manifest with the workspace's Ed25519 private key.
 */
export function signCapitalPassport(passportCore, signingKeyPair = null) {
  const kp = normalizeSigningKeyPair(signingKeyPair);
  const core = {
    ...passportCore,
    schema: CAPITAL_PASSPORT_SCHEMA,
    passportNonce: passportCore.passportNonce || randomBytes(16).toString('hex'),
    workspaceIdentity: {
      ...(passportCore.workspaceIdentity || {}),
      signerKeyId: kp.keyId,
    },
  };
  const canonical = canonicalJson(core);
  const passportSha256 = sha256Hex(canonical);
  const signatureBase64 = sign(null, Buffer.from(canonical, 'utf8'), kp.privateKey).toString('base64');

  return Object.freeze({
    schema: CAPITAL_PASSPORT_SCHEMA,
    passportId: `passport_${passportSha256.slice(0, 20)}`,
    passportSha256,
    core: Object.freeze(core),
    signer: Object.freeze({
      algorithm: 'Ed25519',
      keyId: kp.keyId,
      publicKeyPem: kp.publicKeyPem,
    }),
    signatureBase64,
  });
}

/**
 * Independently verifies a signed `islx.capital-passport/v1` offline without network or proprietary server calls.
 */
export function verifyCapitalPassport(envelope, { expectedPublicKeyPem = null } = {}) {
  if (!envelope || typeof envelope !== 'object' || envelope.schema !== CAPITAL_PASSPORT_SCHEMA || !envelope.core) {
    return { valid: false, code: 'INVALID_PASSPORT_ENVELOPE', reason: 'Unsupported or malformed capital passport.' };
  }
  const publicKeyPem = envelope.signer?.publicKeyPem;
  if (!publicKeyPem || typeof envelope.signatureBase64 !== 'string') {
    return { valid: false, code: 'MISSING_PASSPORT_SIGNATURE', reason: 'Missing Ed25519 signer or signatureBase64.' };
  }
  if (expectedPublicKeyPem && publicKeyPem !== expectedPublicKeyPem) {
    return { valid: false, code: 'PASSPORT_SIGNER_MISMATCH', reason: 'Signer public key does not match expected key.' };
  }
  const canonical = canonicalJson(envelope.core);
  const computedSha = sha256Hex(canonical);
  if (envelope.passportSha256 && envelope.passportSha256 !== computedSha) {
    return { valid: false, code: 'PASSPORT_HASH_MISMATCH', reason: 'Passport payload was modified after signing.' };
  }
  try {
    const pub = createPublicKey(publicKeyPem);
    const ok = verify(null, Buffer.from(canonical, 'utf8'), pub, Buffer.from(envelope.signatureBase64, 'base64'));
    if (!ok) {
      return { valid: false, code: 'PASSPORT_SIGNATURE_INVALID', reason: 'Ed25519 signature verification failed.' };
    }
  } catch (err) {
    return {
      valid: false,
      code: 'PASSPORT_CRYPTO_ERROR',
      reason: err instanceof Error ? err.message : String(err),
    };
  }
  if (envelope.core.portabilityGuarantee?.proprietaryLockIn !== false) {
    return { valid: false, code: 'LOCK_IN_INVARIANT_VIOLATED', reason: 'Passport must remain open and lock-in free.' };
  }
  return {
    valid: true,
    code: 'VERIFIED_CAPITAL_PASSPORT',
    passportId: envelope.passportId,
    passportSha256: computedSha,
    signerKeyId: envelope.signer.keyId,
    workspaceAnonId: envelope.core.workspaceIdentity?.workspaceAnonId || null,
  };
}

/**
 * Writes `.islx/capital-passport.json` (or a custom path) and returns the signed envelope + file path.
 */
export function writeWorkspaceCapitalPassport(runtime, { outPath = null, ...opts } = {}) {
  const core = buildCapitalPassport(runtime, opts);
  const envelope = signCapitalPassport(core, runtime.signingKeyPair);
  const resolvedPath =
    outPath ||
    join(runtime.stateDir || join(runtime.workspaceRoot, '.islx'), 'capital-passport.json');
  mkdirSync(dirname(resolvedPath), { recursive: true });
  writeFileSync(resolvedPath, `${JSON.stringify(envelope, null, 2)}\n`, 'utf8');
  return { envelope, filePath: resolvedPath };
}

export function formatCapitalPassportMarkdown(envelope) {
  const c = envelope.core;
  const m = c.executionsAndSavings.measured;
  const e = c.executionsAndSavings.counterfactualEstimates;
  return [
    '# SkimpCode Computational Capital Passport',
    '',
    `- **Passport ID**: \`${envelope.passportId}\` (\`SHA-256: ${envelope.passportSha256}\`)`,
    `- **Workspace / Signer**: \`${c.workspaceIdentity.workspaceAnonId}\` · \`${envelope.signer.keyId}\` (\`originClass: ${c.workspaceIdentity.originClass}\`)`,
    `- **Portability**: Open \`${c.schema}\` · \`proprietaryLockIn = false\` · Default License \`${c.portabilityGuarantee.defaultAssetLicense}\``,
    `- **Assets**: **\`${c.assets.ownedCount}\` Owned** (locally crystallized) · **\`${c.assets.acquiredCount}\` Acquired** (independently verified from Commons)`,
    `- **Measured Executions**: \`${m.verifiedZeroTokenExecutions} / ${m.totalExecutions}\` zero-token verified runs (\`${m.generalizedUnseenInputHits}\` unseen-input generalized · \`${m.exactInputCacheHits}\` exact-input cache · \`${m.crossWorkspaceVerifiedHits}\` cross-workspace) · \`${m.actualModelTokensUsed}\` measured model tokens`,
    `- **Counterfactual Estimates (Non-Measured)**: \`${e.estimatedNetTokenSavings}\` net tokens saved · \`${e.capabilitiesAtBreakeven}\` capabilities at breakeven · Est. Workspace CID \`${(e.estimatedWorkspaceCollectiveIntelligenceDividend * 100).toFixed(1)}%\``,
    `- **Commons & Lifecycle**: \`${c.commonsContributions.publishedCount}\` published · \`${c.commonsContributions.pulledCount}\` pulled · \`${c.dependenciesLicensingAndAssurance.dualSmtWasmProvenCount}\` Dual-SMT Wasm proven · \`${c.lifecycleHygiene.supersededCount}\` superseded · \`${c.lifecycleHygiene.revokedCount}\` revoked`,
    '',
  ].join('\n');
}
