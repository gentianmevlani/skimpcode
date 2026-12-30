/**
 * Concrete evaluation of a compiled SkimpCode contract (`canonicalGraph.normative.contracts[*].ast`).
 *
 * Used for behavioural validation of every executable target and for input-domain filtering.
 * Walks the compiler's own clause AST with BigInt semantics (`/` and `%` truncate, as in the
 * i64 targets). Unknown node kinds or operators throw, so validation fails closed.
 */

const CMP = { '==': (a, b) => a === b, '!=': (a, b) => a !== b, '<': (a, b) => a < b, '<=': (a, b) => a <= b, '>': (a, b) => a > b, '>=': (a, b) => a >= b };
// Contract `/` and `%` follow the prover's SMT-LIB Int `div`/`mod` (Euclidean: 0 <= mod < |b|),
// not the truncating i64 division the implementation uses. They differ only for negative operands.
const euclidMod = (a, b) => {
  const r = a % b;
  return r < 0n ? r + (b < 0n ? -b : b) : r;
};
const ARITH = {
  '+': (a, b) => a + b,
  '-': (a, b) => a - b,
  '*': (a, b) => a * b,
  '/': (a, b) => { if (b === 0n) throw new RangeError('division by zero in contract'); return (a - euclidMod(a, b)) / b; },
  '%': (a, b) => { if (b === 0n) throw new RangeError('remainder by zero in contract'); return euclidMod(a, b); },
};

function evalNode(node, env) {
  switch (node?.kind) {
    case 'NumberLiteral':
      if (node.isFloat) throw new TypeError('float literal in contract');
      return BigInt(node.value);
    case 'BooleanLiteral':
      return Boolean(node.value);
    case 'MemberExpr':
      if (node.object?.kind === 'Identifier' && node.object.name === 'input' && env.inputs.has(node.property)) return env.inputs.get(node.property);
      throw new TypeError(`unsupported member ${node.object?.name}.${node.property}`);
    case 'ResultExpr':
      if (node.property !== 'value' || env.result === null) throw new TypeError('result.value unavailable');
      return env.result;
    case 'Identifier':
      if (node.name === 'value' && env.result !== null) return env.result; // entity invariant on ScalarResult.value
      throw new TypeError(`unsupported identifier ${node.name}`);
    case 'UnaryExpr': {
      const v = evalNode(node.operand, env);
      if (node.operator === '-') return -v;
      if (node.operator === 'not' || node.operator === '!') return !v;
      throw new TypeError(`unsupported unary ${node.operator}`);
    }
    case 'BinaryExpr': {
      const op = node.operator;
      if (op === 'and') return evalNode(node.left, env) && evalNode(node.right, env);
      if (op === 'or') return evalNode(node.left, env) || evalNode(node.right, env);
      if (op === 'implies') return !evalNode(node.left, env) || evalNode(node.right, env);
      const l = evalNode(node.left, env);
      const r = evalNode(node.right, env);
      if (CMP[op]) return CMP[op](l, r);
      if (ARITH[op]) return ARITH[op](l, r);
      throw new TypeError(`unsupported operator ${op}`);
    }
    case 'ConditionalExpr':
      return evalNode(node.condition, env) === true ? evalNode(node.thenBranch, env) : evalNode(node.elseBranch, env);
    default:
      throw new TypeError(`unsupported contract node ${node?.kind}`);
  }
}

/** Splits the compiled contract of `behavior` into domain (preconditions) and obligations. */
export function contractClauses(canonicalGraph, behavior) {
  const all = (canonicalGraph?.normative?.contracts || []).filter((c) => !c.behavior || c.behavior === behavior);
  return {
    pre: all.filter((c) => c.kind === 'precondition').map((c) => ({ id: c.id, ast: c.ast, text: c.expression })),
    post: all.filter((c) => c.kind === 'postcondition' || c.kind === 'invariant').map((c) => ({ id: c.id, ast: c.ast, text: c.expression })),
  };
}

const env = (params, args, result) => ({ inputs: new Map(params.map((p, i) => [p, BigInt(args[i])])), result: result === null ? null : BigInt(result) });

export function inDomain(clauses, params, args) {
  const e = env(params, args, null);
  return clauses.pre.every((c) => evalNode(c.ast, e) === true);
}

/** Returns the ids of obligations that `result` violates for `args` (empty array = satisfied). */
export function violatedClauses(clauses, params, args, result) {
  const e = env(params, args, result);
  return clauses.post.filter((c) => {
    try {
      return evalNode(c.ast, e) !== true;
    } catch {
      return true;
    }
  }).map((c) => c.id);
}

/** Integer constants that appear in the contract, with their neighbours: boundary values for validation. */
export function contractBoundaryValues(clauses) {
  const out = new Set([-1n, 0n, 1n]);
  const walk = (n, neg = false) => {
    if (!n || typeof n !== 'object') return;
    if (n.kind === 'NumberLiteral' && !n.isFloat) {
      const v = BigInt(n.value) * (neg ? -1n : 1n);
      for (const d of [-1n, 0n, 1n]) out.add(v + d);
    }
    if (n.kind === 'UnaryExpr' && n.operator === '-') return walk(n.operand, !neg);
    for (const v of Object.values(n)) if (v && typeof v === 'object') walk(v, false);
  };
  for (const c of [...clauses.pre, ...clauses.post]) walk(c.ast);
  return [...out].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

const inputsOf = (n, acc = new Set()) => {
  if (!n || typeof n !== 'object') return acc;
  if (n.kind === 'MemberExpr' && n.object?.kind === 'Identifier' && n.object.name === 'input') acc.add(n.property);
  for (const v of Object.values(n)) if (v && typeof v === 'object') inputsOf(v, acc);
  return acc;
};

/**
 * Deterministic contract-derived vectors (no knowledge of any implementation). With `params`, each parameter draws
 * from the boundary values of the preconditions that mention it alone, kept to those that satisfy them: five narrow
 * ranges (a 0..1 flag, a 1..3 class, …) then sample their joint domain instead of almost never co-occurring.
 */
export function contractDerivedVectors(clauses, arity, count = 1024, params = null) {
  const shared = contractBoundaryValues(clauses).filter((v) => v >= -(2n ** 53n) + 1n && v <= 2n ** 53n - 1n);
  let pools = Array.from({ length: arity }, () => shared);
  if (Array.isArray(params) && params.length === arity) {
    // Preconditions arrive as one conjunction: split it so each bound is attributed to its own parameter.
    const conjuncts = (n) => (n?.kind === 'BinaryExpr' && n.operator === 'and' ? [...conjuncts(n.left), ...conjuncts(n.right)] : [n]);
    const parts = clauses.pre.flatMap((c) => conjuncts(c.ast)).map((ast) => ({ ast }));
    pools = params.map((p) => {
      const own = parts.filter((c) => {
        const ins = inputsOf(c.ast);
        return ins.size === 1 && ins.has(p);
      });
      if (own.length === 0) return shared;
      const holds = (v) =>
        own.every((c) => {
          try {
            return evalNode(c.ast, { inputs: new Map([[p, v]]), result: null }) === true;
          } catch {
            return false;
          }
        });
      const vals = contractBoundaryValues({ pre: own, post: [] }).filter(holds);
      if (!vals.length) return shared;
      // A small domain is enumerated whole; a wide one also gets its midpoint (min, min+1, mid, max-1, max, literals).
      const lo = vals[0];
      const hi = vals[vals.length - 1];
      const extra = hi - lo <= 16n ? Array.from({ length: Number(hi - lo) + 1 }, (_, i) => lo + BigInt(i)) : [(lo + hi) / 2n];
      return [...new Set([...vals, ...extra.filter(holds)])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    });
  }
  let seed = 0x2545f491;
  const next = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed >>> 0;
  };
  return Array.from({ length: count }, () => pools.map((pool) => Number(pool[next() % pool.length])));
}
