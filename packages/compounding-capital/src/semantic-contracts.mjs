/**
 * Pillar 1: Decentralized Semantic Composition Engine (`packages/compounding-capital/src/semantic-contracts.mjs`).
 *
 * Establishes machine-verifiable semantic refinement contracts across independently authored
 * capabilities WITHOUT requiring a centralized, manually maintained global ontology:
 *
 *   1. Content-addressed versioned Semantic Type Definitions (`namespace/concept@semver` -> SHA-256)
 *      encoding primitive sort, physical/domain dimension, unit, accounting basis, precision scale,
 *      rounding semantics, and SMT domain invariants over `val`.
 *   2. Decentralized Equivalence & Subtype Refinement Proofs (`proveSemanticTypeRefinement`):
 *      independently authored namespaces compose when structural physics/accounting attributes
 *      align AND Dual-SMT (`Z3` + `cvc5`) proves non-vacuous invariant entailment (`Inv_src => Inv_dst`).
 *   3. Dual-SMT Verified Semantic Adapters (`compileVerifiedSemanticAdapter`):
 *      when units, scales, or accounting bases genuinely differ (e.g. `lb -> kg`, or
 *      `physical_on_hand -> net_allocatable`), execution halts unless bridged by a verified,
 *      zero-import WebAssembly adapter capability.
 *   4. Link-Time Postcondition -> Precondition Prover (`proveEdgeSemanticCompatibility`):
 *      proves `(Pre_A /\ Post_A /\ Conservation_A /\ Assumptions) => (Pre_B_port /\ Inv_B_port)`
 *      across BOTH `Z3` and `cvc5` alongside an explicit `expectSat` non-vacuity guard so
 *      contradictory contracts can never pass via `ex falso quodlibet`.
 */

import {
  canonicalJson,
  generateEd25519ActorKeys,
  sha256Hex,
  signDomainDigest,
  verifyDomainDigest,
} from '../../../islx-agent-runtime/src/crypto-canon.mjs';
import { discoverAndCompileCapabilityFromWorkflow } from '../../../islx-agent-runtime/executable-intelligence/src/auto-discovery.mjs';
import { verifyWasmZeroAmbientAuthority } from '../../crux-engine/src/federated-commons.mjs';
import { detectSmtSolvers, runDualSmtSolver } from '../../prover-smt/solvers.mjs';

export const SEMANTIC_TYPE_SCHEMA = 'islx.semantic-type/v1';
export const SEMANTIC_CONTRACT_SCHEMA = 'islx.semantic-capability-contract/v1';
export const SEMANTIC_EQUIVALENCE_DOMAIN = 'IslxSemanticEquivalence.v1\0';
export const SEMANTIC_ADAPTER_DOMAIN = 'IslxSemanticAdapter.v1\0';

export const VALID_PRIMITIVE_SORTS = new Set(['Int', 'Bool']);
export const VALID_ROUNDING_MODES = new Set([
  'exact',
  'trunc_zero',
  'floor',
  'ceil',
  'half_even',
]);

export const I64_SAFE_MIN = -9_000_000_000_000_000;
export const I64_SAFE_MAX = 9_000_000_000_000_000;

export function measureAsyncCompute(fn) {
  const cpuStart = process.cpuUsage();
  const wallStart = performance.now();
  return Promise.resolve()
    .then(fn)
    .then((value) => {
      const cpuDelta = process.cpuUsage(cpuStart);
      const cpuMs = Number(((cpuDelta.user + cpuDelta.system) / 1000).toFixed(3));
      const wallMs = Number((performance.now() - wallStart).toFixed(3));
      return { value, cpuMs, wallMs };
    });
}

export function smtIntLiteral(n) {
  const v = BigInt(Math.trunc(Number(n)));
  return v < 0n ? `(- ${(-v).toString()})` : v.toString();
}

export function smtBoolLiteral(b) {
  return b ? 'true' : 'false';
}

function sanitizeSmtIdent(raw) {
  const s = String(raw || 'sym').replace(/[^A-Za-z0-9_]/g, '_');
  return /^[0-9]/.test(s) ? `s_${s}` : s;
}

/**
 * Replaces standalone identifier occurrences in an SMT-LIB expression without corrupting string literals.
 */
export function substituteSmtSymbols(expr, symbolMap) {
  const src = String(expr || 'true');
  let out = '';
  let i = 0;
  while (i < src.length) {
    if (src[i] === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"') {
        if (src[j] === '\\') j += 1;
        j += 1;
      }
      out += src.slice(i, Math.min(src.length, j + 1));
      i = j + 1;
      continue;
    }
    if (/[A-Za-z_$]/.test(src[i])) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_$.]/.test(src[j])) j += 1;
      const tok = src.slice(i, j);
      out += Object.hasOwn(symbolMap, tok) ? symbolMap[tok] : tok;
      i = j;
      continue;
    }
    out += src[i];
    i += 1;
  }
  return out;
}

export function detectLogicForFormulas(formulas = []) {
  const src = formulas.join(' ');
  const hasSym = (s) => /\b(?!(?:and|or|not|ite|div|mod|true|false)\b)[A-Za-z_][A-Za-z0-9_]*\b/.test(s);
  // Walk every `(* a b)`, `(div a b)`, `(mod a b)` call using balanced parentheses
  for (let i = 0; i < src.length; i += 1) {
    if (src[i] !== '(') continue;
    const opMatch = src.slice(i + 1).match(/^\s*(\*|div|mod)\s+/);
    if (!opMatch) continue;
    const op = opMatch[1];
    let pos = i + 1 + opMatch[0].length;
    const args = [];
    while (pos < src.length && src[pos] !== ')') {
      while (pos < src.length && /\s/.test(src[pos])) pos += 1;
      if (pos >= src.length || src[pos] === ')') break;
      const start = pos;
      if (src[pos] === '(') {
        let depth = 0;
        while (pos < src.length) {
          if (src[pos] === '(') depth += 1;
          else if (src[pos] === ')') {
            depth -= 1;
            if (depth === 0) {
              pos += 1;
              break;
            }
          }
          pos += 1;
        }
      } else {
        while (pos < src.length && !/[\s()]/.test(src[pos])) pos += 1;
      }
      args.push(src.slice(start, pos));
    }
    if (op === '*' && args.filter(hasSym).length >= 2) return 'QF_NIA';
    if ((op === 'div' || op === 'mod') && args[1] && hasSym(args[1])) return 'QF_NIA';
  }
  return 'QF_LIA';
}

/**
 * Runs a Dual-SMT satisfiability check (`expectSat: true` for non-vacuity witnesses)
 * or validity check (`expectSat: false`, where `unsat` of the negated conjecture proves validity).
 */
export async function executeDualSmtObligation({
  logic = 'QF_LIA',
  declarations = [],
  assertions = [],
  expectSat = false,
  timeoutMs = 5000,
  solverInfo = null,
} = {}) {
  const lines = [
    `(set-logic ${logic})`,
    ...declarations,
    ...assertions.map((a) => `(assert ${a})`),
    '(check-sat)',
    ...(expectSat ? [] : ['(get-model)']),
  ];
  // When `expectSat` is true we also fetch a witness model cleanly on Z3/cvc5
  const script = expectSat
    ? [`(set-logic ${logic})`, ...declarations, ...assertions.map((a) => `(assert ${a})`), '(check-sat)', '(get-model)'].join('\n')
    : lines.join('\n');

  const smt2Sha256 = sha256Hex(script);
  const { value: dual, cpuMs, wallMs } = await measureAsyncCompute(() =>
    runDualSmtSolver(script, { timeoutMs, solverInfo }),
  );

  if (expectSat) {
    const bothSat = dual.z3.status === 'sat' && dual.cvc5.status === 'sat';
    const bothUnsat = dual.z3.status === 'unsat' && dual.cvc5.status === 'unsat';
    return {
      ok: bothSat,
      verdict: bothSat
        ? 'NON_VACUOUS_SAT'
        : bothUnsat
          ? 'VACUOUS_UNSAT'
          : 'SOLVER_UNKNOWN_OR_DISAGREEMENT',
      solverAgreement: dual.z3.status === dual.cvc5.status,
      witnessModel: dual.z3.model || dual.cvc5.model || null,
      z3Status: dual.z3.status,
      cvc5Status: dual.cvc5.status,
      smt2: script,
      smt2Sha256,
      cpuMs,
      wallMs,
    };
  }

  const proven = dual.tier === 'PROVEN_DUAL_SMT' && dual.z3.status === 'unsat' && dual.cvc5.status === 'unsat';
  return {
    ok: proven,
    tier: dual.tier,
    verdict: proven ? 'PROVEN_DUAL_SMT' : dual.verdict,
    solverAgreement: dual.solverAgreement,
    counterexample: dual.counterexample || null,
    z3Status: dual.z3.status,
    cvc5Status: dual.cvc5.status,
    smt2: script,
    smt2Sha256,
    cpuMs,
    wallMs,
  };
}

/**
 * Creates an immutable, content-addressed, versioned Semantic Type Definition.
 * Publishers author semantic types in their own namespace (`namespace/concept@version`)
 * without needing central registration.
 */
export function defineSemanticType({
  namespace,
  concept,
  version = '1.0.0',
  primitiveSort = 'Int',
  dimension,
  unit,
  accountingBasis = 'exact',
  precisionScale = 1,
  roundingMode = 'exact',
  domainInvariantsSmt = [], // SMT predicates over `val`, e.g. ['(>= val 0)', '(<= val 1000000000)']
  refinesTypeSha256 = null,
  description = '',
} = {}) {
  if (!namespace || !/^[a-z0-9][a-z0-9._-]*$/i.test(namespace)) {
    throw new Error(`Invalid semantic namespace "${namespace}".`);
  }
  if (!concept || !/^[a-z0-9][a-z0-9._-]*$/i.test(concept)) {
    throw new Error(`Invalid semantic concept "${concept}".`);
  }
  if (!VALID_PRIMITIVE_SORTS.has(primitiveSort)) {
    throw new Error(`Unsupported primitiveSort "${primitiveSort}". Expected Int or Bool.`);
  }
  if (!dimension || typeof dimension !== 'string') {
    throw new Error('Semantic type requires an explicit physical/domain `dimension` (e.g. "mass", "inventory_qty", "currency").');
  }
  if (!unit || typeof unit !== 'string') {
    throw new Error('Semantic type requires an explicit `unit` (e.g. "kg", "lb", "units", "usd_cents", "bps").');
  }
  if (!Number.isSafeInteger(precisionScale) || precisionScale <= 0) {
    throw new Error(`precisionScale must be a positive safe integer (got ${precisionScale}).`);
  }
  if (!VALID_ROUNDING_MODES.has(roundingMode)) {
    throw new Error(`Unsupported roundingMode "${roundingMode}".`);
  }

  const normalizedInvariants =
    primitiveSort === 'Int' && domainInvariantsSmt.length === 0
      ? [`(>= val ${smtIntLiteral(I64_SAFE_MIN)})`, `(<= val ${smtIntLiteral(I64_SAFE_MAX)})`]
      : [...domainInvariantsSmt].map((s) => String(s).trim()).filter(Boolean);

  const coreSpec = {
    schema: SEMANTIC_TYPE_SCHEMA,
    typeUri: `${namespace}/${concept}@${version}`,
    namespace,
    concept,
    version,
    primitiveSort,
    dimension: dimension.trim().toLowerCase(),
    unit: unit.trim().toLowerCase(),
    accountingBasis: String(accountingBasis).trim().toLowerCase(),
    precisionScale,
    roundingMode,
    domainInvariantsSmt: normalizedInvariants,
    refinesTypeSha256: refinesTypeSha256 || null,
  };

  const semanticTypeSha256 = sha256Hex(canonicalJson(coreSpec));
  return Object.freeze({
    ...coreSpec,
    description: String(description || ''),
    semanticTypeSha256,
  });
}

/**
 * Checks whether `sourceRounding` is a sound refinement of `targetRounding`.
 * An `'exact'` integer quantity satisfies any downstream rounding expectation;
 * otherwise rounding conventions must match identically.
 */
export function isRoundingRefinementCompatible(sourceRounding, targetRounding) {
  if (sourceRounding === targetRounding) return true;
  if (sourceRounding === 'exact') return true;
  return false;
}

/**
 * Independently verifies whether `sourceType` is a sound semantic refinement (or exact equivalence)
 * of `targetType` across independent publisher namespaces WITHOUT a centralized ontology!
 *
 * Checks:
 *   1. `primitiveSort`, `dimension`, `unit`, `precisionScale`, `accountingBasis`, and `roundingMode` refinement.
 *   2. Dual-SMT non-vacuity (`exists val. Inv_source(val)`).
 *   3. Dual-SMT universal domain entailment (`forall val. Inv_source(val) => Inv_target(val)`).
 */
export async function proveSemanticTypeRefinement(
  sourceType,
  targetType,
  { signerKeys = null, allowedBasisRefinements = [] } = {},
) {
  if (!sourceType || sourceType.schema !== SEMANTIC_TYPE_SCHEMA) {
    return { ok: false, code: 'INVALID_SOURCE_SEMANTIC_TYPE', reason: 'Malformed source semantic type.' };
  }
  if (!targetType || targetType.schema !== SEMANTIC_TYPE_SCHEMA) {
    return { ok: false, code: 'INVALID_TARGET_SEMANTIC_TYPE', reason: 'Malformed target semantic type.' };
  }

  if (sourceType.primitiveSort !== targetType.primitiveSort) {
    return {
      ok: false,
      code: 'PRIMITIVE_SORT_MISMATCH',
      reason: `Sort mismatch: ${sourceType.primitiveSort} -> ${targetType.primitiveSort}`,
      requiresVerifiedAdapter: false,
    };
  }
  if (sourceType.dimension !== targetType.dimension) {
    return {
      ok: false,
      code: 'SEMANTIC_DIMENSION_MISMATCH',
      reason: `Incompatible dimensions: "${sourceType.dimension}" (${sourceType.typeUri}) vs "${targetType.dimension}" (${targetType.typeUri}).`,
      requiresVerifiedAdapter: true,
    };
  }
  if (sourceType.unit !== targetType.unit) {
    return {
      ok: false,
      code: 'SEMANTIC_UNIT_MISMATCH',
      reason: `Incompatible units: "${sourceType.unit}" (${sourceType.typeUri}) cannot flow into "${targetType.unit}" (${targetType.typeUri}) without a verified unit adapter.`,
      requiresVerifiedAdapter: true,
    };
  }
  if (sourceType.precisionScale !== targetType.precisionScale) {
    return {
      ok: false,
      code: 'SEMANTIC_PRECISION_MISMATCH',
      reason: `Precision scale mismatch: 1/${sourceType.precisionScale} (${sourceType.typeUri}) vs 1/${targetType.precisionScale} (${targetType.typeUri}).`,
      requiresVerifiedAdapter: true,
    };
  }

  const basisPermitted =
    sourceType.accountingBasis === targetType.accountingBasis ||
    allowedBasisRefinements.some(
      (r) => r.fromBasis === sourceType.accountingBasis && r.toBasis === targetType.accountingBasis,
    );
  if (!basisPermitted) {
    return {
      ok: false,
      code: 'SEMANTIC_BASIS_MISMATCH',
      reason: `Accounting/domain basis mismatch: "${sourceType.accountingBasis}" (${sourceType.typeUri}) does not satisfy "${targetType.accountingBasis}" (${targetType.typeUri}).`,
      requiresVerifiedAdapter: true,
    };
  }

  if (!isRoundingRefinementCompatible(sourceType.roundingMode, targetType.roundingMode)) {
    return {
      ok: false,
      code: 'SEMANTIC_ROUNDING_MISMATCH',
      reason: `Rounding semantics mismatch: "${sourceType.roundingMode}" (${sourceType.typeUri}) does not refine "${targetType.roundingMode}" (${targetType.typeUri}).`,
      requiresVerifiedAdapter: true,
    };
  }

  const solverInfo = detectSmtSolvers();
  const decls = [`(declare-const val ${sourceType.primitiveSort})`];
  const srcConj =
    sourceType.domainInvariantsSmt.length > 0
      ? `(and ${sourceType.domainInvariantsSmt.join(' ')})`
      : 'true';
  const dstConj =
    targetType.domainInvariantsSmt.length > 0
      ? `(and ${targetType.domainInvariantsSmt.join(' ')})`
      : 'true';
  const logic = detectLogicForFormulas([...sourceType.domainInvariantsSmt, ...targetType.domainInvariantsSmt]);

  const nonVacuity = await executeDualSmtObligation({
    logic,
    declarations: decls,
    assertions: [srcConj],
    expectSat: true,
    solverInfo,
  });
  if (!nonVacuity.ok) {
    return {
      ok: false,
      code: 'VACUOUS_SOURCE_SEMANTIC_TYPE',
      reason: `Source semantic type "${sourceType.typeUri}" has unsatisfiable/vacuous domain invariants (${nonVacuity.verdict}).`,
      smt: nonVacuity,
    };
  }

  const entailment = await executeDualSmtObligation({
    logic,
    declarations: decls,
    assertions: [srcConj, `(not ${dstConj})`],
    expectSat: false,
    solverInfo,
  });
  if (!entailment.ok) {
    return {
      ok: false,
      code: 'SEMANTIC_INVARIANT_REFINEMENT_FAILED',
      reason: `Source "${sourceType.typeUri}" allows values violating target "${targetType.typeUri}" invariants.`,
      counterexample: entailment.counterexample,
      smt: entailment,
    };
  }

  const certPayload = {
    schema: 'islx.semantic-equivalence-certificate/v1',
    sourceTypeUri: sourceType.typeUri,
    sourceTypeSha256: sourceType.semanticTypeSha256,
    targetTypeUri: targetType.typeUri,
    targetTypeSha256: targetType.semanticTypeSha256,
    nonVacuitySmt2Sha256: nonVacuity.smt2Sha256,
    entailmentSmt2Sha256: entailment.smt2Sha256,
    solvers: { z3: solverInfo.z3Version, cvc5: solverInfo.cvc5Version },
    verifiedAtIso: new Date().toISOString(),
  };

  const keys = signerKeys || generateEd25519ActorKeys('semantic-refinement-prover');
  const certHash = sha256Hex(canonicalJson(certPayload));
  const signature = signDomainDigest(
    SEMANTIC_EQUIVALENCE_DOMAIN,
    certHash,
    keys.privateKeyPem,
    keys.publicKeyPem,
  );

  return {
    ok: true,
    code: 'SEMANTIC_REFINEMENT_PROVEN',
    certificate: {
      payload: certPayload,
      certHash,
      signerPublicKeyPem: keys.publicKeyPem,
      signature,
    },
    cpuMs: Number((nonVacuity.cpuMs + entailment.cpuMs).toFixed(3)),
    wallMs: Number((nonVacuity.wallMs + entailment.wallMs).toFixed(3)),
  };
}

export function verifySemanticRefinementCertificate(certificate, trustedSignerKeys = null) {
  if (!certificate?.payload || !certificate?.signature || !certificate?.signerPublicKeyPem) {
    return { ok: false, reason: 'Malformed semantic refinement certificate.' };
  }
  const payload = certificate.payload;
  if (payload.schema !== 'islx.semantic-equivalence-certificate/v1' ||
      ![payload.sourceTypeSha256, payload.targetTypeSha256, payload.nonVacuitySmt2Sha256, payload.entailmentSmt2Sha256].every(h => /^[0-9a-f]{64}$/.test(h))) {
    return { ok: false, reason: 'Incomplete signed type-refinement obligations.' };
  }
  if (trustedSignerKeys && !trustedSignerKeys.has(certificate.signerPublicKeyPem)) {
    return { ok: false, reason: 'Unauthorized type-refinement signer.' };
  }
  const actualHash = sha256Hex(canonicalJson(payload));
  if (actualHash !== certificate.certHash) {
    return { ok: false, reason: 'Refinement certificate payload hash mismatch.' };
  }
  const sigOk = verifyDomainDigest(
    SEMANTIC_EQUIVALENCE_DOMAIN,
    certificate.certHash,
    certificate.signature,
    certificate.signerPublicKeyPem,
  );
  return sigOk.valid === true ? { ok: true } : { ok: false, reason: 'Invalid Ed25519 signature on semantic refinement certificate.' };
}

/**
 * Defines a rich, machine-verifiable Semantic Capability Contract covering:
 *   - Typed semantic input ports & output port (units, basis, precision, rounding, staleness, state keys)
 *   - Explicit environmental/policy assumptions (`dispatchRule == 1`, `safetyBuffer >= 0`, etc.)
 *   - Preconditions, Postconditions, Invariants, and Conservation Laws in SMT-LIB 2.6 over canonical port symbols
 *   - Explicit Authority & Side-Effect Boundary (`effects`, `permissions`, `maxSpendCents`, `allowedRecipients`, `networkAllowed`)
 */
export function defineSemanticCapabilityContract({
  capId,
  version = '1.0.0',
  inputs = [], // [{ name, semanticType, maxStalenessMs, stateReadKey }]
  output, // { name, semanticType, guaranteedFreshnessMs, stateWriteKey }
  assumptions = [], // [{ id, sort: 'Int'|'Bool', expectedValue, description }]
  preconditionsSmt = [], // expressions over input `<name>` and `assume_<id>`
  postconditionsSmt = [], // expressions over input `<name>`, `assume_<id>`, and `result` (or output.name)
  conservationLawsSmt = [], // expressions over inputs, `result`, and auxiliary conserved expressions
  invariantsSmt = [],
  stateDependencies = { reads: [], writes: [], temporalConstraints: [] },
  authority = {},
} = {}) {
  if (!capId || typeof capId !== 'string') {
    throw new Error('Semantic capability contract requires `capId`.');
  }
  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw new Error(`Capability "${capId}" requires at least 1 typed semantic input port.`);
  }
  if (!output || !output.name || output.semanticType?.schema !== SEMANTIC_TYPE_SCHEMA) {
    throw new Error(`Capability "${capId}" requires a valid semantic \`output\` port.`);
  }

  const seenInputs = new Set();
  const normalizedInputs = inputs.map((inp) => {
    if (!inp?.name || inp.semanticType?.schema !== SEMANTIC_TYPE_SCHEMA) {
      throw new Error(`Invalid input port specification on "${capId}".`);
    }
    if (seenInputs.has(inp.name)) {
      throw new Error(`Duplicate input port "${inp.name}" on "${capId}".`);
    }
    seenInputs.add(inp.name);
    return {
      name: inp.name,
      semanticType: inp.semanticType,
      maxStalenessMs: Number.isFinite(inp.maxStalenessMs) ? Number(inp.maxStalenessMs) : null,
      stateReadKey: inp.stateReadKey || null,
    };
  });

  const normalizedAssumptions = assumptions.map((a) => {
    if (!a?.id || !VALID_PRIMITIVE_SORTS.has(a.sort || 'Int')) {
      throw new Error(`Invalid assumption specification "${a?.id}" on "${capId}".`);
    }
    return {
      id: a.id,
      sort: a.sort || 'Int',
      expectedValue: a.expectedValue,
      description: String(a.description || ''),
    };
  });

  const normalizedAuthority = {
    effects: [...new Set(authority.effects || [])].sort(),
    permissions: [...new Set(authority.permissions || [])].sort(),
    maxSpendCents: Number.isSafeInteger(authority.maxSpendCents) ? authority.maxSpendCents : 0,
    allowedRecipients: [...new Set(authority.allowedRecipients || [])].sort(),
    networkAllowed: Boolean(authority.networkAllowed),
  };

  const normalizedState = {
    reads: [
      ...new Set([
        ...(stateDependencies.reads || []),
        ...normalizedInputs.map((i) => i.stateReadKey).filter(Boolean),
      ]),
    ].sort(),
    writes: [
      ...new Set([
        ...(stateDependencies.writes || []),
        ...(output.stateWriteKey ? [output.stateWriteKey] : []),
      ]),
    ].sort(),
    temporalConstraints: [...(stateDependencies.temporalConstraints || [])],
  };

  const contractObj = {
    schema: SEMANTIC_CONTRACT_SCHEMA,
    capId,
    version,
    inputs: normalizedInputs,
    output: {
      name: output.name,
      semanticType: output.semanticType,
      guaranteedFreshnessMs: Number.isFinite(output.guaranteedFreshnessMs)
        ? Number(output.guaranteedFreshnessMs)
        : null,
      stateWriteKey: output.stateWriteKey || null,
    },
    assumptions: normalizedAssumptions,
    preconditionsSmt: preconditionsSmt.map((s) => String(s).trim()).filter(Boolean),
    postconditionsSmt: postconditionsSmt.map((s) => String(s).trim()).filter(Boolean),
    conservationLawsSmt: conservationLawsSmt.map((s) => String(s).trim()).filter(Boolean),
    invariantsSmt: invariantsSmt.map((s) => String(s).trim()).filter(Boolean),
    stateDependencies: normalizedState,
    authority: normalizedAuthority,
  };

  const contractSha256 = sha256Hex(canonicalJson(contractObj));
  return Object.freeze({
    ...contractObj,
    contractSha256,
  });
}

/**
 * Compiles and formally verifies an atomic Semantic Capability (implementation + semantic contract)
 * into a zero-ambient-authority WebAssembly + Python + ESM bundle signed by `publisherKeys`.
 *
 * Both:
 *   1. Compiles & proves the JS implementation against `islNormativeContract` via SkimpCode `prover-smt` (`Z3` + `cvc5`),
 *   2. Verifies `0` WebAssembly host imports (`ZERO_AMBIENT_AUTHORITY_PROVEN`), AND
 *   3. Discharges the rich `semanticContract` internal consistency + conservation laws in Dual-SMT!
 */
export async function compileSemanticCapability({
  capId,
  version = '1.0.0',
  capabilityKind = 'ATOMIC_VERIFIED_KERNEL',
  candidateJs,
  islNormativeContract,
  semanticContract,
  publisherId = 'independent-publisher',
  publisherKeys = null,
} = {}) {
  if (!semanticContract || semanticContract.schema !== SEMANTIC_CONTRACT_SCHEMA) {
    throw new Error('compileSemanticCapability requires a valid `semanticContract`.');
  }

  const cpu0 = process.cpuUsage();
  const wall0 = performance.now();

  const discovered = await discoverAndCompileCapabilityFromWorkflow({
    capId,
    version,
    agentJsCode: candidateJs,
    normativeContract: islNormativeContract,
  });

  if (!discovered.ok) {
    return {
      ok: false,
      code: discovered.code || 'KERNEL_COMPILATION_FAILED',
      reason: discovered.reason,
      details: discovered,
    };
  }

  const wasmBytes = Buffer.from(discovered.wasmBytesBase64, 'base64');
  const zeroAuth = verifyWasmZeroAmbientAuthority(wasmBytes);
  if (!zeroAuth.ok) {
    return {
      ok: false,
      code: zeroAuth.code,
      reason: 'Capability WebAssembly binary failed zero-ambient-authority supply-chain gate.',
    };
  }

  // Verify semanticContract non-vacuity in Dual-SMT (`Pre /\ Post /\ Conservation /\ Assumptions` is SAT)
  const selfConsistency = await proveCapabilityContractNonVacuity(semanticContract);
  if (!selfConsistency.ok) {
    return {
      ok: false,
      code: selfConsistency.code,
      reason: selfConsistency.reason,
      smt: selfConsistency,
    };
  }

  const keys = publisherKeys || generateEd25519ActorKeys(publisherId);
  const publisherFingerprint = sha256Hex(keys.publicKeyPem).slice(0, 16);

  const manifest = {
    schema: 'islx.semantic-capability-bundle/v1',
    key: `${capId}@${version}`,
    capId,
    version,
    capabilityKind,
    publisherId,
    publisherFingerprint,
    fnName: discovered.fnName,
    params: discovered.params,
    arity: discovered.arity,
    wasmSha256: sha256Hex(wasmBytes),
    esmSha256: sha256Hex(String(discovered.portableEsmJs || '')),
    pythonSha256: sha256Hex(String(discovered.portablePython || '')),
    irHash: discovered.irHash,
    graphHash: discovered.graphHash,
    contractsHash: discovered.contractsHash,
    zeroAmbientAuthority: true,
    semanticContract,
    islVerificationEvidence: discovered.verificationEvidence,
    targetEvidence: discovered.targetEvidence,
    targetEvidenceSha256: discovered.targetEvidenceSha256,
    selfConsistencySmt2Sha256: selfConsistency.smt2Sha256,
    publishedAtIso: new Date().toISOString(),
  };

  const bundleSha256 = sha256Hex(canonicalJson(manifest));
  const signature = signDomainDigest(
    'IslxSemanticCapabilityBundle.v1\0',
    bundleSha256,
    keys.privateKeyPem,
    keys.publicKeyPem,
  );

  const cpuDelta = process.cpuUsage(cpu0);
  return {
    ok: true,
    key: manifest.key,
    bundleSha256,
    manifest,
    publisherPublicKeyPem: keys.publicKeyPem,
    signature,
    artifacts: {
      wasmBytesBase64: discovered.wasmBytesBase64,
      portableEsmJs: discovered.portableEsmJs,
      portablePython: discovered.portablePython,
      normativeContractSource: discovered.normativeContractSource,
    },
    compileMetrics: {
      cpuMs: Number(((cpuDelta.user + cpuDelta.system) / 1000).toFixed(3)),
      wallMs: Number((performance.now() - wall0).toFixed(3)),
    },
  };
}

/**
 * Compiles an explicit, Dual-SMT-proven Semantic Adapter Capability that bridges incompatible
 * units, scales, or accounting bases (e.g. `lb -> kg`, or `physical_on_hand - safety_stock -> net_allocatable`).
 */
export async function compileVerifiedSemanticAdapter({
  adapterId,
  version = '1.0.0',
  inputs,
  output,
  assumptions = [],
  preconditionsSmt = [],
  postconditionsSmt = [],
  conservationLawsSmt = [],
  candidateJs,
  islNormativeContract,
  publisherId = 'adapter-publisher',
  publisherKeys = null,
} = {}) {
  const semanticContract = defineSemanticCapabilityContract({
    capId: adapterId,
    version,
    inputs,
    output,
    assumptions,
    preconditionsSmt,
    postconditionsSmt,
    conservationLawsSmt,
    authority: { effects: [], permissions: [], maxSpendCents: 0, networkAllowed: false },
  });

  const built = await compileSemanticCapability({
    capId: adapterId,
    version,
    capabilityKind: 'VERIFIED_SEMANTIC_ADAPTER',
    candidateJs,
    islNormativeContract,
    semanticContract,
    publisherId,
    publisherKeys,
  });
  if (!built.ok) return built;

  return {
    ...built,
    isVerifiedSemanticAdapter: true,
  };
}

/**
 * Proves in Dual-SMT (`Z3` + `cvc5`) that a capability's semantic contract (inputs, output,
 * assumptions, preconditions, postconditions, and conservation laws) is jointly satisfiable (non-vacuous).
 */
export async function proveCapabilityContractNonVacuity(semanticContract) {
  const solverInfo = detectSmtSolvers();
  const decls = [];
  const assertions = [];
  const symbolMap = {};

  for (const inp of semanticContract.inputs) {
    const sym = `in__${sanitizeSmtIdent(inp.name)}`;
    symbolMap[inp.name] = sym;
    decls.push(`(declare-const ${sym} ${inp.semanticType.primitiveSort})`);
    for (const inv of inp.semanticType.domainInvariantsSmt) {
      assertions.push(substituteSmtSymbols(inv, { val: sym }));
    }
  }

  const outSym = `out__${sanitizeSmtIdent(semanticContract.output.name)}`;
  symbolMap.result = outSym;
  symbolMap[semanticContract.output.name] = outSym;
  decls.push(`(declare-const ${outSym} ${semanticContract.output.semanticType.primitiveSort})`);
  for (const inv of semanticContract.output.semanticType.domainInvariantsSmt) {
    assertions.push(substituteSmtSymbols(inv, { val: outSym }));
  }

  for (const a of semanticContract.assumptions) {
    const aSym = `assume__${sanitizeSmtIdent(a.id)}`;
    symbolMap[`assume_${a.id}`] = aSym;
    symbolMap[a.id] = aSym;
    decls.push(`(declare-const ${aSym} ${a.sort})`);
    if (a.expectedValue !== undefined && a.expectedValue !== null) {
      const lit = a.sort === 'Bool' ? smtBoolLiteral(a.expectedValue) : smtIntLiteral(a.expectedValue);
      assertions.push(`(= ${aSym} ${lit})`);
    }
  }

  const allContractFormulas = [
    ...semanticContract.preconditionsSmt,
    ...semanticContract.postconditionsSmt,
    ...semanticContract.conservationLawsSmt,
    ...semanticContract.invariantsSmt,
  ].map((f) => substituteSmtSymbols(f, symbolMap));

  assertions.push(...allContractFormulas);

  const logic = detectLogicForFormulas(assertions);
  const check = await executeDualSmtObligation({
    logic,
    declarations: decls,
    assertions,
    expectSat: true,
    solverInfo,
  });

  if (!check.ok) {
    return {
      ok: false,
      code: 'VACUOUS_OR_CONTRADICTORY_CAPABILITY_CONTRACT',
      reason: `Semantic contract for "${semanticContract.capId}" is unsatisfiable/contradictory (${check.verdict}).`,
      ...check,
    };
  }
  return { ok: true, ...check };
}

/**
 * Core Link-Time Semantic Edge Verifier (`proveEdgeSemanticCompatibility`):
 *
 * Proves that wiring `upstreamContract.output` into `downstreamContract.inputs[targetInputName]`
 * is semantically sound:
 *   1. Checks dimensional, unit, precision-scale, accounting-basis, and rounding refinement
 *      (allowing verified cross-namespace equivalence certificates, halting otherwise).
 *   2. Checks temporal freshness (`guaranteedFreshnessMs <= maxStalenessMs`) and state hazards.
 *   3. Checks shared assumption consistency between upstream and downstream capabilities.
 *   4. Discharges Dual-SMT non-vacuity (`SAT`) AND Dual-SMT postcondition-to-precondition entailment
 *      (`(Pre_up /\ Post_up /\ Conservation_up /\ Pre_down_other_inputs /\ Assumptions) => (Pre_down /\ Inv_down_port)`).
 */
export async function proveEdgeSemanticCompatibility({
  upstreamContract,
  downstreamContract,
  targetInputName,
  equivalenceCertificates = [],
  trustedRefinementKeys = new Set(),
  environmentAssumptions = {},
  upstreamContextAssertionsSmt = [],
  deferMultiPortPreconditionsToGraphKernel = false,
} = {}) {
  const targetPort = downstreamContract?.inputs?.find((i) => i.name === targetInputName);
  if (!targetPort) {
    return {
      ok: false,
      code: 'UNKNOWN_TARGET_PORT',
      reason: `Downstream capability "${downstreamContract?.capId}" has no input port "${targetInputName}".`,
      requiresVerifiedAdapter: false,
    };
  }

  const srcType = upstreamContract.output.semanticType;
  const dstType = targetPort.semanticType;

  // 1. Check semantic type equality, certified cross-namespace equivalence, or live Dual-SMT refinement
  let typeProofCpuMs = 0;
  let typeProofWallMs = 0;
  let usedEquivalenceCertHash = null;

  if (srcType.semanticTypeSha256 !== dstType.semanticTypeSha256) {
    const matchingCert = equivalenceCertificates.find(
      (c) =>
        c?.payload?.sourceTypeSha256 === srcType.semanticTypeSha256 &&
        c?.payload?.targetTypeSha256 === dstType.semanticTypeSha256 &&
        verifySemanticRefinementCertificate(c, trustedRefinementKeys).ok,
    );

    if (matchingCert) {
      usedEquivalenceCertHash = matchingCert.certHash;
    } else {
      const refinement = await proveSemanticTypeRefinement(srcType, dstType);
      typeProofCpuMs = refinement.cpuMs || 0;
      typeProofWallMs = refinement.wallMs || 0;
      if (!refinement.ok) {
        return {
          ok: false,
          code: refinement.code,
          reason: refinement.reason,
          requiresVerifiedAdapter: Boolean(refinement.requiresVerifiedAdapter),
          upstreamType: srcType.typeUri,
          downstreamType: dstType.typeUri,
          counterexample: refinement.counterexample || null,
          cpuMs: typeProofCpuMs,
          wallMs: typeProofWallMs,
        };
      }
      usedEquivalenceCertHash = refinement.certificate.certHash;
    }
  }

  // 2. Temporal freshness boundary check
  if (targetPort.maxStalenessMs !== null) {
    const upFresh = upstreamContract.output.guaranteedFreshnessMs;
    if (upFresh === null || upFresh > targetPort.maxStalenessMs) {
      return {
        ok: false,
        code: 'TEMPORAL_FRESHNESS_VIOLATION',
        reason: `Downstream port "${downstreamContract.capId}.${targetInputName}" requires data freshness <= ${targetPort.maxStalenessMs}ms, but upstream "${upstreamContract.capId}" guarantees ${upFresh === null ? 'unbounded/unknown' : `${upFresh}ms`}.`,
        requiresVerifiedAdapter: false,
        cpuMs: typeProofCpuMs,
        wallMs: typeProofWallMs,
      };
    }
  }

  // 3. Assumption compatibility check
  const mergedAssumptions = new Map();
  for (const side of [upstreamContract, downstreamContract]) {
    for (const a of side.assumptions) {
      const envOverride = Object.hasOwn(environmentAssumptions, a.id)
        ? environmentAssumptions[a.id]
        : undefined;
      if (envOverride !== undefined && a.expectedValue !== undefined && envOverride !== a.expectedValue) {
        return {
          ok: false,
          code: 'ASSUMPTION_ENVIRONMENT_VIOLATION',
          reason: `Capability "${side.capId}" assumes ${a.id} === ${JSON.stringify(a.expectedValue)}, but active environment sets ${a.id} === ${JSON.stringify(envOverride)}.`,
          assumptionId: a.id,
          affectedCapId: side.capId,
          cpuMs: typeProofCpuMs,
          wallMs: typeProofWallMs,
        };
      }
      if (mergedAssumptions.has(a.id)) {
        const prev = mergedAssumptions.get(a.id);
        if (
          prev.sort !== a.sort ||
          (prev.expectedValue !== undefined &&
            a.expectedValue !== undefined &&
            prev.expectedValue !== a.expectedValue)
        ) {
          return {
            ok: false,
            code: 'CONTRADICTORY_SHARED_ASSUMPTION',
            reason: `Upstream "${upstreamContract.capId}" and downstream "${downstreamContract.capId}" declare contradictory assumptions on "${a.id}" (${JSON.stringify(prev.expectedValue)} vs ${JSON.stringify(a.expectedValue)}).`,
            assumptionId: a.id,
            cpuMs: typeProofCpuMs,
            wallMs: typeProofWallMs,
          };
        }
      } else {
        mergedAssumptions.set(a.id, a);
      }
    }
  }

  // 4. Build Dual-SMT edge obligation:
  //    Prove `(Pre_up /\ Post_up /\ Conservation_up /\ OtherDownstreamInputsDomain /\ Assumptions) => (Pre_down /\ DstPortDomain)`
  const solverInfo = detectSmtSolvers();
  const decls = [];
  const premiseAssertions = [];
  const upMap = {};
  const downMap = {};

  for (const [id, a] of mergedAssumptions.entries()) {
    const aSym = `assume__${sanitizeSmtIdent(id)}`;
    decls.push(`(declare-const ${aSym} ${a.sort})`);
    upMap[`assume_${id}`] = aSym;
    upMap[id] = aSym;
    downMap[`assume_${id}`] = aSym;
    downMap[id] = aSym;
    const val = Object.hasOwn(environmentAssumptions, id) ? environmentAssumptions[id] : a.expectedValue;
    if (val !== undefined && val !== null) {
      premiseAssertions.push(`(= ${aSym} ${a.sort === 'Bool' ? smtBoolLiteral(val) : smtIntLiteral(val)})`);
    }
  }

  for (const inp of upstreamContract.inputs) {
    const sym = `up_in__${sanitizeSmtIdent(inp.name)}`;
    upMap[inp.name] = sym;
    decls.push(`(declare-const ${sym} ${inp.semanticType.primitiveSort})`);
    for (const inv of inp.semanticType.domainInvariantsSmt) {
      premiseAssertions.push(substituteSmtSymbols(inv, { val: sym }));
    }
  }

  const wireSym = `wire__${sanitizeSmtIdent(upstreamContract.output.name)}_to_${sanitizeSmtIdent(targetInputName)}`;
  decls.push(`(declare-const ${wireSym} ${srcType.primitiveSort})`);
  upMap.result = wireSym;
  upMap[upstreamContract.output.name] = wireSym;
  downMap[targetInputName] = wireSym;

  for (const inv of srcType.domainInvariantsSmt) {
    premiseAssertions.push(substituteSmtSymbols(inv, { val: wireSym }));
  }

  for (const f of [
    ...upstreamContract.preconditionsSmt,
    ...upstreamContextAssertionsSmt,
    ...upstreamContract.postconditionsSmt,
    ...upstreamContract.conservationLawsSmt,
    ...upstreamContract.invariantsSmt,
  ]) {
    premiseAssertions.push(substituteSmtSymbols(f, upMap));
  }

  // Other (unbound) inputs of downstream must be satisfiable in their declared domain;
  // we also substitute downstream preconditions that mention other inputs!
  const otherDownSymbols = new Set();
  for (const dInp of downstreamContract.inputs) {
    if (dInp.name === targetInputName) continue;
    const dSym = `down_in__${sanitizeSmtIdent(dInp.name)}`;
    downMap[dInp.name] = dSym;
    otherDownSymbols.add(dSym);
    decls.push(`(declare-const ${dSym} ${dInp.semanticType.primitiveSort})`);
    for (const inv of dInp.semanticType.domainInvariantsSmt) {
      premiseAssertions.push(substituteSmtSymbols(inv, { val: dSym }));
    }
    // Preconditions that do NOT mention `wireSym` constrain external sibling inputs of B,
    // so they belong to the valid invocation context of B rather than the obligation on `wireSym`
    // UNLESS they couple `wireSym` with sibling inputs (which we keep in `conclusions`!).
  }

  const targetPortDomainObligations = dstType.domainInvariantsSmt.map((inv) =>
    substituteSmtSymbols(inv, { val: wireSym }),
  );
  const downPreTranslated = downstreamContract.preconditionsSmt.map((p) => substituteSmtSymbols(p, downMap));

  // Separate downstream preconditions into:
  //   - sibling-only preconditions (do not mention `wireSym`): assumed valid for sibling ports,
  //   - unary wire preconditions (mention `wireSym` only): MUST be entailed by this edge,
  //   - multi-port relational preconditions (couple `wireSym` with another sibling input):
  //     checked here unless `deferMultiPortPreconditionsToGraphKernel === true`, in which case
  //     the graph kernel proves them jointly across all incoming edges!
  const wireTouchingPre = [];
  const deferredRelationalPreconditions = [];
  const wireRegex = new RegExp(`\\b${wireSym}\\b`);
  for (const p of downPreTranslated) {
    if (wireRegex.test(p)) {
      const mentionsSibling = [...otherDownSymbols].some((sib) =>
        new RegExp(`\\b${sib}\\b`).test(p),
      );
      if (mentionsSibling && deferMultiPortPreconditionsToGraphKernel) {
        deferredRelationalPreconditions.push(p);
      } else {
        wireTouchingPre.push(p);
      }
    } else {
      premiseAssertions.push(p);
    }
  }

  const conclusionFormulas = [...targetPortDomainObligations, ...wireTouchingPre];
  const conclusionConj =
    conclusionFormulas.length > 0 ? `(and ${conclusionFormulas.join(' ')})` : 'true';

  const logic = detectLogicForFormulas([...premiseAssertions, conclusionConj]);

  // Step 4a: Prove premise context is non-vacuous (`SAT` in both Z3 and cvc5)
  const nonVacuity = await executeDualSmtObligation({
    logic,
    declarations: decls,
    assertions: premiseAssertions,
    expectSat: true,
    solverInfo,
  });
  if (!nonVacuity.ok) {
    return {
      ok: false,
      code: 'VACUOUS_EDGE_PREMISE_CONTEXT',
      reason: `Joint edge assumptions between "${upstreamContract.capId}" and "${downstreamContract.capId}" are unsatisfiable (${nonVacuity.verdict}).`,
      smt: nonVacuity,
      cpuMs: Number((typeProofCpuMs + nonVacuity.cpuMs).toFixed(3)),
      wallMs: Number((typeProofWallMs + nonVacuity.wallMs).toFixed(3)),
    };
  }

  // Step 4b: Prove `Premise => Conclusion` (`Premise /\ not(Conclusion)` is `UNSAT` in both Z3 and cvc5)
  const entailment = await executeDualSmtObligation({
    logic,
    declarations: decls,
    assertions: [...premiseAssertions, `(not ${conclusionConj})`],
    expectSat: false,
    solverInfo,
  });

  const totalCpuMs = Number((typeProofCpuMs + nonVacuity.cpuMs + entailment.cpuMs).toFixed(3));
  const totalWallMs = Number((typeProofWallMs + nonVacuity.wallMs + entailment.wallMs).toFixed(3));

  if (!entailment.ok) {
    return {
      ok: false,
      code: 'EDGE_PRECONDITION_ENTAILMENT_FALSIFIED',
      reason: `Upstream "${upstreamContract.capId}" postconditions do not satisfy downstream "${downstreamContract.capId}.${targetInputName}" preconditions.`,
      requiresVerifiedAdapter: true,
      counterexample: entailment.counterexample,
      smt: entailment,
      cpuMs: totalCpuMs,
      wallMs: totalWallMs,
    };
  }

  return {
    ok: true,
    code: 'EDGE_SEMANTICALLY_PROVEN_DUAL_SMT',
    upstreamCapId: upstreamContract.capId,
    downstreamCapId: downstreamContract.capId,
    targetInputName,
    upstreamTypeUri: srcType.typeUri,
    downstreamTypeUri: dstType.typeUri,
    usedEquivalenceCertHash,
    deferredRelationalPreconditionsCount: deferredRelationalPreconditions.length,
    nonVacuitySmt2Sha256: nonVacuity.smt2Sha256,
    entailmentSmt2Sha256: entailment.smt2Sha256,
    z3Status: entailment.z3Status,
    cvc5Status: entailment.cvc5Status,
    cpuMs: totalCpuMs,
    wallMs: totalWallMs,
  };
}
