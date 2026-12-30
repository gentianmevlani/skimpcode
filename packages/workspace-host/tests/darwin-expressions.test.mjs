import assert from 'node:assert/strict';
import test from 'node:test';
import { parseScalar, searchRepairs } from '../src/darwin-expressions.mjs';

function search(expression, cases) {
  const source = 'export function calc(x: number, y: number) { return ' + expression + '; }';
  return searchRepairs(parseScalar('calc.ts', source), cases.map(([x,y,expected]) => ({ args: [x,y], expected })));
}

test('counterexample-guided search preserves passing examples on every step and can compose fixes', () => {
  const result = search('Math.floor(x) - Math.floor(y)', [
    [1, 0, 1], [1.2, 0, 2], [1, 2, 3], [1.2, 2.1, 4], [0.2, 0, 1], [2.8, 0.8, 3],
  ]);
  assert.equal(result.status, 'CANDIDATE');
  assert.equal(result.afterExpression, 'Math.ceil(x) + Math.floor(y)');
  assert.equal(result.depth, 2);
});

test('two fixes that agree on the examples but differ elsewhere produce an ambiguity witness', () => {
  const result = search('Math.floor(x) + y', [[1.7, 0, 2], [3.8, 2, 6]]);
  assert.equal(result.status, 'ABSTAIN_AMBIGUOUS');
  assert.notEqual(result.witness.outputs[0], result.witness.outputs[1]);
  assert.equal(result.afterExpression, undefined);
});

test('unsupported code and effectful expressions are rejected without evaluation', () => {
  for (const expr of ['globalThis.x = 1', 'new Date()', 'f(x)', 'x.constructor', 'Math.random()', 'x++']) {
    assert.throws(() => search(expr, checks), /UNSUPPORTED/);
  }
});

const checks = [[1, 2, 3], [5, 2, 7]];
test('guard matching treats null, false and zero separately and rejects absent evidence', () => {
  const unit = parseScalar('v.js', 'export function f(x,y) { return x || y; }');
  const examples = [0, null, false, ''].map(x => ({ args: [x, 4], expected: x ?? 4 }));
  assert.equal(searchRepairs(unit, examples).afterExpression, 'x ?? y');
  assert.equal(searchRepairs(unit, []).status, 'NO_SPEC');
  assert.equal(search('x + y', checks).status, 'ALREADY_PASSING');
});

test('a learned token and a local edit can each unlock the second step', () => {
  const make = expression => parseScalar('rate.ts', 'export function rate(x:number,y:number){return ' + expression + ';}');
  const scale = { signature: 'scale', steps: [{ index: 1, from: '3', to: '7' }] };
  const probes = [[1,0,7], [0,2,-2], [0,0,0], [2,3,11]].map(([x,y,expected]) => ({args:[x,y],expected}));
  for (const skipped of [0, 1]) {
    const visible = probes.filter((_, i) => i !== skipped);
    const broken = make('x * 3 + y');
    assert.equal(searchRepairs(broken, visible).status, 'NO_VERIFIED_CANDIDATE');
    const result = searchRepairs(broken, visible, [scale]);
    assert.equal(result.afterExpression, 'x * 7 - y');
    assert.equal(result.route, 'composed');
    assert.equal(result.signature, 'scale');
    assert.equal(result.depth, 2);
  }
});

test('the staircase never advances through an intermediate regression or claims credit for editing the same token twice', () => {
  const unit = parseScalar('rate.ts', 'export function rate(x:number,y:number){return x * 3 + y;}');
  const skill = { signature: 'scale', steps: [{ index: 1, from: '3', to: '7' }] };
  const locked = [[1,2,5], [1,0,7], [0,1,-1]].map(([x,y,expected]) => ({args:[x,y],expected}));
  assert.equal(searchRepairs(unit, locked, [skill]).status, 'NO_VERIFIED_CANDIDATE');
  const single = parseScalar('rate.ts', 'export function rate(x:number){return x * 3;}');
  const conflict = [{args:[0],expected:0}, {args:[1],expected:6}, {args:[2],expected:14}];
  assert.equal(searchRepairs(single, conflict, [skill]).status, 'NO_VERIFIED_CANDIDATE');
});

test('trusted history enters the same disagreement check as one-step algebra', () => {
  const unit = parseScalar('amount.ts', 'export function amount(x:number,y:number){return x - y;}');
  const probes = [{args:[1,1],expected:2}, {args:[2,2],expected:4}];
  const result = searchRepairs(unit, probes, [], [{ replacement: 'x + x' }]);
  assert.equal(result.status, 'ABSTAIN_AMBIGUOUS');
  assert.notEqual(result.witness.outputs[0], result.witness.outputs[1]);
  assert.equal(result.source, undefined);
});
