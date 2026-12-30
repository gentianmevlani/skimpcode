/**
 * `@ship-gate/ability-pack-growth` — Hardened Master Ability Pack Runtime (`src/index.mjs`).
 *
 * Enforces Workstream 2 (Runtime Contract Enforcement), Workstream 3 (Supply Chain Security),
 * and Workstream 6 (Computational Accumulation & Invalidation):
 *   - Live `.isl` contract tamper detection on every invocation
 *   - Optional Ed25519 signed manifest verification
 *   - Deterministic abilities cannot invoke model providers (`UNAUTHORIZED_MODEL_INVOCATION`)
 *   - Hybrid abilities enforce strict inference token budgets (`INFERENCE_BUDGET_EXCEEDED`)
 *   - Read-only abilities refuse mutating actions (`PERMISSION_VIOLATION`)
 *   - Approval-gated actions require valid, unexpired, single-use Ed25519 grants (`APPROVAL_*`)
 *   - Preconditions block execution; failed postconditions prevent `SUCCESS` classification
 *   - Revoked or stale capabilities refuse execution (`CAPABILITY_REVOKED` / `CAPABILITY_STALE`)
 *   - Honest provenance tracking (`ComputationalAccumulationTracker`)
 */
import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGrowthAudit } from './abilities/audit.mjs';
import { runGrowthClaims } from './abilities/claims.mjs';
import { runGrowthOpportunities } from './abilities/opportunities.mjs';
import { runGrowthReport } from './abilities/report.mjs';
import { runGrowthSearch } from './abilities/search.mjs';
import {
  ComputationalAccumulationTracker,
  INVALIDATION_AXES,
  PROVENANCE_CLASSES,
} from './accumulation.mjs';
import {
  ABILITY_PACK_SCHEMA,
  canonicalJson,
  createAbilityReceipt,
  loadAbilityPackManifest,
  sha256Hex,
  validateAbilityPackManifest,
} from './pack-schema.mjs';
import { createGrowthReflexController } from './reflexes.mjs';
import { runInReadOnlyNodeSandbox } from './sandbox.mjs';
import {
  ApprovalGrantVerifier,
  containUntrustedText,
  generateEd25519KeyPair,
  isPrivateOrReservedIp,
  issueApprovalGrant,
  pinnedPublicHttpFetch,
  RevocationRegistry,
  signCanonicalPayload,
  signPackManifest,
  validatePublicTargetUrl,
  verifyCanonicalSignature,
  verifyPackManifestSignature,
} from './security.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MANIFEST_PATH = join(HERE, '..', 'manifest.json');

export const DEFAULT_PORTFOLIO_DOMAINS = [
  'islx.dev',
  'guardefi.net',
  'vibecheckai.dev',
  'wholestack.ai',
];

const ABILITY_EXECUTORS = {
  'growth.audit': runGrowthAudit,
  'growth.search': runGrowthSearch,
  'growth.claims': runGrowthClaims,
  'growth.opportunities': runGrowthOpportunities,
  'growth.report': runGrowthReport,
};

function notConnected(message) {
  return Object.assign(new Error(`NOT_CONNECTED: ${message}`), { code: 'NOT_CONNECTED' });
}

/**
 * Runs one growth ability on caller-supplied data. Used by the MCP server and CLI.
 * Refuses with code NOT_CONNECTED rather than analysing an empty data set, because an
 * empty analysis reads like "0 clicks" or "no claim problems".
 */
export async function runGrowthAbility(abilityId, input = {}, { repoRoot = process.cwd() } = {}) {
  const { authority: _authority, upstreamOutputs: _upstream, ...args } = input || {};
  switch (abilityId) {
    case 'growth.audit':
      return runGrowthAudit(args);
    case 'growth.search': {
      const hasRows = Array.isArray(args.gscRows) && args.gscRows.length > 0;
      if (!hasRows && !args.gscCsv) {
        throw notConnected('growth.search needs Search Console data: pass `gscCsv` (a Performance report export) or `gscRows`.');
      }
      return runGrowthSearch(args);
    }
    case 'growth.claims': {
      const hasPages = Array.isArray(args.pages) && args.pages.length > 0;
      if (!hasPages && !args.claimLedgerPath) {
        throw notConnected('growth.claims needs `pages` ([{ url, text }]) and/or `claimLedgerPath`.');
      }
      let claimLedgerPath = null;
      if (args.claimLedgerPath) {
        claimLedgerPath = resolve(repoRoot, args.claimLedgerPath);
        const rel = relative(repoRoot, claimLedgerPath);
        if (rel.startsWith('..') || isAbsolute(rel)) {
          throw new Error('growth.claims: claimLedgerPath must be inside the workspace.');
        }
      }
      return runGrowthClaims({ ...args, claimLedgerPath, repoRoot });
    }
    case 'growth.opportunities':
      if (!args.auditResult && !args.searchResult && !args.claimsResult) {
        throw notConnected('growth.opportunities needs at least one of `auditResult`, `searchResult`, `claimsResult`.');
      }
      return runGrowthOpportunities(args);
    case 'growth.report':
      if (!Array.isArray(args.portfolioResults)) {
        throw notConnected('growth.report needs a `portfolioResults` array.');
      }
      return runGrowthReport(args);
    default:
      throw new Error(`Unknown growth ability "${abilityId}".`);
  }
}

export class AbilityContractError extends Error {
  constructor(code, message, detail = {}) {
    super(`[${code}] ${message}`);
    this.name = 'AbilityContractError';
    this.code = code;
    this.detail = detail;
  }
}

function evaluatePreconditions(abilityId, input) {
  if (abilityId === 'growth.audit' || abilityId === 'growth.search' || abilityId === 'growth.claims' || abilityId === 'growth.opportunities') {
    if (!input?.domain || typeof input.domain !== 'string' || !input.domain.trim()) {
      return { ok: false, reason: `${abilityId} requires a non-empty domain scope` };
    }
  }
  if (abilityId === 'growth.opportunities') {
    if (!input?.auditResult && !input?.searchResult && !input?.claimsResult) {
      return { ok: false, reason: 'growth.opportunities requires at least one upstream evidence result (auditResult, searchResult, or claimsResult)' };
    }
  }
  if (abilityId === 'growth.report') {
    if (!Array.isArray(input?.portfolioResults)) {
      return { ok: false, reason: 'growth.report requires portfolioResults array' };
    }
  }
  return { ok: true, reason: null };
}

function evaluatePostconditions(abilityId, meta, output) {
  if (!output || typeof output !== 'object' || !output.evidenceHash) {
    return { ok: false, reason: 'Missing output evidenceHash' };
  }
  if (meta.executionMode === 'deterministic' && Number(output.tokensUsed || 0) > 0) {
    return { ok: false, reason: 'Deterministic ability reported non-zero LLM tokens' };
  }
  if (abilityId === 'growth.opportunities') {
    for (const opp of output.opportunities || []) {
      if (!opp.evidenceId) {
        return { ok: false, reason: `Opportunity "${opp.title}" lacks mandatory evidenceId` };
      }
      if (['publish', 'outreach', 'production_mutation', 'destructive_change'].includes(opp.actionType) && opp.requiresApproval !== true) {
        return { ok: false, reason: `Mutating opportunity "${opp.title}" is missing requiresApproval=true` };
      }
    }
  }
  return { ok: true, reason: null };
}

export function createGrowthAbilityPack({
  manifestPath = DEFAULT_MANIFEST_PATH,
  repoRoot = process.cwd(),
  modelInvokeFn = null,
  onReceipt = null,
  emitEvent = null,
  enableDeterministicCache = true,
  pinnedContractDigest = null,
  requireSignedManifest = false,
  signedManifest = null,
  trustedPublisherKeysByKeyId = {},
  revocationRegistry = new RevocationRegistry(),
  approvalVerifier = new ApprovalGrantVerifier(),
  receiptSigner = null, // { privateKeyPem, keyId }
  defaultTokenBudget = 2000,
  customExecutors = null, // optional test hook for postcondition fault injection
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

  const abilityMetaById = new Map(loaded.manifest.abilities.map((a) => [a.id, a]));
  const protectedActions = new Set(loaded.manifest.requiresApprovalFor || []);
  const deterministicCache = new Map();
  const receipts = [];
  const accumulation = new ComputationalAccumulationTracker();

  const signReceiptFn =
    receiptSigner?.privateKeyPem && receiptSigner?.keyId
      ? (payload) => signCanonicalPayload(payload, receiptSigner.privateKeyPem, receiptSigner.keyId)
      : null;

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

  function wrapBudgetedModelFn(fn, tokenBudget) {
    let spent = 0;
    return async (prompt, meta = {}) => {
      const requestedMax = Number(meta.maxTokens || 0);
      if (tokenBudget <= 0 || spent >= tokenBudget) {
        throw new AbilityContractError(
          'INFERENCE_BUDGET_EXCEEDED',
          `Pre-flight token budget exhausted (${spent}/${tokenBudget})`,
          { spent, tokenBudget },
        );
      }
      if (requestedMax > 0 && spent + requestedMax > tokenBudget && tokenBudget < requestedMax) {
        throw new AbilityContractError(
          'INFERENCE_BUDGET_EXCEEDED',
          `Requested maxTokens (${requestedMax}) exceeds remaining budget (${tokenBudget - spent})`,
          { spent, requestedMax, tokenBudget },
        );
      }
      const res = await fn(prompt, meta);
      const used = Number(res?.tokensUsed || 0);
      spent += used;
      if (spent > tokenBudget) {
        throw new AbilityContractError(
          'INFERENCE_BUDGET_EXCEEDED',
          `Inference call exceeded token budget (${spent} > ${tokenBudget})`,
          { spent, tokenBudget },
        );
      }
      return res;
    };
  }

  async function invoke(abilityId, input = {}, opts = {}) {
    const meta = abilityMetaById.get(abilityId);
    const executor = customExecutors?.[abilityId] ?? ABILITY_EXECUTORS[abilityId];
    if (!meta || !executor) {
      throw new AbilityContractError('UNKNOWN_ABILITY', `Unknown Growth Ability: ${abilityId}`);
    }

    // 1. Live contract tamper check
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
    if (meta.permissionScope === 'read_only' && requestedAction !== 'read') {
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
          `Read-only ability ${meta.id} cannot perform action "${requestedAction}"`,
          { permissionScope: meta.permissionScope, requestedAction },
        );
      }
    }

    // 4. Deterministic abilities CANNOT invoke any model provider
    const callerSuppliedModel = opts.modelInvokeFn !== undefined ? opts.modelInvokeFn : null;
    if (meta.executionMode === 'deterministic' && typeof callerSuppliedModel === 'function') {
      throw new AbilityContractError(
        'UNAUTHORIZED_MODEL_INVOCATION',
        `Deterministic ability ${meta.id} is prohibited from invoking model providers.`,
      );
    }

    // 5. Preconditions check
    const pre = evaluatePreconditions(meta.id, input);
    if (!pre.ok) {
      throw new AbilityContractError('PRECONDITION_FAILED', pre.reason, { abilityId: meta.id });
    }

    const rawModelFn =
      meta.executionMode === 'deterministic'
        ? null
        : opts.modelInvokeFn !== undefined
          ? opts.modelInvokeFn
          : modelInvokeFn;

    const tokenBudget = opts.tokenBudget ?? defaultTokenBudget;
    const effectiveModelFn = typeof rawModelFn === 'function' ? wrapBudgetedModelFn(rawModelFn, tokenBudget) : null;

    // Cache key only applies to pure deterministic runs (no LLM call)
    const cacheable = enableDeterministicCache && !effectiveModelFn && opts.bypassCache !== true;
    const cacheKey = cacheable ? sha256Hex({ abilityId, version: meta.version, input }) : null;

    const start = Date.now();
    let output;
    let cacheHit = false;

    if (cacheKey && deterministicCache.has(cacheKey)) {
      output = deterministicCache.get(cacheKey);
      cacheHit = true;
    } else {
      const callInput = {
        ...input,
        repoRoot: input.repoRoot ?? repoRoot,
        ...(effectiveModelFn ? { modelInvokeFn: effectiveModelFn } : {}),
      };
      output = await executor(callInput);
      if (cacheKey) {
        deterministicCache.set(cacheKey, output);
      }
    }

    const durationMs = cacheHit ? 0 : Date.now() - start;

    // 6. Postconditions check (failed postconditions prevent SUCCESS classification)
    const post = evaluatePostconditions(meta.id, meta, output);
    const completionStatus = post.ok ? 'SUCCESS' : 'POSTCONDITION_FAILED';

    const accumEntry = accumulation.recordExecution({
      abilityId: meta.id,
      isPreinstalled: true,
      cacheHit,
      usedModel: Boolean(effectiveModelFn),
      tokensUsed: Number(output?.tokensUsed || 0),
      durationMs,
    });

    const receipt = createAbilityReceipt({
      packId: loaded.manifest.packId,
      packVersion: loaded.manifest.version,
      abilityId: meta.id,
      abilityVersion: meta.version,
      contractDigest: expectedContractDigest,
      permissionScope: meta.permissionScope,
      executionMode: effectiveModelFn ? 'hybrid' : 'deterministic',
      completionStatus,
      provenanceClass: accumEntry.provenanceClass,
      input,
      output,
      tokensUsed: Number(output?.tokensUsed || 0),
      inferenceCalls: Number(output?.inferenceCalls || 0),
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
   * Executes an approval-gated operation (e.g. `publish`, `production_mutation`, `outreach`)
   * ONLY after verifying an Ed25519-signed, unexpired, single-use Approval Grant.
   */
  function executeApprovalGatedAction({
    abilityId,
    actionType,
    targetPayload,
    approvalGrant,
    nowMs = Date.now(),
    performFn,
  }) {
    verifyLiveContractIntegrity();
    const revCheck = revocationRegistry.check({ packId: loaded.manifest.packId, abilityId });
    if (!revCheck.ok) {
      throw new AbilityContractError(revCheck.code, `Approval-gated action refused: ${revCheck.code}`, revCheck.detail);
    }
    const targetDigest = sha256Hex(targetPayload);
    const grantCheck = approvalVerifier.verifyAndConsume({
      signedGrant: approvalGrant,
      expectedPackId: loaded.manifest.packId,
      expectedAbilityId: abilityId,
      expectedActionType: actionType,
      expectedTargetDigest: targetDigest,
      nowMs,
    });
    if (!grantCheck.ok) {
      throw new AbilityContractError(grantCheck.code, grantCheck.reason, { abilityId, actionType });
    }
    const result = typeof performFn === 'function' ? performFn(targetPayload) : { applied: true, targetDigest };
    return {
      ok: true,
      grantId: grantCheck.grantId,
      nonce: grantCheck.nonce,
      targetDigest,
      result,
    };
  }

  async function runPipeline({
    domains = DEFAULT_PORTFOLIO_DOMAINS,
    gscRowsByDomain = {},
    htmlSnapshotsByDomain = {},
    robotsSnapshotsByDomain = {},
    sitemapPresentByDomain = {},
    llmsTxtSnapshotsByDomain = {},
    claimLedgerPath = null,
    claimLedgerDomains = ['islx.dev'],
    priorSnapshot = null,
    timeoutMs = 8000,
    maxLinksToCheck = 5,
    modelInvokeFn: runModelFn = undefined,
    tokenBudget = defaultTokenBudget,
    bypassCache = false,
  } = {}) {
    const runReceipts = [];
    const portfolioResults = [];

    for (const domain of domains) {
      const auditCall = await invoke(
        'growth.audit',
        {
          domain,
          timeoutMs,
          maxLinksToCheck,
          htmlSnapshot: htmlSnapshotsByDomain[domain] ?? null,
          robotsSnapshot: robotsSnapshotsByDomain[domain] ?? null,
          sitemapPresentSnapshot: sitemapPresentByDomain[domain] ?? null,
          llmsTxtSnapshot: llmsTxtSnapshotsByDomain[domain] ?? null,
        },
        { bypassCache },
      );
      runReceipts.push(auditCall.receipt);

      const searchCall = await invoke(
        'growth.search',
        {
          domain,
          gscRows: gscRowsByDomain[domain] || [],
        },
        { modelInvokeFn: runModelFn, tokenBudget, bypassCache },
      );
      runReceipts.push(searchCall.receipt);

      const useLedger = claimLedgerPath && claimLedgerDomains.includes(domain) ? claimLedgerPath : null;
      const pages = auditCall.output.metadata?.visibleTextSample
        ? [{ url: auditCall.output.finalUrl || `https://${domain}/`, text: auditCall.output.metadata.visibleTextSample }]
        : [];
      const claimsCall = await invoke(
        'growth.claims',
        {
          domain,
          pages,
          claimLedgerPath: useLedger,
          repoRoot,
        },
        { modelInvokeFn: runModelFn, tokenBudget, bypassCache },
      );
      runReceipts.push(claimsCall.receipt);

      const oppCall = await invoke(
        'growth.opportunities',
        {
          domain,
          auditResult: auditCall.output,
          searchResult: searchCall.output,
          claimsResult: claimsCall.output,
        },
        { modelInvokeFn: runModelFn, tokenBudget, bypassCache },
      );
      runReceipts.push(oppCall.receipt);

      portfolioResults.push({
        domain,
        audit: auditCall.output,
        search: searchCall.output,
        claims: claimsCall.output,
        opportunities: oppCall.output,
      });
    }

    const reportCall = await invoke(
      'growth.report',
      {
        portfolioResults,
        receipts: runReceipts,
        priorSnapshot,
      },
      { modelInvokeFn: runModelFn, tokenBudget, bypassCache },
    );
    runReceipts.push(reportCall.receipt);

    return {
      packId: loaded.manifest.packId,
      packVersion: loaded.manifest.version,
      manifestDigest: loaded.manifestDigest,
      contractDigest: expectedContractDigest,
      domains: portfolioResults,
      report: reportCall.output,
      receipts: runReceipts,
      accumulation: accumulation.summarize(),
    };
  }

  const pack = {
    manifest: loaded.manifest,
    manifestDigest: loaded.manifestDigest,
    contractDigest: expectedContractDigest,
    revocationRegistry,
    approvalVerifier,
    accumulation,
    listAbilities: () => loaded.manifest.abilities,
    invoke,
    executeApprovalGatedAction,
    runPipeline,
    getReceipts: () => [...receipts],
    clearCache: () => deterministicCache.clear(),
  };

  pack.reflexes = createGrowthReflexController({
    pack,
    manifest: loaded.manifest,
    emitEvent,
  });

  return pack;
}

export {
  ABILITY_PACK_SCHEMA,
  canonicalJson,
  createAbilityReceipt,
  loadAbilityPackManifest,
  sha256Hex,
  validateAbilityPackManifest,
  createGrowthReflexController,
  runGrowthAudit,
  runGrowthSearch,
  runGrowthClaims,
  runGrowthOpportunities,
  runGrowthReport,
  ComputationalAccumulationTracker,
  INVALIDATION_AXES,
  PROVENANCE_CLASSES,
  ApprovalGrantVerifier,
  RevocationRegistry,
  containUntrustedText,
  generateEd25519KeyPair,
  isPrivateOrReservedIp,
  issueApprovalGrant,
  pinnedPublicHttpFetch,
  runInReadOnlyNodeSandbox,
  signCanonicalPayload,
  signPackManifest,
  validatePublicTargetUrl,
  verifyCanonicalSignature,
  verifyPackManifestSignature,
};
