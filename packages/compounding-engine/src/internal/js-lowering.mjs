/**
 * Structured lowering of one agent-written JavaScript function to an SkimpCode `implementation` block.
 *
 * Parses with the TypeScript compiler (no regular-expression rewriting). Accepts a bounded scalar
 * integer subset and rejects everything else by construct name. Every rewrite that is not a pure
 * syntax change is recorded with whether it is exact and under which condition.
 */
import ts from './typescript-loader.mjs';

const ISLX_RESERVED = new Set(['state', 'export', 'fn', 'effects', 'let', 'mut', 'const', 'if', 'else', 'while', 'return', 'perform', 'true', 'false', 'null', 'input', 'result', 'i64']);
// Reads through to ts.SyntaxKind on use, so importing this module doesn't load the compiler.
const K = new Proxy({}, { get: (_, key) => ts.SyntaxKind[key] });
const TRUE = '(0n == 0n)';
const FALSE = '(0n != 0n)';

const HELPERS = {
  __min_i64: ['  fn __min_i64(a, b) {', '    if (a < b) { return a; }', '    return b;', '  }'],
  __max_i64: ['  fn __max_i64(a, b) {', '    if (a > b) { return a; }', '    return b;', '  }'],
  __abs_i64: ['  fn __abs_i64(a) {', '    if (a < 0n) { return 0n - a; }', '    return a;', '  }'],
  __floordiv_i64: [
    '  fn __floordiv_i64(a, b) {',
    '    let q = a / b;',
    '    if (a % b != 0n) {',
    '      if (a < 0n) {',
    '        if (b > 0n) { return q - 1n; }',
    '      } else {',
    '        if (b < 0n) { return q - 1n; }',
    '      }',
    '    }',
    '    return q;',
    '  }',
  ],
};

class Rejection extends Error {
  constructor(construct, node, sf, detail = '') {
    super(`${construct}${detail ? `: ${detail}` : ''}`);
    this.construct = construct;
    this.detail = detail;
    this.excerpt = node && sf ? node.getText(sf).replace(/\s+/g, ' ').slice(0, 120) : null;
    this.line = node && sf ? sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 : null;
  }
}

const strip = (n) => {
  while (n && n.kind === K.ParenthesizedExpression) n = n.expression;
  return n;
};
// Unary predicates that may be passed by name to [...].some/every (they ignore every()'s index and array arguments).
const POINT_FREE_PREDICATES = new Set(['isInteger', 'isFinite', 'isSafeInteger', 'isNaN']);
// Upper limit on unrolled iterations per loop; proof time grows with the unrolled size.
const MAX_UNROLL = 512;
let loopKinds = null;
const LOOP_KINDS = () => (loopKinds ??= new Set([K.ForStatement, K.WhileStatement, K.DoStatement, K.ForOfStatement, K.ForInStatement, K.FunctionDeclaration, K.FunctionExpression, K.ArrowFunction]));
// Does `n` contain a break/continue of the loop it sits in (not of a nested loop)?
const hasJump = (n, kinds) => kinds.has(n.kind) || (!LOOP_KINDS().has(n.kind) && Boolean(ts.forEachChild(n, (c) => hasJump(c, kinds))));
let jumps = null;
const JUMPS = () => (jumps ??= new Set([K.BreakStatement, K.ContinueStatement]));
const intLiteral = (n) => {
  const e = strip(n);
  if (e?.kind === K.NumericLiteral && Number.isSafeInteger(Number(e.text))) return Number(e.text);
  if (e?.kind === K.PrefixUnaryExpression && e.operator === K.MinusToken && strip(e.operand).kind === K.NumericLiteral) return -Number(strip(e.operand).text);
  return null;
};
const i64Text = (v) => (v < 0 ? `(0n - ${-v}n)` : `${v}n`);

const isMember =(n, obj, prop) => n?.kind === K.PropertyAccessExpression && n.expression.kind === K.Identifier && n.expression.text === obj && (!prop || n.name.text === prop);

class Lowerer {
  constructor(sf, params, assigned, fnName, ctx) {
    this.sf = sf;
    this.assigned = assigned;
    this.scopes = [new Map(params.map((p) => [p, { text: `__in_${p}`, scalarId: true, mutable: assigned.has(p) }]))];
    this.fnName = fnName;
    this.ctx = ctx; // shared across the caller and every stored capability it pulls in
    this.transforms = ctx.transforms;
    this.helpers = ctx.helpers;
    this.called = new Set(); // stored capabilities this function calls directly
    this.loops = []; // enclosing unrolled loops: their break/continue flags
    this.n = 0;
  }
  reject(construct, node, detail) {
    throw new Rejection(construct, node, this.sf, detail);
  }
  note(rule, exact, condition) {
    const t = this.transforms.get(rule) || { rule, exact, condition, occurrences: 0 };
    t.occurrences += 1;
    this.transforms.set(rule, t);
  }
  lookup(name, node) {
    for (let i = this.scopes.length - 1; i >= 0; i -= 1) if (this.scopes[i].has(name)) return this.scopes[i].get(name);
    return this.reject('UNKNOWN_IDENTIFIER', node, name);
  }
  // ---- expressions: returns { t: 'int' | 'big' | 'bool' | 'const', s?, v? } -----------------
  // 'int' is a JavaScript number holding an integer, 'big' a BigInt; both lower to i64, but JavaScript never mixes them.
  int(node) {
    const r = this.num(node);
    if (r.t === 'big') this.reject('BIGINT_IN_NUMBER_CONTEXT', node);
    return r.s;
  }
  num(node) {
    const r = this.expr(node);
    if (r.t !== 'int' && r.t !== 'big') this.reject('BOOLEAN_IN_INTEGER_CONTEXT', node);
    return r;
  }
  bool(node) {
    const r = this.expr(node);
    if (r.t === 'int' || r.t === 'big') return { t: 'bool', s: `(${r.s} != 0n)` };
    return r;
  }
  boolText(r) {
    return r.t === 'const' ? (r.v ? TRUE : FALSE) : r.s;
  }
  expr(node) {
    const n = node;
    switch (n.kind) {
      case K.ParenthesizedExpression: {
        const r = this.expr(n.expression);
        return r.t === 'const' ? r : { t: r.t, s: `(${r.s})` };
      }
      case K.NumericLiteral: {
        const v = Number(n.text);
        if (!Number.isSafeInteger(v)) this.reject('NON_INTEGER_OR_UNSAFE_LITERAL', n);
        return { t: 'int', s: `${BigInt(v)}n` };
      }
      case K.BigIntLiteral: {
        const v = BigInt(n.text.replace(/_/g, '').slice(0, -1));
        if (v > 9223372036854775807n) this.reject('UNSAFE_BIGINT_LITERAL', n);
        return { t: 'big', s: `${v}n` };
      }
      case K.TrueKeyword:
        return { t: 'const', v: true };
      case K.FalseKeyword:
        return { t: 'const', v: false };
      case K.Identifier: {
        const b = this.lookup(n.text, n);
        return { t: b.big ? 'big' : 'int', s: b.text };
      }
      case K.PrefixUnaryExpression: {
        if (n.operator === K.MinusToken) {
          const o = strip(n.operand);
          if (o.kind === K.NumericLiteral) {
            const v = -Number(o.text);
            if (!Number.isSafeInteger(v)) this.reject('NON_INTEGER_OR_UNSAFE_LITERAL', n);
            return { t: 'int', s: `${BigInt(v)}n` };
          }
          const r = this.num(n.operand);
          return { t: r.t, s: `(0n - ${r.s})` };
        }
        if (n.operator === K.ExclamationToken) {
          const r = this.bool(n.operand);
          return r.t === 'const' ? { t: 'const', v: !r.v } : { t: 'bool', s: `!(${r.s})` };
        }
        return this.reject('UNSUPPORTED_UNARY_OPERATOR', n, ts.tokenToString(n.operator));
      }
      case K.BinaryExpression:
        return this.binary(n);
      case K.CallExpression:
        return this.call(n);
      case K.ConditionalExpression:
        return this.reject('CONDITIONAL_EXPRESSION_POSITION', n, 'only supported as a return value or variable initializer');
      default:
        return this.reject('UNSUPPORTED_EXPRESSION', n, K[n.kind]);
    }
  }
  binary(n) {
    const op = n.operatorToken.kind;
    const typeofSide = [n.left, n.right].map(strip).find((x) => x.kind === K.TypeOfExpression);
    if (typeofSide && [K.EqualsEqualsEqualsToken, K.EqualsEqualsToken, K.ExclamationEqualsEqualsToken, K.ExclamationEqualsToken].includes(op)) {
      const other = [n.left, n.right].map(strip).find((x) => x !== typeofSide);
      const target = strip(typeofSide.expression);
      if (other.kind !== K.StringLiteral || other.text !== 'number' || target.kind !== K.Identifier || !this.lookup(target.text, target).scalarId || this.lookup(target.text, target).big) {
        this.reject('UNSUPPORTED_TYPEOF_CHECK', n);
      }
      this.note('typeof x === "number" eliminated', 'over-i64-domain', 'JavaScript is false for non-number inputs; the i64 ABI admits only integers, so the check is constant over the verified input domain.');
      const eq = op === K.EqualsEqualsEqualsToken || op === K.EqualsEqualsToken;
      return { t: 'const', v: eq };
    }
    if (op === K.AmpersandAmpersandToken || op === K.BarBarToken) {
      const l = this.bool(n.left);
      const r = this.bool(n.right);
      const and = op === K.AmpersandAmpersandToken;
      if (l.t === 'const') return l.v === and ? r : l;
      if (r.t === 'const') return r.v === and ? l : r; // pure operands: dropping one is exact
      return { t: 'bool', s: `(${l.s} ${and ? '&&' : '||'} ${r.s})` };
    }
    const cmp = { [K.LessThanToken]: '<', [K.LessThanEqualsToken]: '<=', [K.GreaterThanToken]: '>', [K.GreaterThanEqualsToken]: '>=', [K.EqualsEqualsEqualsToken]: '==', [K.EqualsEqualsToken]: '==', [K.ExclamationEqualsEqualsToken]: '!=', [K.ExclamationEqualsToken]: '!=' }[op];
    if (cmp) {
      const l = this.num(n.left);
      const r = this.num(n.right);
      if (l.t !== r.t) {
        if (op === K.EqualsEqualsEqualsToken || op === K.ExclamationEqualsEqualsToken) this.reject('MIXED_BIGINT_NUMBER', n, 'strict equality between a BigInt and a number is always false in JavaScript');
        this.note('BigInt compared with a number', true, 'JavaScript compares the mathematical values, as i64 does.');
      }
      if ([K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken, K.EqualsEqualsToken, K.ExclamationEqualsToken].includes(op)) {
        this.note('equality normalized to i64 ==/!=', true, 'Operands are integers, so strict and loose equality coincide.');
      }
      return { t: 'bool', s: `(${l.s} ${cmp} ${r.s})` };
    }
    const arith = { [K.PlusToken]: '+', [K.MinusToken]: '-', [K.AsteriskToken]: '*', [K.PercentToken]: '%', [K.SlashToken]: '/' }[op];
    if (arith) {
      const l = this.num(n.left);
      const r = this.num(n.right);
      if (l.t !== r.t) this.reject('MIXED_BIGINT_NUMBER', n, 'JavaScript throws a TypeError when BigInt and number operands are mixed');
      if (l.t === 'big') {
        this.note('BigInt arithmetic lowered to i64', true, 'Exact: BigInt arithmetic is unbounded, and i64 overflow is excluded by the Dual-SMT overflow obligations.');
        if (arith === '/') this.note('BigInt / lowered to i64 truncating division', true, 'BigInt division truncates toward zero, as i64 division does; b = 0 throws in JavaScript and traps in i64.');
        if (arith === '%') this.note('BigInt % lowered to i64.rem_s', true, 'BigInt % truncates toward zero, as i64.rem_s does.');
        return { t: 'big', s: `(${l.s} ${arith} ${r.s})` };
      }
      if (arith === '/') return this.reject('REAL_DIVISION', n, 'division must be wrapped in Math.floor, Math.trunc or Math.ceil');
      this.note('JavaScript number arithmetic lowered to i64', 'bounded', 'Equal while every intermediate stays within ±(2^53 - 1); i64 overflow is excluded by the Dual-SMT overflow obligations, JavaScript rounding beyond 2^53 is not.');
      if (arith === '%') this.note('% lowered to i64.rem_s', true, 'JavaScript % on integers truncates toward zero, as i64.rem_s does.');
      return { t: 'int', s: `(${l.s} ${arith} ${r.s})` };
    }
    return this.reject('UNSUPPORTED_BINARY_OPERATOR', n, ts.tokenToString(op));
  }
  call(n) {
    const callee = n.expression;
    if (n.arguments.some((a) => a.kind === K.SpreadElement)) this.reject('SPREAD_ARGUMENT', n);
    if (callee.kind === K.PropertyAccessExpression && strip(callee.expression).kind === K.ArrayLiteralExpression && ['some', 'every'].includes(callee.name.text)) {
      return this.arrayPredicate(n, strip(callee.expression), callee.name.text);
    }
    if (isMember(callee, 'Math')) {
      const f = callee.name.text;
      const args = n.arguments;
      if ((f === 'min' || f === 'max') && args.length >= 1) {
        const helper = f === 'min' ? '__min_i64' : '__max_i64';
        this.helpers.add(helper);
        this.note(`Math.${f} lowered to ${helper}`, true, 'Exact on integers.');
        return { t: 'int', s: args.map((a) => this.int(a)).reduce((acc, cur) => `${helper}(${acc}, ${cur})`) };
      }
      if (['floor', 'trunc', 'ceil'].includes(f) && args.length === 1) {
        const a = strip(args[0]);
        if (a.kind === K.BinaryExpression && a.operatorToken.kind === K.SlashToken) {
          const l = this.int(a.left);
          const r = this.int(a.right);
          if (f === 'trunc') {
            this.note('Math.trunc(a / b) lowered to i64 truncating division', true, 'Exact on integers; b = 0 traps in i64 and is non-integer in JavaScript.');
            return { t: 'int', s: `(${l} / ${r})` };
          }
          this.helpers.add('__floordiv_i64');
          this.note(`Math.${f}(a / b) lowered to exact floor division`, true, 'Exact on integers, including negative quotients; b = 0 traps in i64 and is non-integer in JavaScript.');
          return { t: 'int', s: f === 'floor' ? `__floordiv_i64(${l}, ${r})` : `(0n - __floordiv_i64((0n - ${l}), ${r}))` };
        }
        this.note(`Math.${f}(integer) lowered to identity`, true, 'The argument contains no division, so it is already an integer.');
        return { t: 'int', s: this.int(args[0]) };
      }
      if (f === 'abs' && args.length === 1) {
        this.helpers.add('__abs_i64');
        this.note('Math.abs lowered to __abs_i64', true, 'Exact on integers; INT64_MIN is excluded by the overflow obligations.');
        return { t: 'int', s: `__abs_i64(${this.int(args[0])})` };
      }
      return this.reject('UNSUPPORTED_CALL', n, `Math.${f}`);
    }
    if (isMember(callee, 'Number') && n.arguments.length === 1) return this.numberPredicate(callee.name.text, n.arguments[0], n);
    if (callee.kind === K.Identifier && callee.text === 'BigInt' && n.arguments.length === 1) {
      const a = this.num(n.arguments[0]);
      if (a.t === 'int') this.note('BigInt(x) lowered to identity', 'over-i64-domain', 'Exact for integer x; BigInt throws for non-integers, which the i64 ABI does not admit.');
      return { t: 'big', s: a.s };
    }
    if (callee.kind === K.Identifier && callee.text === 'Number' && n.arguments.length === 1) {
      const a = this.num(n.arguments[0]);
      if (a.t === 'big') this.note('Number(bigint) lowered to identity', 'bounded', 'Equal while |value| <= 2^53 - 1; beyond that JavaScript rounds and i64 does not, as for number arithmetic.');
      return { t: 'int', s: a.s };
    }
    if (callee.kind === K.Identifier && callee.text === this.fnName) return this.reject('RECURSION_UNSUPPORTED', n, callee.text);
    if (callee.kind === K.Identifier && this.ctx.deps.has(callee.text)) return this.depCall(callee.text, n);
    return this.reject('UNSUPPORTED_CALL', n, callee.getText(this.sf));
  }
  // A call to a stored capability: its source is lowered once into helper `__dep_<name>`; the prover checks the call against its contract.
  depCall(name, n) {
    const { ctx } = this;
    if (!ctx.depFns.has(name)) {
      const dep = ctx.deps.get(name);
      const deps = new Map(ctx.deps);
      deps.delete(name); // a stored capability cannot reach itself, so cycles are rejected as unknown calls
      let sub;
      try {
        sub = lowerOne(dep.sourceText, dep.fnName, { ...ctx, deps });
      } catch (err) {
        if (err instanceof Rejection) err.detail = `in stored capability ${name}${err.detail ? `: ${err.detail}` : ''}`;
        throw err;
      }
      ctx.depFns.set(name, { params: sub.params, lines: [`  fn __dep_${name}(${sub.params.join(', ')}) {`, ...sub.body, '  }'] });
    }
    const { params } = ctx.depFns.get(name);
    if (n.arguments.length !== params.length) return this.reject('UNSUPPORTED_CALL', n, `${name} takes ${params.length} argument(s) (${params.join(', ')}), got ${n.arguments.length}`);
    this.called.add(name);
    this.note('call to stored capability lowered to verified helper', true, "The stored function body is emitted as an IR helper and runs as stored. Each call must meet the stored capability's preconditions. Its proven postconditions are assumed when they suffice; otherwise its body is proven again inside this capability.");
    // ponytail: stored capabilities return numbers (the crystallize path checks integer returns); a BigInt-returning one would need 'big' here.
    return { t: 'int', s: `__dep_${name}(${n.arguments.map((a) => this.int(a)).join(', ')})` };
  }
  numberPredicate(f, argNode, n) {
    const a = strip(argNode);
    const binding = a.kind === K.Identifier ? this.lookup(a.text, a) : null;
    if (!binding?.scalarId) return this.reject('UNSUPPORTED_CALL', n, `Number.${f} on a non-identifier argument`);
    // Number.isInteger(10n) is false in JavaScript: the i64 eliminations below hold only for numbers.
    if (binding.big) return this.reject('UNSUPPORTED_CALL', n, `Number.${f} on a BigInt`);
    if (f === 'isInteger' || f === 'isFinite') {
      this.note(`Number.${f}(x) eliminated (constant true)`, 'over-i64-domain', 'JavaScript returns false for non-integer or non-finite inputs; the i64 ABI admits only integers, so the branch that rejects them is unreachable over the verified input domain and is not represented.');
      return { t: 'const', v: true };
    }
    if (f === 'isNaN') {
      this.note('Number.isNaN(x) eliminated (constant false)', 'over-i64-domain', 'NaN is not representable in the i64 ABI.');
      return { t: 'const', v: false };
    }
    if (f === 'isSafeInteger') {
      this.note('Number.isSafeInteger(x) lowered to a range check', true, 'Exact for integer inputs: |x| <= 2^53 - 1.');
      return { t: 'bool', s: `((${binding.text} >= -9007199254740991n) && (${binding.text} <= 9007199254740991n))` };
    }
    return this.reject('UNSUPPORTED_CALL', n, `Number.${f}`);
  }
  arrayPredicate(n, arr, method) {
    const fnNode = n.arguments.length === 1 ? strip(n.arguments[0]) : null;
    if (arr.elements.some((e) => e.kind === K.SpreadElement || e.kind === K.OmittedExpression)) this.reject('UNSUPPORTED_ARRAY_PREDICATE', n);
    let parts;
    if (fnNode && isMember(fnNode, 'Number') && POINT_FREE_PREDICATES.has(fnNode.name.text)) {
      // [a, b].every(Number.isInteger): every() passes (element, index, array), and these read only the element.
      const f = fnNode.name.text;
      this.note(`[...].${method}(Number.${f}) expanded over its elements`, true, `Number.${f} reads only its first argument, so passing it by name equals the arrow form applied to each element.`);
      parts = arr.elements.map((el) => this.numberPredicate(f, el, n));
    } else {
      if (!fnNode || ![K.ArrowFunction, K.FunctionExpression].includes(fnNode.kind) || fnNode.parameters.length !== 1 || !ts.isIdentifier(fnNode.parameters[0].name)) {
        return this.reject('UNSUPPORTED_ARRAY_PREDICATE', n);
      }
      let body = fnNode.body;
      if (body.kind === K.Block) {
        if (body.statements.length !== 1 || body.statements[0].kind !== K.ReturnStatement || !body.statements[0].expression) this.reject('UNSUPPORTED_ARRAY_PREDICATE', n);
        body = body.statements[0].expression;
      }
      this.note(`[...].${method}(predicate) expanded over its elements`, true, 'A literal array of scalars with a pure predicate equals the chained ||/&& of the predicate applied to each element.');
      parts = arr.elements.map((el) => {
        const e = strip(el);
        const scalarId = e.kind === K.Identifier && this.lookup(e.text, e).scalarId;
        const v = this.num(el);
        this.scopes.push(new Map([[fnNode.parameters[0].name.text, { text: v.s, scalarId, big: v.t === 'big' }]]));
        const r = this.bool(body);
        this.scopes.pop();
        return r;
      });
    }
    const and = method === 'every';
    return parts.reduce((acc, r) => {
      if (acc.t === 'const') return acc.v === and ? r : acc;
      if (r.t === 'const') return r.v === and ? acc : r;
      return { t: 'bool', s: `(${acc.s} ${and ? '&&' : '||'} ${r.s})` };
    }, { t: 'const', v: and });
  }
  // ---- statements ----------------------------------------------------------------------------
  declare(name, node, big = false) {
    if (this.scopes[this.scopes.length - 1].has(name)) this.reject('REDECLARATION', node, name);
    const text = `__l_${name}_${this.n++}`;
    this.scopes[this.scopes.length - 1].set(name, { text, scalarId: true, mutable: this.assigned.has(name), big });
    return { text, mutable: this.assigned.has(name) };
  }
  block(stmts, out, ind) {
    this.scopes.push(new Map());
    const loop = this.loops[this.loops.length - 1];
    let cur = ind;
    stmts.forEach((s, i) => {
      this.stmt(s, out, cur);
      // After a statement that may break or continue, the rest of the block runs only if it did not.
      if (loop && i < stmts.length - 1 && hasJump(s, JUMPS())) {
        out.push(`${cur}if (${loop.go}) {`);
        cur += '  ';
      }
    });
    while (cur.length > ind.length) {
      cur = cur.slice(2);
      out.push(`${cur}}`);
    }
    this.scopes.pop();
  }
  // for (let i = A; i < B; i++) with integer literals A and B: the body is emitted once per iteration with i constant.
  forLoop(s, out, ind) {
    const init = s.initializer;
    const decl = init?.kind === K.VariableDeclarationList && init.declarations.length === 1 ? init.declarations[0] : null;
    const name = decl && ts.isIdentifier(decl.name) && init.flags & ts.NodeFlags.Let ? decl.name.text : null;
    const start = decl?.initializer ? intLiteral(decl.initializer) : null;
    const cond = s.condition && strip(s.condition);
    const op = cond?.kind === K.BinaryExpression && strip(cond.left).kind === K.Identifier && strip(cond.left).text === name ? cond.operatorToken.kind : null;
    const bound = op ? intLiteral(cond.right) : null;
    const inc = s.incrementor && strip(s.incrementor);
    let step = null;
    if (inc && (inc.kind === K.PostfixUnaryExpression || inc.kind === K.PrefixUnaryExpression) && strip(inc.operand).kind === K.Identifier && strip(inc.operand).text === name) {
      step = inc.operator === K.PlusPlusToken ? 1 : inc.operator === K.MinusMinusToken ? -1 : null;
    } else if (inc?.kind === K.BinaryExpression && strip(inc.left).kind === K.Identifier && strip(inc.left).text === name) {
      const k = intLiteral(inc.right);
      if (k !== null && inc.operatorToken.kind === K.PlusEqualsToken) step = k;
      if (k !== null && inc.operatorToken.kind === K.MinusEqualsToken) step = -k;
    }
    const test = { [K.LessThanToken]: (v) => v < bound, [K.LessThanEqualsToken]: (v) => v <= bound, [K.GreaterThanToken]: (v) => v > bound, [K.GreaterThanEqualsToken]: (v) => v >= bound }[op];
    if (name === null || start === null || bound === null || !test || !step) {
      return this.reject('LOOP_BOUND_NOT_CONSTANT', s, 'write for (let i = 0; i < N; i++) with integer literals, and break for a data-dependent stop');
    }
    const values = [];
    for (let v = start; test(v); v += step) {
      if (values.length === MAX_UNROLL) return this.reject('LOOP_TOO_LONG', s, `more than ${MAX_UNROLL} iterations`);
      values.push(v);
    }
    if (collectAssigned(s.statement).has(name)) return this.reject('LOOP_VARIABLE_ASSIGNED', s, name);
    const body = s.statement.kind === K.Block ? s.statement.statements : [s.statement];
    const usesBreak = hasJump(s.statement, new Set([K.BreakStatement]));
    const usesContinue = hasJump(s.statement, new Set([K.ContinueStatement]));
    const loop = { brk: usesBreak ? `__brk_${this.n++}` : null, cnt: usesContinue ? `__cnt_${this.n++}` : null };
    loop.go = [loop.brk, loop.cnt].filter(Boolean).map((f) => `(${f} == 0n)`).join(' && ');
    if (usesBreak && usesContinue) loop.go = `(${loop.go})`;
    this.note('constant-bound for loop unrolled', true, `Each of the ${values.length} iterations is emitted with the loop variable as a constant; break and continue set flags that skip the rest. The loop bound is checked when unrolling, so no iteration is lost.`);
    if (loop.brk) out.push(`${ind}let mut ${loop.brk} = 0n;`);
    if (loop.cnt) out.push(`${ind}let mut ${loop.cnt} = 0n;`);
    this.loops.push(loop);
    for (const v of values) {
      let at = ind;
      if (loop.brk) {
        out.push(`${ind}if (${loop.brk} == 0n) {`);
        at = `${ind}  `;
      }
      if (loop.cnt) out.push(`${at}${loop.cnt} = 0n;`);
      this.scopes.push(new Map([[name, { text: i64Text(v), scalarId: false, mutable: false }]]));
      this.block(body, out, at);
      this.scopes.pop();
      if (loop.brk) out.push(`${ind}}`);
    }
    this.loops.pop();
  }
  returnValue(node, out, ind) {
    const e = strip(node);
    if (e.kind === K.ConditionalExpression) {
      this.note('conditional return lowered to if/else', true, 'Pure branches; evaluation order is unchanged.');
      out.push(`${ind}if (${this.boolText(this.bool(e.condition))}) {`);
      this.returnValue(e.whenTrue, out, `${ind}  `);
      out.push(`${ind}} else {`);
      this.returnValue(e.whenFalse, out, `${ind}  `);
      out.push(`${ind}}`);
      return;
    }
    out.push(`${ind}return ${this.int(node)};`);
  }
  stmt(s, out, ind) {
    switch (s.kind) {
      case K.Block:
        out.push(`${ind}if (${TRUE}) {`);
        this.block(s.statements, out, `${ind}  `);
        out.push(`${ind}}`);
        return;
      case K.EmptyStatement:
        return;
      case K.VariableStatement: {
        const flags = s.declarationList.flags;
        if (!(flags & ts.NodeFlags.Let) && !(flags & ts.NodeFlags.Const)) this.reject('VAR_DECLARATION', s);
        for (const d of s.declarationList.declarations) {
          if (!ts.isIdentifier(d.name)) this.reject('DESTRUCTURING', d);
          if (!d.initializer) this.reject('UNINITIALIZED_DECLARATION', d);
          const init = strip(d.initializer);
          if (init.kind === K.ConditionalExpression) {
            this.note('conditional initializer lowered to if/else assignment', true, 'Pure branches.');
            const cond = this.boolText(this.bool(init.condition));
            const whenFalse = this.num(init.whenFalse);
            const whenTrue = this.num(init.whenTrue);
            if (whenFalse.t !== whenTrue.t) this.reject('MIXED_BIGINT_NUMBER', init, 'the branches give a BigInt and a number');
            const v = this.declare(d.name.text, d, whenTrue.t === 'big');
            this.scopes[this.scopes.length - 1].get(d.name.text).mutable = true;
            out.push(`${ind}let mut ${v.text} = ${whenFalse.s};`, `${ind}if (${cond}) { ${v.text} = ${whenTrue.s}; }`);
            continue;
          }
          const value = this.num(d.initializer);
          const v = this.declare(d.name.text, d, value.t === 'big');
          out.push(`${ind}let ${v.mutable ? 'mut ' : ''}${v.text} = ${value.s};`);
        }
        return;
      }
      case K.IfStatement: {
        out.push(`${ind}if (${this.boolText(this.bool(s.expression))}) {`);
        this.block(s.thenStatement.kind === K.Block ? s.thenStatement.statements : [s.thenStatement], out, `${ind}  `);
        if (s.elseStatement) {
          out.push(`${ind}} else {`);
          this.block(s.elseStatement.kind === K.Block ? s.elseStatement.statements : [s.elseStatement], out, `${ind}  `);
        }
        out.push(`${ind}}`);
        return;
      }
      case K.ForStatement:
        return this.forLoop(s, out, ind);
      case K.WhileStatement:
      case K.DoStatement:
        return this.reject('UNBOUNDED_LOOP', s, 'write for (let i = 0; i < N; i++) with an integer literal N, and break for a data-dependent stop');
      case K.BreakStatement:
      case K.ContinueStatement: {
        const loop = this.loops[this.loops.length - 1];
        if (!loop || s.label) return this.reject('UNSUPPORTED_JUMP', s);
        out.push(`${ind}${s.kind === K.BreakStatement ? loop.brk : loop.cnt} = 1n;`);
        return;
      }
      case K.ReturnStatement:
        if (!s.expression) this.reject('RETURN_WITHOUT_VALUE', s);
        this.returnValue(s.expression, out, ind);
        return;
      case K.ExpressionStatement: {
        const e = strip(s.expression);
        const target = (id) => {
          if (id.kind !== K.Identifier) this.reject('NON_IDENTIFIER_ASSIGNMENT', e);
          const b = this.lookup(id.text, id);
          if (!b.mutable) this.reject('ASSIGNMENT_TO_IMMUTABLE', e, id.text);
          return b;
        };
        // A variable keeps its kind (number or BigInt); JavaScript would throw on x += y across kinds.
        const sameKind = (b, node) => {
          const r = this.num(node);
          if (r.t !== (b.big ? 'big' : 'int')) this.reject('MIXED_BIGINT_NUMBER', e, 'assignment changes a variable between BigInt and number');
          return r.s;
        };
        if (e.kind === K.BinaryExpression) {
          const op = e.operatorToken.kind;
          if (op === K.EqualsToken) {
            const b = target(e.left);
            out.push(`${ind}${b.text} = ${sameKind(b, e.right)};`);
            return;
          }
          if (op === K.SlashEqualsToken) {
            const b = target(e.left);
            if (!b.big) return this.reject('REAL_DIVISION', e, 'division must be wrapped in Math.floor, Math.trunc or Math.ceil');
            const rhs = sameKind(b, e.right);
            this.note('compound assignment expanded', true, 'x op= y is x = x op y.');
            this.note('BigInt / lowered to i64 truncating division', true, 'BigInt division truncates toward zero, as i64 division does; b = 0 throws in JavaScript and traps in i64.');
            out.push(`${ind}${b.text} = (${b.text} / ${rhs});`);
            return;
          }
          const compound = { [K.PlusEqualsToken]: '+', [K.MinusEqualsToken]: '-', [K.AsteriskEqualsToken]: '*', [K.PercentEqualsToken]: '%' }[op];
          if (compound) {
            this.note('compound assignment expanded', true, 'x op= y is x = x op y.');
            const b = target(e.left);
            out.push(`${ind}${b.text} = (${b.text} ${compound} ${sameKind(b, e.right)});`);
            return;
          }
        }
        if ((e.kind === K.PrefixUnaryExpression || e.kind === K.PostfixUnaryExpression) && [K.PlusPlusToken, K.MinusMinusToken].includes(e.operator)) {
          this.note('increment/decrement statement expanded', true, 'x++ as a statement is x = x + 1.');
          const t = target(strip(e.operand)).text;
          out.push(`${ind}${t} = (${t} ${e.operator === K.PlusPlusToken ? '+' : '-'} 1n);`);
          return;
        }
        return this.reject('UNSUPPORTED_EXPRESSION_STATEMENT', s);
      }
      default:
        return this.reject('UNSUPPORTED_STATEMENT', s, K[s.kind]);
    }
  }
}

function collectAssigned(fnNode) {
  const names = new Set();
  const visit = (n) => {
    if (n.kind === K.BinaryExpression && n.operatorToken.kind >= K.FirstAssignment && n.operatorToken.kind <= K.LastAssignment && strip(n.left).kind === K.Identifier) names.add(strip(n.left).text);
    if ((n.kind === K.PrefixUnaryExpression || n.kind === K.PostfixUnaryExpression) && [K.PlusPlusToken, K.MinusMinusToken].includes(n.operator) && strip(n.operand).kind === K.Identifier) names.add(strip(n.operand).text);
    ts.forEachChild(n, visit);
  };
  visit(fnNode);
  return names;
}

function lowerOne(sourceText, fnName, ctx) {
  const sf = ts.createSourceFile('agent.js', String(sourceText), ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const diag = sf.parseDiagnostics || [];
  if (diag.length > 0) throw new Rejection('SYNTAX_ERROR', null, null, ts.flattenDiagnosticMessageText(diag[0].messageText, ' '));
  const fn = sf.statements.find((s) => s.kind === K.FunctionDeclaration && s.name?.text === fnName);
  if (!fn || !fn.body) throw new Rejection('FUNCTION_NOT_FOUND', null, null, fnName);
  if (fn.asteriskToken || fn.modifiers?.some((m) => m.kind === K.AsyncKeyword)) throw new Rejection('GENERATOR_OR_ASYNC', fn, sf);
  if (ISLX_RESERVED.has(fnName)) throw new Rejection('RESERVED_NAME', fn, sf, fnName);
  const params = fn.parameters.map((p) => {
    if (!ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken) throw new Rejection('NON_SCALAR_PARAMETER', p, sf);
    if (ISLX_RESERVED.has(p.name.text)) throw new Rejection('RESERVED_NAME', p, sf, p.name.text);
    return p.name.text;
  });
  if (params.length === 0 || params.length > 8) throw new Rejection('UNSUPPORTED_ARITY', fn, sf, String(params.length));
  const assigned = collectAssigned(fn.body);
  const low = new Lowerer(sf, params, assigned, fnName, ctx);
  const body = [];
  for (const p of params) body.push(`    let ${assigned.has(p) ? 'mut ' : ''}__in_${p} = i64(${p});`);
  low.note('parameters bound as i64', 'over-i64-domain', 'Inputs are signed 64-bit integers; JavaScript callers passing non-integers are outside the verified domain.');
  low.block(fn.body.statements, body, '    ');
  return { params, body, called: low.called };
}

/**
 * Lowers function `fnName` in `sourceText`. Returns `{ ok: true, implementationBlock, params, transformations, deps, directDeps }`
 * or `{ ok: false, code: 'LOWERING_UNSUPPORTED', construct, detail, excerpt, line }`.
 * `deps` are stored capabilities the code may call by `jsName`: `[{ jsName, fnName, sourceText }]`. The result's `deps`
 * lists every one inlined (transitively), `directDeps` the ones `fnName` itself calls.
 */
export function lowerJsFunctionStructured(sourceText, fnName, { deps = [] } = {}) {
  const ctx = { deps: new Map(deps.map((d) => [d.jsName, d])), depFns: new Map(), helpers: new Set(), transforms: new Map() };
  try {
    const { params, body, called } = lowerOne(sourceText, fnName, ctx);
    const implementationBlock = [
      'implementation {',
      ...[...ctx.helpers].sort().flatMap((h) => HELPERS[h]),
      ...[...ctx.depFns.values()].flatMap((d) => d.lines),
      `  export fn ${fnName}(${params.join(', ')}) {`,
      ...body,
      '  }',
      '}',
    ].join('\n');
    return { ok: true, fnName, params, implementationBlock, transformations: [...ctx.transforms.values()], deps: [...ctx.depFns.keys()], directDeps: [...called] };
  } catch (err) {
    if (!(err instanceof Rejection)) throw err;
    return { ok: false, code: 'LOWERING_UNSUPPORTED', construct: err.construct, detail: err.detail, excerpt: err.excerpt, line: err.line, reason: `Unsupported construct ${err.construct}${err.detail ? ` (${err.detail})` : ''}` };
  }
}
