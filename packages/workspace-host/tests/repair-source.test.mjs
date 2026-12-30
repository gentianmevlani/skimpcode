import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { digest } from '../src/edit-versions.mjs';
import { recoverFunctionSource } from '../src/repair-source.mjs';

const fn = expression => `export function cents(x: number) { return ${expression}; }\n`;
const approved = fn('x * 2');
const broken = fn('x * 3');

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'skimp-repair-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=' + devNull, ...args], {
    cwd: root, env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' },
    stdio: 'pipe',
  });
  mkdirSync(join(root, 'lib'));
  const path = 'lib/amount [v2].ts';
  const file = join(root, path);
  const stage = text => {
    writeFileSync(file, text);
    git('--literal-pathspecs', 'add', '--', path);
    writeFileSync(file, broken);
  };
  const recover = (text = broken, old = approved) => recoverFunctionSource(root, path, text, digest(old));
  return { root, path, file, git, stage, recover };
}

test('recovers the exact signed expression from an unborn index or HEAD without changing either file', t => {
  const { root, file, path, git, stage, recover } = fixture(t);
  git('init', '-q');
  stage(approved);
  const result = { text: approved, beforeExpression: 'x * 3', afterExpression: 'x * 2' };
  const stageEntry = () => git('--literal-pathspecs', 'ls-files', '--stage', '-z', '--', path);
  assert.deepEqual(recover(), { ...result, source: 'index', gitBinding: digest(stageEntry()) });
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'approved');
  stage(fn('x * 5'));
  const index = readFileSync(join(root, '.git/index'));
  const headEntry = git('--literal-pathspecs', 'ls-tree', '-z', 'HEAD', '--', path);
  const gitBinding = digest(Buffer.concat([stageEntry(), headEntry]));
  assert.deepEqual(recover(), { ...result, source: 'HEAD', gitBinding });
  assert.deepEqual(readFileSync(join(root, '.git/index')), index);
  assert.equal(readFileSync(file, 'utf8'), broken);
  assert.equal(recover(broken, fn('x * 7')), null);
  assert.equal(recover(fn('x * 4')), null);
});

test('binds the staged object and mode even when the approved source comes from HEAD', t => {
  const { path, git, stage, recover } = fixture(t);
  git('init', '-q');
  stage(approved);
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'approved');
  stage(fn('x * 5'));
  const first = recover();
  stage(fn('x * 7'));
  const second = recover();
  const oid = git('rev-parse', ':' + path).toString().trim();
  git('update-index', '--cacheinfo', '100755,' + oid + ',' + path);
  const third = recover();
  for (const entry of [first, second, third]) {
    assert.equal(entry.source, 'HEAD');
    assert.equal(entry.text, approved);
    assert.match(entry.gitBinding, /^[0-9a-f]{64}$/);
  }
  assert.equal(new Set([first.gitBinding, second.gitBinding, third.gitBinding]).size, 3);
  assert.deepEqual(recover(), third);
});

test('requires two arithmetic expressions and byte-identical surrounding source', t => {
  const { file, git, stage, recover } = fixture(t);
  git('init', '-q');
  stage(approved);
  for (const text of [
    approved, broken.trim(), broken.replace('cents', 'other'), broken.replace('x: number', 'x'),
    broken + 'void 0;', fn('x * 3 /* trailing */'), fn('x /* hidden */ * 3'), fn('x *\n3'),
    fn('x + (3).valueOf()'), fn('x + unused'), fn('x + "secret"'), fn('x += 3'), fn('x / 3'),
    fn('x+\u200b3'), fn('x' + ' '.repeat(1000) + '+1'),
  ]) {
    writeFileSync(file, text);
    assert.equal(recover(text), null);
  }
  const supported = fn('-(x + 1) * 4');
  writeFileSync(file, supported);
  assert.equal(recover(supported)?.beforeExpression, '-(x + 1) * 4');
  for (const old of [fn('x /* hidden */ * 2'), fn('eval(x)'), fn('x + 1') + ' '.repeat(100000)]) {
    stage(old);
    assert.equal(recover(broken, old), null);
  }
});

test('refuses unsupported checkout state and never invokes configured Git filters or filesystem monitors', t => {
  const { root, path, file, git, stage, recover } = fixture(t);
  writeFileSync(file, broken);
  assert.equal(recover(), null);
  git('init', '-q');
  assert.equal(recover(), null);
  stage(approved);
  git('config', 'core.fsmonitor', 'touch invoked');
  assert.equal(recover()?.source, 'index');
  git('config', 'filter.rewrite.clean', 'touch invoked');
  git('config', 'filter.rewrite.smudge', 'touch invoked');
  writeFileSync(join(root, '.gitattributes'), '*.ts filter=rewrite\n');
  assert.equal(recover(), null);
  assert.equal(existsSync(join(root, 'invoked')), false);
  rmSync(join(root, '.gitattributes'));
  assert.equal(recoverFunctionSource(root, '../' + path, broken, digest(approved)), null);
  assert.equal(recoverFunctionSource(join(root, 'lib'), 'amount [v2].ts', broken, digest(approved)), null);
  rmSync(file);
  assert.equal(recover(), null);
  writeFileSync(join(root, 'other.ts'), broken);
  symlinkSync(join(root, 'other.ts'), file);
  assert.equal(recover(), null);
});

test('does not switch repositories via environment variables or fall through an unsafe index to HEAD', t => {
  const { root, git, stage, file, path, recover } = fixture(t);
  const other = fixture(t);
  git('init', '-q');
  other.git('init', '-q');
  other.stage(approved);
  // Keep both blobs in the first store so a leaked index selector would
  // surface the matching object even before a commit exists.
  stage(approved);
  stage(fn('x * 7'));
  const key = 'GIT_INDEX_FILE';
  const old = process.env[key];
  try {
    process.env[key] = join(other.root, '.git/index');
    assert.equal(recover(), null);
  } finally {
    if (old === undefined) delete process.env[key];
    else process.env[key] = old;
  }

  stage(approved);
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'approved');
  writeFileSync(join(root, '.gitattributes'), '*.ts filter=replace\n');
  git('add', '.gitattributes');
  writeFileSync(join(root, '.gitattributes'), '');
  assert.equal(recover(), null);
  git('add', '.gitattributes');
  assert.equal(recover()?.source, 'index');
  rmSync(file);
  symlinkSync('elsewhere.ts', file);
  git('--literal-pathspecs', 'add', '--', path);
  rmSync(file);
  writeFileSync(file, broken);
  assert.equal(recover(), null);
});
