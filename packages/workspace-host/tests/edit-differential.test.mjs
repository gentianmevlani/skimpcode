import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import ts from 'typescript';
import { createEditPrecheck } from '../src/edit-precheck.mjs';

const api = 'export function rate() { return 3; }\n';
const client = "import { rate } from './index';\nexport const amount: number = rate();\n";
const marker = 'export const face: "😀" = "😀";\n';
const old = 'export const old: string = 42;\n';
const flow = 'let state: string | null = null;\nexport const current = state;\nconst previous: null = state;\n';
const original = {
  'api.ts': api,
  'index.ts': "export { rate } from './api';\n",
  'client.ts': client,
  'marker.ts': marker,
  'old.ts': old,
  'flow.ts': flow,
  'consumer.ts': "import { current } from './flow';\nconst snapshot: null = current;\n",
};
const publicChange = { 'api.ts': api.replace('3', "'three'") };
const unicodeChange = { 'marker.ts': marker.replace('= "😀"', '= "😁"') };
const proposals = [
  ['private body edit', { 'api.ts': api.replace('3', '4 + 5') }, []],
  ['transitive consumer', publicChange, [2322]],
  ['identical invalid retry', publicChange, [2322]],
  ['companion fix', { ...publicChange, 'client.ts': client.replace('number', 'string') }, []],
  ['unchanged surrogate prefix', unicodeChange, [2322]],
  ['shifted existing error', { 'old.ts': '\r\n// 😀\r\n' + old }, []],
  ['two independent errors', { ...unicodeChange, ...publicChange }, [2322, 2322]],
  ['syntax error', { 'marker.ts': marker.replace('= "😀"', '= ') }, [1109]],
  ['restored source', { 'marker.ts': marker + '// valid\n' }, []],
  ['same proposal after intervening edits', publicChange, [2322]],
  ['typed initializer narrows sibling and exported value', { 'flow.ts': flow.replace('= null;', "= 'ready';") }, [2322, 2322]],
];

// Each oracle run uses a new, unmodified compiler host on tiny fixture files.
// It shares neither source snapshots nor resolution state with the worker.
function compile(dir, config, files) {
  for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text);
  const parsed = ts.parseJsonConfigFileContent(config, ts.sys, dir);
  assert.deepEqual(parsed.errors, []);
  const program = ts.createProgram(parsed.fileNames, parsed.options);
  return ts.getPreEmitDiagnostics(program)
    .filter((d) => d.category === ts.DiagnosticCategory.Error)
    .map((d) => {
      assert.ok(d.file, ts.flattenDiagnosticMessageText(d.messageText, ' '));
      const { line, character } = d.file.getLineAndCharacterOfPosition(d.start);
      return {
        path: relative(dir, d.file.fileName),
        code: d.code,
        line: line + 1,
        column: character + 1,
        message: ts.flattenDiagnosticMessageText(d.messageText, ' '),
      };
    });
}

async function differentialFixture(t, files, options = {}, project = {}) {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'skimp-differential-')));
  const workspaceRoot = join(tmp, 'warm');
  const service = createEditPrecheck();
  t.after(async () => {
    await service.closeWorkspace(workspaceRoot);
    rmSync(tmp, { recursive: true, force: true });
  });
  mkdirSync(workspaceRoot);
  const config = {
    ...project,
    compilerOptions: {
      strict: true, skipLibCheck: true, noEmit: true, types: [],
      target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', lib: ['ES5'], ...options,
    },
  };
  writeFileSync(join(workspaceRoot, 'tsconfig.json'), JSON.stringify(config));
  for (const [path, text] of Object.entries(files)) writeFileSync(join(workspaceRoot, path), text);
  const fresh = changes => {
    // An addition from a previous proposal must never enter the next oracle.
    const proposed = { ...files, ...changes };
    for (const path of Object.keys(proposed)) if (proposed[path] === null) delete proposed[path];
    return compile(mkdtempSync(join(tmp, 'oracle-')), config, proposed);
  };
  const baseline = fresh({});
  const warm = await service.warmWorkspace(workspaceRoot);
  assert.equal(warm.status, 'READY');
  assert.equal(warm.baselineErrors, baseline.length);
  async function preview(changes, expectedRefusal) {
    const edits = Object.entries(changes).map(([path, after]) => ({ path, before: files[path] ?? null, after }));
    for (let i = 0; i < 100; i++) {
      const result = await service.precheckWorkspaceEdits({ workspaceRoot, edits });
      if (result.status !== 'PENDING') {
        if (expectedRefusal) {
          assert.equal(result.status, 'UNVERIFIED');
          assert.equal(result.code, expectedRefusal);
        } else {
          assert.equal(result.warm, true, JSON.stringify(result));
          assert.equal(result.baselineErrors, baseline.length);
        }
        return result;
      }
      await wait(25);
    }
    assert.fail('Timed out waiting for diagnostics');
  }
  return { workspaceRoot, baseline, fresh, preview };
}

for (const isolatedModules of [false, true]) {
  test(`warm overlays match a fresh TypeScript program with isolatedModules=${isolatedModules}`, async (t) => {
    const { workspaceRoot, baseline, fresh: compileChanges, preview } = await differentialFixture(t, original, { isolatedModules });
    assert.deepEqual(baseline.map((d) => [d.path, d.code]), [['old.ts', 2322]]);

    for (const [name, changes, codes] of proposals) {
      const fresh = compileChanges(changes);
      // Only old.ts has a pre-existing error. Its location can move.
      assert.deepEqual(fresh.filter((d) => d.path === 'old.ts').map((d) => d.message), [baseline[0].message], name);
      const expected = fresh.filter((d) => d.path !== 'old.ts');
      assert.deepEqual(expected.map((d) => d.code), codes, name);
      const result = await preview(changes);
      assert.equal(result.status, expected.length ? 'REJECTED' : 'CHECKED', name);
      const byPath = (a, b) => a.path.localeCompare(b.path);
      assert.deepEqual(result.diagnostics.sort(byPath), expected.sort(byPath), name);
    }
    for (const [path, text] of Object.entries(original)) assert.equal(readFileSync(join(workspaceRoot, path), 'utf8'), text);
  });
}

// Declaration emit erases private member types and can strip entire exports.
// The source checker still sees them, even through an unchanged intermediary.
const box = member => 'export class Box { ' + member + ' static make() { return new Box(); } }\n';
const useBox = "import { Box } from './box';\nconst value: number = Box.make()['x'];\n";
for (const [name, path, source, use, support, options] of [
  ['private field', 'box.ts', box('private x = 1;'), useBox],
  ['private parameter property', 'box.ts', box('private constructor(private x = 1) {}'), useBox],
  ['indirect private field', 'seed.ts', 'export const seed = 1;\n', useBox, {
    'box.ts': "import { seed } from './seed';\n" + box('private x = seed;'),
  }],
  ['stripped export', 'api.ts', '/** @internal */\nexport const x = 1;\nexport const y = 0;\n',
    "import { x } from './api';\nconst value: number = x;\n", {}, { stripInternal: true }],
]) {
  for (const isolatedModules of [false, true]) {
    test(`${name} updates consumers across discarded overlays with isolatedModules=${isolatedModules}`, async t => {
      const files = { ...support, [path]: source, 'use.ts': use, 'other.ts': 'export const unrelated = 0;\n' };
      const { baseline, fresh, preview } = await differentialFixture(t, files, { isolatedModules, ...options });
      assert.deepEqual(baseline, []);
      const invalid = { [path]: source.replace('= 1', "= 'bad'") };
      const expected = fresh(invalid);
      assert.deepEqual(expected.map(d => [d.path, d.code]), [['use.ts', 2322]]);
      for (const i of [1, 2]) {
        const broken = await preview(invalid);
        assert.equal(broken.status, 'REJECTED');
        assert.deepEqual(broken.diagnostics, expected);
        // Discarding the overlay must invalidate that same consumer again.
        const unrelated = { 'other.ts': 'export const unrelated = ' + i + ';\n' };
        assert.deepEqual(fresh(unrelated), []);
        assert.equal((await preview(unrelated)).status, 'CHECKED');
      }
    });
  }
}

for (const location of ['unchanged importer', 'edited nested sibling blocks']) {
  test(`an identical error in another scope remains new in ${location}`, async t => {
    const imported = location === 'unchanged importer';
    const values = (a, b) => `export const a = ${a}; export const b = ${b};\n`;
    const blocks = (a, b) => `export function outer() {\n  { const n: number = ${a}; }\n  { const n: number = ${b}; }\n}\n`;
    const files = imported ? {
      'api.ts': values("'x'", '1'),
      'use.ts': "import { a, b } from './api';\n" + blocks('a', 'b'),
    } : { 'use.ts': blocks("'x'", '1') };
    const { baseline, fresh, preview } = await differentialFixture(t, files);
    assert.deepEqual(baseline.map(d => [d.path, d.code]), [['use.ts', 2322]]);
    const shifted = { 'use.ts': '// 😀\r\n\r\n' + files['use.ts'] };
    assert.deepEqual(fresh(shifted), [{ ...baseline[0], line: baseline[0].line + 2 }]);
    assert.equal((await preview(shifted)).status, 'CHECKED');
    const moved = imported ? { 'api.ts': values('1', "'x'") } : { 'use.ts': blocks('1', "'x'") };
    const expected = fresh(moved);
    assert.deepEqual(expected, [{ ...baseline[0], line: baseline[0].line + 1 }]);
    const result = await preview(moved);
    assert.equal(result.status, 'REJECTED');
    assert.deepEqual(result.diagnostics, expected);
    assert.equal((await preview(shifted)).status, 'CHECKED');
  });
}

test('deleting a preferred root reveals errors in its sibling and an unchanged consumer', async t => {
  const files = {
    'thing.ts': 'export const n = 3;',
    'thing.tsx': 'declare const blue: string;',
    'keep.ts': 'declare const blue: number;',
  };
  const { baseline, fresh, preview, workspaceRoot } = await differentialFixture(t, files, { jsx: 'preserve' });
  assert.deepEqual(baseline, []);
  for (const removal of [
    { 'thing.ts': null },
    { 'thing.ts': null, 'other.ts': files['thing.ts'] },
    { 'thing.ts': null, 'thing.tsx': files['thing.tsx'] + '\n' },
  ]) {
    const expected = fresh(removal);
    assert.deepEqual(expected.map(d => [d.path, d.code]), [['keep.ts', 2451], ['thing.tsx', 2451]]);
    const result = await preview(removal);
    assert.equal(result.status, 'REJECTED');
    assert.deepEqual(result.diagnostics, expected);
    const unrelated = { 'keep.ts': files['keep.ts'] + '\n' };
    assert.deepEqual(fresh(unrelated), []);
    assert.equal((await preview(unrelated)).status, 'CHECKED');
  }
  for (const [file, text] of Object.entries(files)) assert.equal(readFileSync(join(workspaceRoot, file), 'utf8'), text);
});

test('adding a preferred root removes its sibling from the proposed project only', async t => {
  const files = { 'thing.tsx': 'declare const blue: string;', 'keep.ts': 'const value: string = blue;' };
  const { baseline, fresh, preview } = await differentialFixture(t, files, { jsx: 'preserve' });
  assert.deepEqual(baseline, []);
  const broken = { 'thing.ts': 'declare const blue: number;' };
  const expected = fresh(broken);
  assert.deepEqual(expected.map(d => [d.path, d.code]), [['keep.ts', 2322]]);
  const result = await preview(broken);
  assert.equal(result.status, 'REJECTED');
  assert.deepEqual(result.diagnostics, expected);
  for (const change of [{ ...broken, 'keep.ts': 'const value: number = blue;' }, { 'keep.ts': files['keep.ts'] + '\n' }]) {
    assert.deepEqual(fresh(change), []);
    assert.equal((await preview(change)).status, 'CHECKED');
  }
});

test('the final configured root may move or expose a sibling but cannot leave an empty project', async t => {
  const files = { 'thing.ts': api, 'thing.tsx': api };
  const { fresh, preview } = await differentialFixture(t, files, { jsx: 'preserve' });
  const remove = { 'thing.ts': null, 'thing.tsx': null };
  for (const change of [{ 'thing.ts': null }, { ...remove, 'moved.ts': api }]) {
    assert.deepEqual(fresh(change), []);
    assert.equal((await preview(change)).status, 'CHECKED');
  }
  await preview(remove, 'EMPTY_PROJECT');
});

test('a move cannot replace a path required by the explicit files list', async t => {
  const { preview } = await differentialFixture(t, { 'thing.ts': api }, {}, { files: ['thing.ts'] });
  await preview({ 'thing.ts': null, 'moved.ts': api }, 'REQUIRED_FILE');
});

test('a move outside the include pattern leaves an empty configured project', async t => {
  const { preview } = await differentialFixture(t, { 'thing.ts': api }, {}, { include: ['thing.ts'] });
  await preview({ 'thing.ts': null, 'moved.ts': api }, 'EMPTY_PROJECT');
});

test('opening or editing an excluded script cannot hide errors in configured files', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'skimp-roots-')));
  const workspaceRoot = join(dir, 'warm');
  const oracle = join(dir, 'oracle');
  const service = createEditPrecheck();
  t.after(async () => {
    await service.closeWorkspace(workspaceRoot);
    rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(workspaceRoot);
  mkdirSync(oracle);
  const config = { files: ['main.ts'], compilerOptions: { skipLibCheck: true, types: [], lib: ['ES5'] } };
  const files = { 'main.ts': 'export const result = 1;', 'extra.ts': 'declare const hidden: number;' };
  writeFileSync(join(workspaceRoot, 'tsconfig.json'), JSON.stringify(config));
  for (const [path, text] of Object.entries(files)) writeFileSync(join(workspaceRoot, path), text);
  assert.deepEqual(compile(oracle, config, files), []);
  assert.equal((await service.warmWorkspace(workspaceRoot, ['extra.ts'])).status, 'READY');
  for (const paths of [['main.ts', 'extra.ts'], ['main.ts'], ['main.ts', 'new.ts']]) {
    const changed = { 'main.ts': 'export const result = hidden;', [paths[1] ?? 'extra.ts']: files['extra.ts'] + '\n' };
    const expected = compile(oracle, config, { ...files, ...changed });
    assert.deepEqual(expected.map((d) => d.code), [2304]);
    const edits = paths.map((path) => ({ path, before: files[path] ?? null, after: changed[path] }));
    let result;
    for (let i = 0; i < 100; i++) {
      result = await service.precheckWorkspaceEdits({ workspaceRoot, edits });
      if (result.status !== 'PENDING') break;
      await wait(25);
    }
    assert.equal(result.status, 'REJECTED', paths.join(', '));
    assert.deepEqual(result.diagnostics, expected);
  }
});

// Keep the edit small relative to a real statement list. Include non-BMP text
// before it so a byte-based range would point to a different declaration.
const largeModule = marker + Array.from({ length: 1800 }, (_, i) =>
  'const offset' + i + ': number = ' + i + ' * 4 + 12;\n').join('') + api + 'const total: number = 123;\n';

async function largeFixture(t, before = largeModule, options = {}) {
  assert.ok(before.length > 64 * 1024);
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'skimp-region-')));
  const workspaceRoot = join(tmp, 'warm');
  const oracle = join(tmp, 'oracle');
  const service = createEditPrecheck();
  t.after(async () => {
    await service.closeWorkspace(workspaceRoot);
    rmSync(tmp, { recursive: true, force: true });
  });
  mkdirSync(workspaceRoot);
  mkdirSync(oracle);
  const files = { 'api.ts': before, 'index.ts': original['index.ts'], 'client.ts': client };
  const config = { compilerOptions: {
    strict: true, skipLibCheck: true, noEmit: true, types: [], lib: ['ES5'],
    target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', ...options,
  } };
  writeFileSync(join(workspaceRoot, 'tsconfig.json'), JSON.stringify(config));
  for (const [path, text] of Object.entries(files)) writeFileSync(join(workspaceRoot, path), text);
  const fresh = after => compile(oracle, config, { ...files, 'api.ts': after });
  const baseline = fresh(before);
  const warm = await service.warmWorkspace(workspaceRoot);
  assert.equal(warm.status, 'READY');
  assert.equal(warm.baselineErrors, baseline.length);
  async function preview(after) {
    const edits = [{ path: 'api.ts', before, after }];
    for (let i = 0; i < 100; i++) {
      const result = await service.precheckWorkspaceEdits({ workspaceRoot, edits });
      if (result.status === 'PENDING') {
        assert.equal(result.ok, false);
        await wait(25);
        continue;
      }
      assert.equal(readFileSync(join(workspaceRoot, 'api.ts'), 'utf8'), before);
      if (result.status !== 'REJECTED') assert.notEqual(result.diagnosticScope, 'region');
      return result;
    }
    assert.fail('Timed out waiting for the large overlay');
  }
  return { baseline, fresh, preview, workspaceRoot, open: () => service.warmWorkspace(workspaceRoot, ['api.ts']) };
}

test('prepared mutable initializers retain type flow and invalidate on an importer edit', async t => {
  const source = largeModule +
    'export function count() { let total = 0; let units: string = "USD"; return units + total; }\n' +
    'export function label() { let label: string | null = null; return label; }\n' +
    'export function amount() { let amount: number | null = null; return amount; }\n';
  const { open, fresh, preview, workspaceRoot } = await largeFixture(t, source);
  const ready = await open();
  assert.equal(ready.status, 'READY');
  assert.equal('view' in ready, false);
  const replace = value => source.replace('label: string | null = null', 'label: string | null = ' + value);
  for (const after of [replace('"abc"'), replace("'a string'"), source.replace('number | null = null', 'number | null = 234'),
    source.replace('let total = 0', 'let total = 20'), source.replace('"USD"', '"USDC"')]) {
    assert.deepEqual(fresh(after), []);
    const result = await preview(after);
    assert.equal(result.status, 'CHECKED');
    assert.equal(result.diagnosticReuse, 'initializer');
  }
  for (const after of [replace('false'), replace('"abc" + missing'), replace('`a${missing}`'),
    source.replace('number | null = null', 'number | null = 012')]) {
    const expected = fresh(after);
    assert.ok(expected.length);
    const result = await preview(after);
    assert.equal(result.status, 'REJECTED');
    assert.deepEqual(result.diagnostics, expected);
  }
  const prior = replace('"other"');
  assert.equal((await preview(prior)).status, 'CHECKED');
  writeFileSync(join(workspaceRoot, 'client.ts'), client + "import { label } from './api'; const old: null = label();\n");
  assert.equal((await preview(prior)).status, 'STALE');
  assert.equal((await open()).status, 'READY');
  const result = await preview(replace('"changed"'));
  assert.equal(result.status, 'REJECTED');
  assert.deepEqual(result.diagnostics.map(d => [d.path, d.code]), [['client.ts', 2322]]);
});

test('isolated new constants cannot capture prior references or hide additional edits', async t => {
  const source = largeModule + 'export const available: number = parseInt("3");\n';
  const { fresh, preview } = await largeFixture(t, source);
  for (const addition of ['const limit: number = 12;', 'const text: string = "ok";', 'const unset: boolean = false;']) {
    const after = source + '\n' + addition + '\n';
    assert.deepEqual(fresh(after), []);
    const result = await preview(after);
    assert.equal(result.status, 'CHECKED');
    assert.equal(result.diagnosticReuse, 'unchanged-statements');
  }
  const next = source + '\nconst limit: number = 14;\n';
  assert.deepEqual(fresh(next), []);
  assert.equal((await preview(next)).diagnosticReuse, 'initializer');
  for (const after of [
    source + '\nconst parseInt: number = 3;\n',
    source + '\nconst limit: number = "bad";\n',
    source + '\nconst limit: number = 7 + missing;\n',
    source + '\nconst limit: number = 077;\n',
    source + '\nconst limit: number = 3; export const invalid: number = "bad";\n',
    source.replace('return 3;', 'return false;') + '\nconst limit: number = 3;\n',
    source + '\n// @ts-expect-error\nconst limit: number = 3;\n',
  ]) {
    const expected = fresh(after);
    assert.ok(expected.length);
    const result = await preview(after);
    assert.equal(result.status, 'REJECTED');
    assert.notEqual(result.diagnosticReuse, 'unchanged-statements');
    if (!result.diagnosticScope) assert.deepEqual(result.diagnostics, expected);
  }
});

test('unused locals in an appended statement require the complete file check', async t => {
  const src = 'export const marker = 1;\n//' + 'z'.repeat(65536) + '\n' + api;
  const { fresh, preview } = await largeFixture(t, src, { noUnusedLocals: true });
  const after = src + '\nconst unused: boolean = true;\n';
  const result = await preview(after);
  assert.equal(result.status, 'REJECTED');
  assert.deepEqual(result.diagnostics, fresh(after));
  assert.equal(result.diagnostics[0].code, 6133);
});

test('a narrow regional error can reject, but a repair still checks transitive consumers', async t => {
  const { baseline, fresh, preview, workspaceRoot } = await largeFixture(t);
  assert.deepEqual(baseline, []);
  const bad = largeModule.replace('total: number = 123', "total: number = 'bad'");
  const expected = fresh(bad);
  assert.deepEqual(expected.map(d => [d.path, d.code]), [['api.ts', 2322]]);
  const rejected = await preview(bad);
  assert.equal(rejected.status, 'REJECTED');
  assert.equal(rejected.diagnosticScope, 'region');
  assert.deepEqual(rejected.diagnostics, expected);

  // A correct declaration in the edited file can still break the client
  // through index.ts. A clean region cannot authorize this change.
  const incompatible = largeModule.replace('return 3;', "return 'three';");
  const broken = await preview(incompatible);
  assert.equal(broken.status, 'REJECTED');
  assert.notEqual(broken.diagnosticScope, 'region');
  assert.deepEqual(broken.diagnostics, fresh(incompatible));
  assert.deepEqual(broken.diagnostics.map(d => [d.path, d.code]), [['client.ts', 2322]]);

  const repaired = largeModule.replace('return 3;', 'return 4;');
  assert.deepEqual(fresh(repaired), []);
  assert.equal((await preview(repaired)).status, 'CHECKED');

  // A previous regional denial also needs a fresh view on exact replay.
  assert.equal((await preview(bad)).diagnosticScope, 'region');
  writeFileSync(join(workspaceRoot, 'client.ts'), client + '// concurrent change\n');
  assert.equal((await preview(bad)).status, 'STALE');
});

test('large overlays preserve baseline diagnostics and respect used and unused @ts-expect-error', async t => {
  const source = old + largeModule;
  const { baseline, fresh, preview } = await largeFixture(t, source);
  assert.deepEqual(baseline.map(d => [d.path, d.code]), [['api.ts', 2322]]);
  const suppressed = source.replace('const total: number = 123;', "// @ts-expect-error\nconst total: number = 'bad';");
  assert.deepEqual(fresh(suppressed), baseline);
  assert.equal((await preview(suppressed)).status, 'CHECKED');

  const unused = suppressed.replace("'bad'", '123');
  const denied = await preview(unused);
  assert.equal(denied.status, 'REJECTED');
  assert.deepEqual(denied.diagnostics, fresh(unused).slice(1));
  assert.deepEqual(denied.diagnostics.map(d => d.code), [2578]);

  const two = source.replace('return 3;', "return 'three';").replace('total: number = 123', "total: number = 'bad'");
  const expected = fresh(two).slice(1);
  assert.deepEqual(expected.map(d => [d.path, d.code]), [['api.ts', 2322], ['client.ts', 2322]]);
  const result = await preview(two);
  assert.equal(result.status, 'REJECTED');
  if (result.diagnosticScope === 'region') assert.deepEqual(result.diagnostics, [expected[0]]);
  else assert.deepEqual(result.diagnostics, expected);
  assert.equal((await preview(source.replace('123;', '234;'))).status, 'CHECKED');
});

test('globals first required during semantic checking prevent approval even with a clean region', async t => {
  const { preview, workspaceRoot } = await largeFixture(t);
  const generator = 'export function* ids() { yield 1; }\n';
  const after = largeModule + generator;
  const oracle = join(dirname(workspaceRoot), 'oracle');
  const file = join(oracle, 'api.ts');
  writeFileSync(file, after);
  const config = JSON.parse(readFileSync(join(workspaceRoot, 'tsconfig.json'), 'utf8'));
  const parsed = ts.parseJsonConfigFileContent(config, ts.sys, oracle);
  const program = ts.createProgram(parsed.fileNames, parsed.options);
  const expected = ts.getPreEmitDiagnostics(program);
  assert.ok(expected.some(d => d.code === 2318 && !d.file && String(d.messageText).includes('IterableIterator')));
  for (const text of [after, largeModule + '// ' + 'x'.repeat(5000) + '\n' + generator]) {
    const result = await preview(text);
    assert.equal(result.ok, false);
    assert.equal(result.status, 'UNVERIFIED');
    assert.equal(result.code, 'CONFIG_ERROR');
    assert.match(result.reason, /IterableIterator/);
  }
  assert.equal((await preview(largeModule + 'export const id = 1;\n')).status, 'CHECKED');
});

for (const mode of ['declaration', 'composite']) {
  test(mode + ' diagnostics compare exported types with the original declaration baseline', async t => {
    const privateClass = 'class { private value = 1; read(){ return this.value; } }';
    const original = largeModule + 'export const existing = ' + privateClass + ';\n';
    const { baseline, fresh, preview } = await largeFixture(t, original, { [mode]: true });
    assert.deepEqual(baseline.map(d => d.code), [4094]);
    const valid = original + 'export const amount = 3;\n';
    assert.deepEqual(fresh(valid), baseline);
    assert.equal((await preview(valid)).status, 'CHECKED');
    const invalid = original + 'export const amount = ' + privateClass + ';\n';
    const errors = fresh(invalid);
    assert.deepEqual(errors.map(d => d.code), [4094, 4094]);
    const result = await preview(invalid);
    assert.equal(result.status, 'REJECTED');
    assert.equal(result.diagnosticScope, undefined);
    assert.deepEqual(result.diagnostics, errors.slice(1));
    assert.equal((await preview(valid)).status, 'CHECKED');
  });
}

test('a private class member in an anonymous export is legal without declaration generation', async t => {
  const { fresh, preview } = await largeFixture(t);
  const valid = largeModule + 'export const item = class { private n = 1; get(){ return this.n; } };\n';
  assert.deepEqual(fresh(valid), []);
  assert.equal((await preview(valid)).status, 'CHECKED');
});

test('identical callback locals at the same column cannot trade a pre-existing error', async t => {
  const call = 'go(() => { const n: number = 1; }); ';
  const wrong = call.replace(' = 1', " = 'x'");
  const intro = 'declare function go(f: () => void): void;\n';
  const before = intro + ' '.repeat(call.length) + wrong + call;
  const moved = { 'use.ts': intro + call + wrong };
  const { baseline, fresh, preview } = await differentialFixture(t, { 'use.ts': before });
  assert.equal(baseline.length, 1);
  assert.deepEqual(fresh(moved), baseline);
  const result = await preview(moved);
  assert.equal(result.status, 'REJECTED');
  assert.deepEqual(result.diagnostics, baseline);
});

test('inserting an unrelated block keeps the same untouched diagnostic in the baseline', async t => {
  const before = "export function outer(){ { const n:number = 'bad'; } }";
  const changed = { 'use.ts': before.replace('{ const n', '{ const ok = 1; } { const n') };
  const { baseline, fresh, preview } = await differentialFixture(t, { 'use.ts': before });
  assert.equal(baseline.length, 1);
  assert.deepEqual(fresh(changed), [{ ...baseline[0], column: baseline[0].column + '{ const ok = 1; } '.length }]);
  const result = await preview(changed);
  assert.equal(result.status, 'CHECKED');
  assert.deepEqual(result.diagnostics, []);
});
