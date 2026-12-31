/** Rewritten functions do what the original does: random ones, run both ways on every input of a small range. No solvers. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { Encoder } from '../src/rule-encode.mjs';
import { functionsIn } from '../src/rule-prover.mjs';

/** Random functions over a, b (numbers), pro (yes/no), tier (texts) and order.total / order.member (fields). */
export function randomFunction(seed) {
  let x = (seed + 1) * 2654435761 % 4294967296;
  const pick = (...of) => {
    x = (Math.imul(x ^ (x >>> 15), 2246822519) + 1013904223) >>> 0;
    return of[(x >>> 8) % of.length];
  };
  let names = 0;
  const num = (d, vars) => (d <= 0 ? pick('a', 'b', 'order.total', '0', '1', '3', ...vars.number) : pick(
    () => `(${num(d - 1, vars)} ${pick('+', '-', '*')} ${num(d - 1, vars)})`,
    () => `Math.${pick('min', 'max')}(${num(d - 1, vars)}, ${num(d - 1, vars)})`,
    () => `Math.floor(${num(d - 1, vars)} / ${pick('2', '3')})`,
    () => `(${yes(d - 1, vars)} ? ${num(d - 1, vars)} : ${num(d - 1, vars)})`,
    () => `half(${num(d - 1, vars)})`,
    () => `pickOne(${yes(d - 1, vars)}, ${num(d - 1, vars)})`,
    () => `-${num(0, vars)}`,
    () => num(0, vars),
  )());
  const yes = (d, vars) => (d <= 0 ? pick('pro', 'order.member', 'true', "(tier === 'pro')", "('free' !== tier)", ...vars.bool) : pick(
    () => `(${num(d - 1, vars)} ${pick('<', '<=', '>', '>=', '===', '!==')} ${num(d - 1, vars)})`,
    () => `(${yes(d - 1, vars)} ${pick('&&', '||', '===', '!==')} ${yes(d - 1, vars)})`,
    () => `!(${yes(d - 1, vars)})`,
    () => `big(${num(d - 1, vars)})`,
    () => `(${text(d - 1, vars)} === ${text(d - 1, vars)})`,
    () => yes(0, vars),
  )());
  const text = (d, vars) => (d <= 0 ? pick('tier', "'free'", "'pro'", "'team'", ...vars.text) : `(${yes(d - 1, vars)} ? ${text(d - 1, vars)} : ${text(d - 1, vars)})`);
  const of = { number: num, bool: yes, text };
  const result = pick('number', 'bool', 'text');
  const answer = (vars) => pick(...Array(5).fill(`return ${of[result](2, vars)};`), "throw new Error('no');");
  const steps = (n, vars) => {
    if (n <= 0) return answer(vars);
    const kind = pick('number', 'bool', 'text');
    const name = pick(`x${names++}`, 'pro');
    const hides = name === 'pro' ? { ...vars, bool: vars.bool } : vars;
    return pick(
      () => {
        if (name === 'pro') return `{ const pro = ${yes(1, { ...vars, bool: [] }).replace(/\bpro\b/g, 'order.member')}; if (pro) { ${answer(hides)} } } ${steps(n - 1, vars)}`;
        return `let ${name} = ${of[kind](2, vars)}; ${steps(n - 1, { ...vars, [kind]: [...vars[kind], name] })}`;
      },
      () => `if (${yes(1, vars)}) { ${steps(n - 1, vars)} } ${steps(n - 1, vars)}`,
      () => `if (${num(1, vars)}) a ${pick('=', '+=', '-=')} ${num(1, vars)}; else { pro = ${yes(1, vars)}; b++; } ${steps(n - 1, vars)}`,
      () => `if (${yes(1, vars)}) { ${answer(vars)} } else { ${steps(n - 1, vars)} }`,
    )();
  };
  const code = `function f(a: number, b: number, pro: boolean, tier: 'free' | 'pro', order: { total: number; member: boolean }): ${{ number: 'number', bool: 'boolean', text: "'free' | 'pro' | 'team'" }[result]} { ${steps(3, { number: [], bool: [], text: [] })} }`;
  return { code, result };
}
export const HELPERS = 'const half = (x: number): number => Math.floor(x / 2);\nfunction big(x: number): boolean { return x > 2; }\nfunction pickOne(yes: boolean, x: number): number { return yes ? half(x) : x + 1; }\n';
export const inputs = [-3, 0, 1, 4].flatMap((a) => [-1, 2].flatMap((b) => [true, false].flatMap((pro) => ['free', 'pro'].flatMap((tier) => [0, 5].flatMap((total) => [true, false].map((member) => [a, b, pro, tier, { total, member }]))))));

test('random functions give the same results and throws after they are rewritten', () => {
  const seen = { number: 0, bool: 0, text: 0, threw: 0 };
  for (let seed = 0; seed < 400; seed += 1) {
    const { code } = randomFunction(seed);
    const fn = functionsIn('f.ts', HELPERS + code).get('f');
    const encoder = new Encoder(fn);
    const body = encoder.body((result) => `(did(${result}), true)`, "(did('threw'), true)");
    const original = vm.runInNewContext(`${[...encoder.used.values()].map((h) => h.js).join('\n')}\n(${fn.js.replace(/;$/, '')})`);
    let did;
    const rewritten = new Function('did', ...encoder.slots.map((s) => s.name), body);
    for (const args of inputs) {
      let expected;
      try {
        expected = original(...structuredClone(args));
        seen[fn.result.kind] += 1;
      } catch {
        expected = 'threw';
        seen.threw += 1;
      }
      const numbers = encoder.slots.map((s) => {
        const value = s.field === null ? args[s.param] : args[s.param][s.field];
        return s.kind === 'number' ? value : s.kind === 'bool' ? Number(value) : encoder.code(value);
      });
      did = undefined;
      rewritten((value) => { did = value; }, ...numbers);
      if (expected === 'threw') assert.equal(did, 'threw', code);
      else if (fn.result.kind === 'bool') assert.equal(did, expected, code);
      else if (fn.result.kind === 'text') assert.equal(did, encoder.code(expected), code);
      else assert.equal(did + 0, expected + 0, `${code}\n${JSON.stringify(args)}`);
    }
  }
  for (const [kind, times] of Object.entries(seen)) assert.ok(times > 500, `${kind}: ${times}`);
});

test('short-circuiting && and || do not execute right-hand ternary or helper branches when skipped', () => {
  const src = `
    const guarded = (x: number): number => (x === 1 ? 10 : Math.floor(100 / x));
    export function f(a: number, flag: boolean): number {
      const andOk = a > 0 && (flag ? Math.floor(100 / a) : Math.floor(50 / a)) > 5;
      const orOk = a === 0 || guarded(a) > 5;
      return andOk ? 1 : (orOk ? 2 : 0);
    }
  `;
  const fn = functionsIn('f.ts', src).get('f');
  const encoder = new Encoder(fn);
  const body = encoder.body((result) => `(did(${result}), true)`, "(did('threw'), true)");
  // In the rewritten code, neither division by 0 branch may run when a === 0.
  let threw = false;
  const instrumented = body.replaceAll('Math.floor(', 'safeFloor(');
  const rewritten = new Function('did', 'safeFloor', ...encoder.slots.map((s) => s.name), instrumented);
  let did;
  const safeFloor = (v) => {
    if (!Number.isFinite(v)) threw = true;
    return Math.floor(v);
  };
  rewritten((v) => { did = v; }, safeFloor, 0, 0);
  assert.equal(threw, false, `rewritten evaluated skipped short-circuit RHS:\n${body}`);
  assert.equal(did, 2);
});
