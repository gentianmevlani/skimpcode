/**
 * Proves the rules written above a function, for every whole number they allow, or finds numbers that break one.
 *
 *   `@requires price >= 0 && price <= 1000000`
 *   and `@ensures result <= price` in the comment above it.
 *
 * Numbers are whole numbers. Yes/no values, fixed texts and fields of an object work too: rule-encode.mjs turns those into
 * whole numbers. Throwing breaks a rule, except where `@throws a < 1` says that it may.
 *
 * A function that had rules before a change is held to those, so that whoever makes the change cannot weaken or remove
 * them. One that had none is held to the rules that came with it, and the answer says so. A rule only counts as
 * broken when the function itself, run with those numbers, breaks it: what a solver suggests can be about code it could
 * not express. And one only counts as proven when both solvers agree, for numbers JavaScript holds exactly. Without the
 * solvers the answer is `not-proven`, with how many inputs were tried.
 *
 * A change that makes the rules of a function weaker says so in `weaker`. Once the user agreed, its key goes in `approved`
 * for that file, and the function is held to the new rules.
 *
 * As a program it reads `[{ path, before, after, approved }]` and prints the results, or with `--weaker` only the rules that
 * got weaker, which needs no solver. SkimpCode runs it in a process of its own.
 */
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { lowerJsFunctionToIslxModule } from '../../compounding-engine/src/internal/auto-discovery.mjs';
import { loadIslxPackages } from '../../compounding-engine/src/internal/capability-evolution.mjs';
import { CannotCheck, Encoder, readLiteral, readType, sameAnswer } from './rule-encode.mjs';
import { contractClauses, contractDerivedVectors } from '../../compounding-engine/src/internal/contract-eval.mjs';

const ts = createRequire(import.meta.url)('typescript');
const Kind = ts.SyntaxKind;
/** Reserved in ISLX lowering; parameters or functions with these names use encoded names instead of plain mode. */
const ISLX_RESERVED = new Set(['state', 'export', 'fn', 'effects', 'let', 'mut', 'const', 'if', 'else', 'while', 'return', 'perform', 'true', 'false', 'null', 'input', 'result', 'i64']);
/** For each step of a proof. Most take milliseconds; a product of two parameters took cvc5 4 seconds on an idle Mac. */
const PROOF_TIMEOUT_MS = 15_000;
/** Inputs to try from the limits that the rules name. */
const SAMPLES = 2_048;

/** The functions at the top of a file, with the rules above them. */
export function functionsIn(path, text) {
  const tree = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const found = new Map();
  const types = new Map();
  for (const s of tree.statements) if (ts.isTypeAliasDeclaration(s) || ts.isInterfaceDeclaration(s)) types.set(s.name.text, [...(types.get(s.name.text) ?? []), s]);
  const reassigned = assignedIn(tree);
  const add = (name, node, fn) => {
    if (!name || !fn.body) return;
    const rules = (tag) => ts.getJSDocTags(node).filter((t) => t.tagName.text === tag).map((t) => (ts.getTextOfJSDocComment(t.comment) ?? '').trim());
    const body = ts.isBlock(fn.body) ? fn.body.getText(tree) : `{ return (${fn.body.getText(tree)}); }`;
    const params = fn.parameters.map((p) => p.name.getText(tree));
    const source = `function ${name}(${fn.parameters.map((p) => p.getText(tree)).join(', ')}) ${body}`;
    found.set(name, {
      name, params, node: fn, helpers: found, reassigned: reassigned.has(name),
      types: fn.parameters.map((p) => {
        if (p.type || !p.initializer) return readType(p.type, types);
        const lit = readLiteral(p.initializer);
        return lit && lit.kind !== 'text' ? { kind: lit.kind } : { kind: 'other', text: p.getText(tree) };
      }),
      result: readType(fn.type, types),
      line: tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1,
      requires: rules('requires'),
      ensures: rules('ensures'),
      get js() { return ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, removeComments: true } }).outputText.trim(); },
      /** The code, and what else in the file it goes by: a change to that is a change to the function. */
      get all() { return JSON.stringify([this.js, fn.parameters.map((p) => p.type?.getText(tree)), fn.type?.getText(tree), usedBy(fn, found, types)]); },
      /** When it may throw. Words for people, like `{Error} if it is negative`, allow nothing. */
      get throws() {
        return ts.getJSDocTags(node).filter((t) => t.tagName.text === 'throws' && !t.typeExpression).map((t) => (ts.getTextOfJSDocComment(t.comment) ?? '').trim()).filter((text) => {
          try {
            return Boolean(parseRule(text, slotsFor(new Encoder(this), this), null));
          } catch {
            return false;
          }
        });
      },
      problem: problemWith(fn),
    });
  };
  for (const s of tree.statements) {
    if (ts.isFunctionDeclaration(s)) add(s.name?.text, s, s);
    else if (ts.isVariableStatement(s)) {
      for (const d of s.declarationList.declarations) {
        if (d.initializer && ts.isIdentifier(d.name) && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))) add(d.name.text, d, d.initializer);
      }
    }
  }
  return found;
}

function problemWith(fn) {
  if (fn.asteriskToken || fn.modifiers?.some((m) => m.kind === Kind.AsyncKeyword)) return 'It is async or a generator, and those cannot be proven.';
  if (fn.parameters.some((p) => !ts.isIdentifier(p.name) || p.dotDotDotToken || p.questionToken)) return 'Its parameters have to be plain names, and none can be optional.';
  if (fn.parameters.some((p) => p.initializer && !readLiteral(p.initializer))) return 'A default has to be a whole number, a text, true or false.';
  return '';
}

/** Names that get another value somewhere in the file, so that a function of that name may not be the one that runs. */
function assignedIn(tree) {
  const names = new Set();
  const visit = (n) => {
    if (ts.isBinaryExpression(n) && n.operatorToken.kind >= Kind.FirstAssignment && n.operatorToken.kind <= Kind.LastAssignment && ts.isIdentifier(n.left)) names.add(n.left.text);
    if (ts.isVariableStatement(n) && n.parent === tree && !(n.declarationList.flags & ts.NodeFlags.Const)) for (const d of n.declarationList.declarations) if (ts.isIdentifier(d.name)) names.add(d.name.text);
    ts.forEachChild(n, visit);
  };
  visit(tree);
  return names;
}

/** The functions and types of the file that a function goes by, and those that they go by. */
function usedBy(fn, functions, types) {
  const seen = new Map();
  const visit = (n) => {
    if (ts.isIdentifier(n) && !seen.has(n.text)) {
      const helper = functions.get(n.text);
      const declared = types.get(n.text) ?? [];
      if (helper || declared.length) {
        seen.set(n.text, [helper?.js, helper?.node.parameters.map((p) => p.type?.getText()), ...declared.map((d) => d.getText().replace(/\s+/g, ' '))]);
        for (const next of [helper?.node, ...declared]) if (next && next !== fn) visit(next);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(fn);
  return [...seen];
}

/** Finds what a rule names: a parameter or a field, as it was called in `before`, among what goes into `encoder`. */
function slotsFor(encoder, before) {
  return (name, field = null) => {
    const i = before.params.indexOf(name);
    const slot = i < 0 ? null : encoder.slot(i, field);
    return slot && { type: slot.kind, name: slot.name, at: encoder.slots.indexOf(slot), code: (text) => encoder.code(text) };
  };
}

const COMPARE = {
  [Kind.LessThanToken]: ['<', (a, b) => a < b], [Kind.LessThanEqualsToken]: ['<=', (a, b) => a <= b],
  [Kind.GreaterThanToken]: ['>', (a, b) => a > b], [Kind.GreaterThanEqualsToken]: ['>=', (a, b) => a >= b],
  [Kind.EqualsEqualsToken]: ['==', (a, b) => a === b], [Kind.EqualsEqualsEqualsToken]: ['==', (a, b) => a === b],
  [Kind.ExclamationEqualsToken]: ['!=', (a, b) => a !== b], [Kind.ExclamationEqualsEqualsToken]: ['!=', (a, b) => a !== b],
};
// ponytail: no `/` and `%`. The solvers round those differently from JavaScript for negative numbers.
const MATH = { [Kind.PlusToken]: ['+', (a, b) => a + b], [Kind.MinusToken]: ['-', (a, b) => a - b], [Kind.AsteriskToken]: ['*', (a, b) => a * b] };
const LOGIC = { [Kind.AmpersandAmpersandToken]: ['and', (a, b) => a() && b()], [Kind.BarBarToken]: ['or', (a, b) => a() || b()] };

/**
 * A rule as ISL for the solvers, as JavaScript for the rewritten function, and as something to run. `slotOf` finds the
 * parameters by the names they had when the rule was written; the function may call them something else by now.
 * `resultType` is null where there is no result to speak of. `parts` are the rules that it joins with `&&`.
 */
function parseRule(text, slotOf, resultType, code = () => 0) {
  const no = (why = 'Use whole numbers, true, false, texts in quotes, the parameters, their fields and `result`, with + - * < <= > >= === !== && || and !.') => {
    throw new CannotCheck(`The rule \`${text}\` cannot be read. ${why}`);
  };
  const tree = ts.createSourceFile('rule.ts', `(${text}\n)`, ts.ScriptTarget.Latest, true);
  const [statement] = tree.statements;
  if (tree.parseDiagnostics.length || tree.statements.length !== 1 || !ts.isExpressionStatement(statement)) no();
  const read = (node, type) => {
    const out = readAny(node);
    return out.type === type ? out : no();
  };
  const named = (node, slot) => {
    if (!slot) no(`\`${node.getText(tree)}\` is not one of the parameters.`);
    const { type, name, at } = slot;
    const [isl, js] = type === 'bool' ? [`(input.${name} == 1)`, () => `(${name} === 1)`] : [`input.${name}`, () => name];
    return { type, uses: [at], isl, js, run: (args) => args[at] };
  };
  const readAny = (node) => {
    if (ts.isParenthesizedExpression(node)) return readAny(node.expression);
    if (ts.isNumericLiteral(node)) {
      if (!/^\d+$/.test(node.text) || !Number.isSafeInteger(Number(node.text))) no();
      const n = BigInt(node.text);
      return { type: 'number', uses: [], isl: node.text, js: () => node.text, run: () => n };
    }
    if (ts.isStringLiteral(node)) return { type: 'text', uses: [], isl: `${code(node.text)}`, js: () => `${code(node.text)}`, run: () => node.text };
    if (node.kind === Kind.TrueKeyword || node.kind === Kind.FalseKeyword) {
      const yes = node.kind === Kind.TrueKeyword;
      return { type: 'bool', uses: [], isl: yes ? '(1 == 1)' : '(1 == 0)', js: () => (yes ? '(1 === 1)' : '(1 === 0)'), run: () => yes };
    }
    if (ts.isIdentifier(node)) {
      const slot = slotOf(node.text);
      if (!slot && node.text === 'result' && resultType) {
        const yes = resultType === 'bool';
        return { type: resultType, uses: [], isl: yes ? '(result.value == 1)' : 'result.value', js: (result) => result, run: (_, result) => result };
      }
      return named(node, slot);
    }
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && ts.isIdentifier(node.expression)) return named(node, slotOf(node.expression.text, node.name.text));
    if (ts.isPrefixUnaryExpression(node) && node.operator === Kind.MinusToken) {
      const x = read(node.operand, 'number');
      return { type: 'number', uses: x.uses, isl: `(0 - ${x.isl})`, js: (r) => `(0 - ${x.js(r)})`, run: (...on) => -x.run(...on) };
    }
    if (ts.isPrefixUnaryExpression(node) && node.operator === Kind.ExclamationToken) {
      const x = read(node.operand, 'bool');
      return { type: 'bool', uses: x.uses, isl: `(not ${x.isl})`, js: (r) => `!(${x.js(r)})`, run: (...on) => !x.run(...on) };
    }
    if (!ts.isBinaryExpression(node)) no();
    const op = node.operatorToken.kind;
    const [sign, apply] = LOGIC[op] ?? COMPARE[op] ?? MATH[op] ?? no();
    const equal = sign === '==' || sign === '!=';
    const l = LOGIC[op] ? read(node.left, 'bool') : equal ? readAny(node.left) : read(node.left, 'number');
    const r = read(node.right, l.type);
    const uses = [...l.uses, ...r.uses];
    if (equal && l.type === 'bool') {
      const [isl, js] = [sameAnswer(l.isl, r.isl, 'and', 'or', 'not '), (x) => sameAnswer(l.js(x), r.js(x))];
      return { type: 'bool', uses, isl: sign === '==' ? isl : `(not ${isl})`, js: sign === '==' ? js : (x) => `!(${js(x)})`, run: (...on) => apply(l.run(...on), r.run(...on)) };
    }
    const inJs = { and: '&&', or: '||', '==': '===', '!=': '!==' }[sign] ?? sign;
    const whole = {
      type: MATH[op] ? 'number' : 'bool', uses,
      isl: `(${l.isl} ${sign} ${r.isl})`,
      js: (x) => `(${l.js(x)} ${inJs} ${r.js(x)})`,
      run: LOGIC[op] ? (...on) => apply(() => l.run(...on), () => r.run(...on)) : (...on) => apply(l.run(...on), r.run(...on)),
    };
    return sign === 'and' ? { ...whole, parts: [l, r].flatMap((side, i) => side.parts ?? [{ ...side, text: [node.left, node.right][i].getText(tree) }]) } : whole;
  };
  const rule = { text, ...read(statement.expression, 'bool') };
  return { ...rule, parts: rule.parts ?? [rule] };
}

const exact = (value) => (typeof value === 'number' ? BigInt(value) : value);
const shown = (value) => (typeof value === 'string' ? `'${value}'` : String(value));

/** Input that is allowed and breaks a rule, tried on the function itself, and how much it tried. The smallest numbers say most. */
function brokenBy(fn, encoder, { requires, ensures, throws }, inputs) {
  // Nothing but numbers, Math, fixed texts and the helpers that were read gets here: all other code is refused before this runs any of it.
  let run;
  try {
    run = vm.runInNewContext(`(() => { ${[...encoder.used.values()].map((h) => h.js).join('\n')}\nreturn (${fn.js.replace(/;$/, '')}); })()`, {}, { timeout: 1_000 });
  } catch {
    throw new CannotCheck(`JavaScript cannot read \`${fn.name}\`.`);
  }
  const size = (args) => args.reduce((sum, n) => sum + Math.abs(n), 0);
  const kind = { number: 'number', bool: 'boolean', text: 'string' }[fn.result.kind];
  let worst;
  let tried = 0;
  for (const args of new Map(inputs.map((args) => [args.join(), args])).values()) {
    if (!args.every(Number.isSafeInteger) || (worst && size(args) >= size(worst.args))) continue;
    const values = encoder.decode(args);
    const given = values?.map(exact);
    if (!values || !requires.every((r) => r.run(given))) continue;
    let result;
    let threw = false;
    try {
      result = run(...encoder.args(values));
    } catch {
      threw = true;
    }
    if (Number.isInteger(result) && !Number.isSafeInteger(result)) continue; // Too large to compare exactly.
    tried += 1;
    if (threw) {
      if (!throws.some((r) => r.run(given))) worst = { args, values, threw };
      continue;
    }
    const fits = typeof result === kind && (kind !== 'number' || Number.isInteger(result));
    const rule = fits ? ensures.find((r) => !r.run(given, exact(result))) : ensures[0];
    if (rule) worst = { args, values, result, rule };
  }
  return { worst, tried };
}

const AGREED_GONE = 'Its rules are gone, and the user agreed to that.';

/** Whether a function keeps the rules that another version of it had. */
async function check(fn, before) {
  if (fn.problem) throw new CannotCheck(fn.problem);
  if (fn.params.length !== before.params.length) throw new CannotCheck('It has other parameters than when the rules were written.');
  if (fn.params.includes('result') || before.params.includes('result')) {
    throw new CannotCheck('A parameter cannot be named `result`, because `@ensures` uses `result` for what the function returns.');
  }
  const unknown = [...fn.types, fn.result].find((t) => t.kind === 'other') ?? (fn.result.kind === 'object' ? { text: 'an object as its result' } : null);
  if (unknown) throw new CannotCheck(`Rules work for whole numbers, boolean, fixed texts like 'a' | 'b', and objects with fields of those that go in. \`${fn.name}\` has ${unknown.text}.`);
  const lowerName = ISLX_RESERVED.has(fn.name) ? `checked_${fn.name}` : fn.name;
  const plain =
    fn.result.kind === 'number' &&
    fn.types.every((t) => t.kind === 'number') &&
    !fn.node.parameters.some((p) => p.initializer) &&
    !ISLX_RESERVED.has(fn.name) &&
    !fn.params.some((p) => ISLX_RESERVED.has(p));
  const encoder = new Encoder(fn, plain);
  const parse = (texts, resultType) => texts.map((text) => parseRule(text, slotsFor(encoder, before), resultType, (t) => encoder.code(t)));
  const rules = { requires: parse(before.requires, null), ensures: parse(before.ensures, fn.result.kind), throws: parse(before.throws, null) };
  checkDefaults(fn, encoder, rules.requires);
  const lower = (body, preconditions, postconditions) => lowerJsFunctionToIslxModule({
    fnName: lowerName, params: encoder.slots.map((s) => s.name), body, domainTag: 'Rules', normativeContract: { preconditions, postconditions },
  });
  let lowered;
  if (plain) {
    lowered = lower(fn.js.slice(fn.js.indexOf('{') + 1, fn.js.lastIndexOf('}')), rules.requires.map((r) => r.isl), rules.ensures.map((r) => r.isl));
  }
  if (!lowered?.ok) {
    let body;
    try {
      body = encoder.body((result) => rules.ensures.map((r) => r.js(result)).join(' && '), rules.throws.map((r) => r.js()).join(' || ') || '1 === 0');
    } catch (e) {
      // Without any of what is rewritten, the translator knows best what is in the way.
      if (!(e instanceof CannotCheck) || !lowered || usesMore(fn)) throw e;
      throw new CannotCheck(`Only whole numbers and Math can be proven, and \`${fn.name}\` uses something else: ${lowered.reason}`);
    }
    if (!encoder.slots.length) throw new CannotCheck(`\`${fn.name}\` reads nothing that goes in, so there is nothing to prove.`);
    lowered = lower(body, [...rules.requires.map((r) => r.isl), ...encoder.domain()], ['result.value == 1']);
  }
  if (!lowered.ok) throw new CannotCheck(`Only whole numbers and Math can be proven, and \`${fn.name}\` uses something else: ${lowered.reason}`);
  const { core, proverSmt } = await loadIslxPackages();
  const { ok, canonicalGraph, errors } = core.compileIslxSpec(lowered.islxSource);
  if (!ok || !canonicalGraph) throw new CannotCheck(`ISLX cannot read \`${fn.name}\` with its rules: ${errors?.[0]?.message ?? 'no reason given'}`);

  const proof = await proverSmt.proveIslxGraphSmt(canonicalGraph, { timeoutMs: PROOF_TIMEOUT_MS, safeIntegers: true });
  const refuted = (proof.obligations ?? []).filter((o) => o.tier === 'FALSIFIED_SMT');
  const suggested = refuted.map((o) => encoder.slots.map((s) => Number(o.counterexample?.[`input_${s.name}`] ?? 0)));
  const { worst: broken, tried } = brokenBy(fn, encoder, rules, [...suggested, ...contractDerivedVectors(contractClauses(canonicalGraph, lowerName), encoder.slots.length, SAMPLES, encoder.slots.map((s) => s.name))]);
  if (broken) {
    const given = encoder.slots.map((s, i) => `${s.path} = ${shown(broken.values[i])}`).join(', ');
    if (broken.threw) return { status: 'broken', detail: `With ${given} it throws, and its rules do not allow that. If it should, the rules have to say when, like \`@throws a < 1\`.` };
    return { status: 'broken', detail: `With ${given} it returns ${shown(broken.result)}, which breaks \`${broken.rule.text}\`.` };
  }
  if (proof.ok && proof.tier === 'PROVEN_DUAL_SMT' && proof.implementationProven === true) return { status: 'proven', detail: '' };
  const { z3Available, cvc5Available } = proverSmt.detectSmtSolvers();
  const missing = [...(z3Available ? [] : ['Z3']), ...(cvc5Available ? [] : ['cvc5'])].join(' and ');
  if (missing) {
    throw new CannotCheck(`${tried ? `Only a bounded check: ${tried} allowed inputs were tried and none broke a rule.` : 'Nothing was checked: no allowed input was found to try.'} A proof needs both Z3 and cvc5, and this Mac has no working ${missing}.`);
  }
  if (refuted.some((o) => /preconditions_non_vacuous$/.test(o.id))) throw new CannotCheck('Its @requires rules contradict each other, so no input is allowed.');
  if (refuted.some((o) => /i64_bounds/.test(o.id))) throw new CannotCheck('Its numbers can get too large for JavaScript to hold exactly. Give each parameter a lower and an upper limit with @requires.');
  throw new CannotCheck(proof.implementationProof?.unsupportedReasons?.[0]?.message ?? 'The solvers did not find an answer in time.');
}

/** Whether it has anything that only the rewritten form can express. */
function usesMore(fn) {
  const has = (n) => ts.isThrowStatement(n) || (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && !['Number', 'BigInt'].includes(n.expression.text)) || Boolean(ts.forEachChild(n, has));
  return has(fn.node.body);
}

/** Who leaves a parameter out gets its default, so the rules have to allow that. */
function checkDefaults(fn, encoder, requires) {
  fn.node.parameters.forEach((p, i) => {
    if (!p.initializer) return;
    const at = encoder.slots.findIndex((s) => s.param === i);
    const { kind, value } = readLiteral(p.initializer);
    const slot = encoder.slots[at];
    if (kind !== slot?.kind || (kind === 'text' && !slot.options?.includes(value))) throw new CannotCheck(`The default of \`${fn.params[i]}\` is not of its type.`);
    const given = [];
    given[at] = exact(value);
    const against = requires.flatMap((r) => r.parts).find((r) => r.uses.length && r.uses.every((u) => u === at) && !r.run(given));
    if (against) throw new CannotCheck(`Without \`${fn.params[i]}\` it is ${shown(value)}, which \`${against.text}\` does not allow.`);
  });
}

async function outcome(fn, rules) {
  try {
    return await check(fn, rules);
  } catch (e) {
    if (!(e instanceof CannotCheck)) throw e;
    return { status: 'not-proven', detail: e.message };
  }
}

/** A rule with each parameter by its place, so that another name for one is no other rule, and the same name for another is. Texts stay as they are. */
const byPlace = (fn, rule) => rule.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|\s+|(?:\.\s*)?[\p{L}_$][\p{L}\p{N}_$]*/gu, (part) => {
  if (/^['"]/.test(part)) return JSON.stringify(part.slice(1, -1));
  return fn.params.includes(part) ? `#${fn.params.indexOf(part)}` : part.replace(/\s+/g, '');
});
const written = (fn) => (fn ? [...fn.requires.map((r) => `@requires ${r}`), ...fn.ensures.map((r) => `@ensures ${r}`), ...fn.throws.map((r) => `@throws ${r}`)] : []);

/** What the parameters could be before and cannot be any more, in words: the rules then promise something about less. */
function narrowed(was, is) {
  if (!is?.ensures.length || was.params.length !== is.params.length) return [];
  const say = (type) => (type.kind === 'text' ? type.options.map((t) => `'${t}'`).join(' | ') : { bool: 'boolean' }[type.kind] ?? type.kind);
  const less = (a, b, path) => {
    if (!b || a.kind === 'other' || b.kind === 'other') return []; // Then it cannot be proven either.
    if (a.kind === 'object' && b.kind === 'object') return [...a.fields].flatMap(([name, type]) => less(type, b.fields.get(name), `${path}.${name}`));
    const kept = a.kind === b.kind && (a.kind !== 'text' || a.options.every((t) => b.options.includes(t)));
    return kept ? [] : [[`${path}: ${say(a)}`, `${path}: ${say(b)}`]];
  };
  return was.types.flatMap((type, i) => less(type, is.types[i], is.params[i]));
}

/**
 * What the user has to agree to: rules that promise less, or are gone (`is` is null when the function is). Null when there is nothing.
 * ponytail: goes by the text, so a stricter rule in other words is asked about too. Have the solvers compare them if that is a nuisance.
 */
function weakened(was, is) {
  const sets = (tag) => [was, is].map((fn) => new Set((fn?.[tag] ?? []).map((r) => byPlace(fn, r))));
  const [promised, promises] = sets('ensures');
  const [needed, needs] = sets('requires');
  const [threw, throws] = sets('throws');
  const less = narrowed(was, is);
  if (!less.length && [...promised].every((r) => promises.has(r)) && [...needs].every((r) => needed.has(r)) && [...throws].every((r) => threw.has(r))) return null;
  const before = [...written(was), ...less.map(([from]) => from)];
  const now = is?.ensures.length ? [...written(is), ...less.map(([, to]) => to)] : [];
  return { key: JSON.stringify([was.name, was.params, before, now.length ? is.params : [], now]), was: before, is: now };
}

/** The answer for a function that had rules before the change, or nothing when the change left it and its rules alone. */
async function compare(was, is, approved) {
  const weaker = weakened(was, is);
  if (weaker && approved.includes(weaker.key)) {
    if (!is.ensures.length) return { status: 'not-proven', detail: AGREED_GONE };
    const now = await outcome(is, is);
    return { ...now, detail: `${now.detail} The user agreed to its new rules.`.trim() };
  }
  const edited = JSON.stringify(written(was)) !== JSON.stringify(written(is));
  if (is.all === was.all && !is.problem && !edited) return null;
  const now = await outcome(is, was);
  const status = now.status === 'broken' && (await outcome(was, was)).status === 'broken' ? 'already-broken' : now.status;
  return { status, detail: `${now.detail}${edited ? ' This change edits its rules. It was held to the rules as they were before this change.' : ''}`.trim(), ...(weaker ? { weaker } : {}) };
}

function lost(was, approved) {
  const weaker = weakened(was, null);
  return approved.includes(weaker.key) ? { status: 'not-proven', detail: AGREED_GONE } : { status: 'not-proven', detail: 'It is gone, and so are its rules.', weaker };
}

/** The answer for a function that had no rules before the change: there is nothing to hold it to but its own. */
async function compareWithOwn(fn) {
  const { status, detail } = await outcome(fn, fn);
  return { status, detail: `${detail} This change wrote these rules itself, so read them too.`.trim() };
}

/**
 * Every function with rules, before and after: `was` is null when it had none, and `is` when it is gone. Those come first.
 * What counts as weaker is decided on these pairs only, for a full check and for `findWeakenedRules` alike.
 */
function pairs(files) {
  const found = [];
  const read = files.map(({ path, before, after, approved = [] }) => ({ path, approved, was: functionsIn(path, before), is: functionsIn(path, after) }));
  const gone = read.flatMap(({ path, was, is, approved }) => [...was.values()].filter((fn) => fn.ensures.length && !is.has(fn.name)).map((fn) => ({ path, fn, approved })));
  const moved = new Set();
  for (const { path, was, is, approved } of read) {
    for (const fn of is.values()) {
      const add = (before) => found.push({ path, name: fn.name, line: fn.line, approved, was: before, is: fn });
      if (was.get(fn.name)?.ensures.length) {
        add(was.get(fn.name));
        continue;
      }
      // One of that name that is gone from another file moved here, and keeps the rules it had there.
      const from = was.has(fn.name) && !fn.ensures.length ? [] : gone.filter((g) => g.fn.name === fn.name);
      for (const g of from) {
        moved.add(g);
        add(g.fn);
      }
      if (!from.length && fn.ensures.length) add(null);
    }
  }
  return [...gone.filter((g) => !moved.has(g)).map(({ path, fn, approved }) => ({ path, name: fn.name, line: fn.line, approved, was: fn, is: null })), ...found];
}

/** Only the rules that got weaker or are gone, and that the user has not agreed to. It reads the text, so it takes milliseconds and no solver. */
export function findWeakenedRules(files) {
  return pairs(files).flatMap(({ path, name, line, approved, was, is }) => {
    const weaker = was && weakened(was, is);
    return weaker && !approved.includes(weaker.key) ? [{ path, name, line, weaker }] : [];
  });
}

export async function checkRules(files) {
  const results = [];
  for (const { path, name, line, approved, was, is } of pairs(files)) {
    const result = !was ? await compareWithOwn(is) : is ? await compare(was, is, approved) : lost(was, approved);
    if (result) results.push({ path, name, line, ...result });
  }
  return results;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = JSON.parse(readFileSync(0, 'utf8'));
  console.log(JSON.stringify(process.argv[2] === '--weaker' ? findWeakenedRules(files) : await checkRules(files)));
}
