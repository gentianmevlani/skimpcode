import test from 'node:test';
import assert from 'node:assert/strict';
import { createGraphProgram } from '../src/darwin-graph-program.mjs';
import { extractMultiFileOperator } from '../src/ascension-anti-unify.mjs';
import { coordinatedCandidates, matchAndInstantiateMultiFileOperator } from '../src/darwin-multifile-matcher.mjs';
const graph = o => createGraphProgram(new Map(Object.entries(o)));
const learn = (a, b) => extractMultiFileOperator({ preProgram: graph(a), postProgram: graph(b) });
const each = (o, fn) => Object.fromEntries(Object.entries(o).map(([p, s]) => [p, fn(s, p)]));
const solve = (operator, files, slice, verify) =>
  matchAndInstantiateMultiFileOperator({
    program: graph(files),
    operator,
    faultSliceFiles: slice,
    verifyOracle: async m => ({ ok: !!verify(m) }),
  });
const peers = {
  'lib.ts': 'export function load(x:number){return x;}',
  'a.ts': "import {load} from './lib';export const a=(x:number)=>load(x);",
  'b.ts': "import {load as pull} from './lib';export const b=(y:number)=>pull(y);",
};
test('one shared call role visits importers only, respects aliases and drops removable sites', async () => {
  const op = learn(
    peers,
    each(peers, (s, p) => (p === 'lib.ts' ? s : s.replace(/=>(.*);/, '=>($1 ?? 0);'))),
  );
  assert.equal(op.anchorMode, 'UNCHANGED_SHARED_ANCHOR');
  assert.equal(op.roles.length, 1);
  const target = {
    ...each(peers, s => s.replaceAll('load', 'read')),
    'c.ts': peers['b.ts'].replace('load', 'read'),
    'd.ts': "import {read} from './other';export const u=read(1);",
    'other.ts': 'export const read=(n:number)=>n;',
  };
  for (let i = 0; i < 44; i++) target['extra' + i + '.ts'] = 'export const read=(n:number)=>n;';
  const r = await solve(
    op,
    target,
    ['a.ts'],
    m => m.get('a.ts')?.includes('read(x) ?? 0') && m.get('b.ts')?.includes('pull(y) ?? 0'),
  );
  assert.equal(r.filesChanged, 2);
  assert.ok(r.metrics.consumerScans <= 3);
  assert.equal((await solve(op, target, ['a.ts'], m => m.has('a.ts'))).matched, false);
  assert.throws(() =>
    learn(
      peers,
      each(peers, (s, p) => (p === 'lib.ts' ? s : s.replace(/=>(.*);/, '=>($1 ?? 42);'))),
    ),
  );
});
test('typed sibling writer and reader bind one type and property, excluding lookalikes', async () => {
  const a = {
    'lib.ts': 'export interface Row {id:number|null;qty?:number|null}',
    'a.ts': "import type {Row} from './lib';export const put=(n:number|null):Row=>({id:n});",
    'b.ts': "import {Row} from './lib';export const get=(v:Row)=>v.id;",
  };
  const op = learn(
    a,
    each(a, s => s.replace('id:n}', 'id:n ?? 0}').replace('v.id;', '(v.id ?? 0);')),
  );
  const target = each(a, s => s.replaceAll('Row', 'Entry').replaceAll('id', 'amount'));
  target['other.ts'] = target['b.ts'].replace('.amount', '.qty');
  const r = await solve(
    op,
    target,
    ['a.ts'],
    m => m.get('a.ts')?.includes('amount:n ?? 0') && m.get('b.ts')?.includes('v.amount ?? 0'),
  );
  assert.equal(r.filesChanged, 2);
  assert.equal(
    [...coordinatedCandidates({ operator: op, program: graph(target), faultSliceFiles: ['a.ts'] })]
      .flat()
      .some(h => h.fileName === 'other.ts'),
    false,
  );
});
test('LCS aligns an inserted early return before the same anchored statement', async () => {
  const a = each(peers, (s, p) => (p === 'lib.ts' ? s : s.replace(/=>(.*);/, '=>{return $1;}')));
  const b = each(a, (s, p) =>
    p === 'lib.ts' ? s : s.replace('return ', 'if (!' + (p === 'a.ts' ? 'x' : 'y') + ') return 0; return '),
  );
  const op = learn(a, b);
  const r = await solve(
    op,
    a,
    ['a.ts'],
    m => m.get('a.ts')?.includes('if (!x)') && m.get('b.ts')?.includes('if (!y)'),
  );
  assert.equal(r.filesChanged, 2);
  assert.ok(r.hunks.every(h => h.start === h.end));
  assert.equal([...coordinatedCandidates({ operator: op, program: graph(b) })].length, 0);
});
const inserts = {
  'util.ts': 'export const tag=1;',
  'one.ts': "import {tag} from './util'; export const format=(x:string)=>x.trim();",
  'two.ts': "import {tag} from './util';export const clean=(n:string)=>n.trim();",
};
const lift = (s, p) =>
  p === 'util.ts'
    ? s + '\nexport function normalize(v:string){return v.trim();}'
    : s.replace('{tag}', '{tag,normalize}').replace(/(\w)\.trim\(\)/, 'normalize($1)');
test('lift a closed expression, wire relative imports in renamed files and skip collisions', async () => {
  const op = learn(inserts, each(inserts, lift));
  assert.equal(op.anchorMode, 'DECLARATION_INSERTION_AND_WIRE');
  const target = {
    'shared/other.ts': inserts['util.ts'],
    'ui/a.ts': inserts['one.ts'].replace('./util', '../shared/other').replaceAll('x.trim()', 'x.trim()'),
    'ui/b.ts': inserts['two.ts'].replace('./util', '../shared/other'),
  };
  const result = await solve(op, target, ['ui/a.ts', 'ui/b.ts', 'shared/other.ts'], m => {
    if (m.size !== 3) return false;
    const program = graph({ ...target, ...Object.fromEntries(m) });
    return (
      !program.getSemanticDiagnostics().length &&
      ['ui/a.ts', 'ui/b.ts'].every(k => m.get(k).includes('normalize(') && m.get(k).includes('../shared/other'))
    );
  });
  assert.equal(result.filesChanged, 3);
  assert.equal(
    [
      ...coordinatedCandidates({
        operator: op,
        program: graph({ ...target, ...Object.fromEntries(result.patchedFiles) }),
      }),
    ].length,
    0,
  );
  for (const rhs of ['"SECRET"', 'other(v)', 'process.exit()', 'v.trim()+33'])
    assert.throws(() =>
      learn(
        inserts,
        each(inserts, (s, p) => lift(s, p).replace('v.trim()', rhs)),
      ),
    );
});
test('an inserted helper can reference a bound export and survive alias changes', async () => {
  const before = {
    'lib.ts': 'export function test(x:unknown){return !!x;}',
    'app.ts': "import {test} from './lib';export const is=(n:unknown)=>test(n);",
  };
  const after = {
    'lib.ts': before['lib.ts'] + 'export function check(x:unknown){return test(x)&&!Array.isArray(x);}',
    'app.ts': before['app.ts'].replace('{test}', '{test,check}').replace('test(n)', 'check(n)'),
  };
  const op = learn(before, after);
  const target = {
    'lib.ts': before['lib.ts'].replace('test', 'accept'),
    'app.ts': before['app.ts'].replace('{test}', '{accept as test}'),
  };
  const r = await solve(
    op,
    target,
    ['app.ts'],
    m =>
      m.get('lib.ts')?.includes('accept(x)') &&
      m.get('app.ts')?.includes('check(n)') &&
      !graph({ ...target, ...Object.fromEntries(m) }).getSemanticDiagnostics().length,
  );
  assert.equal(r.filesChanged, 2);
});
test('interface, const and import-only wiring keep the declaration in the inferred dependency', async () => {
  for (const [old, decl, expr, type] of [
    ['{value:number}', 'export interface Box {value:number}', 'Box', true],
    ['0', 'export const DEFAULT = 0;', 'DEFAULT', false],
    ['x.trim()', 'export function clean(s:string){return s.trim();}', 'clean(x)', false],
  ]) {
    const existing = expr === 'clean(x)';
    const a = {
      'shared.ts': 'export const tag=1;' + (existing ? decl : ''),
      '1.ts':
        "import {tag} from './shared';export const use=" +
        (type ? '(x:' + old + ')=>x;' : '(x:string)=>' + old + ';'),
    };
    a['2.ts'] = a['1.ts'];
    const b = each(a, (s, p) =>
      p === 'shared.ts'
        ? s + (existing ? '' : decl)
        : 'import ' +
          (type ? 'type ' : '') +
          '{' +
          expr.split('(')[0] +
          "} from './shared';" +
          s.replace(old, expr),
    );
    const op = learn(a, b);
    const r = await solve(
      op,
      a,
      ['1.ts', '2.ts', 'shared.ts'],
      m =>
        ['1.ts', '2.ts'].every(p => m.get(p)?.includes(type ? 'x:' + expr : '=>' + expr)) &&
        !graph({ ...a, ...Object.fromEntries(m) }).getSemanticDiagnostics().length,
    );
    assert.equal(r.filesChanged, existing ? 2 : 3);
  }
});
test('standard API sweep requires the real builtin symbol', () => {
  const a = {
    'a.ts': 'export const parse=(s:string)=>JSON.parse(s);',
    'b.ts': 'export const convert=(v:string)=>JSON.parse(v);',
  };
  const op = learn(
    a,
    each(a, s => s.replace(/=>(.*);/, '=>($1 ?? null);')),
  );
  assert.equal(
    [...coordinatedCandidates({ program: graph(a), operator: op, faultSliceFiles: ['a.ts'] })].length,
    1,
  );
  const shadow = { ...a, 'b.ts': 'const JSON={parse:(x:string)=>x};' + a['b.ts'] };
  assert.deepEqual(
    [...coordinatedCandidates({ program: graph(shadow), operator: op, faultSliceFiles: ['a.ts'] })],
    [],
  );
});
