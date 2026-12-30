// A small, deliberately closed expression interpreter. Workspace modules and
// candidate text are never loaded. TS supplies syntax, not executable code.
import { createRequire } from 'node:module';
import { lessons } from './repair-lessons.mjs';

const require = createRequire(import.meta.url);
const binary = new Map(Object.entries({
  '+': (a,b) => a + b, '-': (a,b) => a - b, '*': (a,b) => a * b,
  '/': (a,b) => a / b, '%': (a,b) => a % b, '**': (a,b) => a ** b,
  '<': (a,b) => a < b, '>': (a,b) => a > b, '<=': (a,b) => a <= b, '>=': (a,b) => a >= b,
  '==': (a,b) => a == b, '!=': (a,b) => a != b, '===': (a,b) => a === b, '!==': (a,b) => a !== b,
  '&&': (a,b) => a && b, '||': (a,b) => a || b, '??': (a,b) => a ?? b,
  '&': (a,b) => a & b, '|': (a,b) => a | b, '^': (a,b) => a ^ b,
  '>>': (a,b) => a >> b, '>>>': (a,b) => a >>> b, '<<': (a,b) => a << b,
}));
const calls = new Map([
  ...['abs','ceil','floor','max','min','round','sign','trunc'].map(name => ['Math.' + name, Math[name]]),
  ...['isInteger','isSafeInteger','isFinite','isNaN'].map(name => ['Number.' + name, Number[name]]),
  ['parseFloat', parseFloat], ['parseInt', parseInt], ['isFinite', isFinite], ['isNaN', isNaN],
]);
const rules = lessons.filter(r => ['binary','call'].includes(r.kind));
const unsupported = () => { throw Error('UNSUPPORTED_EXPRESSION'); };
export function scalar(value) {
  return value == null || typeof value === 'boolean' || typeof value === 'number' ||
    (typeof value === 'string' && value.length <= 256);
}

export function parseScalar(path, source) {
  if (typeof source !== 'string' || source.length > 24_000 || !/\.[cm]?[jt]s$/i.test(path)) unsupported();
  const ts = require('typescript');
  const k = ts.SyntaxKind;
  const tree = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const [fn] = tree.statements;
  if (tree.parseDiagnostics.length || tree.statements.length !== 1 || !ts.isFunctionDeclaration(fn) ||
      !fn.name || fn.asteriskToken || fn.typeParameters || fn.modifiers?.length !== 1 ||
      fn.modifiers[0].kind !== k.ExportKeyword || fn.body?.statements.length !== 1 ||
      !ts.isReturnStatement(fn.body.statements[0]) || !fn.body.statements[0].expression ||
      fn.parameters.length < 1 || fn.parameters.length > 8) unsupported();
  const params = fn.parameters.map(p => {
    if (!ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken || p.modifiers ||
        p.name.getText() !== p.name.text || !/^[a-zA-Z_]\w*$/.test(p.name.text) ||
        calls.has(p.name.text) || ['Math','Number','arguments','eval','undefined','this'].includes(p.name.text)) unsupported();
    return p.name.text;
  });
  if (new Set(params).size !== params.length || calls.has(fn.name.text) || ['Math','Number'].includes(fn.name.text)) unsupported();
  const expr = fn.body.statements[0].expression;
  const text = expr.getText(tree);
  const start = expr.getStart(tree);
  const slots = [];
  let nodes = 0;
  function slot(node, kind) {
    const from = node.getText(tree);
    slots.push({ at: node.getStart(tree) - start, from, kind });
    return from;
  }
  // Every permitted node is total on primitive inputs. Both sides can be
  // evaluated eagerly since there are no effects, getters, throws or loops.
  function compile(n) {
    if (++nodes > 64) unsupported();
    if (ts.isParenthesizedExpression(n)) return compile(n.expression);
    if (ts.isIdentifier(n)) {
      const i = params.indexOf(n.text);
      if (i < 0 || n.getText(tree) !== n.text) unsupported();
      return args => args[i];
    }
    if (ts.isNumericLiteral(n)) {
      const value = Number(n.text);
      if (!Number.isFinite(value)) unsupported();
      if (Number.isSafeInteger(value) && String(value) === n.getText(tree)) slot(n, 'number');
      return () => value;
    }
    if (ts.isStringLiteral(n) && n.text.length <= 256) return () => n.text;
    if (n.kind === k.NullKeyword) return () => null;
    if ([k.TrueKeyword, k.FalseKeyword].includes(n.kind)) return () => n.kind === k.TrueKeyword;
    if (ts.isPrefixUnaryExpression(n)) {
      const read = compile(n.operand);
      if (n.operator === k.MinusToken) return a => -read(a);
      if (n.operator === k.ExclamationToken) return a => !read(a);
    }
    if (ts.isBinaryExpression(n)) {
      const left = compile(n.left);
      const op = binary.get(slot(n.operatorToken, 'binary'));
      if (!op) unsupported();
      const right = compile(n.right);
      return a => op(left(a), right(a));
    }
    if (ts.isConditionalExpression(n)) {
      const check = compile(n.condition), yes = compile(n.whenTrue), no = compile(n.whenFalse);
      return a => check(a) ? yes(a) : no(a);
    }
    if (ts.isCallExpression(n) && !n.questionDotToken && !n.typeArguments && n.arguments.length <= 8) {
      const run = calls.get(slot(n.expression, 'call'));
      if (!run) unsupported();
      const values = n.arguments.map(compile);
      return a => run(...values.map(read => read(a)));
    }
    unsupported();
  }
  if (text.length > 1000 || /[\r\n\u202a-\u202e\u2066-\u2069]/.test(text)) unsupported();
  const evaluate = compile(expr);
  return { path, source, name: fn.name.text, params, text, start, slots, evaluate };
}

export function failures(unit, probes) {
  const failed = [];
  for (let i = 0; i < probes.length; i++) {
    const { args, expected } = probes[i];
    if (args.length !== unit.params.length || !args.every(scalar) || !scalar(expected)) unsupported();
    if (!Object.is(unit.evaluate(args), expected)) failed.push(i);
  }
  return failed;
}

function apply(unit, { index, from, to }) {
  const node = unit.slots[index];
  if (!node || node.from !== from) return null;
  const pos = unit.start + node.at;
  const next = unit.source.slice(0, pos) + to + unit.source.slice(pos + from.length);
  try { return parseScalar(unit.path, next); } catch { return null; }
}

// Extract only token changes at the same AST slots, never user identifiers,
// parameter values, arbitrary text, or the code of another function.
export function harvest(before, after) {
  if (before.slots.length !== after.slots.length || before.params.length !== after.params.length) return;
  const steps = [];
  let unit = before;
  for (const [index, { from, kind }] of before.slots.entries()) {
    const to = after.slots[index].from;
    if (to === from) continue;
    if (after.slots[index].kind !== kind || steps.length >= 3 || kind === 'number' && !/^\d{1,5}$/.test(to)) return;
    const step = { index, from, to };
    unit = apply(unit, step);
    if (!unit) return;
    steps.push(step);
  }
  if (steps.length && unit.source === after.source) return steps;
}

function* mutations(unit) {
  for (const [index, { from, kind }] of unit.slots.entries()) {
    const options = kind === 'number'
      ? [Number(from) - 1, Number(from) + 1].filter(n => n >= 0).map(n => ({ to: String(n), id: 'boundary' }))
      : rules.filter(r => r.kind === kind && r.from === from);
    for (const { to, id } of options) {
      const candidate = apply(unit, { index, from, to });
      if (candidate) yield { candidate, index, id };
    }
  }
}

function disagreement(entries, probes) {
  const [first, ...rest] = entries;
  for (const { args } of probes.slice(0, 4)) {
    for (const [i, arg] of args.entries()) {
      const values = typeof arg === 'number' ? [0, 1, -1, 0.25, -0.75, arg - 1, arg + 1] :
        typeof arg === 'string' ? ['', '0', 'x'] : [false, true, null];
      for (const value of values) {
        const input = args.slice();
        input[i] = value;
        const reference = first.candidate.evaluate(input);
        for (const entry of rest) {
          const actual = entry.candidate.evaluate(input);
          if (!Object.is(actual, reference)) return { args: input, outputs: [reference, actual] };
        }
      }
    }
  }
}

// Stage one selects applicable learned edits. Stage two replays every probe
// on the destination. No rank can override a counterexample. During search,
// retain a step only when it fixes a failure and preserves every earlier win.
export function searchRepairs(unit, probes, skills = [], history = []) {
  if (probes.length > 512) return { status: 'SEARCH_LIMIT' };
  const first = probes[0]?.args;
  if (!first || !probes.some(({ args }) => args.some((v, i) => !Object.is(v, first[i]))))
    return { status: 'NO_SPEC' };
  const initial = failures(unit, probes);
  if (!initial.length) return { status: 'ALREADY_PASSING' };
  const best = initial.map(i => probes[i]).sort((a,b) =>
    a.args.reduce((n,x) => n + Math.abs(Number(x) || 0), 0) - b.args.reduce((n,x) => n + Math.abs(Number(x) || 0), 0))[0];
  const witness = { ...best, actual: unit.evaluate(best.args) };
  const seen = new Set([unit.text]);
  const passing = [];
  const queue = [];
  let exhausted = false;
  const assess = (candidate, depth, locked, route, skill, index) => {
    if (!candidate || seen.has(candidate.text)) return;
    if (seen.size > 96) {
      exhausted = true;
      return;
    }
    seen.add(candidate.text);
    const failed = failures(candidate, probes);
    if (!failed.length) passing.push({ candidate, depth, route, skill });
    else if (depth === 1 && route !== 'history' && failed.length < locked.length && failed.every(i => locked.includes(i)))
      queue.push({ candidate, failed, skill, index });
  };
  for (const skill of skills) {
    const candidate = skill.steps.reduce((current, step) => current && apply(current, step), unit);
    assess(candidate, skill.steps.length, initial, 'learned', skill, skill.steps[0].index);
  }
  // Historical formulas are complete proposals, never intermediate edits.
  // Parse in the destination and replay every signed guard as well.
  for (const { replacement } of history) {
    const source = unit.source.slice(0, unit.start) + replacement + unit.source.slice(unit.start + unit.text.length);
    const candidate = parseScalar(unit.path, source);
    if (candidate.text === replacement) assess(candidate, 1, initial, 'history');
  }
  for (const { candidate, index } of mutations(unit)) {
    assess(candidate, 1, initial, 'algebra', undefined, index);
    if (exhausted) return { status: 'SEARCH_LIMIT' };
  }
  // Search both orders, but never give a skill credit for overwriting
  // the very same token as the other step. Finish the winning depth.
  if (!passing.some(p => p.depth === 1)) {
    for (const current of queue) {
      if (!current.skill) {
        for (const skill of skills) {
          if (skill.steps.length !== 1 || skill.steps[0].index === current.index) continue;
          assess(apply(current.candidate, skill.steps[0]), 2, current.failed, 'composed', skill);
          if (exhausted) return { status: 'SEARCH_LIMIT' };
        }
      }
      for (const { candidate, index } of mutations(current.candidate)) {
        if (current.skill && index === current.index) continue;
        assess(candidate, 2, current.failed, current.skill ? 'composed' : 'algebra', current.skill);
        if (exhausted) return { status: 'SEARCH_LIMIT' };
      }
    }
  }
  if (exhausted) return { status: 'SEARCH_LIMIT' };
  if (!passing.length) return { status: 'NO_VERIFIED_CANDIDATE', witness, attempts: seen.size - 1 };
  const conflict = passing.length > 1 && disagreement(passing, probes);
  if (conflict) return { status: 'ABSTAIN_AMBIGUOUS', witness: conflict, attempts: seen.size - 1 };
  const { candidate, depth, route, skill } = passing.sort((a,b) => a.depth - b.depth)[0];
  return { status: 'CANDIDATE', source: candidate.source, beforeExpression: unit.text, afterExpression: candidate.text,
    route, signature: skill?.signature, depth, witness,
    attempts: seen.size - 1, failedBefore: initial.length, tests: probes.length };
}
