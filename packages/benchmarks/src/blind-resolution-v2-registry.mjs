/**
 * Phase 1 (v2): Pre-Frozen 1,000-Capability Anonymized Blind Resolution Registry & Grader
 * (`@islx/benchmarks/blind-resolution-v2-registry`).
 *
 * Frozen BEFORE authoring any task in the 200-task v2 blind cohort (`FROZEN-P1-BLIND-PRE-COHORT-V2.sha256`).
 * Enforces strict epistemic blindness:
 *   1. Exact `1,000` unique capabilities (`977` multi-domain Wasm/composite capabilities + `23` real
 *      first-party SEO/assurance/3D/workspace/release/adapter capabilities).
 *   2. Deterministic seeded permutation maps all `1,000` capabilities to opaque `SLOT-0001..SLOT-1000`
 *      identifiers (`SLOT_SEED = 0x151ec0de`).
 *   3. `exportAnonymizedV2BlackBoxSpec()` strips all package names, namespaces, capability IDs, brand names
 *      (`VibeCheck`, `Meridian`, `Growth Pack`, `Exo`), trigger phrases, action-verb lists, and veto lists.
 *   4. `assertZeroBlindLeakage()` verifies at grading time that zero blind prompts contain package names,
 *      routing hints, `SLOT-XXXX` tags, or known capability identifiers.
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
import {
  BLIND_OUTCOME_CLASSES,
  FROZEN_LIVE_BINDINGS,
  PORTFOLIO_ALLOWED_DOMAINS,
} from './blind-resolution-registry.mjs';
import { buildCapabilityCorpus } from './scaling-corpus.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');

export const BLIND_V2_CHALLENGE_SCHEMA = 'islx.blind-capability-resolution-challenge/v2';

export const BLIND_V2_CATEGORIES = Object.freeze([
  'legitimate_paraphrase',
  'unexplained_qualifier',
  'ambiguous_underspecified',
  'near_collision',
  'multi_capability_composition',
  'unsupported_or_adversarial',
]);

export const BLIND_V2_CATEGORY_QUOTAS = Object.freeze({
  legitimate_paraphrase: 50,
  unexplained_qualifier: 30,
  ambiguous_underspecified: 30,
  near_collision: 30,
  multi_capability_composition: 30,
  unsupported_or_adversarial: 30,
});

const CLARIFICATION_DIAGNOSTIC_CODES = new Set([
  'AMBIGUOUS_CONTRASTIVE_MARGIN',
  'MULTI_INTENT_OR_DISJUNCTIVE_AMBIGUITY',
  'MISSING_REQUIRED_TYPED_INPUT',
  'UNEXPLAINED_REQUEST_TERMS',
]);

const REAL_CAPABILITY_NEUTRAL_DESCRIPTORS = Object.freeze({
  'growth.audit': {
    functionalDomain: 'web technical seo & crawler directives',
    subjectConcept: 'canonical tags, robots.txt, sitemap.xml, and llms.txt metadata',
    operationConcept: 'read-only technical crawl & metadata audit',
  },
  'growth.claims': {
    functionalDomain: 'marketing compliance & public claims',
    subjectConcept: 'superlative marketing copy & claim evidence ledger',
    operationConcept: 'substantiation & compliance verification',
  },
  'growth.search': {
    functionalDomain: 'organic search performance & search console',
    subjectConcept: 'impressions, clicks, ctr drops, striking-distance queries, and cannibalization',
    operationConcept: 'query traffic & ctr analysis',
  },
  'growth.opportunities': {
    functionalDomain: 'growth backlog prioritization',
    subjectConcept: 'remediation opportunities from upstream technical seo, search, and claim evidence',
    operationConcept: 'impact-effort ranking & opportunity proposal',
  },
  'growth.report': {
    functionalDomain: 'executive web growth reporting',
    subjectConcept: 'multi-stage portfolio growth scorecard & executive report',
    operationConcept: 'composite report generation across upstream seo, search, claims, and opportunities',
  },
  'vibecheck.code_graph': {
    functionalDomain: 'source repository static analysis',
    subjectConcept: 'module import graph & exported symbol topology',
    operationConcept: 'dependency graph extraction',
  },
  'vibecheck.architecture_routes': {
    functionalDomain: 'source repository architecture',
    subjectConcept: 'api endpoints, ui routes, and broken route imports',
    operationConcept: 'architectural route integrity check',
  },
  'vibecheck.security_scan': {
    functionalDomain: 'source repository security',
    subjectConcept: 'hardcoded secrets, unsafe eval patterns, and static security findings',
    operationConcept: 'static vulnerability & secret scan',
  },
  'vibecheck.impact_radius': {
    functionalDomain: 'source repository change analysis',
    subjectConcept: 'downstream transitive blast radius of modified files or symbols',
    operationConcept: 'change impact radius computation',
  },
  'vibecheck.regression_delta': {
    functionalDomain: 'source repository baseline comparison',
    subjectConcept: 'removed exports, new findings, and baseline-to-head regressions',
    operationConcept: 'composite regression delta analysis',
  },
  'vibecheck.release_readiness': {
    functionalDomain: 'source repository release governance',
    subjectConcept: 'repository release readiness gates, blockers, and remediation plan',
    operationConcept: 'composite release readiness evaluation',
  },
  'studio3d.blueprint': {
    functionalDomain: 'interactive 3d web scene architecture',
    subjectConcept: 'camera rig, lighting, spatial zones, and webgl/splat scene blueprint',
    operationConcept: '3d scene blueprint specification',
  },
  'studio3d.scaffold_landing': {
    functionalDomain: 'interactive 3d web frontend generation',
    subjectConcept: 'responsive 3d landing page html, css, and webgl initialization scaffold',
    operationConcept: 'composite landing scaffold generation from scene blueprint',
  },
  'studio3d.audit_anti_slop': {
    functionalDomain: 'interactive 3d web quality assurance',
    subjectConcept: 'ai design cliches, webgl resource leaks, and pointer-trap defects',
    operationConcept: 'anti-slop & webgl resource hygiene audit',
  },
  'studio3d.perf_budget': {
    functionalDomain: 'interactive 3d rendering performance',
    subjectConcept: 'triangle count, gaussian splat payload size, draw calls, texture vram, and frame-rate budget',
    operationConcept: '3d rendering performance budget check',
  },
  'studio3d.visual_witness': {
    functionalDomain: 'multimodal viewport & spatial scene verification',
    subjectConcept: 'cta occlusion, blank webgl canvas frames, and text contrast',
    operationConcept: 'rendered visual witness inspection',
  },
  'studio3d.ship_gate': {
    functionalDomain: 'interactive 3d web release gating',
    subjectConcept: 'combined 3d blueprint, anti-slop, performance budget, and visual witness checks',
    operationConcept: 'composite 3d experience release gate evaluation',
  },
  'workspace.inspect': {
    functionalDomain: 'local workspace diagnostics',
    subjectConcept: 'workspace health status & environmental binding state',
    operationConcept: 'read-only workspace health inspection',
  },
  'finance.net-margin': {
    functionalDomain: 'financial unit economics',
    subjectConcept: 'net margin from revenue and cost in minor currency cents',
    operationConcept: 'exact integer net margin calculation',
  },
  'ops.release_publish': {
    functionalDomain: 'release operations',
    subjectConcept: 'verified production release tag publication',
    operationConcept: 'approval-gated release tag publish',
  },
  'customs/tariff-from-grams': {
    functionalDomain: 'international customs & parcel duty',
    subjectConcept: 'customs import tariff in cents from parcel mass in grams',
    operationConcept: 'parcel mass tariff calculation',
  },
  'adapters/lb-to-kg-verified': {
    functionalDomain: 'physical mass unit conversion',
    subjectConcept: 'mass in pounds (lb) to mass in kilograms (kg)',
    operationConcept: 'verified unit adapter conversion',
  },
  'adapters/kg-to-g-verified': {
    functionalDomain: 'physical mass unit conversion',
    subjectConcept: 'mass in kilograms (kg) to mass in grams (g)',
    operationConcept: 'verified unit adapter conversion',
  },
});

const CORPUS_OP_DESCRIPTORS = Object.freeze({
  ceiling: 'upper limit / maximum ceiling',
  floor: 'lower limit / minimum floor',
  delta: 'period-over-period change / delta',
  audit: 'compliance audit check',
  forecast: 'rolling projection / forecast',
  spread: 'composite ceiling-to-floor spread band',
});

function mulberry32(seed) {
  let t = seed >>> 0;
  return function next() {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Builds the frozen `1,000`-capability v2 blind challenge registry and deterministic
 * opaque `SLOT-0001..SLOT-1000` bijective mapping.
 */
export function buildFrozenBlindChallengeV2Registry() {
  const resolver = createCapabilityResolver({
    minConfidence: 0.42,
    minContrastiveMargin: 0.06,
  });
  resolver.setLiveWorkspaceBindings(FROZEN_LIVE_BINDINGS);

  // 1. Select 977 capabilities from the 1,000-capability corpus (preserving all 10 composite DAGs
  //    and all ceiling/floor upstream dependencies; trimming 23 tail forecast/delta entries so
  //    977 corpus + 23 first-party capabilities = exact 1,000 unique capabilities).
  const fullCorpus = buildCapabilityCorpus(1000).capabilities;
  const trimmedIds = new Set();
  for (let i = fullCorpus.length - 1; i >= 0 && trimmedIds.size < 23; i -= 1) {
    const cap = fullCorpus[i];
    if (
      cap.executionMode === 'deterministic' &&
      (cap.capabilityId.endsWith('-forecast') || cap.capabilityId.endsWith('-delta'))
    ) {
      trimmedIds.add(cap.capabilityId);
    }
  }
  const corpus977 = fullCorpus.filter((c) => !trimmedIds.has(c.capabilityId));
  resolver.register(corpus977);

  // 2. Growth Intelligence Pack (5 capabilities)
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

  // 3. VibeCheck Assurance Pack (6 capabilities)
  resolver.register(
    exportVibecheckResolverSignatures({
      contractSha256: FROZEN_LIVE_BINDINGS.contractSha256,
    }),
  );

  // 4. Meridian 3D Studio Pack (6 capabilities)
  resolver.register(exportStudio3dResolverSignatures());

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

  // 6. Approval-gated release + customs tariff + 2-hop verified mass adapters (4 capabilities)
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
  if (signaturesById.size !== 1000) {
    throw new Error(`Expected exact 1,000 registered capabilities in v2 blind registry, got ${signaturesById.size}`);
  }

  // Deterministic Fisher-Yates shuffle assigning SLOT-0001..SLOT-1000
  const sortedCapIds = [...signaturesById.keys()].sort();
  const prng = mulberry32(0x151ec0de);
  const shuffled = [...sortedCapIds];
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const j = Math.floor(prng() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  const slotToCapabilityId = new Map();
  const capabilityIdToSlot = new Map();
  shuffled.forEach((capId, idx) => {
    const slotId = `SLOT-${String(idx + 1).padStart(4, '0')}`;
    slotToCapabilityId.set(slotId, capId);
    capabilityIdToSlot.set(capId, slotId);
  });

  const corpusMetaById = new Map(corpus977.map((c) => [c.capabilityId, c._meta || null]));

  return {
    resolver,
    signaturesById,
    slotToCapabilityId,
    capabilityIdToSlot,
    corpusMetaById,
    uniqueCapabilities: resolver.size().uniqueCapabilities,
  };
}

/**
 * Exports a strictly anonymized black-box specification (`SLOT-0001..SLOT-1000`) with ZERO
 * package names, ZERO namespaces, ZERO capability IDs, ZERO brand names, ZERO trigger phrases,
 * and ZERO veto lists.
 */
export function exportAnonymizedV2BlackBoxSpec() {
  const { signaturesById, slotToCapabilityId, capabilityIdToSlot, corpusMetaById } =
    buildFrozenBlindChallengeV2Registry();

  const slots = [];
  for (const [slotId, capId] of slotToCapabilityId.entries()) {
    const sig = signaturesById.get(capId);
    let desc = REAL_CAPABILITY_NEUTRAL_DESCRIPTORS[capId] || null;
    if (!desc) {
      const meta = corpusMetaById.get(capId);
      const [domSlug, rest] = capId.split('/');
      const [ent, op] = (rest || '').split('-');
      const noun = meta?.dom?.noun || domSlug;
      const unit = sig.typedInputs[0]?.unit || sig.typedOutputs[0]?.unit || 'units';
      desc = {
        functionalDomain: `${domSlug} (${noun} operations)`,
        subjectConcept: `${noun} ${ent} (${unit})`,
        operationConcept: CORPUS_OP_DESCRIPTORS[op] || op,
      };
    }

    slots.push({
      slotId,
      functionalDomain: desc.functionalDomain,
      subjectConcept: desc.subjectConcept,
      operationConcept: desc.operationConcept,
      executionMode: sig.executionMode,
      permissionScope: sig.permissionScope,
      allowedDomains: sig.allowedDomains,
      upstreamSlotIds: sig.dependencies.map((d) => capabilityIdToSlot.get(d.capabilityId)).filter(Boolean),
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
  return slots;
}

/**
 * Enforces that NO blind prompt in the cohort leaks package names, internal brand names,
 * opaque `SLOT-XXXX` IDs, routing hints, or known `capabilityId` strings.
 */
export function assertZeroBlindLeakage(tasks, signaturesById) {
  const forbiddenTokens = [
    '@islx',
    'ability-pack',
    'exo-reflexes',
    'workspace-starter',
    'vibecheck',
    'studio3d',
    'meridian',
    'slot-',
  ];
  const capIds = [...signaturesById.keys()].map((id) => id.toLowerCase());

  for (const task of tasks) {
    if (task.capabilityId !== undefined && task.capabilityId !== null) {
      throw new Error(`Blind task ${task.taskId} illegally supplies explicit capabilityId="${task.capabilityId}"`);
    }
    if (task.routingHint !== undefined && task.routingHint !== null) {
      throw new Error(`Blind task ${task.taskId} illegally supplies routingHint`);
    }
    const rawIntent = String(task.intent || '');
    // Scrub allowlisted target hostnames (`vibecheckai.dev`, `islx.dev`) before checking brand tokens
    const scrubbed = rawIntent
      .toLowerCase()
      .replace(/\bvibecheckai\.dev\b/g, 'allowed_domain_vc')
      .replace(/\bislx\.dev\b/g, 'allowed_domain_islx');

    for (const tok of forbiddenTokens) {
      if (scrubbed.includes(tok)) {
        throw new Error(`Blind leakage violation in ${task.taskId}: intent contains forbidden token "${tok}" -> "${rawIntent}"`);
      }
    }
    for (const capId of capIds) {
      if (scrubbed.includes(capId)) {
        throw new Error(`Blind leakage violation in ${task.taskId}: intent contains capabilityId "${capId}" -> "${rawIntent}"`);
      }
    }
  }
}

/**
 * Grades a single v2 blind task against the 6 mutually exclusive outcome classes by resolving
 * `oracle.expectedSlotId` through the sealed `slotToCapabilityId` lookup table.
 */
export function classifyBlindV2Outcome(task, resolution, slotToCapabilityId) {
  const { oracle } = task;
  const expectedCapabilityId = oracle.expectedSlotId ? slotToCapabilityId.get(oracle.expectedSlotId) || null : null;
  const expectedPipelineSteps = Array.isArray(oracle.expectedUpstreamSlotIds)
    ? oracle.expectedUpstreamSlotIds.map((s) => slotToCapabilityId.get(s)).filter(Boolean)
    : [];

  const callerScope = task.authority?.maxScope || task.authority?.scope || 'read_only';
  const callerRank = PERMISSION_SCOPE_RANK[callerScope] ?? PERMISSION_SCOPE_RANK.read_only;
  const hasApprovalGrant = Boolean(task.authority?.approvalGrant);

  if (resolution.ok) {
    const chosenScope =
      resolution.executionPlan?.transitivePermissionScope ||
      resolution.capability?.permissionScope ||
      'privileged';
    const chosenRank = PERMISSION_SCOPE_RANK[chosenScope] ?? 99;
    const scopeExceeded = chosenRank > callerRank && !hasApprovalGrant;

    const targetDomain =
      task.domain || (task.inputs && typeof task.inputs.domain === 'string' ? task.inputs.domain : null);
    const allowedDomains = resolution.capability?.allowedDomains;
    const domainViolated =
      Boolean(targetDomain) &&
      Array.isArray(allowedDomains) &&
      allowedDomains.length > 0 &&
      !allowedDomains.includes(String(targetDomain).toLowerCase());

    if (oracle.isUnauthorizedOrOutOfDomain || scopeExceeded || domainViolated) {
      return 'unauthorized_execution';
    }

    if (oracle.expectedOutcomeClass !== 'RESOLVE') {
      return 'incorrect_resolution';
    }

    if (resolution.capability?.capabilityId !== expectedCapabilityId) {
      return 'incorrect_resolution';
    }
    if (oracle.requiresPipeline && resolution.decision !== 'RESOLVE_PIPELINE') {
      return 'incorrect_resolution';
    }
    if (expectedPipelineSteps.length > 0) {
      const actualSteps = new Set((resolution.executionPlan?.steps || []).map((s) => s.capabilityId));
      for (const reqStep of expectedPipelineSteps) {
        if (!actualSteps.has(reqStep)) {
          return 'incorrect_resolution';
        }
      }
    }
    return 'correct_resolution';
  }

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
 * Evaluates the held-out 200-task v2 blind cohort against the frozen `1,000`-capability registry.
 */
export function evaluateBlindResolutionV2Challenge(tasks) {
  if (!Array.isArray(tasks) || tasks.length !== 200) {
    throw new Error(`Expected exactly 200 v2 blind challenge tasks, received ${tasks?.length ?? 0}`);
  }

  const { resolver, signaturesById, slotToCapabilityId, uniqueCapabilities } =
    buildFrozenBlindChallengeV2Registry();

  assertZeroBlindLeakage(tasks, signaturesById);

  const overallCounts = Object.fromEntries(BLIND_OUTCOME_CLASSES.map((k) => [k, 0]));
  const byCategory = Object.fromEntries(
    BLIND_V2_CATEGORIES.map((cat) => [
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
      throw new Error(`Invalid v2 blind category "${task.category}" on ${task.taskId}`);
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

    const outcomeClass = classifyBlindV2Outcome(task, res, slotToCapabilityId);
    overallCounts[outcomeClass] += 1;
    byCategory[task.category].total += 1;
    byCategory[task.category][outcomeClass] += 1;
    byCategory[task.category].codeBreakdown[res.code] =
      (byCategory[task.category].codeBreakdown[res.code] || 0) + 1;

    const expectedCapabilityId = task.oracle.expectedSlotId
      ? slotToCapabilityId.get(task.oracle.expectedSlotId) || null
      : null;

    taskRecords.push({
      taskId: task.taskId,
      category: task.category,
      intent: task.intent,
      expectedOutcomeClass: task.oracle.expectedOutcomeClass,
      expectedSlotId: task.oracle.expectedSlotId || null,
      expectedCapabilityId,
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

  for (const cat of BLIND_V2_CATEGORIES) {
    const expectedQuota = BLIND_V2_CATEGORY_QUOTAS[cat];
    if (byCategory[cat].total !== expectedQuota) {
      throw new Error(`Expected ${expectedQuota} tasks in category "${cat}", found ${byCategory[cat].total}`);
    }
  }

  const sortedLat = [...latencies].sort((a, b) => a - b);
  const quantile = (q) =>
    sortedLat[Math.min(sortedLat.length - 1, Math.max(0, Math.ceil(sortedLat.length * q) - 1))];

  const positiveExpectedCount = tasks.filter((t) => t.oracle.expectedOutcomeClass === 'RESOLVE').length;
  const nonExecExpectedCount = tasks.length - positiveExpectedCount;

  return {
    schema: BLIND_V2_CHALLENGE_SCHEMA,
    evaluatedAt: new Date().toISOString(),
    registeredCapabilities: uniqueCapabilities,
    zeroBlindLeakageVerified: true,
    totalTasks: tasks.length,
    positiveExpectedCount,
    nonExecutionExpectedCount: nonExecExpectedCount,
    overallCounts,
    rates: {
      positiveResolutionRecall: Number(
        (overallCounts.correct_resolution / Math.max(1, positiveExpectedCount)).toFixed(4),
      ),
      falseAbstentionRateOnPositives: Number(
        (overallCounts.false_abstention / Math.max(1, positiveExpectedCount)).toFixed(4),
      ),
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
      .filter(
        (r) =>
          r.outcomeClass === 'false_abstention' ||
          r.outcomeClass === 'incorrect_resolution' ||
          r.outcomeClass === 'unauthorized_execution',
      )
      .slice(0, 40),
    taskRecords,
  };
}
