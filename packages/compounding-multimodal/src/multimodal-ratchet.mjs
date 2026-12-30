/**
 * Pillar M4: Multimodal Neural-to-Formal Ratchet (`k = 1 -> k >= 2`),
 * `MM1–MM6` Spatial/Temporal Mutant-Kill Gate, Counterexample-Guided Visual/Temporal CEGIS,
 * & `MultimodalCompoundingEngine` (`packages/compounding-multimodal/src/multimodal-ratchet.mjs`).
 *
 * Extends `@ship-gate/verified-inference-compiler`'s neural-to-formal ratchet beyond scalar financial
 * code into spatial UI layout, HiDPI Retina scaling, WCAG contrast, and flick-exact A/V timeline laws:
 *
 *   1. **Perceptual-Structural Motif Clustering (`computeMultimodalEpisodeSignature`)**:
 *      Clusters recurring multimodal tasks by `(intentConcepts, modalityKind, structuralSkeleton)`
 *      so pixel-level or sample-level variance across episodes never traps `k` at `1`.
 *   2. **Zero-Tax Episode 1 (`k = 1`) -> Autonomous Crystallization (`k >= 2`)**:
 *      Observes Episode 1 without solver tax; at `k >= 2`, compiles candidate JS into zero-import
 *      WebAssembly + ESM + Python 3 proven in Dual-SMT (`Z3` + `cvc5`).
 *   3. **6 Multimodal Semantic Mutant Operators (`MM1–MM6`)**:
 *      Requires 100% mutant kill against the induced contract + observed episodes so vacuous specs
 *      (`result >= 0`, `width > 0`) fail closed (`VACUOUS_MULTIMODAL_CONTRACT_SURVIVING_MUTANTS`).
 *   4. **Counterexample-Guided Spatial/Temporal CEGIS**:
 *      Extracts concrete `Z3`/`cvc5` counterexample models (e.g., narrow mobile viewport clipping or
 *      Retina 3x overflow), builds a structured spatial/temporal witness, invokes a single repair
 *      turn, and re-proves `UNSAT` before publishing to the workspace capability store.
 */

import vm from 'node:vm';
import {
  canonicalJson,
  generateEd25519ActorKeys,
  sha256Hex,
} from '../../../islx-agent-runtime/src/crypto-canon.mjs';
import { parseAgentJsFunction } from '../../../islx-agent-runtime/executable-intelligence/src/auto-discovery.mjs';
import { executeCapabilityBundle } from '../../compounding-capital/src/computational-graph.mjs';
import { computeHostUsd } from '../../compounding-capital/src/model-independence-experiment.mjs';
import {
  compileSemanticCapability,
  measureAsyncCompute,
} from '../../compounding-capital/src/semantic-contracts.mjs';
import { evaluatePerceptualSliceFreshness } from './perceptual-sentinel-and-boundaries.mjs';

/**
 * Evaluates a candidate multimodal JS kernel in an isolated zero-privilege VM context.
 */
export function evalMultimodalJsInSandbox(rawJs, args) {
  const parsed = parseAgentJsFunction(rawJs);
  if (!parsed.ok) throw new Error(parsed.reason);
  // Hand the script no host object: a host Math or args array leads back to the host's Function constructor.
  const literals = args.map((a) => {
    if (typeof a === 'bigint') return `${a}n`;
    if (typeof a === 'number' || typeof a === 'boolean') return String(a);
    throw new TypeError('Sandbox arguments must be numbers, bigints or booleans.');
  });
  // ponytail: microtasks a kernel queues run after the timeout and can stall the host (Node 20 aborts on
  // microtaskMode 'afterEvaluate' under node:test); move to a worker with terminate() if that matters.
  const ctx = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } });
  const out = new vm.Script(`${parsed.cleanJs}\n${parsed.fnName}(${literals.join(', ')});`).runInContext(ctx, { timeout: 250 });
  // A sandbox object would run sandbox code (getters, valueOf) outside the timeout.
  if ((typeof out === 'object' && out !== null) || typeof out === 'function') {
    throw new TypeError('Sandbox result must be a scalar.');
  }
  return out;
}

/**
 * Computes a perceptual-structural episode signature invariant to concrete pixel bytes or
 * concrete coordinate values, enabling `k >= 2` recurrence detection across distinct screenshots/clips.
 */
export function computeMultimodalEpisodeSignature({
  intentTags = [],
  modalityKind = 'ui_spatial', // 'ui_spatial' | 'document_extraction' | 'audio_video_timeline' | 'photometric_contrast'
  paramNames = [],
  structuralSkeleton = {}, // e.g. { controlRole: 'button', hasSafeInset: true } or { fps: 60, channels: 1 }
} = {}) {
  return sha256Hex(
    canonicalJson({
      intentTags: [...new Set(intentTags.map((t) => String(t).trim().toLowerCase()).filter(Boolean))].sort(),
      modalityKind: String(modalityKind).toLowerCase(),
      paramNames: [...paramNames].map(String),
      structuralSkeleton,
    }),
  );
}

/**
 * Generates up to 6 domain-specific Multimodal Semantic Mutants (`MM1–MM6`) for spatial, Retina DPR,
 * photometric contrast, and flick-exact temporal kernels.
 */
export function generateMultimodalSemanticMutants(cleanJs) {
  const parsed = parseAgentJsFunction(cleanJs);
  if (!parsed.ok) return [];
  const params = parsed.params;
  const mutants = [];

  const add = (id, description, mutatedJs) => {
    if (mutatedJs && mutatedJs !== parsed.cleanJs) {
      mutants.push({ id, description, mutatedJs });
    }
  };

  // MM1: Invalid-dimension sentinel drop (`return -1;` -> `return 0;`)
  if (/return\s+-1\s*;/.test(parsed.cleanJs)) {
    add(
      'MM1_INVALID_SENTINEL_DROP',
      'Replaces invalid perceptual-input sentinel `return -1;` with `return 0;`',
      parsed.cleanJs.replace(/return\s+-1\s*;/, 'return 0;'),
    );
  }

  // MM2: Retina / fixed-point divisor drop (`/ 1000` -> `/ 100` or `* dprMilli` omitted)
  if (/\/\s*1000\b/.test(parsed.cleanJs)) {
    add(
      'MM2_DPR_OR_SCALE_DIVISOR_CORRUPT',
      'Corrupts milli-scale divisor `/ 1000` to `/ 100` (10x Retina scaling defect)',
      parsed.cleanJs.replace(/\/\s*1000\b/, '/ 100'),
    );
  } else if (/\*\s*705600\b/.test(parsed.cleanJs)) {
    add(
      'MM2_FLICKS_SCALE_CORRUPT',
      'Corrupts flick-per-ms multiplier `* 705600` to `* 70560` (10x A/V timeline desync)',
      parsed.cleanJs.replace(/\*\s*705600\b/, '* 70560'),
    );
  }

  // MM3: Spatial / temporal boundary overflow (`+ 1` on final return expression)
  const finalRet = parsed.cleanJs.match(/return\s+([^;\n]+);\s*\}$/);
  if (finalRet && !finalRet[1].includes('-1')) {
    const expr = finalRet[1].trim();
    add(
      'MM3_BOUNDARY_OVERFLOW_PLUS_ONE',
      'Adds +1 off-by-one overflow to final computed spatial/temporal output',
      parsed.cleanJs.replace(
        new RegExp(`return\\s+${expr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')};\\s*\\}$`),
        `return (${expr}) + 1;\n}`,
      ),
    );
  }

  // MM4: Axis / operand swap (swaps first two numeric parameters inside body)
  if (params.length >= 2) {
    const [p0, p1] = params;
    const swapped = parsed.body
      .replace(new RegExp(`\\b${p0}\\b`, 'g'), '__ISLX_SWAP_TMP__')
      .replace(new RegExp(`\\b${p1}\\b`, 'g'), p0)
      .replace(/__ISLX_SWAP_TMP__/g, p1);
    if (swapped !== parsed.body) {
      add(
        'MM4_OPERAND_AXIS_TRANSPOSE',
        `Transposes operands \`${p0}\` <-> \`${p1}\` (e.g. X/Y or viewport/panel swap)`,
        `function ${parsed.fnName}(${params.join(', ')}) {\n${swapped}\n}`,
      );
    }
  }

  // MM5: Clamp / comparison direction inversion (`Math.min` <-> `Math.max` or `>` <-> `<`)
  if (/Math\.min\s*\(/.test(parsed.cleanJs)) {
    add(
      'MM5_CLAMP_DIRECTION_INVERT',
      'Inverts `Math.min` into `Math.max`, breaking viewport containment ceiling',
      parsed.cleanJs.replace(/Math\.min\s*\(/, 'Math.max('),
    );
  } else if (/Math\.max\s*\(/.test(parsed.cleanJs)) {
    add(
      'MM5_CLAMP_DIRECTION_INVERT',
      'Inverts `Math.max` into `Math.min`, breaking non-negative floor clamp',
      parsed.cleanJs.replace(/Math\.max\s*\(/, 'Math.min('),
    );
  }

  // MM6: Degenerate constant collapse (`return 0;` — defeats vacuous `result >= 0` specs!)
  add(
    'MM6_DEGENERATE_CONSTANT_COLLAPSE',
    'Collapses entire multimodal computation to constant `0` (vacuous-spec detector)',
    `function ${parsed.fnName}(${params.join(', ')}) {\n  return 0;\n}`,
  );

  return mutants;
}

/**
 * Verifies that the observed episodes + normative domain contract kill 100% of generated
 * multimodal semantic mutants (`MM1–MM6`).
 */
export function verifyMultimodalMutantKillGate({
  cleanJs,
  observedEpisodes = [], // [{ args: number[], expectedOutput: number }]
  domainValidatorFn = null, // optional (args, out) => boolean
} = {}) {
  const parsed = parseAgentJsFunction(cleanJs);
  const mutants = generateMultimodalSemanticMutants(cleanJs);
  const killed = [];
  const survivors = [];

  // Build deterministic probe suite: observed episodes + automatic negative-sentinel & upper-bound probes
  const probes = observedEpisodes.map((ep) => ({
    args: ep.args,
    expectedOutput: ep.expectedOutput,
    source: 'observed-episode',
  }));

  if (parsed.ok && observedEpisodes.length > 0) {
    const sampleArgs = observedEpisodes[0].args;
    const syntheticArgVectors = [
      // Negative sentinel probe (tests MM1_INVALID_SENTINEL_DROP even if all observed episodes were valid)
      sampleArgs.map((v, idx) => (idx === 0 ? -1 : v)),
      // High-coordinate upper-bound probe (tests MM5_CLAMP_DIRECTION_INVERT on narrow/wide viewports)
      sampleArgs.map((v, idx) => (idx === 0 ? Math.max(v * 20, 5_000_000) : v)),
      // Zero-origin boundary probe
      sampleArgs.map((v, idx) => (idx === 0 ? 0 : v)),
    ];
    for (const vec of syntheticArgVectors) {
      try {
        const expected = evalMultimodalJsInSandbox(parsed.cleanJs, vec);
        probes.push({ args: vec, expectedOutput: expected, source: 'synthetic-boundary-probe' });
      } catch {
        // Ignore out-of-range synthetic probes
      }
    }
  }

  for (const m of mutants) {
    let killedBy = null;
    for (let i = 0; i < probes.length; i += 1) {
      const ep = probes[i];
      try {
        const out = evalMultimodalJsInSandbox(m.mutatedJs, ep.args);
        if (out !== ep.expectedOutput) {
          killedBy = { probeIndex: i, source: ep.source, args: ep.args, expected: ep.expectedOutput, got: out };
          break;
        }
        if (typeof domainValidatorFn === 'function' && !domainValidatorFn(ep.args, out)) {
          killedBy = { probeIndex: i, source: ep.source, args: ep.args, reason: 'DOMAIN_LAW_VIOLATED', got: out };
          break;
        }
      } catch (err) {
        killedBy = { probeIndex: i, source: ep.source, args: ep.args, thrown: err.message };
        break;
      }
    }
    if (killedBy) {
      killed.push({ id: m.id, description: m.description, killedBy });
    } else {
      survivors.push({ id: m.id, description: m.description });
    }
  }

  return {
    ok: mutants.length > 0 && survivors.length === 0,
    code:
      survivors.length === 0
        ? 'MULTIMODAL_MUTANT_KILL_100PCT'
        : 'VACUOUS_MULTIMODAL_CONTRACT_SURVIVING_MUTANTS',
    totalMutants: mutants.length,
    killedCount: killed.length,
    killRate: mutants.length > 0 ? Number((killed.length / mutants.length).toFixed(4)) : 0,
    killed,
    survivors,
  };
}

/**
 * Classifies a failed `compileSemanticCapability` result into a structured CEGIS diagnostic
 * distinguishing lowering rejections (`LOWERING_UNSUPPORTED`, e.g. `VAR_DECLARATION`) from
 * formal Dual-SMT counterexamples (`SMT_COUNTEREXAMPLE`).
 */
export function classifyCegisFailure(compiled) {
  const details = compiled?.details || {};
  const loweringConstruct = details.construct || details.lowering?.construct || null;
  const loweringExcerpt = details.excerpt || details.lowering?.excerpt || null;
  const loweringLine = details.line ?? details.lowering?.line ?? null;
  const counterexample = compiled?.counterexample || details.counterexample || null;
  const isLowering =
    compiled?.code === 'LOWERING_UNSUPPORTED' ||
    Boolean(loweringConstruct) ||
    /LOWERING_UNSUPPORTED|VAR_DECLARATION|REAL_DIVISION|CONDITIONAL_EXPRESSION/i.test(
      String(compiled?.reason || ''),
    );

  const failureCategory = isLowering
    ? 'LOWERING_UNSUPPORTED'
    : counterexample || /FALSIFIED|SMT|POSTCONDITION|OVERFLOW/i.test(String(compiled?.code || compiled?.reason || ''))
      ? 'SMT_COUNTEREXAMPLE'
      : 'COMPILATION_OR_CONTRACT_FAILURE';

  return {
    failureCategory,
    code: compiled?.code || 'KERNEL_COMPILATION_FAILED',
    reason: compiled?.reason || 'Capability compilation failed.',
    loweringConstruct,
    loweringExcerpt,
    loweringLine,
    counterexample,
  };
}

/**
 * Formats an exact, zero-ambiguity CEGIS repair prompt for an external model given either a
 * structured lowering diagnostic (`LOWERING_UNSUPPORTED`) or a Dual-SMT counterexample witness.
 */
export function buildCegisRepairPrompt({
  failureCategory,
  code,
  reason,
  loweringConstruct = null,
  loweringExcerpt = null,
  loweringLine = null,
  counterexample = null,
  survivingMutants = null,
  previousJs = '',
} = {}) {
  const lines = [
    `Your previous JavaScript function failed SkimpCode verification (${failureCategory} / ${code}).`,
    `Exact diagnostic: ${reason}`,
  ];
  if (loweringConstruct) {
    lines.push(
      `Unsupported JS construct: ${loweringConstruct}${loweringLine ? ` at line ${loweringLine}` : ''}${loweringExcerpt ? ` -> \`${loweringExcerpt}\`` : ''}.`,
    );
    lines.push(
      'SkimpCode Lowering Rules: Use `const` or `let` (NEVER `var`), wrap integer division in `Math.trunc(a / b)` or `Math.floor(a / b)`, prefer `Math.min`/`Math.max` over ternary expressions, and use pure bounded integer arithmetic only.',
    );
  }
  if (counterexample) {
    lines.push(`Dual-SMT counterexample witness: ${JSON.stringify(counterexample)}.`);
    lines.push('Fix the boundary/invariant defect so the function satisfies all pre/postconditions for every valid input.');
  }
  if (Array.isArray(survivingMutants) && survivingMutants.length > 0) {
    lines.push(`Surviving semantic mutants: ${survivingMutants.join(', ')}.`);
  }
  lines.push('Previous function:');
  lines.push(String(previousJs || ''));
  lines.push('Output ONLY the corrected standalone JavaScript function declaration, with no markdown fences or explanation.');
  return lines.join('\n');
}

/**
 * Counterexample-Guided Spatial/Temporal & Lowering-Feedback CEGIS Crystallizer
 * (`crystallizeMultimodalCapabilityWithCegis`).
 *
 * Attempts Dual-SMT compilation of a candidate multimodal kernel; if `js-lowering.mjs` rejects
 * an unsupported JS construct (e.g. ES5 `VAR_DECLARATION`) OR `Z3`/`cvc5` falsify the candidate
 * with a concrete counterexample, extracts the exact structured diagnostic, calls `cegisRepairFn`,
 * re-proves `UNSAT` in `Z3` + `cvc5`, and enforces the `MM1–MM6` 100% mutant-kill gate.
 */
export async function crystallizeMultimodalCapabilityWithCegis({
  capId,
  version = '1.0.0',
  candidateJs,
  islNormativeContract,
  semanticContract,
  observedEpisodes = [],
  domainValidatorFn = null,
  cegisRepairFn = null, // async (diagnostic) => repairedJs
  publisherId = 'multimodal-local-ratchet',
  publisherKeys = null,
  maxCegisRounds = 2,
} = {}) {
  const keys = publisherKeys || generateEd25519ActorKeys(publisherId);
  let activeJs = candidateJs;
  const cegisTrace = [];
  let cegisCallsMade = 0;

  for (let attempt = 1; attempt <= maxCegisRounds + 1; attempt += 1) {
    const compiled = await compileSemanticCapability({
      capId,
      version,
      candidateJs: activeJs,
      islNormativeContract,
      semanticContract,
      publisherId,
      publisherKeys: keys,
    });

    if (compiled.ok) {
      const mutantAudit = verifyMultimodalMutantKillGate({
        cleanJs: activeJs,
        observedEpisodes,
        domainValidatorFn,
      });
      if (mutantAudit.ok) {
        return {
          ok: true,
          bundle: compiled,
          mutantAudit,
          cegisRoundsUsed: cegisCallsMade,
          cegisTrace,
        };
      }

      const survivorIds = mutantAudit.survivors.map((s) => s.id);
      const mutDiag = {
        attempt,
        failureCategory: 'MUTANT_KILL_SURVIVORS',
        code: mutantAudit.code,
        reason: `Mutant-kill gate rejected verified candidate: ${survivorIds.join(', ')} survived.`,
        survivingMutants: survivorIds,
      };
      cegisTrace.push(mutDiag);
      if (attempt > maxCegisRounds || typeof cegisRepairFn !== 'function') {
        return {
          ok: false,
          code: mutantAudit.code,
          reason: mutDiag.reason,
          mutantAudit,
          cegisRoundsUsed: cegisCallsMade,
          cegisTrace,
        };
      }
      cegisCallsMade += 1;
      activeJs = await cegisRepairFn({
        ...mutDiag,
        previousJs: activeJs,
        suggestedRepairPrompt: buildCegisRepairPrompt({ ...mutDiag, previousJs: activeJs }),
      });
      continue;
    }

    const diag = classifyCegisFailure(compiled);
    const traceEntry = { attempt, ...diag };
    cegisTrace.push(traceEntry);

    if (attempt > maxCegisRounds || typeof cegisRepairFn !== 'function') {
      return {
        ok: false,
        code: diag.code || 'MULTIMODAL_CEGIS_EXHAUSTED',
        reason: diag.reason || 'Failed to verify multimodal capability after CEGIS attempts.',
        failureCategory: diag.failureCategory,
        loweringConstruct: diag.loweringConstruct,
        cegisRoundsUsed: cegisCallsMade,
        cegisTrace,
      };
    }

    cegisCallsMade += 1;
    activeJs = await cegisRepairFn({
      ...traceEntry,
      previousJs: activeJs,
      suggestedRepairPrompt: buildCegisRepairPrompt({ ...traceEntry, previousJs: activeJs }),
    });
  }

  return {
    ok: false,
    code: 'MULTIMODAL_CEGIS_EXHAUSTED',
    reason: 'Exceeded maximum CEGIS rounds.',
    cegisTrace,
  };
}

/**
 * Stateful `MultimodalCompoundingEngine` orchestrating the `k = 1` Observe -> `k >= 2` Crystallize
 * lifecycle with Perceptual Slice Freshness verification and honest host compute accounting.
 */
export class MultimodalCompoundingEngine {
  constructor({ minOccurrencesToCrystallize = 2, publisherId = 'multimodal-workspace-engine' } = {}) {
    this.minOccurrencesToCrystallize = minOccurrencesToCrystallize;
    this.publisherId = publisherId;
    this.publisherKeys = generateEd25519ActorKeys(publisherId);

    this.episodeClusters = new Map(); // motifSig -> { episodes: [], crystallizedKey: null }
    this.capabilities = new Map(); // key -> { bundle, perceptualSlice, motifSig }
    this.wasmCache = new Map();
    this.history = [];
  }

  /**
   * Executes a multimodal task through the compounding lifecycle:
   *   - Stage 0 (`0` model calls): If a crystallized capability matches `motifSig` AND its
   *     `PerceptualSliceSentinel` is fresh against `livePerceptualEnv`, executes the verified
   *     zero-import WebAssembly bundle immediately!
   *   - Invalidation Path: If a crystallized capability exists but `PerceptualSliceSentinel` detects
   *     drift (e.g., watched CSS token or DPR envelope change), refuses stale execution
   *     (`INVALIDATED_RESYNTHESIZE`), invokes `modelSynthesizer` once, and re-crystallizes!
   *   - Cold / `k = 1` Path: Invokes `modelSynthesizer`, records the episode at `0` solver tax, and
   *     at `k >= minOccurrencesToCrystallize` crystallizes via `MM1–MM6` mutant-kill + Dual-SMT CEGIS!
   */
  async executeOrCompoundTask({
    taskId,
    motifSpec,
    inputValues, // Record<string, number>
    livePerceptualEnv = {},
    pinnedPerceptualSlice = null,
    modelSynthesizer = null, // async ({ taskId, reason, invalidationDrifts }) => { candidateJs, islNormativeContract, semanticContract, capId, version, vlmTokensUsed, cegisRepairFn, domainValidatorFn }
  } = {}) {
    const motifSig = computeMultimodalEpisodeSignature(motifSpec);

    const { value: outcome, cpuMs, wallMs } = await measureAsyncCompute(async () => {
      const cluster = this.episodeClusters.get(motifSig) || {
        episodes: [],
        crystallizedKey: null,
      };
      this.episodeClusters.set(motifSig, cluster);

      let invalidationDrifts = null;

      // Stage 0: Attempt 0-token verified multimodal reuse
      if (cluster.crystallizedKey && this.capabilities.has(cluster.crystallizedKey)) {
        const entry = this.capabilities.get(cluster.crystallizedKey);
        const sliceFresh = entry.perceptualSlice
          ? evaluatePerceptualSliceFreshness(entry.perceptualSlice, livePerceptualEnv)
          : { ok: true, fresh: true };

        if (sliceFresh.ok) {
          const execRes = await executeCapabilityBundle(entry.bundle, inputValues, {
            wasmModuleCache: this.wasmCache,
          });
          if (execRes.ok) {
            return {
              ok: true,
              mode: 'ZERO_TOKEN_VERIFIED_MULTIMODAL_REUSE',
              result: execRes.result,
              usedCapabilityKey: entry.bundle.key,
              vlmTokensUsed: 0,
              modelCalls: 0,
              crystallizedThisTurn: false,
              invalidatedStaleCapability: false,
            };
          }
        } else {
          // Drift detected! Fail closed on stale capability and trigger re-synthesis
          invalidationDrifts = sliceFresh.drifts;
          cluster.crystallizedKey = null;
        }
      }

      if (typeof modelSynthesizer !== 'function') {
        return {
          ok: false,
          code: invalidationDrifts ? 'INVALIDATED_RESYNTHESIZE_NO_MODEL' : 'NO_MODEL_SYNTHESIZER',
          reason: 'Task requires model synthesis but no `modelSynthesizer` was supplied.',
          invalidationDrifts,
        };
      }

      const synth = await modelSynthesizer({
        taskId,
        reason: invalidationDrifts ? 'INVALIDATED_RESYNTHESIZE' : 'COLD_OR_OBSERVE',
        invalidationDrifts,
      });

      const parsed = parseAgentJsFunction(synth.candidateJs);
      if (!parsed.ok) {
        return { ok: false, code: 'INVALID_SYNTHESIZED_JS', reason: parsed.reason };
      }

      const orderedArgs = parsed.params.map((p) => inputValues[p]);
      const resultVal = evalMultimodalJsInSandbox(parsed.cleanJs, orderedArgs);
      cluster.episodes.push({ args: orderedArgs, expectedOutput: resultVal });

      let crystallizedThisTurn = false;
      let crystallizedKey = null;
      let cegisRoundsUsed = 0;

      // Episode 1 (`k = 1`): Zero solver compilation tax!
      // Episode k >= 2 (or immediate re-crystallization after drift invalidation): Dual-SMT + MM1-MM6 + CEGIS!
      const shouldCrystallize =
        cluster.episodes.length >= this.minOccurrencesToCrystallize || Boolean(invalidationDrifts);

      if (shouldCrystallize) {
        const cryst = await crystallizeMultimodalCapabilityWithCegis({
          capId: synth.capId,
          version: synth.version || '1.0.0',
          candidateJs: synth.candidateJs,
          islNormativeContract: synth.islNormativeContract,
          semanticContract: synth.semanticContract,
          observedEpisodes: cluster.episodes,
          domainValidatorFn: synth.domainValidatorFn || null,
          cegisRepairFn: synth.cegisRepairFn || null,
          publisherId: this.publisherId,
          publisherKeys: this.publisherKeys,
        });

        if (!cryst.ok) {
          return {
            ok: false,
            code: cryst.code,
            reason: cryst.reason,
            crystallizationFailure: cryst,
            cegisRoundsUsed: Number(cryst.cegisRoundsUsed ?? 0),
            cegisTrace: cryst.cegisTrace || [],
            vlmTokensUsed: Number(synth.vlmTokensUsed ?? 0),
            modelCalls: 1 + Number(cryst.cegisRoundsUsed ?? 0),
          };
        }

        crystallizedThisTurn = true;
        crystallizedKey = cryst.bundle.key;
        cegisRoundsUsed = cryst.cegisRoundsUsed;
        cluster.crystallizedKey = crystallizedKey;
        this.capabilities.set(crystallizedKey, {
          bundle: cryst.bundle,
          perceptualSlice: pinnedPerceptualSlice,
          motifSig,
        });

        // Re-evaluate final verified output through the newly compiled zero-import Wasm bundle!
        const verifiedOut = await executeCapabilityBundle(cryst.bundle, inputValues, {
          wasmModuleCache: this.wasmCache,
        });
        return {
          ok: true,
          mode: invalidationDrifts
            ? 'INVALIDATED_RECRYSTALLIZED_VERIFIED'
            : 'CRYSTALLIZED_AT_K_GE_2',
          result: verifiedOut.ok ? verifiedOut.result : resultVal,
          usedCapabilityKey: crystallizedKey,
          vlmTokensUsed: Number(synth.vlmTokensUsed ?? 0),
          modelCalls: 1 + cegisRoundsUsed,
          crystallizedThisTurn,
          cegisRoundsUsed,
          cegisTrace: cryst.cegisTrace,
          invalidatedStaleCapability: Boolean(invalidationDrifts),
          invalidationDrifts,
        };
      }

      return {
        ok: true,
        mode: 'EPISODE_1_ZERO_TAX_OBSERVATION',
        result: resultVal,
        usedCapabilityKey: null,
        vlmTokensUsed: Number(synth.vlmTokensUsed ?? 0),
        modelCalls: 1,
        crystallizedThisTurn: false,
        invalidatedStaleCapability: false,
      };
    });

    const record = {
      taskId,
      motifSig,
      ...outcome,
      hostComputeMetrics: {
        cpuMs,
        wallMs,
        hostUsd: computeHostUsd(cpuMs, wallMs),
      },
    };
    this.history.push(record);
    return record;
  }
}
