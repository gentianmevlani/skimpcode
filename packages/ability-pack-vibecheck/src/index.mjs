/**
 * `@islx/ability-pack-vibecheck` — Hardened Master Ability Pack Runtime (`src/index.mjs`).
 *
 * Wraps the real `vendor/@wholestack/vibecheck/index.mjs` code-graph & static scanner +
 * deterministic AST/route/schema analyzers into 6 first-class, 0-token SkimpCode capabilities
 * with Ed25519/SHA-256 `islx.ability-receipt/v1` receipts and rich `@islx/capability-resolver`
 * structured signatures.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digestJson } from '../../sdk/src/receipt.mjs';
import { runVibecheckArchitectureRoutes } from './abilities/architecture-routes.mjs';
import { runVibecheckCodeGraph } from './abilities/code-graph.mjs';
import { runVibecheckImpactRadius } from './abilities/impact-radius.mjs';
import { runVibecheckRegressionDelta } from './abilities/regression-delta.mjs';
import { runVibecheckReleaseReadiness } from './abilities/release-readiness.mjs';
import { runVibecheckSecurityScan } from './abilities/security-scan.mjs';
import { runAbility } from './ability-worker.mjs';
import {
  ABILITY_PACK_SCHEMA,
  ABILITY_RECEIPT_SCHEMA,
  canonicalJson,
  createAbilityReceipt,
  loadAbilityPackManifest,
  sha256Hex,
  validateAbilityPackManifest,
} from './pack-schema.mjs';
import {
  VIBECHECK_CAPABILITY_IDS,
  exportVibecheckResolverSignatures as buildResolverSignatures,
  registerVibecheckPack as registerPackWithResolver,
} from './resolver-signatures.mjs';
import {
  AbilityContractError,
  ApprovalGrantVerifier,
  RevocationRegistry,
  generateEd25519KeyPair,
  issueApprovalGrant,
  normalizeReceiptSigner,
  signCanonicalPayload,
  signPackManifest,
  verifyAbilityReceipt,
  verifyCanonicalSignature,
  verifyPackManifestSignature,
} from './security.mjs';
import {
  getLoadedVendorEngineMode,
  probeVendoredVibecheckStatus,
} from './vendor-bridge.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MANIFEST_PATH = join(HERE, '..', 'manifest.json');

function evaluatePreconditions(abilityId, input, defaultRepoRoot) {
  const effectiveRoot = input?.repoRoot ?? defaultRepoRoot;
  if (abilityId !== 'vibecheck.impact_radius') {
    if (!effectiveRoot || typeof effectiveRoot !== 'string' || !effectiveRoot.trim()) {
      return { ok: false, reason: `${abilityId} requires a non-empty repoRoot path.` };
    }
  } else {
    const hasGraph = Boolean(input?.codeGraph || input?.code_graphResult || input?.upstreamOutputs?.['vibecheck.code_graph']);
    if (!hasGraph && (!effectiveRoot || typeof effectiveRoot !== 'string' || !effectiveRoot.trim())) {
      return { ok: false, reason: 'vibecheck.impact_radius requires repoRoot or codeGraph.' };
    }
    const hasPaths = Array.isArray(input?.changedPaths) && input.changedPaths.length > 0;
    const hasSymbol = typeof input?.symbolName === 'string' && input.symbolName.trim().length > 0;
    if (!hasPaths && !hasSymbol) {
      return { ok: false, reason: 'vibecheck.impact_radius requires changedPaths or symbolName.' };
    }
  }
  return { ok: true, reason: null };
}

function evaluatePostconditions(abilityId, output) {
  if (!output || typeof output !== 'object' || !output.evidenceHash) {
    return { ok: false, reason: 'Missing output evidenceHash.' };
  }
  if (Number(output.tokensUsed || 0) > 0 || Number(output.inferenceCalls || 0) > 0) {
    return { ok: false, reason: `${abilityId} violated 0-token deterministic invariant.` };
  }
  if (abilityId === 'vibecheck.release_readiness') {
    if (output.verdict !== 'SHIP' && output.verdict !== 'NO_SHIP') {
      return { ok: false, reason: `vibecheck.release_readiness must emit SHIP or NO_SHIP verdict, got "${output.verdict}".` };
    }
    if (!Array.isArray(output.remediationPlan)) {
      return { ok: false, reason: 'vibecheck.release_readiness must include remediationPlan array.' };
    }
  }
  return { ok: true, reason: null };
}

/**
 * Creates a hardened `@islx/ability-pack-vibecheck` instance with live `.isl` contract
 * tamper checks, Ed25519 receipts, revocation registry, and 0-token enforcement.
 */
export function createVibecheckAbilityPack({
  manifestPath = DEFAULT_MANIFEST_PATH,
  repoRoot = process.cwd(),
  onReceipt = null,
  enableDeterministicCache = true,
  pinnedContractDigest = null,
  requireSignedManifest = false,
  signedManifest = null,
  trustedPublisherKeysByKeyId = {},
  revocationRegistry = new RevocationRegistry(),
  approvalVerifier = new ApprovalGrantVerifier(),
  receiptSigner = null,
  customExecutors = null,
} = {}) {
  const loaded = loadAbilityPackManifest(manifestPath);
  const expectedContractDigest = pinnedContractDigest ?? loaded.contractDigest;

  if (loaded.contractDigest !== expectedContractDigest) {
    throw new AbilityContractError(
      'CONTRACT_TAMPERED',
      `Pinned contract digest mismatch for ${loaded.manifest.packId}`,
      { expected: expectedContractDigest, actual: loaded.contractDigest },
    );
  }

  if (requireSignedManifest || signedManifest) {
    const sigRes = verifyPackManifestSignature({
      manifest: loaded.manifest,
      contractDigest: loaded.contractDigest,
      signedEnvelope: signedManifest,
      trustedPublicKeysByKeyId: trustedPublisherKeysByKeyId,
    });
    if (!sigRes.valid) {
      throw new AbilityContractError(
        'MANIFEST_SIGNATURE_INVALID',
        `Pack manifest signature verification failed: ${sigRes.reason}`,
        sigRes,
      );
    }
  }

  const signer = normalizeReceiptSigner(receiptSigner);
  const signReceiptFn = (payload) =>
    signCanonicalPayload(payload, signer.privateKeyPem, signer.keyId, signer.publicKeyPem);

  const abilityMetaById = new Map(loaded.manifest.abilities.map((a) => [a.id, a]));
  const protectedActions = new Set(loaded.manifest.requiresApprovalFor || []);
  const deterministicCache = new Map();
  const receipts = [];

  function verifyLiveContractIntegrity() {
    const currentDigest = sha256Hex(readFileSync(loaded.contractPath, 'utf8'));
    if (currentDigest !== expectedContractDigest) {
      throw new AbilityContractError(
        'CONTRACT_TAMPERED',
        `ISL contract file ${loaded.contractPath} changed after load`,
        { expected: expectedContractDigest, actual: currentDigest },
      );
    }
  }

  async function invoke(abilityId, input = {}, opts = {}) {
    const meta = abilityMetaById.get(abilityId);
    const executor = customExecutors?.[abilityId] ?? ((callInput) => runAbility(abilityId, callInput));
    if (!meta) {
      throw new AbilityContractError('UNKNOWN_ABILITY', `Unknown VibeCheck ability: ${abilityId}`);
    }

    // 1. Live .isl contract tamper check
    verifyLiveContractIntegrity();

    // 2. Revocation & staleness check
    const revCheck = revocationRegistry.check({
      packId: loaded.manifest.packId,
      abilityId: meta.id,
      keyId: signedManifest?.signature?.keyId ?? null,
    });
    if (!revCheck.ok) {
      throw new AbilityContractError(revCheck.code, `Execution refused: ${revCheck.code}`, revCheck.detail);
    }

    // 3. Permission & approval check
    const requestedAction = opts.requestedAction || 'read';
    const isReadOrPropose =
      requestedAction === 'read' ||
      (meta.permissionScope === 'propose_only' && requestedAction === 'propose');

    if (!isReadOrPropose) {
      if (protectedActions.has(requestedAction)) {
        const grantCheck = approvalVerifier.verifyAndConsume({
          signedGrant: opts.approvalGrant,
          expectedPackId: loaded.manifest.packId,
          expectedAbilityId: meta.id,
          expectedActionType: requestedAction,
          expectedTargetDigest: sha256Hex(input),
          nowMs: opts.nowMs ?? Date.now(),
        });
        if (!grantCheck.ok) {
          throw new AbilityContractError(grantCheck.code, grantCheck.reason, { requestedAction });
        }
      } else {
        throw new AbilityContractError(
          'PERMISSION_VIOLATION',
          `Ability ${meta.id} (${meta.permissionScope}) cannot perform action "${requestedAction}"`,
          { permissionScope: meta.permissionScope, requestedAction },
        );
      }
    }

    // 4. Deterministic abilities CANNOT invoke any model provider
    if (typeof opts.modelInvokeFn === 'function') {
      throw new AbilityContractError(
        'UNAUTHORIZED_MODEL_INVOCATION',
        `Deterministic ability ${meta.id} is prohibited from invoking model providers.`,
      );
    }

    // 5. Preconditions check
    const pre = evaluatePreconditions(meta.id, input, repoRoot);
    if (!pre.ok) {
      throw new AbilityContractError('PRECONDITION_FAILED', pre.reason, { abilityId: meta.id });
    }

    const callInput = {
      ...input,
      repoRoot: input.repoRoot ?? repoRoot,
    };

    const cacheable =
      enableDeterministicCache &&
      opts.bypassCache !== true &&
      !input?.upstreamOutputs;
    const cacheKey = cacheable ? (await digestJson({ abilityId: meta.id, version: meta.version, callInput })).sha256 : null;

    const t0 = performance.now();
    let output;
    let cacheHit = false;
    if (cacheKey && deterministicCache.has(cacheKey)) {
      output = deterministicCache.get(cacheKey);
      cacheHit = true;
    } else {
      output = await executor(callInput);
      if (cacheKey) {
        deterministicCache.set(cacheKey, output);
      }
    }
    const durationMs = cacheHit ? 0 : Number((performance.now() - t0).toFixed(3));

    // 6. Postconditions check
    const post = evaluatePostconditions(meta.id, output);
    const completionStatus = post.ok ? 'SUCCESS' : 'POSTCONDITION_FAILED';

    const receipt = createAbilityReceipt({
      packId: loaded.manifest.packId,
      packVersion: loaded.manifest.version,
      abilityId: meta.id,
      abilityVersion: meta.version,
      contractDigest: expectedContractDigest,
      permissionScope: meta.permissionScope,
      executionMode: 'deterministic',
      completionStatus,
      provenanceClass: 'PREINSTALLED_DETERMINISTIC',
      inputHash: (await digestJson(callInput)).sha256,
      outputHash: (await digestJson(output ?? null)).sha256,
      tokensUsed: 0,
      inferenceCalls: 0,
      durationMs,
      cacheHit,
      approvalGrantId: opts.approvalGrant?.grant?.grantId ?? null,
      signReceiptFn,
    });

    receipts.push(receipt);
    if (typeof onReceipt === 'function') {
      onReceipt(receipt);
    }

    if (!post.ok) {
      throw new AbilityContractError('POSTCONDITION_FAILED', post.reason, { receipt });
    }

    return { output, receipt };
  }

  /**
   * Runs the full 0-token VibeCheck assurance pipeline and returns sealed receipts + verdict.
   */
  async function runPipeline({
    repoRoot: targetRepoRoot = repoRoot,
    baseline = null,
    baselineRoot = null,
    changedPaths = [],
    testsExecuted = null,
    allowHighFindings = false,
    allowBrokenRoutes = false,
    bypassCache = false,
  } = {}) {
    const runReceipts = [];

    const [cgCall, arCall, ssCall] = await Promise.all([
      invoke('vibecheck.code_graph', { repoRoot: targetRepoRoot }, { bypassCache }),
      invoke('vibecheck.architecture_routes', { repoRoot: targetRepoRoot }, { bypassCache }),
      invoke('vibecheck.security_scan', { repoRoot: targetRepoRoot }, { bypassCache }),
    ]);
    runReceipts.push(cgCall.receipt, arCall.receipt, ssCall.receipt);

    let impact = null;
    if (Array.isArray(changedPaths) && changedPaths.length > 0) {
      const impCall = await invoke(
        'vibecheck.impact_radius',
        {
          repoRoot: targetRepoRoot,
          changedPaths,
          codeGraph: cgCall.output,
          routes: arCall.output.routes,
          ipcChannels: arCall.output.ipcChannels,
        },
        { bypassCache },
      );
      runReceipts.push(impCall.receipt);
      impact = impCall.output;
    }

    const deltaCall = await invoke(
      'vibecheck.regression_delta',
      {
        repoRoot: targetRepoRoot,
        baseline,
        baselineRoot,
        changedPaths,
        testsExecuted,
        codeGraph: cgCall.output,
        securityScan: ssCall.output,
        architecture_routesResult: arCall.output,
      },
      { bypassCache },
    );
    runReceipts.push(deltaCall.receipt);

    const readyCall = await invoke(
      'vibecheck.release_readiness',
      {
        repoRoot: targetRepoRoot,
        baseline,
        baselineRoot,
        changedPaths,
        testsExecuted,
        allowHighFindings,
        allowBrokenRoutes,
        codeGraph: cgCall.output,
        archRoutes: arCall.output,
        securityScan: ssCall.output,
        regressionDelta: deltaCall.output,
      },
      { bypassCache, requestedAction: 'propose' },
    );
    runReceipts.push(readyCall.receipt);

    return {
      packId: loaded.manifest.packId,
      packVersion: loaded.manifest.version,
      manifestDigest: loaded.manifestDigest,
      contractDigest: expectedContractDigest,
      codeGraph: cgCall.output,
      architectureRoutes: arCall.output,
      securityScan: ssCall.output,
      impactRadius: impact,
      regressionDelta: deltaCall.output,
      releaseReadiness: {
        ...readyCall.output,
        abilityReceipt: readyCall.receipt,
      },
      receipts: runReceipts,
      tokensUsed: 0,
    };
  }

  return {
    manifest: loaded.manifest,
    manifestDigest: loaded.manifestDigest,
    contractDigest: expectedContractDigest,
    vendorEngineMode: getLoadedVendorEngineMode(),
    publicKeyPem: signer.publicKeyPem,
    keyId: signer.keyId,
    revocationRegistry,
    approvalVerifier,
    listAbilities: () => loaded.manifest.abilities,
    invoke,
    runPipeline,
    verifyReceipt: (receipt) => verifyAbilityReceipt(receipt, { expectedPublicKeyPem: signer.publicKeyPem }),
    getReceipts: () => [...receipts],
    clearCache: () => deterministicCache.clear(),
  };
}

/**
 * Exports all 6 structured `@islx/capability-resolver` signatures (`islx.capability-signature/v1`).
 */
export function exportVibecheckResolverSignatures(options = {}) {
  return buildResolverSignatures(options);
}

/**
 * Instantiates (or reuses) the VibeCheck ability pack and registers all 6 capabilities
 * with an `@islx/sdk` runtime or `@islx/capability-resolver` engine.
 */
export function registerVibecheckPack(resolverOrSdk, options = {}) {
  const pack =
    options.pack ||
    createVibecheckAbilityPack({
      ...options,
      receiptSigner: options.receiptSigner || resolverOrSdk?.signingKeyPair || null,
      repoRoot: options.repoRoot || resolverOrSdk?.workspaceRoot || process.cwd(),
    });
  return registerPackWithResolver(resolverOrSdk, { ...options, pack });
}

export {
  ABILITY_PACK_SCHEMA,
  ABILITY_RECEIPT_SCHEMA,
  VIBECHECK_CAPABILITY_IDS,
  AbilityContractError,
  ApprovalGrantVerifier,
  RevocationRegistry,
  canonicalJson,
  createAbilityReceipt,
  generateEd25519KeyPair,
  getLoadedVendorEngineMode,
  issueApprovalGrant,
  loadAbilityPackManifest,
  probeVendoredVibecheckStatus,
  runVibecheckArchitectureRoutes,
  runVibecheckCodeGraph,
  runVibecheckImpactRadius,
  runVibecheckRegressionDelta,
  runVibecheckReleaseReadiness,
  runVibecheckSecurityScan,
  sha256Hex,
  signCanonicalPayload,
  signPackManifest,
  validateAbilityPackManifest,
  verifyAbilityReceipt,
  verifyCanonicalSignature,
  verifyPackManifestSignature,
};
