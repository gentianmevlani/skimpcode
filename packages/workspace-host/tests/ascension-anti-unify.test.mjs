import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createGraphProgram } from '../src/relational-ast.mjs';
import { extractMultiFileOperator, admitOperatorViaZeroModelReplay } from '../src/ascension-anti-unify.mjs';
import {
  matchAndInstantiateMultiFileOperator,
  buildEnclosingAsyncHeaderHunks,
} from '../src/darwin-multifile-matcher.mjs';

const graph = obj => createGraphProgram(new Map(Object.entries(obj)));
const extract = (a, b) => extractMultiFileOperator({ preProgram: graph(a), postProgram: graph(b) });
const seed = {
  'db.ts': 'export function parseCents(raw: number | null) { return raw; }',
  'cart.ts': "import {parseCents} from './db'; export const total = (x:number) => 2 + parseCents(x);",
  'bill.ts': "import {parseCents as read} from './db'; export const invoice = (y:number) => 3 + read(y);",
};
const replacement = {
  'db.ts': 'export function parseCents(raw: number | null) { return raw ?? 0; }',
  'cart.ts': seed['cart.ts'].replace('parseCents(x)', '(parseCents(x) ?? 0)'),
  'bill.ts': seed['bill.ts'].replace('read(y)', '(read(y) ?? 0)'),
};
test('Merkle collapse produces one variadic consumer across aliases and replays without double wrapping', async () => {
  const op = extract(seed, replacement);
  assert.equal(op.roles.length, 2);
  assert.equal(op.roles[1].quantifier, 'ALL_IMPORT_CALLSITES');
  assert.match(JSON.stringify(op), /ARGS_REST/);
  assert.doesNotMatch(JSON.stringify(op), /parseCents|cart\.ts|raw\b/);
  const input = {
    'src/a.ts': 'export function rate(v: number | null) { return v; }',
    'x.ts':
      "import {rate as val} from './src/a'; export const x = (item:any) => val(item.price); const safe = val(null) ?? 0;",
  };
  const verifyOracle = async map => ({
    ok: !!map.get('src/a.ts')?.includes('v ?? 0') && !!map.get('x.ts')?.includes('val(item.price) ?? 0'),
  });
  const r = await matchAndInstantiateMultiFileOperator({ program: graph(input), operator: op, verifyOracle });
  assert.equal(r.matched, true);
  assert.ok(r.patchedFiles.get('x.ts').includes('const safe = val(null) ?? 0;'));
  assert.throws(
    () =>
      extract(seed, { ...replacement, 'bill.ts': replacement['bill.ts'].replace('?? 0', '?? "FALLBACK_SKU_99"') }),
    /REJECT_UNBOUND_SYNTHESIS/,
  );
  assert.throws(
    () => extract(seed, { ...replacement, 'bill.ts': replacement['bill.ts'].replace('?? 0', '?? freeName') }),
    /REJECT_UNBOUND_SYNTHESIS/,
  );
  const { privateKey } = generateKeyPairSync('ed25519');
  const denied = await admitOperatorViaZeroModelReplay({
    preProgram: graph(seed),
    postProgram: graph(replacement),
    verifyOracle: async () => ({ ok: true }),
    ed25519PrivateKey: privateKey,
  });
  assert.equal(denied.admitted, false);
});

test('async effect travels through alias chain, deduplicates headers and stops at an async boundary', async () => {
  const before = {
    'storage.ts': 'export function load(k:string):string { return k; }',
    'repo.ts':
      "import {load} from './storage'; export function lookup(k:string):number { return load(k).length; }",
  };
  const after = {
    'storage.ts': 'export async function load(k:string):Promise<string> { return k; }',
    'repo.ts':
      "import {load} from './storage'; export async function lookup(k:string):Promise<number> { return (await load(k)).length; }",
  };
  const op = extract(before, after);
  assert.equal(op.roles[1].enclosingEffect, 'ENSURE_ENCLOSING_ASYNC');
  const transfer = {
    'storage.ts': 'export function fetchText(t:string):string { return t; }',
    'repo.ts':
      "import {fetchText as txt} from './storage'; export function get(k:string):number { return txt(k).length+txt(k).length; }",
    'service.ts': "import {get as read} from './repo'; export const size = (k:string):number => read(k)+1;",
    'route.ts': "import {size} from './service'; export async function serve(k:string) { return size(k) * 2; }",
  };
  const verifyOracle = async files => {
    const program = graph({ ...transfer, ...Object.fromEntries(files) });
    const passes =
      !!files.get('storage.ts')?.includes('async function fetchText') && !program.getSemanticDiagnostics().length;
    return { ok: passes };
  };
  const result = await matchAndInstantiateMultiFileOperator({
    program: graph(transfer),
    operator: op,
    faultSliceFiles: new Set(['storage.ts']),
    verifyOracle,
  });
  assert.equal(result.filesChanged, 4);
  assert.equal((result.patchedFiles.get('repo.ts').match(/async /g) ?? []).length, 1);
  assert.equal((result.patchedFiles.get('repo.ts').match(/await txt/g) ?? []).length, 2);
  assert.match(result.patchedFiles.get('service.ts'), /async \(k:string\):Promise<number>/);
  assert.equal((result.patchedFiles.get('route.ts').match(/async /g) ?? []).length, 1);
  const cls = graph({ 'x.ts': 'class C { constructor(){} go(): string {return ""} }' }).getSourceFile('x.ts')
    .statements[0];
  assert.equal(buildEnclosingAsyncHeaderHunks(cls.members[0], cls.getSourceFile()).length, 0);
  assert.equal(buildEnclosingAsyncHeaderHunks(cls.members[1], cls.getSourceFile()).length, 2);
});

test('set-wise interface operator finds a later field in a type alias, preserves extras and ignores unrelated records', async () => {
  const pre = {
    'types.ts': 'export interface Quote { amount:number; discount:number; }',
    'mock.ts': "import type {Quote} from './types'; export const q:Quote = {amount:500};",
    'read.ts': "import type {Quote} from './types'; export const use = (q:Quote) => q.discount.toFixed(2);",
  };
  const post = {
    ...pre,
    'types.ts': pre['types.ts'].replace('discount:number', 'discount:number | null'),
    'mock.ts': pre['mock.ts'].replace('500', '500, discount:0'),
    'read.ts': pre['read.ts'].replace('q.discount', '(q.discount ?? 0)'),
  };
  const op = extract(pre, post);
  assert.equal(op.roles[0].lhsPattern.op, 'INTERFACE_PATCH');
  assert.ok(op.roles.some(r => r.lhsPattern.op === 'OBJECT_LITERAL_PATCH'));
  const transfer = {
    'schema.ts':
      'export type Invoice = { ' +
      Array.from({ length: 18 }, (_, i) => 'p' + i + '?: boolean;').join(' ') +
      ' readonly tax: number; }',
    'sample.ts':
      "import type {Invoice as Row} from './schema'; export function fixture():Row {return {p1:true}} const other:{p1:boolean} = {p1:true};",
    'format.ts': "import type {Invoice} from './schema'; export const show = (rec:Invoice) => rec.tax.toFixed(2);",
  };
  const verifyOracle = async map => ({
    ok:
      !!map.get('schema.ts')?.match(/readonly tax\s*:\s*number \| null/) &&
      !!map.get('format.ts')?.includes('rec.tax ?? 0') &&
      !graph({ ...transfer, ...Object.fromEntries(map) }).getSemanticDiagnostics().length,
  });
  const result = await matchAndInstantiateMultiFileOperator({
    program: graph(transfer),
    operator: op,
    verifyOracle,
  });
  assert.equal(result.filesChanged, 3);
  assert.ok(result.patchedFiles.get('sample.ts').endsWith('const other:{p1:boolean} = {p1:true};'));
});
test('added member and union variant rebind to a different type and skip unrelated switches', async () => {
  for (const [before, after, input, action] of [
    [
      ['export interface Log { id: number }', 'export const mock:Log={id:1};'],
      ['export interface Log { id: number; ok:boolean; }', 'export const mock:Log={id:1, ok:false};'],
      ['export type Job = { readonly code: number }', 'export const sample:Job={code:42,};'],
      'ADD_MEMBER',
    ],
    [
      [
        "export type Log = 'ok'|'off';",
        "export function check(x:Log) {switch(x){case 'ok':return 1;default:return 0;}}",
      ],
      [
        "export type Log = 'ok'|'off'|'busy';",
        "export function check(x:Log) {switch(x){case 'ok':return 1;case 'busy':return -1;default:return 0;}}",
      ],
      [
        "export type Job = 'open'|'idle';",
        "export function test(x:Job) {switch(x){case 'open':return 1;default:return 0;}}",
      ],
      'EXTEND_UNION',
    ],
  ]) {
    const files = ([type, code], name = 'Log') => ({
      't.ts': type,
      'm.ts': 'import type {' + name + "} from './t'; " + code,
    });
    const operator = extract(files(before), files(after));
    assert.equal(operator.roles[0].lhsPattern.action, action);
    const sources = files(input, 'Job');
    sources['m.ts'] += ' function other(x:string){switch(x){default:return 0;}}';
    const result = await matchAndInstantiateMultiFileOperator({
      program: graph(sources),
      operator,
      verifyOracle: async map => {
        const p = graph({ ...sources, ...Object.fromEntries(map) });
        return { ok: map.size === 2 && !p.getSemanticDiagnostics().length && !p.getSyntacticDiagnostics().length };
      },
    });
    assert.equal(result.filesChanged, 2);
    assert.ok(result.patchedFiles.get('m.ts').endsWith('function other(x:string){switch(x){default:return 0;}}'));
  }
});
test('QuickJS awaits settled promises and rejects non-terminating or unserializable results', async () => {
  const { createSandbox, threw } = await import('../src/module-sandbox.mjs');
  const run = await createSandbox();
  const evaluate = body =>
    run(JSON.stringify({ main: ['exports.go=async()=>{' + body + '}', {}] }), 'main', 'go', []);
  assert.equal(evaluate('return await Promise.resolve(3)'), 3);
  assert.equal(evaluate("throw Error('fail')"), threw);
  assert.throws(() => evaluate('return new Promise(()=>{})'), /MODULE_UNVERIFIED/);
  assert.throws(() => evaluate('return ()=>0'), /MODULE_UNVERIFIED/);
});
test('a provider may introduce scratch bindings without coupling its arguments to the caller', async () => {
  const input = {
    'a.ts': 'export function parse(raw:string){return Number(raw);}',
    'b.ts': "import {parse} from './a'; export const show=(value:string)=>parse(value) || 99;",
  };
  const fixed = {
    'a.ts': 'export function parse(raw:string){const n = Number(raw);return isFinite(n) ? n : null;}',
    'b.ts': input['b.ts'].replace('||', '??'),
  };
  const op = extract(input, fixed);
  const transfer = {
    'a.ts': 'export function total(count:string){return Number(count);}',
    'b.ts': "import {total as t} from './a'; export const amount=(price:string)=>t(price) || 777;",
  };
  const r = await matchAndInstantiateMultiFileOperator({
    operator: op,
    program: graph(transfer),
    verifyOracle: async map => ({
      ok: !!map.get('a.ts')?.includes('const n = Number(count)') && !!map.get('b.ts')?.includes('t(price) ?? 777'),
    }),
  });
  assert.equal(r.filesChanged, 2);
});
test('a sync array callback cannot silently turn an explicit string[] contract into Promise<string>[]', async () => {
  const before = {
    'lib.ts': 'export function get(k:string):string{return k;}',
    'view.ts': "import {get} from './lib'; export function read(k:string):string {return get(k);}",
  };
  const after = {
    'lib.ts': 'export async function get(k:string):Promise<string>{return k;}',
    'view.ts':
      "import {get} from './lib'; export async function read(k:string):Promise<string> {return await get(k);}",
  };
  const operator = extract(before, after);
  const input = {
    ...before,
    'view.ts':
      "import {get} from './lib'; export function mapKeys(xs:string[]):string[] {return xs.map(k=>get(k));}",
  };
  const r = await matchAndInstantiateMultiFileOperator({
    operator,
    program: graph(input),
    verifyOracle: async map => {
      const p = graph({ ...input, ...Object.fromEntries(map) });
      return { ok: !p.getSemanticDiagnostics().length && !p.getSyntacticDiagnostics().length };
    },
  });
  assert.equal(r.matched, false);
});
test('single-use await temporary teaches the same effect as an inline await', () => {
  const a = {
    'src.ts': 'export function load(s:string):string{return s;}',
    'check.ts': "import {load} from './src';export function valid(s:string):boolean {return load(s).length>0;}",
  };
  const b = {
    'src.ts': 'export async function load(s:string):Promise<string>{return s;}',
    'check.ts':
      "import {load} from './src';export async function valid(s:string):Promise<boolean> {const value=await load(s);return value.length>0;}",
  };
  const inline = {
    ...b,
    'check.ts': b['check.ts'].replace('const value=await load(s);return value', 'return (await load(s))'),
  };
  assert.deepEqual(extract(a, b), extract(a, inline));
});
