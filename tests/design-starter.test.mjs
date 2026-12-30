// The clean starter in electron/design-starter: its lists are true, its colours stay in one file, its versions are
// fixed, and its two pieces of logic (source marks, sample data) do what they say. No network, no install.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const ROOT = fileURLToPath(new URL('../electron/design-starter/', import.meta.url));
const read = (path) => readFileSync(join(ROOT, path), 'utf8');
const json = (path) => JSON.parse(read(path));
const files = (dir) => readdirSync(join(ROOT, dir), { recursive: true }).map((name) => `${dir}/${name}`).filter((path) => statSync(join(ROOT, path)).isFile());

const scratch = mkdtempSync(join(tmpdir(), 'design-starter-'));
symlinkSync(join(fileURLToPath(new URL('..', import.meta.url)), 'node_modules'), join(scratch, 'node_modules'));
after(() => rmSync(scratch, { recursive: true, force: true }));
const load = (path) => {
  const { outputText } = ts.transpileModule(read(path), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
  const out = join(scratch, `${path.replaceAll('/', '-')}.mjs`);
  writeFileSync(out, outputText);
  return import(pathToFileURL(out).href);
};

test('the parts list names exactly the parts that exist, and each one exports its name', () => {
  const { parts } = json('src/components/motion/manifest.json');
  const onDisk = files('src/components/motion').filter((path) => path.endsWith('.tsx')).map((path) => path.split('/').at(-1).slice(0, -4));
  assert.deepEqual(parts.map((part) => part.name).sort(), onDisk.sort());
  for (const { name, import: from, props, use } of parts) {
    const code = read(`${from.replace('@/', 'src/')}.tsx`);
    assert.match(code, new RegExp(`export function ${name}\\b`));
    assert.ok(code.split('\n').length <= 48, `${name} stays small`);
    assert.ok(props && use, `${name} says how and when to use it`);
  }
});

test('every icon and picture on the lists exists', () => {
  const names = read('src/icons.ts').match(/\{([^}]+)\}\s*from/)[1].split(',').map((name) => name.trim()).filter(Boolean);
  const lucide = readFileSync(require.resolve('lucide-react/dist/lucide-react.d.ts'), 'utf8');
  assert.ok(names.length >= 38, `${names.length} icons`);
  assert.equal(new Set(names).size, names.length);
  for (const name of names) assert.match(lucide, new RegExp(`\\b${name}\\b`), `lucide has ${name}`);

  const { pictures } = json('public/media/manifest.json');
  assert.deepEqual(pictures.map((picture) => `public${picture.file}`).sort(), files('public/media').filter((path) => !path.endsWith('.json')).sort());
  for (const picture of pictures) {
    assert.ok(statSync(join(ROOT, 'public', picture.file)).size < 80_000, `${picture.file} is under 80 KB`);
    assert.ok(picture.alt && picture.goodFor && picture.width && picture.height);
  }
  const used = files('src').flatMap((path) => read(path).match(/\/media\/[\w.-]+/g) ?? []);
  for (const file of used) assert.ok(existsSync(join(ROOT, 'public', file)), file);
});

test('raw colours live in tokens.css only, and every look sets the same tokens', () => {
  const raw = /#[0-9a-f]{3,8}\b(?!-)|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/i;
  for (const path of files('src').filter((name) => name !== 'src/styles/tokens.css')) {
    read(path).split('\n').forEach((line, i) => assert.doesNotMatch(line.replace(/["'(]#[\w-]+["')]/g, ''), raw, `${path}:${i + 1}`));
  }
  const looks = read('src/styles/tokens.css').split(/\[data-look='\w+'\] \{/).slice(1).map((block) => new Set(block.split('\n}')[0].match(/^ {2}--[\w-]+(?=:)/gm)));
  assert.equal(looks.length, 3);
  assert.deepEqual([...looks[1]].sort(), [...looks[0]].sort());
  assert.deepEqual([...looks[2]].sort(), [...looks[0]].sort());
});

test('versions are exact and the lockfile agrees', () => {
  const pkg = json('package.json');
  const lock = json('package-lock.json').packages;
  for (const kind of ['dependencies', 'devDependencies']) {
    assert.deepEqual(lock[''][kind], pkg[kind]);
    for (const [name, version] of Object.entries(pkg[kind])) {
      assert.match(version, /^\d+\.\d+\.\d+$/, name);
      assert.equal(lock[`node_modules/${name}`].version, version);
    }
  }
  for (const [path, entry] of Object.entries(lock)) if (entry.resolved) assert.match(entry.resolved, /^https:\/\/registry\.npmjs\.org\//, path);
});

test('the folder is small and holds nothing built', () => {
  const all = files('.');
  assert.ok(!all.some((path) => /node_modules|\/dist\//.test(path)));
  const size = all.reduce((sum, path) => sum + statSync(join(ROOT, path)).size, 0);
  assert.ok(size < 900_000, `${size} bytes`);
  assert.ok(read('AGENTS.md').trimEnd().split('\n').length <= 25);
  assert.equal(read('CLAUDE.md').trim(), '@AGENTS.md');
});

test('source marks: right line, right owner, nothing else moved', async () => {
  const { stampSourceLoc } = await load('vite-plugin-source-loc.ts');
  const code = [
    'const helper = 1;',
    'export function Table<T extends string>({ rows, ...rest }: { rows: T[] }) {',
    '  const cells = rows.map((row) => (',
    '    <li {...rest} key={row}>{row}</li>',
    '  ));',
    '  return (',
    '    <>',
    '      <Card<T> title="a > b"><motion.ul',
    '        className="x">{cells}</motion.ul></Card>',
    '      <React.Fragment><input disabled/></React.Fragment>',
    '      <b data-source-loc="kept">x</b>',
    '    </>',
    '  );',
    '}',
    'const Row = memo(() => <my-row />);',
    'const plain = () => <i />;',
  ].join('\n');
  const out = stampSourceLoc(code, 'src/Table.tsx');
  const lines = out.split('\n');
  assert.equal(lines.length, code.split('\n').length);
  const marked = [...out.matchAll(/<([\w.-]+) data-source-loc=\{"([^"]+)"\}(?: data-owner="(\w+)")?/g)].map(([, tag, loc, owner]) => [tag, loc, owner]);
  assert.deepEqual(marked, [
    ['li', 'src/Table.tsx:4:5', 'Table'],
    ['motion.ul', 'src/Table.tsx:8:30', 'Table'],
    ['input', 'src/Table.tsx:10:23', 'Table'],
    ['my-row', 'src/Table.tsx:15:24', 'Row'],
    ['i', 'src/Table.tsx:16:21', undefined],
  ]);
  assert.match(out, /<b data-source-loc="kept">/);
  assert.equal(out.replace(/ data-source-loc=\{"[^"]+"\}(?: data-owner="\w+")?/g, ''), code);
  const { diagnostics } = ts.transpileModule(out, { fileName: 'Table.tsx', reportDiagnostics: true, compilerOptions: { jsx: ts.JsxEmit.ReactJSX } });
  assert.deepEqual(diagnostics, []);
});

test('source marks are off in a normal build and stay inside the project', async () => {
  const { skimpSourceLocPlugin } = await load('vite-plugin-source-loc.ts');
  const run = (command, id, verify) => {
    const before = process.env.SKIMP_VERIFY;
    if (verify) process.env.SKIMP_VERIFY = '1'; else delete process.env.SKIMP_VERIFY;
    const plugin = skimpSourceLocPlugin();
    plugin.configResolved({ root: ROOT, command });
    if (before === undefined) delete process.env.SKIMP_VERIFY; else process.env.SKIMP_VERIFY = before;
    return plugin.transform('export const A = () => <p />;', id);
  };
  const app = join(ROOT, 'src/App.tsx');
  assert.match(run('serve', app).code, /src\/App\.tsx:1:24/);
  assert.equal(run('build', app), null);
  assert.match(run('build', app, true).code, /data-owner="A"/);
  assert.equal(run('serve', join(ROOT, 'node_modules/x/a.tsx')), null);
  assert.equal(run('serve', '/elsewhere/a.tsx'), null);
  assert.equal(run('serve', join(ROOT, 'src/data/fixtures.ts')), null);
});

test('getFixtures: the five modes', async () => {
  const { getFixtures, LIFTS } = await load('src/data/fixtures.ts');
  const as = (mode, rows = LIFTS) => {
    globalThis.window = { __SKIMP_CHAOS_MODE__: mode };
    try { return getFixtures(rows); } finally { delete globalThis.window; }
  };
  assert.deepEqual(getFixtures(LIFTS), [...LIFTS], 'without a window');
  assert.deepEqual(as('baseline'), [...LIFTS]);
  assert.deepEqual(as(undefined), [...LIFTS]);
  assert.deepEqual(as('zero_items'), []);
  assert.throws(() => as('network_jitter_500'), /500/);

  const many = as('high_cardinality');
  assert.equal(many.length, 1200);
  assert.equal(new Set(many.map((row) => row.id)).size, 1200);
  assert.deepEqual(as('high_cardinality', []), []);
  assert.equal(new Set(as('high_cardinality', [{ id: 7 }]).map((row) => row.id)).size, 1200);
  assert.equal(as('high_cardinality', ['a', 'b']).length, 1200);

  const [long] = as('extreme_strings');
  assert.equal(long.boat.split(' ').at(-1).length, 70);
  for (const key of ['id', 'status', 'startsAt', 'fee', 'lengthM']) assert.equal(long[key], LIFTS[0][key], key);
  const [nested] = as('extreme_strings', [{ tags: ['wood'], by: { name: 'Jo', avatarUrl: 'x.png', none: null }, at: new Date(0) }]);
  assert.match(nested.tags[0], /^wood \w{70}$/);
  assert.match(nested.by.name, /^Jo \w{70}$/);
  assert.equal(nested.by.avatarUrl, 'x.png');
  assert.equal(nested.by.none, null);
  assert.ok(nested.at instanceof Date);
});
