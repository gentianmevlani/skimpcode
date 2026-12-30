import assert from 'node:assert/strict';
import test from 'node:test';
import { createGraphProgram } from '../src/relational-ast.mjs';
import { extractMultiFileOperator } from '../src/ascension-anti-unify.mjs';
import { matchAndInstantiateMultiFileOperator, coordinatedCandidates } from '../src/darwin-multifile-matcher.mjs';
const graph = (a, b, other = {}) =>
  createGraphProgram(new Map(Object.entries({ 'a.ts': a, 'b.ts': b, ...other })));
const provider = 'export const read=(x:number|null)=>x;';
const consumer = "import * as ns from './a'; export function sum(x:number){const z=ns.read(x);return 2+z;}";
const extract = (a, b) => extractMultiFileOperator({ preProgram: a, postProgram: b });
const seed = () =>
  extract(
    graph(provider, consumer),
    graph(provider.replace('=>x;', '=>{return x ?? 0;}'), consumer.replace('2+z', '2+(z ?? 0)')),
  );
const match = (operator, program, expected) =>
  matchAndInstantiateMultiFileOperator({
    operator,
    program,
    faultSliceFiles: ['b.ts'],
    verifyOracle: async files => ({ ok: expected.every(([p, str]) => files.get(p)?.includes(str)) }),
  });
test('single use const and namespace seed learns one call, binds a bare call inside a ternary and an if return', async () => {
  const op = seed();
  assert.deepEqual(op.typeDelta, { params: ['null|number'], before: 'null|number', after: 'number' });
  assert.doesNotMatch(JSON.stringify(op), /ns\.|read\(|\bz\b/);
  const program = graph(
    'export function parse(v:number|null){if(v===1)return 1;return v;}',
    "import {parse} from './a'; export const calc=(r:number)=>r?parse(r):0;",
  );
  const r = await match(op, program, [
    ['a.ts', 'return v ?? 0;'],
    ['b.ts', '(parse(r) ?? 0)'],
  ]);
  assert.equal(r.matched, true);
  assert.match(r.patchedFiles.get('a.ts'), /return 1;/);
});
test('normalization preserves local binding, comments and evaluation count; shadowed or mutable references are not folded', async () => {
  const op = seed();
  const call =
    "import {read} from './a'; export function use(v:number){const local=read(v);/*keep*/return 3+local;}";
  const r = await match(op, graph(provider, call), [
    ['a.ts', 'x ?? 0'],
    ['b.ts', '3+(local ?? 0)'],
  ]);
  assert.equal(r.patchedFiles.get('b.ts'), call.replace('3+local', '3+(local ?? 0)'));
  for (const original of [call.replace('const local', 'let local'), call.replace('3+local', 'local+local')])
    assert.throws(() =>
      extract(
        graph(provider, original),
        graph(provider.replace('=>x;', '=>x ?? 0;'), original.replace('+local', '+(local ?? 0)')),
      ),
    );
});
test('provider delta applies to both branch leaves, including explicit nullable contract, with no string false hit', async () => {
  const pre = 'export function f(x:number):number{return x;}';
  const use = "import {f} from './a';export const u=(v:number)=>f(v);";
  const op = extract(
    graph(pre, use),
    graph(pre.replace(':number{return x;', ':number|null{return x || null;'), use.replace('f(v)', '(f(v) ?? 0)')),
  );
  const input = 'export const f=(n:number):number=>n>1?n:Math.abs(n);';
  const r = await match(op, graph(input, use), [
    ['a.ts', ':number | null'],
    ['a.ts', 'n || null'],
    ['a.ts', 'Math.abs(n) || null'],
    ['b.ts', 'f(v) ?? 0'],
  ]);
  assert.equal(r.matched, true);
  assert.equal(
    [...coordinatedCandidates({ operator: op, program: graph(input.replaceAll('number', 'string'), use) })].length,
    0,
  );
});
test('one transparent wrapper hop resolves canonical symbols, refuses argument adaptation', async () => {
  const op = seed();
  const wrapper = "import * as fmt from './a';export const adapt=(n:number)=>fmt.read(n);";
  const caller = "import {adapt as get} from './w'; export const score=(k:number)=>1+get(k);";
  for (const [src, expected] of [
    [wrapper, true],
    [wrapper.replace('read(n)', 'read(n+1)'), false],
  ]) {
    const r = await match(op, graph(provider, caller, { 'w.ts': src }), [
      ['a.ts', 'x ?? 0'],
      ['b.ts', 'get(k) ?? 0'],
    ]);
    assert.equal(r.matched, expected);
    if (expected) assert.equal(r.filesChanged, 2);
  }
});
test('ANF also binds a consuming operator around the temporary, across namespace and method forwarding', async () => {
  const local = consumer.replace('2+z', 'z || 42');
  const op = extract(
    graph(provider, local),
    graph(provider.replace('=>x;', '=>x ?? 0;'), local.replace('||', '??')),
  );
  const use =
    "import {read} from './a';export class View {helper(x:number){return read(x);} render(v:number){return this.helper(v) || 99;}}";
  const r = await match(op, graph(provider, use), [
    ['a.ts', 'x ?? 0'],
    ['b.ts', 'this.helper(v) ?? 99'],
  ]);
  assert.equal(r.matched, true);
});
test('one provider schema covers if and ternary leaves, post-contract mismatch cannot be signed even by permissive probes', async () => {
  const pre = 'export function read(v:number|null){if(v===1)return v;return v;}';
  const body = "import {read} from './a'; export const use=(k:number)=>2+read(k);";
  const op = extract(
    graph(pre, body),
    graph(pre.replace('return v;}', 'return v ?? 0;}'), body.replace('read(k)', '(read(k) ?? 0)')),
  );
  const r = await match(op, graph('export const read=(z:number|null)=>z===1?z:z;', body), [
    ['a.ts', '?z:z ?? 0'],
    ['b.ts', 'read(k) ?? 0'],
  ]);
  assert.equal(r.matched, true);
  const wrong = {
    ...op,
    roles: op.roles.map(role =>
      role.returnDelta ? { ...role, rhsTemplate: { op: 'RAW_TEMPLATE', template: 'null' } } : role,
    ),
  };
  assert.equal(
    (
      await match(wrong, graph(pre, body), [
        ['a.ts', 'return null;'],
        ['b.ts', 'read(k) ?? 0'],
      ])
    ).matched,
    false,
  );
});
test('edge analysis follows overloaded declarations to the implementation and supports namespace calls from concise arrows', async () => {
  const { analyzeEdge } = await import('../src/relational-ast.mjs');
  const p = {
    kind: 'module',
    entry: 'ui.ts',
    exportName: 'read',
    trace: ['number:number'],
    sources: new Map([
      ['lib.ts', 'export function take(x:number):number;export function take(x:number){return x;}'],
      ['ui.ts', "import * as helper from './lib';export const read=(n:number)=>helper.take(n);"],
    ]),
  };
  assert.deepEqual(
    analyzeEdge(p)?.sites.map(s => s.before),
    ['helper.take(n)', 'x'],
  );
});
test('equivalent changed leaves learn once when a teacher replaces if/return with a conditional', async () => {
  const before =
    'export function pick(flag:boolean,x:number,y:number){if(flag)return Math.floor(x);return Math.floor(y);}';
  const after = 'export function pick(flag:boolean,x:number,y:number){return flag?Math.round(x):Math.round(y);}';
  const call = "import {pick} from './a';export const view=(v:number)=>pick(true,v,v) || 42;";
  const op = extract(graph(before, call), graph(after, call.replace('||', '??')));
  assert.equal(op.roles.length, 2);
  const release = await match(op, graph(before, call), [
    ['a.ts', 'if(flag)return Math.round(x);return Math.round(y);'],
    ['b.ts', '?? 42'],
  ]);
  assert.equal(release.matched, true);
  assert.equal(release.hunks.length, 3);
});
test('same namespace property spelling in a separate module cannot bind the provider', async () => {
  const op = seed();
  const code = "import * as other from './other';export const ui=(t:number)=>other.read(t);";
  const program = graph(provider, code, { 'other.ts': 'export function read(v:number){return v;}' });
  const all = [...coordinatedCandidates({ operator: op, program })];
  assert.deepEqual(all, []);
});
test('older signed named-import triggers retain the original call-parent check', async () => {
  const { analyzeEdge, extractOperator, instantiate } = await import('../src/relational-ast.mjs');
  const { ascend } = await import('../src/ascension.mjs');
  const problem = {
    kind: 'module',
    entry: 'b.ts',
    exportName: 'score',
    trace: ['number:number'],
    sources: new Map([
      ['a.ts', 'export function read(n:number){return Math.floor(n);}'],
      ['b.ts', "import {read} from './a'; export function score(n:number){return Math.floor(read(n));}"],
    ]),
  };
  const edge = analyzeEdge(problem);
  const raw = extractOperator(edge, { dependency: 'Math.round(n)', caller: 'Math.abs(read(n))' });
  const op = structuredClone(raw);
  op.trigger.link.callParent = edge.call.parent.kind;
  assert.equal(instantiate(edge, op)?.length, 2);
  const route = () =>
    ascend({
      problem,
      cold: 'UNSOLVED_BY_ZERO_MODEL_SEARCH',
      history: { list: () => [op] },
      check: async changes => ({ verdict: changes.length === 2 ? 'PASS' : 'FAIL' }),
    });
  assert.equal((await route()).route, 'transfer');
  op.trigger.link.callParent++;
  assert.equal(instantiate(edge, op), null);
  assert.equal((await route()).route, 'abstain');
});
