/**
 * Python 3 target emitted from the verified ProgramIR (the same IR that the Dual-SMT proof and
 * the Wasm backend consume). Mirrors the Wasm i64 backend: two's-complement wrapping, i64.div_s /
 * i64.rem_s traps, block-scoped `let`, implicit `return 0`. Any IR node the Wasm backend would not
 * accept is rejected here too, so the emitter never guesses.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

export const PYTHON_EMITTER_ID = `islx-ir-python/1.0.0+${createHash('sha256').update(readFileSync(new URL(import.meta.url))).digest('hex').slice(0, 16)}`;

const PY_RESERVED = new Set(['False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'try', 'while', 'with', 'yield']);
const CMP = { '===': '==', '==': '==', '!==': '!=', '!=': '!=', '<': '<', '<=': '<=', '>': '>', '>=': '>=' };
const WRAPPED = { '+': '+', '-': '-', '*': '*', '&': '&', '|': '|', '^': '^' };
const INTRINSIC_BINARY = { i64_wrap_add: '+', i64_wrap_sub: '-', i64_wrap_mul: '*', i64_wrap_div: '/', i64_wrap_mod: '%', i64_and: '&', i64_or: '|', i64_xor: '^', i64_shl: '<<', i64_shr: '>>', i64_ushr: '>>>' };
const INTRINSIC_CMP = { i64_eq: '==', i64_lt: '<', i64_lte: '<=', i64_gt: '>', i64_gte: '>=' };

const PRELUDE = [
  '# Generated from verified ProgramIR by islx-ir-python. Do not edit.',
  '_U64 = 0xFFFFFFFFFFFFFFFF',
  'def _w(x):',
  '    x &= _U64',
  '    return x - (1 << 64) if x >> 63 else x',
  'def _div(a, b):',
  "    if b == 0 or (a == -(1 << 63) and b == -1): raise ArithmeticError('i64.div_s trap')",
  '    q = abs(a) // abs(b)',
  '    return q if (a < 0) == (b < 0) else -q',
  'def _rem(a, b):',
  "    if b == 0: raise ArithmeticError('i64.rem_s trap')",
  '    r = abs(a) % abs(b)',
  '    return -r if a < 0 else r',
  'def _arg(x):',
  "    if type(x) is not int: raise TypeError('i64 argument required')",
  '    return _w(x)',
];

class Emitter {
  constructor(fnNames) {
    this.fnNames = fnNames;
    this.lines = [];
    this.scopes = [];
    this.counter = 0;
  }
  fail(msg) {
    throw new Error(`PY_EMIT_UNSUPPORTED: ${msg}`);
  }
  declare(name) {
    const py = `v_${name.replace(/\W/g, '_')}_${this.counter++}`;
    this.scopes[this.scopes.length - 1].set(name, py);
    return py;
  }
  resolve(name) {
    for (let i = this.scopes.length - 1; i >= 0; i -= 1) if (this.scopes[i].has(name)) return this.scopes[i].get(name);
    return this.fail(`undeclared identifier '${name}'`);
  }
  binary(op, l, r) {
    if (WRAPPED[op]) return `_w((${l}) ${WRAPPED[op]} (${r}))`;
    if (op === '/') return `_div(${l}, ${r})`;
    if (op === '%') return `_rem(${l}, ${r})`;
    if (op === '<<') return `_w((${l}) << ((${r}) & 63))`;
    if (op === '>>') return `((${l}) >> ((${r}) & 63))`;
    if (op === '>>>') return `_w(((${l}) & _U64) >> ((${r}) & 63))`;
    if (CMP[op]) return `(1 if (${l}) ${CMP[op]} (${r}) else 0)`;
    return this.fail(`binary operator '${op}'`);
  }
  // Mirrors WasmEmitter.emitCondI32: comparisons and `!` are tested directly, anything else is `!= 0`.
  cond(e) {
    if (e?.kind === 'BinaryExpr' && CMP[e.op]) return `(${this.expr(e.left)}) ${CMP[e.op]} (${this.expr(e.right)})`;
    if (e?.kind === 'CallExpr' && INTRINSIC_CMP[e.callee] && (e.args || []).length === 2) return `(${this.expr(e.args[0])}) ${INTRINSIC_CMP[e.callee]} (${this.expr(e.args[1])})`;
    if (e?.kind === 'UnaryExpr' && e.op === '!') return `(${this.expr(e.argument)}) == 0`;
    return `(${this.expr(e)}) != 0`;
  }
  expr(e) {
    switch (e?.kind) {
      case 'Literal': {
        if (!['int', 'bigint'].includes(e.literalType)) return this.fail(`literal type '${e.literalType}'`);
        return BigInt.asIntN(64, BigInt(e.value)).toString();
      }
      case 'Identifier':
        return this.resolve(e.name);
      case 'UnaryExpr':
        if (e.op === '-') return `_w(-(${this.expr(e.argument)}))`;
        if (e.op === '!') return `(1 if (${this.expr(e.argument)}) == 0 else 0)`;
        if (e.op === '~') return `_w(~(${this.expr(e.argument)}))`;
        return this.fail(`unary operator '${e.op}'`);
      case 'BinaryExpr':
        if (e.op === '&&') return `(1 if (${this.cond(e.left)}) and (${this.cond(e.right)}) else 0)`;
        if (e.op === '||') return `(1 if (${this.cond(e.left)}) or (${this.cond(e.right)}) else 0)`;
        return this.binary(e.op, this.expr(e.left), this.expr(e.right));
      case 'ConditionalExpr':
        return `((${this.expr(e.consequent)}) if (${this.cond(e.test)}) else (${this.expr(e.alternate)}))`;
      case 'CallExpr': {
        const args = (e.args || []).map((a) => this.expr(a));
        if (['i64', 'to_int', 'i64_to_num'].includes(e.callee) && args.length === 1) return args[0];
        if (e.callee === 'i64_wrap_neg' && args.length === 1) return `_w(-(${args[0]}))`;
        if (INTRINSIC_BINARY[e.callee] && args.length === 2) return this.binary(INTRINSIC_BINARY[e.callee], args[0], args[1]);
        if (INTRINSIC_CMP[e.callee] && args.length === 2) return `(1 if (${args[0]}) ${INTRINSIC_CMP[e.callee]} (${args[1]}) else 0)`;
        if (this.fnNames.has(e.callee)) {
          if (args.length !== this.fnNames.get(e.callee)) return this.fail(`arity of '${e.callee}'`);
          return `f_${e.callee}(${args.join(', ')})`;
        }
        return this.fail(`call to '${e.callee}'`);
      }
      default:
        return this.fail(`expression kind '${e?.kind}'`);
    }
  }
  block(stmts, indent) {
    this.scopes.push(new Map());
    const start = this.lines.length;
    for (const s of stmts || []) this.stmt(s, indent);
    if (this.lines.length === start) this.lines.push(`${indent}pass`);
    this.scopes.pop();
  }
  stmt(s, indent) {
    const push = (l) => this.lines.push(`${indent}${l}`);
    switch (s?.kind) {
      case 'LetStmt': {
        const value = this.expr(s.init); // initializer sees the outer binding, as in the Wasm backend
        push(`${this.declare(s.name)} = ${value}`);
        return;
      }
      case 'AssignStmt':
        if (s.target?.kind !== 'Identifier') return this.fail('non-identifier assignment');
        push(`${this.resolve(s.target.name)} = ${this.expr(s.value)}`);
        return;
      case 'IfStmt':
        push(`if ${this.cond(s.test)}:`);
        this.block(s.consequent, `${indent}    `);
        if (s.alternate && s.alternate.length > 0) {
          push('else:');
          this.block(s.alternate, `${indent}    `);
        }
        return;
      case 'WhileStmt':
        push(`while ${this.cond(s.test)}:`);
        this.block(s.body, `${indent}    `);
        return;
      case 'ReturnStmt':
        push(`return ${s.argument ? this.expr(s.argument) : '0'}`);
        return;
      case 'ExprStmt':
        push(`_ = ${this.expr(s.expression)}`);
        return;
      default:
        this.fail(`statement kind '${s?.kind}'`);
    }
  }
}

/** Emits a Python 3 module exposing every exported IR function under its own name. */
export function emitPythonFromProgramIr(programIr) {
  try {
    if (programIr?.kind !== 'Program') throw new Error('PY_EMIT_UNSUPPORTED: not a ProgramIR');
    if ((programIr.stateDecls || []).length > 0) throw new Error('PY_EMIT_UNSUPPORTED: module state');
    const fns = programIr.functions || [];
    const em = new Emitter(new Map(fns.map((f) => [f.name, (f.params || []).length])));
    for (const fn of fns) {
      if (!/^[A-Za-z_]\w*$/.test(fn.name)) em.fail(`function name '${fn.name}'`);
      em.scopes = [new Map()];
      const pyParams = (fn.params || []).map((p) => em.declare(p));
      em.lines.push(`def f_${fn.name}(${pyParams.join(', ')}):`);
      em.block(fn.body, '    ');
      em.lines.push('    return 0');
      if (fn.exported) {
        if (PY_RESERVED.has(fn.name) || fn.name.startsWith('_')) em.fail(`exported name '${fn.name}'`);
        const ps = (fn.params || []).map((_, i) => `a${i}`);
        em.lines.push(`def ${fn.name}(${ps.join(', ')}):`, `    return f_${fn.name}(${ps.map((a) => `_arg(${a})`).join(', ')})`);
      }
    }
    return { ok: true, source: `${[...PRELUDE, ...em.lines].join('\n')}\n`, emitter: PYTHON_EMITTER_ID };
  } catch (err) {
    return { ok: false, error: String(err.message || err), emitter: PYTHON_EMITTER_ID };
  }
}

const RUNNER = [
  'import json, sys',
  'src = sys.stdin.readline()',
  'try:',
  "    code = compile(json.loads(src), 'islx_capability.py', 'exec')",
  'except SyntaxError as e:',
  "    print(json.dumps({'compile': False, 'error': str(e)})); sys.exit(0)",
  'ns = {}',
  'exec(code, ns)',
  'fn = ns.get(sys.argv[1])',
  'out = []',
  'for v in json.loads(sys.stdin.readline()):',
  '    try:',
  "        out.append({'ok': True, 'value': str(fn(*v))})",
  '    except Exception as e:',
  "        out.append({'ok': False, 'trap': type(e).__name__ + ': ' + str(e)})",
  "print(json.dumps({'compile': True, 'python': sys.version.split()[0], 'results': out}))",
].join('\n');

/**
 * Compiles and runs a Python module in an isolated interpreter (`-I`: no user site, no cwd on path).
 * Returns per-vector values as BigInt, or the trap text. Never throws.
 */
export function runPythonTarget(source, fnName, vectors, { timeoutMs = 20_000 } = {}) {
  const proc = spawnSync('python3', ['-I', '-c', RUNNER, fnName], {
    input: `${JSON.stringify(source)}\n${JSON.stringify(vectors)}\n`,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (proc.error || proc.status !== 0) {
    return { ok: false, compileOk: false, error: String(proc.error?.message || proc.stderr || `exit ${proc.status}`).trim().split('\n').slice(-1)[0] };
  }
  const out = JSON.parse(proc.stdout);
  if (!out.compile) return { ok: false, compileOk: false, error: out.error };
  return {
    ok: true,
    compileOk: true,
    python: out.python,
    results: out.results.map((r) => (r.ok ? { ok: true, value: BigInt(r.value) } : { ok: false, trap: r.trap })),
  };
}
