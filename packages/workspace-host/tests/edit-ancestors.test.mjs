import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import ts from 'typescript';
import { createEditPrecheck } from '../src/edit-precheck.mjs';

const options = {
  strict: true, noEmit: true, skipLibCheck: true, types: [], lib: ['ES5'],
  target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', resolveJsonModule: true,
};
const config = (...files) => JSON.stringify({ files, compilerOptions: options });

function fixture(t, files, path) {
  const workspaceRoot = realpathSync(mkdtempSync(join(tmpdir(), 'skimp-ancestors-')));
  const service = createEditPrecheck();
  t.after(async () => {
    await service.closeWorkspace(workspaceRoot);
    rmSync(workspaceRoot, { recursive: true, force: true });
  });
  for (const [name, text] of Object.entries(files)) {
    const file = join(workspaceRoot, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  const target = join(workspaceRoot, path);
  // Use an independent compiler on the parent's roots with just this input replaced.
  function compile(after) {
    const parsed = ts.parseJsonConfigFileContent(JSON.parse(files['tsconfig.json']), ts.sys, workspaceRoot);
    assert.deepEqual(parsed.errors, []);
    const host = ts.createCompilerHost(parsed.options);
    const read = host.readFile;
    host.readFile = file => file === target ? after : read(file);
    return ts.getPreEmitDiagnostics(ts.createProgram(parsed.fileNames, parsed.options, host))
      .map(d => [relative(workspaceRoot, d.file.fileName), d.code]);
  }
  async function check(after, write = false) {
    const edits = [{ path, before: files[path], after }];
    const run = write ? service.applyWorkspaceEdits : service.precheckWorkspaceEdits;
    for (let i = 0; i < 200; i++) {
      const result = await run({ workspaceRoot, edits });
      assert.equal(readFileSync(target, 'utf8'), files[path]);
      if (result.status !== 'PENDING') return result;
      await wait(25);
    }
    assert.fail('Timed out waiting for parent diagnostics');
  }
  return { check, compile, warm: paths => service.warmWorkspace(workspaceRoot, paths) };
}

for (const json of [false, true]) {
  const path = json ? 'lib/data.json' : 'lib/api.ts';
  test('edits to ' + path + ' retain the parent importer and ignore unrelated baseline errors', async t => {
    const source = value => json ? JSON.stringify({ value }) : 'export const value = ' + JSON.stringify(value) + ';';
    const f = fixture(t, {
      'tsconfig.json': config('main.ts', 'old.ts'),
      'old.ts': 'export const old: string = 42;',
      'main.ts': "import { value } from './lib/api'; const amount: number = value;",
      'lib/tsconfig.json': config('api.ts'),
      'lib/api.ts': "import data from './data.json'; export const value = data.value;",
      [path]: source(1),
    }, path);
    const original = [['old.ts', 2322]];
    assert.deepEqual(f.compile(source(1)), original);
    assert.deepEqual(f.compile(source(2)), original);
    assert.deepEqual(f.compile(source('bad')), [['main.ts', 2322], ...original]);
    for (const paths of [[], [path]]) {
      assert.equal((await f.warm(paths)).status, 'READY');
      const broken = await f.check(source('bad'), true);
      assert.equal(broken.status, 'REJECTED');
      assert.deepEqual(broken.diagnostics.map(d => [d.path, d.code]), [['main.ts', 2322]]);
      assert.equal((await f.check(source(2))).status, 'CHECKED');
    }
  });
}

test('a nested config cannot hide changes to settings inherited by a parent project', async t => {
  const settings = strict => JSON.stringify({ compilerOptions: { ...options, strict } });
  const f = fixture(t, {
    'tsconfig.json': JSON.stringify({ extends: './lib/base.json', files: ['main.ts'] }),
    'main.ts': 'const amount: number = null;',
    'lib/base.json': settings(false),
    'lib/tsconfig.json': config('api.ts'),
    'lib/api.ts': 'export const value = 1;',
  }, 'lib/base.json');
  assert.equal((await f.warm(['lib/api.ts'])).status, 'READY');
  const result = await f.check(settings(true), true);
  assert.equal(result.status, 'UNVERIFIED');
  assert.equal(result.code, 'CONFIG_EDIT');
});
