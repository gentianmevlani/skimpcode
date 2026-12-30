/**
 * Sound Capability Discovery (`executable-intelligence/src/auto-discovery.mjs`).
 *
 *   1. Requires an independently supplied `normativeContract` and fails closed (`INDEPENDENT_CONTRACT_REQUIRED`)
 *      when none is supplied.
 *   2. Lowers the agent's JavaScript with a structured parser (`js-lowering.mjs`). Unsupported constructs are
 *      rejected by name (`LOWERING_UNSUPPORTED`); every semantic rewrite is recorded.
 *   3. Challenger + Dual-SMT (Z3 + cvc5) prove the ProgramIR against the contract, failing closed on any
 *      counterexample or unsupported IR construct.
 *   4. Executable targets (Wasm from the IR, the agent's ESM source, Python emitted from the IR) are each
 *      compiled, executed and checked against the contract and against Wasm on contract-derived in-domain
 *      vectors. Only targets that pass are advertised. Wasm must pass or discovery fails.
 *   5. Core evidence (prover-smt) binds contract, IR, compiler identity and artifacts. Target evidence binds
 *      each target's artifact, toolchain, validation results, input domain and the lowering transformations
 *      to the core evidence. Standalone extraction stays `releaseVerdict: 'NO_SHIP'`.
 */

import vm from 'node:vm';
import { loadIslxPackages } from './capability-evolution.mjs';
import { canonicalJson, sha256Hex } from './crypto-canon.mjs';
import { contractClauses, contractDerivedVectors, inDomain, violatedClauses } from './contract-eval.mjs';
import { lowerJsFunctionStructured } from './js-lowering.mjs';
import { emitPythonFromProgramIr, runPythonTarget } from './python-target.mjs';

const MIN_IN_DOMAIN_VECTORS = 32;

export function parseAgentJsFunction(rawJs) {
  const code = String(rawJs || '')
    .replace(/```(?:js|javascript|ts|typescript)?/gi, '')
    .replace(/```/g, '')
    .trim();

  const fnMatch = code.match(/(?:export\s+)?function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*\{([\s\S]*)\}/);
  if (!fnMatch) {
    return { ok: false, reason: 'No standalone named function declaration found in workflow output.' };
  }
  const fnName = fnMatch[1];
  const rawParams = fnMatch[2]
    .split(',')
    .map((p) => p.trim().split(':')[0].split('=')[0].trim())
    .filter(Boolean);

  if (rawParams.length === 0 || rawParams.length > 8) {
    return { ok: false, reason: `Unsupported parameter arity (${rawParams.length}) for Wasm i64 lowering.` };
  }

  if (rawParams.some((p) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(p))) {
    return { ok: false, reason: 'Non-scalar destructured parameter pattern; skip scalar Wasm lowering.' };
  }

  const openBraceIdx = code.indexOf('{', code.indexOf(fnName));
  let depth = 0;
  let closeBraceIdx = -1;
  for (let i = openBraceIdx; i < code.length; i += 1) {
    if (code[i] === '{') depth += 1;
    else if (code[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        closeBraceIdx = i;
        break;
      }
    }
  }
  if (closeBraceIdx === -1) {
    return { ok: false, reason: 'Unbalanced braces in agent JS function.' };
  }

  const body = code.slice(openBraceIdx + 1, closeBraceIdx).trim();
  const fullCleanJs = `function ${fnName}(${rawParams.join(', ')}) {\n${body}\n}`;

  return {
    ok: true,
    fnName,
    params: rawParams,
    body,
    cleanJs: fullCleanJs,
  };
}

/**
 * Contract clauses are ISL, not JS. `===` and `!==` have one meaning, so they are rewritten to `==` and `!=`.
 * `=>` has none in ISL: it is refused with the ISL form, `implies`.
 */
const islContractClause = (clause) => String(clause).trim().replace(/!==/g, '!=').replace(/===/g, '==');
function jsContractSyntax(clauses) {
  const arrow = clauses.find((c) => c.includes('=>'));
  if (!arrow) return null;
  return {
    ok: false,
    code: 'INVALID_NORMATIVE_CONTRACT',
    reason: `Contract clause \`${arrow}\` uses \`=>\`, which ISL does not have. Write an implication as \`a implies b\`.`,
  };
}

function buildNormativeDomainFromSpec({ normativeContract, fnName, params, domainTag }) {
  if (!normativeContract) {
    return {
      ok: false,
      code: 'INDEPENDENT_CONTRACT_REQUIRED',
      reason:
        'Automatic capability discovery refuses dummy contracts; an independently authored normativeContract is required.',
    };
  }

  if (typeof normativeContract === 'string') {
    const trimmed = normativeContract.trim();
    if (!trimmed.startsWith('domain ')) {
      return {
        ok: false,
        code: 'INVALID_NORMATIVE_CONTRACT',
        reason: 'String normativeContract must begin with an ISL `domain <Name> { ... }` declaration.',
      };
    }
    if (/\bimplementation\s*\{/.test(trimmed)) {
      return {
        ok: false,
        code: 'CONTRACT_CONTAINS_IMPLEMENTATION',
        reason: 'Independent normativeContract must declare only the normative `domain` block, never an embedded implementation.',
      };
    }
    return { ok: true, normativeDomainSource: trimmed };
  }

  if (typeof normativeContract === 'object') {
    const preconditions = Array.isArray(normativeContract.preconditions)
      ? normativeContract.preconditions.map(islContractClause).filter(Boolean)
      : [];
    const postconditions = Array.isArray(normativeContract.postconditions)
      ? normativeContract.postconditions.map(islContractClause).filter(Boolean)
      : [];
    const entityInvariants = Array.isArray(normativeContract.entityInvariants)
      ? normativeContract.entityInvariants.map(islContractClause).filter(Boolean)
      : [];
    const jsSyntax = jsContractSyntax([...preconditions, ...postconditions, ...entityInvariants]);
    if (jsSyntax) return jsSyntax;

    if (postconditions.length === 0) {
      return {
        ok: false,
        code: 'INVALID_NORMATIVE_CONTRACT',
        reason: 'Structured normativeContract requires at least one non-empty postcondition constraining `result.value`.',
      };
    }

    const safeDomain =
      String(normativeContract.domainName || domainTag || 'VerifiedCapability').replace(/[^A-Za-z0-9]/g, '') ||
      'VerifiedCapability';
    const inputLines = params.map((p) => `      ${p}: Int`).join('\n');
    const invBlock =
      entityInvariants.length > 0
        ? `\n    invariants {\n      ${entityInvariants.map((e) => `(${e})`).join(' and ')}\n    }`
        : '';
    const preBlock =
      preconditions.length > 0
        ? `    preconditions {\n      ${preconditions.map((p) => `(${p})`).join(' and ')}\n    }\n`
        : '';
    const postBlock = `    postconditions {\n      success implies {\n        ${postconditions.map((q) => `(${q})`).join(' and ')}\n      }\n    }`;

    const normativeDomainSource = [
      `domain ${safeDomain} {`,
      '  version: "1.0.0"',
      `  entity ScalarResult {\n    value: Int${invBlock}\n  }`,
      `  behavior ${fnName} [effects: "pure-numeric"] {`,
      `    input {\n${inputLines}\n    }`,
      '    output {\n      success: ScalarResult\n    }',
      preBlock + postBlock,
      '  }',
      '}',
    ].join('\n');

    return { ok: true, normativeDomainSource };
  }

  return {
    ok: false,
    code: 'INVALID_NORMATIVE_CONTRACT',
    reason: 'Unsupported normativeContract format.',
  };
}

/**
 * Builds `<contract domain>` + `implementation { ... }` from the agent's function. The body is parsed
 * structurally; `transformations` lists every rewrite that is not a pure syntax change.
 */
export function lowerJsFunctionToIslxModule({ fnName, params, body, domainTag = 'VerifiedCapability', normativeContract = null, deps = [] }) {
  const contractBuilt = buildNormativeDomainFromSpec({ normativeContract, fnName, params, domainTag });
  if (!contractBuilt.ok) {
    return contractBuilt;
  }
  const lowered = lowerJsFunctionStructured(`function ${fnName}(${params.join(', ')}) {\n${body}\n}`, fnName, { deps });
  if (!lowered.ok) {
    return lowered;
  }
  return {
    ok: true,
    fnName,
    params,
    normativeDomainSource: contractBuilt.normativeDomainSource,
    islxSource: `${contractBuilt.normativeDomainSource}\n\n${lowered.implementationBlock}\n`,
    transformations: lowered.transformations,
    deps: lowered.deps,
    directDeps: lowered.directDeps,
  };
}

/**
 * Stored capabilities the code calls, defined under their call names. Each source runs in its own function scope,
 * so its own function name cannot collide with the caller's or another capability's.
 */
export function depPrelude(deps = []) {
  return deps
    .map((d) => `const ${d.jsName} = (function () {\n${String(d.sourceText).replace(/^\s*export\s+/m, '')}\nreturn ${d.fnName};\n})();\n`)
    .join('');
}

// Prover-internal symbols (`__def_<n>`, `__ret_<n>`, loop flags) mean nothing to the author of the code.
const publicModel = (model) =>
  model && typeof model === 'object' ? Object.fromEntries(Object.entries(model).filter(([k]) => !k.startsWith('__'))) : model;

const RESULT_UPPER_BOUNDS = [1e6, 1e9, 1e12];
const RESULT_LOWER_BOUNDS = [0, -1e6, -1e9, -1e12];

/**
 * Coarse bounds on the result, proven under the same preconditions, for callers that reason through this capability's
 * contract: a caller computing `part(a) + b` needs some finite ceiling below the i64 limit, which a contract like
 * `result.value >= 0` does not give. Returns the tightest proven upper and lower bound as postcondition strings.
 */
async function inferResultBounds({ normativeContract, lowered, capId, core, proverSmt, sealedContracts, assumeSealedPostconditions, timeoutMs, observedRange = null }) {
  if (!normativeContract || typeof normativeContract !== 'object') return [];
  const upperCandidates = RESULT_UPPER_BOUNDS
    .filter((c) => observedRange == null || BigInt(c) >= observedRange.max)
    .map((c) => `result.value <= ${c}`);
  const lowerCandidates = RESULT_LOWER_BOUNDS
    .filter((c) => observedRange == null || BigInt(c) <= observedRange.min)
    .map((c) => `result.value >= ${c}`);
  const candidates = [...upperCandidates, ...lowerCandidates];
  if (candidates.length === 0) return [];
  try {
    const dom = buildNormativeDomainFromSpec({
      normativeContract: { preconditions: normativeContract.preconditions || [], postconditions: candidates },
      fnName: lowered.fnName,
      params: lowered.params,
      domainTag: capId,
    });
    if (!dom.ok) return [];
    const implementation = lowered.islxSource.slice(lowered.normativeDomainSource.length);
    const compiled = core.compileIslxSpec(`${dom.normativeDomainSource}${implementation}`, { filename: `${lowered.fnName}.bounds.islx` });
    if (!compiled.ok || !compiled.canonicalGraph) return [];
    const smt = await proverSmt.proveIslxGraphSmt(compiled.canonicalGraph, { timeoutMs, sealedContracts, assumeSealedPostconditions });
    // Each candidate is one part of the single postcondition, in order: `..._part_<k>` is candidates[k - 1]
    // (or the single `.post_` obligation directly when only one candidate remains).
    const proven = new Set();
    for (const o of smt.obligations || []) {
      if (o.tier !== 'PROVEN_DUAL_SMT') continue;
      if (candidates.length === 1 && /\.post_/.test(String(o.id))) {
        proven.add(candidates[0]);
      } else {
        const k = /_part_(\d+)$/.exec(String(o.id))?.[1];
        if (k) proven.add(candidates[Number(k) - 1]);
      }
    }
    const upper = upperCandidates.find((c) => proven.has(c));
    const lower = lowerCandidates.find((c) => proven.has(c));
    return [upper, lower].filter(Boolean);
  } catch {
    return [];
  }
}

/** Why the proven Wasm was not advertised, in the agent's terms: the first broken clause, trap or shortfall. */
function targetValidationReason(t, inputDomain, clauses, params) {
  const args = (a) => params.map((p, i) => `${p}=${a[i]}`).join(', ');
  const v = t.behavioral?.firstViolation;
  if (v) {
    const text = v.clauses.map((id) => clauses.post.find((c) => c.id === id)?.text || id).join('; ');
    return `On ${args(v.args)} the code returns ${v.result}, which the contract's runtime check rejects: ${text}. ${t.behavioral.violations} of ${t.execution.vectors} sampled inputs fail it.`;
  }
  const f = t.execution?.firstFailure;
  if (f) return `The compiled code trapped on ${args(f.args)}: ${f.trap}.`;
  if (!t.compile?.ok) return `The Wasm did not validate${t.compile?.error ? `: ${t.compile.error}` : ''}.`;
  return `Only ${inputDomain.inDomainVectors} sampled inputs satisfy the preconditions; at least ${MIN_IN_DOMAIN_VECTORS} are needed.`;
}

const isFullyProven = (smt) =>
  smt.ok &&
  smt.tier === 'PROVEN_DUAL_SMT' &&
  smt.implementationProven === true &&
  smt.verificationClass === 'FORMAL_IMPLEMENTATION_AND_CONTRACT_PROVEN';

/** IR helper name -> `{ label, graph }` for each called stored capability whose contract was recorded with it. */
function sealedContractsFor(deps, core) {
  const out = {};
  for (const d of deps) {
    if (!d.contract) continue;
    const parsed = parseAgentJsFunction(d.sourceText);
    if (!parsed.ok) continue;
    const dom = buildNormativeDomainFromSpec({ normativeContract: d.contract, fnName: parsed.fnName, params: parsed.params, domainTag: d.jsName });
    if (!dom.ok) continue;
    const compiled = core.compileIslxSpec(dom.normativeDomainSource, { filename: `${d.jsName}.contract.islx` });
    if (compiled.ok && compiled.canonicalGraph) out[`__dep_${d.jsName}`] = { label: d.capId || d.jsName, graph: compiled.canonicalGraph };
  }
  return out;
}

function createJsRunner(cleanJs, fnName, deps = []) {
  const sandbox = { Math, Number, BigInt, Boolean };
  vm.createContext(sandbox);
  new vm.Script(`${depPrelude(deps)}${cleanJs}\n;globalThis.__fn = ${fnName};`).runInContext(sandbox, { timeout: 1000 });
  return sandbox.__fn;
}

/**
 * Runs the compiled code on solver-model inputs and contract-derived samples; returns the first in-domain input whose
 * result breaks a postcondition, or null.
 */
function concreteContractWitness({ clauses, params, run, models = [], samples = 2048 }) {
  const fromModel = (m) =>
    params.map((p) => Number(m?.[p] ?? m?.[`input.${p}`] ?? m?.[`input_${p}`] ?? NaN));
  const pool = [...models.map(fromModel), ...contractDerivedVectors(clauses, params.length, samples, params)];
  for (const v of pool) {
    if (!v.every(Number.isSafeInteger) || !inDomain(clauses, params, v)) continue;
    let r;
    try {
      r = run(v);
    } catch {
      continue; // a trap is the later target gate's to report, with its own code
    }
    const bad = violatedClauses(clauses, params, v, r);
    if (bad.length) {
      const clause = clauses.post.find((c) => c.id === bad[0]);
      return { inputs: Object.fromEntries(params.map((p, i) => [p, v[i]])), result: String(r), clauseId: bad[0], clause: clause?.text || bad[0] };
    }
  }
  return null;
}

function generateDifferentialTestVectors(arity) {
  const vectors = [];
  const interesting = [-5, 0, 1, 10, 60, 100, 250, 500, 999, 1000, 1450, 5000, 9999, 10000, 15000, 25000, 100000];
  let seed = 0x9e3779b9;
  const nextRand = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed >>> 0;
  };

  for (let i = 0; i < 160; i += 1) {
    const row = [];
    for (let j = 0; j < arity; j += 1) {
      if (i < 60) {
        row.push(interesting[(i + j * 3) % interesting.length]);
      } else {
        row.push((nextRand() % 55000) - 200);
      }
    }
    vectors.push(row);
  }
  return vectors;
}

/**
 * Compiles, executes and checks every executable target on contract-derived in-domain vectors.
 * A target is advertised only if it compiles, never traps, satisfies every contract obligation
 * and agrees with Wasm (the artifact compiled from the proven IR) on every vector.
 */
function validateTargets({ clauses, params, fnName, wasmFn, wasmBytes, jsSource, deps = [], pythonEmission, vectorPool, wasmToolchain }) {
  const sampled = vectorPool;
  const vectors = sampled.filter((v) => inDomain(clauses, params, v));
  const run = (exec) =>
    vectors.map((v) => {
      try {
        const out = exec(v);
        return typeof out === 'bigint' ? { ok: true, value: out } : { ok: false, trap: `non-integer result ${String(out)}` };
      } catch (err) {
        return { ok: false, trap: String(err?.message || err) };
      }
    });

  const wasmCompile = { ok: WebAssembly.validate(wasmBytes) };
  const wasmRes = wasmCompile.ok ? run((v) => wasmFn(...v.map((x) => BigInt(x)))) : null;

  let jsFn = null;
  let esmCompile;
  try {
    jsFn = createJsRunner(jsSource, fnName, deps);
    esmCompile = { ok: typeof jsFn === 'function' };
  } catch (err) {
    esmCompile = { ok: false, error: String(err?.message || err) };
  }
  const esmRes = esmCompile.ok
    ? run((v) => {
        const r = jsFn(...v);
        return Number.isSafeInteger(r) ? BigInt(r) : r;
      })
    : null;

  let pyCompile;
  let pyRes = null;
  let pythonRuntime = null;
  if (!pythonEmission.ok) {
    pyCompile = { ok: false, error: pythonEmission.error };
  } else {
    const py = runPythonTarget(pythonEmission.source, fnName, vectors);
    pyCompile = { ok: py.compileOk, error: py.compileOk ? null : py.error };
    pyRes = py.ok ? py.results : null;
    pythonRuntime = py.python ?? null;
  }

  const judge = (name, compile, results, artifactSha256, toolchain) => {
    const failures = (results || []).map((r, i) => (r.ok ? null : { args: vectors[i], trap: r.trap })).filter(Boolean);
    const violations = (results || [])
      .map((r, i) => {
        if (!r.ok) return null;
        const bad = violatedClauses(clauses, params, vectors[i], r.value);
        return bad.length ? { args: vectors[i], result: String(r.value), clauses: bad } : null;
      })
      .filter(Boolean);
    const mismatches =
      name === 'wasm' || !results || !wasmRes
        ? []
        : results.map((r, i) => (r.ok && wasmRes[i].ok && r.value !== wasmRes[i].value ? { args: vectors[i], value: String(r.value), wasm: String(wasmRes[i].value) } : null)).filter(Boolean);
    const executed = Boolean(results) && results.length === vectors.length;
    return {
      advertised: compile.ok && executed && vectors.length >= MIN_IN_DOMAIN_VECTORS && failures.length === 0 && violations.length === 0 && mismatches.length === 0,
      artifactSha256,
      toolchain,
      compile,
      execution: { vectors: results ? results.length : 0, failures: failures.length, firstFailure: failures[0] ?? null },
      behavioral: { oracle: 'compiled-contract-ast', violations: violations.length, firstViolation: violations[0] ?? null },
      agreementWithWasm: name === 'wasm' ? 'reference' : { mismatches: mismatches.length, firstMismatch: mismatches[0] ?? null },
    };
  };

  const targets = {
    wasm: judge('wasm', wasmCompile, wasmRes, sha256Hex(Buffer.from(wasmBytes)), wasmToolchain),
    esm: judge('esm', esmCompile, esmRes, sha256Hex(`${depPrelude(deps)}export ${jsSource}\n`), 'agent-javascript-source'),
    python: judge('python', pyCompile, pyRes, pythonEmission.ok ? sha256Hex(pythonEmission.source) : null, `${pythonEmission.emitter}${pythonRuntime ? ` on CPython ${pythonRuntime}` : ''}`),
  };
  return {
    targets,
    inputDomain: {
      abi: 'scalar-i64',
      params,
      preconditions: clauses.pre.map((c) => c.text),
      preconditionAsts: clauses.pre.map((c) => c.ast),
      sampledVectors: sampled.length,
      inDomainVectors: vectors.length,
      inDomainVectorsSha256: sha256Hex(JSON.stringify(vectors)),
      vectorSources: ['differential-160', 'contract-boundary-constants'],
    },
  };
}

/**
 * End-to-End Sound Capability Discovery:
 *   independent contract -> structured lowering -> Challenger -> Dual-SMT over ProgramIR -> Wasm ->
 *   160-vector JS/Wasm translation gate -> per-target validation -> bound core + target evidence.
 */
export async function discoverAndCompileCapabilityFromWorkflow({
  capId,
  version = '1.0.0',
  agentJsCode,
  normativeContract = null,
  independentTestVectors = null,
  proofTimeoutMs = 5000,
  semanticMeta = {},
  deps = [],
  inferBounds = true, // false when re-proving a stored capability whose bounds were already recorded
}) {
  const t0 = performance.now();
  const parsed = parseAgentJsFunction(agentJsCode);
  if (!parsed.ok) {
    return { ok: false, code: 'EXTRACTION_SKIPPED', reason: parsed.reason };
  }

  const effectiveContract = normativeContract || semanticMeta?.normativeContract || null;
  const lowered = lowerJsFunctionToIslxModule({
    fnName: parsed.fnName,
    params: parsed.params,
    body: parsed.body,
    domainTag: capId,
    normativeContract: effectiveContract,
    deps,
  });
  if (!lowered.ok) {
    return {
      ok: false,
      code: lowered.code || 'LOWERING_UNSUPPORTED',
      verificationClass: lowered.code === 'INDEPENDENT_CONTRACT_REQUIRED' ? 'UNVERIFIED_NO_CONTRACT' : 'LOWERING_UNSUPPORTED',
      reason: lowered.reason,
      construct: lowered.construct ?? null,
      excerpt: lowered.excerpt ?? null,
      line: lowered.line ?? null,
    };
  }

  const { core, kernel, forge, proverSmt, codegenWasm } = await loadIslxPackages();
  const compiled = core.compileIslxSpec(lowered.islxSource, { filename: `${parsed.fnName}.islx` });
  if (!compiled.ok || !compiled.canonicalGraph) {
    const errs = (compiled.errors || []).slice(0, 3).map((e) => `${e.message}${e.location?.line ? ` (line ${e.location.line})` : ''}`);
    return {
      ok: false,
      code: 'ISLX_COMPILE_FAILED',
      reason: `The contract or lowered code did not compile as ISL: ${errs.join('; ') || 'no error detail'}. Contract clauses are ISL expressions over input.<param> and result.value.`,
      errors: compiled.errors,
      transformations: lowered.transformations,
    };
  }

  const challenger = core.runChallenger(compiled.canonicalGraph);
  if (!challenger.passed) {
    return { ok: false, code: 'CHALLENGER_FAILED', loopholes: challenger.loopholesFound };
  }

  // Formal Implementation-to-Contract Proof (must prove ProgramIR satisfies normativeContract on Z3 + cvc5!)
  // Stored capabilities the code calls are verified through their contracts first: each call must meet the part's
  // preconditions, and only its postconditions are assumed. If those are too weak to prove this contract, the
  // parts' bodies are inlined and proven again; their preconditions are still checked at every call.
  const sealedContracts = sealedContractsFor(deps, core);
  const prove = (assumeSealedPostconditions) =>
    proverSmt.proveIslxGraphSmt(compiled.canonicalGraph, { timeoutMs: proofTimeoutMs, sealedContracts, assumeSealedPostconditions });
  let depProofMode = Object.keys(sealedContracts).length > 0 ? 'sealed' : deps.length > 0 ? 'inlined' : null;
  let smt = await prove(depProofMode === 'sealed');
  // Fall back to inlining only when a counterexample may come from a part's postconditions being weaker than its code.
  // Not when the caller's own inputs break a part's precondition (that check is the same inlined), and not on a
  // timeout alone: inlining only adds the parts' bodies to the same formula.
  // ponytail: the fallback re-runs every obligation; reuse the sealed run's proven ones if proof time matters.
  const obs = smt.obligations || [];
  const callerBrokePrecondition = obs.some((o) => o.tier === 'FALSIFIED_SMT' && /\.call_precondition_\d+$/.test(o.id));
  const onlyTimeouts = obs.some((o) => o.tier === 'UNKNOWN_SMT') && !obs.some((o) => o.tier === 'FALSIFIED_SMT');
  let sealedAttempt = null;
  // A sealed counterexample may rest on abstract part results, and a timeout carries none, but the real code can run:
  // an in-domain input (a solver model, else a contract-derived sample) on which it breaks a law is a definitive
  // witness, found in milliseconds where the inlined re-proof can take minutes or time out.
  // It runs the Wasm build (exact i64, what executes) rather than the agent JS, whose numbers lose precision past 2^53.
  if (!isFullyProven(smt) && !callerBrokePrecondition && (depProofMode === 'sealed' || onlyTimeouts)) {
    const programIr =
      compiled.executableIr || compiled.canonicalGraph.semantic?.executableIr || kernel.compileExecutableIslx(lowered.islxSource).programIr;
    const wasm = await codegenWasm.compileIrToWasm(programIr);
    const wasmFn = wasm.ok && wasm.valid ? wasm.exports?.[parsed.fnName] : null;
    const witness = wasmFn && concreteContractWitness({
      clauses: contractClauses(compiled.canonicalGraph, parsed.fnName),
      params: parsed.params,
      run: (v) => wasmFn(...v.map((x) => BigInt(x))),
      models: obs.filter((o) => o.tier === 'FALSIFIED_SMT').map((o) => o.counterexample),
    });
    if (witness) {
      return {
        ok: false,
        code: 'DUAL_SMT_FAILED',
        reason: `Disproved: ${witness.clause}. Counterexample: ${JSON.stringify(witness.inputs)} returns ${witness.result}.`,
        depProofMode,
        sealedAttempt: null,
        tier: 'FALSIFIED_CONCRETE',
        verificationClass: smt.verificationClass,
        inconclusiveObligations: [],
        counterexamples: [{ id: witness.clauseId, title: witness.clause, counterexample: { ...witness.inputs, result: witness.result } }],
        unsupportedReasons: [],
      };
    }
  }
  if (depProofMode === 'sealed' && !isFullyProven(smt) && !callerBrokePrecondition && !onlyTimeouts) {
    // Why sealing was not enough, for telemetry: these counterexamples use abstract part results, so none is reported.
    sealedAttempt = {
      falsified: obs.filter((o) => o.tier === 'FALSIFIED_SMT').map((o) => o.id),
      inconclusive: obs.filter((o) => o.tier === 'UNKNOWN_SMT').map((o) => o.id),
    };
    depProofMode = 'inlined';
    // First inline only the parts called here, keeping the calls inside them sealed: a part's laws are usually too
    // weak about one fact, and inlining everything below it multiplies the formula per call (P5 Meridian A8 calls a
    // T4 part three times and timed out). Only if that is not enough is every body inlined.
    smt = await prove('nested');
    const nestedFalsified = (smt.obligations || []).some((o) => o.tier === 'FALSIFIED_SMT' && /\.call_precondition_\d+$/.test(o.id));
    if (!isFullyProven(smt) && !nestedFalsified) smt = await prove(false);
  }
  if (!isFullyProven(smt)) {
    const inconclusive = (smt.obligations || []).filter((o) => o.tier === 'UNKNOWN_SMT');
    // In a sealed run only a call-site precondition broken by the caller's own inputs is a definitive violation;
    // other counterexamples there may rest on abstract part results, so they are not reported as violations.
    const definitive = (o) => depProofMode !== 'sealed' || /\.call_precondition_\d+$/.test(o.id);
    const counterexamples = (smt.obligations || []).filter((o) => o.tier === 'FALSIFIED_SMT' && definitive(o)).map((o) => ({
      id: o.id,
      title: o.title,
      counterexample: o.counterexample,
    }));
    const unsupportedReasons = smt.implementationProof?.unsupportedReasons || [];
    const code =
      smt.tier === 'IMPLEMENTATION_PROOF_UNSUPPORTED'
        ? 'IMPLEMENTATION_PROOF_UNSUPPORTED'
        : smt.tier === 'UNKNOWN_SMT'
          ? 'PROOF_INCONCLUSIVE'
          : 'DUAL_SMT_FAILED';
    const reason =
      code === 'IMPLEMENTATION_PROOF_UNSUPPORTED' && unsupportedReasons.length > 0
        ? unsupportedReasons[0].message
        : counterexamples.length > 0
          ? `Disproved: ${counterexamples[0].title}. Counterexample: ${JSON.stringify(publicModel(counterexamples[0].counterexample))}.`
          : unsupportedReasons.length > 0
            ? unsupportedReasons[0].message
            : inconclusive.length > 0
              ? `The solvers ran out of time on ${inconclusive.map((o) => o.title || o.id).join('; ')}. Narrow the preconditions or simplify the code; a loop is unrolled once per iteration, so a smaller loop bound proves faster.`
              : `Proof did not complete (${smt.tier || 'unknown tier'}).`;
    return {
      ok: false,
      code,
      reason,
      depProofMode,
      sealedAttempt,
      tier: smt.tier,
      verificationClass: smt.verificationClass,
      inconclusiveObligations: inconclusive.map((o) => o.id),
      counterexamples,
      unsupportedReasons,
    };
  }

  const programIr =
    compiled.executableIr ||
    compiled.canonicalGraph.semantic?.executableIr ||
    kernel.compileExecutableIslx(lowered.islxSource).programIr;

  const wasmOut = await codegenWasm.compileIrToWasm(programIr);
  if (!wasmOut.ok || !wasmOut.valid || !wasmOut.exports?.[parsed.fnName]) {
    return { ok: false, code: 'WASM_CODEGEN_FAILED', errors: wasmOut.errors };
  }

  // Translation gate (up to 160 in-domain inputs): agent JS === compiled Wasm. A mismatch means the lowering
  // changed meaning. Inputs outside the contract's preconditions are excluded: nothing is claimed there.
  const clauses = contractClauses(compiled.canonicalGraph, parsed.fnName);
  // Only the stored capabilities actually inlined run beside the agent code, so JS and Wasm compute the same composition.
  const usedDeps = deps.filter((d) => lowered.deps.includes(d.jsName));
  const jsFn = createJsRunner(parsed.cleanJs, parsed.fnName, usedDeps);
  const wasmFn = wasmOut.exports[parsed.fnName];
  const vectorPool = [...generateDifferentialTestVectors(parsed.params.length), ...contractDerivedVectors(clauses, parsed.params.length, 2048, parsed.params)];
  const inDomainPool = vectorPool.filter((v) => inDomain(clauses, parsed.params, v));
  if (inDomainPool.length < MIN_IN_DOMAIN_VECTORS) {
    return { ok: false, code: 'INPUT_DOMAIN_UNSAMPLED', reason: `Only ${inDomainPool.length} of ${vectorPool.length} sampled inputs satisfy the contract preconditions.` };
  }
  const vectors = inDomainPool.slice(0, 160);

  for (const vec of vectors) {
    const jsVal = jsFn(...vec);
    if (typeof jsVal !== 'number' || !Number.isInteger(jsVal)) {
      return {
        ok: false,
        code: 'NON_INTEGER_RETURN_ON_FUZZ',
        counterexampleInput: vec,
        jsOutput: jsVal,
      };
    }
    const wasmVal = wasmFn(...vec.map((x) => BigInt(x)));
    if (BigInt(jsVal) !== BigInt(wasmVal)) {
      return {
        ok: false,
        code: 'DIFFERENTIAL_MISMATCH',
        counterexampleInput: vec,
        jsOutput: jsVal,
        wasmOutput: String(wasmVal),
        transformations: lowered.transformations,
      };
    }
  }

  // Filter out bound candidates already refuted by in-domain Wasm outputs (including contract boundary corners)
  // so cvc5 doesn't burn its full timeout trying to find a QF_NIA counterexample for an obviously-false ceiling.
  let observedRange = null;
  if (inferBounds) {
    let min = null;
    let max = null;
    for (const vec of inDomainPool) {
      const val = BigInt(wasmFn(...vec.map((x) => BigInt(x))));
      if (min === null || val < min) min = val;
      if (max === null || val > max) max = val;
    }
    if (min !== null && max !== null) observedRange = { min, max };
  }
  const inferredPostconditions = !inferBounds ? [] : await inferResultBounds({
    normativeContract: effectiveContract,
    lowered,
    capId,
    core,
    proverSmt,
    sealedContracts,
    assumeSealedPostconditions: depProofMode === 'sealed',
    timeoutMs: Math.min(proofTimeoutMs, 5000),
    observedRange,
  });

  // Optional independent behavioral test vectors
  let behavioralTesting = null;
  if (Array.isArray(independentTestVectors) && independentTestVectors.length > 0) {
    for (const tv of independentTestVectors) {
      const actual = wasmFn(...tv.args.map((x) => BigInt(x)));
      if (BigInt(actual) !== BigInt(tv.expected)) {
        return {
          ok: false,
          code: 'BEHAVIORAL_TEST_FAILED',
          counterexampleInput: tv.args,
          expectedOutput: tv.expected,
          actualWasmOutput: String(actual),
        };
      }
    }
    behavioralTesting = {
      passed: true,
      suite: 'independent-test-vectors',
      casesChecked: independentTestVectors.length,
    };
  }

  const pythonEmission = emitPythonFromProgramIr(programIr);
  const validation = validateTargets({
    clauses,
    params: parsed.params,
    fnName: parsed.fnName,
    wasmFn,
    wasmBytes: wasmOut.wasmBytes,
    jsSource: parsed.cleanJs,
    deps: usedDeps,
    pythonEmission,
    vectorPool,
    wasmToolchain: proverSmt.getProverCompilerIdentity().id,
  });
  const advertisedTargets = Object.entries(validation.targets).filter(([, t]) => t.advertised).map(([k]) => k);
  if (!validation.targets.wasm.advertised) {
    return {
      ok: false,
      code: 'TARGET_VALIDATION_FAILED',
      reason: targetValidationReason(validation.targets.wasm, validation.inputDomain, clauses, parsed.params),
      target: 'wasm',
      inputDomain: validation.inputDomain,
      detail: validation.targets.wasm,
    };
  }

  const portableEsmJs = `${depPrelude(usedDeps)}export ${parsed.cleanJs}\n`;
  const portablePython = advertisedTargets.includes('python') ? pythonEmission.source : null;

  const verificationEvidence = proverSmt.buildBoundVerificationEvidence({
    contractSource: lowered.normativeDomainSource,
    canonicalGraph: compiled.canonicalGraph,
    smtReport: smt,
    emittedArtifacts: {
      wasmBytes: wasmOut.wasmBytes,
      esmSource: portableEsmJs,
      pythonSource: portablePython ?? undefined,
    },
    translationEquivalence: {
      passed: true,
      vectorsChecked: vectors.length,
      sourceRuntime: 'javascript-vm',
      targetRuntime: 'wasm-i64',
    },
    behavioralTesting,
  });

  const targetEvidence = {
    schema: 'islx.ei.target-evidence.v1',
    boundTo: {
      coreEvidenceSha256: verificationEvidence.evidenceSha256,
      contractSha256: verificationEvidence.bindings.contractSha256,
      executableIrHash: verificationEvidence.bindings.executableIrHash,
      graphHash: verificationEvidence.bindings.graphHash,
    },
    inputDomain: validation.inputDomain,
    loweringTransformations: lowered.transformations,
    targets: validation.targets,
    advertisedTargets,
  };
  const targetEvidenceSha256 = sha256Hex(canonicalJson(targetEvidence));

  const builtEnv = forge.buildCapabilityEnvelope({
    capId,
    version,
    islxSource: lowered.islxSource,
    challengerReport: challenger,
    formalSmtReport: smt,
    evidenceSummary: {
      passed: true,
      suite: 'islx-implementation-smt-and-differential-v2',
      verificationClass: smt.verificationClass,
      smtTier: smt.tier,
      provenObligations: smt.provenCount,
      implementationObligations: smt.implementationProof?.obligationCount ?? 0,
      translationEquivalenceVectors: vectors.length,
      evidenceSha256: verificationEvidence.evidenceSha256,
      targetEvidenceSha256,
      advertisedTargets,
    },
    keywords: semanticMeta.tags || [],
  });

  if (!builtEnv.ok) {
    return { ok: false, code: 'ENVELOPE_SEAL_FAILED', errors: builtEnv.errors };
  }

  return {
    ok: true,
    capId,
    version,
    key: `${capId}@${version}`,
    fnName: parsed.fnName,
    params: parsed.params,
    arity: parsed.params.length,
    releaseVerdict: 'NO_SHIP', // Production authority requires Developer ID PeerAuthority graduation
    signatureDescriptor: {
      fnName: parsed.fnName,
      params: parsed.params,
      arity: parsed.params.length,
      inputShape: 'scalar-i64-tuple',
      domain: semanticMeta.domain || 'general-numeric',
      tags: semanticMeta.tags || [],
      excludedConcepts: semanticMeta.excludedConcepts || [],
      requirementsDigest: semanticMeta.requirementsDigest || verificationEvidence.bindings.contractsHash,
      advertisedTargets,
    },
    normativeContractSource: lowered.normativeDomainSource,
    islxSource: lowered.islxSource,
    loweringTransformations: lowered.transformations,
    portableEsmJs,
    portablePython,
    wasmBytesBase64: Buffer.from(wasmOut.wasmBytes).toString('base64'),
    wasmByteLength: wasmOut.wasmBytes.length,
    irHash: compiled.executableIrHash || programIr.irHash || sha256Hex(JSON.stringify(programIr)),
    graphHash: compiled.graphHash,
    contractsHash: compiled.canonicalGraph.normative.contractsHash,
    verificationEvidence,
    targetEvidence,
    targetEvidenceSha256,
    advertisedTargets,
    envelope: builtEnv.envelope,
    differentialVectorsVerified: vectors.length,
    smtProvenObligations: smt.provenCount,
    depProofMode,
    sealedAttempt,
    inferredPostconditions,
    elapsedMs: Number((performance.now() - t0).toFixed(2)),
  };
}
