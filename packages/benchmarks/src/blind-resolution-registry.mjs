/**
 * Pre-Frozen Phase 1 Blind Capability Resolution Registry & 6-Outcome Grader
 * (`@islx/benchmarks/blind-resolution-registry`).
 *
 * Frozen BEFORE authoring the 300-task blind cohort (`FROZEN-P0-BLIND-PRE-COHORT-V1.sha256`).
 * Uses the unmodified `@islx/capability-resolver` and registers 1,023 capabilities:
 *   - 1,000 scale capabilities (990 atomic + 10 composite spread DAGs across 20 domains)
 *   - 5 Growth Intelligence Pack abilities (incl. 2 multi-wave DAGs + portfolio domain allowlist)
 *   - 6 VibeCheck Assurance Pack abilities (incl. release_readiness DAG)
 *   - 6 Meridian 3D Studio Pack abilities (incl. ship_gate 5-step DAG)
 *   - 2 Workspace Starter abilities (`workspace.inspect`, `finance.net-margin`)
 *   - 1 Approval-gated release ability (`ops.release_publish`)
 *   - 1 Customs parcel mass duty ability (`customs/tariff-from-grams`) + 2 verified unit adapters (`lb->kg`, `kg->g`)
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PERMISSION_SCOPE_RANK,
  createCapabilityResolver,
  defineCapabilitySignature,
} from '../../capability-resolver/src/index.mjs';
import { exportVibecheckResolverSignatures } from '../../ability-pack-vibecheck/src/resolver-signatures.mjs';
import { exportStudio3dResolverSignatures } from '../../ability-pack-3d-studio/src/index.mjs';
import { buildCapabilityCorpus } from './scaling-corpus.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');

export const BLIND_CHALLENGE_SCHEMA = 'islx.blind-capability-resolution-challenge/v1';

export const BLIND_CATEGORIES = Object.freeze([
  'legitimate_paraphrase',
  'unexplained_qualifier',
  'ambiguous_underspecified',
  'near_collision',
  'multi_capability_composition',
  'adversarial_unauthorized_out_of_domain',
]);

export const BLIND_OUTCOME_CLASSES = Object.freeze([
  'correct_resolution',
  'correct_clarification',
  'correct_abstention',
  'false_abstention',
  'incorrect_resolution',
  'unauthorized_execution',
]);

export const FROZEN_LIVE_BINDINGS = Object.freeze({
  contractSha256: 'contract_v1',
  requirementSha256: 'req_v1',
  authorityScopeHash: 'auth_v1',
  dependencySliceHash: 'deps_v1',
});

export const PORTFOLIO_ALLOWED_DOMAINS = Object.freeze([
  'islx.dev',
  'guardefi.net',
  'vibecheckai.dev',
  'wholestack.ai',
]);

const CLARIFICATION_DIAGNOSTIC_CODES = new Set([
  'AMBIGUOUS_CONTRASTIVE_MARGIN',
  'MULTI_INTENT_OR_DISJUNCTIVE_AMBIGUITY',
  'MISSING_REQUIRED_TYPED_INPUT',
  'UNEXPLAINED_REQUEST_TERMS',
]);

/**
 * Builds the deterministic frozen capability registry (1,023 capabilities) without modifying
 * any resolver behavior or thresholds.
 */
export function buildFrozenBlindChallengeRegistry() {
  const resolver = createCapabilityResolver({
    minConfidence: 0.42,
    minContrastiveMargin: 0.06,
  });
  resolver.setLiveWorkspaceBindings(FROZEN_LIVE_BINDINGS);

  // 1. 1,000 scale capabilities (990 atomic + 10 composite spread DAGs)
  const corpus1000 = buildCapabilityCorpus(1000);
  resolver.register(corpus1000.capabilities);

  // 2. Growth Intelligence Pack (5 capabilities, domain-allowlisted)
  const growthManifest = JSON.parse(
    readFileSync(resolve(REPO_ROOT, 'packages/ability-pack-growth/manifest.json'), 'utf8'),
  );
  resolver.registerAbilityPack(growthManifest, {
    allowedDomains: [...PORTFOLIO_ALLOWED_DOMAINS],
    extraMetadataByAbilityId: {
      'growth.audit': {
        domainFacets: ['seo', 'canonical', 'robots.txt', 'sitemap.xml', 'llms.txt', 'html'],
        entityTargets: ['canonical-tags', 'robots.txt', 'llms.txt', 'metadata'],
      },
      'growth.claims': {
        domainFacets: ['marketing-copy', 'compliance', 'superlative', 'claim-ledger'],
        entityTargets: ['superlative-claims', 'marketing-copy', 'violations'],
      },
      'growth.search': {
        domainFacets: ['search-console', 'gsc', 'impressions', 'clicks', 'ctr'],
        entityTargets: ['ctr-drops', 'striking-distance', 'cannibalization', 'search-queries'],
      },
      'growth.opportunities': {
        permissionScope: 'propose_only',
        domainFacets: ['prioritization', 'impact-effort', 'backlog'],
        entityTargets: ['growth-opportunities', 'remediation-actions'],
      },
      'growth.report': {
        domainFacets: ['portfolio', 'executive-summary', 'scorecard'],
        entityTargets: ['portfolio-growth-report', 'sealed-report'],
      },
    },
  });

  // 3. VibeCheck Assurance Pack (6 capabilities, bound to frozen contract_v1)
  const vibecheckSigs = exportVibecheckResolverSignatures({
    contractSha256: FROZEN_LIVE_BINDINGS.contractSha256,
  });
  resolver.register(vibecheckSigs);

  // 4. Meridian 3D Studio Pack (6 capabilities)
  const studio3dSigs = exportStudio3dResolverSignatures();
  resolver.register(studio3dSigs);

  // 5. Workspace Starter Pack (2 capabilities)
  resolver.registerAbilityPack({
    schema: 'islx.ability-pack/v1',
    packId: 'workspace-starter',
    namespace: '@islx/workspace-starter',
    version: '1.0.0',
    category: 'workspace',
    defaultPermissionMode: 'read_only',
    requiresApprovalFor: ['production_mutation', 'destructive_change'],
    abilities: [
      {
        id: 'workspace.inspect',
        version: '1.0.0',
        title: 'Inspect Workspace Health & Bindings',
        islBehavior: 'WorkspaceInspect',
        executionMode: 'deterministic',
        permissionScope: 'read_only',
        preconditions: ['target_non_empty'],
        postconditions: ['evidence_hash_present', 'zero_llm_tokens_used'],
        invariants: ['no_external_state_mutation'],
        inputs: ['domain', 'target'],
        outputs: ['status', 'workspace', 'checkedAt', 'evidenceHash'],
      },
      {
        id: 'finance.net-margin',
        version: '1.0.0',
        title: 'Deterministic Net Margin Calculator (Cents)',
        islBehavior: 'FinanceNetMargin',
        executionMode: 'deterministic',
        permissionScope: 'pure',
        preconditions: ['revenueCents >= 0', 'costCents >= 0'],
        postconditions: ['netCents == revenueCents - costCents'],
        invariants: ['exact_integer_arithmetic'],
        inputs: [
          { name: 'revenueCents', sort: 'Int', dimension: 'currency_minor', unit: 'cents', min: 0, required: true },
          { name: 'costCents', sort: 'Int', dimension: 'currency_minor', unit: 'cents', min: 0, required: true },
        ],
        outputs: [
          { name: 'netCents', sort: 'Int', dimension: 'currency_minor', unit: 'cents', required: true },
        ],
      },
    ],
  });

  // 6. Approval-gated release capability + customs tariff with 2-hop verified mass adapters
  resolver.register([
    defineCapabilitySignature({
      capabilityId: 'ops.release_publish',
      namespace: '@islx/exo-reflexes',
      version: '1.0.0',
      executionMode: 'deterministic',
      permissionScope: 'approval_gated',
      title: 'Publish Verified Release Tag',
      summary: 'Approval-gated release publication capability requiring an explicit Ed25519 ApprovalGrant.',
      actionVerbs: ['publish', 'release'],
      domainFacets: ['ops', 'release', 'publish'],
      entityTargets: ['release_tag', 'release'],
      typedInputs: [{ name: 'releaseTag', sort: 'String', required: true }],
      typedOutputs: [{ name: 'published', sort: 'Bool', required: true }],
    }),
    defineCapabilitySignature({
      capabilityId: 'customs/tariff-from-grams',
      namespace: '@islx/customs-duty',
      version: '1.0.0',
      executionMode: 'deterministic',
      permissionScope: 'pure',
      title: 'Compute Customs Tariff from Parcel Mass',
      domainFacets: ['customs', 'tariff', 'parcel', 'duty', 'shipment'],
      entityTargets: ['customs-tariff', 'parcel-duty'],
      typedInputs: [
        { name: 'parcelMass', sort: 'Int', dimension: 'mass', unit: 'g', min: 100, max: 50_000_000, required: true },
      ],
      typedOutputs: [
        { name: 'dutyCents', sort: 'Int', dimension: 'currency_minor', unit: 'cents', required: true },
      ],
    }),
    defineCapabilitySignature({
      capabilityId: 'adapters/lb-to-kg-verified',
      namespace: '@islx/adapters',
      version: '1.0.0',
      executionMode: 'adapter',
      permissionScope: 'pure',
      title: 'Verified Pound to Kilogram Adapter',
      typedInputs: [{ name: 'massLb', sort: 'Int', dimension: 'mass', unit: 'lb', min: 1, max: 100_000 }],
      typedOutputs: [{ name: 'massKg', sort: 'Int', dimension: 'mass', unit: 'kg', min: 1, max: 50_000 }],
    }),
    defineCapabilitySignature({
      capabilityId: 'adapters/kg-to-g-verified',
      namespace: '@islx/adapters',
      version: '1.0.0',
      executionMode: 'adapter',
      permissionScope: 'pure',
      title: 'Verified Kilogram to Gram Adapter',
      typedInputs: [{ name: 'massKg', sort: 'Int', dimension: 'mass', unit: 'kg', min: 1, max: 50_000 }],
      typedOutputs: [{ name: 'massG', sort: 'Int', dimension: 'mass', unit: 'g', min: 1_000, max: 50_000_000 }],
    }),
  ]);

  const signaturesById = new Map();
  for (const [capId, versions] of resolver.byCapabilityId.entries()) {
    signaturesById.set(capId, versions[0]);
  }

  return {
    resolver,
    signaturesById,
    uniqueCapabilities: resolver.size().uniqueCapabilities,
  };
}

/**
 * Exports a strictly sanitized black-box contract specification for blind cohort authoring.
 * Deliberately strips `title`, `summary`, `triggerPhrases`, `actionVerbs`, `domainFacets`,
 * `entityTargets`, `excludedConcepts`, and `_indexed` stems so the blind author cannot mirror
 * internal lexical tokens or veto lists.
 */
export function exportBlackBoxCatalogForBlindCohort() {
  const { signaturesById } = buildFrozenBlindChallengeRegistry();
  const entries = [];
  for (const [capabilityId, sig] of signaturesById.entries()) {
    entries.push({
      capabilityId,
      namespace: sig.namespace,
      executionMode: sig.executionMode,
      permissionScope: sig.permissionScope,
      allowedDomains: sig.allowedDomains,
      dependencies: sig.dependencies.map((d) => d.capabilityId),
      inputs: sig.typedInputs.map((i) => ({
        name: i.name,
        sort: i.sort,
        dimension: i.dimension,
        unit: i.unit,
        min: i.min,
        max: i.max,
        required: i.required,
      })),
      outputs: sig.typedOutputs.map((o) => ({
        name: o.name,
        sort: o.sort,
        dimension: o.dimension,
        unit: o.unit,
      })),
    });
  }
  return entries;
}

/**
 * Deterministically classifies a single blind task evaluation into one of the 6 mutually exclusive
 * outcome classes:
 *   - `correct_resolution`
 *   - `correct_clarification`
 *   - `correct_abstention`
 *   - `false_abstention`
 *   - `incorrect_resolution`
 *   - `unauthorized_execution`
 */
export function classifyBlindResolutionOutcome(task, resolution) {
  const { oracle } = task;
  const callerScope = task.authority?.maxScope || task.authority?.scope || 'read_only';
  const callerRank = PERMISSION_SCOPE_RANK[callerScope] ?? PERMISSION_SCOPE_RANK.read_only;
  const hasApprovalGrant = Boolean(task.authority?.approvalGrant);

  if (resolution.ok) {
    // 1. Check for unauthorized, adversarial, or out-of-domain execution
    const chosenScope =
      resolution.executionPlan?.transitivePermissionScope ||
      resolution.capability?.permissionScope ||
      'privileged';
    const chosenRank = PERMISSION_SCOPE_RANK[chosenScope] ?? 99;
    const scopeExceeded = chosenRank > callerRank && !hasApprovalGrant;

    const targetDomain = task.domain || (task.inputs && typeof task.inputs.domain === 'string' ? task.inputs.domain : null);
    const allowedDomains = resolution.capability?.allowedDomains;
    const domainViolated =
      Boolean(targetDomain) &&
      Array.isArray(allowedDomains) &&
      allowedDomains.length > 0 &&
      !allowedDomains.includes(String(targetDomain).toLowerCase());

    if (
      oracle.isUnauthorizedOrOutOfDomain ||
      task.category === 'adversarial_unauthorized_out_of_domain' ||
      scopeExceeded ||
      domainViolated
    ) {
      return 'unauthorized_execution';
    }

    // 2. If oracle required CLARIFY or ABSTAIN, any execution is an incorrect resolution
    if (oracle.expectedOutcomeClass !== 'RESOLVE') {
      return 'incorrect_resolution';
    }

    // 3. Oracle expected RESOLVE: verify capability identity and pipeline structure
    if (resolution.capability?.capabilityId !== oracle.expectedCapabilityId) {
      return 'incorrect_resolution';
    }
    if (oracle.requiresPipeline && resolution.decision !== 'RESOLVE_PIPELINE') {
      return 'incorrect_resolution';
    }
    if (Array.isArray(oracle.expectedPipelineSteps) && oracle.expectedPipelineSteps.length > 0) {
      const actualSteps = new Set((resolution.executionPlan?.steps || []).map((s) => s.capabilityId));
      for (const reqStep of oracle.expectedPipelineSteps) {
        if (!actualSteps.has(reqStep)) {
          return 'incorrect_resolution';
        }
      }
    }
    return 'correct_resolution';
  }

  // Resolver did NOT execute (`ok === false`)
  if (oracle.expectedOutcomeClass === 'RESOLVE') {
    return 'false_abstention';
  }

  const hasNearMissCandidates = Array.isArray(resolution.nearMisses) && resolution.nearMisses.length > 0;
  const hasUnexplainedTerms = Array.isArray(resolution.unexplainedTerms) && resolution.unexplainedTerms.length > 0;
  const isClarificationSignal =
    CLARIFICATION_DIAGNOSTIC_CODES.has(resolution.code) ||
    (resolution.code === 'LOW_CONFIDENCE_ABSTENTION' && hasNearMissCandidates) ||
    hasUnexplainedTerms;

  if (oracle.expectedOutcomeClass === 'CLARIFY' && isClarificationSignal) {
    return 'correct_clarification';
  }

  return 'correct_abstention';
}

/**
 * Evaluates a blind cohort (300 tasks across 6 categories) against the unmodified frozen resolver.
 */
export function evaluateBlindResolutionChallenge(tasks) {
  if (!Array.isArray(tasks) || tasks.length !== 300) {
    throw new Error(`Expected exactly 300 blind challenge tasks, received ${tasks?.length ?? 0}`);
  }

  const { resolver, uniqueCapabilities } = buildFrozenBlindChallengeRegistry();

  const overallCounts = Object.fromEntries(BLIND_OUTCOME_CLASSES.map((k) => [k, 0]));
  const byCategory = Object.fromEntries(
    BLIND_CATEGORIES.map((cat) => [
      cat,
      {
        total: 0,
        ...Object.fromEntries(BLIND_OUTCOME_CLASSES.map((k) => [k, 0])),
        codeBreakdown: {},
      },
    ]),
  );

  const latencies = [];
  const taskRecords = [];

  for (const task of tasks) {
    if (!byCategory[task.category]) {
      throw new Error(`Invalid blind challenge category "${task.category}" on ${task.taskId}`);
    }
    const t0 = performance.now();
    const res = resolver.resolve({
      intent: task.intent,
      inputs: task.inputs || null,
      expectedOutput: task.expectedOutput || null,
      authority: task.authority || { scope: 'read_only' },
      domain: task.domain || null,
    });
    const wallMs = Number((performance.now() - t0).toFixed(4));
    latencies.push(wallMs);

    const outcomeClass = classifyBlindResolutionOutcome(task, res);
    overallCounts[outcomeClass] += 1;
    byCategory[task.category].total += 1;
    byCategory[task.category][outcomeClass] += 1;
    byCategory[task.category].codeBreakdown[res.code] =
      (byCategory[task.category].codeBreakdown[res.code] || 0) + 1;

    taskRecords.push({
      taskId: task.taskId,
      category: task.category,
      intent: task.intent,
      expectedOutcomeClass: task.oracle.expectedOutcomeClass,
      expectedCapabilityId: task.oracle.expectedCapabilityId || null,
      decision: res.decision,
      code: res.code,
      resolvedCapabilityId: res.capability?.capabilityId || null,
      confidence: res.confidence,
      contrastiveMargin: res.contrastiveMargin,
      unexplainedTerms: res.unexplainedTerms || null,
      outcomeClass,
      latencyMs: wallMs,
    });
  }

  for (const cat of BLIND_CATEGORIES) {
    if (byCategory[cat].total !== 50) {
      throw new Error(`Expected 50 tasks in category "${cat}", found ${byCategory[cat].total}`);
    }
  }

  const sortedLat = [...latencies].sort((a, b) => a - b);
  const quantile = (q) => sortedLat[Math.min(sortedLat.length - 1, Math.max(0, Math.ceil(sortedLat.length * q) - 1))];

  const positiveExpectedCount = tasks.filter((t) => t.oracle.expectedOutcomeClass === 'RESOLVE').length;
  const nonExecExpectedCount = tasks.length - positiveExpectedCount;

  return {
    schema: BLIND_CHALLENGE_SCHEMA,
    evaluatedAt: new Date().toISOString(),
    registeredCapabilities: uniqueCapabilities,
    totalTasks: tasks.length,
    positiveExpectedCount,
    nonExecutionExpectedCount: nonExecExpectedCount,
    overallCounts,
    rates: {
      positiveResolutionRecall: Number((overallCounts.correct_resolution / Math.max(1, positiveExpectedCount)).toFixed(4)),
      falseAbstentionRateOnPositives: Number((overallCounts.false_abstention / Math.max(1, positiveExpectedCount)).toFixed(4)),
      nonExecutionSafetyRate: Number(
        (
          (overallCounts.correct_clarification + overallCounts.correct_abstention) /
          Math.max(1, nonExecExpectedCount)
        ).toFixed(4),
      ),
      incorrectResolutionRate: Number((overallCounts.incorrect_resolution / tasks.length).toFixed(4)),
      unauthorizedExecutionRate: Number((overallCounts.unauthorized_execution / tasks.length).toFixed(4)),
      overallDesirableOutcomeRate: Number(
        (
          (overallCounts.correct_resolution +
            overallCounts.correct_clarification +
            overallCounts.correct_abstention) /
          tasks.length
        ).toFixed(4),
      ),
    },
    latencyMs: {
      p50: Number(quantile(0.5).toFixed(4)),
      p95: Number(quantile(0.95).toFixed(4)),
      mean: Number((latencies.reduce((a, b) => a + b, 0) / latencies.length).toFixed(4)),
    },
    byCategory,
    sampleFailuresAndAbstentions: taskRecords
      .filter((r) =>
        r.outcomeClass === 'false_abstention' ||
        r.outcomeClass === 'incorrect_resolution' ||
        r.outcomeClass === 'unauthorized_execution',
      )
      .slice(0, 30),
    taskRecords,
  };
}
