/**
 * `@islx/ability-pack-3d-studio` — Meridian-Grade 3D Landing, WebGL/Three.js,
 * PlayCanvas SOGS Gaussian-Splat, Anti-Slop Audit, Performance Budget &
 * Multimodal B7 Visual Witness Ability Pack (`src/index.mjs`).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineCapabilitySignature } from '../../capability-resolver/src/index.mjs';
import { runStudio3dAuditAntiSlop } from './abilities/audit-anti-slop.mjs';
import { runStudio3dBlueprint } from './abilities/blueprint.mjs';
import { DEFAULT_STUDIO3D_BUDGETS, runStudio3dPerfBudget } from './abilities/perf-budget.mjs';
import { runStudio3dScaffoldLanding } from './abilities/scaffold-landing.mjs';
import { runStudio3dShipGate } from './abilities/ship-gate.mjs';
import { runStudio3dVisualWitness } from './abilities/visual-witness.mjs';
import {
  ABILITY_PACK_SCHEMA,
  ABILITY_RECEIPT_SCHEMA,
  canonicalJson,
  createAbilityReceipt,
  generateEd25519KeyPair,
  loadAbilityPackManifest,
  sha256Hex,
  signCanonicalPayload,
  validateAbilityPackManifest,
  verifyAbilityReceipt,
  verifyCanonicalSignature,
} from './pack-schema.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MANIFEST_PATH = join(HERE, '..', 'manifest.json');

export const STUDIO3D_CAPABILITY_IDS = Object.freeze([
  'studio3d.blueprint',
  'studio3d.scaffold_landing',
  'studio3d.audit_anti_slop',
  'studio3d.perf_budget',
  'studio3d.visual_witness',
  'studio3d.ship_gate',
]);

const ABILITY_EXECUTORS = Object.freeze({
  'studio3d.blueprint': runStudio3dBlueprint,
  'studio3d.scaffold_landing': runStudio3dScaffoldLanding,
  'studio3d.audit_anti_slop': runStudio3dAuditAntiSlop,
  'studio3d.perf_budget': runStudio3dPerfBudget,
  'studio3d.visual_witness': runStudio3dVisualWitness,
  'studio3d.ship_gate': runStudio3dShipGate,
});

export class AbilityContractError extends Error {
  constructor(code, message, detail = {}) {
    super(`[${code}] ${message}`);
    this.name = 'AbilityContractError';
    this.code = code;
    this.detail = detail;
  }
}

function evaluatePreconditions(abilityId, input) {
  if (abilityId === 'studio3d.blueprint') {
    const hasBrief =
      (typeof input?.brief === 'string' && input.brief.trim().length > 0) ||
      (input?.brief && typeof input.brief === 'object' && Object.keys(input.brief).length > 0);
    if (!hasBrief && !input?.productName && !input?.domain) {
      return { ok: false, reason: 'studio3d.blueprint requires brief, productName, or domain.' };
    }
  }
  if (abilityId === 'studio3d.scaffold_landing') {
    const hasBp = Boolean(
      input?.blueprintResult ||
        input?.blueprint ||
        input?.upstreamOutputs?.['studio3d.blueprint'] ||
        input?.brief ||
        input?.productName ||
        input?.domain,
    );
    if (!hasBp) {
      return { ok: false, reason: 'studio3d.scaffold_landing requires blueprintResult, blueprint, or brief.' };
    }
  }
  if (abilityId === 'studio3d.audit_anti_slop') {
    const hasArtifact =
      input?.html !== undefined ||
      input?.css !== undefined ||
      input?.js !== undefined ||
      input?.files !== undefined ||
      Boolean(input?.scaffold_landingResult) ||
      Boolean(input?.scaffoldResult) ||
      Boolean(input?.bundle) ||
      Boolean(input?.upstreamOutputs?.['studio3d.scaffold_landing']) ||
      Boolean(input?.brief) ||
      Boolean(input?.productName) ||
      Boolean(input?.domain);
    if (!hasArtifact) {
      return { ok: false, reason: 'studio3d.audit_anti_slop requires html/css/js, files, scaffold_landingResult, or brief.' };
    }
  }
  if (abilityId === 'studio3d.perf_budget') {
    const hasMetrics =
      input?.sceneMetrics !== undefined ||
      input?.sirManifest !== undefined ||
      input?.scaffold_landingResult !== undefined ||
      input?.scaffoldResult !== undefined ||
      input?.blueprintResult !== undefined ||
      input?.blueprint !== undefined ||
      input?.upstreamOutputs?.['studio3d.scaffold_landing'] !== undefined ||
      input?.upstreamOutputs?.['studio3d.blueprint'] !== undefined ||
      input?.triangles !== undefined ||
      input?.splatCount !== undefined ||
      input?.sogsMb !== undefined ||
      input?.drawCalls !== undefined ||
      input?.textureVramMb !== undefined ||
      input?.shaderPasses !== undefined ||
      Boolean(input?.brief) ||
      Boolean(input?.productName) ||
      Boolean(input?.domain);
    if (!hasMetrics) {
      return { ok: false, reason: 'studio3d.perf_budget requires sceneMetrics, metric fields, sirManifest, or brief.' };
    }
  }
  if (abilityId === 'studio3d.visual_witness') {
    const hasObsTarget =
      Boolean(input?.browserAdapter) ||
      Boolean(input?.spatialAdapter) ||
      Array.isArray(input?.elements) ||
      Array.isArray(input?.entities) ||
      Boolean(input?.rgbaBytes) ||
      input?.html !== undefined ||
      Boolean(input?.scaffold_landingResult) ||
      Boolean(input?.scaffoldResult) ||
      Boolean(input?.bundle) ||
      Boolean(input?.upstreamOutputs?.['studio3d.scaffold_landing']) ||
      Boolean(input?.brief) ||
      Boolean(input?.productName) ||
      Boolean(input?.domain);
    if (!hasObsTarget) {
      return { ok: false, reason: 'studio3d.visual_witness requires browserAdapter/spatialAdapter, elements, html, scaffold_landingResult, or brief.' };
    }
  }
  if (abilityId === 'studio3d.ship_gate') {
    const u = input?.upstreamOutputs || {};
    const hasAll =
      Boolean(input?.blueprintResult || input?.blueprint || u['studio3d.blueprint']) &&
      Boolean(input?.audit_anti_slopResult || input?.auditResult || input?.antiSlopResult || u['studio3d.audit_anti_slop']) &&
      Boolean(input?.perf_budgetResult || input?.perfResult || input?.perfBudgetResult || u['studio3d.perf_budget']) &&
      Boolean(input?.visual_witnessResult || input?.witnessResult || input?.visualWitnessResult || u['studio3d.visual_witness']);
    if (!hasAll) {
      return { ok: false, reason: 'studio3d.ship_gate requires blueprint, audit_anti_slop, perf_budget, and visual_witness upstream results.' };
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
  if (abilityId === 'studio3d.blueprint') {
    if ((output.cameraRig?.dprCap ?? 99) > 2) {
      return { ok: false, reason: 'Blueprint cameraRig.dprCap must be <= 2' };
    }
    if (!output.scrollStorytelling?.reducedMotionContract) {
      return { ok: false, reason: 'Blueprint missing reducedMotionContract' };
    }
  }
  if (abilityId === 'studio3d.audit_anti_slop') {
    if (Number(output.totalChecks || 0) < 12) {
      return { ok: false, reason: `Anti-slop audit evaluated ${output.totalChecks} checks (< 12 required)` };
    }
  }
  if (abilityId === 'studio3d.ship_gate') {
    if (output.decision !== 'MERIDIAN_READY' && output.decision !== 'BLOCKED_SLOP_OR_BUDGET') {
      return { ok: false, reason: `Invalid ship_gate decision: ${output.decision}` };
    }
  }
  return { ok: true, reason: null };
}

export function createStudio3dAbilityPack({
  manifestPath = DEFAULT_MANIFEST_PATH,
  pinnedContractDigest = null,
  receiptSigner = undefined,
  onReceipt = null,
  enableDeterministicCache = false,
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

  const effectiveKeyPair =
    receiptSigner === false
      ? null
      : receiptSigner && receiptSigner.privateKeyPem && receiptSigner.keyId
        ? receiptSigner
        : generateEd25519KeyPair('studio3d-pack-ed25519-v1');

  const signReceiptFn = effectiveKeyPair
    ? (payload) => signCanonicalPayload(payload, effectiveKeyPair.privateKeyPem, effectiveKeyPair.keyId)
    : null;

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
    const executor = customExecutors?.[abilityId] ?? ABILITY_EXECUTORS[abilityId];
    if (!meta || !executor) {
      throw new AbilityContractError('UNKNOWN_ABILITY', `Unknown 3D Studio ability: ${abilityId}`);
    }

    verifyLiveContractIntegrity();

    const requestedAction = opts.requestedAction || (meta.permissionScope === 'propose_only' ? 'propose' : 'read');
    if (meta.permissionScope === 'read_only' && requestedAction !== 'read') {
      throw new AbilityContractError(
        'PERMISSION_VIOLATION',
        `Read-only ability ${meta.id} cannot perform action "${requestedAction}"`,
        { permissionScope: meta.permissionScope, requestedAction },
      );
    }
    if (protectedActions.has(requestedAction)) {
      throw new AbilityContractError(
        'APPROVAL_REQUIRED',
        `Protected action "${requestedAction}" on ${meta.id} requires explicit approval grant.`,
        { requestedAction },
      );
    }

    if (meta.executionMode === 'deterministic' && typeof opts.modelInvokeFn === 'function') {
      throw new AbilityContractError(
        'UNAUTHORIZED_MODEL_INVOCATION',
        `Deterministic ability ${meta.id} is prohibited from invoking model providers.`,
      );
    }

    const pre = evaluatePreconditions(meta.id, input);
    if (!pre.ok) {
      throw new AbilityContractError('PRECONDITION_FAILED', pre.reason, { abilityId: meta.id });
    }

    const cacheable = enableDeterministicCache && opts.bypassCache !== true && !input?.browserAdapter && !input?.spatialAdapter;
    const cacheKey = cacheable ? sha256Hex({ abilityId, version: meta.version, input }) : null;

    const start = Date.now();
    let output;
    let cacheHit = false;
    if (cacheKey && deterministicCache.has(cacheKey)) {
      output = deterministicCache.get(cacheKey);
      cacheHit = true;
    } else {
      try {
        output = await executor(input);
      } catch (err) {
        if (err instanceof AbilityContractError) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.startsWith('UNIT_INVARIANT_VIOLATION')) {
          throw new AbilityContractError('UNIT_INVARIANT_VIOLATION', msg, { abilityId: meta.id });
        }
        throw new AbilityContractError('EXECUTION_ERROR', msg, { abilityId: meta.id });
      }
      if (cacheKey) deterministicCache.set(cacheKey, output);
    }
    const durationMs = cacheHit ? 0 : Date.now() - start;

    const post = evaluatePostconditions(meta.id, meta, output);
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
      provenanceClass: cacheHit ? 'CACHE_HIT_DETERMINISTIC' : 'PREINSTALLED_DETERMINISTIC',
      input: input && typeof input === 'object' ? { ...input, browserAdapter: undefined, spatialAdapter: undefined } : input,
      output,
      tokensUsed: 0,
      inferenceCalls: 0,
      durationMs,
      cacheHit,
      signReceiptFn,
    });

    receipts.push(receipt);
    if (typeof onReceipt === 'function') onReceipt(receipt);

    if (!post.ok) {
      throw new AbilityContractError('POSTCONDITION_FAILED', post.reason, { receipt });
    }

    return { output, receipt };
  }

  async function runPipeline(input = {}) {
    const runReceipts = [];

    const bpCall = await invoke('studio3d.blueprint', input);
    runReceipts.push(bpCall.receipt);

    const scaffoldCall = await invoke('studio3d.scaffold_landing', {
      ...input,
      blueprintResult: bpCall.output,
    });
    runReceipts.push(scaffoldCall.receipt);

    const [auditCall, perfCall, witnessCall] = await Promise.all([
      invoke('studio3d.audit_anti_slop', {
        ...input,
        scaffold_landingResult: scaffoldCall.output,
      }),
      invoke('studio3d.perf_budget', {
        ...input,
        blueprintResult: bpCall.output,
        scaffold_landingResult: scaffoldCall.output,
      }),
      invoke('studio3d.visual_witness', {
        ...input,
        blueprintResult: bpCall.output,
        scaffold_landingResult: scaffoldCall.output,
      }),
    ]);
    runReceipts.push(auditCall.receipt, perfCall.receipt, witnessCall.receipt);

    const shipCall = await invoke('studio3d.ship_gate', {
      blueprintResult: bpCall.output,
      audit_anti_slopResult: auditCall.output,
      perf_budgetResult: perfCall.output,
      visual_witnessResult: witnessCall.output,
      generatedAt: input.generatedAt,
    });
    runReceipts.push(shipCall.receipt);

    return {
      packId: loaded.manifest.packId,
      packVersion: loaded.manifest.version,
      manifestDigest: loaded.manifestDigest,
      contractDigest: expectedContractDigest,
      blueprint: bpCall.output,
      scaffold: scaffoldCall.output,
      antiSlopAudit: auditCall.output,
      perfBudget: perfCall.output,
      visualWitness: witnessCall.output,
      shipGate: shipCall.output,
      receipts: runReceipts,
    };
  }

  return {
    manifest: loaded.manifest,
    manifestDigest: loaded.manifestDigest,
    contractDigest: expectedContractDigest,
    publicKeyPem: effectiveKeyPair?.publicKeyPem || null,
    keyId: effectiveKeyPair?.keyId || null,
    listAbilities: () => loaded.manifest.abilities,
    invoke,
    runPipeline,
    getReceipts: () => [...receipts],
    verifyReceipt: (receipt, publicKeyPem = effectiveKeyPair?.publicKeyPem) =>
      verifyAbilityReceipt(receipt, publicKeyPem),
    clearCache: () => deterministicCache.clear(),
  };
}

/**
 * Exports structured `@islx/capability-resolver` signatures (`islx.capability-signature/v1`)
 * for all 6 Studio 3D abilities with wired deterministic `invokeFn` handlers.
 */
export function exportStudio3dResolverSignatures(options = {}) {
  const pack = options.pack || createStudio3dAbilityPack(options);
  const wrapInvoke = (abilityId) => async (inputs = {}) => {
    const { output } = await pack.invoke(abilityId, inputs);
    return output;
  };

  return [
    defineCapabilitySignature({
      capabilityId: 'studio3d.blueprint',
      namespace: '@islx/ability-pack-3d-studio',
      version: '1.0.0',
      executionMode: 'deterministic',
      permissionScope: 'read_only',
      title: 'Compile Meridian 3D Landing Blueprint & Design Tokens',
      summary:
        'Compiles a domain or product brief into a Meridian 3D landing blueprint with asymmetric grid, calibrated dark/light tokens, Three.js + SOGS camera rig, scroll storytelling chapters, SIR slots, DPR<=2 cap, and reduced-motion contract.',
      actionVerbs: ['compile', 'design'],
      domainFacets: ['3d', 'studio', 'meridian', 'landing', 'blueprint', 'tokens', 'camera', 'sir', 'specification'],
      entityTargets: ['blueprint', 'designTokens', 'cameraRig', 'scrollStorytelling', 'sirManifest'],
      triggerPhrases: [
        'compile meridian 3d landing blueprint',
        'design 3d landing blueprint and tokens',
        'create meridian 3d webgl sogs blueprint',
      ],
      excludedConcepts: ['publish', 'production_mutation', 'destructive_change'],
      typedInputs: [
        { name: 'brief', sort: 'Any', required: false },
        { name: 'productName', sort: 'String', required: false },
        { name: 'domain', sort: 'String', required: false },
        { name: 'themeMode', sort: 'String', required: false },
      ],
      typedOutputs: [
        { name: 'blueprintId', sort: 'String', required: true },
        { name: 'designTokens', sort: 'Object', required: true },
        { name: 'sirManifest', sort: 'Object', required: true },
      ],
      preconditions: ['brief_or_product_present'],
      postconditions: ['evidence_hash_present', 'dpr_capped_at_2', 'reduced_motion_contract_present'],
      invariants: ['zero_llm_tokens', 'no_ai_slop_purple_blue_tokens'],
      invokeFn: wrapInvoke('studio3d.blueprint'),
    }),

    defineCapabilitySignature({
      capabilityId: 'studio3d.scaffold_landing',
      namespace: '@islx/ability-pack-3d-studio',
      version: '1.0.0',
      executionMode: 'deterministic',
      permissionScope: 'propose_only',
      title: 'Scaffold HTML/CSS/WebGL Landing Bundle Files',
      summary:
        'Scaffolds self-contained HTML, CSS, and WebGL scene-runtime bundle files with Three.js lighting, damped parallax, GPU disposal, reduced-motion guard, and contract hooks.',
      actionVerbs: ['scaffold', 'build', 'emit'],
      domainFacets: ['scaffold', 'bundle', 'html', 'css', 'scene-runtime', 'threejs', 'files'],
      entityTargets: ['files', 'index.html', 'styles.css', 'scene-runtime.mjs', 'sir-manifest.json'],
      triggerPhrases: [
        'scaffold meridian 3d landing bundle',
        'build html css scene runtime files',
      ],
      excludedConcepts: ['publish', 'production_mutation', 'destructive_change'],
      dependencies: ['studio3d.blueprint'],
      typedInputs: [
        { name: 'blueprintResult', sort: 'Object', required: false },
        { name: 'brief', sort: 'Any', required: false },
      ],
      typedOutputs: [
        { name: 'files', sort: 'Object', required: true },
        { name: 'html', sort: 'String', required: true },
        { name: 'css', sort: 'String', required: true },
        { name: 'js', sort: 'String', required: true },
      ],
      preconditions: ['blueprint_present'],
      postconditions: ['evidence_hash_present', 'gpu_dispose_hooks_present', 'reduced_motion_css_present'],
      invariants: ['zero_llm_tokens', 'canvas_pointer_events_none'],
      invokeFn: wrapInvoke('studio3d.scaffold_landing'),
    }),

    defineCapabilitySignature({
      capabilityId: 'studio3d.audit_anti_slop',
      namespace: '@islx/ability-pack-3d-studio',
      version: '1.0.0',
      executionMode: 'deterministic',
      permissionScope: 'read_only',
      title: 'Audit HTML/CSS/JS for Anti-Slop & WebGL Defects',
      summary:
        'Static quality & anti-slop gate checking 13 concrete defects including AI purple-blue gradients, cliché copy, missing Retina DPR clamp, missing .dispose()/ResizeObserver, unthrottled scroll handlers, CTA pointer-event traps, and reduced-motion omissions.',
      actionVerbs: ['audit', 'inspect'],
      domainFacets: ['anti-slop', 'slop', 'audit', 'defects', 'leaks', 'typography', 'static'],
      entityTargets: ['passed', 'score', 'defects', 'checks'],
      triggerPhrases: [
        'audit 3d landing page for anti-slop defects',
        'check webgl html css for slop and memory leaks',
      ],
      excludedConcepts: ['publish', 'production_mutation'],
      typedInputs: [
        { name: 'html', sort: 'String', required: false },
        { name: 'css', sort: 'String', required: false },
        { name: 'js', sort: 'String', required: false },
        { name: 'files', sort: 'Object', required: false },
        { name: 'scaffold_landingResult', sort: 'Object', required: false },
      ],
      typedOutputs: [
        { name: 'passed', sort: 'Bool', required: true },
        { name: 'score', sort: 'Int', required: true },
        { name: 'defects', sort: 'Array', required: true },
      ],
      preconditions: ['landing_artifacts_present'],
      postconditions: ['evidence_hash_present', 'minimum_12_checks_evaluated'],
      invariants: ['zero_llm_tokens', 'no_external_state_mutation'],
      invokeFn: wrapInvoke('studio3d.audit_anti_slop'),
    }),

    defineCapabilitySignature({
      capabilityId: 'studio3d.perf_budget',
      namespace: '@islx/ability-pack-3d-studio',
      version: '1.0.0',
      executionMode: 'deterministic',
      permissionScope: 'read_only',
      title: 'Evaluate 3D Scene & SOGS Gaussian-Splat Performance Budget',
      summary:
        'Evaluates triangle count, Gaussian splat count, compressed SOGS MB ceiling (<= 80MB), draw calls, texture VRAM MB, shader passes, and 60 FPS / 16.6ms frame budget with typed unit invariants.',
      actionVerbs: ['compute', 'budget'],
      domainFacets: ['performance', 'budget', 'sogs', 'gaussian-splat', 'vram', 'fps', 'triangles', 'draw-calls'],
      entityTargets: ['withinBudget', 'violations', 'estimatedFrameMs'],
      triggerPhrases: [
        'evaluate 3d scene and sogs performance budget',
        'check gaussian splat mb and 60 fps frame budget',
      ],
      excludedConcepts: ['publish', 'production_mutation'],
      typedInputs: [
        { name: 'sceneMetrics', sort: 'Object', required: false },
        { name: 'triangles', sort: 'Int', dimension: 'geometry_count', unit: 'triangles', min: 0, required: false },
        { name: 'splatCount', sort: 'Int', dimension: 'splat_count', unit: 'splats', min: 0, required: false },
        { name: 'sogsMb', sort: 'Float', dimension: 'data_size', unit: 'mb', min: 0, required: false },
        { name: 'drawCalls', sort: 'Int', dimension: 'render_calls', unit: 'calls', min: 0, required: false },
        { name: 'textureVramMb', sort: 'Float', dimension: 'memory_size', unit: 'mb', min: 0, required: false },
        { name: 'shaderPasses', sort: 'Int', dimension: 'render_passes', unit: 'passes', min: 0, required: false },
        { name: 'targetFps', sort: 'Int', dimension: 'frame_rate', unit: 'fps', min: 1, max: 240, required: false },
      ],
      typedOutputs: [
        { name: 'withinBudget', sort: 'Bool', required: true },
        { name: 'violations', sort: 'Array', required: true },
      ],
      preconditions: ['scene_metrics_valid_non_negative'],
      postconditions: ['evidence_hash_present', 'unit_invariants_verified'],
      invariants: ['zero_llm_tokens', 'sogs_stream_ceiling_enforced'],
      invokeFn: wrapInvoke('studio3d.perf_budget'),
    }),

    defineCapabilitySignature({
      capabilityId: 'studio3d.visual_witness',
      namespace: '@islx/ability-pack-3d-studio',
      version: '1.0.0',
      executionMode: 'deterministic',
      permissionScope: 'read_only',
      title: 'Witness Multimodal B7 Frame Luminance & WCAG CTA Reachability',
      summary:
        'Uses @islx/multimodal BrowserEnvironmentAdapter and SpatialSceneEnvironmentAdapter to witness non-blank WebGL luminance variance, WCAG CTA contrast, hit-test reachability without canvas z-index occlusion, and emits a signed islx.b7.visual-actuation-stage/v2 witness receipt.',
      actionVerbs: ['witness', 'observe'],
      domainFacets: ['visual-witness', 'multimodal', 'wcag', 'contrast', 'occlusion', 'luminance', 'b7', 'reachability'],
      entityTargets: ['witnessReceipt', 'passed', 'ctaHitTestReachable'],
      triggerPhrases: [
        'run visual witness check on 3d landing scene',
        'verify webgl frame luminance wcag cta contrast and hit test reachability',
      ],
      excludedConcepts: ['publish', 'production_mutation'],
      typedInputs: [
        { name: 'browserAdapter', sort: 'Object', required: false },
        { name: 'spatialAdapter', sort: 'Object', required: false },
        { name: 'elements', sort: 'Array', required: false },
        { name: 'entities', sort: 'Array', required: false },
      ],
      typedOutputs: [
        { name: 'passed', sort: 'Bool', required: true },
        { name: 'witnessReceipt', sort: 'Object', required: true },
      ],
      preconditions: ['scene_or_browser_observation_present'],
      postconditions: ['evidence_hash_present', 'b7_witness_verified_when_passed'],
      invariants: ['zero_llm_tokens', 'dhash64_never_sole_proof'],
      invokeFn: wrapInvoke('studio3d.visual_witness'),
    }),

    defineCapabilitySignature({
      capabilityId: 'studio3d.ship_gate',
      namespace: '@islx/ability-pack-3d-studio',
      version: '1.0.0',
      executionMode: 'deterministic',
      permissionScope: 'propose_only',
      title: 'Seal Meridian 3D Studio Release Ship Gate',
      summary:
        'Topological DAG release gate combining upstream blueprint, anti-slop, performance budget, and B7 visual witness into a sealed MERIDIAN_READY or BLOCKED_SLOP_OR_BUDGET release receipt.',
      actionVerbs: ['seal', 'gate'],
      domainFacets: ['ship-gate', 'release', 'dag', 'readiness', 'sealed'],
      entityTargets: ['decision', 'ready', 'blockers'],
      triggerPhrases: [
        'run meridian 3d studio ship gate',
        'seal meridian 3d landing release readiness receipt',
      ],
      excludedConcepts: ['publish', 'production_mutation', 'destructive_change'],
      dependencies: [
        'studio3d.blueprint',
        'studio3d.audit_anti_slop',
        'studio3d.perf_budget',
        'studio3d.visual_witness',
      ],
      typedInputs: [
        { name: 'blueprintResult', sort: 'Object', required: false },
        { name: 'audit_anti_slopResult', sort: 'Object', required: false },
        { name: 'perf_budgetResult', sort: 'Object', required: false },
        { name: 'visual_witnessResult', sort: 'Object', required: false },
      ],
      typedOutputs: [
        { name: 'decision', sort: 'String', required: true },
        { name: 'ready', sort: 'Bool', required: true },
        { name: 'blockers', sort: 'Array', required: true },
      ],
      preconditions: ['all_upstream_gates_present'],
      postconditions: ['evidence_hash_present', 'sealed_decision_deterministic'],
      invariants: ['zero_llm_tokens', 'fail_closed_on_slop_or_budget_or_witness'],
      invokeFn: wrapInvoke('studio3d.ship_gate'),
    }),
  ];
}

/**
 * Registers all 6 Studio 3D abilities into an `@islx/sdk` `IslxRuntime` or
 * `@islx/capability-resolver` `CapabilityResolutionEngine`.
 */
export function registerStudio3dPack(resolverOrSdk, options = {}) {
  if (!resolverOrSdk || typeof resolverOrSdk !== 'object') {
    throw new Error('registerStudio3dPack requires an @islx/sdk runtime or @islx/capability-resolver instance.');
  }
  const pack = options.pack || createStudio3dAbilityPack(options);
  const signatures = exportStudio3dResolverSignatures({ ...options, pack });

  if (resolverOrSdk.capabilities && typeof resolverOrSdk.capabilities.register === 'function') {
    for (const sig of signatures) {
      resolverOrSdk.capabilities.register(sig, sig.invokeFn);
    }
  } else if (typeof resolverOrSdk.register === 'function') {
    resolverOrSdk.register(signatures);
  } else {
    throw new Error('Unsupported target passed to registerStudio3dPack: expected IslxRuntime or CapabilityResolutionEngine.');
  }

  return {
    pack,
    signatures,
    capabilityIds: signatures.map((s) => s.capabilityId),
  };
}

export {
  ABILITY_PACK_SCHEMA,
  ABILITY_RECEIPT_SCHEMA,
  DEFAULT_STUDIO3D_BUDGETS,
  canonicalJson,
  createAbilityReceipt,
  generateEd25519KeyPair,
  loadAbilityPackManifest,
  runStudio3dAuditAntiSlop,
  runStudio3dBlueprint,
  runStudio3dPerfBudget,
  runStudio3dScaffoldLanding,
  runStudio3dShipGate,
  runStudio3dVisualWitness,
  sha256Hex,
  signCanonicalPayload,
  validateAbilityPackManifest,
  verifyAbilityReceipt,
  verifyCanonicalSignature,
};
