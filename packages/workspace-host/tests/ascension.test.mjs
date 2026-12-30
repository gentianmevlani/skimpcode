import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeSigningKeyPair } from '../../sdk/src/receipt.mjs';
import { ascend, operatorHistory } from '../src/ascension.mjs';
import { analyzeEdge, extractOperator, instantiate } from '../src/relational-ast.mjs';

function problem(name = 'price', prop = 'amount', fallback = 30) {
  return {
    kind: 'module',
    entry: 'view/' + name + '.ts',
    exportName: name,
    trace: ['exception:number', 'number:number'],
    sources: new Map([
      [
        'view/' + name + '.ts',
        'import { read as get' +
          name +
          " } from '../data/" +
          name +
          "';\n" +
          'export function ' +
          name +
          '(input: { ' +
          prop +
          '?: number } | undefined) { return get' +
          name +
          '(input) || ' +
          fallback +
          '; }',
      ],
      [
        'data/' + name + '.ts',
        'export function read(item: { ' + prop + '?: number } | undefined) { return item.' + prop + '; }',
      ],
    ]),
  };
}
const patch = { caller: 'getprice(input) ?? 30', dependency: 'item?.amount' };
const cold = 'UNSOLVED_BY_ZERO_MODEL_SEARCH';
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'skimp-operator-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const keys = normalizeSigningKeyPair();
  const history = operatorHistory(root, keys);
  const seen = [];
  const check = async changes => {
    seen.push(changes.length);
    const pass = changes.length === 2 && changes[0].after.includes('??') && changes[1].after.includes('?.');
    return { verdict: pass ? 'PASS' : 'FAIL', evidence: { failures: pass ? [] : [0] } };
  };
  const teacher = async () => ({ patch, model: 'test-double', promptTokens: 7, completionTokens: 9 });
  return { root, keys, history, seen, check, teacher, problem: problem(), cold };
}

test('abstracts both ends, preserves property, identifier and typed literal bindings, and checks trace and import', () => {
  const source = analyzeEdge(problem());
  const op = extractOperator(source, patch);
  assert.doesNotMatch(JSON.stringify(op), /amount|price|item|input|30\b/);
  for (const k of ['?id', '?prop', '?T']) assert.ok(JSON.stringify(op).includes(k));
  const target = problem('delay', 'seconds', 99);
  const edge = analyzeEdge(target);
  assert.deepEqual(
    instantiate(edge, op).map(c => c.after),
    ['getdelay(input) ?? 99', 'item?.seconds'],
  );
  assert.equal(instantiate(analyzeEdge({ ...target, trace: ['number:boolean'] }), op), null);
  const invalid = problem('delay', 'duration', 4);
  invalid.sources.set(invalid.entry, invalid.sources.get(invalid.entry).replace('../data/', '../elsewhere/'));
  assert.equal(analyzeEdge(invalid), null);
  const mistyped = problem();
  for (const [p, s] of mistyped.sources) mistyped.sources.set(p, s.replace('number', 'string'));
  assert.equal(instantiate(analyzeEdge(mistyped), op), null);
  assert.throws(() => extractOperator(source, { ...patch, caller: 'newName(input)' }));
  assert.throws(() => extractOperator(source, { ...patch, dependency: 'item?.amount; eval(123)' }));
});

test('one teacher, two complete minimality passes, signed restart, no teacher on transfer', async t => {
  const f = fixture(t);
  const taught = await ascend(f);
  assert.equal(taught.route, 'taught');
  assert.deepEqual(f.seen, [2, 1, 1, 2, 1, 1]);
  const reader = operatorHistory(f.root, { publicKeyPem: f.keys.publicKeyPem });
  assert.equal(reader.list().length, 1);
  const fresh = await ascend({
    ...f,
    history: reader,
    problem: problem('delay', 'seconds', 99),
    teacher: () => assert.fail('unexpected second call'),
  });
  assert.equal(fresh.route, 'transfer');
  assert.equal(fresh.calls, 0);
  assert.equal(fresh.changes[1].after, 'item?.seconds');
  const path = join(
    f.root,
    readdirSync(f.root).find(p => p.endsWith('.json')),
  );
  const record = JSON.parse(readFileSync(path));
  record.core.operator = {};
  writeFileSync(path, JSON.stringify(record));
  assert.equal(reader.list().length, 0);
});

test('rejects bad ablations, stale proof and replay failure; unsuccessful attempts cannot spend twice', async t => {
  for (const fail of ['unnecessary', 'missingOracle', 'stale', 'replay']) {
    const f = fixture(t);
    let count = 0;
    const check = async edits => {
      count++;
      if (fail === 'unnecessary') return { verdict: 'PASS' };
      if (fail === 'missingOracle') return { verdict: 'UNKNOWN' };
      if (fail === 'replay' && count > 3) return { verdict: 'FAIL' };
      return f.check(edits);
    };
    const first = await ascend({ ...f, check, current: () => fail !== 'stale' || count === 0 });
    assert.equal(first.calls, 1);
    assert.equal(f.history.list().length, 0);
    assert.equal((await ascend(f)).calls, 0);
  }
});

test('refuses to teach on already passing, unsupported, timed out or unverified graphs', async t => {
  const f = fixture(t);
  for (const cold of ['ALREADY_PASSING', 'UNSUPPORTED_GRAPH', 'SEARCH_LIMIT', 'MODULE_UNVERIFIED', 'CANDIDATE'])
    assert.equal((await ascend({ ...f, cold })).calls, 0);
  assert.equal(f.history.list().length, 0);
});
test('a diagnostic at an imported call localizes its signature and the type module behind it', async t => {
  const f = fixture(t);
  const sources = new Map([
    ['entry.ts', "import {read} from './util'; export function score(state:'a'|'b'|'c') {return read(state);}"],
    [
      'util.ts',
      "import type {State} from './schema'; export function read(k:State){switch(k){case 'a':return 1;default:return 0;}}",
    ],
    ['schema.ts', "export type State='a'|'b';"],
    ['unused.ts', "export type Other='a'|'b';"],
  ]);
  const edits = ['util.ts', 'schema.ts'].map(path => ({
    path,
    start: 0,
    end: sources.get(path).length,
    after: sources.get(path).replace('default:', "case 'c':return -1;default:").replace("'b';", "'b'|'c';"),
  }));
  const result = await ascend({
    ...f,
    problem: { kind: 'graph', sources, entry: 'entry.ts', trace: ['number:number'] },
    teacher: async () => ({ model: 'test', promptTokens: 2, completionTokens: 2, patch: { edits } }),
    check: async changes => ({ verdict: changes.length === 2 ? 'PASS' : 'FAIL' }),
  });
  assert.equal(result.route, 'taught');
  assert.equal(result.metrics.providerFiles, 3);
  assert.deepEqual(result.changes.map(c => c.path).sort(), ['schema.ts', 'util.ts']);
});
