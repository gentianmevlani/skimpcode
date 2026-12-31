/** Rules written above a function, proven for every whole number they allow or broken by one that was really tried. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkRules, findWeakenedRules } from '../src/rule-prover.mjs';

const RULES = `/**
 * What is left to pay.
 * @requires price >= 0 && price <= 1000000
 * @requires off >= 0 && off <= 100
 * @ensures result >= 0
 * @ensures result <= price
 */
`;
const GOOD = `${RULES}export function discount(price: number, off: number): number {
  return price > off ? price - off : 0;
}
`;
const bad = (text) => text.replace('price > off ? price - off : 0', 'price - off');
const same = (text) => text.replace('price > off', 'off < price');
const one = async (before, after, path = 'src/price.ts') => {
  const results = await checkRules([{ path, before, after }]);
  assert.equal(results.length, 1, JSON.stringify(results));
  return results[0];
};

// Most of the time goes to the solvers, which are programs of their own.
describe('rules above a function', { concurrency: 4 }, () => {
test('a change that keeps the rules is proven, and one that breaks them comes with an input that shows it', async () => {
  const kept = await one(GOOD, same(GOOD));
  assert.deepEqual([kept.status, kept.path, kept.name, kept.line], ['proven', 'src/price.ts', 'discount', 8]);

  const broken = await one(GOOD, bad(GOOD));
  assert.equal(broken.status, 'broken');
  const [, price, off, result] = broken.detail.match(/price = (\d+), off = (\d+) it returns (-?\d+), which breaks `result >= 0`/).map(Number);
  assert.equal(price - off, result);
  assert.ok(result < 0);
});

test('the rules are the ones from before the change: weaker or removed ones do not count', async () => {
  for (const edited of [bad(GOOD).replace('result >= 0', 'result >= -100'), bad(GOOD).replace(RULES, '')]) {
    const r = await one(GOOD, edited);
    assert.equal(r.status, 'broken');
    assert.match(r.detail, /as they were before this change/);
  }
  assert.match((await one(GOOD, 'export const x = 1;\n')).detail, /is gone/);
  assert.match((await one(GOOD, '')).detail, /is gone/);
  // Also when the code stays as it is: once that is saved, the weaker rule is the one the next change is held to.
  const weaker = await one(GOOD, GOOD.replace('result >= 0', 'result >= -100'));
  assert.equal(weaker.status, 'proven');
  assert.match(weaker.detail, /edits its rules.*as they were before this change/);
});

test('says which rules got weaker, and holds a function to the new ones once the user agreed to exactly those', async () => {
  const weaker = GOOD.replace('result >= 0', 'result >= -100');
  const work = bad(weaker);
  const first = await one(GOOD, work);
  assert.equal(first.status, 'broken');
  assert.deepEqual([first.weaker.was.at(-2), first.weaker.is.at(-2)], ['@ensures result >= 0', '@ensures result >= -100']);
  const check = async (after, approved = [first.weaker.key], path = 'src/price.ts') => (await checkRules([{ path, before: GOOD, after, approved }]))[0];
  const agreed = await check(work);
  assert.deepEqual([agreed.status, agreed.weaker], ['proven', undefined]);
  assert.match(agreed.detail, /user agreed/);
  // A yes is for those rules only.
  assert.equal((await check(bad(GOOD).replace('result >= 0', 'result >= -101'))).status, 'broken');
  // Without its rules, or gone.
  for (const after of [GOOD.replace(RULES, ''), 'export const x = 1;\n']) {
    const lost = await check(after, []);
    assert.deepEqual(lost.weaker.is, []);
    const fine = await check(after, [lost.weaker.key]);
    assert.deepEqual([fine.status, fine.weaker], ['not-proven', undefined]);
    assert.match(fine.detail, /user agreed/);
  }
});

test('stricter, moved and renamed rules need no yes, and the same words about swapped parameters do', async () => {
  const weaker = async (after) => Boolean((await one(GOOD, after)).weaker);
  assert.equal(await weaker(GOOD.replace(' * @ensures result >= 0', ' * @ensures result >= 0\n * @ensures result <= 1000000')), false);
  assert.equal(await weaker(GOOD.replace(' * @requires off >= 0 && off <= 100\n', '')), false);
  assert.equal(await weaker(GOOD.replaceAll('price', 'cents')), false);
  assert.equal(await weaker(GOOD.replace('off <= 100', 'off <= 50')), true); // Fewer inputs are promised anything.
  assert.equal(await weaker(GOOD.replace('price: number, off: number', 'off: number, price: number')), true);
  const moved = await checkRules([{ path: 'a.ts', before: GOOD, after: 'export const x = 1;\n' }, { path: 'b.ts', before: '', after: GOOD }]);
  assert.deepEqual(moved.filter((r) => r.weaker), []);
});

test('a new function is held to the rules that came with it, and the answer says who wrote them', async () => {
  const other = 'export const x = 1;\n';
  for (const before of ['', other]) {
    const kept = await one(before, before + GOOD);
    assert.equal(kept.status, 'proven');
    assert.match(kept.detail, /wrote these rules itself/);
    const broken = await one(before, before + bad(GOOD));
    assert.equal(broken.status, 'broken');
    assert.match(broken.detail, /With price = 0, off = 1 it returns -1, which breaks `result >= 0`.*wrote these rules itself/);
  }
  // The same for the first rules of a function that had none, although its code is the same.
  const first = await one(GOOD.replace(RULES, ''), GOOD);
  assert.equal(first.status, 'proven');
  assert.match(first.detail, /wrote these rules itself/);
  const contradiction = GOOD.replace('off <= 100', 'off <= -1');
  assert.equal((await one('', contradiction)).status, 'not-proven');
});

test('a function cannot shed its rules by moving or by taking another name', async () => {
  const weak = bad(GOOD).replace('result >= 0', 'result >= -100');
  const other = 'export const x = 1;\n';
  // In another file it is still the same function, with the rules it had.
  const moved = await checkRules([{ path: 'a.ts', before: GOOD, after: other }, { path: 'b.ts', before: '', after: weak }]);
  assert.deepEqual(moved.map((r) => [r.path, r.status]), [['b.ts', 'broken']]);
  assert.match(moved[0].detail, /as they were before this change/);
  // One that was there already and never had rules did not move.
  const plain = 'export function discount(a) {\n  return 0 - a;\n}\n';
  const apart = await checkRules([{ path: 'a.ts', before: GOOD, after: other }, { path: 'b.ts', before: plain, after: other + plain }]);
  assert.deepEqual(apart.map((r) => [r.path, r.status]), [['a.ts', 'not-proven']]);
  // Under another name it is a new one, and the answer also says that the old one is gone.
  const renamed = await checkRules([{ path: 'a.ts', before: GOOD, after: weak.replace('discount', 'reduce') }]);
  assert.deepEqual(renamed.map((r) => [r.name, r.status]), [['discount', 'not-proven'], ['reduce', 'proven']]);
  assert.match(renamed[0].detail, /is gone/);
  assert.match(renamed[1].detail, /wrote these rules itself/);
});

test('says nothing about functions the change left alone, and does not blame it for what was broken already', async () => {
  assert.deepEqual(await checkRules([{ path: 'a.ts', before: GOOD, after: `${GOOD}export const more = 1;\n` }]), []);
  assert.deepEqual(await checkRules([{ path: 'a.ts', before: 'export const f = 1;', after: 'export const f = 2;' }]), []);
  assert.equal((await one(bad(GOOD), bad(GOOD).replace('price - off', 'price - off - 1'))).status, 'already-broken');
});

test('follows renamed parameters by their place, and stops when there are more or fewer', async () => {
  const renamed = GOOD.replace(RULES, '').replaceAll('price', 'cents').replaceAll('off', 'percent');
  assert.equal((await one(GOOD, renamed)).status, 'proven');
  assert.equal((await one(GOOD, bad(GOOD).replace(RULES, '').replaceAll('price', 'cents').replaceAll('off', 'percent'))).status, 'broken');
  const more = await one(GOOD, GOOD.replace('off: number)', 'off: number, extra: number)'));
  assert.deepEqual([more.status, /parameters/.test(more.detail)], ['not-proven', true]);
});

test('reads arrow functions, plain JavaScript and several statements', async () => {
  const clamp = `/**
 * @requires lo <= hi
 * @ensures result >= lo && result <= hi
 */
export const clamp = (x, lo, hi) => {
  // A brace in a comment } is not the end.
  if (x < lo) return lo;
  if (x > hi) return hi;
  return x;
};
`;
  assert.equal((await one(clamp, clamp.replace('x < lo', 'x <= lo'), 'clamp.js')).status, 'proven');
  assert.equal((await one(clamp, clamp.replace('return hi', 'return x'), 'clamp.js')).status, 'broken');
  const short = '/** @requires a >= 0 && a <= 9\n * @ensures result === a * 2 */\nconst twice = (a) => a * 2;\n';
  assert.equal((await one(short, short.replace('a * 2;', 'a + a;'), 'twice.js')).status, 'proven');
  const not = '/** @requires a >= 0 && a <= 9\n * @ensures !(result > 0) && -result === a */\nfunction minus(a) {\n  return -a;\n}\n';
  assert.equal((await one(not, not.replace('-a;', '0 - a;'), 'minus.js')).status, 'proven');
  const percent = GOOD.replace('price > off ? price - off : 0', 'price - Math.floor((price * off) / 100)');
  assert.equal((await one(GOOD, percent)).status, 'proven');
});

test('does not call something proven that is only true for exact integers, not for JavaScript numbers', async () => {
  // 9007199254740992 + 1 is 9007199254740992 in JavaScript.
  const next = '/** @requires a >= 0 && a <= LIMIT\n * @ensures result > a */\nexport function next(a) {\n  return a + 1;\n}\n';
  const big = next.replace('LIMIT', '9007199254740991');
  const r = await one(big, big.replace('a + 1', '1 + a'), 'next.js');
  assert.equal(r.status, 'not-proven');
  assert.match(r.detail, /too large/);
  const steps = '/** @requires a >= 0 && a <= 9007199254740991\n * @ensures result === 1 */\nexport function f(a) {\n  return a * 1001 + 1 - a * 1001;\n}\n';
  assert.notEqual((await one(steps, steps.replace('1 - a', '1 - 1 * a'), 'f.js')).status, 'proven');
  const small = next.replace('LIMIT', '9007199254740990');
  assert.equal((await one(small, small.replace('a + 1', '1 + a'), 'next.js')).status, 'proven');
});

test('says why it cannot prove something, and never calls that proven or broken', async () => {
  const rule = (requires, ensures, body, params = 'a') => `/** ${requires ? `@requires ${requires}\n * ` : ''}@ensures ${ensures} */\nexport function f(${params}) {\n  ${body}\n}\n`;
  const cases = [
    [rule('a >= 0', 'result >= 0', 'return a.length;'), /f/],
    [rule('a >= 5 && a <= 3', 'result === 99', 'return a;'), /contradict/],
    [rule('a >= 0', 'result is nice', 'return a;'), /`result is nice`/],
    [rule('a >= 0', 'result >= other', 'return a;'), /`other`/],
    [rule('a >= 0', 'result / 2 >= 0', 'return a;'), /`result \/ 2 >= 0`/],
    [rule('a >= 0', 'result', 'return a;'), /`result`/],
    [rule('a >= 0', 'result >= 0', 'return a;', 'a: string'), /whole numbers/],
    [rule('a >= 0', 'result >= 0', 'return a;', 'a?: number'), /parameters/],
    [rule('a >= 0', 'result >= 0', 'return a;', '{ a }'), /parameters/],
  ];
  const results = await checkRules(cases.map(([text], i) => ({ path: `${i}.ts`, before: text, after: text.replace('return ', 'return 0 + ') })));
  assert.equal(results.length, cases.length);
  results.forEach((r, i) => {
    assert.equal(r.status, 'not-proven', `${i}: ${r.detail}`);
    assert.match(r.detail, cases[i][1]);
  });
});

test('runs nothing of a function that reaches outside its own numbers', async () => {
  const text = '/** @ensures result >= 0 */\nexport function f(a) {\n  return 1;\n}\n';
  globalThis.reached = false;
  const reach = text.replace('return 1;', "Math.constructor.constructor('globalThis.reached = true')(); return 1;");
  assert.equal((await one(text, reach, 'f.js')).status, 'not-proven');
  assert.equal(globalThis.reached, false);
  delete globalThis.reached;
});

test('as a program it reads the files and prints the results, and says when the solvers are missing', () => {
  const run = (env, after = same(GOOD), absent = '') => {
    const input = JSON.stringify([{ path: 'src/price.ts', before: GOOD, after }]);
    // As on a Mac without them: no file there, nor in PATH.
    const hide = `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module'; const has = fs.existsSync; fs.existsSync = (p) => !/(${absent})$/.test(p) && has(p); syncBuiltinESMExports();`;
    const args = [...(absent ? ['--import', `data:text/javascript,${encodeURIComponent(hide)}`] : []), fileURLToPath(new URL('../src/rule-prover.mjs', import.meta.url))];
    const r = spawnSync(process.execPath, args, { input, encoding: 'utf8', env: { ...process.env, ...(absent ? { PATH: '/usr/bin:/bin' } : {}), ...env } });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout)[0];
  };
  assert.equal(run({}).status, 'proven');
  for (const [without, missing] of [
    [run({ Z3_PATH: '/usr/bin/false', CVC5_PATH: '/usr/bin/false' }), 'Z3 and cvc5'],
    [run({}, undefined, 'z3|cvc5'), 'Z3 and cvc5'],
    [run({}, undefined, 'z3'), 'Z3'],
    [run({}, undefined, 'cvc5'), 'cvc5'],
  ]) {
    assert.equal(without.status, 'not-proven');
    // How many it tried is how much that says.
    const [, tried, names] = /^Only a bounded check: (\d+) allowed inputs were tried and none broke a rule\. A proof needs both Z3 and cvc5, and this Mac has no working (.+)\.$/.exec(without.detail) ?? assert.fail(without.detail);
    assert.ok(tried > 5 && tried < 2048, tried);
    assert.equal(names, missing);
  }
  // What breaks a rule needs no solver to be seen, and rules that allow nothing are not a check.
  const broken = run({}, bad(GOOD), 'z3|cvc5');
  assert.equal(broken.status, 'broken');
  assert.match(broken.detail, /With price = 0, off = 1 it returns -1/);
});

test('finds rules that got weaker or are gone without any solver, and exactly those the full check finds', async () => {
  const was = { path: 'src/price.ts', before: GOOD };
  const cases = {
    'a weaker @ensures': [{ ...was, after: GOOD.replace('result >= 0', 'result >= -100') }],
    'a narrower @requires': [{ ...was, after: GOOD.replace('price <= 1000000', 'price <= 10') }],
    'swapped parameters': [{ ...was, after: GOOD.replace('price: number, off: number', 'off: number, price: number') }],
    'no rules': [{ ...was, after: GOOD.replace(RULES, '') }],
    'no function': [{ ...was, after: 'export const x = 1;\n' }],
    'no file': [{ ...was, after: '' }],
    'moved and weaker': [{ ...was, after: '' }, { path: 'src/new.ts', before: '', after: GOOD.replace('result <= price', 'result <= price + 1') }],
  };
  for (const [name, files] of Object.entries(cases)) {
    const found = findWeakenedRules(files);
    assert.equal(found.length, 1, name);
    assert.deepEqual(Object.keys(found[0]).sort(), ['line', 'name', 'path', 'weaker'], name);
    assert.equal(found[0].name, 'discount', name);
    assert.ok(found[0].weaker.was.includes('@ensures result >= 0'), name);
    // The same key as the full check, so that one yes counts for both.
    const full = (await checkRules(files)).filter((r) => r.weaker).map(({ path, name: fn, line, weaker }) => ({ path, name: fn, line, weaker }));
    assert.deepEqual(found, full, name);
    assert.deepEqual(findWeakenedRules(files.map((f) => ({ ...f, approved: [found[0].weaker.key] }))), [], name);
  }
  const renamed = GOOD.replaceAll('price', 'cost');
  for (const after of [GOOD, bad(GOOD), renamed, GOOD.replace(' * @ensures result >= 0', ' * @ensures result >= 0\n * @ensures result >= -1')]) assert.deepEqual(findWeakenedRules([{ ...was, after }]), []);
  assert.deepEqual(findWeakenedRules([{ ...was, after: '' }, { path: 'src/new.ts', before: '', after: GOOD }]), []);

  const program = fileURLToPath(new URL('../src/rule-prover.mjs', import.meta.url));
  const said = spawnSync(process.execPath, [program, '--weaker'], { input: JSON.stringify(cases['a weaker @ensures']), encoding: 'utf8', env: { ...process.env, Z3_PATH: '/usr/bin/false', CVC5_PATH: '/usr/bin/false' } });
  assert.deepEqual(JSON.parse(said.stdout), findWeakenedRules(cases['a weaker @ensures']), said.stderr);
});
const fnWith = (rules, code) => `/**\n${rules.map((r) => ` * ${r}`).join('\n')}\n */\n${code}\n`;
const A = '@requires a >= 0 && a <= 100000';
const alone = (rules, code, more = '') => one('', more + fnWith(rules, code), 'src/f.ts');
const proven = async (...on) => { const r = await alone(...on); assert.equal(r.status, 'proven', r.detail); };
const breaks = async (says, ...on) => { const r = await alone(...on); assert.equal(r.status, 'broken', r.detail); assert.match(r.detail, says); };
const declined = async (says, ...on) => { const r = await alone(...on); assert.equal(r.status, 'not-proven', r.detail); assert.match(r.detail, says); };

test('yes/no parameters, results and variables', async () => {
  await proven([A, '@ensures result === (a > 10)'], 'export function f(a: number): boolean { return a > 10; }');
  await proven([A, '@ensures !pro || result === a * 2', '@ensures pro || result === a'], 'export function f(a: number, pro: boolean): number { const twice = pro && a > 0; return twice ? a * 2 : a; }');
  await breaks(/With a = 10 it returns true, which breaks/, [A, '@ensures result === (a > 10)'], 'export function f(a: number): boolean { return a >= 10; }');
  await breaks(/a = 1, pro = false it returns 2/, [A, '@ensures pro || result === a'], 'export function f(a: number, pro: boolean): number { return pro ? a : a * 2; }');
  // Always false in JavaScript, although 1 stands for yes in the proof.
  await declined(/pro === 1/, [A, '@ensures result === a'], 'export function f(a: number, pro: boolean): number { return pro === 1 ? a * 2 : a; }');
  await declined(/cannot be read/, [A, '@ensures pro === 1 || result === a'], 'export function f(a: number, pro: boolean): number { return pro ? a * 2 : a; }');
});

test('fixed text options, written in place or as a type of the file', async () => {
  const rules = [A, "@ensures tier !== 'pro' || result === a * 2", "@ensures tier === 'pro' || result === a"];
  const code = "export function f(a: number, tier: 'free' | 'pro'): number { return tier === 'pro' ? a * 2 : a; }";
  await proven(rules, code);
  await proven(rules, code.replace("'free' | 'pro'", 'Tier'), "type Tier = 'free' | 'pro';\n");
  await breaks(/With a = 1, tier = 'free' it returns 2/, rules, code.replace("=== 'pro'", "!== 'none'"));
  await proven([A, "@ensures result !== 'low' || a < 10"], "export function f(a: number): 'low' | 'high' { return a < 10 ? 'low' : 'high'; }");
  await declined(/string/, [A, '@ensures result === a'], 'export function f(a: number, tier: string): number { return a; }');
  await declined(/switch/i, [A, '@ensures result >= a'], "export function f(a: number, tier: 'free' | 'pro'): number { switch (tier) { case 'pro': return a * 2; default: return a; } }");
});

test('throwing breaks a rule, unless @throws says when it may', async () => {
  const code = "export function f(a: number): number { if (a < 1) throw new RangeError('too small'); return a; }";
  await breaks(/With a = 0 it throws.*@throws/, [A, '@ensures result >= 1'], code);
  await breaks(/With a = 0 it throws/, [A, '@ensures result >= 1', '@throws {RangeError} if it is too small'], code);
  await proven([A, '@ensures result >= 1', '@throws a < 1'], code);
  await breaks(/With a = 1 it throws/, [A, '@ensures result >= 1', '@throws a < 1'], code.replace('a < 1', 'a < 5'));
  await declined(/throw/, [A, '@ensures result >= 1', '@throws a < 1'], code.replace("new RangeError('too small')", 'a'));
  await declined(/try/i, [A, '@ensures result >= 0'], 'export function f(a: number): number { try { return a; } catch { return 0; } }');
});

test('an agent cannot get out of a rule by throwing, and allowing it needs a yes', async () => {
  const thrown = GOOD.replace('  return price', "  if (off > price) throw new Error('no');\n  return price");
  assert.equal((await one(GOOD, thrown)).status, 'broken');
  const allowed = thrown.replace(' * @ensures result >= 0', ' * @throws off > price\n * @ensures result >= 0');
  const asked = await one(GOOD, allowed);
  assert.equal(asked.status, 'broken');
  assert.ok(asked.weaker.is.includes('@throws off > price'));
  assert.deepEqual(findWeakenedRules([{ path: 'src/price.ts', before: GOOD, after: allowed }]).map((r) => r.weaker.key), [asked.weaker.key]);
  const [agreed] = await checkRules([{ path: 'src/price.ts', before: GOOD, after: allowed, approved: [asked.weaker.key] }]);
  assert.equal(agreed.status, 'proven', agreed.detail);
  // Words for people allow nothing, so they need no yes.
  for (const words of ['{Error} if off is wrong', 'when off is wrong']) {
    assert.deepEqual(await checkRules([{ path: 'a.ts', before: GOOD, after: GOOD.replace(' * @ensures result >= 0', ` * @throws ${words}\n * @ensures result >= 0`) }]), []);
  }
});

test('literal defaults, when the rules allow them', async () => {
  const code = 'export function f(a: number, b: number = 0): number { return a + b; }';
  await proven([A, '@requires b >= 0 && b <= 9', '@ensures result >= a'], code);
  await proven([A, '@ensures !up || result === a + 1'], 'export function f(a: number, up = true): number { return up ? a + 1 : a; }');
  await breaks(/b = -1/, [A, '@requires b >= -1 && b <= 9', '@ensures result >= a'], code);
  await declined(/`b`.*0.*`b >= 1`/, ['@requires a >= 0 && a <= 9 && b >= 1 && b <= 9', '@ensures result > a'], code);
  await declined(/default/, [A, '@ensures result >= a'], code.replace('= 0', '= a'));
});

test('fields of an object that it reads', async () => {
  const rules = ['@requires order.total >= 0 && order.total <= 1000', '@ensures order.member || result === order.total', '@ensures result >= 0'];
  const code = 'export function f(order: Order): number { return order.member ? Math.floor(order.total / 2) : order.total; }';
  const type = 'interface Order { id: string; readonly total: number; member: boolean; note?: string }\n';
  await proven(rules, code, type);
  await proven(rules, code.replace('Order', '{ total: number; member: boolean }'));
  await breaks(/order\.total = 1, order\.member = false it returns 0/, rules, code.replace('order.member ?', '!order.member ?'), type);
  for (const [says, body] of [
    [/order\.id/, 'return order.id === order.id ? 1 : 0;'], [/order\.note/, 'return order.note ? 1 : 0;'], [/order/, 'order.total = 3; return order.total;'],
    [/total/, 'const { total } = order; return total;'], [/order/, 'return g(order);'], [/order\?\.total/, 'return order?.total;'],
  ]) await declined(says, rules, `export function f(order: Order): number { ${body} }`, `${type}function g(o: Order): number { return o.total; }\n`);
});

test('helpers of the file that are one return', async () => {
  const half = 'const half = (x: number): number => (x > 10 ? Math.floor(x / 2) : x);\n';
  const code = 'export function f(a: number): number { return Math.max(half(a), 1) + 1; }';
  await proven([A, '@ensures result >= 2 && result <= a + 2'], code, half);
  await breaks(/a = 11 it returns 6/, [A, '@ensures result >= a'], code, half);
  await proven([A, '@ensures result === big(a)'.replace('big(a)', '(a > 10)')], 'export function f(a: number): boolean { return big(a); }', 'function big(x: number) { return x > 10; }\n');
  await declined(/`g`/, [A, '@ensures result >= 0'], 'export function f(a: number): number { return g(a); }', 'function g(x: number): number { const y = x; return y; }\n');
  await declined(/itself/, [A, '@ensures result >= 0'], 'export function f(a: number): number { return g(a); }', 'function g(x: number): number { return x > 0 ? g(x - 1) : 0; }\n');
  await declined(/`g`/, [A, '@ensures result >= 0'], 'export function f(a: number): number { return g(a); }', "import { g } from './g';\n");
});

test('a change to a helper or a type is a change to the functions that use it', async () => {
  const text = `const twice = (x: number): number => x * 2;\ntype Tier = 'free' | 'pro';\n${fnWith([A, '@ensures result >= a'], "export function f(a: number, tier: Tier): number { return tier === 'pro' ? twice(a) : a; }")}`;
  assert.equal((await one(text, text.replace('x * 2', 'x - 2'))).status, 'broken');
  assert.equal((await one(text, text.replace('x * 2', 'x + x'))).status, 'proven');
  assert.deepEqual(await checkRules([{ path: 'a.ts', before: text, after: `${text}export const other = 1;\n` }]), []);
  // More options: the rule now covers more. Fewer: it promises less, so that takes a yes.
  assert.equal((await one(text, text.replace("'free' |", "'free' | 'team' |"))).weaker, undefined);
  const fewer = text.replace("'free' | ", '');
  const asked = await one(text, fewer);
  assert.ok(asked.weaker);
  assert.deepEqual(findWeakenedRules([{ path: 'a.ts', before: text, after: fewer }]).map((r) => r.weaker.key), [asked.weaker.key]);
  assert.equal((await checkRules([{ path: 'a.ts', before: text, after: fewer, approved: [asked.weaker.key] }]))[0].weaker, undefined);
});

test('text inside a rule is compared as it is written', () => {
  const text = (option, name = 'tier') => fnWith([`@ensures ${name} !== '${option}' || result > 0`], `export function f(${name}: 'a b' | 'ab' | 'tier' | 'x'): number { return 1; }`);
  const weaker = (before, after) => findWeakenedRules([{ path: 'a.ts', before, after }]).length;
  assert.equal(weaker(text('a b'), text('ab')), 1);
  assert.equal(weaker(text('tier'), text('x', 'x')), 1); // Not the parameters of those names.
  assert.equal(weaker(text('ab'), text('ab', 'plan')), 0);
  assert.equal(weaker(text('ab'), text('ab').replace("tier !== 'ab'", "tier  !==  'ab'")), 0);
});

test('the rules are about what was passed in, and names mean what they mean in JavaScript', async () => {
  await breaks(/a = 0, pro = false it returns 1/, [A, '@ensures result === a'], 'export function f(a: number, pro: boolean): number { a = a + 1; return a; }');
  await breaks(/returns 5/, [A, '@ensures result === a'], 'export function f(a: number, pro: boolean): number { if (pro) { const a = 5; return a; } return a; }');
  await declined(/`g`/, [A, '@ensures result === a'], 'export function f(a: number, g: boolean): number { return g(a); }', 'const g = (x: number): number => x;\n');
  await declined(/return/, [A, '@ensures result === a'], 'export function f(a: number, pro: boolean): number { if (pro) { return a; } }');
});

test('runs nothing of a helper, an error text or a default that reaches outside', async () => {
  const reach = "Math.constructor.constructor('globalThis.reached = true')()";
  globalThis.reached = false;
  for (const [code, more] of [
    ['export function f(a: number): number { return g(a); }', `const g = (x: number): number => ${reach};\n`],
    [`export function f(a: number): number { if (a < 1) throw new Error(${reach}); return a; }`],
    [`export function f(a: number, b: number = ${reach}): number { return a; }`],
  ]) assert.equal((await alone([A, '@ensures result >= 0'], code, more)).status, 'not-proven');
  assert.equal(globalThis.reached, false);
  delete globalThis.reached;
});

test('refuses a parameter named result so @ensures result can never silently check an input', async () => {
  // Without this guard, `slotOf("result")` resolves the parameter instead of the return value
  // and proves `return -999` against `@ensures result >= 0`.
  await declined(/`result`/, ['@requires result >= 0 && result <= 10', '@ensures result >= 0'], 'export function f(result: number, ok: boolean): number { return -999; }');
  await declined(/`result`/, ['@requires result >= 0 && result <= 10', '@ensures result >= 0'], 'export function f(result: number): number { return -999; }');
});

test('handles untyped string defaults without crashing and proves ISLX-reserved parameter and function names', async () => {
  // Untyped string default has TS type `string`, not a closed union; must return not-proven, never throw TypeError.
  await declined(/mode/, [A, '@ensures result >= a'], "export function f(a: number, mode = 'fast'): number { return mode === 'fast' ? a : a + 1; }");
  // Common JS/TS names like `input` and `state` collide with ISLX keywords in plain mode and must still prove or refute cleanly.
  await proven(['@requires input >= 0 && input <= 100', '@ensures result === input * 2'], 'export function double(input: number): number { return input * 2; }');
  await proven(['@requires state >= 0 && state <= 100', '@ensures result === state + 1'], 'export function state(state: number): number { return state + 1; }');
  await breaks(/With state = 0 it returns -1/, ['@requires state >= 0 && state <= 100', '@ensures result >= 0'], 'export function state(state: number): number { return state - 1; }');
});

test('preserves short-circuit evaluation for && and || when the right-hand side contains ternaries or helpers', async () => {
  // At a = 0, JS short-circuits `a > 0 && ...` and never evaluates division by a.
  await proven(
    [A, '@ensures result === 0 || result === 1'],
    'export function f(a: number, flag: boolean): number { if (a > 0 && (flag ? Math.floor(100 / a) : Math.floor(50 / a)) > 5) return 1; return 0; }',
  );
  await proven(
    [A, '@ensures result === 0 || result === 1'],
    'export function f(a: number, flag: boolean): number { if (a === 0 || (flag ? Math.floor(100 / a) : Math.floor(50 / a)) > 5) return 1; return 0; }',
  );
  await proven(
    [A, '@ensures result === 0 || result === 1'],
    'export function f(a: number): number { const ok = a > 0 && scaled(a) > 5; return ok ? 1 : 0; }',
    'const scaled = (x: number): number => (x === 1 ? 10 : Math.floor(100 / x));\n',
  );
});
});
