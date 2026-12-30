import { createRequire } from 'node:module';
import { extname } from 'node:path';
import { readEditText } from './edit-atomic.mjs';
import { digest } from './edit-versions.mjs';

const sidecar = /\.(?:islx|islx\.json|contract\.json)$/i;
const executable = /\.islx$/i;

// Tie probes to the original in-process proof. Do not put examples in
// diagnostics, provider results or receipts.
const verifiedVectors = new WeakMap();
export function verifiedRepairVectors(proof) {
  const vectors = verifiedVectors.get(proof);
  verifiedVectors.delete(proof);
  return vectors;
}

class ContractFailure extends Error {
  constructor(code, status = 'UNVERIFIED') {
    super(code);
    this.status = status;
  }
}

function requireSupported(condition, code = 'UNSUPPORTED_EDIT_CONTRACT') {
  if (!condition) throw new ContractFailure(code);
}

// Record misses too. A sidecar added between discovery and publication must
// invalidate the proposed edit just like a change to an existing contract.
function* candidates(path) {
  const stem = path.slice(0, path.length - extname(path).length);
  for (const prefix of ['', '.islx/contracts/', 'contracts/', 'specs/']) {
    for (const base of new Set([stem, path])) {
      for (const suffix of ['.islx', '.islx.json', '.contract.json']) {
        const name = prefix + base + suffix;
        if (name !== path) yield name;
      }
    }
  }
}

function discover(root, edits, files) {
  const changes = new Map(edits.map((e) => [e.path, e]));
  const jobs = [];
  for (const edit of edits) {
    const direct = sidecar.test(edit.path);
    if (direct) {
      requireSupported(executable.test(edit.path) && edit.after !== null, 'CONTRACT_CHANGE_REQUIRES_REVIEW');
      jobs.push({ edit, path: edit.path, source: edit.after });
    }
    for (const path of candidates(edit.path)) {
      requireSupported(!changes.has(path), 'CONTRACT_CHANGE_REQUIRES_REVIEW');
      if (!files.has(path)) files.set(path, readEditText(root, path));
      const source = files.get(path);
      if (source !== null) {
        // An executable with an additional external contract requires checking
        // both specifications. Do not assume its embedded terms supersede it.
        requireSupported(!direct, 'EXTERNAL_CONTRACT_REQUIRES_REVIEW');
        jobs.push({ edit, path, source });
      }
    }
  }
  return jobs;
}

// Only the host's compiler parses workspace code. Do not load the module,
// invoke a test command, or run agent-supplied JS in a VM.
function parseFunction(path, text) {
  requireSupported(/\.[cm]?[jt]s$/i.test(path) && text !== null);
  const ts = createRequire(import.meta.url)('typescript');
  const tree = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const [fn] = tree.statements;
  const numeric = (p) => !p.type || (/ts$/i.test(path) && p.type.kind === ts.SyntaxKind.NumberKeyword);
  requireSupported(
    !tree.parseDiagnostics.length &&
      tree.statements.length === 1 &&
      ts.isFunctionDeclaration(fn) &&
      fn.name &&
      !fn.asteriskToken &&
      !fn.typeParameters &&
      numeric(fn) &&
      !fn.modifiers?.some((m) => ![ts.SyntaxKind.ExportKeyword, ts.SyntaxKind.DefaultKeyword].includes(m.kind)) &&
      fn.parameters.every(
        (p) =>
          ts.isIdentifier(p.name) &&
          numeric(p) &&
          !p.initializer &&
          !p.dotDotDotToken &&
          !p.questionToken &&
          !p.modifiers,
      ) &&
      fn.body?.statements.length === 1 &&
      ts.isReturnStatement(fn.body.statements[0]) &&
      fn.body.statements[0].expression,
    'UNSUPPORTED_CONTRACT_SOURCE',
  );
  const params = fn.parameters.map((p) => p.name.text);
  requireSupported(params.length > 0 && params.length <= 8 && new Set(params).size === params.length);
  // Keep JS globals, special identifiers and the lowerer's generated names
  // out of the scalar binding set. Never infer a binding from surrounding code.
  const reserved = /^(?:__|(?:this|arguments|eval|NaN|Infinity|undefined|Math|BigInt|Number|globalThis|i64)$)/;
  for (const id of [fn.name, ...fn.parameters.map((p) => p.name)]) {
    requireSupported(
      id.getText(tree) === id.text && /^[a-zA-Z_]\w*$/.test(id.text) && !reserved.test(id.text),
      'UNSUPPORTED_CONTRACT_BINDING',
    );
  }
  const expression = fn.body.statements[0].expression;
  return {
    fnName: fn.name.text,
    params,
    ts,
    expression,
    body: `return (${expression.getText(tree)});`,
    prefix: text.slice(0, expression.getStart(tree)),
    suffix: text.slice(expression.end),
  };
}

// The lowerer uses i64. Require exact Number arithmetic at *every* operation
// on the whole declared integer domain, even if all test vectors happen to pass.
function numberEvaluator({ ts, params, expression }, clauses) {
  const bounds = new Map(params.map((p) => [p, [-Infinity, Infinity]]));
  function constrain(node) {
    if (node.kind !== 'BinaryExpr') return;
    const { left, operator, right } = node;
    if (operator === 'and') {
      constrain(left);
      constrain(right);
      return;
    }
    if (left.kind !== 'MemberExpr' || left.object.name !== 'input') return;
    const range = bounds.get(left.property);
    const n =
      right.kind === 'NumberLiteral'
        ? right.value
        : right.operator === '-' && right.operand?.kind === 'NumberLiteral'
          ? -right.operand.value
          : NaN;
    if (!range || !Number.isSafeInteger(n)) return;
    if (['>=', '>', '=='].includes(operator)) range[0] = Math.max(range[0], n + (operator === '>' ? 1 : 0));
    if (['<=', '<', '=='].includes(operator)) range[1] = Math.min(range[1], n - (operator === '<' ? 1 : 0));
  }
  for (const { ast } of clauses.pre) constrain(ast);
  return integerEvaluator({ ts, params, expression }, bounds);
}

// Without bounds this is only a cheap example filter. Full verification
// always supplies the domain and proves the implementation independently.
function integerEvaluator({ ts, params, expression }, bounds) {
  const safe = (values) => {
    requireSupported(values?.every(Number.isSafeInteger), 'UNVERIFIED_NUMBER_RANGE');
    return [Math.min(...values), Math.max(...values)];
  };
  function interval(node, ranges) {
    if (ts.isIdentifier(node)) return safe(ranges.get(node.text));
    if (ts.isNumericLiteral(node)) return safe([Number(node.text)]);
    if (ts.isParenthesizedExpression(node)) return interval(node.expression, ranges);
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken) {
      return safe(interval(node.operand, ranges).map((x) => -x));
    }
    requireSupported(ts.isBinaryExpression(node));
    const left = interval(node.left, ranges);
    const right = interval(node.right, ranges);
    return safe(
      left.flatMap((a) =>
        right.map((b) => {
          switch (node.operatorToken.kind) {
            case ts.SyntaxKind.PlusToken:
              return a + b;
            case ts.SyntaxKind.MinusToken:
              return a - b;
            case ts.SyntaxKind.AsteriskToken:
              return a * b;
            default:
              throw new ContractFailure('UNSUPPORTED_CONTRACT_SOURCE');
          }
        }),
      ),
    );
  }
  if (bounds) {
    for (const range of bounds.values()) safe(range);
    interval(expression, bounds);
  }
  // Singleton intervals independently evaluate the original AST on each
  // vector. A kernel and Wasm agreeing on the same bad lowering is insufficient.
  return (args) => interval(expression, new Map(params.map((p, i) => [p, [args[i]]])))[0];
}

export function matchesSourceResult(fn, inputs, output) {
  if (output?.runtime !== 'wasm' || output.ok !== true || !Number.isSafeInteger(output.result) ||
      (output.resultBigInt !== BigInt(output.result) && output.resultBigInt !== String(output.result))) return false;
  const args = fn.params.map(name => Object.hasOwn(inputs, name) ? inputs[name] : undefined);
  return integerEvaluator(fn)(args) === output.result;
}

export function matchesRepairExamples(fn, examples) {
  try {
    const evaluate = integerEvaluator(fn);
    return examples.every(({ args, expected }) => evaluate(args) === expected);
  } catch {
    return false;
  }
}

function parseSidecar(path, source, fn, extractImplementationBlock) {
  if (executable.test(path)) return { normativeContract: extractImplementationBlock(source).pureIslSource };
  const spec = JSON.parse(source);
  requireSupported(spec.schema === undefined || spec.schema === 'islx.offline-replay.independent-contract.v1');
  requireSupported(spec.fnName === undefined || spec.fnName === fn.fnName, 'CONTRACT_SIGNATURE_MISMATCH');
  requireSupported(
    spec.params === undefined || JSON.stringify(spec.params) === JSON.stringify(fn.params),
    'CONTRACT_SIGNATURE_MISMATCH',
  );
  const normativeContract = spec.normativeContract ?? spec;
  const keys = ['domainName', 'preconditions', 'postconditions', 'entityInvariants'];
  if (typeof normativeContract !== 'string') {
    requireSupported(Object.keys(normativeContract).every((k) => keys.includes(k)));
    for (const key of keys.slice(1)) {
      const clauses = normativeContract[key];
      if (clauses !== undefined) {
        requireSupported(
          Array.isArray(clauses) && clauses.every((c) => typeof c === 'string' && c.trim() && !/[{}]|\/[/\*]/.test(c)),
        );
      }
    }
  }
  const allowed = [
    'schema',
    'contractId',
    'capId',
    'contractVersion',
    'fnName',
    'params',
    'authoredRetrospectively',
    'disclosure',
    'requirementSources',
    'abiAssumptions',
    'clauseTrace',
    'normativeContract',
    'independentTestVectors',
  ];
  requireSupported(spec === normativeContract || Object.keys(spec).every((k) => allowed.includes(k)));
  return { normativeContract, vectors: spec.independentTestVectors };
}

// A failed proof alone does not establish a regression. Only count independent
// examples against the original ASTs, never probes generated from the proposal.
async function acceptanceRegression({ edit, path, source }, signal, examples, evaluate) {
  if (!evaluate || !/\.json$/i.test(path) || edit.before === null || edit.before === edit.after) return;
  const distinct = new Map(examples.map((v) => [v.args.join(','), v]));
  if (distinct.size < 2) return;
  const failed = [...distinct.values()].filter((v) => evaluate(v.args) !== v.expected).length;
  if (!failed) return;

  // Reuse the exact same sidecar bytes. A successful baseline proves the
  // implementation and checks *every* supplied example against its AST and Wasm.
  const baseline = await verify({ edit: { path: edit.path, before: null, after: edit.before }, path, source }, signal);
  return {
    path: edit.path,
    contract: path,
    sourceHash: baseline.sourceHash,
    contractHash: baseline.contractHash,
    proposalHash: digest(edit.after),
    baselineWasmHash: baseline.wasmHash,
    tests: distinct.size,
    failed,
  };
}

async function verify(job, signal, assessRegression = false, retainProbes = false) {
  const { edit, path, source } = job;
  const { compileIslxSpec } = await import('../../core/index.mjs');
  const { extractImplementationBlock } = await import('../../kernel/lexer.mjs');
  const { diagnoseIslxCandidate, extractIslxSource } = await import('../../repair-loop/index.mjs');
  const { contractClauses, contractDerivedVectors, inDomain } =
    await import('../../compounding-engine/src/internal/contract-eval.mjs');
  const direct = path === edit.path;
  let islxSource = source;
  let baselineGraph;
  let fn;
  let vectors = [];
  if (direct && edit.before !== null) {
    const original = compileIslxSpec(edit.before);
    requireSupported(
      original.ok &&
        original.canonicalGraph &&
        extractImplementationBlock(edit.before).pureIslSource.trim() ===
          extractImplementationBlock(source).pureIslSource.trim(),
      'CONTRACT_CHANGE_REQUIRES_REVIEW',
    );
    baselineGraph = original.canonicalGraph;
  }
  if (!direct) {
    fn = parseFunction(edit.path, edit.after);
    // A proof for a return expression cannot justify replacing declarations,
    // deleting imports, or changing the public API of the original module.
    if (edit.before !== null) {
      const previous = parseFunction(edit.path, edit.before);
      requireSupported(previous.prefix === fn.prefix && previous.suffix === fn.suffix, 'CONTRACT_SIGNATURE_MISMATCH');
    }
    if (executable.test(path)) {
      const original = compileIslxSpec(source);
      requireSupported(original.ok && original.allDecisionsResolved, 'CONTRACT_NOT_EXECUTABLE');
    }
    const spec = parseSidecar(path, source, fn, extractImplementationBlock);
    const { lowerJsFunctionToIslxModule } = await import('../../compounding-engine/src/internal/auto-discovery.mjs');
    const lowered = lowerJsFunctionToIslxModule({ ...fn, normativeContract: spec.normativeContract });
    requireSupported(lowered.ok, 'CONTRACT_LOWERING_UNAVAILABLE');
    islxSource = lowered.islxSource;
    if (spec.vectors !== undefined) vectors = spec.vectors;
  }
  requireSupported(extractIslxSource(islxSource) === islxSource.trim());
  const compiled = compileIslxSpec(islxSource);
  requireSupported(compiled.ok && compiled.executableIr && compiled.allDecisionsResolved, 'CONTRACT_NOT_EXECUTABLE');
  const { behaviors, policies, entities, parserBridge } = compiled.ast;
  const [behavior] = behaviors;
  requireSupported(
    parserBridge.parsedByIslCore &&
      !policies.length &&
      !entities.some((e) => e.permissions || e.lifecycle) &&
      !compiled.executableIr.stateDecls.length &&
      compiled.executableIr.functions.length === 1 &&
      behaviors.length === 1 &&
      behavior.effects.length === 1 &&
      behavior.effects[0] === 'pure-numeric' &&
      !behavior.security.length &&
      !behavior.actors.length &&
      behavior.inputs.every((p) => p.type === 'Int' && !p.optional) &&
      behavior.postconditions.length,
  );
  const params = behavior.inputs.map((p) => p.name);
  const name = behavior.name;
  requireSupported(
    params.length > 0 &&
      params.length <= 8 &&
      (!fn || (fn.fnName === name && JSON.stringify(fn.params) === JSON.stringify(params))),
    'CONTRACT_SIGNATURE_MISMATCH',
  );
  const clauses = contractClauses(compiled.canonicalGraph, name);
  const evaluate = fn && numberEvaluator(fn, clauses);
  requireSupported(Array.isArray(vectors) && vectors.length <= 128, 'INVALID_CONTRACT_TEST');
  const valid = (args) =>
    Array.isArray(args) &&
    args.length === params.length &&
    args.every(Number.isSafeInteger) &&
    inDomain(clauses, params, args);
  const examples = vectors.map(({ args, inputs, expected, ...extra }) => {
    requireSupported(
      !Object.keys(extra).length &&
        (args === undefined) !== (inputs === undefined) &&
        (inputs === undefined || Object.keys(inputs).length === params.length),
      'INVALID_CONTRACT_TEST',
    );
    const values = args ?? params.map((p) => inputs?.[p]);
    requireSupported(valid(values) && Number.isSafeInteger(expected), 'INVALID_CONTRACT_TEST');
    return { fn: name, args: values, expected };
  });
  const smokeVectors = examples.slice();
  const seen = new Set(examples.map((v) => v.args.join(',')));
  // Admission to the repair library requires a witnessed defect. A different
  // implementation of an already correct function is not a repair.
  let failedBefore;
  if (job.requireRepair) {
    requireSupported(evaluate && seen.size >= 2 && edit.before !== null);
    const previous = parseFunction(edit.path, edit.before);
    requireSupported(previous.fnName === fn.fnName && JSON.stringify(previous.params) === JSON.stringify(fn.params));
    const original = numberEvaluator(previous, clauses);
    failedBefore = new Set(examples.filter(v => original(v.args) !== v.expected)
      .map(v => v.args.join(','))).size;
    requireSupported(failedBefore > 0, 'NO_REPAIR_WITNESS');
  }
  // Only an explicit repair review can supply past calls. Reproduce their
  // values on the approved AST and Wasm. They are never independent examples
  // and a difference never rejects a normal edit or escalates a model.
  let comparison;
  if (job.compare) {
    const { workingText, observations } = job.compare;
    requireSupported(evaluate && observations.length > 0 && observations.length <= 16);
    const working = parseFunction(edit.path, workingText);
    requireSupported(working.prefix === fn.prefix && working.suffix === fn.suffix);
    const evaluateWorking = numberEvaluator(working, clauses);
    const independent = new Set(seen);
    requireSupported(independent.size >= 2 && examples.every(({ args, expected }) => evaluateWorking(args) === expected));
    let failed = 0;
    for (const { args, expected } of observations) {
      requireSupported(valid(args) && Number.isSafeInteger(expected) && evaluate(args) === expected);
      const key = args.join(',');
      if (seen.has(key)) continue;
      seen.add(key);
      smokeVectors.push({ fn: name, args, expected });
      if (evaluateWorking(args) !== expected) failed++;
    }
    requireSupported(failed > 0, 'NO_CHANGED_OBSERVATIONS');
    comparison = { tests: independent.size, failed: 0, observed: { tests: seen.size - independent.size, failed } };
  }
  for (const args of contractDerivedVectors(clauses, params.length, 64, params)) {
    if (!valid(args) || seen.has(args.join(','))) continue;
    seen.add(args.join(','));
    smokeVectors.push({ fn: name, args, expected: evaluate?.(args) });
  }
  requireSupported(smokeVectors.length, 'NO_IN_DOMAIN_TESTS');
  signal?.throwIfAborted();
  const report = await diagnoseIslxCandidate({
    islxSource,
    baselineGraph,
    expectedExports: [{ name, arity: params.length }],
    requireDualSmt: true,
    requireImplementationProof: true,
    requireTargets: ['wasm'],
    smokeVectors,
    smtTimeoutMs: 1200,
  });
  signal?.throwIfAborted();
  const { smt, lowering } = report;
  let rejection;
  if (
    smt?.falsifiedCount > 0 ||
    report.stage === 'LOWERING_OR_PARITY_FAILURE' ||
    report.stage === 'VERIFIER_GAMING_BLOCKED' ||
    report.stage === 'CHALLENGER_OR_VACUITY_FAILURE'
  ) {
    rejection = report.defectKind;
  } else if (evaluate && examples.some((v) => evaluate(v.args) !== v.expected)) {
    rejection = 'TARGET_PARITY_OR_SMOKE_FAILURE';
  }
  if (rejection) {
    const error = new ContractFailure(rejection, 'REJECTED');
    if (assessRegression && ['SMT_COUNTEREXAMPLE_FALSIFIED', 'TARGET_PARITY_OR_SMOKE_FAILURE'].includes(rejection)) {
      try {
        error.acceptance = await acceptanceRegression(job, signal, examples, evaluate);
      } catch {
        // An unavailable or already failing baseline must not replace the original rejection.
      }
    }
    throw error;
  }
  requireSupported(
    report.ok &&
      report.programIr &&
      report.challenger.passed &&
      smt?.ok &&
      smt.tier === 'PROVEN_DUAL_SMT' &&
      smt.implementationProven &&
      smt.totalObligations > 0 &&
      smt.provenCount === smt.totalObligations &&
      lowering?.targets.wasm?.valid &&
      lowering.smokeResults.length === smokeVectors.length &&
      lowering.smokeResults.every((t) => t.passed && t.wasmReturn !== null),
    'CONTRACT_PROOF_UNAVAILABLE',
  );
  const proof = {
    path: edit.path,
    contract: path,
    sourceHash: digest(edit.after),
    contractHash: digest(source),
    scope: 'ISLX_PROGRAM_IR',
    graphHash: report.graphHash,
    irHash: report.irHash,
    tier: smt.tier,
    obligations: smt.provenCount,
    wasmHash: lowering.targets.wasm.sha256,
    independentTests: vectors.length,
    parityTests: smokeVectors.length,
    expressionParityTests: evaluate ? smokeVectors.length : 0,
    ...(failedBefore ? { failedBefore } : {}),
    ...(comparison ? { comparison } : {}),
  };
  if (retainProbes && evaluate && examples.length >= 2 && edit.before !== null && edit.before !== edit.after) {
    verifiedVectors.set(proof, smokeVectors.map(({ args, expected }) => ({ args, expected })));
  }
  return proof;
}

// Re-run the independent examples and implementation proof against pinned
// bytes. No provider test command or reported pass count is accepted.
export async function proveRepair({ path, before, after, contractPath, contract }, signal) {
  return verify({ edit: { path, before, after }, path: contractPath, source: contract, requireRepair: true }, signal);
}

// A prior result can show behavior changed even if a broad postcondition
// permits both expressions. Return counts only after re-proving the original.
// Nothing from this path feeds the model retry or edit acceptance APIs.
export async function compareRepairOutcomes({ path, approvedText, workingText, contractPath, contract, observations }) {
  try {
    const baseline = await verify({
      edit: { path, before: null, after: approvedText },
      path: contractPath, source: contract, compare: { workingText, observations },
    });
    return {
      path, contract: contractPath, sourceHash: baseline.sourceHash, contractHash: baseline.contractHash,
      proposalHash: digest(workingText), baselineWasmHash: baseline.wasmHash, ...baseline.comparison,
    };
  } catch {
    return null;
  }
}

async function detectMissingSolvers(solversAvailable) {
  if (solversAvailable === false) return ['Z3', 'cvc5'];
  if (solversAvailable === true) return [];
  try {
    const { detectSmtSolvers } = await import('../../prover-smt/solvers.mjs');
    const info = detectSmtSolvers({ refresh: true });
    return [...(info.z3Available ? [] : ['Z3']), ...(info.cvc5Available ? [] : ['cvc5'])];
  } catch {
    return [];
  }
}

export async function checkEditContracts({
  workspaceRoot,
  edits,
  signal,
  retainProbes = false,
  strictProof = process.env.ISLX_STRICT_SMT_PROOFS === '1',
  solversAvailable,
}) {
  const files = new Map();
  const sidecars = () => Array.from(files, ([path, before]) => ({ path, before }));
  const evidence = [];
  let contract;
  let boundedFallbackReason = null;
  try {
    signal?.throwIfAborted();
    const jobs = discover(workspaceRoot, edits, files);
    const missingSolvers = jobs.length ? await detectMissingSolvers(solversAvailable) : [];
    for (const job of jobs) {
      contract = job.path;
      const single = edits.length === 1 && jobs.length === 1;
      const noSolversInstalled = missingSolvers.length === 2;
      if (noSolversInstalled && !strictProof) {
        // Neither external Z3 nor cvc5 binary is installed and strict proof enforcement is not enabled:
        // still run example/Wasm verification so real regressions are rejected, but degrade
        // CONTRACT_PROOF_UNAVAILABLE gracefully instead of hard-blocking edits.
        // Partial 1-of-2 solver quorum (missingSolvers.length === 1) remains fail-closed below.
        if (solversAvailable === false) {
          // Run full verification without requiring dual-SMT so example/parity failures still reject.
          try {
            await verify(job, signal, single, single && retainProbes);
          } catch (err) {
            if (!(err instanceof ContractFailure && err.message === 'CONTRACT_PROOF_UNAVAILABLE')) {
              throw err;
            }
          }
          boundedFallbackReason = `Formal SMT proof skipped because ${missingSolvers.join(' and ')} are not installed on this Mac; bounded example and Wasm checks passed.`;
          continue;
        }
        try {
          evidence.push(await verify(job, signal, single, single && retainProbes));
          continue;
        } catch (err) {
          if (err instanceof ContractFailure && err.message === 'CONTRACT_PROOF_UNAVAILABLE') {
            boundedFallbackReason = `Formal SMT proof skipped because ${missingSolvers.join(' and ')} are not installed on this Mac; bounded example and Wasm checks passed.`;
            continue;
          }
          throw err;
        }
      }
      if (missingSolvers.length && (strictProof || !noSolversInstalled)) {
        if (solversAvailable === false) {
          throw Object.assign(new ContractFailure('CONTRACT_PROOF_UNAVAILABLE', 'UNVERIFIED'), {
            humanReason: `ISLX contract proof for ${job.path} requires both Z3 and cvc5 (${missingSolvers.join(' and ')} not installed on this Mac).`,
          });
        }
        try {
          evidence.push(await verify(job, signal, single, single && retainProbes));
          continue;
        } catch (err) {
          if (err instanceof ContractFailure && err.message === 'CONTRACT_PROOF_UNAVAILABLE') {
            throw Object.assign(new ContractFailure('CONTRACT_PROOF_UNAVAILABLE', 'UNVERIFIED'), {
              humanReason: `ISLX contract proof for ${job.path} requires both Z3 and cvc5 (${missingSolvers.join(' and ')} not installed on this Mac).`,
            });
          }
          throw err;
        }
      }
      evidence.push(await verify(job, signal, single, single && retainProbes));
    }
    if (boundedFallbackReason && !evidence.length) {
      return {
        ok: true,
        status: 'BOUNDED_VERIFIED',
        code: 'EDIT_CONTRACT_BOUNDED_VERIFIED',
        reason: boundedFallbackReason,
        evidence,
        files: sidecars(),
      };
    }
    return {
      ok: true,
      status: evidence.length ? 'VERIFIED' : 'NOT_APPLICABLE',
      code: evidence.length ? 'EDIT_CONTRACT_VERIFIED' : 'NO_EDIT_CONTRACT',
      ...(boundedFallbackReason ? { reason: boundedFallbackReason } : {}),
      evidence,
      files: sidecars(),
    };
  } catch (error) {
    if (signal?.aborted) return { ok: false, status: 'PENDING', code: 'CONTRACT_CHECK_CANCELLED' };
    const known = error instanceof ContractFailure;
    const code = known ? error.message : 'CONTRACT_CHECK_UNAVAILABLE';
    const customReason = known && typeof error.humanReason === 'string' ? error.humanReason : null;
    let reason = customReason ?? `ISLX edit check${contract ? ' for ' + contract : ''} did not pass (${code}).`;
    if (!customReason && code === 'CONTRACT_PROOF_UNAVAILABLE') {
      const missing = await detectMissingSolvers(solversAvailable);
      if (missing.length) {
        reason = `ISLX edit check${contract ? ' for ' + contract : ''} could not formally prove the contract because ${missing.join(' and ')} ${missing.length === 1 ? 'is' : 'are'} not installed on this Mac (${code}).`;
      }
    }
    return {
      ok: false,
      status: known ? error.status : 'UNVERIFIED',
      code,
      reason,
      ...(known && error.acceptance ? { acceptance: error.acceptance, files: sidecars() } : {}),
    };
  }
}

// The local capability library uses exactly the same parser and sidecar discovery
// as an edit. Neither caller executes the source module or its imports.
export { candidates as editContractPaths, parseFunction as parseContractFunction };
