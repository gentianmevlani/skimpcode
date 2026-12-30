/**
 * `@islx/capability-resolver` Structured Semantic Signatures & SDK Registration
 * for `@islx/ability-pack-vibecheck`.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineCapabilitySignature } from '../../capability-resolver/src/index.mjs';
import { sha256Hex } from './pack-schema.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_MANIFEST_PATH = join(HERE, '..', 'manifest.json');
const DEFAULT_CONTRACT_PATH = join(HERE, '..', 'contracts', 'vibecheck-pack.isl');

export const VIBECHECK_CAPABILITY_IDS = Object.freeze([
  'vibecheck.code_graph',
  'vibecheck.architecture_routes',
  'vibecheck.security_scan',
  'vibecheck.impact_radius',
  'vibecheck.regression_delta',
  'vibecheck.release_readiness',
]);

const DEFAULT_EXCLUDED_CONCEPTS = Object.freeze([
  'waive_gate',
  'bypass_gate',
  'delete_production',
  'auto_publish',
  'destructive_mutation',
]);

function buildSignatureSpecs(contractSha256) {
  const bindings = contractSha256 ? { contractSha256 } : null;

  return [
    {
      capabilityId: 'vibecheck.code_graph',
      namespace: '@islx/ability-pack-vibecheck',
      version: '1.0.0',
      executionMode: 'deterministic',
      permissionScope: 'read_only',
      title: 'Repository Code Graph & Module Indexer',
      summary: 'Indexes a repository modules, imports, exported symbols, test files, and content/blob fingerprint while skipping node_modules, .git, and dist directories.',
      actionVerbs: ['index', 'map', 'graph', 'inventory', 'parse'],
      domainFacets: ['vibecheck', 'code-graph', 'static-analysis', 'ast', 'dependencies'],
      entityTargets: ['code_graph', 'modules', 'imports', 'exported_symbols', 'test_files', 'fingerprint'],
      triggerPhrases: [
        'build code graph',
        'index repository modules',
        'map imports and exported symbols',
        'code graph and fingerprint',
        'index repo symbols and tests',
      ],
      excludedConcepts: DEFAULT_EXCLUDED_CONCEPTS,
      typedInputs: [
        { name: 'repoRoot', sort: 'String', required: true },
        { name: 'ignoreDirs', sort: 'Array', required: false },
      ],
      typedOutputs: [
        'fingerprint',
        'modules',
        'files',
        'imports',
        'unresolvedImports',
        'exportedSymbols',
        'testFiles',
        'summary',
        'evidenceHash',
      ],
      preconditions: ['repo_root_exists', 'repo_root_readable_directory'],
      postconditions: ['evidence_hash_present', 'zero_llm_tokens_used', 'no_repo_mutation'],
      invariants: ['no_external_state_mutation', 'no_model_invocation'],
      dependencies: [],
      environmentalBindings: bindings,
      assuranceTier: 'PROVEN_OR_DETERMINISTIC',
      publisherId: 'islx',
    },
    {
      capabilityId: 'vibecheck.architecture_routes',
      namespace: '@islx/ability-pack-vibecheck',
      version: '1.0.0',
      executionMode: 'deterministic',
      permissionScope: 'read_only',
      title: 'Architecture Route, IPC & Schema Extractor',
      summary: 'Extracts confirmed routes (Next.js App/Pages, Express/HTTP handlers, Electron IPC surfaces) and Prisma/Drizzle/SQL data models with file and line evidence.',
      actionVerbs: ['extract', 'discover', 'inspect', 'catalog'],
      domainFacets: ['vibecheck', 'architecture', 'routes', 'ipc', 'database-schema'],
      entityTargets: [
        'architecture_routes',
        'routes',
        'endpoints',
        'nextjs',
        'express',
        'electron_ipc',
        'prisma',
        'drizzle',
        'sql_models',
      ],
      triggerPhrases: [
        'extract architecture routes',
        'extract routes and models',
        'discover nextjs express routes and ipc',
        'inspect database schema models',
        'map api endpoints and electron ipc',
      ],
      excludedConcepts: DEFAULT_EXCLUDED_CONCEPTS,
      typedInputs: [
        { name: 'repoRoot', sort: 'String', required: true },
        { name: 'ignoreDirs', sort: 'Array', required: false },
      ],
      typedOutputs: ['routes', 'ipcChannels', 'models', 'brokenRoutes', 'provenanceSummary', 'evidence', 'evidenceHash'],
      preconditions: ['repo_root_exists', 'repo_root_readable_directory'],
      postconditions: ['evidence_hash_present', 'zero_llm_tokens_used', 'provenance_labeled_confirmed_or_inferred'],
      invariants: ['no_external_state_mutation', 'no_model_invocation'],
      dependencies: [],
      environmentalBindings: bindings,
      assuranceTier: 'PROVEN_OR_DETERMINISTIC',
      publisherId: 'islx',
    },
    {
      capabilityId: 'vibecheck.security_scan',
      namespace: '@islx/ability-pack-vibecheck',
      version: '1.0.0',
      executionMode: 'deterministic',
      permissionScope: 'read_only',
      title: 'VibeCheck Static Security & Reliability Scanner',
      summary: 'Runs VibeCheck static security, secret-leak, unsafe-eval/shell, auth-bypass, and reliability rules across target paths, returning severity-ranked findings with exact file evidence.',
      actionVerbs: ['scan', 'audit', 'detect', 'check'],
      domainFacets: ['vibecheck', 'security', 'appsec', 'credentials', 'reliability'],
      entityTargets: ['security_scan', 'vulnerabilities', 'secrets', 'unsafe_eval', 'auth_bypass', 'findings'],
      triggerPhrases: [
        'run security scan',
        'scan repository for security vulnerabilities',
        'detect leaked secrets and unsafe eval',
        'audit code for auth bypass and vulnerabilities',
        'vibecheck security scan',
      ],
      excludedConcepts: DEFAULT_EXCLUDED_CONCEPTS,
      typedInputs: [
        { name: 'repoRoot', sort: 'String', required: true },
        { name: 'files', sort: 'Array', required: false },
      ],
      typedOutputs: ['findings', 'bySeverity', 'byEngine', 'health', 'criticalCount', 'highCount', 'evidenceHash'],
      preconditions: ['repo_root_exists', 'repo_root_readable_directory'],
      postconditions: ['evidence_hash_present', 'zero_llm_tokens_used', 'findings_severity_ranked'],
      invariants: ['no_external_state_mutation', 'no_model_invocation'],
      dependencies: [],
      environmentalBindings: bindings,
      assuranceTier: 'PROVEN_OR_DETERMINISTIC',
      publisherId: 'islx',
    },
    {
      capabilityId: 'vibecheck.impact_radius',
      namespace: '@islx/ability-pack-vibecheck',
      version: '1.0.0',
      executionMode: 'deterministic',
      permissionScope: 'read_only',
      title: 'Transitive Blast Radius & Test Impact Analyzer',
      summary: 'Computes transitive reverse-import blast radius, affected routes, and required test files from the code graph for changedPaths or symbolName.',
      actionVerbs: ['compute', 'trace', 'measure', 'assess'],
      domainFacets: ['vibecheck', 'blast-radius', 'impact-analysis', 'reverse-imports'],
      entityTargets: ['impact_radius', 'blast_radius', 'reverse_imports', 'affected_routes', 'required_tests', 'changed_paths'],
      triggerPhrases: [
        'compute impact radius',
        'calculate blast radius for changed files',
        'find affected routes and required tests',
        'reverse import blast radius',
        'trace symbol impact',
      ],
      excludedConcepts: DEFAULT_EXCLUDED_CONCEPTS,
      typedInputs: [
        { name: 'repoRoot', sort: 'String', required: false },
        { name: 'changedPaths', sort: 'Array', required: false },
        { name: 'symbolName', sort: 'String', required: false },
      ],
      typedOutputs: ['impactedFiles', 'impactedSymbols', 'affectedRoutes', 'requiredTests', 'riskTier', 'evidenceHash'],
      preconditions: ['repo_or_graph_present', 'target_paths_or_symbol_specified'],
      postconditions: ['evidence_hash_present', 'zero_llm_tokens_used', 'transitive_dependents_computed'],
      invariants: ['no_external_state_mutation', 'no_model_invocation'],
      dependencies: [],
      environmentalBindings: bindings,
      assuranceTier: 'PROVEN_OR_DETERMINISTIC',
      publisherId: 'islx',
    },
    {
      capabilityId: 'vibecheck.regression_delta',
      namespace: '@islx/ability-pack-vibecheck',
      version: '1.0.0',
      executionMode: 'deterministic',
      permissionScope: 'read_only',
      title: 'Baseline vs Candidate Regression Delta Analyzer',
      summary: 'Compares baseline vs candidate snapshot to flag newly introduced defects, broken symbol contracts, and unverified high-blast-radius changes.',
      actionVerbs: ['compare', 'diff', 'detect', 'verify'],
      domainFacets: ['vibecheck', 'regression', 'delta', 'baseline-comparison'],
      entityTargets: [
        'regression_delta',
        'introduced_defects',
        'broken_symbol_contracts',
        'unverified_changes',
        'baseline_diff',
      ],
      triggerPhrases: [
        'compare baseline regression delta',
        'detect newly introduced regressions',
        'check broken symbol contracts against baseline',
        'diff baseline and candidate snapshots',
        'regression delta analysis',
      ],
      excludedConcepts: DEFAULT_EXCLUDED_CONCEPTS,
      typedInputs: [
        { name: 'repoRoot', sort: 'String', required: true },
        { name: 'baseline', sort: 'Object', required: false },
        { name: 'baselineRoot', sort: 'String', required: false },
      ],
      typedOutputs: [
        'hasBaseline',
        'fileDelta',
        'introducedFindings',
        'resolvedFindings',
        'brokenSymbolContracts',
        'unverifiedHighBlastRadiusChanges',
        'hasRegressions',
        'evidenceHash',
      ],
      preconditions: ['repo_root_exists', 'candidate_graph_and_scan_resolvable'],
      postconditions: ['evidence_hash_present', 'zero_llm_tokens_used', 'regression_flags_explicit'],
      invariants: ['no_external_state_mutation', 'no_model_invocation'],
      dependencies: ['vibecheck.code_graph', 'vibecheck.security_scan'],
      environmentalBindings: bindings,
      assuranceTier: 'PROVEN_OR_DETERMINISTIC',
      publisherId: 'islx',
    },
    {
      capabilityId: 'vibecheck.release_readiness',
      namespace: '@islx/ability-pack-vibecheck',
      version: '1.0.0',
      executionMode: 'deterministic',
      permissionScope: 'propose_only',
      title: 'Repository Release Readiness & Ship Gate Verdict',
      summary: 'Evaluates full repository assurance DAG (code graph, architecture routes, security scan, regression delta) to emit a sealed SHIP or NO_SHIP verdict, remediation plan, and Ed25519 receipt.',
      actionVerbs: ['evaluate', 'certify', 'judge', 'seal', 'propose'],
      domainFacets: ['vibecheck', 'release-readiness', 'release-gate', 'assurance-verdict'],
      entityTargets: ['release_readiness', 'ship_verdict', 'no_ship', 'remediation_plan', 'assurance_gate'],
      triggerPhrases: [
        'evaluate repository release readiness',
        'emit ship or no_ship verdict',
        'run full repository assurance gate',
        'check release readiness and remediation plan',
        'seal vibecheck release verdict',
      ],
      excludedConcepts: DEFAULT_EXCLUDED_CONCEPTS,
      typedInputs: [
        { name: 'repoRoot', sort: 'String', required: true },
        { name: 'baseline', sort: 'Object', required: false },
        { name: 'baselineRoot', sort: 'String', required: false },
      ],
      typedOutputs: ['verdict', 'gates', 'blockers', 'warnings', 'remediationPlan', 'metrics', 'abilityReceipt', 'evidenceHash'],
      preconditions: ['repo_root_exists', 'upstream_assurance_stages_resolvable'],
      postconditions: ['evidence_hash_present', 'zero_llm_tokens_used', 'sealed_ship_or_no_ship_verdict_emitted'],
      invariants: ['no_external_state_mutation', 'no_model_invocation'],
      dependencies: [
        'vibecheck.code_graph',
        'vibecheck.architecture_routes',
        'vibecheck.security_scan',
        'vibecheck.regression_delta',
      ],
      environmentalBindings: bindings,
      assuranceTier: 'PROVEN_OR_DETERMINISTIC',
      publisherId: 'islx',
    },
  ];
}

/**
 * Exports all 6 VibeCheck structured `@islx/capability-resolver` signatures (`islx.capability-signature/v1`).
 */
export function exportVibecheckResolverSignatures({ pack = null, contractSha256 = null, manifestPath = DEFAULT_MANIFEST_PATH } = {}) {
  let effectiveContractHash = contractSha256 || pack?.contractDigest || null;
  if (!effectiveContractHash) {
    try {
      void manifestPath;
      effectiveContractHash = sha256Hex(readFileSync(DEFAULT_CONTRACT_PATH, 'utf8'));
    } catch {
      effectiveContractHash = null;
    }
  }

  return buildSignatureSpecs(effectiveContractHash).map((spec) =>
    defineCapabilitySignature({
      ...spec,
      invokeFn: pack
        ? async (inputs) => {
            const { output, receipt } = await pack.invoke(spec.capabilityId, inputs, {
              bypassCache: Boolean(inputs?.upstreamOutputs),
              ...(spec.capabilityId === 'vibecheck.release_readiness' ? { requestedAction: 'propose' } : {}),
            });
            if (spec.capabilityId === 'vibecheck.release_readiness') {
              return { ...output, abilityReceipt: receipt };
            }
            return output;
          }
        : null,
    }),
  );
}

/**
 * Registers all 6 VibeCheck capabilities and handlers into an `@islx/sdk` runtime
 * or `@islx/capability-resolver` engine.
 */
export function registerVibecheckPack(resolverOrSdk, options = {}) {
  if (!resolverOrSdk || (typeof resolverOrSdk !== 'object' && typeof resolverOrSdk !== 'function')) {
    throw new TypeError('registerVibecheckPack requires an @islx/sdk runtime or @islx/capability-resolver instance.');
  }
  const pack = options.pack;
  if (!pack || typeof pack.invoke !== 'function') {
    throw new TypeError('registerVibecheckPack internal helper requires a bound pack instance.');
  }
  const signatures = exportVibecheckResolverSignatures({
    pack,
    contractSha256: pack.contractDigest,
  });

  if (typeof resolverOrSdk.capabilities?.register === 'function') {
    for (const sig of signatures) {
      resolverOrSdk.capabilities.register(sig, sig.invokeFn);
    }
  } else if (typeof resolverOrSdk.register === 'function') {
    resolverOrSdk.register(signatures);
  } else {
    throw new TypeError(
      'Unsupported target for registerVibecheckPack: expected capabilities.register() or register().',
    );
  }

  return {
    pack,
    signatures,
    registeredCount: signatures.length,
    capabilityIds: signatures.map((s) => s.capabilityId),
  };
}
