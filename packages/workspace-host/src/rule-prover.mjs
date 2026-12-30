/**
 * Proves the rules written above a function, for every whole number they allow, or finds numbers that break one.
 *
 *   `@requires price >= 0 && price <= 1000000`
 *   and `@ensures result <= price` in the comment above it.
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
import { contractClauses, contractDerivedVectors } from '../../compounding-engine/src/internal/contract-eval.mjs';

const ts = createRequire(import.meta.url)('typescript');
const Kind = ts.SyntaxKind;
/** For each step of a proof. Most take milliseconds; a product of two parameters took cvc5 4 seconds on an idle Mac. */
const PROOF_TIMEOUT_MS = 15_000;
/** Inputs to try from the limits that the rules name. */
const SAMPLES = 2_048;

/** Why a function or rule cannot be checked, for a person. */
class CannotCheck extends Error {}

/** The functions at the top of a file, with the rules above them. */
function functionsIn(path, text) {
  const tree = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const found = new Map();
  const add = (name, node, fn) => {
    if (!name || !fn.body) return;
    const rules = (tag) => ts.getJSDocTags(node).filter((t) => t.tagName.text === tag).map((t) => (ts.getTextOfJSDocComment(t.comment) ?? '').trim());
    const body = ts.isBlock(fn.body) ? fn.body.getText(tree) : `{ return (${fn.body.getText(tree)}); }`;
    const params = fn.parameters.map((p) => p.name.getText(tree));
    const source = `function ${name}(${fn.parameters.map((p) => p.getText(tree)).join(', ')}) ${body}`;
    found.set(name, {
      name, params,
      line: tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1,
      requires: rules('requires'),
      ensures: rules('ensures'),
      get js() { return ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, removeComments: true } }).outputText.trim(); },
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
  if (fn.parameters.some((p) => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken || p.questionToken)) return 'Its parameters have to be plain names, without defaults.';
  if ([fn, ...fn.parameters].some((n) => n.type && n.type.kind !== Kind.NumberKeyword)) return 'Rules only work for functions that take and return whole numbers.';
  return '';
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
 * A rule as ISL for the solvers, and as something to run. It names the parameters as they were (`names`); the function
 * may call them something else by now (`params`).
 */
function parseRule(text, names, params, withResult) {
  const no = (why = 'Use whole numbers, the parameters and `result`, with + - * < <= > >= === !== && || and !.') => {
    throw new CannotCheck(`The rule \`${text}\` cannot be read. ${why}`);
  };
  const tree = ts.createSourceFile('rule.ts', `(${text}\n)`, ts.ScriptTarget.Latest, true);
  const [statement] = tree.statements;
  if (tree.parseDiagnostics.length || tree.statements.length !== 1 || !ts.isExpressionStatement(statement)) no();
  const read = (node, type) => {
    const out = readAny(node);
    return out.type === type ? out : no();
  };
  const readAny = (node) => {
    if (ts.isParenthesizedExpression(node)) return readAny(node.expression);
    if (ts.isNumericLiteral(node)) {
      if (!/^\d+$/.test(node.text) || !Number.isSafeInteger(Number(node.text))) no();
      const n = BigInt(node.text);
      return { type: 'number', isl: node.text, run: () => n };
    }
    if (ts.isIdentifier(node)) {
      const i = names.indexOf(node.text);
      if (i >= 0) return { type: 'number', isl: `input.${params[i]}`, run: (args) => args[i] };
      if (node.text === 'result' && withResult) return { type: 'number', isl: 'result.value', run: (_, result) => result };
      no(`\`${node.text}\` is not one of the parameters.`);
    }
    if (ts.isPrefixUnaryExpression(node) && node.operator === Kind.MinusToken) {
      const x = read(node.operand, 'number');
      return { type: 'number', isl: `(0 - ${x.isl})`, run: (...on) => -x.run(...on) };
    }
    if (ts.isPrefixUnaryExpression(node) && node.operator === Kind.ExclamationToken) {
      const x = read(node.operand, 'yes-or-no');
      return { type: 'yes-or-no', isl: `(not ${x.isl})`, run: (...on) => !x.run(...on) };
    }
    if (!ts.isBinaryExpression(node)) no();
    const op = node.operatorToken.kind;
    const [sign, apply] = LOGIC[op] ?? COMPARE[op] ?? MATH[op] ?? no();
    const [l, r] = [node.left, node.right].map((side) => read(side, LOGIC[op] ? 'yes-or-no' : 'number'));
    return {
      type: MATH[op] ? 'number' : 'yes-or-no',
      isl: `(${l.isl} ${sign} ${r.isl})`,
      run: LOGIC[op] ? (...on) => apply(() => l.run(...on), () => r.run(...on)) : (...on) => apply(l.run(...on), r.run(...on)),
    };
  };
  return { text, ...read(statement.expression, 'yes-or-no') };
}

/** Numbers that are allowed and break a rule, tried on the function itself, and how many it tried. The smallest say most. */
function brokenBy(fn, requires, ensures, inputs) {
  // Nothing but numbers and Math gets here: the lowering refuses all other code before this runs any of it.
  const run = vm.runInNewContext(`(${fn.js.replace(/;$/, '')})`, {}, { timeout: 1_000 });
  const size = (args) => args.reduce((sum, n) => sum + Math.abs(n), 0);
  let worst;
  let tried = 0;
  for (const args of new Map(inputs.map((args) => [args.join(), args])).values()) {
    if (!args.every(Number.isSafeInteger) || (worst && size(args) >= size(worst.args))) continue;
    const exact = args.map(BigInt);
    if (!requires.every((r) => r.run(exact))) continue;
    const result = run(...args);
    if (Number.isInteger(result) && !Number.isSafeInteger(result)) continue; // Too large to compare exactly.
    tried += 1;
    const rule = Number.isInteger(result) ? ensures.find((r) => !r.run(exact, BigInt(result))) : ensures[0];
    if (rule) worst = { args, result, rule };
  }
  return { worst, tried };
}

const AGREED_GONE = 'Its rules are gone, and the user agreed to that.';

/** Whether a function keeps the rules that another version of it had. */
async function check(fn, before) {
  if (fn.problem) throw new CannotCheck(fn.problem);
  if (fn.params.length !== before.params.length) throw new CannotCheck('It has other parameters than when the rules were written.');
  const requires = before.requires.map((text) => parseRule(text, before.params, fn.params, false));
  const ensures = before.ensures.map((text) => parseRule(text, before.params, fn.params, true));
  const lowered = lowerJsFunctionToIslxModule({
    fnName: fn.name, params: fn.params, body: fn.js.slice(fn.js.indexOf('{') + 1, fn.js.lastIndexOf('}')), domainTag: 'Rules',
    normativeContract: { preconditions: requires.map((r) => r.isl), postconditions: ensures.map((r) => r.isl) },
  });
  if (!lowered.ok) throw new CannotCheck(`Only whole numbers and Math can be proven, and \`${fn.name}\` uses something else: ${lowered.reason}`);
  const { core, proverSmt } = await loadIslxPackages();
  const { ok, canonicalGraph, errors } = core.compileIslxSpec(lowered.islxSource);
  if (!ok || !canonicalGraph) throw new CannotCheck(`ISLX cannot read \`${fn.name}\` with its rules: ${errors?.[0]?.message ?? 'no reason given'}`);

  const proof = await proverSmt.proveIslxGraphSmt(canonicalGraph, { timeoutMs: PROOF_TIMEOUT_MS, safeIntegers: true });
  const refuted = (proof.obligations ?? []).filter((o) => o.tier === 'FALSIFIED_SMT');
  const suggested = refuted.map((o) => fn.params.map((p) => Number(o.counterexample?.[`input_${p}`] ?? 0)));
  const { worst: broken, tried } = brokenBy(fn, requires, ensures, [...suggested, ...contractDerivedVectors(contractClauses(canonicalGraph, fn.name), fn.params.length, SAMPLES, fn.params)]);
  if (broken) {
    const given = fn.params.map((p, i) => `${p} = ${broken.args[i]}`).join(', ');
    return { status: 'broken', detail: `With ${given} it returns ${broken.result}, which breaks \`${broken.rule.text}\`.` };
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

async function outcome(fn, rules) {
  try {
    return await check(fn, rules);
  } catch (e) {
    if (!(e instanceof CannotCheck)) throw e;
    return { status: 'not-proven', detail: e.message };
  }
}

/** A rule with each parameter by its place, so that another name for one is no other rule, and the same name for another is. */
const byPlace = (fn, rule) => rule.replace(/\s+/g, '').replace(/[\p{L}_$][\p{L}\p{N}_$]*/gu, (word) => (fn.params.includes(word) ? `#${fn.params.indexOf(word)}` : word));
const written = (fn) => (fn ? [...fn.requires.map((r) => `@requires ${r}`), ...fn.ensures.map((r) => `@ensures ${r}`)] : []);

/**
 * What the user has to agree to: rules that promise less, or are gone (`is` is null when the function is). Null when there is nothing.
 * ponytail: goes by the text, so a stricter rule in other words is asked about too. Have the solvers compare them if that is a nuisance.
 */
function weakened(was, is) {
  const sets = (tag) => [was, is].map((fn) => new Set((fn?.[tag] ?? []).map((r) => byPlace(fn, r))));
  const [promised, promises] = sets('ensures');
  const [needed, needs] = sets('requires');
  if ([...promised].every((r) => promises.has(r)) && [...needs].every((r) => needed.has(r))) return null;
  const now = is?.ensures.length ? written(is) : [];
  return { key: JSON.stringify([was.name, was.params, written(was), now.length ? is.params : [], now]), was: written(was), is: now };
}

/** The answer for a function that had rules before the change, or nothing when the change left it and its rules alone. */
async function compare(was, is, approved) {
  const weaker = weakened(was, is);
  if (weaker && approved.includes(weaker.key)) {
    if (!is.ensures.length) return { status: 'not-proven', detail: AGREED_GONE };
    const now = await outcome(is, is);
    return { ...now, detail: `${now.detail} The user agreed to its new rules.`.trim() };
  }
  const edited = JSON.stringify([was.requires, was.ensures]) !== JSON.stringify([is.requires, is.ensures]);
  if (is.js === was.js && !is.problem && !edited) return null;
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
