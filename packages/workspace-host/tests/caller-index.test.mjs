import { test } from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { createCallerIndex } from '../src/caller-index.mjs';
import { sourcePath } from '../src/caller-query.mjs';

// Reuse identical SourceFiles between Programs, including unchanged importers.
function fixture(files) {
  const options = { noLib: true, types: [], module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler };
  const sources = new Map();
  const host = {
    ...ts.createCompilerHost(options),
    getCurrentDirectory: () => '/',
    fileExists: file => sources.has(file),
    readFile: file => sources.get(file)?.text,
    getSourceFile: file => sources.get(file),
  };
  const lookup = createCallerIndex(ts, file => ({ path: file.slice(1), safe: sourcePath(file.slice(1)) }));
  let program;
  function update(changes) {
    for (const [name, text] of Object.entries(changes))
      sources.set('/' + name, ts.createSourceFile('/' + name, text, ts.ScriptTarget.Latest, true));
    program = ts.createProgram([...sources.keys()], options, host, program);
  }
  update(files);
  return { update, ask: (symbol, path = null) => lookup(program, { symbol, path }) };
}

test('resolves bare and namespace calls through aliases, excluding shadowed and indirect calls', () => {
  const { ask } = fixture({
    'z.ts': 'export function run() { run() }',
    'bridge.ts': "export { run as probe } from './z'; export * as nested from './z';",
    'a.ts': [
      "import * as ns from './bridge';",
      "import { probe as go } from './bridge';",
      'function top() { go?.(); ns.probe(); ns.nested.run() }',
      'function shadow(go: () => void) { go() }',
      'const copy: typeof ns = ns; copy.probe();',
      'const other = go; other(); go.call(null);',
      'const wrapper = () => (go!)();',
      "import type { probe as typeOnly } from './bridge'; typeOnly();",
      "ns['probe']();",
    ].join('\n'),
  });
  assert.deepEqual(ask('run'), {
    status: 'CALLERS',
    report: {
      symbol: 'run', declaration: { path: 'z.ts', line: 1, column: 17 },
      calls: [
        { path: 'a.ts', line: 3, column: 18, caller: 'top' },
        { path: 'a.ts', line: 3, column: 29, caller: 'top' },
        { path: 'a.ts', line: 3, column: 48, caller: 'top' },
        { path: 'a.ts', line: 7, column: 24, caller: 'wrapper' },
        { path: 'z.ts', line: 1, column: 25, caller: 'run' },
      ],
      total: 5, files: 2, truncated: false, indexed: false,
    },
  });
  assert.equal(ask('Run').code, 'SYMBOL_NOT_FOUND');
  assert.equal(ask('probe').code, 'SYMBOL_NOT_FOUND');
  assert.equal(ask('copy').code, 'UNSUPPORTED_SYMBOL');
  assert.equal(ask('shadow').report.indexed, true);
});

test('rebinding only a re-export invalidates earlier answers for untouched declarations and sites', () => {
  const { update, ask } = fixture({
    'a.ts': 'export const run = () => 1;',
    'b.ts': 'export const run = function inner() { inner() };',
    'bridge.ts': "export { run } from './a';",
    'user.ts': "import { run } from './bridge'; run();",
  });
  assert.equal(ask('run').code, 'AMBIGUOUS_SYMBOL');
  assert.equal(ask('run', 'a.ts').report.total, 1);
  assert.equal(ask('run', 'b.ts').report.calls[0].caller, 'inner');
  update({ 'bridge.ts': "export { run } from './b';" });
  const a = ask('run', 'a.ts').report;
  assert.equal(a.indexed, false);
  assert.equal(a.total, 0);
  assert.equal(ask('run', 'b.ts').report.total, 2);
});

test('default exports bind by declaration and caller labels are limited to safe identifiers', () => {
  const { ask } = fixture({
    'api.ts': 'export default function work() {}',
    'ui.tsx': [
      "import renamed from './api';",
      'function Ω() { renamed() }',
      'class Panel { render() { renamed() } }',
      'const panel = { click: () => renamed() };',
      'const indirect = renamed; indirect();',
    ].join('\n'),
  });
  assert.deepEqual(ask('work').report.calls.map(site => site.caller), [null, 'render', 'click']);
  assert.equal(ask('work', 'ui.tsx').code, 'SYMBOL_NOT_FOUND');
  assert.equal(ask('indirect').code, 'UNSUPPORTED_SYMBOL');
});

test('counts without disclosing unchecked files or unsafe paths, including beyond the display limit', () => {
  const { ask, update } = fixture({
    'a.ts': 'export function $f() {}\n' + '$f();\n'.repeat(51),
    'b.ts': "// @ts-nocheck\nimport { $f } from './a'; $f();",
    'c.d.ts': 'export declare function $f(): void;',
    'unsafe name.ts': 'export function unsafe() {}',
  });
  const report = ask('$f').report;
  assert.equal(report.total, 51);
  assert.equal(report.files, 1);
  assert.equal(report.truncated, true);
  assert.equal(report.calls.length, 50);
  assert.deepEqual(report.calls.at(-1), { path: 'a.ts', line: 51, column: 1, caller: null });
  assert.equal(ask('unsafe').code, 'UNSAFE_PATH');
  update({ 'unsafe name.ts': "import { $f } from './a'; $f();" });
  assert.equal(ask('$f').code, 'UNSAFE_PATH');
});
