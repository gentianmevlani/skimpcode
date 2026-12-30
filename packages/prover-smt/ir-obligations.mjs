/**
 * Implementation-Level ProgramIR -> SMT-LIB 2.6 Verification Condition Compiler
 * (`packages/prover-smt/ir-obligations.mjs`).
 *
 * Establishes that executable implementations (`implementation { ... }` / `ProgramIR`)
 * actually satisfy independently authored normative contracts (`domain { ... }`),
 * rather than merely proving that declarative contracts are internally consistent:
 *
 *   1. Enforces a strict 1-to-1 bijection between normative `domain` behaviors and
 *      exported `ProgramIR` functions (`export fn`), with exact parameter signature matching.
 *   2. Fails closed (`IMPLEMENTATION_PROOF_UNSUPPORTED`) on unbounded loops (`WhileStmt`),
 *      recursion, external effects (`PerformExpr`), module mutable state, heap/composite objects,
 *      unbound exported functions, unbound result fields, or vacuous contracts that never constrain `result`.
 *   3. Symbolically executes the decidable scalar `i64` / `Bool` `ProgramIR` AST with:
 *        - Short-circuit path-condition tracking (`if/else`, `&&`, `||`, `?:`, `let mut`)
 *        - Exact WebAssembly `i64.div_s` / JS `BigInt` truncation-toward-zero division & remainder
 *        - Reachable division-by-zero & `I64_MIN / -1` trap-freedom obligations
 *        - Reachable signed 64-bit (`[-2^63, 2^63 - 1]`) arithmetic overflow-freedom obligations
 *        - Path-exhaustiveness (`every reachable path under preconditions returns`)
 *        - Precondition non-vacuity (`preconditions /\ i64_bounds` must be satisfiable, never contradictory)
 *        - Full normative postcondition & output-entity/domain invariant conformance against `retExpr`
 *   4. Computes deterministic compiler/prover code identity and cryptographic evidence bindings.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SMTLIB_I64_MAX,
  SMTLIB_I64_MIN,
  createSmtTranslationContext,
  smtInt,
  translateIslExprToSmt,
} from './smtlib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

function sha256Hex(input) {
  return createHash('sha256').update(input).digest('hex');
}

let cachedCompilerIdentity = null;

/**
 * Computes a deterministic cryptographic identity over the compiler, IR, and SMT prover modules.
 */
export function getProverCompilerIdentity() {
  if (cachedCompilerIdentity) return cachedCompilerIdentity;
  const filesToHash = [
    ['core/index.mjs', resolve(HERE, '../core/index.mjs')],
    ['core/graph.mjs', resolve(HERE, '../core/graph.mjs')],
    ['kernel/ir.mjs', resolve(HERE, '../kernel/ir.mjs')],
    ['codegen-wasm/index.mjs', resolve(HERE, '../codegen-wasm/index.mjs')],
    ['prover-smt/smtlib.mjs', resolve(HERE, './smtlib.mjs')],
    ['prover-smt/solvers.mjs', resolve(HERE, './solvers.mjs')],
    ['prover-smt/ir-obligations.mjs', resolve(HERE, './ir-obligations.mjs')],
  ];
  const componentDigests = {};
  for (const [label, absPath] of filesToHash) {
    componentDigests[label] = sha256Hex(readFileSync(absPath));
  }
  const fingerprint = sha256Hex(JSON.stringify(componentDigests));
  cachedCompilerIdentity = Object.freeze({
    id: `islx-prover-smt/2.0.0+${fingerprint.slice(0, 16)}`,
    version: '2.0.0',
    fingerprintSha256: fingerprint,
    components: Object.freeze(componentDigests),
  });
  return cachedCompilerIdentity;
}

function sanitizeSym(name) {
  const cleaned = String(name || 'v').replace(/[^A-Za-z0-9_]/g, '_');
  return /^[0-9]/.test(cleaned) ? `v_${cleaned}` : cleaned;
}

export function canonicalBehaviorFnKey(name) {
  return String(name || '')
    .replace(/[^A-Za-z0-9]/g, '')
    .toLowerCase();
}

function smtAnd(a, b) {
  if (a === 'false' || b === 'false') return 'false';
  if (a === 'true') return b;
  if (b === 'true') return a;
  if (a === b) return a;
  return `(and ${a} ${b})`;
}

function smtConj(exprs) {
  const parts = exprs.filter((e) => e !== 'true');
  if (parts.length === 0) return 'true';
  return parts.length === 1 ? parts[0] : `(and ${parts.join(' ')})`;
}

function smtOr(a, b) {
  if (a === 'true' || b === 'true') return 'true';
  if (a === 'false') return b;
  if (b === 'false') return a;
  if (a === b) return a;
  return `(or ${a} ${b})`;
}

function smtNot(a) {
  if (a === 'true') return 'false';
  if (a === 'false') return 'true';
  return `(not ${a})`;
}

function smtImplies(a, b) {
  if (a === 'false' || b === 'true') return 'true';
  if (a === 'true') return b;
  return `(=> ${a} ${b})`;
}

function smtIte(cond, thenExpr, elseExpr) {
  if (cond === 'true') return thenExpr;
  if (cond === 'false') return elseExpr;
  if (thenExpr === elseExpr) return thenExpr;
  return `(ite ${cond} ${thenExpr} ${elseExpr})`;
}

// Values longer than this are bound to a fresh SMT constant when assigned, so terms stay linear in program length.
const DEFINE_ABOVE_CHARS = 120;
// More runtime safety checks than this are grouped by (kind, title); small counts stay separate for fast QF_NIA proofs.
const SIDE_CHECKS_BEFORE_MERGE = 8;
const isAtomicSmt = (e) => /^(?:[A-Za-z_][\w.$]*|-?\d+|\(- \d+\))$/.test(e);
const DEF_OR_RET_RE = /__(?:def|ret)_\d+\b/g;

function parseSmtIntConst(expr) {
  const s = String(expr || '').trim();
  if (/^-?\d+$/.test(s)) return BigInt(s);
  const m = s.match(/^\(-\s*(\d+)\)$/);
  return m ? -BigInt(m[1]) : null;
}

function isNumericConstantSmt(expr) {
  return parseSmtIntConst(expr) !== null;
}

function edivBigInt(a, k) {
  return a >= 0n ? a / k : -((-a + k - 1n) / k);
}

/**
 * Sound interval analysis over mathematical SMT-LIB `Int` (unbounded ℤ) derived strictly from
 * i64 parameter bounds, top-level conjunctive preconditions, and exact ℤ semantics of each operator.
 */
function inferIntInterval(expr, bounds) {
  if (!bounds) return [null, null];
  const s = String(expr || '').trim();
  const c = parseSmtIntConst(s);
  if (c !== null) return [c, c];
  if (/^[A-Za-z_][\w.$]*$/.test(s)) return bounds.get(s) || [null, null];
  if (!s.startsWith('(') || !s.endsWith(')')) return [null, null];
  const parts = splitTopLevelSexprList(s.slice(1, -1).trim());
  if (parts.length === 0) return [null, null];
  const head = parts[0];

  if (head === '+' && parts.length === 3) {
    const [la, ha] = inferIntInterval(parts[1], bounds);
    const [lb, hb] = inferIntInterval(parts[2], bounds);
    return [la !== null && lb !== null ? la + lb : null, ha !== null && hb !== null ? ha + hb : null];
  }
  if (head === '-' && parts.length === 2) {
    const [la, ha] = inferIntInterval(parts[1], bounds);
    return [ha !== null ? -ha : null, la !== null ? -la : null];
  }
  if (head === '-' && parts.length === 3) {
    const [la, ha] = inferIntInterval(parts[1], bounds);
    const [lb, hb] = inferIntInterval(parts[2], bounds);
    return [la !== null && hb !== null ? la - hb : null, ha !== null && lb !== null ? ha - lb : null];
  }
  if (head === '*' && parts.length === 3) {
    const [la, ha] = inferIntInterval(parts[1], bounds);
    const [lb, hb] = inferIntInterval(parts[2], bounds);
    if (la !== null && ha !== null && lb !== null && hb !== null) {
      const p = [la * lb, la * hb, ha * lb, ha * hb];
      return [
        p.reduce((m, v) => (v < m ? v : m)),
        p.reduce((m, v) => (v > m ? v : m)),
      ];
    }
    if (lb !== null && lb === hb) {
      if (lb === 0n) return [0n, 0n];
      if (lb > 0n) return [la !== null ? la * lb : null, ha !== null ? ha * lb : null];
      return [ha !== null ? ha * lb : null, la !== null ? la * lb : null];
    }
    if (la !== null && la === ha) {
      if (la === 0n) return [0n, 0n];
      if (la > 0n) return [lb !== null ? lb * la : null, hb !== null ? hb * la : null];
      return [hb !== null ? hb * la : null, lb !== null ? lb * la : null];
    }
    return [null, null];
  }
  if (head === 'div' && parts.length === 3) {
    const k = parseSmtIntConst(parts[2]);
    const [la, ha] = inferIntInterval(parts[1], bounds);
    if (k !== null && k > 0n) {
      return [la !== null ? edivBigInt(la, k) : null, ha !== null ? edivBigInt(ha, k) : null];
    }
    const [lb] = inferIntInterval(parts[2], bounds);
    if (la !== null && la >= 0n && lb !== null && lb >= 1n) {
      return [0n, ha !== null ? edivBigInt(ha, lb) : null];
    }
    return [null, null];
  }
  if (head === 'mod' && parts.length === 3) {
    const k = parseSmtIntConst(parts[2]);
    if (k !== null && k !== 0n) {
      const ak = k < 0n ? -k : k;
      return [0n, ak - 1n];
    }
    return [null, null];
  }
  if (head === 'ite' && parts.length === 4) {
    const cond = parts[1];
    const tExpr = parts[2];
    const eExpr = parts[3];
    if (cond.startsWith('(') && cond.endsWith(')')) {
      const cp = splitTopLevelSexprList(cond.slice(1, -1).trim());
      if (cp.length === 3) {
        const [cop, cl, cr] = cp;
        const kr = parseSmtIntConst(cr);
        if (kr !== null && tExpr === cr && eExpr === cl) {
          const [lx, hx] = inferIntInterval(cl, bounds);
          if (cop === '<' || cop === '<=') {
            return [lx !== null ? (lx > kr ? lx : kr) : kr, hx !== null ? (hx > kr ? hx : kr) : null];
          }
          if (cop === '>' || cop === '>=') {
            return [lx !== null ? (lx < kr ? lx : kr) : null, hx !== null ? (hx < kr ? hx : kr) : kr];
          }
        }
        if (kr !== null && tExpr === cl && eExpr === cr) {
          const [lx, hx] = inferIntInterval(cl, bounds);
          if (cop === '>' || cop === '>=') {
            return [lx !== null ? (lx > kr ? lx : kr) : kr, hx !== null ? (hx > kr ? hx : kr) : null];
          }
          if (cop === '<' || cop === '<=') {
            return [lx !== null ? (lx < kr ? lx : kr) : null, hx !== null ? (hx < kr ? hx : kr) : kr];
          }
        }
      }
    }
    const [lt, ht] = inferIntInterval(tExpr, bounds);
    const [le, he] = inferIntInterval(eExpr, bounds);
    return [
      lt !== null && le !== null ? (lt < le ? lt : le) : null,
      ht !== null && he !== null ? (ht > he ? ht : he) : null,
    ];
  }
  return [null, null];
}

function tightenIntBoundsFromPre(smtBoolExpr, bounds) {
  const s = String(smtBoolExpr || '').trim();
  if (!s || s === 'true' || s === 'false') return;
  if (s.startsWith('(and ') && s.endsWith(')')) {
    for (const part of splitTopLevelSexprList(s.slice(5, -1).trim())) {
      tightenIntBoundsFromPre(part, bounds);
    }
    return;
  }
  if (!s.startsWith('(') || !s.endsWith(')')) return;
  const parts = splitTopLevelSexprList(s.slice(1, -1).trim());
  if (parts.length !== 3) return;
  const [op, l, r] = parts;
  const apply = (sym, rel, k) => {
    if (!bounds.has(sym)) return;
    let [lo, hi] = bounds.get(sym);
    if (rel === '>=' && (lo === null || k > lo)) lo = k;
    else if (rel === '>' && (lo === null || k + 1n > lo)) lo = k + 1n;
    else if (rel === '<=' && (hi === null || k < hi)) hi = k;
    else if (rel === '<' && (hi === null || k - 1n < hi)) hi = k - 1n;
    else if (rel === '=') {
      if (lo === null || k > lo) lo = k;
      if (hi === null || k < hi) hi = k;
    }
    bounds.set(sym, [lo, hi]);
  };
  const kr = parseSmtIntConst(r);
  if (kr !== null && bounds.has(l)) apply(l, op, kr);
  const kl = parseSmtIntConst(l);
  if (kl !== null && bounds.has(r)) {
    const flip = { '<': '>', '<=': '>=', '>': '<', '>=': '<=', '=': '=' }[op];
    if (flip) apply(r, flip, kl);
  }
}

function collectConjunctiveSmtFacts(smtBoolExpr, outSet) {
  const s = String(smtBoolExpr || '').trim();
  if (!s || s === 'true' || s === 'false') return;
  if (s.startsWith('(and ') && s.endsWith(')')) {
    for (const part of splitTopLevelSexprList(s.slice(5, -1).trim())) {
      collectConjunctiveSmtFacts(part, outSet);
    }
    return;
  }
  outSet.add(s);
}

function replaceSmtSymbols(expr, symMap) {
  return String(expr || '').replace(/\b[A-Za-z_][\w.$]*\b/g, (tok) => (symMap.has(tok) ? symMap.get(tok) : tok));
}

function isPreStaticallySatisfied(smtBoolExpr, argBounds, symToArg, knownPreFacts) {
  const s = String(smtBoolExpr || '').trim();
  if (s === 'true') return true;
  if (!s || s === 'false') return false;
  if (s.startsWith('(and ') && s.endsWith(')')) {
    return splitTopLevelSexprList(s.slice(5, -1).trim()).every((part) =>
      isPreStaticallySatisfied(part, argBounds, symToArg, knownPreFacts),
    );
  }
  const instantiated = replaceSmtSymbols(s, symToArg);
  if (knownPreFacts?.has(instantiated)) return true;
  if (!s.startsWith('(') || !s.endsWith(')')) return false;
  const parts = splitTopLevelSexprList(s.slice(1, -1).trim());
  if (parts.length !== 3) return false;
  const [op, l, r] = parts;
  if (knownPreFacts && (op === '<=' || op === '>=')) {
    const strictOp = op === '<=' ? '<' : '>';
    const instL = replaceSmtSymbols(l, symToArg);
    const instR = replaceSmtSymbols(r, symToArg);
    if (knownPreFacts.has(`(${strictOp} ${instL} ${instR})`)) return true;
  }
  const [loL, hiL] = inferIntInterval(l, argBounds);
  const [loR, hiR] = inferIntInterval(r, argBounds);
  if (loL === null || hiL === null || loR === null || hiR === null) return false;
  if (op === '>=') return loL >= hiR;
  if (op === '>') return loL > hiR;
  if (op === '<=') return hiL <= loR;
  if (op === '<') return hiL < loR;
  if (op === '=') return loL === hiR && hiL === loR;
  return false;
}

function propagateSealedCallBounds(seal, args, retName, state) {
  if (!state?.bounds) return;
  const i64Min = BigInt(SMTLIB_I64_MIN);
  const i64Max = BigInt(SMTLIB_I64_MAX);
  const argBounds = new Map();
  const symToArg = new Map();
  for (let i = 0; i < seal.inputSyms.length; i += 1) {
    const [loA, hiA] = inferIntInterval(args[i], state.bounds);
    if (loA === null || hiA === null || loA < i64Min || hiA > i64Max) return;
    argBounds.set(seal.inputSyms[i], [loA, hiA]);
    symToArg.set(seal.inputSyms[i], args[i]);
  }
  if (!seal.pre.every((q) => isPreStaticallySatisfied(q.expr, argBounds, symToArg, state.knownPreFacts))) {
    return;
  }
  const localBounds = new Map([...argBounds, [retName, [i64Min, i64Max]]]);
  for (const q of seal.post) {
    const rvMap = new Map(q.resultVars.map((v) => [v, retName]));
    tightenIntBoundsFromPre(replaceSmtSymbols(q.expr, rvMap), localBounds);
  }
  const [loR, hiR] = localBounds.get(retName);
  state.bounds.set(retName, [loR, hiR]);
  if (loR !== null && loR >= 0n && state.preNonNegSyms) {
    state.preNonNegSyms.add(retName);
  }
}

function inferMonotoneBase(expr, bounds, monoMap, dir) {
  const s = String(expr || '').trim();
  if (/^[A-Za-z_][\w.$]*$/.test(s)) return monoMap.get(s) || s;
  if (!s.startsWith('(') || !s.endsWith(')')) return null;
  const parts = splitTopLevelSexprList(s.slice(1, -1).trim());
  if (parts[0] === '+' && parts.length === 3) {
    const [l1, h1] = inferIntInterval(parts[1], bounds);
    const [l2, h2] = inferIntInterval(parts[2], bounds);
    if (dir === 'ge') {
      if (l2 !== null && l2 >= 0n) return inferMonotoneBase(parts[1], bounds, monoMap, dir);
      if (l1 !== null && l1 >= 0n) return inferMonotoneBase(parts[2], bounds, monoMap, dir);
    } else {
      if (h2 !== null && h2 <= 0n) return inferMonotoneBase(parts[1], bounds, monoMap, dir);
      if (h1 !== null && h1 <= 0n) return inferMonotoneBase(parts[2], bounds, monoMap, dir);
    }
  }
  if (parts[0] === '-' && parts.length === 3) {
    const [l2, h2] = inferIntInterval(parts[2], bounds);
    if (dir === 'ge' && h2 !== null && h2 <= 0n) return inferMonotoneBase(parts[1], bounds, monoMap, dir);
    if (dir === 'le' && l2 !== null && l2 >= 0n) return inferMonotoneBase(parts[1], bounds, monoMap, dir);
  }
  if (parts[0] === 'ite' && parts.length === 4) {
    const bt = inferMonotoneBase(parts[2], bounds, monoMap, dir);
    const be = inferMonotoneBase(parts[3], bounds, monoMap, dir);
    if (bt && bt === be) return bt;
  }
  return null;
}

function deriveTautologicalIteBound(name, expr) {
  const top = parseTopIte(expr);
  if (!top) return null;
  const { thenBranch: t, elseBranch: e } = top;
  for (const [inc, base] of [[t, e], [e, t]]) {
    if (isAtomicSmt(base) && inc.startsWith('(+ ') && inc.endsWith(')')) {
      const p = splitTopLevelSexprList(inc.slice(3, -1).trim());
      if (p.length === 2 && p[0] === base) {
        const k = parseSmtIntConst(p[1]);
        if (k !== null && k >= 0n) {
          return `(and (>= ${name} ${base}) (<= ${name} (+ ${base} ${smtInt(k)})))`;
        }
      }
    }
  }
  return null;
}

function deriveEuclideanDivBound(name, expr, bounds) {
  const s = String(expr || '').trim();
  if (!s.startsWith('(div ') || !s.endsWith(')')) return null;
  const parts = splitTopLevelSexprList(s.slice(1, -1).trim());
  if (parts.length !== 3 || parts[0] !== 'div') return null;
  const [, dividend, divisor] = parts;
  const k = parseSmtIntConst(divisor);
  const [lb] = bounds ? inferIntInterval(divisor, bounds) : [null];
  if ((k !== null && k >= 1n) || (lb !== null && lb >= 1n)) {
    return `(and (<= (* ${name} ${divisor}) ${dividend}) (< (- ${dividend} (* ${name} ${divisor})) ${divisor}))`;
  }
  return null;
}

/**
 * Binds `value` to a fresh constant `__def_<n>` and records `(= __def_<n> value)` in `state.defs`.
 * Each obligation includes only the transitive closure of definitions referenced by its goal, plus
 * linear bounds implied by the definition so CDCL(LIA) need not branch across unrolled `ite` chains.
 */
function defineSmtValue(state, value) {
  if (!state.defs || isAtomicSmt(value.expr)) return value;
  const name = `__def_${state.defs.length}`;
  let boundExpr = null;
  if (value.sort === 'Int' && state.bounds) {
    const [lo, hi] = inferIntInterval(value.expr, state.bounds);
    if (lo !== null || hi !== null) {
      state.bounds.set(name, [lo, hi]);
      if (lo !== null && lo >= 0n && state.preNonNegSyms) {
        state.preNonNegSyms.add(name);
      }
    }
    const maxUsefulBound = BigInt(SMTLIB_I64_MAX) * 1000n;
    const minUsefulBound = BigInt(SMTLIB_I64_MIN) * 1000n;
    const loUseful = lo !== null && lo >= minUsefulBound && lo <= maxUsefulBound;
    const hiUseful = hi !== null && hi >= minUsefulBound && hi <= maxUsefulBound;
    const clauses = [];
    if (loUseful && hiUseful && lo <= hi) {
      clauses.push(`(>= ${name} ${smtInt(lo)})`, `(<= ${name} ${smtInt(hi)})`);
    } else if (loUseful) {
      clauses.push(`(>= ${name} ${smtInt(lo)})`);
    } else if (hiUseful) {
      clauses.push(`(<= ${name} ${smtInt(hi)})`);
    }
    if (state.geMap) {
      const geBase = inferMonotoneBase(value.expr, state.bounds, state.geMap, 'ge');
      if (geBase && geBase !== name) {
        state.geMap.set(name, geBase);
        clauses.push(`(>= ${name} ${geBase})`);
      }
    }
    if (state.leMap) {
      const leBase = inferMonotoneBase(value.expr, state.bounds, state.leMap, 'le');
      if (leBase && leBase !== name) {
        state.leMap.set(name, leBase);
        clauses.push(`(<= ${name} ${leBase})`);
      }
    }
    const divBound = deriveEuclideanDivBound(name, value.expr, state.bounds);
    if (divBound) clauses.push(divBound);
    const stepBound = deriveTautologicalIteBound(name, value.expr);
    if (stepBound) clauses.push(stepBound);
    if (clauses.length > 0) {
      boundExpr = clauses.length === 1 ? clauses[0] : `(and ${clauses.join(' ')})`;
    }
  }
  state.defs.push({ name, sort: value.sort, expr: value.expr, boundExpr });
  if (dependsOnSeal(state, value.expr)) state.taint.add(name);
  return { sort: value.sort, expr: name };
}

function sliceReachableDefs(defs, goalExpr) {
  if (!defs || defs.length === 0) return [];
  const needed = new Set(String(goalExpr || '').match(DEF_OR_RET_RE) || []);
  if (needed.size === 0) return [];
  for (let i = defs.length - 1; i >= 0; i -= 1) {
    const d = defs[i];
    if (!needed.has(d.name)) continue;
    for (const src of [d.expr, d.boundExpr, d.assume]) {
      if (src) {
        for (const ref of String(src).match(DEF_OR_RET_RE) || []) needed.add(ref);
      }
    }
  }
  return defs.filter((d) => needed.has(d.name));
}

/** Does `expr` depend on a result known only through a stored capability's postconditions (`__ret_<n>`)? */
function dependsOnSeal(state, expr) {
  if (!state.taint) return false;
  if (/__ret_\d+/.test(expr)) return true;
  for (const m of String(expr).matchAll(/__def_\d+/g)) if (state.taint.has(m[0])) return true;
  return false;
}

function parseTopIte(expr) {
  const s = String(expr || '').trim();
  if (!s.startsWith('(ite ') || !s.endsWith(')')) return null;
  const parts = splitTopLevelSexprList(s.slice(5, -1).trim());
  if (parts.length !== 3) return null;
  return { cond: parts[0], thenBranch: parts[1], elseBranch: parts[2] };
}

function smtLinearAddSub(op, lExpr, rExpr) {
  if (op === '+' && rExpr === '0') return lExpr;
  if (op === '+' && lExpr === '0') return rExpr;
  if (op === '-' && rExpr === '0') return lExpr;
  const rIte = parseTopIte(rExpr);
  if (rIte) {
    return smtIte(
      rIte.cond,
      smtLinearAddSub(op, lExpr, rIte.thenBranch),
      smtLinearAddSub(op, lExpr, rIte.elseBranch),
    );
  }
  const lIte = parseTopIte(lExpr);
  if (lIte) {
    return smtIte(
      lIte.cond,
      smtLinearAddSub(op, lIte.thenBranch, rExpr),
      smtLinearAddSub(op, lIte.elseBranch, rExpr),
    );
  }
  return `(${op} ${lExpr} ${rExpr})`;
}

function collectIteLeaves(expr, guard = 'true', out = []) {
  const top = parseTopIte(expr);
  if (top) {
    collectIteLeaves(top.thenBranch, smtAnd(guard, top.cond), out);
    collectIteLeaves(top.elseBranch, smtAnd(guard, smtNot(top.cond)), out);
    return out;
  }
  out.push({ guard, leafExpr: expr });
  return out;
}

function substituteSmtSymbol(smtExpr, symMap) {
  let res = smtExpr;
  for (const [sym, repl] of symMap.entries()) {
    const escaped = sym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    res = res.replace(new RegExp(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`, 'g'), repl);
  }
  return res;
}

/**
 * Signed integer division truncating toward zero (matches WebAssembly `i64.div_s` and JS `BigInt` `/`).
 * Expressed via SMT-LIB 2.6 Euclidean `(div x y)` and `(mod x y)` (`0 <= mod(x,y) < |y|`) so
 * non-negative dividends collapse directly to `(div x y)` for fast QF_NIA congruence in Z3 and cvc5!
 */
export function smtTruncDiv(x, y) {
  if (/^[1-9]\d*$/.test(y)) {
    return `(ite (>= ${x} 0) (div ${x} ${y}) (- (div (- ${x}) ${y})))`;
  }
  return `(ite (>= ${x} 0) (ite (> ${y} 0) (div ${x} ${y}) (- (div ${x} (- ${y})))) (ite (> ${y} 0) (- (div (- ${x}) ${y})) (div (- ${x}) (- ${y}))))`;
}

/**
 * Signed integer remainder matching truncation-toward-zero (`x - truncDiv(x, y) * y`, Wasm `i64.rem_s`).
 */
export function smtTruncRem(x, y) {
  return `(- ${x} (* ${smtTruncDiv(x, y)} ${y}))`;
}

const I64_RANGE = [SMTLIB_I64_MIN, SMTLIB_I64_MAX];
/** The integers a JavaScript number holds exactly. */
const SAFE_RANGE = [String(Number.MIN_SAFE_INTEGER), String(Number.MAX_SAFE_INTEGER)];

function smtInRange(intExpr, [min, max]) {
  return `(and (>= ${intExpr} ${smtInt(min)}) (<= ${intExpr} ${smtInt(max)}))`;
}
const smtInI64Bounds = (intExpr) => smtInRange(intExpr, I64_RANGE);

function toIntVal(val) {
  if (val.sort === 'Int') return val;
  return { sort: 'Int', expr: `(ite ${val.expr} 1 0)` };
}

function toBoolVal(val) {
  if (val.sort === 'Bool') return val;
  return { sort: 'Bool', expr: `(not (= ${val.expr} 0))` };
}

function extractNonNegativeSmtAtoms(smtBoolExpr, outSet = new Set()) {
  const s = String(smtBoolExpr || '').trim();
  if (!s || s === 'true' || s === 'false') return outSet;
  // Match simple bounds: `(>= x 0)`, `(> x 0)`, `(not (< x 0))`, `(not (<= x 0))`
  let m = s.match(/^\(>=\s+([A-Za-z_][A-Za-z0-9_]*)\s+(\d+)\)$/);
  if (m) {
    outSet.add(m[1]);
    return outSet;
  }
  m = s.match(/^\(>\s+([A-Za-z_][A-Za-z0-9_]*)\s+(?:\d+|\(-\s*0\))\)$/);
  if (m) {
    outSet.add(m[1]);
    return outSet;
  }
  m = s.match(/^\(not\s+\((?:<|<=)\s+([A-Za-z_][A-Za-z0-9_]*)\s+0\)\)$/);
  if (m) {
    outSet.add(m[1]);
    return outSet;
  }
  // De Morgan: `(not (or A B))` => `(not A)` and `(not B)`
  if (s.startsWith('(not (or ') && s.endsWith('))')) {
    const inner = s.slice('(not (or '.length, -2).trim();
    for (const part of splitTopLevelSexprList(inner)) {
      extractNonNegativeSmtAtoms(`(not ${part})`, outSet);
    }
    return outSet;
  }
  if (s.startsWith('(and ') && s.endsWith(')')) {
    const inner = s.slice('(and '.length, -1).trim();
    for (const part of splitTopLevelSexprList(inner)) {
      extractNonNegativeSmtAtoms(part, outSet);
    }
  }
  return outSet;
}

function splitTopLevelSexprList(str) {
  const items = [];
  let depth = 0;
  let start = -1;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (ch === '(') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        items.push(str.slice(start, i + 1));
        start = -1;
      }
    } else if (depth === 0 && !/\s/.test(ch)) {
      let j = i;
      while (j < str.length && !/\s/.test(str[j]) && str[j] !== '(' && str[j] !== ')') j += 1;
      items.push(str.slice(i, j));
      i = j - 1;
    }
  }
  return items;
}

function isProvablyNonNegativeSmtInt(smtIntExpr, nonNegSyms) {
  const s = String(smtIntExpr || '').trim();
  if (/^\d+$/.test(s)) return true;
  if (nonNegSyms.has(s)) return true;
  if (s.startsWith('(ite ') && s.endsWith(')')) {
    const parts = splitTopLevelSexprList(s.slice(5, -1).trim());
    return parts.length === 3 && parts.slice(1).every((branch) => isProvablyNonNegativeSmtInt(branch, nonNegSyms));
  }
  if ((s.startsWith('(+ ') || s.startsWith('(* ')) && s.endsWith(')')) {
    const parts = splitTopLevelSexprList(s.slice(3, -1).trim());
    return parts.length > 0 && parts.every((p) => isProvablyNonNegativeSmtInt(p, nonNegSyms));
  }
  return false;
}

function flattenIslAndClauses(ast) {
  if (!ast || typeof ast !== 'object') return [];
  if ((ast.kind === 'BinaryExpr' || ast.kind === 'LogicalExpr') && (ast.operator === 'and' || ast.operator === '&&')) {
    return [...flattenIslAndClauses(ast.left), ...flattenIslAndClauses(ast.right)];
  }
  return [ast];
}

function isNumericConstantIrExpr(expr) {
  if (!expr || typeof expr !== 'object') return false;
  if (expr.kind === 'Literal' && (expr.literalType === 'number' || expr.literalType === 'bigint')) {
    return true;
  }
  if (expr.kind === 'UnaryExpr' && expr.op === '-') {
    return isNumericConstantIrExpr(expr.argument);
  }
  return false;
}

function buildSmtScript({ id, domain, behavior, title, description, logic, declarations, assumptions, goal, checkSatisfiable = false }) {
  const lines = [
    `; SkimpCode Implementation-Level SMT-LIB 2.6 Obligation: ${id}`,
    `; Domain: ${domain}${behavior ? ` :: ${behavior}` : ''}`,
    `; Title: ${title}`,
    `(set-logic ${logic})`,
    '(set-option :produce-models true)',
    '',
  ];
  for (const decl of declarations) {
    lines.push(`(declare-const ${decl.name} ${decl.sort})`);
  }
  lines.push('');
  for (const a of assumptions) {
    if (a.comment) lines.push(`; ${a.comment}`);
    lines.push(`(assert ${a.expr})`);
  }
  lines.push('');
  if (checkSatisfiable) {
    lines.push('; Precondition non-vacuity probe: SAT required so preconditions are non-contradictory');
    lines.push(`(assert ${goal})`);
  } else {
    lines.push(`; Negation of implementation obligation (${title}) — UNSAT proves ∀ inputs`);
    lines.push(`(assert (not ${goal}))`);
  }
  lines.push('(check-sat)');
  lines.push('(get-model)');
  const smt2 = `${lines.join('\n')}\n`;
  return {
    id,
    domain,
    behavior,
    title,
    description,
    logic,
    obligationKind: checkSatisfiable ? 'precondition-non-vacuity' : 'implementation-conformance',
    expectSat: checkSatisfiable,
    smt2,
    smt2Sha256: sha256Hex(smt2),
  };
}

function collectEntityTypeInfo(canonicalGraph) {
  const intFields = new Set(['value']);
  const boolFields = new Set();
  const stringFields = new Set();
  const entityTypes = {};

  for (const entity of canonicalGraph?.semantic?.entities || []) {
    const fields = {};
    for (const f of entity.fields || []) {
      const t = String(f.type || '').replace(/\?$/, '');
      fields[f.name] = t;
      if (t === 'Int' || t === 'Decimal' || t === 'Float') intFields.add(f.name);
      else if (t === 'Boolean' || t === 'Bool') boolFields.add(f.name);
      else if (t === 'String') stringFields.add(f.name);
    }
    entityTypes[entity.name] = fields;
  }

  for (const beh of canonicalGraph?.semantic?.behaviors || []) {
    for (const f of beh.inputs || beh.input || []) {
      const t = String(f.type || '').replace(/\?$/, '');
      if (t === 'Int' || t === 'Decimal' || t === 'Float') intFields.add(f.name);
      else if (t === 'Boolean' || t === 'Bool') boolFields.add(f.name);
      else if (t === 'String') stringFields.add(f.name);
    }
  }

  return { entityTypes, intFields, boolFields, stringFields };
}

/**
 * Symbolically evaluates a loop-free, recursion-free `ProgramIR` function into an exact
 * SMT-LIB 2.6 return expression and path-guarded runtime safety side-obligations.
 */
function symbolicallyEvaluateIrFunction(fnDecl, argMap, fnTable, callStack, state) {
  if (callStack.has(fnDecl.name)) {
    return {
      ok: false,
      code: 'RECURSION_UNSUPPORTED',
      reason: `Recursive call to '${fnDecl.name}' is outside the decidable loop/recursion-free SMT subset.`,
    };
  }
  const nextStack = new Set(callStack);
  nextStack.add(fnDecl.name);

  function evalExpr(expr, env, guardPc) {
    if (!expr || typeof expr !== 'object') {
      return { ok: false, code: 'INVALID_IR_EXPR', reason: 'Malformed IR expression node.' };
    }

    switch (expr.kind) {
      case 'Literal': {
        if (expr.literalType === 'bigint' || expr.literalType === 'number') {
          const rawStr = typeof expr.value === 'bigint' ? expr.value.toString(10) : String(expr.value);
          if (!/^-?\d+$/.test(rawStr)) {
            return {
              ok: false,
              code: 'NON_INTEGER_LITERAL_UNSUPPORTED',
              reason: `Non-integer numeric literal '${rawStr}' in '${fnDecl.name}' is unsupported in exact i64 SMT proof.`,
            };
          }
          const bi = BigInt(rawStr);
          if (bi < BigInt(state.range[0]) || bi > BigInt(state.range[1])) {
            return {
              ok: false,
              code: 'LITERAL_OUT_OF_I64_RANGE',
              reason: `Integer literal '${rawStr}' overflows signed 64-bit i64 range.`,
            };
          }
          return { ok: true, value: { sort: 'Int', expr: smtInt(bi) } };
        }
        if (expr.literalType === 'boolean') {
          return { ok: true, value: { sort: 'Bool', expr: expr.value ? 'true' : 'false' } };
        }
        return {
          ok: false,
          code: 'NON_SCALAR_LITERAL_UNSUPPORTED',
          reason: `Literal type '${expr.literalType}' in '${fnDecl.name}' is outside scalar i64/Bool SMT subset.`,
        };
      }

      case 'Identifier': {
        if (expr.name === 'true') return { ok: true, value: { sort: 'Bool', expr: 'true' } };
        if (expr.name === 'false') return { ok: true, value: { sort: 'Bool', expr: 'false' } };
        if (!env.has(expr.name)) {
          return {
            ok: false,
            code: 'UNBOUND_IR_IDENTIFIER',
            reason: `Identifier '${expr.name}' in '${fnDecl.name}' is unbound or references unsupported module state.`,
          };
        }
        return { ok: true, value: env.get(expr.name) };
      }

      case 'UnaryExpr': {
        const inner = evalExpr(expr.argument, env, guardPc);
        if (!inner.ok) return inner;
        if (expr.op === '!' || expr.op === 'not') {
          const b = toBoolVal(inner.value);
          return { ok: true, value: { sort: 'Bool', expr: smtNot(b.expr) } };
        }
        if (expr.op === '-') {
          const x = toIntVal(inner.value);
          const negExpr = `(- ${x.expr})`;
          state.sideChecks.push({
            kind: 'i64_bounds',
            guard: guardPc,
            goal: smtInRange(negExpr, state.range),
            title: `${fnDecl.name}: unary negation i64 overflow safety`,
          });
          return { ok: true, value: { sort: 'Int', expr: negExpr } };
        }
        if (expr.op === '+') {
          return { ok: true, value: toIntVal(inner.value) };
        }
        return {
          ok: false,
          code: 'UNSUPPORTED_UNARY_OP',
          reason: `Unary operator '${expr.op}' in '${fnDecl.name}' is outside decidable SMT subset.`,
        };
      }

      case 'BinaryExpr': {
        const op = expr.op;
        if (op === '&&' || op === 'and') {
          const l = evalExpr(expr.left, env, guardPc);
          if (!l.ok) return l;
          const lb = toBoolVal(l.value);
          const r = evalExpr(expr.right, env, smtAnd(guardPc, lb.expr));
          if (!r.ok) return r;
          const rb = toBoolVal(r.value);
          return { ok: true, value: { sort: 'Bool', expr: smtAnd(lb.expr, rb.expr) } };
        }
        if (op === '||' || op === 'or') {
          const l = evalExpr(expr.left, env, guardPc);
          if (!l.ok) return l;
          const lb = toBoolVal(l.value);
          const r = evalExpr(expr.right, env, smtAnd(guardPc, smtNot(lb.expr)));
          if (!r.ok) return r;
          const rb = toBoolVal(r.value);
          return { ok: true, value: { sort: 'Bool', expr: smtOr(lb.expr, rb.expr) } };
        }

        const l = evalExpr(expr.left, env, guardPc);
        if (!l.ok) return l;
        const r = evalExpr(expr.right, env, guardPc);
        if (!r.ok) return r;

        if (op === '+' || op === '-' || op === '*') {
          const li = toIntVal(l.value);
          const ri = toIntVal(r.value);
          if (op === '*' && !isNumericConstantSmt(li.expr) && !isNumericConstantSmt(ri.expr)) {
            state.usesNonLinear = true;
          }
          const raw = `(${op} ${li.expr} ${ri.expr})`;
          state.sideChecks.push({
            kind: 'i64_bounds',
            guard: guardPc,
            goal: smtInRange(raw, state.range),
            title: `${fnDecl.name}: binary '${op}' signed 64-bit i64 overflow safety`,
          });
          const normExpr = op === '+' || op === '-' ? smtLinearAddSub(op, li.expr, ri.expr) : raw;
          return { ok: true, value: { sort: 'Int', expr: normExpr } };
        }

        if (op === '/' || op === '%') {
          const li = toIntVal(l.value);
          const ri = toIntVal(r.value);
          if (!isNumericConstantSmt(ri.expr)) {
            state.usesNonLinear = true;
          }
          state.sideChecks.push({
            kind: 'div_safety',
            guard: guardPc,
            goal: `(and (not (= ${ri.expr} 0)) (not (and (= ${li.expr} ${smtInt(SMTLIB_I64_MIN)}) (= ${ri.expr} (- 1)))))`,
            title: `${fnDecl.name}: '${op}' non-zero divisor and i64_min/-1 trap safety`,
          });
          const nonNegSyms = extractNonNegativeSmtAtoms(guardPc, new Set(state.preNonNegSyms || []));
          const [loLi] = inferIntInterval(li.expr, state.bounds);
          const [loRi] = inferIntInterval(ri.expr, state.bounds);
          const dividendKnownNonNeg = (loLi !== null && loLi >= 0n) || isProvablyNonNegativeSmtInt(li.expr, nonNegSyms);
          const divisorPosConst = /^[1-9]\d*$/.test(ri.expr);
          const divisorKnownPos = divisorPosConst || (loRi !== null && loRi >= 1n);
          if (dividendKnownNonNeg && divisorKnownPos) {
            // Name only large quotients (unrolled loops): a short `div` stays inline, where cvc5 handles
            // QF_NIA far better than a fresh constant bound by an equation.
            const qRaw = { sort: 'Int', expr: `(div ${li.expr} ${ri.expr})` };
            const qVal = qRaw.expr.length > DEFINE_ABOVE_CHARS ? defineSmtValue(state, qRaw) : qRaw;
            if (op === '/') {
              return { ok: true, value: qVal };
            }
            const remExpr =
              !state.usesNonLinear && divisorPosConst
                ? `(mod ${li.expr} ${ri.expr})`
                : `(- ${li.expr} (* ${qVal.expr} ${ri.expr}))`;
            return { ok: true, value: { sort: 'Int', expr: remExpr } };
          }
          const divExpr = smtTruncDiv(li.expr, ri.expr);
          const remExpr = smtTruncRem(li.expr, ri.expr);
          const resExpr = op === '/' ? divExpr : remExpr;
          return { ok: true, value: { sort: 'Int', expr: resExpr } };
        }

        if (op === '<' || op === '<=' || op === '>' || op === '>=') {
          const li = toIntVal(l.value);
          const ri = toIntVal(r.value);
          const lc = parseSmtIntConst(li.expr);
          const rc = parseSmtIntConst(ri.expr);
          if (lc !== null && rc !== null) {
            const cmp = op === '<' ? lc < rc : op === '<=' ? lc <= rc : op === '>' ? lc > rc : lc >= rc;
            return { ok: true, value: { sort: 'Bool', expr: cmp ? 'true' : 'false' } };
          }
          if ((op === '<' || op === '>=') && ri.expr === '0') {
            const bounds = extractNonNegativeSmtAtoms(guardPc, new Set(state.preNonNegSyms || []));
            const [loLi] = inferIntInterval(li.expr, state.bounds);
            if ((loLi !== null && loLi >= 0n) || isProvablyNonNegativeSmtInt(li.expr, bounds)) {
              return { ok: true, value: { sort: 'Bool', expr: op === '<' ? 'false' : 'true' } };
            }
          }
          return { ok: true, value: { sort: 'Bool', expr: `(${op} ${li.expr} ${ri.expr})` } };
        }

        if (op === '===' || op === '==' || op === '!==' || op === '!=') {
          const isNeg = op === '!==' || op === '!=';
          let eqExpr;
          if (l.value.sort === 'Bool' && r.value.sort === 'Bool') {
            if (l.value.expr === r.value.expr) {
              return { ok: true, value: { sort: 'Bool', expr: isNeg ? 'false' : 'true' } };
            }
            eqExpr = `(= ${l.value.expr} ${r.value.expr})`;
          } else {
            const li = toIntVal(l.value);
            const ri = toIntVal(r.value);
            if (li.expr === ri.expr) {
              return { ok: true, value: { sort: 'Bool', expr: isNeg ? 'false' : 'true' } };
            }
            const lc = parseSmtIntConst(li.expr);
            const rc = parseSmtIntConst(ri.expr);
            if (lc !== null && rc !== null) {
              return { ok: true, value: { sort: 'Bool', expr: (lc === rc) !== isNeg ? 'true' : 'false' } };
            }
            eqExpr = `(= ${li.expr} ${ri.expr})`;
          }
          return { ok: true, value: { sort: 'Bool', expr: isNeg ? smtNot(eqExpr) : eqExpr } };
        }

        return {
          ok: false,
          code: 'UNSUPPORTED_BINARY_OP',
          reason: `Binary operator '${op}' in '${fnDecl.name}' (e.g. bitwise) is outside QF_LIA/QF_NIA SMT subset.`,
        };
      }

      case 'ConditionalExpr': {
        const condRes = evalExpr(expr.test, env, guardPc);
        if (!condRes.ok) return condRes;
        const cb = toBoolVal(condRes.value);
        const tRes = evalExpr(expr.consequent, env, smtAnd(guardPc, cb.expr));
        if (!tRes.ok) return tRes;
        const eRes = evalExpr(expr.alternate, env, smtAnd(guardPc, smtNot(cb.expr)));
        if (!eRes.ok) return eRes;
        if (tRes.value.sort === 'Bool' && eRes.value.sort === 'Bool') {
          return { ok: true, value: { sort: 'Bool', expr: smtIte(cb.expr, tRes.value.expr, eRes.value.expr) } };
        }
        const ti = toIntVal(tRes.value);
        const ei = toIntVal(eRes.value);
        return { ok: true, value: { sort: 'Int', expr: smtIte(cb.expr, ti.expr, ei.expr) } };
      }

      case 'CallExpr': {
        const evalArgs = [];
        for (const a of expr.args || []) {
          const ar = evalExpr(a, env, guardPc);
          if (!ar.ok) return ar;
          evalArgs.push(ar.value);
        }
        const callee = expr.callee;
        if ((callee === 'i64' || callee === 'to_int') && evalArgs.length === 1) {
          return { ok: true, value: toIntVal(evalArgs[0]) };
        }
        if (callee === 'abs' && evalArgs.length === 1) {
          const x = toIntVal(evalArgs[0]);
          state.sideChecks.push({
            kind: 'i64_bounds',
            guard: guardPc,
            goal: `(not (= ${x.expr} ${smtInt(SMTLIB_I64_MIN)}))`,
            title: `${fnDecl.name}: abs(x) i64_min overflow safety`,
          });
          return { ok: true, value: { sort: 'Int', expr: `(ite (< ${x.expr} 0) (- ${x.expr}) ${x.expr})` } };
        }
        if ((callee === 'min' || callee === '__min_i64') && evalArgs.length === 2) {
          const a = toIntVal(evalArgs[0]);
          const b = toIntVal(evalArgs[1]);
          return { ok: true, value: { sort: 'Int', expr: `(ite (< ${a.expr} ${b.expr}) ${a.expr} ${b.expr})` } };
        }
        if ((callee === 'max' || callee === '__max_i64') && evalArgs.length === 2) {
          const a = toIntVal(evalArgs[0]);
          const b = toIntVal(evalArgs[1]);
          return { ok: true, value: { sort: 'Int', expr: `(ite (> ${a.expr} ${b.expr}) ${a.expr} ${b.expr})` } };
        }

        const targetFn = fnTable.get(callee);
        if (!targetFn) {
          return {
            ok: false,
            code: 'UNSUPPORTED_CALLEE',
            reason: `Call to '${callee}' in '${fnDecl.name}' cannot be symbolically proven (external or memory intrinsic).`,
          };
        }
        if ((targetFn.params || []).length !== evalArgs.length) {
          return {
            ok: false,
            code: 'CALLEE_ARITY_MISMATCH',
            reason: `Call to '${callee}' passed ${evalArgs.length} args, expected ${targetFn.params.length}.`,
          };
        }
        const seal = state.seals?.get(callee);
        if (seal) {
          // A stored capability is called through its contract: its preconditions must hold at this call, whichever way
          // its result is then reasoned about. SMT `let` binds the part's parameters to the arguments in parallel.
          const args = evalArgs.map((a) => toIntVal(a).expr);
          const bind = (expr, extra = []) => `(let (${[...seal.inputSyms.map((sym, i) => `(${sym} ${args[i]})`), ...extra].join(' ')}) ${expr})`;
          // A check that depends on another sealed result may fail only because that result's postconditions are
          // weak; one that does not is a real violation by the caller's own inputs, and is never retried by inlining.
          const kind = dependsOnSeal(state, `${args.join(' ')} ${guardPc}`) ? 'sealed_call_precondition' : 'call_precondition';
          for (const pre of seal.pre) {
            state.sideChecks.push({
              kind,
              guard: guardPc,
              goal: bind(pre.expr),
              title: `${fnDecl.name} calls ${seal.label} outside its precondition ${pre.expression}`,
            });
          }
          if (seal.usesNonLinear) state.usesNonLinear = true;
          if (state.assumeSeals) {
            // Its proven contract stands in for its body, instantiated at this call only (no quantifiers): a fresh result
            // that satisfies the postconditions whenever the preconditions hold. The part was proven for all i64 inputs
            // meeting them, so such a result always exists.
            const calls = state.sealCalls.get(callee) || [];
            const same = calls.find((c) => c.args.every((a, i) => a === args[i]));
            if (same) return { ok: true, value: { sort: 'Int', expr: same.r } }; // f(x) and f(x) are one value
            const r = `__ret_${state.defs.length}`;
            const hyp = smtConj([...seal.pre.map((q) => bind(q.expr)), ...args.map(smtInI64Bounds)]);
            const post = smtConj([...seal.post.map((q) => bind(q.expr, q.resultVars.map((v) => `(${v} ${r})`))), smtInI64Bounds(r)]);
            // Congruence with earlier calls of the same part: equal arguments give equal results.
            const congruent = calls.map((c) => smtImplies(smtConj(c.args.map((a, i) => `(= ${a} ${args[i]})`)), `(= ${r} ${c.r})`));
            calls.push({ args, r });
            state.sealCalls.set(callee, calls);
            state.defs.push({ name: r, sort: 'Int', assume: smtConj([smtImplies(hyp, post), ...congruent]), comment: `${seal.label} returns ${r} satisfying its contract` });
            propagateSealedCallBounds(seal, args, r, state);
            return { ok: true, value: { sort: 'Int', expr: r } };
          }
        }
        const subArgMap = new Map();
        for (let i = 0; i < targetFn.params.length; i += 1) {
          subArgMap.set(targetFn.params[i], evalArgs[i]);
        }
        const subState = {
          usesNonLinear: false,
          range: state.range,
          sideChecks: [],
          defs: state.defs,
          taint: state.taint,
          seals: state.seals,
          sealCalls: state.sealCalls,
          // 'nested': this call is inlined, the calls inside its body are reasoned about through their contracts.
          assumeSeals: state.assumeSeals || state.assumeNestedSeals,
          bounds: state.bounds,
          knownPreFacts: guardPc === 'true' ? state.knownPreFacts : null,
          geMap: state.geMap,
          leMap: state.leMap,
          preNonNegSyms: extractNonNegativeSmtAtoms(guardPc, new Set(state.preNonNegSyms || [])),
        };
        const subEval = symbolicallyEvaluateIrFunction(targetFn, subArgMap, fnTable, nextStack, subState);
        if (!subEval.ok) return subEval;
        if (subState.usesNonLinear) state.usesNonLinear = true;
        if (seal && subEval.returnValue?.sort === 'Int') {
          // A stored capability inlined (sealing was too weak): its body is the same one proven at promotion for every
          // i64 input meeting its preconditions, which are checked at this call above. So its own overflow, nested
          // precondition and exhaustiveness checks are already discharged and are not re-proven here, and its proven
          // postconditions hold of the inlined result: they are added as a lemma the solver need not rediscover.
          const args = evalArgs.map((a) => toIntVal(a).expr);
          const bind = (expr, extra = []) => `(let (${[...seal.inputSyms.map((sym, i) => `(${sym} ${args[i]})`), ...extra].join(' ')}) ${expr})`;
          const name = `__def_${state.defs.length}`;
          const hyp = smtConj([...seal.pre.map((q) => bind(q.expr)), ...args.map(smtInI64Bounds)]);
          const post = smtConj(seal.post.map((q) => bind(q.expr, q.resultVars.map((v) => `(${v} ${name})`))));
          state.defs.push({ name, sort: 'Int', expr: subEval.returnValue.expr, boundExpr: smtImplies(hyp, post) });
          if (dependsOnSeal(state, subEval.returnValue.expr)) state.taint.add(name);
          return { ok: true, value: { sort: 'Int', expr: name } };
        }
        for (const sc of subState.sideChecks) {
          state.sideChecks.push({
            ...sc,
            guard: smtAnd(guardPc, sc.guard),
          });
        }
        if (subEval.unreturnedPc !== 'false') {
          state.sideChecks.push({
            kind: 'exhaustiveness',
            guard: guardPc,
            goal: smtNot(subEval.unreturnedPc),
            title: `${fnDecl.name} -> ${callee}: helper return exhaustiveness`,
          });
        }
        return { ok: true, value: subEval.returnValue };
      }

      case 'PerformExpr':
        return {
          ok: false,
          code: 'EFFECT_PERFORM_UNSUPPORTED',
          reason: `Algebraic effect 'perform ${expr.effect}' in '${fnDecl.name}' requires external world assumptions outside pure SMT proof.`,
        };

      case 'ObjectExpr':
      case 'ArrayExpr':
      case 'MemberExpr':
      case 'IndexExpr':
        return {
          ok: false,
          code: 'COMPOSITE_VALUE_UNSUPPORTED',
          reason: `Composite/heap expression '${expr.kind}' in '${fnDecl.name}' is outside scalar i64/Bool SMT subset.`,
        };

      default:
        return {
          ok: false,
          code: 'UNKNOWN_IR_EXPR',
          reason: `Unsupported IR expression '${expr.kind}' in '${fnDecl.name}'.`,
        };
    }
  }

  function evalStmts(stmts, initialEnv, initialPc) {
    let activePc = initialPc;
    const env = new Map(initialEnv);
    const returns = [];

    for (const stmt of stmts || []) {
      if (activePc === 'false') break;

      switch (stmt.kind) {
        case 'LetStmt': {
          const initRes = evalExpr(stmt.init, env, activePc);
          if (!initRes.ok) return initRes;
          env.set(stmt.name, initRes.value.expr.length > DEFINE_ABOVE_CHARS ? defineSmtValue(state, initRes.value) : initRes.value);
          break;
        }

        case 'AssignStmt': {
          if (!stmt.target || stmt.target.kind !== 'Identifier' || !env.has(stmt.target.name)) {
            return {
              ok: false,
              code: 'UNSUPPORTED_ASSIGNMENT_TARGET',
              reason: `Assignment in '${fnDecl.name}' mutates non-local or composite state.`,
            };
          }
          const valRes = evalExpr(stmt.value, env, activePc);
          if (!valRes.ok) return valRes;
          env.set(stmt.target.name, valRes.value.expr.length > DEFINE_ABOVE_CHARS ? defineSmtValue(state, valRes.value) : valRes.value);
          break;
        }

        case 'ReturnStmt': {
          const retRes = evalExpr(stmt.argument, env, activePc);
          if (!retRes.ok) return retRes;
          returns.push({ guard: activePc, value: retRes.value });
          activePc = 'false';
          break;
        }

        case 'IfStmt': {
          const condRes = evalExpr(stmt.test, env, activePc);
          if (!condRes.ok) return condRes;
          const cb = toBoolVal(condRes.value);
          // Nested ifs (an unrolled loop's break/continue flags) would copy the path condition into every branch.
          if (activePc.length > DEFINE_ABOVE_CHARS) activePc = defineSmtValue(state, { sort: 'Bool', expr: activePc }).expr;
          const pcThen = smtAnd(activePc, cb.expr);
          const pcElse = smtAnd(activePc, smtNot(cb.expr));

          const thenRes = evalStmts(stmt.consequent || [], env, pcThen);
          if (!thenRes.ok) return thenRes;

          const elseRes = stmt.alternate
            ? evalStmts(stmt.alternate, env, pcElse)
            : { ok: true, activePc: pcElse, env: new Map(env), returns: [] };
          if (!elseRes.ok) return elseRes;

          returns.push(...thenRes.returns, ...elseRes.returns);
          // Without a return in either branch, (pc and c) or (pc and not c) is pc: keep it instead of doubling the term.
          if (thenRes.returns.length > 0 || elseRes.returns.length > 0) activePc = smtOr(thenRes.activePc, elseRes.activePc);

          for (const k of env.keys()) {
            const tv = thenRes.env.get(k);
            const ev = elseRes.env.get(k);
            if (thenRes.activePc === 'false') {
              env.set(k, ev);
            } else if (elseRes.activePc === 'false') {
              env.set(k, tv);
            } else if (tv.sort === 'Bool' && ev.sort === 'Bool') {
              env.set(k, defineSmtValue(state, { sort: 'Bool', expr: smtIte(cb.expr, tv.expr, ev.expr) }));
            } else {
              env.set(k, defineSmtValue(state, { sort: 'Int', expr: smtIte(cb.expr, toIntVal(tv).expr, toIntVal(ev).expr) }));
            }
          }
          break;
        }

        case 'WhileStmt':
          return {
            ok: false,
            code: 'UNBOUNDED_LOOP_UNSUPPORTED',
            reason: `Loop ('while') in '${fnDecl.name}' lacks inductive loop invariants; implementation proof is unsupported.`,
          };

        case 'ExprStmt': {
          const exprRes = evalExpr(stmt.expression, env, activePc);
          if (!exprRes.ok) return exprRes;
          break;
        }

        default:
          return {
            ok: false,
            code: 'UNKNOWN_IR_STMT',
            reason: `Unsupported IR statement '${stmt.kind}' in '${fnDecl.name}'.`,
          };
      }
    }

    return { ok: true, activePc, env, returns };
  }

  const bodyRes = evalStmts(fnDecl.body || [], argMap, 'true');
  if (!bodyRes.ok) return bodyRes;
  if (bodyRes.returns.length === 0) {
    return {
      ok: false,
      code: 'NO_RETURN_STATEMENT',
      reason: `Function '${fnDecl.name}' has no reachable return statement.`,
    };
  }

  const allBool = bodyRes.returns.every((r) => r.value.sort === 'Bool');
  let foldedExpr = allBool
    ? bodyRes.returns[bodyRes.returns.length - 1].value.expr
    : toIntVal(bodyRes.returns[bodyRes.returns.length - 1].value).expr;

  for (let i = bodyRes.returns.length - 2; i >= 0; i -= 1) {
    const r = bodyRes.returns[i];
    const vExpr = allBool ? r.value.expr : toIntVal(r.value).expr;
    foldedExpr = smtIte(r.guard, vExpr, foldedExpr);
  }

  return {
    ok: true,
    returnValue: { sort: allBool ? 'Bool' : 'Int', expr: foldedExpr },
    unreturnedPc: bodyRes.activePc,
  };
}

/**
 * Compiles implementation-to-contract SMT-LIB 2.6 proof obligations from `canonicalGraph.semantic.executableIr`
 * and the declarative `canonicalGraph` contracts. Fails closed whenever implementation proof is unsupported.
 */
/**
 * The contract of a stored capability, from its own compiled domain graph (one behavior), as SMT over `input_<param>`
 * and the result symbol. Returns null when any clause cannot be translated; the call is then inlined unchecked.
 */
function compileSealedContract(graph, label) {
  const beh = (graph?.semantic?.behaviors || [])[0];
  if (!beh) return null;
  const inputs = Array.isArray(beh.inputs) ? beh.inputs : Array.isArray(beh.input) ? beh.input : [];
  const inputSyms = inputs.map((i) => sanitizeSym(`input_${i.name}`));
  const typeInfo = collectEntityTypeInfo(graph);
  const clauses = (graph?.normative?.contracts || []).filter((c) => c.ast && c.behavior === beh.name);
  let usesNonLinear = false;
  const translate = (ast, opts, allowed, expression) => {
    const ctx = createSmtTranslationContext(typeInfo);
    for (const sym of inputSyms) ctx.declare(sym, 'Int');
    const t = translateIslExprToSmt(ast, ctx, { ...opts, expectedSort: 'Bool' });
    if (!t.ok || t.sort !== 'Bool') return null;
    const resultVars = [...ctx.vars.keys()].filter((v) => !inputSyms.includes(v));
    if (resultVars.some((v) => !allowed.has(v))) return null;
    if (ctx.usesNonLinear) usesNonLinear = true;
    return { expr: t.expr, resultVars, expression };
  };
  const pre = [];
  for (const c of clauses.filter((k) => k.kind === 'precondition')) {
    const t = translate(c.ast, { useOld: true }, new Set(), c.expression);
    if (!t) return null;
    pre.push(t);
  }
  const post = [];
  for (const c of clauses.filter((k) => k.kind === 'postcondition')) {
    for (const ast of flattenIslAndClauses(c.ast)) {
      const t = translate(ast, { useOld: false, selfPrefix: null }, SEALED_RESULT_VARS, c.expression);
      if (!t) return null;
      post.push(t);
    }
  }
  return { label, inputSyms, pre, post, usesNonLinear };
}
const SEALED_RESULT_VARS = new Set(['result_value', 'result_value_1', 'result_value_0', 'result_1', 'result_0']);

/**
 * `sealedContracts` maps IR helper names to `{ label, graph }`: stored capabilities the code calls. Their
 * preconditions are checked at every call. With `assumeSealedPostconditions`, a call's result is reasoned about
 * only through the part's postconditions; with `'nested'`, the parts this code calls are inlined but the calls in
 * their bodies are reasoned about through contracts; otherwise every part's body is inlined, all the way down.
 *
 * With `safeIntegers` the proof is about the JavaScript itself, and not only about its i64 build: every input, literal
 * and step has to be an integer that a JavaScript number holds exactly. Not for code that calls stored capabilities.
 */
export function compileExecutableIrObligations(canonicalGraph, { selfContractedFunctions = [], sealedContracts = null, assumeSealedPostconditions = false, safeIntegers = false } = {}) {
  const range = safeIntegers ? SAFE_RANGE : I64_RANGE;
  const programIr = canonicalGraph?.semantic?.executableIr || null;
  if (!programIr || typeof programIr !== 'object' || programIr.kind !== 'Program') {
    return {
      hasImplementation: false,
      supported: false,
      status: 'NO_IMPLEMENTATION_PRESENT',
      obligations: [],
      provenFunctions: [],
      unsupportedReasons: [],
    };
  }

  const domain = String(canonicalGraph?.semantic?.domain || programIr.domain || 'Unknown');
  const unsupportedReasons = [];

  if (Array.isArray(programIr.imports) && programIr.imports.length > 0 && programIr.linked !== true) {
    unsupportedReasons.push({
      code: 'UNLINKED_CAPABILITY_IMPORTS',
      message: `ProgramIR in domain '${domain}' contains unlinked capability imports.`,
    });
  }

  if (Array.isArray(programIr.stateDecls) && programIr.stateDecls.length > 0) {
    unsupportedReasons.push({
      code: 'MUTABLE_MODULE_STATE_UNSUPPORTED',
      message: `ProgramIR in domain '${domain}' declares mutable module state (${programIr.stateDecls.map((s) => s.name).join(', ')}); stateful transition invariants require inductive state-machine synthesis.`,
    });
  }

  const allFns = Array.isArray(programIr.functions) ? programIr.functions : [];
  const fnTable = new Map(allFns.map((f) => [f.name, f]));
  const exportedFns = allFns.filter((f) => f.exported);

  if (exportedFns.length === 0) {
    unsupportedReasons.push({
      code: 'NO_EXPORTED_FUNCTIONS',
      message: `ProgramIR in domain '${domain}' exports 0 functions.`,
    });
  }

  const behaviors = Array.isArray(canonicalGraph?.semantic?.behaviors) ? canonicalGraph.semantic.behaviors : [];
  const behaviorByKey = new Map();
  for (const beh of behaviors) {
    const key = canonicalBehaviorFnKey(beh.name);
    if (behaviorByKey.has(key)) {
      unsupportedReasons.push({
        code: 'AMBIGUOUS_BEHAVIOR_BINDING',
        message: `Multiple normative behaviors normalize to '${key}' in domain '${domain}'.`,
      });
    }
    behaviorByKey.set(key, beh);
  }

  // Exported functions verified against their own requires/ensures (function-body VCs) need no
  // behavior binding; their body obligations are proven by the caller and ANDed into the verdict.
  const selfContractedSet = new Set(selfContractedFunctions);
  const selfContracted = [];
  const exportedByKey = new Map();
  for (const fn of exportedFns) {
    const key = canonicalBehaviorFnKey(fn.name);
    exportedByKey.set(key, fn);
    if (!behaviorByKey.has(key) && selfContractedSet.has(fn.name)) {
      selfContracted.push(fn.name);
    } else if (!behaviorByKey.has(key)) {
      unsupportedReasons.push({
        code: 'UNBOUND_EXPORTED_FUNCTION',
        functionName: fn.name,
        message: `Exported implementation function '${fn.name}' has no matching normative behavior contract in domain '${domain}'.`,
      });
    }
  }

  for (const beh of behaviors) {
    const key = canonicalBehaviorFnKey(beh.name);
    if (!exportedByKey.has(key)) {
      unsupportedReasons.push({
        code: 'UNIMPLEMENTED_NORMATIVE_BEHAVIOR',
        behaviorName: beh.name,
        message: `Normative behavior '${beh.name}' in domain '${domain}' has no matching exported function in implementation.`,
      });
    }
  }

  if (unsupportedReasons.length > 0) {
    return {
      hasImplementation: true,
      supported: false,
      status: 'IMPLEMENTATION_PROOF_UNSUPPORTED',
      obligations: [],
      provenFunctions: [],
      selfContractedFunctions: selfContracted,
      unsupportedReasons,
    };
  }

  const contracts = Array.isArray(canonicalGraph?.normative?.contracts)
    ? canonicalGraph.normative.contracts.filter((c) => c.ast && c.kind !== 'decision-policy')
    : [];
  const typeInfo = collectEntityTypeInfo(canonicalGraph);
  const entitiesByName = new Map((canonicalGraph?.semantic?.entities || []).map((e) => [e.name, e]));

  const obligations = [];
  const provenFunctions = [];
  const seals = new Map();
  for (const [helper, { label, graph }] of Object.entries(sealedContracts || {})) {
    const seal = compileSealedContract(graph, label);
    if (seal) seals.set(helper, seal);
  }

  for (const fn of exportedFns.filter((f) => !selfContracted.includes(f.name))) {
    const beh = behaviorByKey.get(canonicalBehaviorFnKey(fn.name));
    const behName = beh.name;
    const behInputs = Array.isArray(beh.inputs) ? beh.inputs : Array.isArray(beh.input) ? beh.input : [];

    if (behInputs.length !== fn.params.length) {
      unsupportedReasons.push({
        code: 'SIGNATURE_ARITY_MISMATCH',
        functionName: fn.name,
        behaviorName: behName,
        message: `Function '${fn.name}' takes ${fn.params.length} params (${fn.params.join(', ')}), but behavior '${behName}' declares ${behInputs.length} inputs (${behInputs.map((i) => i.name).join(', ')}).`,
      });
      continue;
    }

    for (let i = 0; i < fn.params.length; i += 1) {
      if (fn.params[i] !== behInputs[i].name) {
        unsupportedReasons.push({
          code: 'SIGNATURE_PARAM_NAME_MISMATCH',
          functionName: fn.name,
          behaviorName: behName,
          message: `Parameter #${i + 1} of '${fn.name}' is '${fn.params[i]}', but behavior '${behName}' input #${i + 1} is '${behInputs[i].name}'.`,
        });
      }
      const inType = String(behInputs[i].type || '').replace(/\?$/, '');
      if (!['Int', 'Boolean', 'Bool'].includes(inType)) {
        unsupportedReasons.push({
          code: 'NON_SCALAR_CONTRACT_INPUT',
          functionName: fn.name,
          behaviorName: behName,
          message: `Input '${behInputs[i].name}' of '${behName}' has non-scalar type '${behInputs[i].type}'.`,
        });
      }
    }
    if (unsupportedReasons.length > 0) continue;

    const baseDecls = new Map();
    const argMap = new Map();
    const inputBoundExprs = [];

    for (let i = 0; i < fn.params.length; i += 1) {
      const pName = fn.params[i];
      const inType = String(behInputs[i].type || '').replace(/\?$/, '');
      const sym = sanitizeSym(`input_${pName}`);
      if (inType === 'Boolean' || inType === 'Bool') {
        baseDecls.set(sym, 'Bool');
        argMap.set(pName, { sort: 'Bool', expr: sym });
      } else {
        baseDecls.set(sym, 'Int');
        argMap.set(pName, { sort: 'Int', expr: sym });
        inputBoundExprs.push(smtInRange(sym, range));
      }
    }

    const preClauses = contracts.filter((c) => c.behavior === behName && c.kind === 'precondition');
    const postClauses = contracts.filter((c) => c.behavior === behName && c.kind === 'postcondition');
    const behInvs = contracts.filter((c) => c.behavior === behName && c.kind === 'behavior-invariant');

    const preCtx = createSmtTranslationContext(typeInfo);
    for (const [k, s] of baseDecls.entries()) preCtx.declare(k, s);

    const preExprs = [];
    let preFailed = false;
    for (const pre of preClauses) {
      const t = translateIslExprToSmt(pre.ast, preCtx, { useOld: true, expectedSort: 'Bool' });
      if (!t.ok || t.sort !== 'Bool') {
        unsupportedReasons.push({
          code: 'UNTRANSLATABLE_PRECONDITION',
          behaviorName: behName,
          message: `Precondition '${pre.expression}' could not be lowered to Bool SMT-LIB 2.6.`,
        });
        preFailed = true;
        break;
      }
      preExprs.push({ id: pre.id, expression: pre.expression, expr: t.expr });
    }
    if (preFailed) continue;

    const ungroundedPreVars = [...preCtx.vars.keys()].filter((v) => !baseDecls.has(v));
    if (ungroundedPreVars.length > 0) {
      unsupportedReasons.push({
        code: 'UNGROUNDED_PRECONDITION_STATE_VARS',
        behaviorName: behName,
        functionName: fn.name,
        message: `Preconditions of '${behName}' reference state variables (${ungroundedPreVars.join(', ')}) not passed as parameters to '${fn.name}'.`,
      });
      continue;
    }

    const preNonNegSyms = new Set();
    const knownPreFacts = new Set();
    const initialBounds = new Map();
    for (const [sym, sort] of baseDecls.entries()) {
      if (sort === 'Int') {
        initialBounds.set(sym, range.map(BigInt));
      }
    }
    for (const p of preExprs) {
      extractNonNegativeSmtAtoms(p.expr, preNonNegSyms);
      tightenIntBoundsFromPre(p.expr, initialBounds);
      collectConjunctiveSmtFacts(p.expr, knownPreFacts);
    }
    for (const [sym, [lo]] of initialBounds.entries()) {
      if (lo !== null && lo >= 0n) preNonNegSyms.add(sym);
    }

    const evalState = {
      usesNonLinear: false,
      range,
      sideChecks: [],
      defs: [],
      taint: new Set(),
      seals,
      sealCalls: new Map(),
      assumeSeals: assumeSealedPostconditions === true,
      assumeNestedSeals: assumeSealedPostconditions === 'nested',
      preNonNegSyms,
      knownPreFacts,
      bounds: initialBounds,
      geMap: new Map(),
      leMap: new Map(),
    };
    const symOut = symbolicallyEvaluateIrFunction(fn, argMap, fnTable, new Set(), evalState);
    if (!symOut.ok) {
      unsupportedReasons.push({
        code: symOut.code,
        functionName: fn.name,
        behaviorName: behName,
        message: symOut.reason,
      });
      continue;
    }

    const baseLogic = evalState.usesNonLinear || preCtx.usesNonLinear ? 'QF_NIA' : 'QF_LIA';
    const combinedPreAndBounds = [...inputBoundExprs, ...preExprs.map((p) => p.expr)];
    const preConjExpr =
      combinedPreAndBounds.length === 0
        ? 'true'
        : combinedPreAndBounds.length === 1
          ? combinedPreAndBounds[0]
          : `(and ${combinedPreAndBounds.join(' ')})`;

    const baseDeclarationsList = [...baseDecls.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, sort]) => ({ name, sort }));

    obligations.push(
      buildSmtScript({
        id: `impl.${sanitizeSym(fn.name)}.preconditions_non_vacuous`,
        domain,
        behavior: behName,
        title: `${fn.name}: preconditions and i64 input bounds are jointly satisfiable`,
        description: `Prevents vacuous formal proofs caused by contradictory preconditions on '${behName}'.`,
        logic: baseLogic,
        declarations: baseDeclarationsList,
        assumptions: [],
        goal: preConjExpr,
        checkSatisfiable: true,
      }),
    );

    const defDecls = evalState.defs.map((d) => ({ name: d.name, sort: d.sort }));
    const implDeclarations = [...baseDeclarationsList, ...defDecls];

    // Assumed part contracts must not contradict each other or the preconditions; otherwise every goal would hold
    // vacuously. Each one is satisfiable on its own when its receipt holds; this also catches any that is not.
    if (evalState.defs.some((d) => d.assume)) {
      obligations.push(
        buildSmtScript({
          id: `impl.${sanitizeSym(fn.name)}.sealed_assumptions_consistent`,
          domain,
          behavior: behName,
          title: `${fn.name}: assumed contracts of called capabilities are consistent with the preconditions`,
          description: `Prevents vacuous proofs of '${fn.name}' from contradictory stored-capability contracts.`,
          logic: baseLogic,
          declarations: implDeclarations,
          assumptions: [],
          goal: smtConj([
            preConjExpr,
            ...evalState.defs.flatMap((d) => {
              if (d.assume) return [d.assume];
              return d.boundExpr ? [`(= ${d.name} ${d.expr})`, d.boundExpr] : [`(= ${d.name} ${d.expr})`];
            }),
          ]),
          checkSatisfiable: true,
        }),
      );
    }

    const baseAssumptions = [
      ...inputBoundExprs.map((expr) => ({ comment: 'WebAssembly signed 64-bit i64 parameter bound', expr })),
      ...preExprs.map((p) => ({ comment: `Precondition ${p.id}: ${p.expression}`, expr: p.expr })),
    ];
    const withGoalDefs = (baseDeclsArr, goalExpr) => {
      const used = sliceReachableDefs(evalState.defs, goalExpr);
      return {
        declarations: [...baseDeclsArr, ...used.map((d) => ({ name: d.name, sort: d.sort }))],
        assumptions: [
          ...baseAssumptions,
          ...used.flatMap((d) => {
            if (d.assume) {
              return [{ comment: d.comment || `Definition ${d.name}`, expr: d.assume }];
            }
            return d.boundExpr
              ? [
                  { comment: `Definition ${d.name}`, expr: `(= ${d.name} ${d.expr})` },
                  { comment: `Derived bound ${d.name}`, expr: d.boundExpr },
                ]
              : [{ comment: `Definition ${d.name}`, expr: `(= ${d.name} ${d.expr})` }];
          }),
        ],
      };
    };

    if (symOut.unreturnedPc !== 'false') {
      const unretGoal = smtNot(symOut.unreturnedPc);
      const sliced = withGoalDefs(baseDeclarationsList, unretGoal);
      obligations.push(
        buildSmtScript({
          id: `impl.${sanitizeSym(fn.name)}.return_exhaustiveness`,
          domain,
          behavior: behName,
          title: `${fn.name}: all reachable paths return a value`,
          description: `Proves no control-flow path in '${fn.name}' falls through without an explicit return under preconditions.`,
          logic: baseLogic,
          declarations: sliced.declarations,
          assumptions: sliced.assumptions,
          goal: unretGoal,
        }),
      );
    }

    // Call preconditions stay separate, so a violation names the call that broke a stored capability's contract and
    // auto-discovery can distinguish caller precondition breaches (`call_precondition_<k>`) from abstract sealed checks.
    // Small safety check sets stay individual (helping QF_NIA), while unrolled loops group by `(kind, title)`.
    const isCallCheck = (sc) => sc.kind.endsWith('call_precondition');
    const callChecks = evalState.sideChecks.filter(isCallCheck);
    const activeSafetyChecks = [];
    for (const sc of evalState.sideChecks) {
      if (isCallCheck(sc)) continue;
      const clause = smtImplies(sc.guard, sc.goal);
      if (clause === 'true') continue;
      activeSafetyChecks.push({ kind: sc.kind, title: sc.title, goalExpr: clause });
    }
    let groupedOrIndividualSafety = activeSafetyChecks;
    if (activeSafetyChecks.length > SIDE_CHECKS_BEFORE_MERGE) {
      const groupedSafety = new Map();
      for (const sc of activeSafetyChecks) {
        const key = `${sc.kind}\0${sc.title}`;
        if (!groupedSafety.has(key)) {
          groupedSafety.set(key, { kind: sc.kind, title: sc.title, clauses: [] });
        }
        groupedSafety.get(key).clauses.push(sc.goalExpr);
      }
      groupedOrIndividualSafety = [...groupedSafety.values()].map((g) => ({
        kind: g.kind,
        title: g.title,
        goalExpr: g.clauses.length === 1 ? g.clauses[0] : `(and ${g.clauses.join(' ')})`,
      }));
    }
    const sideChecks = [
      ...callChecks.map((sc) => ({ kind: sc.kind, title: sc.title, goalExpr: smtImplies(sc.guard, sc.goal) })),
      ...groupedOrIndividualSafety,
    ];
    for (let idx = 0; idx < sideChecks.length; idx += 1) {
      const sc = sideChecks[idx];
      const sliced = withGoalDefs(baseDeclarationsList, sc.goalExpr);
      obligations.push(
        buildSmtScript({
          id: `impl.${sanitizeSym(fn.name)}.${sc.kind}_${idx + 1}`,
          domain,
          behavior: behName,
          title: sc.title,
          description: `Runtime safety obligation (${sc.kind}) extracted directly from ProgramIR of '${fn.name}'.`,
          logic: baseLogic,
          declarations: sliced.declarations,
          assumptions: sliced.assumptions,
          goal: sc.goalExpr,
        }),
      );
    }

    const retSort = symOut.returnValue.sort;
    const allowedResultVars = new Set(['result_value', 'result_value_1', 'result_value_0', 'result_1', 'result_0']);
    const extraEntityInvClauses = [];

    const outObj = beh.outputs || beh.output || {};
    const outTypeName = String(outObj.success || outObj.type || '').trim();
    if (outTypeName && entitiesByName.has(outTypeName)) {
      const outEnt = entitiesByName.get(outTypeName);
      const entFields = Array.isArray(outEnt.fields) ? outEnt.fields : [];
      if (entFields.length !== 1) {
        unsupportedReasons.push({
          code: 'MULTI_FIELD_OUTPUT_ENTITY_ON_SCALAR_FN',
          functionName: fn.name,
          behaviorName: behName,
          message: `Scalar function '${fn.name}' cannot bind multi-field output entity '${outTypeName}' (${entFields.map((f) => f.name).join(', ')}); declare a single-field scalar output entity.`,
        });
        continue;
      }
      const singleField = entFields[0].name;
      allowedResultVars.add(sanitizeSym(`result_${singleField}`));
      allowedResultVars.add(sanitizeSym(`result_${singleField}_1`));
      allowedResultVars.add(sanitizeSym(`result_${singleField}_0`));

      const entInvs = contracts.filter((c) => c.kind === 'entity-invariant' && c.entity === outTypeName);
      for (const inv of entInvs) {
        extraEntityInvClauses.push({
          id: `entity_inv_${sanitizeSym(inv.id)}`,
          expression: `${outTypeName}.${inv.expression}`,
          ast: inv.ast,
          selfPrefix: 'result',
        });
      }
    }

    const allPostGoals = [];
    for (const c of postClauses) {
      const subAsts = flattenIslAndClauses(c.ast);
      subAsts.forEach((subAst, subIdx) => {
        allPostGoals.push({
          id: subAsts.length > 1 ? `${c.id}_part_${subIdx + 1}` : c.id,
          expression: c.expression,
          ast: subAst,
          selfPrefix: null,
        });
      });
    }
    for (const c of behInvs) {
      allPostGoals.push({ id: c.id, expression: c.expression, ast: c.ast, selfPrefix: null });
    }
    allPostGoals.push(...extraEntityInvClauses);

    if (allPostGoals.length === 0) {
      unsupportedReasons.push({
        code: 'MISSING_POSTCONDITIONS',
        functionName: fn.name,
        behaviorName: behName,
        message: `Behavior '${behName}' declares 0 postconditions or output invariants constraining '${fn.name}'.`,
      });
      continue;
    }

    let constrainedResultAtLeastOnce = false;

    for (let gIdx = 0; gIdx < allPostGoals.length; gIdx += 1) {
      const g = allPostGoals[gIdx];
      const goalCtx = createSmtTranslationContext(typeInfo);
      for (const [k, s] of baseDecls.entries()) goalCtx.declare(k, s);

      const goalT = translateIslExprToSmt(g.ast, goalCtx, {
        useOld: false,
        selfPrefix: g.selfPrefix,
        expectedSort: 'Bool',
      });
      if (!goalT.ok || goalT.sort !== 'Bool') {
        unsupportedReasons.push({
          code: 'UNTRANSLATABLE_POSTCONDITION',
          functionName: fn.name,
          behaviorName: behName,
          message: `Postcondition '${g.expression}' in '${behName}' could not be lowered to Bool SMT-LIB 2.6.`,
        });
        break;
      }

      const usedResultVars = [];
      let hasUngroundedVar = false;
      for (const [vName] of goalCtx.vars.entries()) {
        if (baseDecls.has(vName)) continue;
        if (allowedResultVars.has(vName)) {
          usedResultVars.push(vName);
          continue;
        }
        unsupportedReasons.push({
          code: 'UNGROUNDED_POSTCONDITION_VARIABLE',
          functionName: fn.name,
          behaviorName: behName,
          variable: vName,
          message: `Postcondition '${g.expression}' in '${behName}' references ungrounded variable '${vName}' not produced by '${fn.name}'.`,
        });
        hasUngroundedVar = true;
        break;
      }
      if (hasUngroundedVar) break;

      if (usedResultVars.length > 0) {
        constrainedResultAtLeastOnce = true;
      }

      const goalDecls = new Map(baseDecls);
      let effectiveGoalExpr = goalT.expr;
      if (usedResultVars.length > 0) {
        const boundExpr =
          (goalCtx.vars.get(usedResultVars[0]) || retSort) === 'Bool'
            ? toBoolVal(symOut.returnValue).expr
            : toIntVal(symOut.returnValue).expr;
        const leaves = collectIteLeaves(boundExpr);
        const branchGoals = leaves.map(({ guard, leafExpr }) => {
          const symMap = new Map(usedResultVars.map((rv) => [rv, leafExpr]));
          return smtImplies(guard, substituteSmtSymbol(goalT.expr, symMap));
        });
        effectiveGoalExpr = branchGoals.length === 1 ? branchGoals[0] : `(and ${branchGoals.join(' ')})`;
      }

      const logic = evalState.usesNonLinear || preCtx.usesNonLinear || goalCtx.usesNonLinear ? 'QF_NIA' : 'QF_LIA';
      const goalBaseDecls = [...goalDecls.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, sort]) => ({ name, sort }));
      const sliced = withGoalDefs(goalBaseDecls, effectiveGoalExpr);

      obligations.push(
        buildSmtScript({
          id: `impl.${sanitizeSym(fn.name)}.post_${sanitizeSym(g.id || `g_${gIdx + 1}`)}`,
          domain,
          behavior: behName,
          title: `${fn.name} satisfies ${behName}: ${g.expression}`,
          description: `Proves actual ProgramIR implementation of '${fn.name}' satisfies normative requirement '${g.expression}'.`,
          logic,
          declarations: sliced.declarations,
          assumptions: sliced.assumptions,
          goal: effectiveGoalExpr,
        }),
      );
    }

    if (unsupportedReasons.length > 0) continue;

    if (!constrainedResultAtLeastOnce) {
      unsupportedReasons.push({
        code: 'VACUOUS_CONTRACT_NO_RESULT_CONSTRAINT',
        functionName: fn.name,
        behaviorName: behName,
        message: `Postconditions of '${behName}' never reference the return value ('result') of '${fn.name}'.`,
      });
      continue;
    }

    provenFunctions.push({
      functionName: fn.name,
      behaviorName: behName,
      params: [...fn.params],
      returnSort: symOut.returnValue.sort,
    });
  }

  if (unsupportedReasons.length > 0) {
    return {
      hasImplementation: true,
      supported: false,
      status: 'IMPLEMENTATION_PROOF_UNSUPPORTED',
      obligations: [],
      provenFunctions: [],
      unsupportedReasons,
    };
  }

  return {
    hasImplementation: true,
    supported: true,
    status: 'IMPLEMENTATION_OBLIGATIONS_COMPILED',
    obligations,
    provenFunctions,
    selfContractedFunctions: selfContracted,
    unsupportedReasons: [],
  };
}

/**
 * Cryptographically binds verification evidence to exact contract, executable IR,
 * compiler identity, and emitted artifact hashes, while explicitly separating
 * formal correctness, translation equivalence, and behavioral testing.
 */
export function buildBoundVerificationEvidence({
  contractSource = '',
  canonicalGraph,
  smtReport,
  emittedArtifacts = {},
  translationEquivalence = null,
  behavioralTesting = null,
} = {}) {
  const compilerIdentity = getProverCompilerIdentity();
  const contractSha256 = sha256Hex(String(contractSource || ''));
  const contractsHash = canonicalGraph?.normative?.contractsHash || null;
  const contractsHashSchema = canonicalGraph?.normative?.contractsHashSchema;
  const graphHash = canonicalGraph?.graphHash || null;
  const executableIrHash = canonicalGraph?.semantic?.executableIrHash || null;

  const artifactHashes = {
    wasmSha256: emittedArtifacts.wasmBytes ? sha256Hex(Buffer.from(emittedArtifacts.wasmBytes)) : null,
    esmSha256: typeof emittedArtifacts.esmSource === 'string' ? sha256Hex(emittedArtifacts.esmSource) : null,
    pythonSha256: typeof emittedArtifacts.pythonSource === 'string' ? sha256Hex(emittedArtifacts.pythonSource) : null,
  };

  const formalPassed = Boolean(
    smtReport &&
    smtReport.ok === true &&
    smtReport.tier === 'PROVEN_DUAL_SMT' &&
    smtReport.implementationProven === true &&
    smtReport.verificationClass === 'FORMAL_IMPLEMENTATION_AND_CONTRACT_PROVEN' &&
    smtReport.contractsHash === contractsHash &&
    (!contractsHashSchema || (
      smtReport.schemaVersion === 'islx.smt-proof.v2' &&
      smtReport.contractsHashSchema === contractsHashSchema
    )) &&
    smtReport.graphHash === graphHash &&
    smtReport.executableIrHash === executableIrHash,
  );

  const coreEvidence = {
    schema: contractsHashSchema ? 'islx.bound-verification-evidence.v3' : 'islx.bound-verification-evidence.v2',
    formalCorrectness: {
      status: formalPassed ? 'PROVEN_IMPLEMENTATION_DUAL_SMT' : smtReport?.tier || 'UNPROVEN',
      proven: formalPassed,
      verificationClass: smtReport?.verificationClass || 'UNPROVEN',
      solvers: smtReport?.solvers || null,
      totalObligations: smtReport?.totalObligations ?? 0,
      provenCount: smtReport?.provenCount ?? 0,
      implementationObligationsCount: smtReport?.implementationProof?.obligationCount ?? 0,
      obligationsDigestSha256: smtReport?.obligationsDigestSha256 || null,
    },
    translationEquivalence: translationEquivalence
      ? {
          status: translationEquivalence.passed ? 'BOUNDED_DIFFERENTIAL_PARITY_PASSED' : 'DIFFERENTIAL_PARITY_FAILED',
          passed: Boolean(translationEquivalence.passed),
          isFormalCorrectnessProof: false,
          vectorsChecked: translationEquivalence.vectorsChecked ?? 0,
          sourceRuntime: translationEquivalence.sourceRuntime || 'javascript',
          targetRuntime: translationEquivalence.targetRuntime || 'wasm-i64',
        }
      : {
          status: 'NOT_RUN',
          passed: false,
          isFormalCorrectnessProof: false,
          vectorsChecked: 0,
        },
    behavioralTesting: behavioralTesting
      ? {
          status: behavioralTesting.passed ? 'BEHAVIORAL_SUITE_PASSED' : 'BEHAVIORAL_SUITE_FAILED',
          passed: Boolean(behavioralTesting.passed),
          isFormalCorrectnessProof: false,
          suite: behavioralTesting.suite || 'custom',
          casesChecked: behavioralTesting.casesChecked ?? 0,
        }
      : {
          status: 'NOT_RUN',
          passed: false,
          isFormalCorrectnessProof: false,
          casesChecked: 0,
        },
    bindings: {
      contractSha256,
      contractsHash,
      ...(contractsHashSchema ? { contractsHashSchema } : {}),
      graphHash,
      executableIrHash,
      compilerIdentityId: compilerIdentity.id,
      compilerFingerprintSha256: compilerIdentity.fingerprintSha256,
      artifacts: artifactHashes,
    },
  };

  const evidenceSha256 = sha256Hex(JSON.stringify(coreEvidence));
  return {
    ...coreEvidence,
    evidenceSha256,
  };
}

/**
 * Verifies that bound verification evidence matches the live contract, IR, compiler identity, and emitted artifacts.
 */
export function verifyBoundVerificationEvidence(
  evidence,
  {
    expectedContractSource = undefined,
    expectedContractsHash = undefined,
    expectedContractsHashSchema = undefined,
    expectedGraphHash = undefined,
    expectedExecutableIrHash = undefined,
    expectedWasmBytes = undefined,
    expectedEsmSource = undefined,
    requireFormalImplementationProof = true,
  } = {},
) {
  if (!evidence || typeof evidence !== 'object' ||
      !['islx.bound-verification-evidence.v2', 'islx.bound-verification-evidence.v3'].includes(evidence.schema)) {
    return { ok: false, code: 'MISSING_OR_LEGACY_EVIDENCE', reason: 'Bound v2 or v3 verification evidence required.' };
  }
  const { evidenceSha256, ...core } = evidence;
  if (sha256Hex(JSON.stringify(core)) !== evidenceSha256) {
    return { ok: false, code: 'EVIDENCE_DIGEST_TAMPERED', reason: 'Verification evidence SHA-256 digest mismatch.' };
  }

  const currentCompiler = getProverCompilerIdentity();
  if (evidence.bindings?.compilerFingerprintSha256 !== currentCompiler.fingerprintSha256) {
    return {
      ok: false,
      code: 'COMPILER_IDENTITY_CHANGED',
      reason: 'Compiler or SMT prover code changed since verification evidence was produced; re-verification required.',
    };
  }

  if (expectedContractSource !== undefined && sha256Hex(String(expectedContractSource)) !== evidence.bindings?.contractSha256) {
    return { ok: false, code: 'CONTRACT_SOURCE_HASH_MISMATCH', reason: 'Contract source SHA-256 mismatch.' };
  }
  if (expectedContractsHash !== undefined && expectedContractsHash !== evidence.bindings?.contractsHash) {
    return { ok: false, code: 'CONTRACTS_HASH_MISMATCH', reason: 'Normative contractsHash mismatch.' };
  }
  if (expectedContractsHashSchema !== undefined && (
    evidence.schema !== 'islx.bound-verification-evidence.v3' ||
    expectedContractsHashSchema !== evidence.bindings?.contractsHashSchema
  )) {
    return { ok: false, code: 'CONTRACTS_HASH_SCHEMA_MISMATCH', reason: 'Normative contractsHash schema mismatch.' };
  }
  if (expectedGraphHash !== undefined && expectedGraphHash !== evidence.bindings?.graphHash) {
    return { ok: false, code: 'GRAPH_HASH_MISMATCH', reason: 'Canonical graphHash mismatch.' };
  }
  if (expectedExecutableIrHash !== undefined && expectedExecutableIrHash !== evidence.bindings?.executableIrHash) {
    return { ok: false, code: 'EXECUTABLE_IR_HASH_MISMATCH', reason: 'Executable ProgramIR hash mismatch.' };
  }
  if (
    expectedWasmBytes !== undefined &&
    sha256Hex(Buffer.from(expectedWasmBytes)) !== evidence.bindings?.artifacts?.wasmSha256
  ) {
    return { ok: false, code: 'WASM_ARTIFACT_HASH_MISMATCH', reason: 'Emitted .wasm binary hash does not match bound evidence.' };
  }
  if (expectedEsmSource !== undefined && sha256Hex(String(expectedEsmSource)) !== evidence.bindings?.artifacts?.esmSha256) {
    return { ok: false, code: 'ESM_ARTIFACT_HASH_MISMATCH', reason: 'Emitted .mjs source hash does not match bound evidence.' };
  }

  if (requireFormalImplementationProof && evidence.formalCorrectness?.proven !== true) {
    return {
      ok: false,
      code: 'FORMAL_IMPLEMENTATION_PROOF_REQUIRED',
      reason: `Formal implementation proof unavailable (status=${evidence.formalCorrectness?.status || 'UNKNOWN'}); behavioral or translation-equivalence checks cannot substitute.`,
    };
  }

  return { ok: true, code: 'BOUND_EVIDENCE_VERIFIED', reason: null };
}
