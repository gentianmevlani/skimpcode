/**
 * Rewrites a function with yes/no values, text options, object fields, one-line helpers or throws as whole-number code,
 * which is all that can be proven. Yes is 1, no is 0, and each text has a number of its own.
 *
 * What comes out returns 1 when the rules hold for what the function does with its input, and 0 when they do not, so a
 * throw can be judged like a result. Anything that is not read here is declined: code runs only after all of it was read.
 */
import { createRequire } from 'node:module';

const ts = createRequire(import.meta.url)('typescript');
const K = ts.SyntaxKind;
/** Rewritten code can grow with each comparison of two yes/no values. */
const MAX_LENGTH = 50_000;

/** Why a function or rule cannot be checked, for a person. */
export class CannotCheck extends Error {}

const strip = (n) => {
  while (ts.isParenthesizedExpression(n)) n = n.expression;
  return n;
};
const short = (n) => n.getText().replace(/\s+/g, ' ').slice(0, 80);
const SCALAR = new Set(['number', 'bool', 'text']);

/** What a type allows: a number, yes/no, some texts, or an object with fields of those. `other` cannot be proven. */
export function readType(node, types, depth = 0) {
  if (!node || node.kind === K.NumberKeyword) return { kind: 'number' };
  const other = { kind: 'other', text: short(node) };
  if (depth > 8) return other;
  if (node.kind === K.BooleanKeyword) return { kind: 'bool' };
  if (ts.isParenthesizedTypeNode(node)) return readType(node.type, types, depth + 1);
  if (ts.isLiteralTypeNode(node)) return ts.isStringLiteral(node.literal) ? { kind: 'text', options: [node.literal.text] } : other;
  if (ts.isUnionTypeNode(node)) {
    const parts = node.types.map((t) => readType(t, types, depth + 1));
    return parts.every((p) => p.kind === 'text') ? { kind: 'text', options: [...new Set(parts.flatMap((p) => p.options))] } : other;
  }
  if (ts.isTypeReferenceNode(node)) {
    const found = ts.isIdentifier(node.typeName) && !node.typeArguments ? types.get(node.typeName.text) : null;
    if (found?.length !== 1 || found[0].typeParameters || found[0].heritageClauses) return other;
    return readType(ts.isInterfaceDeclaration(found[0]) ? found[0] : found[0].type, types, depth + 1);
  }
  if (ts.isTypeLiteralNode(node) || ts.isInterfaceDeclaration(node)) {
    const fields = new Map();
    for (const m of node.members) {
      if (!m.name || !ts.isIdentifier(m.name)) continue;
      const type = ts.isPropertySignature(m) && m.type && !m.questionToken && !fields.has(m.name.text) ? readType(m.type, types, depth + 1) : other;
      fields.set(m.name.text, SCALAR.has(type.kind) ? type : { kind: 'other', text: short(m) });
    }
    return { kind: 'object', fields };
  }
  return other;
}

/** The value of a literal and its kind, or null. */
export function readLiteral(node) {
  const n = strip(node);
  if (n.kind === K.TrueKeyword || n.kind === K.FalseKeyword) return { kind: 'bool', value: n.kind === K.TrueKeyword };
  if (ts.isStringLiteral(n)) return { kind: 'text', value: n.text };
  const minus = ts.isPrefixUnaryExpression(n) && n.operator === K.MinusToken;
  const digits = minus ? strip(n.operand) : n;
  if (!ts.isNumericLiteral(digits) || !Number.isSafeInteger(Number(digits.text))) return null;
  return { kind: 'number', value: minus ? 0 - Number(digits.text) : Number(digits.text) };
}

const COMPARE = new Map([[K.LessThanToken, '<'], [K.LessThanEqualsToken, '<='], [K.GreaterThanToken, '>'], [K.GreaterThanEqualsToken, '>=']]);
const EQUAL = new Map([[K.EqualsEqualsToken, true], [K.EqualsEqualsEqualsToken, true], [K.ExclamationEqualsToken, false], [K.ExclamationEqualsEqualsToken, false]]);
const MATH = new Map([[K.PlusToken, '+'], [K.MinusToken, '-'], [K.AsteriskToken, '*'], [K.PercentToken, '%'], [K.SlashToken, '/']]);
const ASSIGN = new Map([[K.PlusEqualsToken, '+'], [K.MinusEqualsToken, '-'], [K.AsteriskEqualsToken, '*'], [K.PercentEqualsToken, '%']]);
const MATH_CALLS = new Set(['min', 'max', 'abs', 'floor', 'ceil', 'trunc']);
const NUMBER_CALLS = new Set(['isInteger', 'isFinite', 'isSafeInteger', 'isNaN']);
const ERRORS = new Set(['Error', 'TypeError', 'RangeError']);

/** Two yes/no conditions with the same answer. */
export const sameAnswer = (l, r, and = '&&', or = '||', not = '!') => `((${l} ${and} ${r}) ${or} (${not}(${l}) ${and} ${not}(${r})))`;

const endsWithAnswer = (statements) => {
  const last = statements.at(-1);
  if (!last) return false;
  if (ts.isReturnStatement(last) || ts.isThrowStatement(last)) return true;
  if (ts.isBlock(last)) return endsWithAnswer(last.statements);
  return ts.isIfStatement(last) && Boolean(last.elseStatement) && endsWithAnswer([last.thenStatement]) && endsWithAnswer([last.elseStatement]);
};

export class Encoder {
  /**
   * `fn` as the prover reads it: `node`, `params`, `types`, `result` and `helpers`, the other functions of the file.
   * `plain` when only numbers go in: they keep their names, for the translator to read the function as it is.
   */
  constructor(fn, plain = false) {
    this.fn = fn;
    this.plain = plain;
    this.prefix = 'v';
    while (fn.params.some((p) => p.startsWith(this.prefix))) this.prefix += '_';
    /** The whole numbers that go in: each parameter, or each field of one that is read. */
    this.slots = [];
    this.used = new Map();
    this.texts = new Map();
    this.locals = 0;
    fn.types.forEach((type, i) => { if (SCALAR.has(type.kind)) this.slot(i); });
  }

  slot(param, field = null) {
    const of = this.fn.types[param];
    const type = field === null ? of : of.kind === 'object' ? of.fields.get(field) : null;
    if (!type || !SCALAR.has(type.kind)) return null;
    const found = this.slots.find((s) => s.param === param && s.field === field);
    if (found) return found;
    const path = field === null ? this.fn.params[param] : `${this.fn.params[param]}.${field}`;
    const slot = { param, field, path, ...type, name: this.plain ? path : `p${this.slots.length}` };
    slot.codes = type.options?.map((t) => this.code(t));
    this.slots.push(slot);
    return slot;
  }

  code(text) {
    if (!this.texts.has(text)) this.texts.set(text, this.texts.size);
    return this.texts.get(text);
  }

  /** What each number that goes in can be, for the solvers. */
  domain() {
    return this.slots.flatMap((s) => {
      const codes = s.kind === 'bool' ? [0, 1] : s.codes;
      return codes ? [`(${codes.map((c) => `input.${s.name} == ${c}`).join(' or ')})`] : [];
    });
  }

  /** The values that numbers stand for, one for each slot, or null when they stand for none. */
  decode(numbers) {
    const out = [];
    for (const [i, s] of this.slots.entries()) {
      const n = numbers[i];
      if (s.kind === 'number') out.push(n);
      else if (s.kind === 'bool' && (n === 0 || n === 1)) out.push(n === 1);
      else if (s.kind === 'text' && s.codes.includes(n)) out.push(s.options[s.codes.indexOf(n)]);
      else return null;
    }
    return out;
  }

  /** The arguments for the function itself. */
  args(values) {
    const args = this.fn.types.map((t) => (t.kind === 'object' ? {} : undefined));
    this.slots.forEach((s, i) => {
      if (s.field === null) args[s.param] = values[i];
      else args[s.param][s.field] = values[i];
    });
    return args;
  }

  /** The body of the rewritten function. `holds(result)` and `mayThrow` are conditions on the slots. */
  body(holds, mayThrow) {
    this.out = [];
    this.holds = holds;
    this.mayThrow = mayThrow;
    const env = { names: new Map(), parent: null };
    this.fn.params.forEach((name, i) => {
      const type = this.fn.types[i];
      if (type.kind === 'object') env.names.set(name, { kind: 'object', param: i });
      else if (!SCALAR.has(type.kind)) env.names.set(name, { kind: 'other' });
      // A copy: the rules are about what was passed in, whatever the function does with its parameter.
      else env.names.set(name, { kind: type.kind, text: this.local(this.slot(i).name), changes: true });
    });
    const { body } = this.fn.node;
    if (ts.isBlock(body)) {
      this.block(body.statements, env);
      if (!endsWithAnswer(body.statements)) throw new CannotCheck(`\`${this.fn.name}\` can end without a return. Give every way through it one.`);
    } else this.answer(body, env);
    return this.out.join('\n');
  }

  no(node, why = '') {
    throw new CannotCheck(`\`${this.fn.name}\` uses something that cannot be proven yet: \`${short(node)}\`${why ? ` (${why})` : ''}.`);
  }

  push(line) {
    this.length = (this.length ?? 0) + line.length;
    if (this.length > MAX_LENGTH) throw new CannotCheck(`\`${this.fn.name}\` gets too large to prove.`);
    this.out.push(line);
  }

  local(value) {
    const name = `${this.prefix}${this.locals++}`;
    this.push(`let ${name} = ${value};`);
    return name;
  }

  lookup(node, env) {
    for (let e = env; e; e = e.parent) if (e.names.has(node.text)) return e.names.get(node.text) ?? this.no(node, 'used before it is declared');
    return null;
  }

  // ---- expressions: { kind: 'number' | 'text', text } or { kind: 'bool', cond } ----

  read(node, env) {
    const n = strip(node);
    const literal = ts.isPrefixUnaryExpression(n) ? null : readLiteral(n);
    if (literal?.kind === 'bool') return { kind: 'bool', cond: literal.value ? '(1 === 1)' : '(1 === 0)' };
    if (literal?.kind === 'text') return { kind: 'text', text: `${this.code(literal.value)}` };
    if (literal) return { kind: 'number', text: `${literal.value}` };
    if (ts.isNumericLiteral(n)) this.no(n, 'only whole numbers');
    if (ts.isIdentifier(n)) {
      const v = this.lookup(n, env);
      if (!v || !SCALAR.has(v.kind)) this.no(n);
      return this.stored(v.kind, v.text);
    }
    if (ts.isPropertyAccessExpression(n)) {
      const of = !n.questionDotToken && ts.isIdentifier(n.expression) ? this.lookup(n.expression, env) : null;
      const slot = of?.kind === 'object' && ts.isIdentifier(n.name) ? this.slot(of.param, n.name.text) : null;
      if (!slot) this.no(n);
      return this.stored(slot.kind, slot.name);
    }
    if (ts.isPrefixUnaryExpression(n)) {
      if (n.operator === K.ExclamationToken) return { kind: 'bool', cond: `!(${this.cond(n.operand, env)})` };
      if (n.operator === K.MinusToken) return { kind: 'number', text: `(0 - ${this.number(n.operand, env)})` };
      this.no(n);
    }
    if (ts.isConditionalExpression(n)) {
      const name = this.local(0);
      return this.stored(this.put(n, env, (text) => `${name} = ${text};`), name);
    }
    if (ts.isBinaryExpression(n)) return this.binary(n, env);
    if (ts.isCallExpression(n)) return this.call(n, env);
    return this.no(n);
  }

  stored(kind, text) {
    return kind === 'bool' ? { kind, cond: `(${text} === 1)` } : { kind, text };
  }

  number(node, env) {
    const r = this.read(node, env);
    return r.kind === 'number' ? r.text : this.no(node, 'a number is needed here');
  }

  shortCircuit(op, leftCond, readRight) {
    const saved = this.out;
    const rightOut = [];
    this.out = rightOut;
    let rightCond;
    try {
      rightCond = readRight();
    } finally {
      this.out = saved;
    }
    const token = ts.tokenToString(op);
    if (!rightOut.length) return `(${leftCond} ${token} ${rightCond})`;
    const isAnd = op === K.AmpersandAmpersandToken;
    const out = this.local(isAnd ? 0 : 1);
    this.push(`if (${isAnd ? leftCond : `!(${leftCond})`}) {`);
    for (const line of rightOut) this.out.push(line);
    this.push(`if (${rightCond}) { ${out} = 1; } else { ${out} = 0; }`);
    this.push('}');
    return `(${out} === 1)`;
  }

  /** What `if` makes of it. */
  cond(node, env) {
    const n = strip(node);
    if (ts.isBinaryExpression(n) && [K.AmpersandAmpersandToken, K.BarBarToken].includes(n.operatorToken.kind)) {
      const left = this.cond(n.left, env);
      return this.shortCircuit(n.operatorToken.kind, left, () => this.cond(n.right, env));
    }
    const r = this.read(n, env);
    if (r.kind === 'text') this.no(node, 'compare the text with an option');
    return r.kind === 'bool' ? r.cond : `(${r.text} !== 0)`;
  }

  binary(n, env) {
    const op = n.operatorToken.kind;
    if (MATH.has(op)) return { kind: 'number', text: `(${this.number(n.left, env)} ${MATH.get(op)} ${this.number(n.right, env)})` };
    if (COMPARE.has(op)) return { kind: 'bool', cond: `(${this.number(n.left, env)} ${COMPARE.get(op)} ${this.number(n.right, env)})` };
    if (op === K.AmpersandAmpersandToken || op === K.BarBarToken) {
      const l = this.read(n.left, env);
      if (l.kind !== 'bool') this.no(n, 'both sides have to be yes/no');
      return {
        kind: 'bool',
        cond: this.shortCircuit(op, l.cond, () => {
          const r = this.read(n.right, env);
          if (r.kind !== 'bool') this.no(n, 'both sides have to be yes/no');
          return r.cond;
        }),
      };
    }
    if (!EQUAL.has(op)) this.no(n);
    const [l, r] = [this.read(n.left, env), this.read(n.right, env)];
    if (l.kind !== r.kind) this.no(n, 'the two sides are of different kinds');
    if (l.kind !== 'bool') return { kind: 'bool', cond: `(${l.text} ${EQUAL.get(op) ? '===' : '!=='} ${r.text})` };
    const same = sameAnswer(l.cond, r.cond);
    return { kind: 'bool', cond: EQUAL.get(op) ? same : `!(${same})` };
  }

  call(n, env) {
    const callee = n.expression;
    if (n.questionDotToken || n.arguments.some(ts.isSpreadElement)) this.no(n);
    if (ts.isPropertyAccessExpression(callee) && !callee.questionDotToken && ts.isIdentifier(callee.expression) && !this.lookup(callee.expression, env)) {
      const [on, name] = [callee.expression.text, callee.name.text];
      if (on === 'Math' && MATH_CALLS.has(name) && n.arguments.length > 0) return { kind: 'number', text: `Math.${name}(${n.arguments.map((a) => this.number(a, env)).join(', ')})` };
      if (on === 'Number' && NUMBER_CALLS.has(name) && n.arguments.length === 1) return { kind: 'bool', cond: `Number.${name}(${this.local(this.number(n.arguments[0], env))})` };
    }
    if (!ts.isIdentifier(callee)) this.no(n);
    const helper = this.lookup(callee, env) ? null : this.fn.helpers.get(callee.text);
    if (!helper) this.no(n, `\`${callee.text}\` is not a function of this file`);
    return this.inline(helper, n, env);
  }

  /** A helper in the place where it is called. Its arguments get a name first, so each is worked out once. */
  inline(helper, n, env) {
    const { node, name, types, params } = helper;
    this.stack ??= [this.fn.name];
    if (this.stack.includes(name)) this.no(n, `\`${name}\` calls itself`);
    if (helper.problem || helper.reassigned) this.no(n, helper.problem || `\`${name}\` is changed somewhere`);
    const only = ts.isBlock(node.body) ? (node.body.statements.length === 1 && ts.isReturnStatement(node.body.statements[0]) ? node.body.statements[0].expression : null) : node.body;
    if (!only) this.no(n, `\`${name}\` has to be one return`);
    if (n.arguments.length > params.length) this.no(n);
    const names = new Map();
    params.forEach((param, i) => {
      const given = n.arguments[i] ?? node.parameters[i].initializer;
      if (!given) this.no(n, `\`${param}\` is missing`);
      const value = this.local(0);
      const kind = this.put(given, n.arguments[i] ? env : { names: new Map(), parent: null }, (text) => `${value} = ${text};`);
      if (node.parameters[i].type && types[i].kind !== kind) this.no(n, `\`${param}\` is of another kind`);
      names.set(param, { kind, text: value });
    });
    this.used.set(name, helper);
    this.stack.push(name);
    const result = this.read(only, { names, parent: null });
    this.stack.pop();
    return result;
  }

  // ---- statements ----

  /** Hands the value to `sink` as a number, on each way to it, and says of what kind it is. */
  put(node, env, sink) {
    const n = strip(node);
    const either = (cond, yes, no) => {
      this.push(`if (${cond}) {`);
      const a = yes();
      this.push('} else {');
      const b = no();
      this.push('}');
      return a === b ? a : this.no(n, 'its two values are of different kinds');
    };
    if (ts.isConditionalExpression(n)) return either(this.cond(n.condition, env), () => this.put(n.whenTrue, env, sink), () => this.put(n.whenFalse, env, sink));
    const r = this.read(n, env);
    const give = (text) => {
      this.push(sink(text));
      return r.kind;
    };
    return r.kind === 'bool' ? either(r.cond, () => give('1'), () => give('0')) : give(r.text);
  }

  answer(node, env) {
    const value = this.local(0);
    const kind = this.put(node, env, (text) => `${value} = ${text};`);
    if (kind !== this.fn.result.kind) this.no(node, 'say in the function what type it returns');
    this.judge(this.holds(kind === 'bool' ? `(${value} === 1)` : value));
  }

  judge(cond) {
    this.push(`if (${cond}) { return 1; } else { return 0; }`);
  }

  block(statements, env) {
    const names = new Map();
    for (const s of statements) {
      if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) if (ts.isIdentifier(d.name)) names.set(d.name.text, null);
      if (ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s)) this.no(s);
    }
    const inner = { names, parent: env };
    for (const s of statements) this.statement(s, inner);
  }

  statement(s, env) {
    if (ts.isBlock(s)) {
      this.push('if (1 === 1) {');
      this.block(s.statements, env);
      this.push('}');
    } else if (ts.isVariableStatement(s)) {
      if (!(s.declarationList.flags & ts.NodeFlags.BlockScoped)) this.no(s, 'use let or const');
      for (const d of s.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || !d.initializer) this.no(d);
        const text = this.local(0);
        const kind = this.put(d.initializer, env, (value) => `${text} = ${value};`);
        env.names.set(d.name.text, { kind, text, changes: !(s.declarationList.flags & ts.NodeFlags.Const) });
      }
    } else if (ts.isIfStatement(s)) {
      this.push(`if (${this.cond(s.expression, env)}) {`);
      this.block([s.thenStatement], env);
      if (s.elseStatement) {
        this.push('} else {');
        this.block([s.elseStatement], env);
      }
      this.push('}');
    } else if (ts.isReturnStatement(s) && s.expression) this.answer(s.expression, env);
    else if (ts.isThrowStatement(s)) {
      const e = strip(s.expression);
      const text = ts.isNewExpression(e) && ts.isIdentifier(e.expression) && ERRORS.has(e.expression.text) && !this.lookup(e.expression, env) && (e.arguments ?? []);
      if (!text || text.length > 1 || !text.every((a) => ts.isStringLiteralLike(a))) this.no(s, "only `throw new Error('text')`");
      this.judge(this.mayThrow);
    } else if (ts.isExpressionStatement(s)) this.assign(strip(s.expression), env);
    else if (!ts.isEmptyStatement(s)) this.no(s);
  }

  assign(e, env) {
    const target = (node) => {
      const n = strip(node);
      const v = ts.isIdentifier(n) ? this.lookup(n, env) : null;
      return v?.changes ? v : this.no(e);
    };
    if ((ts.isPrefixUnaryExpression(e) || ts.isPostfixUnaryExpression(e)) && [K.PlusPlusToken, K.MinusMinusToken].includes(e.operator)) {
      const v = target(e.operand);
      if (v.kind !== 'number') this.no(e);
      this.push(`${v.text} = (${v.text} ${e.operator === K.PlusPlusToken ? '+' : '-'} 1);`);
      return;
    }
    if (!ts.isBinaryExpression(e)) this.no(e);
    const op = e.operatorToken.kind;
    if (op === K.EqualsToken) {
      const v = target(e.left);
      if (this.put(e.right, env, (text) => `${v.text} = ${text};`) !== v.kind) this.no(e, 'it was of another kind');
    } else if (ASSIGN.has(op)) {
      const v = target(e.left);
      if (v.kind !== 'number') this.no(e);
      const by = this.number(e.right, env);
      this.push(`${v.text} = (${v.text} ${ASSIGN.get(op)} ${by});`);
    } else this.no(e);
  }
}
