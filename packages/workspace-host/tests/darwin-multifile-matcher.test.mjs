import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import {
  buildWorkspaceSymbolIndex,
  matchAndInstantiateMultiFileOperator,
  unifyAstNode,
  applyFileHunks,
} from '../src/darwin-multifile-matcher.mjs';
import { createGraphProgram } from '../src/relational-ast.mjs';

const S = ts.SyntaxKind;
const atom = (op, id) => ({ op, id });
const node = (kind, ...children) => ({ op: 'NODE', kind, children });
const sym = atom('SYM_HOLE', '?sym_0');
const call = node(S.CallExpression, sym, atom('ARGS_REST', '?args_0'));
const lhsPattern = node(S.BinaryExpression, call, node(S.BarBarToken), atom('HOLE', '?fallback'));
const rhsGuardPattern = node(S.BinaryExpression, call, node(S.QuestionQuestionToken), atom('HOLE', '?fallback'));
const operator = {
  operatorId: 'test',
  constraints: { '?sym_0': { crossFileExported: true } },
  roles: [
    {
      roleId: 'producer',
      quantifier: 'EXACT_ONE',
      lhsPattern: sym,
      rhsTemplate: { op: 'RAW_TEMPLATE', template: '{{?sym_0}}' },
      bindExport: '?sym_0',
    },
    {
      roleId: 'consumers',
      quantifier: 'ALL_IMPORT_CALLSITES',
      dependsOnRole: { viaSymbolVar: '?sym_0' },
      lhsPattern,
      rhsGuardPattern,
      rhsTemplate: { op: 'RAW_TEMPLATE', template: '{{?sym_0}}({{?args_0}}) ?? {{?fallback}}' },
    },
  ],
};
function graph() {
  return createGraphProgram(
    new Map([
      ['base.ts', 'export function read(x: {n:number} | undefined) { return x.n; }'],
      ['export.ts', "export * from './base';"],
      ['barrel.ts', "export { read as get } from './export';"],
      [
        'a.ts',
        "import {get as first} from './barrel'; export const a = (v:any) => first(v) || 8; export const dead = (v:any) => first(v) || 7;",
      ],
      ['b.ts', "import * as helpers from './barrel'; export const b = (q:any) => helpers.get(q.val) || 90;"],
      ['idle.ts', "import {read} from './base'; export const idle = (r:any) => read(r) || 77;"],
      ['safe.ts', "import {read} from './base'; export const safe = (v:any) => read(v) ?? 12;"],
      ['shadow.ts', 'function read(v:any){return v} export const shadow = read(3) || 99;'],
    ]),
  );
}
test('indexes barrels and namespaces once, keeps site bindings local, checks file and hunk necessity', async () => {
  const program = graph();
  assert.equal(buildWorkspaceSymbolIndex(program), buildWorkspaceSymbolIndex(program));
  const role = {
    ...operator.roles[0],
    lhsPattern: node(S.PropertyAccessExpression, atom('HOLE', '?object'), atom('PROP_HOLE', '?prop')),
    rhsTemplate: { op: 'RAW_TEMPLATE', template: '{{?object}}?.{{?prop}}' },
  };
  const result = await matchAndInstantiateMultiFileOperator({
    program,
    operator: { ...operator, roles: [role, operator.roles[1]] },
    faultSliceFiles: new Set(['a.ts']),
    verifyOracle: async map => ({
      ok: Boolean(
        map.get('base.ts')?.includes('x?.n') &&
        map.get('a.ts')?.includes('first(v) ?? 8') &&
        map.get('b.ts')?.includes('helpers.get(q.val) ?? 90'),
      ),
    }),
  });
  assert.ok(result.matched);
  assert.equal(result.filesChanged, 3);
  assert.ok(result.patchedFiles.get('a.ts').includes('first(v) || 7'));
  assert.equal(result.patchedFiles.has('shadow.ts'), false);
  assert.equal(result.patchedFiles.has('safe.ts'), false);
  assert.equal(result.patchedFiles.has('idle.ts'), false);
  assert.match(result.unifiedDiff, /@@ -/);
  assert.deepEqual(new Set(result.hunks.map(h => h.fileName)), new Set(['a.ts', 'b.ts', 'base.ts']));
  const outside = await matchAndInstantiateMultiFileOperator({
    program,
    operator: { ...operator, roles: [role, operator.roles[1]] },
    faultSliceFiles: new Set(['shadow.ts']),
    verifyOracle: async () => assert.fail(),
  });
  assert.equal(outside.matched, false);
});
test('checks full child lists and type constraints, rejects unbound props and unsupported traits', () => {
  const program = graph(),
    checker = program.getTypeChecker();
  const expr = program.getSourceFile('base.ts').statements[0].body.statements[0].expression;
  const pat = node(S.PropertyAccessExpression, atom('HOLE', '?v'), atom('PROP_HOLE', '?p'));
  assert.ok(unifyAstNode(expr, pat, checker, { '?v': { typeTrait: 'NULLABLE' } }, new Map()));
  assert.ok(
    unifyAstNode(expr, pat, checker, { '?v': { typeTrait: 'OBJECT_WITH_PROP', relatedPropVar: '?p' } }, new Map()),
  );
  for (const c of [
    { typeTrait: 'NUMBER_LIKE' },
    { typeTrait: 'UNKNOWN' },
    { typeTrait: 'OBJECT_WITH_PROP', relatedPropVar: '?missing' },
  ])
    assert.equal(unifyAstNode(expr, pat, checker, { '?v': c }, new Map()), null);
  assert.equal(
    unifyAstNode(expr, node(S.PropertyAccessExpression, atom('HOLE', '?v')), checker, {}, new Map()),
    null,
  );
});
test('nested hunks never split UTF-16 spans or duplicate replacements', () => {
  const result = applyFileHunks('😺f(f(a))', [
    { start: 2, end: 9, replacement: 'outer' },
    { start: 4, end: 8, replacement: 'inner' },
  ]);
  assert.equal(result.patchedText, '😺f(inner)');
  assert.throws(() => applyFileHunks('ok', [{ start: 0, end: 4, replacement: 'bad' }]));
});
